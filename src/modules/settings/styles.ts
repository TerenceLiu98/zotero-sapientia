/** Layout for the Settings host. Controls use the shared UI styles. */
export const SETTINGS_STYLES = `
.sap-prefs {
  container-type: inline-size;
  max-width: 560px;
}
#prefs-content:has(> .pane-container:not([hidden]) .sap-prefs) {
  scrollbar-width: none;
}
.sap-prefs-section { margin-block-start: var(--sap-ui-space-5); }
.sap-prefs-heading {
  display: block;
  margin: 0 0 var(--sap-ui-space-2);
  font-size: inherit;
  font-weight: 600;
}
.sap-prefs-list { display: flex; flex-direction: column; }
.sap-prefs-list > * + * { border-block-start: 1px solid var(--sap-ui-border); }
.sap-prefs-option {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr);
  align-items: center;
  gap: var(--sap-ui-space-3);
  min-height: 42px;
  padding: var(--sap-ui-space-2) var(--sap-ui-space-3);
}
.sap-prefs-option label { overflow-wrap: anywhere; }
.sap-prefs-option .sap-ui-switch { justify-self: end; }
.sap-prefs-option-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: var(--sap-ui-space-1);
  min-width: 0;
}
.sap-prefs-option-actions button:first-child {
  min-width: 0;
  overflow-wrap: anywhere;
}
.sap-prefs-option-multiline textarea {
  width: 100%;
  resize: vertical;
}
.sap-prefs-row {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) auto auto;
  align-items: center;
  gap: var(--sap-ui-space-2);
  min-height: 53px;
  padding: var(--sap-ui-space-2) var(--sap-ui-space-3);
}
.sap-prefs-library-model > .sap-prefs-row {
  grid-template-columns: 32px minmax(0, 1fr) auto;
}
.sap-prefs-agent-icon {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--sap-ui-border);
  border-radius: var(--sap-ui-radius-control);
  color: var(--sap-ui-muted);
}
.sap-prefs-agent-icon img { display: block; object-fit: contain; }
.sap-prefs-row-label {
  display: grid;
  gap: var(--sap-ui-space-1);
  min-width: 0;
}
.sap-prefs-row-name {
  overflow-wrap: anywhere;
  font-weight: 600;
}
.sap-prefs-row-command {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--sap-ui-muted);
  font-size: var(--sap-ui-text-small);
}
.sap-prefs-empty {
  padding: var(--sap-ui-space-2) var(--sap-ui-space-3);
  color: var(--sap-ui-muted);
}
.sap-prefs-mcp-port .sap-prefs-option-actions { flex-wrap: wrap; }
.sap-prefs-mcp-port input { inline-size: 96px; }
.sap-prefs-mcp-address {
  min-width: 0;
  overflow-wrap: anywhere;
  text-align: end;
  font: var(--sap-ui-text-small)/1.4 var(--sap-ui-mono);
}
.sap-prefs-mcp-agent {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--sap-ui-space-2) var(--sap-ui-space-3);
  min-height: 42px;
  padding: var(--sap-ui-space-2) var(--sap-ui-space-3);
}
.sap-prefs-mcp-agent .sap-ui-switch { justify-self: end; }
.sap-prefs-mcp-agent-status {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sap-ui-space-2);
}
.sap-prefs-mcp-agent-status > [hidden] { display: none; }
.sap-prefs-mcp-agent-error, .sap-prefs-mcp-inline-error {
  color: var(--sap-ui-danger);
  font-size: var(--sap-ui-text-small);
  overflow-wrap: anywhere;
}
.sap-prefs-mcp-error { margin-block-start: var(--sap-ui-space-3); }
.sap-prefs [data-action="add"] { margin-block-start: var(--sap-ui-space-3); }
.sap-prefs-editor {
  display: flex;
  flex-direction: column;
  gap: var(--sap-ui-space-2);
  margin-block-start: var(--sap-ui-space-2);
  padding: var(--sap-ui-space-3);
}
:is(.sap-prefs-entry, .sap-prefs-library-model) > .sap-prefs-editor {
  margin-block-start: 0;
  border-width: 1px 0 0;
  border-radius: 0;
}
.sap-prefs-field {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr);
  align-items: center;
  gap: var(--sap-ui-space-2);
}
.sap-prefs-field-label {
  text-align: end;
  overflow-wrap: anywhere;
}
.sap-prefs-field input { width: 100%; }
.sap-prefs-env-field, .sap-prefs-env {
  display: flex;
  flex-direction: column;
  gap: var(--sap-ui-space-1);
  min-width: 0;
}
.sap-prefs-env-field { align-items: flex-start; }
.sap-prefs-env { width: 100%; }
.sap-prefs-env-row {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) auto;
  align-items: center;
  gap: var(--sap-ui-space-1);
}
.sap-prefs-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sap-ui-space-2);
}
.sap-prefs-discard { margin-inline-start: auto; }
.sap-prefs-select-field {
  display: flex;
  align-items: center;
  gap: var(--sap-ui-space-2);
  min-width: 0;
}
.sap-prefs-select-field select { min-width: 0; flex: 1; }
@container (max-width: 340px) {
  .sap-prefs-field, .sap-prefs-option-multiline {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--sap-ui-space-1);
  }
  .sap-prefs-field-label { text-align: start; }
}
`;
