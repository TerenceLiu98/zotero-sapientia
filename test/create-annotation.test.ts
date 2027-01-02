import { assert } from "chai";
import {
  describeAttachment,
  paperAttachments,
  paperMetadata,
  pdfURI,
} from "../src/context/paper";
import { callPaperTool } from "../src/context/paper-tools";
import { disposePdfImageResources } from "../src/context/pdf-image";
import { createWriteReview } from "../src/modules/sidebar/write-review";
import {
  createAnnotationChangeSchema,
  prepareAnnotation,
  saveAnnotation,
} from "../src/writes/annotation";
import { runItemTransaction } from "../src/writes/apply";
import { WriteApprovals, type Review } from "../src/writes/approval";
import { mainWindow, makePaper, scratch, until } from "./helpers";

describe("create_annotation", function () {
  this.timeout(30000);
  let dir: string;
  let pdf: Zotero.Item;
  let writes: WriteApprovals;
  let review: Review | null;
  const operation = "create_annotation";
  const marker = "One phrase here and another phrase there. A,B.";

  before(async () => {
    dir = await IOUtils.createUniqueDirectory(
      PathUtils.profileDir,
      "Annotation proposals",
    );
  });

  beforeEach(async () => {
    pdf = await makePaper(dir, "Proposals", Zotero.Utilities.randomString(), {
      pages: [marker, null],
    });
    writes = new WriteApprovals({ writeAllowed: () => true });
    review = null;
    writes.subscribe((value) => (review = value));
  });

  afterEach(async () => {
    writes.cancelActive();
    await disposePdfImageResources();
  });
  function propose(input: object, library = false, allowed = true) {
    const turn = {
      paper: {
        ...paperMetadata(pdf.parentItem!),
        attachment: describeAttachment(pdf),
      },
      signal: new (mainWindow().AbortController)().signal,
    };
    return callPaperTool(
      "propose_zotero_write",
      { turnId: "active", ...input },
      (id) => (id === "active" ? turn : undefined),
      writes.request,
      { library, writeAllowed: () => allowed },
    ).then((result) => {
      const block = result.content[0];
      if (block.type !== "text") throw new Error("Expected a tool result");
      if ("isError" in result && result.isError) throw new Error(block.text);
      return JSON.parse(block.text);
    });
  }
  const single = (change: object) => propose({ operation, change });
  const batch = (...changes: object[]) =>
    propose({ operations: changes.map((change) => ({ operation, change })) });
  async function pending(result: Promise<unknown>) {
    await Promise.race([until(() => review?.phase === "pending"), result]);
    assert.equal(review?.phase, "pending");
    return review!;
  }
  async function approve(result: Promise<unknown>) {
    await writes.confirm((await pending(result)).id);
    return (
      (await result) as {
        outcomes: { status: string; annotationKey: string; uri: string }[];
      }
    ).outcomes;
  }
  async function rejects(promise: Promise<unknown>, pattern: RegExp) {
    const [result] = await Promise.allSettled([promise]);
    assert.equal(result.status, "rejected");
    if (result.status === "rejected")
      assert.match(String(result.reason), pattern);
  }
  const prepare = (input: object) =>
    prepareAnnotation(pdf, createAnnotationChangeSchema.parse(input), []);

  it("previews an exact match, opens its page and saves a native highlight without editing the PDF", async () => {
    const path = await pdf.getFilePathAsync();
    if (!path) throw new Error("Missing PDF");
    const bytes = await IOUtils.read(path);
    const doc = mainWindow().document;
    const host = scratch();
    const card = createWriteReview(doc, writes);
    host.append(card.element);
    const comment = "**Proof** $x^2$ [unsafe](javascript:alert)";
    const change = {
      page: 1,
      quote: "phrase here",
      color: "#ff6666",
      comment,
      tags: [" proof ", "proof"],
    };
    try {
      const result = single(change);
      await pending(result);
      assert.isEmpty(pdf.getAnnotations());
      const row = host.querySelector(".sap-annotation-review")!;
      assert.include(
        row.querySelector(".sap-annotation-type")!.textContent,
        "Highlight",
      );
      assert.equal(
        row.querySelector(".sap-annotation-swatch")!.getAttribute("title"),
        change.color,
      );
      assert.equal(
        row.querySelector(".sap-annotation-quote")!.textContent,
        change.quote,
      );
      assert.equal(
        row.querySelector(".sap-annotation-comment strong")!.textContent,
        "Proof",
      );
      assert.exists(row.querySelector(".katex"));
      assert.notExists(row.querySelector('a[href^="javascript:"]'));
      assert.equal(row.querySelector(".sap-write-tags")!.textContent, "proof");
      const link = row.querySelector<HTMLElement>(".sap-annotation-page")!;
      assert.match(link.textContent!, /p\.\s*1.*↗/);
      const pane = mainWindow().ZoteroPane;
      const load = pane.loadURI;
      let opened = "";
      try {
        pane.loadURI = (uri: string) => {
          opened = String(uri);
        };
        link.click();
        assert.equal(opened, pdfURI(pdf) + "?page=1");
      } finally {
        pane.loadURI = load;
      }
      host.querySelector<HTMLButtonElement>(".sap-write-approve")!.click();
      const {
        outcomes: [outcome],
      } = await result;
      assert.equal(outcome.status, "applied", JSON.stringify(outcome));
      const [saved] = pdf.getAnnotations();
      assert.equal(outcome.annotationKey, saved.key);
      assert.equal(
        host.querySelector(".sap-annotation-page")?.getAttribute("href"),
        outcome.uri,
      );
      assert.equal(
        outcome.uri,
        pdfURI(pdf) + "?page=1&annotation=" + saved.key,
      );
      assert.equal(saved.annotationType, "highlight");
      assert.equal(saved.annotationText, change.quote);
      assert.equal(saved.annotationColor, change.color);
      assert.equal(saved.annotationComment, comment);
      assert.isTrue(saved.hasTag("proof"));
      assert.equal(saved.annotationPageLabel, "1");
      assert.match(saved.annotationSortIndex, /^00000\|000004\|000\d\d$/);
      const { pageIndex, rects } = JSON.parse(saved.annotationPosition);
      assert.equal(pageIndex, 0);
      assert.lengthOf(rects, 1);
      assert.isAbove(rects[0][0], 40);
      assert.isAbove(rects[0][2], rects[0][0]);
      assert.deepEqual(await IOUtils.read(path), bytes);
      const repeat = single({ ...change, comment: "  " + comment });
      await pending(repeat);
      assert.exists(
        host.querySelector(".sap-annotation-review .sap-write-status"),
      );
      assert.deepInclude((await approve(repeat))[0], {
        status: "unchanged",
        uri: outcome.uri,
        annotationKey: saved.key,
      });
      assert.lengthOf(pdf.getAnnotations(), 1);
    } finally {
      card.destroy();
      host.remove();
    }
  });

  it("disambiguates repeated text and refuses to guess on missing or scanned pages", async () => {
    const query = { page: 1, quote: "phrase" };
    await rejects(
      single(query),
      /ambiguous.*occurrence.*1.*One phrase.*2.*another phrase/is,
    );
    const first = await prepare({ ...query, contextAfter: "here" });
    const second = await prepare({ ...query, contextBefore: "another" });
    assert.isAbove(second.position.rects[0][0], first.position.rects[0][0]);
    assert.deepEqual(
      (await prepare({ ...query, occurrence: 2 })).position,
      second.position,
    );
    await rejects(single({ ...query, occurrence: 3 }), /occurrence/);
    assert.equal((await prepare({ page: 1, quote: "A , B" })).text, "A,B");
    await rejects(
      single({ page: 1, quote: "nonexistent" }),
      /read_current_paper.*read_pdf_page_image.*rects/,
    );
    await rejects(single({ ...query, page: 2 }), /read_pdf_page_image/);
    await rejects(single({ ...query, page: 3 }), /page/i);
    assert.isNull(review);
  });

  it("previews scanned regions and deduplicates overlapping rectangles within one batch", async () => {
    const region = { page: 2, rects: [[-5, 710, 60, 745]] };
    const host = scratch();
    const card = createWriteReview(mainWindow().document, writes);
    host.append(card.element);
    try {
      const result = batch(
        region,
        { ...region, rects: [[1, 710, 60, 745]] },
        { ...region, type: "underline" },
        { ...region, rects: [[140, 710, 160, 745]] },
      );
      await pending(result);
      const images = host.querySelectorAll<HTMLImageElement>(
        "img.sap-annotation-thumbnail",
      );
      assert.lengthOf(images, 4);
      await images[0].decode();
      assert.isAtMost(images[0].naturalWidth, 512);
      assert.exists(
        host.querySelector(".sap-annotation-review .sap-write-status"),
      );
      const outcomes = await approve(result);
      assert.deepEqual(
        outcomes.map((o) => o.status),
        ["applied", "unchanged", "applied", "applied"],
      );
      assert.equal(outcomes[0].annotationKey, outcomes[1].annotationKey);
      const saved = pdf.getAnnotations();
      assert.lengthOf(saved, 3);
      assert.deepEqual(
        JSON.parse(
          saved.find((a) => a.key === outcomes[0].annotationKey)!
            .annotationPosition,
        ),
        { pageIndex: 1, rects: [[0, 710, 60, 745]] },
      );
      assert.isTrue(saved.some((item) => item.annotationType === "underline"));
    } finally {
      card.destroy();
      host.remove();
    }
  });

  it("uses native 22 pt note icons at quote, point and margin anchors", async () => {
    const note = { type: "note", page: 1, comment: "margin" };
    const quote = { ...note, quote: "One", comment: "quote" };
    const [x1, y1, x2, y2] = (await prepare({ page: 1, quote: "One" })).position
      .rects[0];
    assert.isBelow(x1, x2);
    assert.isBelow(y1, y2);
    const outcomes = await approve(
      batch(
        quote,
        { ...note, comment: "point", rects: [[60, 50, 60, 50]] },
        note,
      ),
    );
    const rects = outcomes.map((o) => {
      const item = pdf.getAnnotations().find((a) => a.key === o.annotationKey)!;
      assert.equal(item.annotationType, "note");
      return JSON.parse(item.annotationPosition).rects[0];
    });
    assert.deepEqual(rects, [
      [x2 - 11, y2 - 11, x2 + 11, y2 + 11],
      [49, 39, 71, 61],
      [553, 733, 575, 755],
    ]);
  });

  it("chooses the current PDF in the sidebar and the first PDF in the library, validating explicit identifiers", async () => {
    const parent = pdf.parentItem!;
    await makePaper(dir, "Second", "annotation-second", { parent });
    const [first, second] = paperAttachments(parent);
    pdf = second;
    const change = { page: 1, type: "note", comment: "sidebar" };
    await approve(single(change));
    assert.lengthOf(second.getAnnotations(), 1);
    const library = (extra: object) =>
      propose(
        {
          operations: [
            {
              operation,
              itemID: parent.id,
              change: { ...change, comment: "library", ...extra },
            },
          ],
        },
        true,
      );
    await rejects(propose({ operation, change }, true), /itemID or itemKey/);
    await approve(
      propose(
        {
          operation,
          itemKey: parent.key,
          change: { ...change, comment: "library" },
        },
        true,
      ),
    );
    assert.equal((await approve(library({})))[0].status, "unchanged");
    assert.lengthOf(first.getAnnotations(), 1);
    await approve(
      library({ attachmentKey: second.key, attachmentID: second.id }),
    );
    assert.lengthOf(second.getAnnotations(), 2);
    await rejects(
      library({ attachmentID: first.id, attachmentKey: second.key }),
      /attachment|PDF/i,
    );
    const foreign = await makePaper(dir, "Other", "annotation-foreign");
    await rejects(
      single({ ...change, attachmentKey: foreign.key }),
      /attachment|PDF/i,
    );
    await rejects(library({ attachmentID: foreign.id }), /attachment|PDF/i);
  });

  it("rejects unsupported, incomplete and invalid operations before review", async () => {
    for (const input of [
      { type: "image", quote: "One" },
      {},
      { type: "note", quote: "One", comment: " " },
      { quote: "One", color: "blue" },
      { quote: "One", extra: true },
      { quote: "One", tags: Array(21).fill("tag") },
      { rects: [[5, 1, 2, 3]] },
      { rects: [[0, 0, 0, 0]] },
      { rects: [[700, 10, 750, 100]] },
      { type: "note", comment: "outside", rects: [[-1, 0, -1, 0]] },
    ])
      await rejects(single({ page: 1, ...input }), /invalid|rect|pageBox/i);
    assert.isNull(review);
  });

  it("honors read-only mode, denial and cancellation after one committed operation", async () => {
    const change = { page: 1, quote: "One" };
    await rejects(propose({ operation, change }, false, false), /read-only/);
    assert.isNull(review);
    const denied = single(change);
    writes.cancel((await pending(denied)).id);
    assert.equal((await denied).status, "cancelled");
    assert.isEmpty(pdf.getAnnotations());
    writes.subscribe((state) => {
      if (
        state?.phase === "running" &&
        !state.stopping &&
        state.outcomes.length === 1
      )
        writes.cancel(state.id);
    });
    const outcomes = await approve(
      batch(change, { ...change, quote: "another" }),
    );
    assert.deepEqual(
      outcomes.map((o) => o.status),
      ["applied", "cancelled"],
    );
    assert.lengthOf(pdf.getAnnotations(), 1);
  });

  it("rejects a stale proposal when the file changes during review", async () => {
    const result = single({ page: 1, quote: "One" });
    await pending(result);
    const path = await pdf.getFilePathAsync();
    if (!path) throw new Error("Missing PDF");
    const source = await IOUtils.readUTF8(path);
    await IOUtils.writeUTF8(path, source.replace("One phrase", "Two phrase"));
    await IOUtils.setModificationTime(path, Date.now() - 60000);
    assert.equal((await approve(result))[0].status, "failed");
    assert.isEmpty(pdf.getAnnotations());
    assert.equal((await prepare({ page: 1, quote: "Two" })).text, "Two");
  });

  it("rolls back both the native object and the parent's child cache after a failed save", async () => {
    const change = await prepare({
      page: 1,
      quote: "One",
      tags: ["rollback proof"],
    });
    let key = "";
    await rejects(
      runItemTransaction(async (track, trackNew) => {
        track(pdf, "childItems");
        key = (await saveAnnotation(pdf, change, trackNew)).annotationKey;
        throw new Error("rollback test");
      }),
      /rollback test/,
    );
    assert.isNotEmpty(key);
    assert.isEmpty(pdf.getAnnotations());
    assert.isNotOk(
      await Zotero.Items.getByLibraryAndKeyAsync(pdf.libraryID, key),
    );
    assert.equal(
      (await approve(single({ page: 1, quote: "One", tags: change.tags })))[0]
        .status,
      "applied",
    );
  });
});
