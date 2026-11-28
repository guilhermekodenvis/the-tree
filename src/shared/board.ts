// Quadro de atividades (aba "Atividades" do projeto): colunas lado a lado com cards,
// no estilo kanban. Um quadro por projeto, em <dados do app>/boards/<projeto>.json.
//
// A ordem das colunas e a ordem dos cards dentro de cada coluna são a ordem das
// listas no arquivo: mover é tirar da lista e pôr de volta na posição nova.

/** Colunas de um quadro novo. */
export const DEFAULT_COLUMNS = ['A fazer', 'Fazendo', 'Testes', 'Concluído']

/** Máximo de entradas no histórico de um card (as mais antigas saem). */
export const CARD_HISTORY_LIMIT = 200

/** Quem fez a mudança: você na tela, uma automação ou um agente (com o nome). */
export type CardActor =
  { kind: 'user' } | { kind: 'automation'; name: string } | { kind: 'agent'; name: string }

/** Uma linha do histórico do card. Colunas guardam o nome da época. */
export type CardEvent =
  | { at: number; kind: 'created'; column: string; by: CardActor }
  | { at: number; kind: 'moved'; from: string; to: string; by: CardActor }

export interface BoardColumn {
  id: string
  name: string
}

export interface BoardCard {
  id: string
  columnId: string
  title: string
  /** Markdown. */
  description: string
  createdAt: number
  updatedAt: number
  history: CardEvent[]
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
