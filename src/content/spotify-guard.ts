import { getSettings } from '../shared/storage';
import { STORAGE_KEYS, type RuntimeMessage, type VeilSettings } from '../shared/types';
import { isDomainWhitelisted, normalizeDomain } from '../shared/utils';

const STYLE_ID = 'veil-spotify-styles';
const COUNTED_ATTR = 'data-veil-sp-counted';

const SPOTIFY_AD_TITLE_PATTERNS = [
  /\badvertisement\b/i,
  /^spotify\s*[–-]\s*advertisement/i,
  /\bwerbung\b/i,
  /\bpublicité\b/i,
  /\bpublicidad\b/i,
  /\bpubblicità\b/i,
  /\banúncio\b/i,
  /\badvertentie\b/i,
  /\b广告\b/,
  /\b広告\b/,
  /\bреклама\b/i,
];

const VISUAL_AD_SELECTORS = [
  '[data-testid="ad-slot-container"]',
  '[data-testid="hpto-slot"]',
  '[data-testid="billboard-ad"]',
  '[data-testid="sponsor-ad"]',
  '[data-testid="sponsored-section"]',
  'a[href*="/premium"]',
  'button[aria-label="Upgrade to Premium"]',
  'button[aria-label="Explore Premium"]',
];

const hostname = normalizeDomain(window.location.hostname) || 'open.spotify.com';
let settings: VeilSettings | null = null;
let isAdActive = false;
let domObserver: MutationObserver | null = null;
let checkTimer: number | null = null;
let pollInterval: number | null = null;

function isEngineActive(): boolean {
  if (!settings) return false;
  if (!settings.globalEnabled || !settings.spotifyGuardEnabled) return false;
  if (isDomainWhitelisted(hostname, settings.whitelistedDomains)) return false;
  return true;
}

function sendMessageSafe(message: RuntimeMessage): void {
  try {
    void chrome.runtime.sendMessage(message).catch(() => {});
  } catch {
    // Ignore extension reload errors.
  }
}

function syncDeepSkipToMain(): void {
  const enabled = Boolean(isEngineActive() && settings?.spotifyDeepSkip);
  window.postMessage(
    {
      source: 'VEIL_ISOLATED',
      type: 'VEIL_DEEP_SKIP_CONFIG',
      enabled,
    },
    window.location.origin
  );
}

function ensureVisualStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  // React-safe off-screen CSS ghosting: never remove Spotify DOM nodes to avoid reconciliation crashes.
  style.textContent = `
[data-testid="ad-slot-container"],
[data-testid="hpto-slot"],
[data-testid="billboard-ad"],
[data-testid="sponsor-ad"],
[data-testid="sponsored-section"],
button[aria-label="Upgrade to Premium"],
button[aria-label="Explore Premium"],
[data-testid="upgrade-button"],
[data-testid="top-bar-upgrade-button"] {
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
    return { active: true, reason: 'Detected ad title signal' };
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
    const skipBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="control-button-skip-forward"]'
    );
    const contextLink = nowPlaying.querySelector<HTMLAnchorElement>(
      '[data-testid="context-item-link"], [data-testid="context-item-info-title"] a'
    );
    if (skipBtn?.disabled && contextLink?.href) {
      const isExternal = !contextLink.href.includes('open.spotify.com/track');
      if (isExternal && /spotify|ad|sponsor/i.test(contextLink.href)) {
        return { active: true, reason: 'Detected non-skippable sponsor item' };
      }
    }
  }

  return { active: false, reason: '' };
}

function countVisualSlots(): void {
  if (!isEngineActive()) return;
  let count = 0;
  for (const selector of VISUAL_AD_SELECTORS) {
    if (selector.includes('/premium')) continue;
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      if (el.getAttribute(COUNTED_ATTR) === 'true') return;
      el.setAttribute(COUNTED_ATTR, 'true');
      count += 1;
    });
  }
  if (count > 0) {
    sendMessageSafe({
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
      sendMessageSafe({ type: 'SPOTIFY_AD_STATE', active: false, domain: hostname });
    }
    return;
  }

  const detection = detectAudioAd();
  if (detection.active && !isAdActive) {
    isAdActive = true;
    sendMessageSafe({
      type: 'SPOTIFY_AD_STATE',
      active: true,
      domain: hostname,
      detail: detection.reason,
    });
  } else if (!detection.active && isAdActive) {
    isAdActive = false;
    sendMessageSafe({
      type: 'SPOTIFY_AD_STATE',
      active: false,
      domain: hostname,
    });
  }
}

function scheduleEvaluation(): void {
  if (checkTimer !== null) return;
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
    domObserver = new MutationObserver(() => {
      scheduleEvaluation();
    });
    domObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }
  if (pollInterval === null) {
    pollInterval = window.setInterval(() => {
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
  evaluateSpotifyState();
}

function applySettingsState(): void {
  syncDeepSkipToMain();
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
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data as { source?: string; type?: string; detail?: string } | null;
    if (!data || data.source !== 'VEIL_MAIN') return;

    if (data.type === 'VEIL_MAIN_READY') {
      syncDeepSkipToMain();
      return;
    }

    if (data.type === 'VEIL_DEEP_SKIP_HIT' && isEngineActive() && settings?.spotifyDeepSkip) {
      sendMessageSafe({
        type: 'REPORT_EVENT',
        domain: hostname,
        engine: 'spotify',
        action: 'SPOTIFY_DEEP_SKIP',
        detail: data.detail || 'Neutralized Spotify ad-slot payload',
        count: 1,
        timeSavedMs: 15000,
      });
    }
  });
}

async function init(): Promise<void> {
  bindMainWorldBridge();
  try {
    settings = await getSettings();
  } catch {
    return;
  }

  applySettingsState();

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !(STORAGE_KEYS.settings in changes)) return;
    settings = changes[STORAGE_KEYS.settings].newValue as VeilSettings;
    applySettingsState();
  });
}

const win = window as Window & { __VEIL_SPOTIFY_READY__?: boolean };
if (!win.__VEIL_SPOTIFY_READY__) {
  win.__VEIL_SPOTIFY_READY__ = true;
  void init();
}
