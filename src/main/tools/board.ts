// Ferramentas "Atividades" para os agentes: ver e mexer no quadro do projeto da
// conversa (nunca no de outro projeto). Criar e mover passam pelas regras das colunas,
// como qualquer movimento seu, e contam no limite de movimentos automáticos.
//
// Nesta versão os agentes não excluem cards nem colunas (decisão do dono).
// Coluna que roda automação com agente, código ou e-mail pede o dono antes (S30).
import type { Board, CardActor } from '../../shared/board'
import * as store from '../boards/store'
import { authorizeCard, refuseCardEdit } from './project'
import type { Caller, Content, ToolDef } from './server'

/** O que as ferramentas precisam das regras do quadro (ligado em ipc.ts). */
export interface BoardActions {
  addCard(
    projectId: string,
    input: { columnId?: unknown; title: unknown; description?: unknown },
    by: CardActor
  ): Promise<{ card: { id: string; columnId: string } }>
  moveCard(
    projectId: string,
    cardId: unknown,
    columnId: unknown,
    toIndex: unknown,
    by: CardActor
  ): Promise<{ moved: boolean; fromColumnId: string; card: { warning?: string | null } }>
  handOver(
    projectId: string,
    cardId: string,
    columnId: string,
    mover: { owner: string; signal: AbortSignal; created: boolean }
  ): Promise<string>
}

let actions: BoardActions | null = null

export function setBoardActions(next: BoardActions): void {
  actions = next
}

function need(): BoardActions {
  if (!actions) throw new Error('O quadro não está disponível agora.')
  return actions
}

const json = (value: unknown): Content[] => [{ type: 'text', text: JSON.stringify(value, null, 1) }]
const agent = (caller: Caller): CardActor => ({ kind: 'agent', name: caller.actor })

/** Acha a coluna pelo id ou pelo nome (o agente costuma saber só o nome). */
function findColumn(board: Board, value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  const column =
    board.columns.find((c) => c.id === text) ??
    board.columns.find((c) => c.name.toLowerCase() === text.toLowerCase())
  if (!column) {
    throw new Error(
      `Coluna não encontrada: "${text}". Colunas do quadro: ${board.columns.map((c) => c.name).join(', ')}.`
    )
  }
  return column.id
}

/** O quadro do jeito que o agente lê: colunas com os cards dentro. */
function view(board: Board) {
  return {
    colunas: board.columns.map((column) => ({
      id: column.id,
      nome: column.name,
      cards: board.cards
        .filter((card) => card.columnId === column.id)
        .map((card) => ({
          id: card.id,
          titulo: card.title,
          descricao:
            card.description.length > 200 ? `${card.description.slice(0, 200)}…` : card.description
        }))
    }))
  }
}

export const BOARD_TOOLS: ToolDef[] = [
  {
    connector: 'board',
    name: 'board_list',
    description:
      'Mostra o quadro de atividades (kanban) do projeto: as colunas, na ordem, e os cards de cada uma (id, título e o começo da descrição).',
    inputSchema: { type: 'object', properties: {} },
    async run(_args, caller) {
      return json(view(await store.get(caller.projectId)))
    }
  },
  {
    connector: 'board',
    name: 'card_create',
    description:
      'Cria um card no quadro de atividades do projeto. Coluna pelo nome ou id (padrão: a primeira). Se a coluna tiver regra, ela dispara como se você tivesse criado o card. Se ela entregar a outro agente ou rodar uma automação, o dono pode ter de autorizar, e a resposta só vem depois.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Título do card.' },
        description: { type: 'string', description: 'Descrição em Markdown (opcional).' },
        column: { type: 'string', description: 'Nome ou id da coluna (opcional).' }
      },
      required: ['title']
    },
    waits: true,
    async run(args, caller, signal) {
      const board = await store.get(caller.projectId)
      const columnId = args.column === undefined ? board.columns[0].id : findColumn(board, args.column)
      const text = store.cardText(args)
      await authorizeCard(caller, columnId, null, text, signal)
      const { card } = await need().addCard(
        caller.projectId,
        { columnId, ...text },
        agent(caller)
      )
      const mover = { owner: caller.owner, signal, created: true }
      const entrega = await need().handOver(caller.projectId, card.id, card.columnId, mover)
      return json({ criado: card.id, ...(entrega && { entrega }) })
    }
  },
  {
    connector: 'board',
    name: 'card_update',
    description: 'Troca o título e/ou a descrição (Markdown) de um card do quadro, pelo id.',
    inputSchema: {
      type: 'object',
      properties: {
        card_id: { type: 'string', description: 'Id do card (veja em board_list).' },
        title: { type: 'string', description: 'Título novo (opcional).' },
        description: { type: 'string', description: 'Descrição nova (opcional).' }
      },
      required: ['card_id']
    },
    async run(args, caller) {
      if (args.title === undefined && args.description === undefined) {
        throw new Error('Informe "title" e/ou "description".')
      }
      await refuseCardEdit(caller, args.card_id)
      await store.updateCard(
        caller.projectId,
        args.card_id,
        { title: args.title, description: args.description },
        agent(caller)
      )
      return json({ atualizado: args.card_id })
    }
  },
  {
    connector: 'board',
    name: 'card_move',
    description:
      'Move um card para outra coluna do quadro (pelo nome ou id da coluna); ele vai para o fim dela. As regras da coluna de destino disparam como num movimento feito pelo usuário. Se ela entregar a outro agente ou rodar uma automação, o dono pode ter de autorizar, e a resposta só vem depois.',
    inputSchema: {
      type: 'object',
      properties: {
        card_id: { type: 'string', description: 'Id do card (veja em board_list).' },
        column: { type: 'string', description: 'Nome ou id da coluna de destino.' }
      },
      required: ['card_id', 'column']
    },
    waits: true,
    async run(args, caller, signal) {
      const board = await store.get(caller.projectId)
      const columnId = findColumn(board, args.column)
      const card = board.cards.find((c) => c.id === args.card_id)
      if (card && card.columnId !== columnId) await authorizeCard(caller, columnId, card.id, card, signal)
      const result = await need().moveCard(
        caller.projectId,
        args.card_id,
        columnId,
        null,
        agent(caller)
      )
      if (!result.moved) {
        throw new Error(result.card.warning ?? 'O card não pôde ser movido.')
      }
      const cardId = String(args.card_id)
      const mover = { owner: caller.owner, signal, created: false }
      const entrega =
        result.fromColumnId === columnId
          ? ''
          : await need().handOver(caller.projectId, cardId, columnId, mover)
      return json({ movido: cardId, ...(entrega && { entrega }) })
    }
  }
]
