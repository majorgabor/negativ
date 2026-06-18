import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'

// https://vite.dev/config/
export default defineConfig({
  plugins: [svelte()],
  // libraw-wasm ships its own module worker + .wasm and resolves them via
  // `new URL(..., import.meta.url)`. Excluding it from dep pre-bundling keeps
  // that relative resolution intact so the worker can find libraw.wasm.
  optimizeDeps: {
    exclude: ['libraw-wasm'],
  },
  worker: {
    format: 'es',
  },
})
