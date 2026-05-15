import { defaultSettings, getSettings } from "./storage";
import type {
  CaptionTrack,
  CapturedPageResponse,
  ExtensionMessage,
  QuestionRequest,
  QuestionResponse,
  SummaryOptions,
  SummaryRequest,
  SummaryResponse,
  TranscriptSegment,
  VideoMetadata,
} from "./types";

type OpenAIResponseData = {
  id?: string;
  error?: { message?: string };
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
};

type EndpointApiKind = "responses" | "chat_completions";

type TranscriptContext = {
  previousResponseId: string;
  updatedAt: number;
};

const transcriptContexts = new Map<string, TranscriptContext>();
const MAX_TRANSCRIPT_CONTEXTS = 20;

function timeoutSignal(timeoutMs: number): AbortSignal {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
}

function readStorageKey<T>(key: string): Promise<T | undefined> {
  return new Promise((resolve) => {
    chrome.storage.local.get([key], (result) => resolve(result[key] as T | undefined));
  });
}

function writeStorageValues(values: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(values, () => {
      if (chrome.runtime.lastError) {
        reject(chrome.runtime.lastError);
        return;
      }

      resolve();
    });
  });
}

function transcriptToPromptText(transcript: TranscriptSegment[], includeTimestamps: boolean): string {
  return transcript
    .map((segment) => {
      const prefix = includeTimestamps && segment.timeText ? `[${segment.timeText}] ` : "";
      return `${prefix}${segment.text}`;
    })
    .join("\n");
}

function stableHash(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function transcriptContextKey(request: Pick<QuestionRequest, "video" | "transcript" | "options">): string {
  const transcriptHash = stableHash(transcriptToPromptText(request.transcript, true));
  return [
    request.video.videoId,
    transcriptHash,
    request.options.style,
    request.options.language,
    request.options.includeTimestamps ? "timestamps" : "plain",
  ].join(":");
}

function rememberTranscriptContext(key: string, responseId?: string): void {
  if (!responseId) {
    return;
  }

  transcriptContexts.set(key, {
    previousResponseId: responseId,
    updatedAt: Date.now(),
  });

  if (transcriptContexts.size <= MAX_TRANSCRIPT_CONTEXTS) {
    return;
  }

  const oldest = [...transcriptContexts.entries()].sort(
    (left, right) => left[1].updatedAt - right[1].updatedAt
  )[0]?.[0];
  if (oldest) {
    transcriptContexts.delete(oldest);
  }
}

function summaryStyleInstruction(style: SummaryOptions["style"]): string {
  if (style === "concise") {
    return "Write a concise summary with a short overview and the most important takeaways.";
  }
  if (style === "detailed") {
    return "Write a detailed but readable summary with sections, important details, and key takeaways.";
  }
  return "Write a standard summary with a clear overview, key points, and a short takeaway section.";
}

function answerDetailInstruction(style: SummaryOptions["style"]): string {
  if (style === "concise") {
    return "Answer briefly in one or two short paragraphs.";
  }
  if (style === "detailed") {
    return "Answer in detail with supporting transcript evidence and useful timestamps when available.";
  }
  return "Answer with a balanced level of detail and include the relevant transcript evidence when useful.";
}

function buildSummaryInput(video: VideoMetadata, transcript: TranscriptSegment[], options: SummaryOptions): string {
  return [
    `Video title: ${video.title}`,
    `Channel: ${video.channelName ?? "Unknown"}`,
    `Duration: ${video.durationText ?? "Unknown"}`,
    `URL: ${video.url}`,
    `Requested language: ${options.language}`,
    `Summary style: ${options.style}`,
    `Include timestamps where useful: ${options.includeTimestamps ? "yes" : "no"}`,
    "",
    "Transcript:",
    transcriptToPromptText(transcript, options.includeTimestamps),
  ].join("\n");
}

function buildQuestionInput(request: QuestionRequest): string {
  return [
    "Question:",
    request.question,
    "",
    "Transcript text:",
    transcriptToPromptText(request.transcript, request.options.includeTimestamps),
  ].join("\n");
}

function buildQuestionFollowUpInput(question: string): string {
  return ["Question:", question].join("\n");
}

function extractOutputText(data: unknown): string {
  const response = data as {
    output_text?: unknown;
    output?: Array<{
      content?: Array<{
        type?: string;
        text?: string;
      }>;
    }>;
  };

  const chatResponse = data as {
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; text?: string }>;
      };
    }>;
  };

  if (typeof response.output_text === "string" && response.output_text.trim()) {
    return response.output_text;
  }

  const firstMessageContent = chatResponse.choices?.[0]?.message?.content;
  if (typeof firstMessageContent === "string" && firstMessageContent.trim()) {
    return firstMessageContent;
  }
  if (Array.isArray(firstMessageContent)) {
    return firstMessageContent
      .map((item) => item.text ?? "")
      .join("")
      .trim();
  }

  return (response.output ?? [])
    .flatMap((item) => item.content ?? [])
    .map((content) => (content.type === "output_text" ? content.text ?? "" : ""))
    .join("")
    .trim();
}

async function readJsonResponse(response: Response): Promise<{
  id?: string;
  error?: { message?: string };
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
  };
}> {
  const text = await response.text();
  if (!text.trim()) {
    return {};
  }

  try {
    return JSON.parse(text) as OpenAIResponseData;
  } catch {
    const preview = text.slice(0, 500).replace(/\s+/g, " ").trim();
    return {
      error: {
        message: `LLM API returned a non-JSON response with status ${response.status}.${preview ? ` Response preview: ${preview}` : ""}`,
      },
    };
  }
}

function buildEndpointConfig(settings: Awaited<ReturnType<typeof getSettings>>) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  let url = settings.llmEndpointUrl || defaultSettings.llmEndpointUrl;
  const endpointType = settings.llmEndpointType || defaultSettings.llmEndpointType;
  const apiKind: EndpointApiKind = /\/chat\/completions(?:\?|$)/i.test(url)
    ? "chat_completions"
    : "responses";

  if (endpointType === "azure" && settings.azureDeploymentName) {
    // Azure OpenAI uses api-key header
    headers["api-key"] = settings.openaiApiKey;
    // Replace {deployment} placeholder with deployment name or model name.
    url = url.replace("{deployment}", settings.azureDeploymentName || settings.openaiModel);
  } else if (endpointType === "azure") {
    headers["api-key"] = settings.openaiApiKey;
    url = url.replace("{deployment}", settings.openaiModel);
  } else {
    // Standard OpenAI format
    headers["Authorization"] = `Bearer ${settings.openaiApiKey}`;
  }

  return { url, headers, apiKind };
}

function mapUsage(usage?: OpenAIResponseData["usage"]): {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
} | undefined {
  if (!usage) {
    return undefined;
  }

  return {
    inputTokens: usage.input_tokens ?? usage.prompt_tokens,
    outputTokens: usage.output_tokens ?? usage.completion_tokens,
    totalTokens: usage.total_tokens,
  };
}

async function summarizeWithOpenAI(request: SummaryRequest): Promise<SummaryResponse> {
  const settings = { ...defaultSettings, ...(await getSettings()) };
  if (!settings.openaiApiKey) {
    throw new Error("Add your API key in the extension options before summarizing.");
  }

  const { url, headers, apiKind } = buildEndpointConfig(settings);
  const instructions = [
    "You summarize YouTube transcripts for a user.",
    "Use the transcript as the source of truth. Do not invent facts.",
    summaryStyleInstruction(request.options.style),
    `Write the summary in ${request.options.language || "English"}.`,
    request.options.includeTimestamps
      ? "Include useful timestamps from the transcript when they support navigation."
      : "Do not include timestamps unless absolutely necessary.",
  ].join(" ");
  const summaryInput = buildSummaryInput(request.video, request.transcript, request.options);
  const body =
    apiKind === "chat_completions"
      ? {
          model: settings.openaiModel || defaultSettings.openaiModel,
          store: true,
          messages: [
            { role: "system", content: instructions },
            { role: "user", content: summaryInput },
          ],
        }
      : {
          model: settings.openaiModel || defaultSettings.openaiModel,
          store: true,
          prompt_cache_key: `summary:${request.video.videoId}`,
          instructions,
          input: summaryInput,
        };

  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: timeoutSignal(300000),
  });

  const data = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(data.error?.message || "LLM API request failed.");
  }

  const summaryMarkdown = extractOutputText(data);
  if (!summaryMarkdown) {
    throw new Error("LLM API returned an empty summary.");
  }

  rememberTranscriptContext(transcriptContextKey(request), data.id);

  return {
    videoId: request.video.videoId,
    summaryMarkdown,
    model: settings.openaiModel || defaultSettings.openaiModel,
    usage: mapUsage(data.usage),
  };
}

async function answerQuestionWithOpenAI(request: QuestionRequest): Promise<QuestionResponse> {
  const settings = { ...defaultSettings, ...(await getSettings()) };
  if (!settings.openaiApiKey) {
    throw new Error("Add your API key in the extension options before asking questions.");
  }

  const contextKey = transcriptContextKey(request);
  const existingContext = transcriptContexts.get(contextKey);
  const model = settings.openaiModel || defaultSettings.openaiModel;
  const { url, headers, apiKind } = buildEndpointConfig(settings);

  const makeRequestBody = (previousResponseId?: string): Record<string, unknown> => {
    const instructions = [
      "Answer the user's question using only the transcript text already provided in this conversation.",
      "Do not use outside knowledge, video metadata, guesses, or assumptions.",
      "If the transcript does not contain enough information, say: The transcript does not say.",
      answerDetailInstruction(request.options.style),
      `Write the answer in ${request.options.language || "English"}.`,
    ].join(" ");

    if (apiKind === "chat_completions") {
      return {
        model,
        store: true,
        messages: [
          { role: "system", content: instructions },
          { role: "user", content: buildQuestionInput(request) },
        ],
      };
    }

    return {
      model,
      store: true,
      prompt_cache_key: `qa:${request.video.videoId}`,
      ...(previousResponseId ? { previous_response_id: previousResponseId } : {}),
      instructions,
      input: previousResponseId ? buildQuestionFollowUpInput(request.question) : buildQuestionInput(request),
    };
  };

  const sendQuestionRequest = async (previousResponseId?: string): Promise<Response> =>
    fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(makeRequestBody(previousResponseId)),
      signal: timeoutSignal(300000),
    });

  const canUsePreviousContext = apiKind === "responses";
  let response = await sendQuestionRequest(
    canUsePreviousContext ? existingContext?.previousResponseId : undefined
  );
  let data = await readJsonResponse(response);

  if (!response.ok && existingContext && canUsePreviousContext) {
    transcriptContexts.delete(contextKey);
    response = await sendQuestionRequest();
    data = await readJsonResponse(response);
  }

  if (!response.ok) {
    throw new Error(data.error?.message || "LLM API question answering failed.");
  }

  const answerMarkdown = extractOutputText(data);
  if (!answerMarkdown) {
    throw new Error("LLM API returned an empty answer.");
  }

  rememberTranscriptContext(contextKey, data.id);

  return {
    videoId: request.video.videoId,
    answerMarkdown,
    model,
    usage: mapUsage(data.usage),
  };
}

async function readCaptionTracksFromPage(tabId: number, videoId?: string): Promise<CaptionTrack[]> {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [videoId],
    func: (expectedVideoId?: string) => {
      const pageVideoId = new URL(location.href).searchParams.get("v");
      if (expectedVideoId && pageVideoId && pageVideoId !== expectedVideoId) {
        return [];
      }

      const extractTracks = (player: unknown): unknown[] => {
        const tracks = (
          player as {
            captions?: {
              playerCaptionsTracklistRenderer?: {
                captionTracks?: unknown[];
              };
            };
          } | null
        )?.captions?.playerCaptionsTracklistRenderer?.captionTracks;

        return Array.isArray(tracks) ? tracks : [];
      };

      const filterTracksForVideo = (tracks: unknown[]): unknown[] => {
        return tracks.filter((track) => {
          const baseUrl = (track as { baseUrl?: unknown })?.baseUrl;
          if (typeof baseUrl !== "string") {
            return false;
          }
          try {
            const parsed = new URL(baseUrl.replace(/\\u0026/g, "&"), location.href);
            const trackVideoId = parsed.searchParams.get("v");
            return (
              parsed.hostname === "www.youtube.com" &&
              parsed.pathname === "/api/timedtext" &&
              (!expectedVideoId || trackVideoId === expectedVideoId)
            );
          } catch {
            return false;
          }
        });
      };

      const readBalancedJson = (text: string, startIndex: number): string | null => {
        const opener = text[startIndex];
        const closer = opener === "[" ? "]" : opener === "{" ? "}" : null;
        if (!closer) {
          return null;
        }

        let depth = 0;
        let inString = false;
        let escaped = false;
        for (let index = startIndex; index < text.length; index += 1) {
          const char = text[index];
          if (inString) {
            if (escaped) {
              escaped = false;
            } else if (char === "\\") {
              escaped = true;
            } else if (char === '"') {
              inString = false;
            }
            continue;
          }

          if (char === '"') {
            inString = true;
            continue;
          }
          if (char === opener) {
            depth += 1;
          } else if (char === closer) {
            depth -= 1;
            if (depth === 0) {
              return text.slice(startIndex, index + 1);
            }
          }
        }

        return null;
      };

      const moviePlayer = document.querySelector("#movie_player") as
        | { getPlayerResponse?: () => unknown }
        | null;
      const players: unknown[] = [
        moviePlayer?.getPlayerResponse?.(),
        (globalThis as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse,
        (globalThis as { ytplayer?: { bootstrapPlayerResponse?: unknown } }).ytplayer
          ?.bootstrapPlayerResponse,
      ];

      for (const player of players) {
        const tracks = filterTracksForVideo(extractTracks(player));
        if (tracks.length) {
          return tracks;
        }
      }

      for (const script of Array.from(document.scripts)) {
        const text = script.textContent ?? "";
        const marker = "ytInitialPlayerResponse";
        const markerIndex = text.indexOf(marker);
        if (markerIndex === -1) {
          continue;
        }

        const objectStart = text.indexOf("{", markerIndex + marker.length);
        if (objectStart === -1) {
          continue;
        }

        const jsonText = readBalancedJson(text, objectStart);
        if (!jsonText) {
          continue;
        }

        try {
          const tracks = filterTracksForVideo(extractTracks(JSON.parse(jsonText)));
          if (tracks.length) {
            return tracks;
          }
        } catch {
          // Keep checking other script blocks.
        }
      }

      return [];
    },
  });

  return Array.isArray(result) ? (result as CaptionTrack[]) : [];
}

async function fetchCaptionTracksFromPage(
  tabId: number,
  urls: string[]
): Promise<
  Array<{
    url: string;
    ok: boolean;
    status: number;
    contentType: string;
    text: string;
  }>
> {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [urls],
    func: async (candidateUrls: string[]) => {
      const attempts: Array<{
        url: string;
        ok: boolean;
        status: number;
        contentType: string;
        text: string;
      }> = [];

      for (const url of candidateUrls) {
        try {
          const response = await fetch(url, {
            credentials: "include",
          });
          const text = await response.text();
          attempts.push({
            url,
            ok: response.ok,
            status: response.status,
            contentType: response.headers.get("content-type") ?? "",
            text,
          });
        } catch (error) {
          attempts.push({
            url,
            ok: false,
            status: 0,
            contentType: "",
            text: error instanceof Error ? error.message : "Unknown fetch error",
          });
        }
      }

      return attempts;
    },
  });

  return Array.isArray(result)
    ? (result as Array<{
        url: string;
        ok: boolean;
        status: number;
        contentType: string;
        text: string;
      }>)
    : [];
}

async function readTimedTextUrlsFromPage(tabId: number, videoId?: string): Promise<string[]> {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [videoId],
    func: (expectedVideoId?: string) => {
      const urls = new Set<string>();
      const pageVideoId = new URL(location.href).searchParams.get("v");
      if (expectedVideoId && pageVideoId && pageVideoId !== expectedVideoId) {
        return [];
      }

      for (const entry of performance.getEntriesByType("resource")) {
        const url = entry.name;
        if (url.includes("/api/timedtext")) {
          urls.add(url);
        }
      }

      for (const script of Array.from(document.scripts)) {
        const text = script.textContent ?? "";
        let searchFrom = 0;
        while (true) {
          const index = text.indexOf("https://www.youtube.com/api/timedtext", searchFrom);
          if (index === -1) {
            break;
          }

          const terminators = ['"', "'", "\\\\", "<"];
          const endCandidates = terminators
            .map((terminator) => text.indexOf(terminator, index + 1))
            .filter((candidate) => candidate > index);
          const end = endCandidates.length ? Math.min(...endCandidates) : text.length;
          urls.add(text.slice(index, end).replace(/\\u0026/g, "&"));
          searchFrom = end + 1;
        }
      }

      return Array.from(urls).filter((url) => {
        try {
          const parsed = new URL(url);
          const timedTextForExpectedVideo =
            !expectedVideoId || parsed.searchParams.get("v") === expectedVideoId;
          return (
            parsed.hostname === "www.youtube.com" &&
            parsed.pathname === "/api/timedtext" &&
            timedTextForExpectedVideo
          );
        } catch {
          return false;
        }
      });
    },
  });

  return Array.isArray(result) ? (result as string[]) : [];
}

async function readCapturedResponsesFromPage(tabId: number, videoId?: string): Promise<CapturedPageResponse[]> {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [videoId],
    func: (expectedVideoId?: string) => {
      const pageVideoId = new URL(location.href).searchParams.get("v");
      if (expectedVideoId && pageVideoId && pageVideoId !== expectedVideoId) {
        return [];
      }

      const capture = (globalThis as {
        __ytobsSubtitleCapture?: {
          getRecords?: (videoId?: string) => unknown;
        };
      }).__ytobsSubtitleCapture;

      if (typeof capture?.getRecords !== "function") {
        return [];
      }

      const records = capture.getRecords(expectedVideoId);
      if (!Array.isArray(records)) {
        return [];
      }

      return records
        .filter((record): record is Record<string, unknown> => Boolean(record) && typeof record === "object")
        .map((record) => ({
          kind:
            record.kind === "timedtext" ||
            record.kind === "innertube_transcript" ||
            record.kind === "innertube_player"
              ? record.kind
              : "unknown",
          videoId: typeof record.videoId === "string" ? record.videoId : null,
          url: typeof record.url === "string" ? record.url : "",
          method: typeof record.method === "string" ? record.method : "GET",
          status: typeof record.status === "number" ? record.status : null,
          ok: Boolean(record.ok),
          contentType: typeof record.contentType === "string" ? record.contentType : "",
          text: typeof record.text === "string" ? record.text : "",
          requestBody: typeof record.requestBody === "string" ? record.requestBody : undefined,
          capturedAt: typeof record.capturedAt === "number" ? record.capturedAt : 0,
        }));
    },
  });

  return Array.isArray(result) ? (result as CapturedPageResponse[]) : [];
}

async function clearCapturedResponsesFromPage(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: () => {
      const capture = (globalThis as {
        __ytobsSubtitleCapture?: {
          clearRecords?: () => void;
        };
      }).__ytobsSubtitleCapture;

      capture?.clearRecords?.();
    },
  });
}

function parseInnertubeTimestamp(value: string): number | null {
  const parts = value.split(":").map(Number);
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

function parseSegmentsFromInnertubeResponse(data: unknown): TranscriptSegment[] {
  const found: TranscriptSegment[] = [];

  const visit = (value: unknown): void => {
    if (!value) {
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item);
      }
      return;
    }
    if (typeof value !== "object") {
      return;
    }

    const record = value as Record<string, unknown>;
    const renderer = record.transcriptSegmentRenderer as
      | {
          snippet?: { runs?: Array<{ text?: string }> };
          startTimeText?: { simpleText?: string };
        }
      | undefined;

    if (renderer) {
      const text = (renderer.snippet?.runs ?? [])
        .map((run) => run.text ?? "")
        .join("")
        .replace(/\s+/g, " ")
        .trim();
      const timeText = renderer.startTimeText?.simpleText?.trim() ?? null;
      if (text) {
        found.push({
          startSeconds: timeText ? parseInnertubeTimestamp(timeText) : null,
          timeText,
          text,
        });
      }
    }

    for (const child of Object.values(record)) {
      visit(child);
    }
  };

  visit(data);
  return found;
}

async function fetchTranscriptViaInnertube(
  tabId: number,
  videoId?: string
): Promise<{
  ok: boolean;
  logs: string[];
  segments: Array<{ startSeconds: number | null; timeText: string | null; text: string }>;
}> {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [videoId],
    func: (expectedVideoId?: string) => {
      const logs: string[] = [];
      const pageVideoId = new URL(location.href).searchParams.get("v");
      if (expectedVideoId && pageVideoId && pageVideoId !== expectedVideoId) {
        logs.push(
          `[innertube] Skipping because the page video changed from ${expectedVideoId} to ${pageVideoId}.`
        );
        return { ok: false, logs, apiKey: null, context: null, visitorData: null, transcriptParams: [] };
      }

      const root = globalThis as {
        ytcfg?: { get?: (key: string) => unknown; data_?: Record<string, unknown> };
        ytInitialData?: unknown;
      };

      const getCfg = (key: string): unknown => {
        try {
          if (typeof root.ytcfg?.get === "function") {
            return root.ytcfg.get(key);
          }
        } catch {
          // Ignore config getter failures.
        }
        return root.ytcfg?.data_?.[key];
      };

      const apiKey = getCfg("INNERTUBE_API_KEY");
      const context =
        getCfg("INNERTUBE_CONTEXT") ??
        ({
          client: {
            clientName: getCfg("INNERTUBE_CLIENT_NAME") ?? "WEB",
            clientVersion:
              getCfg("INNERTUBE_CLIENT_VERSION") ??
              getCfg("INNERTUBE_CONTEXT_CLIENT_VERSION") ??
              "",
            hl: getCfg("HL") ?? "en",
          },
        } as const);
      const visitorData = getCfg("VISITOR_DATA");

      const transcriptParams = new Set<string>();

      const walk = (value: unknown): void => {
        if (!value) {
          return;
        }
        if (Array.isArray(value)) {
          for (const item of value) {
            walk(item);
          }
          return;
        }
        if (typeof value !== "object") {
          return;
        }

        const record = value as Record<string, unknown>;
        const updateCommand = record.updateEngagementPanelContentCommand as
          | {
              contentSourcePanelIdentifier?: { tag?: string };
              globalConfiguration?: { params?: string };
            }
          | undefined;

        if (
          updateCommand?.contentSourcePanelIdentifier?.tag === "PAmodern_transcript_view" &&
          typeof updateCommand.globalConfiguration?.params === "string"
        ) {
          transcriptParams.add(updateCommand.globalConfiguration.params);
        }

        const transcriptEndpoint = record.getTranscriptEndpoint as { params?: string } | undefined;
        if (typeof transcriptEndpoint?.params === "string") {
          transcriptParams.add(transcriptEndpoint.params);
        }

        for (const child of Object.values(record)) {
          walk(child);
        }
      };

      walk(root.ytInitialData);
      logs.push(`[innertube] Found ${transcriptParams.size} transcript param candidate(s) in ytInitialData.`);

      if (!apiKey || !context || !transcriptParams.size) {
        logs.push(
          `[innertube] Missing prerequisites apiKey=${apiKey ? "yes" : "no"} context=${context ? "yes" : "no"} params=${transcriptParams.size}.`
        );
        return { ok: false, logs, apiKey: null, context: null, visitorData: null, transcriptParams: [] };
      }

      logs.push("[innertube] Collected transcript request metadata from the page.");
      return {
        ok: true,
        logs,
        apiKey: String(apiKey),
        context,
        visitorData: typeof visitorData === "string" ? visitorData : null,
        transcriptParams: Array.from(transcriptParams),
      };
    },
  });

  const pageData = (result as
    | {
        ok: boolean;
        logs: string[];
        apiKey?: string | null;
        context?: unknown;
        visitorData?: string | null;
        transcriptParams?: string[];
      }
    | undefined) ?? {
    ok: false,
    logs: ["[innertube] No result returned from page execution."],
    transcriptParams: [],
  };

  const logs = Array.isArray(pageData.logs) ? [...pageData.logs] : [];
  if (!pageData.ok || !pageData.apiKey || !pageData.context || !pageData.transcriptParams?.length) {
    return { ok: false, logs, segments: [] };
  }

  for (const params of pageData.transcriptParams) {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (pageData.visitorData) {
      headers.set("X-Goog-Visitor-Id", pageData.visitorData);
    }

    logs.push(`[innertube] Requesting transcript in extension background with params=${params}.`);
    const response = await fetch(
      `https://www.youtube.com/youtubei/v1/get_transcript?prettyPrint=false&key=${encodeURIComponent(pageData.apiKey)}`,
      {
        method: "POST",
        credentials: "include",
        headers,
        body: JSON.stringify({
          context: pageData.context,
          params,
        }),
      }
    );
    const text = await response.text();
    logs.push(
      `[innertube] Background response status=${response.status} content_type=${response.headers.get("content-type") ?? "unknown"} chars=${text.length}.`
    );
    if (!response.ok || !text.trim()) {
      continue;
    }

    try {
      const json = JSON.parse(text) as unknown;
      const segments = parseSegmentsFromInnertubeResponse(json);
      logs.push(`[innertube] Parsed ${segments.length} segment(s) from transcript response.`);
      if (segments.length) {
        return { ok: true, logs, segments };
      }
    } catch (error) {
      logs.push(
        `[innertube] Failed to parse transcript JSON: ${error instanceof Error ? error.message : "unknown error"}.`
      );
    }
  }

  logs.push("[innertube] No transcript params produced usable segments.");
  return { ok: false, logs, segments: [] };
}

chrome.runtime.onMessage.addListener((message: ExtensionMessage, sender, sendResponse) => {
  void (async () => {
    try {
      if (message.type === "STORAGE_GET") {
        const value = await readStorageKey(message.payload.key);
        sendResponse({ ok: true, value });
        return;
      }

      if (message.type === "STORAGE_SET") {
        await writeStorageValues(message.payload.values);
        sendResponse({ ok: true, value: true });
        return;
      }

      if (message.type === "FETCH_CAPTION_TRACK") {
        const urls = message.payload?.urls ?? [];
        if (!sender.tab?.id) {
          sendResponse({ ok: false, error: { message: "Could not determine the active YouTube tab." } });
          return;
        }

        const attempts = await fetchCaptionTracksFromPage(sender.tab.id, urls);
        sendResponse({ ok: true, attempts });
        return;
      }

      if (message.type === "SUMMARIZE_VIDEO") {
        const request = message.payload;
        if (!request.video?.videoId || !Array.isArray(request.transcript)) {
          sendResponse({ error: { message: "Invalid summary request." } });
          return;
        }

        const summary = await summarizeWithOpenAI(request);
        sendResponse(summary);
        return;
      }

      if (message.type === "ASK_VIDEO_QUESTION") {
        const request = message.payload;
        if (!request.video?.videoId || !Array.isArray(request.transcript) || !request.question?.trim()) {
          sendResponse({ error: { message: "Invalid question request." } });
          return;
        }

        const answer = await answerQuestionWithOpenAI(request);
        sendResponse(answer);
        return;
      }

      if (message.type === "READ_PAGE_CAPTION_TRACKS") {
        if (!sender.tab?.id) {
          sendResponse({ ok: false, error: { message: "Could not determine the active YouTube tab." } });
          return;
        }

        const captionTracks = await readCaptionTracksFromPage(sender.tab.id, message.payload?.videoId);
        sendResponse({ ok: true, captionTracks });
        return;
      }

      if (message.type === "READ_PAGE_TIMEDTEXT_URLS") {
        if (!sender.tab?.id) {
          sendResponse({ ok: false, error: { message: "Could not determine the active YouTube tab." } });
          return;
        }

        const urls = await readTimedTextUrlsFromPage(sender.tab.id, message.payload?.videoId);
        sendResponse({ ok: true, urls });
        return;
      }

      if (message.type === "READ_PAGE_CAPTURED_RESPONSES") {
        if (!sender.tab?.id) {
          sendResponse({ ok: false, error: { message: "Could not determine the active YouTube tab." } });
          return;
        }

        const records = await readCapturedResponsesFromPage(sender.tab.id, message.payload?.videoId);
        sendResponse({ ok: true, records });
        return;
      }

      if (message.type === "CLEAR_PAGE_CAPTURED_RESPONSES") {
        if (!sender.tab?.id) {
          sendResponse({ ok: false, error: { message: "Could not determine the active YouTube tab." } });
          return;
        }

        await clearCapturedResponsesFromPage(sender.tab.id);
        sendResponse({ ok: true });
        return;
      }

      if (message.type === "FETCH_INNERTUBE_TRANSCRIPT") {
        if (!sender.tab?.id) {
          sendResponse({ ok: false, error: { message: "Could not determine the active YouTube tab." } });
          return;
        }

        const result = await fetchTranscriptViaInnertube(sender.tab.id, message.payload?.videoId);
        sendResponse(result);
        return;
      }

      sendResponse({ ok: false, error: { message: "Unknown extension message." } });
    } catch (error) {
      sendResponse({
        error: {
          message: error instanceof Error ? error.message : "Unexpected extension error.",
        },
      });
    }
  })();

  return true;
});
