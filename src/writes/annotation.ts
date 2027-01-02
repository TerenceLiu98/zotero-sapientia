import { z } from "zod";
import {
  annotationColor,
  annotationRect,
  annotationSortIndex,
  positionSchema,
  type Rect,
} from "../context/annotation-format";
import { pdfURI } from "../context/paper";
import { withPdfDocument } from "../context/pdf-document";
import { renderPdfImage, type PdfImagePayload } from "../context/pdf-image";
import { logWarn } from "../utils/log";
import { anchorQuote, normalizeQuote } from "./annotation-text";

export const createAnnotationChangeSchema = z
  .strictObject({
    attachmentKey: z.string().min(1).optional(),
    attachmentID: z.number().int().positive().optional(),
    type: z.enum(["highlight", "underline", "note"]).default("highlight"),
    page: z.number().int().positive(),
    quote: z.string().trim().min(1).max(2000).optional(),
    contextBefore: z.string().max(120).optional(),
    contextAfter: z.string().max(120).optional(),
    occurrence: z.number().int().positive().optional(),
    rects: z
      .array(
        annotationRect.refine(
          ([x, y, r, t]) => r >= x && t >= y,
          "Invalid rect bounds",
        ),
      )
      .min(1)
      .max(64)
      .optional(),
    comment: z.string().trim().max(8000).optional(),
    color: z
      .string()
      .regex(annotationColor)
      .default(Zotero.Annotations.DEFAULT_COLOR),
    tags: z
      .array(z.string().trim().normalize().min(1))
      .min(1)
      .max(20)
      .optional(),
  })
  .refine(
    ({ type, comment, quote, rects }) =>
      type === "note" ? Boolean(comment) : Boolean(quote || rects?.length),
    "A note requires a comment. A highlight or underline requires a quote or rects.",
  );

type Input = z.infer<typeof createAnnotationChangeSchema>;
export interface ApprovedAnnotationChange {
  type: Input["type"];
  attachmentID: number;
  attachmentKey: string;
  fileModified: number | undefined;
  page: number;
  pageLabel: string;
  position: z.infer<typeof positionSchema>;
  sortIndex: string;
  uri: string;
  text: string;
  comment: string;
  color: string;
  tags: string[];
  unchanged: boolean;
  annotationKey?: string;
  thumbnail?: Pick<PdfImagePayload, "data" | "mimeType">;
}

function clip([x, y, r, t]: Rect, box: Rect, note: boolean): Rect {
  const rect: Rect = [
    Math.max(x, box[0]),
    Math.max(y, box[1]),
    Math.min(r, box[2]),
    Math.min(t, box[3]),
  ];
  const point = note && x === r && y === t;
  if (
    rect[0] > rect[2] ||
    rect[1] > rect[3] ||
    (!point && (rect[0] === rect[2] || rect[1] === rect[3]))
  )
    throw new Error(
      "Invalid annotation rect. Provide a positive area inside pageBox or a point for a note.",
    );
  return rect;
}

// Zotero Reader stores a 22 pt square centered on the clicked PDF point.
function noteRect(box: Rect, first: Rect | undefined, quoted: boolean): Rect {
  const x = first
    ? quoted
      ? first[2]
      : (first[0] + first[2]) / 2
    : box[2] - 48;
  const y = first
    ? quoted
      ? first[3]
      : (first[1] + first[3]) / 2
    : box[3] - 48;
  const size = Math.min(22, box[2] - box[0], box[3] - box[1]);
  const left = Math.max(box[0], Math.min(box[2] - size, x - size / 2));
  const bottom = Math.max(box[1], Math.min(box[3] - size, y - size / 2));
  return [left, bottom, left + size, bottom + size];
}

function bounds(rects: Rect[]): Rect {
  return rects.reduce(([x, y, r, t], b) => [
    Math.min(x, b[0]),
    Math.min(y, b[1]),
    Math.max(r, b[2]),
    Math.max(t, b[3]),
  ]);
}

function overlaps(a: Rect, b: Rect) {
  const area = ([x, y, r, t]: Rect) => (r - x) * (t - y);
  const intersection =
    Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  return intersection / (area(a) + area(b) - intersection) >= 0.85;
}

function duplicate(
  attachment: Zotero.Item,
  change: ApprovedAnnotationChange,
  previous: readonly ApprovedAnnotationChange[] = [],
) {
  const box = bounds(change.position.rects);
  const quote = normalizeQuote(change.text);
  const comment = normalizeQuote(change.comment);
  const matches = (
    position: ApprovedAnnotationChange["position"],
    text: string,
    otherComment: string,
  ) =>
    position.pageIndex === change.position.pageIndex &&
    normalizeQuote(otherComment) === comment &&
    ((quote !== "" && normalizeQuote(text) === quote) ||
      overlaps(box, bounds(position.rects)));
  for (const annotation of attachment.getAnnotations()) {
    if (annotation.deleted || annotation.annotationType !== change.type)
      continue;
    let raw: unknown;
    try {
      raw = JSON.parse(annotation.annotationPosition);
    } catch {
      continue;
    }
    const parsed = positionSchema.safeParse(raw);
    if (
      parsed.success &&
      matches(
        parsed.data,
        annotation.annotationText || "",
        annotation.annotationComment || "",
      )
    )
      return { annotationKey: annotation.key };
  }
  return previous.find(
    (other) =>
      other.attachmentID === attachment.id &&
      other.type === change.type &&
      matches(other.position, other.text, other.comment),
  );
}

function annotationURI(attachment: Zotero.Item, page: number, key?: string) {
  return (
    pdfURI(attachment) + "?page=" + page + (key ? "&annotation=" + key : "")
  );
}

export async function prepareAnnotation(
  attachment: Zotero.Item,
  input: Input,
  previous: readonly ApprovedAnnotationChange[],
  signal?: AbortSignal,
): Promise<ApprovedAnnotationChange> {
  const { type, page, quote, rects, color } = input;
  const pageIndex = page - 1;
  const note = type === "note";
  const fileModified = await attachment.attachmentModificationTime;
  const anchor = await withPdfDocument(
    attachment,
    async (doc, win) => {
      if (page > doc.numPages)
        throw new Error("Choose a PDF page from 1 to " + doc.numPages + ".");
      const [pdf, labels] = await Promise.all([
        doc.getPage(page),
        doc.getPageLabels(),
      ]);
      signal?.throwIfAborted();
      const viewport = pdf.getViewport(
        Components.utils.cloneInto({ scale: 1 }, win),
      );
      const box = Array.from(viewport.viewBox) as Rect;
      let regions = rects?.map((rect) => clip(rect, box, note)) ?? [];
      let text = quote ?? "";
      let charOffset = 0;
      if (quote && (note || !rects)) {
        const content = Components.utils.waiveXrays(await pdf.getTextContent());
        signal?.throwIfAborted();
        const match = anchorQuote(Array.from(content.items), {
          ...input,
          quote,
        });
        regions = match.rects.map((rect) => clip(rect, box, false));
        text = match.text;
        charOffset = match.charOffset;
      }
      const position = {
        pageIndex,
        rects: note ? [noteRect(box, regions[0], Boolean(quote))] : regions,
      };
      if (
        JSON.stringify(position).length >
        Zotero.Annotations.ANNOTATION_POSITION_MAX_SIZE
      )
        throw new Error(
          "Annotation position is too large. Choose a shorter quote or fewer rects.",
        );
      const top = bounds(position.rects)[3];
      return {
        position,
        text,
        pageLabel: labels?.[pageIndex] || String(page),
        sortIndex: annotationSortIndex(pageIndex, charOffset, box[3] - top),
      };
    },
    signal,
  );

  const change: ApprovedAnnotationChange = {
    ...anchor,
    type,
    page,
    color,
    fileModified,
    attachmentID: attachment.id,
    attachmentKey: attachment.key,
    comment: input.comment ?? "",
    tags: [...new Set(input.tags)],
    unchanged: false,
    uri: annotationURI(attachment, page),
  };
  const existing = duplicate(attachment, change, previous);
  if (existing) {
    change.unchanged = true;
    change.annotationKey = existing.annotationKey;
    change.uri = annotationURI(attachment, page, existing.annotationKey);
  }
  if (rects && !quote) {
    try {
      const crop = bounds(rects);
      const rect =
        crop[0] < crop[2] && crop[1] < crop[3]
          ? crop
          : bounds(change.position.rects);
      const { data, mimeType } = await renderPdfImage(
        attachment,
        { page, rect, maxEdgePx: 512 },
        signal,
      );
      change.thumbnail = { data, mimeType };
    } catch (error) {
      signal?.throwIfAborted();
      logWarn("Could not render the annotation preview", error);
    }
  }
  return change;
}

export async function saveAnnotation(
  attachment: Zotero.Item,
  change: ApprovedAnnotationChange,
  trackNew: (item: Zotero.Item) => void,
) {
  // Recheck inside the transaction, including earlier writes in the same batch.
  const existing = duplicate(attachment, change);
  if (existing?.annotationKey)
    return {
      status: "unchanged" as const,
      annotationKey: existing.annotationKey,
      uri: annotationURI(attachment, change.page, existing.annotationKey),
    };
  if (change.unchanged)
    throw new Error(
      "The matching annotation is no longer available. Review the proposal again.",
    );
  const item = new Zotero.Item("annotation");
  trackNew(item);
  item.libraryID = attachment.libraryID;
  item.parentID = attachment.id;
  item.annotationType = change.type;
  if (change.type !== "note" && change.text) item.annotationText = change.text;
  item.annotationComment = change.comment;
  item.annotationColor = change.color;
  item.annotationPageLabel = change.pageLabel;
  item.annotationSortIndex = change.sortIndex;
  item.annotationPosition = JSON.stringify(change.position);
  for (const tag of change.tags) item.addTag(tag);
  await item.save({ skipSelect: true });
  return {
    status: "applied" as const,
    annotationKey: item.key,
    uri: annotationURI(attachment, change.page, item.key),
  };
}
