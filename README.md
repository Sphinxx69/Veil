# Veil

Post-load stealth ad neutralizer and fail-safe playback guard for Microsoft Edge and Google Chrome (Manifest V3).

Instead of aggressively breaking pages with naive network blocking, Veil lets standard web ads load normally and neutralizes them **after load** using safe off-screen displacement. Confirmed ad containers keep `offsetHeight > 0`, `visibility: visible`, `opacity > 0`, and full DOM membership so anti-adblock checks pass silently without breaking modern React or Polymer web apps.

---

## Quick Install (Microsoft Edge and Chrome)

No coding or build tools are required.

1. Download `veil-v2.2.0.zip` from the [Latest Release](https://github.com/Sphinxx69/Veil/releases/latest) and extract it to a permanent folder.
2. Open `edge://extensions` in Microsoft Edge (or `chrome://extensions` in Google Chrome).
3. Toggle **Developer mode** ON.
4. Click **Load unpacked** and select the extracted folder (the one containing `manifest.json`).
5. Pin **Veil** to your browser toolbar and test it on standard websites, YouTube, and `open.spotify.com`.

> Note: Keep the extracted folder on your computer while the extension is installed. Deleting or moving it will disable the unpacked extension until you reload it from the new path.

---

## What Is New in v2.2.0

- **Spotify Zero-Freeze Hotfix:** Removed blocking `document.createElement` / `window.Audio` / `HTMLMediaElement.prototype.play` hooks and playback JSON cloning, stopped blocking normal Akamai audio CDNs, tightened DOM observer scanning with a bounded `TreeWalker`, added a `2000ms` anti-retry rate limiter with `30s` cooldown, switched XHR spoofing to async `25ms` guarded dispatch, and routed direct ad-audio URLs to silent MP3 DNR redirects (`noop-0.5s.mp3`).

## What Is New in v2.0.0

- **Safe Mode & Diagnostics:** One-click Safe Mode disables fetch spoofing, DNR rules, parent wrapper collapsing, and YouTube seeking for maximum compatibility. A dedicated **Diagnostics** tab exposes live service worker health, DNR ruleset state, YouTube seek degradation, Spotify circuit breaker status with manual reset, Web CPU throttle state, storage integrity, and copy-paste verification snippets.
- **5-Minute Snooze & Live Restore:** Pause any site temporarily via `chrome.alarms` with a live countdown (`RESUMES IN MM:SS`), and revert ghosted elements on the active page immediately via **Restore Page** without reloading.
- **MV3 Hibernation Safety:** All ephemeral runtime state (`mutedByVeilTabs`, per-tab counters, fail-safe status) lives in `chrome.storage.session` with serialized write queues, orphaned tab mute recovery on startup/navigation, and silent teardown on extension reload.
- **Expanded Stealth & Picker v2:** Global + RuNet/CIS + outstream video selectors, mandatory Anti-Blank-Page Guard, Smart Parent Wrapper Collapse, open Shadow DOM traversal, adaptive CPU backoff (`150ms -> 500ms -> 1200ms`), Element Ghost Picker with `Scroll` / arrow depth navigation, hash-resistant selector generation, live match count HUD, and a 5-second Undo toast.
- **YouTube Engine v2:** Trusted baseline state capture (immune to back-to-back ad flicker), livestream/premiere seek guard, `16 -> 8 -> 4` speed cascade, `1500ms` seek stall watchdog with automatic session downgrade, hard `25s` watchdog, Shorts ad auto-skip, and one-shot enforcement dialog bypass.
- **Spotify Web 3-Layer Active Blocker:** Dynamic DNR ruleset (`spotify_ad_rules`) + `MAIN`-world `200 OK {}` fetch/XHR spoofer + `16x` fallback warp with anti-chipmunk reset + automatic session Circuit Breaker + multi-locale Layer 3 tab mute.

---

## How It Works

### 1. Web Stealth Ghoster v2 (`generic-stealth.ts`)
- Runs on standard websites (skips YouTube, Spotify Web, whitelisted sites, and snoozed domains).
- Covers global ad networks (`ins.adsbygoogle`, DoubleClick/Google Syndication, GPT, Taboola, Outbrain, Criteo, MGID, Amazon Ads), RuNet/CIS slots (Yandex RTB, AdFox, VK retargeting, SMI2), and outstream video wrappers (Primis, Connatix, AnyClip, Teads). Never uses broad `[class*="ad-"]` or `[id*="ad"]` substrings.
- Displaces confirmed ad units off-screen using:
  `position: fixed; left: -99999px; top: -99999px; opacity: 0.01; pointer-events: none; z-index: -2147483648; visibility: visible;`
- **Anti-Blank-Page Guard:** Aborts before touching elements covering `> 60%` of both viewport width and height, elements containing `<main>`, `<article>`, `<h1>`, `<form>`, `<header>`, `<nav>`, `<footer>`, or `> 200` visible characters after stripping ad labels.
- **Bait Immunity:** Ignores tiny anti-adblock decoys (`<= 4x4px`) and empty bait boxes.
- **Reversible Ghosting:** Original inline styles are preserved in a `WeakMap` so **Restore Page**, pausing, or 5m Snooze reverts the page cleanly without reload.
- **Scroll Trap Unlock (optional):** Ghosts confirmed anti-adblock modals/backdrops, restores `overflow: auto` on `html`/`body`, and clears forced blur filters.

### 2. YouTube Engine v2 (`youtube-warp.ts`)
- Maintains a `trustedUserState` baseline updated only after `1500ms` of non-ad playback so flickering back-to-back ads never trap you at `16x` speed or muted audio.
- Never seeks on livestreams or uninitialized videos; automatically downgrades to speed-only warp if seeking stalls twice in a session.
- Auto-clicks modern skip/close buttons, auto-skips promoted Shorts reels (configurable), bypasses enforcement dialogs without fighting manual pauses, and ghosts static feed/masthead/merch/pause-screen ad slots off-screen.

### 3. Spotify Web Engine v2 (`spotify-guard.ts` + `spotify-main-interceptor.ts`)
- **DNR Rules (`public/rules/spotify-rules.json`):** Blocks only strict ad trackers and ad-CDN paths requested from `open.spotify.com` (never blocks `spclient.wg.spotify.com` broadly). Dynamically disabled in Safe Mode, Stealth Mute Only mode, snooze/pause, or when the Circuit Breaker trips.
- **Layer 1 (`MAIN`-world Fetch/XHR Spoofer):** Returns synthetic `200 OK {}` responses on strict ad endpoints so Spotify treats slots as empty inventory without stalling.
- **Layer 2 (Fallback Media Warp + Anti-Chipmunk Reset):** Warps slipped audio ads at `16x` and guarantees `playbackRate = 1.0` when new tracks load.
- **Automatic Session Circuit Breaker:** On 3 consecutive errors or a post-intercept `0:00` playback freeze (`> 4000ms`), disables Layer 1 + DNR ruleset immediately and falls back to Layer 3 multi-locale tab mute.

---

## Popup and Dashboard

- **Toolbar Popup (`380x560px`):** Per-site arm/pause switch, 5-minute Snooze with live countdown, `Restore Page` action, live counters (`THIS PAGE`, `TIME SAVED`, `TOTAL`), individual engine switches with live Spotify mode badge (`BLOCK + WARP` / `STEALTH MUTE` / `FALLBACK MUTE`), custom rule quick-reset strip, Element Ghost Picker button, and last-event ticker.
- **Options Dashboard:** Sticky sidebar navigation with **Overview** (7-day SVG activity chart + engine share), **Live Activity Log** (filterable, capped at 200 entries), **Site Rules & Whitelist**, **Engine Settings** (Safe Mode, Spotify Mode selector, toggles, strict JSON backup import/export, two-step telemetry reset), and **Diagnostics** (health matrix + DevTools verification snippets).

---

## Privacy and Permissions

Veil runs 100% locally in your browser with zero external servers, zero analytics, and zero telemetry uploads.

| Permission | Purpose |
| --- | --- |
| `storage` | Saves settings, rules, session fail-safe state, and local telemetry. |
| `tabs` | Reads active tab hostname and toggles tab-level mute for Spotify ads. |
| `activeTab` | Supports popup actions and on-demand Element Ghost Picker launch. |
| `scripting` | Injects the Element Ghost Picker on tabs opened before installation. |
| `declarativeNetRequest` | Manages the dynamic `spotify_ad_rules` static tracker ruleset. |
| `alarms` | Schedules automatic re-arming when a 5-minute site snooze expires. |
| `<all_urls>` | Allows post-load content scripts to run across websites you visit. |

---

## Build From Source

Requires Node.js 18+.

```bash
npm install
npm run build
```

`npm run build` generates the PNG icon set (`16`, `32`, `48`, `128`), runs `tsc --noEmit`, builds `popup.html` and `options.html` with Vite, and bundles the background service worker and all content scripts into self-contained IIFE files under `dist/`.

To load your local build, open `edge://extensions` (or `chrome://extensions`), enable **Developer mode**, click **Load unpacked**, and select the `dist/` folder.

---

## License

MIT License. See [LICENSE](LICENSE).
