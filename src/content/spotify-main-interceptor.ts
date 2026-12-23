// Optional Layer 3 MAIN-world payload neutralizer for Spotify Web.
// Strictly fail-safe and disabled by default; falls back to native network calls on any error.
(() => {
  const win = window as Window & { __VEIL_SPOTIFY_MAIN__?: boolean };
  if (win.__VEIL_SPOTIFY_MAIN__) return;
  win.__VEIL_SPOTIFY_MAIN__ = true;

  let deepSkipEnabled = false;

  const AD_SLOT_PATTERNS = [
    /spclient\.wg\.spotify\.com\/ads\//i,
    /spclient\.wg\.spotify\.com\/ad-logic\//i,
    /spclient\.wg\.spotify\.com\/gabo-receiver-service\/v3\/events/i,
    /audio-ak-spotify-com.*\/ad/i,
    /\/api\/v1\/ad-slots/i,
  ];

  function isAdEndpoint(url: string): boolean {
    if (!url) return false;
    return AD_SLOT_PATTERNS.some((pattern) => pattern.test(url));
  }

  function reportDeepSkip(detail: string): void {
    try {
      window.postMessage(
        {
          source: 'VEIL_MAIN',
          type: 'VEIL_DEEP_SKIP_HIT',
          detail,
        },
        window.location.origin
      );
    } catch {
      // Never allow messaging errors to interfere with playback.
    }
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data as { source?: string; type?: string; enabled?: boolean } | null;
    if (!data || data.source !== 'VEIL_ISOLATED' || data.type !== 'VEIL_DEEP_SKIP_CONFIG') return;
    deepSkipEnabled = Boolean(data.enabled);
  });

  // Notify isolated world so initial config syncs as early as possible.
  try {
    window.postMessage({ source: 'VEIL_MAIN', type: 'VEIL_MAIN_READY' }, window.location.origin);
  } catch {
    // Ignore bootstrap postMessage failures.
  }

  const nativeFetch = window.fetch.bind(window);
  window.fetch = async function veilFetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    if (!deepSkipEnabled) {
      return nativeFetch(input, init);
    }

    try {
      const rawUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;

      if (isAdEndpoint(rawUrl)) {
        const res = await nativeFetch(input, init);
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          reportDeepSkip('Neutralized Spotify ad JSON response');
          return new Response(JSON.stringify({ ads: [], slots: [], items: [] }), {
            status: 200,
            statusText: 'OK',
            headers: new Headers({ 'content-type': 'application/json' }),
          });
        }
        return res;
      }
    } catch {
      // Strict fail-safe: fall through to native fetch so audio playback never stalls.
    }

    return nativeFetch(input, init);
  };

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
    if (deepSkipEnabled) {
      try {
        const targetUrl = xhrMeta.get(this) || '';
        if (isAdEndpoint(targetUrl)) {
          this.addEventListener(
            'readystatechange',
            () => {
              if (this.readyState !== 4) return;
              try {
                Object.defineProperty(this, 'responseText', {
                  configurable: true,
                  get: () => '{"ads":[],"slots":[],"items":[]}',
                });
                Object.defineProperty(this, 'response', {
                  configurable: true,
                  get: () => '{"ads":[],"slots":[],"items":[]}',
                });
                reportDeepSkip('Neutralized Spotify ad XHR response');
              } catch {
                // Read-only descriptor on some builds; rely on Layer 1 tab mute.
              }
            },
            { once: true }
          );
        }
      } catch {
        // Strict fail-safe fallback.
      }
    }
    return nativeSend.call(this, body ?? null);
  };
})();
