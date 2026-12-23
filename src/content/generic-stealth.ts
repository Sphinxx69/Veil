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

const GHOST_ATTR = 'data-veil-ghosted';
const COUNTED_ATTR = 'data-veil-counted';
const STYLE_ID = 'veil-stealth-styles';
const PICKER_HOST_ID = 'veil-picker-host';
const TOAST_HOST_ID = 'veil-toast-host';
const MAX_SHADOW_DEPTH = 2;

const BUILTIN_AD_SELECTORS = [
  // Global ad networks
  'ins.adsbygoogle',
  'iframe[src*="doubleclick.net"]',
  'iframe[src*="googlesyndication.com"]',
  'iframe[src*="googleadservices.com"]',
  'iframe[src*="adnxs.com"]',
  'iframe[src*="criteo.com"]',
  'iframe[src*="criteo.net"]',
  'iframe[src*="mgid.com"]',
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
  '[class*="mgwidget"]',
  '[id^="M"][id*="Composite"]',
  'aside[aria-label*="advertisement" i]',
  'section[aria-label*="advertisement" i]',
  // RuNet / CIS networks
  '[id^="yandex_rtb_"]',
  '[id^="adfox_"]',
  '[data-adfox-id]',
  '.ya-rtb-block',
  'iframe[src*="yastatic.net/pcode"]',
  'iframe[src*="adfox.ru"]',
  'iframe[src*="vk.com/rtrg"]',
  'div[class*="smi2"]',
  // Outstream / sticky video ad wrappers
  'div[id^="primis_"]',
  '.primis-player-container',
  '[data-cnx-spot-id]',
  '.cnx-main-container',
  '[data-anyclip-widget]',
  '.anyclip-widget-container',
  '.teads-inread',
  '.teads-ui-components-label',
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
  'admiral',
  'tp-modal',
];

const AD_LABEL_RE = /\b(advertisement|sponsored|promoted|ad)\b|реклама|спонсировано/gi;
const PROTECTED_TAGS = new Set([
  'HTML',
  'BODY',
  'HEAD',
  'MAIN',
  'ARTICLE',
  'H1',
  'FORM',
  'HEADER',
  'NAV',
  'FOOTER',
  'SCRIPT',
  'STYLE',
]);

const CSS_IN_JS_RE =
  /^(css|sc|jss|emotion|styled)-[a-z0-9_-]+$/i;
const RANDOM_HASH_RE =
  /^[a-z]{1,4}[A-Z0-9][a-zA-Z0-9]{5,}$|^[a-f0-9]{7,}$|__[a-zA-Z0-9]{5,}$/;

const hostname = normalizeDomain(window.location.hostname);
let settings: VeilSettings | null = null;
let observer: MutationObserver | null = null;
let scanScheduled = false;
let debounceTimer: number | null = null;
let reportTimer: number | null = null;
let toastTimer: number | null = null;
let pendingGhostCount = 0;
let pendingModalUnlocks = 0;
let pickerCleanup: (() => void) | null = null;
let toastCleanup: (() => void) | null = null;

// Adaptive CPU backoff guard.
let scanThrottleMs = 150;
let consecutiveSlowScans = 0;
let backoffReported = false;

const safeNodeCache = new WeakSet<Element>();
const originalStyles = new WeakMap<HTMLElement, string | null>();
const modifiedScrollNodes = new Set<HTMLElement>();
const modifiedBlurNodes = new Set<HTMLElement>();
const silencedMedia = new WeakSet<HTMLMediaElement>();
const ghostedRoots = new Set<Document | ShadowRoot>();

const STEALTH_CSS = `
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

function isEngineActive(): boolean {
  if (!settings || isContextInvalidated()) return false;
  if (!settings.globalEnabled || !settings.webStealthEnabled) return false;
  if (isDomainWhitelisted(hostname, settings.whitelistedDomains)) return false;
  if (isDomainSnoozed(hostname, settings.snoozedDomains)) return false;
  return true;
}

function isVeilOwnNode(node: Node | null): boolean {
  if (!(node instanceof Element)) return false;
  return node.id === PICKER_HOST_ID || node.id === TOAST_HOST_ID || node.id === STYLE_ID;
}

function ensureStealthStylesheet(root: Document | ShadowRoot): void {
  if (root.getElementById?.(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  // Off-screen displacement keeps offsetHeight > 0, visibility: visible, and DOM membership intact.
  style.textContent = STEALTH_CSS;
  if (root instanceof Document) {
    (root.head || root.documentElement)?.appendChild(style);
  } else {
    root.appendChild(style);
  }
  ghostedRoots.add(root);
}

function removeAllStealthStylesheets(): void {
  for (const root of ghostedRoots) {
    root.getElementById?.(STYLE_ID)?.remove();
  }
  ghostedRoots.clear();
  document.getElementById(STYLE_ID)?.remove();
}

function getStrippedVisibleTextLength(el: HTMLElement): number {
  const raw = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  if (!raw) return 0;
  return raw.replace(AD_LABEL_RE, '').replace(/\s+/g, ' ').trim().length;
}

function passesAntiBlankPageGuard(el: HTMLElement): boolean {
  if (PROTECTED_TAGS.has(el.tagName)) return false;
  if (isVeilOwnNode(el)) return false;
  if (el.querySelector('main, article, h1, form, header, nav, footer, [role="main"]')) {
    return false;
  }

  const rect = el.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth;
  const vh = window.innerHeight || document.documentElement.clientHeight;
  if (vw > 0 && vh > 0 && rect.width > vw * 0.6 && rect.height > vh * 0.6) {
    return false;
  }

  if (getStrippedVisibleTextLength(el) > 200) {
    return false;
  }

  return true;
}

function hasAdContent(el: HTMLElement): boolean {
  if (el.tagName === 'IFRAME' || el.tagName === 'INS') return true;
  if (el.hasAttribute('data-google-query-id') || el.hasAttribute('data-ad-slot')) return true;
  if (el.querySelector('iframe, ins, img, video, audio, svg, a[href], canvas')) return true;
  return Boolean(el.textContent && el.textContent.trim().length > 0);
}

function isSafeToGhost(el: HTMLElement, isCustomSelector: boolean): boolean {
  if (el.getAttribute(GHOST_ATTR) === 'true') return false;
  if (safeNodeCache.has(el) && !isCustomSelector) return false;
  if (!passesAntiBlankPageGuard(el)) {
    safeNodeCache.add(el);
    return false;
  }

  const rect = el.getBoundingClientRect();
  // Never touch anti-adblock bait decoys (tiny <= 4x4px elements).
  if (rect.width <= 4 || rect.height <= 4) return false;

  if (!isCustomSelector) {
    if (rect.width <= 20 || rect.height <= 20) return false;
    if (!hasAdContent(el)) return false;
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

function saveOriginalStyle(el: HTMLElement): void {
  if (!originalStyles.has(el)) {
    originalStyles.set(el, el.getAttribute('style'));
  }
}

function ghostElement(el: HTMLElement, root: Document | ShadowRoot = document): void {
  ensureStealthStylesheet(root);
  saveOriginalStyle(el);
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

function restoreElementStyle(el: HTMLElement): void {
  el.removeAttribute(GHOST_ATTR);
  el.removeAttribute(COUNTED_ATTR);
  const prev = originalStyles.get(el);
  if (prev === null || prev === undefined) {
    el.removeAttribute('style');
  } else {
    el.setAttribute('style', prev);
  }
}

function tryCollapseParentWrappers(adNode: HTMLElement, root: Document | ShadowRoot): void {
  if (!settings?.collapseWrappers || settings.safeMode) return;
  let parent = adNode.parentElement;
  for (let level = 0; level < 2 && parent; level += 1) {
    if (parent.getAttribute(GHOST_ATTR) === 'true') break;
    if (!passesAntiBlankPageGuard(parent)) break;

    const remainingTextLen = getStrippedVisibleTextLength(parent);
    if (remainingTextLen >= 15) break;

    // Never collapse a flex/grid container that holds unrelated sibling content cards.
    const cs = window.getComputedStyle(parent);
    const isMultiLayout = cs.display.includes('flex') || cs.display.includes('grid');
    const visibleNonAdChildren = Array.from(parent.children).filter((child) => {
      if (!(child instanceof HTMLElement)) return false;
      if (child.getAttribute(GHOST_ATTR) === 'true') return false;
      const r = child.getBoundingClientRect();
      return r.width > 12 && r.height > 12;
    });
    if (isMultiLayout && visibleNonAdChildren.length > 0) break;

    // Do not collapse wrappers holding unrelated interactive controls or visible media.
    const hasUnrelatedMedia = visibleNonAdChildren.some(
      (child) =>
        child.matches('button, input, select, textarea, video, audio, img') ||
        Boolean(child.querySelector('button, input, select, textarea, video, audio, img'))
    );
    if (hasUnrelatedMedia) break;

    ghostElement(parent, root);
    parent = parent.parentElement;
  }
}

function restoreAllOnPage(): void {
  const roots: Array<Document | ShadowRoot> = [document, ...ghostedRoots];
  for (const root of roots) {
    root.querySelectorAll<HTMLElement>(`[${GHOST_ATTR}="true"]`).forEach((el) => {
      restoreElementStyle(el);
    });
  }
  for (const target of modifiedScrollNodes) {
    const prev = originalStyles.get(target);
    if (prev === null || prev === undefined) {
      target.removeAttribute('style');
    } else {
      target.setAttribute('style', prev);
    }
  }
  modifiedScrollNodes.clear();

  for (const target of modifiedBlurNodes) {
    const prev = originalStyles.get(target);
    if (prev === null || prev === undefined) {
      target.removeAttribute('style');
    } else {
      target.setAttribute('style', prev);
    }
  }
  modifiedBlurNodes.clear();

  removeAllStealthStylesheets();
}

function scheduleTelemetryFlush(): void {
  if (reportTimer !== null) return;
  reportTimer = window.setTimeout(() => {
    reportTimer = null;
    if (pendingGhostCount > 0) {
      const count = pendingGhostCount;
      pendingGhostCount = 0;
      void safeSendMessage({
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
      void safeSendMessage({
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
    'div[role="dialog"], .fc-ab-root, .admiral-modal, [class*="admiral" i], .tp-modal, .tp-backdrop, [id*="adblock" i]'
  );
  candidates.forEach((el) => {
    if (el.getAttribute(GHOST_ATTR) === 'true' || isVeilOwnNode(el)) return;
    if (PROTECTED_TAGS.has(el.tagName)) return;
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

    ghostElement(el, document);
    el.setAttribute(COUNTED_ATTR, 'true');
    ghostedWall = true;
    pendingModalUnlocks += 1;
  });

  if (ghostedWall) {
    for (const target of [document.documentElement, document.body]) {
      if (!target) continue;
      const cs = window.getComputedStyle(target);
      if (cs.overflow === 'hidden' || cs.overflowY === 'hidden') {
        saveOriginalStyle(target);
        target.style.setProperty('overflow', 'auto', 'important');
        target.style.setProperty('overflow-y', 'auto', 'important');
        modifiedScrollNodes.add(target);
      }
    }

    document.querySelectorAll<HTMLElement>('body > div, main, article').forEach((el) => {
      if (el.getAttribute(GHOST_ATTR) === 'true') return;
      const cs = window.getComputedStyle(el);
      if (cs.filter && cs.filter.includes('blur(')) {
        saveOriginalStyle(el);
        el.style.setProperty('filter', 'none', 'important');
        modifiedBlurNodes.add(el);
      }
    });
  }
}

function collectScanRoots(root: Document | ShadowRoot, depth = 0, acc: Array<Document | ShadowRoot> = []): Array<Document | ShadowRoot> {
  acc.push(root);
  if (depth >= MAX_SHADOW_DEPTH) return acc;
  try {
    const all = root.querySelectorAll('*');
    for (let i = 0; i < all.length; i += 1) {
      const node = all[i];
      if (node.id === PICKER_HOST_ID || node.id === TOAST_HOST_ID) continue;
      if (node.shadowRoot && node.shadowRoot.mode === 'open') {
        collectScanRoots(node.shadowRoot, depth + 1, acc);
      }
    }
  } catch {
    // Ignore inaccessible trees.
  }
  return acc;
}

function updateCpuBackoff(elapsedMs: number): void {
  if (elapsedMs > 80) {
    consecutiveSlowScans += 1;
    if (scanThrottleMs !== 1200) {
      scanThrottleMs = 1200;
      if (!backoffReported) {
        backoffReported = true;
        void safeSendMessage({
          type: 'REPORT_FAILSAFE_STATUS',
          patch: { webCpuThrottleMs: 1200, webCpuBackoffActive: true },
        });
        void safeSendMessage({
          type: 'REPORT_EVENT',
          domain: hostname,
          engine: 'web',
          action: 'WEB_CPU_BACKOFF',
          detail: `Scan took ${Math.round(elapsedMs)}ms; throttle raised to 1200ms`,
          count: 0,
          timeSavedMs: 0,
        });
      }
    }
    return;
  }

  if (elapsedMs > 40) {
    consecutiveSlowScans += 1;
    if (consecutiveSlowScans >= 2 && scanThrottleMs < 500) {
      scanThrottleMs = 500;
      void safeSendMessage({
        type: 'REPORT_FAILSAFE_STATUS',
        patch: { webCpuThrottleMs: 500, webCpuBackoffActive: true },
      });
    }
    return;
  }

  consecutiveSlowScans = 0;
}

function runScan(): void {
  if (!isEngineActive() || !document.body) return;
  const startedAt = performance.now();

  ensureStealthStylesheet(document);
  const customList = settings?.customSelectors[hostname] ?? [];
  const allJobs: Array<{ selector: string; custom: boolean }> = [
    ...BUILTIN_AD_SELECTORS.map((selector) => ({ selector, custom: false })),
    ...customList.map((selector) => ({ selector, custom: true })),
  ];

  const roots = collectScanRoots(document);

  for (const root of roots) {
    for (const job of allJobs) {
      let nodes: NodeListOf<HTMLElement>;
      try {
        nodes = root.querySelectorAll<HTMLElement>(job.selector);
      } catch {
        continue;
      }

      nodes.forEach((el) => {
        if (!isSafeToGhost(el, job.custom)) return;
        ghostElement(el, root);
        if (el.getAttribute(COUNTED_ATTR) !== 'true') {
          el.setAttribute(COUNTED_ATTR, 'true');
          pendingGhostCount += 1;
        }
        tryCollapseParentWrappers(el, root);
      });
    }
  }

  scanAndUnlockModals();
  if (pendingGhostCount > 0 || pendingModalUnlocks > 0) {
    scheduleTelemetryFlush();
  }

  updateCpuBackoff(performance.now() - startedAt);
}

function scheduleScan(): void {
  if (debounceTimer !== null || isContextInvalidated()) return;
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    if (scanScheduled || isContextInvalidated()) return;
    scanScheduled = true;
    window.requestAnimationFrame(() => {
      scanScheduled = false;
      runScan();
    });
  }, scanThrottleMs);
}

function resetCpuThrottle(): void {
  scanThrottleMs = 150;
  consecutiveSlowScans = 0;
  backoffReported = false;
  void safeSendMessage({
    type: 'REPORT_FAILSAFE_STATUS',
    patch: { webCpuThrottleMs: 150, webCpuBackoffActive: false },
  });
}

function startObserver(): void {
  if (observer || !document.documentElement) return;
  observer = new MutationObserver((mutations) => {
    if (!isEngineActive()) return;
    for (const m of mutations) {
      if (m.type !== 'childList' || m.addedNodes.length === 0) continue;
      if (isVeilOwnNode(m.target)) continue;
      let hasExternalNode = false;
      for (let i = 0; i < m.addedNodes.length; i += 1) {
        if (!isVeilOwnNode(m.addedNodes[i])) {
          hasExternalNode = true;
          break;
        }
      }
      if (hasExternalNode) {
        scheduleScan();
        return;
      }
    }
  });
  // Observe childList only so Veil's own data-veil-ghosted attribute writes never cause loops.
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

function isStableClass(cls: string): boolean {
  if (!cls || cls.length < 2 || cls.length > 44) return false;
  if (/^(hover|active|focus|selected|open|visible|hidden|is-|has-)/i.test(cls)) return false;
  if (CSS_IN_JS_RE.test(cls)) return false;
  if (RANDOM_HASH_RE.test(cls)) return false;
  return true;
}

function generateStableSelector(el: HTMLElement): string {
  if (
    el.id &&
    /^[a-zA-Z][\w-]{1,60}$/.test(el.id) &&
    !CSS_IN_JS_RE.test(el.id) &&
    !RANDOM_HASH_RE.test(el.id)
  ) {
    return `#${cssEscapeValue(el.id)}`;
  }

  for (const attr of ['data-testid', 'data-ad-slot', 'data-ad-unit', 'data-adfox-id']) {
    const val = el.getAttribute(attr);
    if (val && val.length <= 64 && !RANDOM_HASH_RE.test(val)) {
      return `${el.tagName.toLowerCase()}[${attr}="${val.replace(/"/g, '\\"')}"]`;
    }
  }

  const parts: string[] = [];
  let current: HTMLElement | null = el;
  let depth = 0;

  while (current && current.tagName !== 'HTML' && current.tagName !== 'BODY' && depth < 4) {
    const tag = current.tagName.toLowerCase();
    const stableClasses = Array.from(current.classList).filter(isStableClass).slice(0, 2);

    let segment = tag;
    if (stableClasses.length > 0) {
      segment += stableClasses.map((c) => `.${cssEscapeValue(c)}`).join('');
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
      // Keep walking upward.
    }

    if (
      current.parentElement?.id &&
      /^[a-zA-Z][\w-]{1,60}$/.test(current.parentElement.id) &&
      !CSS_IN_JS_RE.test(current.parentElement.id)
    ) {
      parts.unshift(`#${cssEscapeValue(current.parentElement.id)}`);
      break;
    }

    current = current.parentElement;
    depth += 1;
  }

  return parts.join(' > ') || el.tagName.toLowerCase();
}

function showUndoToast(target: HTMLElement, selector: string): void {
  if (toastCleanup) toastCleanup();
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }

  const host = document.createElement('div');
  host.id = TOAST_HOST_ID;
  host.style.cssText = 'all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;';
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    .toast {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 8px 12px;
      border-radius: 6px;
      background: #090A0C;
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
      color: #F2F4F7;
      font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, monospace;
      font-size: 11px;
    }
    .dot {
      width: 6px;
      height: 6px;
      border-radius: 9999px;
      background: #10B981;
    }
    .undo {
      appearance: none;
      border: 1px solid rgba(16, 185, 129, 0.45);
      background: rgba(16, 185, 129, 0.12);
      color: #10B981;
      border-radius: 4px;
      padding: 3px 8px;
      font-family: inherit;
      font-size: 10px;
      cursor: pointer;
    }
    .undo:hover {
      background: rgba(16, 185, 129, 0.22);
    }
  `;
  const toast = document.createElement('div');
  toast.className = 'toast';
  const dot = document.createElement('span');
  dot.className = 'dot';
  const label = document.createElement('span');
  label.textContent = 'Element ghosted';
  const undoBtn = document.createElement('button');
  undoBtn.className = 'undo';
  undoBtn.textContent = 'Undo';

  toast.append(dot, label, undoBtn);
  shadow.append(style, toast);

  const cleanup = () => {
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    host.remove();
    toastCleanup = null;
  };

  undoBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    restoreElementStyle(target);
    void safeSendMessage({
      type: 'REMOVE_CUSTOM_SELECTOR',
      domain: hostname,
      selector,
    });
    cleanup();
  });

  toastCleanup = cleanup;
  toastTimer = window.setTimeout(cleanup, 5000);
}

function startElementPicker(): void {
  if (pickerCleanup) pickerCleanup();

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
      background: rgba(16, 185, 129, 0.09);
      box-sizing: border-box;
      pointer-events: none;
      display: none;
    }
    .pill {
      position: fixed;
      display: none;
      max-width: 390px;
      padding: 6px 9px;
      border-radius: 5px;
      background: #090A0C;
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: #F2F4F7;
      font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, monospace;
      font-size: 10.5px;
      line-height: 1.45;
      pointer-events: none;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.6);
    }
    .row {
      display: flex;
      align-items: center;
      gap: 8px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sel { color: #F2F4F7; overflow: hidden; text-overflow: ellipsis; }
    .dim { color: #10B981; }
    .matches { color: #F59E0B; }
    .hint {
      margin-top: 3px;
      font-size: 9px;
      letter-spacing: 0.06em;
      color: #7E8694;
    }
  `;

  const box = document.createElement('div');
  box.className = 'box';
  const pill = document.createElement('div');
  pill.className = 'pill';
  shadow.append(style, box, pill);

  let baseTarget: HTMLElement | null = null;
  let currentTarget: HTMLElement | null = null;
  let depthOffset = 0;
  let lastX = 120;
  let lastY = 120;

  const prevCursor = document.documentElement.style.cursor;
  document.documentElement.style.cursor = 'crosshair';

  const resolveDepthTarget = (start: HTMLElement, offset: number): HTMLElement => {
    let node: HTMLElement = start;
    if (offset > 0) {
      for (let i = 0; i < offset; i += 1) {
        if (!node.parentElement || node.parentElement === document.body || node.parentElement === document.documentElement) {
          break;
        }
        node = node.parentElement;
      }
    } else if (offset < 0) {
      for (let i = 0; i < Math.abs(offset); i += 1) {
        const child = Array.from(node.children).find((c): c is HTMLElement => c instanceof HTMLElement);
        if (!child) break;
        node = child;
      }
    }
    return node;
  };

  const renderTarget = (target: HTMLElement | null) => {
    if (!target || isVeilOwnNode(target) || PROTECTED_TAGS.has(target.tagName)) {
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

    const sel = generateStableSelector(target);
    let matchCount = 1;
    try {
      matchCount = document.querySelectorAll(sel).length;
    } catch {
      matchCount = 1;
    }

    pill.textContent = '';
    const row1 = document.createElement('div');
    row1.className = 'row';
    const selSpan = document.createElement('span');
    selSpan.className = 'sel';
    selSpan.textContent = sel.length > 44 ? `${sel.slice(0, 44)}...` : sel;
    const dimSpan = document.createElement('span');
    dimSpan.className = 'dim';
    dimSpan.textContent = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
    const matchSpan = document.createElement('span');
    matchSpan.className = 'matches';
    matchSpan.textContent = `MATCHES: ${matchCount}`;
    row1.append(selSpan, dimSpan, matchSpan);

    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = 'SCROLL: DEPTH · CLICK: GHOST · ESC: CANCEL';
    pill.append(row1, hint);

    pill.style.display = 'block';
    const topPos = rect.top > 52 ? rect.top - 48 : Math.min(window.innerHeight - 54, Math.max(8, lastY + 18));
    const leftPos = Math.max(8, Math.min(window.innerWidth - 360, lastX));
    pill.style.top = `${topPos}px`;
    pill.style.left = `${leftPos}px`;
  };

  const onMouseMove = (event: MouseEvent) => {
    lastX = event.clientX;
    lastY = event.clientY;
    const el = document.elementFromPoint(event.clientX, event.clientY);
    if (el instanceof HTMLElement) {
      if (el !== baseTarget) {
        baseTarget = el;
        depthOffset = 0;
      }
      renderTarget(resolveDepthTarget(el, depthOffset));
    }
  };

  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!baseTarget) return;
    depthOffset += event.deltaY < 0 ? 1 : -1;
    depthOffset = Math.max(-4, Math.min(6, depthOffset));
    renderTarget(resolveDepthTarget(baseTarget, depthOffset));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cleanup();
      return;
    }
    if (event.key === 'ArrowUp' && baseTarget) {
      event.preventDefault();
      event.stopPropagation();
      depthOffset = Math.min(6, depthOffset + 1);
      renderTarget(resolveDepthTarget(baseTarget, depthOffset));
    } else if (event.key === 'ArrowDown' && baseTarget) {
      event.preventDefault();
      event.stopPropagation();
      depthOffset = Math.max(-4, depthOffset - 1);
      renderTarget(resolveDepthTarget(baseTarget, depthOffset));
    }
  };

  const onClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const target = currentTarget;
    cleanup();
    if (!target || !passesAntiBlankPageGuard(target)) return;

    const selector = generateStableSelector(target);
    ghostElement(target, document);
    target.setAttribute(COUNTED_ATTR, 'true');
    showUndoToast(target, selector);

    void safeSendMessage({
      type: 'ADD_CUSTOM_SELECTOR',
      domain: hostname,
      selector,
    });
    void safeSendMessage({
      type: 'REPORT_EVENT',
      domain: hostname,
      engine: 'web',
      action: 'CUSTOM_PICKER',
      detail: `Ghosted custom selector ${selector}`,
      count: 1,
      timeSavedMs: 0,
    });
  };

  const cleanup = () => {
    document.removeEventListener('mousemove', onMouseMove, true);
    document.removeEventListener('wheel', onWheel, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    document.documentElement.style.cursor = prevCursor;
    host.remove();
    pickerCleanup = null;
  };

  document.addEventListener('mousemove', onMouseMove, true);
  document.addEventListener('wheel', onWheel, { capture: true, passive: false });
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);
  pickerCleanup = cleanup;
}

function applySettingsState(): void {
  if (isEngineActive()) {
    ensureStealthStylesheet(document);
    startObserver();
    runScan();
  } else {
    stopObserver();
    restoreAllOnPage();
  }
}

async function init(): Promise<void> {
  const onNavReset = () => {
    resetCpuThrottle();
    if (isEngineActive()) scheduleScan();
  };

  window.addEventListener('popstate', onNavReset);
  window.addEventListener('hashchange', onNavReset);

  registerTeardown(() => {
    stopObserver();
    if (reportTimer !== null) {
      window.clearTimeout(reportTimer);
      reportTimer = null;
    }
    if (pickerCleanup) pickerCleanup();
    if (toastCleanup) toastCleanup();
    window.removeEventListener('popstate', onNavReset);
    window.removeEventListener('hashchange', onNavReset);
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
    if (message.type === 'START_ELEMENT_PICKER') {
      startElementPicker();
      sendResponse({ ok: true });
      return true;
    }
    if (message.type === 'RESTORE_PAGE') {
      stopObserver();
      restoreAllOnPage();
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

const win = window as Window & { __VEIL_GENERIC_READY__?: boolean };
if (!win.__VEIL_GENERIC_READY__) {
  win.__VEIL_GENERIC_READY__ = true;
  void init();
}
