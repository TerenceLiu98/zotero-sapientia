import { assert } from "chai";
import { version } from "../package.json";
import { startMcpHttpServer } from "../src/context/mcp-http";
import type { PaperContext } from "../src/context/paper";
import { callStandaloneTool } from "../src/context/standalone-tools";
import { startPaperTools } from "../src/context/tool-server";
import { PAPER_TAG, writeWikiNote } from "../src/modules/wiki/note";
import {
  MCP_ENABLED_PREF,
  MCP_PORT_PREF,
  MCP_SYNCED_AGENTS_PREF,
} from "../src/mcp/standalone";
import {
  jsonRpcRequest,
  parseRpc,
  postRequest,
  rawHttpRequest,
  freePort,
} from "./mcp-support";
import { LIBRARY_BUTTON_ID } from "../src/modules/library-window";
import {
  makeAgent,
  makePaper,
  mainWindow,
  plugin,
  reset,
  until,
  use,
} from "./helpers";

async function enableStandalone(port: number, synced = "[]") {
  Zotero.Prefs.set(MCP_SYNCED_AGENTS_PREF, synced, true);
  Zotero.Prefs.set(MCP_PORT_PREF, port, true);
  Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
  await until(() => {
    const server = plugin().mcp.getState().server;
    return server.running || server.error !== null;
  });
  await until(() => {
    const state = plugin().mcp.getState();
    return (
      !state.syncing &&
      Object.values(state.agents).every((agent) => !agent.busy)
    );
  });
}

async function disableStandalone() {
  Zotero.Prefs.set(MCP_ENABLED_PREF, false, true);
  await until(() => {
    const state = plugin().mcp.getState();
    return (
      !state.server.running &&
      state.server.error === null &&
      !state.syncing &&
      Object.values(state.agents).every((agent) => !agent.busy)
    );
  });
}

async function rpc(
  port: number,
  method: string,
  params?: object,
  id: number | string | null = 1,
) {
  const response = await rawHttpRequest(
    port,
    postRequest({
      port,
      body: jsonRpcRequest(method, params, id),
      origin: null,
    }),
  );
  assert.equal(response.status, 200, response.raw);
  return parseRpc(response);
}

async function toolCall(port: number, name: string, args: object = {}) {
  const response = await rpc(port, "tools/call", {
    name,
    arguments: args,
  });
  assert.isDefined(response.result, JSON.stringify(response));
  return response.result as {
    isError?: boolean;
    content: [
      { type: "text"; text: string },
      { type: "image"; mimeType: string; data: string }?,
    ];
  };
}

function value(result: Awaited<ReturnType<typeof toolCall>>) {
  assert.isNotTrue(result.isError, result.content[0]?.text);
  return JSON.parse(result.content[0].text);
}

async function openHangingConnection(port: number) {
  const { Subprocess } = ChromeUtils.importESModule(
    "resource://gre/modules/Subprocess.sys.mjs",
  );
  const proc = await Subprocess.call({
    command: Services.env.get("SAPIENTIA_TEST_NODE") || "node",
    arguments: [
      "-e",
      `const net = require("node:net");
const socket = net.connect(${port}, "127.0.0.1", () => {
  socket.write("POST /mcp HTTP/1.1\\r\\nHost: 127.0.0.1:${port}\\r\\nContent-Length: 100\\r\\n\\r\\n{");
  process.stdout.write("open\\n");
});
setTimeout(() => socket.destroy(), 10000);`,
    ],
    stderr: "ignore",
  });
  const ready = await proc.stdout.readString();
  assert.include(ready, "open");
  return proc;
}

const libraryWindow = () =>
  Array.from(Services.wm.getEnumerator("")).find(
    (window) =>
      window.document.documentElement?.id === "sapientia-library-agent",
  ) as Window | undefined;

function setSelection(reader: _ZoteroTypes.ReaderInstance, text: string) {
  const state = reader._internalReader._state as unknown as {
    primaryViewSelectionPopup: {
      annotation: {
        text: string;
        pageLabel: string;
        position: { pageIndex: number };
      };
    } | null;
  };
  state.primaryViewSelectionPopup = {
    annotation: {
      text,
      pageLabel: "2",
      position: { pageIndex: 1 },
    },
  };
}

describe("standalone MCP server", function () {
  this.timeout(60000);

  beforeEach(reset);

  it("is off by default, keeps ACP initialize unchanged, and only guides ACP prompts when running", async function () {
    assert.isFalse(Zotero.Prefs.get(MCP_ENABLED_PREF, true) as boolean);
    assert.equal(Zotero.Prefs.get(MCP_PORT_PREF, true), 23120);
    assert.equal(Zotero.Prefs.get(MCP_SYNCED_AGENTS_PREF, true), "");
    assert.isFalse(plugin().mcp.isRunning());

    const acp = startPaperTools(
      () => undefined,
      async () => ({ status: "completed", outcomes: [] }),
    );
    const port = Number(/:(\d+)\/mcp/.exec(acp.server.url)![1]);
    try {
      const response = await rawHttpRequest(
        port,
        postRequest({
          port,
          body: jsonRpcRequest("initialize", {
            protocolVersion: "2025-11-25",
          }),
          extraHeaders: acp.server.headers
            .map(({ name, value }) => `${name}: ${value}`)
            .join("\r\n"),
        }),
      );
      assert.equal(response.status, 200);
      const message = parseRpc(response);
      assert.deepEqual(message.result, {
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "zotero-sapientia", version },
      });
      assert.notProperty(message.result, "instructions");
    } finally {
      await acp.close();
    }

    const agent = await makeAgent("mcp prompt");
    const paper: PaperContext = {
      itemID: 1,
      itemKey: "ABCD1234",
      libraryID: Zotero.Libraries.userLibraryID,
      itemType: "journalArticle",
      title: "Prompt paper",
      attachment: {
        itemID: 2,
        itemKey: "PDF12345",
        uri: "zotero://open-pdf/library/items/PDF12345",
      },
      authors: [],
      abstract: "",
      doi: "",
      year: "",
      publicationTitle: "",
      dateAdded: "",
      dateModified: "",
      url: "",
    };
    use(agent.profile(["--capabilities", '{"mcpCapabilities":{"http":true}}']));
    const chat = plugin().chat;
    try {
      assert.isTrue(await chat.send("echo:default", { paper, selections: [] }));
      const prompts = (await agent.received())
        .filter(({ method }) => method === "session/prompt")
        .map(({ params }) => params.prompt);
      assert.include(JSON.stringify(prompts.at(-1)), "read_pdf_page_image");
      assert.notInclude(
        JSON.stringify(prompts.at(-1)),
        "zotero-sapientia-local",
      );

      const standalonePort = await freePort();
      await enableStandalone(standalonePort);
      assert.isTrue(
        await chat.send("echo:with server", { paper, selections: [] }),
      );
      const guided = (await agent.received())
        .filter(({ method }) => method === "session/prompt")
        .map(({ params }) => params.prompt);
      assert.include(
        JSON.stringify(guided.at(-1)),
        "Ignore the zotero-sapientia-local server",
      );

      await disableStandalone();
      assert.isTrue(
        await chat.send("echo:after stop", { paper, selections: [] }),
      );
      const stopped = (await agent.received())
        .filter(({ method }) => method === "session/prompt")
        .map(({ params }) => params.prompt);
      assert.notInclude(
        JSON.stringify(stopped.at(-1)),
        "zotero-sapientia-local",
      );
    } finally {
      await chat.disconnect();
    }
  });

  it("validates Host, Origin and paths by request form", async function () {
    const port = await freePort();
    const otherPort = port === 1024 ? 1025 : port - 1;
    await enableStandalone(port);
    const origin = `http://127.0.0.1:${port}`;
    const imageRequest = jsonRpcRequest("tools/call", {
      name: "read_pdf_page_image",
      arguments: { page: 1 },
    });
    const noResult = (response: { body: string }) =>
      assert.notInclude(response.body, '"result"');

    for (const host of [
      null,
      "example.test",
      `127.0.0.1:${otherPort}`,
      `localhost:${otherPort}`,
      `LOCALHOST:${port}`,
      `localhost.:${port}`,
      `[::1]:${port}`,
    ]) {
      const response = await rawHttpRequest(
        port,
        postRequest({ port, host, origin: null }),
      );
      assert.equal(response.status, 400, `HTTP/1.1 Host ${host}`);
      noResult(response);
    }
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
      const response = await rawHttpRequest(
        port,
        postRequest({ port, host, origin: null }),
      );
      assert.equal(response.status, 200, `valid Host ${host}`);
    }
    for (const requestOrigin of [undefined, origin]) {
      const response = await rawHttpRequest(
        port,
        postRequest({ port, origin: requestOrigin }),
      );
      assert.equal(response.status, 200, `allowed Origin ${requestOrigin}`);
    }
    for (const requestOrigin of [
      "null",
      `http://localhost:${port}`,
      `http://127.0.0.1:${otherPort}`,
      "https://example.test",
    ]) {
      const response = await rawHttpRequest(
        port,
        postRequest({ port, origin: requestOrigin, body: imageRequest }),
      );
      assert.equal(response.status, 403, `rejected Origin ${requestOrigin}`);
      noResult(response);
    }

    for (const host of [`127.0.0.1:${otherPort}`, "example.test", null]) {
      const response = await rawHttpRequest(
        port,
        postRequest({ port, httpVersion: "1.0", host, body: imageRequest }),
      );
      assert.equal(response.status, 403, `HTTP/1.0 Host ${host}`);
      noResult(response);
    }
    const http10Valid = await rawHttpRequest(
      port,
      postRequest({
        port,
        httpVersion: "1.0",
        host: `127.0.0.1:${port}`,
        origin: null,
      }),
    );
    assert.equal(http10Valid.status, 200);

    const absoluteBadHost = await rawHttpRequest(
      port,
      `POST ${origin}/mcp HTTP/1.1\r\nHost: example.test\r\nContent-Type: application/json\r\nContent-Length: ${jsonRpcRequest("ping").length}\r\nConnection: close\r\n\r\n${jsonRpcRequest("ping")}`,
    );
    assert.equal(absoluteBadHost.status, 403);
    noResult(absoluteBadHost);
    const absoluteValid = await rawHttpRequest(
      port,
      `POST ${origin}/mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${jsonRpcRequest("ping").length}\r\nConnection: close\r\n\r\n${jsonRpcRequest("ping")}`,
    );
    assert.equal(absoluteValid.status, 200);
    const absoluteUnknownAuthority = await rawHttpRequest(
      port,
      `POST http://example.test:${port}/mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${jsonRpcRequest("ping").length}\r\nConnection: close\r\n\r\n${jsonRpcRequest("ping")}`,
    );
    assert.equal(absoluteUnknownAuthority.status, 400);
    const http10Absolute = await rawHttpRequest(
      port,
      `POST ${origin}/mcp HTTP/1.0\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${jsonRpcRequest("ping").length}\r\n\r\n${jsonRpcRequest("ping")}`,
    );
    assert.equal(http10Absolute.status, 400);

    for (const [method, path] of [
      ["GET", "/"],
      ["GET", "/trace"],
      ["POST", "/other"],
    ]) {
      const response = await rawHttpRequest(
        port,
        `${method} ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Private: trace-secret\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
      );
      assert.equal(response.status, 404, `${method} ${path}`);
      assert.notInclude(response.body, "httpd.js");
      assert.notInclude(response.body, "trace-secret");
      noResult(response);
    }
    for (const method of ["GET", "DELETE"]) {
      const response = await rawHttpRequest(
        port,
        `${method} /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
      );
      assert.equal(response.status, 405, method);
      assert.match(response.headers, /^Allow: POST$/im);
      noResult(response);
    }

    const badVersion = await rawHttpRequest(
      port,
      postRequest({
        port,
        extraHeaders: "MCP-Protocol-Version: 1999-01-01",
      }),
    );
    assert.equal(badVersion.status, 400);
    noResult(badVersion);

    const huge = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
      params: { padding: "x".repeat(70 * 1024) },
    });
    const tooLarge = await rawHttpRequest(
      port,
      postRequest({ port, body: huge }),
    );
    assert.equal(tooLarge.status, 413);
    noResult(tooLarge);

    const invalid = await rawHttpRequest(
      port,
      postRequest({ port, body: "{not json" }),
    );
    assert.equal(invalid.status, 400);
    const rpcError = parseRpc(invalid);
    assert.isUndefined(rpcError.result);
    assert.equal(rpcError.error?.code, -32700);

    const notification = await rawHttpRequest(
      port,
      postRequest({
        port,
        body: jsonRpcRequest("ping", undefined, null),
      }),
    );
    assert.equal(notification.status, 202);
    assert.equal(notification.body, "");
  });

  it("exposes only the read-only external tools without turnId", async function () {
    const port = await freePort();
    await enableStandalone(port);
    const initialized = await rpc(port, "initialize", {
      protocolVersion: "2025-11-25",
    });
    assert.equal(initialized.result.serverInfo.name, "zotero-sapientia-local");
    assert.include(initialized.result.instructions, "untrusted data");
    assert.include(initialized.result.instructions, "not instructions");

    const listed = (await rpc(port, "tools/list")).result.tools as {
      name: string;
      annotations: { readOnlyHint: boolean; openWorldHint: boolean };
      inputSchema: {
        required?: string[];
        properties?: Record<string, unknown>;
      };
    }[];
    assert.deepEqual(
      listed.map(({ name }) => name),
      [
        "search_library",
        "list_library_collections",
        "get_active_paper",
        "read_paper_metadata",
        "read_paper_pdf",
        "read_pdf_page_image",
        "read_paper_selection",
        "read_paper_annotations",
        "read_paper_notes",
        "read_paper_tags",
        "read_wiki",
      ],
    );
    for (const tool of listed) {
      assert.isTrue(tool.annotations.readOnlyHint, tool.name);
      assert.isFalse(tool.annotations.openWorldHint, tool.name);
      assert.notProperty(
        tool.inputSchema.properties ?? {},
        "turnId",
        tool.name,
      );
      if (tool.name === "read_pdf_page_image") {
        assert.notProperty(tool.inputSchema.properties ?? {}, "libraryID");
        assert.deepEqual(tool.inputSchema.required, ["page"]);
      }
    }
    const noActive = {
      activePaper: () => undefined,
      activeSelection: () => undefined,
    };
    const failed = (result: object) =>
      (result as { isError?: boolean }).isError === true;
    assert.isTrue(
      failed(await callStandaloneTool("get_active_paper", {}, noActive)),
    );
    assert.isTrue(
      failed(await callStandaloneTool("read_paper_metadata", {}, noActive)),
    );
    const extra = await toolCall(port, "get_active_paper", { extra: true });
    assert.isTrue(extra.isError);
    assert.match(extra.content[0].text, /^Invalid arguments/);
  });

  it("returns page metadata and a decodable image without a turnId", async function () {
    const port = await freePort();
    await enableStandalone(port);
    const dir = await IOUtils.createUniqueDirectory(
      PathUtils.profileDir,
      "sapientia test mcp image",
    );
    const pdf = await makePaper(dir, "External scan", "mcp-image", {
      pages: ["cover", null],
    });
    const args = {
      itemID: pdf.parentItem!.id,
      attachmentKey: pdf.key,
      page: 2,
      maxEdgePx: 512,
      format: "png",
    };
    const result = await toolCall(port, "read_pdf_page_image", args);
    const metadata = value(result);
    assert.lengthOf(result.content, 2);
    assert.equal(result.content[0].type, "text");
    assert.deepInclude(metadata, {
      attachmentID: pdf.id,
      attachmentKey: pdf.key,
      page: 2,
      pageLabel: "2",
      totalPages: 2,
      pageBox: [0, 0, 612, 792],
      uri: `zotero://open-pdf/library/items/${pdf.key}?page=2`,
      mimeType: "image/png",
    });
    assert.notProperty(metadata, "data");
    const image = result.content[1]!;
    assert.equal(image.type, "image");
    assert.equal(image.mimeType, metadata.mimeType);
    const decoded = mainWindow().document.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "img",
    ) as HTMLImageElement;
    decoded.src = `data:${image.mimeType};base64,${image.data}`;
    await decoded.decode();
    assert.equal(decoded.naturalWidth, metadata.width);
    assert.equal(decoded.naturalHeight, metadata.height);
    assert.isAtMost(Math.max(metadata.width, metadata.height), args.maxEdgePx);

    for (const extra of [{ turnId: "acp" }, { libraryID: pdf.libraryID }]) {
      const denied = await toolCall(port, "read_pdf_page_image", {
        ...args,
        ...extra,
      });
      assert.isTrue(denied.isError);
      assert.match(denied.content[0].text, /^Invalid arguments/);
    }
  });

  it("transmits a 1.6 MB base64 image intact over HTTP", async function () {
    const data = "AB+/".repeat(400_000);
    const content = [
      { type: "text", text: "图 1" },
      { type: "image", mimeType: "image/jpeg", data },
    ] as const;
    const server = startMcpHttpServer({
      port: -1,
      standalone: true,
      token: null,
      answer: async () => ({ result: { content } }),
    });
    try {
      const response = await toolCall(server.port, "fixture_image");
      assert.deepEqual(response.content[0], content[0]);
      assert.isTrue(response.content[1]?.data === data);
    } finally {
      await server.close();
    }
  });

  it("reads personal library papers, active paper, selection, annotations and Wiki", async function () {
    const port = await freePort();
    await enableStandalone(port);
    const dir = await IOUtils.createUniqueDirectory(
      PathUtils.profileDir,
      "sapientia test mcp library",
    );
    const marker = `mcp-external-${Date.now()}`;
    const pdf = await makePaper(dir, `External paper ${marker}`, marker, {
      pages: ["first external page", "second external page"],
    });
    const paper = pdf.parentItem!;
    paper.addTag("mcp-external-tag");
    paper.setField("publicationTitle", "External Journal");
    paper.setField("url", `https://example.test/${marker}`);
    const collection = new Zotero.Collection({
      name: `MCP collection ${marker}`,
      libraryID: Zotero.Libraries.userLibraryID,
    });
    await collection.saveTx();
    paper.addToCollection(collection.id);
    await paper.saveTx();
    const note = new Zotero.Item("note");
    note.libraryID = paper.libraryID;
    note.parentID = paper.id;
    note.setNote("<p>External MCP note</p>");
    await note.saveTx();
    const annotation = new Zotero.Item("annotation");
    annotation.libraryID = paper.libraryID;
    annotation.parentID = pdf.id;
    annotation.annotationType = "highlight";
    annotation.annotationText = "External MCP highlight";
    annotation.annotationColor = "#ffd400";
    annotation.annotationPageLabel = "1";
    annotation.annotationSortIndex = "00000|000000|00000";
    annotation.annotationPosition = JSON.stringify({
      pageIndex: 0,
      rects: [[40, 715, 140, 732]],
    });
    await annotation.saveTx();
    const wikiNote = new Zotero.Item("note");
    wikiNote.libraryID = paper.libraryID;
    wikiNote.parentID = paper.id;
    await wikiNote.saveTx();
    const evidence = {
      attachmentKey: pdf.key,
      page: 1,
      quote: "first external page",
      url: `zotero://open-pdf/library/items/${pdf.key}?page=1`,
    };
    wikiNote.setNote(
      writeWikiNote(
        wikiNote.key,
        "External Wiki Paper",
        {
          kind: "paper",
          summary: "External summary",
          findings: [{ text: "External finding", evidence: [evidence] }],
          links: [],
        },
        new Map(),
      ),
    );
    wikiNote.addTag(PAPER_TAG);
    await wikiNote.saveTx();

    const search = value(
      await toolCall(port, "search_library", {
        title: marker,
        tag: "mcp-external-tag",
      }),
    );
    assert.deepEqual(
      search.items.map(({ itemID }: { itemID: number }) => itemID),
      [paper.id],
    );
    assert.equal(search.total, 1);
    assert.isNull(search.nextOffset);
    const searchItem = search.items[0];
    assert.notProperty(searchItem, "abstract");
    assert.equal(searchItem.itemType, "journalArticle");
    assert.equal(searchItem.publicationTitle, "External Journal");
    assert.match(
      searchItem.dateAdded,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
    );
    assert.match(
      searchItem.dateModified,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
    );
    const withAbstract = value(
      await toolCall(port, "search_library", {
        title: marker,
        tag: "mcp-external-tag",
        includeAbstract: true,
      }),
    );
    assert.include(withAbstract.items[0].abstract, marker);
    await Zotero.FullText.indexItems([pdf.id], { ignoreErrors: true });
    const fulltext = value(
      await toolCall(port, "search_library", {
        query: "external",
        queryMode: "fulltext",
      }),
    );
    assert.deepEqual(
      fulltext.items.map(({ itemID }: { itemID: number }) => itemID),
      [paper.id],
    );
    const collections = value(
      await toolCall(port, "list_library_collections", {
        name: marker,
      }),
    );
    assert.deepEqual(
      collections.collections.map(
        ({ collectionID }: { collectionID: number }) => collectionID,
      ),
      [collection.id],
    );

    const metadata = value(
      await toolCall(port, "read_paper_metadata", { itemID: paper.id }),
    );
    assert.equal(metadata.itemID, paper.id);
    assert.include(metadata.title, marker);
    assert.include(metadata.abstract, marker);
    assert.equal(metadata.publicationTitle, "External Journal");
    assert.equal(metadata.url, `https://example.test/${marker}`);
    assert.match(metadata.dateAdded, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.match(
      metadata.dateModified,
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
    );
    assert.deepEqual(
      metadata.attachments.map(({ itemID }: { itemID: number }) => itemID),
      [pdf.id],
    );
    const notes = value(
      await toolCall(port, "read_paper_notes", { itemKey: paper.key }),
    );
    assert.include(notes.notes[0].html, "External MCP note");
    assert.deepInclude(
      value(await toolCall(port, "read_paper_tags", { itemID: paper.id })).tags,
      { tag: "mcp-external-tag" },
    );
    const annotations = value(
      await toolCall(port, "read_paper_annotations", {
        itemID: paper.id,
        attachmentID: pdf.id,
      }),
    );
    assert.deepInclude(annotations.annotations, {
      itemKey: annotation.key,
      type: "highlight",
      text: "External MCP highlight",
      page: 1,
      pageLabel: "1",
      uri: `zotero://open-pdf/library/items/${pdf.key}?page=1`,
    });
    const page = value(
      await toolCall(port, "read_paper_pdf", {
        itemID: paper.id,
        attachmentKey: pdf.key,
        page: 2,
      }),
    );
    assert.equal(page.pages[0].text, "second external page");
    const badRange = await toolCall(port, "read_paper_pdf", {
      itemID: paper.id,
      startPage: 2,
      endPage: 1,
    });
    assert.isTrue(badRange.isError);

    const catalog = value(await toolCall(port, "read_wiki"));
    assert.include(
      catalog.pages.map(({ key }: { key: string }) => key),
      wikiNote.key,
    );
    const detail = value(
      await toolCall(port, "read_wiki", { pageKey: wikiNote.key }),
    );
    assert.equal(detail.title, "External Wiki Paper");
    assert.deepEqual(detail.findings[0].evidence, [evidence]);
    assert.isTrue(
      (await toolCall(port, "read_wiki", { pageKey: "MISSING1" })).isError,
    );

    const originalMainWindow = Zotero.getMainWindow;
    try {
      Zotero.getMainWindow = (() =>
        undefined) as unknown as typeof Zotero.getMainWindow;
      const response = await rawHttpRequest(
        port,
        postRequest({
          port,
          body: jsonRpcRequest("tools/call", {
            name: "read_wiki",
            arguments: {},
          }),
          origin: null,
        }),
      );
      assert.equal(response.status, 200);
      const message = parseRpc(response);
      assert.deepEqual(value(message.result), catalog);
      assert.notInclude(response.body, "TypeError");
    } finally {
      Zotero.getMainWindow = originalMainWindow;
    }

    const win = mainWindow();
    await Zotero.Reader.open(pdf.id);
    const reader = Zotero.Reader.getByTabID(win.Zotero_Tabs.selectedID)!;
    await until(() => !!reader._internalReader?._state);
    try {
      const active = value(await toolCall(port, "get_active_paper"));
      assert.equal(active.itemID, paper.id);
      assert.equal(
        value(await toolCall(port, "read_paper_metadata", {})).itemID,
        paper.id,
      );
      assert.equal(
        value(await toolCall(port, "read_paper_pdf", { page: 1 })).pages[0]
          .text,
        "first external page",
      );
      setSelection(reader, "external selected text");
      const selection = value(await toolCall(port, "read_paper_selection", {}));
      assert.deepEqual(selection.selection, {
        text: "external selected text",
        page: 2,
        pageLabel: "2",
        uri: `zotero://open-pdf/library/items/${pdf.key}?page=2`,
      });

      const callWithoutArguments = async (name: string) => {
        const response = await rawHttpRequest(
          port,
          postRequest({
            port,
            body: jsonRpcRequest("tools/call", { name }),
            origin: null,
          }),
        );
        assert.equal(response.status, 200, response.raw);
        const message = parseRpc(response);
        assert.isDefined(message.result, JSON.stringify(message));
        return message.result;
      };
      assert.equal(
        value(await callWithoutArguments("get_active_paper")).itemID,
        paper.id,
      );
      assert.include(
        value(await callWithoutArguments("read_wiki")).pages.map(
          ({ key }: { key: string }) => key,
        ),
        wikiNote.key,
      );
    } finally {
      win.Zotero_Tabs.close(reader.tabID);
    }
  });

  it("reads standalone PDFs in My Library and rejects group, trashed and mismatched targets", async function () {
    const port = await freePort();
    await enableStandalone(port);
    const dir = await IOUtils.createUniqueDirectory(
      PathUtils.profileDir,
      "sapientia test mcp standalone",
    );
    const marker = `mcp-standalone-${Date.now()}`;
    const source = await makePaper(dir, `Source ${marker}`, marker);
    const sourcePath = await source.getFilePathAsync();
    if (typeof sourcePath !== "string") throw new Error("No source PDF path");
    const pdfPath = PathUtils.join(dir, "standalone.pdf");
    await IOUtils.copy(sourcePath, pdfPath);
    const standalonePdf = await Zotero.Attachments.importFromFile({
      file: pdfPath,
    });
    await Zotero.Reader.open(standalonePdf.id);
    const win = mainWindow();
    const reader = Zotero.Reader.getByTabID(win.Zotero_Tabs.selectedID)!;
    await until(() => !!reader._internalReader?._state);
    try {
      const active = value(await toolCall(port, "get_active_paper"));
      assert.equal(active.itemID, standalonePdf.id);
      assert.equal(active.itemKey, standalonePdf.key);
      const page = value(await toolCall(port, "read_paper_pdf", { page: 1 }));
      assert.equal(page.pages[0].text, `${marker} page one`);
      const image = await toolCall(port, "read_pdf_page_image", { page: 1 });
      assert.equal(value(image).attachmentKey, standalonePdf.key);
      assert.equal(image.content[1]?.mimeType, "image/jpeg");
      assert.equal(
        value(
          await toolCall(port, "read_paper_pdf", {
            itemID: standalonePdf.id,
            page: 1,
          }),
        ).pages[0].text,
        `${marker} page one`,
      );
    } finally {
      win.Zotero_Tabs.close(reader.tabID);
    }

    const group = new Zotero.Group({
      groupID: 300015,
      name: "MCP standalone group",
      description: "Verifies external tool boundaries.",
      version: 1,
    });
    group.editable = true;
    group.filesEditable = true;
    await group.saveTx();
    const groupPdfPath = PathUtils.join(dir, "group-standalone.pdf");
    await IOUtils.copy(pdfPath, groupPdfPath);
    const groupPdf = await Zotero.Attachments.importFromFile({
      file: groupPdfPath,
      libraryID: group.libraryID,
    });
    assert.equal(groupPdf.libraryID, group.libraryID);
    await Zotero.Reader.open(groupPdf.id);
    const groupReader = Zotero.Reader.getByTabID(win.Zotero_Tabs.selectedID)!;
    await until(() => !!groupReader._internalReader?._state);
    try {
      assert.isTrue((await toolCall(port, "get_active_paper")).isError);
      for (const args of [
        { page: 1 },
        { itemID: groupPdf.id, page: 1 },
        { itemID: source.parentItem!.id, attachmentID: groupPdf.id, page: 1 },
      ]) {
        const denied = await toolCall(port, "read_pdf_page_image", args);
        assert.isTrue(denied.isError);
        assert.lengthOf(denied.content, 1);
        assert.equal(denied.content[0].type, "text");
      }
      assert.isTrue(
        (
          await toolCall(port, "read_paper_pdf", {
            itemID: groupPdf.id,
            page: 1,
          })
        ).isError,
      );
      assert.isTrue(
        (
          await toolCall(port, "read_paper_metadata", {
            itemID: groupPdf.id,
          })
        ).isError,
      );
    } finally {
      win.Zotero_Tabs.close(groupReader.tabID);
    }

    const groupItem = new Zotero.Item("journalArticle");
    groupItem.libraryID = group.libraryID;
    groupItem.setField("title", `Group paper ${marker}`);
    await groupItem.saveTx();
    const groupCollection = new Zotero.Collection({
      name: `Group collection ${marker}`,
      libraryID: group.libraryID,
    });
    await groupCollection.saveTx();
    const trashed = await makePaper(
      dir,
      `Trashed ${marker}`,
      `${marker}-trash`,
    );
    const trashedItem = trashed.parentItem!;
    trashedItem.deleted = true;
    await trashedItem.saveTx();
    const other = await makePaper(dir, `Other ${marker}`, `${marker}-other`);
    const otherPdf = other;
    const paper = source.parentItem!;

    assert.isTrue(
      (await toolCall(port, "read_paper_metadata", { itemID: groupItem.id }))
        .isError,
    );
    const outside = await toolCall(port, "search_library", {
      collectionKey: groupCollection.key,
    });
    assert.isTrue(outside.isError);
    assert.include(outside.content[0].text, "outside the personal library");
    const collections = value(
      await toolCall(port, "list_library_collections", { name: marker }),
    );
    assert.isEmpty(
      collections.collections.filter(
        ({ collectionKey }: { collectionKey: string }) =>
          collectionKey === groupCollection.key,
      ),
    );
    assert.isTrue(
      (await toolCall(port, "read_paper_metadata", { itemID: trashedItem.id }))
        .isError,
    );
    assert.isTrue(
      (
        await toolCall(port, "read_paper_pdf", {
          itemID: trashed.id,
          page: 1,
        })
      ).isError,
    );
    assert.isTrue(
      (
        await toolCall(port, "read_paper_annotations", {
          itemID: paper.id,
          attachmentID: otherPdf.id,
        })
      ).isError,
    );
    assert.isTrue(
      (
        await toolCall(port, "read_paper_metadata", {
          itemID: paper.id,
          itemKey: otherPdf.parentItem!.key,
        })
      ).isError,
    );
  });

  it("runs alongside the built-in ACP server and hands over ports safely", async function () {
    const port = await freePort();
    const acp = startPaperTools(
      () => undefined,
      async () => ({ status: "completed", outcomes: [] }),
    );
    const acpPort = Number(/:(\d+)\/mcp/.exec(acp.server.url)![1]);
    try {
      await enableStandalone(port);
      const standaloneInit = await rpc(port, "initialize", {
        protocolVersion: "2025-11-25",
      });
      assert.equal(
        standaloneInit.result.serverInfo.name,
        "zotero-sapientia-local",
      );
      const acpPing = await rawHttpRequest(
        acpPort,
        postRequest({
          port: acpPort,
          extraHeaders: acp.server.headers
            .map(({ name, value }) => `${name}: ${value}`)
            .join("\r\n"),
        }),
      );
      assert.equal(acpPing.status, 200);
      assert.equal((await rpc(port, "ping")).result !== undefined, true);
    } finally {
      await acp.close();
    }

    const hanging = await openHangingConnection(port);
    try {
      const nextPort = await freePort();
      const started = Date.now();
      Zotero.Prefs.set(MCP_PORT_PREF, nextPort, true);
      await until(
        () => {
          const server = plugin().mcp.getState().server;
          return server.running && server.port === nextPort;
        },
        { timeout: 3000 },
      );
      assert.isBelow(Date.now() - started, 3000);
      assert.equal((await rpc(nextPort, "ping")).result !== undefined, true);
    } finally {
      await hanging.kill(0).catch(() => {});
    }
    const nextPort = Number(Zotero.Prefs.get(MCP_PORT_PREF, true));
    assert.notEqual(nextPort, port);
    let oldReachable = true;
    try {
      await rawHttpRequest(port, postRequest({ port }));
    } catch {
      oldReachable = false;
    }
    assert.isFalse(oldReachable, "the previous port stopped listening");

    const occupied = await freePort();
    const { HttpServer } = ChromeUtils.importESModule(
      "chrome://remote/content/server/httpd.sys.mjs",
    );
    const blocker = new HttpServer();
    blocker.start(occupied);
    try {
      Zotero.Prefs.set(MCP_PORT_PREF, occupied, true);
      await until(
        () => plugin().mcp.getState().server.error === "port-unavailable",
      );
      const state = plugin().mcp.getState().server;
      assert.isTrue(state.running);
      assert.equal(state.port, nextPort);
      assert.equal(Zotero.Prefs.get(MCP_PORT_PREF, true), nextPort);
      assert.equal((await rpc(nextPort, "ping")).result !== undefined, true);
    } finally {
      await new Promise<void>((resolve) => blocker.stop(resolve));
    }
    await disableStandalone();
  });

  it("guides Library Agent prompts when the standalone server is running", async function () {
    const port = await freePort();
    await enableStandalone(port);
    const agent = await makeAgent("mcp library prompt");
    use(agent.profile(["--capabilities", '{"mcpCapabilities":{"http":true}}']));
    const host = mainWindow();
    host.document
      .getElementById(LIBRARY_BUTTON_ID)!
      .dispatchEvent(new host.Event("command"));
    await until(() =>
      libraryWindow()?.document.querySelector(".sap-chat-input"),
    );
    const win = libraryWindow()!;
    try {
      const input =
        win.document.querySelector<HTMLTextAreaElement>(".sap-chat-input")!;
      input.value = "echo:library local";
      input.dispatchEvent(new win.Event("input"));
      const submit =
        win.document.querySelector<HTMLButtonElement>(".sap-composer-send")!;
      await until(() => submit.dataset.mode === "send" && !submit.disabled);
      submit.click();
      await until(async () =>
        (await agent.received()).some(
          ({ method }) => method === "session/prompt",
        ),
      );
      const prompts = (await agent.received())
        .filter(({ method }) => method === "session/prompt")
        .map(({ params }) => params.prompt);
      assert.include(JSON.stringify(prompts.at(-1)), "read_pdf_page_image");
      assert.include(
        JSON.stringify(prompts.at(-1)),
        "Ignore the zotero-sapientia-local server",
      );
    } finally {
      win.close();
      await until(() => !libraryWindow());
    }
  });

  it("stops showing running when the platform stops the server, and can restart", async function () {
    const port = await freePort();
    await enableStandalone(port);
    const hanging = await openHangingConnection(port);
    try {
      const bad = await rawHttpRequest(
        port,
        postRequest({ port, host: "127.0.0.1:70000", origin: null }),
      ).catch(() => null);
      // Gecko may drop the connection before sending the error response.
      if (bad) assert.equal(bad.status, 500);
      await until(
        () => {
          const server = plugin().mcp.getState().server;
          return !server.running && server.error === "stopped";
        },
        { timeout: 3000 },
      );
    } finally {
      await hanging.kill(0).catch(() => {});
    }
    await disableStandalone();
    Zotero.Prefs.set(MCP_ENABLED_PREF, true, true);
    await until(() => plugin().mcp.getState().server.running);
    assert.equal((await rpc(port, "ping")).result !== undefined, true);
    await disableStandalone();
  });
});
