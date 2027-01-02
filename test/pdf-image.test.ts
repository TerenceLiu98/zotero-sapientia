import { assert } from "chai";
import { describeAttachment, paperMetadata } from "../src/context/paper";
import { callPaperTool, listPaperTools } from "../src/context/paper-tools";
import {
  disposePdfImageResources,
  renderPdfImage,
  renderImageAnnotation,
  withPdfDocument,
  type PdfImagePayload,
} from "../src/context/pdf-image";
import { readerPdfViews } from "../src/modules/marginalia/geometry";
import { mainWindow, makePaper, until } from "./helpers";

const html = "http://www.w3.org/1999/xhtml";
async function pixels(
  image: Pick<PdfImagePayload, "width" | "height" | "mimeType" | "data">,
) {
  const doc = mainWindow().document;
  const img = doc.createElementNS(html, "img") as HTMLImageElement;
  img.src = `data:${image.mimeType};base64,${image.data}`;
  await img.decode();
  assert.equal(img.naturalWidth, image.width);
  assert.equal(img.naturalHeight, image.height);
  const canvas = doc.createElementNS(html, "canvas") as HTMLCanvasElement;
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d") as CanvasRenderingContext2D;
  context.drawImage(img, 0, 0);
  return context;
}

async function rejects(promise: Promise<unknown>, pattern: RegExp) {
  const [result] = await Promise.allSettled([promise]);
  assert.equal(result.status, "rejected");
  if (result.status === "rejected")
    assert.match(String(result.reason), pattern);
}

describe("PDF page images", function () {
  this.timeout(30000);
  let dir: string;
  let pdf: Zotero.Item;

  before(async () => {
    dir = await IOUtils.createUniqueDirectory(
      PathUtils.profileDir,
      "sapientia pdf images",
    );
    pdf = await makePaper(dir, "Page images", "image-fixture", {
      pages: ["Visible text", null],
    });
  });

  afterEach(async () => {
    await disposePdfImageResources();
  });

  it("opens a local file without a Reader, reuses the document and exposes its text", async () => {
    const read = () =>
      withPdfDocument(pdf, async (doc) => {
        const text = await (await doc.getPage(1)).getTextContent();
        assert.isNotEmpty(text.items);
        return doc.getPage(1);
      });
    assert.strictEqual(await read(), await read());
    const image = await renderPdfImage(pdf, { page: 1 });
    assert.deepInclude(image, {
      page: 1,
      pageLabel: "1",
      totalPages: 2,
      pageBox: [0, 0, 612, 792],
      mimeType: "image/jpeg",
    });
    assert.isAtMost(image.height, 1568);
    assert.match(image.data, /^\/9j\//);
    await pixels(image);
    assert.isFalse(Zotero.Reader._readers.some((r) => r._item?.id === pdf.id));
  });

  it("borrows the live Reader document for JPEG and PNG without destroying it", async () => {
    const win = mainWindow();
    await Zotero.Reader.open(pdf.id);
    const reader = Zotero.Reader.getByTabID(win.Zotero_Tabs.selectedID)!;
    try {
      const current = () =>
        readerPdfViews(reader)[0]?._iframeWindow?.PDFViewerApplication
          ?.pdfDocument;
      await until(current);
      await withPdfDocument(pdf, async (doc) =>
        assert.strictEqual(
          await doc.getPage(1),
          Components.utils.waiveXrays(await current()!.getPage(1)),
        ),
      );
      const jpeg = await renderPdfImage(pdf, { page: 1 });
      const png = await renderPdfImage(pdf, { page: 1, format: "png" });
      assert.match(jpeg.data, /^\/9j\//);
      assert.match(png.data, /^iVBOR/);
      await pixels(jpeg);
      await pixels(png);
      win.Zotero_Tabs.select("zotero-pane");
      await until(() => win.Zotero_Tabs.selectedType === "library");
      await pixels(await renderPdfImage(pdf, { page: 2 }));
      await disposePdfImageResources();
      assert.exists(await current()!.getPage(1));
    } finally {
      win.Zotero_Tabs.close(reader.tabID);
    }
  });

  for (const rotation of [0, 90, 180, 270]) {
    it(`maps the black scan marker through a ${rotation} degree CropBox`, async () => {
      const scan = await makePaper(dir, "Crop", "rotation-" + rotation, {
        pages: [null],
        pageGeometry: `/MediaBox [0 0 612 792] /CropBox [25 50 580 770] /Rotate ${rotation}`,
      });
      const image = await renderPdfImage(scan, {
        page: 1,
        rect: [20, 715, 65, 735],
        format: "png",
      });
      assert.deepEqual(image.pageBox, [25, 50, 580, 770]);
      assert.deepEqual(image.rect, [25, 715, 65, 735]);
      assert.deepEqual(
        [image.width, image.height],
        rotation % 180 ? [50, 100] : [100, 50],
      );
      const ctx = await pixels(image);
      assert.isBelow(
        ctx.getImageData(image.width / 2, image.height / 2, 1, 1).data[0],
        20,
      );
      assert.isAbove(ctx.getImageData(1, 1, 1, 1).data[0], 235);
    });
  }

  it("bounds poster-size pages and rejects invalid page, crop and size requests", async () => {
    const poster = await makePaper(dir, "Poster", "poster", {
      pageGeometry: "/MediaBox [0 0 12000 6000]",
    });
    const image = await renderPdfImage(poster, { page: 1, maxEdgePx: 256 });
    assert.deepEqual([image.width, image.height], [256, 128]);
    for (const page of [0, 1.1, 3])
      await rejects(renderPdfImage(pdf, { page }), /page/i);
    for (const rect of [
      [5, 0, 1, 4],
      [0, 0, 1, 0],
      [-5, -5, -1, -1],
      [0, 0, Infinity, 10],
    ] as [number, number, number, number][])
      await rejects(renderPdfImage(pdf, { page: 1, rect }), /rect/i);
    for (const maxEdgePx of [255, 2049])
      await rejects(renderPdfImage(pdf, { page: 1, maxEdgePx }), /maxEdgePx/);
  });

  it("coalesces concurrent renders, refreshes LRU order and invalidates modified and deleted items", async () => {
    const read = (maxEdgePx = 256) =>
      renderPdfImage(pdf, { page: 1, maxEdgePx });
    const [first, second] = await Promise.all([read(), read()]);
    assert.strictEqual(first, second);
    const oldest = await read(257);
    for (let i = 258; i < 272; i++) await read(i);
    assert.strictEqual(first, await read());
    await read(272);
    assert.notStrictEqual(oldest, await read(257));
    let last = first;
    for (const event of ["modify", "delete"] as const) {
      await Zotero.Notifier.trigger(event, "item", [pdf.id]);
      const next = await read();
      assert.notStrictEqual(last, next);
      last = next;
    }
  });

  it("isolates a cancelled subscriber and lets a replacement render run", async () => {
    const controller = new (mainWindow().AbortController)();
    const request = (signal?: AbortSignal) =>
      renderPdfImage(pdf, { page: 1 }, signal);
    const first = request(controller.signal);
    const second = request();
    controller.abort();
    await rejects(first, /abort/i);
    await pixels(await second);
    await rejects(request(controller.signal), /abort/i);
    const single = new (mainWindow().AbortController)();
    const pending = renderPdfImage(pdf, { page: 2 }, single.signal);
    single.abort();
    await rejects(pending, /abort/i);
    await pixels(await renderPdfImage(pdf, { page: 2 }));
  });

  it("cancels the PDF.js task already drawing and releases the queue", async () => {
    const controller = new (mainWindow().AbortController)();
    await withPdfDocument(pdf, async (doc, win) => {
      const page = await doc.getPage(1);
      const render = page.render;
      let drawing: Promise<unknown> | undefined;
      page.render = Components.utils.exportFunction(
        (params: Parameters<typeof render>[0]) => {
          const task = render.call(page, Components.utils.waiveXrays(params));
          drawing = task.promise;
          void Promise.resolve().then(() => controller.abort());
          return task;
        },
        win,
      );
      try {
        await rejects(
          renderPdfImage(pdf, { page: 1 }, controller.signal),
          /abort/i,
        );
        assert.exists(drawing);
        const [finished] = await Promise.allSettled([drawing!]);
        assert.equal(finished.status, "rejected");
        if (finished.status === "rejected")
          assert.equal(
            Components.utils.waiveXrays(finished.reason).name,
            "RenderingCancelledException",
          );
      } finally {
        page.render = render;
      }
    });
    await pixels(await renderPdfImage(pdf, { page: 1 }));
  });

  it("authorizes the same image tool for paper and library turns and rejects stale and foreign targets", async () => {
    const name = "read_pdf_page_image";
    const turn = {
      paper: {
        ...paperMetadata(pdf.parentItem!),
        attachment: describeAttachment(pdf),
      },
      signal: new (mainWindow().AbortController)().signal,
    };
    const call = (args: object, library = false, tool = name) =>
      callPaperTool(
        tool,
        { turnId: "active", page: 2, ...args },
        (id) => (id === "active" ? turn : undefined),
        () => {
          throw Error("unexpected write");
        },
        { library },
      );
    for (const library of [false, true]) {
      assert.isTrue(
        listPaperTools({ library }).find((t) => t.name === name)?.annotations
          .readOnlyHint,
      );
      const args = { itemID: pdf.parentID, attachmentID: pdf.id };
      const result = await call(args, library);
      assert.equal(result.content[1]?.type, "image", result.content[0].text);
      for (const extra of [
        { turnId: "old" },
        { attachmentID: pdf.parentID },
        { page: 0 },
        { format: "gif" },
      ]) {
        const error = await call({ ...args, ...extra }, library);
        assert.isTrue("isError" in error && error.isError);
      }
    }
    const scanned = await call({}, false, "read_current_paper");
    assert.include(scanned.content[0].text, name);
  });

  it("uses the cached image annotation without drawing the underlying white PDF region", async () => {
    const annotation = new Zotero.Item("annotation");
    annotation.libraryID = pdf.libraryID;
    annotation.parentID = pdf.id;
    annotation.annotationType = "image";
    annotation.annotationPageLabel = "ii";
    annotation.annotationColor = "#ffd400";
    annotation.annotationSortIndex = "00001|000000|00000";
    annotation.annotationPosition = JSON.stringify({
      pageIndex: 1,
      rects: [[100, 100, 200, 150]],
    });
    await annotation.saveTx();
    const canvas = new (mainWindow().OffscreenCanvas)(800, 400);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "red";
    ctx.fillRect(0, 0, 800, 400);
    await Zotero.Annotations.saveCacheImage(
      annotation,
      await canvas.convertToBlob(),
    );
    try {
      const image = await renderImageAnnotation(pdf, annotation, {
        maxEdgePx: 256,
      });
      assert.deepInclude(image, {
        page: 2,
        pageLabel: "ii",
        width: 256,
        height: 128,
        mimeType: "image/jpeg",
      });
      const [red, green] = (await pixels(image)).getImageData(5, 5, 1, 1).data;
      assert.isAbove(red, 245);
      assert.isBelow(green, 10);

      // Incompressible pixels force PNG retries, then the hard cap.
      const noise = async (edge: number) => {
        canvas.width = canvas.height = edge;
        const pixels = ctx.createImageData(edge, edge);
        let seed = 42;
        for (let i = 0; i < pixels.data.length; i++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          pixels.data[i] = i % 4 === 3 ? 255 : seed >>> 24;
        }
        ctx.putImageData(pixels, 0, 0);
        const png = await canvas.convertToBlob();
        assert.isAbove(png.size, 1_200_000);
        await Zotero.Annotations.saveCacheImage(annotation, png);
        return renderImageAnnotation(pdf, annotation, { format: "png" });
      };
      const reduced = await noise(800);
      assert.isBelow(reduced.width, 800);
      assert.isAtMost(reduced.data.length, 1_600_000);
      await rejects(noise(1500), /rect/);
    } finally {
      await annotation.eraseTx();
    }
  });

  it("explains when an unopened file is not available locally", async () => {
    const missing = await makePaper(dir, "Missing", "missing");
    const path = await missing.getFilePathAsync();
    if (!path) throw Error("Missing fixture");
    await IOUtils.remove(path);
    await rejects(renderPdfImage(missing, { page: 1 }), /local/i);
  });
});
