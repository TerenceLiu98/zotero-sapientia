import { assert } from "chai";
import { setMcpAgentDeps, type McpAgentId } from "../src/mcp/agents";
import {
  MCP_ENABLED_PREF,
  MCP_PORT_PREF,
  MCP_SYNCED_AGENTS_PREF,
} from "../src/mcp/standalone";
import { getString } from "../src/utils/locale";
import { freePort, makeFakeAgents, writeOpenCodeConfig } from "./mcp-support";
import { PREFS_PANE_ID, plugin, reset, until } from "./helpers";

function press(window: Window, target: Element, key: string) {
  target.dispatchEvent(
    new window.KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
    }),
  );
}

describe("the MCP Server settings", function () {
  this.timeout(60000);

  let window: Window;
  const doc = () => window.document;
  const query = <T extends Element>(selector: string) =>
    doc().querySelector<T>(`#sapientia-prefs ${selector}`)!;
  const enabled = () => query<HTMLInputElement>("#sapientia-mcp-enabled");
  const port = () => query<HTMLInputElement>("#sapientia-mcp-port");
  const portError = () => query<HTMLElement>(".sap-prefs-mcp-inline-error");
  const serverError = () => query<HTMLElement>(".sap-prefs-mcp-error");
  const address = () => query<HTMLElement>(".sap-prefs-mcp-address");
  const agent = (id: McpAgentId) =>
    query<HTMLInputElement>(`[data-mcp-agent="${id}"]`);
  const retry = (id: McpAgentId) =>
    query<HTMLButtonElement>(`[data-mcp-retry="${id}"]`);
  const agentError = (id: McpAgentId) =>
    query<HTMLElement>(`[data-mcp-agent="${id}"]`)
      .closest(".sap-prefs-mcp-agent")!
      .querySelector<HTMLElement>(".sap-prefs-mcp-agent-error")!;

  async function openPane() {
    await reset();
    window = Zotero.Utilities.Internal.openPreferences(PREFS_PANE_ID)!;
    await until(() => doc().querySelector("#sapientia-prefs .sap-prefs"));
    doc()
      .querySelector<HTMLButtonElement>(
        '#sapientia-prefs [data-action="cancel"]',
      )
      ?.click();
  }

  async function enableServer(value: boolean) {
    const input = enabled();
    input.checked = value;
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
    await until(() => {
      const state = plugin().mcp.getState();
      return value
        ? state.server.running || state.server.error !== null
        : !state.server.running && state.server.error === null;
    });
  }

  it("validates the port, copies the address and shows port errors", async function () {
    await openPane();
    const fake = await makeFakeAgents();
    // The test only needs the no-agent path, but an injected fake is present.
    setMcpAgentDeps(fake.deps);
    Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, "[]", true);
    const startPort = await freePort();
    Zotero.Prefs.set(MCP_PORT_PREF, startPort, true);
    await until(() => port().value === String(startPort));
    assert.isTrue(portError().hidden);
    assert.isTrue(serverError().hidden);
    for (const id of ["claude", "codex", "opencode", "antigravity"] as const) {
      assert.isTrue(agent(id).disabled, "agents are off while stopped");
    }

    port().value = "80";
    port().dispatchEvent(new window.Event("blur"));
    assert.equal(Zotero.Prefs.get(MCP_PORT_PREF, true), startPort);
    assert.equal(port().value, String(startPort));
    assert.isFalse(portError().hidden);
    assert.equal(portError().textContent, getString("prefs-mcp-port-invalid"));
    assert.equal(port().getAttribute("aria-invalid"), "true");

    const nextPort = await freePort();
    port().value = String(nextPort);
    port().dispatchEvent(new window.Event("input", { bubbles: true }));
    press(window, port(), "Enter");
    await until(
      () => Number(Zotero.Prefs.get(MCP_PORT_PREF, true)) === nextPort,
    );
    assert.isTrue(portError().hidden);
    assert.isNull(port().getAttribute("aria-invalid"));

    await enableServer(true);
    await until(() => !agent("claude").disabled);
    assert.equal(address().textContent, `http://127.0.0.1:${nextPort}/mcp`);

    const internal = Zotero.Utilities.Internal;
    const originalCopy = internal.copyTextToClipboard;
    let copied = "";
    try {
      internal.copyTextToClipboard = (text: string) => (copied = text);
      query<HTMLButtonElement>('[data-action="copy-mcp-address"]').click();
    } finally {
      internal.copyTextToClipboard = originalCopy;
    }
    assert.equal(copied, address().textContent);

    const occupied = await freePort();
    const { HttpServer } = ChromeUtils.importESModule(
      "chrome://remote/content/server/httpd.sys.mjs",
    );
    const blocker = new HttpServer();
    blocker.start(occupied);
    try {
      port().value = String(occupied);
      press(window, port(), "Enter");
      await until(
        () => plugin().mcp.getState().server.error === "port-unavailable",
      );
      assert.isFalse(serverError().hidden);
      assert.equal(
        serverError().textContent,
        getString("prefs-mcp-port-unavailable"),
      );
      assert.equal(Zotero.Prefs.get(MCP_PORT_PREF, true), nextPort);
      assert.equal(port().value, String(nextPort));
      assert.equal(plugin().mcp.getState().server.port, nextPort);
      assert.equal(address().textContent, `http://127.0.0.1:${nextPort}/mcp`);
    } finally {
      await new Promise<void>((resolve) => blocker.stop(resolve));
    }
    await enableServer(false);
  });

  it("shows busy and failure states per agent and keeps selection when stopped", async function () {
    await openPane();
    const fake = await makeFakeAgents({ sleep: ["claude"], timeoutMs: 250 });
    setMcpAgentDeps(fake.deps);
    Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, "[]", true);
    const serverPort = await freePort();
    Zotero.Prefs.set(MCP_PORT_PREF, serverPort, true);
    await enableServer(true);
    await until(() => !agent("claude").disabled);

    const claude = agent("claude");
    claude.checked = true;
    claude.dispatchEvent(new window.Event("change", { bubbles: true }));
    await until(() => claude.disabled);
    await until(() => !claude.disabled && !agentError("claude").hidden);
    assert.equal(
      agentError("claude").textContent,
      getString("prefs-mcp-agent-failed"),
    );
    assert.isFalse(retry("claude").hidden);
    assert.isTrue(claude.checked);

    await fake.clearSleep("claude");
    retry("claude").click();
    await until(() => {
      const state = plugin().mcp.getState().agents.claude;
      return !state.busy && state.error === null;
    });
    await until(() => agentError("claude").hidden);
    assert.isTrue(retry("claude").hidden);

    await enableServer(false);
    await until(() => agent("claude").disabled);
    assert.isTrue(claude.checked, "the user's selection is kept");
    for (const id of ["claude", "codex", "opencode", "antigravity"] as const) {
      assert.isTrue(agent(id).disabled, id);
    }
    assert.equal(Zotero.Prefs.get(MCP_ENABLED_PREF, true), false);
  });

  it("hides retry when OpenCode needs manual removal", async function () {
    await openPane();
    const fake = await makeFakeAgents();
    setMcpAgentDeps(fake.deps);
    await writeOpenCodeConfig(
      fake,
      `{
  // keep this comment
  "mcp": { "servers": { "zotero-sapientia-local": {} } }
}
`,
    );
    Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, '["opencode"]', true);
    const serverPort = await freePort();
    Zotero.Prefs.set(MCP_PORT_PREF, serverPort, true);
    await enableServer(true);
    await until(() => !agent("opencode").disabled);
    const toggle = agent("opencode");
    toggle.checked = false;
    toggle.dispatchEvent(new window.Event("change", { bubbles: true }));
    await until(() => !agentError("opencode").hidden);
    assert.equal(
      agentError("opencode").textContent,
      getString("prefs-mcp-agent-manual"),
    );
    assert.isTrue(retry("opencode").hidden);
    await enableServer(false);
  });
});
