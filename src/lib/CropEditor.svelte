<script lang="ts">
  import type { CropState } from './types';

  // crop fractions are relative to the rotated bounding box, which is exactly
  // what the stage shows while editing — so fraction == fraction of this layer.
  let { crop, aspect, onStart }: { crop: CropState; aspect: number | null; onStart: () => void } =
    $props();

  let layer = $state<HTMLDivElement>();

  type Mode = { kind: 'move' | 'resize'; edges: string } | null;
  let drag: Mode = null;
  let startPx = { x: 0, y: 0 };
  let startCrop: CropState | null = null;
  let gestureStarted = false;

  const MIN = 0.04;

  function begin(e: PointerEvent, kind: 'move' | 'resize', edges = '') {
    e.preventDefault();
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    drag = { kind, edges };
    startPx = { x: e.clientX, y: e.clientY };
    startCrop = { ...crop };
    gestureStarted = false;
  }

  function move(e: PointerEvent) {
    if (!drag || !startCrop || !layer) return;
    if (!gestureStarted) {
      onStart(); // snapshot for undo once movement begins
      gestureStarted = true;
    }
    const rect = layer.getBoundingClientRect();
    const dx = (e.clientX - startPx.x) / rect.width;
    const dy = (e.clientY - startPx.y) / rect.height;

    let { x, y, w, h } = startCrop;

    if (drag.kind === 'move') {
      x = clamp(x + dx, 0, 1 - w);
      y = clamp(y + dy, 0, 1 - h);
    } else if (aspect != null) {
      // Locked aspect: size from one driver edge, anchored to the opposite corner.
      const ar = aspect * (rect.height / rect.width); // = fracW / fracH
      const west = drag.edges.includes('w');
      const north = drag.edges.includes('n');
      const horiz = drag.edges.includes('e') || west;
      const anchorX = west ? startCrop.x + startCrop.w : startCrop.x;
      const anchorY = north ? startCrop.y + startCrop.h : startCrop.y;
      let nw = horiz ? startCrop.w + (west ? -dx : dx) : (startCrop.h + (north ? -dy : dy)) * ar;
      const maxW = west ? anchorX : 1 - anchorX;
      const maxH = north ? anchorY : 1 - anchorY;
      nw = Math.min(nw, maxW, ar * maxH);
      nw = Math.max(nw, MIN);
      const nh = nw / ar;
      w = nw;
      h = nh;
      x = west ? anchorX - w : anchorX;
      y = north ? anchorY - h : anchorY;
    } else {
      if (drag.edges.includes('w')) {
        const nx = clamp(x + dx, 0, x + w - MIN);
        w = x + w - nx;
        x = nx;
      }
      if (drag.edges.includes('e')) {
        w = clamp(w + dx, MIN, 1 - x);
      }
      if (drag.edges.includes('n')) {
        const ny = clamp(y + dy, 0, y + h - MIN);
        h = y + h - ny;
        y = ny;
      }
      if (drag.edges.includes('s')) {
        h = clamp(h + dy, MIN, 1 - y);
      }
    }
    crop.x = x;
    crop.y = y;
    crop.w = w;
    crop.h = h;
  }

  function end(e: PointerEvent) {
    if (drag) {
      try { (e.target as HTMLElement).releasePointerCapture(e.pointerId); } catch {}
    }
    drag = null;
    startCrop = null;
  }

  function clamp(v: number, lo: number, hi: number) {
    return Math.max(lo, Math.min(hi, v));
  }

  const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="crop-layer"
  bind:this={layer}
  onpointermove={move}
  onpointerup={end}
  onpointercancel={end}
>
  <!-- darkened area outside the crop -->
  <div class="shade" style="height:{crop.y * 100}%; top:0; left:0; right:0;"></div>
  <div class="shade" style="top:{(crop.y + crop.h) * 100}%; bottom:0; left:0; right:0;"></div>
  <div class="shade" style="top:{crop.y * 100}%; height:{crop.h * 100}%; left:0; width:{crop.x * 100}%;"></div>
  <div class="shade" style="top:{crop.y * 100}%; height:{crop.h * 100}%; left:{(crop.x + crop.w) * 100}%; right:0;"></div>

  <!-- crop rectangle -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="rect"
    style="left:{crop.x * 100}%; top:{crop.y * 100}%; width:{crop.w * 100}%; height:{crop.h * 100}%;"
    onpointerdown={(e) => begin(e, 'move')}
  >
    <div class="thirds"></div>
    {#each handles as h}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="handle {h}"
        onpointerdown={(e) => begin(e, 'resize', h)}
      ></div>
    {/each}
  </div>
</div>
