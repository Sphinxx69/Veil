import {
  DEFAULT_SETTINGS,
  DEFAULT_TELEMETRY,
  STORAGE_KEYS,
  type VeilExportPayload,
  type VeilSettings,
  type VeilTelemetry,
} from './types';
import { getLocalDateKey, normalizeDomain } from './utils';

const hasChromeStorage = (): boolean =>
  typeof chrome !== 'undefined' && Boolean(chrome.storage?.local);

const fallbackStore: {
  settings: VeilSettings;
  telemetry: VeilTelemetry;
} = {
  settings: { ...DEFAULT_SETTINGS, whitelistedDomains: [], customSelectors: {} },
  telemetry: createPreviewTelemetry(),
};

const fallbackListeners = new Set<
  (changes: { settings?: VeilSettings; telemetry?: VeilTelemetry }) => void
>();

function createPreviewTelemetry(): VeilTelemetry {
  const today = new Date();
  const dailyStats: VeilTelemetry['dailyStats'] = {};
  const seed = [
    { count: 14, saved: 95000, web: 9, youtube: 3, spotify: 2 },
    { count: 22, saved: 162000, web: 14, youtube: 5, spotify: 3 },
    { count: 18, saved: 118000, web: 11, youtube: 5, spotify: 2 },
    { count: 31, saved: 248000, web: 19, youtube: 8, spotify: 4 },
    { count: 27, saved: 204000, web: 17, youtube: 7, spotify: 3 },
    { count: 19, saved: 142000, web: 12, youtube: 5, spotify: 2 },
    { count: 24, saved: 186000, web: 15, youtube: 6, spotify: 3 },
  ];
  seed.forEach((entry, idx) => {
    const d = new Date(today);
    d.setDate(today.getDate() - (6 - idx));
    const key = getLocalDateKey(d);
    dailyStats[key] = {
      date: key,
      count: entry.count,
      timeSavedMs: entry.saved,
      web: entry.web,
      youtube: entry.youtube,
      spotify: entry.spotify,
    };
  });
  return {
    totalNeutralized: 155,
    totalTimeSavedMs: 1155000,
    byEngine: { web: 97, youtube: 39, spotify: 19 },
    dailyStats,
    logs: [
      {
        id: 'preview-1',
        timestamp: Date.now() - 12000,
        domain: 'youtube.com',
        engine: 'youtube',
        action: 'YT_WARP',
        detail: 'Skipped pre-roll ad in 0.4s',
        count: 1,
        timeSavedMs: 15000,
      },
      {
        id: 'preview-2',
        timestamp: Date.now() - 48000,
        domain: 'open.spotify.com',
        engine: 'spotify',
        action: 'SPOTIFY_MUTE',
        detail: 'Muted audio ad via tab guard',
        count: 1,
        timeSavedMs: 30000,
      },
      {
        id: 'preview-3',
        timestamp: Date.now() - 115000,
        domain: 'example.com',
        engine: 'web',
        action: 'WEB_GHOST',
        detail: 'Ghosted 3 ad containers off-screen',
        count: 3,
        timeSavedMs: 0,
      },
    ],
  };
}

export function mergeSettings(raw: unknown): VeilSettings {
  const input = typeof raw === 'object' && raw !== null ? (raw as Partial<VeilSettings>) : {};
  const whitelistedDomains = Array.isArray(input.whitelistedDomains)
    ? Array.from(
        new Set(
          input.whitelistedDomains
            .filter((d): d is string => typeof d === 'string')
            .map(normalizeDomain)
            .filter(Boolean)
        )
      )
    : [...DEFAULT_SETTINGS.whitelistedDomains];

  const customSelectors: Record<string, string[]> = {};
  if (input.customSelectors && typeof input.customSelectors === 'object') {
    for (const [domain, list] of Object.entries(input.customSelectors)) {
      const cleanDomain = normalizeDomain(domain);
      if (!cleanDomain || !Array.isArray(list)) continue;
      const cleanList = Array.from(
        new Set(list.filter((s): s is string => typeof s === 'string' && s.trim().length > 0))
      );
      if (cleanList.length > 0) {
        customSelectors[cleanDomain] = cleanList;
      }
    }
  }

  return {
    globalEnabled:
      typeof input.globalEnabled === 'boolean' ? input.globalEnabled : DEFAULT_SETTINGS.globalEnabled,
    webStealthEnabled:
      typeof input.webStealthEnabled === 'boolean'
        ? input.webStealthEnabled
        : DEFAULT_SETTINGS.webStealthEnabled,
    youtubeWarpEnabled:
      typeof input.youtubeWarpEnabled === 'boolean'
        ? input.youtubeWarpEnabled
        : DEFAULT_SETTINGS.youtubeWarpEnabled,
    spotifyGuardEnabled:
      typeof input.spotifyGuardEnabled === 'boolean'
        ? input.spotifyGuardEnabled
        : DEFAULT_SETTINGS.spotifyGuardEnabled,
    youtubeWarpBadge:
      typeof input.youtubeWarpBadge === 'boolean'
        ? input.youtubeWarpBadge
        : DEFAULT_SETTINGS.youtubeWarpBadge,
    spotifyDeepSkip:
      typeof input.spotifyDeepSkip === 'boolean'
        ? input.spotifyDeepSkip
        : DEFAULT_SETTINGS.spotifyDeepSkip,
    unlockScrollTraps:
      typeof input.unlockScrollTraps === 'boolean'
        ? input.unlockScrollTraps
        : DEFAULT_SETTINGS.unlockScrollTraps,
    showBadgeCount:
      typeof input.showBadgeCount === 'boolean'
        ? input.showBadgeCount
        : DEFAULT_SETTINGS.showBadgeCount,
    whitelistedDomains,
    customSelectors,
  };
}

export function mergeTelemetry(raw: unknown): VeilTelemetry {
  const input = typeof raw === 'object' && raw !== null ? (raw as Partial<VeilTelemetry>) : {};
  const byEngine = input.byEngine ?? DEFAULT_TELEMETRY.byEngine;
  return {
    totalNeutralized:
      typeof input.totalNeutralized === 'number' && Number.isFinite(input.totalNeutralized)
        ? Math.max(0, input.totalNeutralized)
        : 0,
    totalTimeSavedMs:
      typeof input.totalTimeSavedMs === 'number' && Number.isFinite(input.totalTimeSavedMs)
        ? Math.max(0, input.totalTimeSavedMs)
        : 0,
    byEngine: {
      web: typeof byEngine.web === 'number' ? Math.max(0, byEngine.web) : 0,
      youtube: typeof byEngine.youtube === 'number' ? Math.max(0, byEngine.youtube) : 0,
      spotify: typeof byEngine.spotify === 'number' ? Math.max(0, byEngine.spotify) : 0,
    },
    dailyStats:
      input.dailyStats && typeof input.dailyStats === 'object' ? { ...input.dailyStats } : {},
    logs: Array.isArray(input.logs) ? input.logs.slice(0, 250) : [],
  };
}

export async function getSettings(): Promise<VeilSettings> {
  if (!hasChromeStorage()) {
    return mergeSettings(fallbackStore.settings);
  }
  const result = await chrome.storage.local.get(STORAGE_KEYS.settings);
  return mergeSettings(result[STORAGE_KEYS.settings]);
}

export async function saveSettings(settings: VeilSettings): Promise<VeilSettings> {
  const merged = mergeSettings(settings);
  if (!hasChromeStorage()) {
    fallbackStore.settings = merged;
    fallbackListeners.forEach((cb) => cb({ settings: merged }));
    return merged;
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: merged });
  return merged;
}

export async function updateSettings(patch: Partial<VeilSettings>): Promise<VeilSettings> {
  const current = await getSettings();
  return saveSettings({ ...current, ...patch });
}

export async function getTelemetry(): Promise<VeilTelemetry> {
  if (!hasChromeStorage()) {
    return mergeTelemetry(fallbackStore.telemetry);
  }
  const result = await chrome.storage.local.get(STORAGE_KEYS.telemetry);
  return mergeTelemetry(result[STORAGE_KEYS.telemetry]);
}

export async function saveTelemetry(telemetry: VeilTelemetry): Promise<VeilTelemetry> {
  const merged = mergeTelemetry(telemetry);
  if (!hasChromeStorage()) {
    fallbackStore.telemetry = merged;
    fallbackListeners.forEach((cb) => cb({ telemetry: merged }));
    return merged;
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.telemetry]: merged });
  return merged;
}

export async function resetTelemetry(): Promise<VeilTelemetry> {
  const clean: VeilTelemetry = {
    totalNeutralized: 0,
    totalTimeSavedMs: 0,
    byEngine: { web: 0, youtube: 0, spotify: 0 },
    dailyStats: {},
    logs: [],
  };
  return saveTelemetry(clean);
}

export async function clearActivityLogs(): Promise<VeilTelemetry> {
  const current = await getTelemetry();
  return saveTelemetry({ ...current, logs: [] });
}

export async function toggleDomainWhitelist(domain: string): Promise<VeilSettings> {
  const clean = normalizeDomain(domain);
  const current = await getSettings();
  if (!clean) return current;
  const exists = current.whitelistedDomains.includes(clean);
  const whitelistedDomains = exists
    ? current.whitelistedDomains.filter((d) => d !== clean)
    : [...current.whitelistedDomains, clean].sort();
  return saveSettings({ ...current, whitelistedDomains });
}

export async function addCustomSelector(domain: string, selector: string): Promise<VeilSettings> {
  const cleanDomain = normalizeDomain(domain);
  const cleanSelector = selector.trim();
  const current = await getSettings();
  if (!cleanDomain || !cleanSelector) return current;
  const list = current.customSelectors[cleanDomain] ?? [];
  if (list.includes(cleanSelector)) return current;
  return saveSettings({
    ...current,
    customSelectors: {
      ...current.customSelectors,
      [cleanDomain]: [...list, cleanSelector],
    },
  });
}

export async function removeCustomSelector(
  domain: string,
  selector: string
): Promise<VeilSettings> {
  const cleanDomain = normalizeDomain(domain);
  const current = await getSettings();
  const list = current.customSelectors[cleanDomain];
  if (!list) return current;
  const nextList = list.filter((s) => s !== selector);
  const nextSelectors = { ...current.customSelectors };
  if (nextList.length === 0) {
    delete nextSelectors[cleanDomain];
  } else {
    nextSelectors[cleanDomain] = nextList;
  }
  return saveSettings({ ...current, customSelectors: nextSelectors });
}

export function subscribeStorageChanges(
  callback: (changes: { settings?: VeilSettings; telemetry?: VeilTelemetry }) => void
): () => void {
  if (!hasChromeStorage()) {
    fallbackListeners.add(callback);
    return () => {
      fallbackListeners.delete(callback);
    };
  }

  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string
  ) => {
    if (areaName !== 'local') return;
    const payload: { settings?: VeilSettings; telemetry?: VeilTelemetry } = {};
    if (STORAGE_KEYS.settings in changes) {
      payload.settings = mergeSettings(changes[STORAGE_KEYS.settings].newValue);
    }
    if (STORAGE_KEYS.telemetry in changes) {
      payload.telemetry = mergeTelemetry(changes[STORAGE_KEYS.telemetry].newValue);
    }
    if (payload.settings || payload.telemetry) {
      callback(payload);
    }
  };

  chrome.storage.onChanged.addListener(listener);
  return () => {
    chrome.storage.onChanged.removeListener(listener);
  };
}

export function exportSettingsJson(settings: VeilSettings): string {
  const payload: VeilExportPayload = {
    schema: 'veil-config',
    version: 1,
    exportedAt: Date.now(),
    settings: mergeSettings(settings),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseImportedSettingsJson(rawJson: string): VeilSettings {
  const parsed: unknown = JSON.parse(rawJson);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Invalid JSON structure.');
  }
  const candidate = parsed as Partial<VeilExportPayload> & Partial<VeilSettings>;
  if (candidate.schema === 'veil-config' && candidate.settings) {
    return mergeSettings(candidate.settings);
  }
  if ('globalEnabled' in candidate || 'whitelistedDomains' in candidate || 'customSelectors' in candidate) {
    return mergeSettings(candidate);
  }
  throw new Error('Unrecognized Veil configuration format.');
}
