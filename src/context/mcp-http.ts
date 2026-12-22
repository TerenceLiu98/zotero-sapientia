import { z } from "zod";
import { version } from "../../package.json";

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
export const MAX_REQUEST_BYTES = 64 * 1024;

const rpcMessage = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

const classes = Components.classes as unknown as Record<
  string,
  {
    createInstance<T>(iid: nsJSIID<T>): T;
    getService<T>(iid: nsJSIID<T>): T;
  }
>;

export type McpRpcMessage = z.infer<typeof rpcMessage>;

export interface McpHttpOptions {
  /** The name reported by initialize. */
  name: string;
  /** The fixed port, or -1 for an ephemeral port. */
  port: number;
  /** Standalone servers validate Host/Origin and answer only /mcp. */
  standalone: boolean;
  /** Extra instructions returned by initialize; omitted for ACP. */
  instructions?: string;
  /** Bearer token for ACP servers; null for standalone servers. */
  token: string | null;
  answer(
    message: McpRpcMessage,
    isClosed: () => boolean,
  ): Promise<{ result?: unknown; error?: { code: number; message: string } }>;
}

export interface McpHttpServer {
  port: number;
  url: string;
  isStopped(): boolean;
  close(): Promise<void>;
}

function invalid(code: number, message: string) {
  return { error: { code, message } };
}

function writeJson(response: nsIHttpResponse, value: object) {
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  const stream = classes[
    "@mozilla.org/intl/converter-output-stream;1"
  ].createInstance(Components.interfaces.nsIConverterOutputStream);
  stream.init(response.bodyOutputStream, "UTF-8");
  stream.writeString(JSON.stringify(value));
  stream.flush();
}

/**
 * Starts one stateless MCP endpoint. ACP connections use a random port and a
 * bearer token; the standalone server uses a fixed port with Host/Origin
 * validation and serves only /mcp.
 */
export function startMcpHttpServer(options: McpHttpOptions): McpHttpServer {
  const { HttpServer } = ChromeUtils.importESModule(
    "chrome://remote/content/server/httpd.sys.mjs",
  );
  const { NetUtil } = ChromeUtils.importESModule(
    "resource://gre/modules/NetUtil.sys.mjs",
  );
  const http: nsIHttpServer = new HttpServer();
  const authorization =
    options.token === null ? null : `Bearer ${options.token}`;
  let closed = false;
  let stopped = false;
  let closePromise: Promise<void> | undefined;
  try {
    http.start(options.port);
  } catch (error) {
    // A failed server is not listening and must not be stopped.
    stopped = true;
    throw error;
  }
  const port = http.identity.primaryPort;
  const origin = `http://127.0.0.1:${port}`;
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];

  async function handle(message: McpRpcMessage, response: nsIHttpResponse) {
    const result = await options.answer(message, () => closed);
    writeJson(response, { jsonrpc: "2.0", id: message.id, ...result });
  }

  async function handleAcp(request: nsIHttpRequest, response: nsIHttpResponse) {
    const status = (code: number, text: string) =>
      response.setStatusLine(request.httpVersion, code, text);
    response.setHeader("Cache-Control", "no-store");
    if (request.hasHeader("Origin") && request.getHeader("Origin") !== origin) {
      status(403, "Forbidden");
      return;
    }
    if (
      closed ||
      !request.hasHeader("Authorization") ||
      request.getHeader("Authorization") !== authorization
    ) {
      status(401, "Unauthorized");
      return;
    }
    await handlePost(request, response, status);
  }

  async function handleStandalone(
    request: nsIHttpRequest,
    response: nsIHttpResponse,
  ) {
    const status = (code: number, text: string) =>
      response.setStatusLine(request.httpVersion, code, text);
    response.setHeader("Cache-Control", "no-store");
    // HTTP/1.1 requests reach here only after the platform accepted Host.
    // HTTP/1.0 requests and absolute-form Host headers do not, so check the
    // original header rather than request.host (which HTTP/1.0 rewrites).
    const host = request.hasHeader("Host")
      ? request.getHeader("Host")
      : undefined;
    if (host === undefined || !allowedHosts.includes(host)) {
      status(403, "Forbidden");
      return;
    }
    const requestOrigin = request.hasHeader("Origin")
      ? request.getHeader("Origin")
      : undefined;
    if (requestOrigin !== undefined && requestOrigin !== origin) {
      status(403, "Forbidden");
      return;
    }
    if (request.path !== "/mcp") {
      status(404, "Not Found");
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      status(405, "Method Not Allowed");
      return;
    }
    await handlePost(request, response, status);
  }

  async function handlePost(
    request: nsIHttpRequest,
    response: nsIHttpResponse,
    status: (code: number, text: string) => void,
  ) {
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      status(405, "Method Not Allowed");
      return;
    }
    if (
      request.hasHeader("MCP-Protocol-Version") &&
      !PROTOCOL_VERSIONS.includes(request.getHeader("MCP-Protocol-Version"))
    ) {
      status(400, "Unsupported MCP version");
      return;
    }
    if (closed) {
      status(404, "Not Found");
      return;
    }
    const input = request.bodyInputStream;
    const length = input.available();
    if (length > MAX_REQUEST_BYTES) {
      status(413, "Content Too Large");
      return;
    }

    let data: unknown;
    try {
      data = JSON.parse(
        NetUtil.readInputStreamToString(input, length, { charset: "UTF-8" }),
      );
    } catch {
      status(400, "Bad Request");
      writeJson(response, {
        jsonrpc: "2.0",
        id: null,
        ...invalid(-32700, "Parse error."),
      });
      return;
    }
    const parsed = rpcMessage.safeParse(data);
    if (!parsed.success) {
      status(400, "Bad Request");
      writeJson(response, {
        jsonrpc: "2.0",
        id: null,
        ...invalid(-32600, "Invalid request."),
      });
      return;
    }
    if (parsed.data.id === undefined) {
      status(202, "Accepted");
      return;
    }
    try {
      await handle(parsed.data, response);
    } catch {
      status(500, "Internal Server Error");
    }
  }

  function wrap(
    handler: (
      request: nsIHttpRequest,
      response: nsIHttpResponse,
    ) => Promise<void>,
  ) {
    return (request: nsIHttpRequest, response: nsIHttpResponse) => {
      response.processAsync();
      void handler(request, response)
        .catch(() => {
          response.setStatusLine(
            request.httpVersion,
            500,
            "Internal Server Error",
          );
        })
        .finally(() => response.finish());
    };
  }

  if (options.standalone) {
    http.registerPrefixHandler("/", wrap(handleStandalone));
  } else {
    http.registerPathHandler("/mcp", wrap(handleAcp));
  }

  return {
    port,
    url: `${origin}/mcp`,
    isStopped() {
      if (closed || stopped) return true;
      const internal = http as unknown as { isStopped?: () => boolean };
      try {
        return internal.isStopped?.() ?? false;
      } catch {
        return true;
      }
    },
    close() {
      if (closePromise) return closePromise;
      closed = true;
      closePromise = new Promise<void>((resolve) => {
        try {
          http.stop(() => {
            stopped = true;
            resolve();
          });
        } catch {
          // The server may have been stopped or failed before start().
          stopped = true;
          resolve();
        }
      });
      return closePromise;
    },
  };
}

/**
 * Builds the initialize response shared by both servers. ACP keeps the
 * original shape without instructions.
 */
export function initializeResult(
  options: Pick<McpHttpOptions, "name" | "instructions">,
  params: Record<string, unknown> | undefined,
) {
  const requested = params?.protocolVersion;
  const protocolVersion =
    typeof requested === "string" && PROTOCOL_VERSIONS.includes(requested)
      ? requested
      : PROTOCOL_VERSIONS[0];
  return {
    protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: options.name, version },
    ...(options.instructions !== undefined && {
      instructions: options.instructions,
    }),
  };
}
