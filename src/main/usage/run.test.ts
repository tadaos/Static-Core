import { describe, expect, it } from 'vitest'
import { runCli } from './run'

// Spawns node itself (not an AI CLI) to check the supervisor. Skipped where spawning is not allowed.
const node = process.execPath
const js = (code: string) => ['-e', code]

describe.skipIf(process.env.STCORE_NO_SPAWN === '1')('runCli (node as the child)', () => {
  it('document mode returns stdout, without STCORE_* in the child environment', async () => {
    process.env.STCORE_LEAK_TEST = 'leak'
    try {
      const outcome = await runCli({ exe: node, args: js('process.stdout.write(JSON.stringify({leak: process.env.STCORE_LEAK_TEST ?? null, term: process.env.TERM, cwdEmpty: require("fs").readdirSync(".").length === 0}))'), timeoutMs: 10_000 })
      expect(outcome.ok && JSON.parse(outcome.stdout!)).toEqual({ leak: null, term: 'dumb', cwdEmpty: true })
    } finally { delete process.env.STCORE_LEAK_TEST }
  })
  it('times out and ends the child', async () => {
    expect(await runCli({ exe: node, args: js('setInterval(() => {}, 1000)'), timeoutMs: 300 })).toEqual({ ok: false, error: 'timeout' })
  })
  it('refuses output over the ceiling', async () => {
    expect(await runCli({ exe: node, args: js('process.stdout.write("x".repeat(5000)); setInterval(() => {}, 1000)'), timeoutMs: 10_000, maxBytes: 1000 })).toEqual({ ok: false, error: 'output_too_large' })
  })
  it('line mode: sends, skips non-JSON lines, resolves on the matching reply', async () => {
    const echo = 'process.stdin.setEncoding("utf8"); console.log("banner"); process.stdin.on("data", d => { for (const l of d.split("\\n").filter(Boolean)) { const m = JSON.parse(l); console.log(JSON.stringify({ other: true })); console.log(JSON.stringify({ id: m.id, echo: m.v })) } })'
    const outcome = await runCli({ exe: node, args: js(echo), timeoutMs: 10_000, script: async io => { io.send({ id: 7, v: 'hi' }); return io.next(m => (m as { id?: number }).id === 7) } })
    expect(outcome).toEqual({ ok: true, value: { id: 7, echo: 'hi' } })
  })
  it('a missing executable is spawn_failed; a child that exits in line mode is exit_failed', async () => {
    expect(await runCli({ exe: 'C:\\nope\\missing.exe', args: [], timeoutMs: 5000 })).toEqual({ ok: false, error: 'spawn_failed' })
    expect(await runCli({ exe: node, args: js('process.exit(0)'), timeoutMs: 5000, script: io => io.next(() => true) })).toEqual({ ok: false, error: 'exit_failed' })
  })
})
