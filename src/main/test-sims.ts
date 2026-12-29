// Agentes e relógio de mentira, para conferir sem esperar nem gastar limite de uso:
//
//   npm run teste -- --simular-agentes   Claude e ChatGPT que só devolvem um texto curto.
//     Na mensagem, estas palavras mandam no que acontece:
//       @@limite@@          o limite acaba no meio da resposta e renova em 1 minuto
//       @@limite-sem-hora@@ o mesmo, sem dizer quando renova
//       @@limite-sempre@@   acaba, e acaba de novo a cada vez que ele tenta continuar
//       @@compactar@@       a conversa é compactada antes da resposta
//       @@trabalhar:20@@    leva 20 segundos para responder
//       @@pedir@@           pede autorização para rodar um comando
//     O estúdio de skills responde com o texto de <dados>/estudio.txt, se houver.
//     Tudo o que o agente recebe fica em <dados>/recebido.jsonl, com o tamanho.
//   npm run teste -- --simular-adiantar  O app lê <dados>/adiantar.txt a cada segundo e vive
//     tantas horas à frente (ex.: 49 vence uma aprovação de 2 dias; vazio ou 0 volta).
//
// Nunca existem no app instalado, pelas mesmas três travas do web-sim.ts, que o teste confere.
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { limitText } from '../shared/usage'
import type { AgentEvent, AgentId } from '../shared/types'
import type { AgentAdapter } from './agents/adapter'
import { pretendAlone } from './agents/alone'
import { limitReached } from './usage/state'

export const AGENTS_ARG = '--simular-agentes'
export const CLOCK_ARG = '--simular-adiantar'

const RENEWS_IN_MS = 60_000

/** Um agente de mentira. `heard` recebe cada mensagem como ela chegou. */
export function pretend(id: AgentId, heard: (text: string) => void): AgentAdapter {
  interface Live {
    emit(event: AgentEvent): void
    timer?: NodeJS.Timeout
    /** O limite continua acabando nas próximas mensagens. */
    always: boolean
    asked?: string
  }
  const live = new Map<string, Live>()
  const of = (sessionId: string): Live => {
    const found = live.get(sessionId)
    if (!found) throw new Error('Esta conversa de mentira não está mais ativa.')
    return found
  }
  const answer = (sessionId: string, text: string): void => {
    const { emit } = of(sessionId)
    emit({ type: 'text', sessionId, key: randomUUID(), text })
    emit({ type: 'status', sessionId, status: 'idle' })
  }
  return {
    id,
    async start(sessionId, _cwd, emit, resumeId) {
      live.set(sessionId, { emit, always: false })
      emit({ type: 'resume-id', sessionId, resumeId: resumeId ?? randomUUID() })
    },
    async configure() {},
    async send(sessionId, message) {
      const session = of(sessionId)
      const { emit } = session
      heard(message)
      emit({ type: 'status', sessionId, status: 'running' })
      if (message.includes('@@compactar@@')) emit({ type: 'compacted', sessionId })
      if (message.includes('@@limite-sempre@@')) session.always = true
      const unknown = message.includes('@@limite-sem-hora@@')
      const limit = session.always || unknown || message.includes('@@limite@@')
      const seconds = Number(message.match(/@@trabalhar:(\d+)@@/)?.[1] ?? 1)
      session.timer = setTimeout(() => {
        if (message.includes('@@pedir@@')) {
          session.asked = randomUUID()
          emit({ type: 'permission', sessionId, requestId: session.asked, title: 'Rodar um comando', detail: 'dir' })
          emit({ type: 'status', sessionId, status: 'waiting' })
          return
        }
        if (!limit) return answer(sessionId, `Recebi ${message.length} caracteres.`)
        const resetsAt = unknown ? null : Date.now() + RENEWS_IN_MS
        emit({ type: 'text', sessionId, key: randomUUID(), text: 'Comecei, mas…' })
        limitReached(id, resetsAt)
        const text = limitText(id, resetsAt, Date.now())
        emit({ type: 'error', sessionId, message: text, limit: { resetsAt } })
        emit({ type: 'status', sessionId, status: 'idle' })
      }, seconds * 1000)
    },
    async respond(sessionId, _requestId, allow) {
      of(sessionId).emit({ type: 'status', sessionId, status: 'running' })
      setTimeout(() => answer(sessionId, allow ? 'Rodei.' : 'Não rodei.'), 300)
    },
    async answer() {},
    async interrupt(sessionId) {
      clearTimeout(of(sessionId).timer)
      of(sessionId).emit({ type: 'note', sessionId, message: 'Resposta interrompida.' })
      of(sessionId).emit({ type: 'status', sessionId, status: 'idle' })
    },
    async stop(sessionId) {
      clearTimeout(live.get(sessionId)?.timer)
      live.delete(sessionId)
    }
  }
}

/** Troca o relógio do processo principal por um adiantado. Devolve como voltar ao normal. */
export function shiftClock(hours: () => number): () => void {
  const Real = Date
  const now = (): number => Real.now() + hours() * 3_600_000
  globalThis.Date = new Proxy(Real, {
    construct: (target, args: [], self) =>
      Reflect.construct(target, args.length > 0 ? args : [now()], self) as object,
    get: (target, name) => (name === 'now' ? now : Reflect.get(target, name))
  })
  return () => (globalThis.Date = Real)
}

export function startSims(adapters: Record<AgentId, AgentAdapter>): void {
  const file = (name: string): string => join(app.getPath('userData'), name)
  if (process.argv.includes(AGENTS_ARG)) {
    pretendAlone(async (text) => {
      appendFileSync(file('recebido.jsonl'), `${JSON.stringify({ id: 'solta', size: text.length, text })}\n`)
      await new Promise((resolve) => setTimeout(resolve, 1500))
      try {
        return readFileSync(file('estudio.txt'), 'utf8')
      } catch {
        return `Recebi ${text.length} caracteres.`
      }
    })
    for (const id of ['claude', 'codex'] as const) {
      adapters[id] = pretend(id, (text) =>
        appendFileSync(file('recebido.jsonl'), `${JSON.stringify({ id, size: text.length, text })}\n`)
      )
    }
  }
  if (process.argv.includes(CLOCK_ARG)) {
    let hours = 0
    shiftClock(() => hours)
    setInterval(() => {
      try {
        hours = Number(readFileSync(file('adiantar.txt'), 'utf8')) || 0
      } catch {
        hours = 0
      }
    }, 1000)
  }
}
