export type AgentIdentity = { binary: string | null; isAgent: boolean; kindLabel: string; preset: 'claude' | 'codex' | 'opencode' | 'antigravity' | null }
// Identity is taken before a launcher resolves the user's command to node.exe or another runtime.
export function commandToken(command: string): string | null {
  const text = command.trimStart()
  if (!text) return null
  const quote = text[0]
  if (quote === '"' || quote === "'") {
    let token = ''
    for (let index = 1; index < text.length; index++) {
      if (text[index] === quote) {
        if (text[index + 1] === quote) { token += quote; index++; continue }
        return token
      }
      token += text[index]
    }
    return null
  }
  return text.split(/\s/)[0]
}
export function agentIdentity(command: string): AgentIdentity {
  const token = commandToken(command)
  const binary = token?.split(/[\\/]/).at(-1)?.replace(/\.(exe|cmd)$/i, '').toLowerCase() || null
  const preset = binary === 'agy' ? 'antigravity' : binary === 'claude' || binary === 'codex' || binary === 'opencode' ? binary : null
  const labels = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity' }
  return { binary, isAgent: preset !== null, kindLabel: preset ? labels[preset] : 'Shell', preset }
}
const identities = new WeakMap<object, AgentIdentity>()
export function rememberIdentity(session: object, command: string) {
  const identity = agentIdentity(command)
  identities.set(session, identity)
  return identity
}
export function sessionIdentity(session: { provider: string; rawPreset?: string }): AgentIdentity {
  // Legacy sessions and test doubles predate launch identity; an explicit remembered shell always wins.
  return identities.get(session) ?? agentIdentity(session.rawPreset === 'antigravity' ? 'agy' : session.rawPreset ?? session.provider)
}
