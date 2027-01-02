import { assert } from "chai";
import { oneHop } from "../../src/modules/wiki/graph-data";
import { createWikiGraph } from "../../src/modules/wiki/graph";
import type { WikiPage } from "../../src/modules/wiki/model";
import { mainWindow } from "../helpers";

describe("Wiki concept network", () => {
  it("creates Sigma on demand and disposes its canvases while hidden", () => {
    const doc = mainWindow().document;
    const mount = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    mount.style.cssText = "position: absolute; width: 300px; height: 200px";
    doc.documentElement!.append(mount);
    const probe = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas",
    ) as HTMLCanvasElement;
    const gl = probe.getContext("webgl2") as WebGL2RenderingContext | null;
    const supportsWebGL = !!gl;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    let fallback = false;
    const view = createWikiGraph(
      mount,
      () => {},
      () => {
        fallback = true;
      },
    );
    const page: WikiPage = {
      key: "concept",
      title: "Concept",
      kind: "concept",
      summary: "Summary",
      aliases: [],
      findings: [],
      links: [],
    };
    try {
      assert.isNull(mount.querySelector("canvas"));
      view.show(new Map([[page.key, page]]), page.key, false);
      assert.equal(fallback, !supportsWebGL, `Zotero ${Zotero.version}`);
      assert.equal(!!mount.querySelector("canvas"), supportsWebGL);
      view.hide();
      assert.isNull(mount.querySelector("canvas"));
    } finally {
      view.dispose();
      mount.remove();
    }
  });

  it("includes incoming and outgoing neighbors without expanding a second hop", () => {
    const pages = new Map<string, WikiPage>();
    for (const [key, targets] of [
      ["selected", ["outgoing", "missing"]],
      ["incoming", ["selected"]],
      ["outgoing", ["second-hop"]],
      ["second-hop", []],
    ] as const) {
      pages.set(key, {
        key,
        title: key,
        kind: "concept",
        summary: key,
        aliases: [],
        findings: [],
        links: targets.map((targetKey) => ({
          targetKey,
          label: "",
          evidence: [],
        })),
      });
    }
    assert.sameMembers(
      [...oneHop(pages, "selected").keys()],
      ["selected", "incoming", "outgoing"],
    );
  });

  it("runs ForceAtlas2 in the packaged Zotero worker", async () => {
    const WorkerClass = mainWindow().Worker;
    const worker = new WorkerClass(
      "chrome://sapientia/content/scripts/wiki-graph-worker.js",
    );
    try {
      const result = await new Promise<
        Record<string, { x: number; y: number }>
      >((resolve, reject) => {
        worker.onmessage = (event: MessageEvent) => resolve(event.data);
        worker.onerror = (event: ErrorEvent) =>
          reject(new Error(event.message));
        worker.postMessage({
          nodes: [
            ["a", { x: 0, y: 1 }],
            ["b", { x: 1, y: 0 }],
          ],
          edges: [["a", "b"]],
        });
      });
      assert.sameMembers(Object.keys(result), ["a", "b"]);
      assert.isTrue(Number.isFinite(result.a.x) && Number.isFinite(result.b.y));
      assert.notDeepEqual(result.a, { x: 0, y: 1 });
    } finally {
      worker.terminate();
    }
  });
});
