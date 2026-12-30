// Cronometra as respostas das conversas e guarda os tempos para prever as próximas (E1).
//
// Fica em <dados>/response-times.json, um arquivo pequeno à parte, só com números e
// categorias: quem chama passa a quantidade de caracteres, nunca o texto (S10a). O arquivo
// não sai do computador, e nenhuma ferramenta de agente o lê (S10b). A previsão só informa:
// nada aqui para, reenvia ou avisa (S10c).
import { app, powerMonitor } from 'electron'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentId, AgentSettings } from '../../shared/types'
import {
  forecast,
  guess,
  hitsOf,
  isHit,
  KEEP_ANSWERS,
  wholeMinutes,
  type AnswerTime,
  type ConversationTiming,
  type Forecast
} from '../../shared/timing'
import { timingSimulation } from './timing-sim'

/** Como a resposta terminou. Só a que chegou ao fim ensina. */
export type AnswerEnd = 'answered' | 'stopped' | 'failed'

interface Clock {
  conversationId: string
  messageId: string
  /** Sessão que está respondendo; null = o agente ainda está iniciando. */
  sessionId: string | null
  agent: AgentId
  settings: AgentSettings
  chars: number
  state: ConversationTiming['state']
  /** Tempo já somado; o trecho que está correndo começa em `since`. */
  elapsedMs: number
  since: number | null
  forecast: Forecast | null
  hits: number | null
}

const clocks = new Map<string, Clock>()
let times: AnswerTime[] = []
/** Não deu para ler o arquivo: nada é gravado por cima dele, e a tela fica "aprendendo". */
let readable = false
let suspended = false
let changed: (list: ConversationTiming[]) => void = () => undefined
let speed = 1
let queue: Promise<void> = Promise.resolve()

const active = (clock: Clock): boolean => clock.state === 'working' || clock.state === 'waiting'

const simulation = timingSimulation()
const file = (): string =>
  join(app.getPath('userData'), simulation ? 'response-times-simulado.json' : 'response-times.json')

function isAnswerTime(value: unknown): value is AnswerTime {
  const t = value as Partial<AnswerTime> | null
  return (
    typeof t?.conversation === 'string' &&
    Number.isFinite(t.seconds) &&
    Number.isFinite(t.endedAt) &&
    (t.agent === 'claude' || t.agent === 'codex')
  )
}

export async function startTiming(hook: (list: ConversationTiming[]) => void): Promise<void> {
  changed = hook
  speed = simulation?.speed ?? 1
  // Com o computador suspenso, ninguém está trabalhando.
  powerMonitor.on('suspend', () => suspend(true))
  powerMonitor.on('resume', () => suspend(false))
  try {
    if (simulation?.fail === 'ler') throw new Error('Falha de leitura simulada.')
    const saved: unknown = simulation?.times
      ? await simulation.times()
      : JSON.parse(await readFile(file(), 'utf8'))
    if (!Array.isArray(saved)) throw new Error('O arquivo de tempos não é uma lista.')
    // O que terminou enquanto o arquivo era lido é mais novo.
    times = [...saved.filter(isAnswerTime), ...times]
    readable = true
    if (simulation) save()
  } catch (err) {
    readable = (err as NodeJS.ErrnoException).code === 'ENOENT'
    if (!readable) {
      times = []
      console.error('Falha ao ler os tempos das respostas:', err)
    }
  }
}

function save(): void {
  if (!readable) return
  queue = queue
    .then(async () => {
      if (simulation?.fail === 'gravar') throw new Error('Falha de gravação simulada.')
      await writeFile(`${file()}.tmp`, JSON.stringify(times), 'utf8')
      await rename(`${file()}.tmp`, file())
    })
    .catch((err) => console.error('Falha ao guardar os tempos das respostas:', err))
}

export function flushTiming(): Promise<void> {
  return queue
}

// ---- O relógio --------------------------------------------------------------------------------

/** Soma o trecho que correu até agora e deixa o relógio andando ou parado. */
function settle(clock: Clock): void {
  const now = Date.now()
  if (clock.since !== null) clock.elapsedMs += Math.max(0, now - clock.since) * speed
  clock.since = clock.state === 'working' && !suspended ? now : null
}

function suspend(on: boolean): void {
  suspended = on
  for (const clock of clocks.values()) settle(clock)
  announce()
}

export function timingList(): ConversationTiming[] {
  return [...clocks.values()].map((clock) => ({
    conversationId: clock.conversationId,
    state: clock.state,
    elapsedMs: clock.elapsedMs,
    at: clock.since,
    speed,
    forecast: clock.forecast,
    hits: clock.hits
  }))
}

function announce(): void {
  changed(timingList())
}

/** O dono enviou: o relógio começa do zero e a previsão é feita, uma vez só. */
export function timingSent(
  conversationId: string,
  asked: { messageId: string; agent: AgentId; settings: AgentSettings; chars: number }
): void {
  const { model, effort } = asked.settings
  const about = { conversation: conversationId, agent: asked.agent, model, effort }
  clocks.set(conversationId, {
    ...asked,
    conversationId,
    sessionId: null,
    state: 'working',
    elapsedMs: 0,
    since: suspended ? null : Date.now(),
    forecast: forecast(times, about),
    hits: hitsOf(times)
  })
  announce()
}

/** Quanto a próxima resposta deve levar, antes de enviar. Só conta: nada é guardado (S10). */
export function timingGuess(conversationId: string, agent: AgentId, { model, effort }: AgentSettings): number | null {
  return guess(times, { conversation: conversationId, agent, model, effort })
}

/** A mensagem vai ser entregue a esta sessão: é o fim dela que termina a conta. */
export function timingDelivering(conversationId: string, sessionId: string): void {
  const clock = clocks.get(conversationId)
  if (clock && active(clock)) clock.sessionId = sessionId
}

/** Esperando você (autorização ou pergunta): o relógio para (S10e). */
export function timingWaiting(conversationId: string, waiting: boolean): void {
  const clock = clocks.get(conversationId)
  if (!clock || !active(clock)) return
  const state = waiting ? 'waiting' : 'working'
  if (clock.state === state) return
  clock.state = state
  settle(clock)
  announce()
}

export function timingEnded(conversationId: string, sessionId: string, end: AnswerEnd): void {
  const clock = clocks.get(conversationId)
  if (!clock || !active(clock) || clock.sessionId !== sessionId) return
  clock.state = end
  settle(clock)
  if (end === 'answered' && readable) {
    const { agent, settings, chars, elapsedMs, forecast: range } = clock
    times = [
      ...times,
      {
        conversation: conversationId,
        agent,
        model: settings.model,
        effort: settings.effort,
        chars,
        endedAt: Date.now(),
        seconds: Math.round(elapsedMs / 1000),
        from: range?.from ?? null,
        to: range?.to ?? null,
        hit: range ? isHit(range, wholeMinutes(elapsedMs)) : null
      }
    ].slice(-KEEP_ANSWERS)
    clock.hits = hitsOf(times)
    save()
  }
  announce()
}

/** Não há tempo a mostrar: a mensagem não chegou ao agente, ou ele foi encerrado no meio. */
export function timingDropped(which: {
  conversationId?: string
  messageId?: string
  sessionId?: string
}): void {
  for (const clock of [...clocks.values()]) {
    const { conversationId, messageId, sessionId } = clock
    const same =
      which.conversationId === conversationId ||
      which.messageId === messageId ||
      (sessionId !== null && which.sessionId === sessionId)
    if (!same || !active(clock)) continue
    clocks.delete(conversationId)
    announce()
  }
}

/** Conversa excluída: some da tela. Os números dela ficam, servem ao computador inteiro. */
export function timingForgotten(conversationId: string): void {
  if (clocks.delete(conversationId)) announce()
}
