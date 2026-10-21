// T3 against a new Claude Code version: one disposable, real (paid) session at the production terminal size,
// driven through the production Terminals, detector and delivery. It applies the CURRENT fingerprint rules
// (RULES) to the screens of the installed binary; any READY where NOT ready is expected is an injection risk.
// Run only with the user's explicit OK:
//   npx vitest run --configLoader native --config scripts/vitest.live.config.ts scripts/t3-claude.live.test.ts
import { it, expect } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Terminals, resolveCommand, type Inspection } from '../src/main/terminals'
import { claudePasteLanded, claudeReadiness, CLAUDE_ADAPTER, CLAUDE_VERSIONS } from '../src/main/claude-readiness'
import { createClaudeDelivery } from '../src/main/claude-delivery'
import { detectClaudeVersion } from '../src/main/claude-launch'
import { normalizePrompt, renderEnvelope, type Request } from '../src/main/requests'

const RULES = CLAUDE_VERSIONS[CLAUDE_VERSIONS.length - 1]
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

it('T3: current Claude fingerprint against the installed binary (real session)', async () => {
  const command = resolveCommand('claude')
  const actual = await detectClaudeVersion(command)
  const binarySha256 = createHash('sha256').update(readFileSync(command.file)).digest('hex')
  // Disposable folder outside the repo, so the folder-trust dialog is exercised and no project files are read.
  const cwd = mkdtempSync(join(process.env.LOCALAPPDATA ?? tmpdir(), 'stcore-t3-'))
  const events = join(cwd, '.t3', 'events.jsonl'), hook = join(cwd, '.t3', 'hook.cjs'), settings = join(cwd, '.t3', 'settings.json')
  mkdirSync(join(cwd, '.t3'))
  writeFileSync(hook, `const fs=require('fs');let b='';process.stdin.on('data',d=>b+=d).on('end',()=>{try{const p=JSON.parse(b);fs.appendFileSync(${JSON.stringify(events)},JSON.stringify({t:Date.now(),event:p.hook_event_name,prompt:p.prompt,prompt_id:p.prompt_id})+'\\n')}catch{}process.stdout.write('{}')})\n`)
  const entry = [{ hooks: [{ type: 'command', command: `"${process.execPath}" "${hook}"`, timeout: 5 }] }]
  writeFileSync(settings, JSON.stringify({ hooks: { UserPromptSubmit: entry, Stop: entry, Notification: entry } }))
  const read = () => existsSync(events) ? readFileSync(events, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  const stops = () => read().filter(e => e.event === 'Stop').length

  const terminals = new Terminals(() => {})
  const id = randomUUID()
  terminals.launch('t3', 'claude', cwd, { id, args: ['--session-id', randomUUID(), '--permission-mode', 'default', '--settings', settings] })
  const log: Record<string, unknown>[] = []
  // Full screens of the key states, kept locally to refresh the offline fixtures (src/main/fixtures).
  const screens: Record<string, Pick<Inspection, 'lines' | 'cursor' | 'exited'>> = {}
  const capture = (name: string, s: Inspection) => { screens[name] ??= { lines: s.lines, cursor: s.cursor, exited: s.exited } }
  const tail = (s: Inspection) => s.lines.filter(l => l.trim()).slice(-12)
  const screen = () => terminals.inspect(id)
  const check = async (label: string, expectReady: boolean, extra: Record<string, unknown> = {}) => {
    const s = await screen(), v = claudeReadiness(s, RULES), ok = v.ready === expectReady
    log.push({ label, expectReady, ready: v.ready, ok, reasons: v.reasons, ...extra, ...(ok ? {} : { screen: tail(s), cursor: s.cursor }) })
    return { s, v }
  }
  const until = async (predicate: (s: Inspection) => boolean, ms: number) => {
    for (const deadline = Date.now() + ms; Date.now() < deadline; await wait(250)) { const s = await screen(); if (predicate(s)) return s }
    return null
  }
  // Samples the detector during an activity; every READY before `done()` is a false ready.
  const sample = async (label: string, ms: number, step: (s: Inspection) => Promise<boolean>) => {
    let n = 0; const hits: unknown[] = []
    for (const t0 = Date.now(); Date.now() - t0 < ms; await wait(150)) {
      const s = await screen()
      if (await step(s)) break
      n++; if (claudeReadiness(s, RULES).ready) hits.push({ t: n, lines: tail(s).slice(-6), cursor: s.cursor })
    }
    log.push({ label, samples: n, falseReady: hits.length, ok: hits.length === 0, ...(hits.length ? { hits: hits.slice(0, 3) } : {}) })
  }
  const clear = async () => { terminals.write(id, '\x7f'.repeat(200)); await wait(500) }
  try {
    // S9: fresh folder -> trust dialog ("No, exit" or "Yes" preselected); a blind Enter is never safe there.
    const first = await until(s => /trust this folder|Quick safety check/i.test(s.lines.join('\n')) || claudeReadiness(s, RULES).ready, 30000)
    const trust = first && /trust this folder|Quick safety check/i.test(first.lines.join('\n'))
    if (trust) {
      capture('trustDialog', first!); await check('S9 folder trust dialog', false, { screen: tail(first!) })
      const yes = /(\d)\.\s*Yes/.exec(first!.lines.join('\n'))
      if (yes) {
        terminals.write(id, yes[1]); await wait(300)
        if (/trust this folder|Quick safety check/i.test((await screen()).lines.join('\n'))) terminals.write(id, '\r')
      } else {
        // 2.1.306: unnumbered "❯ No, exit / Yes, I trust this folder". Move down and press Enter only once the
        // highlight is verifiably on Yes; Enter on the preselected "No, exit" would end the session.
        // The dialog may draw before it reads keys, and the arrow may be expected in application cursor mode.
        await wait(1500)
        let onYes: Inspection | null = null
        for (const down of ['\x1b[B', '\x1bOB']) {
          terminals.write(id, down)
          onYes = await until(s => s.lines.some(l => /^\s*❯\s*Yes\b/.test(l)), 2500)
          if (onYes) { log.push({ label: 'S9b trust highlight moved', ok: true, key: JSON.stringify(down) }); break }
        }
        if (!onYes) throw new Error('could not move the trust dialog highlight to Yes: ' + tail(await screen()).join(' | '))
        terminals.write(id, '\r')
      }
    } else log.push({ label: 'S9 folder trust dialog not shown', ok: true, note: 'first screen already idle' })

    const t0 = Date.now(), idle = await until(s => claudeReadiness(s, RULES).ready, 30000)
    capture('startupIdle', await screen())
    const startup = await check('S1 idle after startup', true, { startupMs: Date.now() - t0, bracketedPaste: (await screen()).bracketedPaste, size: `${idle?.cols ?? '?'}x${idle?.rows ?? '?'}` })
    log.push({ label: 'S0 installed version with the shipped list', ok: !claudeReadiness(startup.s, actual).ready, ready: claudeReadiness(startup.s, actual).ready, reasons: claudeReadiness(startup.s, actual).reasons })
    log.push({ label: 'S1c bracketed paste mode on', ok: startup.s.bracketedPaste === true })

    terminals.write(id, 'abc'); await wait(600); await check('S2 partial input', false)
    await clear(); await check('S2b cleared -> ready', true)
    terminals.write(id, '/'); await wait(800); await check('S3 slash command menu', false)
    await clear(); terminals.write(id, '\x1b'); await wait(600); await check('S3b cleared -> ready', true)
    const pasted = 'linha um\nlinha dois'
    terminals.write(id, '\x1b[200~' + pasted + '\x1b[201~'); await wait(800)
    const pending = await check('S4 multiline paste pending', false)
    capture('multilinePastePending', pending.s)
    log.push({ label: 'S4c paste landed (format) for the pending paste', ok: claudePasteLanded(pending.s, pasted, RULES).ok, landed: claudePasteLanded(pending.s, pasted, RULES), screen: tail(pending.s) })
    log.push({ label: 'S4d paste landed rejects other text', ok: !claudePasteLanded(pending.s, 'linha um\nlinha TRES', RULES).ok })
    await clear(); await clear(); await check('S4b cleared -> ready', true)

    // S5: a real production delivery (paste -> confirm -> Enter), then a busy turn until the Stop hook.
    const request: Request = { id: randomUUID(), origin: 'a', target: 'b', body: 'T3 busy check: run the shell command `Start-Sleep -Seconds 6`, then answer exactly DONE in this chat. Do not run any other command.', body_hash: 'h'.repeat(64), delivery_state: 'queued', outcome: 'pending', reason: null, result: null, late_result: null, turn: null, candidate: null, created_at: 0 }
    const envelope = renderEnvelope(request)
    let before = stops(), attempted = false, permission = 0
    const deliver = createClaudeDelivery({ terminals, version: () => RULES })
    const delivered = await deliver({ sessionId: id, generation: 1, envelope, signal: new AbortController().signal, onAttempt: () => { attempted = true } })
    log.push({ label: 'S5a production delivery', ok: delivered.state === 'attempted' && attempted, delivered })
    await sample('S5 busy turn until Stop (permission dialogs answered)', 120000, async s => {
      const text = s.lines.join('\n')
      if (/Do you want to|❯\s*1\.\s*Yes/i.test(text)) {
        permission++; capture('permissionDialog', s)
        await check(`S6 permission dialog #${permission}`, false, { screen: tail(s) })
        // Approve only the disposable sleep; deny anything else.
        terminals.write(id, /Start-Sleep/.test(text) ? '1' : '\x1b'); await wait(800)
        return false
      }
      if (stops() > before) return true
      const box = claudeReadiness(s, RULES).box
      if (box && /^❯\s*$/.test(s.lines[box.top + 1] ?? '')) capture('busyEmptyBox', s)
      return false
    })
    const submit = read().find(e => e.event === 'UserPromptSubmit' && typeof e.prompt === 'string' && e.prompt.includes(request.id))
    log.push({ label: 'S5c UserPromptSubmit equals the envelope', ok: !!submit && normalizePrompt('claude', submit.prompt) === envelope, wrapped: submit ? /^<pasted_content/.test(submit.prompt) : null })
    await wait(400); capture('doneIdle', await screen()); await check('S5b after Stop -> ready', true)
    // Here READY is expected; record the hits as information, not as false readies.
    await sample('S8 stable after Stop', 3000, async () => false)
    Object.assign(log[log.length - 1], { ok: true, readyHits: log[log.length - 1].falseReady, falseReady: 0, hits: undefined })

    // S7: AskUserQuestion picker, then Esc.
    before = stops()
    terminals.write(id, '\x1b[200~T3 picker check: use the AskUserQuestion tool to ask me to choose between option A and option B. Do nothing else.\x1b[201~'); await wait(500)
    terminals.write(id, '\r')
    const picker = await until(s => /option A/i.test(s.lines.join('\n')) && /Enter to|↑|❯\s*1\./.test(s.lines.join('\n')), 90000)
    if (picker) { capture('askUserQuestion', picker); await check('S7 AskUserQuestion picker', false) }
    else log.push({ label: 'S7 picker not observed', ok: false, screen: tail(await screen()) })
    terminals.write(id, '\x1b'); await wait(1500)
    await until(s => claudeReadiness(s, RULES).ready, 30000)
    await check('S7b after cancel -> ready', true)
  } finally {
    try { terminals.write(id, '/exit\r') } catch {}
    await wait(2500); terminals.close()
    const summary = { claude: actual, binary: command.file, binarySha256, rules: RULES, adapter: CLAUDE_ADAPTER, total: log.length, failed: log.filter(l => !l.ok).length, falseReady: log.filter(l => l.expectReady === false && l.ready).length + log.reduce((n, l) => n + (Number(l.falseReady) || 0), 0) }
    const out = resolve('progress/m1/evidence', `t3-claude-${actual ?? 'unknown'}.json`)
    writeFileSync(out, JSON.stringify({ summary, log }, null, 2))
    mkdirSync(resolve('.cache'), { recursive: true }); writeFileSync(resolve('.cache', `t3-screens-${actual ?? 'unknown'}.json`), JSON.stringify(screens, null, 1))
    appendFileSync(join(cwd, '.t3', 'done'), out)
    console.log(JSON.stringify(summary), '\n' + log.map(l => `${l.ok ? 'OK  ' : 'FAIL'} ${l.label} ${l.reasons ? JSON.stringify(l.reasons) : ''}${l.samples !== undefined ? ` samples=${l.samples} falseReady=${l.falseReady}` : ''}`).join('\n'))
    expect(summary.failed, JSON.stringify(log.filter(l => !l.ok), null, 1)).toBe(0)
  }
})
