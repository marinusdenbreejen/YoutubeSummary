export type TranscriptSegment = {
  startSeconds: number | null;
  timeText: string | null;
  text: string;
};

export type TranscriptChapter = {
  title: string;
  startSeconds: number;
  timeText: string;
};

export type VideoMetadata = {
  videoId: string;
  title: string;
  url: string;
  channelName?: string | null;
  durationText?: string | null;
};

export type SummaryOptions = {
  style: "concise" | "standard" | "detailed";
  language: string;
  includeTimestamps: boolean;
};

export type LLMEndpointType = "openai" | "azure";

export type StoredSettings = {
  openaiApiKey: string;
  openaiModel: string;
  llmEndpointType: LLMEndpointType;
  llmEndpointUrl: string;
  azureDeploymentName?: string;
  summaryStyle: SummaryOptions["style"];
  language: string;
  includeTimestamps: boolean;
  cacheEnabled: boolean;
};

export type CachedSummary = {
  videoId: string;
  optionsHash: string;
  summaryMarkdown: string;
  createdAt: string;
  title: string;
};

export type CaptionTrack = {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  name?: { simpleText?: string };
  vssId?: string;
};

export type CapturedPageResponse = {
  kind: "timedtext" | "innertube_transcript" | "innertube_player" | "unknown";
  videoId?: string | null;
  url: string;
  method: string;
  status: number | null;
  ok: boolean;
  contentType: string;
  text: string;
  requestBody?: string;
  capturedAt: number;
};

export type SummaryRequest = {
  video: VideoMetadata;
  transcript: TranscriptSegment[];
  options: SummaryOptions;
};

export type SummaryResponse = {
  videoId: string;
  summaryMarkdown: string;
  model: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
};

export type QuestionRequest = {
  video: VideoMetadata;
  transcript: TranscriptSegment[];
  options: SummaryOptions;
  question: string;
};

export type QuestionResponse = {
  videoId: string;
  answerMarkdown: string;
  model: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
};

export type TranscriptExtractionResult = {
  segments: TranscriptSegment[];
  source:
    | "visible_panel"
    | "transcript_panel"
    | "text_tracks"
    | "page_capture"
    | "caption_track"
    | "innertube_transcript"
    | "none";
  attemptedSources: string[];
  logs: string[];
};

export type ExtensionMessage =
  | { type: "STORAGE_GET"; payload: { key: string } }
  | { type: "STORAGE_SET"; payload: { values: Record<string, unknown> } }
  | { type: "FETCH_CAPTION_TRACK"; payload: { urls: string[] } }
  | { type: "READ_PAGE_CAPTION_TRACKS"; payload?: { videoId?: string } }
  | { type: "READ_PAGE_TIMEDTEXT_URLS"; payload?: { videoId?: string } }
  | { type: "READ_PAGE_CAPTURED_RESPONSES"; payload?: { videoId?: string } }
  | { type: "CLEAR_PAGE_CAPTURED_RESPONSES" }
  | { type: "FETCH_INNERTUBE_TRANSCRIPT"; payload?: { videoId?: string } }
  | { type: "SUMMARIZE_VIDEO"; payload: SummaryRequest }
  | { type: "ASK_VIDEO_QUESTION"; payload: QuestionRequest };
