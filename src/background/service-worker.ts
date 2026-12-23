import {
  addCustomSelector,
  getSettings,
  getTelemetry,
  removeCustomSelector,
  resetTelemetry,
  saveSettings,
  saveTelemetry,
} from '../shared/storage';
import {
  STORAGE_KEYS,
  type ActionType,
  type EngineId,
  type RuntimeMessage,
  type RuntimeResponse,
  type TabRuntimeState,
  type TabStatus,
  type VeilSettings,
} from '../shared/types';
import { getLocalDateKey, isDomainWhitelisted, normalizeDomain, parseTabUrl } from '../shared/utils';

const SESSION_KEYS = {
  mutedTabs: 'veil_muted_tabs',
  tabStates: 'veil_tab_states',
  spotifyStarts: 'veil_spotify_ad_starts',
} as const;

const MAX_LOGS = 250;
const MAX_DAILY_KEYS = 14;

const BADGE_BG_STEALTH = '#131918';
const BADGE_TEXT_STEALTH = '#10B981';
const BADGE_BG_ACTIVE = '#2A1F0E';
const BADGE_TEXT_ACTIVE = '#F59E0B';

let mutedByVeilTabs = new Set<number>();
let tabStates = new Map<number, TabRuntimeState>();
let spotifyAdStartByTab = new Map<number, number>();
let cachedSettings: VeilSettings | null = null;
let sessionHydrated = false;
let hydrationPromise: Promise<void> | null = null;

// Serializes concurrent telemetry updates across tabs so counts never clobber each other.
let telemetryQueue: Promise<void> = Promise.resolve();

function enqueueTelemetryWrite(task: () => Promise<void>): Promise<void> {
  telemetryQueue = telemetryQueue.then(task).catch((err) => {
    console.warn('[Veil SW] Telemetry write failed:', err);
  });
  return telemetryQueue;
}

async function ensureHydrated(): Promise<void> {
  if (sessionHydrated) return;
  if (!hydrationPromise) {
    hydrationPromise = (async () => {
      try {
        cachedSettings = await getSettings();
        if (chrome.storage.session) {
          const data = await chrome.storage.session.get([
            SESSION_KEYS.mutedTabs,
            SESSION_KEYS.tabStates,
            SESSION_KEYS.spotifyStarts,
          ]);
          const mutedArr = data[SESSION_KEYS.mutedTabs];
          if (Array.isArray(mutedArr)) {
            mutedByVeilTabs = new Set(mutedArr.filter((id): id is number => typeof id === 'number'));
          }
          const stateObj = data[SESSION_KEYS.tabStates];
          if (stateObj && typeof stateObj === 'object') {
            tabStates = new Map(
              Object.entries(stateObj as Record<string, TabRuntimeState>).map(([k, v]) => [
                Number(k),
                v,
              ])
            );
          }
          const startObj = data[SESSION_KEYS.spotifyStarts];
          if (startObj && typeof startObj === 'object') {
            spotifyAdStartByTab = new Map(
              Object.entries(startObj as Record<string, number>).map(([k, v]) => [Number(k), v])
            );
          }
        }
      } catch (err) {
        console.warn('[Veil SW] Session hydration error:', err);
      } finally {
        sessionHydrated = true;
      }
    })();
  }
  await hydrationPromise;
}

async function persistSession(): Promise<void> {
  if (!chrome.storage.session) return;
  const serializedStates: Record<string, TabRuntimeState> = {};
  for (const [tabId, state] of tabStates.entries()) {
    serializedStates[String(tabId)] = state;
  }
  const serializedStarts: Record<string, number> = {};
  for (const [tabId, ts] of spotifyAdStartByTab.entries()) {
    serializedStarts[String(tabId)] = ts;
  }
  try {
    await chrome.storage.session.set({
      [SESSION_KEYS.mutedTabs]: Array.from(mutedByVeilTabs),
      [SESSION_KEYS.tabStates]: serializedStates,
      [SESSION_KEYS.spotifyStarts]: serializedStarts,
    });
  } catch {
    // Ignore transient session write errors on closing browser.
  }
}

async function getCurrentSettings(): Promise<VeilSettings> {
  await ensureHydrated();
  if (!cachedSettings) {
    cachedSettings = await getSettings();
  }
  return cachedSettings;
}

function getOrCreateTabState(tabId: number, url?: string): TabRuntimeState {
  const existing = tabStates.get(tabId);
  if (existing) return existing;
  const parsed = parseTabUrl(url);
  const state: TabRuntimeState = {
    tabId,
    domain: parsed.hostname,
    engine: parsed.engine,
    count: 0,
    status: parsed.restricted ? 'SYSTEM' : 'STEALTH',
    mutedByVeil: mutedByVeilTabs.has(tabId),
    updatedAt: Date.now(),
  };
  tabStates.set(tabId, state);
  return state;
}

async function updateTabBadge(tabId: number): Promise<void> {
  const settings = await getCurrentSettings();
  const state = tabStates.get(tabId);
  if (!state || state.engine === 'system') {
    await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    return;
  }

  const isActiveTransition = state.status === 'WARPING' || state.status === 'MUTING';
  if (!settings.showBadgeCount && !isActiveTransition) {
    await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    return;
  }

  const domainPaused =
    !settings.globalEnabled || isDomainWhitelisted(state.domain, settings.whitelistedDomains);
  if (domainPaused) {
    await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    return;
  }

  if (isActiveTransition) {
    const label = state.status === 'WARPING' ? '16x' : 'M';
    await chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_BG_ACTIVE }).catch(() => {});
    await chrome.action.setBadgeTextColor?.({ tabId, color: BADGE_TEXT_ACTIVE }).catch(() => {});
    await chrome.action.setBadgeText({ tabId, text: label }).catch(() => {});
    return;
  }

  if (state.count <= 0) {
    await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    return;
  }

  const text = state.count > 999 ? '999+' : String(state.count);
  await chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_BG_STEALTH }).catch(() => {});
  await chrome.action.setBadgeTextColor?.({ tabId, color: BADGE_TEXT_STEALTH }).catch(() => {});
  await chrome.action.setBadgeText({ tabId, text }).catch(() => {});
}

async function recordEvent(params: {
  tabId?: number;
  domain: string;
  engine: EngineId;
  action: ActionType;
  detail: string;
  count: number;
  timeSavedMs: number;
}): Promise<void> {
  const cleanDomain = normalizeDomain(params.domain) || 'unknown';
  const countDelta = Math.max(0, Math.round(params.count));
  const timeDelta = Math.max(0, Math.round(params.timeSavedMs));

  if (typeof params.tabId === 'number') {
    const state = getOrCreateTabState(params.tabId);
    state.domain = cleanDomain;
    state.engine = params.engine;
    state.count += countDelta;
    state.updatedAt = Date.now();
    await persistSession();
    await updateTabBadge(params.tabId);
  }

  await enqueueTelemetryWrite(async () => {
    const telemetry = await getTelemetry();
    const todayKey = getLocalDateKey();

    telemetry.totalNeutralized += countDelta;
    telemetry.totalTimeSavedMs += timeDelta;
    telemetry.byEngine[params.engine] = (telemetry.byEngine[params.engine] ?? 0) + countDelta;

    const existingDay = telemetry.dailyStats[todayKey] ?? {
      date: todayKey,
      count: 0,
      timeSavedMs: 0,
      web: 0,
      youtube: 0,
      spotify: 0,
    };
    existingDay.count += countDelta;
    existingDay.timeSavedMs += timeDelta;
    existingDay[params.engine] += countDelta;
    telemetry.dailyStats[todayKey] = existingDay;

    // Trim old daily buckets to keep storage compact.
    const sortedKeys = Object.keys(telemetry.dailyStats).sort();
    while (sortedKeys.length > MAX_DAILY_KEYS) {
      const oldest = sortedKeys.shift();
      if (oldest) delete telemetry.dailyStats[oldest];
    }

    telemetry.logs.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
      domain: cleanDomain,
      engine: params.engine,
      action: params.action,
      detail: params.detail,
      count: countDelta,
      timeSavedMs: timeDelta,
    });
    if (telemetry.logs.length > MAX_LOGS) {
      telemetry.logs.length = MAX_LOGS;
    }

    await saveTelemetry(telemetry);
  });
}

async function handleSpotifyAdState(
  tabId: number,
  active: boolean,
  domain?: string,
  detail?: string
): Promise<void> {
  await ensureHydrated();
  const state = getOrCreateTabState(tabId);
  state.domain = normalizeDomain(domain || 'open.spotify.com') || 'open.spotify.com';
  state.engine = 'spotify';
  state.updatedAt = Date.now();

  if (active) {
    if (!spotifyAdStartByTab.has(tabId)) {
      spotifyAdStartByTab.set(tabId, Date.now());
    }
    state.status = 'MUTING';

    // Respect user-initiated mute state: only track tabs that Veil muted itself.
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab.mutedInfo?.muted && !mutedByVeilTabs.has(tabId)) {
        await chrome.tabs.update(tabId, { muted: true });
        mutedByVeilTabs.add(tabId);
        state.mutedByVeil = true;
      }
    } catch {
      // Tab closed before mute completed.
    }

    await persistSession();
    await updateTabBadge(tabId);
    return;
  }

  const startedAt = spotifyAdStartByTab.get(tabId);
  spotifyAdStartByTab.delete(tabId);
  state.status = 'STEALTH';

  if (mutedByVeilTabs.has(tabId)) {
    mutedByVeilTabs.delete(tabId);
    state.mutedByVeil = false;
    try {
      await chrome.tabs.update(tabId, { muted: false });
    } catch {
      // Tab may have been closed.
    }
  }

  await persistSession();
  await updateTabBadge(tabId);

  if (typeof startedAt === 'number') {
    const durationMs = Math.max(0, Date.now() - startedAt);
    const seconds = Math.round(durationMs / 1000);
    await recordEvent({
      tabId,
      domain: state.domain,
      engine: 'spotify',
      action: 'SPOTIFY_MUTE',
      detail: detail || (seconds > 0 ? `Muted audio ad for ${seconds}s` : 'Muted audio ad via tab guard'),
      count: 1,
      timeSavedMs: durationMs,
    });
  }
}

async function handleYoutubeWarpState(tabId: number, active: boolean, domain?: string): Promise<void> {
  await ensureHydrated();
  const state = getOrCreateTabState(tabId);
  state.domain = normalizeDomain(domain || 'youtube.com') || 'youtube.com';
  state.engine = 'youtube';
  state.status = active ? 'WARPING' : 'STEALTH';
  state.updatedAt = Date.now();
  await persistSession();
  await updateTabBadge(tabId);
}

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    const settings = await getSettings();
    await saveSettings(settings);
    const telemetry = await getTelemetry();
    await saveTelemetry(telemetry);
  })();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (STORAGE_KEYS.settings in changes) {
    cachedSettings = changes[STORAGE_KEYS.settings].newValue as VeilSettings;
    void (async () => {
      await ensureHydrated();
      for (const tabId of tabStates.keys()) {
        await updateTabBadge(tabId);
      }
    })();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    await ensureHydrated();
    mutedByVeilTabs.delete(tabId);
    tabStates.delete(tabId);
    spotifyAdStartByTab.delete(tabId);
    await persistSession();
  })();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'loading' || !tab.url) return;
  void (async () => {
    await ensureHydrated();
    const parsed = parseTabUrl(tab.url);

    // If a tab leaves Spotify Web while muted by Veil, restore audio cleanly.
    if (mutedByVeilTabs.has(tabId) && parsed.engine !== 'spotify') {
      mutedByVeilTabs.delete(tabId);
      spotifyAdStartByTab.delete(tabId);
      await chrome.tabs.update(tabId, { muted: false }).catch(() => {});
    }

    const status: TabStatus = parsed.restricted ? 'SYSTEM' : 'STEALTH';
    tabStates.set(tabId, {
      tabId,
      domain: parsed.hostname,
      engine: parsed.engine,
      count: 0,
      status,
      mutedByVeil: mutedByVeilTabs.has(tabId),
      updatedAt: Date.now(),
    });
    await persistSession();
    await updateTabBadge(tabId);
  })();
});

chrome.runtime.onMessage.addListener(
  (message: RuntimeMessage, sender, sendResponse: (res: RuntimeResponse) => void) => {
    const senderTabId = sender.tab?.id;

    void (async () => {
      try {
        await ensureHydrated();
        switch (message.type) {
          case 'REPORT_EVENT': {
            await recordEvent({
              tabId: senderTabId,
              domain: message.domain || sender.tab?.url || 'unknown',
              engine: message.engine,
              action: message.action,
              detail: message.detail,
              count: message.count ?? 1,
              timeSavedMs: message.timeSavedMs ?? 0,
            });
            sendResponse({ ok: true });
            break;
          }

          case 'SPOTIFY_AD_STATE': {
            if (typeof senderTabId === 'number') {
              await handleSpotifyAdState(
                senderTabId,
                message.active,
                message.domain,
                message.detail
              );
            }
            sendResponse({ ok: true });
            break;
          }

          case 'YT_WARP_STATE': {
            if (typeof senderTabId === 'number') {
              await handleYoutubeWarpState(senderTabId, message.active, message.domain);
            }
            sendResponse({ ok: true });
            break;
          }

          case 'GET_TAB_STATE': {
            const state = tabStates.get(message.tabId) ?? null;
            sendResponse({ ok: true, data: state });
            break;
          }

          case 'ADD_CUSTOM_SELECTOR': {
            const updated = await addCustomSelector(message.domain, message.selector);
            cachedSettings = updated;
            sendResponse({ ok: true, data: updated });
            break;
          }

          case 'REMOVE_CUSTOM_SELECTOR': {
            const updated = await removeCustomSelector(message.domain, message.selector);
            cachedSettings = updated;
            sendResponse({ ok: true, data: updated });
            break;
          }

          case 'RESET_TELEMETRY': {
            await enqueueTelemetryWrite(async () => {
              await resetTelemetry();
            });
            for (const state of tabStates.values()) {
              state.count = 0;
              await updateTabBadge(state.tabId);
            }
            await persistSession();
            sendResponse({ ok: true });
            break;
          }

          default: {
            sendResponse({ ok: false, error: 'Unhandled message type' });
          }
        }
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : 'Service worker error',
        });
      }
    })();

    return true;
  }
);
