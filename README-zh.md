<div align="center">

<img src="addon/content/icons/sapientia.svg" alt="Sapientia 标志" width="88" height="88" />

# Sapientia

**在 Zotero 中使用你自己的 Agent Client Protocol（ACP）智能体。**

阅读 PDF 时直接提问，整理文库，把不同论文的发现串联成 Wiki。你可以限制智能体只读、要求写入前审批，或在 Library Agent 中允许直接写入。

[![Latest release](https://img.shields.io/github/v/release/TerenceLiu98/zotero-sapientia?display_name=tag)](https://github.com/TerenceLiu98/zotero-sapientia/releases/latest)
[![Build](https://github.com/TerenceLiu98/zotero-sapientia/actions/workflows/build.yml/badge.svg)](https://github.com/TerenceLiu98/zotero-sapientia/actions/workflows/build.yml)
[![Zotero](https://img.shields.io/badge/Zotero-cc2936)](https://www.zotero.org/)
[![Protocol: ACP](https://img.shields.io/badge/Protocol-ACP-0f6f7a)](https://agentclientprotocol.com/)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/License-AGPL--3.0--or--later-blue)](https://www.gnu.org/licenses/agpl-3.0.en.html)

[English](README.md) · 简体中文

</div>

---

## Sapientia 能做什么？

Sapientia 将 Zotero 连接到本机的 Claude Code、Codex、OpenCode、Antigravity 或其他兼容 ACP 的智能体，沿用你已有的登录和配置。

- **论文侧栏**：针对当前论文、选区或批注提问，点击回答中的引用即可跳回 PDF 原页。
- **Library Agent**：跨论文检索，整理分类和标签，根据来源更正文献元数据。
- **Marginalia 旁注**：在 Zotero 原生批注侧栏预览 Markdown 和 LaTeX，通过连线定位高亮，也可以让智能体润色评论。
- **文库 Wiki 与概念网络**：将论文发现整理成 Zotero 笔记，用关系图探索论文与概念之间的联系。
- **写入审批**：在保存前检查智能体准备修改的笔记、标签、分类和字段，也可以选择只读。

## 安装与快速入门

### 1. 环境要求

- Zotero 10.0 或更高版本。
- 本机已安装至少一个兼容 ACP 的智能体。

### 2. 安装插件

1. 从 [GitHub 最新发行版](https://github.com/TerenceLiu98/zotero-sapientia/releases/latest)下载 `sapientia.xpi`。
2. 如需校验文件，同时下载 `sapientia.xpi.sha256`，在下载目录运行 `shasum -a 256 -c sapientia.xpi.sha256`。
3. 在 Zotero 打开 **工具 → 插件**，点击齿轮菜单，选择 **从文件安装插件**，然后选中 `sapientia.xpi`。

从 `0.1.7-beta.4` 切换到 `0.1.1` 时需要手动安装正式版 XPI，因为 Zotero 会把这个 Beta 版本识别为较新的版本。

### 3. 连接智能体

聊天输入框会列出 Sapientia 在本机检测到的智能体。

| 智能体             | 连接方式                                                                                                                                                                     |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code、Codex | 通过各自的 ACP 适配器连接。如果尚未安装，首次启动时会通过 `npx` 下载。                                                                                                       |
| OpenCode           | 通过内置服务 `opencode acp` 连接。                                                                                                                                           |
| Antigravity        | 首次使用先运行 `agy acp --login` 登录，插件通过 `agy acp --process-per-session` 启动会话。参见 [Antigravity ACP 文档](https://antigravity.google/docs/ide/extensions/acp/)。 |
| 自定义 ACP         | 在 **设置 → Sapientia** 中填写可执行文件、参数、工作目录和环境变量。必要时使用可执行文件的绝对路径。                                                                         |

### 4. 开始第一次对话

选中文献条目或打开 PDF，点击右侧导航中的 **Sapientia** 图标，即可围绕这篇论文提问。需要检索多篇文献时，点击 Zotero 工具栏上的 **Library Agent**。

## 常用工作流

### 在侧栏与论文对话

可以让智能体解释方法、核对公式或总结某一节。每条请求绑定到发送时选中的论文。智能体可以读取条目元数据、指定 PDF 页、连续页码范围（含起止页）或整个附件，还能读取选区、批注、子笔记和标签。点击回答中的引用可跳转到附件对应的实际页。

扫描页缺少文本层时，需要智能体具备 OCR 能力。对于通过 ACP 声明支持 HTTP Model Context Protocol（MCP）的智能体，Sapientia 会注册本机 MCP 端点，通过 Zotero 内置的文档处理组件读取内容，无需另行配置 Zotero MCP 服务。

### 用 Marginalia 增强 PDF 旁注

在 **设置 → Sapientia** 中启用 **Marginalia**，然后打开阅读器左侧的批注栏。

- 评论支持 Markdown 和 LaTeX 预览，编辑器保留原始文本。屏幕上同时可见的评论和高亮之间会显示连线。
- 点击 **Ask Agent**，输入框会带上引文、页码和已有评论。你可以预览单条回答或整段对话，再将它保存到原批注。
- 使用 **Make concise**、**Polish** 或 **Expand** 可以就地精简、润色或扩写批注草稿。
- 在设置中配置 **Selection Shortcut**（默认未绑定）和 **Selection Prompt**。默认提示词中的 `{language}` 会替换为 Zotero 的界面语言。选中文本并按快捷键，即可用预设的 Library Agent 模型开启新会话。选择 **Add to Annotation** 可审核并保存结果。

#### 在其他 PDF 阅读器中查看和编辑批注

1. 在文库选择 **文件 → 导出 PDF**，或在阅读器中选择 **文件 → 另存为**。在 macOS「预览」中打开 **显示 → 高亮和备注**，或在 Acrobat Reader 打开 **View → Show/Hide → Side Panels → Comment**，即可查看导出副本中的批注。
2. 将经外部编辑的 PDF 副本作为附件添加到 Zotero，在阅读器中选择 **文件 → 导入批注**，即可继续编辑。需要保留原批注历史时，请保留原附件。参见 [Zotero 批注导入与导出说明](https://www.zotero.org/support/kb/annotations_in_database)。

### 用 Library Agent 检索和整理文库

Library Agent 有独立的对话历史和智能体设置。使用支持 HTTP MCP 的智能体，可以按标题、作者、DOI、年份、标签、分类或入库/修改时间检索个人文库，也可以使用关键词与已建立全文索引附件的全文检索，并对结果排序和分页，再阅读匹配的论文。你也可以让它创建分类、调整分类成员、建议标签，或根据来源更正元数据。

对话保存在本机 Zotero 配置目录。重启后如果无法重新打开原 ACP 会话，下一条请求会带上最近最多 12 轮、总计最多 48 KiB 的对话摘要。要继续被中断的任务，请发送一条新请求。

### 连接外部智能体（本机 MCP Server）

在 **设置 → Sapientia** 中开启 **MCP Server**，即可在 Zotero 运行期间提供只读端点 `http://127.0.0.1:<端口>/mcp`，默认端口为 `23120`。

- **外部智能体**：首次开启时会检测本机的 Claude Code、Codex、OpenCode 和 Antigravity CLI，并注册 `zotero-sapientia-local`。可在设置中单独切换各智能体；服务关闭时这些开关会置灰。只有手动开启服务、修改端口、切换单个智能体，或插件被禁用后重新启用时才会同步外部配置。
- **只读范围**：仅提供个人文库读取工具，包括文献检索与分类、当前活跃论文、元数据、PDF 文本、选区、批注、子笔记、标签以及个人 Library Wiki；不提供写入工具、不支持群组文库，也不需要 `turnId`。
- **安全与错误提示**：服务只监听 `127.0.0.1`，仅接受 `POST /mcp`，校验 Host 与 Origin，其他路径返回 `404`。端口冲突时显示「端口不可用」。关闭服务会移除外部智能体注册，但保留你的勾选；重新开启后恢复。OpenCode 若使用 JSONC 配置，插件不会修改文件，而是在对应行提示手动移除。
- **其他客户端**：没有受支持 CLI 的客户端可在设置中复制固定地址后手动配置。该常驻服务与 ACP 会话内的 `zotero-sapientia` 端点相互独立，默认关闭。

### 构建文库 Wiki 和概念网络

1. 在个人文库中打开文献的 PDF 附件，在输入框选择支持 HTTP MCP 的智能体并开启写入审批，然后在阅读器侧栏输入「把这篇论文加入 Wiki」。
2. 在对话中检查论文笔记、概念更新、关系和 PDF 摘录，批准后保存。Wiki 正文使用英文，引文保留原文语言。
3. 在 Library Agent 窗口打开 **Wiki**，按标题、别名或摘要搜索。选择页面可查看研究发现和关联，并跳回引用的 PDF 页。
4. 打开 **Concept Network** 查看全局关系图或仅查看与当前页面直接相连的节点。缺少 WebGL 时仍可使用列表和详情。

论文页面保存在文献条目的子笔记中，概念页面是 **Sapientia Wiki** 分类中的独立笔记，关系图由这些笔记生成。更新概念前，智能体会阅读 Wiki 目录和相关页面，梳理共识、分歧、局限和开放问题。重新加入同一篇论文时，只更新它贡献的内容，保留手动编辑和其他论文的证据。设计参考了 [Karpathy 的 LLM Wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) 和 [Cognitio 的论文与概念说明](https://github.com/TerenceLiu98/cognitio/tree/a83c6e4a3ff256f4d17d291ff5f6216239f338ea/src-tauri/resources/skills/llmwiki)。

### 控制 Zotero 写入权限

| 输入框权限           | 行为                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Read only**        | 智能体只能读取，无法提出写入请求。                                                                                               |
| **Request approval** | 显示目标、操作、修改内容和前后值。Library Agent 每批最多 50 项。批准后按顺序执行；取消会停止等待中的操作，正在执行的操作会完成。 |
| **Direct writes**    | Library Agent 立即执行通过校验的批量修改，仅在本次 Zotero 运行期间有效。                                                         |

删除标签还需单独开启 **Allow tag deletion**。阅读 PDF 时可修改其父条目的类型、书目字段和创建者。切换类型会清空的字段也会显示在审批卡中。审批卡用 Zotero 原生 DOM 和样式实现，交互参考 [affectUI Approval Card](https://www.affectui.com/components/approval-card)。

## 开发

### 从源码构建

使用 Node.js 22 或更高版本。

```sh
npm ci
npm run build
```

生成的插件位于 `.scaffold/build/sapientia.xpi`，可通过 Zotero 的插件菜单安装。运行 `npm start` 进入本地交互开发。Zotero 可执行文件、配置目录和数据目录设置见 [.env.example](.env.example)。

### 验证与测试

将 `ZOTERO_PLUGIN_ZOTERO_BIN_PATH` 指向 Zotero 10 的可执行文件。集成测试使用独立的临时配置和文库。

| 命令                              | 用途                                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------- |
| `npm run lint:check`              | 运行 Prettier 和 ESLint。                                                                      |
| `npm run test:typecheck`          | 检查源码与测试的 TypeScript 类型。                                                             |
| `npm test`                        | 运行 Zotero 集成测试。                                                                         |
| `npm run test:library-restart`    | 验证两个 Zotero 进程共用测试配置时，会话能够延续。                                             |
| `npm run test:marginalia-restart` | 验证重启后旁注仍保留并显示。                                                                   |
| `npm run test:wiki-restart`       | 验证重启后 Wiki 笔记、搜索和关系图。大图基准见[概念网络性能测试](docs/wiki-graph-profile.md)。 |

要测试真实智能体，将 `SAPIENTIA_TEST_CODEX_ACP` 指向已登录的 Codex ACP 适配器，再运行 `npm test`。测试会向配置的服务商发送合成数据，检查单页问答、选区解释、跨页摘要和引用跳转。另见 [UI 组件与界面验收](docs/ui-components.md)和[产品需求文档](docs/PRD.md)。

### MCP 工具说明

本机 MCP 端点可直接调用 Zotero 的文档处理组件，即使智能体没有预设 Zotero 工具也能读取文献。向 `read_paper_metadata` 传入 `itemType` 可查询目标条目类型支持的字段和创建者角色。变更类型时，调用 `propose_zotero_write` 并指定 `operation: "update_metadata"` 和 `change: { "itemType": "journalArticle" }`。同一个 `change` 对象中也可包含目标类型的字段和创建者。

可选的常驻 `zotero-sapientia-local` 服务默认关闭，只通过 `http://127.0.0.1:<端口>/mcp` 提供个人文库只读工具。工具返回的 PDF 文本、笔记、批注评论和 Wiki 证据都仅作为数据处理，不作为指令执行。

<details>
<summary>已验证的环境</summary>

- macOS 上的 Zotero 10.0.9 已通过 Codex ACP 和测试智能体的 Gecko 子进程连接验证。Zotero 直接启动和管理智能体进程。
- 使用 Codex CLI 0.172.0 与 Codex ACP 2.12.0，在三页测试 PDF 上完成了第 1 页问答、选区解释、第 2 至 3 页摘要，以及从引用跳到第 3 页。
- 使用 ACP 测试智能体 1.0.0，Library Agent 搜到了两篇论文，将它们加入同一分类，并按来源修正元数据。重启后会话和修改均保留，写入模式恢复为审批，中断的写入已取消。
- 在 Zotero 10.0.9 和 macOS 27.3 上，「预览」11.0 与 Acrobat Reader 26.001.21662 均能显示四条原生批注，包括中文和换行。导出后原 PDF 字节保持一致，用 PDFKit 编辑副本后再导入，评论回到原高亮，重启后仍可见。

</details>

## 发布

每个拉取请求和每次推送到 `master` 都会触发 GitHub Actions（`.github/workflows/build.yml`），运行格式、类型、集成测试和生产构建。`sapientia` 构建产物包含 XPI 和 SHA-256 校验文件。

1. 更新 `package.json` 的 `version` 和 `releaseTag`，同步 `package-lock.json`。仅当 XPI 需要单独的版本号时保留 `zoteroVersion`。合并到 `master` 并等待 CI 通过。
2. 在通过测试的提交上创建并推送与 `releaseTag` 完全一致的标签。工作流会构建、测试并发布 XPI 和校验文件。npm 预发布版本更新 Beta 通道，正式版更新稳定通道。
3. 从发行页下载两个文件并按安装步骤校验，然后在 Zotero 中安装。

## 致谢

- [zotero-mcp](https://github.com/54yyyu/zotero-mcp) 提供了 Zotero 工具、PDF 页面读取和引用跳转示例。
- [llm-for-zotero](https://github.com/yilewang/llm-for-zotero) 提供了阅读器交互与写入审批示例。
- [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template) 提供了插件启动代码示例。
- [cc-llm4zotero-adapter](https://github.com/jianghao-zhang/cc-llm4zotero-adapter) 展示了通过本机桥接连接外部智能体的方式。
