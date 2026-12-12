# Animated Avatar for LinkedIn

> A Chrome extension that lets you use **animated GIFs** and **HDR PNGs** as your LinkedIn profile picture **or banner**. LinkedIn's own uploader flattens them in your browser.

LinkedIn flattens your profile photo *and background banner* in the browser before they're ever sent: the crop tool rasterises everything to a static PNG. This extension intercepts the actual upload request and swaps your own bytes in at the network layer, *after* the client-side checks and *before* it reaches the server. LinkedIn's own pipeline does the rest.

Both the profile photo and the banner use the same three-step upload, so one swap works for either. The hook just replaces the next **display** upload, whichever it is.

Turns out the server-side transcoder happily keeps animated GIFs animated and HDR PNGs HDR. So it works. 🟢

<img width="800" height="700" alt="Animated profile photo on LinkedIn" src="https://github.com/user-attachments/assets/c957eaf6-81b6-4180-ae62-fa1179370e0b" />

> **Use at your own risk.** This works by changing LinkedIn's upload as it happens, which LinkedIn's User Agreement may not allow. LinkedIn could remove your photo, or restrict or ban your account. The extension is provided as is, with no warranty, and its authors aren't liable for anything that happens to your LinkedIn account or anything else. Not affiliated with, endorsed by or sponsored by LinkedIn Corporation.

---

## How LinkedIn's upload works

Changing your profile photo is three requests:

```
1. validate  →  POST validateAndUploadProfilePhoto   (registers an upload slot)
2. upload     →  PUT  dms-uploads/.../profile-uploadedImage   (the bytes)
3. save       →  POST saveProfilePicture   (server transcodes + publishes)
```

Changing your **banner** is the exact same shape, with `Background` variants:

```
1. register  →  POST profileImageRegister                       (registers the slot)
2. upload     →  PUT  dms-uploads/.../profile-uploadedBackgroundImage   (the bytes)
3. save       →  POST saveProfileBackgroundImage                (server transcodes + publishes)
```

`classify()` maps both onto the same validate/put/save slots, so the swap logic is shared.

Every restriction — the STILLIMAGE tag, the mime check, the `<canvas>` that flattens
animation — lives in **step 0–1, in your browser**. The extension hooks the page's
`XMLHttpRequest`/`fetch`, and when you've chosen a file, **replaces the body of the upload PUT** with
your file. LinkedIn sees a normal, authorized upload; its server-side re-encode (libvips)
is the only thing that actually gets a vote.

## Results — what survives the server re-encode

Fuzzed by injecting different formats and re-downloading the served avatar:

| Format | Ingest | Served result |
|---|---|---|
| **PNG** | ✅ 201 | re-encoded, **keeps HDR (BT.2020 PQ `cICP`) profile** ✨ |
| **GIF** | ✅ 201 | **kept animated** 🟢 |
| **APNG** | ✅ 201 | flattened to frame 1 💀 (libvips can't decode APNG) |
| **WebP** | ❌ 400 | rejected at ingest (endpoint is PNG/GIF/JPEG) |

**Takeaway:** client-side validation isn't security. The upload endpoint trusts whatever
the authorized request contains, and the transcoder preserves animated GIF + HDR PNG.

### Banner (profile background) — a *different* endpoint, different rules

The banner rides `profileImageRegister` → `profile-uploadedBackgroundImage` → `saveProfileBackgroundImage`,
and its PUT slot is tagged `mediaTypeFamily: STILLIMAGE`. Fuzzed the same way:

| Format | Declared MIME | Ingest | Served result |
|---|---|---|---|
| **HDR PNG** | image/png | ✅ 201 | **JPEG that keeps the BT.2100 PQ ICC profile — HDR survives** ✨, full 1400×350 |
| GIF | image/gif | ✅ 201 | flattened to a still |
| APNG | image/png | ✅ 201 | flattened |
| APNG **mislabelled** | image/jpeg | ✅ 201 | flattened (frame 1) — but *got past ingest* |
| WebP / AVIF / JXL | own type | ❌ 400 | rejected at ingest |

**Two-gate model.** (1) *Ingest* trusts the `Content-Type` header, not the bytes — so
mislabelling exotic bytes as `image/png`/`image/jpeg` slips past the `400`. (2) The
*transcoder* sniffs the real bytes, decodes them, and re-encodes into that endpoint's
**fixed output**. A property survives iff the output can express it: the banner emits a
**still JPEG**, so animation always flattens, but HDR rides through on the **ICC profile**
(copied verbatim, JPEG carries it fine). Animation is endpoint-specific; **HDR is portable**
across any endpoint whose output keeps ICC.

Use the side panel's **Declared MIME** dropdown to decouple the label from the bytes and
fuzz the ingest gate yourself.

---

## Install & run

Requires [Node.js](https://nodejs.org) 22+ and [pnpm](https://pnpm.io).

```bash
git clone <this-repo> && cd li-ext
pnpm install
pnpm build           # or `pnpm dev` for a watch build with hot reload
```

Then load it via `chrome://extensions` → *Load unpacked* → `.output/chrome-mv3`
(`pnpm dev` writes to `.output/chrome-mv3-dev`).

`pnpm zip` builds the Chrome Web Store upload. Listing copy, permission justifications and the
asset checklist are in [`store/LISTING.md`](store/LISTING.md).

### Dev log sink

Dev builds (`pnpm dev`) stream a live log of every captured/swapped request to `recon.log`.
`pnpm dev` starts the sink for you; `pnpm logs` runs it on its own. Store builds have no
logging and no loopback permission.

## Usage

On first install a setup guide opens. It walks you through each step below and ticks them off as you go: pin, open the panel, open your profile, choose an image, change your photo. You can reopen it from **Guide** in the side panel.

1. Click the extension's toolbar icon to open the side panel.
2. **Choose your image**: a GIF or PNG. The panel sniffs the real format and tells you what will survive (animation, HDR, shape, size). Choosing a usable file makes your next LinkedIn upload use it.
3. On LinkedIn, click your profile photo → **Update** (camera icon) → upload any image → ignore the preview and click **Save**.
   The upload is swapped to your file, and the panel shows the upload/save result.
   (One file = one swap, photo or banner, whichever upload fires next. Closing the panel cancels it.)
4. Click **See my profile**. Done.

LinkedIn's crop/zoom/filters don't apply to your file, so crop it first: square for a photo, 1584×396 for a banner.

### Try it with the included examples

Two ready-to-use samples live in [`public/examples/`](public/examples) (neither is a real photo):

| File | What it proves |
|---|---|
| [`example-animated.gif`](public/examples/example-animated.gif) | an **animated** avatar survives (RGB hue cycle) |
| [`example-hdr.png`](public/examples/example-hdr.png) | an **HDR** avatar survives (carries a real BT.2100 PQ `cICP` profile) |

Pick one in step 2 above and watch it come out the other side animated / glowing.

> In dev builds, watch `recon.log` for `SWAPPED … → PUT 201 → SAVE 200`.

## How it's built

[WXT](https://wxt.dev) extension (Manifest V3). The request hook must run in the page's
**main world** to see LinkedIn's real `fetch`/`XHR`, so control is split across contexts:

| File | Context | Job |
|---|---|---|
| `entrypoints/injected.ts` | main world | hooks `fetch`/`XHR`, captures the flow, **swaps the upload body** |
| `entrypoints/content.ts` | isolated | bridges page ↔ background via `postMessage` / runtime messaging |
| `entrypoints/background.ts` | service worker | routes commands, owns the log WebSocket (CSP/CORS-exempt) |
| `entrypoints/sidepanel/` | extension page | the UI (pick + check file, progress) |
| `entrypoints/welcome/` | extension page | live setup guide, opened on install; each step completes from real state |
| `assets/ui.css` | shared | design system: tokens, icons, components for every extension page |
| `assets/icon*.svg` | source | logo masters; `assets/render-icons.sh` regenerates `public/icon/*.png` |
| `utils/sniff.ts` | shared | identifies the real image format and predicts what survives |
| `log-server.mjs` | Node | dev-only WebSocket sink → `recon.log` |

## Notes / limits

- **GIF is the only animated format that works** — WebP is rejected at ingest, APNG is flattened. GIF caps at 256 colors/frame.
- **HDR and animation are mutually exclusive** — HDR rides on PNG (still), animation on GIF (no HDR).
- Large GIFs may hit an ingest size limit; keep them a couple MB or under.

## License

MIT — see [LICENSE](LICENSE).
