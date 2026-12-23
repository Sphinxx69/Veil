import { getSettings } from '../shared/storage';
import { STORAGE_KEYS, type RuntimeMessage, type VeilSettings } from '../shared/types';
import { isDomainWhitelisted, normalizeDomain } from '../shared/utils';

const GHOST_ATTR = 'data-veil-ghosted';
const COUNTED_ATTR = 'data-veil-counted';
const STYLE_ID = 'veil-stealth-styles';
const PICKER_HOST_ID = 'veil-picker-host';

const BUILTIN_AD_SELECTORS = [
  'ins.adsbygoogle',
  'iframe[src*="doubleclick.net"]',
  'iframe[src*="googlesyndication.com"]',
  'iframe[src*="googleadservices.com"]',
  'iframe[src*="adnxs.com"]',
  'iframe[src*="taboola.com"]',
  'iframe[src*="outbrain.com"]',
  'iframe[src*="amazon-adsystem.com"]',
  'iframe[id^="google_ads_iframe"]',
  'iframe[name^="google_ads_iframe"]',
  'div[id^="div-gpt-ad"]',
  'div[id^="google_ads_iframe"]',
  '[data-ad-slot]',
  '[data-google-query-id]',
  '[data-ad-unit]',
  '.OUTBRAIN',
  '[id^="taboola-below-"]',
  '[id^="taboola-right-"]',
  '.taboola-widget',
  'aside[aria-label*="advertisement" i]',
  'section[aria-label*="advertisement" i]',
];

const ANTI_MODAL_KEYWORDS = [
  'adblock',
  'ad-block',
  'ad blocker',
  'disable your ad',
  'whitelist this site',
  'turn off your ad',
  'allow ads',
  'fc-ab-root',
  'tp-modal',
];

const PROTECTED_TAGS = new Set([
  'HTML',
  'BODY',
  'HEAD',
  'MAIN',
  'ARTICLE',
  'HEADER',
  'NAV',
  'SCRIPT',
  'STYLE',
]);

const hostname = normalizeDomain(window.location.hostname);
let settings: VeilSettings | null = null;
let observer: MutationObserver | null = null;
let scanScheduled = false;
let debounceTimer: number | null = null;
let reportTimer: number | null = null;
let pendingGhostCount = 0;
let pendingModalUnlocks = 0;
let pickerCleanup: (() => void) | null = null;

// Preserve original inline styles so disabling Veil restores the page cleanly.
const originalStyles = new WeakMap<HTMLElement, string | null>();
const silencedMedia = new WeakSet<HTMLMediaElement>();

function isEngineActive(): boolean {
  if (!settings) return false;
  if (!settings.globalEnabled || !settings.webStealthEnabled) return false;
  if (isDomainWhitelisted(hostname, settings.whitelistedDomains)) return false;
  return true;
}

function ensureStealthStylesheet(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  // Fixed off-screen displacement collapses layout space while keeping offsetHeight > 0,
  // opacity > 0, visibility: visible, and DOM membership intact for anti-adblock checks.
  style.textContent = `
[${GHOST_ATTR}="true"] {
  position: fixed !important;
  left: -99999px !important;
  top: -99999px !important;
  opacity: 0.01 !important;
  pointer-events: none !important;
  z-index: -2147483648 !important;
  visibility: visible !important;
}
`;
  (document.head || document.documentElement).appendChild(style);
}

function removeStealthStylesheet(): void {
  document.getElementById(STYLE_ID)?.remove();
}

function isProtectedContainer(el: HTMLElement): boolean {
  if (PROTECTED_TAGS.has(el.tagName)) return true;
  if (el.id === PICKER_HOST_ID) return true;
  if (el.querySelector('main, article, [role="main"]')) return true;
  return false;
}

function hasAdContent(el: HTMLElement): boolean {
  if (el.tagName === 'IFRAME' || el.tagName === 'INS') return true;
  if (el.hasAttribute('data-google-query-id') || el.hasAttribute('data-ad-slot')) return true;
  if (el.querySelector('iframe, ins, img, video, audio, svg, a[href], canvas')) return true;
  return el.textContent ? el.textContent.trim().length > 0 : false;
}

function isSafeToGhost(el: HTMLElement, isCustomSelector: boolean): boolean {
  if (el.getAttribute(GHOST_ATTR) === 'true') return false;
  if (isProtectedContainer(el)) return false;

  const rect = el.getBoundingClientRect();
  // Never touch anti-adblock bait decoys (tiny 1x1 or empty traps).
  if (rect.width <= 4 || rect.height <= 4) return false;

  if (!isCustomSelector) {
    if (rect.width <= 20 || rect.height <= 20) return false;
    if (!hasAdContent(el)) return false;
  }

  const vw = window.innerWidth || document.documentElement.clientWidth;
  const vh = window.innerHeight || document.documentElement.clientHeight;
  if (vw > 0 && vh > 0) {
    const areaRatio = (rect.width * rect.height) / (vw * vh);
    if (areaRatio > 0.7) return false;
  }

  return true;
}

function silenceMediaInside(root: HTMLElement): void {
  const candidates: HTMLMediaElement[] = [];
  if (root instanceof HTMLMediaElement) {
    candidates.push(root);
  }
  root.querySelectorAll('video, audio').forEach((node) => {
    if (node instanceof HTMLMediaElement) candidates.push(node);
  });

  for (const media of candidates) {
    try {
      media.muted = true;
      media.volume = 0;
      media.pause();
    } catch {
      // Ignore cross-origin or detached media errors.
    }
    if (!silencedMedia.has(media)) {
      silencedMedia.add(media);
      media.addEventListener(
        'play',
        () => {
          if (media.closest(`[${GHOST_ATTR}="true"]`)) {
            media.muted = true;
            media.volume = 0;
            media.pause();
          }
        },
        true
      );
    }
  }
}

function ghostElement(el: HTMLElement): void {
  if (!originalStyles.has(el)) {
    originalStyles.set(el, el.getAttribute('style'));
  }
  el.setAttribute(GHOST_ATTR, 'true');
  el.style.setProperty('position', 'fixed', 'important');
  el.style.setProperty('left', '-99999px', 'important');
  el.style.setProperty('top', '-99999px', 'important');
  el.style.setProperty('opacity', '0.01', 'important');
  el.style.setProperty('pointer-events', 'none', 'important');
  el.style.setProperty('z-index', '-2147483648', 'important');
  el.style.setProperty('visibility', 'visible', 'important');
  silenceMediaInside(el);
}

function restoreAllGhosted(): void {
  document.querySelectorAll<HTMLElement>(`[${GHOST_ATTR}="true"]`).forEach((el) => {
    el.removeAttribute(GHOST_ATTR);
    const prev = originalStyles.get(el);
    if (prev === null || prev === undefined) {
      el.removeAttribute('style');
    } else {
      el.setAttribute('style', prev);
    }
  });
  removeStealthStylesheet();
}

function sendMessageSafe(message: RuntimeMessage): void {
  try {
    void chrome.runtime.sendMessage(message).catch(() => {});
  } catch {
    // Ignore invalidated extension context after reload/update.
  }
}

function scheduleTelemetryFlush(): void {
  if (reportTimer !== null) return;
  reportTimer = window.setTimeout(() => {
    reportTimer = null;
    if (pendingGhostCount > 0) {
      const count = pendingGhostCount;
      pendingGhostCount = 0;
      sendMessageSafe({
        type: 'REPORT_EVENT',
        domain: hostname,
        engine: 'web',
        action: 'WEB_GHOST',
        detail:
          count === 1
            ? 'Ghosted 1 ad container off-screen'
            : `Ghosted ${count} ad containers off-screen`,
        count,
        timeSavedMs: 0,
      });
    }
    if (pendingModalUnlocks > 0) {
      const count = pendingModalUnlocks;
      pendingModalUnlocks = 0;
      sendMessageSafe({
        type: 'REPORT_EVENT',
        domain: hostname,
        engine: 'web',
        action: 'SCROLL_UNLOCK',
        detail: 'Neutralized anti-adblock modal and restored scroll',
        count,
        timeSavedMs: 0,
      });
    }
  }, 450);
}

function scanAndUnlockModals(): void {
  if (!settings?.unlockScrollTraps) return;

  const vw = window.innerWidth || document.documentElement.clientWidth;
  const vh = window.innerHeight || document.documentElement.clientHeight;
  let ghostedWall = false;

  const candidates = document.querySelectorAll<HTMLElement>(
    'div[role="dialog"], [class*="adblock" i], [id*="adblock" i], .fc-ab-root, .tp-modal, .tp-backdrop'
  );
  candidates.forEach((el) => {
    if (el.getAttribute(GHOST_ATTR) === 'true' || isProtectedContainer(el)) return;
    const cs = window.getComputedStyle(el);
    if (cs.position !== 'fixed' && cs.position !== 'absolute') return;
    const zIndex = Number.parseInt(cs.zIndex, 10);
    if (!Number.isFinite(zIndex) || zIndex < 900) return;

    const text = (el.textContent || '').toLowerCase().slice(0, 600);
    const idClass = `${el.id} ${typeof el.className === 'string' ? el.className : ''}`.toLowerCase();
    const matchesWall = ANTI_MODAL_KEYWORDS.some(
      (kw) => text.includes(kw) || idClass.includes(kw)
    );
    if (!matchesWall) return;

    const rect = el.getBoundingClientRect();
    if (rect.width < vw * 0.25 && rect.height < vh * 0.25) return;

    ghostElement(el);
    el.setAttribute(COUNTED_ATTR, 'true');
    ghostedWall = true;
    pendingModalUnlocks += 1;
  });

  if (ghostedWall) {
    for (const target of [document.documentElement, document.body]) {
      if (!target) continue;
      const cs = window.getComputedStyle(target);
      if (cs.overflow === 'hidden' || cs.overflowY === 'hidden') {
        target.style.setProperty('overflow', 'auto', 'important');
        target.style.setProperty('overflow-y', 'auto', 'important');
      }
    }
  }
}

function runScan(): void {
  if (!isEngineActive() || !document.body) return;
  ensureStealthStylesheet();

  const customList = settings?.customSelectors[hostname] ?? [];
  const allJobs: Array<{ selector: string; custom: boolean }> = [
    ...BUILTIN_AD_SELECTORS.map((selector) => ({ selector, custom: false })),
    ...customList.map((selector) => ({ selector, custom: true })),
  ];

  for (const job of allJobs) {
    let nodes: NodeListOf<HTMLElement>;
    try {
      nodes = document.querySelectorAll<HTMLElement>(job.selector);
    } catch {
      continue;
    }

    nodes.forEach((el) => {
      if (!isSafeToGhost(el, job.custom)) return;
      ghostElement(el);
      if (el.getAttribute(COUNTED_ATTR) !== 'true') {
        el.setAttribute(COUNTED_ATTR, 'true');
        pendingGhostCount += 1;
      }
    });
  }

  scanAndUnlockModals();
  if (pendingGhostCount > 0 || pendingModalUnlocks > 0) {
    scheduleTelemetryFlush();
  }
}

function scheduleScan(): void {
  if (debounceTimer !== null) return;
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    if (scanScheduled) return;
    scanScheduled = true;
    window.requestAnimationFrame(() => {
      scanScheduled = false;
      runScan();
    });
  }, 180);
}

function startObserver(): void {
  if (observer || !document.documentElement) return;
  observer = new MutationObserver((mutations) => {
    if (!isEngineActive()) return;
    for (const m of mutations) {
      if (m.type === 'childList' && m.addedNodes.length > 0) {
        scheduleScan();
        return;
      }
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
}

function stopObserver(): void {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

function cssEscapeValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/([ #;?%&,.+*~':"!^$[\]()=>|/@])/g, '\\$1');
}

function generateSelector(el: HTMLElement): string {
  if (el.id && /^[a-zA-Z][\w-]{0,60}$/.test(el.id)) {
    return `#${cssEscapeValue(el.id)}`;
  }

  const parts: string[] = [];
  let current: HTMLElement | null = el;
  let depth = 0;

  while (current && current.tagName !== 'HTML' && current.tagName !== 'BODY' && depth < 4) {
    const tag = current.tagName.toLowerCase();
    const classes = Array.from(current.classList)
      .filter((c) => c.length > 1 && c.length < 40 && !/^(hover|active|focus|selected)/.test(c))
      .slice(0, 2);

    let segment = tag;
    if (classes.length > 0) {
      segment += classes.map((c) => `.${cssEscapeValue(c)}`).join('');
    } else if (current.parentElement) {
      const siblings = Array.from(current.parentElement.children).filter(
        (n) => n.tagName === current!.tagName
      );
      if (siblings.length > 1) {
        const idx = siblings.indexOf(current) + 1;
        segment += `:nth-of-type(${idx})`;
      }
    }

    parts.unshift(segment);
    const candidate = parts.join(' > ');
    try {
      if (document.querySelectorAll(candidate).length === 1) {
        return candidate;
      }
    } catch {
      // Keep walking upward if candidate cannot parse.
    }

    if (current.parentElement?.id && /^[a-zA-Z][\w-]{0,60}$/.test(current.parentElement.id)) {
      parts.unshift(`#${cssEscapeValue(current.parentElement.id)}`);
      break;
    }

    current = current.parentElement;
    depth += 1;
  }

  return parts.join(' > ') || el.tagName.toLowerCase();
}

function startElementPicker(): void {
  if (pickerCleanup) {
    pickerCleanup();
  }

  const host = document.createElement('div');
  host.id = PICKER_HOST_ID;
  host.style.cssText =
    'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;';
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    .box {
      position: fixed;
      border: 1px solid #10B981;
      background: rgba(16, 185, 129, 0.08);
      box-sizing: border-box;
      pointer-events: none;
      display: none;
      transition: transform 40ms linear;
    }
    .pill {
      position: fixed;
      display: none;
      max-width: 340px;
      padding: 5px 8px;
      border-radius: 4px;
      background: #090A0C;
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: #F2F4F7;
      font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, monospace;
      font-size: 11px;
      line-height: 1.3;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: none;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
    }
    .pill span.dim {
      color: #10B981;
      margin-left: 8px;
    }
    .banner {
      position: fixed;
      top: 14px;
      left: 50%;
      transform: translateX(-50%);
      padding: 6px 12px;
      border-radius: 6px;
      background: #090A0C;
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: #F2F4F7;
      font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif;
      font-size: 12px;
      letter-spacing: 0.02em;
      display: flex;
      align-items: center;
      gap: 10px;
      pointer-events: none;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
    }
    .dot {
      width: 6px;
      height: 6px;
      border-radius: 9999px;
      background: #10B981;
    }
    .kbd {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 10px;
      color: #7E8694;
      padding: 1px 5px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 3px;
    }
  `;

  const box = document.createElement('div');
  box.className = 'box';

  const pill = document.createElement('div');
  pill.className = 'pill';

  const banner = document.createElement('div');
  banner.className = 'banner';
  banner.innerHTML =
    '<span class="dot"></span><span>Select element to ghost</span><span class="kbd">CLICK</span><span class="kbd">ESC</span>';

  shadow.append(style, box, pill, banner);

  let currentTarget: HTMLElement | null = null;
  const prevCursor = document.documentElement.style.cursor;
  document.documentElement.style.cursor = 'crosshair';

  const updateHighlight = (target: HTMLElement | null) => {
    if (!target || target === host || isProtectedContainer(target)) {
      box.style.display = 'none';
      pill.style.display = 'none';
      currentTarget = null;
      return;
    }
    currentTarget = target;
    const rect = target.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;

    const sel = generateSelector(target);
    const dim = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
    pill.textContent = '';
    const selText = document.createTextNode(sel.length > 42 ? `${sel.slice(0, 42)}...` : sel);
    const dimSpan = document.createElement('span');
    dimSpan.className = 'dim';
    dimSpan.textContent = dim;
    pill.append(selText, dimSpan);

    pill.style.display = 'block';
    const topPos = rect.top > 36 ? rect.top - 30 : Math.min(window.innerHeight - 32, rect.bottom + 8);
    const leftPos = Math.max(8, Math.min(window.innerWidth - 260, rect.left));
    pill.style.top = `${topPos}px`;
    pill.style.left = `${leftPos}px`;
  };

  const onMouseMove = (event: MouseEvent) => {
    const el = document.elementFromPoint(event.clientX, event.clientY);
    if (el instanceof HTMLElement) {
      updateHighlight(el);
    }
  };

  const onClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const target = currentTarget;
    cleanup();
    if (!target || isProtectedContainer(target)) return;

    const selector = generateSelector(target);
    ensureStealthStylesheet();
    ghostElement(target);
    target.setAttribute(COUNTED_ATTR, 'true');

    sendMessageSafe({
      type: 'ADD_CUSTOM_SELECTOR',
      domain: hostname,
      selector,
    });
    sendMessageSafe({
      type: 'REPORT_EVENT',
      domain: hostname,
      engine: 'web',
      action: 'CUSTOM_PICKER',
      detail: `Ghosted custom selector ${selector}`,
      count: 1,
      timeSavedMs: 0,
    });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cleanup();
    }
  };

  const cleanup = () => {
    document.removeEventListener('mousemove', onMouseMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    document.documentElement.style.cursor = prevCursor;
    host.remove();
    pickerCleanup = null;
  };

  document.addEventListener('mousemove', onMouseMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);
  pickerCleanup = cleanup;
}

function applySettingsState(): void {
  if (isEngineActive()) {
    ensureStealthStylesheet();
    startObserver();
    runScan();
  } else {
    stopObserver();
    restoreAllGhosted();
  }
}

async function init(): Promise<void> {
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

  chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
    if (message.type === 'START_ELEMENT_PICKER') {
      startElementPicker();
      sendResponse({ ok: true });
      return true;
    }
    return false;
  });
}

// Guard against duplicate injection from scripting fallback.
const win = window as Window & { __VEIL_GENERIC_READY__?: boolean };
if (!win.__VEIL_GENERIC_READY__) {
  win.__VEIL_GENERIC_READY__ = true;
  void init();
}
