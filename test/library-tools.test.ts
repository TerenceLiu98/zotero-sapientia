import { assert } from "chai";
import { pdfURI, type SelectedText } from "../src/context/paper";
import { startPaperTools } from "../src/context/tool-server";
import { makePaper } from "./helpers";

describe("Library Agent MCP scope", function () {
  this.timeout(60000);

  it("paginates personal matches and rejects unavailable and foreign targets", async function () {
    const group = new Zotero.Group({
      groupID: 300014,
      name: "Library MCP fixture",
      description: "Verifies the personal library boundary.",
      version: 1,
    });
    group.editable = true;
    group.filesEditable = true;
    await group.saveTx();

    const personal = Zotero.Libraries.userLibraryID;
    const collection = new Zotero.Collection({
      name: "Library MCP personal",
      libraryID: personal,
    });
    await collection.saveTx();
    const foreignCollection = new Zotero.Collection({
      name: "Library MCP group",
      libraryID: group.libraryID,
    });
    await foreignCollection.saveTx();

    async function createPaper(
      suffix: string,
      libraryID = personal,
      deleted = false,
    ) {
      const item = new Zotero.Item("journalArticle");
      item.libraryID = libraryID;
      item.setField("title", `Library MCP Fixture ${suffix}`);
      item.setField("date", "2024-07-18");
      item.setField("DOI", `10.7000/${suffix}`);
      item.setCreators([
        { creatorType: "author", firstName: "Penelope", lastName: "Fixture" },
      ]);
      item.addTag("library-mcp-unique");
      item.deleted = deleted;
      await item.saveTx();
      return item;
    }

    const first = await createPaper("alpha");
    const foreign = await createPaper("foreign", group.libraryID);
    const trashed = await createPaper("trashed", personal, true);
    const second = await createPaper("beta");
    first.addToCollection(collection.id);
    await first.saveTx();
    const note = new Zotero.Item("note");
    note.libraryID = personal;
    note.parentID = first.id;
    note.setNote("<p>Library MCP note</p>");
    await note.saveTx();

    const directory = await IOUtils.createUniqueDirectory(
      PathUtils.profileDir,
      "sapientia test library MCP PDFs",
    );
    const pdf = await makePaper(
      directory,
      "Library MCP first",
      "library-first",
      {
        parent: first,
        pages: ["Library MCP first page"],
      },
    );
    const otherPdf = await makePaper(
      directory,
      "Library MCP second",
      "library-second",
      { parent: second, pages: ["Library MCP second page"] },
    );
    const annotation = new Zotero.Item("annotation");
    annotation.libraryID = personal;
    annotation.parentID = pdf.id;
    annotation.annotationType = "highlight";
    annotation.annotationText = "Library MCP highlight";
    annotation.annotationColor = "#ffd400";
    annotation.annotationPageLabel = "1";
    annotation.annotationSortIndex = "00000|000000|00000";
    annotation.annotationPosition = JSON.stringify({
      pageIndex: 0,
      rects: [[40, 715, 140, 732]],
    });
    await annotation.saveTx();

    const uri = `${pdfURI(pdf)}?page=1`;
    const originalSelection: SelectedText = {
      text: "Library MCP selected text",
      itemTitle: "Library MCP Fixture alpha",
      itemKey: first.key,
      libraryID: personal,
      attachmentKey: pdf.key,
      pageIndex: 0,
      pageLabel: "1",
      uri,
    };
    let selection = originalSelection;
    const abort = new AbortController();
    const active = (turnId: string) =>
      turnId === "library-fixture"
        ? { signal: abort.signal, readSelection: () => selection }
        : undefined;
    const { server, close } = startPaperTools(
      active,
      async () => ({
        status: "completed",
        outcomes: [],
      }),
      { library: true, writeAllowed: () => true },
    );
    assert.equal(server.type, "http");
    let rpcID = 0;
    const request = async (method: string, params?: object) => {
      const xhr = await Zotero.HTTP.request("POST", server.url, {
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcID, method, params }),
        headers: {
          "Content-Type": "application/json",
          ...Object.fromEntries(
            server.headers.map(({ name, value }) => [name, value]),
          ),
        },
        responseType: "json",
      });
      return xhr.response.result;
    };
    const call = (name: string, args: object = {}) =>
      request("tools/call", {
        name,
        arguments: { turnId: "library-fixture", ...args },
      });
    const content = (result: {
      isError?: boolean;
      content: { text: string }[];
    }) => {
      assert.isNotTrue(result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    try {
      const { tools } = await request("tools/list");
      assert.includeMembers(
        tools.map(({ name }: { name: string }) => name),
        [
          "search_library",
          "list_library_collections",
          "read_paper_metadata",
          "propose_zotero_write",
        ],
      );
      const query = {
        title: "Library MCP Fixture",
        author: "Penelope Fixture",
        year: "2024",
        tag: "library-mcp-unique",
        sort: "itemID",
        direction: "asc",
        limit: 1,
      };
      const page1 = content(await call("search_library", query));
      assert.deepEqual(
        page1.items.map(({ itemID }: { itemID: number }) => itemID),
        [first.id],
      );
      assert.equal(page1.total, 2);
      assert.equal(page1.nextOffset, 1);
      const page2 = content(
        await call("search_library", { ...query, offset: page1.nextOffset }),
      );
      assert.deepEqual(
        page2.items.map(({ itemID }: { itemID: number }) => itemID),
        [second.id],
      );
      assert.equal(page2.total, 2);
      assert.isNull(page2.nextOffset);

      assert.equal(
        content(
          await call("search_library", { doi: "https://doi.org/10.7000/beta" }),
        ).items[0].itemID,
        second.id,
      );
      assert.equal(
        content(await call("search_library", { collectionKey: collection.key }))
          .items[0].itemID,
        first.id,
      );
      assert.isTrue(
        (await call("search_library", { collectionID: foreignCollection.id }))
          .isError,
      );
      assert.deepEqual(
        content(
          await call("list_library_collections", { name: "Library MCP" }),
        ).collections.map(
          ({ collectionID }: { collectionID: number }) => collectionID,
        ),
        [collection.id],
      );

      assert.equal(
        content(await call("read_paper_metadata", { itemKey: first.key }))
          .itemID,
        first.id,
      );
      assert.include(
        content(await call("read_paper_notes", { itemID: first.id })).notes[0]
          .html,
        "Library MCP note",
      );
      assert.deepInclude(
        content(await call("read_paper_tags", { itemID: first.id })).tags,
        { tag: "library-mcp-unique" },
      );
      const pdfResult = content(
        await call("read_current_paper", {
          itemID: first.id,
          attachmentKey: pdf.key,
          page: 1,
        }),
      );
      assert.equal(pdfResult.attachmentID, pdf.id);
      assert.deepEqual(pdfResult.pages, [
        { page: 1, uri, text: "Library MCP first page" },
      ]);
      const annotationResult = content(
        await call("read_paper_annotations", {
          itemKey: first.key,
          attachmentID: pdf.id,
        }),
      );
      assert.deepInclude(annotationResult.annotations, {
        itemKey: annotation.key,
        type: "highlight",
        text: "Library MCP highlight",
        page: 1,
        pageLabel: "1",
        uri,
      });
      const readSelection = (itemID: number) =>
        call("read_paper_selection", { itemID });
      assert.deepEqual(content(await readSelection(first.id)).selection, {
        text: originalSelection.text,
        page: 1,
        pageLabel: "1",
        uri,
      });
      assert.isNull(content(await readSelection(second.id)).selection);
      selection = { ...originalSelection, libraryID: group.libraryID };
      assert.isNull(content(await readSelection(first.id)).selection);
      for (const name of [
        "read_current_paper",
        "read_paper_annotations",
        "read_paper_selection",
      ]) {
        assert.isTrue(
          (
            await call(name, {
              itemID: first.id,
              attachmentID: otherPdf.id,
              attachmentKey: otherPdf.key,
            })
          ).isError,
          name,
        );
      }
      for (const args of [
        {},
        { itemID: foreign.id },
        { itemKey: foreign.key, libraryID: group.libraryID },
        { itemID: trashed.id },
        { itemID: first.id, itemKey: second.key },
      ]) {
        assert.isTrue(
          (await call("read_paper_metadata", args)).isError,
          JSON.stringify(args),
        );
      }

      const change = { operation: "add_tags", change: { tags: ["mcp-test"] } };
      assert.isTrue(
        (
          await call("propose_zotero_write", {
            operations: [{ ...change, itemID: foreign.id }],
          })
        ).isError,
      );
      assert.equal(
        content(
          await call("propose_zotero_write", {
            operations: [{ ...change, itemID: first.id }],
          }),
        ).status,
        "completed",
      );
      abort.abort();
      assert.isTrue((await call("search_library", query)).isError);
    } finally {
      await close();
    }
  });

  it("supports dates, keyword/fulltext search, sorting, compact metadata and offset pagination", async function () {
    const group = new Zotero.Group({
      groupID: 300016,
      name: "Library MCP search fixture",
      description: "Verifies date, query, sort and pagination behavior.",
      version: 1,
    });
    group.editable = true;
    group.filesEditable = true;
    await group.saveTx();

    const personal = Zotero.Libraries.userLibraryID;
    const marker = `mcp-search-${Date.now()}`;
    const tokenPrefix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const localSql = (
      year: number,
      month: number,
      day: number,
      hour = 12,
      minute = 0,
      second = 0,
    ) =>
      new Date(year, month - 1, day, hour, minute, second)
        .toISOString()
        .slice(0, 19)
        .replace("T", " ");

    const collection = new Zotero.Collection({
      name: `${marker} collection A`,
      libraryID: personal,
    });
    await collection.saveTx();
    const collection2 = new Zotero.Collection({
      name: `${marker} collection B`,
      libraryID: personal,
    });
    await collection2.saveTx();
    const foreignCollection = new Zotero.Collection({
      name: `${marker} collection group`,
      libraryID: group.libraryID,
    });
    await foreignCollection.saveTx();

    async function createPaper(
      suffix: string,
      options: {
        libraryID?: number;
        deleted?: boolean;
        dateAdded?: string;
        date?: string;
        title?: string;
        abstract?: string;
        tag?: string;
        url?: string;
      } = {},
    ) {
      const item = new Zotero.Item("journalArticle");
      item.libraryID = options.libraryID ?? personal;
      if (options.dateAdded) item.dateAdded = options.dateAdded;
      item.setField("title", options.title ?? `${marker} ${suffix}`);
      if (options.date !== undefined) item.setField("date", options.date);
      else item.setField("date", "2024-07-18");
      item.setField("DOI", `10.7000/${marker}-${suffix}`);
      item.setField(
        "abstractNote",
        options.abstract ?? `Abstract of ${marker} ${suffix}`,
      );
      item.setField("publicationTitle", "Fixture Journal");
      if (options.url) item.setField("url", options.url);
      item.setCreators([
        { creatorType: "author", firstName: "Penelope", lastName: "Fixture" },
      ]);
      item.addTag(options.tag ?? marker);
      item.deleted = options.deleted ?? false;
      await item.saveTx();
      return item;
    }

    const early = await createPaper("early", {
      dateAdded: localSql(2026, 12, 20),
      date: "2022",
      title: `${marker} A title${tokenPrefix}`,
      abstract: `abstract${tokenPrefix} in early abstract`,
      url: `https://example.test/${marker}`,
    });
    const middle = await createPaper("middle", {
      dateAdded: localSql(2026, 12, 21),
      date: "2024",
      title: `${marker} C title`,
      abstract: "Middle abstract without the searched token",
    });
    const late = await createPaper("late", {
      dateAdded: localSql(2026, 12, 22),
      date: "2023",
      title: `${marker} B title`,
      abstract: "Late abstract without the searched token",
    });
    early.addToCollection(collection.id);
    await early.saveTx();
    middle.addToCollection(collection.id);
    await middle.saveTx();
    late.addToCollection(collection.id);
    await late.saveTx();
    const tableNote = new Zotero.Item("note");
    tableNote.libraryID = personal;
    tableNote.parentID = middle.id;
    tableNote.setNote(`<p>note${tokenPrefix} child note</p>`);
    await tableNote.saveTx();

    const directory = await IOUtils.createUniqueDirectory(
      PathUtils.profileDir,
      "sapientia test library MCP search PDFs",
    );
    const pdf = await makePaper(
      directory,
      "Library MCP fulltext",
      `${marker}-pdf`,
      {
        parent: late,
        pages: [`fulltext${tokenPrefix} indexed attachment text`],
      },
    );
    await Zotero.FullText.indexItems([pdf.id], { ignoreErrors: true });

    const foreign = await createPaper("foreign", {
      libraryID: group.libraryID,
      tag: marker,
      title: `${marker} A title${tokenPrefix} foreign`,
      dateAdded: localSql(2026, 12, 22),
    });
    const trashed = await createPaper("trashed", {
      deleted: true,
      tag: marker,
      title: `${marker} A title${tokenPrefix} trashed`,
      dateAdded: localSql(2026, 12, 22),
    });
    const standaloneNote = new Zotero.Item("note");
    standaloneNote.libraryID = personal;
    standaloneNote.setNote(`<p>note${tokenPrefix} standalone note</p>`);
    await standaloneNote.saveTx();

    const boundaryDayPrevious = await createPaper("boundary-previous", {
      tag: `${marker}-boundary`,
      dateAdded: localSql(2026, 12, 22, 23, 59, 59),
    });
    const boundaryDayStart = await createPaper("boundary-start", {
      tag: `${marker}-boundary`,
      dateAdded: localSql(2026, 12, 23, 0, 0, 0),
    });
    const boundaryDayEnd = await createPaper("boundary-end", {
      tag: `${marker}-boundary`,
      dateAdded: localSql(2026, 12, 23, 23, 59, 59),
    });
    const isoEqual = await createPaper("iso-equal", {
      tag: `${marker}-iso`,
      dateAdded: "2026-12-25 12:00:00",
    });
    const isoLater = await createPaper("iso-later", {
      tag: `${marker}-iso`,
      dateAdded: "2026-12-25 12:00:01",
    });
    const yearless = await createPaper("yearless", {
      tag: `${marker}-yearless`,
      date: "",
    });
    const dated2020 = await createPaper("dated-2020", {
      tag: `${marker}-yearless`,
      date: "2020",
    });

    const modifiedBeforeSave = Date.now();
    const modifiedPaper = await createPaper("modified", {
      tag: `${marker}-modified`,
    });
    const modifiedAfterSave = Date.now();

    const abort = new AbortController();
    const active = (turnId: string) =>
      turnId === "library-fixture" ? { signal: abort.signal } : undefined;
    const { server, close } = startPaperTools(
      active,
      async () => ({
        status: "completed",
        outcomes: [],
      }),
      { library: true, writeAllowed: () => true },
    );
    let rpcID = 0;
    const request = async (method: string, params?: object) => {
      const xhr = await Zotero.HTTP.request("POST", server.url, {
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcID, method, params }),
        headers: {
          "Content-Type": "application/json",
          ...Object.fromEntries(
            server.headers.map(({ name, value }) => [name, value]),
          ),
        },
        responseType: "json",
      });
      return xhr.response.result;
    };
    const call = (name: string, args: object = {}) =>
      request("tools/call", {
        name,
        arguments: { turnId: "library-fixture", ...args },
      });
    const content = (result: {
      isError?: boolean;
      content: { text: string }[];
    }) => {
      assert.isNotTrue(result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    const ids = (result: { items: { itemID: number }[] }) =>
      result.items.map(({ itemID }) => itemID);

    try {
      // Default shape and ordering: personal regular items by dateAdded desc.
      const unfiltered = content(await call("search_library", { limit: 100 }));
      assert.isAtLeast(unfiltered.total, 1);
      assert.equal(unfiltered.items.length, unfiltered.total);
      assert.isNull(unfiltered.nextOffset);
      const unfilteredDates = unfiltered.items.map(
        ({ dateAdded }: { dateAdded: string }) => Date.parse(dateAdded),
      );
      assert.deepEqual(
        unfilteredDates,
        [...unfilteredDates].sort((a, b) => b - a),
      );
      const unfilteredIDs = new Set(ids(unfiltered));
      assert.isFalse(unfilteredIDs.has(foreign.id));
      assert.isFalse(unfilteredIDs.has(trashed.id));
      assert.isFalse(unfilteredIDs.has(standaloneNote.id));
      const unfilteredIDsList = ids(unfiltered);
      assert.isBelow(
        unfilteredIDsList.indexOf(late.id),
        unfilteredIDsList.indexOf(middle.id),
      );
      assert.isBelow(
        unfilteredIDsList.indexOf(middle.id),
        unfilteredIDsList.indexOf(early.id),
      );
      for (const entry of unfiltered.items) {
        assert.notProperty(entry, "abstract");
        assert.equal(entry.itemType, "journalArticle");
        assert.isString(entry.publicationTitle);
        assert.match(entry.dateAdded, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        assert.match(
          entry.dateModified,
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
        );
        assert.isArray(entry.tags);
      }
      assert.equal(
        unfiltered.items.find(
          ({ itemID }: { itemID: number }) => itemID === early.id,
        ).publicationTitle,
        "Fixture Journal",
      );

      // Sorting, direction defaults and tie-break pagination.
      const defaultSorted = content(
        await call("search_library", { tag: marker }),
      );
      assert.equal(defaultSorted.total, 3);
      assert.deepEqual(ids(defaultSorted), [late.id, middle.id, early.id]);
      assert.deepEqual(
        ids(
          content(
            await call("search_library", {
              tag: marker,
              sort: "dateAdded",
              direction: "asc",
            }),
          ),
        ),
        [early.id, middle.id, late.id],
      );
      assert.deepEqual(
        ids(
          content(await call("search_library", { tag: marker, sort: "title" })),
        ),
        [early.id, late.id, middle.id],
      );
      assert.deepEqual(
        ids(
          content(
            await call("search_library", {
              tag: marker,
              sort: "title",
              direction: "desc",
            }),
          ),
        ),
        [middle.id, late.id, early.id],
      );
      assert.deepEqual(
        ids(
          content(await call("search_library", { tag: marker, sort: "year" })),
        ),
        [middle.id, late.id, early.id],
      );
      assert.deepEqual(
        ids(
          content(
            await call("search_library", {
              tag: marker,
              sort: "year",
              direction: "asc",
            }),
          ),
        ),
        [early.id, late.id, middle.id],
      );
      assert.deepEqual(
        ids(
          content(
            await call("search_library", {
              tag: marker,
              sort: "itemID",
            }),
          ),
        ),
        [early.id, middle.id, late.id],
      );
      assert.deepEqual(
        ids(
          content(
            await call("search_library", {
              tag: `${marker}-yearless`,
              sort: "year",
              direction: "asc",
            }),
          ),
        ),
        [yearless.id, dated2020.id],
      );
      assert.deepEqual(
        ids(
          content(
            await call("search_library", {
              tag: `${marker}-yearless`,
              sort: "year",
              direction: "desc",
            }),
          ),
        ),
        [dated2020.id, yearless.id],
      );
      const page1 = content(
        await call("search_library", {
          tag: marker,
          sort: "dateAdded",
          direction: "desc",
          limit: 2,
        }),
      );
      assert.deepEqual(ids(page1), [late.id, middle.id]);
      assert.equal(page1.total, 3);
      assert.equal(page1.nextOffset, 2);
      const page2 = content(
        await call("search_library", {
          tag: marker,
          sort: "dateAdded",
          direction: "desc",
          limit: 2,
          offset: page1.nextOffset,
        }),
      );
      assert.deepEqual(ids(page2), [early.id]);
      assert.equal(page2.total, 3);
      assert.isNull(page2.nextOffset);
      const pastEnd = content(
        await call("search_library", {
          tag: marker,
          offset: 3,
          limit: 2,
        }),
      );
      assert.deepEqual(pastEnd.items, []);
      assert.equal(pastEnd.total, 3);
      assert.isNull(pastEnd.nextOffset);

      // Date filters: local calendar days and exact ISO timestamps.
      const afterDay = content(
        await call("search_library", {
          tag: marker,
          addedAfter: "2026-12-22",
          sort: "itemID",
        }),
      );
      assert.deepEqual(ids(afterDay), [late.id]);
      const beforeDay = content(
        await call("search_library", {
          tag: marker,
          addedBefore: "2026-12-21",
          sort: "itemID",
        }),
      );
      assert.deepEqual(ids(beforeDay), [early.id, middle.id]);
      const oneDay = content(
        await call("search_library", {
          tag: marker,
          addedAfter: "2026-12-21",
          addedBefore: "2026-12-21",
          sort: "itemID",
        }),
      );
      assert.deepEqual(ids(oneDay), [middle.id]);
      const boundaryDay = content(
        await call("search_library", {
          tag: `${marker}-boundary`,
          addedAfter: "2026-12-23",
          addedBefore: "2026-12-23",
          sort: "itemID",
        }),
      );
      assert.deepEqual(ids(boundaryDay), [
        boundaryDayStart.id,
        boundaryDayEnd.id,
      ]);
      const boundaryBefore = content(
        await call("search_library", {
          tag: `${marker}-boundary`,
          addedBefore: "2026-12-22",
          sort: "itemID",
        }),
      );
      assert.deepEqual(ids(boundaryBefore), [boundaryDayPrevious.id]);
      const isoAfter = content(
        await call("search_library", {
          tag: `${marker}-iso`,
          addedAfter: "2026-12-25T20:00:00+08:00",
          sort: "itemID",
        }),
      );
      assert.deepEqual(ids(isoAfter), [isoEqual.id, isoLater.id]);
      const isoBefore = content(
        await call("search_library", {
          tag: `${marker}-iso`,
          addedBefore: "2026-12-25T12:00:00Z",
          sort: "itemID",
        }),
      );
      assert.deepEqual(ids(isoBefore), [isoEqual.id]);
      for (const addedAfter of [
        "2026-02-30",
        "2026-13-01",
        "2026-12-22T00:00:00",
        "not-a-date",
      ]) {
        assert.isTrue(
          (await call("search_library", { addedAfter })).isError,
          addedAfter,
        );
      }
      assert.isTrue(
        (await call("search_library", { modifiedBefore: "2026-02-30" }))
          .isError,
      );
      assert.isTrue((await call("search_library", { cursor: 1 })).isError);

      const modifiedSearch = content(
        await call("search_library", {
          tag: `${marker}-modified`,
          addedAfter: new Date(modifiedBeforeSave - 1000).toISOString(),
          addedBefore: new Date(modifiedAfterSave + 1000).toISOString(),
          modifiedAfter: new Date(modifiedBeforeSave - 1000).toISOString(),
          modifiedBefore: new Date(modifiedAfterSave + 1000).toISOString(),
        }),
      );
      assert.deepEqual(ids(modifiedSearch), [modifiedPaper.id]);
      const modifiedMs = Date.parse(modifiedSearch.items[0].dateModified);
      assert.isAtLeast(
        modifiedMs,
        Math.floor(modifiedBeforeSave / 1000) * 1000,
      );
      assert.isAtMost(modifiedMs, modifiedAfterSave);
      assert.deepEqual(
        content(
          await call("search_library", {
            tag: `${marker}-modified`,
            modifiedAfter: new Date(modifiedAfterSave + 60000).toISOString(),
          }),
        ).items,
        [],
      );
      assert.deepEqual(
        content(
          await call("search_library", {
            tag: `${marker}-modified`,
            modifiedBefore: new Date(modifiedBeforeSave - 60000).toISOString(),
          }),
        ).items,
        [],
      );

      // Keyword and full-text modes map child matches to the parent paper.
      const queryCall = (query: string, queryMode?: string) =>
        call("search_library", {
          query,
          ...(queryMode ? { queryMode } : {}),
        });
      assert.deepEqual(ids(content(await queryCall(`title${tokenPrefix}`))), [
        early.id,
      ]);
      assert.deepEqual(
        ids(
          content(await queryCall(`title${tokenPrefix}`, "titleCreatorYear")),
        ),
        [early.id],
      );
      assert.deepEqual(
        ids(content(await queryCall(`title${tokenPrefix}`, "fulltext"))),
        [],
      );
      assert.deepEqual(
        ids(content(await queryCall(`abstract${tokenPrefix}`))),
        [early.id],
      );
      assert.deepEqual(
        ids(
          content(
            await queryCall(`abstract${tokenPrefix}`, "titleCreatorYear"),
          ),
        ),
        [],
      );
      assert.deepEqual(
        ids(content(await queryCall(`note${tokenPrefix}`, "fields"))),
        [middle.id],
      );
      assert.deepEqual(
        ids(content(await queryCall(`note${tokenPrefix}`, "everything"))),
        [middle.id],
      );
      assert.deepEqual(
        ids(content(await queryCall(`note${tokenPrefix}`, "fulltext"))),
        [],
      );
      assert.deepEqual(
        ids(content(await queryCall(`note${tokenPrefix}`, "titleCreatorYear"))),
        [],
      );
      assert.deepEqual(
        ids(content(await queryCall(`fulltext${tokenPrefix}`, "fulltext"))),
        [late.id],
      );
      assert.deepEqual(
        ids(content(await queryCall(`fulltext${tokenPrefix}`, "everything"))),
        [late.id],
      );
      assert.deepEqual(
        ids(content(await queryCall(`fulltext${tokenPrefix}`, "fields"))),
        [],
      );
      assert.deepEqual(
        ids(
          content(
            await queryCall(`fulltext${tokenPrefix}`, "titleCreatorYear"),
          ),
        ),
        [],
      );
      const compoundPdf = content(
        await call("search_library", {
          query: `fulltext${tokenPrefix}`,
          queryMode: "fulltext",
          year: "2023",
          tag: marker,
          collectionKey: collection.key,
          addedAfter: "2026-12-22",
        }),
      );
      assert.deepEqual(ids(compoundPdf), [late.id]);
      const compoundNote = content(
        await call("search_library", {
          query: `note${tokenPrefix}`,
          queryMode: "everything",
          year: "2024",
          tag: marker,
          collectionKey: collection.key,
          addedAfter: "2026-12-21",
        }),
      );
      assert.deepEqual(ids(compoundNote), [middle.id]);

      // Compact results, includeAbstract and metadata timestamps.
      assert.notProperty(defaultSorted.items[0], "abstract");
      const withAbstract = content(
        await call("search_library", {
          tag: marker,
          title: `A title${tokenPrefix}`,
          includeAbstract: true,
        }),
      );
      assert.equal(withAbstract.total, 1);
      assert.include(withAbstract.items[0].abstract, `abstract${tokenPrefix}`);
      assert.deepEqual(withAbstract.items[0].tags, [marker]);
      assert.equal(withAbstract.items[0].itemType, "journalArticle");
      assert.equal(withAbstract.items[0].publicationTitle, "Fixture Journal");
      assert.match(
        withAbstract.items[0].dateAdded,
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
      );
      assert.match(
        withAbstract.items[0].dateModified,
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
      );

      const metadata = content(
        await call("read_paper_metadata", { itemID: early.id }),
      );
      assert.equal(metadata.publicationTitle, "Fixture Journal");
      assert.equal(metadata.url, `https://example.test/${marker}`);
      assert.match(
        metadata.dateAdded,
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
      );
      assert.match(
        metadata.dateModified,
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
      );
      assert.include(metadata.abstract, `abstract${tokenPrefix}`);
      const lateMetadata = content(
        await call("read_paper_metadata", { itemID: late.id }),
      );
      assert.deepEqual(
        lateMetadata.attachments.map(
          ({ itemID }: { itemID: number }) => itemID,
        ),
        [pdf.id],
      );

      // Collections keep cursor pagination.
      const collectionPage1 = content(
        await call("list_library_collections", {
          name: `${marker} collection`,
          limit: 1,
        }),
      );
      assert.deepEqual(
        collectionPage1.collections.map(
          ({ collectionID }: { collectionID: number }) => collectionID,
        ),
        [collection.id],
      );
      assert.equal(collectionPage1.nextCursor, collection.id);
      const collectionPage2 = content(
        await call("list_library_collections", {
          name: `${marker} collection`,
          limit: 1,
          cursor: collectionPage1.nextCursor,
        }),
      );
      assert.deepEqual(
        collectionPage2.collections.map(
          ({ collectionID }: { collectionID: number }) => collectionID,
        ),
        [collection2.id],
      );
      assert.isNull(collectionPage2.nextCursor);
      abort.abort();
      assert.isTrue((await call("search_library", { tag: marker })).isError);
    } finally {
      await close();
    }
  });
});
