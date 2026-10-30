import { defaultSettings, getSettings, normalizeEndpointUrl, saveSettings } from "./storage";
import type { StoredSettings } from "./types";

const openaiApiKeyInput = document.querySelector<HTMLInputElement>("#openaiApiKey");
const openaiModelInput = document.querySelector<HTMLInputElement>("#openaiModel");
const llmEndpointTypeSelect = document.querySelector<HTMLSelectElement>("#llmEndpointType");
const llmEndpointUrlInput = document.querySelector<HTMLInputElement>("#llmEndpointUrl");
const azureDeploymentNameInput = document.querySelector<HTMLInputElement>("#azureDeploymentName");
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

function updateAzureFieldsVisibility(): void {
  const isAzure = llmEndpointTypeSelect?.value === "azure";
  const azureSection = document.querySelector<HTMLElement>("#azureSection");
  if (azureSection) {
    azureSection.style.display = isAzure ? "block" : "none";
  }
}

async function load(): Promise<void> {
  const settings = { ...defaultSettings, ...(await getSettings()) };
  if (openaiApiKeyInput) openaiApiKeyInput.value = settings.openaiApiKey;
  if (openaiModelInput) openaiModelInput.value = settings.openaiModel;
  if (llmEndpointTypeSelect) {
    llmEndpointTypeSelect.value = settings.llmEndpointType || "openai";
    llmEndpointTypeSelect.addEventListener("change", updateAzureFieldsVisibility);
  }
  if (llmEndpointUrlInput) llmEndpointUrlInput.value = settings.llmEndpointUrl || defaultSettings.llmEndpointUrl;
  if (azureDeploymentNameInput) azureDeploymentNameInput.value = settings.azureDeploymentName || "";
  if (summaryStyleSelect) summaryStyleSelect.value = settings.summaryStyle;
  if (languageInput) languageInput.value = settings.language;
  if (includeTimestampsInput) includeTimestampsInput.checked = settings.includeTimestamps;
  if (cacheEnabledInput) cacheEnabledInput.checked = settings.cacheEnabled;
  updateAzureFieldsVisibility();
}

async function persist(): Promise<void> {
  const rawEndpointUrl = llmEndpointUrlInput?.value.trim() || defaultSettings.llmEndpointUrl;
  const normalizedEndpointUrl = normalizeEndpointUrl(rawEndpointUrl);

  const settings: StoredSettings = {
    openaiApiKey: openaiApiKeyInput?.value.trim() || "",
    openaiModel: openaiModelInput?.value.trim() || defaultSettings.openaiModel,
    llmEndpointType: (llmEndpointTypeSelect?.value as "openai" | "azure") || defaultSettings.llmEndpointType,
    llmEndpointUrl: normalizedEndpointUrl,
    azureDeploymentName: azureDeploymentNameInput?.value.trim() || "",
    summaryStyle:
      (summaryStyleSelect?.value as StoredSettings["summaryStyle"]) ?? defaultSettings.summaryStyle,
    language: languageInput?.value.trim() || defaultSettings.language,
    includeTimestamps: includeTimestampsInput?.checked ?? defaultSettings.includeTimestamps,
    cacheEnabled: cacheEnabledInput?.checked ?? defaultSettings.cacheEnabled,
  };

  await saveSettings(settings);
  if (llmEndpointUrlInput && normalizedEndpointUrl !== rawEndpointUrl) {
    llmEndpointUrlInput.value = normalizedEndpointUrl;
  }
  setStatus(
    normalizedEndpointUrl === rawEndpointUrl
      ? "Settings saved."
      : "Settings saved. Endpoint URL was auto-corrected."
  );
}

saveButton?.addEventListener("click", () => {
  void persist();
});

void load();
