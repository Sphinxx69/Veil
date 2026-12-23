import { safeAddStorageListener, safeChromeCall } from './safe-chrome';
import {
  DEFAULT_SETTINGS,
  DEFAULT_TELEMETRY,
  MAX_ACTIVITY_LOGS,
  STORAGE_KEYS,
  type ActivityLogEntry,
  type DailyStat,
  type SpotifyMode,
  type VeilExportPayload,
  type VeilSettings,
  type VeilTelemetry,
} from './types';
import { getLocalDateKey, isValidCssSelector, normalizeDomain } from './utils';

const hasChromeStorage = (): boolean =>
  typeof chrome !== 'undefined' && Boolean(chrome.storage?.local);

const fallbackStore: {
  settings: VeilSettings;
  telemetry: VeilTelemetry;
} = {
  settings: {
    ...DEFAULT_SETTINGS,
    snoozedDomains: {},
    whitelistedDomains: [],
    customSelectors: {},
  },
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
        action: 'SPOTIFY_AD_BLOCKED',
        detail: 'Spoofed ad-logic payload with 200 OK',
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

function clampNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.round(value));
}

function sanitizeSpotifyMode(raw: unknown, legacyDeepSkip?: unknown): SpotifyMode {
  if (raw === 'block_and_skip' || raw === 'stealth_mute_only') return raw;
  if (legacyDeepSkip === false) return 'stealth_mute_only';
  return DEFAULT_SETTINGS.spotifyMode;
}

export function mergeSettings(raw: unknown): VeilSettings {
  const input =
    typeof raw === 'object' && raw !== null
      ? (raw as Partial<VeilSettings> & { spotifyDeepSkip?: boolean })
      : {};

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
        new Set(
          list
            .filter((s): s is string => typeof s === 'string')
            .map((s) => s.trim())
            .filter((s) => isValidCssSelector(s))
        )
      );
      if (cleanList.length > 0) {
        customSelectors[cleanDomain] = cleanList;
      }
    }
  }

  const now = Date.now();
  const snoozedDomains: Record<string, number> = {};
  if (input.snoozedDomains && typeof input.snoozedDomains === 'object') {
    for (const [domain, until] of Object.entries(input.snoozedDomains)) {
      const cleanDomain = normalizeDomain(domain);
      if (
        cleanDomain &&
        typeof until === 'number' &&
        Number.isFinite(until) &&
        until > now
      ) {
        snoozedDomains[cleanDomain] = Math.round(until);
      }
    }
  }

  return {
    globalEnabled:
      typeof input.globalEnabled === 'boolean'
        ? input.globalEnabled
        : DEFAULT_SETTINGS.globalEnabled,
    safeMode:
      typeof input.safeMode === 'boolean' ? input.safeMode : DEFAULT_SETTINGS.safeMode,
    webStealthEnabled:
      typeof input.webStealthEnabled === 'boolean'
        ? input.webStealthEnabled
        : DEFAULT_SETTINGS.webStealthEnabled,
    collapseWrappers:
      typeof input.collapseWrappers === 'boolean'
        ? input.collapseWrappers
        : DEFAULT_SETTINGS.collapseWrappers,
    youtubeWarpEnabled:
      typeof input.youtubeWarpEnabled === 'boolean'
        ? input.youtubeWarpEnabled
        : DEFAULT_SETTINGS.youtubeWarpEnabled,
    youtubeWarpBadge:
      typeof input.youtubeWarpBadge === 'boolean'
        ? input.youtubeWarpBadge
        : DEFAULT_SETTINGS.youtubeWarpBadge,
    ytShortsSkip:
      typeof input.ytShortsSkip === 'boolean'
        ? input.ytShortsSkip
        : DEFAULT_SETTINGS.ytShortsSkip,
    spotifyGuardEnabled:
      typeof input.spotifyGuardEnabled === 'boolean'
        ? input.spotifyGuardEnabled
        : DEFAULT_SETTINGS.spotifyGuardEnabled,
    spotifyMode: sanitizeSpotifyMode(input.spotifyMode, input.spotifyDeepSkip),
    unlockScrollTraps:
      typeof input.unlockScrollTraps === 'boolean'
        ? input.unlockScrollTraps
        : DEFAULT_SETTINGS.unlockScrollTraps,
    showBadgeCount:
      typeof input.showBadgeCount === 'boolean'
        ? input.showBadgeCount
        : DEFAULT_SETTINGS.showBadgeCount,
    snoozedDomains,
    whitelistedDomains,
    customSelectors,
  };
}

function sanitizeDailyStat(key: string, raw: unknown): DailyStat | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const entry = raw as Partial<DailyStat>;
  return {
    date: typeof entry.date === 'string' && entry.date ? entry.date : key,
    count: clampNonNegativeInt(entry.count),
    timeSavedMs: clampNonNegativeInt(entry.timeSavedMs),
    web: clampNonNegativeInt(entry.web),
    youtube: clampNonNegativeInt(entry.youtube),
    spotify: clampNonNegativeInt(entry.spotify),
  };
}

function sanitizeLogEntry(raw: unknown): ActivityLogEntry | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const entry = raw as Partial<ActivityLogEntry>;
  const engine =
    entry.engine === 'web' || entry.engine === 'youtube' || entry.engine === 'spotify'
      ? entry.engine
      : null;
  if (!engine || typeof entry.action !== 'string') return null;
  return {
    id:
      typeof entry.id === 'string' && entry.id
        ? entry.id
        : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: clampNonNegativeInt(entry.timestamp, Date.now()),
    domain: typeof entry.domain === 'string' ? normalizeDomain(entry.domain) || 'unknown' : 'unknown',
    engine,
    action: entry.action as ActivityLogEntry['action'],
    detail: typeof entry.detail === 'string' ? entry.detail.slice(0, 240) : '',
    count: clampNonNegativeInt(entry.count, 1),
    timeSavedMs: clampNonNegativeInt(entry.timeSavedMs),
  };
}

export function mergeTelemetry(raw: unknown): VeilTelemetry {
  const input = typeof raw === 'object' && raw !== null ? (raw as Partial<VeilTelemetry>) : {};
  const byEngine = input.byEngine ?? DEFAULT_TELEMETRY.byEngine;

  const dailyStats: Record<string, DailyStat> = {};
  if (input.dailyStats && typeof input.dailyStats === 'object') {
    for (const [k, v] of Object.entries(input.dailyStats)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
      const clean = sanitizeDailyStat(k, v);
      if (clean) dailyStats[k] = clean;
    }
  }

  const logs: ActivityLogEntry[] = [];
  if (Array.isArray(input.logs)) {
    for (const item of input.logs) {
      if (logs.length >= MAX_ACTIVITY_LOGS) break;
      const clean = sanitizeLogEntry(item);
      if (clean) logs.push(clean);
    }
  }

  return {
    totalNeutralized: clampNonNegativeInt(input.totalNeutralized),
    totalTimeSavedMs: clampNonNegativeInt(input.totalTimeSavedMs),
    byEngine: {
      web: clampNonNegativeInt(byEngine.web),
      youtube: clampNonNegativeInt(byEngine.youtube),
      spotify: clampNonNegativeInt(byEngine.spotify),
    },
    dailyStats,
    logs,
  };
}

export async function getSettings(): Promise<VeilSettings> {
  if (!hasChromeStorage()) {
    return mergeSettings(fallbackStore.settings);
  }
  return safeChromeCall(async () => {
    const result = await chrome.storage.local.get(STORAGE_KEYS.settings);
    return mergeSettings(result[STORAGE_KEYS.settings]);
  }, mergeSettings(DEFAULT_SETTINGS));
}

export async function saveSettings(settings: VeilSettings): Promise<VeilSettings> {
  const merged = mergeSettings(settings);
  if (!hasChromeStorage()) {
    fallbackStore.settings = merged;
    fallbackListeners.forEach((cb) => cb({ settings: merged }));
    return merged;
  }
  await safeChromeCall(
    () => chrome.storage.local.set({ [STORAGE_KEYS.settings]: merged }),
    undefined
  );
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
  return safeChromeCall(async () => {
    const result = await chrome.storage.local.get(STORAGE_KEYS.telemetry);
    return mergeTelemetry(result[STORAGE_KEYS.telemetry]);
  }, mergeTelemetry(DEFAULT_TELEMETRY));
}

export async function saveTelemetry(telemetry: VeilTelemetry): Promise<VeilTelemetry> {
  const merged = mergeTelemetry(telemetry);
  if (!hasChromeStorage()) {
    fallbackStore.telemetry = merged;
    fallbackListeners.forEach((cb) => cb({ telemetry: merged }));
    return merged;
  }
  await safeChromeCall(
    () => chrome.storage.local.set({ [STORAGE_KEYS.telemetry]: merged }),
    undefined
  );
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

export async function resetCorruptedSettingsPreservingRules(): Promise<VeilSettings> {
  const existing = await getSettings();
  return saveSettings({
    ...DEFAULT_SETTINGS,
    whitelistedDomains: existing.whitelistedDomains,
    customSelectors: existing.customSelectors,
  });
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
  if (!cleanDomain || !isValidCssSelector(cleanSelector)) return current;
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

export async function clearDomainSelectors(domain: string): Promise<VeilSettings> {
  const cleanDomain = normalizeDomain(domain);
  const current = await getSettings();
  if (!cleanDomain || !(cleanDomain in current.customSelectors)) return current;
  const nextSelectors = { ...current.customSelectors };
  delete nextSelectors[cleanDomain];
  return saveSettings({ ...current, customSelectors: nextSelectors });
}

export async function getStorageIntegrityInfo(): Promise<{
  bytesUsed: number;
  valid: boolean;
}> {
  if (!hasChromeStorage()) {
    const raw = JSON.stringify({
      [STORAGE_KEYS.settings]: fallbackStore.settings,
      [STORAGE_KEYS.telemetry]: fallbackStore.telemetry,
    });
    return { bytesUsed: raw.length, valid: true };
  }
  return safeChromeCall(
    async () => {
      const bytesUsed = chrome.storage.local.getBytesInUse
        ? await chrome.storage.local.getBytesInUse(null)
        : JSON.stringify(await chrome.storage.local.get(null)).length;
      const raw = await chrome.storage.local.get([STORAGE_KEYS.settings, STORAGE_KEYS.telemetry]);
      const validSettings =
        raw[STORAGE_KEYS.settings] === undefined ||
        (typeof raw[STORAGE_KEYS.settings] === 'object' && raw[STORAGE_KEYS.settings] !== null);
      const validTelemetry =
        raw[STORAGE_KEYS.telemetry] === undefined ||
        (typeof raw[STORAGE_KEYS.telemetry] === 'object' && raw[STORAGE_KEYS.telemetry] !== null);
      return { bytesUsed, valid: validSettings && validTelemetry };
    },
    { bytesUsed: 0, valid: false }
  );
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

  return safeAddStorageListener((changes, areaName) => {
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
  });
}

export function exportSettingsJson(settings: VeilSettings): string {
  const payload: VeilExportPayload = {
    schema: 'veil-config',
    version: 2,
    exportedAt: Date.now(),
    settings: mergeSettings(settings),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseImportedSettingsJson(rawJson: string): VeilSettings {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Malformed JSON file. Check syntax and try again.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Invalid JSON root object.');
  }

  const candidate = parsed as Record<string, unknown>;
  let settingsRaw: Record<string, unknown>;

  if (candidate.schema === 'veil-config') {
    if (typeof candidate.settings !== 'object' || candidate.settings === null || Array.isArray(candidate.settings)) {
      throw new Error('Config payload is missing a valid settings object.');
    }
    settingsRaw = candidate.settings as Record<string, unknown>;
  } else if (
    'globalEnabled' in candidate ||
    'whitelistedDomains' in candidate ||
    'customSelectors' in candidate
  ) {
    settingsRaw = candidate;
  } else {
    throw new Error('Unrecognized Veil configuration schema.');
  }

  const boolKeys = [
    'globalEnabled',
    'safeMode',
    'webStealthEnabled',
    'collapseWrappers',
    'youtubeWarpEnabled',
    'youtubeWarpBadge',
    'ytShortsSkip',
    'spotifyGuardEnabled',
    'unlockScrollTraps',
    'showBadgeCount',
  ];
  for (const key of boolKeys) {
    if (key in settingsRaw && typeof settingsRaw[key] !== 'boolean') {
      throw new Error(`Invalid boolean value for "${key}".`);
    }
  }
  if (
    'spotifyMode' in settingsRaw &&
    settingsRaw.spotifyMode !== 'block_and_skip' &&
    settingsRaw.spotifyMode !== 'stealth_mute_only'
  ) {
    throw new Error('Invalid value for "spotifyMode".');
  }
  if ('whitelistedDomains' in settingsRaw && !Array.isArray(settingsRaw.whitelistedDomains)) {
    throw new Error('Field "whitelistedDomains" must be an array.');
  }
  if (
    'customSelectors' in settingsRaw &&
    (typeof settingsRaw.customSelectors !== 'object' ||
      settingsRaw.customSelectors === null ||
      Array.isArray(settingsRaw.customSelectors))
  ) {
    throw new Error('Field "customSelectors" must be a domain-to-selectors map.');
  }

  return mergeSettings(settingsRaw);
}
