import type { Credentials } from '../cli/client'

// What the stcore MCP server of an agent card's conversation gets in its environment (engine-access.ts).
export const transportEnvironment = (credentials: Credentials) => ({
  STCORE_PIPE: credentials.pipe, STCORE_SESSION: credentials.sessionId,
  STCORE_GENERATION: String(credentials.generation), STCORE_TOKEN: credentials.token
})
