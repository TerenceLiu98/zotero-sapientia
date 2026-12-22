import { runCommand, subprocess } from "../src/acp/subprocess";
import {
  MCP_AGENTS,
  MCP_AGENT_IDS,
  type McpAgentDeps,
  type McpAgentId,
} from "../src/mcp/agents";

interface HttpServerConstructor {
  new (): nsIHttpServer & { isStopped?(): boolean };
}

/** Reserves an ephemeral loopback port, then releases it for the test. */
export async function freePort(): Promise<number> {
  const { HttpServer } = ChromeUtils.importESModule(
    "chrome://remote/content/server/httpd.sys.mjs",
  ) as { HttpServer: HttpServerConstructor };
  const server = new HttpServer();
  server.start(-1);
  const port = server.identity.primaryPort;
  await new Promise<void>((resolve) => server.stop(resolve));
  return port;
}

const web = Zotero.getMainWindow() as unknown as {
  TextEncoder: { new (): { encode(value: string): Uint8Array } };
  btoa(value: string): string;
};

function utf8Bytes(value: string): Uint8Array {
  return new web.TextEncoder().encode(value);
}

function base64Utf8(value: string): string {
  let binary = "";
  for (const byte of utf8Bytes(value)) binary += String.fromCharCode(byte);
  return web.btoa(binary);
}

export interface RawResponse {
  status: number;
  headers: string;
  body: string;
  raw: string;
}

const RAW_SOCKET_SCRIPT = `
const net = require("node:net");
const request = Buffer.from(process.argv[1], "base64");
const port = Number(process.argv[2]);
const socket = net.connect(port, "127.0.0.1", () => socket.write(request));
let output = Buffer.alloc(0);
let done = false;
const timer = setTimeout(finish, 4000);
function finish() {
  if (done) return;
  done = true;
  clearTimeout(timer);
  try { socket.destroy(); } catch {}
  process.stdout.write(output);
}
socket.on("data", (chunk) => { output = Buffer.concat([output, chunk]); });
socket.on("end", finish);
socket.on("error", (error) => {
  if (done) return;
  done = true;
  clearTimeout(timer);
  process.stderr.write(String(error));
  process.exit(1);
});
`;

/** Sends a literal HTTP request over a loopback socket. */
export async function rawHttpRequest(
  port: number,
  request: string,
): Promise<RawResponse> {
  const result = await runCommand({
    command: Services.env.get("SAPIENTIA_TEST_NODE") || "node",
    args: ["-e", RAW_SOCKET_SCRIPT, base64Utf8(request), String(port)],
    env: subprocess().getEnvironment(),
    timeoutMs: 10000,
  });
  if (result.timedOut || result.exitCode !== 0) {
    throw new Error(
      `Raw request failed (${result.exitCode}): ${result.stderr || result.stdout}`,
    );
  }
  const raw = result.stdout;
  const divider = raw.indexOf("\r\n\r\n");
  const head = divider >= 0 ? raw.slice(0, divider) : raw;
  const body = divider >= 0 ? raw.slice(divider + 4) : "";
  const lines = head.split("\r\n");
  const match = /^HTTP\/\d\.\d (\d{3})/.exec(lines[0] ?? "");
  if (!match) throw new Error(`Unexpected HTTP response: ${raw.slice(0, 200)}`);
  return {
    status: Number(match[1]),
    headers: lines.slice(1).join("\r\n"),
    body,
    raw,
  };
}

export function jsonRpcRequest(
  method: string,
  params?: object,
  id: number | string | null = 1,
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    ...(id === null ? {} : { id }),
    method,
    ...(params ? { params } : {}),
  });
}

export function postRequest({
  port,
  body,
  httpVersion = "1.1",
  host = `127.0.0.1:${port}`,
  origin,
  path = "/mcp",
  method = "POST",
  extraHeaders = "",
}: {
  port: number;
  body?: string;
  httpVersion?: string;
  host?: string | null;
  origin?: string | null;
  path?: string;
  method?: string;
  extraHeaders?: string;
}): string {
  const payload = body ?? jsonRpcRequest("ping");
  const headers = [
    host === null ? null : `Host: ${host}`,
    origin === null || origin === undefined ? null : `Origin: ${origin}`,
    `Content-Type: application/json`,
    `Content-Length: ${utf8Bytes(payload).length}`,
    "Connection: close",
    extraHeaders || null,
  ].filter(Boolean);
  return `${method} ${path} HTTP/${httpVersion}\r\n${headers.join("\r\n")}\r\n\r\n${payload}`;
}

export function parseRpc(response: RawResponse) {
  return JSON.parse(response.body) as {
    jsonrpc: string;
    id: number | string | null;
    result?: any;
    error?: { code: number; message: string };
  };
}

export interface FakeAgents {
  root: string;
  bin: string;
  home: string;
  log: string;
  env: Record<string, string>;
  deps: McpAgentDeps;
  fail(id: McpAgentId): Promise<void>;
  clearFail(id: McpAgentId): Promise<void>;
  sleep(id: McpAgentId): Promise<void>;
  clearSleep(id: McpAgentId): Promise<void>;
  lines(): Promise<string[]>;
}

/** Fake agent CLIs that log their exact argv in an isolated home directory. */
export async function makeFakeAgents({
  missing = [],
  fail = [],
  sleep = [],
  timeoutMs,
}: {
  missing?: McpAgentId[];
  fail?: McpAgentId[];
  sleep?: McpAgentId[];
  timeoutMs?: number;
} = {}): Promise<FakeAgents> {
  const root = await IOUtils.createUniqueDirectory(
    PathUtils.profileDir,
    "sapientia test mcp agents",
  );
  const bin = PathUtils.join(root, "bin");
  const home = PathUtils.join(root, "home");
  const failDir = PathUtils.join(root, "fail");
  await Promise.all([
    IOUtils.makeDirectory(bin, { ignoreExisting: true }),
    IOUtils.makeDirectory(home, { ignoreExisting: true }),
    IOUtils.makeDirectory(failDir, { ignoreExisting: true }),
  ]);
  const log = PathUtils.join(root, "calls.log");
  for (const agent of MCP_AGENTS) {
    if (missing.includes(agent.id)) continue;
    const path = PathUtils.join(bin, agent.cli);
    await IOUtils.writeUTF8(
      path,
      `#!/bin/sh
printf '%s\\n' "${agent.cli} $*" >> "$MCP_FAKE_LOG"
if [ -f "$MCP_FAKE_FAIL_DIR/${agent.cli}.fail" ]; then
  echo "fake failure" >&2
  exit 2
fi
if [ -f "$MCP_FAKE_FAIL_DIR/${agent.cli}.sleep" ]; then
  exec /bin/sleep 5
fi
exit 0
`,
    );
    await IOUtils.setPermissions(path, 0o755);
  }
  const env: Record<string, string> = {
    HOME: home,
    XDG_CONFIG_HOME: PathUtils.join(home, ".config"),
    CODEX_HOME: PathUtils.join(home, ".codex"),
    CLAUDE_CONFIG_DIR: PathUtils.join(home, ".claude"),
    PATH: bin,
    MCP_FAKE_LOG: log,
    MCP_FAKE_FAIL_DIR: failDir,
  };
  const mark = async (id: McpAgentId, kind: "fail" | "sleep") => {
    const agent = MCP_AGENTS.find((entry) => entry.id === id)!;
    await IOUtils.writeUTF8(
      PathUtils.join(failDir, `${agent.cli}.${kind}`),
      "",
    );
  };
  const clear = async (id: McpAgentId, kind: "fail" | "sleep" = "fail") => {
    const agent = MCP_AGENTS.find((entry) => entry.id === id)!;
    await IOUtils.remove(PathUtils.join(failDir, `${agent.cli}.${kind}`), {
      ignoreAbsent: true,
    });
  };
  for (const id of fail) await mark(id, "fail");
  for (const id of sleep) await mark(id, "sleep");
  const deps: McpAgentDeps = {
    async environment() {
      return env;
    },
    async findExecutable(command, searchEnv) {
      try {
        return await subprocess().pathSearch(command, searchEnv);
      } catch {
        return null;
      }
    },
    run(command, args, runEnv, commandTimeout) {
      return runCommand({
        command,
        args,
        env: runEnv,
        timeoutMs: timeoutMs
          ? Math.min(commandTimeout, timeoutMs)
          : commandTimeout,
      });
    },
  };
  return {
    root,
    bin,
    home,
    log,
    env,
    deps,
    fail: (id) => mark(id, "fail"),
    clearFail: (id) => clear(id, "fail"),
    sleep: (id) => mark(id, "sleep"),
    clearSleep: (id) => clear(id, "sleep"),
    async lines() {
      try {
        return (await IOUtils.readUTF8(log)).split("\n").filter(Boolean);
      } catch {
        return [];
      }
    },
  };
}

export function openCodeConfigPath(fake: FakeAgents, name = "opencode.json") {
  return PathUtils.join(fake.home, ".config", "opencode", name);
}

export async function writeOpenCodeConfig(
  fake: FakeAgents,
  content: string,
  name = "opencode.json",
) {
  const path = openCodeConfigPath(fake, name);
  await IOUtils.makeDirectory(
    PathUtils.join(fake.home, ".config", "opencode"),
    {
      ignoreExisting: true,
    },
  );
  await IOUtils.writeUTF8(path, content);
  return path;
}

export function fakeIds(): readonly McpAgentId[] {
  return MCP_AGENT_IDS;
}
