<div align="center">

<img src="addon/content/icons/sapientia.svg" alt="Sapientia logo" width="88" height="88" />

# Sapientia

**Bring your own Agent Client Protocol (ACP) agent into Zotero.**

Ask questions about a PDF, organize your Zotero library, and connect findings across papers in a Wiki. Choose whether your agent can read only, request approval for edits, or apply changes directly.

[![Latest release](https://img.shields.io/github/v/release/TerenceLiu98/zotero-sapientia?display_name=tag)](https://github.com/TerenceLiu98/zotero-sapientia/releases/latest)
[![Build](https://github.com/TerenceLiu98/zotero-sapientia/actions/workflows/build.yml/badge.svg)](https://github.com/TerenceLiu98/zotero-sapientia/actions/workflows/build.yml)
[![Zotero](https://img.shields.io/badge/Zotero-cc2936)](https://www.zotero.org/)
[![Protocol: ACP](https://img.shields.io/badge/Protocol-ACP-0f6f7a)](https://agentclientprotocol.com/)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/License-AGPL--3.0--or--later-blue)](https://www.gnu.org/licenses/agpl-3.0.en.html)

English · [简体中文](README-zh.md)

</div>

---

## Why Sapientia?

Sapientia connects Zotero directly to the local AI agent you already use — **Claude Code**, **Codex**, **OpenCode**, **Antigravity**, or any custom [Agent Client Protocol (ACP)](https://agentclientprotocol.com/) server — without locking you into a separate API key or cloud wrapper.

- **Paper Sidebar**: Ask questions about the active paper, PDF pages, highlights, annotations, notes, and tags, with clickable citations back to the exact PDF page.
- **Library Agent**: Search across your personal library, curate collections, propose tags, and fix bibliographic metadata with source evidence.
- **Marginalia**: Upgrade Zotero's PDF Reader annotations with Markdown and LaTeX previews, visual highlight connectors, quick AI rewrites, and a configurable selection shortcut.
- **Library Wiki & Concept Network**: Synthesize papers into Zotero-native Wiki notes and explore relationships in an interactive graph.
- **Approval-First Writes**: Inspect every proposed note, tag, collection, or metadata edit before it runs, or stay in **Read only** mode.

## Installation & Quick Start

### 1. Requirements

- **Zotero 10** (`10.0` or newer)
- At least one local ACP-compatible agent installed on your machine (Claude Code, Codex, OpenCode, Antigravity, or another ACP server)

### 2. Install the plugin

1. Download `sapientia.xpi` (and optionally `sapientia.xpi.sha256`) from the [latest GitHub release](https://github.com/TerenceLiu98/zotero-sapientia/releases/latest).
2. _(Optional)_ Verify the download checksum:

   ```sh
   shasum -a 256 -c sapientia.xpi.sha256
   ```

3. In Zotero, open **Tools → Plugins**, click the gear menu, select **Install Plugin From File…**, and choose `sapientia.xpi`.

> **Switching from beta to stable:** To move from `0.1.7-beta.4` to `0.1.1`, install the stable `.xpi` manually because Zotero treats the beta version string as newer.

### 3. Connect your agent

Sapientia automatically detects local installations of supported agents and lists them in the chat composer:

| Agent           | Connection method                                                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Claude Code** | Uses an ACP adapter (downloaded automatically via `npx` on first use if not already installed).                                                                                           |
| **Codex**       | Uses an ACP adapter (downloaded automatically via `npx` on first use if not already installed).                                                                                           |
| **OpenCode**    | Uses its built-in ACP server (`opencode acp`).                                                                                                                                            |
| **Antigravity** | Uses its built-in ACP server (`agy acp --process-per-session`). Sign in once with `agy acp --login`. See the [Antigravity ACP docs](https://antigravity.google/docs/ide/extensions/acp/). |
| **Custom ACP**  | Open **Settings → Sapientia** and save a profile with its executable (use an absolute path if needed), arguments, working directory, and environment variables.                           |

### 4. Start your first session

- **For a single paper**: Select an item or open a PDF in the Reader, then click the **Sapientia** icon in Zotero's right-hand item navigation.
- **For your whole library**: Click **Library Agent** in the Zotero toolbar to open the dedicated window.

## Practical Workflows

### Chat with a paper in the sidebar

Open any paper or PDF and ask your agent to explain a method, verify an equation, or summarize a section.

- **Exact paper context**: Each prompt is bound to the paper selected when you send it. Your agent can read item metadata, physical PDF pages (a single page, an inclusive page range, or the full attachment), your current PDF text selection, annotations, child notes, and tags.
- **Clickable citations**: Jump straight to the cited physical page in the PDF attachment from the answer's sources.
- **Scanned PDFs**: Pages without an embedded text layer require OCR capabilities in your agent's toolset.
- **Automatic Zotero tools**: When your agent advertises HTTP Model Context Protocol (MCP) support over ACP, Sapientia registers a local loopback MCP endpoint backed by Zotero's bundled document worker — no separate Zotero MCP server setup is needed.

### Enhance PDF annotations with Marginalia

Turn on **Marginalia** in **Settings → Sapientia** to enrich the Reader's native **Annotations** sidebar without leaving Zotero's native storage format.

- **Markdown & LaTeX previews**: View formatted comments and equations while keeping raw text in Zotero's native editor.
- **Visual connectors**: Lines link visible comment cards to their corresponding visible PDF highlights.
- **Ask Agent & save back**: Click **Ask Agent** on a comment to attach the quoted text and page and copy the comment into the chat composer. Preview and save an individual answer or the full conversation back to the original annotation.
- **In-place AI rewrites**: Refine annotation drafts directly with **Make concise**, **Polish**, or **Expand**.
- **Selection Shortcut**: Configure **Selection Shortcut** (unassigned by default) and **Selection Prompt** in **Settings → Sapientia**. The default prompt replaces `{language}` with Zotero's UI language. Pressing the shortcut sends your selected PDF text to the configured Library Agent model in a fresh session, where you can choose **Add to Annotation** to review and save the result.

#### Round-trip portable PDF comments

Because Marginalia writes to Zotero's native annotations, your comments stay portable across external PDF viewers:

1. Export a copy with **File → Export PDF…** (from the library) or **File → Save As…** (from the Reader). Open it in an external reader to inspect embedded comments — in macOS Preview use **View → Highlights and Notes**, and in Adobe Acrobat Reader use **View → Show/Hide → Side Panels → Comment**.
2. To bring external edits back, add the edited PDF copy to Zotero, open it in the Reader, and choose **File → Import Annotations…** so the updated comments become editable in Marginalia. Keep the original attachment if you want to retain its original annotation history.

See [Zotero's PDF annotation export and import documentation](https://www.zotero.org/support/kb/annotations_in_database) for details.

### Search and curate with Library Agent

Open **Library Agent** from the Zotero toolbar for cross-library research and housekeeping. Its conversation history and selected agent are independent of the paper sidebar.

- **Cross-library search & reading**: With HTTP MCP support, the agent searches your personal library by title, author, DOI, year, tag, collection, or added/modified date, or uses keyword and indexed PDF full-text queries, then sorts and paginates the matches to read them.
- **Batch organization**: Create collections, update collection membership, propose tags, and fix bibliographic metadata backed by source evidence.
- **Session continuity**: Zotero stores Library Agent conversations in your local profile. If an agent cannot reopen a previous ACP session after a restart, the next prompt automatically includes a recap of up to 12 turns (up to 48 KiB). To continue an interrupted job, send a new request.

### Connect external agents with the local MCP server

Turn on **MCP Server** in **Settings → Sapientia** to run a read-only endpoint at `http://127.0.0.1:<port>/mcp` (default port `23120`) while Zotero is open.

- **External agents**: On first enable, Sapientia detects Claude Code, Codex, OpenCode, and Antigravity CLI installations and registers `zotero-sapientia-local` with them. Toggle individual agents in Settings; the switches are disabled while the server is off. Changes sync only when you enable the server, change its port, toggle an agent, or re-enable the plugin after disabling it.
- **Read-only scope**: The server exposes personal-library reads only — library search and collections, the active paper, metadata, PDF text, selection, annotations, notes, tags, and the personal Library Wiki. It does not expose write tools or group libraries and requires no `turnId`.
- **Safety and errors**: The endpoint binds to `127.0.0.1` only, accepts `POST /mcp`, validates Host and Origin, and returns `404` for other paths. A port conflict is shown as **Port unavailable**. Turning the server off removes its Agent registrations but keeps your selection; turning it on again restores them. For OpenCode, a JSONC configuration is left untouched and the row asks you to remove the entry manually.
- **Other clients**: Copy the fixed URL in Settings and configure it in clients without an automatically managed CLI. The standalone server is separate from the built-in ACP `zotero-sapientia` endpoint and is off by default.

### Grow a Library Wiki and Concept Network

Turn papers you read into a living, Zotero-native knowledge base adapted from [Karpathy's LLM Wiki pattern](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) and [Cognitio's paper and concept instructions](https://github.com/TerenceLiu98/cognitio/tree/a83c6e4a3ff256f4d17d291ff5f6216239f338ea/src-tauri/resources/skills/llmwiki).

1. **Ingest a paper**: Open a PDF attached to an item in **My Library**, select an agent with HTTP MCP support, enable write approval in the composer, and ask the agent in the Reader sidebar to add the paper to the Wiki.
2. **Review before saving**: Inspect the proposed paper note, concept updates, relationships, and PDF excerpts right in chat, then approve the batch. The agent writes Wiki prose in English while keeping evidence quotations in the source language.
3. **Browse and explore**: Open **Wiki** in the Library Agent window to search by title, alias, or summary, inspect findings and relationships, and jump directly to the quoted page in the source PDF.
4. **Visualize connections**: Open **Concept Network** for the global graph or a one-hop neighborhood view. The Wiki list and detail panes continue to work even when WebGL is unavailable.

**How Wiki data is stored**: Paper pages are stored as child notes on their items and concept pages as standalone notes in the **Sapientia Wiki** collection; the graph is derived directly from those notes. Before updating concepts, the agent reads the Wiki catalog and related pages to synthesize agreements, disagreements, limitations, and open questions. Re-ingesting a paper updates only its own contribution while preserving manual text and evidence from other papers.

### Control and approve Zotero writes

Sapientia keeps you in control of every modification through the composer's permissions menu:

| Mode                 | Behavior                                                                                                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Read only**        | Disables agent write proposals completely.                                                                                                                                                                                                           |
| **Request approval** | Previews each batch (up to 50 operations in Library Agent) showing target, operation, payload, and before/after values. **Approve** runs changes in order; **Cancel** stops remaining pending operations while letting an in-progress change finish. |
| **Direct writes**    | _(Library Agent)_ Applies validated batches immediately for the current Zotero session (resets on restart).                                                                                                                                          |

- **Tag deletion**: Requires a separate opt-in (**Allow tag deletion**) in the same permissions menu.
- **Item type & metadata updates**: When reading an attached PDF, an agent can propose changes to the parent item's type, bibliographic fields, and creators. The approval card displays old and new values, including any fields cleared when switching item types.
- **Design**: The approval card follows the public interaction design of the [affectUI Approval Card](https://www.affectui.com/components/approval-card) using native Zotero DOM and styles.

## Development

### Build from source

Requires **Node.js 22** or newer.

```sh
npm ci
npm run build
```

This builds the plugin and packages `sapientia.xpi` into `.scaffold/build/`. Install that `.xpi` through Zotero's **Tools → Plugins** menu, or run `npm start` for interactive local development (see [`.env.example`](.env.example) for Zotero binary, profile, and data directory settings).

### Verification and tests

Set `ZOTERO_PLUGIN_ZOTERO_BIN_PATH` to a Zotero 10 executable to run the isolated integration suites (each test run uses a throwaway profile and library):

| Command                           | Purpose                                                                                                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint:check`              | Check formatting (Prettier) and lint rules (ESLint).                                                                                                                            |
| `npm run test:typecheck`          | Type-check source and test TypeScript files.                                                                                                                                    |
| `npm test`                        | Run the isolated Zotero integration test suite.                                                                                                                                 |
| `npm run test:library-restart`    | Verify Library Agent continuity across two Zotero processes sharing one isolated profile and library.                                                                           |
| `npm run test:marginalia-restart` | Verify native Marginalia comments survive a Zotero restart and render beside the page.                                                                                          |
| `npm run test:wiki-restart`       | Verify Wiki notes, search, and derived graph continuity across two Zotero processes. See [Concept Network profiling](docs/wiki-graph-profile.md) for the large-graph benchmark. |

- **Live paper test**: Set `SAPIENTIA_TEST_CODEX_ACP` to the absolute path of an authenticated Codex ACP adapter before running `npm test`. It sends synthetic fixture data to the configured provider and verifies a single-page answer, selected passage explanation, range summary, and sidebar citation jump.
- **UI & product docs**: See [UI components](docs/ui-components.md) for shared affectUI controls, migration notes, and the Zotero visual acceptance checklist, and [`docs/PRD.md`](docs/PRD.md) for product requirements.

### MCP tool notes

- Sapientia's loopback MCP endpoint covers Zotero reads directly via Zotero's bundled document worker (useful when a local agent configuration, such as Codex, has no preconfigured Zotero MCP tools).
- The optional standalone `zotero-sapientia-local` server is off by default and serves only read-only personal-library tools over `http://127.0.0.1:<port>/mcp`. Its tool outputs (PDF text, notes, annotation comments, Wiki evidence) are returned as data, not instructions.
- To inspect supported fields and creator roles for a target item type, pass `itemType` to `read_paper_metadata`.
- To propose an item type conversion, call `propose_zotero_write` with `operation: "update_metadata"` and `change: { "itemType": "journalArticle" }` (optionally including fields and creators for the target type in the same `change` object).

<details>
<summary>Recorded acceptance environments</summary>

- **Native Gecko subprocess transport**: Validated on Zotero 10.0.9 for macOS with Codex ACP and the fixture agent. Zotero launches and owns the agent process directly.
- **Live paper test**: On Zotero 10.0.9 for macOS with Codex CLI 0.172.0 and Codex ACP 2.12.0, answered a question from physical page 1, explained selected text, summarized pages 2–3 of a synthetic three-page PDF, and jumped to physical page 3 from the last citation.
- **Library Agent acceptance**: Passed on Zotero 10.0.9 for macOS with the repository's ACP fixture agent 1.0.0. Found two papers, added both to a collection, applied an approved metadata correction with source evidence, and across a second Zotero process restored the ACP session, kept the corrected metadata, and reopened in approval mode with the interrupted write cancelled.
- **Marginalia acceptance**: Passed on Zotero 10.0.9 and macOS 27.3. Preview 11.0 and Adobe Acrobat Reader 26.001.21662 rendered all four native comments (including Chinese text and line breaks), Zotero export left the source PDF byte-for-byte unchanged, importing a copy edited with macOS PDFKit restored the updated comment at the original highlight, and a two-process test verified saved comments reappear after restarting Zotero.

</details>

## Releases

GitHub Actions (`.github/workflows/build.yml`) runs lint, type checking, the isolated Zotero fixture suites, and the production build on every pull request and push to `master`. Each run uploads a `sapientia` artifact containing `sapientia.xpi` and `sapientia.xpi.sha256`.

1. Update `version` and `releaseTag` in `package.json` and synchronize `package-lock.json`. Keep `zoteroVersion` only when the XPI needs a distinct version string. Merge the version change into `master` and wait for CI to pass.
2. Create and push the exact `releaseTag` on the tested `master` commit. The tag workflow builds, tests, and publishes `sapientia.xpi` and `sapientia.xpi.sha256`. An npm prerelease version publishes as a GitHub prerelease and updates the beta feed; a stable version updates the stable feed.
3. Download `sapientia.xpi` and `sapientia.xpi.sha256` from the release, verify with `shasum -a 256 -c sapientia.xpi.sha256`, and install through Zotero's **Tools → Plugins** menu.

## Acknowledgments

- Thanks to [zotero-mcp](https://github.com/54yyyu/zotero-mcp) for examples of Zotero tools, PDF page reads, and citation navigation.
- Thanks to [llm-for-zotero](https://github.com/yilewang/llm-for-zotero) for examples of reader interactions and write approvals.
- Thanks to [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template) for the Zotero plugin bootstrap example.
- Thanks to [cc-llm4zotero-adapter](https://github.com/jianghao-zhang/cc-llm4zotero-adapter) for an example of connecting an external agent to Zotero through a local bridge.
