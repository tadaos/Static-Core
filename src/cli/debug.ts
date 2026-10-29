import { rpcCall, type Credentials } from './client'
import { hookCredentials } from '../hooks/dispatch'

type Description = { instance: string; pid: number; version: string; uptime: number; sessionKnown: boolean }
export async function debugTransport(env: NodeJS.ProcessEnv, call = rpcCall): Promise<{ output: string; exitCode: number }> {
  const lines = Object.keys(env).filter(key => /^STCORE_/i.test(key)).sort().map(key =>
    `${key}=${/TOKEN|SECRET/i.test(key) ? '[masked]' : JSON.stringify(env[key])}`)
  for (const key of ['STCORE_PIPE','STCORE_SESSION','STCORE_GENERATION','STCORE_TOKEN']) {
    if (!env[key]) lines.push(`${key}=(unset)`)
  }
  const credentials = hookCredentials(env)
  let description: Description | undefined
  if (env.STCORE_PIPE) {
    const probe: Credentials = credentials ?? { pipe: env.STCORE_PIPE, sessionId: env.STCORE_SESSION ?? '', generation: Number(env.STCORE_GENERATION) || 0, token: '' }
    try { description = await call<Description>(probe, 'describe', {}, { timeoutMs: 2000 }) }
    catch { /* Connection, startup or ACL failure: the diagnostic is deliberately read only, without retry. */ }
    lines.push(`pipe responde: ${description ? 'sim' : 'não'}`)
  } else lines.push('pipe responde: não (STCORE_PIPE ausente)')
  if (description) lines.push(`instância=${description.instance} pid=${description.pid} versão=${description.version} uptime=${description.uptime.toFixed(1)}s sessão+geração=${description.sessionKnown ? 'conhecidas' : 'desconhecidas'}`)
  const cause = !credentials ? 'variáveis ausentes: terminal não foi aberto pelo staticCore'
    : !description ? 'pipe morto: o staticCore que abriu este terminal foi encerrado; feche e reabra o card'
      : !description.sessionKnown ? 'sessão desconhecida: este terminal pertence a uma instância anterior' : 'ok'
  return { output: lines.join('\n') + '\n' + cause + '\n', exitCode: cause === 'ok' ? 0 : 1 }
}
