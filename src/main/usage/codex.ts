// Uso da conta do ChatGPT: account/rateLimits/read do Codex app-server. É uma pergunta à
// conta, sem mensagem para o modelo.
import type { UsageWindow } from '../../shared/usage'

const WEEK_MINUTES = 7 * 24 * 60
const TIMEOUT_MS = 20_000

/** O que as leituras usam da ligação com o Codex (aberta ou temporária). */
export type CodexRequest = <T>(method: string, params: unknown) => Promise<T>

interface RawWindow {
  usedPercent?: number
  windowDurationMins?: number | null
  resetsAt?: number | null
}

/** Janelas de uma leitura (ou de um aviso account/rateLimits/updated). */
export function codexWindows(snapshot: unknown): UsageWindow[] {
  const { primary, secondary } = (snapshot ?? {}) as {
    primary?: RawWindow | null
    secondary?: RawWindow | null
  }
  return [primary, secondary].flatMap((w): UsageWindow[] => {
    if (typeof w?.usedPercent !== 'number') return []
    const minutes = w.windowDurationMins ?? 300
    return [
      {
        ...(minutes >= WEEK_MINUTES
          ? { kind: 'week' as const }
          : { kind: 'session' as const, hours: Math.max(1, Math.round(minutes / 60)) }),
        percent: w.usedPercent,
        // O Codex manda em segundos.
        resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : null
      }
    ]
  })
}

/** Lê o uso; null = nenhuma conta conectada. */
export async function readCodexUsage(request: CodexRequest): Promise<UsageWindow[] | null> {
  const work = (async () => {
    const { account } = await request<{ account: unknown }>('account/read', {})
    if (!account) return null
    const { rateLimits } = await request<{ rateLimits: unknown }>('account/rateLimits/read', {})
    const windows = codexWindows(rateLimits)
    if (windows.length === 0) throw new Error('A conta não informou nenhuma janela.')
    return windows
  })()
  let timer: NodeJS.Timeout
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('O Codex não respondeu o uso.')), TIMEOUT_MS)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}
