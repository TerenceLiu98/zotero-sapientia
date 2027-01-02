import { config } from "../../../package.json";
import { h } from "../ui/dom";
import { ensureUIStyles } from "../ui/styles";
import type { AnnotationSource } from "./annotation";
import {
  pdfViewBounds,
  projectPdfMark,
  readerPdfViews,
  type PdfPosition,
} from "./geometry";
import { createSidebarPreview } from "./sidebar-preview";

type Reader = _ZoteroTypes.ReaderInstance;
type PdfView = _ZoteroTypes.Reader.PDFView;
type Rewrite = "concise" | "polish" | "expand";

interface ReaderActions {
  enabled(): boolean;
  ask(reader: Reader, source: AnnotationSource): void;
  rewrite(
    annotation: Zotero.Item,
    draft: string,
    action: Rewrite,
    signal: AbortSignal,
  ): Promise<string>;
}

const SVG = "http://www.w3.org/2000/svg";
const VIEW_EVENTS = [
  "pagesinit",
  "pagesloaded",
  "pagerendered",
  "scalechanging",
  "rotationchanging",
  "scrollmodechanged",
  "spreadmodechanged",
];

function marksOf(reader: Reader) {
  const pages = new Map<
    number,
    { key: string; color: string; position: PdfPosition }[]
  >();
  for (const item of reader._item.getAnnotations()) {
    if (item.deleted || !item.annotationComment?.trim()) continue;
    let position: PdfPosition;
    try {
      const { pageIndex, rects } = JSON.parse(item.annotationPosition);
      if (
        !Number.isInteger(pageIndex) ||
        pageIndex < 0 ||
        !Array.isArray(rects)
      )
        continue;
      position = { pageIndex, rects: rects.filter(Array.isArray) };
    } catch {
      continue;
    }
    const entries = pages.get(position.pageIndex) ?? [];
    entries.push({ key: item.key, color: item.annotationColor, position });
    pages.set(position.pageIndex, entries);
  }
  return pages;
}

function withLiveFrame<T>(operation: () => T): T | undefined {
  try {
    return operation();
  } catch {
    // Gecko can invalidate individual wrappers before the tab close notification.
  }
}

function watchView(view: PdfView, schedule: () => void, owner: Window) {
  const win = view._iframeWindow!;
  let bus: typeof win.PDFViewerApplication.eventBus;
  const resize = new owner.ResizeObserver(schedule);
  resize.observe(view._iframe);
  win.document.addEventListener("scroll", schedule, true);
  win.addEventListener("resize", schedule);
  void view.initializedPromise?.then(schedule, () => {});

  function setBus(next?: typeof bus) {
    const previous = bus;
    if (previous === next) return;
    bus = next;
    for (const event of VIEW_EVENTS) {
      if (previous) withLiveFrame(() => previous.off(event, schedule));
      if (next) withLiveFrame(() => next.on(event, schedule));
    }
  }

  return {
    view,
    sync() {
      setBus(withLiveFrame(() => win.PDFViewerApplication?.eventBus));
    },
    dispose() {
      withLiveFrame(() => resize.disconnect());
      withLiveFrame(() =>
        win.document.removeEventListener("scroll", schedule, true),
      );
      withLiveFrame(() => win.removeEventListener("resize", schedule));
      setBus();
    },
  };
}

function attachSidebar(doc: Document, reader: Reader, actions: ReaderActions) {
  const win = doc.defaultView!;
  const layer = doc.createElementNS(SVG, "svg");
  layer.setAttribute("class", "sap-marginalia-connectors");
  layer.setAttribute("aria-hidden", "true");
  layer.setAttribute(
    "style",
    "position:fixed; inset:0; width:100%; height:100%; pointer-events:none; z-index:10",
  );
  doc.body?.append(layer);
  const releaseUIStyles = ensureUIStyles(doc);
  const mathStyle = h(doc, "link", {
    rel: "stylesheet",
    href: `chrome://${config.addonRef}/content/styles/katex.css`,
    load: schedule,
  });
  doc.head?.append(mathStyle);
  const preview = createSidebarPreview(doc, reader, actions, schedule);
  const views = new Map<PdfView["_iframe"], ReturnType<typeof watchView>>();
  let marks: ReturnType<typeof marksOf> | undefined;
  let rows = new Map<string, HTMLElement>();
  let list: Element | null = null;
  let frame: number | undefined;
  let dirtySidebar = true;
  let disposed = false;
  let enhanced = false;
  const resize = new win.ResizeObserver(schedule);
  doc.addEventListener("scroll", schedule, true);
  win.addEventListener("resize", schedule);
  const observer = new win.MutationObserver((changes: MutationRecord[]) => {
    if (
      !changes.some(({ target, addedNodes, removedNodes }) => {
        const element =
          target?.nodeType === 1 ? (target as Element) : target?.parentElement;
        if (
          !element ||
          element.closest(
            ".sap-marginalia-connectors, .sap-marginalia-preview, .sap-marginalia-ask-footer",
          )
        )
          return false;
        return (
          element === doc.body ||
          Boolean(element.closest("#sidebarContainer")) ||
          [...addedNodes, ...removedNodes].some(
            (node) =>
              node?.nodeType === 1 &&
              ((node as Element).matches("iframe, #sidebarContainer") ||
                (node as Element).querySelector("iframe, #sidebarContainer")),
          )
        );
      })
    )
      return;
    dirtySidebar = true;
    schedule();
  });
  if (doc.body) {
    // The Reader's observer cannot read an options object from the plugin sandbox.
    const options = Components.utils.cloneInto(
      {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: [
          "class",
          "hidden",
          "aria-selected",
          "contenteditable",
        ],
      },
      win,
    );
    observer.observe(doc.body, options);
  }

  function schedule() {
    if (!disposed)
      frame ??= withLiveFrame(() => win.requestAnimationFrame(render));
  }

  function syncViews() {
    const mounted = (enhanced ? readerPdfViews(reader) : []).filter((view) =>
      withLiveFrame(
        () => view._iframe?.isConnected && view._iframeWindow?.document?.body,
      ),
    );
    for (const [iframe, watch] of views) {
      if (mounted.some((view) => view._iframe === iframe)) continue;
      watch.dispose();
      views.delete(iframe);
    }
    for (const view of mounted) {
      if (!views.has(view._iframe))
        views.set(view._iframe, watchView(view, schedule, win));
    }
  }

  function render() {
    if (disposed) return;
    frame = undefined;
    if (dirtySidebar) {
      dirtySidebar = false;
      syncViews();
      preview.refresh(enhanced);
      const next = enhanced
        ? doc.querySelector("#annotationsView .annotations")
        : null;
      if (next !== list) {
        resize.disconnect();
        list = next;
        if (list) resize.observe(list);
      }
      rows = new Map();
      for (const row of list?.querySelectorAll<HTMLElement>(
        "[data-sidebar-annotation-id]",
      ) ?? []) {
        const key = row.dataset.sidebarAnnotationId;
        if (key) rows.set(key, row);
      }
    }
    for (const view of views.values()) view.sync();
    const paths = doc.createDocumentFragment();
    const clip = list?.getBoundingClientRect();
    if (
      doc.body?.classList.contains("sidebar-open") &&
      clip &&
      clip.width &&
      clip.height
    ) {
      marks ??= marksOf(reader);
      const rtl = doc.documentElement?.getAttribute("dir") === "rtl";
      const drawn = new Set<string>();
      for (const { view } of views.values()) {
        const pdf = withLiveFrame(
          () => view._iframeWindow?.PDFViewerApplication?.pdfViewer,
        );
        if (!pdf?.pagesCount) continue;
        const bounds = pdfViewBounds(view);
        const { ids } = pdf._getVisiblePages() as { ids: Set<number> };
        for (const page of ids) {
          for (const { key, color, position } of marks.get(page - 1) ?? []) {
            if (drawn.has(key)) continue;
            const row = rows.get(key)?.getBoundingClientRect();
            if (!row?.width || row.bottom <= clip.top || row.top >= clip.bottom)
              continue;
            const mark = projectPdfMark(view, position);
            if (
              !mark ||
              mark.bottom <= bounds.top ||
              mark.top >= bounds.bottom ||
              mark.right <= bounds.left ||
              mark.left >= bounds.right
            )
              continue;
            const x = rtl ? row.left : row.right;
            const y =
              (Math.max(row.top, clip.top) +
                Math.min(row.bottom, clip.bottom)) /
              2;
            const endX = rtl
              ? Math.min(bounds.right, mark.right)
              : Math.max(bounds.left, mark.left);
            const endY =
              (Math.max(mark.top, bounds.top) +
                Math.min(mark.bottom, bounds.bottom)) /
              2;
            const bend = (endX - x) * 0.42;
            const path = doc.createElementNS(SVG, "path");
            path.setAttribute("data-annotation-key", key);
            path.setAttribute(
              "d",
              `M ${x} ${y} C ${x + bend} ${y}, ${endX - bend} ${endY}, ${endX} ${endY}`,
            );
            path.setAttribute("stroke", color);
            path.setAttribute("stroke-width", "1.6");
            path.setAttribute("opacity", ".75");
            path.setAttribute("fill", "none");
            paths.append(path);
            drawn.add(key);
          }
        }
      }
    }
    layer.replaceChildren(paths);
  }

  schedule();
  return {
    setEnhanced(enabled: boolean) {
      if (enhanced === enabled) return;
      enhanced = enabled;
      dirtySidebar = true;
      schedule();
    },
    refresh() {
      marks = undefined;
      dirtySidebar = true;
      schedule();
    },
    dispose() {
      disposed = true;
      withLiveFrame(() => {
        if (frame !== undefined) win.cancelAnimationFrame(frame);
      });
      withLiveFrame(() => observer.disconnect());
      withLiveFrame(() => resize.disconnect());
      withLiveFrame(() => doc.removeEventListener("scroll", schedule, true));
      withLiveFrame(() => win.removeEventListener("resize", schedule));
      for (const view of views.values()) withLiveFrame(view.dispose);
      views.clear();
      withLiveFrame(preview.destroy);
      withLiveFrame(() => mathStyle.remove());
      withLiveFrame(releaseUIStyles);
      withLiveFrame(() => layer.remove());
    },
  };
}

export function mountMarginaliaReader(actions: ReaderActions) {
  const readers = new Map<Reader, ReturnType<typeof mountReader>>();

  function mountReader(reader: Reader, doc: Document) {
    const sidebar = attachSidebar(doc, reader, actions);
    let disposed = false;

    function sync() {
      sidebar.setEnhanced(actions.enabled());
    }

    doc.defaultView!.addEventListener("unload", dispose, { once: true });
    function dispose() {
      if (disposed) return;
      disposed = true;
      readers.delete(reader);
      withLiveFrame(() =>
        doc.defaultView?.removeEventListener("unload", dispose),
      );
      withLiveFrame(sidebar.dispose);
    }
    sync();
    return {
      sync,
      refresh() {
        sync();
        sidebar.refresh();
      },
      dispose,
    };
  }

  const toolbar: _ZoteroTypes.Reader.EventHandler<"renderToolbar"> = ({
    reader,
    doc,
  }) => {
    if (!readers.has(reader) && reader._item?.isPDFAttachment())
      readers.set(reader, mountReader(reader, doc));
  };
  Zotero.Reader.registerEventListener("renderToolbar", toolbar, config.addonID);
  function findOpenReaders() {
    for (const reader of Zotero.Reader._readers) {
      if (readers.has(reader) || !reader._item?.isPDFAttachment()) continue;
      const doc = reader._iframeWindow?.document;
      if (doc?.getElementById("sidebarToggle"))
        readers.set(reader, mountReader(reader, doc));
    }
  }
  const notifier = Zotero.Notifier.registerObserver(
    {
      notify(event, type, ids) {
        if (type === "tab" && event === "close") {
          for (const [reader, mounted] of readers)
            if (ids.some((id) => String(id) === reader.tabID))
              mounted.dispose();
        } else if (type === "tab") {
          findOpenReaders();
        } else if (type === "item") {
          for (const mounted of readers.values()) mounted.refresh();
        }
      },
    },
    ["tab", "item"],
    "sapientia-marginalia",
  );
  findOpenReaders();
  return {
    refresh() {
      findOpenReaders();
      for (const mounted of readers.values()) mounted.sync();
    },
    dispose() {
      Zotero.Reader.unregisterEventListener("renderToolbar", toolbar);
      Zotero.Notifier.unregisterObserver(notifier);
      for (const mounted of readers.values()) mounted.dispose();
    },
  };
}
