import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { mockApi } from './mock/api.ts'

// OPENFISH_API=http://localhost:5210 npm run dev -w web  -> use the real server instead of the mock
const target = process.env.OPENFISH_API
const rootVersion = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string }).version || '0.0.0'

export default defineConfig({
  define: {
    __OPENFISH_APP_VERSION__: JSON.stringify(rootVersion),
  },
  plugins: [react(), ...(target ? [] : [mockApi()])],
  server: {
    host: true,
    port: Number(process.env.WEB_PORT) || 5273,
    proxy: target ? { '/api': { target, changeOrigin: false }, '/files': target } : undefined,
  },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 600 },
})
