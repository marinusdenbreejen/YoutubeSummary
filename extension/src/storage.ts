import type { CachedSummary, StoredSettings, SummaryOptions } from "./types";

const SETTINGS_KEY = "settings";

export const defaultSettings: StoredSettings = {
  openaiApiKey: "",
  openaiModel: "gpt-5-mini",
  summaryStyle: "standard",
  language: "English",
  includeTimestamps: true,
  cacheEnabled: true,
};

function getLocalStorageArea() {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return null;
  }
  return chrome.storage.local;
}

function sendRuntimeMessage<T>(message: unknown): Promise<T | undefined> {
  return new Promise((resolve) => {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
      resolve(undefined);
      return;
    }

    chrome.runtime.sendMessage(message, (response: { ok?: boolean; value?: T } | undefined) => {
      if (chrome.runtime.lastError || !response?.ok) {
        resolve(undefined);
        return;
      }

      resolve(response.value);
    });
  });
}

function storageGet<T>(key: string): Promise<T | undefined> {
  return new Promise((resolve) => {
    const storage = getLocalStorageArea();
    if (!storage) {
      void sendRuntimeMessage<T>({ type: "STORAGE_GET", payload: { key } }).then(resolve);
      return;
    }

    storage.get([key], (result) => resolve(result[key] as T | undefined));
  });
}

function storageSet(values: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    const storage = getLocalStorageArea();
    if (!storage) {
      void sendRuntimeMessage<boolean>({ type: "STORAGE_SET", payload: { values } }).then(() =>
        resolve()
      );
      return;
    }

    storage.set(values, () => {
      if (chrome.runtime?.lastError) {
        reject(chrome.runtime.lastError);
        return;
      }
      resolve();
    });
  });
}

export async function getSettings(): Promise<StoredSettings> {
  const stored = await storageGet<StoredSettings>(SETTINGS_KEY);
  const merged = { ...defaultSettings, ...(stored ?? {}) };
  const rawStyle = String(merged.summaryStyle);
  const style = rawStyle === "study_notes" ? "standard" : rawStyle;
  return {
    ...merged,
    summaryStyle:
      style === "concise" || style === "standard" || style === "detailed"
        ? style
        : defaultSettings.summaryStyle,
    openaiModel:
      merged.openaiModel === "gpt-5.4-mini" ? defaultSettings.openaiModel : merged.openaiModel,
  };
}

export async function saveSettings(settings: StoredSettings): Promise<void> {
  await storageSet({ [SETTINGS_KEY]: settings });
}

export function hashOptions(options: SummaryOptions & { model?: string }): string {
  const json = JSON.stringify({
    style: options.style,
    language: options.language,
    includeTimestamps: options.includeTimestamps,
    model: options.model ?? "",
  });
  const bytes = new TextEncoder().encode(json);
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");

  return btoa(binary)
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function cacheKey(videoId: string, optionsHash: string): string {
  return `summary:${videoId}:${optionsHash}`;
}

export async function getCachedSummary(
  videoId: string,
  optionsHashValue: string
): Promise<CachedSummary | null> {
  const entry = await storageGet<CachedSummary>(cacheKey(videoId, optionsHashValue));
  return entry ?? null;
}

export async function saveCachedSummary(summary: CachedSummary): Promise<void> {
  await storageSet({ [cacheKey(summary.videoId, summary.optionsHash)]: summary });
}
