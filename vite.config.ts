import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

/**
 * Web 侧构建配置。
 *
 * 约束（与 docs/IMPLEMENTATION-DESIGN.md 1.2 / 2.1 一致）：
 * - 固定端口 5173 并开启 strictPort，Tauri `devUrl` 才能稳定命中；
 * - `clearScreen: false`，保留 Rust 侧日志；
 * - `build.target: 'chrome110'`，对齐 WebView2 常见内核下限；
 * - 别名 `@/` → `src/`。
 *
 * `npm run mock` 走 `--mode mock`：本机为 Windows（npm 脚本由 cmd.exe 执行），
 * 不能使用 `VITE_USE_MOCK=1 vite` 这种 POSIX 前置赋值写法，
 * 因此在这里按 mode 注入 `import.meta.env.VITE_USE_MOCK = '1'`，效果等价且跨平台。
 */
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  clearScreen: false,
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  define: {
    'import.meta.env.VITE_USE_MOCK': JSON.stringify(mode === 'mock' ? '1' : '0'),
  },
  server: {
    port: 5173,
    strictPort: true,
    host: '127.0.0.1',
    watch: {
      // Rust 侧由 cargo 自己监听，避免 Vite 反复重载
      ignored: ['**/src-tauri/**'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    target: 'chrome110',
    // Vite 8 已切到 rolldown/oxc，`minify: 'esbuild'` 需要单独安装 esbuild（已实测报错），
    // 因此这里显式走 oxc，不引入额外原生依赖。
    minify: 'oxc',
    sourcemap: false,
    outDir: 'dist',
    emptyOutDir: true,
  },
}));
