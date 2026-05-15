import { sidebar } from "./sidebar";
import {
  getCachedSummary,
  getSettings,
  hashOptions,
  saveCachedSummary,
} from "./storage";
import { extractTranscriptDetailed } from "./transcript";
import type {
  ExtensionMessage,
  QuestionRequest,
  QuestionResponse,
  SummaryOptions,
  SummaryRequest,
  SummaryResponse,
  TranscriptChapter,
  TranscriptSegment,
  VideoMetadata,
} from "./types";

const selectors = [
  "#top-level-buttons-computed",
  "#actions #top-level-buttons-computed",
  "ytd-menu-renderer #top-level-buttons-computed",
  "#below #actions",
];

let currentVideoId: string | null = null;
let summarizeButton: HTMLButtonElement | null = null;
let lastUrl = location.href;
let injectionInFlight = false;
let activeOperationId = 0;
let lastNavigationAt = Date.now();
let injectionBurstTimerIds: number[] = [];
let historyHooksInstalled = false;

type SummarizeOptions = {
  forceTranscriptRefresh?: boolean;
  skipSummaryCache?: boolean;
};

function getFallbackButtonHost(): HTMLElement {
  return document.body || document.documentElement;
}

function findActionsContainer(): Element | null {
  return (
    selectors
      .map((selector) => document.querySelector(selector))
      .find((element): element is Element => Boolean(element)) ?? null
  );
}

export function getCurrentVideoId(): string | null {
  return new URL(location.href).searchParams.get("v");
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function startVideoOperation(): number {
  activeOperationId += 1;
  return activeOperationId;
}

function isActiveVideoOperation(operationId: number, videoId: string): boolean {
  return operationId === activeOperationId && getCurrentVideoId() === videoId;
}

async function waitForNavigationSettle(operationId: number, videoId: string): Promise<boolean> {
  while (Date.now() - lastNavigationAt < 700) {
    if (!isActiveVideoOperation(operationId, videoId)) {
      return false;
    }
    await wait(50);
  }
  return isActiveVideoOperation(operationId, videoId);
}

function setButtonState(state: "idle" | "loading" | "done" | "error"): void {
  if (!summarizeButton) {
    return;
  }
  summarizeButton.dataset.state = state;
  summarizeButton.textContent =
    state === "loading"
      ? "Loading..."
      : state === "done"
        ? "Summarized"
        : state === "error"
          ? "Error"
          : "Summarize";
}

export async function waitForYouTubeActionsContainer(timeoutMs = 5000): Promise<Element> {
  const existing = findActionsContainer();
  if (existing) {
    return existing;
  }

  return new Promise((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      observer.disconnect();
      reject(new Error("Timed out waiting for YouTube actions container."));
    }, timeoutMs);

    const observer = new MutationObserver(() => {
      const found = findActionsContainer();
      if (found) {
        window.clearTimeout(timeoutId);
        observer.disconnect();
        resolve(found);
      }
    });

    observer.observe(document.body ?? document.documentElement, { childList: true, subtree: true });
  });
}

function createSummarizeButton(): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ytobs-summary-button";
  button.textContent = "Summarize";
  button.dataset.state = "idle";
  button.addEventListener("click", () => {
    void summarizeCurrentVideo();
  });
  return button;
}

function scheduleButtonInjectionBurst(): void {
  injectionBurstTimerIds.forEach((timerId) => window.clearTimeout(timerId));
  injectionBurstTimerIds = [0, 100, 250, 500, 900, 1600, 3000, 6000, 10000, 15000].map((delay) =>
    window.setTimeout(() => {
      syncWithNavigation();
    }, delay)
  );
}

function sendMessage<TResponse>(message: ExtensionMessage): Promise<TResponse> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response: TResponse) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

async function clearCapturedResponsesSafely(): Promise<void> {
  try {
    await sendMessage<{ ok?: boolean }>({ type: "CLEAR_PAGE_CAPTURED_RESPONSES" });
  } catch {
    // Capture cleanup is best-effort; video-id filtering still prevents stale transcripts.
  }
}

function formatSummaryForDisplay(summary: SummaryResponse): string {
  const usage = summary.usage?.totalTokens
    ? `\n\n---\n\n_Model: ${summary.model}. Tokens: ${summary.usage.totalTokens.toLocaleString()}._`
    : `\n\n---\n\n_Model: ${summary.model}._`;

  return `${summary.summaryMarkdown}${usage}`;
}

function formatAnswerForDisplay(question: string, answer: QuestionResponse): string {
  const usage = answer.usage?.totalTokens
    ? `\n\n---\n\n_Model: ${answer.model}. Tokens: ${answer.usage.totalTokens.toLocaleString()}._`
    : `\n\n---\n\n_Model: ${answer.model}._`;

  return [`# Question`, "", question, "", "# Answer", "", answer.answerMarkdown, usage].join("\n");
}

function buildLlmErrorDetails(
  mode: "summary" | "question",
  message: string,
  settings: Awaited<ReturnType<typeof getSettings>>
): string {
  const endpoint = settings.llmEndpointUrl || "(empty)";
  const endpointCandidates = endpoint.match(/https?:\/\/[^\s]+/gi) ?? [];
  const hasMultipleEndpoints = endpointCandidates.length > 1;
  const suggestedEndpoint = hasMultipleEndpoints
    ? endpointCandidates[endpointCandidates.length - 1]
    : endpoint;
  const provider = settings.llmEndpointType || "openai";
  const isNetworkFetchFailure = /Failed to fetch|NetworkError|ERR_|TypeError/i.test(message);
  const lines = [
    `Operation: ${mode === "summary" ? "Summarize video" : "Answer question"}`,
    `Provider: ${provider}`,
    `Endpoint: ${endpoint}`,
    `Model: ${settings.openaiModel || "(empty)"}`,
    `Original error: ${message}`,
    "",
    "Checks:",
    "1. Open extension options and click Save again after editing Endpoint URL.",
    "2. Verify Endpoint URL is a single URL (not two URLs accidentally concatenated).",
    "3. Confirm the endpoint is reachable and the API key is valid.",
  ];

  if (hasMultipleEndpoints) {
    lines.push(
      "",
      "Detected issue: multiple endpoint URLs were found in the saved value.",
      `Suggested endpoint: ${suggestedEndpoint}`
    );
  }

  if (provider === "azure") {
    lines.push(
      "4. For Azure AI Foundry OpenAI-compatible endpoints, use a URL like:",
      "   https://<resource>.services.ai.azure.com/openai/v1/chat/completions",
      "5. Use the deployment name in Model name (for example gpt-5.4-mini)."
    );
  } else {
    lines.push(
      "4. For OpenAI, the endpoint is typically:",
      "   https://api.openai.com/v1/responses"
    );
  }

  if (isNetworkFetchFailure) {
    lines.push(
      "",
      "This looks like a network/CORS/blocking failure before any API JSON error was returned.",
      "If this happens on corporate networks, check firewall/proxy rules for the endpoint host."
    );
  }

  return lines.join("\n");
}

async function requestSummary(
  video: VideoMetadata,
  transcript: TranscriptSegment[],
  options: SummaryOptions
): Promise<SummaryResponse> {
  const request: SummaryRequest = {
    video,
    transcript,
    options,
  };
  const response = await sendMessage<SummaryResponse & { error?: { message?: string } }>({
    type: "SUMMARIZE_VIDEO",
    payload: request,
  });

  if (response.error) {
    throw new Error(response.error.message || "LLM summarization failed.");
  }

  return response;
}

async function requestQuestionAnswer(
  video: VideoMetadata,
  transcript: TranscriptSegment[],
  options: SummaryOptions,
  question: string
): Promise<QuestionResponse> {
  const request: QuestionRequest = {
    video,
    transcript,
    options,
    question,
  };
  const response = await sendMessage<QuestionResponse & { error?: { message?: string } }>({
    type: "ASK_VIDEO_QUESTION",
    payload: request,
  });

  if (response.error) {
    throw new Error(response.error.message || "LLM question answering failed.");
  }

  return response;
}

async function mountFallbackButton(reason: string): Promise<void> {
  const host = getFallbackButtonHost();
  const existing = document.querySelector(".ytobs-summary-button.ytobs-summary-button-floating");
  if (existing instanceof HTMLButtonElement) {
    summarizeButton = existing;
    return;
  }

  if (!host) {
    return;
  }

  summarizeButton = createSummarizeButton();
  summarizeButton.classList.add("ytobs-summary-button-floating");
  host.append(summarizeButton);
  console.warn("[youtube-summary] Button fallback used:", reason);
}

function getVideoMetadata(): VideoMetadata {
  const videoId = getCurrentVideoId();
  if (!videoId) {
    throw new Error("Could not determine the current video ID.");
  }

  const title =
    document.querySelector("h1 ytd-watch-metadata")?.textContent?.trim() ||
    document.querySelector("h1")?.textContent?.trim() ||
    document.title.replace(" - YouTube", "").trim() ||
    "Untitled video";

  const channelName =
    document.querySelector("#owner #channel-name a")?.textContent?.trim() ??
    document.querySelector("ytd-channel-name a")?.textContent?.trim() ??
    null;

  const durationText =
    (document.querySelector(".ytp-time-duration")?.textContent ?? "").trim() || null;

  return {
    videoId,
    title,
    url: location.href,
    channelName,
    durationText,
  };
}

function parseClockToSeconds(value: string): number | null {
  const parts = value.trim().split(":").map(Number);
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

function extractVideoChapters(): TranscriptChapter[] {
  const seen = new Set<number>();
  const chapters: TranscriptChapter[] = [];
  const chapterItems = Array.from(
    document.querySelectorAll(
      "ytd-macro-markers-list-item-renderer, ytd-chapter-renderer, ytd-engagement-panel-section-list-renderer ytd-marker"
    )
  );

  for (const item of chapterItems) {
    const fullText = (item.textContent ?? "").replace(/\s+/g, " ").trim();
    const timeMatch = fullText.match(/((?:\d{1,2}:)?\d{1,2}:\d{2})/);
    if (!timeMatch) {
      continue;
    }

    const timeText = timeMatch[1];
    const startSeconds = parseClockToSeconds(timeText);
    if (startSeconds === null || seen.has(startSeconds)) {
      continue;
    }

    const titleCandidate = fullText
      .replace(timeText, "")
      .replace(/^[-–:\s]+/, "")
      .trim();
    const title = titleCandidate || `Chapter ${chapters.length + 1}`;
    chapters.push({ title, startSeconds, timeText });
    seen.add(startSeconds);
  }

  if (!chapters.length) {
    const description =
      document.querySelector("#description-inline-expander")?.textContent ??
      document.querySelector("#description")?.textContent ??
      "";
    for (const line of description.replace(/\r/g, "").split("\n")) {
      const match = line.trim().match(/^((?:\d{1,2}:)?\d{1,2}:\d{2})\s+(.+)$/);
      if (!match) {
        continue;
      }
      const startSeconds = parseClockToSeconds(match[1]);
      if (startSeconds === null || seen.has(startSeconds)) {
        continue;
      }
      chapters.push({
        timeText: match[1],
        startSeconds,
        title: match[2].trim(),
      });
      seen.add(startSeconds);
    }
  }

  return chapters.sort((left, right) => left.startSeconds - right.startSeconds);
}

async function summarizeCurrentVideo(transcriptOverride?: TranscriptSegment[]): Promise<void> {
  return summarizeCurrentVideoWithOptions(transcriptOverride);
}

async function summarizeCurrentVideoWithOptions(
  transcriptOverride?: TranscriptSegment[],
  summarizeOptions: SummarizeOptions = {}
): Promise<void> {
  const videoId = getCurrentVideoId();
  if (!videoId) {
    sidebar.renderError("This page does not look like a YouTube watch page.");
    setButtonState("error");
    return;
  }

  const operationId = startVideoOperation();

  sidebar.openSidebar();
  sidebar.setSidebarStatus(
    summarizeOptions.forceTranscriptRefresh ? "Retrying transcript extraction..." : "Loading transcript..."
  );
  sidebar.renderLoadingState();
  setButtonState("loading");

  if (summarizeOptions.forceTranscriptRefresh && !transcriptOverride) {
    await clearCapturedResponsesSafely();
  }

  if (!transcriptOverride && !(await waitForNavigationSettle(operationId, videoId))) {
    return;
  }

  const video = getVideoMetadata();
  const settings = await getSettings();
  if (!isActiveVideoOperation(operationId, videoId)) {
    return;
  }

  const options: SummaryOptions = {
    style: settings.summaryStyle,
    language: settings.language,
    includeTimestamps: settings.includeTimestamps,
  };
  const chapters = extractVideoChapters();
  const optionsHash = hashOptions({ ...options, model: settings.openaiModel });

  const transcriptResult = transcriptOverride
    ? {
        segments: transcriptOverride,
        source: "manual",
        attemptedSources: ["manual"],
        logs: ["[manual] Using the transcript provided in the panel."],
      }
    : await extractTranscriptDetailed(videoId);
  if (!isActiveVideoOperation(operationId, videoId)) {
    return;
  }

  const transcript = transcriptResult.segments;
  sidebar.setTranscriptLog(transcriptResult.logs);

  if (!transcript.length) {
    sidebar.renderManualTranscriptFallback();
    setButtonState("error");
    return;
  }

  sidebar.setTranscript(transcript, transcriptOverride ? "manual" : "auto", chapters);

  const cachedSummary =
    settings.cacheEnabled && !transcriptOverride && !summarizeOptions.skipSummaryCache
      ? await getCachedSummary(videoId, optionsHash)
      : null;
  if (!isActiveVideoOperation(operationId, videoId)) {
    return;
  }
  if (cachedSummary) {
    sidebar.renderSummary(cachedSummary.summaryMarkdown);
    setButtonState("done");
    return;
  }

  if (!settings.openaiApiKey) {
    sidebar.renderNotice(
      [
        "# OpenAI API key needed",
        "",
        `Captured ${transcript.length} transcript segment(s).`,
        "",
        "Open the extension options, add your OpenAI API key, then retry summarization. The transcript remains editable in the Transcript tab.",
      ].join("\n")
    );
    sidebar.renderError("Add your OpenAI API key in the extension options before summarizing.");
    setButtonState("error");
    return;
  }

  sidebar.setSidebarStatus("Summarizing transcript...");
  sidebar.renderSummaryLoading("Creating summary...");
  try {
    const summary = await requestSummary(video, transcript, options);
    if (!isActiveVideoOperation(operationId, videoId)) {
      return;
    }
    const summaryMarkdown = formatSummaryForDisplay(summary);
    sidebar.renderSummary(summaryMarkdown);
    if (settings.cacheEnabled && !transcriptOverride) {
      await saveCachedSummary({
        videoId,
        optionsHash,
        summaryMarkdown,
        createdAt: new Date().toISOString(),
        title: video.title,
      });
    }
    if (!isActiveVideoOperation(operationId, videoId)) {
      return;
    }
    setButtonState("done");
  } catch (error) {
    if (!isActiveVideoOperation(operationId, videoId)) {
      return;
    }
    const message = error instanceof Error ? error.message : "LLM summarization failed.";
    const details = buildLlmErrorDetails("summary", message, settings);
    const headline = /Failed to fetch|NetworkError|ERR_|TypeError/i.test(message)
      ? "Could not reach the configured LLM endpoint."
      : message;
    sidebar.renderError(headline, details);
    setButtonState("error");
  }
}

async function answerTranscriptQuestion(question: string, transcript: TranscriptSegment[]): Promise<void> {
  const videoId = getCurrentVideoId();
  if (!videoId) {
    sidebar.renderError("This page does not look like a YouTube watch page.");
    return;
  }
  if (!transcript.length) {
    sidebar.renderError("Load or paste a transcript before asking a question.");
    sidebar.setActiveTab("transcript");
    return;
  }

  const operationId = startVideoOperation();
  const settings = await getSettings();
  if (!isActiveVideoOperation(operationId, videoId)) {
    return;
  }
  if (!settings.openaiApiKey) {
    sidebar.renderError("Add your OpenAI API key in the extension options before asking questions.");
    return;
  }

  const video = getVideoMetadata();
  const options: SummaryOptions = {
    style: settings.summaryStyle,
    language: settings.language,
    includeTimestamps: settings.includeTimestamps,
  };

  sidebar.renderQuestionLoading(question);
  try {
    const answer = await requestQuestionAnswer(video, transcript, options, question);
    if (!isActiveVideoOperation(operationId, videoId)) {
      return;
    }
    sidebar.renderQuestionAnswer(formatAnswerForDisplay(question, answer));
  } catch (error) {
    if (!isActiveVideoOperation(operationId, videoId)) {
      return;
    }
    const message = error instanceof Error ? error.message : "LLM question answering failed.";
    const details = buildLlmErrorDetails("question", message, settings);
    const headline = /Failed to fetch|NetworkError|ERR_|TypeError/i.test(message)
      ? "Could not reach the configured LLM endpoint."
      : message;
    sidebar.renderError(headline, details);
  }
}

async function testTranscriptOnly(): Promise<void> {
  const videoId = getCurrentVideoId();
  if (!videoId) {
    sidebar.renderError("This page does not look like a YouTube watch page.");
    return;
  }

  const operationId = startVideoOperation();
  const video = getVideoMetadata();
  sidebar.openSidebar();
  sidebar.renderTranscriptTestingState();

  if (!(await waitForNavigationSettle(operationId, videoId))) {
    return;
  }

  const transcriptResult = await extractTranscriptDetailed(videoId);
  if (!isActiveVideoOperation(operationId, videoId)) {
    return;
  }
  sidebar.setTranscriptLog([
    `[video] ${video.title}`,
    `[video_id] ${video.videoId}`,
    ...transcriptResult.logs,
    `[result] source=${transcriptResult.source} attempted=${transcriptResult.attemptedSources.join(", ")}`,
    `[result] segments=${transcriptResult.segments.length} chars=${transcriptResult.segments.reduce((sum, segment) => sum + segment.text.length, 0)}`,
  ]);

  if (!transcriptResult.segments.length) {
    sidebar.renderManualTranscriptFallback();
    return;
  }

  sidebar.setTranscript(transcriptResult.segments, "auto", extractVideoChapters());
  sidebar.setSidebarStatus(`Transcript test succeeded via ${transcriptResult.source}. No summary request was sent.`);
}

export async function injectSummarizeButton(): Promise<void> {
  const videoId = getCurrentVideoId();
  if (!videoId || injectionInFlight) {
    return;
  }

  injectionInFlight = true;
  try {
    if (!summarizeButton?.isConnected) {
      await mountFallbackButton("Watch page detected before YouTube action bar was ready.");
      currentVideoId = videoId;
    }

    const container = findActionsContainer();
    if (!container) {
      currentVideoId = videoId;
      return;
    }

    const existing = container.querySelector(".ytobs-summary-button") as HTMLButtonElement | null;
    if (existing) {
      summarizeButton = existing;
      summarizeButton.classList.remove("ytobs-summary-button-floating");
      currentVideoId = videoId;
      return;
    }

    if (
      videoId === currentVideoId &&
      summarizeButton?.isConnected &&
      container.contains(summarizeButton)
    ) {
      return;
    }

    if (!summarizeButton || !summarizeButton.isConnected) {
      summarizeButton = createSummarizeButton();
    }
    summarizeButton.classList.remove("ytobs-summary-button-floating");
    container.append(summarizeButton);
    currentVideoId = videoId;
  } finally {
    injectionInFlight = false;
  }
}

function resetForNewVideo(): void {
  activeOperationId += 1;
  lastNavigationAt = Date.now();
  currentVideoId = null;
  summarizeButton?.remove();
  summarizeButton = null;
  sidebar.resetForVideo();
  sidebar.closeSidebar();
  void clearCapturedResponsesSafely();
  scheduleButtonInjectionBurst();
}

function syncWithNavigation(): void {
  const nextUrl = location.href;
  const nextVideoId = getCurrentVideoId();
  const container = findActionsContainer();
  const nativeButtonMissing = container ? !container.querySelector(".ytobs-summary-button") : false;
  const buttonMissing = !summarizeButton?.isConnected;

  if (nextUrl !== lastUrl) {
    lastUrl = nextUrl;
    resetForNewVideo();
    return;
  }

  if (!nextVideoId && summarizeButton?.isConnected) {
    summarizeButton.remove();
    summarizeButton = null;
    currentVideoId = null;
    return;
  }

  if (
    nextVideoId &&
    (nextVideoId !== currentVideoId ||
      buttonMissing ||
      nativeButtonMissing ||
      (container && summarizeButton?.isConnected && !container.contains(summarizeButton)))
  ) {
    if (buttonMissing) {
      summarizeButton = null;
    }
    void injectSummarizeButtonSafely();
  }
}

async function injectSummarizeButtonSafely(): Promise<void> {
  try {
    await injectSummarizeButton();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown injection error.";
    await mountFallbackButton(message);
  }
}

export function observeYouTubeNavigation(): void {
  installHistoryNavigationHooks();
  const mutationObserver = new MutationObserver(() => {
    syncWithNavigation();
  });

  mutationObserver.observe(document.body ?? document.documentElement, {
    childList: true,
    subtree: true,
  });

  document.addEventListener("yt-navigate-finish", () => {
    lastNavigationAt = Date.now();
    syncWithNavigation();
    scheduleButtonInjectionBurst();
  });

  document.addEventListener("yt-page-data-updated", () => {
    syncWithNavigation();
    scheduleButtonInjectionBurst();
  });

  window.setInterval(() => {
    syncWithNavigation();
  }, 800);
}

function installHistoryNavigationHooks(): void {
  if (historyHooksInstalled) {
    return;
  }

  historyHooksInstalled = true;
  const notifyNavigation = () => {
    window.setTimeout(() => {
      lastNavigationAt = Date.now();
      syncWithNavigation();
      scheduleButtonInjectionBurst();
    }, 0);
  };

  const originalPushState = history.pushState;
  const originalReplaceState = history.replaceState;

  history.pushState = function patchedPushState(...args: Parameters<History["pushState"]>) {
    const result = originalPushState.apply(this, args);
    notifyNavigation();
    return result;
  };

  history.replaceState = function patchedReplaceState(...args: Parameters<History["replaceState"]>) {
    const result = originalReplaceState.apply(this, args);
    notifyNavigation();
    return result;
  };

  window.addEventListener("popstate", notifyNavigation);
  window.addEventListener("pageshow", notifyNavigation);
  document.addEventListener("readystatechange", notifyNavigation);
}

sidebar.setManualSubmitHandler((segments) => {
  void summarizeCurrentVideo(segments);
});

sidebar.setTranscriptTestHandler(() => {
  void testTranscriptOnly();
});

sidebar.setQuestionSubmitHandler((question, segments) => {
  void answerTranscriptQuestion(question, segments);
});

scheduleButtonInjectionBurst();
observeYouTubeNavigation();
