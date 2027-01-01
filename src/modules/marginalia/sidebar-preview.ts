import {
  BriefcaseBusiness,
  ChevronDown,
  ChevronUp,
  Expand,
  ListMinus,
  MessageSquareText,
  Pencil,
  Sparkles,
} from "lucide";
import { formatError, UserError } from "../../utils/errors";
import { getString } from "../../utils/locale";
import { logWarn } from "../../utils/log";
import { h, iconButton, lucideIcon, setIconButton } from "../ui/dom";
import { markdownFragment, PDF_LINK, WEB_LINK } from "../ui/markdown";
import { dismissOnEscape, menuNavigation } from "../ui/overlay";
import {
  canEditAnnotation,
  captureStoredAnnotation,
  type AnnotationSource,
} from "./annotation";
import { openAnnotationDraft } from "./editor";
import { SIDEBAR_PREVIEW_STYLES } from "./sidebar-preview-styles";

type Rewrite = "concise" | "polish" | "expand";

interface SidebarActions {
  ask(reader: _ZoteroTypes.ReaderInstance, source: AnnotationSource): void;
  rewrite(
    annotation: Zotero.Item,
    draft: string,
    action: Rewrite,
    signal: AbortSignal,
  ): Promise<string>;
}

const nativeRow = "[data-sidebar-annotation-id]";

export function createSidebarPreview(
  doc: Document,
  reader: _ZoteroTypes.ReaderInstance,
  actions: SidebarActions,
  schedule: () => void,
) {
  const style = h(doc, "style", {}, SIDEBAR_PREVIEW_STYLES);
  doc.head?.append(style);
  const mounted = new Map<
    HTMLElement,
    ReturnType<typeof mountRow> | ReturnType<typeof mountAskFooter>
  >();

  function ask(annotation: Zotero.Item) {
    if (annotation.deleted) return;
    const source = captureStoredAnnotation(annotation);
    if (source) actions.ask(reader, source);
  }

  function refresh(enhanced: boolean) {
    const rows = doc.querySelectorAll<HTMLElement>(
      `#sidebarContent ${nativeRow}`,
    );
    const items = new Map(
      reader._item.getAnnotations().map((item) => [item.key, item]),
    );
    for (const [row, entry] of mounted) {
      if (row.isConnected && row.contains(entry.element)) continue;
      entry.destroy();
      mounted.delete(row);
    }
    for (const row of Array.from<HTMLElement>(rows)) {
      const item = items.get(row.dataset.sidebarAnnotationId ?? "");
      const card = row.querySelector<HTMLElement>(".preview");
      const comment = row.querySelector<HTMLElement>(".preview > .comment");
      const available = item && !item.deleted;
      const showComment =
        available &&
        enhanced &&
        comment &&
        Boolean(item.annotationComment?.trim());
      const canAsk = Boolean(available && captureStoredAnnotation(item));
      let entry = mounted.get(row);
      if (
        entry &&
        (!card ||
          (!showComment && !canAsk) ||
          entry.enhanced !== Boolean(showComment))
      ) {
        entry.destroy();
        mounted.delete(row);
        entry = undefined;
      }
      if (!available || !card || (!showComment && !canAsk)) continue;
      if (!entry) {
        entry =
          showComment && comment
            ? mountRow(doc, row, comment, item, actions, ask, schedule)
            : mountAskFooter(doc, card, item, ask);
        mounted.set(row, entry);
      }
      entry.render(item, canAsk);
    }
  }

  return {
    refresh,
    destroy() {
      for (const entry of mounted.values()) entry.destroy();
      mounted.clear();
      style.remove();
    },
  };
}

function askButton(doc: Document, ask: () => void) {
  const button = iconButton(
    doc,
    getString("context-add-selection"),
    MessageSquareText,
    ask,
    "sap-marginalia-preview-ask",
  );
  button.dataset.tabstop = "1";
  button.addEventListener("click", (event) => event.stopPropagation());
  return button;
}

function mountAskFooter(
  doc: Document,
  card: HTMLElement,
  item: Zotero.Item,
  ask: (annotation: Zotero.Item) => void,
) {
  let current = item;
  const element = h(
    doc,
    "div",
    {
      class: "sap-ui sap-marginalia-preview-controls sap-marginalia-ask-footer",
    },
    askButton(doc, () => ask(current)),
  );
  return {
    enhanced: false,
    element,
    render(annotation: Zotero.Item) {
      current = annotation;
      const tags = card.querySelector(":scope > .tags");
      if (element.parentElement !== card || element.nextElementSibling !== tags)
        card.insertBefore(element, tags);
    },
    destroy() {
      element.remove();
    },
  };
}

function mountRow(
  doc: Document,
  row: HTMLElement,
  comment: HTMLElement,
  item: Zotero.Item,
  actions: SidebarActions,
  askAnnotation: (annotation: Zotero.Item) => void,
  schedule: () => void,
) {
  const window = doc.defaultView!;
  let current = item;
  let raw: string | undefined;
  let expanded = false;
  let pendingFocus = false;
  let timer: number | undefined;
  let pendingRewrite: AbortController | undefined;

  const rendered = h(doc, "div", {
    class: "sap-marginalia-rendered-comment",
    id: `sap-marginalia-preview-${item.key}`,
  });
  const error = h(doc, "div", {
    class: "sap-ui-error",
    role: "status",
    hidden: true,
  });
  const disclosure = iconButton(
    doc,
    getString("marginalia-reader-expand-card"),
    ChevronDown,
    () => {
      expanded = !expanded;
      element.dataset.expanded = String(expanded);
      disclosure.setAttribute("aria-expanded", String(expanded));
      setIconButton(
        disclosure,
        getString(
          expanded
            ? "marginalia-reader-collapse-card"
            : "marginalia-reader-expand-card",
        ),
        expanded ? ChevronUp : ChevronDown,
      );
      schedule();
    },
    "sap-marginalia-preview-toggle",
  );
  disclosure.setAttribute("aria-controls", rendered.id);
  disclosure.setAttribute("aria-expanded", "false");
  const edit = iconButton(
    doc,
    getString("marginalia-reader-edit"),
    Pencil,
    requestEdit,
    "sap-marginalia-preview-edit",
  );
  const ai = iconButton(
    doc,
    getString("marginalia-reader-ai"),
    Sparkles,
    showMenu,
    "sap-marginalia-preview-ai",
  );
  const ask = askButton(doc, () => askAnnotation(current));
  for (const button of [disclosure, edit, ai])
    button.setAttribute("data-tabstop", "1");
  const menu = h(doc, "div", {
    popover: "auto",
    class: "sap-ui-popover sap-marginalia-rewrite-menu",
    role: "menu",
    id: `${rendered.id}-rewrite`,
  });
  ai.setAttribute("aria-haspopup", "menu");
  ai.setAttribute("aria-controls", menu.id);
  ai.setAttribute("aria-expanded", "false");
  const choices = [
    ["concise", "marginalia-reader-concise", ListMinus],
    ["polish", "marginalia-reader-polish", BriefcaseBusiness],
    ["expand", "marginalia-reader-expand", Expand],
  ] as const;
  for (const [action, label, icon] of choices) {
    menu.append(
      h(
        doc,
        "button",
        {
          type: "button",
          role: "menuitem",
          class: "sap-ui-button sap-ui-list-row",
          "data-variant": "quiet",
          click: () => {
            menu.hidePopover();
            ai.focus();
            void rewrite(action);
          },
        },
        lucideIcon(doc, icon, 14),
        getString(label),
      ),
    );
  }
  menuNavigation(menu);
  dismissOnEscape(menu, () => {
    menu.hidePopover();
    ai.focus();
  });
  menu.addEventListener("toggle", () =>
    ai.setAttribute("aria-expanded", String(menu.matches(":popover-open"))),
  );

  const controls = h(
    doc,
    "div",
    { class: "sap-marginalia-preview-controls" },
    disclosure,
    edit,
    ask,
    ai,
  );
  controls.addEventListener("click", (event) => event.stopPropagation());
  const element = h(
    doc,
    "div",
    {
      class: "sap-ui sap-marginalia-preview",
      "data-expanded": "false",
    },
    rendered,
    controls,
    error,
    menu,
  );
  comment.prepend(element);
  comment.addEventListener("focusin", updateEditor);
  comment.addEventListener("focusout", updateEditor);
  showEditor(doc.activeElement);
  schedule();

  function showEditor(target: Node | null) {
    const editor = comment.querySelector(":scope > .expandable-editor");
    element.toggleAttribute("data-editing", editor?.contains(target) === true);
  }

  function updateEditor(event: FocusEvent) {
    showEditor(
      (event.type === "focusin"
        ? event.target
        : event.relatedTarget) as Node | null,
    );
    schedule();
  }

  function focusEditor() {
    const editor = comment.querySelector<HTMLElement>(
      '.editor .content[contenteditable="true"]',
    );
    if (!pendingFocus || !editor) return;
    pendingFocus = false;
    editor.focus();
    showEditor(doc.activeElement);
    schedule();
  }

  function requestEdit() {
    pendingFocus = true;
    if (!comment.querySelector('.editor .content[contenteditable="true"]'))
      comment.click();
    focusEditor();
    if (!pendingFocus || timer !== undefined) return;
    timer = window.requestAnimationFrame(() => {
      timer = undefined;
      focusEditor();
    });
  }

  function showMenu() {
    if (menu.matches(":popover-open")) {
      menu.hidePopover();
      return;
    }
    const bounds = ai.getBoundingClientRect();
    menu.style.left = `${Math.max(8, bounds.right - 168)}px`;
    menu.style.top = `${Math.max(8, Math.min(window.innerHeight - 112, bounds.bottom))}px`;
    menu.showPopover();
    menu.querySelector<HTMLButtonElement>("button")?.focus();
  }

  async function rewrite(action: Rewrite) {
    const source = captureStoredAnnotation(current);
    if (!source || pendingRewrite) return;
    const controller = new AbortController();
    pendingRewrite = controller;
    ai.disabled = true;
    error.hidden = true;
    ai.setAttribute("aria-busy", "true");
    try {
      const result = await actions.rewrite(
        current,
        source.comment,
        action,
        controller.signal,
      );
      if (controller.signal.aborted || !element.isConnected) return;
      if ((current.annotationComment || "") !== source.comment)
        throw new UserError("marginalia-reader-comment-changed");
      await openAnnotationDraft(source, result, ai, { mode: "replace" });
    } catch (cause) {
      if (controller.signal.aborted) return;
      logWarn("Could not rewrite a marginal comment", cause);
      error.textContent =
        cause instanceof UserError
          ? formatError(cause)
          : getString("marginalia-reader-rewrite-error");
      error.hidden = false;
      schedule();
    } finally {
      ai.disabled = false;
      ai.removeAttribute("aria-busy");
      pendingRewrite = undefined;
    }
  }

  return {
    enhanced: true,
    element,
    render(annotation: Zotero.Item, canAsk: boolean) {
      current = annotation;
      ask.hidden = !canAsk;
      edit.hidden = Boolean(row.querySelector(".preview.read-only"));
      ai.hidden =
        edit.hidden ||
        !canEditAnnotation(annotation) ||
        !annotation.annotationText?.trim();
      edit.classList.toggle("hidden", Boolean(edit.hidden));
      ai.classList.toggle("hidden", Boolean(ai.hidden));
      const value = annotation.annotationComment || "";
      if (raw !== value) {
        raw = value;
        const fragment = markdownFragment(doc, value);
        for (const link of fragment.querySelectorAll("a[data-sap-href]")) {
          const url = link.getAttribute("data-sap-href") ?? "";
          link.removeAttribute("data-sap-href");
          const pdf = PDF_LINK.test(url);
          if (!pdf && !WEB_LINK.test(url)) continue;
          link.setAttribute("href", url);
          link.addEventListener("click", (event: Event) => {
            event.preventDefault();
            event.stopPropagation();
            if (pdf) Zotero.getMainWindow()?.ZoteroPane.loadURI(url);
            else Zotero.launchURL(url);
          });
        }
        rendered.replaceChildren(fragment);
        schedule();
      }
      focusEditor();
      showEditor(doc.activeElement);
    },
    destroy() {
      pendingRewrite?.abort();
      if (timer !== undefined) window.cancelAnimationFrame(timer);
      comment.removeEventListener("focusin", updateEditor);
      comment.removeEventListener("focusout", updateEditor);
      element.remove();
    },
  };
}
