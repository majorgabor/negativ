<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import L from 'leaflet';
  import 'leaflet/dist/leaflet.css';

  let {
    lat = $bindable(),
    lng = $bindable(),
    place = $bindable(),
    onclose,
  }: {
    lat: string;
    lng: string;
    place: string;
    onclose: () => void;
  } = $props();

  let el = $state<HTMLDivElement>();
  let map: L.Map | undefined;
  let marker: L.Marker | undefined;
  let geocoding = $state(false);

  const pin = L.divIcon({ className: 'map-pin', html: '📍', iconSize: [26, 26], iconAnchor: [13, 24] });

  function setPoint(la: number, lo: number, reverse = true) {
    lat = la.toFixed(6);
    lng = lo.toFixed(6);
    if (marker) marker.setLatLng([la, lo]);
    else if (map) marker = L.marker([la, lo], { icon: pin }).addTo(map);
    if (reverse) reverseGeocode(la, lo);
  }

  async function reverseGeocode(la: number, lo: number) {
    geocoding = true;
    try {
      const r = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&zoom=14&lat=${la}&lon=${lo}`,
        { headers: { Accept: 'application/json' } },
      );
      const j = await r.json();
      if (j?.display_name) {
        // Keep it concise: first 3 comma-separated parts.
        place = String(j.display_name).split(',').slice(0, 3).join(',').trim();
      }
    } catch {
      /* offline / rate-limited — leave place as is */
    } finally {
      geocoding = false;
    }
  }

  onMount(() => {
    if (!el) return;
    const la = parseFloat(lat);
    const lo = parseFloat(lng);
    const hasPoint = Number.isFinite(la) && Number.isFinite(lo);
    const center: [number, number] = hasPoint ? [la, lo] : [20, 0];
    map = L.map(el).setView(center, hasPoint ? 13 : 2);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© OpenStreetMap contributors',
    }).addTo(map);
    if (hasPoint) marker = L.marker(center, { icon: pin }).addTo(map);
    map.on('click', (e: L.LeafletMouseEvent) => setPoint(e.latlng.lat, e.latlng.lng));
    // The modal animates in; make sure Leaflet measures the final size.
    requestAnimationFrame(() => map?.invalidateSize());
  });

  onDestroy(() => map?.remove());
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="lightbox" role="presentation" onclick={onclose}>
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="lightbox-inner map-inner" role="presentation" onclick={(e) => e.stopPropagation()}>
    <header class="lb-head">
      <strong>Pick location {geocoding ? '· looking up name…' : ''}</strong>
      <button onclick={onclose}>Done</button>
    </header>
    <div class="map-canvas" bind:this={el}></div>
    <div class="map-foot">
      <span>{lat && lng ? `${lat}, ${lng}` : 'Click the map to drop a pin'}</span>
      {#if place}<span class="map-place">{place}</span>{/if}
    </div>
  </div>
</div>
