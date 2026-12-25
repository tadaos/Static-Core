import { z } from 'zod'

// How a request to an agent card stands with the agent engine (agent_requests.delivery_phase). attempted is
// written before the command goes to the engine (a quit in between leaves the outcome unknown, not failed); attempting is
// only in rows of versions that typed requests into a terminal.
export type DeliveryState = 'queued' | 'attempting' | 'attempted' | 'confirmed' | 'unknown' | 'failed'
// Whom a File card's request was sent to: the agent card's node and the session of the conversation it showed.
export const DeliveryBinding = z.object({
  workspaceId: z.string().uuid(), nodeId: z.string().uuid(), cardId: z.string().uuid(),
  agentId: z.string().uuid(), generation: z.number().int().nonnegative()
}).strict()
export type DeliveryBinding = z.infer<typeof DeliveryBinding>
