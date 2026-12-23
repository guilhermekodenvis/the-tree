// Última leitura do uso de cada conta. Sem depender dos adaptadores, para eles poderem
// perguntar daqui quando o limite renova.
import type { AgentId } from '../../shared/types'
import { fullestWindow, type AgentUsage, type UsageWindow } from '../../shared/usage'

const usages = new Map<AgentId, AgentUsage>(
  (['claude', 'codex'] as const).map((agent) => [
    agent,
    { agent, state: 'loading', windows: [], readAt: null }
  ])
)
/** Limite que uma conversa bateu: quando ele renova. */
const reached = new Map<AgentId, number>()
/** Contas que bateram num limite sem hora conhecida. Vale até a próxima leitura da conta. */
const reachedUnknown = new Set<AgentId>()
let notify: (list: AgentUsage[]) => void = () => undefined

/** Os dois lados arredondam a hora de renovar de jeitos um pouco diferentes. */
const SAME_RESET_MS = 5 * 60_000

export function onUsage(listener: (list: AgentUsage[]) => void): void {
  notify = listener
}

export function currentUsage(): AgentUsage[] {
  return [...usages.values()].map((usage) => {
    if (reachedUnknown.has(usage.agent)) {
      // Não se sabe qual limite acabou: sobe a janela que o medidor mostra, sem hora de
      // renovar (a da leitura pode ser de outro limite).
      const full = fullestWindow(usage.windows)
      const windows = usage.windows.map((w) =>
        w === full ? { ...w, percent: 100, resetsAt: null } : w
      )
      return { ...usage, windows }
    }
    const limit = reached.get(usage.agent)
    if (limit === undefined) return usage
    // A conversa já parou no limite: a janela dele está cheia, mesmo que a conta ainda
    // responda 99%. (Se a janela mudar, a hora muda junto e isto deixa de valer.)
    const windows = usage.windows.map((w) =>
      w.resetsAt !== null && Math.abs(w.resetsAt - limit) < SAME_RESET_MS
        ? { ...w, percent: 100 }
        : w
    )
    return { ...usage, windows }
  })
}

/** Leitura nova; null = conta desconectada. */
export function setUsage(agent: AgentId, windows: UsageWindow[] | null): void {
  reachedUnknown.delete(agent)
  usages.set(agent, {
    agent,
    state: windows ? 'ok' : 'off',
    windows: windows ?? [],
    readAt: windows ? Date.now() : null
  })
  notify(currentUsage())
}

/** Não deu para ler: a última leitura continua (e vence em 1 hora); sem ela, "sem dado". */
export function failUsage(agent: AgentId): void {
  const usage = usages.get(agent)
  if (usage?.state === 'ok') return
  usages.set(agent, { agent, state: 'unknown', windows: [], readAt: null })
  notify(currentUsage())
}

/** Uma conversa bateu no limite. */
export function limitReached(agent: AgentId, resetsAt: number | null): void {
  if (resetsAt === null) reachedUnknown.add(agent)
  else {
    reachedUnknown.delete(agent)
    reached.set(agent, resetsAt)
  }
  notify(currentUsage())
}

/** Quando o limite atingido renova, se a última leitura souber. */
export function knownReset(agent: AgentId): number | null {
  const fullest = fullestWindow(currentUsage().find((u) => u.agent === agent)?.windows ?? [])
  if (!fullest || fullest.percent < 100 || fullest.resetsAt === null) return null
  return fullest.resetsAt > Date.now() ? fullest.resetsAt : null
}
