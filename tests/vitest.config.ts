/**
 * Vitest 配置（test-qa 专属）：协议层单测脱离 Tauri 运行时独立运行（ARCH §8）。
 * - alias 对齐 vite.config.ts 的 `@` → `./src`；
 * - node 环境（单测不进浏览器）；include 仅 tests/unit，避免误扫 fixture/e2e。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import pkg from '../package.json' with { type: 'json' };

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export default defineConfig({
  // 与 vite.config.ts 同源注入 __APP_VERSION__（单测执行到版本号消费点不缺宏）
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  resolve: {
    alias: {
      '@': path.resolve(rootDir, './src'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.spec.ts'],
    // 语言锁：Node 的 navigator.language 跟随宿主区域（CI=en-US），文案断言会假失败
    setupFiles: [path.resolve(rootDir, './tests/setup.ts')],
    // 重连退避/心跳用真实定时器，整体超时放宽
    testTimeout: 20000,
    hookTimeout: 20000,
    // 串行执行：node:sqlite 内存库与全局状态互不干扰，也便于阅读输出
    // （Vitest 4+ 移除了 poolOptions.forks.singleFork，串行由 fileParallelism 保证）
    pool: 'forks',
    fileParallelism: false,
  },
});
