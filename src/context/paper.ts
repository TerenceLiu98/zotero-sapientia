import { config } from "../../package.json";
import {
  captureAnnotationSource,
  type AnnotationSource,
} from "../modules/marginalia/annotation";
import { getString } from "../utils/locale";

export interface PaperAttachment {
  itemID: number;
  itemKey: string;
  uri: string;
  pageIndex?: number;
  pageLabel?: string;
}

export interface AttachmentTarget {
  attachmentKey?: string;
  attachmentID?: number;
}

export interface PaperContext {
  itemID: number;
  itemKey: string;
  libraryID: number;
  itemType: string;
  title: string;
  authors: string[];
  abstract: string;
  doi: string;
  year: string;
  publicationTitle: string;
  dateAdded: string;
  dateModified: string;
  url: string;
  attachment?: PaperAttachment;
  attachments?: PaperAttachment[];
}

export interface SelectedText {
  text: string;
  itemTitle: string;
  itemKey: string;
  libraryID: number;
  attachmentKey: string;
  pageIndex?: number;
  pageLabel?: string;
  uri: string;
  comment?: string;
}

type Reader = _ZoteroTypes.ReaderInstance;
type ReaderState = Reader["_internalReader"]["_state"];
type Selection = {
  text?: string;
  pageLabel?: string;
  position?: { pageIndex?: number };
  comment?: string;
};

// These two fields exist in Zotero 10's PDF reader state and are missing from zotero-types.
type PdfReaderState = ReaderState & {
  primaryViewSelectionPopup?: { annotation?: Selection };
  secondaryViewSelectionPopup?: { annotation?: Selection };
};
function readerState(reader: Reader) {
  return reader._internalReader?._state as PdfReaderState | undefined;
}

export function pdfURI(attachment: Zotero.Item): string {
  const { libraryID, key } = attachment;
  const library =
    libraryID === Zotero.Libraries.userLibraryID
      ? "library"
      : `groups/${Zotero.Groups.getGroupIDFromLibraryID(libraryID)}`;
  return `zotero://open-pdf/${library}/items/${key}`;
}

export function paperAttachments(item: Zotero.Item): Zotero.Item[] {
  if (item.isPDFAttachment()) return [item];
  return Zotero.Items.get(item.getAttachments()).filter(
    (attachment) => !attachment.deleted && attachment.isPDFAttachment(),
  );
}

export function currentAttachment(
  item: Zotero.Item,
  paper: PaperContext | undefined,
  { attachmentKey, attachmentID }: AttachmentTarget = {},
) {
  return paperAttachments(item).find((attachment) => {
    if (attachment.libraryID !== item.libraryID) return false;
    if (attachmentKey === undefined && attachmentID === undefined)
      return (
        !paper ||
        (attachment.id === paper.attachment?.itemID &&
          attachment.key === paper.attachment.itemKey)
      );
    return (
      (attachmentKey === undefined || attachment.key === attachmentKey) &&
      (attachmentID === undefined || attachment.id === attachmentID)
    );
  });
}

export function describeAttachment(attachment: Zotero.Item): PaperAttachment {
  return {
    itemID: attachment.id,
    itemKey: attachment.key,
    uri: pdfURI(attachment),
  };
}

function selectionFrom(
  attachment: Zotero.Item,
  selection: Selection | undefined,
): SelectedText | undefined {
  const text = selection?.text?.trim();
  if (!text) return;
  const item = attachment.parentItem ?? attachment;
  if (attachment.deleted || item.deleted) return;
  const pageIndex = selection?.position?.pageIndex;
  const uri = pdfURI(attachment);
  return {
    text,
    itemTitle: item.getDisplayTitle(),
    itemKey: item.key,
    libraryID: item.libraryID,
    attachmentKey: attachment.key,
    pageIndex,
    pageLabel: selection?.pageLabel || undefined,
    uri: pageIndex === undefined ? uri : `${uri}?page=${pageIndex + 1}`,
    ...(selection?.comment && { comment: selection.comment }),
  };
}

export function selectionFromAnnotation(
  source: AnnotationSource,
): SelectedText | undefined {
  const attachment = Zotero.Items.getByLibraryAndKey(
    source.libraryID,
    source.attachmentKey,
  );
  if (attachment && attachment.isPDFAttachment())
    return selectionFrom(attachment, source);
}

export function paperIdentity(item: Zotero.Item) {
  return { itemID: item.id, itemKey: item.key, libraryID: item.libraryID };
}

export function paperMetadata(item: Zotero.Item) {
  const primaryCreator = Zotero.CreatorTypes.getPrimaryIDForType(
    item.itemTypeID,
  );
  const authors = item
    .getCreators()
    .filter(({ creatorTypeID }) => creatorTypeID === primaryCreator)
    .map(({ firstName, lastName }) =>
      [firstName, lastName].filter(Boolean).join(" "),
    );
  const year = item.getField("year");
  return {
    ...paperIdentity(item),
    itemType: Zotero.ItemTypes.getName(item.itemTypeID),
    title: item.getDisplayTitle(),
    authors,
    abstract: item.getField("abstractNote"),
    doi: item.getField("DOI"),
    year: year === "0000" ? "" : year,
    publicationTitle: item.getField("publicationTitle"),
    dateAdded: Zotero.Date.sqlToISO8601(item.dateAdded),
    dateModified: Zotero.Date.sqlToISO8601(item.dateModified),
    url: item.getField("url"),
  };
}

export type TagItem = ReturnType<typeof paperMetadata>;

export function findTagItem(
  items: readonly TagItem[],
  {
    itemID,
    itemKey,
    libraryID,
  }: Partial<Pick<TagItem, "itemID" | "itemKey" | "libraryID">>,
) {
  if (itemID === undefined && itemKey === undefined) return;
  const matching = items.filter(
    (item) =>
      (itemID === undefined || itemID === item.itemID) &&
      (itemKey === undefined || itemKey === item.itemKey) &&
      (libraryID === undefined || libraryID === item.libraryID),
  );
  if (matching.length === 1) return matching[0];
}

function paperFrom(
  item: Zotero.Item,
  attachment: Zotero.Item | undefined,
  reader: Reader | undefined,
): PaperContext {
  const state = reader && readerState(reader);
  const stats =
    reader?._internalReader?._lastViewPrimary === false
      ? state?.secondaryViewStats
      : state?.primaryViewStats;
  return {
    ...paperMetadata(item),
    attachment: attachment && {
      ...describeAttachment(attachment),
      pageIndex: stats?.pageIndex,
      pageLabel: stats?.pageLabel,
    },
    attachments: paperAttachments(item).map(describeAttachment),
  };
}

function currentSelection(reader: Reader): Selection | undefined {
  const state = readerState(reader);
  const current =
    reader._internalReader?._lastViewPrimary === false
      ? state?.secondaryViewSelectionPopup
      : state?.primaryViewSelectionPopup;
  return current?.annotation?.text?.trim() ? current.annotation : undefined;
}

function activeReader(window: Window): Reader | undefined {
  const tabs = window.Zotero_Tabs;
  return tabs.selectedType === "reader"
    ? Zotero.Reader.getByTabID(tabs.selectedID)
    : undefined;
}

export function readActivePaperSelection(
  window: Window,
): SelectedText | undefined {
  const reader = activeReader(window);
  if (reader?._item?.isPDFAttachment())
    return selectionFrom(reader._item, currentSelection(reader));
}

function activePaperTarget(window: Window) {
  const reader = activeReader(window);
  let item: Zotero.Item | undefined;
  if (reader) {
    item = reader._item;
  } else if (window.Zotero_Tabs.selectedType === "library") {
    const selected = window.ZoteroPane.getSelectedItems();
    if (selected.length === 1) item = selected[0];
  }
  if (!item || item.deleted || item.isFeedItem) return;

  if (item.isPDFAttachment()) {
    const parent = item.parentItem ?? item;
    if (!parent.deleted) {
      return { item: parent, attachment: item, reader };
    }
  } else if (item.isRegularItem()) {
    const [attachment] = paperAttachments(item);
    return { item, attachment };
  }
}

export function readWindowPaper(window: Window): PaperContext | undefined {
  const active = activePaperTarget(window);
  return active && paperFrom(active.item, active.attachment, active.reader);
}

/** The paper open in Zotero's main window, or in a single library selection. */
export function readActivePaper(): PaperContext | undefined {
  const window = Zotero.getMainWindow() as Window | null | undefined;
  return window ? readWindowPaper(window) : undefined;
}

export function isPdfImageTarget(
  attachment: Zotero.Item,
  annotation?: Zotero.Item,
) {
  return (
    attachment.isPDFAttachment() &&
    !attachment.deleted &&
    !attachment.parentItem?.deleted &&
    (!annotation ||
      (annotation.isAnnotation() &&
        annotation.annotationType === "image" &&
        !annotation.deleted &&
        annotation.parentID === attachment.id))
  );
}

export function createPaperContext(
  window: Window,
  onChange: () => void,
  onAttach: (selection: SelectedText, source?: AnnotationSource) => void,
  addToChatLabel: string,
  annotationActions = false,
  onImage?: (attachment: Zotero.Item, annotation: Zotero.Item) => void,
) {
  let timer: number | undefined;
  let disposed = false;
  let previous: string | null | undefined;
  const listeners = [
    window.document.getElementById("zotero-items-tree"),
    window.document.getElementById("zotero-collections-tree"),
  ];

  function read(): PaperContext | undefined {
    return readWindowPaper(window);
  }

  function readTagItems(): TagItem[] | undefined {
    if (window.Zotero_Tabs.selectedType !== "library") return;
    const selected = window.ZoteroPane.getSelectedItems();
    if (selected.length < 2) return;
    const papers = new Set<Zotero.Item>();
    for (const selectedItem of selected) {
      if (selectedItem.deleted) continue;
      const item = selectedItem.isPDFAttachment()
        ? selectedItem.parentItem
        : selectedItem;
      if (item?.isRegularItem() && !item.deleted && !item.isFeedItem)
        papers.add(item);
    }
    if (papers.size > 1) return Array.from(papers, paperMetadata);
  }

  function refresh() {
    if (timer === undefined) return;
    const signature = JSON.stringify(read() ?? readTagItems());
    if (signature !== previous) {
      previous = signature;
      onChange();
    }
  }

  function askButton(
    reader: Reader,
    doc: Document,
    selection: SelectedText,
    source?: AnnotationSource,
  ) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "toolbar-button wide-button";
    button.setAttribute("data-tabstop", "1");
    button.textContent = addToChatLabel;
    button.addEventListener("click", () => {
      if (!disposed && reader === activeReader(window))
        onAttach(selection, source);
    });
    return button;
  }

  const onPopup: _ZoteroTypes.Reader.EventHandler<
    "renderTextSelectionPopup"
  > = ({ reader, doc, params, append }) => {
    if (reader !== activeReader(window) || !reader._item?.isPDFAttachment())
      return;
    const selection = selectionFrom(reader._item, params.annotation);
    if (!selection) return;
    append(
      askButton(
        reader,
        doc,
        selection,
        annotationActions
          ? captureAnnotationSource(reader._item, params.annotation)
          : undefined,
      ),
    );
    refresh();
  };

  const onAnnotationMenu: _ZoteroTypes.Reader.EventHandler<
    "createAnnotationContextMenu"
  > = ({ reader, params, append }) => {
    const attachment = reader._item;
    if (!attachment || params.ids.length !== 1) return;
    const [key] = params.ids;
    function resolve() {
      if (
        disposed ||
        reader !== activeReader(window) ||
        reader._item !== attachment
      )
        return;
      const annotation = Zotero.Items.getByLibraryAndKey(
        attachment.libraryID,
        key,
      );
      if (annotation && isPdfImageTarget(attachment, annotation))
        return annotation;
    }
    if (!resolve()) return;
    append({
      label: getString("context-add-image"),
      onCommand() {
        const annotation = resolve();
        if (annotation) onImage?.(attachment, annotation);
      },
    });
  };

  const notifier = Zotero.Notifier.registerObserver(
    { notify: refresh },
    ["tab", "item"],
    config.addonRef,
  );
  Zotero.Reader.registerEventListener(
    "renderTextSelectionPopup",
    onPopup,
    config.addonID,
  );
  if (onImage)
    Zotero.Reader.registerEventListener(
      "createAnnotationContextMenu",
      onAnnotationMenu,
      config.addonID,
    );
  for (const el of listeners) el?.addEventListener("select", refresh);

  function setVisible(visible: boolean) {
    if (disposed || visible === (timer !== undefined)) return;
    if (visible) {
      timer = window.setInterval(refresh, 400);
      previous = null;
      refresh();
    } else {
      window.clearInterval(timer);
      timer = undefined;
    }
  }

  function dispose() {
    setVisible(false);
    disposed = true;
    for (const el of listeners) el?.removeEventListener("select", refresh);
    Zotero.Notifier.unregisterObserver(notifier);
    Zotero.Reader.unregisterEventListener("renderTextSelectionPopup", onPopup);
    if (onImage)
      Zotero.Reader.unregisterEventListener(
        "createAnnotationContextMenu",
        onAnnotationMenu,
      );
  }

  return {
    read,
    readTagItems,
    readSelection: () => readActivePaperSelection(window),
    setVisible,
    dispose,
  };
}
