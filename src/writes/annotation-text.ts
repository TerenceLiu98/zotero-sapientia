import type { Rect } from "../context/annotation-format";

export interface TextItem {
  str: string;
  transform: readonly number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

interface QuoteQuery {
  quote: string;
  contextBefore?: string;
  contextAfter?: string;
  occurrence?: number;
}

const graphemes = new Intl.Segmenter();

// Retain UTF-16 source spans so expansions like ﬃ and composed accents map
// back to whole source glyphs even when a match starts or ends inside one.
function indexText(source: string, relaxed: boolean) {
  let text = "";
  const spans: { start: number; end: number }[] = [];
  // Mask line breaks as ignored characters without shifting source indices.
  const joined = source.replace(/-\r?\n(?=\p{Ll})/gu, (s) =>
    "\u00ad".repeat(s.length),
  );
  for (const { segment, index } of graphemes.segment(joined)) {
    const normalized = segment
      .normalize("NFKC")
      .replace(/\u00ad/g, "")
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[‐‑‒–—―]/g, "-");
    const span = { start: index, end: index + segment.length };
    for (let i = 0; i < normalized.length; i++) {
      let char = normalized[i];
      if (/\s/u.test(char)) {
        if (!text || text.endsWith(" ")) continue;
        char = " ";
      } else if (
        relaxed &&
        text.endsWith(" ") &&
        (/\p{P}/u.test(char) || /\p{P}/u.test(text[text.length - 2]))
      ) {
        text = text.slice(0, -1);
        spans.pop();
      }
      text += char;
      spans.push(span);
    }
  }
  if (text.endsWith(" ")) spans.pop();
  return { text: text.trimEnd(), spans };
}

export function normalizeQuote(text: string): string {
  return indexText(text, false).text;
}

function selectMatch(
  text: string,
  length: number,
  matches: number[],
  query: QuoteQuery,
  relaxed: boolean,
) {
  if (matches.length === 1) return matches[0];

  const before = indexText(query.contextBefore ?? "", relaxed).text;
  const after = indexText(query.contextAfter ?? "", relaxed).text;
  let bestScore = 0;
  let best: number | undefined;
  for (const i of matches) {
    const end = i + length;
    const left = text.slice(Math.max(0, i - 120), i).trimEnd();
    const right = text.slice(end, end + 120).trimStart();
    let score = 0;
    if (before && left.includes(before)) score += left.endsWith(before) ? 2 : 1;
    if (after && right.includes(after))
      score += right.startsWith(after) ? 2 : 1;
    if (score > bestScore) {
      best = i;
      bestScore = score;
    } else if (score === bestScore) best = undefined;
  }
  if (best !== undefined) return best;

  const { occurrence } = query;
  if (occurrence !== undefined) {
    const start = matches[occurrence - 1];
    if (start === undefined)
      throw new Error(`Invalid occurrence. Choose 1 to ${matches.length}.`);
    return start;
  }
  const snippets = matches.map(
    (i, n) => `${n + 1}. ${text.slice(Math.max(0, i - 30), i + length + 30)}`,
  );
  throw new Error(
    "Ambiguous PDF quote. Supply contextBefore, contextAfter or occurrence.\n" +
      snippets.join("\n"),
  );
}

function findQuote(source: string, query: QuoteQuery) {
  for (const relaxed of [false, true]) {
    const needle = indexText(query.quote, relaxed).text;
    if (!needle) break;
    const { text, spans } = indexText(source, relaxed);
    const matches: number[] = [];
    for (
      let i = text.indexOf(needle);
      i !== -1;
      i = text.indexOf(needle, i + 1)
    )
      matches.push(i);
    if (!matches.length) continue;

    const start = selectMatch(text, needle.length, matches, query, relaxed);
    return {
      start: spans[start].start,
      end: spans[start + needle.length - 1].end,
    };
  }
  throw new Error(
    "Quote not found. Check the page with read_current_paper or use read_pdf_page_image and provide rects.",
  );
}

function addFragment(
  rects: Rect[],
  item: TextItem,
  start: number,
  end: number,
) {
  const [a, b, c, d, x, y] = item.transform;
  const scale = Math.hypot(a, b);
  const vertical = Math.hypot(c, d);
  const height = item.height || vertical;
  // PDF.js reports width and height in user units, so only apply the
  // direction of the transform axes when projecting the four corners.
  const unit = item.width / item.str.length / scale;
  const dx = (c / vertical) * height;
  const dy = (d / vertical) * height;
  const xs = [x + a * unit * start, x + a * unit * end];
  const ys = [y + b * unit * start, y + b * unit * end];
  const left = Math.min(...xs) + Math.min(0, dx);
  const right = Math.max(...xs) + Math.max(0, dx);
  const bottom = Math.min(...ys) + Math.min(0, dy);
  const top = Math.max(...ys) + Math.max(0, dy);
  const rect: Rect = [left, bottom, right, top];
  if (!rect.every(Number.isFinite) || left >= right || bottom >= top)
    throw new Error(
      "Invalid PDF text bounds. Use read_pdf_page_image and provide rects.",
    );

  const prev = rects.at(-1);
  if (prev) {
    const overlap = Math.min(prev[3], top) - Math.max(prev[1], bottom);
    const gap = Math.max(left - prev[2], prev[0] - right);
    if (
      overlap >= 0.5 * Math.min(top - bottom, prev[3] - prev[1]) &&
      gap <= 2 * height
    ) {
      rects[rects.length - 1] = [
        Math.min(prev[0], left),
        Math.min(prev[1], bottom),
        Math.max(prev[2], right),
        Math.max(prev[3], top),
      ];
      return;
    }
  }
  rects.push(rect);
}

export function anchorQuote(
  items: readonly (TextItem | { type: string; id?: string })[],
  query: QuoteQuery,
) {
  const runs = items.filter((item): item is TextItem => "str" in item);
  const source = runs
    .map((item) => item.str + (item.hasEOL ? "\n" : ""))
    .join("");
  const { start, end } = findQuote(source, query);
  const rects: Rect[] = [];
  let offset = 0;
  for (const item of runs) {
    if (offset >= end) break;
    const from = Math.max(0, start - offset);
    const to = Math.min(item.str.length, end - offset);
    if (from < to && item.str.slice(from, to).trim())
      addFragment(rects, item, from, to);
    offset += item.str.length + Number(item.hasEOL);
  }
  return { rects, charOffset: start, text: source.slice(start, end) };
}
