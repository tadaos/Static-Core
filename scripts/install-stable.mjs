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

// Copies into a sibling folder first and swaps by rename, so a failed copy never leaves a half-installed app. The
// previous install (.old) is kept after the swap and deleted by the next install; a run interrupted mid-swap is
// restored from it first.
// `ops` lets the tests inject failures.
export function installStable({ source, target, running = staticCoreRunning, ops = { copy: cpSync, rename: renameSync } }) {
  for (const file of [EXE, join('resources', 'cli', 'index.cjs'), join('resources', 'engine', 'index.mjs')]) {
    if (!existsSync(join(source, file))) throw new Error(`Pacote incompleto: falta ${join(source, file)}. Rode npm run pack.`)
  }
  if (resolve(source).toLowerCase() === resolve(target).toLowerCase()) throw new Error('Origem e destino são a mesma pasta')
  const refuseIfRunning = () => { if (running()) throw new Error(`${EXE} está em execução. Feche o staticCore e rode de novo.`) }
  refuseIfRunning()
  const staged = `${target}.new`, previous = `${target}.old`
  if (!existsSync(target) && existsSync(previous)) ops.rename(previous, target)
  // With the install in place, .old is the version before it: replaced now.
  if (existsSync(target)) rmSync(previous, { recursive: true, force: true })
  rmSync(staged, { recursive: true, force: true })
  ops.copy(source, staged, { recursive: true })
  refuseIfRunning()
  if (existsSync(target)) ops.rename(target, previous)
  try { ops.rename(staged, target) } catch (error) {
    // If this rollback fails too, .old survives and the next run restores it.
    if (existsSync(previous) && !existsSync(target)) ops.rename(previous, target)
    throw error
  }
  // The previous install stays as .old until the next install: if the new one does not start, renaming it back is
  // the way out (the agents that would fix it run inside this app).
  return { exe: join(target, EXE), cli: join(target, 'resources', 'cli', 'index.cjs'), previous: existsSync(previous) ? previous : null }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const { exe, cli, previous } = installStable({ source: resolve('release/win-unpacked'), target: defaultTarget() })
    console.log(`Instalado: ${exe}\nCLI dos hooks: ${cli}${previous ? `\nVersão anterior: ${previous} (para voltar: feche o app e renomeie esta pasta para ${defaultTarget()})` : ''}`)
  } catch (error) { console.error(String(error?.message ?? error)); process.exitCode = 1 }
}
