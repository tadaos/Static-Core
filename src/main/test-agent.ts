import { randomBytes, randomUUID } from 'node:crypto'
import type { SessionRegistry } from './session-registry'

// For tests: the session of a conversation on the agent card `nodeId`, as engine-access.ts makes it, without the
// conversations' table.
const cards = new WeakMap<SessionRegistry, Map<string, string>>()
export function testAgent(registry: SessionRegistry, workspaceId = 'w', nodeId: string = randomUUID()) {
  let nodes = cards.get(registry)
  if (!nodes) {
    const made = nodes = new Map<string, string>()
    cards.set(registry, made)
    registry.conversations = { nodeOf: id => made.get(id), current: (_workspace, node) => { const found = [...made].find(([, each]) => each === node); return found && { id: found[0] } } }
  }
  const id = randomUUID()
  nodes.set(id, nodeId)
  return registry.engineCard(workspaceId, { id, engineAgent: `agent-${id.slice(0, 8)}` }, randomUUID(), randomBytes(32).toString('hex'))
}
