// Quando ler o uso das contas: ao abrir o app, depois de cada resposta e a cada 5 minutos
// com a janela à vista. A leitura não gasta limite, mas sem conversa aberta ela inicia o
// agente por um instante; por isso, com o app escondido na bandeja, nada é lido.
import { claudeConnected, withCodex } from '../accounts/service'
import { openClaudeQuery } from '../agents/claude'
import { openCodexRequest } from '../agents/codex'
import type { AgentId } from '../../shared/types'
import type { AgentUsage, UsageWindow } from '../../shared/usage'
import { readClaudeUsage } from './claude'
import { readCodexUsage } from './codex'
import { failUsage, onUsage, setUsage } from './state'

const EVERY_MS = 5 * 60_000
/** Várias conversas terminando juntas viram uma leitura só. */
const SETTLE_MS = 1500

const SIMULATE_ARG = '--simular-uso='

const lastTry = new Map<AgentId, number>()
const running = new Set<AgentId>()
const timers = new Map<AgentId, NodeJS.Timeout>()
let simulated = false

async function read(agent: AgentId): Promise<void> {
  if (running.has(agent) || simulated) return
  running.add(agent)
  lastTry.set(agent, Date.now())
  try {
    if (agent === 'claude') {
      const connected = await claudeConnected()
      setUsage('claude', connected ? await readClaudeUsage(openClaudeQuery()) : null)
    } else {
      const open = openCodexRequest()
      setUsage('codex', await (open ? readCodexUsage(open) : withCodex(readCodexUsage)))
    }
  } catch (err) {
    // Falha nunca vai para a tela (S6).
    console.error(`Uso do ${agent} não lido:`, err instanceof Error ? err.message : err)
    failUsage(agent)
  } finally {
    running.delete(agent)
  }
}

/** Uma resposta terminou, ou a conta mudou: lê daqui a pouco. */
export function refreshUsage(agent: AgentId): void {
  if (timers.has(agent)) return
  timers.set(
    agent,
    setTimeout(() => {
      timers.delete(agent)
      void read(agent)
    }, SETTLE_MS)
  )
}

/** Lê o que tiver mais de 5 minutos, se a janela estiver à vista. */
function refreshOld(visible: () => boolean): void {
  if (!visible()) return
  for (const agent of ['claude', 'codex'] as const) {
    if (Date.now() - (lastTry.get(agent) ?? 0) >= EVERY_MS) void read(agent)
  }
}

/**
 * Só em desenvolvimento, para ver as cores e os estados sem gastar o limite:
 * --simular-uso=claude:86:65,codex:100:42 (percentual e minutos para renovar), ou
 * "sem-dado", "carregando" e "desconectada" no lugar dos números.
 */
function simulate(value: string): void {
  simulated = true
  for (const part of value.split(',')) {
    const [name, percent, minutes] = part.split(':')
    const agent: AgentId = name === 'codex' ? 'codex' : 'claude'
    if (percent === 'desconectada') setUsage(agent, null)
    else if (percent === 'sem-dado') failUsage(agent)
    else if (percent !== 'carregando') {
      const window: UsageWindow = {
        kind: 'session',
        hours: 5,
        percent: Number(percent),
        resetsAt: minutes ? Date.now() + Number(minutes) * 60_000 : null
      }
      const week = Date.now() + 3 * 24 * 60 * 60_000
      setUsage(agent, [window, { kind: 'week', percent: 41, resetsAt: week }])
    }
  }
}

export function startUsage(hooks: {
  changed(list: AgentUsage[]): void
  /** A janela está à vista (nem escondida nem minimizada). */
  visible(): boolean
  /** Avisa quando a janela volta à vista. */
  onVisible(listener: () => void): void
  /** App em desenvolvimento: aceita --simular-uso. */
  dev: boolean
}): void {
  onUsage(hooks.changed)
  const arg = hooks.dev && process.argv.find((a) => a.startsWith(SIMULATE_ARG))
  if (arg) return simulate(arg.slice(SIMULATE_ARG.length))
  // Ao abrir, lê mesmo escondido: o medidor já está pronto quando você abrir a janela.
  void read('claude')
  void read('codex')
  hooks.onVisible(() => refreshOld(hooks.visible))
  setInterval(() => refreshOld(hooks.visible), 60_000)
}
