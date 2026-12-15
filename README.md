<p align="center">
  <img src="public/icon/128.png" alt="Animated Avatar for LinkedIn" width="128" />
</p>

<h1 align="center">Animated Avatar for LinkedIn</h1>

<p align="center">
  Open-source Chrome extension that lets you use an <b>animated GIF</b> or an <b>HDR PNG</b> as your LinkedIn profile photo or banner.<br/>
  LinkedIn flattens your image in the browser. This swaps your real file in after that step.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/manifest-v3-orange" alt="Manifest V3" />
  <a href="https://wxt.dev"><img src="https://img.shields.io/badge/built_with-WXT-67d55e" alt="Built with WXT" /></a>
  <img src="https://img.shields.io/badge/locales-43-blueviolet" alt="43 locales" />
  <a href="https://chromewebstore.google.com/detail/animated-avatar-for-linke/laidoffaabcipjcloapddebnleahecbf"><img src="https://img.shields.io/chrome-web-store/v/laidoffaabcipjcloapddebnleahecbf" alt="Chrome Web Store version" /></a>
  <a href="https://chromewebstore.google.com/detail/animated-avatar-for-linke/laidoffaabcipjcloapddebnleahecbf"><img src="https://img.shields.io/chrome-web-store/users/laidoffaabcipjcloapddebnleahecbf" alt="Chrome Web Store users" /></a>
  <a href="https://chromewebstore.google.com/detail/animated-avatar-for-linke/laidoffaabcipjcloapddebnleahecbf"><img src="https://img.shields.io/chrome-web-store/rating/laidoffaabcipjcloapddebnleahecbf" alt="Chrome Web Store rating" /></a>
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/animated-avatar-for-linke/laidoffaabcipjcloapddebnleahecbf"><img src=".github/chrome-web-store-badge.png" alt="Available in the Chrome Web Store" height="58" /></a>
</p>

<p align="center">
  <img src="store/images/screenshot-1.png" alt="A LinkedIn profile card with an animated profile photo and a 'Your new photo is live' toast" width="820" />
</p>

> [!WARNING]
> **Use at your own risk.** This works by changing LinkedIn's upload as it happens, which LinkedIn's User Agreement may not allow. LinkedIn could remove your photo, or restrict or ban your account. The extension is provided as is, with no warranty, and its authors aren't liable for anything that happens to your LinkedIn account or anything else. Not affiliated with, endorsed by or sponsored by LinkedIn Corporation.

## Why Animated Avatar?

**LinkedIn's server keeps animation. Its browser code doesn't.** The crop tool draws your image to a `<canvas>` and uploads a static PNG. The server-side transcoder never sees your GIF, so it never gets the chance to keep it animated. When it does get the GIF, it keeps it.

**It changes the bytes, not the rules.** The extension hooks the page's `fetch`/`XMLHttpRequest` and replaces the body of the upload `PUT` with your file. Every check runs as normal, and LinkedIn sees an ordinary, authorized upload.

**You know the result before you hit Save.** The side panel reads the real format of your file, not its extension, and tells you what will survive: animation, HDR, shape and size.

**One file, one swap.** Choosing a file arms the next display upload only, photo or banner. Close the panel and it's cancelled. Nothing stays hooked in the background.

**No accounts, no servers, no tracking.** Your image goes from your machine to LinkedIn, the same as a normal upload. See [`PRIVACY.md`](PRIVACY.md).

<table>
  <tr>
    <td width="50%"><img src="store/images/screenshot-2.png" alt="The side panel checks a GIF: it will stay animated as a profile photo, but banners don't animate" /></td>
    <td width="50%"><img src="store/images/screenshot-3.png" alt="Two steps: pick your GIF, then change your photo as usual" /></td>
  </tr>
  <tr>
    <td colspan="2"><img src="store/images/screenshot-4.png" alt="Before and after: a static grey headshot next to the same profile with an animated photo" /></td>
  </tr>
</table>

## Features

- Animated GIF profile photos that stay animated
- HDR PNG profile photos and banners (BT.2100 PQ) that stay HDR
- Works for the profile photo and the background banner
- Format sniffing: the panel identifies the real bytes and predicts what LinkedIn will keep
- Live setup guide on install that ticks off each step from real state
- **Declared MIME** override in the panel, to send one format under another's label
- Arm acknowledgement, a 15-minute expiry and one automatic retry on transient upload failures
- Store listing localized into 43 locales
- No remote code, no analytics, no loopback permission in store builds

## How it works

Changing your profile photo is three requests:

```
1. validate  →  POST validateAndUploadProfilePhoto              (registers an upload slot)
2. upload    →  PUT  dms-uploads/.../profile-uploadedImage      (the bytes)
3. save      →  POST saveProfilePicture                         (server transcodes + publishes)
```

Changing your **banner** has the same shape, with `Background` variants:

```
1. register  →  POST profileImageRegister                              (registers the slot)
2. upload    →  PUT  dms-uploads/.../profile-uploadedBackgroundImage   (the bytes)
3. save      →  POST saveProfileBackgroundImage                        (server transcodes + publishes)
```

`classify()` maps both onto the same validate/put/save slots, so the swap logic is shared.

Every restriction (the `STILLIMAGE` tag, the MIME check, the `<canvas>` that flattens animation) lives in steps 0–1, **in your browser**. The extension replaces the body of step 2 with your file. LinkedIn's server-side re-encode (libvips) is the only thing that gets a vote.

### Reliability

- The page hook is a **MAIN-world content script**, so Chrome installs it before LinkedIn's app can capture the native `fetch`/`XHR`.
- Arming waits for the page hook to acknowledge the bytes. A tab with a dead hook is re-injected, then retried once.
- Every arm carries an ID, expires after **15 minutes**, and is one-shot. A late acknowledgement from an older arm cannot clear a newer one.
- A network error, `408`, `429` or `5xx` re-arms the same bytes **once** inside a 60-second window. Terminal responses such as `400`/`413` clear the swap and surface the reason in the panel.
- Captured headers and URLs are redacted before they reach the dev log. The console replay API is **dev-only**; store builds do not expose it.

## What survives the server re-encode

Each format was injected and the served image downloaded again.

### Profile photo

| Format   | Ingest | Served result                                                     |
| -------- | ------ | ----------------------------------------------------------------- |
| **PNG**  | ✅ 201 | re-encoded, **keeps the HDR (BT.2020 PQ `cICP`) profile** ✨      |
| **GIF**  | ✅ 201 | **stays animated** 🟢                                             |
| APNG     | ✅ 201 | flattened to frame 1 (libvips can't decode APNG)                  |
| WebP     | ❌ 400 | rejected at ingest (the endpoint takes PNG/GIF/JPEG only)         |

### Banner

The banner uses a different endpoint, and its `PUT` slot is tagged `mediaTypeFamily: STILLIMAGE`.

| Format               | Declared MIME | Ingest | Served result                                                                   |
| -------------------- | ------------- | ------ | ------------------------------------------------------------------------------- |
| **HDR PNG**          | image/png     | ✅ 201 | **JPEG that keeps the BT.2100 PQ ICC profile: HDR survives** ✨, full 1400×350 |
| GIF                  | image/gif     | ✅ 201 | flattened to a still                                                            |
| APNG                 | image/png     | ✅ 201 | flattened                                                                       |
| APNG, mislabelled    | image/jpeg    | ✅ 201 | flattened (frame 1), but got past ingest                                        |
| WebP / AVIF / JXL    | own type      | ❌ 400 | rejected at ingest                                                              |

### The two-gate model

1. **Ingest** trusts the `Content-Type` header, not the bytes. Label exotic bytes as `image/png` or `image/jpeg` and they get past the `400`.
2. **The transcoder** sniffs the real bytes, decodes them and re-encodes into that endpoint's fixed output format. A property survives only if that output can express it.

The banner outputs a still JPEG, so animation always flattens. HDR rides through on the ICC profile, which is copied as is. So animation depends on the endpoint, while **HDR works on any endpoint whose output keeps ICC**.

**Takeaway:** client-side validation isn't security. The upload endpoint trusts whatever the authorized request contains.

## Usage

On first install a setup guide opens and ticks off each step as you go. You can reopen it from **Guide** in the side panel.

1. Click the toolbar icon to open the side panel.
2. **Choose your image**, a GIF or a PNG. The panel tells you what will survive. A usable file arms your next LinkedIn upload.
3. On LinkedIn, click your profile photo → **Update** (camera icon) → upload any image → ignore the preview and click **Save**. The panel shows the upload and save result.
4. Click **See my profile**. Done.

LinkedIn's crop, zoom and filters don't apply to your file, so crop it first: square for a photo, 1584×396 for a banner.

### Try the included examples

Two samples live in [`public/examples/`](public/examples). Neither is a real photo.

| File                                                        | What it shows                                                     |
| ----------------------------------------------------------- | ----------------------------------------------------------------- |
| [`example-animated.gif`](public/examples/example-animated.gif) | an **animated** avatar survives (RGB hue cycle)                |
| [`example-hdr.png`](public/examples/example-hdr.png)          | an **HDR** avatar survives (real BT.2100 PQ `cICP` profile)    |

## Getting started

### Requirements

- [Node.js](https://nodejs.org) 22+
- [pnpm](https://pnpm.io)

### Setup

```bash
git clone https://github.com/Acorn221/linkedin-custom-profile-images.git
cd linkedin-custom-profile-images
pnpm install
pnpm dev             # watch build with hot reload, plus the dev log sink
pnpm build           # production build → .output/chrome-mv3
pnpm compile         # type-check
pnpm zip             # Chrome Web Store upload
```

Load it from `chrome://extensions` → **Load unpacked** → `.output/chrome-mv3` (`pnpm dev` writes to `.output/chrome-mv3-dev`).

Store listing copy, permission justifications and the asset checklist are in [`store/LISTING.md`](store/LISTING.md). `pnpm check:listing` checks them.

### Dev log sink

Dev builds stream a live log of every captured and swapped request to `recon.log`. `pnpm dev` starts the sink for you, and `pnpm logs` runs it on its own. The sink binds `127.0.0.1` only, writes `recon.log` with `0600` permissions and rotates to `recon.log.1` at 10 MB. Look for `SWAPPED … → PUT 201 → SAVE 200`.

> [!CAUTION]
> `recon.log` contains session tokens (CSRF, profile ID, upload tokens). It's git-ignored. Never commit or share it. Store builds have no logging and no loopback permission.

## Project structure

The request hook must run in the page's **main world** to see LinkedIn's real `fetch`/`XHR`, so the work is split across contexts.

```
entrypoints/
  injected.content.ts  MAIN world: hooks fetch/XHR, captures the flow, swaps the upload body
  content.ts           isolated world: bridges page ↔ background, acknowledges arms
  background.ts        service worker: routes commands, owns the dev log WebSocket
  sidepanel/           the UI: pick and check a file, show progress
  welcome/             setup guide opened on install
utils/protocol.ts      shared limits, wire tags, base64, redaction and sanitizers
utils/sniff.ts         identifies the real image format and predicts what survives
assets/ui.css          design system: tokens, icons, components for every page
assets/icon*.svg       logo masters; render-icons.sh regenerates public/icon/*.png
public/_locales/       store name and summary per locale
store/                 listing copy, screenshot sources and rendered images
log-server.mjs         dev-only WebSocket sink → recon.log
```

## Limits

- **GIF is the only animated format that works.** WebP is rejected at ingest and APNG is flattened. GIF allows 256 colours per frame.
- **HDR and animation don't combine.** HDR needs PNG (a still), and animation needs GIF (no HDR).
- **Banners never animate.** Their endpoint always outputs a still JPEG.
- Large GIFs may hit an ingest size limit. Keep them to a couple of MB.

## AI disclosure

Built entirely by AI (Claude), low effort: the code, the UI, the store assets and this README.

## License

MIT. See [LICENSE](LICENSE).
