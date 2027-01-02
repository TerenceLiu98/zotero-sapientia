import { assert } from "chai";
import { config } from "../../package.json";
import {
  pdfViewBounds,
  projectPdfMark,
  readerPdfViews,
} from "../../src/modules/marginalia/geometry";
import { mainWindow, makePaper, until } from "../helpers";

async function waitFor(label: string, condition: () => unknown): Promise<void> {
  try {
    await until(condition, { timeout: 8000 });
  } catch (cause) {
    throw new Error(`Timed out waiting for ${label}`, { cause });
  }
}

describe("Reader marginals", function () {
  this.timeout(60000);

  it("enhances native annotation cards and continuously connects visible notes to their highlights", async () => {
    const pref = `${config.prefsPrefix}.marginalia`;
    const initial = Zotero.Prefs.get(pref, true) === true;
    const directory = await IOUtils.createUniqueDirectory(
      PathUtils.profileDir,
      "marginals",
    );
    const pdf = await makePaper(directory, "Marginal notes", "margin-notes");
    const position = { pageIndex: 0, rects: [[40, 715, 138, 732]] };
    const formatted = [
      "**Read this** and *take note*.",
      "",
      "- First item",
      "- Second item with $x^2$",
      "",
      "$$",
      String.raw`\frac{1}{2}`,
      "$$",
      "",
      '<b id="untrusted-comment">Literal markup</b>',
    ].join("\n");
    const edited = "**Saved from Zotero**\nSecond line with $y^2$";
    const native = async (
      index: number,
      comment: string,
      type: "highlight" | "underline" = "highlight",
    ) => {
      const item = new Zotero.Item("annotation");
      const pageIndex = Number(index >= 3);
      item.libraryID = pdf.libraryID;
      item.parentID = pdf.id;
      item.annotationType = type;
      item.annotationText = "Quoted PDF text";
      item.annotationComment = comment;
      item.annotationColor = "#ffd400";
      item.annotationPageLabel = String(pageIndex + 1);
      item.annotationSortIndex = `${String(pageIndex).padStart(5, "0")}|${String(index).padStart(6, "0")}|00000`;
      item.annotationPosition = JSON.stringify({
        pageIndex,
        rects: [
          type === "underline"
            ? [447, 715 - index * 8, 545, 732 - index * 8]
            : [40, 715 - index * 8, 138, 732 - index * 8],
        ],
      });
      if (index === 0) item.addTag("Background");
      await item.saveTx();
      return item;
    };
    const highlight = await native(0, formatted);
    const underline = await native(1, "Second visible comment", "underline");
    const empty = await native(2, "");
    for (let index = 3; index < 14; index++)
      await native(index, `Page two comment ${index}`);
    const host = mainWindow();
    Zotero.Prefs.set(pref, false, true);
    await Zotero.Reader.open(pdf.id);
    const reader = Zotero.Reader.getByTabID(host.Zotero_Tabs.selectedID)!;
    try {
      await waitFor(
        "the native PDF view",
        () =>
          readerPdfViews(reader)[0]?._iframeWindow?.PDFViewerApplication
            ?.pdfViewer?.pagesCount,
      );
      const view = readerPdfViews(reader)[0];
      const win = reader._iframeWindow!;
      const doc = win.document;
      const viewer = view._iframeWindow!.PDFViewerApplication.pdfViewer!;
      await view.initializedPromise;
      const sidebarButton = () =>
        doc.querySelector<HTMLButtonElement>("#sidebarToggle");
      await waitFor("the native sidebar toggle", sidebarButton);
      if (!doc.body?.classList.contains("sidebar-open"))
        sidebarButton()!.click();
      const annotationTab = () =>
        doc.querySelector<HTMLButtonElement>("#viewAnnotations");
      await waitFor("the native annotations tab", annotationTab);
      annotationTab()!.click();
      const row = (annotation: Zotero.Item) =>
        doc.querySelector<HTMLElement>(
          `#annotations [data-sidebar-annotation-id="${annotation.key}"]`,
        );
      await waitFor(
        "Zotero's original sidebar card",
        () =>
          doc.body?.classList.contains("sidebar-open") &&
          row(highlight)?.getBoundingClientRect().width,
      );
      const originalRow = row(highlight)!;
      const annotations = doc.querySelector<HTMLElement>("#annotations")!;
      const nativeQuote = () =>
        row(highlight)?.querySelector(".preview > .text");
      const preview = (annotation = highlight) =>
        row(annotation)?.querySelector<HTMLElement>(".sap-marginalia-preview");
      const rendered = () =>
        preview()?.querySelector<HTMLElement>(
          ".sap-marginalia-rendered-comment",
        );
      const connector = (annotation = highlight) =>
        doc.querySelector(
          `svg.sap-marginalia-connectors path[data-annotation-key="${annotation.key}"][d]`,
        ) as unknown as SVGPathElement | null;
      assert.exists(nativeQuote());
      assert.notExists(preview());
      const originalLeft = viewer.container.getBoundingClientRect().left;
      const originalWidth = viewer.container.getBoundingClientRect().width;
      Zotero.Prefs.set(pref, true, true);
      await waitFor("the enhanced native card", () => preview());
      assert.notExists(
        doc.querySelector(".sap-marginalia-toggle"),
        "Marginalia uses the native reader sidebar control",
      );
      assert.strictEqual(row(highlight), originalRow);
      assert.notExists(doc.querySelector(".sap-marginalia-card"));
      assert.equal(viewer.container.getBoundingClientRect().left, originalLeft);
      assert.equal(
        viewer.container.getBoundingClientRect().width,
        originalWidth,
      );
      assert.equal(win.getComputedStyle(nativeQuote()!)?.display, "none");
      assert.include(row(highlight)?.textContent, "Background");
      assert.notExists(preview(empty));
      assert.equal(
        rendered()?.querySelector("strong")?.textContent,
        "Read this",
      );
      assert.equal(rendered()?.querySelector("em")?.textContent, "take note");
      assert.lengthOf(rendered()!.querySelectorAll("ul li"), 2);
      assert.lengthOf(rendered()!.querySelectorAll(".katex"), 2);
      assert.equal(
        rendered()
          ?.querySelector(".katex-display annotation")
          ?.textContent?.trim(),
        String.raw`\frac{1}{2}`,
      );
      assert.notExists(rendered()?.querySelector("#untrusted-comment"));
      assert.include(rendered()?.textContent, '<b id="untrusted-comment">');
      await waitFor("KaTeX styles in the Reader", () => {
        const formula = rendered()?.querySelector(".katex-mathml");
        return (
          formula && win.getComputedStyle(formula)?.position === "absolute"
        );
      });

      const disclosure = () =>
        preview()?.querySelector<HTMLButtonElement>(
          ".sap-marginalia-preview-toggle",
        );
      const nativeComment = () =>
        row(highlight)?.querySelector<HTMLElement>(
          ".preview > .comment > .expandable-editor",
        );
      row(highlight)!.querySelector<HTMLElement>(".preview header")!.click();
      await waitFor("Zotero to select the enhanced annotation", () =>
        row(highlight)?.classList.contains("selected"),
      );
      assert.strictEqual(row(highlight), originalRow);
      assert.equal(win.getComputedStyle(nativeQuote()!)?.display, "none");
      assert.isAtMost(nativeComment()!.getBoundingClientRect().width, 1);

      const ask = preview()?.querySelector(
        ".sap-marginalia-preview-controls .sap-marginalia-preview-ask",
      );
      assert.equal(ask?.getAttribute("aria-label"), "Ask Agent");
      assert.notExists(
        row(highlight)?.querySelector(".preview header .wide-button"),
      );
      assert.exists(
        row(empty)?.querySelector(
          ".sap-marginalia-ask-footer .sap-marginalia-preview-ask",
        ),
      );

      assert.equal(disclosure()?.getAttribute("aria-expanded"), "false");
      disclosure()!.click();
      assert.equal(disclosure()?.getAttribute("aria-expanded"), "true");
      const bounds = preview()!.getBoundingClientRect();
      const style = win.getComputedStyle(preview()!)!;
      assert.closeTo(
        rendered()!.getBoundingClientRect().width,
        bounds.width -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight),
        1,
      );
      assert.isAtLeast(
        disclosure()!.getBoundingClientRect().top,
        rendered()!.getBoundingClientRect().bottom,
      );
      disclosure()!.click();
      assert.equal(disclosure()?.getAttribute("aria-expanded"), "false");

      await waitFor(
        "persistent connectors for both visible highlights",
        () => connector() && connector(underline),
      );
      assert.notExists(connector(empty));
      const path = connector()!;
      const start = path.getPointAtLength(0);
      const end = path.getPointAtLength(path.getTotalLength());
      const card = row(highlight)!.getBoundingClientRect();
      const viewerBounds = pdfViewBounds(view);
      assert.closeTo(start.x, card.right, 2);
      assert.isAtLeast(start.y, card.top);
      assert.isAtMost(start.y, card.bottom);
      assert.isAtLeast(end.x, viewerBounds.left);
      assert.isAbove(end.x, start.x);
      assert.isAtMost(end.x, projectPdfMark(view, position)!.right + 2);

      preview()
        ?.querySelector<HTMLButtonElement>(".sap-marginalia-preview-edit")!
        .click();
      const editor = () =>
        row(highlight)?.querySelector<HTMLElement>(
          '.comment .content[contenteditable="true"]',
        );
      await waitFor("Zotero's editable comment field", () => editor());
      assert.equal(doc.activeElement, editor());
      assert.equal(win.getComputedStyle(preview()!)?.display, "none");
      assert.equal(win.getComputedStyle(editor()!)?.borderRadius, "7px");
      assert.equal(win.getComputedStyle(editor()!)?.overflowY, "auto");
      assert.equal(editor()!.innerText, formatted);
      editor()!.innerText = edited;
      editor()!.dispatchEvent(new win.Event("input", { bubbles: true }));
      editor()!.blur();
      await waitFor(
        "the native raw comment to persist",
        () => highlight.annotationComment === edited,
      );
      await waitFor(
        "the preview to render the native edit",
        () =>
          rendered()?.querySelector("strong")?.textContent ===
          "Saved from Zotero",
      );
      assert.isAbove(rendered()!.getBoundingClientRect().width, 0);
      assert.isAtMost(nativeComment()!.getBoundingClientRect().width, 1);
      assert.equal(
        rendered()?.querySelector(".katex annotation")?.textContent,
        "y^2",
      );
      assert.equal(highlight.annotationText, "Quoted PDF text");
      assert.deepEqual(JSON.parse(highlight.annotationPosition), position);

      annotations.scrollTop = annotations.scrollHeight;
      await waitFor(
        "connectors to disappear for scrolled-out sidebar cards",
        () => !connector(),
      );
      annotations.scrollTop = 0;
      await waitFor(
        "connectors to return when the sidebar cards are visible",
        () => connector(),
      );

      const beforeRotation = connector()?.getAttribute("d");
      const app = view._iframeWindow!.PDFViewerApplication;
      app.rotatePages(90);
      await waitFor("the PDF connector to follow rotation", () => {
        const next = connector()?.getAttribute("d");
        return next && next !== beforeRotation;
      });
      // Wait for PDF.js to repaint after rotation before changing pages.
      const bus = app.eventBus!;
      let painted = false;
      const renderedPage = (event: {
        pageNumber: number;
        cssTransform: boolean;
      }) => {
        if (event.pageNumber === 1 && !event.cssTransform) painted = true;
      };
      bus.on("pagerendered", renderedPage);
      try {
        app.rotatePages(-90);
        await waitFor("the original page orientation", () => {
          const mark = projectPdfMark(view, position);
          return (
            painted && mark && mark.right - mark.left > mark.bottom - mark.top
          );
        });
      } finally {
        bus.off("pagerendered", renderedPage);
      }
      viewer.currentPageNumber = 2;
      await waitFor(
        "first-page connectors to leave view when reading page two",
        () => !connector(),
      );
      viewer.currentPageNumber = 1;
      await waitFor("first-page connectors to return", () => connector());

      sidebarButton()!.click();
      await waitFor(
        "connectors to disappear with the sidebar closed",
        () => !connector(),
      );
      sidebarButton()!.click();
      await waitFor("connectors after reopening the native sidebar", () =>
        connector(),
      );
      doc.querySelector<HTMLButtonElement>("#viewThumbnail")!.click();
      await waitFor(
        "connectors to disappear on the thumbnails tab",
        () => !connector(),
      );
      annotationTab()!.click();
      await waitFor("connectors after restoring the annotations view", () =>
        connector(),
      );

      const off = bus.off;
      let detached = 0;
      try {
        bus.off = (...args) => {
          if (++detached === 1) throw new TypeError("can't access dead object");
          off.call(bus, ...args);
        };
        Zotero.Prefs.set(pref, false, true);
        await waitFor(
          "the native card to return to its original display",
          () => !preview() && !connector(),
        );
        assert.isAbove(
          detached,
          1,
          "cleanup continues after a dead event listener",
        );
      } finally {
        bus.off = off;
      }
      assert.notEqual(win.getComputedStyle(nativeQuote()!)?.display, "none");
      assert.exists(
        row(highlight)?.querySelector(
          ".sap-marginalia-ask-footer .sap-marginalia-preview-ask",
        ),
      );
      Zotero.Prefs.set(pref, true, true);
      await waitFor(
        "the enhanced card and connector after re-enabling",
        () => preview() && connector(),
      );
    } finally {
      Zotero.Prefs.set(pref, initial, true);
      host.Zotero_Tabs.close(reader.tabID);
    }
  });
});
