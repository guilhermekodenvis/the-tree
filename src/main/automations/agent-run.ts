// Conversa temporária de um passo "agente": abre o agente na pasta do projeto,
// manda um pedido, espera a resposta terminar e encerra. Não aparece na aba
// Agentes; a conversa fica guardada só no histórico da execução.
//
// Automação roda sem ninguém olhando, então todo pedido de autorização é
// aprovado sozinho (bypass sempre ligado). A exceção é a execução com texto de fora (S15), em que
// nada é aprovado e o agente só tem os arquivos do projeto.
import { randomUUID } from 'node:crypto'
import { addUserMessage, applyEvent } from '../../shared/chat'
import type { AgentEvent, AgentId, AgentSettings, ChatItem } from '../../shared/types'
import { prepareReceived } from '../agents/limited'
import { adapters } from '../agents/manager'
import { setWorking } from '../agents/working'
import { toolsFor } from '../tools/agent-tools'
import { releaseCaller } from '../tools/server'
import { registerAutomation, type RunSites } from '../tools/web-access'
import { refreshUsage } from '../usage/service'

/** Tempo máximo de uma resposta antes de o passo falhar. */
const TURN_TIMEOUT_MS = 60 * 60 * 1000

export interface AgentRunInput {
  agent: AgentId
  /** Projeto da automação: decide quais ferramentas o agente recebe. */
  projectId: string
  /** Sites em que o dono deixou esta automação usar as contas dele, como estão agora. */
  webSites(): Promise<RunSites>
  /** Quem aparece no histórico dos cards que o agente mexer (ex.: "automação X"). */
  actor: string
  cwd: string
  /** Execução com texto de fora (S15): sem bypass, e o agente só mexe em arquivos do projeto. */
  limited: boolean
  settings: AgentSettings
  /** O que vai para o agente (com skills e instruções de formato). */
  prompt: string
  /** O que aparece como "sua mensagem" no histórico. */
  display: string
  signal: AbortSignal
  /** Avisado a cada mudança da conversa (para o histórico ao vivo). */
  onProgress(items: ChatItem[]): void
}

export interface AgentRunOutput {
  /** Último bloco de texto da resposta. */
  text: string
  items: ChatItem[]
}

export async function runAgentOnce(input: AgentRunInput): Promise<AgentRunOutput> {
  const adapter = adapters[input.agent]
  // Passo antigo com o Gemini, que saiu do app.
  if (!adapter) {
    throw new Error('O Gemini saiu do The Tree. Troque o agente deste passo para o Claude ou o ChatGPT.')
  }
  if (input.limited && input.agent !== 'claude') {
    throw new Error('Em chamadas de fora só o Claude roda: o ChatGPT lê arquivos do computador inteiro.')
  }
  if (input.limited) await prepareReceived(input.cwd)
  const sessionId = randomUUID()
  let items = addUserMessage([], input.display)
  const errors: string[] = []
  let sent = false

  let finish: (ok: boolean) => void = () => undefined
  const done = new Promise<boolean>((resolve) => (finish = resolve))

  const emit = (event: AgentEvent): void => {
    items = applyEvent(items, event)
    input.onProgress(items)
    if (event.type === 'error') errors.push(event.message)
    if (event.type === 'permission') {
      setImmediate(() => {
        adapter
          .respond(sessionId, event.requestId, !input.limited)
          .then(() => {
            items = applyEvent(items, {
              type: 'permission-resolved',
              sessionId,
              requestId: event.requestId,
              state: input.limited ? 'denied' : 'auto'
            })
            input.onProgress(items)
          })
          .catch(() => undefined)
      })
    }
    // Pergunta com opções numa automação: não há ninguém para responder. O agente fica
    // sabendo e segue com a melhor opção (a execução não trava esperando).
    if (event.type === 'question') {
      setImmediate(() => {
        adapter
          .answer(sessionId, event.requestId, null)
          .then(() => {
            items = applyEvent(items, {
              type: 'question-resolved',
              sessionId,
              requestId: event.requestId,
              state: 'dismissed',
              answers: null
            })
            input.onProgress(items)
          })
          .catch(() => undefined)
      })
    }
    if (event.type === 'status' && sent) {
      if (event.status === 'idle') finish(true)
      if (event.status === 'error') finish(false)
    }
  }

  const onAbort = (): void => finish(false)
  input.signal.addEventListener('abort', onAbort)
  const timer = setTimeout(() => {
    errors.push(`O agente passou de ${TURN_TIMEOUT_MS / 60000} minutos sem terminar.`)
    finish(false)
  }, TURN_TIMEOUT_MS)

  setWorking(sessionId, true)
  if (!input.limited) {
    registerAutomation(sessionId, input.webSites, (text) => {
      items = [...items, { kind: 'note', id: randomUUID(), at: Date.now(), text }]
      input.onProgress(items)
    })
  }
  try {
    await adapter.start(
      sessionId,
      input.cwd,
      emit,
      undefined,
      input.settings,
      input.limited
        ? { treeUrl: null, mcp: [], limited: true }
        : await toolsFor(input.projectId, input.actor, sessionId)
    )
    sent = true
    await adapter.send(sessionId, input.prompt)
    const ok = await done
    if (input.signal.aborted) throw new Error('Execução cancelada.')
    if (!ok || errors.length > 0) throw new Error(errors.join(' ') || 'O agente parou sem responder.')
    const last = [...items].reverse().find((item) => item.kind === 'assistant')
    if (!last || last.kind !== 'assistant' || !last.text.trim()) {
      throw new Error('O agente terminou sem escrever uma resposta.')
    }
    return { text: last.text, items }
  } catch (err) {
    // Guarda a conversa até onde foi, para o histórico mostrar onde parou.
    ;(err as { items?: ChatItem[] }).items = items
    throw err
  } finally {
    clearTimeout(timer)
    input.signal.removeEventListener('abort', onAbort)
    setWorking(sessionId, false)
    refreshUsage(input.agent)
    releaseCaller(sessionId)
    await adapter.stop(sessionId).catch(() => undefined)
  }
}
