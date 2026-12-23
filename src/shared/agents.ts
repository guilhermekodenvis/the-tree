// Os agentes que o The Tree conhece, com os modelos e níveis de esforço que dá
// para escolher em cada conversa. Usado pelo processo principal (nomes padrão,
// validação, o que mandar ao agente) e pela interface (menus e rótulos).
import type { AgentId, AgentSettings } from './types'

export interface Choice {
  /** Valor enviado ao agente. */
  id: string
  /** Rótulo mostrado na interface. */
  label: string
  /**
   * false = modelo antigo: continua valendo (conversas que já usam não mudam), mas só
   * aparece no menu de quem já está nele. Ausente = aparece sempre.
   */
  recent?: boolean
}

/**
 * Modelos, esforços e padrões de um agente, como o próprio Claude Code e o Codex
 * informam (agents/catalog.ts). Chega ao app sozinho: não há lista fixa para atualizar.
 */
export interface AgentCatalog {
  agent: AgentId
  models: Choice[]
  efforts: Choice[]
  defaults: AgentSettings
}

export interface AgentInfo {
  id: AgentId
  /** Nome curto mostrado na interface. */
  name: string
  /** Ferramenta que roda por baixo. */
  tool: string
  /** Modelos que dá para escolher; vazio = o agente usa um modelo fixo. */
  models: Choice[]
  /** Níveis de esforço (quanto o modelo pensa antes de responder). */
  efforts: Choice[]
  /** O que uma conversa nova usa. */
  defaults: AgentSettings
}

/**
 * Os agentes e, até a primeira leitura do catálogo, a lista conhecida quando esta
 * versão do app saiu. Depois, `setCatalog` troca modelos, esforços e padrões pelo que
 * o Claude Code e o Codex informam (nos dois processos: o principal lê dos agentes e a
 * tela recebe dele).
 */
export const AGENTS: AgentInfo[] = [
  {
    id: 'claude',
    name: 'Claude',
    tool: 'Claude Code',
    models: [
      { id: 'claude-opus-5-6', label: 'Opus 5.6' },
      { id: 'claude-fable-5-2', label: 'Fable 5.2' },
      { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6' },
      { id: 'claude-opus-5-5', label: 'Opus 5.5', recent: false },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', recent: false }
    ],
    efforts: [
      { id: 'low', label: 'Baixo' },
      { id: 'medium', label: 'Médio' },
      { id: 'high', label: 'Alto' },
      { id: 'xhigh', label: 'Extra' }
    ],
    defaults: { model: 'claude-opus-5-5', effort: 'high' }
  },
  {
    id: 'codex',
    name: 'ChatGPT',
    tool: 'Codex',
    models: [
      { id: 'gpt-6.3-astra', label: '6.3 Astra' },
      { id: 'gpt-6.2-astra', label: '6.2 Astra' },
      { id: 'gpt-6.2-sol', label: '6.2 Sol' }
    ],
    efforts: [
      { id: 'low', label: 'Baixo' },
      { id: 'medium', label: 'Médio' },
      { id: 'high', label: 'Elevado' },
      { id: 'xhigh', label: 'Muito elevado' }
    ],
    defaults: { model: 'gpt-6.2-sol', effort: 'medium' }
  }
]

/** Troca modelos, esforços e padrões pelos do catálogo (o que não vier fica como está). */
export function setCatalog(list: AgentCatalog[]): void {
  for (const entry of list) {
    const info = AGENTS.find((agent) => agent.id === entry.agent)
    if (!info || entry.models.length === 0) continue
    info.models = entry.models
    if (entry.efforts.length > 0) info.efforts = entry.efforts
    info.defaults = entry.defaults
  }
}

/** O catálogo atual (para a tela receber do processo principal). */
export function currentCatalog(): AgentCatalog[] {
  return AGENTS.map((a) => ({ agent: a.id, models: a.models, efforts: a.efforts, defaults: a.defaults }))
}

/** Modelos do menu: os atuais e, se for o caso, o antigo que já está escolhido. */
export function menuModels(agent: AgentId, current: string | null | undefined): Choice[] {
  return (agentInfo(agent)?.models ?? []).filter((c) => c.recent !== false || c.id === current)
}

/** O agente ainda existe no app? (Dados antigos podem citar o Gemini, que saiu.) */
export function isKnownAgent(id: unknown): id is AgentId {
  return AGENTS.some((agent) => agent.id === id)
}

export function agentInfo(id: AgentId): AgentInfo | undefined {
  return AGENTS.find((agent) => agent.id === id)
}

export function agentName(id: AgentId): string {
  return agentInfo(id)?.name ?? id
}

/**
 * Modelo e esforço válidos para o agente: o que foi salvo, se ainda existir na
 * lista, ou o padrão do agente.
 */
export function resolveSettings(
  agent: AgentId,
  saved: Partial<AgentSettings> | undefined
): AgentSettings {
  const info = agentInfo(agent)
  if (!info) return { model: null, effort: null }
  const known = (list: Choice[], value: string | null | undefined): value is string =>
    typeof value === 'string' && list.some((c) => c.id === value)
  return {
    model: known(info.models, saved?.model) ? saved.model : info.defaults.model,
    effort: known(info.efforts, saved?.effort) ? saved.effort : info.defaults.effort
  }
}
