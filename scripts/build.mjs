import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { builtinModules } from 'node:module'
import { existsSync } from 'node:fs'
const external = ['electron', 'node-pty', '@xterm/headless', '@xterm/addon-serialize', ...builtinModules, ...builtinModules.map(name => `node:${name}`)]
for (const part of ['main', 'preload']) {
  await build({ configFile: false, build: { target: 'node24', outDir: `out/${part}`, lib: { entry: `src/${part}/index.ts`, formats: ['cjs'], fileName: () => 'index.cjs' }, rollupOptions: { external } } })
}
await build({ configFile: false, root: 'src/renderer', base: './', plugins: [react()], build: { outDir: '../../out/renderer', emptyOutDir: true } })
if (!existsSync('out/main/index.cjs') || !existsSync('out/renderer/index.html')) throw new Error('Build incompleto')
