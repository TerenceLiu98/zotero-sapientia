import type { McpServer } from "@agentclientprotocol/sdk";
import { redactor } from "../utils/log";
import type { WriteHandoff } from "../writes/request";
import { initializeResult, startMcpHttpServer } from "./mcp-http";
import {
  callPaperTool,
  listPaperTools,
  type PaperToolOptions,
  type ResolveTurn,
} from "./paper-tools";

const classes = Components.classes as unknown as Record<
  string,
  {
    getService<T>(iid: nsJSIID<T>): T;
  }
>;

function invalid(code: number, message: string) {
  return { error: { code, message } };
}

async function answerRpc(
  message: {
    method: string;
    params?: Record<string, unknown>;
  },
  active: ResolveTurn,
  handoff: WriteHandoff,
  options: PaperToolOptions,
) {
  const { method, params } = message;
  switch (method) {
    case "initialize":
      return {
        result: initializeResult({ name: "zotero-sapientia" }, params),
      };
    case "ping":
      return { result: {} };
    case "tools/list":
      return { result: { tools: listPaperTools(options) } };
    case "tools/call":
      return {
        result: await callPaperTool(
          params?.name,
          params?.arguments,
          active,
          handoff,
          options,
        ),
      };
    default:
      return invalid(-32601, "Method not found.");
  }
}

/** A stateless MCP endpoint whose credentials belong to one ACP connection. */
export function startPaperTools(
  active: ResolveTurn,
  handoff: WriteHandoff,
  options: PaperToolOptions = {},
): {
  server: Extract<McpServer, { type: "http" }>;
  close(): Promise<void>;
} {
  const random = classes["@mozilla.org/security/random-generator;1"].getService(
    Components.interfaces.nsIRandomGenerator,
  );
  const token = Array.from(random.generateRandomBytes(32), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const authorization = `Bearer ${token}`;
  const http = startMcpHttpServer({
    name: "zotero-sapientia",
    port: -1,
    standalone: false,
    token,
    answer: (message, isClosed) =>
      answerRpc(
        message,
        (id) => (isClosed() ? undefined : active(id)),
        handoff,
        options,
      ),
  });
  const releaseSecret = redactor.retainSecrets([token]);
  let closed: Promise<void> | undefined;

  return {
    server: {
      type: "http",
      name: "zotero-sapientia",
      url: http.url,
      headers: [{ name: "Authorization", value: authorization }],
    },
    close() {
      closed ??= http.close().finally(releaseSecret);
      return closed;
    },
  };
}
