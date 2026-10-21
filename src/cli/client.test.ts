import { it, expect } from 'vitest'
import { decodeResponse } from './client'
import { RpcApplicationError, RpcTransportError, errorExitCode } from './errors'
it('preserves application error messages only in a correlated response',()=>{
  for(const message of ['Sem permissão ask','Unknown target in workspace','Ambiguous name; use an id','Pedido inexistente','Wrong target type']) {
    try {decodeResponse(JSON.stringify({jsonrpc:'2.0',id:'one',error:{code:-32000,message}}),'one');throw new Error('expected failure')}
    catch(error){expect(error).toBeInstanceOf(RpcApplicationError);expect((error as Error).message).toBe(message);expect(errorExitCode(error)).toBe(3)}
  }
  for(const raw of ['null','{',JSON.stringify({jsonrpc:'2.0',id:'other',error:{code:-32000,message:'wrong'}}),JSON.stringify({jsonrpc:'2.0',id:'one'})]) {
    expect(()=>decodeResponse(raw,'one')).toThrow(RpcTransportError)
  }
  expect(decodeResponse(JSON.stringify({jsonrpc:'2.0',id:'one',result:{ok:true}}),'one')).toEqual({ok:true})
})
