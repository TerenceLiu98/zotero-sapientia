import { assert } from "chai";
import {
  detectMcpAgents,
  MCP_AGENT_IDS,
  MCP_SERVER_NAME,
  registerMcpAgent,
  removeMcpAgent,
  setMcpAgentDeps,
  type McpAgentId,
} from "../src/mcp/agents";
import {
  createStandaloneMcpService,
  MCP_ENABLED_PREF,
  MCP_PORT_PREF,
  MCP_SYNCED_AGENTS_PREF,
} from "../src/mcp/standalone";
import {
  freePort,
  makeFakeAgents,
  openCodeConfigPath,
  postRequest,
  rawHttpRequest,
  writeOpenCodeConfig,
} from "./mcp-support";
import { ADDON_ID, plugin, reset, until } from "./helpers";

async function enable(port: number, synced: string) {
  Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, synced, true);
  Zotero.Prefs.set(MCP_PORT_PREF, port, true);
  Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
  await until(() => {
    const server = plugin().mcp.getState().server;
    return server.running || server.error !== null;
  });
  await settle();
}

async function settle() {
  await until(() => {
    const state = plugin().mcp.getState();
    return (
      !state.syncing &&
      Object.values(state.agents).every((agent) => !agent.busy)
    );
  });
}

async function disable() {
  Zotero.Prefs.set(MCP_ENABLED_PREF, false, true);
  await Zotero.Promise.delay(0);
  await settle();
  await until(() => {
    const state = plugin().mcp.getState();
    return (
      !state.server.running &&
      state.server.error === null &&
      !state.syncing &&
      Object.values(state.agents).every((agent) => !agent.busy)
    );
  });
}

function syncedAgents(): McpAgentId[] {
  return JSON.parse(
    Zotero.Prefs.get(MCP_SYNCED_AGENTS_PREF, true) as string,
  ) as McpAgentId[];
}

async function reloadPlugin() {
  const { AddonManager } = ChromeUtils.importESModule(
    "resource://gre/modules/AddonManager.sys.mjs",
  );
  const addon = await AddonManager.getAddonByID(ADDON_ID);
  assert.isOk(addon);
  await addon.disable();
  await addon.enable();
  await until(() => Boolean(Zotero.Sapientia?.data.initialized));
}

async function serverReachable(port: number): Promise<boolean> {
  try {
    const response = await rawHttpRequest(port, postRequest({ port }));
    return response.status < 500;
  } catch {
    return false;
  }
}

const SERVER_URL = "http://127.0.0.1:23120/mcp";

describe("external MCP agent registration", function () {
  this.timeout(60000);

  beforeEach(reset);

  it("detects agents and runs the exact CLI commands", async function () {
    const fake = await makeFakeAgents();
    setMcpAgentDeps(fake.deps);
    const detected = await detectMcpAgents();
    assert.deepEqual(
      detected.map(({ id, executable }) => [id, Boolean(executable)]),
      MCP_AGENT_IDS.map((id) => [id, true]),
    );

    assert.isTrue((await registerMcpAgent("claude", SERVER_URL)).ok);
    assert.deepEqual(await fake.lines(), [
      `claude mcp remove --scope user ${MCP_SERVER_NAME}`,
      `claude mcp add --transport http --scope user ${MCP_SERVER_NAME} ${SERVER_URL}`,
    ]);

    await IOUtils.writeUTF8(fake.log, "");
    assert.isTrue((await registerMcpAgent("codex", SERVER_URL)).ok);
    assert.deepEqual(await fake.lines(), [
      `codex mcp remove ${MCP_SERVER_NAME}`,
      `codex mcp add ${MCP_SERVER_NAME} --url ${SERVER_URL}`,
    ]);

    await IOUtils.writeUTF8(fake.log, "");
    assert.isTrue((await registerMcpAgent("antigravity", SERVER_URL)).ok);
    assert.deepEqual(await fake.lines(), [
      `agy mcp add --type http ${MCP_SERVER_NAME} ${SERVER_URL}`,
    ]);

    await IOUtils.writeUTF8(fake.log, "");
    assert.isTrue((await registerMcpAgent("opencode", SERVER_URL)).ok);
    assert.deepEqual(await fake.lines(), [
      `opencode mcp add --global --url ${SERVER_URL} ${MCP_SERVER_NAME}`,
    ]);

    await IOUtils.writeUTF8(fake.log, "");
    for (const id of ["claude", "codex", "antigravity"] as const) {
      assert.isTrue((await removeMcpAgent(id)).ok, id);
    }
    assert.sameMembers(await fake.lines(), [
      `claude mcp remove --scope user ${MCP_SERVER_NAME}`,
      `codex mcp remove ${MCP_SERVER_NAME}`,
      `agy mcp remove ${MCP_SERVER_NAME}`,
    ]);
  });

  it("removes OpenCode strict JSON entries and leaves JSONC untouched", async function () {
    const fake = await makeFakeAgents();
    setMcpAgentDeps(fake.deps);
    const path = await writeOpenCodeConfig(
      fake,
      JSON.stringify({
        model: "keep",
        mcp: {
          servers: {
            other: { type: "remote", url: "https://example.test/mcp" },
            [MCP_SERVER_NAME]: { type: "remote", url: SERVER_URL },
          },
        },
      }),
    );
    assert.isTrue((await removeMcpAgent("opencode")).ok);
    const updated = JSON.parse(await IOUtils.readUTF8(path));
    assert.equal(updated.model, "keep");
    assert.deepEqual(updated.mcp.servers, {
      other: { type: "remote", url: "https://example.test/mcp" },
    });

    const jsoncFake = await makeFakeAgents();
    const jsoncPath = await writeOpenCodeConfig(
      jsoncFake,
      `{
  // keep this comment
  "mcp": {
    "servers": {
      "${MCP_SERVER_NAME}": { "type": "remote", "url": "${SERVER_URL}" }
    }
  }
}
`,
    );
    const result = await removeMcpAgent("opencode", jsoncFake.deps);
    assert.isFalse(result.ok);
    assert.equal(!result.ok && result.error, "manual");
    assert.include(await IOUtils.readUTF8(jsoncPath), "keep this comment");
    assert.include(await IOUtils.readUTF8(jsoncPath), MCP_SERVER_NAME);
    assert.deepEqual(await jsoncFake.lines(), []);
  });

  it("cleans strict OpenCode JSON even when a sibling requires manual removal", async function () {
    const fake = await makeFakeAgents();
    const config = JSON.stringify({
      mcp: { servers: { [MCP_SERVER_NAME]: {} } },
    });
    const path = await writeOpenCodeConfig(fake, config);
    const commented = `// keep this comment\n${config}`;
    const jsonc = await writeOpenCodeConfig(fake, commented, "opencode.jsonc");
    const result = await removeMcpAgent("opencode", fake.deps);
    assert.equal(!result.ok && result.error, "manual");
    assert.equal(await IOUtils.readUTF8(jsonc), commented);
    assert.notInclude(await IOUtils.readUTF8(path), MCP_SERVER_NAME);
  });

  it("reports an unreadable OpenCode file and still cleans its sibling", async function () {
    const fake = await makeFakeAgents();
    const path = await writeOpenCodeConfig(fake, "{}");
    const sibling = await writeOpenCodeConfig(
      fake,
      JSON.stringify({ mcp: { servers: { [MCP_SERVER_NAME]: {} } } }),
      "opencode.jsonc",
    );
    await IOUtils.setPermissions(path, 0);
    try {
      const result = await removeMcpAgent("opencode", fake.deps);
      assert.equal(!result.ok && result.error, "failed");
      assert.isNotEmpty(!result.ok && result.detail);
      assert.notInclude(await IOUtils.readUTF8(sibling), MCP_SERVER_NAME);
    } finally {
      await IOUtils.setPermissions(path, 0o600);
    }
  });

  for (const relative of [false, true]) {
    it(`preserves an ${relative ? "upward relative" : "absolute"} OpenCode symlink`, async function () {
      const fake = await makeFakeAgents();
      const target = await writeOpenCodeConfig(
        fake,
        JSON.stringify({ mcp: { servers: { [MCP_SERVER_NAME]: {} } } }),
        "real-opencode.json",
      );
      const linkPath = openCodeConfigPath(fake);
      assert.isTrue(
        Zotero.File.createSymlink(
          relative ? "../opencode/real-opencode.json" : target,
          linkPath,
        ),
      );
      assert.isTrue((await removeMcpAgent("opencode", fake.deps)).ok);
      assert.isTrue(
        Zotero.File.pathToFile(linkPath).isSymlink(),
        "the symlink is preserved",
      );
      const linked = JSON.parse(await IOUtils.readUTF8(target));
      assert.notProperty(linked.mcp.servers, MCP_SERVER_NAME);
    });
  }

  it("isolates failures and command timeouts between agents", async function () {
    const fake = await makeFakeAgents({ fail: ["codex"] });
    const claude = await registerMcpAgent("claude", SERVER_URL, fake.deps);
    const codex = await registerMcpAgent("codex", SERVER_URL, fake.deps);
    assert.isTrue(claude.ok);
    assert.isFalse(codex.ok);
    assert.equal(!codex.ok && codex.error, "failed");

    await fake.clearFail("codex");
    assert.isTrue((await registerMcpAgent("codex", SERVER_URL, fake.deps)).ok);

    const missing = await makeFakeAgents({ missing: ["antigravity"] });
    const detected = await detectMcpAgents(missing.deps);
    assert.isNull(detected.find(({ id }) => id === "antigravity")!.executable);
    assert.isNotNull(detected.find(({ id }) => id === "claude")!.executable);
    const notFound = await registerMcpAgent(
      "antigravity",
      SERVER_URL,
      missing.deps,
    );
    assert.isFalse(notFound.ok);
    assert.equal(!notFound.ok && notFound.error, "not-found");
    assert.deepEqual(await missing.lines(), []);

    const slow = await makeFakeAgents({
      sleep: ["antigravity"],
      timeoutMs: 250,
    });
    const started = Date.now();
    const timedOut = await registerMcpAgent(
      "antigravity",
      SERVER_URL,
      slow.deps,
    );
    assert.isFalse(timedOut.ok);
    assert.isAtMost(Date.now() - started, 3000);
  });

  it("does not touch processes or config files without injected dependencies", async function () {
    const fake = await makeFakeAgents();
    setMcpAgentDeps(null);
    const subprocessModule = ChromeUtils.importESModule(
      "resource://gre/modules/Subprocess.sys.mjs",
    ) as unknown as {
      getSubprocessImplForTest(): {
        call(options: unknown): Promise<unknown>;
      };
    };
    const implementation = subprocessModule.getSubprocessImplForTest();
    const originalCall = implementation.call;
    let calls = 0;
    implementation.call = () => {
      calls += 1;
      return Promise.reject(new Error("Unexpected subprocess call"));
    };
    try {
      const detected = await detectMcpAgents();
      assert.isTrue(detected.every(({ executable }) => executable === null));
      assert.isFalse((await registerMcpAgent("claude", SERVER_URL)).ok);
      assert.isFalse((await removeMcpAgent("opencode")).ok);
    } finally {
      implementation.call = originalCall;
    }
    assert.equal(calls, 0, "no subprocess was started");
    assert.deepEqual(await fake.lines(), []);
    assert.isFalse(await IOUtils.exists(openCodeConfigPath(fake)));
  });

  it("syncs on first enable, keeps selection on disable, and toggles one agent", async function () {
    const fake = await makeFakeAgents();
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    await enable(port, "");
    assert.deepEqual(syncedAgents(), [...MCP_AGENT_IDS]);
    const lines = await fake.lines();
    for (const id of MCP_AGENT_IDS) {
      const cli = id === "antigravity" ? "agy" : id;
      assert.isTrue(
        lines.some((line) => line.startsWith(`${cli} mcp add`)),
        id,
      );
    }

    await plugin().mcp.toggleAgent("codex", false);
    await settle();
    assert.notInclude(syncedAgents(), "codex");
    assert.isTrue(
      (await fake.lines()).some((line) =>
        line.startsWith(`codex mcp remove ${MCP_SERVER_NAME}`),
      ),
    );
    await plugin().mcp.toggleAgent("codex", true);
    await settle();
    assert.include(syncedAgents(), "codex");

    const configPath = await writeOpenCodeConfig(
      fake,
      JSON.stringify({
        mcp: {
          servers: { [MCP_SERVER_NAME]: { type: "remote", url: SERVER_URL } },
        },
      }),
    );
    await disable();
    assert.isTrue(await IOUtils.exists(configPath));
    assert.notInclude(await IOUtils.readUTF8(configPath), MCP_SERVER_NAME);
    assert.deepEqual(syncedAgents(), [...MCP_AGENT_IDS]);

    const before = (await fake.lines()).length;
    Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
    await until(() => plugin().mcp.getState().server.running);
    await settle();
    assert.include(syncedAgents(), "codex");
    assert.isAbove((await fake.lines()).length, before);
    await disable();
  });

  it("treats an explicit empty list as no agents and resyncs on port change", async function () {
    const fake = await makeFakeAgents();
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    await enable(port, "[]");
    assert.deepEqual(await fake.lines(), []);
    assert.isTrue(
      Object.values(plugin().mcp.getState().agents).every(
        (agent) => !agent.selected,
      ),
    );

    await plugin().mcp.toggleAgent("claude", true);
    await settle();
    assert.deepEqual(syncedAgents(), ["claude"]);
    assert.include(
      (await fake.lines()).at(-1)!,
      `claude mcp add --transport http --scope user ${MCP_SERVER_NAME} http://127.0.0.1:${port}/mcp`,
    );

    const nextPort = await freePort();
    Zotero.Prefs.set(MCP_PORT_PREF, nextPort, true);
    await until(() => {
      const server = plugin().mcp.getState().server;
      return server.running && server.port === nextPort;
    });
    await settle();
    assert.include(
      (await fake.lines()).at(-1)!,
      `http://127.0.0.1:${nextPort}/mcp`,
    );
    await disable();
  });

  it("reports a failed agent, retries it, and awaits cleanup on disable", async function () {
    const fake = await makeFakeAgents({ fail: ["codex"] });
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    await enable(port, '["claude","codex"]');
    assert.equal(plugin().mcp.getState().agents.codex.error, "failed");
    assert.isNull(plugin().mcp.getState().agents.claude.error);
    await fake.clearFail("codex");
    await plugin().mcp.retryAgent("codex");
    await settle();
    assert.isNull(plugin().mcp.getState().agents.codex.error);

    const slow = await makeFakeAgents({ sleep: ["claude"], timeoutMs: 300 });
    setMcpAgentDeps(slow.deps);
    await disable();
    Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, '["claude"]', true);
    Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
    await until(() => plugin().mcp.getState().server.running);
    await settle();
    const started = Date.now();
    await disable();
    assert.isAtLeast(Date.now() - started, 200);
    assert.isTrue(
      (await slow.lines()).some((line) =>
        line.startsWith(`claude mcp remove --scope user ${MCP_SERVER_NAME}`),
      ),
    );
  });

  it("removes registrations before an addon disable settles and restores on enable", async function () {
    const fake = await makeFakeAgents();
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    await enable(port, '["claude"]');
    const count = (await fake.lines()).length;
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    const addon = await AddonManager.getAddonByID(ADDON_ID);
    assert.isOk(addon);
    await addon.disable();
    await until(() => Zotero.Sapientia === undefined);
    const afterDisable = await fake.lines();
    assert.isAbove(afterDisable.length, count);
    assert.isTrue(
      afterDisable
        .slice(count)
        .some((line) =>
          line.startsWith(`claude mcp remove --scope user ${MCP_SERVER_NAME}`),
        ),
    );

    await addon.enable();
    await until(() => Boolean(Zotero.Sapientia?.data.initialized));
    await until(() => Zotero.Sapientia!.mcp.getState().server.running);
    await settle();
    assert.include(
      (await fake.lines()).at(-1)!,
      `claude mcp add --transport http --scope user ${MCP_SERVER_NAME}`,
    );
    await reset();
  });

  it("retries a failed removal while the service is off", async function () {
    const fake = await makeFakeAgents({ fail: ["claude"] });
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    await enable(port, '["claude"]');
    assert.equal(plugin().mcp.getState().agents.claude.error, "failed");
    await fake.clearFail("claude");
    await plugin().mcp.retryAgent("claude");
    await settle();
    assert.isNull(plugin().mcp.getState().agents.claude.error);

    await fake.fail("claude");
    await disable();
    assert.equal(plugin().mcp.getState().agents.claude.error, "failed");
    const removes = () =>
      fake
        .lines()
        .then((lines) =>
          lines.filter((line) =>
            line.startsWith(
              `claude mcp remove --scope user ${MCP_SERVER_NAME}`,
            ),
          ),
        );
    const before = (await removes()).length;
    await fake.clearFail("claude");
    await plugin().mcp.retryAgent("claude");
    await settle();
    assert.isNull(plugin().mcp.getState().agents.claude.error);
    assert.equal((await removes()).length, before + 1);
  });

  it("treats unchecking an uninstalled agent as success", async function () {
    const fake = await makeFakeAgents({ missing: ["claude"] });
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    await enable(port, '["claude"]');
    assert.equal(plugin().mcp.getState().agents.claude.error, "not-found");
    await plugin().mcp.toggleAgent("claude", false);
    await settle();
    assert.isFalse(plugin().mcp.getState().agents.claude.selected);
    assert.isNull(plugin().mcp.getState().agents.claude.error);
    await disable();
  });

  it("stops listening immediately when the switch is turned off", async function () {
    const fake = await makeFakeAgents({
      sleep: ["claude"],
      timeoutMs: 1000,
      sleepSeconds: 5,
    });
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, '["claude"]', true);
    Zotero.Prefs.set(MCP_PORT_PREF, port, true);
    Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
    await until(() => plugin().mcp.getState().server.running);
    await until(() => plugin().mcp.getState().agents.claude.busy);
    const started = Date.now();
    Zotero.Prefs.set(MCP_ENABLED_PREF, false, true);
    const reachable = await serverReachable(port);
    assert.isFalse(reachable, "the port stopped listening");
    assert.isBelow(Date.now() - started, 1000);
    await fake.clearSleep("claude");
    await until(() => {
      const state = plugin().mcp.getState();
      return (
        !state.server.running &&
        !state.syncing &&
        Object.values(state.agents).every((agent) => !agent.busy)
      );
    });
  });

  it("invalidates queued operations when the addon is disabled", async function () {
    const fake = await makeFakeAgents({
      sleep: ["claude"],
      timeoutMs: 3000,
      sleepSeconds: 5,
    });
    setMcpAgentDeps(fake.deps);
    const p1 = await freePort();
    const p2 = await freePort();
    Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, '["claude"]', true);
    Zotero.Prefs.set(MCP_PORT_PREF, p1, true);
    Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
    await until(
      () =>
        plugin().mcp.getState().server.running &&
        plugin().mcp.getState().agents.claude.busy,
    );
    await until(async () =>
      (await fake.lines()).some((line) => line.includes("claude mcp add")),
    );
    Zotero.Prefs.set(MCP_PORT_PREF, p2, true);
    await fake.clearSleep("claude");
    const beforeShutdown = (await fake.lines()).length;
    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    const addon = await AddonManager.getAddonByID(ADDON_ID);
    assert.isOk(addon);
    try {
      await addon.disable();
      await until(() => Zotero.Sapientia === undefined);
      assert.isFalse(
        await serverReachable(p2),
        "the queued port change did not start a server",
      );
      const newLines = (await fake.lines()).slice(beforeShutdown);
      assert.isFalse(
        newLines.some((line) => line.includes("claude mcp add")),
        newLines.join("\n"),
      );
      assert.isTrue(
        newLines.some((line) =>
          line.startsWith(`claude mcp remove --scope user ${MCP_SERVER_NAME}`),
        ),
      );
      await addon.enable();
      await until(() => Boolean(Zotero.Sapientia?.data.initialized));
      await settle();
      await until(() => {
        const server = Zotero.Sapientia!.mcp.getState().server;
        return server.running && server.port === p2;
      });
    } finally {
      if (Zotero.Sapientia === undefined) {
        await addon.enable();
        await until(() => Boolean(Zotero.Sapientia?.data.initialized));
      }
      await reset();
    }
  });

  it("starts only the service on a normal startup with agents selected", async function () {
    const fake = await makeFakeAgents();
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    await plugin().mcp.shutdown(false);
    let service: ReturnType<typeof createStandaloneMcpService> | undefined;
    try {
      Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, '["claude"]', true);
      Zotero.Prefs.set(MCP_PORT_PREF, port, true);
      Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
      service = createStandaloneMcpService();
      await service.startup(false);
      assert.isTrue(service.getState().server.running);
      await Zotero.Promise.delay(0);
      await until(() => !service!.getState().syncing);
      assert.deepEqual(await fake.lines(), []);
    } finally {
      await service?.shutdown(false);
      const { AddonManager } = ChromeUtils.importESModule(
        "resource://gre/modules/AddonManager.sys.mjs",
      );
      const addon = await AddonManager.getAddonByID(ADDON_ID);
      await addon.disable();
      await addon.enable();
      await until(() => Boolean(Zotero.Sapientia?.data.initialized));
      await reset();
    }
  });

  it("bounds cleanup on shutdown to the shared budget", async function () {
    const fake = await makeFakeAgents({
      sleep: ["claude"],
      sleepSeconds: 30,
    });
    setMcpAgentDeps(fake.deps);
    Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, '["claude"]', true);
    Zotero.Prefs.set(MCP_ENABLED_PREF, false, true);
    const service = createStandaloneMcpService();
    await service.startup(false);
    const started = Date.now();
    await service.shutdown(true);
    const elapsed = Date.now() - started;
    assert.isAtLeast(elapsed, 9000);
    assert.isAtMost(elapsed, 12000);
    assert.deepEqual(
      (await fake.lines()).filter((line) => line.includes("mcp add")),
      [],
    );
  });

  it("preserves an in-flight registration on a normal shutdown", async function () {
    const fake = await makeFakeAgents({
      sleep: ["claude"],
      sleepSeconds: 1,
      timeoutMs: 5000,
    });
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, '["claude"]', true);
    Zotero.Prefs.set(MCP_PORT_PREF, port, true);
    Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
    try {
      await until(
        () =>
          plugin().mcp.getState().server.running &&
          plugin().mcp.getState().agents.claude.busy,
      );
      await until(async () =>
        (await fake.lines()).some((line) => line.includes("claude mcp add")),
      );
      await plugin().mcp.shutdown(false);
      await until(() => !plugin().mcp.getState().agents.claude.busy);
      const lines = await fake.lines();
      const addIndex = lines.findIndex((line) =>
        line.includes("claude mcp add"),
      );
      assert.isAtLeast(addIndex, 0);
      assert.isFalse(
        lines
          .slice(addIndex + 1)
          .some((line) => line.includes("claude mcp remove")),
        lines.join("\n"),
      );
    } finally {
      await fake.clearSleep("claude");
      await reloadPlugin();
      await reset();
    }
  });

  it("removes an in-flight registration invalidated by turning the switch off", async function () {
    const fake = await makeFakeAgents({
      sleep: ["claude"],
      sleepSeconds: 1,
      timeoutMs: 5000,
    });
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, '["claude"]', true);
    Zotero.Prefs.set(MCP_PORT_PREF, port, true);
    Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
    try {
      await until(
        () =>
          plugin().mcp.getState().server.running &&
          plugin().mcp.getState().agents.claude.busy,
      );
      await until(async () =>
        (await fake.lines()).some((line) => line.includes("claude mcp add")),
      );
      Zotero.Prefs.set(MCP_ENABLED_PREF, false, true);
      await fake.clearSleep("claude");
      await plugin().mcp.shutdown(false);
      await until(() => !plugin().mcp.getState().agents.claude.busy);
      const lines = await fake.lines();
      const addIndex = lines.findIndex((line) =>
        line.includes("claude mcp add"),
      );
      assert.isAtLeast(addIndex, 0);
      assert.isTrue(
        lines
          .slice(addIndex + 1)
          .some((line) => line.includes("claude mcp remove")),
        lines.join("\n"),
      );
    } finally {
      await fake.clearSleep("claude");
      await reloadPlugin();
      await reset();
    }
  });

  it("keeps the invalidation recorded for an in-flight registration while off", async function () {
    const fake = await makeFakeAgents({
      sleep: ["claude"],
      sleepSeconds: 1,
      timeoutMs: 5000,
    });
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    const otherPort = await freePort();
    Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, '["claude"]', true);
    Zotero.Prefs.set(MCP_PORT_PREF, port, true);
    Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
    try {
      await until(
        () =>
          plugin().mcp.getState().server.running &&
          plugin().mcp.getState().agents.claude.busy,
      );
      await until(async () =>
        (await fake.lines()).some((line) => line.includes("claude mcp add")),
      );
      Zotero.Prefs.set(MCP_ENABLED_PREF, false, true);
      Zotero.Prefs.set(MCP_PORT_PREF, otherPort, true);
      await plugin().mcp.shutdown(false);
      await fake.clearSleep("claude");
      await until(() => !plugin().mcp.getState().agents.claude.busy);
      const lines = await fake.lines();
      const addIndex = lines.findIndex((line) =>
        line.includes("claude mcp add"),
      );
      assert.isAtLeast(addIndex, 0);
      assert.isTrue(
        lines
          .slice(addIndex + 1)
          .some((line) => line.includes("claude mcp remove")),
        lines.join("\n"),
      );
    } finally {
      await fake.clearSleep("claude");
      await reloadPlugin();
      await reset();
    }
  });

  it("serializes startup re-enable sync with switch toggles", async function () {
    await plugin().mcp.shutdown(false);
    const fake = await makeFakeAgents({
      sleep: ["claude"],
      sleepSeconds: 1,
      timeoutMs: 5000,
    });
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    let service: ReturnType<typeof createStandaloneMcpService> | undefined;
    try {
      Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, '["claude"]', true);
      Zotero.Prefs.set(MCP_PORT_PREF, port, true);
      Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
      service = createStandaloneMcpService();
      const starting = service.startup(true);
      await until(
        () =>
          service!.getState().server.running &&
          service!.getState().agents.claude.busy,
      );
      await until(async () =>
        (await fake.lines()).some((line) => line.includes("claude mcp add")),
      );
      Zotero.Prefs.set(MCP_ENABLED_PREF, false, true);
      Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
      await fake.clearSleep("claude");
      await starting;
      await until(async () => {
        const state = service!.getState();
        if (state.syncing || Object.values(state.agents).some((a) => a.busy))
          return false;
        return (
          (await fake.lines()).filter((line) =>
            line.startsWith("claude mcp add"),
          ).length >= 2
        );
      });
      const claudeLines = (await fake.lines()).filter((line) =>
        line.startsWith("claude "),
      );
      assert.isAtLeast(
        claudeLines.filter((line) => line.startsWith("claude mcp add")).length,
        2,
        claudeLines.join("\n"),
      );
      assert.isTrue(
        claudeLines.at(-1)!.startsWith("claude mcp add"),
        claudeLines.join("\n"),
      );
      assert.isNull(service.getState().agents.claude.error);
    } finally {
      await fake.clearSleep("claude");
      await service?.shutdown(false);
      Zotero.Prefs.set(MCP_ENABLED_PREF, false, true);
      await reloadPlugin();
      await reset();
    }
  });

  it("settles rapid consecutive switches to the final on state", async function () {
    const fake = await makeFakeAgents();
    setMcpAgentDeps(fake.deps);
    const port = await freePort();
    Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, "[]", true);
    Zotero.Prefs.set(MCP_PORT_PREF, port, true);
    Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
    Zotero.Prefs.set(MCP_ENABLED_PREF, false, true);
    Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
    await until(() => plugin().mcp.getState().server.running);
    await settle();
    assert.isTrue(plugin().mcp.getState().server.running);
    assert.equal(plugin().mcp.getState().server.port, port);
    assert.isTrue(await serverReachable(port));
    await disable();
  });
});
