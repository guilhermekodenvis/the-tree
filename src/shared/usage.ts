// Uso do limite do Claude e do ChatGPT: o que o medidor do menu lateral e os avisos de
// limite mostram. Regra do dono (S6): percentual da janela mais cheia e quanto falta para
// ela renovar; o que não deu para ler vira "sem dado", nunca erro nem 0% inventado.
import type { AgentId } from './types'

export interface UsageWindow {
  /** 'session' = janela curta (5 horas); 'week' = semana; 'model' = semana de um modelo. */
  kind: 'session' | 'week' | 'model'
  /** Duração em horas da janela curta. */
  hours?: number
  /** Nome do modelo (só em 'model'), ex.: "Opus". */
  model?: string
  /** Quanto já foi usado, de 0 a 100. */
  percent: number
  /** Quando renova; null = não informado. */
  resetsAt: number | null
}

/** Última leitura de uma das contas. */
export interface AgentUsage {
  agent: AgentId
  /** 'off' = conta desconectada; 'loading' = ainda sem a primeira leitura. */
  state: 'loading' | 'ok' | 'unknown' | 'off'
  windows: UsageWindow[]
  readAt: number | null
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** Leitura mais velha que isso não vale mais. */
const EXPIRES_MS = HOUR
/** A partir daqui a dica diz de quando é a leitura. */
const OLD_MS = 10 * MINUTE

const NAMES: Record<AgentId, string> = { claude: 'Claude', codex: 'ChatGPT' }
const pad = (n: number): string => String(n).padStart(2, '0')

/** "18:40" */
function clock(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** "às 18:40" hoje; "em 26/12 às 09:00" em outro dia. */
export function whenText(ms: number, now: number): string {
  const d = new Date(ms)
  if (d.toDateString() === new Date(now).toDateString()) return `às ${clock(ms)}`
  return `em ${pad(d.getDate())}/${pad(d.getMonth() + 1)} às ${clock(ms)}`
}

/** "42 min", "2 h 10" ou "3 dias". */
export function leftText(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE))
  if (minutes < 60) return `${minutes} min`
  if (minutes <= 24 * 60) return `${Math.floor(minutes / 60)} h ${pad(minutes % 60)}`
  const days = Math.max(1, Math.round(minutes / (24 * 60)))
  return days === 1 ? '1 dia' : `${days} dias`
}

/** Janela mais cheia; no empate, a que demora mais a renovar. */
export function fullestWindow(windows: UsageWindow[]): UsageWindow | null {
  return windows.reduce<UsageWindow | null>((best, w) => {
    if (!best || w.percent > best.percent) return w
    return w.percent === best.percent && (w.resetsAt ?? 0) > (best.resetsAt ?? 0) ? w : best
  }, null)
}

/** Percentual inteiro. 99,6% ainda não é o limite: só mostra 100% quando chegou lá. */
const whole = (percent: number): number =>
  percent >= 100 ? 100 : Math.min(99, Math.max(0, Math.round(percent)))

/** Janela que vale mostrar agora, ou null quando não há dado confiável. */
function shownWindow(usage: AgentUsage, now: number): UsageWindow | null {
  if (usage.state !== 'ok' || usage.readAt === null || now - usage.readAt > EXPIRES_MS) return null
  const fullest = fullestWindow(usage.windows)
  // Já renovou e ainda não há leitura nova: o número antigo enganaria.
  if (!fullest || (fullest.resetsAt !== null && fullest.resetsAt <= now)) return null
  return fullest
}

export interface UsageLine {
  name: string
  /** "72% · 2 h 10", "…" ou "sem dado". */
  text: string
  /** Para o menu recolhido: só o percentual. */
  short: string
  level: 'none' | 'normal' | 'near' | 'reached'
  /** Dica ao passar o mouse; vazia enquanto carrega. */
  hint: string
}

function placeOf(w: UsageWindow): string {
  if (w.kind === 'model') return `na semana do ${w.model}`
  return w.kind === 'week' ? 'na semana' : `na janela de ${w.hours ?? 5} horas`
}

/** Outra janela, no fim da dica: "Semana: 41% usado, renova em 26/12 às 09:00." */
function otherText(w: UsageWindow, now: number): string {
  const name = w.kind === 'week' ? 'Semana' : `Janela de ${w.hours ?? 5} horas`
  const reset = w.resetsAt === null ? '' : `, renova ${whenText(w.resetsAt, now)}`
  return `${name}: ${whole(w.percent)}% usado${reset}.`
}

/** A linha do medidor; null quando a conta está desconectada. */
export function usageLine(usage: AgentUsage, now: number): UsageLine | null {
  if (usage.state === 'off') return null
  const name = NAMES[usage.agent]
  if (usage.state === 'loading') return { name, text: '…', short: '…', level: 'none', hint: '' }
  const w = shownWindow(usage, now)
  if (!w) {
    const hint = `O ${name} não informou o uso agora. As conversas continuam funcionando.`
    return { name, text: 'sem dado', short: '…', level: 'none', hint }
  }

  const percent = whole(w.percent)
  const reset = w.resetsAt === null ? '' : ` Renova ${whenText(w.resetsAt, now)}.`
  const hint = [
    percent === 100
      ? `O limite do ${name} acabou.${reset}`
      : `${name}: ${percent}% usado ${placeOf(w)}.${reset}`
  ]
  if (percent < 100 && w.kind !== 'model') {
    const other = usage.windows.find((o) => o.kind === (w.kind === 'week' ? 'session' : 'week'))
    if (other && (other.resetsAt === null || other.resetsAt > now)) hint.push(otherText(other, now))
  }
  if (usage.readAt !== null && now - usage.readAt > OLD_MS) {
    hint.push(`Lido às ${clock(usage.readAt)}.`)
  }
  return {
    name,
    text: w.resetsAt === null ? `${percent}%` : `${percent}% · ${leftText(w.resetsAt - now)}`,
    short: `${percent}%`,
    level: percent === 100 ? 'reached' : percent >= 80 ? 'near' : 'normal',
    hint: hint.join(' ')
  }
}

/** Aviso na conversa quando o limite acabou, igual para as duas IAs. */
export function limitText(agent: AgentId, resetsAt: number | null, now: number): string {
  const start = `O limite de uso do ${NAMES[agent]} acabou.`
  if (resetsAt === null || resetsAt <= now) return `${start} Espere renovar e mande "continuar".`
  const when = whenText(resetsAt, now)
  // Outro dia: a data já diz quanto falta.
  const left = when.startsWith('em') ? '' : `, daqui a ${leftText(resetsAt - now)}`
  return `${start} Renova ${when}${left}. Depois disso, mande "continuar".`
}

/** O mesmo no estúdio de skills, onde dá para continuar à mão. */
export function studioLimitText(resetsAt: number | null, now: number): string {
  const start = 'O limite de uso do Claude acabou.'
  const renews = resetsAt === null || resetsAt <= now ? '' : ` Renova ${whenText(resetsAt, now)}.`
  return `${start}${renews} Você pode editar e gravar à mão.`
}

/**
 * Por que a espera de uma conversa parou, quando o erro dela é o aviso de limite acima (e com
 * a mesma hora); undefined para qualquer outro erro.
 */
export function waitingLimitText(agent: AgentId, error: string): string | undefined {
  if (!error.startsWith(`O limite de uso do ${NAMES[agent]} acabou.`)) return undefined
  const when = / Renova (.+?)(?:, daqui a |\. Depois disso)/.exec(error)?.[1]
  return `O limite do ${NAMES[agent]} acabou. Envie depois que renovar${when ? `, ${when}` : ''}.`
}

/** Aviso ao lado do resumo em tempo real, que é sempre escrito pelo Claude. */
export function summaryLimitText(resetsAt: number | null, now: number): string {
  const start = 'O resumo não foi atualizado porque o limite do Claude acabou.'
  return resetsAt === null || resetsAt <= now
    ? start
    : `${start} Renova ${whenText(resetsAt, now)}.`
}
