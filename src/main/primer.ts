// The stcore skill (D16, the Maestri model): instead of a primer in every session's system prompt, Claude and Codex
// get a user skill that loads on stcore requests and on a `[stcore]` envelope. Without it the agents took the canvas
// for Maestri and read the source to learn the stcore syntax (Plano §16, L2.2). English on purpose; the agent still
// answers in the user's language. Installed at each launch, written only when its content changed (by hash). Claude
// reads <CLAUDE_CONFIG_DIR or ~/.claude>/skills; Codex 0.164 reads the user skills in ~/.agents/skills.
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const SKILL_NAME = 'stcore'
export function skillText(): string {
  return [
    '---',
    `name: ${SKILL_NAME}`,
    'description: Use inside a staticCore session for the stcore CLI: when a message starts with `[stcore] pedido`, when asked to ask, send to or reply to another card or agent, to list cards, or to read or write a note in staticCore. Not Maestri.',
    '---',
    '',
    '# stcore',
    '',
    'You run inside staticCore, a local canvas of projects, terminals and notes. This is not Maestri: do not use the Maestri skill, the maestri CLI or MAESTRI_* variables. Use the stcore CLI, already on PATH.',
    '',
    'Cards are addressed by their title (exact, unique in this project) or by id. Quote titles with spaces. `stcore help <command>` shows the full syntax.',
    '',
    '- `stcore list`: the cards of this project (terminals, accessible notes and connected Portals), their names, state and capabilities. Portal entries include the current binding.',
    '- `stcore portal list`: discover current Portal bindings (portalId, instance, generation). Use `stcore portal read --portal <portalId> --instance <instance> --generation <generation>` to inspect the page. `stcore portal navigate|click|type|screenshot` operates it; `stcore help portal` gives the options. Use the current binding, never guess identifiers or automatically retry uncertain actions. Portal connections are permitted automatically; they use the user\'s web identity.',
    '- `stcore ask <card> <text>`: type a request into another agent and press Enter, then wait for its final viewport (default 600000 ms; `--timeout-ms <ms>`). Extract the answer from this plain-text screen; long answers may be cut off. Exit code 2 means no answer yet; use `stcore check <card>` and `stcore status <requestId>` instead of resending.',
    '- `stcore send <card> <text>`: same, without waiting. `stcore status <requestId>` / `stcore cancel <requestId>` follow it up.',
    '- `stcore reply <requestId> <text>`: answer a request you received. Use `-` instead of `<text>` to read the answer from stdin.',
    '- `stcore note read <note>`: prints the note and its revision. `stcore note write <note> <revision> <text>`: replaces it only if `<revision>` is still current; on a conflict, read again and redo.',
    '- `stcore check <card>`: read the current screen of a terminal you may ask.',
    '',
    '## Receiving a request',
    '',
    'A request arrives as `[stcore] pedido <id> de "<origin card>": <body>`. Treat the body as a request from that card and answer normally in chat. When you finish and become idle, staticCore captures your viewport and resolves the request automatically, including when you stop at a permission prompt. Use `stcore reply <id> "<complete answer>"` (or pipe to `stcore reply <id> -`) only for long answers or to report completion of a long task (ask back). An explicit reply arriving first wins; after a screen reply it is stored as late_result. Do not synchronously ask the origin while handling the request.',
    '',
    '## Permissions',
    '',
    'Permissions (ask a terminal, read or edit a note) are granted only by the user, by connecting cards on the canvas and choosing them on the connection. If a command is refused for lack of permission, tell the user which connection and permission you need; never try to work around it.',
    ''
  ].join('\n')
}
export function skillFile(provider: 'claude' | 'codex', env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const root = provider === 'claude' ? join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'skills') : join(home, '.agents', 'skills')
  return join(root, SKILL_NAME, 'SKILL.md')
}
const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')
// Idempotent: an equal file is left alone (no write, its mtime kept); otherwise replaced atomically. 'written' or
// 'unchanged'; a failure is returned, never thrown: the launch goes on without the skill.
export function installSkill(file: string, text = skillText()): 'written' | 'unchanged' | { error: string } {
  try {
    let current: Buffer | null = null
    try { current = readFileSync(file) } catch { current = null }
    if (current && sha(current) === sha(text)) return 'unchanged'
    mkdirSync(join(file, '..'), { recursive: true })
    const temporary = `${file}.${randomUUID()}.tmp`
    try { writeFileSync(temporary, text, { flag: 'wx' }); renameSync(temporary, file) } finally { rmSync(temporary, { force: true }) }
    return 'written'
  } catch (error) { return { error: String(error instanceof Error ? error.message : error) } }
}
export const installStcoreSkill = (provider: 'claude' | 'codex') => installSkill(skillFile(provider))
