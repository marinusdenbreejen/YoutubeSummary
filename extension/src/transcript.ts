import type {
  CaptionTrack,
  CapturedPageResponse,
  TranscriptExtractionResult,
  TranscriptSegment,
} from "./types";

const transcriptSegmentSelectors = [
  'ytd-engagement-panel-section-list-renderer[target-id*="transcript"] ytd-transcript-segment-renderer',
  'ytd-engagement-panel-section-list-renderer[target-id*="transcript"] [role="listitem"]',
  'ytd-engagement-panel-section-list-renderer[target-id*="transcript"] [role="button"]',
  "ytd-transcript-segment-list-renderer ytd-transcript-segment-renderer",
  "ytd-transcript-segment-renderer",
  "yt-formatted-string.segment-text",
  ".segment-text",
  '[data-target-id*="transcript"] [class*="segment"]',
  '[target-id*="transcript"] [class*="segment"]',
  '[class*="transcript"] [class*="segment"]',
  '[class*="transcript"] [role="listitem"]',
];

const timestampSelectors = [
  ".segment-timestamp",
  "#segment-timestamp",
  "[class*='timestamp']",
  "[id*='timestamp']",
];
const transcriptPanelSelectors = [
  'ytd-engagement-panel-section-list-renderer[target-id*="transcript"]',
  'ytd-watch-flexy [target-id*="transcript"]',
  '[data-target-id*="transcript"]',
  "ytd-transcript-renderer",
  "ytd-transcript-body-renderer",
  "ytd-transcript-search-panel-renderer",
  "ytd-transcript-segment-list-renderer",
  "ytd-transcript-section-list-renderer",
  "ytd-video-description-transcript-section-renderer",
  '[target-id*="transcript"]',
  '[class*="transcript"]',
  '[id*="transcript"]',
  '[aria-label*="transcript" i]',
];
const CAPTION_TRACKS_KEY = '"captionTracks":';
const TIMESTAMP_LINE_PATTERN = /^(?:\d{1,2}:)?\d{1,2}:\d{2}$/;
const TIMESTAMP_PREFIX_PATTERN = /^((?:\d{1,2}:)?\d{1,2}:\d{2})\s+(.+)$/;
const SPOKEN_TIME_PREFIX_PATTERNS = [
  /^\s*\d+\s*(?:second|seconds|sec|secs|seconde|secondes|seconden|segundo|segundos)\b\s*/i,
  /^\s*\d+\s*(?:minute|minutes|min|mins|minuut|minuten|minuto|minutos)\b(?:\s*(?:and|en|y)\s*\d+\s*(?:second|seconds|sec|secs|seconde|secondes|seconden|segundo|segundos)\b)?\s*/i,
  /^\s*\d+\s*(?:hour|hours|hr|hrs|uur|uren|hora|horas)\b(?:\s*(?:and|en|y)\s*\d+\s*(?:minute|minutes|min|mins|minuut|minuten|minuto|minutos)\b)?(?:\s*(?:and|en|y)\s*\d+\s*(?:second|seconds|sec|secs|seconde|secondes|seconden|segundo|segundos)\b)?\s*/i,
];
const TRANSCRIPT_CONTENT_SELECTOR = [
  "ytd-transcript-segment-renderer",
  "ytd-transcript-segment-list-renderer",
  "ytd-transcript-body-renderer",
  ".segment-text",
  "#segment-text",
  "[class*='segment-text']",
].join(", ");
const transcriptUiLinePattern =
  /^(transcript|transcriptie|search in transcript|zoeken in transcript|show transcript|toon transcript|open transcript)$/i;
const transcriptButtonTerms = [
  "transcript",
  "transcriptie",
  "transkript",
  "transcription",
  "transcripción",
  "transcripcion",
  "transcrição",
  "transcricao",
  "transcrit",
  "transkrypcja",
];

type PageTranscriptPayload = {
  captionTracks?: CaptionTrack[];
};

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function readUrlVideoId(): string | null {
  try {
    return new URL(location.href).searchParams.get("v");
  } catch {
    return null;
  }
}

function readWatchFlexyVideoId(): string | null {
  return document.querySelector("ytd-watch-flexy")?.getAttribute("video-id") ?? null;
}

function pageMatchesExpectedVideo(expectedVideoId: string): boolean {
  const urlVideoId = readUrlVideoId();
  const flexyVideoId = readWatchFlexyVideoId();
  return (!urlVideoId || urlVideoId === expectedVideoId) && (!flexyVideoId || flexyVideoId === expectedVideoId);
}

async function waitForExpectedVideo(expectedVideoId: string): Promise<boolean> {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    if (pageMatchesExpectedVideo(expectedVideoId)) {
      return true;
    }
    await wait(100);
  }
  return pageMatchesExpectedVideo(expectedVideoId);
}

function urlMatchesVideo(rawUrl: string, videoId?: string): boolean {
  if (!videoId) {
    return true;
  }

  try {
    const parsed = new URL(rawUrl, location.href);
    const urlVideoId = parsed.searchParams.get("v") ?? parsed.searchParams.get("videoId");
    return !urlVideoId || urlVideoId === videoId;
  } catch {
    return true;
  }
}

function isTimedTextUrl(rawUrl: string, videoId?: string): boolean {
  try {
    const parsed = new URL(rawUrl.replace(/\\u0026/g, "&"), location.href);
    const urlVideoId = parsed.searchParams.get("v") ?? parsed.searchParams.get("videoId");
    return (
      parsed.hostname === "www.youtube.com" &&
      parsed.pathname === "/api/timedtext" &&
      (!videoId || urlVideoId === videoId)
    );
  } catch {
    return false;
  }
}

function captionTrackMatchesVideo(track: CaptionTrack, videoId?: string): boolean {
  return Boolean(track.baseUrl && isTimedTextUrl(track.baseUrl, videoId));
}

function readBalancedJson(text: string, startIndex: number): string | null {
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
}

export function parseTimestampToSeconds(timeText: string): number | null {
  const parts = timeText.trim().split(":").map(Number);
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

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function normalizeTranscriptSegment(raw: string): TranscriptSegment | null {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) {
    return null;
  }
  return {
    startSeconds: null,
    timeText: null,
    text,
  };
}

function stripSpokenTimestampPrefix(text: string, hasTimestamp: boolean): string {
  if (!hasTimestamp) {
    return text;
  }

  for (const pattern of SPOKEN_TIME_PREFIX_PATTERNS) {
    if (!pattern.test(text)) {
      continue;
    }
    const stripped = text.replace(pattern, "").trim();
    if (stripped.length >= 2) {
      return stripped;
    }
  }

  return text;
}

function sanitizeSegmentText(segment: TranscriptSegment): TranscriptSegment {
  const text = stripSpokenTimestampPrefix(
    segment.text.replace(/\s+/g, " ").trim(),
    Boolean(segment.timeText || typeof segment.startSeconds === "number")
  );
  return {
    ...segment,
    text,
  };
}

function dedupeSegments(segments: TranscriptSegment[]): TranscriptSegment[] {
  return segments.filter((segment, index) => {
    if (!segment.text.trim()) {
      return false;
    }
    const previous = segments[index - 1];
    return !previous || previous.text !== segment.text || previous.timeText !== segment.timeText;
  });
}

function segmentSortTimestamp(segment: TranscriptSegment): number | null {
  if (typeof segment.startSeconds === "number" && Number.isFinite(segment.startSeconds)) {
    return segment.startSeconds;
  }
  return segment.timeText ? parseTimestampToSeconds(segment.timeText) : null;
}

function areTimestampedSegmentsChronological(segments: TranscriptSegment[]): boolean {
  let previousTimestamp = -1;
  for (const segment of segments) {
    const timestamp = segmentSortTimestamp(segment);
    if (timestamp === null) {
      continue;
    }
    if (timestamp < previousTimestamp) {
      return false;
    }
    previousTimestamp = timestamp;
  }
  return true;
}

function sameSegmentOrder(left: TranscriptSegment[], right: TranscriptSegment[]): boolean {
  return left.length === right.length && left.every((segment, index) => segment === right[index]);
}

function orderSegmentsByTimestamp(segments: TranscriptSegment[]): TranscriptSegment[] {
  const cleaned = dedupeSegments(segments);
  const timestampedCount = cleaned.filter((segment) => segmentSortTimestamp(segment) !== null).length;
  if (timestampedCount < 2 || timestampedCount / cleaned.length < 0.6) {
    return cleaned;
  }

  return dedupeSegments(
    cleaned
      .map((segment, index) => ({
        index,
        segment,
        timestamp: segmentSortTimestamp(segment),
      }))
      .sort((left, right) => {
        if (left.timestamp === null && right.timestamp === null) {
          return left.index - right.index;
        }
        if (left.timestamp === null) {
          return 1;
        }
        if (right.timestamp === null) {
          return -1;
        }
        if (left.timestamp !== right.timestamp) {
          return left.timestamp - right.timestamp;
        }
        return left.index - right.index;
      })
      .map((entry) => entry.segment)
  );
}

function finalizeExtractedSegments(
  sourceLabel: string,
  segments: TranscriptSegment[],
  logs: string[]
): TranscriptSegment[] {
  const wasChronological = areTimestampedSegmentsChronological(segments);
  const ordered = orderSegmentsByTimestamp(segments);
  if (!wasChronological && !sameSegmentOrder(segments, ordered)) {
    logs.push(`[${sourceLabel}] Reordered transcript segments chronologically by timestamp.`);
  }
  const sanitized = ordered.map(sanitizeSegmentText).filter((segment) => segment.text.length > 1);
  return dedupeSegments(sanitized);
}

function isElementVisible(element: Element): boolean {
  if (element.closest(".ytobs-panel")) {
    return false;
  }

  const html = element as HTMLElement;
  const style = window.getComputedStyle(html);
  if (style.display === "none" || style.visibility === "hidden") {
    return false;
  }

  return html.getClientRects().length > 0;
}

function elementText(element: Element): string {
  const html = element as HTMLElement;
  return (html.innerText || element.textContent || "").replace(/\u00a0/g, " ").trim();
}

function queryTimestampText(container: Element): string | null {
  for (const selector of timestampSelectors) {
    const element = container.querySelector(selector);
    const text = element?.textContent?.trim();
    if (text) {
      return text;
    }
  }
  return null;
}

function querySegmentText(container: Element): string {
  const preferredTextSelectors = [
    ".segment-text",
    "#segment-text",
    "yt-formatted-string.segment-text",
    "yt-formatted-string.ytd-transcript-segment-renderer",
    '[class*="segment-text"]',
  ];

  for (const selector of preferredTextSelectors) {
    const directText = container.querySelector(selector)?.textContent?.trim();
    if (directText) {
      return directText;
    }
  }

  const timestampText = queryTimestampText(container);
  const visibleText = elementText(container);
  const singleLineMatch = visibleText.replace(/\s+/g, " ").trim().match(TIMESTAMP_PREFIX_PATTERN);
  if (singleLineMatch) {
    return singleLineMatch[2].trim();
  }

  const childTexts = Array.from(container.querySelectorAll("yt-formatted-string, span, div"))
    .map((node) => node.textContent?.trim() ?? "")
    .filter(Boolean);
  const merged = childTexts.join(" ").replace(/\s+/g, " ").trim();
  if (timestampText && merged.startsWith(timestampText)) {
    return merged.slice(timestampText.length).trim();
  }
  return merged || (container.textContent?.replace(/\s+/g, " ").trim() ?? "");
}

function transcriptMarkerText(element: Element): string {
  const className = typeof element.className === "string" ? element.className : "";
  return [
    element.tagName,
    element.id,
    className,
    element.getAttribute("aria-label"),
    element.getAttribute("target-id"),
    element.getAttribute("data-target-id"),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function hasTranscriptMarker(element: Element): boolean {
  return transcriptMarkerText(element).includes("transcript");
}

function hasTranscriptContentSignal(element: Element): boolean {
  return element.querySelector(TRANSCRIPT_CONTENT_SELECTOR) !== null || countTimestampLines(elementText(element)) >= 2;
}

function pruneTranscriptRoots(roots: Element[]): Element[] {
  return roots
    .filter((root, index, list) => {
      const hasNestedTranscriptRoot = list.some(
        (other, otherIndex) => otherIndex !== index && root.contains(other) && hasTranscriptContentSignal(other)
      );
      return !hasNestedTranscriptRoot;
    })
    .sort((left, right) => elementText(left).length - elementText(right).length);
}

function findVisibleTranscriptRoots(): Element[] {
  const roots = new Set<Element>();
  for (const selector of transcriptPanelSelectors) {
    document.querySelectorAll(selector).forEach((element) => {
      if (isElementVisible(element) && hasTranscriptMarker(element) && hasTranscriptContentSignal(element)) {
        roots.add(element);
      }
    });
  }

  return pruneTranscriptRoots(Array.from(roots));
}

function countTimestampLines(text: string): number {
  return text
    .replace(/\r/g, "")
    .split("\n")
    .filter((line) => TIMESTAMP_LINE_PATTERN.test(line.trim()) || TIMESTAMP_PREFIX_PATTERN.test(line.trim()))
    .length;
}

function findVisibleTimestampTextRoots(roots: Element[]): Element[] {
  const candidates = roots
    .flatMap((root) => [
      root,
      ...Array.from(
        root.querySelectorAll(
          "ytd-transcript-renderer, ytd-transcript-body-renderer, ytd-transcript-segment-list-renderer, ytd-transcript-section-list-renderer, [class*='transcript'], [id*='transcript'], [target-id*='transcript']"
        )
      ),
    ])
    .filter(isElementVisible)
    .filter((element) => hasTranscriptMarker(element))
    .map((element) => ({
      element,
      timestampCount: countTimestampLines(elementText(element)),
    }))
    .filter((candidate) => candidate.timestampCount >= 2)
    .sort((left, right) => {
      if (right.timestampCount !== left.timestampCount) {
        return right.timestampCount - left.timestampCount;
      }
      return elementText(left.element).length - elementText(right.element).length;
    });

  return candidates.slice(0, 5).map((candidate) => candidate.element);
}

function parseSegmentsFromVisibleText(text: string): TranscriptSegment[] {
  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .filter((line) => !transcriptUiLinePattern.test(line));

  const segments: TranscriptSegment[] = [];
  let currentTimeText: string | null = null;
  let currentText: string[] = [];

  const flush = () => {
    const textValue = currentText.join(" ").replace(/\s+/g, " ").trim();
    if (currentTimeText && textValue) {
      segments.push({
        startSeconds: parseTimestampToSeconds(currentTimeText),
        timeText: currentTimeText,
        text: textValue,
      });
    }
    currentTimeText = null;
    currentText = [];
  };

  for (const line of lines) {
    const prefixed = line.match(TIMESTAMP_PREFIX_PATTERN);
    if (prefixed) {
      flush();
      currentTimeText = prefixed[1];
      currentText.push(prefixed[2]);
      continue;
    }

    if (TIMESTAMP_LINE_PATTERN.test(line)) {
      flush();
      currentTimeText = line;
      continue;
    }

    if (currentTimeText) {
      currentText.push(line);
    }
  }

  flush();
  return dedupeSegments(segments);
}

export function findVisibleTranscriptSegments(): TranscriptSegment[] {
  const roots = findVisibleTranscriptRoots();

  const containers = new Set<Element>();
  for (const root of roots) {
    for (const selector of transcriptSegmentSelectors) {
      root.querySelectorAll(selector).forEach((element) => {
        if (!isElementVisible(element)) {
          return;
        }

        const container =
          element.matches("ytd-transcript-segment-renderer")
            ? element
            : element.closest("ytd-transcript-segment-renderer, [role='listitem'], [role='button']") ??
              element;
        if (isElementVisible(container)) {
          containers.add(container);
        }
      });
    }
  }

  const segments: TranscriptSegment[] = [];
  for (const container of containers) {
    const visibleText = elementText(container).replace(/\s+/g, " ").trim();
    const prefixed = visibleText.match(TIMESTAMP_PREFIX_PATTERN);
    const timeText = queryTimestampText(container) ?? prefixed?.[1] ?? null;
    const normalized = normalizeTranscriptSegment(querySegmentText(container));
    if (!normalized) {
      continue;
    }

    const cleanedText = timeText
      ? normalized.text.replace(
          new RegExp(`^${timeText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`),
          ""
        )
      : normalized.text;

    const sanitizedText = stripSpokenTimestampPrefix(cleanedText, Boolean(timeText));

    if (!sanitizedText || sanitizedText.length < 2) {
      continue;
    }

    segments.push({
      startSeconds: timeText ? parseTimestampToSeconds(timeText) : null,
      timeText,
      text: sanitizedText,
    });
  }

  const structuredSegments = dedupeSegments(segments);
  if (structuredSegments.length) {
    return structuredSegments;
  }

  const textSegments = roots.flatMap((root) => parseSegmentsFromVisibleText(elementText(root)));
  const dedupedTextSegments = dedupeSegments(textSegments);
  if (dedupedTextSegments.length) {
    return dedupedTextSegments;
  }

  const timestampRoots = findVisibleTimestampTextRoots(roots);
  return dedupeSegments(
    timestampRoots.flatMap((root) => parseSegmentsFromVisibleText(elementText(root)))
  );
}

function visibleTextForControl(element: Element): string {
  return [
    element.getAttribute("aria-label"),
    element.getAttribute("title"),
    element.textContent,
  ]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function clickElement(element: Element): boolean {
  const clickable =
    element instanceof HTMLElement
      ? element
      : (element.closest("button, [role='button'], a, tp-yt-paper-button, ytd-button-renderer") as
          | HTMLElement
          | null);

  if (!clickable || clickable.closest(".ytobs-panel")) {
    return false;
  }

  clickable.click();
  return true;
}

async function tryExpandDescription(): Promise<boolean> {
  const selectorCandidates = [
    "#description-inline-expander #expand",
    "ytd-text-inline-expander #expand",
    "#description #expand",
    "tp-yt-paper-button#expand",
  ];

  for (const selector of selectorCandidates) {
    const element = document.querySelector(selector);
    if (element && clickElement(element)) {
      await wait(350);
      return true;
    }
  }

  return false;
}

function findTranscriptControl(): Element | null {
  const specific = document.querySelector(
    "ytd-video-description-transcript-section-renderer button, ytd-video-description-transcript-section-renderer [role='button']"
  );
  if (specific) {
    return specific;
  }

  const controls = Array.from(
    document.querySelectorAll("button, [role='button'], a, tp-yt-paper-button, ytd-button-renderer")
  );
  return (
    controls.find((element) => {
      if (element.closest(".ytobs-panel")) {
        return false;
      }
      const text = visibleTextForControl(element);
      return transcriptButtonTerms.some((term) => text.includes(term));
    }) ?? null
  );
}

function findVisibleTranscriptPanelElement(): Element | null {
  const panel = document.querySelector(
    'ytd-engagement-panel-section-list-renderer[target-id*="transcript"]'
  );
  return panel && isElementVisible(panel) ? panel : null;
}

function findTranscriptPanelCloseControl(panel: Element): Element | null {
  const closeSelectors = [
    "#dismiss-button button",
    "#dismiss-button",
    'button[aria-label*="Close" i]',
    '[role="button"][aria-label*="Close" i]',
    'button[title*="Close" i]',
    'button[aria-label*="Dismiss" i]',
    '[role="button"][aria-label*="Dismiss" i]',
    'button[aria-label*="Sluiten" i]',
    '[role="button"][aria-label*="Sluiten" i]',
  ];

  for (const selector of closeSelectors) {
    const control = panel.querySelector(selector);
    if (control && isElementVisible(control)) {
      return control;
    }
  }

  return null;
}

async function closeTranscriptPanelAfterExtraction(logs: string[]): Promise<void> {
  const panel = findVisibleTranscriptPanelElement();
  if (!panel) {
    return;
  }

  const closeControl = findTranscriptPanelCloseControl(panel);
  if (!closeControl || !clickElement(closeControl)) {
    logs.push("[transcript_panel] Could not close YouTube transcript panel automatically.");
    return;
  }

  logs.push("[transcript_panel] Closed YouTube transcript panel after extraction.");
  await wait(250);
}

async function waitForVisibleTranscriptSegments(maxWaitMs: number): Promise<TranscriptSegment[]> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < maxWaitMs) {
    const segments = findVisibleTranscriptSegments();
    if (segments.length) {
      return segments;
    }
    await wait(250);
  }

  return findVisibleTranscriptSegments();
}

async function extractTranscriptByOpeningPanel(): Promise<{ logs: string[]; segments: TranscriptSegment[] }> {
  const logs: string[] = [];
  let openedTranscriptPanel = false;
  let control = findTranscriptControl();
  logs.push(`[transcript_panel] Transcript control before expanding description=${control ? "found" : "missing"}.`);

  if (!control) {
    const expanded = await tryExpandDescription();
    logs.push(`[transcript_panel] Tried expanding description=${expanded}.`);
    control = findTranscriptControl();
    logs.push(`[transcript_panel] Transcript control after expanding description=${control ? "found" : "missing"}.`);
  }

  if (!control) {
    return { logs, segments: [] };
  }

  if (!clickElement(control)) {
    logs.push("[transcript_panel] Could not click the transcript control.");
    return { logs, segments: [] };
  }

  openedTranscriptPanel = true;
  logs.push("[transcript_panel] Clicked YouTube transcript control and waiting for rendered segments.");
  try {
    const segments = await waitForVisibleTranscriptSegments(6000);
    logs.push(`[transcript_panel] Found ${segments.length} rendered segment(s) after opening panel.`);
    return { logs, segments };
  } finally {
    if (openedTranscriptPanel) {
      await closeTranscriptPanelAfterExtraction(logs);
    }
  }
}

async function extractTranscriptFromTextTracks(): Promise<TranscriptSegment[]> {
  const video = document.querySelector("video") as HTMLVideoElement | null;
  const tracks = Array.from(video?.textTracks ?? []);
  if (!tracks.length) {
    return [];
  }

  const preferredTrack =
    tracks.find((track) => track.mode === "showing") ??
    tracks.find((track) => track.language?.startsWith("en")) ??
    tracks.find((track) => track.kind === "captions" || track.kind === "subtitles") ??
    tracks[0];

  if (!preferredTrack) {
    return [];
  }

  const previousMode = preferredTrack.mode;
  if (preferredTrack.mode === "disabled") {
    preferredTrack.mode = "hidden";
  }

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const cues = preferredTrack.cues ?? preferredTrack.activeCues;
    if (cues && cues.length) {
      const segments = Array.from(cues).map((cue) => {
        const cueWithText = cue as TextTrackCue & { text?: string };
        const text = (cueWithText.text ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        return {
          startSeconds: cue.startTime ?? null,
          timeText:
            typeof cue.startTime === "number" ? formatSecondsAsTimestamp(cue.startTime) : null,
          text,
        };
      });
      preferredTrack.mode = previousMode;
      return dedupeSegments(segments.filter((segment) => segment.text));
    }
    await wait(300);
  }

  preferredTrack.mode = previousMode;
  return [];
}

function readPageTranscriptPayload(videoId?: string): PageTranscriptPayload {
  const scripts = Array.from(document.scripts);
  for (const script of scripts) {
    const text = script.textContent ?? "";
    const keyIndex = text.indexOf(CAPTION_TRACKS_KEY);
    if (keyIndex === -1) {
      continue;
    }

    const arrayStart = text.indexOf("[", keyIndex + CAPTION_TRACKS_KEY.length);
    if (arrayStart === -1) {
      continue;
    }
    const jsonText = readBalancedJson(text, arrayStart);
    if (!jsonText) {
      continue;
    }

    try {
      return {
        captionTracks: (JSON.parse(jsonText) as CaptionTrack[]).filter((track) =>
          captionTrackMatchesVideo(track, videoId)
        ),
      };
    } catch {
      continue;
    }
  }

  return { captionTracks: [] };
}

async function readCaptionTracksFromPage(videoId?: string): Promise<CaptionTrack[]> {
  const response = (await chrome.runtime.sendMessage({
    type: "READ_PAGE_CAPTION_TRACKS",
    payload: { videoId },
  })) as { ok?: boolean; captionTracks?: CaptionTrack[] };

  if (!response?.ok || !Array.isArray(response.captionTracks)) {
    return [];
  }

  return response.captionTracks.filter((track) => captionTrackMatchesVideo(track, videoId));
}

async function readTimedTextUrlsFromPage(videoId?: string): Promise<string[]> {
  const response = (await chrome.runtime.sendMessage({
    type: "READ_PAGE_TIMEDTEXT_URLS",
    payload: { videoId },
  })) as { ok?: boolean; urls?: string[] };

  if (!response?.ok || !Array.isArray(response.urls)) {
    return [];
  }

  return response.urls.filter((url) => urlMatchesVideo(url, videoId));
}

async function readCapturedResponsesFromPage(videoId?: string): Promise<CapturedPageResponse[]> {
  const response = (await chrome.runtime.sendMessage({
    type: "READ_PAGE_CAPTURED_RESPONSES",
    payload: { videoId },
  })) as { ok?: boolean; records?: CapturedPageResponse[] };

  if (!response?.ok || !Array.isArray(response.records)) {
    return [];
  }

  return response.records.filter((record) => !videoId || record.videoId === videoId);
}

function orderedCaptionTracks(tracks: CaptionTrack[]): CaptionTrack[] {
  return [...tracks].sort((left, right) => {
    const score = (track: CaptionTrack): number => {
      const language = track.languageCode ?? "";
      if (track.kind !== "asr" && language.startsWith("en")) {
        return 0;
      }
      if (language.startsWith("en")) {
        return 1;
      }
      if (track.kind !== "asr") {
        return 2;
      }
      return 3;
    };

    return score(left) - score(right);
  });
}

function parseJsonTranscript(jsonText: string): TranscriptSegment[] {
  if (!jsonText.trim()) {
    return [];
  }

  try {
    const data = JSON.parse(jsonText) as {
      events?: Array<{
        tStartMs?: number;
        segs?: Array<{ utf8?: string }>;
      }>;
    };

    const segments: TranscriptSegment[] = [];
    for (const event of data.events ?? []) {
      const text = (event.segs ?? [])
        .map((segment) => segment.utf8 ?? "")
        .join("")
        .replace(/\s+/g, " ")
        .trim();

      if (!text) {
        continue;
      }

      const startSeconds = typeof event.tStartMs === "number" ? event.tStartMs / 1000 : null;
      segments.push({
        startSeconds,
        timeText: startSeconds === null ? null : formatSecondsAsTimestamp(startSeconds),
        text,
      });
    }

    return dedupeSegments(segments);
  } catch {
    return [];
  }
}

function parseInnertubeTranscriptResponse(jsonText: string): TranscriptSegment[] {
  if (!jsonText.trim()) {
    return [];
  }

  try {
    const data = JSON.parse(jsonText) as unknown;
    const found: TranscriptSegment[] = [];

    const visit = (value: unknown): void => {
      if (!value) {
        return;
      }
      if (Array.isArray(value)) {
        value.forEach(visit);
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
            startSeconds: timeText ? parseTimestampToSeconds(timeText) : null,
            timeText,
            text,
          });
        }
      }

      Object.values(record).forEach(visit);
    };

    visit(data);
    return dedupeSegments(found);
  } catch {
    return [];
  }
}

function extractCaptionTracksFromJson(jsonText: string): CaptionTrack[] {
  if (!jsonText.trim()) {
    return [];
  }

  try {
    const data = JSON.parse(jsonText) as {
      captions?: {
        playerCaptionsTracklistRenderer?: {
          captionTracks?: CaptionTrack[];
        };
      };
    };
    const tracks = data.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    return Array.isArray(tracks) ? tracks : [];
  } catch {
    return [];
  }
}

function parseXmlTranscript(xmlText: string): TranscriptSegment[] {
  if (!xmlText.trim()) {
    return [];
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, "application/xml");
  const nodes = Array.from(doc.querySelectorAll("text"));
  const segments = nodes.map((node) => {
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    const startSeconds = Number(node.getAttribute("start") ?? "");
    return {
      startSeconds: Number.isFinite(startSeconds) ? startSeconds : null,
      timeText: Number.isFinite(startSeconds) ? formatSecondsAsTimestamp(startSeconds) : null,
      text,
    };
  });

  return dedupeSegments(segments.filter((segment) => segment.text));
}

function parseVttTranscript(vttText: string): TranscriptSegment[] {
  if (!vttText.trim()) {
    return [];
  }

  const lines = vttText.replace(/\r/g, "").split("\n");
  const segments: TranscriptSegment[] = [];
  let currentTimeText: string | null = null;
  let currentText: string[] = [];

  const flush = () => {
    if (!currentTimeText || !currentText.length) {
      currentTimeText = null;
      currentText = [];
      return;
    }
    const startPart = currentTimeText.split(" --> ")[0] ?? "";
    const timestampWithoutMillis = startPart.split(".")[0] ?? startPart;
    const normalizedTime =
      timestampWithoutMillis.split(":").length > 3
        ? timestampWithoutMillis.slice(timestampWithoutMillis.indexOf(":") + 1)
        : timestampWithoutMillis;
    const startSeconds = parseTimestampToSeconds(normalizedTime);
    segments.push({
      startSeconds,
      timeText: normalizedTime,
      text: currentText.join(" ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
    });
    currentTimeText = null;
    currentText = [];
  };

  for (const line of lines) {
    if (line.includes(" --> ")) {
      flush();
      currentTimeText = line.trim();
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (line.startsWith("WEBVTT")) {
      continue;
    }
    currentText.push(line.trim());
  }
  flush();

  return dedupeSegments(segments.filter((segment) => segment.text));
}

type CaptionTrackFetchResult = {
  segments: TranscriptSegment[];
  logs: string[];
};

function setQueryParam(rawUrl: string, key: string, value: string): string {
  try {
    const url = new URL(rawUrl);
    url.searchParams.set(key, value);
    return url.toString();
  } catch {
    return rawUrl.includes("?") ? `${rawUrl}&${key}=${value}` : `${rawUrl}?${key}=${value}`;
  }
}

function buildCaptionCandidateUrls(baseUrl: string): string[] {
  const normalized = baseUrl.replace(/\\u0026/g, "&");
  return [
    setQueryParam(normalized, "fmt", "json3"),
    setQueryParam(normalized, "fmt", "srv3"),
    setQueryParam(normalized, "fmt", "vtt"),
    normalized,
  ]
    .filter((url) => isTimedTextUrl(url))
    .filter((url, index, list) => list.indexOf(url) === index);
}

function normalizeUrlForLog(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    if (url.searchParams.has("pot")) {
      url.searchParams.set("pot", "[redacted]");
    }
    if (url.searchParams.has("signature")) {
      url.searchParams.set("signature", "[redacted]");
    }
    return url.toString();
  } catch {
    return rawUrl;
  }
}

function trackLabel(track: CaptionTrack, index: number): string {
  return `#${index + 1} lang=${track.languageCode ?? "unknown"} kind=${track.kind ?? "manual"} name=${track.name?.simpleText ?? track.vssId ?? "unnamed"} baseUrl=${track.baseUrl ? "present" : "missing"}`;
}

function parseCaptionResponseText(text: string, contentType: string, url: string): TranscriptSegment[] {
  const trimmed = text.trim();
  const lowerContentType = contentType.toLowerCase();

  if (!trimmed) {
    return [];
  }

  if (
    lowerContentType.includes("json") ||
    trimmed.startsWith("{") ||
    trimmed.startsWith('{"events"') ||
    trimmed.includes('"events"')
  ) {
    return parseJsonTranscript(trimmed);
  }

  if (
    lowerContentType.includes("webvtt") ||
    trimmed.startsWith("WEBVTT") ||
    url.includes("fmt=vtt")
  ) {
    return parseVttTranscript(trimmed);
  }

  return parseXmlTranscript(trimmed);
}

function mergeCaptionTracks(...trackLists: CaptionTrack[][]): CaptionTrack[] {
  const byKey = new Map<string, CaptionTrack>();
  for (const track of trackLists.flat()) {
    const key = track.baseUrl ?? `${track.languageCode ?? "unknown"}:${track.kind ?? "manual"}:${track.name?.simpleText ?? track.vssId ?? ""}`;
    if (!byKey.has(key)) {
      byKey.set(key, track);
    }
  }
  return Array.from(byKey.values());
}

async function extractTranscriptFromPageCapture(videoId?: string): Promise<CaptionTrackFetchResult & { tracks: CaptionTrack[] }> {
  const logs: string[] = [];
  const records = await readCapturedResponsesFromPage(videoId);
  logs.push(
    `[page_capture] Found ${records.length} captured YouTube network response(s) for video=${videoId ?? "current"}.`
  );

  const playerTracks = mergeCaptionTracks(
    ...records
      .filter((record) => record.kind === "innertube_player" && record.ok && record.text.trim())
      .map((record) => extractCaptionTracksFromJson(record.text))
  );
  logs.push(`[page_capture] Extracted ${playerTracks.length} caption track(s) from captured player response(s).`);

  for (const record of records.filter((entry) => entry.ok && entry.text.trim())) {
    let parsed: TranscriptSegment[] = [];
    if (record.kind === "timedtext") {
      parsed = parseCaptionResponseText(record.text, record.contentType, record.url);
    } else if (record.kind === "innertube_transcript") {
      parsed = parseInnertubeTranscriptResponse(record.text);
    }

    if (record.kind === "timedtext" || record.kind === "innertube_transcript") {
      logs.push(
        `[page_capture] Parsed ${parsed.length} segment(s) from captured ${record.kind} response status=${record.status ?? "unknown"} chars=${record.text.trim().length}.`
      );
    }

    if (parsed.length) {
      return { segments: parsed, logs, tracks: playerTracks };
    }
  }

  logs.push("[page_capture] No captured subtitle response contained usable segments yet.");
  return { segments: [], logs, tracks: playerTracks };
}

async function fetchTranscriptFromCaptionTrack(
  videoId?: string,
  capturedTracks: CaptionTrack[] = []
): Promise<CaptionTrackFetchResult> {
  const logs: string[] = [];
  const mainWorldTracks = await readCaptionTracksFromPage(videoId);
  const domTracks = readPageTranscriptPayload(videoId).captionTracks ?? [];
  const mergedTracks = mergeCaptionTracks(
    mainWorldTracks.length ? mainWorldTracks : domTracks,
    capturedTracks
  );
  const tracks = orderedCaptionTracks(mergedTracks.filter((track) => captionTrackMatchesVideo(track, videoId)));
  const playerTimedTextUrls = await readTimedTextUrlsFromPage(videoId);

  logs.push(
    `[caption_track] Available tracks: ${tracks.map((track, index) => trackLabel(track, index)).join("; ") || "none"}.`
  );
  logs.push(`[caption_track] Ignored ${mergedTracks.length - tracks.length} non-timedtext or wrong-video track(s).`);
  logs.push(`[caption_track] Found ${playerTimedTextUrls.length} timedtext URL(s) already used by the page/player.`);

  const candidateUrls = [
    ...playerTimedTextUrls,
    ...tracks.flatMap((track) => (track.baseUrl ? buildCaptionCandidateUrls(track.baseUrl) : [])),
  ]
    .filter((url) => urlMatchesVideo(url, videoId))
    .filter((url, index, list) => list.indexOf(url) === index);

  if (!candidateUrls.length) {
    logs.push("[caption_track] No caption track with a baseUrl was available.");
    return { segments: [], logs };
  }

  logs.push(`[caption_track] Trying ${candidateUrls.length} caption URL variant(s) across available tracks.`);

  const response = (await chrome.runtime.sendMessage({
    type: "FETCH_CAPTION_TRACK",
    payload: { urls: candidateUrls },
  })) as {
    ok?: boolean;
    attempts?: Array<{
      url: string;
      ok: boolean;
      status: number;
      contentType: string;
      text: string;
    }>;
  };

  if (!response?.ok || !Array.isArray(response.attempts) || !response.attempts.length) {
    logs.push("[caption_track] Background fetch returned no attempts.");
    return { segments: [], logs };
  }

  for (const attempt of response.attempts) {
    const bodyLength = attempt.text.trim().length;
    logs.push(
      `[caption_track] Attempt url=${normalizeUrlForLog(attempt.url)} ok=${attempt.ok} status=${attempt.status} content_type=${attempt.contentType || "unknown"} chars=${bodyLength}.`
    );
    if (!attempt.ok || !bodyLength) {
      continue;
    }

    const parsed = parseCaptionResponseText(attempt.text, attempt.contentType, attempt.url);
    logs.push(`[caption_track] Parsed ${parsed.length} segment(s) from ${attempt.url}.`);
    if (parsed.length) {
      return { segments: parsed, logs };
    }
  }

  logs.push("[caption_track] All fetched caption responses parsed to zero segments.");
  return { segments: [], logs };
}

async function fetchTranscriptFromInnertube(videoId?: string): Promise<CaptionTrackFetchResult> {
  const response = (await chrome.runtime.sendMessage({
    type: "FETCH_INNERTUBE_TRANSCRIPT",
    payload: { videoId },
  })) as {
    ok?: boolean;
    logs?: string[];
    segments?: TranscriptSegment[];
  };

  return {
    segments: Array.isArray(response?.segments) ? response.segments : [],
    logs: Array.isArray(response?.logs) ? response.logs : ["[innertube] No logs returned."],
  };
}

export async function extractTranscriptDetailed(videoId?: string): Promise<TranscriptExtractionResult> {
  const attemptedSources: string[] = [];
  const logs: string[] = [];
  const expectedVideoId = videoId ?? readUrlVideoId() ?? undefined;

  logs.push(`[start] Transcript extraction started for ${location.href}`);
  if (expectedVideoId) {
    const ready = await waitForExpectedVideo(expectedVideoId);
    logs.push(
      `[video_guard] expected=${expectedVideoId} url=${readUrlVideoId() ?? "none"} watch_flexy=${readWatchFlexyVideoId() ?? "none"} ready=${ready}.`
    );
    if (!ready) {
      logs.push("[done] Page navigated before transcript extraction could start.");
      return { segments: [], source: "none", attemptedSources, logs };
    }
  }

  attemptedSources.push("visible_panel");
  logs.push("[visible_panel] Looking for transcript already visible in the YouTube page.");
  let segments = findVisibleTranscriptSegments();
  logs.push(`[visible_panel] Found ${segments.length} segment(s) on first scan.`);
  segments = finalizeExtractedSegments("visible_panel", segments, logs);
  if (segments.length) {
    logs.push("[visible_panel] Success.");
    return { segments, source: "visible_panel", attemptedSources, logs };
  }

  logs.push("[visible_panel] Waiting 250ms and trying the visible transcript scan again.");
  await wait(250);
  segments = findVisibleTranscriptSegments();
  logs.push(`[visible_panel] Found ${segments.length} segment(s) on second scan.`);
  segments = finalizeExtractedSegments("visible_panel", segments, logs);
  if (segments.length) {
    logs.push("[visible_panel] Success.");
    return { segments, source: "visible_panel", attemptedSources, logs };
  }

  attemptedSources.push("page_capture");
  logs.push("[page_capture] Checking subtitle/player responses captured from YouTube's own network calls.");
  const pageCaptureResult = await extractTranscriptFromPageCapture(expectedVideoId);
  logs.push(...pageCaptureResult.logs);
  segments = pageCaptureResult.segments;
  logs.push(`[page_capture] Extracted ${segments.length} segment(s).`);
  segments = finalizeExtractedSegments("page_capture", segments, logs);
  if (segments.length) {
    logs.push("[page_capture] Success.");
    return { segments, source: "page_capture", attemptedSources, logs };
  }

  attemptedSources.push("caption_track");
  logs.push("[caption_track] Reading caption track metadata from the page and extension background worker.");
  const mainWorldTracks = await readCaptionTracksFromPage(expectedVideoId);
  const domTracks = readPageTranscriptPayload(expectedVideoId).captionTracks ?? [];
  logs.push(
    `[caption_track] main-world tracks=${mainWorldTracks.length}, dom-script tracks=${domTracks.length}.`
  );
  const chosenTrack = orderedCaptionTracks(mainWorldTracks.length ? mainWorldTracks : domTracks)[0];
  logs.push(
    `[caption_track] First preferred track language=${chosenTrack?.languageCode ?? "none"} kind=${chosenTrack?.kind ?? "none"} baseUrl=${chosenTrack?.baseUrl ? "present" : "missing"}.`
  );
  const captionTrackResult = await fetchTranscriptFromCaptionTrack(expectedVideoId, pageCaptureResult.tracks);
  logs.push(...captionTrackResult.logs);
  segments = captionTrackResult.segments;
  logs.push(`[caption_track] Extracted ${segments.length} segment(s).`);
  segments = finalizeExtractedSegments("caption_track", segments, logs);
  if (segments.length) {
    logs.push("[caption_track] Success.");
    return { segments, source: "caption_track", attemptedSources, logs };
  }

  attemptedSources.push("innertube_transcript");
  logs.push("[innertube] Falling back to YouTube's internal transcript panel data.");
  const innertubeResult = await fetchTranscriptFromInnertube(expectedVideoId);
  logs.push(...innertubeResult.logs);
  segments = innertubeResult.segments;
  logs.push(`[innertube] Extracted ${segments.length} segment(s).`);
  segments = finalizeExtractedSegments("innertube", segments, logs);
  if (segments.length) {
    logs.push("[innertube] Success.");
    return { segments, source: "innertube_transcript", attemptedSources, logs };
  }

  attemptedSources.push("text_tracks");
  const video = document.querySelector("video") as HTMLVideoElement | null;
  logs.push(
    `[text_tracks] Video element ${video ? "found" : "not found"}. textTracks=${video?.textTracks?.length ?? 0}.`
  );
  segments = await extractTranscriptFromTextTracks();
  logs.push(`[text_tracks] Extracted ${segments.length} segment(s).`);
  segments = finalizeExtractedSegments("text_tracks", segments, logs);
  if (segments.length) {
    logs.push("[text_tracks] Success.");
    return { segments, source: "text_tracks", attemptedSources, logs };
  }

  attemptedSources.push("transcript_panel");
  logs.push("[transcript_panel] Trying to open YouTube's transcript panel as a last resort.");
  const transcriptPanelResult = await extractTranscriptByOpeningPanel();
  logs.push(...transcriptPanelResult.logs);
  segments = transcriptPanelResult.segments;
  logs.push(`[transcript_panel] Extracted ${segments.length} segment(s).`);
  segments = finalizeExtractedSegments("transcript_panel", segments, logs);
  if (segments.length) {
    logs.push("[transcript_panel] Success.");
    return { segments, source: "transcript_panel", attemptedSources, logs };
  }

  logs.push("[done] No transcript source returned usable segments.");
  return { segments: [], source: "none", attemptedSources, logs };
}

export async function extractTranscript(): Promise<TranscriptSegment[]> {
  const result = await extractTranscriptDetailed();
  return result.segments;
}
