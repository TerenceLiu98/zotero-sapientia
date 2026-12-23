import { z } from "zod";
import { paperMetadata } from "./paper";

const collectionPagination = {
  cursor: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Pass nextCursor from the previous page with the same filters."),
  limit: z.number().int().min(1).max(100).default(25),
};
const filter = z.string().trim().min(1).max(1024).optional();

type ParsedDate =
  | { kind: "date"; year: number; month: number; day: number }
  | { kind: "instant"; ms: number };

function parseDate(value: string): ParsedDate | undefined {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (date) {
    const year = Number(date[1]);
    const month = Number(date[2]);
    const day = Number(date[3]);
    const probe = new Date(year, month - 1, day);
    if (
      probe.getFullYear() !== year ||
      probe.getMonth() !== month - 1 ||
      probe.getDate() !== day
    )
      return;
    return { kind: "date", year, month, day };
  }
  const timestamp =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  if (!timestamp) return;
  const [year, month, day, hour, minute, second] = timestamp
    .slice(1, 7)
    .map(Number);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    return;
  let offset = 0;
  const zone = timestamp[8];
  if (zone !== "Z") {
    const sign = zone.startsWith("-") ? -1 : 1;
    const offsetHours = Number(zone.slice(1, 3));
    const offsetMinutes = Number(zone.slice(4, 6));
    if (offsetHours > 23 || offsetMinutes > 59) return;
    offset = sign * (offsetHours * 60 + offsetMinutes) * 60_000;
  }
  const milliseconds = Number((timestamp[7] ?? "").padEnd(3, "0").slice(0, 3));
  return {
    kind: "instant",
    ms:
      Date.UTC(year, month - 1, day, hour, minute, second, milliseconds) -
      offset,
  };
}

function dateBoundary(value: string, edge: "start" | "end"): number {
  const parsed = parseDate(value);
  if (!parsed) throw new Error(`Invalid date filter '${value}'.`);
  if (parsed.kind === "instant") return parsed.ms;
  if (edge === "start")
    return new Date(parsed.year, parsed.month - 1, parsed.day).getTime();
  return new Date(parsed.year, parsed.month - 1, parsed.day + 1).getTime() - 1;
}

function sqlDateTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function sqlTimestamp(value: string): number {
  return Date.parse(`${value.replace(" ", "T")}Z`);
}

const dateFilter = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => parseDate(value) !== undefined, {
    message: "Use YYYY-MM-DD or an ISO 8601 timestamp with a timezone.",
  })
  .optional();

export const librarySearchSchema = z.strictObject({
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(100).default(25),
  title: filter,
  author: filter,
  doi: filter,
  year: z
    .string()
    .regex(/^\d{4}$/)
    .optional(),
  tag: filter,
  collectionID: z.number().int().positive().optional(),
  collectionKey: filter,
  query: filter,
  queryMode: z
    .enum(["everything", "fields", "titleCreatorYear", "fulltext"])
    .default("everything"),
  addedAfter: dateFilter,
  addedBefore: dateFilter,
  modifiedAfter: dateFilter,
  modifiedBefore: dateFilter,
  sort: z
    .enum(["dateAdded", "dateModified", "year", "title", "itemID"])
    .default("dateAdded"),
  direction: z.enum(["asc", "desc"]).optional(),
  includeAbstract: z.boolean().default(false),
});

export const libraryCollectionsSchema = z.strictObject({
  ...collectionPagination,
  name: filter,
});

export function isPersonalPaper(
  item: Zotero.Item | false | undefined,
): item is Zotero.Item {
  return (
    !!item &&
    item.libraryID === Zotero.Libraries.userLibraryID &&
    !item.deleted &&
    !item.isFeedItem &&
    item.isRegularItem()
  );
}

export async function resolveLibraryPaper({
  itemID,
  itemKey,
  libraryID,
}: {
  itemID?: number;
  itemKey?: string;
  libraryID?: number;
}): Promise<Zotero.Item | undefined> {
  const personal = Zotero.Libraries.userLibraryID;
  if (libraryID !== undefined && libraryID !== personal) return;
  const item =
    itemID !== undefined
      ? await Zotero.Items.getAsync(itemID)
      : itemKey !== undefined &&
        (await Zotero.Items.getByLibraryAndKeyAsync(personal, itemKey));
  if (isPersonalPaper(item) && (itemKey === undefined || item.key === itemKey))
    return item;
}

export async function resolveLibraryCollection({
  collectionID,
  collectionKey,
  libraryID,
}: {
  collectionID?: number;
  collectionKey?: string;
  libraryID?: number;
}): Promise<Zotero.Collection | undefined> {
  const personal = Zotero.Libraries.userLibraryID;
  if (libraryID !== undefined && libraryID !== personal) return;
  const collection =
    collectionID !== undefined
      ? await Zotero.Collections.getAsync(collectionID)
      : collectionKey !== undefined &&
        (await Zotero.Collections.getByLibraryAndKeyAsync(
          personal,
          collectionKey,
        ));
  if (
    !collection ||
    (collectionKey !== undefined && collection.key !== collectionKey)
  )
    return;
  let current = collection;
  while (current.libraryID === personal && !current.deleted) {
    if (!current.parentID) return collection;
    const parent = await Zotero.Collections.getAsync(current.parentID);
    if (!parent) return;
    current = parent;
  }
}

export async function searchLibrary({
  offset,
  limit,
  title,
  author,
  doi,
  year,
  tag,
  collectionID,
  collectionKey,
  query,
  queryMode,
  addedAfter,
  addedBefore,
  modifiedAfter,
  modifiedBefore,
  sort,
  direction,
  includeAbstract,
}: z.infer<typeof librarySearchSchema>) {
  const search = new Zotero.Search({
    libraryID: Zotero.Libraries.userLibraryID,
  });
  // Zotero 10 maps child note, attachment, and annotation matches to their
  // top-level item and keeps results unique. zotero-types predates this operator.
  search.addCondition("resultLevel", "item" as _ZoteroTypes.Search.Operator);
  if (title !== undefined) search.addCondition("title", "contains", title);
  if (author !== undefined) search.addCondition("author", "contains", author);
  if (doi !== undefined)
    search.addCondition(
      "DOI",
      "is",
      doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, ""),
    );
  if (year !== undefined) search.addCondition("year", "is", year);
  if (tag !== undefined) search.addCondition("tag", "is", tag);
  if (collectionID !== undefined || collectionKey !== undefined) {
    const collection = await resolveLibraryCollection({
      collectionID,
      collectionKey,
    });
    if (!collection)
      throw new Error(
        "The collection is outside the personal library or unavailable.",
      );
    search.addCondition("collection", "is", collection.key);
  }
  if (query !== undefined) {
    const condition =
      queryMode === "everything"
        ? "quicksearch-everything"
        : queryMode === "fields"
          ? "quicksearch-fields"
          : queryMode === "titleCreatorYear"
            ? "quicksearch-titleCreatorYear"
            : "fulltextContent";
    search.addCondition(condition, "contains", query);
  }

  const addedStart =
    addedAfter === undefined ? undefined : dateBoundary(addedAfter, "start");
  const addedEnd =
    addedBefore === undefined ? undefined : dateBoundary(addedBefore, "end");
  const modifiedStart =
    modifiedAfter === undefined
      ? undefined
      : dateBoundary(modifiedAfter, "start");
  const modifiedEnd =
    modifiedBefore === undefined
      ? undefined
      : dateBoundary(modifiedBefore, "end");
  // Zotero compares SQL datetime values as UTC strings with open intervals.
  // Pad by one second in SQL, then apply exact inclusive bounds in JS.
  if (addedStart !== undefined)
    search.addCondition("dateAdded", "isAfter", sqlDateTime(addedStart - 1000));
  if (addedEnd !== undefined)
    search.addCondition("dateAdded", "isBefore", sqlDateTime(addedEnd + 1000));
  if (modifiedStart !== undefined)
    search.addCondition(
      "dateModified",
      "isAfter",
      sqlDateTime(modifiedStart - 1000),
    );
  if (modifiedEnd !== undefined)
    search.addCondition(
      "dateModified",
      "isBefore",
      sqlDateTime(modifiedEnd + 1000),
    );

  const ids = await search.search();
  const items: Zotero.Item[] = [];
  const batchSize = 500;
  for (let index = 0; index < ids.length; index += batchSize) {
    const batch = await Zotero.Items.getAsync(
      ids.slice(index, index + batchSize),
    );
    items.push(...batch.filter(isPersonalPaper));
  }

  const filtered = items.filter((item) => {
    const added = sqlTimestamp(item.dateAdded);
    const modified = sqlTimestamp(item.dateModified);
    return (
      (addedStart === undefined || added >= addedStart) &&
      (addedEnd === undefined || added <= addedEnd) &&
      (modifiedStart === undefined || modified >= modifiedStart) &&
      (modifiedEnd === undefined || modified <= modifiedEnd)
    );
  });

  const order =
    direction ?? (sort === "title" || sort === "itemID" ? "asc" : "desc");
  const factor = order === "asc" ? 1 : -1;
  filtered.sort((a, b) => {
    let comparison = 0;
    switch (sort) {
      case "dateAdded":
        comparison = sqlTimestamp(a.dateAdded) - sqlTimestamp(b.dateAdded);
        break;
      case "dateModified":
        comparison =
          sqlTimestamp(a.dateModified) - sqlTimestamp(b.dateModified);
        break;
      case "year":
        comparison = a
          .getField("year")
          .replace(/^0000$/, "")
          .localeCompare(b.getField("year").replace(/^0000$/, ""));
        break;
      case "title":
        comparison = a.getDisplayTitle().localeCompare(b.getDisplayTitle());
        break;
      case "itemID":
        comparison = a.id - b.id;
        break;
    }
    return factor * (comparison || a.id - b.id);
  });

  const total = filtered.length;
  const page = filtered.slice(offset, offset + limit);
  return {
    total,
    items: page.map((item) => {
      const metadata = paperMetadata(item);
      return {
        itemID: metadata.itemID,
        itemKey: metadata.itemKey,
        libraryID: metadata.libraryID,
        itemType: metadata.itemType,
        title: metadata.title,
        authors: metadata.authors,
        year: metadata.year,
        doi: metadata.doi,
        publicationTitle: metadata.publicationTitle,
        dateAdded: metadata.dateAdded,
        dateModified: metadata.dateModified,
        tags: item.getTags().map(({ tag }) => tag),
        ...(includeAbstract && { abstract: metadata.abstract }),
      };
    }),
    nextOffset: offset + page.length < total ? offset + page.length : null,
  };
}

export function listLibraryCollections({
  name,
  cursor = 0,
  limit,
}: z.infer<typeof libraryCollectionsSchema>) {
  const personal = Zotero.Libraries.userLibraryID;
  const query = name?.toLowerCase();
  const results = Zotero.Collections.getByLibrary(personal, true)
    .filter(
      (collection) =>
        collection.libraryID === personal &&
        !collection.deleted &&
        collection.id > cursor &&
        (query === undefined || collection.name.toLowerCase().includes(query)),
    )
    .sort((a, b) => a.id - b.id);
  return {
    collections: results.slice(0, limit).map((collection) => ({
      collectionID: collection.id,
      collectionKey: collection.key,
      name: collection.name,
      parentCollectionKey: collection.parentKey || null,
    })),
    nextCursor: results.length > limit ? results[limit - 1].id : null,
  };
}
