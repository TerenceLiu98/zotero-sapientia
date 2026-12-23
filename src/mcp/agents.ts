import { runCommand, subprocess } from "../acp/subprocess";
import { baseEnvironment, withLocalPaths } from "../agents/launch";

export const MCP_SERVER_NAME = "zotero-sapientia-local";
export const AGENT_COMMAND_TIMEOUT_MS = 10_000;

export const MCP_AGENT_IDS = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
] as const;
export type McpAgentId = (typeof MCP_AGENT_IDS)[number];

export interface McpAgentDescriptor {
  id: McpAgentId;
  name: string;
  cli: string;
}

export const MCP_AGENTS: readonly McpAgentDescriptor[] = [
  { id: "claude", name: "Claude Code", cli: "claude" },
  { id: "codex", name: "Codex", cli: "codex" },
  { id: "opencode", name: "OpenCode", cli: "opencode" },
  { id: "antigravity", name: "Antigravity", cli: "agy" },
];

export interface McpAgentCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface McpAgentDeps {
  environment(): Promise<Record<string, string>>;
  findExecutable(
    command: string,
    env: Record<string, string>,
  ): Promise<string | null>;
  run(
    command: string,
    args: string[],
    env: Record<string, string>,
    timeoutMs: number,
  ): Promise<McpAgentCommandResult>;
}

export type McpAgentError = "not-found" | "failed" | "manual";
export type McpAgentActionResult =
  { ok: true } | { ok: false; error: McpAgentError; detail?: string };

// The plugin script and test scripts are separate bundles, so the injection
// slot lives on the shared Zotero global rather than a module variable.
const DEPS_PROPERTY = "_sapientiaMcpAgentDeps";
function depsSlot(): Record<string, McpAgentDeps | null> {
  return Zotero as unknown as Record<string, McpAgentDeps | null>;
}

/** Installs the registration environment. Tests inject fakes; production uses the system one. */
export function setMcpAgentDeps(deps: McpAgentDeps | null): void {
  depsSlot()[DEPS_PROPERTY] = deps;
}

export function getMcpAgentDeps(): McpAgentDeps | null {
  const slot = depsSlot();
  if (!(DEPS_PROPERTY in slot)) slot[DEPS_PROPERTY] = null;
  return slot[DEPS_PROPERTY];
}

/** The production dependencies; never installed while running the test suite. */
export function systemMcpAgentDeps(): McpAgentDeps {
  return {
    async environment() {
      return withLocalPaths(await baseEnvironment());
    },
    async findExecutable(command, env) {
      try {
        return await subprocess().pathSearch(command, env);
      } catch {
        return null;
      }
    },
    run(command, args, env, timeoutMs) {
      return runCommand({ command, args, env, timeoutMs });
    },
  };
}

function descriptor(id: McpAgentId) {
  const found = MCP_AGENTS.find((agent) => agent.id === id);
  if (!found) throw new Error(`Unknown MCP agent: ${id}`);
  return found;
}

interface AgentCommands {
  /** Remove a previous entry first because adding an existing name fails. */
  replace: boolean;
  add: (url: string) => string[];
  remove: string[] | null;
}

const COMMANDS: Record<McpAgentId, AgentCommands> = {
  claude: {
    replace: true,
    add: (url) => [
      "mcp",
      "add",
      "--transport",
      "http",
      "--scope",
      "user",
      MCP_SERVER_NAME,
      url,
    ],
    remove: ["mcp", "remove", "--scope", "user", MCP_SERVER_NAME],
  },
  codex: {
    replace: true,
    add: (url) => ["mcp", "add", MCP_SERVER_NAME, "--url", url],
    remove: ["mcp", "remove", MCP_SERVER_NAME],
  },
  antigravity: {
    replace: false,
    add: (url) => ["mcp", "add", "--type", "http", MCP_SERVER_NAME, url],
    remove: ["mcp", "remove", MCP_SERVER_NAME],
  },
  opencode: {
    replace: false,
    add: (url) => ["mcp", "add", "--global", "--url", url, MCP_SERVER_NAME],
    remove: null,
  },
};

function homeDirectory(env: Record<string, string>): string {
  const home = env.HOME || env.USERPROFILE;
  if (!home) throw new Error("The home directory is not available.");
  return home;
}

function openCodeConfigPaths(env: Record<string, string>): string[] {
  const configRoot = env.XDG_CONFIG_HOME
    ? env.XDG_CONFIG_HOME
    : PathUtils.join(homeDirectory(env), ".config");
  const directory = PathUtils.join(configRoot, "opencode");
  return [
    PathUtils.join(directory, "opencode.json"),
    PathUtils.join(directory, "opencode.jsonc"),
  ];
}

async function removeOpenCodeEntry(
  env: Record<string, string>,
): Promise<McpAgentActionResult> {
  let paths: string[];
  try {
    paths = openCodeConfigPaths(env);
  } catch (error) {
    return {
      ok: false,
      error: "failed",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  const files: { path: string; text: string }[] = [];
  for (const path of paths) {
    try {
      files.push({ path, text: await IOUtils.readUTF8(path) });
    } catch {
      // A missing configuration file has nothing to remove.
    }
  }
  if (!files.length) return { ok: true };
  const parsed: { path: string; text: string; data: unknown }[] = [];
  for (const file of files) {
    try {
      parsed.push({ ...file, data: JSON.parse(file.text) });
    } catch {
      return {
        ok: false,
        error: "manual",
        detail: `${file.path} is not strict JSON.`,
      };
    }
  }
  for (const file of parsed) {
    const data = file.data;
    if (
      typeof data !== "object" ||
      data === null ||
      Array.isArray(data) ||
      typeof (data as Record<string, unknown>).mcp !== "object" ||
      (data as Record<string, unknown>).mcp === null
    )
      continue;
    const mcp = (data as Record<string, unknown>).mcp as Record<
      string,
      unknown
    >;
    const servers = mcp.servers;
    if (
      typeof servers !== "object" ||
      servers === null ||
      Array.isArray(servers) ||
      !Object.hasOwn(servers, MCP_SERVER_NAME)
    )
      continue;
    delete (servers as Record<string, unknown>)[MCP_SERVER_NAME];
    const trailing = file.text.endsWith("\n") ? "\n" : "";
    const content = JSON.stringify(data, null, 2) + trailing;
    const targetFile = Zotero.File.pathToFile(file.path);
    if (targetFile.isSymlink()) {
      const linkTarget = targetFile.target;
      const resolved = PathUtils.isAbsolute(linkTarget)
        ? linkTarget
        : PathUtils.join(PathUtils.parent(file.path)!, linkTarget);
      await IOUtils.writeUTF8(resolved, content);
    } else {
      await IOUtils.writeUTF8(file.path, content, {
        tmpPath: `${file.path}.tmp`,
      });
    }
  }
  return { ok: true };
}

function failure(error: unknown): McpAgentActionResult {
  return {
    ok: false,
    error: "failed",
    detail: error instanceof Error ? error.message : String(error),
  };
}

function resultFailure(command: string, result: McpAgentCommandResult): string {
  const output = (result.stderr || result.stdout).trim();
  return result.timedOut
    ? `${command} timed out`
    : `${command} exited with ${result.exitCode}${output ? `: ${output}` : ""}`;
}

export interface DetectedMcpAgent extends McpAgentDescriptor {
  executable: string | null;
}

export async function detectMcpAgents(
  deps: McpAgentDeps | null = getMcpAgentDeps(),
): Promise<DetectedMcpAgent[]> {
  if (!deps) return MCP_AGENTS.map((agent) => ({ ...agent, executable: null }));
  let env: Record<string, string>;
  try {
    env = await deps.environment();
  } catch {
    return MCP_AGENTS.map((agent) => ({ ...agent, executable: null }));
  }
  return Promise.all(
    MCP_AGENTS.map(async (agent) => {
      try {
        return {
          ...agent,
          executable: await deps.findExecutable(agent.cli, env),
        };
      } catch {
        return { ...agent, executable: null };
      }
    }),
  );
}

export async function registerMcpAgent(
  id: McpAgentId,
  url: string,
  deps: McpAgentDeps | null = getMcpAgentDeps(),
): Promise<McpAgentActionResult> {
  if (!deps) return { ok: false, error: "failed" };
  try {
    const agent = descriptor(id);
    const commands = COMMANDS[id];
    const env = await deps.environment();
    const executable = await deps.findExecutable(agent.cli, env);
    if (!executable) return { ok: false, error: "not-found" };
    if (commands.replace && commands.remove) {
      // Adding an existing name fails for these CLIs; remove first.
      try {
        await deps.run(
          executable,
          commands.remove,
          env,
          AGENT_COMMAND_TIMEOUT_MS,
        );
      } catch {
        // A missing previous entry is expected.
      }
    }
    const result = await deps.run(
      executable,
      commands.add(url),
      env,
      AGENT_COMMAND_TIMEOUT_MS,
    );
    if (result.timedOut || result.exitCode !== 0)
      return {
        ok: false,
        error: "failed",
        detail: resultFailure(agent.cli, result),
      };
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

export async function removeMcpAgent(
  id: McpAgentId,
  deps: McpAgentDeps | null = getMcpAgentDeps(),
): Promise<McpAgentActionResult> {
  if (!deps) return { ok: false, error: "failed" };
  try {
    const agent = descriptor(id);
    const commands = COMMANDS[id];
    const env = await deps.environment();
    if (!commands.remove) return await removeOpenCodeEntry(env);
    const executable = await deps.findExecutable(agent.cli, env);
    if (!executable) return { ok: false, error: "not-found" };
    const result = await deps.run(
      executable,
      commands.remove,
      env,
      AGENT_COMMAND_TIMEOUT_MS,
    );
    if (result.timedOut || result.exitCode !== 0)
      return {
        ok: false,
        error: "failed",
        detail: resultFailure(agent.cli, result),
      };
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}
