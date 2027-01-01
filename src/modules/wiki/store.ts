import { pdfURI } from "../../context/paper";
import { isPersonalPaper } from "../../context/library";
import { runItemTransaction } from "../../writes/apply";
import {
  type WikiEvidence,
  type WikiFinding,
  type WikiLink,
  type WikiPage,
  type WikiProposal,
  type WikiSource,
} from "./model";
import {
  CONCEPT_TAG,
  PAPER_TAG,
  WIKI_COLLECTION,
  readWikiNote,
  writeWikiNote,
  type WikiRecord,
} from "./note";

interface StoredPage {
  item: Zotero.Item;
  html: string;
  title: string;
  record: WikiRecord;
}

interface NoteChange {
  key: string;
  title: string;
  record: WikiRecord;
  previous?: StoredPage;
}

type ReviewLink = { title: string; label: string; evidence: WikiEvidence[] };

export interface WikiReview {
  changes: {
    kind: WikiPage["kind"];
    action: "create" | "update";
    title: string;
    summary: string;
    findings: WikiFinding[];
    links: ReviewLink[];
    removedLinks: ReviewLink[];
    addedAliases: string[];
  }[];
}

const snapshots = new WeakMap<WikiPage[], StoredPage[]>();
const prepared = new WeakMap<
  WikiReview,
  {
    source: WikiSource;
    before: StoredPage[];
    writes: NoteChange[];
    titles: Map<string, string>;
  }
>();

async function taggedNotes(libraryID: number, tag: string) {
  const search = new Zotero.Search({ libraryID });
  search.addCondition("itemType", "is", "note");
  search.addCondition("tag", "is", tag);
  return new Set(await search.search());
}

async function readPages(): Promise<StoredPage[]> {
  const libraryID = Zotero.Libraries.userLibraryID;
  const papers = await taggedNotes(libraryID, PAPER_TAG);
  const concepts = await taggedNotes(libraryID, CONCEPT_TAG);
  const notes = await Zotero.Items.getAsync([
    ...new Set([...papers, ...concepts]),
  ]);
  await Zotero.Items.loadDataTypes(notes, ["note"]);
  return notes
    .flatMap((item) => {
      if (item.deleted || item.libraryID !== libraryID || !item.isNote())
        return [];
      const html = item.getNote();
      const parsed = readWikiNote(html);
      if (!parsed) return [];
      const paper = parsed.record.kind === "paper";
      if (
        paper !== !!item.parentID ||
        !(paper ? papers : concepts).has(item.id)
      )
        return [];
      return [{ item, html, ...parsed }];
    })
    .sort((a, b) => a.item.key.localeCompare(b.item.key));
}

function asPage(key: string, title: string, record: WikiRecord): WikiPage {
  const { kind, summary } = record;
  if (kind === "paper") {
    return {
      key,
      kind,
      title,
      summary,
      aliases: [],
      findings: record.findings,
      links: record.links,
    };
  }
  const links = new Map<string, WikiLink>();
  for (const part of record.contributions) {
    for (const { targetKey, label, evidence } of [
      {
        targetKey: part.paperKey,
        label: "Discussed in",
        evidence: part.evidence,
      },
      ...part.links,
    ]) {
      const id = JSON.stringify([targetKey, label]);
      const existing = links.get(id);
      if (existing) existing.evidence.push(...evidence);
      else links.set(id, { targetKey, label, evidence: [...evidence] });
    }
  }
  return {
    key,
    kind,
    title,
    summary,
    aliases: record.aliases,
    findings: [],
    links: [...links.values()],
  };
}

export async function listWikiPages(): Promise<WikiPage[]> {
  const stored = await readPages();
  const pages = stored.map(({ item, title, record }) =>
    asPage(item.key, title, record),
  );
  snapshots.set(pages, stored);
  return pages;
}

async function paperNote(paper: Zotero.Item) {
  const children = paper.getNotes();
  if (!children.length) return;
  const tagged = await taggedNotes(paper.libraryID, PAPER_TAG);
  const matches = children.filter((id) => tagged.has(id));
  if (matches.length > 1)
    throw new Error("This paper has multiple Wiki notes.");
  return matches.length
    ? (await Zotero.Items.getAsync(matches[0])) || undefined
    : undefined;
}

export async function hasWikiPaper(item: Zotero.Item): Promise<boolean> {
  return isPersonalPaper(item) && !!(await paperNote(item));
}

async function resolveSource(source: WikiSource) {
  const { libraryID, paperKey, attachmentKey } = source;
  if (libraryID !== Zotero.Libraries.userLibraryID)
    throw new Error("Wiki is available in My Library.");
  const [paper, attachment] = await Promise.all([
    Zotero.Items.getByLibraryAndKeyAsync(libraryID, paperKey),
    Zotero.Items.getByLibraryAndKeyAsync(libraryID, attachmentKey),
  ]);
  if (
    !isPersonalPaper(paper) ||
    !paper.isEditable() ||
    !attachment ||
    attachment.deleted ||
    !attachment.isPDFAttachment() ||
    attachment.parentID !== paper.id
  ) {
    throw new Error("The original paper and PDF are no longer available.");
  }
  return { paper, attachment };
}

function normalizeQuote(text: string) {
  return text
    .normalize("NFKC")
    .replace(/\u00ad/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function uniqueEvidence(evidence: WikiEvidence[]) {
  return [
    ...new Map(
      evidence.map((source) => [
        JSON.stringify([
          source.attachmentKey,
          source.page,
          normalizeQuote(source.quote),
        ]),
        source,
      ]),
    ).values(),
  ];
}

export async function prepareWikiUpdate(
  source: WikiSource,
  proposal: WikiProposal,
  snapshot: WikiPage[],
): Promise<WikiReview> {
  const before = snapshots.get(snapshot);
  if (!before) throw new Error("Refresh the Wiki before preparing an update.");
  const { paper, attachment } = await resolveSource(source);
  const pages = new Map(
    source.pages.map(({ page, text }) => [page, normalizeQuote(text)]),
  );
  const bind = (excerpts: { page: number; quote: string }[]) =>
    uniqueEvidence(
      excerpts.map(({ page, quote }) => {
        const normalized = normalizeQuote(quote);
        if (!normalized || !pages.get(page)?.includes(normalized))
          throw new Error(
            `A source excerpt could not be verified on PDF page ${page}.`,
          );
        return {
          attachmentKey: attachment.key,
          page,
          quote,
          url: `${pdfURI(attachment)}?page=${page}`,
        };
      }),
    );
  const currentNote = await paperNote(paper);
  const previousPaper = before.find(
    ({ item, record }) =>
      record.kind === "paper" && item.id === currentNote?.id,
  );
  if (currentNote && !previousPaper)
    throw new Error("The paper's Wiki note changed. Refresh and start again.");
  const paperKey =
    previousPaper?.item.key ?? Zotero.Utilities.generateObjectKey();
  const titles = new Map(before.map(({ item, title }) => [item.key, title]));
  const paperTitle = previousPaper?.title ?? proposal.paperTitle;
  titles.set(paperKey, paperTitle);
  const concepts = new Map<string, NoteChange>();
  const ids = new Map<string, string>();
  const paperLinks: WikiLink[] = [];

  for (const concept of proposal.concepts) {
    if (ids.has(concept.id))
      throw new Error("The proposal repeated a concept ID.");
    const previous =
      concept.existingKey &&
      before.find(
        ({ item, record }) =>
          item.key === concept.existingKey && record.kind === "concept",
      );
    if (concept.existingKey && !previous)
      throw new Error("A proposed concept is no longer in the Wiki.");
    const prior =
      previous && previous.record.kind === "concept"
        ? previous.record
        : undefined;
    const key = concept.existingKey ?? Zotero.Utilities.generateObjectKey();
    if (concepts.has(key))
      throw new Error("Use one proposal entry per concept.");
    const title = (previous && previous.title) || concept.title;
    const evidence = bind(concept.evidence);
    const aliases = [
      ...new Set([
        ...(prior?.aliases ?? []),
        concept.title,
        ...concept.aliases,
      ]),
    ].filter((alias) => alias !== title);
    const record: WikiRecord = {
      kind: "concept",
      summary: concept.definition,
      aliases,
      contributions: [
        ...(prior?.contributions.filter((part) => part.paperKey !== paperKey) ??
          []),
        { paperKey, evidence, links: [] },
      ],
    };
    ids.set(concept.id, key);
    titles.set(key, title);
    concepts.set(key, { key, title, record, previous: previous || undefined });
    paperLinks.push({ targetKey: key, label: "Discusses", evidence });
  }

  for (const relationship of proposal.relationships) {
    const from = ids.get(relationship.from);
    const to = ids.get(relationship.to);
    const record = from && concepts.get(from)?.record;
    if (!record || record.kind !== "concept" || !to || from === to)
      throw new Error("A relationship must connect two proposed concepts.");
    const part = record.contributions.at(-1)!;
    const evidence = bind(relationship.evidence);
    const existing = part.links.find(
      (link) => link.targetKey === to && link.label === relationship.label,
    );
    if (existing)
      existing.evidence = uniqueEvidence([...existing.evidence, ...evidence]);
    else
      part.links.push({ targetKey: to, label: relationship.label, evidence });
  }

  for (const previous of before) {
    const { record, item, title } = previous;
    if (
      record.kind !== "concept" ||
      concepts.has(item.key) ||
      !record.contributions.some((part) => part.paperKey === paperKey)
    )
      continue;
    concepts.set(item.key, {
      key: item.key,
      title,
      previous,
      record: {
        ...record,
        contributions: record.contributions.filter(
          (part) => part.paperKey !== paperKey,
        ),
      },
    });
  }

  const paperRecord: WikiRecord = {
    kind: "paper",
    summary: proposal.summary,
    findings: proposal.findings.map(({ text, evidence }) => ({
      text,
      evidence: bind(evidence),
    })),
    links: paperLinks,
  };
  const writes: NoteChange[] = [
    {
      key: paperKey,
      title: paperTitle,
      record: paperRecord,
      previous: previousPaper,
    },
    ...concepts.values(),
  ];
  const review: WikiReview = {
    changes: writes.map(({ key, title, record, previous }) => {
      const page = asPage(key, title, record);
      const prior = previous && asPage(key, previous.title, previous.record);
      const reviewLink = ({
        targetKey,
        label,
        evidence,
      }: WikiLink): ReviewLink => ({
        title: titles.get(targetKey) ?? targetKey,
        label,
        evidence,
      });
      const removedLinks = (prior?.links ?? []).flatMap((old) => {
        const next = page.links.find(
          ({ targetKey, label }) =>
            targetKey === old.targetKey && label === old.label,
        );
        if (!next) return [reviewLink(old)];
        const evidence = old.evidence.filter(
          (oldExcerpt) =>
            !next.evidence.some(
              (excerpt) =>
                excerpt.url === oldExcerpt.url &&
                normalizeQuote(excerpt.quote) ===
                  normalizeQuote(oldExcerpt.quote),
            ),
        );
        return evidence.length ? [reviewLink({ ...old, evidence })] : [];
      });
      return {
        kind: record.kind,
        action: previous ? "update" : "create",
        title,
        summary: page.summary,
        findings: page.findings,
        links: page.links.map(reviewLink),
        removedLinks,
        addedAliases: page.aliases.filter(
          (alias) => !prior?.aliases.includes(alias),
        ),
      };
    }),
  };
  prepared.set(review, { source, before, writes, titles });
  return review;
}

export async function applyWikiUpdate(review: WikiReview): Promise<void> {
  const plan = prepared.get(review);
  if (!plan) throw new Error("This Wiki proposal is no longer available.");
  prepared.delete(review);
  await runItemTransaction(async (track, trackNew) => {
    const { paper } = await resolveSource(plan.source);
    const current = await readPages();
    if (
      current.length !== plan.before.length ||
      current.some(
        ({ item, html }, index) =>
          item.key !== plan.before[index].item.key ||
          html !== plan.before[index].html,
      )
    ) {
      throw new Error("The Wiki changed after preview. Start a fresh review.");
    }
    const activePaperNote = await paperNote(paper);
    if (activePaperNote?.key !== plan.writes[0].previous?.item.key)
      throw new Error(
        "The paper's Wiki note changed after preview. Start a fresh review.",
      );

    let collection = Zotero.Collections.getByLibrary(paper.libraryID).find(
      (item) => !item.deleted && item.name === WIKI_COLLECTION,
    );
    if (!collection) {
      collection = new Zotero.Collection();
      Object.assign(collection, { libraryID: paper.libraryID });
      collection.name = WIKI_COLLECTION;
      trackNew(collection);
      await collection.save();
    }
    for (const { key, title, record, previous } of plan.writes) {
      const note = previous?.item ?? new Zotero.Item("note");
      if (!previous) {
        Object.assign(note, { libraryID: paper.libraryID });
        note.key = key;
        await note.loadPrimaryData(false);
        if (note.id)
          throw new Error(
            "A Wiki note with this key already exists. Start a fresh review.",
          );
        trackNew(note);
        if (record.kind === "paper") {
          note.parentID = paper.id;
          track(paper, "childItems");
        }
      }
      if (previous) track(note, "note", "primaryData", "tags", "collections");
      note.setNote(
        writeWikiNote(key, title, record, plan.titles, previous?.html),
      );
      note.addTag(record.kind === "paper" ? PAPER_TAG : CONCEPT_TAG);
      if (record.kind === "concept") note.addToCollection(collection.id);
      await note.save();
    }
  });
}
