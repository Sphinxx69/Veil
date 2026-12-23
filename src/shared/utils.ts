import type { EngineId } from './types';

export interface ParsedTabInfo {
  hostname: string;
  engine: EngineId | 'system';
  restricted: boolean;
}

const RESTRICTED_PROTOCOLS = new Set([
  'chrome:',
  'edge:',
  'about:',
  'chrome-extension:',
  'extension:',
  'devtools:',
  'view-source:',
  'file:',
  'data:',
  'blob:',
]);

const RESTRICTED_HOSTS = new Set([
  'chromewebstore.google.com',
  'chrome.google.com',
  'microsoftedge.microsoft.com',
]);

export function normalizeDomain(input: string): string {
  let clean = input.trim().toLowerCase();
  if (!clean) return '';
  if (clean.includes('://')) {
    try {
      clean = new URL(clean).hostname.toLowerCase();
    } catch {
      return '';
    }
  } else {
    clean = clean.split('/')[0].split('?')[0].split('#')[0].split(':')[0];
  }
  return clean.replace(/^www\./, '');
}

export function isDomainWhitelisted(hostname: string, whitelist: string[]): boolean {
  const normalized = normalizeDomain(hostname);
  if (!normalized) return false;
  return whitelist.some((entry) => {
    const rule = normalizeDomain(entry);
    if (!rule) return false;
    return normalized === rule || normalized.endsWith(`.${rule}`);
  });
}

export function isDomainSnoozed(
  hostname: string,
  snoozedDomains: Record<string, number>,
  now = Date.now()
): number | null {
  const normalized = normalizeDomain(hostname);
  if (!normalized || !snoozedDomains) return null;
  let maxUntil = 0;
  for (const [domain, until] of Object.entries(snoozedDomains)) {
    if (typeof until !== 'number' || until <= now) continue;
    const rule = normalizeDomain(domain);
    if (!rule) continue;
    if (normalized === rule || normalized.endsWith(`.${rule}`)) {
      if (until > maxUntil) maxUntil = until;
    }
  }
  return maxUntil > now ? maxUntil : null;
}

export function parseTabUrl(url?: string): ParsedTabInfo {
  if (!url) {
    return { hostname: 'system', engine: 'system', restricted: true };
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { hostname: 'system', engine: 'system', restricted: true };
  }

  if (RESTRICTED_PROTOCOLS.has(parsed.protocol)) {
    return {
      hostname: parsed.protocol.replace(':', ''),
      engine: 'system',
      restricted: true,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { hostname: 'system', engine: 'system', restricted: true };
  }

  const rawHost = parsed.hostname.toLowerCase();
  const hostname = normalizeDomain(rawHost);

  if (
    RESTRICTED_HOSTS.has(rawHost) &&
    (parsed.pathname.startsWith('/addons') ||
      parsed.pathname.startsWith('/webstore') ||
      parsed.pathname.startsWith('/detail'))
  ) {
    return { hostname, engine: 'system', restricted: true };
  }

  if (rawHost === 'microsoftedge.microsoft.com' && parsed.pathname.includes('/addons')) {
    return { hostname, engine: 'system', restricted: true };
  }

  if (hostname === 'youtube.com' || hostname.endsWith('.youtube.com')) {
    return { hostname, engine: 'youtube', restricted: false };
  }

  if (hostname === 'open.spotify.com') {
    return { hostname, engine: 'spotify', restricted: false };
  }

  return { hostname, engine: 'web', restricted: false };
}

export function formatTimeSaved(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return `${totalMinutes}m ${seconds}s`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m`;
}

export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const mm = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const ss = String(totalSeconds % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatCompactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString('en-US');
}

export function formatTimestamp(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function getLocalDateKey(date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function getLast7DayKeys(): string[] {
  const keys: string[] = [];
  const now = new Date();
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    keys.push(getLocalDateKey(d));
  }
  return keys;
}

export function formatShortDay(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase();
}

export function getEngineLabel(engine: EngineId | 'system'): string {
  switch (engine) {
    case 'youtube':
      return 'YOUTUBE WARP';
    case 'spotify':
      return 'SPOTIFY GUARD';
    case 'web':
      return 'POST-LOAD GHOST';
    case 'system':
      return 'SYSTEM PAGE · PROTECTED BY BROWSER';
  }
}

export function isValidCssSelector(selector: string): boolean {
  const trimmed = selector.trim();
  if (!trimmed || trimmed.length > 320) return false;
  if (typeof document === 'undefined' || !document.createDocumentFragment) {
    // Service worker context has no DOM parser; perform basic safety check only.
    return !/[{}]/.test(trimmed);
  }
  try {
    document.createDocumentFragment().querySelector(trimmed);
    return true;
  } catch {
    return false;
  }
}
