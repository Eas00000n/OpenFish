import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { mockApi } from './mock/api.ts'

// OPENFISH_API=http://localhost:5210 npm run dev -w web  -> use the real server instead of the mock
const target = process.env.OPENFISH_API

export default defineConfig({
  plugins: [react(), ...(target ? [] : [mockApi()])],
  server: {
    host: true,
    port: Number(process.env.WEB_PORT) || 5273,
    proxy: target ? { '/api': { target, changeOrigin: false }, '/files': target } : undefined,
  },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 600 },
})
