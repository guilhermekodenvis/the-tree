// Quanto tempo a resposta vai levar (0.1.7, E1): a conta e os textos. É só conta, feita no
// computador com os tempos das respostas anteriores; nenhuma IA é chamada.
import type { AgentId } from './types'

// ---- Números da conta (todos aqui, para trocar num lugar só) ----------------------------------

/** Menos respostas parecidas do que isto: não há previsão. */
export const MIN_ANSWERS = 5
/** Só as mais novas entram na conta. */
export const MAX_ANSWERS = 30
/** Daqui em diante, as novas pesam mais; antes, a faixa vai do menor ao maior tempo. */
export const WEIGHTED_FROM = 10
/** A cada tantas respostas, o peso cai pela metade. */
export const HALF_WEIGHT_EVERY = 10
/** A faixa vai de 15% a 85% das respostas parecidas. */
export const RANGE_START = 0.15
export const RANGE_END = 0.85
/** Faixa em que o fim passa disto vezes o começo não diz mais do que "até X". */
export const MAX_SPREAD = 8
/** Respostas guardadas neste computador. */
export const KEEP_ANSWERS = 1000
/** O acerto é contado nas últimas tantas respostas que tinham previsão. */
export const SCORE_OF = 10

// ---- Tipos --------------------------------------------------------------------------------------

/** O que fica guardado de uma resposta: só números e categorias, nunca texto (S10a). */
export interface AnswerTime {
  /** Código da conversa. */
  conversation: string
  agent: AgentId
  model: string | null
  effort: string | null
  /** Tamanho do prompt, em caracteres. */
  chars: number
  /** Hora em que terminou. */
  endedAt: number
  seconds: number
  /** Faixa prevista, em minutos; os dois null = não havia previsão. */
  from: number | null
  to: number | null
  hit: boolean | null
}

/** Faixa prevista, já arredondada, em minutos. `from` null = "até X". */
export interface Range {
  from: number | null
  to: number
}

export interface Forecast extends Range {
  /** Quantas respostas entraram na conta. */
  based: number
}

/** O relógio de uma conversa, como a tela o recebe. */
export interface ConversationTiming {
  conversationId: string
  state: 'working' | 'waiting' | 'answered' | 'stopped' | 'failed'
  /** Tempo de trabalho até `at`. */
  elapsedMs: number
  /** Quando `elapsedMs` foi medido; null = relógio parado. */
  at: number | null
  /** 1 = tempo normal (só a simulação muda isto). */
  speed: number
  forecast: Forecast | null
  /** Acertos nas últimas SCORE_OF com previsão; null = ainda não há tantas. */
  hits: number | null
}

// ---- A conta ---------------------------------------------------------------------------------------

const STEPS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 25, 30, 40, 50, 60]

function roundDown(minutes: number): number | null {
  if (minutes >= 60) return Math.floor(minutes / 30) * 30
  return STEPS.findLast((step) => step <= minutes) ?? null
}

function roundUp(minutes: number): number {
  return STEPS.find((step) => step >= minutes) ?? Math.ceil(minutes / 30) * 30
}

/** Arredonda para fora. Começo inútil (menos de 1 min, ou longe demais do fim) some. */
export function roundRange(start: number, end: number): Range {
  const from = roundDown(start)
  const to = roundUp(end)
  return { from: from === null || from === to || to > from * MAX_SPREAD ? null : from, to }
}

/** Faixa das respostas parecidas, da mais antiga para a mais nova, em minutos. */
export function rangeOf(minutes: number[]): Range {
  const last = minutes.length - 1
  const weighted = minutes
    .map((value, index) => ({
      value,
      weight: minutes.length < WEIGHTED_FROM ? 1 : 0.5 ** ((last - index) / HALF_WEIGHT_EVERY)
    }))
    .sort((a, b) => a.value - b.value)
  if (minutes.length < WEIGHTED_FROM) return roundRange(weighted[0].value, weighted[last].value)
  const total = weighted.reduce((sum, item) => sum + item.weight, 0)
  const reach = (share: number): number => {
    let sum = 0
    for (const { value, weight } of weighted) {
      sum += weight
      if (sum >= total * share - 1e-9) return value
    }
    return weighted[last].value
  }
  return roundRange(reach(RANGE_START), reach(RANGE_END))
}

/** O que vai ser respondido agora, para achar as respostas parecidas. */
export type Asked = Pick<AnswerTime, 'conversation' | 'agent' | 'model' | 'effort'>

/** Respostas parecidas, da mais antiga para a mais nova: o primeiro grupo com respostas bastantes. */
function similar(times: AnswerTime[], asked: Asked): AnswerTime[] | null {
  const here = (t: AnswerTime): boolean => t.conversation === asked.conversation
  const same = (t: AnswerTime): boolean =>
    t.agent === asked.agent && t.model === asked.model && t.effort === asked.effort
  const groups = [(t: AnswerTime) => here(t) && same(t), here, same, () => true]
  for (const belongs of groups) {
    const group = times.filter(belongs)
    if (group.length < MIN_ANSWERS) continue
    return group.sort((a, b) => a.endedAt - b.endedAt).slice(-MAX_ANSWERS)
  }
  return null
}

/** Previsão pelas respostas parecidas; null = ainda aprendendo. */
export function forecast(times: AnswerTime[], asked: Asked): Forecast | null {
  const newest = similar(times, asked)
  if (!newest) return null
  return { ...rangeOf(newest.map((t) => t.seconds / 60)), based: newest.length }
}

/** Antes de enviar, um número só: o tempo do meio das mesmas respostas, em minutos. */
export function guess(times: AnswerTime[], asked: Asked): number | null {
  const sorted = similar(times, asked)?.map((t) => t.seconds / 60).sort((a, b) => a - b)
  if (!sorted) return null
  const middle = (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2
  return Math.max(1, Math.round(middle))
}

export const guessText = (minutes: number, busy: boolean): string =>
  `cerca de ${duration(minutes)}${busy ? ', depois da atual' : ''}`

/** A tela conta em minutos inteiros; o acerto e o "passou do previsto", também. */
export const wholeMinutes = (ms: number): number => Math.floor(ms / 60_000)

export const isHit = ({ from, to }: Range, minutes: number): boolean =>
  minutes <= to && (from === null || minutes >= from)

export function hitsOf(times: AnswerTime[]): number | null {
  const last = times.filter((t) => t.hit !== null).slice(-SCORE_OF)
  return last.length < SCORE_OF ? null : last.filter((t) => t.hit).length
}

// ---- Textos -----------------------------------------------------------------------------------------

function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`
  const rest = minutes % 60
  return `${Math.floor(minutes / 60)} h${rest ? ` ${String(rest).padStart(2, '0')}` : ''}`
}

const spent = (minutes: number): string => (minutes < 1 ? 'menos de 1 min' : duration(minutes))

function rangeText({ from, to }: Range): string {
  if (from === null) return `até ${duration(to)}`
  return to < 60 ? `${from} a ${to} min` : `${duration(from)} a ${duration(to)}`
}

/** "faltam 2 a 9 min" ou "falta até 7 min". No último minuto da faixa, ainda falta até 1. */
function leftText({ from, to }: Range, minutes: number): string {
  const start = from === null ? 0 : from - minutes
  const end = Math.max(1, to - minutes)
  return start < 1 ? `falta até ${duration(end)}` : `faltam ${rangeText({ from: start, to: end })}`
}

const capital = (text: string): string => text[0].toUpperCase() + text.slice(1)

export interface TimingText {
  /** Linha do painel. */
  line: string
  /** Versão curta do cabeçalho, só durante o trabalho. */
  short: string | null
  hint: string | null
  /** Muda só no começo, ao passar do previsto e no fim: é o que o leitor de tela anuncia. */
  phase: string
  /** Passou do previsto: a linha fica mais forte, sem cor de alerta (S10c). */
  late: boolean
}

export function timingText(timing: ConversationTiming, elapsedMs: number): TimingText {
  const minutes = wholeMinutes(elapsedMs)
  const time = spent(minutes)
  const { forecast: range, state, hits } = timing
  const hint = range
    ? `Previsão pelas últimas ${range.based} respostas parecidas.` +
      (hits === null ? '' : ` Acertou a faixa em ${hits} das últimas ${SCORE_OF}.`)
    : `A previsão aparece depois de ${MIN_ANSWERS} respostas. O tempo esperando você não conta.`
  const quiet = { short: null, hint: null, late: false, phase: state }
  switch (state) {
    case 'waiting':
      return { ...quiet, line: `Esperando você. O relógio está parado em ${time}.` }
    case 'stopped':
      return { ...quiet, line: `Você parou depois de ${time}.` }
    case 'failed':
      return { ...quiet, line: `O agente parou depois de ${time}.` }
    case 'answered':
      return {
        ...quiet,
        line: `Levou ${time}.${range ? ` Previsto: ${rangeText(range)}.` : ''}`,
        hint: range ? hint : null
      }
  }
  const working = `Trabalhando há ${time}.`
  if (!range) {
    return {
      ...quiet,
      line: `${working} Ainda estou aprendendo quanto demora.`,
      short: `há ${time}`,
      hint
    }
  }
  if (minutes > range.to) {
    return {
      line: `Passou do previsto (${rangeText(range)}). ${working}`,
      short: 'passou do previsto',
      hint,
      phase: 'late',
      late: true
    }
  }
  const left = leftText(range, minutes)
  return { ...quiet, line: `${capital(left)}. ${working}`, short: left, hint }
}
