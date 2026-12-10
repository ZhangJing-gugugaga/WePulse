import { defineConfig } from 'vite';

// Tauri 侧通过 `tauri dev` 启动时会把前端指向本 dev server（tauri.conf.json 的 devUrl）。
// 纯浏览器下 `npm run dev` 同样可用，全部数据走 src/mock/data.js。
export default defineConfig({
  server: {
    port: 5173,
    strictPort: false,
    host: '127.0.0.1',
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 700,
  },
});
