import { execFile } from 'node:child_process'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { ResourceSample, ResourceUsage } from '../../packages/protocol/resources'

// created: FILETIME; cpu: kernel + user time so far, both in 100 ns.
export type ProcessRow = { pid: number; parent: number; created: number; cpu: number; bytes: number }
export type ProcessTable = { at: number; rows: Map<number, ProcessRow> }
// roots: a terminal's shell (its whole tree counts); pids: the renderer processes of a page.
export type CardProcesses = { id: string; title: string; type: string; conversations?: { id: string; pids: number[] }[]; roots: number[]; pids: number[] }
export type WorkspaceProcesses = { id: string; name: string; cards: CardProcesses[] }

export function parseProcesses(text: string): Map<number, ProcessRow> {
  const rows = new Map<number, ProcessRow>()
  for (const line of text.split(/\r?\n/)) {
    const [pid, parent, created, cpu, bytes] = line.split(',').map(Number)
    if (line && [pid, parent, created, cpu, bytes].every(Number.isFinite)) rows.set(pid, { pid, parent, created, cpu, bytes })
  }
  return rows
}

// A parent's pid may have been reused after it ended: a child is never older than its real parent.
export function processTree(rows: Map<number, ProcessRow>, roots: number[]): Set<number> {
  const children = new Map<number, ProcessRow[]>()
  for (const row of rows.values()) children.set(row.parent, [...children.get(row.parent) ?? [], row])
  const found = new Set<number>(), waiting = roots.filter(pid => rows.has(pid))
  for (let pid = waiting.pop(); pid !== undefined; pid = waiting.pop()) {
    if (found.has(pid)) continue
    found.add(pid)
    for (const child of children.get(pid) ?? []) if (child.created >= rows.get(pid)!.created) waiting.push(child.pid)
  }
  return found
}

export function processUsage(pids: Iterable<number>, now: ProcessTable, before: ProcessTable | null, cores: number): ResourceUsage {
  let bytes = 0, spent = 0
  for (const pid of pids) {
    const row = now.rows.get(pid)
    if (!row) continue
    const old = before?.rows.get(pid)
    bytes += row.bytes
    // A process born since the previous sample spent all its time in between.
    spent += row.cpu - (old?.created === row.created ? old.cpu : 0)
  }
  return { bytes, cpu: before && now.at > before.at ? Math.min(100, spent / 1e4 / (now.at - before.at) / cores * 100) : null }
}

export function summarize(input: { now: ProcessTable; before: ProcessTable | null; cores: number; main: number; renderer: number; workspaces: WorkspaceProcesses[] }): ResourceSample {
  const { now, before, cores, main, renderer } = input
  const usage = (pids: Iterable<number>) => processUsage(pids, now, before, cores)
  const owners = new Map<number, number>()
  const workspaces = input.workspaces.map(workspace => ({ ...workspace, cards: workspace.cards.map(({ roots, pids, ...card }) => {
    // A page that runs inside the window's own process is the interface's, not the card's.
    const own = new Set([...processTree(now.rows, roots), ...pids.filter(pid => now.rows.has(pid) && pid !== renderer)])
    for (const pid of own) owners.set(pid, (owners.get(pid) ?? 0) + 1)
    return { ...card, own }
  }) }))
  // A process shared by several cards counts once in each sum.
  const app = processTree(now.rows, [main]), cards = new Set(owners.keys())
  return {
    total: usage(new Set([...app, ...cards])), main: usage([main]), renderer: usage([renderer]),
    other: usage([...app].filter(pid => pid !== main && pid !== renderer && !cards.has(pid))),
    workspaces: workspaces.map(({ id, name, cards }) => ({
      id, name, usage: usage(new Set(cards.flatMap(card => [...card.own]))),
      cards: cards.map(({ own, conversations, ...card }) => ({ ...card, ...(conversations ? { conversations: conversations.map(each => ({ ...each, usage: usage(processTree(now.rows, each.pids)) })) } : {}), pids: [...own], usage: own.size ? usage(own) : null, shared: [...own].some(pid => owners.get(pid)! > 1) }))
    }))
  }
}

// One query for every process of the machine, whatever the number of cards; the query's own process is left out.
const QUERY = `Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId,CreationDate,KernelModeTime,UserModeTime,PrivatePageCount FROM Win32_Process' | ForEach-Object {
  if ($_.ProcessId -ne $PID -and $_.ParentProcessId -ne $PID) { '{0},{1},{2},{3},{4}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }), ($_.KernelModeTime + $_.UserModeTime), $_.PrivatePageCount } }`
export function readProcesses(): Promise<ProcessTable> {
  if (process.platform !== 'win32') return Promise.reject(new Error('O medidor de recursos só funciona no Windows.'))
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise((resolve, reject) => {
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', QUERY], { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      const rows = parseProcesses(stdout)
      if (error || !rows.size) reject(new Error('Não foi possível ler os processos do Windows.'))
      else resolve({ at: performance.now(), rows })
    })
  })
}

// A sample older than this (the panel was closed meanwhile) says nothing about the CPU now.
const STALE = 15_000
export class ResourceMeter {
  private last: ProcessTable | null = null
  private reading: Promise<{ now: ProcessTable; before: ProcessTable | null; cores: number }> | null = null
  constructor(private read = readProcesses, private cores = cpus().length) {}
  // Callers at the same time share one query.
  sample() {
    return this.reading ??= this.read().then(now => {
      const before = this.last && now.at - this.last.at <= STALE ? this.last : null
      this.last = now
      return { now, before, cores: this.cores }
    }).finally(() => { this.reading = null })
  }
}
