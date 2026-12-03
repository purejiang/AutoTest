import { fileURLToPath, URL } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

// 单测只覆盖纯逻辑 / composable / 共享组件；不需要连后端，也不加载真实浏览器。
// app 版本等编译期常量在测试里给固定值，避免组件测试依赖 git/时间。
export default defineConfig({
  plugins: [vue()],
  define: {
    __APP_VERSION__: JSON.stringify('test'),
    __APP_COMMIT__: JSON.stringify('test'),
    __APP_BUILD_TIME__: JSON.stringify('2026-01-01T00:00:00.000Z'),
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'happy-dom',
    // happy-dom 的创建是单测主要耗时（默认每文件一次，约 55% 时间）。
    // vmThreads 保留 per-file 隔离但复用环境：实测 65.8s -> 9.6s，253 用例全过。
    pool: 'vmThreads',
    include: ['src/**/*.test.ts'],
    restoreMocks: true,
    unstubGlobals: true,
  },
})
