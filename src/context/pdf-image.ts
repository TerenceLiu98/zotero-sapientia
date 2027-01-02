import {
  abortable,
  disposePdfDocuments,
  dropPdfDocument,
  PdfImageError,
  withPdfDocument,
} from "./pdf-document";
import { withTimeout } from "../utils/async";
import { requireWindow } from "../utils/globals";
import { pdfURI } from "./paper";

export { PdfImageError, withPdfDocument };
type Rect = [number, number, number, number];
type Encoding = { format?: "jpeg" | "png"; maxEdgePx?: number };
export interface PdfImageOptions extends Encoding {
  page: number;
  rect?: Rect;
}
export interface PdfImagePayload {
  attachmentID: number;
  attachmentKey: string;
  page: number;
  pageLabel: string;
  totalPages: number;
  uri: string;
  rect?: Rect;
  pageBox: Rect;
  width: number;
  height: number;
  mimeType: "image/jpeg" | "image/png";
  data: string;
}
type Surface = HTMLCanvasElement | OffscreenCanvas;

function canvas(win: Window, width: number, height: number): Surface {
  if (win.OffscreenCanvas) return new win.OffscreenCanvas(width, height);
  const el = win.document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas",
  ) as HTMLCanvasElement;
  el.width = width;
  el.height = height;
  return el;
}

function settings({ maxEdgePx, format = "jpeg" }: Encoding, crop: boolean) {
  const edge = maxEdgePx ?? (crop ? 1600 : 1568);
  if (!Number.isInteger(edge) || edge < 256 || edge > 2048)
    throw new PdfImageError("maxEdgePx must be an integer from 256 to 2048.");
  const mimeType: PdfImagePayload["mimeType"] =
    format === "png" ? "image/png" : "image/jpeg";
  return { edge, mimeType };
}

function clamp([x1, y1, x2, y2]: Rect, [left, bottom, right, top]: Rect): Rect {
  const rect: Rect = [
    Math.max(x1, left),
    Math.max(y1, bottom),
    Math.min(x2, right),
    Math.min(y2, top),
  ];
  if (
    ![x1, y1, x2, y2].every(Number.isFinite) ||
    rect[0] >= rect[2] ||
    rect[1] >= rect[3]
  )
    throw new PdfImageError(
      "rect must have positive width and height and overlap the PDF pageBox.",
    );
  return rect;
}

function scaled(win: Window, source: Surface | ImageBitmap, scale: number) {
  const target = canvas(
    win,
    Math.max(1, Math.round(source.width * scale)),
    Math.max(1, Math.round(source.height * scale)),
  );
  const ctx = target.getContext("2d") as CanvasRenderingContext2D;
  ctx.drawImage(source, 0, 0, target.width, target.height);
  return target;
}

async function encode(
  win: Window,
  surface: Surface,
  mimeType: PdfImagePayload["mimeType"],
  signal: AbortSignal,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted();
    if (attempt) surface = scaled(win, surface, 0.8);
    const quality = attempt ? 0.72 : 0.85;
    const source = surface;
    const blob =
      "convertToBlob" in source
        ? await source.convertToBlob(
            Components.utils.cloneInto({ type: mimeType, quality }, win),
          )
        : await new Promise<Blob>((resolve, reject) =>
            source.toBlob(
              (blob) =>
                blob
                  ? resolve(blob)
                  : reject(new PdfImageError("Image encoding failed.")),
              mimeType,
              quality,
            ),
          );
    if (blob.size <= 1_200_000) {
      const data = new Uint8Array(await blob.arrayBuffer()).toBase64();
      return { width: surface.width, height: surface.height, mimeType, data };
    }
  }
  throw new PdfImageError(
    "The image exceeds 1.2 MB. Pass a smaller rect to crop the page.",
  );
}

async function draw(
  attachment: Zotero.Item,
  options: PdfImageOptions,
  { edge, mimeType }: ReturnType<typeof settings>,
  signal: AbortSignal,
) {
  const { page } = options;
  return withPdfDocument(
    attachment,
    async (doc, win) => {
      if (page > doc.numPages)
        throw new PdfImageError(`Choose a PDF page from 1 to ${doc.numPages}.`);
      const [pdf, labels] = await Promise.all([
        doc.getPage(page),
        doc.getPageLabels(),
      ]);
      signal.throwIfAborted();
      const viewportAt = (scale: number) =>
        pdf.getViewport(Components.utils.cloneInto({ scale }, win));
      const base = viewportAt(1);
      const pageBox = Array.from(base.viewBox) as Rect;
      const rect = options.rect && clamp(options.rect, pageBox);
      const project = (viewport: typeof base) => {
        if (!rect)
          return {
            width: viewport.width,
            height: viewport.height,
            left: 0,
            top: 0,
          };
        const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(
          Components.utils.cloneInto(rect, win),
        );
        return {
          width: Math.abs(x2 - x1),
          height: Math.abs(y2 - y1),
          left: Math.min(x1, x2),
          top: Math.min(y1, y2),
        };
      };
      const size = project(base);
      const viewport = viewportAt(
        Math.min(rect ? 2.5 : 2, edge / Math.max(size.width, size.height)),
      );
      const { width, height, left, top } = project(viewport);
      const surface = canvas(
        win,
        Math.min(edge, Math.ceil(width)),
        Math.min(edge, Math.ceil(height)),
      );
      // Keep the genuine PageViewport prototype and context in the PDF.js compartment.
      const params = Components.utils.cloneInto(
        {
          intent: "display",
          transform: rect ? [1, 0, 0, 1, -left, -top] : undefined,
        },
        win,
      );
      params.canvasContext = surface.getContext("2d");
      params.viewport = viewport;
      const task = pdf.render(params);
      const cancel = () => task.cancel();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await task.promise;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
      return {
        attachmentID: attachment.id,
        attachmentKey: attachment.key,
        page,
        pageLabel: labels?.[page - 1] ?? String(page),
        totalPages: doc.numPages,
        uri: `${pdfURI(attachment)}?page=${page}`,
        pageBox,
        ...(rect && { rect }),
        ...(await encode(win, surface, mimeType, signal)),
      };
    },
    signal,
  );
}

const cache = new Map<string, PdfImagePayload>();
const pending = new Map<
  string,
  {
    attachmentID: number;
    controller: AbortController;
    readers: number;
    result: Promise<PdfImagePayload>;
  }
>();
const jobs = new Map<AbortController, number>();
let queue = Promise.resolve();
let observer: string | undefined;

export function invalidatePdfResources(changed: Set<number>, deleted = false) {
  for (const [key, image] of cache)
    if (changed.has(image.attachmentID)) cache.delete(key);
  // A Reader can update item metadata mid-render. Let its caller finish,
  // but do not reuse or cache the result after a modification.
  for (const [key, job] of pending)
    if (changed.has(job.attachmentID)) pending.delete(key);
  if (deleted)
    for (const [controller, id] of jobs)
      if (changed.has(id)) controller.abort();
  for (const id of changed) void dropPdfDocument(id);
}

function observe() {
  observer ??= Zotero.Notifier.registerObserver(
    {
      notify(event, _type, ids) {
        if (event !== "modify" && event !== "delete" && event !== "trash")
          return;
        const changed = new Set(ids.map(Number));
        invalidatePdfResources(changed, event !== "modify");
      },
    },
    ["item"],
    "sapientia-pdf",
  );
}

function schedule<T>(
  id: number,
  controller: AbortController,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  observe();
  const { signal } = controller;
  jobs.set(controller, id);
  const result = queue
    .then(() => {
      signal.throwIfAborted();
      return withTimeout(abortable(run(signal), signal), 10_000, () => {
        const error = new PdfImageError(
          "PDF page rendering timed out after 10 seconds.",
        );
        controller.abort(error);
        return error;
      });
    })
    .finally(() => jobs.delete(controller));
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}

function remember(key: string, image: PdfImagePayload) {
  cache.set(key, image);
  let bytes = 0;
  for (const { data } of cache.values()) bytes += (data.length * 3) / 4;
  while (cache.size > 16 || bytes > 12_000_000) {
    const [oldest, value] = cache.entries().next().value!;
    cache.delete(oldest);
    bytes -= (value.data.length * 3) / 4;
  }
}

export async function renderPdfImage(
  attachment: Zotero.Item,
  options: PdfImageOptions,
  signal?: AbortSignal,
): Promise<PdfImagePayload> {
  signal?.throwIfAborted();
  const { page, rect } = options;
  if (!Number.isInteger(page) || page < 1)
    throw new PdfImageError("PDF page must be a positive integer.");
  const { edge, mimeType } = settings(options, !!rect);
  // Item keys are only unique within a library.
  const key = [
    attachment.id,
    attachment.key,
    attachment.dateModified,
    page,
    rect?.join(","),
    edge,
    mimeType,
  ].join(":");
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  let job = pending.get(key);
  if (!job || job.controller.signal.aborted) {
    const controller = new AbortController();
    const result = schedule(attachment.id, controller, async (signal) => {
      const image = await draw(attachment, options, { edge, mimeType }, signal);
      signal.throwIfAborted();
      if (pending.get(key)?.controller === controller) remember(key, image);
      return image;
    }).finally(() => {
      if (pending.get(key)?.controller === controller) pending.delete(key);
    });
    job = { attachmentID: attachment.id, controller, result, readers: 0 };
    pending.set(key, job);
  }
  job.readers++;
  try {
    return await abortable(job.result, signal);
  } finally {
    // The last cancelled reader owns cancellation of the shared PDF.js task.
    if (--job.readers === 0 && jobs.has(job.controller)) job.controller.abort();
  }
}

export async function disposePdfImageResources() {
  if (observer !== undefined) Zotero.Notifier.unregisterObserver(observer);
  observer = undefined;
  for (const controller of jobs.keys()) controller.abort();
  pending.clear();
  cache.clear();
  await queue;
  await disposePdfDocuments();
}

export async function renderImageAnnotation(
  attachment: Zotero.Item,
  annotation: Zotero.Item,
  options: Encoding = {},
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  try {
    return await abortable(
      schedule(attachment.id, controller, (internal) =>
        readAnnotation(attachment, annotation, options, internal),
      ),
      signal,
    );
  } finally {
    controller.abort();
  }
}

async function readAnnotation(
  attachment: Zotero.Item,
  annotation: Zotero.Item,
  options: Encoding,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const { edge, mimeType } = settings(options, true);
  if (
    annotation.annotationType !== "image" ||
    annotation.parentID !== attachment.id ||
    !(await Zotero.Annotations.hasCacheImage(annotation))
  )
    throw new PdfImageError(
      "No cached image is available for this PDF annotation.",
    );
  const { pageIndex, rects } = JSON.parse(annotation.annotationPosition);
  const page = pageIndex + 1;
  const win = requireWindow();
  const bytes = await IOUtils.read(
    Zotero.Annotations.getCacheImagePath(annotation),
  );
  const bitmap = await win.createImageBitmap(
    new win.Blob([bytes], { type: "image/png" }),
  );
  try {
    signal.throwIfAborted();
    const surface = scaled(
      win,
      bitmap,
      Math.min(1, edge / Math.max(bitmap.width, bitmap.height)),
    );
    return {
      attachmentID: attachment.id,
      attachmentKey: attachment.key,
      page,
      pageLabel: annotation.annotationPageLabel || String(page),
      rect: rects[0] as Rect,
      uri: `${pdfURI(attachment)}?page=${page}&annotation=${annotation.key}`,
      ...(await encode(win, surface, mimeType, signal)),
    };
  } finally {
    bitmap.close();
  }
}
