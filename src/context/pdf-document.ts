import { readerPdfViews } from "../modules/marginalia/geometry";
import { withTimeout } from "../utils/async";
import { requireWindow } from "../utils/globals";
import { logError } from "../utils/log";

export class PdfImageError extends Error {}

type DocumentProxy = _ZoteroTypes.Reader.PDFDocumentProxy;
type PdfWindow = NonNullable<_ZoteroTypes.Reader.PDFView["_iframeWindow"]>;
const PDF_ROOT = "resource://zotero/reader/pdf/";
const documents = new Map<number, Background>();

export async function abortable<T>(promise: Promise<T>, signal?: AbortSignal) {
  if (!signal) return promise;
  let cancel: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", cancel!);
  }
}

/** Each background document owns its content compartment and PDF.js worker. */
class Background {
  readonly browser = requireWindow().document.createXULElement("browser");
  private readonly ready: Promise<{ doc: DocumentProxy; win: PdfWindow }>;
  readonly modified: string;
  private task?: _ZoteroTypes.Reader.PDFDocumentLoadingTask;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly stopped = new AbortController();
  users = 0;

  constructor(attachment: Zotero.Item) {
    this.modified = attachment.dateModified;
    this.ready = this.open(attachment);
  }

  private async open(attachment: Zotero.Item) {
    const path = await attachment.getFilePathAsync();
    if (!path || !(await IOUtils.exists(path)))
      throw new PdfImageError(
        "The PDF is not available locally. Download the attachment in Zotero first.",
      );
    const {
      browser,
      stopped: { signal },
    } = this;
    signal.throwIfAborted();
    // display:none suspends the animation frames that PDF.js uses for display rendering.
    browser.style.cssText =
      "position:fixed;top:0;left:0;opacity:0;width:1px;height:1px;pointer-events:none";
    browser.setAttribute("type", "content");
    browser.setAttribute("tabindex", "-1");
    browser.setAttribute("aria-hidden", "true");
    browser.setAttribute("src", PDF_ROOT + "web/viewer.html");
    const loaded = new Promise<void>((resolve) => {
      browser.addEventListener("load", () => resolve(), {
        capture: true,
        once: true,
      });
    });
    browser.ownerDocument!.documentElement!.append(browser);
    const [, data] = await abortable(
      Promise.all([loaded, IOUtils.read(path)]),
      signal,
    );
    const win = Components.utils.waiveXrays(browser.contentWindow) as PdfWindow;
    const lib = win.pdfjsLib;
    lib.GlobalWorkerOptions.workerSrc = PDF_ROOT + "build/pdf.worker.mjs";
    this.task = lib.getDocument(
      Components.utils.cloneInto(
        {
          data,
          cMapUrl: PDF_ROOT + "web/cmaps/",
          standardFontDataUrl: PDF_ROOT + "web/standard_fonts/",
          wasmUrl: PDF_ROOT + "web/wasm/",
          iccUrl: PDF_ROOT + "web/iccs/",
        },
        win,
      ),
    );
    const doc: DocumentProxy = Components.utils.waiveXrays(
      await abortable(this.task.promise, signal),
    );
    return { doc, win };
  }

  async acquire(id: number, signal?: AbortSignal) {
    clearTimeout(this.timer);
    this.users++;
    try {
      return await abortable(this.ready, signal);
    } catch (error) {
      if (this.users === 1 && documents.get(id) === this) documents.delete(id);
      this.release(id);
      throw error;
    }
  }

  release(id: number) {
    if (--this.users) return;
    if (documents.get(id) !== this) void this.destroy();
    else this.timer = setTimeout(() => void dropPdfDocument(id), 30_000);
  }

  async destroy() {
    if (this.stopped.signal.aborted) return;
    clearTimeout(this.timer);
    this.stopped.abort();
    try {
      // During application shutdown the worker may already have stopped
      // responding to PDF.js's termination request.
      if (this.task)
        await withTimeout(
          this.task.destroy(),
          1000,
          () => new Error("PDF.js worker did not acknowledge shutdown."),
        );
    } catch (error) {
      logError("Could not release PDF.js document", error);
    } finally {
      this.browser.remove();
    }
  }
}

export async function dropPdfDocument(id: number, force = false) {
  const entry = documents.get(id);
  documents.delete(id);
  if (entry && (!entry.users || force)) await entry.destroy();
}

export async function disposePdfDocuments() {
  await Promise.all(
    Array.from(documents.keys(), (id) => dropPdfDocument(id, true)),
  );
}

type PdfDocument = Pick<
  DocumentProxy,
  "numPages" | "getPage" | "getPageLabels"
>;

// Awaiting a content promise restores Gecko's Xray wrapper, hiding PDF.js methods.
function readable(doc: DocumentProxy): PdfDocument {
  return {
    numPages: doc.numPages,
    getPage: async (page) =>
      Components.utils.waiveXrays(await doc.getPage(page)),
    getPageLabels: async () =>
      Components.utils.waiveXrays(await doc.getPageLabels()),
  };
}

/** Borrow a Reader proxy or lease an unopened PDF for the duration of fn. */
export async function withPdfDocument<T>(
  attachment: Zotero.Item,
  fn: (doc: PdfDocument, win: PdfWindow) => Promise<T> | T,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  for (const reader of Zotero.Reader._readers) {
    if (reader._item?.id !== attachment.id) continue;
    for (const view of readerPdfViews(reader)) {
      const win = view._iframeWindow;
      const doc = win?.PDFViewerApplication?.pdfDocument;
      if (win && doc) return fn(readable(doc), win);
    }
  }
  const id = attachment.id;
  let entry = documents.get(id);
  if (
    entry &&
    (entry.modified !== attachment.dateModified ||
      !entry.browser.ownerDocument?.defaultView)
  ) {
    void dropPdfDocument(id);
    entry = undefined;
  }
  entry ??= new Background(attachment);
  documents.delete(id);
  documents.set(id, entry);
  if (documents.size > 2) void dropPdfDocument(documents.keys().next().value!);
  const { doc, win } = await entry.acquire(id, signal);
  try {
    signal?.throwIfAborted();
    return await fn(readable(doc), win);
  } finally {
    entry.release(id);
  }
}
