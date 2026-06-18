# negativ

A browser-based RAW **film-negative → positive** converter.
Everything runs **client-side** — your images never leave your machine.

## What it does

- **Upload many RAW negatives at once** (CR2, CR3, NEF, ARW, DNG, RAF, RW2, …) — drag & drop or picker.
  A **gallery strip** shows embedded thumbnails; click one to edit it. Each image keeps its own edits.
  Images are decoded on demand (lazy) with a small cache, so a big batch won't exhaust memory.
- **Negative → positive conversion** with automatic orange-mask removal.
- **View modes**: a **Positive / Negative flip switch**, and hold **👁 Before** to see the auto
  conversion without your edits.
- **Zoom & pan**: scroll-wheel zooms the *image* (not the page); drag to pan; double-click or the
  badge resets. Thumbnails turn into the **positive** conversion once an image has been opened.
- **Fullscreen gallery** (⛶ Gallery): a large grid with filenames to find a shot fast; tick several,
  then **Apply film…** to pick a film stock from a list *or* set the orange film base from the first
  selected negative with the picker (each frame is then auto-levelled from that shared base).
- **Metadata**: per-image **date & location** (place + GPS) written into the exported **JPEG's EXIF**.
- **Copy settings** between images: copy a look, then 📌 paste onto any thumbnail, to all others, or a
  selection — and clear the copied look when done.
- **Rotate 90°** (for portrait shots) plus straighten and crop.
- **Leave-page guard**: the browser warns before you navigate away so you don't lose edits.
- **Film presets**: Kodak Portra 400/160, Gold 200, ColorPlus 200, UltraMax 400, Ektar 100;
  Fuji C200, Superia 400, Pro 400H, Velvia 50; CineStill 800T; Black & White.
- **Light**: exposure + contrast. **Colour**: temperature (blue ↔ warm), tint (green ↔ magenta), saturation.
- **Crop & straighten**: interactive crop rectangle with handles, a straighten rotation slider, and
  aspect-ratio presets (Free, 1:1, 3:2, 2:3, 4:3, 3:4, 16:9). Non-destructive; applied to preview and export.
- **Undo / Redo** per image (buttons + ⌘Z / ⌘⇧Z), with the last action labelled.
- **Auto / Recommended** button: estimates the film base and per-channel auto-levels.
- **Pick film base** eyedropper: switches to the negative view so you can click the orange border directly.
- **Export** the active image to JPEG/PNG, or **Export all** as a batch — all at full resolution.

## How the conversion works

1. **Decode** — [`libraw-wasm`](https://www.npmjs.com/package/libraw-wasm) (LibRaw compiled to WebAssembly,
   running in a Web Worker) decodes the RAW into **16-bit linear** RGB.
2. **Convert on the GPU** — a WebGL2 fragment shader does the colour maths in real time:
   - transmittance `t = neg / filmBase` (dividing by the orange base removes the mask **and** white-balances),
   - density `d = -log2(t)` (this inverts the negative with a filmic response),
   - per-channel **auto-levels** `(d - black) / (white - black)` (black point → 0, white point → 1):
     this is what makes a flat scan come out correctly exposed,
   - exposure (in **stops**, `2^EV`), white balance, preset gamma, contrast, saturation,
   - linear → sRGB for display.
3. **Export** — the full-resolution canvas is encoded to JPEG/PNG.

Because the heavy lifting is GPU shader work, adjustments are instant even on large frames.

## Client-side vs. server

This app is **fully client-side** — no backend, nothing uploaded. That's the right call for privacy,
cost, and responsiveness. A server would only help later for: huge batch exports, guaranteed 16-bit TIFF
output with full-quality demosaicing, or supporting very weak devices.

## Run it

```bash
npm install            # if the npm cache complains about permissions, add: --cache /tmp/npm-cache
npm run dev            # http://localhost:5173
npm run dev -- --host  # also expose on your home LAN (prints a Network URL)
npm run build          # production build into dist/
```

Requires a browser with **WebGL2** (all current Chrome/Edge/Firefox/Safari).

## Deploy

### Docker (your own server)

The app builds to static files served by nginx. Build and run:

With Docker Compose (recommended — one command):

```bash
docker compose up -d --build   # build + start, on http://your-server:8080
docker compose down            # stop and remove
```

Or plain Docker:

```bash
docker build -t negativ .
docker run -d --name negativ -p 8080:80 --restart unless-stopped negativ
# now on http://your-server:8080
```

To change the port, edit the `ports` mapping in `docker-compose.yml` (e.g. `"9000:80"`).

Put it behind your existing reverse proxy / TLS (Caddy, Traefik, nginx) for HTTPS.
The image is tiny (nginx + the static `dist/`), and the included `nginx.conf` already
sets the correct `application/wasm` MIME type, gzip, SPA fallback, and long-cache headers
for the hashed assets.

### Free static hosting on the internet

Because everything runs in the browser, **any static host works** — no backend needed.
Easiest options (all give you free HTTPS, which this app needs — RAW decoding uses Web
Workers/WASM and some APIs require a secure context):

- **Cloudflare Pages**, **Netlify**, or **Vercel** — connect the repo (or drag-and-drop the
  `dist/` folder); build command `npm run build`, output dir `dist`.
- **GitHub Pages** — push `dist/` to a `gh-pages` branch. If it's served from a sub-path
  like `user.github.io/negativ/`, build with a matching base: `vite build --base=/negativ/`.

### Can I just put it on Google Drive?

**No.** Google Drive removed website hosting back in 2016, so it can't serve an app —
it'll only ever offer the files as downloads. Also, opening the files locally via
`file://` won't work either: the app loads ES modules, a Web Worker, and a `.wasm` file,
which browsers block from the `file://` origin. You need a real (even if free) static
host like the ones above, or the Docker/nginx setup. The good news is the build is just
static files, so any of those takes about a minute.

## Roadmap (planned next)

- **Local / masked adjustments**: brush or gradient masks so colour/light changes apply to a selected area only.
- **16-bit TIFF export** and copy-settings-across-images.
- **Aspect-ratio presets** for the crop tool.

## Project layout

```
src/
  lib/
    raw.ts        RAW → linear RGBA decode (libraw-wasm)
    analyze.ts    film-base + white-point estimation, region sampling
    engine.ts     WebGL2 shader pipeline + export
    presets.ts    film look presets
    types.ts      shared types
  App.svelte      UI (upload, sliders, presets, eyedropper, export)
```
