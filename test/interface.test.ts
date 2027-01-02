import { assert } from "chai";
import { discoverAgentProfiles } from "../src/agents/discovery";
import {
  saveProfiles,
  setDefaultProfileId,
  getDefaultProfileId,
  loadProfiles,
} from "../src/agents/store";
import { ChatController } from "../src/chat/controller";
import { createContextView } from "../src/modules/sidebar/context";
import { CHAT_PANE_ID, CHAT_TOGGLE_ID } from "../src/modules/sidebar/section";
import { createChatView } from "../src/modules/sidebar/view";
import { getString } from "../src/utils/locale";
import {
  ADDON_ID,
  count,
  type FixtureAgent,
  isAlive,
  makeAgent,
  makePaper,
  mainWindow,
  plugin,
  PREFS_PANE_ID,
  reset,
  scratch,
  SECRET,
  until,
  use,
} from "./helpers";

function press(
  window: Window,
  target: Element,
  key: string,
  extra: KeyboardEventInit = {},
): void {
  target.dispatchEvent(
    new window.KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...extra,
    }),
  );
}

function typeInto(
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("the plugin in Zotero", function () {
  this.timeout(60000);

  const toggles = () =>
    mainWindow().document.querySelectorAll(`#${CHAT_TOGGLE_ID}`);
  const panes = () =>
    Zotero.PreferencePanes.pluginPanes.filter(
      (pane) => pane.pluginID === ADDON_ID,
    );

  beforeEach(reset);

  it("comes up and registers its interface exactly once", () => {
    assert.isTrue(plugin().data.initialized);
    plugin().hooks.onMainWindowLoad(mainWindow());
    assert.lengthOf(toggles(), 1);
    assert.lengthOf(panes(), 1);
    assert.equal(panes()[0].id, PREFS_PANE_ID);
  });

  it("releases its registrations and ends its agent when disabled, and takes them back when enabled", async function () {
    const agent = await makeAgent("disabled");
    use(agent.profile());
    const chat = plugin().chat;
    void chat.send("slow:200:50");
    await until(() => chat.getState().execution === "executing");
    const pid = (await agent.processes())[0].pid;

    const { AddonManager } = ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    );
    const addon = await AddonManager.getAddonByID(ADDON_ID);
    assert.isOk(addon, "the plugin is installed");
    await addon.disable();

    await until(() => Zotero.Sapientia === undefined);
    assert.isEmpty(toggles(), "the sidebar toggle is gone");
    assert.isEmpty(panes(), "the settings pane is gone");
    await until(async () => !(await isAlive(pid)), { timeout: 8000 });
    assert.isNull(
      mainWindow().document.getElementById(CHAT_PANE_ID),
      "the sidebar is gone from the window",
    );

    await addon.enable();

    await until(() => Boolean(Zotero.Sapientia?.data.initialized));
    assert.lengthOf(toggles(), 1);
    assert.lengthOf(panes(), 1);
    assert.isTrue(await plugin().chat.connect(), "the plugin works again");
  });
});

describe("the sidebar", function () {
  this.timeout(60000);

  let agent: FixtureAgent;
  let disposeView: (() => void) | undefined;

  beforeEach(async () => {
    await reset();
    agent = await makeAgent("sidebar");
  });

  afterEach(() => {
    disposeView?.();
    disposeView = undefined;
  });

  /** Builds the sidebar in the main window, as the item pane section does. */
  function mount() {
    const container = scratch();
    disposeView = () => container.remove();
    const chat = plugin().chat;
    const view = createChatView(mainWindow().document, chat);
    container.append(view.element);
    disposeView = () => {
      view.destroy();
      container.remove();
    };
    const root = view.element;
    return {
      chat,
      view,
      status: () => root.querySelector(".sap-chat-status")!.textContent!.trim(),
      sendStop: () =>
        root.querySelector<HTMLButtonElement>(".sap-composer-send")!,
      input: () => root.querySelector<HTMLTextAreaElement>("textarea")!,
      notice: () => root.querySelector<HTMLElement>(".sap-chat-notice")!,
      thinking: () => root.querySelector<HTMLDetailsElement>(".sap-thinking")!,
      answer: () =>
        root.querySelector(".sap-answer-text")?.textContent?.trim() ?? "",
      questions: () => [...root.querySelectorAll(".sap-msg-user")],
    };
  }

  for (const capable of [true, false]) {
    it(`attaches the current page and ${capable ? "sends the image" : "shows omission before and after sending"}`, async () => {
      use(
        agent.profile(
          capable
            ? [
                "--capabilities",
                '{"loadSession":true,"promptCapabilities":{"image":true}}',
              ]
            : [],
        ),
      );
      const pdf = await makePaper(
        agent.dir,
        "Page attachment",
        "sidebar-image",
      );
      const win = mainWindow();
      await Zotero.Reader.open(pdf.id);
      const reader = Zotero.Reader.getByTabID(win.Zotero_Tabs.selectedID)!;
      const ui = mount();
      ui.view.setVisible(true);
      const root = ui.view.element;
      try {
        await until(
          () =>
            reader._internalReader?._state?.primaryViewStats?.pagesCount === 2,
        );
        await reader.navigate({ pageIndex: 1 });
        await until(
          () => reader._internalReader._state.primaryViewStats.pageIndex === 1,
        );
        assert.isTrue(await ui.chat.connect());
        const button = root.querySelector<HTMLButtonElement>(
          ".sap-composer-image",
        );
        assert.exists(button);
        assert.isFalse(button!.disabled);
        typeInto(ui.input(), "echo:inspect page");
        button!.click();
        assert.isTrue(button!.disabled);
        assert.isTrue(ui.sendStop().disabled);
        const chip = () =>
          root.querySelector<HTMLImageElement>(".sap-context-image img");
        await until(() => chip()?.naturalHeight);
        const src = chip()!.src;
        assert.match(src, /^data:image\/jpeg;base64,\/9j/);
        assert.include(
          root.querySelector(".sap-context-image")!.textContent,
          "p. 2",
        );
        const warning = () =>
          root.querySelector<HTMLElement>(".sap-image-warning:not([hidden])");
        assert.equal(Boolean(warning()), !capable);
        if (!capable)
          assert.include(warning()!.textContent, "does not support images");
        ui.sendStop().click();
        await until(() => ui.answer() === "inspect page");
        assert.isNull(chip());
        assert.isNull(warning());
        const sent = root.querySelector<HTMLDetailsElement>(
          ".sap-msg-user details.sap-sent-selection",
        )!;
        assert.isFalse(sent.open);
        assert.equal(
          Boolean(sent.querySelector("summary .sap-image-omitted")),
          !capable,
        );
        sent.open = true;
        assert.equal(sent.querySelector("img")!.src, src);
        assert.include(sent.textContent, "Page attachment");
        const prompt = (await agent.received()).find(
          (e) => e.method === "session/prompt",
        )!.params.prompt;
        const images = prompt.filter(
          (block: { type: string }) => block.type === "image",
        );
        assert.lengthOf(images, capable ? 1 : 0);
        const uri = `zotero://open-pdf/library/items/${pdf.key}?page=2`;
        assert.include(JSON.stringify(prompt), uri);
        if (capable)
          assert.deepEqual(images[0], {
            type: "image",
            data: src.split(",")[1],
            mimeType: "image/jpeg",
            uri,
          });
        else assert.notInclude(JSON.stringify(prompt), src.split(",")[1]);
      } finally {
        win.Zotero_Tabs.close(reader.tabID);
        await ui.chat.disconnect();
      }
    });
  }

  it("deduplicates image chips and restores capacity when a chip is removed", async () => {
    const doc = mainWindow().document;
    const context = createContextView(doc);
    const view = createChatView(doc, plugin().chat, undefined, context);
    const library = createChatView(doc, new ChatController(undefined, true));
    try {
      assert.isNull(library.element.querySelector(".sap-composer-image"));
      const attach = (pageIndex: number) =>
        context.attach({
          kind: "image",
          attachmentKey: "PDF1",
          libraryID: 1,
          itemTitle: "Paper",
          itemKey: "PAPER1",
          pageIndex,
          uri: "zotero://open-pdf/library/items/PDF1?page=" + (pageIndex + 1),
          width: 1,
          height: 1,
          mimeType: "image/png",
          data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        });
      for (const page of [0, 0, 1, 2, 3, 4]) attach(page);
      const chips = () =>
        context.attachments.querySelectorAll<HTMLElement>(".sap-context-image");
      assert.lengthOf(chips(), 4);
      const pages = () =>
        context
          .snapshot()
          .selections.map((s) => "pageIndex" in s && s.pageIndex);
      assert.deepEqual(pages(), [0, 1, 2, 3]);
      assert.isTrue(
        view.element.querySelector<HTMLButtonElement>(".sap-composer-image")!
          .disabled,
      );
      context.attachments
        .querySelectorAll<HTMLButtonElement>(".sap-context-remove")[1]
        .click();
      attach(4);
      assert.deepEqual(pages(), [0, 2, 3, 4]);
    } finally {
      view.destroy();
      library.destroy();
    }
  });

  it("shows the conversation and what the agent is doing", async function () {
    const ui = mount();

    assert.equal(ui.status(), "Not connected");
    assert.equal(ui.sendStop().getAttribute("aria-label"), "Send");

    use(agent.profile());
    const sending = ui.chat.send("think-slow:hello");
    await until(() =>
      ui.thinking()?.textContent?.includes("Reading the paper"),
    );

    assert.equal(ui.status(), "Working…");
    assert.equal(ui.sendStop().getAttribute("aria-label"), "Stop");
    const thinking = ui.thinking();
    assert.isNotNull(thinking.querySelector(".sap-thinking-orb"));
    assert.isTrue(thinking.open);
    await until(() =>
      thinking.querySelector(".sap-thinking-time")?.textContent?.includes("1"),
    );
    await until(() => ui.answer() === "hello");
    assert.equal(ui.thinking(), thinking);
    assert.equal(ui.status(), "Working…");
    await sending;

    assert.equal(ui.status(), "Connected");
    assert.equal(ui.answer(), "hello");
    assert.include(ui.thinking().textContent!, "Finished thinking");
    assert.include(ui.thinking().textContent!, "Thinking about it.");
    assert.isFalse(ui.thinking().open);
    assert.lengthOf(ui.questions(), 1);
    assert.equal(ui.questions()[0].textContent, "think-slow:hello");
  });

  it("sends what was typed on Enter, and adds a line on Shift+Enter", async function () {
    const ui = mount();
    const window = mainWindow();

    use(agent.profile());
    assert.isTrue(ui.sendStop().disabled, "there is nothing to send yet");

    typeInto(ui.input(), "first line");
    press(window, ui.input(), "Enter", { shiftKey: true });
    await ui.chat.connect();
    assert.deepEqual(
      ui.chat.getState().messages,
      [],
      "Shift+Enter did not send",
    );

    typeInto(ui.input(), "echo:sent with Enter");
    assert.isFalse(ui.sendStop().disabled);
    press(window, ui.input(), "Enter");

    await until(
      () =>
        ui.chat.getState().messages.length === 2 &&
        ui.chat.getState().execution === "idle",
    );
    assert.equal(ui.input().value, "", "the field is cleared at once");
    const first = ui.chat.getState().messages[0];
    assert.equal(first.role === "user" && first.text, "echo:sent with Enter");
  });

  it("stops the turn from its stop button", async function () {
    const ui = mount();

    use(agent.profile());
    const sending = ui.chat.send("slow:300:20");
    await until(() => ui.chat.getState().execution === "executing");

    ui.sendStop().click();
    assert.equal(ui.status(), "Stopping…");
    assert.isTrue(ui.sendStop().disabled, "Stop cannot be pressed twice");
    await sending;

    assert.equal(ui.status(), "Connected");
    assert.equal(ui.sendStop().getAttribute("aria-label"), "Send");
  });

  it("shows a failure without its credential, keeps the transcript, and offers to reconnect", async function () {
    const ui = mount();

    use(agent.profile());
    await ui.chat.send("crash");

    assert.isFalse(ui.notice().hidden);
    assert.include(ui.notice().textContent!, "exited with code 3");
    assert.include(ui.notice().textContent!, "••••••");
    assert.notInclude(ui.notice().textContent!, SECRET);
    assert.equal(ui.status(), "Connection failed");
    const reconnect = ui.view.element.querySelector<HTMLButtonElement>(
      ".sap-chat-actions button:not([hidden])",
    );
    assert.equal(reconnect?.getAttribute("aria-label"), "Reconnect");
    assert.equal(
      ui.questions()[0].textContent,
      "crash",
      "the transcript stays readable",
    );
  });

  it("stops updating once it is destroyed", async function () {
    const ui = mount();

    use(agent.profile());
    await ui.chat.connect();
    ui.view.destroy();
    await ui.chat.send("echo:unseen");

    assert.isEmpty(ui.view.element.querySelectorAll(".sap-msg"));
  });

  it("renders Markdown, PDF citations, and a copy action on a finished answer", async function () {
    const ui = mount();
    use(agent.profile());
    const pdf = "zotero://open-pdf/library/items/ABCD1234";
    await ui.chat.send(
      `echo:**Result** [p. 3](${pdf}?page=3) [PDF](${pdf}) [mark](${pdf}?page=3&annotation=HJKL1234) [invalid](${pdf}?page=3&annotation=HJKL1234&extra=1) [unsafe](${pdf}?page=9007199254740992) [zero](${pdf}?page=0) <img src=x> [blocked](zotero://debug/)`,
    );

    const view = ui.view.element;
    assert.equal(
      view.querySelector(".sap-answer-text strong")?.textContent,
      "Result",
    );
    assert.deepEqual(
      Array.from<HTMLAnchorElement>(
        view.querySelectorAll(".sap-answer-text a"),
      ).map((link) => link.getAttribute("href")),
      [`${pdf}?page=3`, pdf, `${pdf}?page=3&annotation=HJKL1234`],
    );
    const citation = view.querySelector<HTMLAnchorElement>(".sap-citation")!;
    assert.equal(citation.textContent, "1");
    citation.click();
    const source = view.querySelector<HTMLElement>(
      ".sap-answer-source-preview",
    )!;
    assert.isFalse(source.hidden);
    assert.isNotNull(citation.closest(".sap-answer-source-match"));
    source
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Close source preview"]',
      )!
      .click();
    assert.isTrue(source.hidden);
    assert.isNull(citation.closest(".sap-answer-source-match"));
    assert.isNull(view.querySelector(".sap-answer-text img"));
    assert.isNotNull(view.querySelector('button[aria-label="Copy answer"]'));
  });

  it("keeps one question when regenerating the last answer", async function () {
    const ui = mount();
    use(agent.profile());
    await ui.chat.send("echo:try again");
    const previous = ui.view.element.querySelector(".sap-msg-assistant");
    ui.view.element
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Regenerate answer"]',
      )!
      .click();
    await until(
      () =>
        ui.view.element.querySelector(".sap-msg-assistant") !== previous &&
        ui.chat.getState().execution === "idle",
    );
    assert.lengthOf(ui.questions(), 1);
    assert.equal(ui.answer(), "try again");
  });
});

describe("the settings pane", function () {
  this.timeout(60000);

  let window: Window;

  const doc = () => window.document;
  const rows = () => [
    ...doc().querySelectorAll<HTMLElement>("#sapientia-prefs .sap-prefs-entry"),
  ];
  const savedRows = () =>
    rows().filter((row) => !row.dataset.profile?.startsWith("detected-"));
  const row = (id: string) =>
    doc().querySelector<HTMLElement>(
      `#sapientia-prefs [data-profile="${window.CSS.escape(id)}"]`,
    )!;
  const defaultRow = () =>
    doc()
      .querySelector("#sapientia-prefs .sap-prefs-default-tag")
      ?.closest(".sap-prefs-entry");

  /** The pane's buttons are found by what they do, because their labels are localized. */
  const action = (name: string) => {
    const button = doc().querySelector<HTMLButtonElement>(
      `#sapientia-prefs [data-action="${name}"]`,
    );
    assert.isOk(button, `the pane has a "${name}" button`);
    return button!;
  };
  const field = (name: string) => {
    const input = doc().querySelector<HTMLInputElement>(`#sapientia-${name}`);
    assert.isOk(input, `the pane has a "${name}" field`);
    return input!;
  };

  beforeEach(async () => {
    await reset();
    window = Zotero.Utilities.Internal.openPreferences(PREFS_PANE_ID)!;
    await until(() => doc().querySelector("#sapientia-prefs .sap-prefs"));
    doc()
      .querySelector<HTMLButtonElement>(
        '#sapientia-prefs [data-action="cancel"]',
      )
      ?.click();
  });

  it("lists the saved agents and shows which one is the default", async () => {
    const agent = await makeAgent("settings list");
    saveProfiles([
      agent.profile(["--token", SECRET], { id: "first", name: "First Agent" }),
      agent.profile([], { id: "second", name: "Second Agent" }),
    ]);
    setDefaultProfileId("second");

    await until(() => savedRows().length === 2);

    assert.deepEqual(
      savedRows().map(
        (row) => row.querySelector(".sap-prefs-row-name")!.textContent,
      ),
      ["First Agent", "Second Agent"],
    );
    // Arguments are not listed, because they may carry credentials.
    assert.notInclude(
      doc().querySelector("#sapientia-prefs")!.textContent!,
      SECRET,
    );
    assert.equal(defaultRow(), row("second"));
  });

  it("adds an agent and keeps its arguments and variable values masked", async () => {
    action("add").click();

    assert.isAbove(field("command").getBoundingClientRect().width, 0);
    assert.isAbove(action("save").getBoundingClientRect().width, 0);
    typeInto(field("name"), "Fixture Agent");
    typeInto(field("command"), "node");
    assert.equal(field("args").type, "password");
    typeInto(field("args"), `serve "two words" --token ${SECRET}`);
    typeInto(field("cwd"), "/tmp");
    action("add-variable").click();
    const [name, value] = [
      ...doc().querySelectorAll<HTMLInputElement>(
        "#sapientia-prefs .sap-prefs-env-row input",
      ),
    ];
    assert.equal(
      value.type,
      "password",
      "a variable's value is not shown on screen",
    );
    typeInto(name, "API_TOKEN");
    typeInto(value, SECRET);
    action("save").click();

    const [saved] = loadProfiles();
    assert.equal(saved.name, "Fixture Agent");
    assert.equal(saved.command, "node");
    assert.deepEqual(saved.args, ["serve", "two words", "--token", SECRET]);
    assert.deepEqual(saved.env, { API_TOKEN: SECRET });
    assert.equal(saved.cwd, "/tmp");
    assert.equal(
      getDefaultProfileId(),
      saved.id,
      "the first agent becomes the default",
    );
    await until(() => savedRows().length === 1);

    (
      row(saved.id).querySelector("[data-action=edit]") as HTMLButtonElement
    ).click();
    assert.equal(field("args").type, "password");
    assert.include(field("args").value, SECRET);
  });

  it("says what is wrong with the form and saves nothing", async () => {
    action("add").click();

    typeInto(field("command"), "node");
    action("save").click();
    assert.equal(
      doc().querySelector("#sapientia-prefs .sap-prefs-error")!.textContent,
      "Enter a name.",
    );
    assert.equal(field("name").getAttribute("aria-invalid"), "true");
    assert.equal(
      doc().getElementById(field("name").getAttribute("aria-errormessage")!),
      doc().querySelector("#sapientia-prefs .sap-prefs-error"),
    );

    typeInto(field("name"), "Agent");
    typeInto(field("args"), 'serve "left open');
    action("save").click();
    assert.include(
      doc().querySelector("#sapientia-prefs .sap-prefs-error")!.textContent!,
      "Close every quote",
    );

    assert.deepEqual(loadProfiles(), []);
  });

  it("returns focus to the Settings trigger when Escape cancels an edit", () => {
    action("add").click();
    typeInto(field("name"), "Unsaved Agent");
    action("add-variable").click();
    const variable = doc().querySelector<HTMLInputElement>(
      "#sapientia-prefs .sap-prefs-env-row input",
    )!;
    assert.equal(doc().activeElement, variable);

    const remove = action("drop-variable");
    assert.equal(
      remove.getAttribute("aria-label"),
      getString("prefs-env-remove"),
    );
    remove.click();
    assert.equal(doc().activeElement, action("add-variable"));

    press(window, field("name"), "Escape");
    assert.equal(doc().activeElement, action("add"));
    assert.deepEqual(loadProfiles(), []);
  });

  it("sets the default from an agent row and keeps Add below the list", async () => {
    const agent = await makeAgent("settings default");
    saveProfiles([
      agent.profile([], { id: "first", name: "First Agent" }),
      agent.profile([], { id: "second", name: "Second Agent" }),
    ]);
    setDefaultProfileId("first");
    await until(() => savedRows().length === 2);
    assert.equal(defaultRow(), row("first"));
    const settingsContent = doc().getElementById("prefs-content")!;
    assert.equal(
      window.getComputedStyle(settingsContent)!.scrollbarWidth,
      "none",
    );
    const makeDefault = row("second").querySelector(
      "[data-action=make-default]",
    ) as HTMLButtonElement;
    assert.isAtLeast(makeDefault.tabIndex, 0);
    makeDefault.click();
    assert.equal(getDefaultProfileId(), "second");
    assert.equal(defaultRow(), row("second"));
    assert.isAtLeast(
      action("add").getBoundingClientRect().top,
      row("second").getBoundingClientRect().bottom,
    );
  });

  it("edits an auto-detected agent in place and can reset its configuration", async function () {
    const [detected] = await discoverAgentProfiles();
    if (!detected) return this.skip();
    const agent = await makeAgent("settings custom");
    saveProfiles([agent.profile([], { id: "custom", name: "Custom Agent" })]);
    setDefaultProfileId(detected.id);
    await until(() => row(detected.id));
    assert.equal(rows()[0]?.dataset.profile, detected.id);
    assert.equal(defaultRow(), row(detected.id));

    const edit = () =>
      (
        row(detected.id).querySelector(
          "[data-action=edit]",
        ) as HTMLButtonElement
      ).click();
    edit();
    assert.equal(field("command").value, detected.command);
    assert.equal(field("name").closest("[data-profile]"), row(detected.id));
    typeInto(field("name"), "Configured Agent");
    action("save").click();
    assert.equal(
      loadProfiles().find(({ id }) => id === detected.id)?.name,
      "Configured Agent",
    );
    assert.notProperty(
      loadProfiles().find(({ id }) => id === detected.id)!.env,
      "PATH",
    );
    assert.equal(
      rows().filter(({ dataset }) => dataset.profile === detected.id).length,
      1,
    );
    assert.equal(defaultRow(), row(detected.id));

    edit();
    action("remove").click();
    assert.isFalse(loadProfiles().some(({ id }) => id === detected.id));
    assert.equal(
      row(detected.id).querySelector(".sap-prefs-row-name")?.textContent,
      detected.name,
    );
    assert.equal(defaultRow(), row(detected.id));
  });

  it("removes an agent", async () => {
    const agent = await makeAgent("settings remove");
    saveProfiles([agent.profile([], { name: "Doomed Agent" })]);
    setDefaultProfileId("fixture");
    await until(() => savedRows().length === 1);
    (
      row("fixture").querySelector("[data-action=edit]") as HTMLButtonElement
    ).click();
    action("remove").click();

    assert.deepEqual(loadProfiles(), []);
    assert.equal(getDefaultProfileId(), "");
  });
});

describe("the docked chat panel", function () {
  this.timeout(60000);

  it("renders formulas and CJK emphasis across stream events at both sidebar widths", async function () {
    await reset();
    const window = mainWindow();
    const doc = window.document;
    const pane = doc.getElementById(CHAT_PANE_ID) as XULElement;
    const toggle = doc.getElementById(CHAT_TOGGLE_ID)!;
    const togglePane = () => toggle.dispatchEvent(new window.Event("command"));
    const agent = await makeAgent("math answers");
    use(agent.profile());
    togglePane();
    const grip = pane.querySelector<HTMLElement>("[role=separator]")!;
    const initialWidth = Number(grip.getAttribute("aria-valuenow"));
    function resizeTo(target: number) {
      const width = Number(grip.getAttribute("aria-valuenow"));
      for (let offset = Math.abs(width - target); offset > 0; offset -= 20)
        press(window, grip, width < target ? "ArrowLeft" : "ArrowRight");
      assert.equal(grip.getAttribute("aria-valuenow"), String(target));
    }
    const internal = Zotero.Utilities.Internal;
    const originalCopy = internal.copyTextToClipboard;
    try {
      resizeTo(400);
      const chat = plugin().chat;
      const turn = chat.send("math-stream");
      await until(() =>
        pane.querySelector(".sap-answer-text")?.textContent?.includes("Aggre"),
      );
      assert.equal(chat.getState().execution, "executing");
      assert.isTrue(await turn);
      const answer = pane.querySelector<HTMLElement>(".sap-answer-text")!;
      assert.equal(
        answer.querySelector("strong")?.textContent,
        "Aggregator（汇总型）",
      );
      assert.lengthOf(answer.querySelectorAll(".katex"), 4);
      assert.lengthOf(answer.querySelectorAll(".katex-block"), 2);
      assert.include(
        answer.querySelector(".katex-block annotation")!.textContent!,
        "f(x)=\\frac",
      );
      assert.equal(
        answer.querySelector("pre code")?.textContent?.trim(),
        "$code$",
      );
      assert.include(
        answer.textContent!,
        "Price: $5 and $10. Invalid: $\\unknownCommand$.",
      );
      assert.isTrue(answer.textContent!.trimEnd().endsWith("$$"));
      assert.equal(
        answer.querySelector(".sap-citation")?.getAttribute("href"),
        "zotero://open-pdf/library/items/ABCD1234?page=3",
      );

      for (const width of [400, 300]) {
        resizeTo(width);
        const blocks = answer.querySelectorAll<HTMLElement>(".katex-block");
        const longFormula = blocks[1];
        assert.equal(window.getComputedStyle(longFormula)!.overflowX, "auto");
        const wideTable =
          answer.querySelector<HTMLElement>(".sap-answer-table")!;
        for (const scrollable of [
          pane.querySelector(".sap-chat-transcript")!,
          pane.querySelector(".sap-chat-input")!,
          pane.querySelector(".sap-answer-sources")!,
          answer.querySelector("pre")!,
          longFormula,
          wideTable,
        ]) {
          assert.equal(
            window.getComputedStyle(scrollable)!.scrollbarWidth,
            "none",
          );
        }
        assert.isAbove(longFormula.scrollWidth, longFormula.clientWidth);
        assert.isAbove(wideTable.scrollWidth, wideTable.clientWidth);
        wideTable.scrollLeft = 40;
        assert.isAbove(wideTable.scrollLeft, 0);
        assert.isAtMost(answer.scrollWidth, answer.clientWidth);
      }
      await doc.fonts.ready;
      assert.isTrue(doc.fonts.check('16px "KaTeX_Main"'));
      const math = answer.querySelector(".katex")!;
      assert.include(window.getComputedStyle(math)!.fontFamily, "KaTeX_Main");
      assert.equal(window.getComputedStyle(answer)!.userSelect, "text");
      const prose = math.parentElement!.firstChild!;
      const range = doc.createRange();
      range.selectNodeContents(prose);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      assert.equal(selection.toString().trim(), "Normal distribution");
      selection.removeAllRanges();
      let copied = "";
      internal.copyTextToClipboard = (text) => (copied = text);
      pane
        .querySelector<HTMLButtonElement>('button[aria-label="Copy answer"]')!
        .click();
      assert.include(copied, String.raw`$X\sim\mathcal N(\mu,\sigma^2)$`);
      assert.equal(copied.split("f(x)=").length, 2);
      assert.include(copied, "$$\nf(x)=");

      assert.isTrue(await chat.send("math-complete"));
      const answers = pane.querySelectorAll<HTMLElement>(".sap-answer-text");
      assert.equal(answers[1].textContent, answer.textContent);
    } finally {
      internal.copyTextToClipboard = originalCopy;
      resizeTo(initialWidth);
      if (!pane.hidden) togglePane();
      await reset();
    }
  });

  it("opens from the item side navigation and preserves the conversation when reopened", async function () {
    await reset();
    const window = mainWindow();
    const doc = window.document;
    const pane = doc.getElementById(CHAT_PANE_ID) as XULElement;
    const toggle = doc.getElementById(CHAT_TOGGLE_ID)!;
    const togglePane = () => toggle.dispatchEvent(new window.Event("command"));
    assert.equal(
      pane.parentElement,
      doc.getElementById("tabs-deck")!.parentElement,
    );
    assert.equal(
      toggle.parentElement,
      doc.getElementById("zotero-view-item-sidenav"),
    );
    const toggleStyle = window.getComputedStyle(toggle)!;
    assert.include(toggleStyle.backgroundImage, "sapientia.svg");
    assert.equal(toggleStyle.backgroundSize, "16px 16px");
    assert.equal(toggleStyle.listStyleImage, "none");
    assert.isTrue(pane.hidden, "the sidebar starts closed");
    const agent = await makeAgent("docked chat");
    use(agent.profile(["--models", "--reasoning"]));
    togglePane();
    assert.isFalse(pane.hidden);
    assert.equal(toggle.getAttribute("aria-pressed"), "true");

    const composer = pane.querySelector("textarea")!;
    assert.equal(doc.activeElement, composer);
    const focused = window.getComputedStyle(composer)!;
    assert.equal(focused.outlineStyle, "none");
    assert.equal(focused.boxShadow, "none");
    assert.isNull(
      pane.querySelector('.sap-chat-composer [aria-label="Agent settings"]'),
    );
    const grip = pane.querySelector<HTMLElement>("[role=separator]")!;
    assert.equal(grip.getAttribute("aria-valuenow"), "400");
    press(window, grip, "ArrowLeft");
    assert.equal(grip.getAttribute("aria-valuenow"), "420");

    const picker = pane.querySelector<HTMLButtonElement>(
      ".sap-composer-picker-trigger",
    )!;
    await until(() => picker.textContent?.includes("Fixture Fast"));
    const label = picker.querySelector<HTMLElement>(
      ".sap-composer-picker-label",
    )!;
    const send = pane.querySelector<HTMLElement>(".sap-composer-send")!;
    const modelLayout = () => {
      const labelStyle = window.getComputedStyle(label)!;
      return `label ${JSON.stringify(label.textContent)}, font ${labelStyle.fontSize} ${labelStyle.fontFamily}, line height ${labelStyle.lineHeight}, widths (pane/picker/button/label) ${[
        pane,
        picker.parentElement!,
        picker,
        label,
      ]
        .map((element) => element.getBoundingClientRect().width)
        .join("/")}`;
    };
    assert.equal(
      label.clientHeight,
      20,
      `a short model name stays on one line (${modelLayout()})`,
    );
    assert.isNotNull(picker.querySelector(".sap-composer-picker-icon svg"));
    assert.equal(send.getBoundingClientRect().height, 34);
    assert.equal(count(await agent.received(), "session/prompt"), 0);
    for (let step = 0; step < 6; step++) {
      press(window, grip, "ArrowRight");
    }
    assert.equal(grip.getAttribute("aria-valuenow"), "300");
    picker.click();
    const list = pane.querySelector<HTMLElement>(".sap-composer-picker-list")!;
    assert.isTrue(list.matches(":popover-open"));
    assert.equal(window.getComputedStyle(list)!.scrollbarWidth, "none");
    assert.isAtLeast(list.getBoundingClientRect().left, 0);
    assert.isAtMost(list.getBoundingClientRect().right, window.innerWidth);
    assert.isAtMost(
      list.getBoundingClientRect().bottom,
      picker.getBoundingClientRect().top,
    );
    const careful = list.querySelector<HTMLElement>(
      '[data-model-id="careful"]',
    )!;
    const optionLabel = careful.querySelector<HTMLElement>(
      ".sap-composer-picker-option-label",
    )!;
    assert.equal(
      optionLabel.textContent,
      "Fixture Careful Research Model with Extended Reasoning",
    );
    assert.isAtMost(optionLabel.scrollWidth, optionLabel.clientWidth);
    const search = list.querySelector<HTMLInputElement>("input")!;
    assert.equal(doc.activeElement, search);
    const agents = list.querySelector<HTMLElement>(
      ".sap-composer-picker-agents",
    )!;
    const models = list.querySelector<HTMLElement>(
      ".sap-composer-picker-models",
    )!;
    const levels = list.querySelector<HTMLElement>(
      ".sap-composer-picker-levels",
    )!;
    const reasoningTitle = list.querySelector(
      ".sap-composer-picker-reasoning-title",
    )!;
    const maxHeight = list.style.maxHeight;
    list.style.maxHeight = "100px";
    const agentTop = agents.getBoundingClientRect().top;
    const searchTop = search.getBoundingClientRect().top;
    const reasoningTop = reasoningTitle.getBoundingClientRect().top;
    assert.isAbove(models.scrollHeight, models.clientHeight);
    assert.isAbove(levels.scrollHeight, levels.clientHeight);
    press(window, search, "ArrowDown");
    assert.isAbove(models.scrollTop, 0);
    assert.equal(levels.scrollTop, 0);
    const modelScroll = models.scrollTop;
    levels.scrollTop = levels.scrollHeight;
    assert.isAbove(levels.scrollTop, 0);
    assert.equal(models.scrollTop, modelScroll);
    assert.equal(agents.getBoundingClientRect().top, agentTop);
    assert.equal(search.getBoundingClientRect().top, searchTop);
    assert.equal(reasoningTitle.getBoundingClientRect().top, reasoningTop);
    assert.equal(list.scrollTop, 0);
    list.style.maxHeight = maxHeight;
    typeInto(search, "no-such-model");
    assert.isNull(list.querySelector("[data-model-id]"));
    typeInto(search, "careful");
    assert.isNull(list.querySelector('[data-model-id="fast"]'));
    press(window, search, "Enter");
    await until(() => picker.textContent?.includes("Fixture Careful"));
    assert.equal(
      label.textContent,
      "Fixture Careful Research Model with Extended Reasoning · Low",
    );
    assert.isAbove(
      label.clientHeight,
      20,
      `the selected model wraps (${modelLayout()})`,
    );
    assert.isAtMost(
      label.scrollWidth,
      label.clientWidth,
      "the full label fits",
    );
    assert.isAtMost(
      picker.getBoundingClientRect().right,
      send.getBoundingClientRect().left,
    );
    const high = () =>
      list.querySelector<HTMLButtonElement>('[data-reasoning-id="high"]')!;
    assert.isTrue(list.matches(":popover-open"));
    high().click();
    await until(() => label.textContent?.endsWith(" · High"));
    assert.equal(high().getAttribute("aria-pressed"), "true");
    press(window, search, "Escape");
    assert.isFalse(list.matches(":popover-open"));
    assert.equal(doc.activeElement, picker);
    assert.equal(count(await agent.received(), "session/new"), 1);
    await plugin().chat.send("echo:The key result is self-attention.");
    const requests = await agent.received();
    assert.deepEqual(
      requests.map((request) => request.method),
      [
        "initialize",
        "session/new",
        "session/set_config_option",
        "session/set_config_option",
        "session/prompt",
      ],
    );
    typeInto(composer, "Follow-up draft");
    const closeLabel = getString("action-close-pane");
    const closeButton = pane.querySelector<HTMLButtonElement>(
      `button[aria-label="${window.CSS.escape(closeLabel)}"]`,
    )!;
    closeButton.click();
    assert.isTrue(pane.hidden);
    assert.equal(toggle.getAttribute("aria-pressed"), "false");
    togglePane();
    assert.equal(pane.querySelector("textarea")!.value, "Follow-up draft");
    assert.include(
      pane.querySelector(".sap-msg-assistant")!.textContent!,
      "self-attention",
    );
    const second = await makeAgent("second docked agent");
    saveProfiles([
      agent.profile(["--models", "--reasoning"]),
      second.profile(["--models", "--model-prefix", "opencode/"], {
        id: "second",
        name: "OpenCode",
      }),
    ]);
    picker.click();
    list.querySelector<HTMLElement>('[data-agent-id="second"]')!.click();
    await until(() => label.textContent === "Fixture Fast");
    assert.equal(plugin().chat.getState().agentName, "OpenCode");
    const providerImage = picker.querySelector<HTMLImageElement>(
      "img.sap-composer-provider-image",
    )!;
    assert.exists(providerImage);
    await until(() => providerImage.complete && providerImage.naturalWidth > 0);
    assert.match(providerImage.currentSrc, /opencode-on-(?:dark|light)\.svg$/);
    assert.equal(
      list.querySelector(
        '[data-model-id="fast"] .sap-composer-picker-option-label',
      )?.textContent,
      "Fixture Fast",
    );
    typeInto(search, "opencode/fixture fast");
    assert.isNotNull(list.querySelector('[data-model-id="fast"]'));
    assert.isNull(list.querySelector('[data-model-id="careful"]'));
    assert.isTrue(
      list.querySelector<HTMLElement>(".sap-composer-picker-reasoning")!.hidden,
    );
    assert.equal(count(await second.received(), "session/new"), 1);
    assert.equal(count(await second.received(), "session/prompt"), 0);
    assert.equal(pane.querySelector("textarea")!.value, "Follow-up draft");
    togglePane();
    await reset();
  });
});
