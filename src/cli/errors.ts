// A matching RPC error is a definitive response from the app, not a lost acknowledgement.
export class RpcApplicationError extends Error {
  constructor(message: string, readonly code: number = -32000) { super(message); this.name = 'RpcApplicationError' }
}
export class RpcTransportError extends Error {
  constructor(message: string, readonly mayHaveBeenSent: boolean) { super(message); this.name = 'RpcTransportError' }
}
export function errorExitCode(error: unknown): number { return error instanceof RpcApplicationError ? 3 : 1 }
