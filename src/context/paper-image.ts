import { z } from "zod";
import type { ImageSelection } from "../chat/transcript";
import { isPdfImageTarget } from "./paper";
import {
  PdfImageError,
  renderImageAnnotation,
  renderPdfImage,
} from "./pdf-image";

const imagePosition = z.object({
  pageIndex: z.number().int().nonnegative(),
  rects: z.tuple([z.tuple([z.number(), z.number(), z.number(), z.number()])]),
});

async function annotationImage(
  attachment: Zotero.Item,
  annotation: Zotero.Item,
  signal?: AbortSignal,
) {
  const {
    pageIndex,
    rects: [rect],
  } = imagePosition.parse(JSON.parse(annotation.annotationPosition));
  try {
    return await renderImageAnnotation(attachment, annotation, {}, signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (await Zotero.Annotations.hasCacheImage(annotation)) throw error;
    const image = await renderPdfImage(
      attachment,
      { page: pageIndex + 1, rect },
      signal,
    );
    return {
      ...image,
      pageLabel: annotation.annotationPageLabel || image.pageLabel,
      uri: `${image.uri}&annotation=${annotation.key}`,
    };
  }
}

/** Capture a zero-based PDF page or a saved image annotation. */
export async function capturePdfImage(
  attachment: Zotero.Item,
  target: number | Zotero.Item,
  signal?: AbortSignal,
): Promise<ImageSelection> {
  const annotation = typeof target === "number" ? undefined : target;
  if (!isPdfImageTarget(attachment, annotation))
    throw new PdfImageError("The PDF or image annotation is unavailable.");
  const item = attachment.parentItem ?? attachment;
  const image =
    typeof target === "number"
      ? await renderPdfImage(attachment, { page: target + 1 }, signal)
      : await annotationImage(attachment, target, signal);
  return {
    kind: "image",
    attachmentKey: attachment.key,
    itemKey: item.key,
    itemTitle: item.getDisplayTitle(),
    libraryID: item.libraryID,
    pageIndex: image.page - 1,
    pageLabel: image.pageLabel,
    rect: image.rect,
    annotationKey: annotation?.key,
    comment: annotation?.annotationComment || undefined,
    uri: image.uri,
    width: image.width,
    height: image.height,
    mimeType: image.mimeType,
    data: image.data,
  };
}
