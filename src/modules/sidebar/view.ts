import type * as acp from "@agentclientprotocol/sdk";
import {
  FolderPlus,
  Image as ImageIcon,
  FileOutput,
  MessageSquareText,
  PanelRight,
  Power,
  RotateCcw,
  ScanSearch,
  Search,
  Settings,
  SquarePen,
  X,
  type IconNode,
} from "lucide";
import { config } from "../../../package.json";
import type {
  ChatController,
  ChatMessage,
  ChatState,
} from "../../chat/controller";
import { isImageSelection } from "../../chat/transcript";
import { formatError } from "../../utils/errors";
import { getString, type MessageId } from "../../utils/locale";
import type { AnnotationSource } from "../marginalia/annotation";
import { openAnnotationDraft } from "../marginalia/editor";
import { h, iconButton, lucideIcon } from "../ui/dom";
import { createAnswer, type AnswerState } from "./answer";
import { createAnswerSelection } from "./answer-selection";
import { createComposer } from "./composer";
import {
  createContextView,
  selectionSource,
  imagePage,
  imageThumbnail,
} from "./context";
import { thinkingOrb, writingIcon } from "./thinking-orb";
import { ensureUIStyles } from "../ui/styles";
import { createThinkingState } from "./thinking";
import { createWriteReview } from "./write-review";

export interface ChatView {
  element: HTMLElement;
  setVisible(visible: boolean): void;
  setAnnotationSource(source?: AnnotationSource): void;
  destroy(): void;
}

interface LibraryWorkspace {
  requests: HTMLElement;
  toggleProgress(): void;
  openRun(messageId: string, trigger: HTMLButtonElement): void;
}

const END_NOTES: Partial<Record<acp.StopReason, MessageId>> = {
  cancelled: "turn-cancelled",
  max_tokens: "turn-ended-max_tokens",
  max_turn_requests: "turn-ended-max_turn_requests",
  refusal: "turn-ended-refusal",
};
const BOTTOM_SLACK_PX = 24;

type AssistantMessage = Extract<ChatMessage, { role: "assistant" }>;

export function createChatView(
  doc: Document,
  chat: ChatController,
  onClose?: () => void,
  context = createContextView(doc, undefined, chat.library),
  workspace?: LibraryWorkspace,
): ChatView {
  const releaseUIStyles = ensureUIStyles(doc);
  const agentName = h(doc, "span", { class: "sap-chat-agent" });
  const statusLabel = h(doc, "span");
  const status = h(
    doc,
    "span",
    { class: "sap-chat-status", role: "status" },
    h(doc, "span", { class: "sap-chat-dot" }),
    statusLabel,
  );
  const noticeText = h(doc, "div");
  const restore = h(
    doc,
    "button",
    {
      class: "sap-chat-button sap-ui-button",
      type: "button",
      click: () => void chat.restore(),
    },
    getString("action-restore"),
  );
  const notice = h(
    doc,
    "div",
    { class: "sap-chat-notice sap-ui-error", role: "alert" },
    noticeText,
    h(doc, "div", { class: "sap-chat-notice-actions" }, restore),
  );
  const transcript = h(doc, "div", { class: "sap-chat-transcript" });
  const writeReview = createWriteReview(doc, chat.writes);
  let annotationSource: AnnotationSource | undefined;
  function previewAnnotation(
    text: string,
    label: MessageId,
    anchor: HTMLElement,
  ) {
    const source = annotationSource;
    if (!source || !text.trim()) return;
    void openAnnotationDraft(source, text, anchor, {
      label: getString(label),
      onSaved(item) {
        if (annotationSource === source)
          annotationSource = { ...source, annotationKey: item.key };
      },
    });
  }
  const permissionTitle = h(doc, "strong");
  const permissionDetails = h(doc, "pre", {
    class: "sap-agent-permission-details",
  });
  const permissionRequest = h(
    doc,
    "section",
    {
      class: "sap-agent-permission",
      "aria-label": getString("agent-permission-request"),
      hidden: true,
    },
    permissionTitle,
    permissionDetails,
    h(
      doc,
      "div",
      { class: "sap-agent-permission-actions" },
      h(
        doc,
        "button",
        {
          class: "sap-chat-button sap-ui-button",
          type: "button",
          click: () => chat.getState().agentPermission?.decide(false),
        },
        getString("write-deny"),
      ),
      h(
        doc,
        "button",
        {
          class: "sap-chat-button sap-agent-permission-allow sap-ui-button",
          "data-variant": "primary",
          type: "button",
          click: () => chat.getState().agentPermission?.decide(true),
        },
        getString("agent-permission-allow-once"),
      ),
    ),
  );

  function button(label: MessageId, glyph: IconNode, action: () => void) {
    return iconButton(doc, getString(label), glyph, action);
  }
  const openSettings = () => {
    Zotero.Utilities.Internal.openPreferences(`${config.addonRef}-prefs`);
  };
  const composer = createComposer(
    doc,
    {
      send(text) {
        const snapshot = context.snapshot();
        return chat.send(text, snapshot, () =>
          context.consume(snapshot.selections),
        );
      },
      attachPage: chat.library ? undefined : context.attachPage,
      stop: () => chat.stop(),
      selectAgent: (id) => chat.selectAgent(id),
      selectModel: (id) => chat.selectModel(id),
      selectReasoning: (id) => chat.selectReasoning(id),
      cancelWrites: () => chat.writes.cancelActive(),
      ...(chat.library && {
        selectedProfileId: () => chat.selectedProfileId,
        libraryPermissions: {
          get: () => chat.getState().libraryWrites!,
          set: (patch) => chat.setLibraryWrites(patch),
        },
      }),
    },
    context.attachments,
  );
  context.bindImageControls(composer.setImageState);
  const answerSelection = createAnswerSelection(transcript, (selection) => {
    context.attach(selection);
    composer.input.focus();
  });
  const connect = button("action-connect", Power, () => void chat.connect());
  const reconnect = button(
    "action-reconnect",
    RotateCcw,
    () => void chat.connect(),
  );
  const disconnect = button(
    "action-disconnect",
    Power,
    () => void chat.disconnect(),
  );
  const newConversation = button("action-new-conversation", SquarePen, () => {
    context.clear();
    setAnnotationSource();
    void chat.newConversation();
  });
  const saveConversation: HTMLButtonElement | null = !chat.library
    ? button("marginalia-save-conversation", FileOutput, () => {
        if (!annotationSource) return;
        const content = chat
          .getState()
          .messages.flatMap((message) => {
            if (message.role === "user")
              return [`${getString("marginalia-user")}:\n${message.text}`];
            const answer = mounted.get(message.id);
            const text = answer?.role === "assistant" && answer.plainText();
            return text ? [`${getString("marginalia-agent")}:\n${text}`] : [];
          })
          .join("\n\n");
        previewAnnotation(
          content,
          "marginalia-save-conversation",
          saveConversation!,
        );
      })
    : null;
  saveConversation?.classList.add("sap-save-conversation");
  function libraryShortcut(
    label: MessageId,
    prompt: MessageId,
    glyph: IconNode,
  ) {
    return h(
      doc,
      "button",
      {
        type: "button",
        click: () => {
          if (!composer.input.value.trim()) {
            composer.input.value = getString(prompt);
            composer.input.dispatchEvent(new doc.defaultView!.Event("input"));
          }
          composer.input.focus();
        },
      },
      lucideIcon(doc, glyph, 15),
      getString(label),
    );
  }
  const libraryHeading = chat.library
    ? h(
        doc,
        "h1",
        { class: "sap-library-heading" },
        getString("library-home-title"),
      )
    : null;
  const libraryShortcuts = chat.library
    ? h(
        doc,
        "div",
        { class: "sap-library-shortcuts" },
        libraryShortcut(
          "library-find-papers",
          "library-find-papers-prompt",
          Search,
        ),
        libraryShortcut(
          "library-organize",
          "library-organize-prompt",
          FolderPlus,
        ),
        libraryShortcut(
          "library-check-metadata",
          "library-check-metadata-prompt",
          ScanSearch,
        ),
      )
    : null;
  const root = h(
    doc,
    "div",
    {
      class: chat.library
        ? "sap-ui sap-chat sap-library-chat"
        : "sap-ui sap-chat",
    },
    h(
      doc,
      "div",
      { class: "sap-chat-header" },
      h(
        doc,
        "div",
        { class: "sap-chat-actions" },
        onClose ? button("action-close-pane", X, onClose) : null,
        chat.library ? null : newConversation,
        connect,
        reconnect,
        disconnect,
      ),
      h(doc, "div", { class: "sap-chat-identity" }, agentName, status),
      saveConversation,
      button("action-agent-settings", Settings, openSettings),
      workspace
        ? iconButton(
            doc,
            getString("library-chat-toggle-progress"),
            PanelRight,
            workspace.toggleProgress,
            "sap-chat-button sap-icon-button sap-library-progress-toggle",
          )
        : null,
    ),
    notice,
    transcript,
    context.element,
    workspace ? null : permissionRequest,
    workspace ? null : writeReview.element,
    chat.library
      ? h(
          doc,
          "div",
          { class: "sap-library-compose" },
          libraryHeading,
          composer.element,
          libraryShortcuts,
        )
      : composer.element,
    answerSelection.element,
  );
  workspace?.requests.append(permissionRequest, writeReview.element);

  type Mounted =
    | { role: "user"; node: HTMLElement; message: ChatMessage }
    | {
        role: "assistant";
        node: HTMLElement;
        render(
          message: AssistantMessage,
          state: ChatState,
          last: boolean,
        ): void;
        plainText(): string;
        destroy(): void;
      };
  const mounted = new Map<string, Mounted>();

  function mountMessage(message: ChatMessage): Mounted {
    if (message.role === "user") {
      const selections =
        message.context?.selections.map((selection, index) => {
          const image = isImageSelection(selection);
          return h(
            doc,
            "details",
            { class: "sap-sent-selection" },
            h(
              doc,
              "summary",
              {},
              lucideIcon(doc, image ? ImageIcon : MessageSquareText, 13),
              image
                ? imagePage(selection)
                : getString("context-selection-number", { number: index + 1 }),
              image && selection.imageOmitted
                ? h(
                    doc,
                    "span",
                    { class: "sap-image-omitted" },
                    getString("context-image-omitted"),
                  )
                : null,
            ),
            image
              ? imageThumbnail(doc, selection)
              : h(
                  doc,
                  "div",
                  { class: "sap-sent-selection-text" },
                  selection.text,
                ),
            h(
              doc,
              "div",
              { class: "sap-sent-selection-source" },
              selectionSource(selection),
            ),
            "comment" in selection && selection.comment
              ? h(
                  doc,
                  "div",
                  { class: "sap-sent-selection-text" },
                  selection.comment,
                )
              : null,
          );
        }) ?? [];
      return {
        role: "user",
        message,
        node: h(
          doc,
          "div",
          { class: "sap-msg sap-msg-user" },
          ...selections,
          h(doc, "div", { class: "sap-user-text" }, message.text),
        ),
      };
    }
    const thinking = workspace ? null : createThinkingState(doc);
    const status = workspace
      ? h(doc, "div", {
          class: "sap-library-reply-status",
          role: "status",
          hidden: true,
        })
      : null;
    const answer = createAnswer(doc, {
      id: message.id,
      onRegenerate: () => {
        void chat.regenerate(message.id);
      },
      onStop: workspace
        ? undefined
        : () => {
            void chat.stop();
          },
      onViewRun: workspace
        ? (trigger) => workspace.openRun(message.id, trigger)
        : undefined,
      onAppendToAnnotation: !chat.library
        ? (text, anchor) =>
            previewAnnotation(text, "marginalia-append-answer", anchor)
        : undefined,
    });
    const note = h(doc, "div", { class: "sap-msg-note" });
    const source = h(doc, "div", { class: "sap-turn-source", hidden: true });
    const node = h(
      doc,
      "article",
      { class: "sap-msg sap-msg-assistant", "data-answer-id": message.id },
      source,
      status ?? thinking?.element,
      answer.element,
      note,
    );
    let lastMessage: AssistantMessage | undefined;
    let answerText = "";
    return {
      role: "assistant",
      node,
      plainText: answer.plainText,
      render(current, state, last) {
        if (lastMessage !== current) {
          lastMessage = current;
          const items = current.context?.tagItems;
          const title =
            current.context?.paper?.title ??
            (items?.length
              ? getString("context-selected-items", { count: items.length })
              : undefined);
          source.hidden = !title;
          source.textContent = title ?? "";
          source.title = items?.map((item) => item.title).join("\n") ?? "";
          thinking?.render(current);
          const parts: string[] = [];
          let newParagraph = false;
          for (const block of current.blocks) {
            if (block.type === "tool")
              newParagraph = Boolean(workspace && parts.length);
            if (block.type !== "text") continue;
            if (newParagraph) parts.push("\n\n");
            parts.push(block.text);
            newParagraph = false;
          }
          answerText = parts.join("");
          const label = current.stopReason && END_NOTES[current.stopReason];
          note.hidden = !label;
          note.textContent = label ? getString(label) : "";
        }
        if (status) {
          status.hidden =
            Boolean(current.stopReason) || state.execution === "cancelling";
          const latest = current.blocks.findLast(
            (block) => block.type !== "text" || block.text.trim(),
          );
          const writing = latest?.type === "text";
          const phase = writing ? "writing" : "thinking";
          if (!status.hidden && status.dataset.phase !== phase) {
            status.dataset.phase = phase;
            status.replaceChildren(
              writing ? writingIcon(doc) : thinkingOrb(doc),
              getString(writing ? "answer-writing" : "thinking-running"),
            );
          }
        }
        const answerState: AnswerState = {
          text: answerText,
          paperTitle: current.context?.paper?.title,
          pdfRead: current.pdfRead,
          pdfUrl:
            (current.context?.paper?.attachments?.length ?? 1) === 1
              ? current.context?.paper?.attachment?.uri
              : undefined,
          streaming: !current.stopReason,
          appendToAnnotation: Boolean(annotationSource),
          stopping: state.execution === "cancelling",
          regenerate:
            last &&
            state.connection === "connected" &&
            state.execution === "idle" &&
            Boolean(current.stopReason),
        };
        answer.render(answerState);
      },
      destroy() {
        thinking?.destroy();
        answer.destroy();
      },
    };
  }

  function renderTranscript(state: ChatState) {
    const atEnd =
      transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <
      BOTTOM_SLACK_PX;
    const kept = new Set<string>();
    state.messages.forEach((message, index) => {
      kept.add(message.id);
      let item = mounted.get(message.id);
      if (!item) {
        item = mountMessage(message);
        mounted.set(message.id, item);
        transcript.append(item.node);
      } else if (item.role === "user" && item.message !== message) {
        const next = mountMessage(message);
        item.node.replaceWith(next.node);
        mounted.set(message.id, next);
      }
      if (item.role === "assistant" && message.role === "assistant") {
        item.render(message, state, index === state.messages.length - 1);
      }
    });
    for (const [id, item] of mounted) {
      if (kept.has(id)) continue;
      if (item.role === "assistant") item.destroy();
      item.node.remove();
      mounted.delete(id);
    }
    if (atEnd) transcript.scrollTop = transcript.scrollHeight;
  }

  function render(state: ChatState) {
    root.dataset.connection = state.connection;
    if (chat.library) {
      const empty = state.messages.length === 0;
      root.dataset.empty = String(empty);
      transcript.hidden = empty;
      libraryHeading!.hidden = !empty;
      libraryShortcuts!.hidden = !empty;
    }
    agentName.textContent = state.agentName ?? getString("chat-title");
    const statusId =
      state.connection === "connected" && state.execution !== "idle"
        ? state.execution === "executing"
          ? "status-executing"
          : "status-cancelling"
        : (`status-${state.connection}` as const);
    statusLabel.textContent = getString(statusId);
    status.hidden = Boolean(workspace && state.execution === "executing");
    connect.hidden = state.connection !== "disconnected";
    reconnect.hidden = state.connection !== "error";
    disconnect.hidden =
      state.connection !== "connected" && state.connection !== "connecting";
    newConversation.hidden = state.connection !== "connected";
    newConversation.disabled = state.changingModel;
    if (saveConversation) {
      saveConversation.hidden = !annotationSource;
      saveConversation.disabled =
        state.execution !== "idle" || !state.messages.length;
    }
    const showRestore = state.canRestore && state.connection !== "connecting";
    notice.hidden = !state.error && !showRestore;
    noticeText.hidden = !state.error;
    noticeText.textContent = state.error ? formatError(state.error) : "";
    restore.hidden = !showRestore;
    const permission = state.agentPermission;
    permissionRequest.hidden = !permission;
    permissionTitle.textContent =
      permission?.title || getString("agent-permission-request");
    permissionDetails.textContent = permission?.details ?? "";
    permissionDetails.hidden = !permission?.details;
    renderTranscript(state);
    context.setImageUnsupported(
      state.connection === "connected" && !state.supportsImagePrompt,
    );
    composer.render(state);
  }

  const unsubscribe = chat.subscribe(render);
  render(chat.getState());

  function setAnnotationSource(source?: AnnotationSource) {
    annotationSource = source;
    const comment = source?.comment.trim();
    if (comment) {
      const { input } = composer;
      const draft = input.value.trim();
      if (draft !== comment && !draft.startsWith(`${comment}\n\n`)) {
        input.value = `${comment}\n\n${input.value}`;
        input.dispatchEvent(new doc.defaultView!.Event("input"));
      }
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
    render(chat.getState());
  }

  return {
    element: root,
    setVisible(visible) {
      context.setVisible(visible);
      if (!visible) {
        composer.closeMenus();
        answerSelection.hide();
      }
    },
    setAnnotationSource,
    destroy() {
      releaseUIStyles();
      unsubscribe();
      composer.destroy();
      answerSelection.destroy();
      writeReview.destroy();
      if (workspace) workspace.requests.replaceChildren();
      context.destroy();
      for (const item of mounted.values())
        if (item.role === "assistant") item.destroy();
      mounted.clear();
    },
  };
}
