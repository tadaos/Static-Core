import { defineConfig } from 'vitest/config'
const hookProcess = 'src/main/codex-hook-process.test.ts'
export default defineConfig({ test: { projects: [
  { test: { name: 'suite', include: ['src/**/*.test.ts', 'packages/**/*.test.ts', 'scripts/**/*.test.mjs'], exclude: [hookProcess], environment: 'node', sequence: { groupOrder: 0 } } },
  // This test starts nested PowerShell/Node processes against a real pipe. Run
  // after other workers drain: their startup load must not consume the hook's
  // real production RPC deadline. sequential alone only orders tests in a file.
  { test: { name: 'codex-hook-process', include: [hookProcess], environment: 'node', fileParallelism: false, sequence: { groupOrder: 1 } } }
] } })
