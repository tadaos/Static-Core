import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { builtinModules } from 'node:module'
import { existsSync, copyFileSync, cpSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
const external = ['electron', 'node-pty', '@xterm/headless', '@xterm/addon-serialize', ...builtinModules, ...builtinModules.map(name => `node:${name}`)]
for (const part of ['main', 'preload', 'cli']) {
  await build({ configFile: false, build: { target: 'node24', outDir: `out/${part}`, lib: { entry: `src/${part}/index.ts`, formats: ['cjs'], fileName: () => 'index.cjs' }, rollupOptions: { external } } })
}
copyFileSync('src/main/pipe-acl.ps1','out/main/pipe-acl.ps1')
copyFileSync('src/cli/pipe-client.ps1','out/cli/pipe-client.ps1')
writeFileSync('out/cli/stcore.cmd', '@echo off\r\nnode "%~dp0index.cjs" %*\r\n')
await build({ configFile: false, root: 'src/renderer', base: './', plugins: [react()], build: { outDir: '../../out/renderer', emptyOutDir: true } })
// The File card's viewer (contrato 6.6): its own page, served by main from out/file-viewer inside the isolated guest,
// with pdf.js's worker bundled and its cmaps, standard fonts, color profile and image decoders as local files
// (quickjs is left out: scripting is off).
await build({ configFile: false, root: 'src/file-viewer', base: './', build: { outDir: '../../out/file-viewer', emptyOutDir: true, target: 'chrome140', assetsInlineLimit: 0 } })
const pdfjs = 'node_modules/pdfjs-dist'
for (const folder of ['cmaps', 'standard_fonts', 'iccs']) cpSync(`${pdfjs}/${folder}`, `out/file-viewer/pdfjs/${folder}`, { recursive: true })
mkdirSync('out/file-viewer/pdfjs/wasm', { recursive: true })
for (const name of readdirSync(`${pdfjs}/wasm`).filter(name => !name.startsWith('quickjs') && !/^LICENSE_.*QUICKJS/.test(name))) copyFileSync(`${pdfjs}/wasm/${name}`, `out/file-viewer/pdfjs/wasm/${name}`)
copyFileSync(`${pdfjs}/LICENSE`, 'out/file-viewer/pdfjs/LICENSE')
// SheetJS Community Edition (F6, XLSX grid; Apache 2.0): bundled in the viewer's worker only, its license beside it.
mkdirSync('out/file-viewer/sheetjs', { recursive: true })
copyFileSync('node_modules/xlsx/LICENSE', 'out/file-viewer/sheetjs/LICENSE')
// Hidden text-only extractor. It needs the worker, CMaps and standard fonts.
await build({ configFile: false, root: 'src/file-extractor', base: './', build: { outDir: '../../out/file-extractor', emptyOutDir: true, target: 'chrome140', assetsInlineLimit: 0 } })
for (const folder of ['cmaps', 'standard_fonts']) cpSync(`${pdfjs}/${folder}`, `out/file-extractor/pdfjs/${folder}`, { recursive: true })
copyFileSync(`${pdfjs}/LICENSE`, 'out/file-extractor/pdfjs/LICENSE')
copyFileSync('node_modules/sax/LICENSE.md', 'out/file-extractor/SAX-LICENSE')
if (['main/index.cjs', 'renderer/index.html', 'file-viewer/index.html', 'file-extractor/index.html'].some(file => !existsSync('out/' + file))) throw new Error('Build incompleto')
