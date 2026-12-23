import { config } from "../../../package.json";
import { MCP_AGENTS, type McpAgentId } from "../../mcp/agents";
import {
  DEFAULT_MCP_PORT,
  isValidMcpPort,
  MCP_ENABLED_PREF,
  MCP_PORT_PREF,
  type McpServiceState,
  type StandaloneMcpService,
} from "../../mcp/standalone";
import { getString, type MessageId } from "../../utils/locale";
import { h } from "../ui/dom";

const ERROR_TEXT: Record<string, MessageId> = {
  failed: "prefs-mcp-agent-failed",
  "not-found": "prefs-mcp-agent-not-found",
  manual: "prefs-mcp-agent-manual",
};

function readPort(): number {
  const value = Zotero.Prefs.get(MCP_PORT_PREF, true);
  return typeof value === "number" ? value : DEFAULT_MCP_PORT;
}

export function createMcpSettings(
  doc: Document,
  service: StandaloneMcpService,
): { element: HTMLElement; dispose(): void } {
  const id = (part: string) => `${config.addonRef}-${part}`;
  const enabled = h(doc, "input", {
    id: id("mcp-enabled"),
    class: "sap-ui-switch",
    role: "switch",
    type: "checkbox",
    change(event) {
      Zotero.Prefs.set(
        MCP_ENABLED_PREF,
        (event.target as HTMLInputElement).checked,
        true,
      );
    },
  });
  const port = h(doc, "input", {
    id: id("mcp-port"),
    class: "sap-ui-field",
    type: "text",
    inputmode: "numeric",
    autocomplete: "off",
  });
  const portError = h(doc, "span", {
    class: "sap-prefs-mcp-inline-error",
    role: "alert",
    hidden: true,
  });
  const address = h(doc, "span", { class: "sap-prefs-mcp-address" });
  const copy = h(
    doc,
    "button",
    {
      type: "button",
      class: "sap-ui-button",
      "data-variant": "quiet",
      "data-action": "copy-mcp-address",
      "aria-label": getString("prefs-mcp-copy"),
      click: () =>
        Zotero.Utilities.Internal.copyTextToClipboard(
          address.textContent ?? "",
        ),
    },
    getString("prefs-mcp-copy"),
  );
  const serverError = h(doc, "div", {
    class: "sap-ui-error sap-prefs-mcp-error",
    role: "alert",
    hidden: true,
  });
  const agentRows = new Map<
    McpAgentId,
    {
      toggle: HTMLInputElement;
      error: HTMLElement;
      retry: HTMLButtonElement;
    }
  >();

  function validatePort() {
    const value = port.value.trim();
    const parsed = /^\d+$/.test(value) ? Number(value) : NaN;
    if (!isValidMcpPort(parsed)) {
      port.value = String(readPort());
      port.setAttribute("aria-invalid", "true");
      portError.textContent = getString("prefs-mcp-port-invalid");
      portError.hidden = false;
      return;
    }
    port.removeAttribute("aria-invalid");
    portError.hidden = true;
    if (parsed !== readPort()) {
      Zotero.Prefs.set(MCP_PORT_PREF, parsed, true);
      renderAddress();
    }
  }
  port.addEventListener("blur", validatePort);
  port.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key === "Enter") {
      event.preventDefault();
      validatePort();
    }
  });

  function renderAddress() {
    const runningPort = service.getState().server.port;
    const shownPort = runningPort ?? readPort();
    address.textContent = `http://127.0.0.1:${shownPort}/mcp`;
  }

  function renderState(state: McpServiceState) {
    enabled.checked = Zotero.Prefs.get(MCP_ENABLED_PREF, true) === true;
    if (doc.activeElement !== port || state.server.error === "port-unavailable")
      port.value = String(readPort());
    renderAddress();
    const errorKey = state.server.error
      ? state.server.error === "port-unavailable"
        ? "prefs-mcp-port-unavailable"
        : "prefs-mcp-stopped"
      : null;
    serverError.hidden = errorKey === null;
    serverError.textContent = errorKey ? getString(errorKey) : "";
    for (const [agentId, row] of agentRows) {
      const agent = state.agents[agentId];
      row.toggle.checked = agent.selected;
      row.toggle.disabled = !state.server.running || agent.busy;
      row.error.hidden = agent.error === null;
      row.error.textContent = agent.error
        ? getString(ERROR_TEXT[agent.error])
        : "";
      row.retry.hidden =
        agent.error === null || agent.error === "manual" || agent.busy;
      row.retry.disabled = agent.busy;
    }
  }

  const agentElements = MCP_AGENTS.flatMap((agent) => {
    const toggle = h(doc, "input", {
      id: id(`mcp-agent-${agent.id}`),
      class: "sap-ui-switch",
      role: "switch",
      type: "checkbox",
      "data-mcp-agent": agent.id,
      change(event) {
        void service.toggleAgent(
          agent.id,
          (event.target as HTMLInputElement).checked,
        );
      },
    });
    const error = h(doc, "span", {
      class: "sap-prefs-mcp-agent-error",
      hidden: true,
    });
    const retry = h(
      doc,
      "button",
      {
        type: "button",
        class: "sap-ui-button",
        "data-variant": "quiet",
        "data-mcp-retry": agent.id,
        hidden: true,
        click: () => void service.retryAgent(agent.id),
      },
      getString("prefs-mcp-agent-retry"),
    );
    agentRows.set(agent.id, { toggle, error, retry });
    return [
      h(
        doc,
        "div",
        { class: "sap-ui-list-row sap-prefs-mcp-agent" },
        h(
          doc,
          "label",
          { for: toggle.id, class: "sap-prefs-mcp-agent-name" },
          agent.name,
        ),
        toggle,
        h(doc, "div", { class: "sap-prefs-mcp-agent-status" }, error, retry),
      ),
    ];
  });

  const element = h(
    doc,
    "section",
    {
      class: "sap-prefs-section",
      "aria-labelledby": id("mcp-heading"),
    },
    h(
      doc,
      "h2",
      { class: "sap-prefs-heading", id: id("mcp-heading") },
      getString("prefs-mcp-heading"),
    ),
    h(
      doc,
      "div",
      { class: "sap-ui-panel sap-prefs-list" },
      h(
        doc,
        "div",
        { class: "sap-ui-list-row sap-prefs-option" },
        h(doc, "label", { for: enabled.id }, getString("prefs-mcp-enable")),
        enabled,
      ),
      h(
        doc,
        "div",
        { class: "sap-prefs-mcp-port sap-ui-list-row sap-prefs-option" },
        h(doc, "label", { for: port.id }, getString("prefs-mcp-port")),
        h(doc, "div", { class: "sap-prefs-option-actions" }, portError, port),
      ),
      h(
        doc,
        "div",
        { class: "sap-ui-list-row sap-prefs-option" },
        h(doc, "span", {}, getString("prefs-mcp-address")),
        h(doc, "div", { class: "sap-prefs-option-actions" }, address, copy),
      ),
      ...agentElements,
    ),
    serverError,
  );

  const unsubscribe = service.subscribe(renderState);
  const enabledObserver = Zotero.Prefs.registerObserver(
    MCP_ENABLED_PREF,
    () => renderState(service.getState()),
    true,
  );
  const portObserver = Zotero.Prefs.registerObserver(
    MCP_PORT_PREF,
    () => renderState(service.getState()),
    true,
  );
  renderState(service.getState());

  return {
    element,
    dispose() {
      unsubscribe();
      Zotero.Prefs.unregisterObserver(enabledObserver);
      Zotero.Prefs.unregisterObserver(portObserver);
    },
  };
}
