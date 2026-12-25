import { rmSync } from 'node:fs'

// For tests: on Windows a file closed a moment ago (or one an indexer is reading) still makes the removal of its folder
// fail with ENOTEMPTY or EBUSY, so it is tried again.
export const removeTemp = (path: string) => rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
