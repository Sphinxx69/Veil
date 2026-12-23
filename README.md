# Veil

Post-load stealth ad neutralizer for Microsoft Edge and Google Chrome (Manifest V3).

Instead of blocking ad network requests (which immediately triggers `onerror` handlers and anti-adblock walls), Veil lets ad assets load normally and neutralizes them **after load** using safe off-screen displacement. Confirmed ad containers keep `offsetHeight > 0`, `visibility: visible`, `opacity > 0`, and full DOM membership so anti-adblock checks pass silently without breaking modern React or Polymer web apps.

---

## Quick Install (Microsoft Edge and Chrome)

No coding or build tools are required.

1. Download `veil-v1.0.0.zip` from the [Latest Release](https://github.com/Sphinxx69/Veil/releases/latest) and extract it to a permanent folder.
2. Open `edge://extensions` in Microsoft Edge (or `chrome://extensions` in Google Chrome).
3. Toggle **Developer mode** ON.
4. Click **Load unpacked** and select the extracted folder (the one containing `manifest.json`).
5. Pin **Veil** to your browser toolbar and test it on standard websites, YouTube, and `open.spotify.com`.

> Note: Keep the extracted folder on your computer while the extension is installed. Deleting or moving it will disable the unpacked extension until you reload it from the new path.

---

## How It Works

Veil runs three focused post-load engines that can each be toggled independently from the popup or the full dashboard:

### 1. Web Stealth Ghoster (`generic-stealth.ts`)
- Runs on standard websites (skips YouTube, Spotify Web, and any domain on your whitelist).
- Displaces confirmed ad containers (`ins.adsbygoogle`, DoubleClick/Google Syndication iframes, GPT slots, Outbrain/Taboola widgets, and custom picked selectors) off-screen using:
  `position: fixed; left: -99999px; top: -99999px; opacity: 0.01; pointer-events: none; z-index: -2147483648; visibility: visible;`
- Never uses naive `display: none` or `element.remove()`.
- **Bait immunity:** Ignores tiny anti-adblock decoy elements (`width <= 4 || height <= 4`) and empty bait containers, and never touches `html`, `body`, `main`, `article`, or containers covering more than 70% of the viewport.
- **Media silencer:** Mutes and pauses any `<video>` or `<audio>` inside ghosted containers so off-screen ads cannot leak sound.
- **Scroll Trap Unlock (optional):** Off by default. When enabled in Engine Settings, restores `overflow: auto` only after detecting and ghosting a confirmed anti-adblock modal.
- **Element Ghost Picker:** Click **Ghost Element on Page** in the popup to pick any remaining banner on standard web pages via an isolated Shadow DOM overlay. Click to ghost and persist the selector for that domain; press `Esc` to cancel.

### 2. YouTube Ad Warp (`youtube-warp.ts`)
- Observes `#movie_player` state transitions (`ad-showing` / `ad-interrupting`).
- On transition into an ad, captures your original `muted`, `volume`, and `playbackRate` once.
- While the ad is active: mutes the video, sets `playbackRate = 16` safely inside `try/catch`, gently seeks near the end when allowed, auto-clicks skip/overlay close buttons, and shows an optional `VEIL · WARPING AD` corner pill.
- On transition out of the ad, immediately restores your original volume, mute state, and playback speed and records time saved.
- Ghosts promoted static slots (`ytd-ad-slot-renderer`, `ytd-in-feed-ad-layout-renderer`, masthead promos, companion ads) off-screen without breaking YouTube SPA navigation.

### 3. Spotify Web Audio Guard (`spotify-guard.ts` + `spotify-main-interceptor.ts`)
- **Layer 1 (Tab Mute, Default ON):** Detects Spotify Web audio ads using localized title matching and DOM/metadata signals, then mutes the browser tab through the background service worker. Tracks `mutedByVeilTabs` so it never unmutes a tab that you muted manually.
- **Layer 2 (React-Safe Visual Ghosting):** Off-screen CSS ghosting for Spotify promo banners and upgrade cards without calling `.remove()` on React DOM nodes.
- **Layer 3 (Experimental Deep Skip, Default OFF):** Optional `world: "MAIN"` fetch/XHR ad-payload neutralizer wrapped in strict `try/catch` that falls back immediately to Layer 1 on any error so playback never stalls.

---

## Popup and Dashboard

- **Toolbar Popup (`380x560px`):** Per-site arm/pause switch, live telemetry (`THIS PAGE`, `TIME SAVED`, `TOTAL`), individual engine switches, Element Ghost Picker button, and live last-event ticker.
- **Options Dashboard:** Overview with a 7-day SVG activity chart (`COUNT` / `TIME`), filterable Live Activity Log (`ALL`, `WEB`, `YOUTUBE`, `SPOTIFY`), Site Rules & Whitelist manager for domains and custom picker selectors, and Engine Settings with JSON export/import and two-step telemetry reset.

---

## Privacy and Permissions

Veil runs 100% locally in your browser with zero external requests, zero analytics, and zero telemetry uploads.

| Permission | Purpose |
| --- | --- |
| `storage` | Saves settings, whitelists, custom selectors, and local telemetry counts. |
| `tabs` | Reads the active tab URL/hostname and toggles tab-level mute for Spotify ads. |
| `activeTab` | Supports popup interaction and on-demand Element Ghost Picker activation. |
| `scripting` | Injects the Element Ghost Picker on pre-existing tabs that were open before install. |
| `<all_urls>` | Allows post-load content scripts to run across websites you visit. |

---

## Build From Source

Requires Node.js 18+.

```bash
npm install
npm run build
```

`npm run build` generates the PNG icon set (`16`, `32`, `48`, `128`), runs `tsc --noEmit`, builds `popup.html` and `options.html` with Vite, and bundles the background service worker and all content scripts into self-contained IIFE files under `dist/`.

To load your local build in Edge or Chrome, open `edge://extensions` (or `chrome://extensions`), enable **Developer mode**, click **Load unpacked**, and select the `dist/` folder.

---

## Project Structure

```text
public/
  manifest.json            # Manifest V3 configuration (Edge and Chrome)
  icons/                   # Generated PNG icons (16, 32, 48, 128) and icon.svg
scripts/
  build-scripts.mjs        # esbuild IIFE bundler for MV3 background/content scripts
  generate-icons.mjs       # Zero-dependency PNG icon generator
src/
  background/              # Service worker (tab mute state, badge, telemetry)
  components/              # Shared hardware-styled React UI primitives
  content/                 # Generic stealth, YouTube warp, Spotify guard & MAIN hook
  options/                 # Full-tab Options Dashboard
  popup/                   # 380x560px toolbar popup
  shared/                  # Types, typed storage wrappers, and URL/formatting helpers
  styles/                  # Global Tailwind styles and bundled Inter / JetBrains Mono
```

---

## License

MIT License. See [LICENSE](LICENSE).
