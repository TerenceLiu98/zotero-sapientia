import { z } from "zod";
import { requireWindow } from "../../utils/globals";

export const WIKI_COLLECTION = "Sapientia Wiki";
export const PAPER_TAG = "sapientia:wiki:paper";
export const CONCEPT_TAG = "sapientia:wiki:concept";
const dataPrefix = "#sapientia-wiki=";

const evidence = z.object({
  attachmentKey: z.string(),
  page: z.number().int().positive(),
  quote: z.string(),
  url: z
    .string()
    .regex(/^zotero:\/\/open-pdf\/library\/items\/[A-Z0-9]{8}\?page=\d+$/),
});
const finding = z.object({ text: z.string(), evidence: z.array(evidence) });
const link = z.object({
  targetKey: z.string(),
  label: z.string(),
  evidence: z.array(evidence),
});
const contribution = z.object({
  paperKey: z.string(),
  evidence: z.array(evidence),
  links: z.array(link),
});
const recordSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("paper"),
    summary: z.string(),
    findings: z.array(finding),
    links: z.array(link),
  }),
  z.object({
    kind: z.literal("concept"),
    summary: z.string(),
    aliases: z.array(z.string()),
    contributions: z.array(contribution),
  }),
]);
const payloadSchema = z.object({
  record: recordSchema,
  lines: z.array(z.string()),
});

export type WikiRecord = z.infer<typeof recordSchema>;

function documentFor(html: string): Document {
  const Parser =
    typeof DOMParser === "undefined" ? requireWindow().DOMParser : DOMParser;
  return new Parser().parseFromString(html, "text/html");
}

function managedBlock(doc: Document) {
  const marker = doc.querySelector<HTMLAnchorElement>(
    `a[href*="${dataPrefix}"]`,
  );
  if (!marker) return;
  const block = marker.closest("blockquote");
  if (!block) return;
  return { marker, block };
}

export function readWikiNote(html: string) {
  const doc = documentFor(html);
  const location = managedBlock(doc);
  if (!location) return;
  const title = doc
    .querySelector("h1")
    ?.textContent?.replace(/^\[WIKI\]\s*/i, "")
    .trim();
  const payload = readPayload(location.marker);
  if (payload && title) return { title, record: payload.record };
}

function readPayload(marker: Element) {
  const href = marker.getAttribute("href") ?? "";
  try {
    const data = JSON.parse(
      decodeURIComponent(
        href.slice(href.indexOf(dataPrefix) + dataPrefix.length),
      ),
    ) as unknown;
    const result = payloadSchema.safeParse(data);
    if (result.success) return result.data;
  } catch {
    return;
  }
}

function lineText(element: Element) {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim();
}

function preserveUserLines(block: Element, marker: Element) {
  const payload = readPayload(marker);
  if (!payload) return;
  const generated = [...payload.lines];
  for (const line of Array.from(block.children)) {
    if (line.contains(marker)) continue;
    const text = lineText(line);
    const index = generated.indexOf(text);
    if (index >= 0) generated.splice(index, 1);
    else if (text || line.querySelector("img, table")) block.before(line);
  }
}

function noteLink(key: string) {
  return `zotero://select/library/items/${key}`;
}

export function writeWikiNote(
  noteKey: string,
  title: string,
  record: WikiRecord,
  titles: Map<string, string>,
  existing = "",
): string {
  const doc = documentFor(existing);
  const location = managedBlock(doc);
  const root = doc.body!.querySelector("div[data-schema-version]") ?? doc.body!;
  const block = doc.createElement("blockquote");
  const add = (tag: string, text: string, parent: Element = block) => {
    const element = doc.createElement(tag);
    element.textContent = text;
    parent.append(element);
    return element;
  };
  const anchor = (parent: Element, label: string, href: string) => {
    add("a", label, parent).setAttribute("href", href);
  };
  const sources = (sources: z.infer<typeof evidence>[]) => {
    for (const { page, quote, url } of sources) {
      const p = add("p", `“${quote}” `);
      anchor(p, `PDF ${page}`, url);
    }
  };
  const relationships = (links: z.infer<typeof link>[]) => {
    for (const { targetKey, label, evidence } of links) {
      const p = add("p", `${label} `);
      anchor(p, titles.get(targetKey) ?? targetKey, noteLink(targetKey));
      sources(evidence);
    }
  };

  if (!location) {
    const heading = doc.createElement("h1");
    heading.textContent = `[WIKI] ${title}`;
    root.prepend(heading);
  }
  add("p", record.summary);
  if (record.kind === "paper") {
    for (const finding of record.findings) {
      add("p", finding.text);
      sources(finding.evidence);
    }
    relationships(record.links);
  } else {
    if (record.aliases.length) add("p", record.aliases.join(" · "));
    for (const { paperKey, evidence, links } of record.contributions) {
      anchor(
        add("p", ""),
        titles.get(paperKey) ?? paperKey,
        noteLink(paperKey),
      );
      sources(evidence);
      relationships(links);
    }
  }
  // Keep the generated record and its original text in a native note link.
  const payload = { record, lines: Array.from(block.children, lineText) };
  anchor(
    add("p", ""),
    WIKI_COLLECTION,
    noteLink(noteKey) +
      dataPrefix +
      encodeURIComponent(JSON.stringify(payload)),
  );
  if (location) {
    preserveUserLines(location.block, location.marker);
    location.block.replaceWith(block);
  } else root.append(block);
  return String(doc.body!.innerHTML);
}
