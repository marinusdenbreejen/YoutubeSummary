import type { TranscriptChapter, TranscriptSegment } from "./types";
import { APP_VERSION } from "./version";

type ManualSubmitHandler = (segments: TranscriptSegment[]) => void;
type TranscriptTestHandler = () => void;
type QuestionSubmitHandler = (question: string, segments: TranscriptSegment[]) => void;
type SidebarTab = "transcript" | "summary";
type ResizeSide = "left" | "right" | "bottom";

const PANEL_VERSION = `v${APP_VERSION}`;
const TIMESTAMP_PATTERN =
  /(?:\b|\[|\()((?:\d{1,2}:)?\d{1,2}:\d{2})(?:\b|\]|\))/g;
const BOLD_PATTERN = /\*\*(.+?)\*\*/g;
const MIN_PANEL_WIDTH = 360;
const MIN_PANEL_HEIGHT = 420;

function parseTimestampToSeconds(timeText: string): number | null {
  const parts = timeText.split(":").map((part) => Number(part));
  if (parts.some((part) => Number.isNaN(part))) {
    return null;
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return null;
}

function formatSecondsAsTimestamp(totalSeconds: number): string {
  const rounded = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function createTimestampLink(token: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ytobs-link";
  button.textContent = token;
  button.addEventListener("click", () => {
    const seconds = parseTimestampToSeconds(token.replace(/[^\d:]/g, ""));
    const video = document.querySelector("video") as HTMLVideoElement | null;
    if (video && seconds !== null) {
      video.currentTime = seconds;
      void video.play();
    }
  });
  return button;
}

function appendTimestampAwareText(container: HTMLElement, text: string): void {
  let lastIndex = 0;
  for (const match of text.matchAll(TIMESTAMP_PATTERN)) {
    const raw = match[0];
    const value = match[1];
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      container.append(document.createTextNode(text.slice(lastIndex, matchIndex)));
    }
    container.append(createTimestampLink(value));
    lastIndex = matchIndex + raw.length;
  }
  if (lastIndex < text.length) {
    container.append(document.createTextNode(text.slice(lastIndex)));
  }
}

function appendRichText(container: HTMLElement, text: string): void {
  let lastIndex = 0;
  for (const match of text.matchAll(BOLD_PATTERN)) {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      appendTimestampAwareText(container, text.slice(lastIndex, matchIndex));
    }
    const strong = document.createElement("strong");
    appendTimestampAwareText(strong, match[1]);
    container.append(strong);
    lastIndex = matchIndex + match[0].length;
  }
  if (lastIndex < text.length) {
    appendTimestampAwareText(container, text.slice(lastIndex));
  }
}

function renderMarkdown(markdown: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const lines = markdown.replace(/\r/g, "").split("\n");
  let currentList: HTMLUListElement | HTMLOListElement | null = null;

  const flushList = () => {
    currentList = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      flushList();
      continue;
    }

    const headingMatch = line.match(/^(#{1,3})\s+(.*)$/);
    if (headingMatch) {
      flushList();
      const level = Math.min(3, headingMatch[1].length);
      const heading = document.createElement(`h${level}`);
      appendRichText(heading, headingMatch[2]);
      fragment.append(heading);
      continue;
    }

    const bulletMatch = line.match(/^[-*]\s+(.*)$/);
    if (bulletMatch) {
      if (!(currentList instanceof HTMLUListElement)) {
        currentList = document.createElement("ul");
        fragment.append(currentList);
      }
      const item = document.createElement("li");
      appendRichText(item, bulletMatch[1]);
      currentList.append(item);
      continue;
    }

    const orderedMatch = line.match(/^\d+\.\s+(.*)$/);
    if (orderedMatch) {
      if (!(currentList instanceof HTMLOListElement)) {
        currentList = document.createElement("ol");
        fragment.append(currentList);
      }
      const item = document.createElement("li");
      appendRichText(item, orderedMatch[1]);
      currentList.append(item);
      continue;
    }

    flushList();
    const paragraph = document.createElement("p");
    appendRichText(paragraph, line);
    fragment.append(paragraph);
  }

  return fragment;
}

function transcriptToText(segments: TranscriptSegment[]): string {
  return segments
    .map((segment) => (segment.timeText ? `[${segment.timeText}] ${segment.text}` : segment.text))
    .join("\n");
}

function textToTranscript(value: string): TranscriptSegment[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^\[(?<time>[0-9:]+)\]\s*(?<text>.+)$/);
      if (!match?.groups) {
        return { startSeconds: null, timeText: null, text: line };
      }
      return {
        startSeconds: parseTimestampToSeconds(match.groups.time),
        timeText: match.groups.time,
        text: match.groups.text.trim(),
      };
    });
}

class SidebarController {
  private panel: HTMLDivElement;
  private status: HTMLDivElement;
  private errorDetailsModal: HTMLDivElement;
  private errorDetailsContent: HTMLPreElement;
  private tabButtons: Record<SidebarTab, HTMLButtonElement>;
  private tabPanels: Record<SidebarTab, HTMLDivElement>;
  private summaryContent: HTMLDivElement;
  private transcriptView: HTMLDivElement;
  private transcriptTextarea: HTMLTextAreaElement;
  private transcriptLog: HTMLPreElement;
  private questionInput: HTMLTextAreaElement;
  private questionButton: HTMLButtonElement;
  private questionAnswer: HTMLDivElement;
  private manualSubmitHandler: ManualSubmitHandler | null = null;
  private transcriptTestHandler: TranscriptTestHandler | null = null;
  private questionSubmitHandler: QuestionSubmitHandler | null = null;
  private currentMarkdown = "";
  private currentTranscript: TranscriptSegment[] = [];
  private currentChapters: TranscriptChapter[] = [];
  private activeTab: SidebarTab = "summary";

  constructor() {
    this.panel = document.createElement("div");
    this.panel.className = "ytobs-panel";
    this.panel.dataset.open = "false";

    const header = document.createElement("div");
    header.className = "ytobs-header";
    header.addEventListener("pointerdown", (event) => this.startPanelMove(event));

    const titleGroup = document.createElement("div");
    titleGroup.className = "ytobs-title-group";

    const eyebrow = document.createElement("div");
    eyebrow.className = "ytobs-eyebrow";
    eyebrow.textContent = "YouTube Summary";

    const titleRow = document.createElement("div");
    titleRow.className = "ytobs-title-row";

    const title = document.createElement("div");
    title.className = "ytobs-title";
    title.textContent = "Transcript summary";

    const version = document.createElement("span");
    version.className = "ytobs-version";
    version.textContent = PANEL_VERSION;

    titleRow.append(title, version);
    titleGroup.append(eyebrow, titleRow);

    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "ytobs-close";
    closeButton.textContent = "×";
    closeButton.addEventListener("click", () => this.closeSidebar());

    header.append(titleGroup, closeButton);

    this.status = document.createElement("div");
    this.status.className = "ytobs-status";
    this.status.textContent = "Ready.";

    this.errorDetailsModal = document.createElement("div");
    this.errorDetailsModal.className = "ytobs-error-modal";
    this.errorDetailsModal.dataset.open = "false";

    const errorDetailsDialog = document.createElement("div");
    errorDetailsDialog.className = "ytobs-error-modal-dialog";

    const errorDetailsTitle = document.createElement("h3");
    errorDetailsTitle.className = "ytobs-error-modal-title";
    errorDetailsTitle.textContent = "Error details";

    this.errorDetailsContent = document.createElement("pre");
    this.errorDetailsContent.className = "ytobs-error-modal-content";
    this.errorDetailsContent.textContent = "No details available.";

    const errorDetailsActions = document.createElement("div");
    errorDetailsActions.className = "ytobs-error-modal-actions";

    const closeErrorDetailsButton = document.createElement("button");
    closeErrorDetailsButton.type = "button";
    closeErrorDetailsButton.className = "ytobs-button";
    closeErrorDetailsButton.textContent = "Close";
    closeErrorDetailsButton.addEventListener("click", () => this.closeErrorDetails());

    errorDetailsActions.append(closeErrorDetailsButton);
    errorDetailsDialog.append(errorDetailsTitle, this.errorDetailsContent, errorDetailsActions);
    this.errorDetailsModal.append(errorDetailsDialog);
    this.errorDetailsModal.addEventListener("click", (event) => {
      if (event.target === this.errorDetailsModal) {
        this.closeErrorDetails();
      }
    });

    const body = document.createElement("div");
    body.className = "ytobs-body";

    const tabs = document.createElement("div");
    tabs.className = "ytobs-tabs";

    const transcriptButton = document.createElement("button");
    transcriptButton.type = "button";
    transcriptButton.className = "ytobs-tab";
    transcriptButton.textContent = "Transcript";
    transcriptButton.addEventListener("click", () => this.setActiveTab("transcript"));

    const summaryButton = document.createElement("button");
    summaryButton.type = "button";
    summaryButton.className = "ytobs-tab";
    summaryButton.textContent = "Result";
    summaryButton.addEventListener("click", () => this.setActiveTab("summary"));

    tabs.append(transcriptButton, summaryButton);

    const transcriptPanel = document.createElement("div");
    transcriptPanel.className = "ytobs-tab-panel";

    const transcriptCopyButton = this.createPanelCopyButton(
      "Copy transcript",
      () => this.copyTranscript(),
      true
    );

    this.transcriptView = document.createElement("div");
    this.transcriptView.className = "ytobs-transcript-view";
    this.transcriptView.textContent = "Transcript will appear here.";

    this.transcriptTextarea = document.createElement("textarea");
    this.transcriptTextarea.className = "ytobs-manual-textarea";
    this.transcriptTextarea.placeholder =
      "The transcript will appear here. You can also paste or edit it before using it for a summary.";
    this.transcriptTextarea.addEventListener("input", () => {
      const editedSegments = textToTranscript(this.transcriptTextarea.value);
      this.currentTranscript = editedSegments;
      this.renderTranscriptView(editedSegments, this.currentChapters);
    });

    const transcriptEditorDetails = document.createElement("details");
    transcriptEditorDetails.className = "ytobs-transcript-editor";

    const transcriptEditorSummary = document.createElement("summary");
    transcriptEditorSummary.textContent = "Edit transcript text";
    transcriptEditorDetails.append(transcriptEditorSummary, this.transcriptTextarea);

    this.transcriptLog = document.createElement("pre");
    this.transcriptLog.className = "ytobs-log";
    this.transcriptLog.hidden = true;
    this.transcriptLog.textContent = "Frontend transcript log will appear here.";

    transcriptPanel.append(
      transcriptCopyButton,
      this.transcriptView,
      transcriptEditorDetails,
      this.transcriptLog
    );

    const summaryPanel = document.createElement("div");
    summaryPanel.className = "ytobs-tab-panel";

    const summaryCopyButton = this.createPanelCopyButton(
      "Copy summary",
      () => this.copySummary()
    );

    this.summaryContent = document.createElement("div");
    this.summaryContent.className = "ytobs-summary";
    this.summaryContent.textContent = "Transcript extraction results will appear here.";

    const questionBox = document.createElement("div");
    questionBox.className = "ytobs-question";

    const questionLabel = document.createElement("label");
    questionLabel.className = "ytobs-question-label";
    questionLabel.textContent = "Ask about this transcript";

    const questionHint = document.createElement("div");
    questionHint.className = "ytobs-question-hint";
    questionHint.textContent = "Answers are constrained to the transcript text only.";

    this.questionInput = document.createElement("textarea");
    this.questionInput.className = "ytobs-question-input";
    this.questionInput.placeholder = "Ask a question that can be answered from the transcript...";

    this.questionButton = document.createElement("button");
    this.questionButton.type = "button";
    this.questionButton.className = "ytobs-button";
    this.questionButton.textContent = "Ask";
    this.questionButton.addEventListener("click", () => {
      const question = this.questionInput.value.trim();
      if (!question) {
        this.renderError("Type a question before asking.");
        return;
      }

      const segments = textToTranscript(this.transcriptTextarea.value);
      if (!segments.length) {
        this.renderError("Load or paste a transcript before asking a question.");
        this.setActiveTab("transcript");
        return;
      }

      this.currentTranscript = segments;
      this.questionSubmitHandler?.(question, segments);
    });

    this.questionAnswer = document.createElement("div");
    this.questionAnswer.className = "ytobs-answer";

    questionBox.append(
      questionLabel,
      questionHint,
      this.questionInput,
      this.questionButton,
      this.questionAnswer
    );

    summaryPanel.append(summaryCopyButton, this.summaryContent, questionBox);

    body.append(tabs, transcriptPanel, summaryPanel);
    this.panel.append(header, this.status, body);
    this.panel.append(this.errorDetailsModal);
    this.panel.append(
      this.createResizeHandle("left"),
      this.createResizeHandle("right"),
      this.createResizeHandle("bottom")
    );
    document.documentElement.append(this.panel);

    this.tabButtons = {
      transcript: transcriptButton,
      summary: summaryButton,
    };
    this.tabPanels = {
      transcript: transcriptPanel,
      summary: summaryPanel,
    };

    this.setActiveTab("transcript");
  }

  private createCopyIcon(): SVGSVGElement {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("ytobs-copy-icon");

    const back = document.createElementNS("http://www.w3.org/2000/svg", "path");
    back.setAttribute("d", "M8 7a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-1v-2h1a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v1H8V7Z");

    const front = document.createElementNS("http://www.w3.org/2000/svg", "path");
    front.setAttribute("d", "M5 8h7a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3Zm0 2a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1H5Z");

    svg.append(back, front);
    return svg;
  }

  private createPanelCopyButton(
    label: string,
    handler: () => Promise<void>,
    iconOnly = false
  ): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = iconOnly ? "ytobs-panel-copy ytobs-panel-copy-icon-only" : "ytobs-panel-copy";
    button.title = label;
    button.setAttribute("aria-label", label);
    if (iconOnly) {
      button.append(this.createCopyIcon());
    } else {
      button.textContent = label;
    }
    button.addEventListener("click", () => {
      void handler();
    });
    return button;
  }

  private async copyTranscript(): Promise<void> {
    const text = this.transcriptTextarea.value.trim();
    if (!text) {
      this.setSidebarStatus("No transcript to copy yet.");
      return;
    }

    await navigator.clipboard.writeText(text);
    this.setSidebarStatus("Transcript copied to clipboard.");
  }

  private async copySummary(): Promise<void> {
    const text = this.currentMarkdown.trim() || this.summaryContent.textContent?.trim() || "";
    if (!text) {
      this.setSidebarStatus("No summary to copy yet.");
      return;
    }

    await navigator.clipboard.writeText(text);
    this.setSidebarStatus("Summary copied to clipboard.");
  }

  private createResizeHandle(side: ResizeSide): HTMLDivElement {
    const handle = document.createElement("div");
    handle.className = `ytobs-resize-handle ytobs-resize-handle-${side}`;
    handle.addEventListener("pointerdown", (event) => this.startPanelResize(event, side));
    return handle;
  }

  private ensurePositionedPanel(): DOMRect {
    const rect = this.panel.getBoundingClientRect();
    this.panel.style.left = `${rect.left}px`;
    this.panel.style.top = `${rect.top}px`;
    this.panel.style.width = `${rect.width}px`;
    this.panel.style.height = `${rect.height}px`;
    this.panel.style.right = "auto";
    this.panel.style.bottom = "auto";
    return rect;
  }

  private keepPanelInsideViewport(left: number, top: number, width: number, height: number): {
    left: number;
    top: number;
    width: number;
    height: number;
  } {
    const maxWidth = Math.max(MIN_PANEL_WIDTH, window.innerWidth - 24);
    const maxHeight = Math.max(MIN_PANEL_HEIGHT, window.innerHeight - 24);
    const nextWidth = Math.min(Math.max(width, MIN_PANEL_WIDTH), maxWidth);
    const nextHeight = Math.min(Math.max(height, MIN_PANEL_HEIGHT), maxHeight);
    const nextLeft = Math.min(Math.max(left, 12), Math.max(12, window.innerWidth - nextWidth - 12));
    const nextTop = Math.min(Math.max(top, 12), Math.max(12, window.innerHeight - nextHeight - 12));

    return {
      left: nextLeft,
      top: nextTop,
      width: nextWidth,
      height: nextHeight,
    };
  }

  private applyPanelFrame(frame: { left: number; top: number; width: number; height: number }): void {
    this.panel.style.left = `${frame.left}px`;
    this.panel.style.top = `${frame.top}px`;
    this.panel.style.width = `${frame.width}px`;
    this.panel.style.height = `${frame.height}px`;
    this.panel.style.right = "auto";
    this.panel.style.bottom = "auto";
  }

  private startPanelMove(event: PointerEvent): void {
    if (event.button !== 0 || (event.target as Element | null)?.closest("button")) {
      return;
    }

    const startRect = this.ensurePositionedPanel();
    const startX = event.clientX;
    const startY = event.clientY;
    this.panel.setPointerCapture(event.pointerId);
    this.panel.dataset.dragging = "true";
    event.preventDefault();

    const onPointerMove = (moveEvent: PointerEvent) => {
      const frame = this.keepPanelInsideViewport(
        startRect.left + moveEvent.clientX - startX,
        startRect.top + moveEvent.clientY - startY,
        startRect.width,
        startRect.height
      );
      this.applyPanelFrame(frame);
    };

    const finish = () => {
      this.panel.dataset.dragging = "false";
      this.panel.removeEventListener("pointermove", onPointerMove);
      this.panel.removeEventListener("pointerup", finish);
      this.panel.removeEventListener("pointercancel", finish);
    };

    this.panel.addEventListener("pointermove", onPointerMove);
    this.panel.addEventListener("pointerup", finish);
    this.panel.addEventListener("pointercancel", finish);
  }

  private startPanelResize(event: PointerEvent, side: ResizeSide): void {
    if (event.button !== 0) {
      return;
    }

    const startRect = this.ensurePositionedPanel();
    const startX = event.clientX;
    const startY = event.clientY;
    this.panel.setPointerCapture(event.pointerId);
    this.panel.dataset.resizing = side;
    event.preventDefault();

    const onPointerMove = (moveEvent: PointerEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const deltaY = moveEvent.clientY - startY;
      const left = side === "left" ? startRect.left + deltaX : startRect.left;
      const width =
        side === "left"
          ? startRect.width - deltaX
          : side === "right"
            ? startRect.width + deltaX
            : startRect.width;
      const height = side === "bottom" ? startRect.height + deltaY : startRect.height;
      const frame = this.keepPanelInsideViewport(left, startRect.top, width, height);
      this.applyPanelFrame(frame);
    };

    const finish = () => {
      delete this.panel.dataset.resizing;
      this.panel.removeEventListener("pointermove", onPointerMove);
      this.panel.removeEventListener("pointerup", finish);
      this.panel.removeEventListener("pointercancel", finish);
    };

    this.panel.addEventListener("pointermove", onPointerMove);
    this.panel.addEventListener("pointerup", finish);
    this.panel.addEventListener("pointercancel", finish);
  }

  private segmentTimestamp(segment: TranscriptSegment): number | null {
    if (typeof segment.startSeconds === "number" && Number.isFinite(segment.startSeconds)) {
      return segment.startSeconds;
    }
    return segment.timeText ? parseTimestampToSeconds(segment.timeText) : null;
  }

  private createTranscriptRow(segment: TranscriptSegment): HTMLDivElement {
    const row = document.createElement("div");
    row.className = "ytobs-transcript-row";

    const timeCell = document.createElement("div");
    timeCell.className = "ytobs-transcript-time";
    const timestamp = segment.timeText || (this.segmentTimestamp(segment) !== null
      ? formatSecondsAsTimestamp(this.segmentTimestamp(segment) ?? 0)
      : null);
    if (timestamp) {
      timeCell.append(createTimestampLink(timestamp));
    }

    const textCell = document.createElement("div");
    textCell.className = "ytobs-transcript-text";
    appendRichText(textCell, segment.text);

    row.append(timeCell, textCell);
    return row;
  }

  private renderTranscriptView(segments: TranscriptSegment[], chapters: TranscriptChapter[]): void {
    this.transcriptView.replaceChildren();
    if (!segments.length) {
      this.transcriptView.textContent = "Transcript will appear here.";
      return;
    }

    const list = document.createElement("div");
    list.className = "ytobs-transcript-list";

    const sortedChapters = [...chapters]
      .filter((chapter) => Number.isFinite(chapter.startSeconds))
      .sort((left, right) => left.startSeconds - right.startSeconds);

    if (!sortedChapters.length) {
      segments.forEach((segment) => list.append(this.createTranscriptRow(segment)));
      this.transcriptView.append(list);
      return;
    }

    for (let index = 0; index < sortedChapters.length; index += 1) {
      const chapter = sortedChapters[index];
      const nextChapter = sortedChapters[index + 1];
      const sectionSegments = segments.filter((segment) => {
        const timestamp = this.segmentTimestamp(segment);
        if (timestamp === null) {
          return false;
        }
        if (timestamp < chapter.startSeconds) {
          return false;
        }
        return !nextChapter || timestamp < nextChapter.startSeconds;
      });

      if (!sectionSegments.length) {
        continue;
      }

      const section = document.createElement("details");
      section.className = "ytobs-transcript-chapter";
      section.open = index === 0;

      const summary = document.createElement("summary");
      summary.className = "ytobs-transcript-chapter-summary";

      const chapterTime = document.createElement("span");
      chapterTime.className = "ytobs-transcript-chapter-time";
      chapterTime.append(createTimestampLink(chapter.timeText || formatSecondsAsTimestamp(chapter.startSeconds)));

      const chapterTitle = document.createElement("span");
      chapterTitle.className = "ytobs-transcript-chapter-title";
      chapterTitle.textContent = chapter.title;

      const chapterMeta = document.createElement("span");
      chapterMeta.className = "ytobs-transcript-chapter-meta";
      chapterMeta.textContent = `${sectionSegments.length} lines`;

      summary.append(chapterTime, chapterTitle, chapterMeta);
      section.append(summary);

      const sectionList = document.createElement("div");
      sectionList.className = "ytobs-transcript-chapter-list";
      sectionSegments.forEach((segment) => sectionList.append(this.createTranscriptRow(segment)));
      section.append(sectionList);
      list.append(section);
    }

    if (!list.childElementCount) {
      segments.forEach((segment) => list.append(this.createTranscriptRow(segment)));
    }

    this.transcriptView.append(list);
  }

  setManualSubmitHandler(handler: ManualSubmitHandler): void {
    this.manualSubmitHandler = handler;
  }

  setTranscriptTestHandler(handler: TranscriptTestHandler): void {
    this.transcriptTestHandler = handler;
  }

  setQuestionSubmitHandler(handler: QuestionSubmitHandler): void {
    this.questionSubmitHandler = handler;
  }

  openSidebar(): void {
    this.panel.dataset.open = "true";
  }

  closeSidebar(): void {
    this.panel.dataset.open = "false";
  }

  resetForVideo(): void {
    this.currentMarkdown = "";
    this.currentTranscript = [];
    this.currentChapters = [];
    this.transcriptTextarea.value = "";
    this.renderTranscriptView([], []);
    this.questionInput.value = "";
    this.questionAnswer.replaceChildren();
    this.summaryContent.textContent = "Transcript extraction results will appear here.";
    this.transcriptLog.textContent = "Frontend transcript log will appear here.";
    this.questionButton.disabled = false;
    this.questionButton.textContent = "Ask";
    this.setSidebarStatus("Ready.");
    this.setActiveTab("transcript");
  }

  setSidebarStatus(message: string, loading = false): void {
    this.closeErrorDetails();
    this.status.className = "ytobs-status";
    this.status.dataset.loading = String(loading);
    this.status.replaceChildren(document.createTextNode(message));
  }

  setTranscriptLog(lines: string[]): void {
    this.transcriptLog.textContent = lines.join("\n");
  }

  setActiveTab(tab: SidebarTab): void {
    this.activeTab = tab;
    for (const key of ["transcript", "summary"] as SidebarTab[]) {
      const selected = key === tab;
      this.tabButtons[key].dataset.active = String(selected);
      this.tabPanels[key].dataset.active = String(selected);
    }
  }

  setTranscript(
    segments: TranscriptSegment[],
    mode: "auto" | "manual" = "auto",
    chapters: TranscriptChapter[] = []
  ): void {
    this.currentTranscript = segments;
    this.currentChapters = chapters;
    this.transcriptTextarea.value = transcriptToText(segments);
    this.renderTranscriptView(segments, chapters);
    this.setSidebarStatus(
      mode === "manual"
        ? "Manual transcript loaded. Review it in the Transcript tab."
        : "Transcript captured. Review it in the Transcript tab or switch to Result."
    );
    this.setActiveTab("transcript");
  }

  renderSummary(markdown: string): void {
    this.currentMarkdown = markdown;
    this.status.className = "ytobs-status";
    this.status.dataset.loading = "false";
    this.status.textContent = "Result ready.";
    this.summaryContent.replaceChildren(renderMarkdown(markdown));
    this.questionAnswer.replaceChildren();
    this.setActiveTab("summary");
  }

  renderSummaryLoading(message: string): void {
    this.currentMarkdown = "";
    this.setSidebarStatus(message, true);
    this.summaryContent.replaceChildren();

    const loadingCard = document.createElement("div");
    loadingCard.className = "ytobs-spinner-card";

    const spinner = document.createElement("div");
    spinner.className = "ytobs-spinner";
    spinner.setAttribute("aria-hidden", "true");

    const text = document.createElement("div");
    text.className = "ytobs-spinner-text";
    text.textContent = "Building the summary from the captured transcript...";

    loadingCard.append(spinner, text);
    this.summaryContent.append(loadingCard);
  }

  renderNotice(markdown: string): void {
    this.currentMarkdown = markdown;
    this.summaryContent.replaceChildren(renderMarkdown(markdown));
  }

  renderQuestionLoading(question: string): void {
    this.questionButton.disabled = true;
    this.questionButton.textContent = "Asking...";
    this.questionAnswer.replaceChildren();
    const loading = document.createElement("div");
    loading.className = "ytobs-spinner-card ytobs-spinner-card-compact";
    const spinner = document.createElement("div");
    spinner.className = "ytobs-spinner";
    spinner.setAttribute("aria-hidden", "true");
    const text = document.createElement("div");
    text.className = "ytobs-spinner-text";
    text.textContent = `Answering from transcript text only: ${question}`;
    loading.append(spinner, text);
    this.questionAnswer.append(loading);
    this.setSidebarStatus("Answering from transcript text...", true);
    this.setActiveTab("summary");
  }

  renderQuestionAnswer(markdown: string): void {
    this.questionButton.disabled = false;
    this.questionButton.textContent = "Ask";
    this.currentMarkdown = markdown;
    this.questionAnswer.replaceChildren(renderMarkdown(markdown));
    this.setSidebarStatus("Answer ready.");
    this.setActiveTab("summary");
  }

  renderError(message: string, details?: string): void {
    this.closeErrorDetails();
    this.status.className = "ytobs-error";
    this.status.dataset.loading = "false";
    this.status.replaceChildren();

    const messageText = document.createElement("span");
    messageText.className = "ytobs-error-text";
    messageText.textContent = message;
    this.status.append(messageText);

    if (details?.trim()) {
      const detailsButton = document.createElement("button");
      detailsButton.type = "button";
      detailsButton.className = "ytobs-error-details-button";
      detailsButton.textContent = "View details";
      detailsButton.addEventListener("click", () => this.openErrorDetails(details));
      this.status.append(detailsButton);
    }

    this.questionButton.disabled = false;
    this.questionButton.textContent = "Ask";
  }

  private openErrorDetails(details: string): void {
    this.errorDetailsContent.textContent = details;
    this.errorDetailsModal.dataset.open = "true";
  }

  private closeErrorDetails(): void {
    this.errorDetailsModal.dataset.open = "false";
  }

  renderManualTranscriptFallback(): void {
    this.currentTranscript = [];
    this.currentChapters = [];
    this.transcriptTextarea.value = "";
    this.renderTranscriptView([], []);
    this.status.className = "ytobs-error";
    this.status.dataset.loading = "false";
    this.status.textContent =
      "Could not find the transcript automatically. If it is visible on the page, switch tabs or paste/edit it below and continue.";
    this.setActiveTab("transcript");
    this.transcriptTextarea.focus();
  }

  renderLoadingState(): void {
    this.currentMarkdown = "";
    this.currentTranscript = [];
    this.currentChapters = [];
    this.summaryContent.replaceChildren();
    this.questionAnswer.replaceChildren();
    const loading = document.createElement("div");
    loading.className = "ytobs-empty";
    loading.textContent = "Summary will appear here after the transcript is captured.";
    this.summaryContent.append(loading);
    this.transcriptTextarea.value = "";
    this.renderTranscriptView([], []);
    this.setActiveTab("transcript");
  }

  renderTranscriptTestingState(): void {
    this.currentTranscript = [];
    this.currentChapters = [];
    this.transcriptTextarea.value = "";
    this.renderTranscriptView([], []);
    this.currentMarkdown = "";
    this.summaryContent.replaceChildren();
    this.setSidebarStatus("Running frontend-only transcript test...");
    this.setActiveTab("transcript");
    this.setTranscriptLog([
      "[start] Frontend-only transcript test started.",
      "[info] No summary request will be sent during this test.",
    ]);
  }
}

export const sidebar = new SidebarController();
export { parseTimestampToSeconds };
