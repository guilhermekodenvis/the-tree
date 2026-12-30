// Agentes de mentira: guardam o que receberam e respondem quando o teste manda. Nada roda e
// nenhum limite de uso é gasto.
import type { AgentAdapter, AgentTools } from '../../src/main/agents/adapter'
import type { AgentEvent, AgentId } from '../../src/shared/types'

export interface FakeSession {
  emit(event: AgentEvent): void
  /** Mensagens como o agente as recebeu, com tudo o que o app põe em volta. */
  received: string[]
  /** Pedidos de autorização respondidos: id e se foi permitido. */
  responded: { requestId: string; allow: boolean }[]
  interrupted: number
  /** O que o app deu a ele ao iniciar. */
  tools?: AgentTools
}

export const fakeSessions = new Map<string, FakeSession>()

const fake = (id: AgentId): AgentAdapter => {
  const of = (sessionId: string): FakeSession => {
    const found = fakeSessions.get(sessionId)
    if (!found) throw new Error('Sessão desconhecida no agente de mentira.')
    return found
  }
  return {
    id,
    async start(sessionId, _cwd, emit, _resumeId, _settings, tools) {
      fakeSessions.set(sessionId, { emit, received: [], responded: [], interrupted: 0, tools })
    },
    async configure() {},
    async send(sessionId, message) {
      of(sessionId).received.push(message)
      of(sessionId).emit({ type: 'status', sessionId, status: 'running' })
    },
    async respond(sessionId, requestId, allow) {
      of(sessionId).responded.push({ requestId, allow })
    },
    async answer() {},
    async interrupt(sessionId) {
      of(sessionId).interrupted++
      of(sessionId).emit({ type: 'status', sessionId, status: 'idle' })
    },
    async stop(sessionId) {
      fakeSessions.delete(sessionId)
    }
  }
}

export const claudeAdapter = fake('claude')
export const codexAdapter = fake('codex')
