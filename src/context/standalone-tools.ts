import { z } from "zod";
import { writeError } from "../writes/approval";
import { listWikiPages } from "../modules/wiki/store";
import {
  libraryCollectionsSchema,
  librarySearchSchema,
  listLibraryCollections,
  searchLibrary,
} from "./library";
import {
  currentAttachment,
  describeAttachment,
  paperAttachments,
  paperMetadata,
  readActivePaper,
  readActivePaperSelection,
  type PaperContext,
  type SelectedText,
} from "./paper";
import {
  pdfImageDescription,
  pdfImageSchema,
  readPaperAnnotationsResult,
  readPaperNotesResult,
  readPaperSelectionResult,
  readPaperTagsResult,
  readPdf,
  readPdfImage,
  toolError,
  toolResult,
} from "./paper-tools";

export interface StandaloneToolDeps {
  activePaper(): PaperContext | undefined;
  activeSelection(): SelectedText | undefined;
}

export function standaloneToolDeps(): StandaloneToolDeps {
  return {
    activePaper: readActivePaper,
    activeSelection() {
      const window = Zotero.getMainWindow() as Window | null | undefined;
      return window ? readActivePaperSelection(window) : undefined;
    },
  };
}

const item = {
  itemKey: z.string().min(1).optional(),
  itemID: z.number().int().positive().optional(),
};
const attachmentItem = {
  ...item,
  attachmentKey: z.string().min(1).optional(),
  attachmentID: z.number().int().positive().optional(),
};
const page = z.number().int().positive();
const pdfSchema = z.strictObject({
  ...attachmentItem,
  page: page.optional(),
  startPage: page.optional(),
  endPage: page.optional(),
});
const imageSchema = pdfImageSchema.omit({ turnId: true, libraryID: true });
const itemSchema = z.strictObject(item);
const attachmentSchema = z.strictObject(attachmentItem);
const wikiSchema = z.strictObject({
  pageKey: z.string().min(1).optional(),
});
const activePaperSchema = z.strictObject({});

const descriptions = {
  search_library:
    "Read-only external access: search regular papers in My Library. Combine title, author, DOI, year, tag, collection, and added/modified date filters. Use query with queryMode for keyword or indexed PDF full-text search (prefer terms of 3+ characters or quoted phrases). Sort results and use nextOffset with the same filters to continue.",
  list_library_collections:
    "Read-only external access: list collections in My Library with optional name filtering. Use cursor to continue.",
  get_active_paper:
    "Read-only external access: read the paper open in Zotero's main window or a single selected library item.",
  read_paper_metadata:
    "Read-only external access: read a paper's bibliographic metadata and PDF attachments. Omit itemID and itemKey to use the active paper.",
  read_paper_pdf:
    "Read-only external access: read PDF text from a paper. Pass page for one physical page (1-based), or startPage and endPage for a range. Omit all three for full text. Omit paper identifiers to use the active paper.",
  read_pdf_page_image: `Read-only external access: ${pdfImageDescription} Omit paper identifiers to use the active paper.`,
  read_paper_selection:
    "Read-only external access: read the current PDF selection if it belongs to the paper. Omit paper identifiers to use the active paper.",
  read_paper_annotations:
    "Read-only external access: read a paper's PDF annotations and highlights. Omit paper identifiers to use the active paper.",
  read_paper_notes:
    "Read-only external access: read a paper's child notes. Omit itemID and itemKey to use the active paper.",
  read_paper_tags:
    "Read-only external access: read a paper's tags. Omit itemID and itemKey to use the active paper.",
  read_wiki:
    "Read-only external access: read the personal Library Wiki catalog, or one Wiki page and its evidence when pageKey is supplied.",
} as const;

type StandaloneToolName = keyof typeof descriptions;

export function listStandaloneTools() {
  const tool = (name: StandaloneToolName, schema: z.ZodType) => ({
    name,
    description: descriptions[name],
    inputSchema: z.toJSONSchema(schema, { target: "draft-7" }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  });
  return [
    tool("search_library", librarySearchSchema),
    tool("list_library_collections", libraryCollectionsSchema),
    tool("get_active_paper", activePaperSchema),
    tool("read_paper_metadata", itemSchema),
    tool("read_paper_pdf", pdfSchema),
    tool("read_pdf_page_image", imageSchema),
    tool("read_paper_selection", attachmentSchema),
    tool("read_paper_annotations", attachmentSchema),
    tool("read_paper_notes", itemSchema),
    tool("read_paper_tags", itemSchema),
    tool("read_wiki", wikiSchema),
  ];
}

function invalid(name: string, error: z.ZodError) {
  return toolError(`Invalid arguments for ${name}: ${z.prettifyError(error)}`);
}

function isPersonalTarget(
  item: Zotero.Item | false | undefined,
): item is Zotero.Item {
  if (
    !item ||
    item.libraryID !== Zotero.Libraries.userLibraryID ||
    item.deleted ||
    item.isFeedItem ||
    (!item.isRegularItem() && !item.isPDFAttachment())
  )
    return false;
  return !(item.isPDFAttachment() && item.parentItem?.deleted);
}

async function resolveStandaloneItem({
  itemID,
  itemKey,
}: {
  itemID?: number;
  itemKey?: string;
}): Promise<Zotero.Item | undefined> {
  const personal = Zotero.Libraries.userLibraryID;
  const item =
    itemID !== undefined
      ? await Zotero.Items.getAsync(itemID)
      : itemKey !== undefined
        ? await Zotero.Items.getByLibraryAndKeyAsync(personal, itemKey)
        : false;
  if (isPersonalTarget(item) && (itemKey === undefined || item.key === itemKey))
    return item;
}

type TargetResult =
  { item: Zotero.Item; paper?: PaperContext } | { error: string };

async function resolveTarget(
  args: { itemID?: number; itemKey?: string },
  deps: StandaloneToolDeps,
): Promise<TargetResult> {
  if (args.itemID !== undefined || args.itemKey !== undefined) {
    const item = await resolveStandaloneItem(args);
    if (!item)
      return {
        error:
          "Specify an available paper or PDF in the personal Zotero library.",
      };
    const active = deps.activePaper();
    return {
      item,
      paper:
        active && active.itemID === item.id && active.itemKey === item.key
          ? active
          : undefined,
    };
  }
  const active = deps.activePaper();
  if (!active) return { error: "No active paper is open in Zotero." };
  if (active.libraryID !== Zotero.Libraries.userLibraryID)
    return { error: "No active paper is available in My Library." };
  const item = await resolveStandaloneItem({ itemID: active.itemID });
  if (!item || item.key !== active.itemKey)
    return { error: "No active paper is available in My Library." };
  return { item, paper: active };
}

export async function callStandaloneTool(
  name: unknown,
  input: unknown,
  deps: StandaloneToolDeps = standaloneToolDeps(),
) {
  if (typeof name !== "string" || !Object.hasOwn(descriptions, name))
    return toolError("Unknown Zotero tool.");

  switch (name as StandaloneToolName) {
    case "search_library": {
      const parsed = librarySearchSchema.safeParse(input);
      if (!parsed.success) return invalid(name, parsed.error);
      try {
        return toolResult(await searchLibrary(parsed.data));
      } catch (error) {
        return toolError(writeError(error));
      }
    }
    case "list_library_collections": {
      const parsed = libraryCollectionsSchema.safeParse(input);
      if (!parsed.success) return invalid(name, parsed.error);
      try {
        return toolResult(listLibraryCollections(parsed.data));
      } catch (error) {
        return toolError(writeError(error));
      }
    }
    case "get_active_paper": {
      const parsed = activePaperSchema.safeParse(input);
      if (!parsed.success) return invalid(name, parsed.error);
      const active = deps.activePaper();
      if (!active) return toolError("No active paper is open in Zotero.");
      if (active.libraryID !== Zotero.Libraries.userLibraryID)
        return toolError("No active paper is available in My Library.");
      const resolved = await resolveStandaloneItem({ itemID: active.itemID });
      if (!resolved || resolved.key !== active.itemKey)
        return toolError("No active paper is available in My Library.");
      return toolResult(active);
    }
    case "read_paper_metadata": {
      const parsed = itemSchema.safeParse(input);
      if (!parsed.success) return invalid(name, parsed.error);
      const target = await resolveTarget(parsed.data, deps);
      if ("error" in target) return toolError(target.error);
      const metadata = paperMetadata(target.item);
      return toolResult({
        ...metadata,
        abstract: metadata.abstract || null,
        doi: metadata.doi || null,
        year: metadata.year || null,
        attachment: target.paper?.attachment ?? null,
        attachments: paperAttachments(target.item).map(describeAttachment),
      });
    }
    case "read_paper_pdf":
    case "read_pdf_page_image": {
      const image =
        name === "read_pdf_page_image"
          ? imageSchema.safeParse(input)
          : undefined;
      const parsed = image ?? pdfSchema.safeParse(input);
      if (!parsed.success) return invalid(name, parsed.error);
      const target = await resolveTarget(parsed.data, deps);
      if ("error" in target) return toolError(target.error);
      const attachment = currentAttachment(
        target.item,
        target.paper,
        parsed.data,
      );
      if (!attachment)
        return toolError("No matching PDF belongs to the current paper.");
      if (image?.success)
        return readPdfImage(attachment, image.data, () => {
          const item = Zotero.Items.get(target.item.id);
          return (
            isPersonalTarget(item) &&
            item.key === target.item.key &&
            currentAttachment(item, target.paper, image.data)?.id ===
              attachment.id
          );
        });
      try {
        const result = await readPdf(attachment, parsed.data, () => true);
        return "pages" in result ? toolResult(result) : result;
      } catch {
        return toolError(
          "The PDF could not be read. Check that the attachment is available locally and can be opened.",
        );
      }
    }
    case "read_paper_selection": {
      const parsed = attachmentSchema.safeParse(input);
      if (!parsed.success) return invalid(name, parsed.error);
      const target = await resolveTarget(parsed.data, deps);
      if ("error" in target) return toolError(target.error);
      const result = readPaperSelectionResult(
        target.item,
        target.paper,
        parsed.data,
        deps.activeSelection(),
        true,
      );
      return result
        ? toolResult(result)
        : toolError("No matching PDF belongs to the current paper.");
    }
    case "read_paper_annotations": {
      const parsed = attachmentSchema.safeParse(input);
      if (!parsed.success) return invalid(name, parsed.error);
      const target = await resolveTarget(parsed.data, deps);
      if ("error" in target) return toolError(target.error);
      const result = readPaperAnnotationsResult(
        target.item,
        target.paper,
        parsed.data,
      );
      return result
        ? toolResult(result)
        : toolError("No matching PDF belongs to the current paper.");
    }
    case "read_paper_notes": {
      const parsed = itemSchema.safeParse(input);
      if (!parsed.success) return invalid(name, parsed.error);
      const target = await resolveTarget(parsed.data, deps);
      if ("error" in target) return toolError(target.error);
      return toolResult(readPaperNotesResult(target.item));
    }
    case "read_paper_tags": {
      const parsed = itemSchema.safeParse(input);
      if (!parsed.success) return invalid(name, parsed.error);
      const target = await resolveTarget(parsed.data, deps);
      if ("error" in target) return toolError(target.error);
      return toolResult(readPaperTagsResult(target.item));
    }
    case "read_wiki": {
      const parsed = wikiSchema.safeParse(input);
      if (!parsed.success) return invalid(name, parsed.error);
      const pages = await listWikiPages();
      if (parsed.data.pageKey === undefined)
        return toolResult({
          pages: pages.map(({ key, kind, title, aliases, summary }) => ({
            key,
            kind,
            title,
            aliases,
            summary,
          })),
        });
      const page = pages.find(({ key }) => key === parsed.data.pageKey);
      return page
        ? toolResult(page)
        : toolError("That Wiki page was not found.");
    }
  }
}
