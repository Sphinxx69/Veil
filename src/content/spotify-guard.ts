import {
  isContextInvalidated,
  registerTeardown,
  safeAddRuntimeMessageListener,
  safeAddStorageListener,
  safeSendMessage,
} from '../shared/safe-chrome';
import { getSettings } from '../shared/storage';
import { STORAGE_KEYS, type RuntimeMessage, type VeilSettings } from '../shared/types';
import { isDomainSnoozed, isDomainWhitelisted, normalizeDomain } from '../shared/utils';

const STYLE_ID = 'veil-spotify-styles';
const COUNTED_ATTR = 'data-veil-sp-counted';

const SPOTIFY_AD_TITLE_PATTERNS = [
  /\badvertisement\b/i,
  /^spotify\s*[–-]\s*advertisement/i,
  /\bреклама\b/i,
  /\bwerbung\b/i,
  /\bpublicité\b/i,
  /\banuncio\b/i,
  /\bpublicidad\b/i,
  /\bpubblicità\b/i,
  /\banúncio\b/i,
  /\badvertentie\b/i,
  /\b广告\b/,
  /\b広告\b/,
];

const VISUAL_AD_SELECTORS = [
  '[data-testid="ad-slot-container"]',
  '[data-testid="hpto-slot"]',
  '[data-testid="billboard-ad"]',
  '[data-testid="sponsor-ad"]',
  '[data-testid="sponsored-section"]',
  'button[aria-label="Upgrade to Premium"]',
  'button[aria-label="Explore Premium"]',
  '[data-testid="upgrade-button"]',
  '[data-testid="top-bar-upgrade-button"]',
];

const hostname = normalizeDomain(window.location.hostname) || 'open.spotify.com';
let settings: VeilSettings | null = null;
let isAdActive = false;
let domObserver: MutationObserver | null = null;
let checkTimer: number | null = null;
let pollInterval: number | null = null;

function isEngineActive(): boolean {
  if (!settings || isContextInvalidated()) return false;
  if (!settings.globalEnabled || !settings.spotifyGuardEnabled) return false;
  if (isDomainWhitelisted(hostname, settings.whitelistedDomains)) return false;
  if (isDomainSnoozed(hostname, settings.snoozedDomains)) return false;
  return true;
}

function isBlockAndSkipActive(): boolean {
  return Boolean(
    isEngineActive() &&
      settings &&
      !settings.safeMode &&
      settings.spotifyMode === 'block_and_skip'
  );
}

function postToMain(type: string, extra?: Record<string, unknown>): void {
  try {
    window.postMessage(
      { source: 'VEIL_ISOLATED', type, ...extra },
      window.location.origin
    );
  } catch {
    // Ignore postMessage failures.
  }
}

function syncConfigToMain(): void {
  postToMain('VEIL_SPOTIFY_CONFIG', { enabled: isBlockAndSkipActive() });
}

function ensureVisualStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  // React-safe off-screen CSS ghosting: never remove Spotify DOM nodes.
  style.textContent = `
${VISUAL_AD_SELECTORS.join(',\n')} {
  position: fixed !important;
  left: -99999px !important;
  top: -99999px !important;
  width: 1px !important;
  height: 1px !important;
  opacity: 0.01 !important;
  pointer-events: none !important;
  z-index: -2147483648 !important;
  visibility: visible !important;
  overflow: hidden !important;
}
`;
  (document.head || document.documentElement).appendChild(style);
}

function removeVisualStyles(): void {
  document.getElementById(STYLE_ID)?.remove();
}

function detectAudioAd(): { active: boolean; reason: string } {
  const title = document.title || '';
  if (SPOTIFY_AD_TITLE_PATTERNS.some((pattern) => pattern.test(title))) {
    return { active: true, reason: 'Detected localized ad title signal' };
  }

  const nowPlaying =
    document.querySelector('[data-testid="now-playing-widget"]') ||
    document.querySelector('[data-testid="now-playing-bar"]');

  if (nowPlaying) {
    if (nowPlaying.querySelector('[data-testid="context-item-info-ad-title"]')) {
      return { active: true, reason: 'Detected ad metadata in player' };
    }
    if (nowPlaying.querySelector('a[href*="adclick"], a[href*="ads.spotify"]')) {
      return { active: true, reason: 'Detected ad link in now-playing bar' };
    }
  }

  if (document.querySelector('[data-testid="ad-slot-container"] audio, [data-testid="ad-slot-container"] video')) {
    return { active: true, reason: 'Detected active media inside ad slot' };
  }

  return { active: false, reason: '' };
}

function countVisualSlots(): void {
  if (!isEngineActive()) return;
  let count = 0;
  for (const selector of VISUAL_AD_SELECTORS.slice(0, 5)) {
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      if (el.getAttribute(COUNTED_ATTR) === 'true') return;
      el.setAttribute(COUNTED_ATTR, 'true');
      count += 1;
    });
  }
  if (count > 0) {
    void safeSendMessage({
      type: 'REPORT_EVENT',
      domain: hostname,
      engine: 'spotify',
      action: 'WEB_GHOST',
      detail: count === 1 ? 'Ghosted 1 Spotify banner slot' : `Ghosted ${count} Spotify banner slots`,
      count,
      timeSavedMs: 0,
    });
  }
}

function evaluateSpotifyState(): void {
  if (!isEngineActive()) {
    if (isAdActive) {
      isAdActive = false;
      postToMain('VEIL_SPOTIFY_AD_ACTIVE', { active: false });
      void safeSendMessage({ type: 'SPOTIFY_AD_STATE', active: false, domain: hostname });
    }
    return;
  }

  const detection = detectAudioAd();
  if (detection.active && !isAdActive) {
    isAdActive = true;
    postToMain('VEIL_SPOTIFY_AD_ACTIVE', { active: true });
    void safeSendMessage({
      type: 'SPOTIFY_AD_STATE',
      active: true,
      domain: hostname,
      detail: detection.reason,
    });
  } else if (!detection.active && isAdActive) {
    isAdActive = false;
    postToMain('VEIL_SPOTIFY_AD_ACTIVE', { active: false });
    void safeSendMessage({
      type: 'SPOTIFY_AD_STATE',
      active: false,
      domain: hostname,
    });
  }
}

function scheduleEvaluation(): void {
  if (checkTimer !== null || isContextInvalidated()) return;
  checkTimer = window.setTimeout(() => {
    checkTimer = null;
    evaluateSpotifyState();
    countVisualSlots();
  }, 150);
}

function startMonitoring(): void {
  if (!document.documentElement) return;
  ensureVisualStyles();
  if (!domObserver) {
    domObserver = new MutationObserver(() => scheduleEvaluation());
    domObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }
  if (pollInterval === null) {
    pollInterval = window.setInterval(() => {
      if (isContextInvalidated()) return;
      evaluateSpotifyState();
    }, 500);
  }
  evaluateSpotifyState();
  countVisualSlots();
}

function stopMonitoring(): void {
  domObserver?.disconnect();
  domObserver = null;
  if (pollInterval !== null) {
    window.clearInterval(pollInterval);
    pollInterval = null;
  }
  if (checkTimer !== null) {
    window.clearTimeout(checkTimer);
    checkTimer = null;
  }
  removeVisualStyles();
  if (isAdActive) {
    isAdActive = false;
    postToMain('VEIL_SPOTIFY_AD_ACTIVE', { active: false });
    void safeSendMessage({ type: 'SPOTIFY_AD_STATE', active: false, domain: hostname });
  }
}

function applySettingsState(): void {
  syncConfigToMain();
  if (isEngineActive()) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => startMonitoring(), { once: true });
    } else {
      startMonitoring();
    }
  } else {
    stopMonitoring();
  }
}

function bindMainWorldBridge(): void {
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data as {
      source?: string;
      type?: string;
      url?: string;
      reason?: string;
    } | null;
    if (!data || data.source !== 'VEIL_MAIN') return;

    if (data.type === 'VEIL_MAIN_READY') {
      syncConfigToMain();
      return;
    }

    if (data.type === 'SPOTIFY_AD_BLOCKED') {
      void safeSendMessage({
        type: 'REPORT_EVENT',
        domain: hostname,
        engine: 'spotify',
        action: 'SPOTIFY_AD_BLOCKED',
        detail: `Spoofed ad endpoint with 200 OK`,
        count: 1,
        timeSavedMs: 15_000,
      });
      return;
    }

    if (data.type === 'SPOTIFY_WARP_APPLIED') {
      void safeSendMessage({
        type: 'REPORT_EVENT',
        domain: hostname,
        engine: 'spotify',
        action: 'SPOTIFY_WARP',
        detail: 'Applied 16x fallback warp to active ad',
        count: 1,
        timeSavedMs: 15_000,
      });
      return;
    }

    if (data.type === 'SPOTIFY_CIRCUIT_BREAKER') {
      const reason = data.reason || 'Automatic fail-safe trip';
      void safeSendMessage({
        type: 'REPORT_FAILSAFE_STATUS',
        patch: {
          spotifyCircuitBreakerTripped: true,
          spotifyBreakerReason: reason,
        },
      });
      void safeSendMessage({
        type: 'REPORT_EVENT',
        domain: hostname,
        engine: 'spotify',
        action: 'SPOTIFY_CIRCUIT_BREAKER',
        detail: `Breaker tripped: ${reason}. Fallback mute active.`,
        count: 0,
        timeSavedMs: 0,
      });
    }
  };

  window.addEventListener('message', onMessage);
  registerTeardown(() => {
    window.removeEventListener('message', onMessage);
    stopMonitoring();
  });
}

async function init(): Promise<void> {
  bindMainWorldBridge();
  settings = await getSettings();
  if (isContextInvalidated()) return;

  applySettingsState();

  safeAddStorageListener((changes, areaName) => {
    if (areaName !== 'local' || !(STORAGE_KEYS.settings in changes)) return;
    settings = changes[STORAGE_KEYS.settings].newValue as VeilSettings;
    applySettingsState();
  });

  safeAddRuntimeMessageListener((message: RuntimeMessage, _sender, sendResponse) => {
    if (message.type === 'RESTORE_PAGE') {
      stopMonitoring();
      syncConfigToMain();
      sendResponse({ ok: true });
      return true;
    }
    if (message.type === 'SNOOZE_EXPIRED') {
      void getSettings().then((s) => {
        settings = s;
        applySettingsState();
      });
      sendResponse({ ok: true });
      return true;
    }
    if (message.type === 'BREAKER_RESET') {
      postToMain('VEIL_SPOTIFY_RESET_BREAKER', { enabled: isBlockAndSkipActive() });
      sendResponse({ ok: true });
      return true;
    }
    return false;
  });
}

const win = window as Window & { __VEIL_SPOTIFY_READY__?: boolean };
if (!win.__VEIL_SPOTIFY_READY__) {
  win.__VEIL_SPOTIFY_READY__ = true;
  void init();
}
