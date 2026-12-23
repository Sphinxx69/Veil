import { getSettings } from '../shared/storage';
import { STORAGE_KEYS, type RuntimeMessage, type VeilSettings } from '../shared/types';
import { isDomainWhitelisted, normalizeDomain } from '../shared/utils';

const STATIC_STYLE_ID = 'veil-yt-static-styles';
const WARP_BADGE_ID = 'veil-yt-warp-pill';
const COUNTED_ATTR = 'data-veil-yt-counted';

const STATIC_AD_SELECTORS = [
  'ytd-ad-slot-renderer',
  'ytd-in-feed-ad-layout-renderer',
  'ytd-promoted-sparkles-web-renderer',
  'ytd-promoted-sparkles-text-search-renderer',
  'ytd-companion-slot-renderer',
  'ytd-action-companion-ad-renderer',
  'ytd-banner-promo-renderer',
  'ytd-statement-banner-renderer',
  'ytd-player-legacy-desktop-watch-ads-renderer',
  '#masthead-ad',
  '#player-ads',
  '#rendering-content ytd-ad-slot-renderer',
];

const SKIP_BUTTON_SELECTORS = [
  '.ytp-skip-ad-button',
  '.ytp-ad-skip-button-modern',
  '.ytp-ad-skip-button',
  '.ytp-ad-overlay-close-button',
];

interface SavedMediaState {
  muted: boolean;
  volume: number;
  playbackRate: number;
}

const hostname = normalizeDomain(window.location.hostname) || 'youtube.com';
let settings: VeilSettings | null = null;
let isAdActive = false;
let savedState: SavedMediaState | null = null;
let adStartTime = 0;
let adObservedDurationMs = 0;
let playerObserver: MutationObserver | null = null;
let staticObserver: MutationObserver | null = null;
let pollTimer: number | null = null;
let staticTimer: number | null = null;
let lastBoundPlayer: Element | null = null;

function isEngineActive(): boolean {
  if (!settings) return false;
  if (!settings.globalEnabled || !settings.youtubeWarpEnabled) return false;
  if (isDomainWhitelisted(hostname, settings.whitelistedDomains)) return false;
  return true;
}

function sendMessageSafe(message: RuntimeMessage): void {
  try {
    void chrome.runtime.sendMessage(message).catch(() => {});
  } catch {
    // Ignore extension context reload errors.
  }
}

function ensureStaticStyles(): void {
  if (document.getElementById(STATIC_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STATIC_STYLE_ID;
  // Off-screen fixed displacement avoids breaking YouTube Polymer layout lifecycle.
  const ghostRules = STATIC_AD_SELECTORS.join(',\n');
  style.textContent = `
${ghostRules} {
  position: fixed !important;
  left: -99999px !important;
  top: -99999px !important;
  opacity: 0.01 !important;
  pointer-events: none !important;
  z-index: -2147483648 !important;
  visibility: visible !important;
}
#${WARP_BADGE_ID} {
  position: absolute;
  top: 14px;
  right: 14px;
  z-index: 60;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 10px;
  border-radius: 5px;
  background: rgba(9, 10, 12, 0.88);
  border: 1px solid rgba(245, 158, 11, 0.42);
  color: #F2F4F7;
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, monospace;
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.08em;
  pointer-events: none;
  opacity: 0;
  transform: translateY(-4px);
  transition: opacity 150ms ease, transform 150ms ease;
}
#${WARP_BADGE_ID}.visible {
  opacity: 1;
  transform: translateY(0);
}
#${WARP_BADGE_ID} .veil-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: #F59E0B;
}
`;
  (document.head || document.documentElement).appendChild(style);
}

function removeStaticStyles(): void {
  document.getElementById(STATIC_STYLE_ID)?.remove();
  document.getElementById(WARP_BADGE_ID)?.remove();
}

function updateWarpBadge(player: Element | null, visible: boolean): void {
  const existing = document.getElementById(WARP_BADGE_ID);
  if (!visible || !settings?.youtubeWarpBadge || !player) {
    if (existing) {
      existing.classList.remove('visible');
    }
    return;
  }

  let badge = existing;
  if (!badge) {
    badge = document.createElement('div');
    badge.id = WARP_BADGE_ID;
    const dot = document.createElement('span');
    dot.className = 'veil-dot';
    const label = document.createElement('span');
    label.textContent = 'VEIL · WARPING AD';
    badge.append(dot, label);
    player.appendChild(badge);
  } else if (badge.parentElement !== player) {
    player.appendChild(badge);
  }

  window.requestAnimationFrame(() => {
    badge?.classList.add('visible');
  });
}

function dispatchClick(el: HTMLElement): void {
  const opts: MouseEventInit = { bubbles: true, cancelable: true, view: window };
  try {
    el.dispatchEvent(new MouseEvent('pointerdown', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    el.dispatchEvent(new MouseEvent('pointerup', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    el.click();
  } catch {
    el.click();
  }
}

function tryClickSkipButtons(player: Element): void {
  for (const selector of SKIP_BUTTON_SELECTORS) {
    const btn = player.querySelector<HTMLElement>(selector);
    if (!btn) continue;
    const rect = btn.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      dispatchClick(btn);
    }
  }
}

function getPlayerAndVideo(): { player: Element | null; video: HTMLVideoElement | null } {
  const player = document.querySelector('#movie_player');
  const video = player?.querySelector<HTMLVideoElement>('video') ?? null;
  return { player, video };
}

function restoreUserMediaState(video: HTMLVideoElement | null): void {
  if (!video || !savedState) return;
  try {
    video.muted = savedState.muted;
    if (Number.isFinite(savedState.volume)) {
      video.volume = Math.max(0, Math.min(1, savedState.volume));
    }
    if (Number.isFinite(savedState.playbackRate) && savedState.playbackRate > 0) {
      video.playbackRate = savedState.playbackRate;
    }
  } catch {
    // Ignore transient player lock errors.
  }
}

function evaluateAdState(): void {
  const { player, video } = getPlayerAndVideo();

  if (!isEngineActive()) {
    if (isAdActive) {
      restoreUserMediaState(video);
      isAdActive = false;
      savedState = null;
      adObservedDurationMs = 0;
      updateWarpBadge(player, false);
      sendMessageSafe({ type: 'YT_WARP_STATE', active: false, domain: hostname });
    }
    return;
  }

  if (!player || !video) return;

  const adShowing =
    player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');

  if (adShowing && !isAdActive) {
    // Capture user audio/speed state exactly once on transition into an ad break.
    savedState = {
      muted: video.muted,
      volume: video.volume,
      playbackRate: video.playbackRate > 4 ? 1 : video.playbackRate,
    };
    adStartTime = Date.now();
    adObservedDurationMs = 0;
    isAdActive = true;
    sendMessageSafe({ type: 'YT_WARP_STATE', active: true, domain: hostname });
  }

  if (adShowing && isAdActive) {
    try {
      video.muted = true;
    } catch {
      // Ignore if media element rejects mute.
    }
    try {
      if (video.playbackRate !== 16) {
        video.playbackRate = 16;
      }
    } catch {
      // Some builds cap playbackRate; continue silently.
    }

    if (Number.isFinite(video.duration) && video.duration > 1) {
      adObservedDurationMs = Math.max(adObservedDurationMs, Math.round(video.duration * 1000));
      if (video.currentTime < video.duration - 0.25) {
        try {
          video.currentTime = video.duration - 0.1;
        } catch {
          // If YouTube blocks seek during ad playback, 16x finishes cleanly.
        }
      }
    }

    tryClickSkipButtons(player);
    updateWarpBadge(player, true);
    return;
  }

  if (!adShowing && isAdActive) {
    const elapsedMs = Math.max(0, Date.now() - adStartTime);
    const timeSavedMs = Math.max(0, adObservedDurationMs - elapsedMs);
    restoreUserMediaState(video);
    isAdActive = false;
    savedState = null;
    adObservedDurationMs = 0;
    updateWarpBadge(player, false);

    sendMessageSafe({ type: 'YT_WARP_STATE', active: false, domain: hostname });
    sendMessageSafe({
      type: 'REPORT_EVENT',
      domain: hostname,
      engine: 'youtube',
      action: 'YT_WARP',
      detail: `Skipped ad in ${(elapsedMs / 1000).toFixed(1)}s`,
      count: 1,
      timeSavedMs: timeSavedMs || Math.max(1000, elapsedMs),
    });
  }
}

function countStaticAds(): void {
  if (!isEngineActive()) return;
  let newlyCounted = 0;
  for (const selector of STATIC_AD_SELECTORS) {
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      if (el.getAttribute(COUNTED_ATTR) === 'true') return;
      el.setAttribute(COUNTED_ATTR, 'true');
      newlyCounted += 1;
    });
  }
  if (newlyCounted > 0) {
    sendMessageSafe({
      type: 'REPORT_EVENT',
      domain: hostname,
      engine: 'youtube',
      action: 'YT_STATIC_GHOST',
      detail:
        newlyCounted === 1
          ? 'Ghosted 1 promoted YouTube slot'
          : `Ghosted ${newlyCounted} promoted YouTube slots`,
      count: newlyCounted,
      timeSavedMs: 0,
    });
  }
}

function bindPlayerObserver(): void {
  const { player, video } = getPlayerAndVideo();
  if (player && player !== lastBoundPlayer) {
    playerObserver?.disconnect();
    lastBoundPlayer = player;
    playerObserver = new MutationObserver(() => evaluateAdState());
    playerObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
  }

  if (video && pollTimer === null && isEngineActive()) {
    pollTimer = window.setInterval(() => {
      const current = getPlayerAndVideo();
      if (!current.video) {
        if (pollTimer !== null) {
          window.clearInterval(pollTimer);
          pollTimer = null;
        }
        return;
      }
      evaluateAdState();
    }, 250);
  } else if (!video && pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startStaticObserver(): void {
  if (staticObserver || !document.documentElement) return;
  staticObserver = new MutationObserver(() => {
    if (!isEngineActive()) return;
    bindPlayerObserver();
    if (staticTimer !== null) return;
    staticTimer = window.setTimeout(() => {
      staticTimer = null;
      countStaticAds();
    }, 400);
  });
  staticObserver.observe(document.documentElement, { childList: true, subtree: true });
}

function applySettingsState(): void {
  if (isEngineActive()) {
    ensureStaticStyles();
    startStaticObserver();
    bindPlayerObserver();
    evaluateAdState();
    countStaticAds();
  } else {
    evaluateAdState();
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    playerObserver?.disconnect();
    playerObserver = null;
    lastBoundPlayer = null;
    staticObserver?.disconnect();
    staticObserver = null;
    removeStaticStyles();
  }
}

async function init(): Promise<void> {
  try {
    settings = await getSettings();
  } catch {
    return;
  }

  applySettingsState();

  window.addEventListener('yt-navigate-finish', () => {
    if (!isEngineActive()) return;
    bindPlayerObserver();
    evaluateAdState();
    window.setTimeout(countStaticAds, 350);
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !(STORAGE_KEYS.settings in changes)) return;
    settings = changes[STORAGE_KEYS.settings].newValue as VeilSettings;
    applySettingsState();
  });
}

const win = window as Window & { __VEIL_YT_READY__?: boolean };
if (!win.__VEIL_YT_READY__) {
  win.__VEIL_YT_READY__ = true;
  void init();
}
