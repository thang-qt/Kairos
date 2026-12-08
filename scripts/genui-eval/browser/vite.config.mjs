import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'

export default {
  resolve: {
    alias: { '@': fileURLToPath(new URL('../../../src', import.meta.url)) },
  },
  plugins: [tailwindcss(), react()],
  optimizeDeps: { entries: ['scripts/genui-eval/browser/index.html'] },
  cacheDir: 'node_modules/.vite-genui-eval',
  server: { watch: null },
  logLevel: 'error',
}
