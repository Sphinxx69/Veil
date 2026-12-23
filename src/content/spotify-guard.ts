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

type SpotifyAdSignal = 'STRUCTURAL_CONTROLS' | 'STRUCTURAL_DOM' | 'LOCALE_PANEL';

const STYLE_ID = 'veil-spotify-styles';
const COUNTED_ATTR = 'data-veil-sp-counted';

// Use Unicode property escapes instead of \b so Cyrillic and accented words match reliably.
const LOCALE_WORD_TERMS = [
  'Advertisement',
  'Playback will continue after',
  'Реклама',
  'Объявление',
  'Воспроизведение продолжится после перерыва',
  'До окончания перерыва',
  'Werbung',
  'Anzeige',
  'Publicité',
  'Anuncio',
  'Publicidad',
  'Anúncio',
  'Pubblicità',
  'Reklama',
  'Reklam',
  'Advertentie',
];

const SPOTIFY_LOCALE_PATTERNS = [
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${LOCALE_WORD_TERMS.join('|')})(?![\\p{L}\\p{N}])`, 'iu'),
  /広告|광고/,
];

const SPOTIFY_EXACT_LOCALE_LABELS = new Set([
  'advertisement',
  'реклама',
  'объявление',
  'werbung',
  'anzeige',
  'publicité',
  'anuncio',
  'publicidad',
  'anúncio',
  'pubblicità',
  'reklama',
  'reklam',
  'advertentie',
  '広告',
  '광고',
]);

const SPOTIFY_BREAK_PHRASES = [
  /playback will continue after/i,
  /воспроизведение продолжится после перерыва/iu,
  /до окончания перерыва/iu,
];

const STRUCTURAL_DOM_MARKERS = [
  '[data-testid="context-item-info-ad-title"]',
  '[data-testid="ad-break-indicator"]',
  'a[href*="adclick"]',
  'a[href*="doubleclick"]',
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

const TRACK_LINK_SELECTOR = 'a[href^="/track/"], a[href^="/album/"], a[href^="/episode/"]';

const AD_PANEL_SELECTOR =
  '[data-testid="NPV_Panel_OpenDiv"], [data-testid="now-playing-view"], [data-testid="ad-break-indicator"], aside[aria-label], [role="complementary"]';

const EVAL_THROTTLE_MS = 500;
const VISUAL_SLOT_THROTTLE_MS = 2000;
const AD_CONFIRM_DELAY_MS = 450;
const STRUCTURAL_CONTROLS_CONFIRM_MS = 900;
const MAX_PANEL_CONTAINERS = 6;
const MAX_LOCALE_NODES = 120;

const LEAK_TRACE_KEYWORDS = [
  'spotify',
  'scdn',
  'akamai',
  'cloudfront',
  'mp3',
  'audio',
  'ad',
  'storage-resolve',
];

const hostname = normalizeDomain(window.location.hostname) || 'open.spotify.com';
let settings: VeilSettings | null = null;
let isAdActive = false;
let activeSignal: SpotifyAdSignal | null = null;
let activeSignalDetail = '';
let pendingAdSince: number | null = null;
let pendingAdSignal: SpotifyAdSignal | null = null;
let lastPositionText = '';
let lastPositionAdvanceAt = 0;
let domObserver: MutationObserver | null = null;
let checkTimer: number | null = null;
let lastEvalAt = 0;
let lastVisualCountAt = 0;
let isEvaluating = false;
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

function parseTimeSeconds(raw: string | null | undefined): number {
  if (!raw) return -1;
  const cleaned = raw.trim().replace(/^[-−]/, '');
  if (!cleaned) return -1;
  const parts = cleaned.split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return -1;
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return -1;
}

function isButtonDisabled(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLButtonElement && el.disabled) return true;
  if (el.hasAttribute('disabled')) return true;
  return el.getAttribute('aria-disabled') === 'true';
}

function matchesLocalePattern(text: string): boolean {
  if (!text) return false;
  return SPOTIFY_LOCALE_PATTERNS.some((pattern) => pattern.test(text));
}

function isPlaybackActive(): boolean {
  const posEl = document.querySelector('[data-testid="playback-position"]');
  const posText = (posEl?.textContent || '').trim();
  if (posText && posText !== lastPositionText) {
    const posSec = parseTimeSeconds(posText);
    if (posSec >= 0) {
      lastPositionText = posText;
      if (posSec > 0) {
        lastPositionAdvanceAt = Date.now();
      }
    }
  }

  const playPauseBtn = document.querySelector('[data-testid="control-button-playpause"]');
  const svg = playPauseBtn?.querySelector('svg');
  if (svg) {
    const shapes = svg.querySelectorAll('path, rect, polygon');
    if (shapes.length >= 2) {
      return true;
    }
    if (shapes.length === 1) {
      const pathD = shapes[0].getAttribute('d') || '';
      const moveCommands = pathD.match(/[Mm]/g);
      if (moveCommands && moveCommands.length >= 2) {
        return true;
      }
      // Single-shape play triangle means paused unless position counter is actively ticking.
      return Date.now() - lastPositionAdvanceAt < 1200;
    }
  }

  return lastPositionAdvanceAt > 0 && Date.now() - lastPositionAdvanceAt < 2500;
}

function getPlayerBarContainer(): Element | null {
  return (
    document.querySelector('[data-testid="now-playing-widget"]') ||
    document.querySelector('[data-testid="now-playing-bar"]') ||
    document.querySelector('footer')
  );
}

function hasNormalTrackLink(): boolean {
  const nowPlaying = getPlayerBarContainer();
  return Boolean(nowPlaying && nowPlaying.querySelector(TRACK_LINK_SELECTOR));
}

function areSkipControlsBothDisabled(): boolean {
  const skipBack = document.querySelector('[data-testid="control-button-skip-back"]');
  const skipForward = document.querySelector('[data-testid="control-button-skip-forward"]');
  if (!skipBack || !skipForward) return false;
  return isButtonDisabled(skipBack) && isButtonDisabled(skipForward);
}

function detectStructuralControls(): { active: boolean; signal?: SpotifyAdSignal; reason: string } {
  if (!areSkipControlsBothDisabled()) {
    return { active: false, reason: '' };
  }
  if (hasNormalTrackLink()) {
    return { active: false, reason: '' };
  }
  if (!isPlaybackActive()) {
    return { active: false, reason: '' };
  }
  return {
    active: true,
    signal: 'STRUCTURAL_CONTROLS',
    reason: 'Skip controls disabled with no track/episode link during playback',
  };
}

function detectStructuralDom(): { active: boolean; signal?: SpotifyAdSignal; reason: string } {
  const containers = document.querySelectorAll(
    'footer, [data-testid="now-playing-bar"], [data-testid="now-playing-widget"]'
  );
  const markerSelector = STRUCTURAL_DOM_MARKERS.join(', ');
  for (const container of containers) {
    if (container.querySelector(markerSelector)) {
      return {
        active: true,
        signal: 'STRUCTURAL_DOM',
        reason: 'Detected structural ad marker in player bar',
      };
    }
  }

  if (
    document.querySelector(
      '[data-testid="ad-slot-container"] audio, [data-testid="ad-slot-container"] video'
    )
  ) {
    return {
      active: true,
      signal: 'STRUCTURAL_DOM',
      reason: 'Detected active media inside ad slot',
    };
  }

  return { active: false, reason: '' };
}

function collectPanelContainers(): Element[] {
  const matched = document.querySelectorAll(AD_PANEL_SELECTOR);
  const panels: Element[] = [];
  for (let i = 0; i < matched.length && panels.length < MAX_PANEL_CONTAINERS; i += 1) {
    panels.push(matched[i]);
  }
  return panels;
}

function detectLocalePanel(): { active: boolean; signal?: SpotifyAdSignal; reason: string } {
  if (!isPlaybackActive()) {
    return { active: false, reason: '' };
  }

  const title = document.title || '';
  if (matchesLocalePattern(title)) {
    return {
      active: true,
      signal: 'LOCALE_PANEL',
      reason: 'Matched localized ad label in page title',
    };
  }

  const barSelectors = ['[data-testid="now-playing-widget"]', '[data-testid="now-playing-bar"]'];
  for (const sel of barSelectors) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text.length > 0 && text.length <= 240 && matchesLocalePattern(text)) {
      return {
        active: true,
        signal: 'LOCALE_PANEL',
        reason: 'Matched localized ad label in now-playing bar',
      };
    }
  }

  const skipDisabled = areSkipControlsBothDisabled();
  const panels = collectPanelContainers();
  let scannedNodes = 0;
  for (const panel of panels) {
    const fullText = (panel.textContent || '').replace(/\s+/g, ' ').trim();
    if (!fullText || fullText.length > 4000) continue;
    if (SPOTIFY_BREAK_PHRASES.some((re) => re.test(fullText))) {
      return {
        active: true,
        signal: 'LOCALE_PANEL',
        reason: 'Matched localized ad break phrase in panel container',
      };
    }

    if (!skipDisabled) continue;

    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode()) && scannedNodes < MAX_LOCALE_NODES) {
      scannedNodes += 1;
      const text = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 140) continue;
      const lower = text.toLowerCase();
      if (
        SPOTIFY_EXACT_LOCALE_LABELS.has(lower) ||
        SPOTIFY_BREAK_PHRASES.some((re) => re.test(text)) ||
        /広告|광고/.test(text)
      ) {
        return {
          active: true,
          signal: 'LOCALE_PANEL',
          reason: 'Matched localized ad break indicator in sidebar panel',
        };
      }
    }
    if (scannedNodes >= MAX_LOCALE_NODES) break;
  }

  return { active: false, reason: '' };
}

function detectAudioAd(): { active: boolean; signal?: SpotifyAdSignal; reason: string } {
  // Hard veto: never warp or mute when a normal track/album/episode link is active in the player bar.
  if (hasNormalTrackLink()) {
    return { active: false, reason: '' };
  }

  const controls = detectStructuralControls();
  if (controls.active) return controls;

  const dom = detectStructuralDom();
  if (dom.active) return dom;

  const locale = detectLocalePanel();
  if (locale.active) return locale;

  return { active: false, reason: '' };
}

function countVisualSlots(): void {
  if (!isEngineActive()) return;
  const now = Date.now();
  if (now - lastVisualCountAt < VISUAL_SLOT_THROTTLE_MS) return;
  lastVisualCountAt = now;
  try {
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
  } catch {
    // Ignore visual slot counting errors.
  }
}

function captureAdLeakTrace(): void {
  try {
    const entries = performance.getEntriesByType('resource').slice(-20);
    const seen = new Set<string>();
    const urls: string[] = [];
    for (const entry of entries) {
      const name = entry.name || '';
      const lower = name.toLowerCase();
      if (!LEAK_TRACE_KEYWORDS.some((kw) => lower.includes(kw))) continue;
      if (seen.has(name)) continue;
      seen.add(name);
      urls.push(name);
    }

    console.debug('[Veil Spotify Trace]', urls);

    let detail = 'Ad leak trace: no matching resource entries';
    if (urls.length > 0) {
      const compact = urls.map((raw) => {
        try {
          const u = new URL(raw);
          return `${u.host}${u.pathname}`;
        } catch {
          return raw;
        }
      });
      detail = `Ad leak trace (${urls.length}): ${compact.join(' | ')}`.slice(0, 240);
    }

    void safeSendMessage({
      type: 'REPORT_EVENT',
      domain: hostname,
      engine: 'spotify',
      action: 'SPOTIFY_AD_LEAK_TRACE',
      detail,
      count: 0,
      timeSavedMs: 0,
    });
  } catch {
    // Diagnostics must never interfere with muting.
  }
}

function evaluateSpotifyState(): void {
  if (isEvaluating) return;
  isEvaluating = true;
  lastEvalAt = Date.now();
  try {
    if (!isEngineActive()) {
      pendingAdSince = null;
      pendingAdSignal = null;
      if (isAdActive) {
        const detail = activeSignalDetail;
        isAdActive = false;
        activeSignal = null;
        activeSignalDetail = '';
        postToMain('VEIL_SPOTIFY_AD_ACTIVE', { active: false });
        void safeSendMessage({
          type: 'SPOTIFY_AD_STATE',
          active: false,
          domain: hostname,
          detail: detail || undefined,
        });
      }
      return;
    }

    const detection = detectAudioAd();
    if (detection.active && !isAdActive) {
      const signal: SpotifyAdSignal = detection.signal ?? 'STRUCTURAL_DOM';
      if (signal !== 'STRUCTURAL_DOM') {
        const confirmMs =
          signal === 'STRUCTURAL_CONTROLS'
            ? STRUCTURAL_CONTROLS_CONFIRM_MS
            : AD_CONFIRM_DELAY_MS;
        const now = Date.now();
        if (pendingAdSince === null || pendingAdSignal !== signal) {
          pendingAdSince = now;
          pendingAdSignal = signal;
          if (checkTimer === null) {
            checkTimer = window.setTimeout(() => {
              checkTimer = null;
              if (isContextInvalidated()) return;
              evaluateSpotifyState();
            }, confirmMs);
          }
          return;
        }
        if (now - pendingAdSince < confirmMs) {
          return;
        }
      }

      pendingAdSince = null;
      pendingAdSignal = null;
      isAdActive = true;
      activeSignal = signal;
      activeSignalDetail = `[${activeSignal}] ${detection.reason}`;
      console.debug(`[Veil Spotify] Ad detected: ${activeSignalDetail}`);
      postToMain('VEIL_SPOTIFY_AD_ACTIVE', { active: true });
      void safeSendMessage({
        type: 'SPOTIFY_AD_STATE',
        active: true,
        domain: hostname,
        detail: activeSignalDetail,
      });
      captureAdLeakTrace();
    } else if (!detection.active) {
      pendingAdSince = null;
      pendingAdSignal = null;
      if (isAdActive) {
        const detail = activeSignalDetail;
        isAdActive = false;
        activeSignal = null;
        activeSignalDetail = '';
        postToMain('VEIL_SPOTIFY_AD_ACTIVE', { active: false });
        void safeSendMessage({
          type: 'SPOTIFY_AD_STATE',
          active: false,
          domain: hostname,
          detail: detail || undefined,
        });
      }
    }
  } catch {
    // Guard evaluation must never throw into timers or page threads.
  } finally {
    isEvaluating = false;
  }
}

function scheduleEvaluation(): void {
  if (isContextInvalidated() || checkTimer !== null) return;
  const elapsed = Date.now() - lastEvalAt;
  const delayMs = Math.max(0, EVAL_THROTTLE_MS - elapsed);
  checkTimer = window.setTimeout(() => {
    checkTimer = null;
    if (isContextInvalidated()) return;
    evaluateSpotifyState();
    countVisualSlots();
  }, delayMs);
}

function startMonitoring(): void {
  const root = document.body || document.documentElement;
  if (!root) return;
  ensureVisualStyles();
  if (!domObserver) {
    domObserver = new MutationObserver(() => scheduleEvaluation());
    domObserver.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'aria-disabled', 'data-testid'],
    });
  }
  if (pollInterval === null) {
    pollInterval = window.setInterval(() => {
      if (isContextInvalidated()) return;
      evaluateSpotifyState();
      countVisualSlots();
    }, 1000);
  }
  scheduleEvaluation();
}

function stopMonitoring(): void {
  domObserver?.disconnect();
  domObserver = null;
  pendingAdSince = null;
  pendingAdSignal = null;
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
    const detail = activeSignalDetail;
    isAdActive = false;
    activeSignal = null;
    activeSignalDetail = '';
    postToMain('VEIL_SPOTIFY_AD_ACTIVE', { active: false });
    void safeSendMessage({
      type: 'SPOTIFY_AD_STATE',
      active: false,
      domain: hostname,
      detail: detail || undefined,
    });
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
      detail?: string;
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
        detail:
          typeof data.detail === 'string' && data.detail
            ? data.detail
            : 'Spoofed ad endpoint with 200 OK',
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
