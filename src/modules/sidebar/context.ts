import { FileText, MessageSquareText, X } from "lucide";
import {
  isImageSelection,
  MAX_TURN_IMAGES,
  type ChatSelection,
  type ImageSelection,
} from "../../chat/transcript";
import {
  createPaperContext,
  readActivePaperSelection,
  type SelectedText,
} from "../../context/paper";
import { capturePdfImage } from "../../context/paper-image";
import { logWarn } from "../../utils/log";
import { getString } from "../../utils/locale";
import type { AnnotationSource } from "../marginalia/annotation";
import { h, iconButton, lucideIcon } from "../ui/dom";

export function createContextView(
  doc: Document,
  onAttach?: () => void,
  library = false,
  onAskPassage?: (selection: SelectedText, source?: AnnotationSource) => void,
) {
  const title = h(doc, "span", { class: "sap-context-title" });
  const element = h(
    doc,
    "div",
    { class: "sap-chat-context sap-context-paper", hidden: true },
    lucideIcon(doc, FileText, 15),
    title,
  );
  const attached = h(doc, "div", {
    class: "sap-context-attached",
    hidden: true,
  });
  const warning = h(
    doc,
    "div",
    { class: "sap-image-warning", role: "status", hidden: true },
    getString("context-image-unsupported"),
  );
  const attachments = h(doc, "div", { hidden: true }, attached, warning);
  let unsupported = false;
  let capture: AbortController | undefined;
  let updateControls: ((enabled: boolean, busy: boolean) => void) | undefined;
  const selections = new Map<number, ChatSelection>();
  let nextId = 0;
  const tracker = library
    ? null
    : createPaperContext(
        doc.defaultView!,
        render,
        onAskPassage ?? attach,
        getString("context-add-selection"),
        Boolean(onAskPassage),
        (attachment, annotation) => void attachImage(attachment, annotation),
      );

  function imageCount() {
    return Array.from(selections.values()).filter(isImageSelection).length;
  }

  function updateImages(hasPdf = Boolean(tracker?.read()?.attachment)) {
    const count = imageCount();
    warning.hidden = !unsupported || !count;
    updateControls?.(
      hasPdf && count < MAX_TURN_IMAGES && !capture,
      Boolean(capture),
    );
  }

  async function attachImage(
    attachment: Zotero.Item,
    target: number | Zotero.Item,
  ) {
    if (capture || imageCount() >= MAX_TURN_IMAGES) {
      onAttach?.();
      return;
    }
    const controller = new doc.defaultView!.AbortController();
    capture = controller;
    updateImages();
    try {
      const image = await capturePdfImage(
        attachment,
        target,
        controller.signal,
      );
      if (!controller.signal.aborted) attach(image);
    } catch (error) {
      if (!controller.signal.aborted)
        logWarn("Could not attach PDF image", error);
    } finally {
      if (capture === controller) {
        capture = undefined;
        updateImages();
      }
    }
  }

  function render() {
    const current = tracker?.read();
    updateImages(Boolean(current?.attachment));
    const items = current ? undefined : tracker?.readTagItems();
    element.hidden = !current && !items;
    title.textContent =
      current?.title ??
      (items
        ? getString("context-selected-items", { count: items.length })
        : "");
    title.title = items?.map((item) => item.title).join("\n") ?? "";
  }

  function renderAttachments() {
    attachments.hidden = attached.hidden = selections.size === 0;
    updateImages();
    attached.replaceChildren(
      ...Array.from(selections, ([id, selection], index) => {
        const origin = selectionSource(selection);
        const comment = "comment" in selection ? selection.comment : undefined;
        const image = isImageSelection(selection);
        const label = image
          ? imagePage(selection)
          : getString("context-selection-number", {
              number: index + 1,
            });
        const remove = iconButton(
          doc,
          getString(
            image ? "context-remove-image" : "context-remove-selection",
          ),
          X,
          () => {
            selections.delete(id);
            renderAttachments();
            const buttons =
              attached.querySelectorAll<HTMLButtonElement>("button");
            const next = buttons[Math.min(index, buttons.length - 1)];
            (
              next ??
              attachments.parentElement?.querySelector<HTMLTextAreaElement>(
                "textarea",
              )
            )?.focus();
          },
          "sap-chat-button sap-icon-button sap-context-remove",
        );
        if (image)
          return h(
            doc,
            "div",
            { class: "sap-context-image", title: origin },
            imageThumbnail(doc, selection),
            h(doc, "span", {}, label),
            remove,
          );
        return h(
          doc,
          "div",
          {
            class: "sap-context-quote",
            title: [origin, selection.text, comment].filter(Boolean).join("\n"),
          },
          h(
            doc,
            "div",
            { class: "sap-context-quote-text" },
            [selection.text, comment].filter(Boolean).join("\n"),
          ),
          h(
            doc,
            "div",
            { class: "sap-context-quote-footer" },
            lucideIcon(doc, MessageSquareText, 13),
            h(
              doc,
              "span",
              { class: "sap-context-quote-label", title: label },
              label,
            ),
            remove,
          ),
        );
      }),
    );
  }

  function attach(selection: ChatSelection) {
    if (isImageSelection(selection) && imageCount() >= MAX_TURN_IMAGES) return;
    if (
      Array.from(selections.values()).some((existing) => {
        if (isImageSelection(selection))
          return (
            isImageSelection(existing) &&
            existing.libraryID === selection.libraryID &&
            existing.attachmentKey === selection.attachmentKey &&
            existing.pageIndex === selection.pageIndex &&
            existing.annotationKey === selection.annotationKey &&
            existing.rect?.join(",") === selection.rect?.join(",")
          );
        if (isImageSelection(existing) || existing.text !== selection.text)
          return false;
        if ("answerId" in existing) {
          return (
            "answerId" in selection && existing.answerId === selection.answerId
          );
        }
        return (
          !("answerId" in selection) &&
          existing.libraryID === selection.libraryID &&
          existing.attachmentKey === selection.attachmentKey &&
          existing.pageIndex === selection.pageIndex
        );
      })
    ) {
      if (isImageSelection(selection)) onAttach?.();
      return;
    }
    selections.set(++nextId, selection);
    renderAttachments();
    onAttach?.();
  }

  return {
    element,
    attachments,
    bindImageControls(update: NonNullable<typeof updateControls>) {
      updateControls = update;
      updateImages();
    },
    setImageUnsupported(value: boolean) {
      if (unsupported === value) return;
      unsupported = value;
      warning.hidden = !unsupported || !imageCount();
    },
    attachPage() {
      const source = tracker?.read()?.attachment;
      if (!source) return;
      const attachment = Zotero.Items.get(source.itemID);
      if (attachment && attachment.key === source.itemKey)
        void attachImage(attachment, source.pageIndex ?? 0);
    },
    attach,
    setVisible(visible: boolean) {
      tracker?.setVisible(visible);
      if (visible) render();
    },
    snapshot() {
      return {
        paper: tracker?.read(),
        tagItems: tracker?.readTagItems(),
        selections: Array.from(selections.values()),
        readSelection:
          tracker?.readSelection ??
          (() => {
            const main = Zotero.getMainWindow();
            return main && readActivePaperSelection(main);
          }),
      };
    },
    consume(sent: readonly ChatSelection[]) {
      for (const [id, selection] of selections)
        if (sent.includes(selection)) selections.delete(id);
      renderAttachments();
    },
    clear() {
      capture?.abort();
      capture = undefined;
      selections.clear();
      renderAttachments();
    },
    destroy() {
      capture?.abort();
      capture = undefined;
      tracker?.dispose();
    },
  };
}

export function selectionSource(selection: ChatSelection) {
  if ("answerId" in selection) return undefined;
  const page =
    selection.pageLabel ??
    (selection.pageIndex === undefined
      ? undefined
      : String(selection.pageIndex + 1));
  return page
    ? getString("context-selection-source", {
        title: selection.itemTitle,
        page,
      })
    : selection.itemTitle;
}

export function imagePage(image: ImageSelection) {
  return getString("context-image-page", {
    page: image.pageLabel || String(image.pageIndex + 1),
  });
}

export function imageThumbnail(doc: Document, image: ImageSelection) {
  return h(doc, "img", {
    src: `data:${image.mimeType};base64,${image.data}`,
    alt: selectionSource(image),
  });
}
