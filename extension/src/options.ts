import { defaultSettings, getSettings, saveSettings } from "./storage";
import type { StoredSettings } from "./types";

const openaiApiKeyInput = document.querySelector<HTMLInputElement>("#openaiApiKey");
const openaiModelInput = document.querySelector<HTMLInputElement>("#openaiModel");
const summaryStyleSelect = document.querySelector<HTMLSelectElement>("#summaryStyle");
const languageInput = document.querySelector<HTMLInputElement>("#language");
const includeTimestampsInput =
  document.querySelector<HTMLInputElement>("#includeTimestamps");
const cacheEnabledInput = document.querySelector<HTMLInputElement>("#cacheEnabled");
const status = document.querySelector<HTMLDivElement>("#status");
const saveButton = document.querySelector<HTMLButtonElement>("#saveSettings");

function setStatus(message: string): void {
  if (status) {
    status.textContent = message;
  }
}

async function load(): Promise<void> {
  const settings = { ...defaultSettings, ...(await getSettings()) };
  if (openaiApiKeyInput) openaiApiKeyInput.value = settings.openaiApiKey;
  if (openaiModelInput) openaiModelInput.value = settings.openaiModel;
  if (summaryStyleSelect) summaryStyleSelect.value = settings.summaryStyle;
  if (languageInput) languageInput.value = settings.language;
  if (includeTimestampsInput) includeTimestampsInput.checked = settings.includeTimestamps;
  if (cacheEnabledInput) cacheEnabledInput.checked = settings.cacheEnabled;
}

async function persist(): Promise<void> {
  const settings: StoredSettings = {
    openaiApiKey: openaiApiKeyInput?.value.trim() || "",
    openaiModel: openaiModelInput?.value.trim() || defaultSettings.openaiModel,
    summaryStyle:
      (summaryStyleSelect?.value as StoredSettings["summaryStyle"]) ?? defaultSettings.summaryStyle,
    language: languageInput?.value.trim() || defaultSettings.language,
    includeTimestamps: includeTimestampsInput?.checked ?? defaultSettings.includeTimestamps,
    cacheEnabled: cacheEnabledInput?.checked ?? defaultSettings.cacheEnabled,
  };

  await saveSettings(settings);
  setStatus("Settings saved.");
}

saveButton?.addEventListener("click", () => {
  void persist();
});

void load();
