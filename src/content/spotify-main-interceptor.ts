// Spotify Web Layer 1 (fetch/XHR 200 OK spoofer) + Layer 2 (media warp & anti-chipmunk reset)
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

  const STRICT_AD_ENDPOINTS = [
    /^https?:\/\/spclient\.wg\.spotify\.com\/ads\//i,
    /^https?:\/\/spclient\.wg\.spotify\.com\/ad-logic\//i,
    /^https?:\/\/spclient\.wg\.spotify\.com\/gabo-receiver-service\//i,
    /^https?:\/\/adeventtracker\.spotify\.com(?:\/|$)/i,
  ];

  function isStrictAdEndpoint(url: string): boolean {
    if (!url) return false;
    return STRICT_AD_ENDPOINTS.some((re) => re.test(url));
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

  function applyMediaWarp(): void {
    for (const media of trackedMedia) {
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
      if (Number.isFinite(media.duration) && media.duration > 1 && media.currentTime < media.duration - 0.25) {
        try {
          media.currentTime = media.duration - 0.1;
        } catch {
          // Ignore unseekable stream.
        }
      }
    }
  }

  function registerMediaElement(el: HTMLMediaElement): void {
    trackedMedia.add(el);
    if (boundMedia.has(el)) return;
    boundMedia.add(el);

    // Anti-chipmunk guard: force 1.0x whenever a new non-ad track initializes above 2x.
    const guardSpeed = () => {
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

  // Hook media creation and playback so Spotify Web's internal audio element is tracked reliably.
  const nativeCreateElement = document.createElement.bind(document);
  document.createElement = function veilCreateElement(
    tagName: string,
    options?: ElementCreationOptions
  ): HTMLElement {
    const el = nativeCreateElement(tagName, options);
    try {
      const lower = typeof tagName === 'string' ? tagName.toLowerCase() : '';
      if ((lower === 'audio' || lower === 'video') && el instanceof HTMLMediaElement) {
        registerMediaElement(el);
      }
    } catch {
      // Never break DOM creation.
    }
    return el;
  };

  const nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function veilPlay(this: HTMLMediaElement): Promise<void> {
    try {
      registerMediaElement(this);
      if (freezeTimer !== null && !this.paused) {
        window.clearTimeout(freezeTimer);
        freezeTimer = null;
      }
    } catch {
      // Ignore tracking errors.
    }
    return nativePlay.call(this);
  };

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
      activeBlockAndSkip = Boolean(data.enabled);
      return;
    }

    if (data.type === 'VEIL_SPOTIFY_AD_ACTIVE') {
      if (data.active && activeBlockAndSkip && !circuitBreakerTripped) {
        adWarpActive = true;
        applyMediaWarp();
        postToIsolated('SPOTIFY_WARP_APPLIED');
      } else {
        restoreAllMedia();
      }
    }
  });

  postToIsolated('VEIL_MAIN_READY');

  // Layer 1: fetch spoofer returning synthetic 200 OK JSON so Spotify skips empty inventory.
  const nativeFetch = window.fetch.bind(window);
  window.fetch = function veilFetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    if (!activeBlockAndSkip || circuitBreakerTripped) {
      return nativeFetch(input, init);
    }
    try {
      const rawUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;

      if (isStrictAdEndpoint(rawUrl)) {
        consecutiveErrors = 0;
        postToIsolated('SPOTIFY_AD_BLOCKED', { url: rawUrl });
        scheduleFreezeWatchdog();
        return Promise.resolve(
          new Response(JSON.stringify({}), {
            status: 200,
            statusText: 'OK',
            headers: new Headers({ 'Content-Type': 'application/json' }),
          })
        );
      }
    } catch (err) {
      recordLayer1Error(err);
    }
    return nativeFetch(input, init);
  };

  // Layer 1: XMLHttpRequest spoofer with matching 200 OK {} response.
  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  const xhrMeta = new WeakMap<XMLHttpRequest, string>();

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
        if (isStrictAdEndpoint(targetUrl)) {
          consecutiveErrors = 0;
          postToIsolated('SPOTIFY_AD_BLOCKED', { url: targetUrl });
          scheduleFreezeWatchdog();
          const xhr = this;
          window.setTimeout(() => {
            try {
              Object.defineProperty(xhr, 'readyState', { configurable: true, get: () => 4 });
              Object.defineProperty(xhr, 'status', { configurable: true, get: () => 200 });
              Object.defineProperty(xhr, 'statusText', { configurable: true, get: () => 'OK' });
              Object.defineProperty(xhr, 'responseText', { configurable: true, get: () => '{}' });
              Object.defineProperty(xhr, 'response', { configurable: true, get: () => '{}' });
              xhr.dispatchEvent(new Event('readystatechange'));
              xhr.dispatchEvent(new ProgressEvent('load'));
              xhr.dispatchEvent(new ProgressEvent('loadend'));
            } catch (err) {
              recordLayer1Error(err);
            }
          }, 0);
          return;
        }
      } catch (err) {
        recordLayer1Error(err);
      }
    }
    return nativeSend.call(this, body ?? null);
  };
})();
