// Quadro de atividades (aba "Atividades" do projeto): colunas lado a lado com cards,
// no estilo kanban. Um quadro por projeto, em <dados do app>/boards/<projeto>.json.
//
// A ordem das colunas e a ordem dos cards dentro de cada coluna são a ordem das
// listas no arquivo: mover é tirar da lista e pôr de volta na posição nova.
//
// Cada coluna pode ter regras ligadas às automações (ver main/boards/rules.ts): quando
// um card entra nela, roda uma automação; quando a automação termina, o card vai
// para outra coluna.
import type { RunStatus } from './automation'
import { whenText } from './usage'

/** Colunas de um quadro novo. */
export const DEFAULT_COLUMNS = ['A fazer', 'Fazendo', 'Testes', 'Concluído']

/** Máximo de entradas no histórico de um card (as mais antigas saem). */
export const CARD_HISTORY_LIMIT = 200

/**
 * Movimentos automáticos seguidos (por regras, automações ou agentes) que um card
 * pode ter sem uma ação sua. Protege contra regras que mandam o card de um lado para o
 * outro sem fim.
 */
export const AUTO_MOVE_LIMIT = 10

export const LOOP_WARNING = 'Parei: este card ficou indo e voltando entre colunas.'

/** Quem fez a mudança: você na tela, uma automação ou um agente (com o nome). */
export type CardActor =
  { kind: 'user' } | { kind: 'automation'; name: string } | { kind: 'agent'; name: string }

/** Textos do card que alguém escreve. */
export type CardField = 'title' | 'description'

/** Uma linha do histórico do card. Colunas e automações guardam o nome da época. */
export type CardEvent =
  | { at: number; kind: 'created'; column: string; by: CardActor }
  | { at: number; kind: 'moved'; from: string; to: string; by: CardActor }
  /** Título ou descrição trocados. Várias trocas seguidas da mesma pessoa são uma linha só. */
  | { at: number; kind: 'edited'; fields: CardField[]; by: CardActor }
  /** Uma automação disparada pela regra de uma coluna mudou de estado. */
  | {
      at: number
      kind: 'run'
      automationId: string
      runId: string
      automation: string
      status: RunStatus
    }
  /** Explicação de algo que a regra fez (ou deixou de fazer). */
  | { at: number; kind: 'note'; text: string }

/** O que acontece quando um card entra na coluna. Ausente = nada. */
export interface ColumnRules {
  /** Automação que roda; null = nenhuma. */
  onEnter: string | null
  /** Agente que recebe o card (S23). A coluna faz uma coisa só: com ele, `onEnter` é null. */
  agent?: string | null
  /** Coluna para onde o card vai quando a automação termina bem; null = fica. */
  onSuccess: string | null
  /** Coluna para onde vai quando ela falha, é recusada, expira ou é cancelada. */
  onFailure: string | null
}

export interface BoardColumn {
  id: string
  name: string
  rules?: ColumnRules
}

/**
 * Execução que a regra de uma coluna disparou para o card. Fica no arquivo do quadro
 * (e não só na memória) para o "mover ao terminar" valer mesmo depois de o app fechar,
 * como numa aprovação que espera dias.
 */
export interface CardRun {
  automationId: string
  runId: string
  /** Coluna cuja regra disparou: se o card saiu dela, o "mover ao terminar" não vale. */
  columnId: string
  /** Último estado conhecido da execução. */
  status: RunStatus
  /** Você já abriu a execução (tira o "Falhou" vermelho do card). */
  seen: boolean
  /** O fim da execução já foi tratado (movido ou explicado no histórico). */
  handled: boolean
}

export interface BoardCard {
  id: string
  columnId: string
  title: string
  /** Markdown. */
  description: string
  /** Quem escreveu cada texto como ele está agora. Ausente = card de antes da 0.1.8. */
  authors?: Partial<Record<CardField, CardActor>>
  /**
   * Textos de outra pessoa que o dono corrigiu. Continuam sendo de quem escreveu: uma vírgula do dono
   * não transforma o que um agente pediu em ordem dele (S23).
   */
  touched?: Partial<Record<CardField, true>>
  createdAt: number
  updatedAt: number
  history: CardEvent[]
  /** Última execução disparada por uma regra para este card. */
  run?: CardRun | null
  /** Último agente que recebeu este card pela regra da coluna. */
  handed?: { agentId: string; name: string; at: number }
  /** Movimentos automáticos seguidos desde a última ação sua (ver AUTO_MOVE_LIMIT). */
  autoMoves?: number
  /** Aviso no card (ex.: parou por ir e voltar). Some quando você move o card. */
  warning?: string | null
}

export interface Board {
  projectId: string
  /** Na ordem da tela, da esquerda para a direita. */
  columns: BoardColumn[]
  /** Os de cada coluna na ordem da tela, de cima para baixo. */
  cards: BoardCard[]
}

/** Cards de uma coluna, na ordem. */
export function cardsOf(board: Board, columnId: string): BoardCard[] {
  return board.cards.filter((card) => card.columnId === columnId)
}

/** A coluna tem alguma regra ligada? */
export function hasRules(column: BoardColumn): boolean {
  const r = column.rules
  return !!r && (!!r.onEnter || !!r.agent || !!r.onSuccess || !!r.onFailure)
}

/** Um texto do card e quem o escreveu. `by` null = card de antes da 0.1.8, sem autor guardado. */
export interface CardPart {
  field: CardField
  by: CardActor | null
  /** Quem escreveu o que está lá mudou um texto que já existia. */
  edited: boolean
  /** O dono mexeu no texto de outro. */
  touched?: boolean
  text: string
}

/** Um card a caminho de um agente. `moved`: agente que o moveu; null = o dono. */
export interface CardDelivery {
  moved: string | null
  parts: CardPart[]
}

/** Os textos do card; a descrição vazia fica de fora. */
export function cardParts(card: BoardCard): CardPart[] {
  const fields: CardField[] = card.description.trim() ? ['title', 'description'] : ['title']
  return fields.map((field) => ({
    field,
    by: card.authors?.[field] ?? null,
    edited: card.history.some((e) => e.kind === 'edited' && e.fields.includes(field)),
    ...(card.touched?.[field] && { touched: true }),
    text: card[field]
  }))
}

/** "Escrito por Dev", "Editado por você", "Escrito por Dev, editado por você", "Autor não registrado". */
export function authorLabel({ by, edited, touched }: Pick<CardPart, 'by' | 'edited' | 'touched'>): string {
  const yours = touched ? ', editado por você' : ''
  if (!by) return `Autor não registrado${yours}`
  if (touched && by.kind !== 'user') return `Escrito por ${by.name}${yours}`
  return `${edited ? 'Editado' : 'Escrito'} por ${by.kind === 'user' ? 'você' : by.name}`
}

/** "por você", "pela automação X", "por um agente (X)". */
export function describeActor(by: CardActor): string {
  switch (by.kind) {
    case 'user':
      return 'por você'
    case 'automation':
      return `pela automação ${by.name}`
    case 'agent':
      return `por um agente (${by.name})`
  }
}

/** "Entregue a Ana · às 18:40" */
export const handedText = (handed: { name: string; at: number }, now: number): string =>
  `Entregue a ${handed.name} · ${whenText(handed.at, now).replace(/^às /, '')}`

/** Estado da automação mostrado no card; null = nada a mostrar. */
export function cardRunBadge(run: CardRun | null | undefined): {
  label: string
  tone: 'info' | 'attention' | 'danger'
} | null {
  if (!run) return null
  switch (run.status) {
    case 'queued':
      return { label: 'Na fila', tone: 'info' }
    case 'running':
      return { label: 'Rodando', tone: 'info' }
    case 'waiting':
      return { label: 'Aguardando você', tone: 'attention' }
    case 'failed':
      // Vermelho até você abrir a execução.
      return run.seen ? null : { label: 'Falhou', tone: 'danger' }
    default:
      return null
  }
}
