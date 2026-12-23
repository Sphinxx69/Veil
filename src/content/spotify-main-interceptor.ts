// Spotify Web Layer 1 (surgical fetch/XHR 200 OK spoofer + anti-retry rate limiter)
// + Layer 2 (passive capture media tracking, warp & anti-chipmunk reset)
// + Automatic Session Circuit Breaker. Runs in MAIN world at document_start.
(() => {
  const win = window as Window & { __VEIL_SPOTIFY_MAIN__?: boolean };
  if (win.__VEIL_SPOTIFY_MAIN__) return;
  win.__VEIL_SPOTIFY_MAIN__ = true;

  let activeBlockAndSkip = false;
  let circuitBreakerTripped = false;
  let consecutiveErrors = 0;
  let adWarpActive = false;
  let savedMediaState: { muted: boolean; playbackRate: number } | null = null;
  let freezeTimer: number | null = null;

  const trackedMedia = new Set<HTMLMediaElement>();
  const boundMedia = new WeakSet<HTMLMediaElement>();
  const MAX_TRACKED_MEDIA = 16;
  const MAX_AD_DURATION_SEC = 65;

  // Anti-retry-loop rate limiter: bypass spoofing for 30s if the same ad URL is hit >4 times in 2s.
  const RATE_LIMIT_WINDOW_MS = 2000;
  const RATE_LIMIT_MAX_HITS = 4;
  const RATE_LIMIT_COOLDOWN_MS = 30_000;
  const MAX_RATE_ENTRIES = 200;
  const spoofRateMap = new Map<string, { count: number; windowStart: number }>();
  const spoofCooldownMap = new Map<string, number>();

  // 8 MPEG-1 Layer III silent frames (8 * 417 = 3336 bytes, ~0.209s, 128 kbps, 44.1 kHz, stereo).
  const SILENT_MP3_BASE64 =
    '//uQBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    '//uQBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    '//uQBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    '//uQBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    '//uQBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    '//uQBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    '//uQBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    '//uQBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const SILENT_MP3_DATA_URI = `data:audio/mpeg;base64,${SILENT_MP3_BASE64}`;

  function base64ToArrayBuffer(base64: string): ArrayBuffer {
    try {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes.buffer;
    } catch {
      return new ArrayBuffer(0);
    }
  }

  const SILENT_MP3_ARRAY_BUFFER = base64ToArrayBuffer(SILENT_MP3_BASE64);

  const SAFE_PASSTHROUGH_RE = /gabo-receiver-service/i;
  const SPCLIENT_AD_ENDPOINT_RE =
    /^https?:\/\/([a-z0-9-]+-)?spclient(\.wg)?\.spotify\.com\/ad-event\//i;
  const DIRECT_AUDIO_AD_RE =
    /^https?:\/\/(adstudio-assets\.scdn\.co\/mp3\/|mp3ad\.scdn\.co\/)/i;
  const STORAGE_RESOLVE_RE =
    /^https?:\/\/([a-z0-9-]+-)?spclient(\.wg)?\.spotify\.com\/storage-resolve\/(?:[^?#]*\/)?files\/audio\/interactive/i;
  const AD_MP3_STRING_RE_1 = /https?:\/\/adstudio-assets\.scdn\.co\/[^\s"'\\]+/gi;
  const AD_MP3_STRING_RE_2 = /https?:\/\/[^\s"'\\]*\/mp3-ad\/[^\s"'\\]+/gi;
  const AD_EVENT_TRACKER_RE = /^https?:\/\/adeventtracker\.spotify\.com(?:\/|$)/i;
  const XHR_JSON_AD_RE =
    /^(?:https?:\/\/([a-z0-9-]+-)?spclient(\.wg)?\.spotify\.com\/ad-event\/|https?:\/\/adeventtracker\.spotify\.com(?:\/|$))/i;
  const XHR_MP3_AD_RE = /^https?:\/\/adstudio-assets\.scdn\.co\/mp3\//i;
  const MAX_STORAGE_RESOLVE_BYTES = 65_536;

  function delay(ms: number): Promise<void> {
    return new Promise((resolve) => {
      window.setTimeout(resolve, ms);
    });
  }

  function pruneMap<K, V>(map: Map<K, V>, maxSize: number): void {
    while (map.size >= maxSize) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  function shouldBypassSpoofForUrl(url: string): boolean {
    if (!url) return true;
    const now = Date.now();
    const cooldownUntil = spoofCooldownMap.get(url);
    if (cooldownUntil !== undefined) {
      if (now < cooldownUntil) return true;
      spoofCooldownMap.delete(url);
    }

    const existing = spoofRateMap.get(url);
    if (!existing || now - existing.windowStart > RATE_LIMIT_WINDOW_MS) {
      pruneMap(spoofRateMap, MAX_RATE_ENTRIES);
      spoofRateMap.set(url, { count: 1, windowStart: now });
      return false;
    }

    existing.count += 1;
    if (existing.count > RATE_LIMIT_MAX_HITS) {
      pruneMap(spoofCooldownMap, MAX_RATE_ENTRIES);
      spoofCooldownMap.set(url, now + RATE_LIMIT_COOLDOWN_MS);
      spoofRateMap.delete(url);
      return true;
    }
    return false;
  }

  function cloneHeadersForJson(headers: Headers): Headers {
    const next = new Headers(headers);
    next.delete('content-length');
    next.delete('content-encoding');
    if (!next.has('content-type')) {
      next.set('content-type', 'application/json');
    }
    return next;
  }

  function postToIsolated(type: string, extra?: Record<string, unknown>): void {
    try {
      window.postMessage(
        { source: 'VEIL_MAIN', type, ...extra },
        window.location.origin
      );
    } catch {
      // Never let bridge errors impact audio playback.
    }
  }

  function tripBreaker(reason: string): void {
    if (circuitBreakerTripped) return;
    circuitBreakerTripped = true;
    activeBlockAndSkip = false;
    if (freezeTimer !== null) {
      window.clearTimeout(freezeTimer);
      freezeTimer = null;
    }
    restoreAllMedia();
    postToIsolated('SPOTIFY_CIRCUIT_BREAKER', { reason });
  }

  function recordLayer1Error(err: unknown): void {
    consecutiveErrors += 1;
    if (consecutiveErrors >= 3) {
      const msg = err instanceof Error ? err.message : 'Repeated intercept exceptions';
      tripBreaker(msg);
    }
  }

  function restoreAllMedia(): void {
    adWarpActive = false;
    for (const media of trackedMedia) {
      try {
        media.playbackRate = 1.0;
        if (savedMediaState) {
          media.muted = savedMediaState.muted;
        }
      } catch {
        // Ignore detached media errors.
      }
    }
    savedMediaState = null;
  }

  function applyMediaWarp(): boolean {
    let warped = false;
    for (const media of trackedMedia) {
      // Never warp/skip paused media or normal tracks longer than an ad break.
      if (
        media.paused ||
        !Number.isFinite(media.duration) ||
        media.duration <= 1 ||
        media.duration > MAX_AD_DURATION_SEC
      ) {
        continue;
      }
      warped = true;
      if (!savedMediaState) {
        savedMediaState = {
          muted: media.muted,
          playbackRate: media.playbackRate > 0 && media.playbackRate <= 2 ? media.playbackRate : 1.0,
        };
      }
      try {
        media.muted = true;
      } catch {
        // Ignore lock errors.
      }
      for (const rate of [16, 8, 4]) {
        try {
          media.playbackRate = rate;
          break;
        } catch {
          // Step down safely.
        }
      }
      if (media.currentTime < media.duration - 0.25) {
        try {
          media.currentTime = media.duration - 0.1;
        } catch {
          // Ignore unseekable stream.
        }
      }
    }
    return warped;
  }

  function registerMediaElement(el: HTMLMediaElement): void {
    if (trackedMedia.size > MAX_TRACKED_MEDIA) {
      for (const media of trackedMedia) {
        if (!media.isConnected) {
          trackedMedia.delete(media);
        }
      }
    }
    trackedMedia.add(el);
    if (boundMedia.has(el)) return;
    boundMedia.add(el);

    // Anti-chipmunk guard: immediately restore normal tracks when transitioning out of an ad.
    const guardSpeed = () => {
      if (adWarpActive && Number.isFinite(el.duration) && el.duration > MAX_AD_DURATION_SEC) {
        restoreAllMedia();
        return;
      }
      if (!adWarpActive && el.playbackRate > 2) {
        try {
          el.playbackRate = 1.0;
        } catch {
          // Ignore lock error.
        }
      }
    };
    el.addEventListener('loadedmetadata', guardSpeed);
    el.addEventListener('emptied', guardSpeed);
    el.addEventListener('durationchange', guardSpeed);
  }

  function scheduleFreezeWatchdog(): void {
    if (freezeTimer !== null || !activeBlockAndSkip || circuitBreakerTripped) return;
    freezeTimer = window.setTimeout(() => {
      freezeTimer = null;
      if (!activeBlockAndSkip || circuitBreakerTripped) return;
      for (const media of trackedMedia) {
        if (media.paused && media.currentTime === 0 && media.readyState >= 1) {
          tripBreaker('Post-intercept playback freeze detected at 0:00');
          return;
        }
      }
    }, 4000);
  }

  // Passive capture listener: zero React/DOM creation overhead and zero recursion risk.
  document.addEventListener(
    'play',
    (e: Event) => {
      if (e.target instanceof HTMLMediaElement) {
        registerMediaElement(e.target);
        if (freezeTimer !== null && !e.target.paused) {
          window.clearTimeout(freezeTimer);
          freezeTimer = null;
        }
      }
    },
    { capture: true, passive: true }
  );

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data as {
      source?: string;
      type?: string;
      enabled?: boolean;
      active?: boolean;
    } | null;
    if (!data || data.source !== 'VEIL_ISOLATED') return;

    if (data.type === 'VEIL_SPOTIFY_CONFIG') {
      activeBlockAndSkip = Boolean(data.enabled) && !circuitBreakerTripped;
      if (!activeBlockAndSkip && adWarpActive) {
        restoreAllMedia();
      }
      return;
    }

    if (data.type === 'VEIL_SPOTIFY_RESET_BREAKER') {
      circuitBreakerTripped = false;
      consecutiveErrors = 0;
      spoofRateMap.clear();
      spoofCooldownMap.clear();
      activeBlockAndSkip = Boolean(data.enabled);
      return;
    }

    if (data.type === 'VEIL_SPOTIFY_AD_ACTIVE') {
      if (data.active && activeBlockAndSkip && !circuitBreakerTripped) {
        if (applyMediaWarp()) {
          adWarpActive = true;
          postToIsolated('SPOTIFY_WARP_APPLIED');
        }
      } else {
        restoreAllMedia();
      }
    }
  });

  postToIsolated('VEIL_MAIN_READY');

  // Layer 1: strictly surgical fetch interceptor for verified ad-only endpoints.
  const nativeFetch = window.fetch.bind(window);
  window.fetch = function veilFetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    if (!activeBlockAndSkip || circuitBreakerTripped) {
      return nativeFetch(input, init);
    }

    let rawUrl = '';
    try {
      rawUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;

      if (SAFE_PASSTHROUGH_RE.test(rawUrl)) {
        return nativeFetch(input, init);
      }

      if (DIRECT_AUDIO_AD_RE.test(rawUrl)) {
        if (shouldBypassSpoofForUrl(rawUrl)) {
          return nativeFetch(input, init);
        }
        consecutiveErrors = 0;
        postToIsolated('SPOTIFY_AD_BLOCKED', {
          url: rawUrl,
          detail: 'Replaced audio ad fetch with inline silent MP3',
        });
        return delay(10).then(
          () =>
            new Response(SILENT_MP3_ARRAY_BUFFER.slice(0), {
              status: 200,
              statusText: 'OK',
              headers: new Headers({ 'Content-Type': 'audio/mpeg' }),
            })
        );
      }

      if (SPCLIENT_AD_ENDPOINT_RE.test(rawUrl)) {
        if (shouldBypassSpoofForUrl(rawUrl)) {
          return nativeFetch(input, init);
        }
        consecutiveErrors = 0;
        postToIsolated('SPOTIFY_AD_BLOCKED', {
          url: rawUrl,
          detail: 'Spoofed ad endpoint with 200 OK',
        });
        scheduleFreezeWatchdog();
        return delay(10).then(
          () =>
            new Response('{}', {
              status: 200,
              statusText: 'OK',
              headers: new Headers({ 'Content-Type': 'application/json' }),
            })
        );
      }
    } catch (err) {
      recordLayer1Error(err);
      return nativeFetch(input, init);
    }

    if (!STORAGE_RESOLVE_RE.test(rawUrl)) {
      return nativeFetch(input, init);
    }

    return nativeFetch(input, init).then(async (res) => {
      try {
        if (!res || !res.ok) return res;
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('application/json')) return res;

        const clHeader = res.headers.get('content-length');
        if (clHeader !== null && clHeader.trim() !== '') {
          const contentLength = Number.parseInt(clHeader, 10);
          if (!Number.isFinite(contentLength) || contentLength >= MAX_STORAGE_RESOLVE_BYTES) {
            return res;
          }
        }

        const text = await res.clone().text();
        if (text.length >= MAX_STORAGE_RESOLVE_BYTES) return res;
        if (!text.includes('adstudio-assets.scdn.co') && !text.includes('/mp3-ad/')) {
          return res;
        }

        const replaced = text
          .replace(AD_MP3_STRING_RE_1, SILENT_MP3_DATA_URI)
          .replace(AD_MP3_STRING_RE_2, SILENT_MP3_DATA_URI);

        if (replaced === text) return res;

        consecutiveErrors = 0;
        postToIsolated('SPOTIFY_AD_BLOCKED', {
          url: rawUrl,
          detail: 'Swapped storage-resolve ad URL with silent MP3',
        });
        return new Response(replaced, {
          status: res.status,
          statusText: res.statusText,
          headers: cloneHeadersForJson(res.headers),
        });
      } catch {
        return res;
      }
    });
  };

  // Layer 1: surgical XMLHttpRequest spoofer (always async via 25ms timer, guarded against double-call).
  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  const xhrMeta = new WeakMap<XMLHttpRequest, string>();
  const spoofedXhrs = new WeakSet<XMLHttpRequest>();

  XMLHttpRequest.prototype.open = function veilOpen(
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null
  ): void {
    try {
      xhrMeta.set(this, typeof url === 'string' ? url : url.href);
    } catch {
      // Ignore metadata error.
    }
    return nativeOpen.call(this, method, url, async ?? true, username ?? null, password ?? null);
  };

  XMLHttpRequest.prototype.send = function veilSend(
    body?: Document | XMLHttpRequestBodyInit | null
  ): void {
    if (activeBlockAndSkip && !circuitBreakerTripped) {
      try {
        const targetUrl = xhrMeta.get(this) || '';
        const isMp3Ad = XHR_MP3_AD_RE.test(targetUrl);
        const isJsonAd = !isMp3Ad && XHR_JSON_AD_RE.test(targetUrl);

        if ((isMp3Ad || isJsonAd) && !spoofedXhrs.has(this) && !shouldBypassSpoofForUrl(targetUrl)) {
          spoofedXhrs.add(this);
          consecutiveErrors = 0;
          postToIsolated('SPOTIFY_AD_BLOCKED', {
            url: targetUrl,
            detail: isMp3Ad
              ? 'Replaced XHR audio ad with inline silent MP3'
              : 'Spoofed XHR ad endpoint with 200 OK',
          });
          if (isJsonAd) {
            scheduleFreezeWatchdog();
          }

          const xhr = this;
          let fired = false;
          let aborted = false;
          xhr.addEventListener(
            'abort',
            () => {
              aborted = true;
            },
            { once: true }
          );

          window.setTimeout(() => {
            if (fired || aborted) return;
            fired = true;
            try {
              const responseType = xhr.responseType || '';
              let responseValue: unknown = '{}';
              let responseTextValue = '{}';
              if (isMp3Ad) {
                const mp3Buf = SILENT_MP3_ARRAY_BUFFER.slice(0);
                responseValue =
                  responseType === 'blob'
                    ? new Blob([mp3Buf], { type: 'audio/mpeg' })
                    : mp3Buf;
                responseTextValue = '';
              } else if (responseType === 'json') {
                responseValue = {};
                responseTextValue = '{}';
              }

              Object.defineProperty(xhr, 'readyState', { configurable: true, get: () => 4 });
              Object.defineProperty(xhr, 'status', { configurable: true, get: () => 200 });
              Object.defineProperty(xhr, 'statusText', { configurable: true, get: () => 'OK' });
              if (responseType === '' || responseType === 'text') {
                Object.defineProperty(xhr, 'responseText', {
                  configurable: true,
                  get: () => responseTextValue,
                });
              }
              Object.defineProperty(xhr, 'response', {
                configurable: true,
                get: () => responseValue,
              });
              xhr.dispatchEvent(new Event('readystatechange'));
              xhr.dispatchEvent(new ProgressEvent('load'));
              xhr.dispatchEvent(new ProgressEvent('loadend'));
            } catch (err) {
              recordLayer1Error(err);
            }
          }, 25);
          return;
        }
      } catch (err) {
        recordLayer1Error(err);
      }
    }
    return nativeSend.call(this, body ?? null);
  };

  // Layer 1: surgical sendBeacon interceptor for ad impressions/trackers.
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    const nativeSendBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function veilSendBeacon(
      url: string | URL,
      data?: BodyInit | null
    ): boolean {
      if (activeBlockAndSkip && !circuitBreakerTripped) {
        try {
          const targetUrl = typeof url === 'string' ? url : url.href;
          if (SPCLIENT_AD_ENDPOINT_RE.test(targetUrl) || AD_EVENT_TRACKER_RE.test(targetUrl)) {
            consecutiveErrors = 0;
            postToIsolated('SPOTIFY_AD_BLOCKED', { url: targetUrl });
            return true;
          }
        } catch (err) {
          recordLayer1Error(err);
        }
      }
      return nativeSendBeacon(url, data ?? null);
    };
  }
})();
