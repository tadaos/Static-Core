// Installs the packaged app (release/win-unpacked, from `npm run pack`) as the stable copy used every day, outside the
// repo: %LOCALAPPDATA%\Programs\staticCore. A fixed CLI path keeps the Codex hook hashes stable, so the user trusts the
// hooks once. `npm run pack` only writes release/ and never touches this copy. Refuses while staticCore.exe is running.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const EXE = 'staticCore.exe'
export const defaultTarget = () => join(process.env.LOCALAPPDATA, 'Programs', 'staticCore')

export function staticCoreRunning() {
  const out = execFileSync('tasklist.exe', ['/FI', `IMAGENAME eq ${EXE}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' })
  return out.toLowerCase().includes(`"${EXE.toLowerCase()}"`)
}

// Copies into a sibling folder first and swaps by rename, so a failed copy never leaves a half-installed app.
export function installStable({ source, target, running = staticCoreRunning }) {
  for (const file of [EXE, join('resources', 'cli', 'index.cjs')]) {
    if (!existsSync(join(source, file))) throw new Error(`Pacote incompleto: falta ${join(source, file)}. Rode npm run pack.`)
  }
  if (resolve(source).toLowerCase() === resolve(target).toLowerCase()) throw new Error('Origem e destino são a mesma pasta')
  if (running()) throw new Error(`${EXE} está em execução. Feche o staticCore e rode de novo.`)
  const staged = `${target}.new`, previous = `${target}.old`
  rmSync(staged, { recursive: true, force: true })
  rmSync(previous, { recursive: true, force: true })
  cpSync(source, staged, { recursive: true })
  if (existsSync(target)) renameSync(target, previous)
  try { renameSync(staged, target) } catch (error) { if (existsSync(previous)) renameSync(previous, target); throw error }
  rmSync(previous, { recursive: true, force: true })
  return { exe: join(target, EXE), cli: join(target, 'resources', 'cli', 'index.cjs') }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const { exe, cli } = installStable({ source: resolve('release/win-unpacked'), target: defaultTarget() })
    console.log(`Instalado: ${exe}\nCLI dos hooks: ${cli}`)
  } catch (error) { console.error(String(error?.message ?? error)); process.exitCode = 1 }
}
