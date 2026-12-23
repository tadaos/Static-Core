import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { debugTransport } from './debug'
import type { rpcCall } from './client'

const env={STCORE_PIPE:'\\\\.\\pipe\\stcore-debug',STCORE_SESSION:randomUUID(),STCORE_GENERATION:'1',STCORE_TOKEN:'a'.repeat(64)}
it('diagnoses absent environment without connecting or revealing inherited tokens',async()=>{
  const call=vi.fn()
  const result=await debugTransport({STCORE_TOKEN:'secret',STCORE_OLD_TOKEN:'also-secret'},call)
  expect(call).not.toHaveBeenCalled()
  expect(result.exitCode).toBe(1)
  expect(result.output).not.toContain('secret')
  expect(result.output).toContain('STCORE_TOKEN=[masked]')
  expect(result.output.trim().split('\n').at(-1)).toBe('variáveis ausentes: só o servidor MCP stcore de um card de agente tem credencial')
})
it('bounds the pipe probe to two seconds and reports a dead pipe',async()=>{
  const call=vi.fn().mockRejectedValue(new Error('not connected'))
  const result=await debugTransport(env,call)
  expect(call).toHaveBeenCalledWith(expect.objectContaining({pipe:env.STCORE_PIPE}),'describe',{}, {timeoutMs:2000})
  expect(result.exitCode).toBe(1)
  expect(result.output.trim().split('\n').at(-1)).toBe('pipe morto: o staticCore que deu esta credencial foi encerrado')
  expect(result.output).not.toContain(env.STCORE_TOKEN)
})
it.each([false,true])('describes the app and distinguishes old credentials from a known session (%s)',async sessionKnown=>{
  const call=(async()=>({instance:'dev',pid:42,version:'1.2.3',uptime:12.5,sessionKnown})) as typeof rpcCall
  const result=await debugTransport(env,call)
  expect(result.output).toContain('instância=dev pid=42 versão=1.2.3 uptime=12.5s')
  expect(result.exitCode).toBe(sessionKnown?0:1)
  expect(result.output.trim().split('\n').at(-1)).toBe(sessionKnown?'ok':'sessão desconhecida: a conversa foi apagada ou o projeto dela está fechado')
})
