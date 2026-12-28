// O programa do Codex de mentira: o teste diz o que cada pedido responde e manda os avisos.
import type { RpcHandlers } from '../../src/main/agents/rpc'

export const codex = {
  handlers: undefined as RpcHandlers | undefined,
  /** Resposta de um pedido; lançar um erro é o Codex recusando. */
  reply: (_method: string): unknown => ({})
}

export function connectCodex(_cwd: string, handlers: RpcHandlers): unknown {
  codex.handlers = handlers
  return {
    request: async (method: string) => {
      const given = codex.reply(method)
      return method.startsWith('thread/') ? { thread: { id: 't' } } : given
    },
    notify: () => undefined,
    respond: () => undefined,
    reject: () => undefined,
    close: () => undefined
  }
}
