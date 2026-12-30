// Integridade dos dados que dão poder (regra S21): o que a tela mostra para o dono conferir.
import type { DiffLine } from './lines'

/** Cada tipo de poder que o app assina. */
export type PowerKind =
  | 'ceo'
  | 'bypass'
  | 'instructions'
  | 'skills'
  | 'skill'
  | 'automation'
  | 'sites'
  | 'run'
  | 'rule'
  | 'mcp'
  | 'connector'
  | 'engine'

/** Um poder desligado até o dono conferir. */
export interface OffPower {
  key: string
  kind: PowerKind
  /** Da primeira abertura da 0.1.8: não mudou por fora, só falta o dono confirmar. */
  first: boolean
  /** Projeto do item; null = vale para o app todo. */
  projectId: string | null
  project: string
  /** Pasta do projeto que não existe mais. */
  folderMissing: boolean
  /** Agente, skill, automação... */
  name: string
  /** "O bypass de Dev foi ligado." */
  what: string
  /** "Dev pede autorização" */
  effect: string
  /** Antes e agora. `before` null = o app não guardou o valor de antes. */
  before: string | null
  now: string
  lines: DiffLine[]
  /** O que o dono está vendo: aceitar só vale para isto. */
  print: string
  /** O dono escolheu "Manter desligado": sai da faixa. */
  quiet: boolean
  /** Não deu para ler o item: só dá para manter desligado. */
  broken?: boolean
  /** Skill: onde está o arquivo, e se dá para usá-la. */
  file?: string
  fileMissing?: boolean
  byAgent?: boolean
}

/** Por que o dono não consegue aceitar: o item mudou de novo, ou não deu para gravar. */
export type AcceptResult = { ok: true } | { ok: false; why: 'changed' | 'failed' }

export const powerKey = {
  ceo: (projectId: string, id: string): string => `ceo:${projectId}:${id}`,
  bypass: (projectId: string, id: string): string => `bypass:${projectId}:${id}`,
  instructions: (projectId: string, id: string): string => `instructions:${projectId}:${id}`,
  skills: (projectId: string, id: string): string => `skills:${projectId}:${id}`,
  rule: (projectId: string, columnId: string): string => `rule:${projectId}:${columnId}`,
  run: (automationId: string, runId: string): string => `run:${automationId}:${runId}`,
  one: (kind: 'skill' | 'automation' | 'sites' | 'mcp' | 'connector' | 'engine', id: string): string =>
    `${kind}:${id}`
}
