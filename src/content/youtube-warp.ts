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

const STATIC_STYLE_ID = 'veil-yt-static-styles';
const WARP_BADGE_ID = 'veil-yt-warp-pill';
const COUNTED_ATTR = 'data-veil-yt-counted';

const HARD_WATCHDOG_MS = 25_000;
const TRUSTED_STATE_SETTLE_MS = 1_500;
const SEEK_STALL_CHECK_MS = 1_500;
const SHORTS_COOLDOWN_MS = 1_500;
const WALL_PLAY_COOLDOWN_MS = 3_000;

const STATIC_AD_SELECTORS = [
  'ytd-ad-slot-renderer',
  'ytd-in-feed-ad-layout-renderer',
  'ytd-promoted-sparkles-web-renderer',
  'ytd-promoted-sparkles-text-search-renderer',
  'ytd-companion-slot-renderer',
  'ytd-action-companion-ad-renderer',
  'ytd-banner-promo-renderer',
  'ytd-statement-banner-renderer',
  'ytd-primetime-promo-renderer',
  'ytd-merch-shelf-renderer',
  'ytd-player-legacy-desktop-watch-ads-renderer',
  '.ytp-ad-action-interstitial',
  '#masthead-ad',
  '#player-ads',
  '#rendering-content ytd-ad-slot-renderer',
];

const SKIP_BUTTON_SELECTORS = [
  '.ytp-skip-ad-button',
  '.ytp-ad-skip-button-modern',
  '.ytp-ad-skip-button',
  '.ytp-ad-skip-button-slot button',
  '.ytp-ad-overlay-close-button',
];

const SHORTS_AD_SELECTORS = [
  'ytd-ad-slot-renderer',
  'ad-badge-view-model',
  '#ad-badge-container',
  'reel-player-overlay-renderer [class*="ad-badge"]',
  'ytd-reel-player-overlay-renderer [class*="ad-badge"]',
  'ad-button-view-model',
  'yt-ad-button-view-model',
  'reel-action-bar-view-model [class*="ad-button"]',
  'a[href*="googleadservices.com"]',
  'a[href*="doubleclick.net"]',
];

interface UserMediaState {
  muted: boolean;
  volume: number;
  playbackRate: number;
}

const hostname = normalizeDomain(window.location.hostname) || 'youtube.com';
let settings: VeilSettings | null = null;

// Trusted baseline prevents back-to-back ad flicker from capturing 16x or muted as user state.
let trustedUserState: UserMediaState = { muted: false, volume: 1, playbackRate: 1 };
let isAdActive = false;
let isRestoring = false;
let adStartTime = 0;
let lastAdEndTime = 0;
let adObservedDurationMs = 0;

let seekStallCount = 0;
let disableSeekForSession = false;
let seekCheckTimer: number | null = null;
let lastSeekAttemptTime = 0;

let lastShortsSkipAt = 0;
let lastWallPlayAt = 0;
const skippedShorts = new WeakSet<Element>();
const bypassedWalls = new WeakSet<Element>();

let playerObserver: MutationObserver | null = null;
let staticObserver: MutationObserver | null = null;
let pollTimer: number | null = null;
let staticTimer: number | null = null;
let lastBoundPlayer: Element | null = null;
let lastBoundVideo: HTMLVideoElement | null = null;
let videoListenersCleanup: (() => void) | null = null;

function isEngineActive(): boolean {
  if (!settings || isContextInvalidated()) return false;
  if (!settings.globalEnabled || !settings.youtubeWarpEnabled) return false;
  if (isDomainWhitelisted(hostname, settings.whitelistedDomains)) return false;
  if (isDomainSnoozed(hostname, settings.snoozedDomains)) return false;
  return true;
}

function ensureStaticStyles(): void {
  if (document.getElementById(STATIC_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STATIC_STYLE_ID;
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
[data-veil-yt-ghosted="true"] {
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
  document.querySelectorAll<HTMLElement>('[data-veil-yt-ghosted="true"]').forEach((el) => {
    el.removeAttribute('data-veil-yt-ghosted');
  });
}

function updateWarpBadge(player: Element | null, visible: boolean): void {
  const existing = document.getElementById(WARP_BADGE_ID);
  if (!visible || !settings?.youtubeWarpBadge || !player) {
    existing?.classList.remove('visible');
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

  window.requestAnimationFrame(() => badge?.classList.add('visible'));
}

function clampRate(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0 || rate > 4) return 1.0;
  return Math.max(0.25, Math.min(4, rate));
}

function clampVolume(vol: number): number {
  if (!Number.isFinite(vol)) return 1.0;
  return Math.max(0, Math.min(1, vol));
}

function captureTrustedState(video: HTMLVideoElement): void {
  if (isAdActive || isRestoring) return;
  if (Date.now() - lastAdEndTime <= TRUSTED_STATE_SETTLE_MS) return;
  if (video.playbackRate > 0 && video.playbackRate <= 4) {
    trustedUserState = {
      muted: video.muted,
      volume: clampVolume(video.volume),
      playbackRate: clampRate(video.playbackRate),
    };
  }
}

function restoreUserMediaState(video: HTMLVideoElement | null): void {
  if (!video) return;
  isRestoring = true;
  try {
    video.muted = trustedUserState.muted;
    video.volume = clampVolume(trustedUserState.volume);
    video.playbackRate = clampRate(trustedUserState.playbackRate);
  } catch {
    // Ignore transient player lock errors.
  } finally {
    isRestoring = false;
  }
}

function clearSeekCheck(): void {
  if (seekCheckTimer !== null) {
    window.clearTimeout(seekCheckTimer);
    seekCheckTimer = null;
  }
}

function forceExitAdMode(video: HTMLVideoElement | null, player: Element | null, reason?: string): void {
  clearSeekCheck();
  if (!isAdActive) return;
  restoreUserMediaState(video);
  isAdActive = false;
  lastAdEndTime = Date.now();
  adObservedDurationMs = 0;
  updateWarpBadge(player, false);
  void safeSendMessage({ type: 'YT_WARP_STATE', active: false, domain: hostname });
  if (reason) {
    void safeSendMessage({
      type: 'REPORT_EVENT',
      domain: hostname,
      engine: 'youtube',
      action: 'YT_WATCHDOG_RESET',
      detail: reason,
      count: 0,
      timeSavedMs: 0,
    });
  }
}

function isLivestream(player: Element, video: HTMLVideoElement): boolean {
  if (player.classList.contains('ytp-live')) return true;
  const liveBadge = player.querySelector<HTMLElement>('.ytp-live-badge');
  if (liveBadge && liveBadge.getAttribute('disabled') === 'false') return true;
  if (!Number.isFinite(video.duration) || video.duration <= 0) return true;
  return false;
}

function applySafeWarpSpeed(video: HTMLVideoElement): void {
  for (const rate of [16, 8, 4]) {
    try {
      if (video.playbackRate !== rate) {
        video.playbackRate = rate;
      }
      return;
    } catch {
      // Step down if browser build rejects high playbackRate.
    }
  }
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

function detectAdActive(player: Element): boolean {
  if (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')) {
    return true;
  }
  const overlay = player.querySelector('.ytp-ad-player-overlay, .ytp-ad-player-overlay-layout');
  if (overlay instanceof HTMLElement) {
    const r = overlay.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return true;
  }
  return false;
}

function evaluateAdState(): void {
  const { player, video } = getPlayerAndVideo();

  if (!isEngineActive()) {
    forceExitAdMode(video, player);
    return;
  }

  if (!player || !video) {
    if (isAdActive) forceExitAdMode(lastBoundVideo, lastBoundPlayer);
    return;
  }

  if (lastBoundVideo && video !== lastBoundVideo && isAdActive) {
    forceExitAdMode(lastBoundVideo, lastBoundPlayer);
  }

  const adShowing = detectAdActive(player);

  if (adShowing && !isAdActive) {
    captureTrustedState(video);
    adStartTime = Date.now();
    adObservedDurationMs = 0;
    isAdActive = true;
    void safeSendMessage({ type: 'YT_WARP_STATE', active: true, domain: hostname });
  }

  if (adShowing && isAdActive) {
    if (Date.now() - adStartTime > HARD_WATCHDOG_MS) {
      forceExitAdMode(video, player, 'Watchdog exited ad mode after 25s');
      return;
    }

    try {
      video.muted = true;
    } catch {
      // Ignore player lock error.
    }
    applySafeWarpSpeed(video);

    const live = isLivestream(player, video);
    if (!live && Number.isFinite(video.duration) && video.duration > 1) {
      adObservedDurationMs = Math.max(adObservedDurationMs, Math.round(video.duration * 1000));
      if (
        !settings?.safeMode &&
        !disableSeekForSession &&
        video.currentTime < video.duration - 0.25 &&
        Date.now() - lastSeekAttemptTime > SEEK_STALL_CHECK_MS
      ) {
        const beforeTime = video.currentTime;
        lastSeekAttemptTime = Date.now();
        try {
          video.currentTime = video.duration - 0.1;
          clearSeekCheck();
          seekCheckTimer = window.setTimeout(() => {
            seekCheckTimer = null;
            if (!isAdActive) return;
            const stalled =
              video.currentTime <= beforeTime + 0.05 || video.readyState < 3;
            if (stalled) {
              seekStallCount += 1;
              void safeSendMessage({
                type: 'REPORT_EVENT',
                domain: hostname,
                engine: 'youtube',
                action: 'YT_SEEK_STALL',
                detail: `Seek stall detected (${seekStallCount}/2)`,
                count: 0,
                timeSavedMs: 0,
              });
              if (seekStallCount >= 2) {
                disableSeekForSession = true;
              }
              void safeSendMessage({
                type: 'REPORT_FAILSAFE_STATUS',
                patch: {
                  youtubeSeekStallCount: seekStallCount,
                  youtubeSeekDegraded: disableSeekForSession,
                },
              });
            }
          }, SEEK_STALL_CHECK_MS);
        } catch {
          // If seeking is blocked, speed warp + skip buttons handle the ad cleanly.
        }
      }
    }

    tryClickSkipButtons(player);
    updateWarpBadge(player, true);
    return;
  }

  if (!adShowing && isAdActive) {
    clearSeekCheck();
    const elapsedMs = Math.max(0, Date.now() - adStartTime);
    const timeSavedMs = Math.max(0, adObservedDurationMs - elapsedMs);
    restoreUserMediaState(video);
    isAdActive = false;
    lastAdEndTime = Date.now();
    adObservedDurationMs = 0;
    updateWarpBadge(player, false);

    void safeSendMessage({ type: 'YT_WARP_STATE', active: false, domain: hostname });
    void safeSendMessage({
      type: 'REPORT_EVENT',
      domain: hostname,
      engine: 'youtube',
      action: 'YT_WARP',
      detail: `Skipped ad in ${(elapsedMs / 1000).toFixed(1)}s`,
      count: 1,
      timeSavedMs: timeSavedMs || Math.max(1000, elapsedMs),
    });
  } else if (!adShowing) {
    captureTrustedState(video);
  }
}

function handleShortsAds(): void {
  if (!isEngineActive() || !settings?.ytShortsSkip) return;
  if (!window.location.pathname.startsWith('/shorts')) return;

  const activeReel = document.querySelector('ytd-reel-video-renderer[is-active]');
  if (!activeReel || skippedShorts.has(activeReel)) return;

  const adIndicator = activeReel.querySelector(SHORTS_AD_SELECTORS.join(', '));
  if (!adIndicator) return;
  if (Date.now() - lastShortsSkipAt < SHORTS_COOLDOWN_MS) return;

  skippedShorts.add(activeReel);
  lastShortsSkipAt = Date.now();

  const reelVideo = activeReel.querySelector<HTMLVideoElement>('video');
  if (reelVideo) {
    try {
      reelVideo.muted = true;
    } catch {
      // Ignore mute error.
    }
  }

  const nextBtn = document.querySelector<HTMLElement>('#navigation-button-down button');
  if (nextBtn) {
    dispatchClick(nextBtn);
  } else {
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true })
    );
  }

  void safeSendMessage({
    type: 'REPORT_EVENT',
    domain: hostname,
    engine: 'youtube',
    action: 'YT_SHORTS_SKIP',
    detail: 'Auto-skipped promoted YouTube Short',
    count: 1,
    timeSavedMs: 10_000,
  });
}

function handleEnforcementModals(): void {
  if (!isEngineActive()) return;
  const dialogs = document.querySelectorAll<HTMLElement>(
    'ytd-enforcement-message-view-model, tp-yt-paper-dialog:has(ytd-enforcement-message-view-model)'
  );
  dialogs.forEach((dialog) => {
    if (bypassedWalls.has(dialog)) return;
    const isEnforcement =
      dialog.tagName === 'YTD-ENFORCEMENT-MESSAGE-VIEW-MODEL' ||
      dialog.matches('tp-yt-paper-dialog:has(ytd-enforcement-message-view-model)') ||
      Boolean(dialog.querySelector('ytd-enforcement-message-view-model'));
    if (!isEnforcement) return;

    const target =
      dialog.closest<HTMLElement>('tp-yt-paper-dialog') || dialog;
    if (bypassedWalls.has(target)) return;
    bypassedWalls.add(target);
    bypassedWalls.add(dialog);

    target.setAttribute('data-veil-yt-ghosted', 'true');
    document.querySelectorAll<HTMLElement>('tp-yt-iron-overlay-backdrop').forEach((backdrop) => {
      backdrop.setAttribute('data-veil-yt-ghosted', 'true');
    });

    // Call video.play() strictly once per enforcement dialog so manual pauses are respected.
    if (Date.now() - lastWallPlayAt > WALL_PLAY_COOLDOWN_MS) {
      lastWallPlayAt = Date.now();
      const { video } = getPlayerAndVideo();
      if (video && video.paused) {
        void video.play().catch(() => {});
      }
    }

    void safeSendMessage({
      type: 'REPORT_EVENT',
      domain: hostname,
      engine: 'youtube',
      action: 'YT_WALL_BYPASS',
      detail: 'Ghosted YouTube anti-adblock dialog',
      count: 1,
      timeSavedMs: 0,
    });
  });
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
    void safeSendMessage({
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

function bindVideoListeners(video: HTMLVideoElement): void {
  if (video === lastBoundVideo) return;
  videoListenersCleanup?.();
  if (isAdActive) {
    forceExitAdMode(lastBoundVideo, lastBoundPlayer);
  }
  lastBoundVideo = video;

  const onUserAdjust = () => captureTrustedState(video);
  video.addEventListener('ratechange', onUserAdjust);
  video.addEventListener('volumechange', onUserAdjust);
  videoListenersCleanup = () => {
    video.removeEventListener('ratechange', onUserAdjust);
    video.removeEventListener('volumechange', onUserAdjust);
  };
}

function bindPlayerObserver(): void {
  const { player, video } = getPlayerAndVideo();
  if (player && player !== lastBoundPlayer) {
    playerObserver?.disconnect();
    lastBoundPlayer = player;
    playerObserver = new MutationObserver(() => evaluateAdState());
    playerObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
  }

  if (video) {
    bindVideoListeners(video);
    if (pollTimer === null && isEngineActive()) {
      pollTimer = window.setInterval(() => {
        if (isContextInvalidated()) return;
        const current = getPlayerAndVideo();
        if (!current.video) {
          if (pollTimer !== null) {
            window.clearInterval(pollTimer);
            pollTimer = null;
          }
          return;
        }
        evaluateAdState();
        handleShortsAds();
      }, 250);
    }
  } else if (pollTimer !== null) {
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
      handleShortsAds();
      handleEnforcementModals();
    }, 350);
  });
  staticObserver.observe(document.documentElement, { childList: true, subtree: true });
}

function stopAll(): void {
  const { player, video } = getPlayerAndVideo();
  forceExitAdMode(video, player);
  clearSeekCheck();
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
  if (staticTimer !== null) {
    window.clearTimeout(staticTimer);
    staticTimer = null;
  }
  playerObserver?.disconnect();
  playerObserver = null;
  lastBoundPlayer = null;
  videoListenersCleanup?.();
  videoListenersCleanup = null;
  lastBoundVideo = null;
  staticObserver?.disconnect();
  staticObserver = null;
  removeStaticStyles();
}

function applySettingsState(): void {
  if (isEngineActive()) {
    ensureStaticStyles();
    startStaticObserver();
    bindPlayerObserver();
    evaluateAdState();
    countStaticAds();
    handleShortsAds();
    handleEnforcementModals();
  } else {
    stopAll();
  }
}

async function init(): Promise<void> {
  const onNavigate = () => {
    const { player, video } = getPlayerAndVideo();
    forceExitAdMode(video, player);
    if (!isEngineActive()) return;
    bindPlayerObserver();
    evaluateAdState();
    window.setTimeout(() => {
      countStaticAds();
      handleShortsAds();
      handleEnforcementModals();
    }, 350);
  };

  window.addEventListener('yt-navigate-finish', onNavigate);
  window.addEventListener('yt-page-data-updated', onNavigate);

  registerTeardown(() => {
    stopAll();
    window.removeEventListener('yt-navigate-finish', onNavigate);
    window.removeEventListener('yt-page-data-updated', onNavigate);
  });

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
      stopAll();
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
    return false;
  });
}

const win = window as Window & { __VEIL_YT_READY__?: boolean };
if (!win.__VEIL_YT_READY__) {
  win.__VEIL_YT_READY__ = true;
  void init();
}
