// Quais agentes estão prontos para uso: só eles aparecem nos menus de "novo agente",
// "novo chat rápido" e no passo de agente das automações (pedido do dono). Pronto =
// conta conectada (Claude e ChatGPT) ou chave salva (Gemini).
//
// O status fica guardado aqui, compartilhado pela tela toda: conferir o ChatGPT leva
// uns 15 s (o Codex precisa abrir), então ninguém deve esperar por isso ao abrir um
// menu. A primeira leitura começa assim que algum componente usa o hook; abrir um
// menu confere de novo em segundo plano, mostrando o que já se sabia.
import { useEffect, useState } from 'react'
import { AGENTS, type AgentInfo } from '../../../shared/agents'
import type { AccountStatus } from '../../../shared/types'

/** Abrir menus seguidos não confere de novo antes disso (cada conferência abre o Codex). */
const FRESH_MS = 60_000

let accounts: AccountStatus[] | null = null
let checkedAt = 0
let pending: Promise<void> | null = null
const listeners = new Set<() => void>()

function publish(next: AccountStatus[]): void {
  accounts = next
  checkedAt = Date.now()
  listeners.forEach((listener) => listener())
}

/** Confere de novo as contas (uma leitura por vez), se a última já tem mais de 1 min. */
export function refreshAgentStatus(): Promise<void> {
  if (pending) return pending
  if (accounts && Date.now() - checkedAt < FRESH_MS) return Promise.resolve()
  pending = window.api.accounts
    .status()
    .then(publish)
    // Sem conseguir conferir, nenhum agente é escondido: é melhor deixar tentar e o
    // próprio agente dizer o que falta do que sumir com ele.
    .catch((err: unknown) =>
      publish(
        AGENTS.map((agent) => ({
          id: agent.id,
          connected: false,
          detail: null,
          error: err instanceof Error ? err.message : String(err)
        }))
      )
    )
    .finally(() => (pending = null))
  return pending
}

/** Atualiza o que se sabe de uma conta, quando outra tela acabou de conferir. */
export function updateAgentStatus(status: AccountStatus[]): void {
  // Antes da primeira leitura terminar não se sabe o resto; ela já vai trazer tudo.
  if (!accounts) return
  const changed = new Map(status.map((s) => [s.id, s]))
  publish(accounts.map((a) => changed.get(a.id) ?? a))
}

function ready(agent: AgentInfo, list: AccountStatus[]): boolean {
  const status = list.find((a) => a.id === agent.id)
  // Conta que não deu para conferir continua aparecendo (veja refreshAgentStatus).
  return !!status && (status.connected || !!status.error)
}

/** Agentes prontos para uso; null enquanto a primeira conferência não terminou. */
export function useReadyAgents(): AgentInfo[] | null {
  const [list, setList] = useState(accounts)
  useEffect(() => {
    const listener = (): void => setList(accounts)
    listeners.add(listener)
    listener()
    if (!accounts) void refreshAgentStatus()
    return () => {
      listeners.delete(listener)
    }
  }, [])
  return list ? AGENTS.filter((agent) => ready(agent, list)) : null
}
