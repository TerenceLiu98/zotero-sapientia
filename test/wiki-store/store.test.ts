import { assert } from "chai";
import type { WikiProposal, WikiSource } from "../../src/modules/wiki/model";
import { PAPER_TAG } from "../../src/modules/wiki/note";
import {
  applyWikiUpdate,
  listWikiPages,
  prepareWikiUpdate,
} from "../../src/modules/wiki/store";
import { mainWindow, makeAgent, makePaper, until } from "../helpers";

const phase = Services.env.get("SAPIENTIA_TEST_WIKI_PHASE");

async function waitFor(label: string, condition: () => unknown) {
  try {
    await until(condition);
  } catch (cause) {
    throw new Error(`Waiting for ${label}`, { cause });
  }
}

async function fixture(dir: string, title: string, prefix: string, page = 1) {
  const attachment = await makePaper(dir, title, prefix);
  const paper = attachment.parentItem!;
  const { text } = await Zotero.PDFWorker.getFullText(
    attachment.id,
    [page - 1],
    true,
  );
  return {
    paper,
    source: {
      libraryID: paper.libraryID,
      paperKey: paper.key,
      attachmentKey: attachment.key,
      pages: [{ page, text }],
    } satisfies WikiSource,
  };
}

function proposal(
  quote: string,
  finding: string,
  existingKey?: string,
  page = 1,
): WikiProposal {
  const evidence = [{ page, quote }];
  return {
    paperTitle: "Fixture paper",
    summary: finding,
    findings: [{ text: finding, evidence }],
    concepts: [
      {
        id: "signal",
        existingKey,
        title: existingKey ? "RBS" : "Robust Signal",
        definition: "A signal that survives the perturbation",
        aliases: ["RBS"],
        evidence,
      },
      {
        id: "noise",
        title: "Noise floor",
        definition: "The measurement baseline",
        aliases: [],
        evidence,
      },
    ],
    relationships: [
      { from: "signal", to: "noise", label: "Depends on", evidence },
    ],
  };
}

async function update(source: WikiSource, request: WikiProposal) {
  return applyWikiUpdate(
    await prepareWikiUpdate(source, request, await listWikiPages()),
  );
}

describe("Zotero-native Library Wiki", function () {
  if (phase === "after") {
    it("restores searchable notes, connections and evidence in a fresh Zotero process", async function () {
      const pages = await listWikiPages();
      const shared = pages.find(({ title }) => title === "Renamed signal");
      assert.exists(shared);
      assert.include(shared!.aliases, "RBS");
      assert.lengthOf(
        shared!.links.filter(({ label }) => label === "Discussed in"),
        2,
      );
      assert.deepEqual(
        pages
          .filter(
            ({ kind, title }) =>
              kind === "paper" &&
              ["First paper", "Second paper"].includes(title),
          )
          .map(({ findings }) => findings[0].text)
          .sort(),
        ["First paper revised", "Second paper reports no change"],
      );

      const host = mainWindow();
      host.document
        .getElementById("sapientia-library-agent-button")!
        .dispatchEvent(new host.Event("command"));
      const workspace = () =>
        Array.from(Services.wm.getEnumerator("")).find(
          (win) =>
            win.document.documentElement.id === "sapientia-library-agent",
        ) as Window | undefined;
      await waitFor("the Library Agent Wiki entry", () =>
        workspace()?.document.getElementById("sap-library-wiki-toggle"),
      );
      const win = workspace()!;
      try {
        (
          win.document.getElementById(
            "sap-library-wiki-toggle",
          ) as HTMLButtonElement
        ).click();
        await waitFor("the restored Wiki list", () =>
          win.document
            .getElementById("sap-library-wiki")
            ?.textContent?.includes("Renamed signal"),
        );
        const search = win.document.querySelector<HTMLInputElement>(
          "#sap-library-wiki input[type=search]",
        )!;
        search.value = "RBS";
        search.dispatchEvent(new win.Event("input"));
        const buttons = () =>
          Array.from(
            win.document.querySelectorAll("#sap-library-wiki button"),
          ) as HTMLButtonElement[];
        const result = () =>
          buttons().find((button) =>
            button.textContent?.includes("Renamed signal"),
          );
        await waitFor("the alias search result", result);
        result()!.click();
        const evidence = shared!.links
          .flatMap((link) => link.evidence)
          .find(({ page }) => page === 2)!;
        const source = win.document.querySelector<HTMLAnchorElement>(
          `#sap-library-wiki a[href="${evidence.url}"]`,
        )!;
        assert.exists(source);
        source.click();
        const activeReader = () =>
          Zotero.Reader.getByTabID(host.Zotero_Tabs.selectedID);
        await waitFor("the original PDF and physical page 2", () => {
          const reader = activeReader();
          return (
            reader?._item.key === evidence.attachmentKey &&
            reader._internalReader?._state.primaryViewStats?.pageIndex === 1
          );
        });
        host.Zotero_Tabs.close(activeReader()!.tabID);
        const graph = buttons().find(
          (button) => button.getAttribute("aria-label") === "Concept Network",
        );
        assert.exists(graph, "the graph toggle has an accessible name");
        assert.equal(graph!.textContent?.trim(), "");
        assert.exists(graph!.querySelector("svg"));
        assert.equal(graph!.title, "Concept Network");
        graph!.click();
        assert.equal(graph!.getAttribute("aria-expanded"), "true");
        const panel = win.document.getElementById("sap-wiki-network")!;
        assert.exists(panel.closest(".sap-library-inspector-slot"));
        assert.isFalse(panel.hasAttribute("inert"));
        assert.exists(
          win.document.querySelector('.sap-library-shell[data-network="true"]'),
        );
        panel
          .querySelector<HTMLButtonElement>(".sap-wiki-close-network")!
          .click();
        assert.equal(graph!.getAttribute("aria-expanded"), "false");
        assert.isTrue(panel.hasAttribute("inert"));
      } finally {
        win.close();
      }
    });
    return;
  }

  it("evicts newly cached notes and collections on a failed Wiki save", async function () {
    const agent = await makeAgent("Wiki rollback");
    const { source, paper } = await fixture(
      agent.dir,
      "Rollback",
      "wiki-rollback",
    );
    const wikiCollection = () =>
      Zotero.Collections.getByLibrary(paper.libraryID).find(
        (collection) =>
          !collection.deleted && collection.name === "Sapientia Wiki",
      );
    const before = wikiCollection();
    const tagBefore = Zotero.Tags.getID(PAPER_TAG);
    const review = await prepareWikiUpdate(
      source,
      proposal("wiki-rollback page one", "Rollback"),
      await listWikiPages(),
    );
    const save = Zotero.Item.prototype.save;
    let noteID = 0;
    Zotero.Item.prototype.save = async function (options) {
      const result = await save.call(this, options);
      if (!this.isNote() || this.parentID !== paper.id) return result;
      noteID = this.id;
      const collection = wikiCollection()!;
      // Simulate stale cache entries surviving Zotero's own rollback callbacks.
      Zotero.DB.addCurrentCallback("rollback", () => {
        Zotero.Items.registerObject(this);
        if (!before) Zotero.Collections.registerObject(collection);
      });
      throw new Error("Failed after caching the paper note");
    };
    let failure: unknown;
    try {
      await applyWikiUpdate(review);
    } catch (error) {
      failure = error;
    } finally {
      Zotero.Item.prototype.save = save;
    }
    assert.include(String(failure), "Failed after caching the paper note");
    assert.isFalse(Zotero.Items.exists(noteID));
    assert.deepEqual(paper.getNotes(), []);
    assert.strictEqual(wikiCollection(), before);
    assert.equal(Zotero.Tags.getID(PAPER_TAG), tagBefore);
  });

  it("updates one shared concept without duplicating notes or losing source-specific evidence", async function () {
    const fixtureAgent = await makeAgent("Wiki store");
    const a = await fixture(fixtureAgent.dir, "First paper", "wiki-alpha");
    const b = await fixture(fixtureAgent.dir, "Second paper", "wiki-beta", 2);
    const first = proposal(
      "wiki-alpha page one",
      "First paper reports an increase",
    );
    first.paperTitle = "First paper";
    await update(a.source, first);
    const saved = await listWikiPages();
    const shared = saved.find(({ title }) => title === "Robust Signal")!;
    const baseline = saved.find(({ title }) => title === "Noise floor")!;
    assert.exists(shared);
    const note = (await Zotero.Items.getAsync(a.paper.getNotes()))[0];
    assert.isTrue(note.hasTag("sapientia:wiki:paper"));
    assert.equal(note.parentID, a.paper.id);
    const concept = await Zotero.Items.getByLibraryAndKeyAsync(
      a.paper.libraryID,
      shared.key,
    );
    assert.isOk(concept);
    if (!concept) throw new Error("Missing concept note");
    assert.isTrue(concept.hasTag("sapientia:wiki:concept"));
    assert.include(
      concept.getCollections().map((id) => {
        const collection = Zotero.Collections.get(id);
        return collection && collection.name;
      }),
      "Sapientia Wiki",
    );

    const second = proposal(
      "wiki-beta page two",
      "Second paper reports no change",
      shared.key,
      2,
    );
    second.paperTitle = "Second paper";
    second.concepts[1].existingKey = baseline.key;
    const synthesis =
      "A signal that survives perturbation. The studies disagree about the direction of change.";
    second.concepts[0].definition = synthesis;
    const originalPaperHTML = note.getNote();
    const review = await prepareWikiUpdate(
      b.source,
      second,
      await listWikiPages(),
    );
    assert.equal(
      review.changes.find(({ title }) => title === "Robust Signal")?.summary,
      synthesis,
    );
    await applyWikiUpdate(review);
    const synthesized = (await listWikiPages()).find(
      ({ key }) => key === shared.key,
    )!;
    assert.equal(synthesized.summary, synthesis);
    assert.sameMembers(
      synthesized.links
        .filter(({ label }) => label === "Discussed in")
        .flatMap(({ evidence }) =>
          evidence.map(({ attachmentKey }) => attachmentKey),
        ),
      [a.source.attachmentKey, b.source.attachmentKey],
    );
    assert.equal(note.getNote(), originalPaperHTML);
    note.setNote(
      note
        .getNote()
        .replace(
          "<p>First paper reports an increase</p>",
          "<p>My original interpretation.</p>",
        ) + "<p>Written outside the generated block.</p>",
    );
    await note.saveTx();
    concept.setNote(
      concept
        .getNote()
        .replace("[WIKI] Robust Signal", "[WIKI] Renamed signal"),
    );
    await concept.saveTx();

    const revised = proposal(
      "wiki-alpha page one",
      "First paper revised",
      shared.key,
    );
    revised.concepts[1].existingKey = baseline.key;
    await update(a.source, revised);
    const current = await listWikiPages();
    const same = current.find(({ key }) => key === shared.key)!;
    assert.equal(same.title, "Renamed signal");
    assert.include(same.aliases, "RBS");
    assert.lengthOf(a.paper.getNotes(), 1);
    assert.lengthOf(b.paper.getNotes(), 1);
    assert.include(note.getNote(), "My original interpretation.");
    assert.include(note.getNote(), "Written outside the generated block.");
    const relationship = same.links.filter(
      ({ label }) => label === "Depends on",
    );
    assert.lengthOf(relationship, 1);
    assert.sameMembers(
      relationship[0].evidence.map(({ url }) => url),
      [a.source, b.source].map(
        ({ attachmentKey, pages }) =>
          `zotero://open-pdf/library/items/${attachmentKey}?page=${pages[0].page}`,
      ),
    );
    assert.lengthOf(
      same.links.filter(({ label }) => label === "Discussed in"),
      2,
    );
    const stripped = await prepareWikiUpdate(
      a.source,
      {
        ...revised,
        concepts: [{ ...revised.concepts[0], aliases: ["New alias"] }],
        relationships: [],
      },
      await listWikiPages(),
    );
    const changed = stripped.changes.find(
      ({ title }) => title === "Renamed signal",
    )!;
    assert.deepEqual(changed.addedAliases, ["New alias"]);
    assert.sameMembers(
      changed.removedLinks.flatMap(({ evidence }) =>
        evidence.map(({ attachmentKey }) => attachmentKey),
      ),
      [a.source.attachmentKey],
    );

    const failing = await prepareWikiUpdate(
      a.source,
      { ...revised, summary: "An update we cannot save" },
      await listWikiPages(),
    );
    const save = concept.save;
    concept.save = async () => {
      throw new Error("Fixture failed to save the concept");
    };
    let failure: unknown;
    try {
      await applyWikiUpdate(failing);
    } catch (error) {
      failure = error;
    } finally {
      concept.save = save;
    }
    assert.include(String(failure), "Fixture failed to save the concept");
    assert.notInclude(note.getNote(), "An update we cannot save");
    assert.deepEqual(await listWikiPages(), current);
  });

  it("rejects mismatched PDF evidence and keeps the Wiki intact after a stale review", async function () {
    const fixtureAgent = await makeAgent("Wiki conflicts");
    const item = await fixture(
      fixtureAgent.dir,
      "Conflicts paper",
      "wiki-conflict",
    );
    const invalid = proposal("The PDF never said this", "Invalid");
    const initial = await listWikiPages();
    let failure: unknown;
    try {
      await prepareWikiUpdate(item.source, invalid, initial);
    } catch (error) {
      failure = error;
    }
    assert.include(String(failure), "could not be verified");
    assert.deepEqual(await listWikiPages(), initial);
    const valid = proposal("wiki-conflict page one", "Valid");
    valid.concepts[0].title = "Conflicts concept";
    valid.concepts[1].title = "Conflicts baseline";
    const pending = await prepareWikiUpdate(
      item.source,
      valid,
      await listWikiPages(),
    );
    await update(item.source, valid);
    const settled = await listWikiPages();
    failure = undefined;
    try {
      await applyWikiUpdate(pending);
    } catch (error) {
      failure = error;
    }
    assert.include(String(failure), "changed after preview");
    assert.deepEqual(await listWikiPages(), settled);
  });

  it("keeps distinct meanings with the same title and ignores an ordinary prefixed note", async function () {
    const fixtureAgent = await makeAgent("Wiki homonyms");
    const a = await fixture(fixtureAgent.dir, "Biology paper", "wiki-cell-a");
    const b = await fixture(fixtureAgent.dir, "Battery paper", "wiki-cell-b");
    const ordinary = new Zotero.Item("note");
    ordinary.setNote("<h1>[WIKI] Ordinary note</h1><p>My own notes.</p>");
    await ordinary.saveTx();
    for (const [source, marker, meaning] of [
      [a.source, "wiki-cell-a", "A biological cell"],
      [b.source, "wiki-cell-b", "An electrochemical cell"],
    ] as const) {
      const result = proposal(`${marker} page one`, meaning);
      result.concepts = [
        {
          ...result.concepts[0],
          title: "Cell",
          definition: meaning,
          aliases: [],
        },
      ];
      result.relationships = [];
      await update(source, result);
    }
    const pages = await listWikiPages();
    assert.isFalse(pages.some(({ key }) => key === ordinary.key));
    assert.sameMembers(
      pages
        .filter(({ title }) => title === "Cell")
        .map(({ summary }) => summary),
      ["A biological cell", "An electrochemical cell"],
    );
  });
});
