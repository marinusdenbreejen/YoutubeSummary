type CapturedKind = "timedtext" | "innertube_transcript" | "innertube_player" | "unknown";

type CapturedRecord = {
  kind: CapturedKind;
  videoId: string | null;
  url: string;
  method: string;
  status: number | null;
  ok: boolean;
  contentType: string;
  text: string;
  requestBody?: string;
  capturedAt: number;
};

type CaptureApi = {
  getRecords: (videoId?: string) => CapturedRecord[];
  clearRecords: () => void;
};

declare global {
  interface Window {
    __ytobsSubtitleCapture?: CaptureApi;
  }
}

const MAX_RECORDS = 80;
const MAX_TEXT_CHARS = 1_500_000;
const MAX_BODY_CHARS = 50_000;
const records: CapturedRecord[] = [];
const xhrRequests = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
let lastPageVideoId = readCurrentVideoId();

function readCurrentVideoId(): string | null {
  try {
    return new URL(location.href).searchParams.get("v");
  } catch {
    return null;
  }
}

function readVideoIdFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl, location.href);
    return url.searchParams.get("v") ?? url.searchParams.get("videoId");
  } catch {
    return null;
  }
}

function readVideoIdFromBody(body: string | undefined): string | null {
  if (!body) {
    return null;
  }

  try {
    const parsed = JSON.parse(body) as { videoId?: unknown };
    return typeof parsed.videoId === "string" ? parsed.videoId : null;
  } catch {
    try {
      return new URLSearchParams(body).get("videoId");
    } catch {
      return null;
    }
  }
}

function inferVideoId(rawUrl: string, requestBody: string | undefined, pageVideoId: string | null): string | null {
  return readVideoIdFromUrl(rawUrl) ?? readVideoIdFromBody(requestBody) ?? pageVideoId;
}

function trimValue(value: string | undefined, maxLength: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

function classifyUrl(rawUrl: string): CapturedKind | null {
  try {
    const url = new URL(rawUrl, location.href);
    if (url.hostname !== "www.youtube.com") {
      return null;
    }
    if (url.pathname === "/api/timedtext") {
      return "timedtext";
    }
    if (url.pathname.includes("/youtubei/v1/get_transcript")) {
      return "innertube_transcript";
    }
    if (url.pathname.includes("/youtubei/v1/player")) {
      return "innertube_player";
    }
  } catch {
    return null;
  }
  return null;
}

function pushRecord(record: CapturedRecord): void {
  records.push(record);
  while (records.length > MAX_RECORDS) {
    records.shift();
  }
}

function clearRecords(): void {
  records.splice(0, records.length);
}

function clearRecordsIfVideoChanged(): void {
  const videoId = readCurrentVideoId();
  if (videoId !== lastPageVideoId) {
    clearRecords();
    lastPageVideoId = videoId;
  }
}

function getFetchUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

function getFetchMethod(input: RequestInfo | URL, init?: RequestInit): string {
  return init?.method ?? (input instanceof Request ? input.method : "GET");
}

async function readFetchBody(input: RequestInfo | URL, init?: RequestInit): Promise<string | undefined> {
  const body = init?.body;
  if (typeof body === "string") {
    return trimValue(body, MAX_BODY_CHARS);
  }
  if (body instanceof URLSearchParams) {
    return trimValue(body.toString(), MAX_BODY_CHARS);
  }
  if (input instanceof Request) {
    try {
      return trimValue(await input.clone().text(), MAX_BODY_CHARS);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function readXhrResponseText(xhr: XMLHttpRequest): string {
  try {
    if (!xhr.responseType || xhr.responseType === "text") {
      return xhr.responseText ?? "";
    }
  } catch {
    return "";
  }
  return "";
}

function installFetchCapture(): void {
  const originalFetch = window.fetch;
  if (typeof originalFetch !== "function") {
    return;
  }

  window.fetch = async function patchedFetch(
    this: typeof window,
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const url = getFetchUrl(input);
    const kind = classifyUrl(url);
    const method = getFetchMethod(input, init);
    const requestPageVideoId = readCurrentVideoId();
    const bodyPromise = kind ? readFetchBody(input, init) : Promise.resolve(undefined);
    const response = await originalFetch.call(this, input, init);

    if (kind) {
      void Promise.all([bodyPromise, response.clone().text()])
        .then(([requestBody, text]) => {
          pushRecord({
            kind,
            videoId: inferVideoId(url, requestBody, requestPageVideoId),
            url,
            method,
            status: response.status,
            ok: response.ok,
            contentType: response.headers.get("content-type") ?? "",
            text: trimValue(text, MAX_TEXT_CHARS) ?? "",
            requestBody,
            capturedAt: Date.now(),
          });
        })
        .catch(() => {
          // Never let capture diagnostics affect YouTube playback.
        });
    }

    return response;
  };
}

function installXhrCapture(): void {
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function patchedOpen(
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null
  ): void {
    xhrRequests.set(this, { method, url: url.toString() });
    return (originalOpen as (...args: unknown[]) => void).call(
      this,
      method,
      url,
      async ?? true,
      username ?? null,
      password ?? null
    );
  } as typeof XMLHttpRequest.prototype.open;

  XMLHttpRequest.prototype.send = function patchedSend(
    this: XMLHttpRequest,
    body?: Document | XMLHttpRequestBodyInit | null
  ): void {
    const request = xhrRequests.get(this);
    const method = request?.method ?? "GET";
    const url = request?.url ?? "";
    const kind = classifyUrl(url);
    const requestPageVideoId = readCurrentVideoId();
    const requestBody = typeof body === "string" ? trimValue(body, MAX_BODY_CHARS) : undefined;

    if (kind) {
      this.addEventListener("loadend", () => {
        pushRecord({
          kind,
          videoId: inferVideoId(url, requestBody, requestPageVideoId),
          url,
          method,
          status: this.status || null,
          ok: this.status >= 200 && this.status < 300,
          contentType: this.getResponseHeader("content-type") ?? "",
          text: trimValue(readXhrResponseText(this), MAX_TEXT_CHARS) ?? "",
          requestBody,
          capturedAt: Date.now(),
        });
      });
    }

    return originalSend.call(this, body ?? null);
  };
}

if (!window.__ytobsSubtitleCapture) {
  window.__ytobsSubtitleCapture = {
    getRecords: (videoId?: string) => {
      clearRecordsIfVideoChanged();
      return videoId ? records.filter((record) => record.videoId === videoId) : records.slice();
    },
    clearRecords,
  };

  installFetchCapture();
  installXhrCapture();

  window.addEventListener("yt-navigate-start", clearRecordsIfVideoChanged);
  window.addEventListener("yt-navigate-finish", clearRecordsIfVideoChanged);
  window.addEventListener("popstate", clearRecordsIfVideoChanged);
  window.setInterval(clearRecordsIfVideoChanged, 1000);
}

export {};
