import { config } from "../../../package.json";
import type { WikiPage } from "./model";
import { oneHop } from "./graph-data";
import type { openWikiGraph } from "./graph-renderer";

type GraphWindow = NonNullable<Document["defaultView"]> & {
  sapientiaOpenWikiGraph?: typeof openWikiGraph;
};

export function createWikiGraph(
  container: HTMLElement,
  select: (key: string) => void,
  unavailable: () => void,
) {
  const doc = container.ownerDocument!;
  const win = doc.defaultView as GraphWindow;
  let graph: ReturnType<typeof openWikiGraph> | undefined;
  let input:
    | { pages: ReadonlyMap<string, WikiPage>; key: string; local: boolean }
    | undefined;
  let failed = false;

  function render() {
    if (!input || doc.hidden) return;
    if (failed) {
      unavailable();
      return;
    }
    try {
      if (!graph) {
        const probe = doc.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "canvas",
        ) as HTMLCanvasElement;
        const gl = probe.getContext("webgl2") as WebGL2RenderingContext | null;
        if (!gl) throw new Error("WebGL2 unavailable");
        gl.getExtension("WEBGL_lose_context")?.loseContext();
        if (!win.sapientiaOpenWikiGraph) {
          Services.scriptloader.loadSubScript(
            `chrome://${config.addonRef}/content/scripts/wiki-graph.js`,
            win,
          );
        }
        graph = win.sapientiaOpenWikiGraph!(container, select);
      }
      const { pages, key, local } = input;
      graph.show(local ? oneHop(pages, key) : pages, key, local ? key : "");
    } catch {
      failed = true;
      graph?.hide();
      container.replaceChildren();
      unavailable();
    }
  }

  function visibilityChanged() {
    if (doc.hidden) graph?.hide();
    else render();
  }
  doc.addEventListener("visibilitychange", visibilityChanged);

  return {
    show(pages: ReadonlyMap<string, WikiPage>, key: string, local: boolean) {
      input = { pages, key, local };
      render();
    },
    hide() {
      input = undefined;
      graph?.hide();
    },
    dispose() {
      input = undefined;
      doc.removeEventListener("visibilitychange", visibilityChanged);
      graph?.hide();
      graph = undefined;
    },
  };
}
