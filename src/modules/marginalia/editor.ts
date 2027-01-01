import { formatError, UserError } from "../../utils/errors";
import { getString } from "../../utils/locale";
import { logError } from "../../utils/log";
import { h } from "../ui/dom";
import { dismissOnEscape } from "../ui/overlay";
import { ensureUIStyles } from "../ui/styles";
import {
  readAnnotationTarget,
  saveAnnotationComment,
  type AnnotationSource,
} from "./annotation";

const DRAFT_STYLES = `
.sap-annotation-draft:popover-open {
  display: grid;
  gap: var(--sap-ui-space-3);
  padding: var(--sap-ui-space-4);
  overflow: auto;
}
.sap-annotation-draft small, .sap-annotation-draft blockquote {
  overflow-wrap: anywhere;
}
.sap-annotation-draft blockquote {
  margin: 0;
  max-height: 4.5em;
  overflow: auto;
  padding-inline-start: var(--sap-ui-space-3);
  border-inline-start: 2px solid var(--sap-ui-border);
}
.sap-annotation-draft textarea {
  min-width: 0;
  resize: vertical;
}
`;

export async function openAnnotationDraft(
  source: AnnotationSource,
  text: string,
  anchor: HTMLElement,
  options: {
    label?: string;
    mode?: "append" | "replace";
    onSaved?(item: Zotero.Item): void;
  } = {},
): Promise<void> {
  const doc = anchor.ownerDocument;
  const window = doc?.defaultView;
  if (!doc || !window || !anchor.isConnected) return;
  const previous = doc.querySelector<HTMLFormElement>(".sap-annotation-draft");
  if (previous?.getAttribute("aria-busy") === "true") return;
  previous?.hidePopover();
  const releaseUIStyles = ensureUIStyles(doc);
  const label = getString("marginalia-comment");
  const title = options.label ?? label;
  const input = h(doc, "textarea", {
    rows: 5,
    class: "sap-ui-field",
    "aria-label": label,
  });
  input.value = text;
  const quote = h(doc, "blockquote", {}, source.text);
  const feedback = h(doc, "div", {
    class: "sap-ui-error",
    role: "alert",
    hidden: true,
  });
  const save = h(
    doc,
    "button",
    {
      class: "sap-ui-button",
      "data-variant": "primary",
      type: "submit",
      disabled: true,
    },
    getString("prefs-agent-save"),
  );
  const cancel = h(
    doc,
    "button",
    { class: "sap-ui-button", type: "button", click: () => close(true) },
    getString("prefs-agent-cancel"),
  );
  const draft = h(
    doc,
    "form",
    {
      class: "sap-ui sap-ui-popover sap-annotation-draft",
      popover: "auto",
      role: "dialog",
      "aria-label": title,
    },
    h(doc, "strong", {}, title),
    h(
      doc,
      "small",
      {},
      getString("context-selection-source", {
        title: source.itemTitle,
        page: source.pageLabel,
      }),
    ),
    quote,
    input,
    feedback,
    h(doc, "div", { class: "sap-ui-dialog-actions" }, cancel, save),
  );
  const { left, top, bottom } = anchor.getBoundingClientRect();
  const width = Math.max(1, Math.min(360, window.innerWidth - 16));
  const draftTop =
    bottom <= window.innerHeight - 300 ? bottom + 6 : Math.max(8, top - 300);
  Object.assign(draft.style, {
    position: "fixed",
    inset: "auto",
    margin: "0",
    boxSizing: "border-box",
    left: `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`,
    top: `${draftTop}px`,
    width: `${width}px`,
    maxHeight: `${Math.max(1, window.innerHeight - draftTop - 8)}px`,
  });
  draft.append(h(doc, "style", {}, DRAFT_STYLES));
  let closed = false;
  function close(restoreFocus = false) {
    if (closed) return;
    closed = true;
    draft.remove();
    releaseUIStyles();
    if (restoreFocus && anchor.isConnected) anchor.focus();
  }
  dismissOnEscape(draft, () => close(true));
  draft.addEventListener("toggle", () => {
    if (!draft.matches(":popover-open")) close();
  });
  let before = "";
  function report(error: unknown) {
    feedback.textContent =
      error instanceof UserError
        ? formatError(error)
        : getString("marginalia-save-failed");
    feedback.hidden = false;
    if (!(error instanceof UserError))
      logError("Could not save Zotero annotation comment", error);
  }
  draft.addEventListener("submit", (event) => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    cancel.disabled = true;
    input.readOnly = true;
    draft.setAttribute("aria-busy", "true");
    void saveAnnotationComment(source, input.value, before).then(
      (item) => {
        close(true);
        options.onSaved?.(item);
      },
      (error) => {
        report(error);
        save.disabled = false;
        cancel.disabled = false;
        input.readOnly = false;
        draft.removeAttribute("aria-busy");
      },
    );
  });
  input.readOnly = true;
  (doc.body ?? doc.documentElement)?.append(draft);
  draft.showPopover();
  try {
    const target = await readAnnotationTarget(source);
    if (!draft.matches(":popover-open")) return;
    before = target.comment;
    input.value =
      options.mode === "replace"
        ? text
        : [before, text].filter(Boolean).join("\n\n");
    if (!target.editable) throw new UserError("marginalia-target-read-only");
    input.readOnly = false;
    save.disabled = false;
    input.focus();
  } catch (error) {
    if (draft.isConnected) report(error);
  }
}
