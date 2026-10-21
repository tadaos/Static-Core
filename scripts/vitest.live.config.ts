// Live suites that start real, paid agent sessions. Never part of `npm test`; run only with the user's explicit OK.
import { defineConfig } from 'vitest/config'
export default defineConfig({ test: { include: ['scripts/**/*.live.test.ts'], environment: 'node', testTimeout: 600000, hookTimeout: 60000 } })
