import { envCredentials, rpcCall, type Credentials } from './client'

type Description = { instance: string; pid: number; version: string; uptime: number; sessionKnown: boolean }
export async function debugTransport(env: NodeJS.ProcessEnv, call = rpcCall): Promise<{ output: string; exitCode: number }> {
  const lines = Object.keys(env).filter(key => /^STCORE_/i.test(key)).sort().map(key =>
    `${key}=${/TOKEN|SECRET/i.test(key) ? '[masked]' : JSON.stringify(env[key])}`)
  for (const key of ['STCORE_PIPE','STCORE_SESSION','STCORE_GENERATION','STCORE_TOKEN']) {
    if (!env[key]) lines.push(`${key}=(unset)`)
  }
  const credentials = envCredentials(env)
  let description: Description | undefined
  if (env.STCORE_PIPE) {
    const probe: Credentials = credentials ?? { pipe: env.STCORE_PIPE, sessionId: env.STCORE_SESSION ?? '', generation: Number(env.STCORE_GENERATION) || 0, token: '' }
    try { description = await call<Description>(probe, 'describe', {}, { timeoutMs: 2000 }) }
    catch { /* Connection, startup or ACL failure: the diagnostic is deliberately read only, without retry. */ }
    lines.push(`pipe responde: ${description ? 'sim' : 'não'}`)
  } else lines.push('pipe responde: não (STCORE_PIPE ausente)')
  if (description) lines.push(`instância=${description.instance} pid=${description.pid} versão=${description.version} uptime=${description.uptime.toFixed(1)}s sessão+geração=${description.sessionKnown ? 'conhecidas' : 'desconhecidas'}`)
  const cause = !credentials ? 'variáveis ausentes: só o servidor MCP stcore de um card de agente tem credencial'
    : !description ? 'pipe morto: o staticCore que deu esta credencial foi encerrado'
      : !description.sessionKnown ? 'sessão desconhecida: a conversa foi apagada ou o projeto dela está fechado' : 'ok'
  return { output: lines.join('\n') + '\n' + cause + '\n', exitCode: cause === 'ok' ? 0 : 1 }
}
