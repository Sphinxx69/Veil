import {
  addCustomSelector,
  clearDomainSelectors,
  getSettings,
  getStorageIntegrityInfo,
  getTelemetry,
  mergeSettings,
  removeCustomSelector,
  resetTelemetry,
  saveSettings,
  saveTelemetry,
} from '../shared/storage';
import {
  DEFAULT_FAILSAFE_STATE,
  DEFAULT_SNOOZE_MS,
  DNR_SPOTIFY_RULESET_ID,
  MAX_ACTIVITY_LOGS,
  STORAGE_KEYS,
  type ActionType,
  type DiagnosticsSnapshot,
  type EngineId,
  type FailSafeState,
  type RuntimeMessage,
  type RuntimeResponse,
  type TabRuntimeState,
  type TabStatus,
  type VeilSettings,
} from '../shared/types';
import {
  getLocalDateKey,
  isDomainSnoozed,
  isDomainWhitelisted,
  normalizeDomain,
  parseTabUrl,
} from '../shared/utils';

const SESSION_KEYS = {
  mutedTabs: 'veil_muted_tabs',
  tabStates: 'veil_tab_states',
  spotifyStarts: 'veil_spotify_ad_starts',
  spotifySignals: 'veil_spotify_ad_signals',
  failSafe: 'veil_failsafe_state',
} as const;

const SNOOZE_ALARM_PREFIX = 'veil_snooze:';
const MAX_DAILY_KEYS = 14;
const SILENT_MP3_ASSET = 'assets/noop-0.5s.mp3';

const BADGE_BG = '#181A20';
const BADGE_TEXT = '#ECEEF2';

// Atomic queues prevent concurrent writes from overwriting state across tabs or wakeups.
let telemetryQueue: Promise<void> = Promise.resolve();
let sessionQueue: Promise<void> = Promise.resolve();

interface SessionSnapshot {
  mutedByVeilTabs: number[];
  tabStates: Record<string, TabRuntimeState>;
  spotifyAdStarts: Record<string, number>;
  spotifyAdSignals: Record<string, string>;
  failSafe: FailSafeState;
}

function enqueueTelemetryWrite(task: () => Promise<void>): Promise<void> {
  telemetryQueue = telemetryQueue.then(task).catch((err) => {
    console.warn('[Veil SW] Telemetry queue error:', err);
  });
  return telemetryQueue;
}

function enqueueSessionUpdate<T>(task: (snap: SessionSnapshot) => Promise<T> | T): Promise<T> {
  const run = sessionQueue.then(async () => {
    const snap = await readSession();
    return task(snap);
  });
  sessionQueue = run.then(
    () => undefined,
    (err) => {
      console.warn('[Veil SW] Session queue error:', err);
    }
  );
  return run;
}

async function readSession(): Promise<SessionSnapshot> {
  const empty: SessionSnapshot = {
    mutedByVeilTabs: [],
    tabStates: {},
    spotifyAdStarts: {},
    spotifyAdSignals: {},
    failSafe: { ...DEFAULT_FAILSAFE_STATE },
  };
  if (!chrome.storage.session) return empty;
  try {
    const raw = await chrome.storage.session.get([
      SESSION_KEYS.mutedTabs,
      SESSION_KEYS.tabStates,
      SESSION_KEYS.spotifyStarts,
      SESSION_KEYS.spotifySignals,
      SESSION_KEYS.failSafe,
    ]);
    const mutedArr = Array.isArray(raw[SESSION_KEYS.mutedTabs])
      ? (raw[SESSION_KEYS.mutedTabs] as unknown[]).filter(
          (id): id is number => typeof id === 'number'
        )
      : [];
    const tabStates =
      raw[SESSION_KEYS.tabStates] && typeof raw[SESSION_KEYS.tabStates] === 'object'
        ? (raw[SESSION_KEYS.tabStates] as Record<string, TabRuntimeState>)
        : {};
    const spotifyAdStarts =
      raw[SESSION_KEYS.spotifyStarts] && typeof raw[SESSION_KEYS.spotifyStarts] === 'object'
        ? (raw[SESSION_KEYS.spotifyStarts] as Record<string, number>)
        : {};
    const spotifyAdSignals =
      raw[SESSION_KEYS.spotifySignals] && typeof raw[SESSION_KEYS.spotifySignals] === 'object'
        ? (raw[SESSION_KEYS.spotifySignals] as Record<string, string>)
        : {};
    const rawFail = raw[SESSION_KEYS.failSafe] as Partial<FailSafeState> | undefined;
    const failSafe: FailSafeState = {
      ...DEFAULT_FAILSAFE_STATE,
      ...(rawFail && typeof rawFail === 'object' ? rawFail : {}),
    };
    return { mutedByVeilTabs: mutedArr, tabStates, spotifyAdStarts, spotifyAdSignals, failSafe };
  } catch {
    return empty;
  }
}

async function writeSession(partial: Partial<SessionSnapshot>): Promise<void> {
  if (!chrome.storage.session) return;
  const payload: Record<string, unknown> = {};
  if (partial.mutedByVeilTabs !== undefined) {
    payload[SESSION_KEYS.mutedTabs] = Array.from(new Set(partial.mutedByVeilTabs));
  }
  if (partial.tabStates !== undefined) {
    payload[SESSION_KEYS.tabStates] = partial.tabStates;
  }
  if (partial.spotifyAdStarts !== undefined) {
    payload[SESSION_KEYS.spotifyStarts] = partial.spotifyAdStarts;
  }
  if (partial.spotifyAdSignals !== undefined) {
    payload[SESSION_KEYS.spotifySignals] = partial.spotifyAdSignals;
  }
  if (partial.failSafe !== undefined) {
    payload[SESSION_KEYS.failSafe] = partial.failSafe;
  }
  try {
    await chrome.storage.session.set(payload);
  } catch {
    // Ignore transient errors during browser shutdown.
  }
}

function makeDefaultTabState(tabId: number, url?: string, mutedByVeil = false): TabRuntimeState {
  const parsed = parseTabUrl(url);
  return {
    tabId,
    domain: parsed.hostname,
    engine: parsed.engine,
    count: 0,
    status: parsed.restricted ? 'SYSTEM' : 'STEALTH',
    mutedByVeil,
    updatedAt: Date.now(),
  };
}

async function recoverOrphanedMutedTabs(): Promise<void> {
  await enqueueSessionUpdate(async (snap) => {
    if (snap.mutedByVeilTabs.length === 0) return;
    for (const tabId of snap.mutedByVeilTabs) {
      await chrome.tabs.update(tabId, { muted: false }).catch(() => {});
      const key = String(tabId);
      if (snap.tabStates[key]) {
        snap.tabStates[key] = {
          ...snap.tabStates[key],
          mutedByVeil: false,
          status: snap.tabStates[key].status === 'MUTING' ? 'STEALTH' : snap.tabStates[key].status,
          updatedAt: Date.now(),
        };
      }
      delete snap.spotifyAdStarts[key];
      delete snap.spotifyAdSignals[key];
    }
    await writeSession({
      mutedByVeilTabs: [],
      tabStates: snap.tabStates,
      spotifyAdStarts: snap.spotifyAdStarts,
      spotifyAdSignals: snap.spotifyAdSignals,
    });
  });
}

async function syncSpotifyDnrRuleset(): Promise<boolean> {
  if (!chrome.declarativeNetRequest?.updateEnabledRulesets) return false;
  const settings = await getSettings();
  const snap = await readSession();
  const spotifyWhitelisted = isDomainWhitelisted('open.spotify.com', settings.whitelistedDomains);
  const spotifySnoozed = Boolean(isDomainSnoozed('open.spotify.com', settings.snoozedDomains));

  const shouldEnable =
    settings.globalEnabled &&
    !settings.safeMode &&
    settings.spotifyGuardEnabled &&
    settings.spotifyMode === 'block_and_skip' &&
    !spotifyWhitelisted &&
    !spotifySnoozed &&
    !snap.failSafe.spotifyCircuitBreakerTripped;

  try {
    await chrome.declarativeNetRequest.updateEnabledRulesets(
      shouldEnable
        ? { enableRulesetIds: [DNR_SPOTIFY_RULESET_ID] }
        : { disableRulesetIds: [DNR_SPOTIFY_RULESET_ID] }
    );
  } catch (err) {
    console.warn('[Veil SW] DNR update failed:', err);
  }

  await enqueueSessionUpdate(async (current) => {
    current.failSafe = {
      ...current.failSafe,
      dnrSpotifyActive: shouldEnable,
      updatedAt: Date.now(),
    };
    await writeSession({ failSafe: current.failSafe });
  });

  return shouldEnable;
}

async function updateTabBadge(tabId: number, explicitState?: TabRuntimeState): Promise<void> {
  const settings = await getSettings();
  let state = explicitState;
  if (!state) {
    const snap = await readSession();
    state = snap.tabStates[String(tabId)];
  }
  if (!state || state.engine === 'system') {
    await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    return;
  }

  const snoozed = Boolean(isDomainSnoozed(state.domain, settings.snoozedDomains));
  const whitelisted = isDomainWhitelisted(state.domain, settings.whitelistedDomains);
  const paused = !settings.globalEnabled || whitelisted || snoozed;

  if (!settings.showBadgeCount || paused || state.count <= 0) {
    await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    return;
  }

  const text = state.count > 999 ? '999+' : String(state.count);
  await chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_BG }).catch(() => {});
  await chrome.action.setBadgeTextColor?.({ tabId, color: BADGE_TEXT }).catch(() => {});
  await chrome.action.setBadgeText({ tabId, text }).catch(() => {});
}

async function refreshAllBadges(): Promise<void> {
  const snap = await readSession();
  for (const state of Object.values(snap.tabStates)) {
    await updateTabBadge(state.tabId, state);
  }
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
    const tabId = params.tabId;
    const updatedState = await enqueueSessionUpdate(async (snap) => {
      const key = String(tabId);
      const state = snap.tabStates[key] ?? makeDefaultTabState(tabId);
      state.domain = cleanDomain;
      state.engine = params.engine;
      state.count += countDelta;
      state.updatedAt = Date.now();
      snap.tabStates[key] = state;
      await writeSession({ tabStates: snap.tabStates });
      return state;
    });
    await updateTabBadge(tabId, updatedState);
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
      detail: params.detail.slice(0, 240),
      count: countDelta,
      timeSavedMs: timeDelta,
    });
    if (telemetry.logs.length > MAX_ACTIVITY_LOGS) {
      telemetry.logs.length = MAX_ACTIVITY_LOGS;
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
  const cleanDomain = normalizeDomain(domain || 'open.spotify.com') || 'open.spotify.com';

  if (active) {
    const { state: nextState, didMute } = await enqueueSessionUpdate(async (snap) => {
      const key = String(tabId);
      const state = snap.tabStates[key] ?? makeDefaultTabState(tabId);
      state.domain = cleanDomain;
      state.engine = 'spotify';
      state.status = 'MUTING';
      state.updatedAt = Date.now();
      if (!snap.spotifyAdStarts[key]) {
        snap.spotifyAdStarts[key] = Date.now();
      }
      if (detail) {
        snap.spotifyAdSignals[key] = detail;
      }

      // Never override manual tab muting; track only tabs muted by Veil itself.
      const mutedSet = new Set(snap.mutedByVeilTabs);
      let mutedNow = false;
      try {
        const tab = await chrome.tabs.get(tabId);
        if (!tab.mutedInfo?.muted) {
          await chrome.tabs.update(tabId, { muted: true });
          mutedSet.add(tabId);
          state.mutedByVeil = true;
          mutedNow = true;
        }
      } catch (err) {
        console.warn('[Veil SW] Failed to mute Spotify tab:', err);
      }

      snap.tabStates[key] = state;
      await writeSession({
        mutedByVeilTabs: Array.from(mutedSet),
        tabStates: snap.tabStates,
        spotifyAdStarts: snap.spotifyAdStarts,
        spotifyAdSignals: snap.spotifyAdSignals,
      });
      return { state, didMute: mutedNow };
    });
    await updateTabBadge(tabId, nextState);
    if (didMute) {
      await recordEvent({
        tabId,
        domain: cleanDomain,
        engine: 'spotify',
        action: 'SPOTIFY_TAB_MUTED',
        detail: detail ? `Muted Spotify tab: ${detail}` : 'Muted Spotify tab during ad break',
        count: 0,
        timeSavedMs: 0,
      });
    }
    return;
  }

  const { startedAt, storedSignal, state } = await enqueueSessionUpdate(async (snap) => {
    const key = String(tabId);
    const adStart = snap.spotifyAdStarts[key];
    const savedSignal = snap.spotifyAdSignals[key];
    delete snap.spotifyAdStarts[key];
    delete snap.spotifyAdSignals[key];

    const current = snap.tabStates[key] ?? makeDefaultTabState(tabId);
    current.domain = cleanDomain;
    current.engine = 'spotify';
    current.status = 'STEALTH';
    current.updatedAt = Date.now();

    const mutedSet = new Set(snap.mutedByVeilTabs);
    if (mutedSet.has(tabId)) {
      mutedSet.delete(tabId);
      current.mutedByVeil = false;
      await chrome.tabs.update(tabId, { muted: false }).catch(() => {});
    }

    snap.tabStates[key] = current;
    await writeSession({
      mutedByVeilTabs: Array.from(mutedSet),
      tabStates: snap.tabStates,
      spotifyAdStarts: snap.spotifyAdStarts,
      spotifyAdSignals: snap.spotifyAdSignals,
    });
    return { startedAt: adStart, storedSignal: savedSignal, state: current };
  });

  await updateTabBadge(tabId, state);

  if (typeof startedAt === 'number') {
    const durationMs = Math.max(0, Date.now() - startedAt);
    const seconds = Math.round(durationMs / 1000);
    const rawSignal = detail || storedSignal || '';
    const signalMatch = rawSignal.match(/^\[([A-Z_]+)\]/);
    const baseText =
      seconds > 0 ? `Muted audio ad for ${seconds}s` : 'Muted audio ad via tab guard';
    const logDetail = signalMatch ? `[${signalMatch[1]}] ${baseText}` : rawSignal || baseText;
    await recordEvent({
      tabId,
      domain: cleanDomain,
      engine: 'spotify',
      action: 'SPOTIFY_MUTE',
      detail: logDetail,
      count: 1,
      timeSavedMs: durationMs,
    });
  }
}

async function handleYoutubeWarpState(tabId: number, active: boolean, domain?: string): Promise<void> {
  const state = await enqueueSessionUpdate(async (snap) => {
    const key = String(tabId);
    const current = snap.tabStates[key] ?? makeDefaultTabState(tabId);
    current.domain = normalizeDomain(domain || 'youtube.com') || 'youtube.com';
    current.engine = 'youtube';
    current.status = active ? 'WARPING' : 'STEALTH';
    current.updatedAt = Date.now();
    snap.tabStates[key] = current;
    await writeSession({ tabStates: snap.tabStates });
    return current;
  });
  await updateTabBadge(tabId, state);
}

async function notifyDomainTabs(domain: string, message: RuntimeMessage): Promise<void> {
  const target = normalizeDomain(domain);
  if (!target) return;
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (typeof tab.id !== 'number' || !tab.url) continue;
      const parsed = parseTabUrl(tab.url);
      if (
        !parsed.restricted &&
        (parsed.hostname === target || parsed.hostname.endsWith(`.${target}`))
      ) {
        await chrome.tabs.sendMessage(tab.id, message).catch(() => {});
      }
    }
  } catch {
    // Ignore tab broadcast failures.
  }
}

async function snoozeDomain(domain: string, durationMs = DEFAULT_SNOOZE_MS): Promise<VeilSettings> {
  const clean = normalizeDomain(domain);
  const current = await getSettings();
  if (!clean) return current;
  const clampedMs = Math.max(10_000, Math.min(24 * 60 * 60 * 1000, Math.round(durationMs)));
  const snoozeUntil = Date.now() + clampedMs;

  const updated = await saveSettings({
    ...current,
    snoozedDomains: {
      ...current.snoozedDomains,
      [clean]: snoozeUntil,
    },
  });

  if (chrome.alarms?.create) {
    chrome.alarms.create(`${SNOOZE_ALARM_PREFIX}${clean}`, { when: snoozeUntil });
  }

  await notifyDomainTabs(clean, { type: 'RESTORE_PAGE' });
  await syncSpotifyDnrRuleset();
  await refreshAllBadges();
  return updated;
}

async function cancelSnooze(domain: string): Promise<VeilSettings> {
  const clean = normalizeDomain(domain);
  const current = await getSettings();
  if (!clean) return current;

  const nextSnoozed = { ...current.snoozedDomains };
  delete nextSnoozed[clean];
  const updated = await saveSettings({ ...current, snoozedDomains: nextSnoozed });

  if (chrome.alarms?.clear) {
    await chrome.alarms.clear(`${SNOOZE_ALARM_PREFIX}${clean}`).catch(() => {});
  }

  await notifyDomainTabs(clean, { type: 'SNOOZE_EXPIRED', domain: clean });
  await syncSpotifyDnrRuleset();
  await refreshAllBadges();
  return updated;
}

async function checkSpotifySilentMediaReady(
  dnrActive: boolean
): Promise<{ ready: boolean; assetBytes: number }> {
  if (!dnrActive) {
    return { ready: false, assetBytes: 0 };
  }
  try {
    const enabledRulesets = chrome.declarativeNetRequest?.getEnabledRulesets
      ? await chrome.declarativeNetRequest.getEnabledRulesets()
      : [];
    if (!enabledRulesets.includes(DNR_SPOTIFY_RULESET_ID)) {
      return { ready: false, assetBytes: 0 };
    }

    const war = chrome.runtime.getManifest().web_accessible_resources ?? [];
    const hasAssetDeclared = war.some(
      (entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        'resources' in entry &&
        Array.isArray(entry.resources) &&
        entry.resources.includes(SILENT_MP3_ASSET)
    );
    if (!hasAssetDeclared) {
      return { ready: false, assetBytes: 0 };
    }

    const res = await fetch(chrome.runtime.getURL(SILENT_MP3_ASSET));
    if (!res.ok) {
      return { ready: false, assetBytes: 0 };
    }
    const buf = await res.arrayBuffer();
    return { ready: buf.byteLength > 1024, assetBytes: buf.byteLength };
  } catch {
    return { ready: false, assetBytes: 0 };
  }
}

async function getDiagnosticsSnapshot(): Promise<DiagnosticsSnapshot> {
  const [settings, snap, integrity] = await Promise.all([
    getSettings(),
    readSession(),
    getStorageIntegrityInfo(),
  ]);
  const silentMedia = await checkSpotifySilentMediaReady(snap.failSafe.dnrSpotifyActive);
  return {
    serviceWorkerAlive: true,
    dnrSpotifyActive: snap.failSafe.dnrSpotifyActive,
    spotifySilentRedirectReady: silentMedia.ready,
    spotifySilentAssetBytes: silentMedia.assetBytes,
    youtubeSeekDegraded: snap.failSafe.youtubeSeekDegraded,
    youtubeSeekStallCount: snap.failSafe.youtubeSeekStallCount,
    spotifyCircuitBreakerTripped: snap.failSafe.spotifyCircuitBreakerTripped,
    spotifyBreakerReason: snap.failSafe.spotifyBreakerReason,
    webCpuThrottleMs: snap.failSafe.webCpuThrottleMs,
    webCpuBackoffActive: snap.failSafe.webCpuBackoffActive,
    mutedTabCount: snap.mutedByVeilTabs.length,
    snoozedDomains: settings.snoozedDomains,
    storageBytesUsed: integrity.bytesUsed,
    storageValid: integrity.valid,
  };
}

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    const settings = await getSettings();
    await saveSettings(mergeSettings(settings));
    const telemetry = await getTelemetry();
    await saveTelemetry(telemetry);
    await recoverOrphanedMutedTabs();
    await syncSpotifyDnrRuleset();
  })();
});

chrome.runtime.onStartup.addListener(() => {
  void (async () => {
    await recoverOrphanedMutedTabs();
    await syncSpotifyDnrRuleset();
  })();
});

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (!alarm.name.startsWith(SNOOZE_ALARM_PREFIX)) return;
  const domain = alarm.name.slice(SNOOZE_ALARM_PREFIX.length);
  void cancelSnooze(domain);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !(STORAGE_KEYS.settings in changes)) return;
  void (async () => {
    await syncSpotifyDnrRuleset();
    await refreshAllBadges();
  })();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void enqueueSessionUpdate(async (snap) => {
    const key = String(tabId);
    const mutedSet = new Set(snap.mutedByVeilTabs);
    mutedSet.delete(tabId);
    delete snap.tabStates[key];
    delete snap.spotifyAdStarts[key];
    delete snap.spotifyAdSignals[key];
    await writeSession({
      mutedByVeilTabs: Array.from(mutedSet),
      tabStates: snap.tabStates,
      spotifyAdStarts: snap.spotifyAdStarts,
      spotifyAdSignals: snap.spotifyAdSignals,
    });
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'loading' || !tab.url) return;
  void (async () => {
    const parsed = parseTabUrl(tab.url);
    const nextState = await enqueueSessionUpdate(async (snap) => {
      const key = String(tabId);
      const mutedSet = new Set(snap.mutedByVeilTabs);

      // Unmute if the user navigates a Veil-muted tab away from Spotify Web.
      if (mutedSet.has(tabId) && parsed.engine !== 'spotify') {
        mutedSet.delete(tabId);
        delete snap.spotifyAdStarts[key];
        delete snap.spotifyAdSignals[key];
        await chrome.tabs.update(tabId, { muted: false }).catch(() => {});
      }

      const status: TabStatus = parsed.restricted ? 'SYSTEM' : 'STEALTH';
      const state: TabRuntimeState = {
        tabId,
        domain: parsed.hostname,
        engine: parsed.engine,
        count: 0,
        status,
        mutedByVeil: mutedSet.has(tabId),
        updatedAt: Date.now(),
      };
      snap.tabStates[key] = state;
      await writeSession({
        mutedByVeilTabs: Array.from(mutedSet),
        tabStates: snap.tabStates,
        spotifyAdStarts: snap.spotifyAdStarts,
      });
      return state;
    });
    await updateTabBadge(tabId, nextState);
  })();
});

chrome.runtime.onMessage.addListener(
  (message: RuntimeMessage, sender, sendResponse: (res: RuntimeResponse) => void) => {
    const senderTabId = sender.tab?.id;

    void (async () => {
      try {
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
            const snap = await readSession();
            sendResponse({ ok: true, data: snap.tabStates[String(message.tabId)] ?? null });
            break;
          }

          case 'SNOOZE_DOMAIN': {
            const updated = await snoozeDomain(message.domain, message.durationMs);
            sendResponse({ ok: true, data: updated });
            break;
          }

          case 'CANCEL_SNOOZE': {
            const updated = await cancelSnooze(message.domain);
            sendResponse({ ok: true, data: updated });
            break;
          }

          case 'ADD_CUSTOM_SELECTOR': {
            const updated = await addCustomSelector(message.domain, message.selector);
            sendResponse({ ok: true, data: updated });
            break;
          }

          case 'REMOVE_CUSTOM_SELECTOR': {
            const updated = await removeCustomSelector(message.domain, message.selector);
            sendResponse({ ok: true, data: updated });
            break;
          }

          case 'CLEAR_DOMAIN_SELECTORS': {
            const updated = await clearDomainSelectors(message.domain);
            sendResponse({ ok: true, data: updated });
            break;
          }

          case 'REPORT_FAILSAFE_STATUS': {
            const nextBreakerTripped = await enqueueSessionUpdate(async (snap) => {
              snap.failSafe = {
                ...snap.failSafe,
                ...message.patch,
                updatedAt: Date.now(),
              };
              await writeSession({ failSafe: snap.failSafe });
              return message.patch.spotifyCircuitBreakerTripped === true;
            });
            if (nextBreakerTripped) {
              await syncSpotifyDnrRuleset();
            }
            sendResponse({ ok: true });
            break;
          }

          case 'RESET_SPOTIFY_BREAKER': {
            await enqueueSessionUpdate(async (snap) => {
              snap.failSafe = {
                ...snap.failSafe,
                spotifyCircuitBreakerTripped: false,
                spotifyBreakerReason: null,
                updatedAt: Date.now(),
              };
              await writeSession({ failSafe: snap.failSafe });
            });
            await syncSpotifyDnrRuleset();
            await notifyDomainTabs('open.spotify.com', { type: 'BREAKER_RESET' });
            sendResponse({ ok: true });
            break;
          }

          case 'GET_DIAGNOSTICS': {
            const diagnostics = await getDiagnosticsSnapshot();
            sendResponse({ ok: true, data: diagnostics });
            break;
          }

          case 'RESET_TELEMETRY': {
            await enqueueTelemetryWrite(async () => {
              await resetTelemetry();
            });
            await enqueueSessionUpdate(async (snap) => {
              for (const state of Object.values(snap.tabStates)) {
                state.count = 0;
              }
              await writeSession({ tabStates: snap.tabStates });
            });
            await refreshAllBadges();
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
