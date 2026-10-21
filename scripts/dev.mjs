import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { spawn } from 'node:child_process'
import electron from 'electron'
// Build main/preload once; restarting this process intentionally ends its PTYs.
await import('./build.mjs')
const server = await createServer({ configFile: false, root: 'src/renderer', plugins: [react()], server: { host: '127.0.0.1' } })
await server.listen()
const env = { ...process.env, ELECTRON_RENDERER_URL: server.resolvedUrls.local[0] }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(electron, ['.'], { stdio: 'inherit', env })
child.on('exit', async code => { await server.close(); process.exit(code || 0) })
