<script lang="ts">
  import { onMount } from 'svelte';
  import { decodeRaw, extractThumbnail } from './lib/raw';
  import { estimateAuto, neutralGain, sampleRegion } from './lib/analyze';
  import { Engine } from './lib/engine';
  import { composite, canvasToBlob, rotatedBBox, effectiveAngle } from './lib/compose';
  import { insertExif } from './lib/exif';
  import { PRESETS, findPreset, type Preset } from './lib/presets';
  import {
    cloneCrop, cloneParams, copyLook, defaultCrop, defaultMeta, defaultParams,
    type CropState, type DecodedImage, type HistoryEntry, type ImageDoc, type Params, type ViewMode,
  } from './lib/types';
  import CropEditor from './lib/CropEditor.svelte';
  import MapPicker from './lib/MapPicker.svelte';

  const PREVIEW_MAX = 2000;
  const CACHE_CAP = 4;

  // --- reactive UI state ---
  let docs = $state<ImageDoc[]>([]);
  let activeIndex = $state(-1);
  let viewMode = $state<ViewMode>('positive');
  let showingOriginal = $state(false);
  let cropMode = $state(false);
  let pickingBase = $state(false);
  let pickingWB = $state(false);
  let status = $state('Drop RAW negatives to begin');
  let busy = $state(false);
  let dragOver = $state(false);
  let dispW = $state(0);
  let dispH = $state(0);
  let resizeTick = $state(0);
  let decodeTick = $state(0);
  let zoom = $state(1);
  let panX = $state(0);
  let panY = $state(0);
  let galleryOpen = $state(false);
  let selectedIds = $state<string[]>([]);
  let clipboard = $state<Params | null>(null);
  let filmModal = $state(false);
  let batchBaseIds = $state<string[]>([]);
  let mapOpen = $state(false);
  let batchBusy = $state(false);
  let jpegModal = $state(false);
  let jpegQuality = $state(0.92);
  let pendingExportAll = $state(false);

  const doc = $derived(activeIndex >= 0 ? docs[activeIndex] : undefined);

  const RATIOS: { label: string; v: number | null }[] = [
    { label: 'Free', v: null },
    { label: '1:1', v: 1 },
    { label: '3:2', v: 3 / 2 },
    { label: '2:3', v: 2 / 3 },
    { label: '4:3', v: 4 / 3 },
    { label: '3:4', v: 3 / 4 },
    { label: '16:9', v: 16 / 9 },
  ];

  // --- non-reactive plumbing ---
  let engine: Engine | undefined;
  const decodedCache = new Map<string, DecodedImage>();
  let stage = $state<HTMLCanvasElement>();
  let viewerEl = $state<HTMLElement>();
  let pending: HistoryEntry | null = null;

  // Reading values inside this call registers them as reactive dependencies
  // (a plain `void (a, b)` comma expression is rejected by strict TS).
  function track(..._args: unknown[]) {}

  onMount(() => {
    engine = new Engine();
    const onResize = () => resizeTick++;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (docs.length > 0) {
        e.preventDefault();
        e.returnValue = ''; // triggers the browser's "leave site?" prompt
      }
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  });

  // Re-render whenever anything visible changes.
  $effect(() => {
    track(decodeTick, viewMode, showingOriginal, cropMode, pickingBase, pickingWB, resizeTick, activeIndex);
    const d = doc;
    if (d) {
      const p = d.params;
      track(p.exposure, p.contrast, p.saturation, p.temp, p.tint);
      track(...p.filmBase, ...p.blackPoint, ...p.whitePoint, ...p.channelGain, ...p.gamma);
      const c = d.crop;
      track(c.x, c.y, c.w, c.h, c.angle, c.rotate90, c.enabled);
    }
    draw();
  });

  function msg(e: unknown) {
    return e instanceof Error ? e.message : String(e);
  }

  /** Current local time as a datetime-local value ("YYYY-MM-DDTHH:MM"). */
  function nowLocal(): string {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  // crypto.randomUUID is only defined in secure contexts (HTTPS / localhost),
  // so it's missing when the dev server is reached over plain-HTTP LAN.
  let idSeq = 0;
  function uid(): string {
    const c = globalThis.crypto as Crypto | undefined;
    if (c?.randomUUID) return c.randomUUID();
    return `img-${Date.now().toString(36)}-${idSeq++}`;
  }

  // ---------- decode / cache ----------
  function putCache(id: string, dec: DecodedImage) {
    decodedCache.set(id, dec);
    while (decodedCache.size > CACHE_CAP) {
      const oldest = decodedCache.keys().next().value as string | undefined;
      if (oldest === undefined || oldest === id) break;
      decodedCache.delete(oldest);
    }
  }

  async function decodeIfNeeded(d: ImageDoc): Promise<DecodedImage | undefined> {
    if (decodedCache.has(d.id)) return decodedCache.get(d.id);
    d.status = 'decoding';
    try {
      const dec = await decodeRaw(d.buffer);
      putCache(d.id, dec);
      d.width = dec.width;
      d.height = dec.height;
      d.status = 'ready';
      if (!d.autoApplied) {
        const a = estimateAuto(dec);
        d.params.filmBase = a.filmBase;
        d.params.blackPoint = a.black;
        d.params.whitePoint = a.white;
        d.params.exposure = a.exposure;
        d.autoApplied = true;
      }
      return dec;
    } catch (e) {
      d.status = 'error';
      d.error = msg(e);
      return undefined;
    }
  }

  async function ensureDecoded(d: ImageDoc): Promise<DecodedImage | undefined> {
    busy = true;
    status = `Decoding ${d.name}…`;
    const dec = await decodeIfNeeded(d);
    busy = false;
    status = dec ? `${d.name} — ${dec.width}×${dec.height}px` : 'Error: ' + (d.error ?? 'decode failed');
    return dec;
  }

  function resetZoom() {
    zoom = 1;
    panX = 0;
    panY = 0;
  }

  /** Replace a doc's (negative) thumbnail with its positive conversion.
   *  Assumes the engine currently holds this doc's decoded texture. */
  function updateThumb(d: ImageDoc) {
    if (!engine || !decodedCache.has(d.id)) return;
    engine.render(d.params, 0);
    const out = composite(engine.canvas, d.crop, 240);
    const url = out.toDataURL('image/jpeg', 0.82);
    if (d.thumbUrl?.startsWith('blob:')) URL.revokeObjectURL(d.thumbUrl);
    d.thumbUrl = url;
  }

  async function selectDoc(i: number) {
    // Capture a positive thumbnail of the image we're leaving (engine still
    // holds its texture) so the strip reflects edits.
    const prev = doc;
    if (prev && prev.id !== docs[i]?.id && engine && decodedCache.has(prev.id)) updateThumb(prev);

    activeIndex = i;
    showingOriginal = false;
    cropMode = false;
    pickingBase = false;
    resetZoom();
    const d = docs[i];
    if (!d) return;
    const dec = await ensureDecoded(d);
    if (dec && docs[activeIndex]?.id === d.id && engine) {
      engine.setImage(dec);
      updateThumb(d); // turn its thumbnail positive now that it's decoded
      decodeTick++;
    }
  }

  // ---------- upload ----------
  async function addFiles(list: FileList | File[]) {
    const files = [...list];
    let firstNew = -1;
    for (const f of files) {
      const buf = await f.arrayBuffer();
      const d: ImageDoc = {
        id: uid(),
        name: f.name,
        buffer: buf,
        status: 'pending',
        autoApplied: false,
        params: defaultParams(),
        crop: defaultCrop(),
        meta: { ...defaultMeta(), date: nowLocal() }, // default to today
        history: [],
        future: [],
      };
      docs.push(d);
      const idx = docs.length - 1;
      if (firstNew < 0) firstNew = idx;
      // Write the thumbnail through the array's *proxied* element — mutating the
      // original `d` reference would bypass Svelte's reactivity.
      const id = d.id;
      extractThumbnail(buf).then((u) => {
        if (!u) return;
        const target = docs.find((x) => x.id === id);
        if (target) target.thumbUrl = u;
      });
    }
    if (activeIndex < 0 && firstNew >= 0) await selectDoc(firstNew);
  }

  function onFileInput(e: Event) {
    const files = (e.target as HTMLInputElement).files;
    if (files?.length) addFiles(files);
    (e.target as HTMLInputElement).value = '';
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragOver = false;
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  }

  function removeDoc(i: number, e?: Event) {
    e?.stopPropagation();
    const d = docs[i];
    if (d.thumbUrl) URL.revokeObjectURL(d.thumbUrl);
    decodedCache.delete(d.id);
    docs.splice(i, 1);
    if (docs.length === 0) {
      activeIndex = -1;
      status = 'Drop RAW negatives to begin';
    } else if (i === activeIndex) {
      selectDoc(Math.min(i, docs.length - 1));
    } else if (i < activeIndex) {
      activeIndex--;
    }
  }

  // ---------- history ----------
  function snapshot(label: string) {
    const d = doc;
    if (!d) return;
    d.history.push({ params: cloneParams(d.params), crop: cloneCrop(d.crop), label });
    if (d.history.length > 80) d.history.shift();
    d.future = [];
  }

  function beginEdit(label: string) {
    const d = doc;
    if (!d) return;
    pending = { params: cloneParams(d.params), crop: cloneCrop(d.crop), label };
  }

  function commitEdit() {
    const d = doc;
    if (!d || !pending) return;
    d.history.push(pending);
    if (d.history.length > 80) d.history.shift();
    d.future = [];
    pending = null;
  }

  function undo() {
    const d = doc;
    if (!d || !d.history.length) return;
    const entry = d.history.pop()!;
    d.future.push({ params: cloneParams(d.params), crop: cloneCrop(d.crop), label: entry.label });
    d.params = entry.params;
    d.crop = entry.crop;
  }

  function redo() {
    const d = doc;
    if (!d || !d.future.length) return;
    const entry = d.future.pop()!;
    d.history.push({ params: cloneParams(d.params), crop: cloneCrop(d.crop), label: entry.label });
    d.params = entry.params;
    d.crop = entry.crop;
  }

  // ---------- edits ----------
  function autoSettings() {
    const d = doc;
    if (!d) return;
    const dec = decodedCache.get(d.id);
    if (!dec) return;
    snapshot('Auto settings');
    const a = estimateAuto(dec);
    d.params.filmBase = a.filmBase;
    d.params.blackPoint = a.black;
    d.params.whitePoint = a.white;
    d.params.exposure = a.exposure;
  }

  function applyPreset(name: string) {
    const d = doc;
    const p = findPreset(name);
    if (!d || !p) return;
    snapshot('Preset: ' + name);
    d.params = presetParams(d.params, p);
  }

  function resetAdjustments() {
    const d = doc;
    if (!d) return;
    snapshot('Reset adjustments');
    const def = defaultParams();
    d.params.exposure = def.exposure;
    d.params.contrast = def.contrast;
    d.params.saturation = def.saturation;
    d.params.temp = def.temp;
    d.params.tint = def.tint;
    d.params.channelGain = [...def.channelGain];
    d.params.gamma = [...def.gamma];
    d.params.preset = 'Neutral';
  }

  function resetChannels() {
    if (!doc) return;
    snapshot('Reset channels');
    doc.params.channelGain = [1, 1, 1];
  }

  function startPick() {
    if (pickingBase) {
      pickingBase = false; // second click cancels
      viewMode = 'positive';
      return;
    }
    pickingBase = true;
    pickingWB = false;
    cropMode = false;
    viewMode = 'negative'; // show the orange negative so the base is visible
  }

  function startPickWB() {
    if (pickingWB) {
      pickingWB = false; // second click cancels
      return;
    }
    pickingWB = true;
    pickingBase = false;
    cropMode = false;
    viewMode = 'positive'; // pick the neutral target on the positive
  }

  /** Map a click fraction on the stage back to original-image pixels, undoing
   *  the rotation/crop the stage is currently showing. */
  function stageToImage(fx: number, fy: number, dec: DecodedImage, crop: CropState) {
    const angDeg = effectiveAngle(crop);
    const bb = rotatedBBox(dec.width, dec.height, angDeg);
    const rx = crop.enabled ? crop.x + fx * crop.w : fx;
    const ry = crop.enabled ? crop.y + fy * crop.h : fy;
    const relX = rx * bb.w - bb.w / 2;
    const relY = ry * bb.h - bb.h / 2;
    const a = (-angDeg * Math.PI) / 180; // inverse rotation
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const x = dec.width / 2 + (relX * cos - relY * sin);
    const y = dec.height / 2 + (relX * sin + relY * cos);
    return {
      x: Math.max(0, Math.min(dec.width - 1, x)),
      y: Math.max(0, Math.min(dec.height - 1, y)),
    };
  }

  function onStageClick(e: MouseEvent) {
    if ((!pickingBase && !pickingWB) || !doc || !stage) return;
    const dec = decodedCache.get(doc.id);
    if (!dec) return;
    const rect = stage.getBoundingClientRect();
    const fx = (e.clientX - rect.left) / rect.width;
    const fy = (e.clientY - rect.top) / rect.height;
    // Film base is picked on the full unrotated negative; WB keeps the current view.
    const dispCrop = pickingBase ? defaultCrop() : doc.crop;
    const { x, y } = stageToImage(fx, fy, dec, dispCrop);

    if (pickingBase) {
      snapshot('Pick film base');
      const base = sampleRegion(dec, x, y);
      const a = estimateAuto(dec, base);
      doc.params.filmBase = a.filmBase;
      doc.params.blackPoint = a.black;
      doc.params.whitePoint = a.white;
      doc.params.exposure = a.exposure;
      pickingBase = false;
      viewMode = 'positive';
      // Batch: propagate this film base to the other selected images.
      if (batchBaseIds.length) {
        const ids = batchBaseIds;
        batchBaseIds = [];
        const others = docs.filter((d) => ids.includes(d.id) && d.id !== doc!.id);
        applyBaseToDocs(base, others);
      }
    } else if (pickingWB) {
      snapshot('White balance');
      const p = doc.params;
      doc.params.channelGain = neutralGain(
        dec, x, y, p.filmBase, p.blackPoint, p.whitePoint, p.gamma, p.temp, p.tint,
      );
      pickingWB = false;
    }
  }

  function toggleView() {
    pickingBase = false;
    viewMode = viewMode === 'positive' ? 'negative' : 'positive';
  }

  function toggleCrop() {
    if (cropMode) {
      cropMode = false;
      return;
    }
    pickingBase = false;
    viewMode = 'positive';
    resetZoom();
    cropMode = true;
    if (doc && !doc.crop.enabled) {
      snapshot('Enable crop');
      doc.crop.enabled = true;
    }
  }

  function resetCrop() {
    if (!doc) return;
    snapshot('Reset crop');
    const { angle, rotate90 } = doc.crop;
    doc.crop = { ...defaultCrop(), enabled: true, angle, rotate90 };
  }

  function rotate90(dir: 1 | -1) {
    if (!doc) return;
    snapshot('Rotate 90°');
    const c = doc.crop;
    // Rotate the crop rectangle along with the image so it keeps framing the
    // same content. Fractions are in the rotated bounding box, which swaps
    // width/height on a 90° turn.
    const { x, y, w, h } = c;
    if (dir === 1) {
      // clockwise
      c.x = 1 - y - h;
      c.y = x;
    } else {
      // counter-clockwise
      c.x = y;
      c.y = 1 - x - w;
    }
    c.w = h;
    c.h = w;
    c.rotate90 = (((c.rotate90 + (dir === 1 ? 1 : 3)) % 4) + 4) % 4;
    if (c.aspect !== null) c.aspect = 1 / c.aspect; // 4:3 becomes 3:4, etc.
  }

  function applyAspect(crop: CropState, v: number) {
    const d = doc;
    if (!d) return;
    const dec = decodedCache.get(d.id);
    if (!dec) return;
    const bb = rotatedBBox(dec.width, dec.height, effectiveAngle(crop));
    const fracRatio = (v * bb.h) / bb.w; // desired fracW / fracH
    let w = 1;
    let h = 1;
    if (fracRatio >= 1) {
      w = 1;
      h = 1 / fracRatio;
    } else {
      h = 1;
      w = fracRatio;
    }
    crop.x = (1 - w) / 2;
    crop.y = (1 - h) / 2;
    crop.w = w;
    crop.h = h;
  }

  function setAspect(v: number | null) {
    if (!doc) return;
    snapshot('Aspect ratio');
    doc.crop.aspect = v;
    if (v !== null) applyAspect(doc.crop, v);
  }

  // ---------- zoom & pan ----------
  function onWheel(e: WheelEvent) {
    if (docs.length === 0) return;
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0015);
    const next = Math.min(8, Math.max(1, zoom * factor));
    if (viewerEl && next !== zoom) {
      const r = viewerEl.getBoundingClientRect();
      const cx = e.clientX - (r.left + r.width / 2);
      const cy = e.clientY - (r.top + r.height / 2);
      const k = next / zoom;
      panX = cx - k * (cx - panX);
      panY = cy - k * (cy - panY);
    }
    zoom = next;
    if (zoom === 1) {
      panX = 0;
      panY = 0;
    }
  }

  let panning = false;
  let didPan = false;
  let panStart = { x: 0, y: 0, px: 0, py: 0 };
  function onViewerDown(e: PointerEvent) {
    didPan = false;
    if (cropMode || pickingBase || pickingWB || zoom <= 1) return;
    panning = true;
    panStart = { x: e.clientX, y: e.clientY, px: panX, py: panY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onViewerMove(e: PointerEvent) {
    if (!panning) return;
    didPan = true;
    panX = panStart.px + (e.clientX - panStart.x);
    panY = panStart.py + (e.clientY - panStart.y);
  }
  function onViewerUp() {
    panning = false;
  }
  function onViewerClick() {
    // Single click resets zoom — unless we were panning or picking/cropping.
    if (didPan) {
      didPan = false;
      return;
    }
    if (zoom > 1 && !cropMode && !pickingBase && !pickingWB) resetZoom();
  }

  // ---------- copy / paste settings ----------
  function copySettings() {
    if (!doc) return;
    clipboard = cloneParams(doc.params);
    status = 'Copied settings — paste onto other images';
  }

  function clearClipboard() {
    clipboard = null;
    status = 'Copied look cleared';
  }

  function pasteToAll() {
    const src = clipboard;
    if (src) applyTransformToDocs((p) => copyLook(src, p), 'Paste look', docs.filter((d) => d.id !== doc?.id));
  }

  function pasteToOne(i: number, e?: Event) {
    e?.stopPropagation();
    const src = clipboard;
    if (src) applyTransformToDocs((p) => copyLook(src, p), 'Paste look', [docs[i]]);
  }

  function toggleSelect(id: string) {
    selectedIds = selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id];
  }

  /** Core batch operation: transform each target's params, decoding on demand
   *  so its thumbnail can be refreshed to show the result. */
  async function applyTransformToDocs(transform: (p: Params) => Params, label: string, targets: ImageDoc[]) {
    if (!targets.length) return;
    busy = true;
    batchBusy = true;
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      status = `Applying to ${i + 1}/${targets.length}…`;
      const dec = await decodeIfNeeded(t); // also runs auto on first decode
      t.history.push({ params: cloneParams(t.params), crop: cloneCrop(t.crop), label });
      if (t.history.length > 80) t.history.shift();
      t.future = [];
      t.params = transform(t.params);
      if (dec && engine) {
        engine.setImage(dec);
        updateThumb(t);
      }
    }
    if (doc && decodedCache.has(doc.id) && engine) engine.setImage(decodedCache.get(doc.id)!);
    decodeTick++;
    busy = false;
    batchBusy = false;
    status = `${label} → ${targets.length} image(s)`;
  }

  function selectedDocs(): ImageDoc[] {
    return docs.filter((d) => selectedIds.includes(d.id));
  }

  /** Pure preset application (used for both the active image and batches). */
  function presetParams(p: Params, pr: Preset): Params {
    return {
      ...p,
      contrast: pr.contrast,
      saturation: pr.saturation,
      temp: pr.temp,
      tint: pr.tint,
      gamma: [...pr.gamma] as [number, number, number],
      preset: pr.name,
    };
  }

  // ---------- gallery batch: apply film ----------
  function openFilmModal() {
    if (selectedIds.length) filmModal = true;
  }

  async function chooseFilm(name: string) {
    const pr = findPreset(name);
    const targets = selectedDocs();
    filmModal = false;
    if (pr) await applyTransformToDocs((p) => presetParams(p, pr), `Film: ${pr.name}`, targets);
    selectedIds = [];
  }

  async function galleryApplyFullLook() {
    const src = clipboard ?? doc?.params;
    const targets = selectedDocs();
    if (src) await applyTransformToDocs((p) => copyLook(src, p), 'Full look', targets);
    selectedIds = [];
  }

  /** Start picking the film base on the first selected image; the chosen base
   *  is then applied to every selected image (each re-levelled individually). */
  function startBatchBasePick() {
    const sel = selectedDocs();
    if (!sel.length) return;
    batchBaseIds = sel.map((d) => d.id);
    filmModal = false;
    galleryOpen = false;
    const idx = docs.findIndex((d) => d.id === sel[0].id);
    selectDoc(idx).then(() => startPick());
  }

  /** Apply a shared film base to several images, auto-levelling each one. */
  async function applyBaseToDocs(base: [number, number, number], targets: ImageDoc[]) {
    if (!targets.length) return;
    busy = true;
    batchBusy = true;
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      status = `Setting film base ${i + 1}/${targets.length}…`;
      const dec = await decodeIfNeeded(t);
      if (!dec) continue;
      const a = estimateAuto(dec, base);
      t.history.push({ params: cloneParams(t.params), crop: cloneCrop(t.crop), label: 'Film base' });
      if (t.history.length > 80) t.history.shift();
      t.future = [];
      t.params.filmBase = a.filmBase;
      t.params.blackPoint = a.black;
      t.params.whitePoint = a.white;
      t.params.exposure = a.exposure;
      if (engine) {
        engine.setImage(dec);
        updateThumb(t);
      }
    }
    if (doc && decodedCache.has(doc.id) && engine) engine.setImage(decodedCache.get(doc.id)!);
    decodeTick++;
    busy = false;
    batchBusy = false;
    status = `Applied film base to ${targets.length + 1} image(s)`;
  }

  function openFromGallery(i: number) {
    galleryOpen = false;
    selectDoc(i);
  }

  // ---------- rendering ----------
  function draw() {
    const d = doc;
    if (!engine || !d || !decodedCache.has(d.id) || !stage) return;
    const negative = viewMode === 'negative' || pickingBase;
    const params = showingOriginal ? baseline(d.params) : d.params;
    engine.render(params, negative ? 1 : 0);

    let crop;
    if (pickingBase) crop = defaultCrop(); // full unrotated negative — base is at the rebate
    else if (pickingWB) crop = d.crop; // keep the current rotation/crop while picking WB
    else if (cropMode) crop = { ...d.crop, enabled: false }; // show full straightened, overlay does the crop
    else crop = d.crop;

    const out = composite(engine.canvas, crop, PREVIEW_MAX);
    drawToStage(out);
  }

  function drawToStage(out: HTMLCanvasElement) {
    if (!stage || !viewerEl) return;
    stage.width = out.width;
    stage.height = out.height;
    stage.getContext('2d')!.drawImage(out, 0, 0);
    const box = viewerEl.getBoundingClientRect();
    const pad = 48;
    const fit = Math.min((box.width - pad) / out.width, (box.height - pad) / out.height);
    dispW = Math.max(1, Math.round(out.width * fit));
    dispH = Math.max(1, Math.round(out.height * fit));
  }

  function baseline(p: Params): Params {
    return { ...cloneParams(p), exposure: 0, contrast: 0, saturation: 1, temp: 0, tint: 0, gamma: [1, 1, 1] };
  }

  // ---------- export ----------
  function triggerDownload(href: string, name: string) {
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    a.click();
  }

  function outName(d: ImageDoc, ext: string) {
    return d.name.replace(/\.[^.]+$/, '') + '-positive.' + ext;
  }

  async function renderFull(d: ImageDoc): Promise<HTMLCanvasElement | undefined> {
    const dec = await ensureDecoded(d);
    if (!dec || !engine) return;
    engine.setImage(dec);
    engine.render(d.params, 0);
    return composite(engine.canvas, d.crop, Infinity);
  }

  /** Encode + download one rendered canvas, embedding EXIF for JPEG. */
  async function saveCanvas(out: HTMLCanvasElement, d: ImageDoc, type: 'image/jpeg' | 'image/png', quality: number) {
    if (type === 'image/jpeg') {
      const dataUrl = insertExif(out.toDataURL('image/jpeg', quality), d.meta);
      triggerDownload(dataUrl, outName(d, 'jpg'));
    } else {
      const blob = await canvasToBlob(out, 'image/png');
      const url = URL.createObjectURL(blob);
      triggerDownload(url, outName(d, 'png'));
      URL.revokeObjectURL(url);
    }
  }

  /** JPEG export asks for quality first via a popup; PNG goes straight through. */
  function requestExport(type: 'image/jpeg' | 'image/png', all: boolean) {
    if (type === 'image/png') {
      if (all) exportAll('image/png', 1);
      else exportActive('image/png', 1);
      return;
    }
    pendingExportAll = all;
    jpegModal = true;
  }

  function confirmJpegExport() {
    jpegModal = false;
    if (pendingExportAll) exportAll('image/jpeg', jpegQuality);
    else exportActive('image/jpeg', jpegQuality);
  }

  async function exportActive(type: 'image/jpeg' | 'image/png', quality: number) {
    if (!doc) return;
    busy = true;
    status = 'Exporting…';
    try {
      const out = await renderFull(doc);
      if (out) {
        await saveCanvas(out, doc, type, quality);
        status = 'Exported ' + outName(doc, type === 'image/png' ? 'png' : 'jpg');
      }
    } catch (e) {
      status = 'Export error: ' + msg(e);
    } finally {
      busy = false;
      const dec = doc && decodedCache.get(doc.id);
      if (dec && engine) engine.setImage(dec);
      decodeTick++;
    }
  }

  async function exportAll(type: 'image/jpeg' | 'image/png', quality: number) {
    busy = true;
    batchBusy = true;
    for (let i = 0; i < docs.length; i++) {
      status = `Exporting ${i + 1}/${docs.length}…`;
      try {
        const out = await renderFull(docs[i]);
        if (out) {
          await saveCanvas(out, docs[i], type, quality);
          await new Promise((r) => setTimeout(r, 200));
        }
      } catch (e) {
        console.error(e);
      }
    }
    status = `Exported ${docs.length} image(s)`;
    busy = false;
    batchBusy = false;
    const dec = doc && decodedCache.get(doc.id);
    if (dec && engine) engine.setImage(dec);
    decodeTick++;
  }
</script>

<div class="app">
  <header>
    <h1>negativ</h1>
    <span class="tag">RAW film negative converter</span>
    <span class="status">{status}</span>
  </header>

  <div class="main">
    <!-- gallery strip -->
    <nav class="gallery" class:empty={docs.length === 0}>
      <label class="add-tile">
        <input type="file" multiple accept=".cr2,.cr3,.nef,.arw,.dng,.raf,.rw2,image/*" onchange={onFileInput} hidden />
        <span>＋</span>
        <small>Add RAW</small>
      </label>
      {#if docs.length > 1}
        <button class="grid-btn" onclick={() => (galleryOpen = true)} title="Open fullscreen gallery">⛶ Gallery</button>
      {/if}
      {#each docs as d, i (d.id)}
        <button class="thumb" class:active={i === activeIndex} onclick={() => selectDoc(i)} title={d.name}>
          {#if d.thumbUrl}
            <img src={d.thumbUrl} alt={d.name} />
          {:else}
            <div class="thumb-ph">{d.status === 'error' ? '⚠' : '…'}</div>
          {/if}
          <span class="thumb-name">{d.name}</span>
          <span class="thumb-x" role="button" tabindex="0" onclick={(e) => removeDoc(i, e)}
            onkeydown={(e) => e.key === 'Enter' && removeDoc(i, e)}>✕</span>
          {#if clipboard && i !== activeIndex}
            <span class="thumb-paste" role="button" tabindex="0" title="Paste copied settings onto this image"
              onclick={(e) => pasteToOne(i, e)} onkeydown={(e) => e.key === 'Enter' && pasteToOne(i, e)}>📌</span>
          {/if}
        </button>
      {/each}
    </nav>

    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <section
      class="viewer"
      bind:this={viewerEl}
      class:drag={dragOver}
      class:pannable={zoom > 1 && !cropMode && !pickingBase && !pickingWB}
      aria-label="Image preview"
      ondragover={(e) => { e.preventDefault(); dragOver = true; }}
      ondragleave={() => (dragOver = false)}
      ondrop={onDrop}
      onwheel={onWheel}
      onpointerdown={onViewerDown}
      onpointermove={onViewerMove}
      onpointerup={onViewerUp}
      onpointercancel={onViewerUp}
      onclick={onViewerClick}
    >
      {#if docs.length === 0}
        <label class="dropzone">
          <input type="file" multiple accept=".cr2,.cr3,.nef,.arw,.dng,.raf,.rw2,image/*" onchange={onFileInput} hidden />
          <div class="dz-inner">
            <strong>Drop RAW negatives here</strong>
            <span>or click to choose files (CR2, CR3, NEF, ARW, DNG…). You can add several.</span>
          </div>
        </label>
      {:else}
        <div
          class="stage-wrap"
          style="width:{dispW}px; height:{dispH}px; transform: translate({panX}px, {panY}px) scale({zoom});"
        >
          <canvas
            bind:this={stage}
            class:pick={pickingBase || pickingWB}
            onclick={onStageClick}
          ></canvas>
          {#if cropMode && doc}
            <CropEditor crop={doc.crop} aspect={doc.crop.aspect} onStart={() => snapshot('Crop')} />
          {/if}
        </div>
      {/if}
      {#if zoom > 1}<button class="zoom-badge" onclick={resetZoom} title="Reset zoom">{Math.round(zoom * 100)}% · reset ✕</button>{/if}
      {#if busy}<div class="overlay">⏳ {status}</div>{/if}
      {#if pickingBase}<div class="hint">Click the orange film base / unexposed border</div>{/if}
      {#if pickingWB}<div class="hint">Click something that should be neutral grey or white</div>{/if}
    </section>

    <aside class="panel" class:disabled={!doc}>
      <div class="group flip-row">
        <button
          class="switch-btn"
          role="switch"
          aria-checked={viewMode === 'negative'}
          aria-label="Toggle positive / negative view"
          onclick={toggleView}
          disabled={!doc}
        >
          <span class="knob-dot" class:neg={viewMode === 'negative'}></span>
          {viewMode === 'negative' ? 'Negative' : 'Positive'}
        </button>
        <button
          class="secondary hold"
          onpointerdown={() => (showingOriginal = true)}
          onpointerup={() => (showingOriginal = false)}
          onpointerleave={() => (showingOriginal = false)}
          disabled={!doc}
          title="Hold to see the auto conversion without your edits"
        >👁 Before</button>
      </div>

      <div class="group history-row">
        <button class="secondary" onclick={undo} disabled={!doc || !doc.history.length}>
          ↶ Undo{doc && doc.history.length ? ` (${doc.history[doc.history.length - 1].label})` : ''}
        </button>
        <button class="secondary" onclick={redo} disabled={!doc || !doc.future.length}>↷ Redo</button>
      </div>

      <div class="group">
        <h3>Auto</h3>
        <button onclick={autoSettings} disabled={!doc}>✨ Auto / Recommended</button>
        <button class="secondary" class:active={pickingBase} onclick={startPick} disabled={!doc}>🎯 Pick film base</button>
      </div>

      <div class="group">
        <h3>Crop, rotate &amp; straighten</h3>
        <div class="rotate-row">
          <button class="secondary" onclick={() => rotate90(-1)} disabled={!doc} title="Rotate 90° left">⤺ 90°</button>
          <button class="secondary" onclick={() => rotate90(1)} disabled={!doc} title="Rotate 90° right">90° ⤼</button>
        </div>
        <button class:active={cropMode} onclick={toggleCrop} disabled={!doc}>✂ {cropMode ? 'Done cropping' : 'Crop / straighten'}</button>
        {#if cropMode && doc}
          <label>Straighten <span>{doc.crop.angle.toFixed(1)}°</span>
            <input type="range" min="-45" max="45" step="0.1"
              bind:value={doc.crop.angle}
              onpointerdown={() => beginEdit('Straighten')} onchange={commitEdit} />
          </label>
          <div class="ratios">
            {#each RATIOS as r}
              <button class="ratio" class:active={doc.crop.aspect === r.v} onclick={() => setAspect(r.v)}>{r.label}</button>
            {/each}
          </div>
          <button class="secondary" onclick={resetCrop}>↺ Reset crop</button>
        {/if}
      </div>

      <div class="group">
        <h3>Film preset</h3>
        <select value={doc?.params.preset ?? 'Neutral'} onchange={(e) => applyPreset((e.target as HTMLSelectElement).value)} disabled={!doc}>
          {#each PRESETS as p}
            <option value={p.name}>{p.name}</option>
          {/each}
        </select>
      </div>

      {#if doc}
        <div class="group">
          <h3>Light</h3>
          <label>Exposure <span>{doc.params.exposure > 0 ? '+' : ''}{doc.params.exposure.toFixed(2)} EV</span>
            <input type="range" min="-4" max="4" step="0.05" bind:value={doc.params.exposure}
              onpointerdown={() => beginEdit('Exposure')} onchange={commitEdit} />
          </label>
          <label>Contrast <span>{doc.params.contrast.toFixed(2)}</span>
            <input type="range" min="-0.5" max="0.5" step="0.01" bind:value={doc.params.contrast}
              onpointerdown={() => beginEdit('Contrast')} onchange={commitEdit} />
          </label>
        </div>

        <div class="group">
          <h3>Colour</h3>
          <label class="temp">Temperature (blue ↔ warm) <span>{doc.params.temp.toFixed(2)}</span>
            <input type="range" min="-1" max="1" step="0.01" bind:value={doc.params.temp}
              onpointerdown={() => beginEdit('Temperature')} onchange={commitEdit} />
          </label>
          <label class="tint">Tint (green ↔ magenta) <span>{doc.params.tint.toFixed(2)}</span>
            <input type="range" min="-1" max="1" step="0.01" bind:value={doc.params.tint}
              onpointerdown={() => beginEdit('Tint')} onchange={commitEdit} />
          </label>
          <label>Saturation <span>{doc.params.saturation.toFixed(2)}</span>
            <input type="range" min="0" max="2" step="0.01" bind:value={doc.params.saturation}
              onpointerdown={() => beginEdit('Saturation')} onchange={commitEdit} />
          </label>
          <button class="secondary" onclick={resetAdjustments}>↺ Reset adjustments</button>
        </div>

        <div class="group">
          <h3>White balance &amp; channels</h3>
          <button class="secondary icon-btn" class:active={pickingWB} onclick={startPickWB}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
              <path d="M17.66 3c-.26 0-.51.1-.71.29l-3.12 3.12-1.93-1.91-1.41 1.41 1.42 1.42L3 16.25V21h4.75l8.92-8.92 1.42 1.42 1.41-1.41-1.92-1.92 3.12-3.12c.39-.39.39-1.02 0-1.42l-2.34-2.33c-.2-.2-.45-.29-.71-.29zM6.92 19L5 17.08l8.06-8.06 1.92 1.92L6.92 19z"/>
            </svg>
            Pick white balance
          </button>
          <label class="ch-r">Red <span>{doc.params.channelGain[0].toFixed(2)}</span>
            <input type="range" min="0.3" max="2.5" step="0.01" bind:value={doc.params.channelGain[0]}
              onpointerdown={() => beginEdit('Red channel')} onchange={commitEdit} />
          </label>
          <label class="ch-g">Green <span>{doc.params.channelGain[1].toFixed(2)}</span>
            <input type="range" min="0.3" max="2.5" step="0.01" bind:value={doc.params.channelGain[1]}
              onpointerdown={() => beginEdit('Green channel')} onchange={commitEdit} />
          </label>
          <label class="ch-b">Blue <span>{doc.params.channelGain[2].toFixed(2)}</span>
            <input type="range" min="0.3" max="2.5" step="0.01" bind:value={doc.params.channelGain[2]}
              onpointerdown={() => beginEdit('Blue channel')} onchange={commitEdit} />
          </label>
          <button class="secondary" onclick={resetChannels}>↺ Reset channels</button>
        </div>

        <div class="group">
          <h3>Copy settings</h3>
          <button class="secondary" onclick={copySettings}>📋 Copy this look</button>
          {#if clipboard}
            <p class="hint-text">
              Look copied. Paste it onto <strong>📌</strong> any thumbnail in the strip, or:
            </p>
            {#if docs.length > 1}
              <button class="secondary" onclick={pasteToAll}>📌 Paste to all {docs.length - 1} others</button>
              <button class="secondary" onclick={() => (galleryOpen = true)}>☑ Choose images to paste…</button>
            {/if}
            <button class="secondary" onclick={clearClipboard}>✕ Clear copied look</button>
          {/if}
        </div>

        <div class="group">
          <h3>Metadata (saved in JPEG)</h3>
          <span class="lbl">Date &amp; time</span>
          <div class="date-row">
            <input type="datetime-local" bind:value={doc.meta.date} />
            <button class="secondary" onclick={() => doc && (doc.meta.date = nowLocal())} title="Set to now">Now</button>
          </div>
          <button class="secondary" onclick={() => (mapOpen = true)}>📍 Pick location on map</button>
          <label>Location name
            <input type="text" placeholder="e.g. Paris, France" bind:value={doc.meta.place} />
          </label>
          <div class="latlng">
            <label>Latitude
              <input type="text" inputmode="decimal" placeholder="48.8584" bind:value={doc.meta.lat} />
            </label>
            <label>Longitude
              <input type="text" inputmode="decimal" placeholder="2.2945" bind:value={doc.meta.lng} />
            </label>
          </div>
        </div>
      {/if}

      <div class="group export">
        <h3>Export</h3>
        <button onclick={() => requestExport('image/jpeg', false)} disabled={!doc || busy}>⬇ JPEG</button>
        <button onclick={() => requestExport('image/png', false)} disabled={!doc || busy}>⬇ PNG</button>
        {#if docs.length > 1}
          <button class="secondary wide" onclick={() => requestExport('image/jpeg', true)} disabled={busy}>⬇ Export all ({docs.length}) as JPEG</button>
        {/if}
      </div>
    </aside>
  </div>

  {#if galleryOpen}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="lightbox" role="presentation" onclick={() => (galleryOpen = false)}>
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="lightbox-inner" role="presentation" onclick={(e) => e.stopPropagation()}>
        <header class="lb-head">
          <div>
            <strong>All images ({docs.length})</strong>
            <span class="lb-tip">— tick images ({selectedIds.length} selected), then apply below</span>
          </div>
          <button class="secondary" onclick={() => (galleryOpen = false)}>✕ Close</button>
        </header>
        <div class="lb-bar">
          <button class="secondary" onclick={() => (selectedIds = docs.map((d) => d.id))}>Select all</button>
          <button class="secondary" onclick={() => (selectedIds = [])}>Clear</button>
          <span class="lb-sep"></span>
          <button onclick={openFilmModal} disabled={!selectedIds.length || busy}>🎞 Apply film to {selectedIds.length}…</button>
          {#if clipboard}
            <button class="secondary" onclick={galleryApplyFullLook} disabled={!selectedIds.length || busy}>📌 Paste full look to {selectedIds.length}</button>
          {/if}
        </div>
        <div class="lb-grid">
          {#each docs as d, i (d.id)}
            <div class="lb-cell" class:active={i === activeIndex}>
              <button class="lb-thumb" onclick={() => openFromGallery(i)} title={d.name}>
                {#if d.thumbUrl}<img src={d.thumbUrl} alt={d.name} />{:else}<div class="thumb-ph">{d.status === 'error' ? '⚠' : '…'}</div>{/if}
              </button>
              <label class="lb-sel">
                <input type="checkbox" checked={selectedIds.includes(d.id)} onchange={() => toggleSelect(d.id)} />
                <span class="lb-name">{d.name}</span>
              </label>
            </div>
          {/each}
        </div>
      </div>
    </div>
  {/if}

  {#if filmModal}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="lightbox" role="presentation" onclick={() => (filmModal = false)}>
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="lightbox-inner small" role="presentation" onclick={(e) => e.stopPropagation()}>
        <header class="lb-head">
          <strong>Apply to {selectedIds.length} image(s)</strong>
          <button class="secondary" onclick={() => (filmModal = false)}>✕</button>
        </header>
        <div class="film-body">
          <p class="hint-text">Choose a film look to apply:</p>
          <div class="film-grid">
            {#each PRESETS as p}
              <button class="film-opt" onclick={() => chooseFilm(p.name)}>{p.name}</button>
            {/each}
          </div>
          <hr />
          <p class="hint-text">…or set the orange film base from the first selected negative with the picker (each image is then auto-levelled from that base — best for one roll):</p>
          <button onclick={startBatchBasePick}>🎯 Pick film base from first image…</button>
        </div>
      </div>
    </div>
  {/if}

  {#if mapOpen && doc}
    <MapPicker
      bind:lat={doc.meta.lat}
      bind:lng={doc.meta.lng}
      bind:place={doc.meta.place}
      onclose={() => (mapOpen = false)}
    />
  {/if}

  {#if jpegModal}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="lightbox" role="presentation" onclick={() => (jpegModal = false)}>
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="lightbox-inner small" role="presentation" onclick={(e) => e.stopPropagation()}>
        <header class="lb-head">
          <strong>JPEG quality{pendingExportAll ? ` — all ${docs.length}` : ''}</strong>
          <button class="secondary" onclick={() => (jpegModal = false)}>✕</button>
        </header>
        <div class="film-body">
          <label>Quality <span>{Math.round(jpegQuality * 100)}%</span>
            <input type="range" min="0.5" max="1" step="0.01" bind:value={jpegQuality} />
          </label>
          <p class="hint-text">Higher = better quality, larger file. 92% is a good default.</p>
          <button onclick={confirmJpegExport}>⬇ Export</button>
        </div>
      </div>
    </div>
  {/if}

  {#if batchBusy}
    <div class="block-overlay">
      <div class="block-box">
        <div class="spinner"></div>
        <strong>Working… please wait</strong>
        <span>{status}</span>
        <small>Don't switch images or click elsewhere until this finishes.</small>
      </div>
    </div>
  {/if}
</div>
