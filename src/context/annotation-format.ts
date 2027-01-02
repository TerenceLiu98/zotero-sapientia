import { z } from "zod";

export const annotationColor = /^#[\da-f]{6}$/i;
export const annotationRect = z.tuple([
  z.number(),
  z.number(),
  z.number(),
  z.number(),
]);
export type Rect = z.infer<typeof annotationRect>;
export const positionSchema = z.object({
  pageIndex: z.number().int().nonnegative(),
  rects: z.array(annotationRect).min(1),
  nextPageRects: z.array(annotationRect).optional(),
});

export function annotationSortIndex(
  pageIndex: number,
  charOffset = 0,
  topOffset = 0,
) {
  const top = Math.max(0, Math.min(99999, Math.round(topOffset)));
  return [
    String(pageIndex).padStart(5, "0"),
    String(charOffset).padStart(6, "0"),
    String(top).padStart(5, "0"),
  ].join("|");
}
