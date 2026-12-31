// Quadros de atividades, um arquivo por projeto em <dados do app>/boards/<projeto>.json.
//
// Toda mudança passa por `update`, que roda uma por vez (fila única): a tela, as
// automações e os agentes podem mexer no mesmo quadro ao mesmo tempo, e duas
// gravações em paralelo partiriam da mesma versão e uma apagaria a outra.
//
// Sem arquivo (projeto novo ou de antes da 1.2) o quadro é o padrão, com as colunas
// de DEFAULT_COLUMNS; ele só é gravado na primeira mudança.
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  AUTO_MOVE_LIMIT,
  CARD_HISTORY_LIMIT,
  DEFAULT_COLUMNS,
  describeActor,
  LOOP_WARNING,
  type Board,
  type BoardCard,
  type BoardColumn,
  type CardActor,
  type CardField,
  type CardEvent,
  type ColumnRules
} from '../../shared/board'
import { powerKey } from '../../shared/integrity'
import { QUICK_PROJECT_ID } from '../../shared/types'
import { closeAll, decided, forget, isOff, openAll, type Power } from '../integrity/seal'

const MAX_TITLE = 200
const MAX_DESCRIPTION = 20_000
const MAX_COLUMN_NAME = 60

const cache = new Map<string, Board>()

/** Avisos para quem precisa saber de mudanças (a tela, as regras das colunas). */
export interface BoardHooks {
  /** O quadro mudou; `by` diz quem mudou. */
  changed(projectId: string, by: CardActor): void
}

let hooks: BoardHooks = { changed: () => undefined }

export function setHooks(next: BoardHooks): void {
  hooks = next
}

function fileOf(projectId: string): string {
  // O id é um UUID gerado pelo app; a checagem impede um caminho estranho de escapar da pasta.
  if (!/^[\w-]+$/.test(projectId)) throw new Error(`Id de projeto inválido: ${projectId}`)
  return join(app.getPath('userData'), 'boards', `${projectId}.json`)
}

function defaultBoard(projectId: string): Board {
  return {
    projectId,
    columns: DEFAULT_COLUMNS.map((name) => ({ id: randomUUID(), name })),
    cards: []
  }
}

const powersOf =
  (projectId: string) =>
  (column: BoardColumn): Power[] => [
    {
      key: powerKey.rule(projectId, column.id),
      kind: 'rule',
      value: column.rules ?? null,
      projectId,
      name: column.name
    }
  ]

/** As regras da coluna que valem agora (S21): mudadas por fora, esperam o dono conferir. */
export const rulesOf = (projectId: string, column: BoardColumn | undefined): ColumnRules | undefined =>
  column && !isOff(powerKey.rule(projectId, column.id)) ? column.rules : undefined

export async function powerOf(projectId: string, columnId: string): Promise<Power | undefined> {
  const column = (await get(projectId)).columns.find((c) => c.id === columnId)
  return column && powersOf(projectId)(column)[0]
}

/** Grava como está, com as assinaturas de agora. */
export async function reseal(projectId: string): Promise<void> {
  await update(projectId, { kind: 'automation', name: 'The Tree' }, () => undefined)
}

/** Confere o que veio do disco: descarta o que não tem forma de coluna ou card. */
function clean(projectId: string, raw: unknown): Board {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Partial<Board>
  const columns = (Array.isArray(data.columns) ? data.columns : []).filter(
    (c): c is BoardColumn => typeof c?.id === 'string' && typeof c?.name === 'string'
  )
  if (columns.length === 0) return defaultBoard(projectId)
  const opened = openAll(columns, powersOf(projectId))
  for (const column of opened) column.rules = cleanRules(column.rules) ?? undefined
  const ids = new Set(columns.map((c) => c.id))
  const cards = (Array.isArray(data.cards) ? data.cards : [])
    .filter((c): c is BoardCard => typeof c?.id === 'string' && typeof c?.title === 'string')
    .map((c) => ({
      ...c,
      // Card de uma coluna que sumiu (não deveria acontecer) vai para a primeira.
      columnId: ids.has(c.columnId) ? c.columnId : columns[0].id,
      description: typeof c.description === 'string' ? c.description : '',
      history: Array.isArray(c.history) ? c.history : []
    }))
  return { projectId, columns: opened, cards }
}

const idOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null

/** Regras com forma válida; sem nenhuma regra ligada, null. */
function cleanRules(raw: unknown): ColumnRules | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<ColumnRules>
  // Uma coisa só: com agente, a coluna não roda automação nem espera uma terminar.
  const agent = idOrNull(r.agent)
  const rules = {
    onEnter: agent ? null : idOrNull(r.onEnter),
    agent,
    onSuccess: agent ? null : idOrNull(r.onSuccess),
    onFailure: agent ? null : idOrNull(r.onFailure)
  }
  return rules.onEnter || rules.agent || rules.onSuccess || rules.onFailure ? rules : null
}

async function load(projectId: string): Promise<Board> {
  if (projectId === QUICK_PROJECT_ID) throw new Error('Os chats rápidos não têm quadro.')
  const cached = cache.get(projectId)
  if (cached) return cached
  let board: Board
  try {
    board = clean(projectId, JSON.parse(await readFile(fileOf(projectId), 'utf8')))
  } catch (err) {
    // Sem arquivo = quadro padrão. Qualquer outro erro sobe, para não gravar por cima
    // de um quadro que não conseguimos ler.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    board = defaultBoard(projectId)
  }
  cache.set(projectId, board)
  return board
}

async function save(board: Board): Promise<void> {
  const file = fileOf(board.projectId)
  await mkdir(join(file, '..'), { recursive: true })
  // Escreve num temporário e renomeia, para nunca deixar o arquivo pela metade.
  const temp = `${file}.tmp`
  const { items: columns, done } = closeAll(board.columns, powersOf(board.projectId))
  await writeFile(temp, JSON.stringify({ ...board, columns }, null, 1), 'utf8')
  await rename(temp, file)
  done()
  cache.set(board.projectId, board)
}

let queue: Promise<unknown> = Promise.resolve()

/**
 * Aplica uma mudança no quadro (uma por vez), grava e avisa. `change` recebe uma cópia
 * e pode lançar erro (nada é gravado). Devolve o quadro gravado e o que `change`
 * devolveu.
 */
export function update<T>(
  projectId: string,
  by: CardActor,
  change: (board: Board) => T
): Promise<{ board: Board; value: T }> {
  const run = queue.then(async () => {
    const board = structuredClone(await load(projectId))
    const value = change(board)
    await save(board)
    hooks.changed(projectId, by)
    return { board, value }
  })
  queue = run.catch(() => undefined)
  return run
}

export async function get(projectId: string): Promise<Board> {
  // Espera gravações em andamento, para não devolver um quadro de antes delas.
  await queue
  return load(projectId)
}

/** Apaga o quadro do projeto (ao remover o projeto do app). */
export async function remove(projectId: string): Promise<void> {
  await queue
  cache.delete(projectId)
  await rm(fileOf(projectId), { force: true })
  forget(projectId)
}

// ---- Ajudantes usados pelas operações ---------------------------------------------

function columnOf(board: Board, columnId: unknown): BoardColumn {
  const column = board.columns.find((c) => c.id === columnId)
  if (!column) throw new Error('Esta coluna não existe mais.')
  return column
}

function cardOf(board: Board, cardId: unknown): BoardCard {
  const card = board.cards.find((c) => c.id === cardId)
  if (!card) throw new Error('Este card não existe mais.')
  return card
}

function cleanText(value: unknown, max: number, what: string): string {
  const text = typeof value === 'string' ? value.trim().slice(0, max) : ''
  if (!text) throw new Error(`${what} não pode ficar vazio.`)
  return text
}

const sameActor = (a: CardActor, b: CardActor): boolean =>
  a.kind === b.kind && ('name' in a ? a.name : '') === ('name' in b ? b.name : '')

export function addEvent(card: BoardCard, event: CardEvent): void {
  card.history.push(event)
  if (card.history.length > CARD_HISTORY_LIMIT) {
    card.history.splice(0, card.history.length - CARD_HISTORY_LIMIT)
  }
}

/**
 * Põe o card na posição `index` entre os cards da coluna (fim, se passar do tamanho).
 * A lista geral só muda a ordem relativa: os cards das outras colunas não se mexem.
 */
function place(board: Board, card: BoardCard, columnId: string, index: number): void {
  board.cards = board.cards.filter((c) => c.id !== card.id)
  card.columnId = columnId
  const siblings = board.cards.filter((c) => c.columnId === columnId)
  const target = Math.max(0, Math.min(Math.trunc(index) || 0, siblings.length))
  if (target < siblings.length) {
    board.cards.splice(board.cards.indexOf(siblings[target]), 0, card)
  } else if (siblings.length > 0) {
    board.cards.splice(board.cards.indexOf(siblings[siblings.length - 1]) + 1, 0, card)
  } else {
    board.cards.push(card)
  }
}

// ---- Colunas ----------------------------------------------------------------------

export async function addColumn(projectId: string, name: unknown): Promise<Board> {
  const clean = cleanText(name, MAX_COLUMN_NAME, 'O nome da coluna')
  return (
    await update(projectId, { kind: 'user' }, (board) => {
      board.columns.push({ id: randomUUID(), name: clean })
    })
  ).board
}

export async function renameColumn(
  projectId: string,
  columnId: unknown,
  name: unknown
): Promise<Board> {
  const clean = cleanText(name, MAX_COLUMN_NAME, 'O nome da coluna')
  return (
    await update(projectId, { kind: 'user' }, (board) => {
      columnOf(board, columnId).name = clean
    })
  ).board
}

export async function moveColumn(
  projectId: string,
  columnId: unknown,
  toIndex: unknown
): Promise<Board> {
  return (
    await update(projectId, { kind: 'user' }, (board) => {
      const column = columnOf(board, columnId)
      const rest = board.columns.filter((c) => c.id !== column.id)
      const target = Math.max(0, Math.min(Math.trunc(Number(toIndex)) || 0, rest.length))
      rest.splice(target, 0, column)
      board.columns = rest
    })
  ).board
}

/**
 * Exclui a coluna. Com cards, `moveCardsTo` diz para qual coluna eles vão (vão para o
 * fim dela, na mesma ordem). Sempre sobra ao menos uma coluna.
 */
export async function removeColumn(
  projectId: string,
  columnId: unknown,
  moveCardsTo: unknown
): Promise<Board> {
  return (
    await update(projectId, { kind: 'user' }, (board) => {
      const column = columnOf(board, columnId)
      if (board.columns.length <= 1) throw new Error('O quadro precisa de pelo menos uma coluna.')
      const cards = board.cards.filter((c) => c.columnId === column.id)
      if (cards.length > 0) {
        if (moveCardsTo === column.id) throw new Error('Escolha outra coluna para os cards.')
        const target = columnOf(board, moveCardsTo)
        const now = Date.now()
        for (const card of cards) {
          place(board, card, target.id, Number.MAX_SAFE_INTEGER)
          addEvent(card, {
            at: now,
            kind: 'moved',
            from: column.name,
            to: target.name,
            by: { kind: 'user' }
          })
        }
      }
      board.columns = board.columns.filter((c) => c.id !== column.id)
    })
  ).board
}

// ---- Cards ------------------------------------------------------------------------

/** Cria um card no fim da coluna (sem coluna: a primeira). */
/** O texto de um card novo, como vai ser guardado. */
export const cardText = (input: { title?: unknown; description?: unknown }): { title: string; description: string } => ({
  title: cleanText(input.title, MAX_TITLE, 'O título do card'),
  description: typeof input.description === 'string' ? input.description.slice(0, MAX_DESCRIPTION) : ''
})

export async function addCard(
  projectId: string,
  input: { columnId?: unknown; title: unknown; description?: unknown },
  by: CardActor
): Promise<{ board: Board; card: BoardCard }> {
  const { title, description } = cardText(input)
  const { board, value } = await update(projectId, by, (board) => {
    const column =
      input.columnId === undefined || input.columnId === null
        ? board.columns[0]
        : columnOf(board, input.columnId)
    const now = Date.now()
    const card: BoardCard = {
      id: randomUUID(),
      columnId: column.id,
      title,
      description,
      createdAt: now,
      updatedAt: now,
      authors: { title: by, description: by },
      history: [{ at: now, kind: 'created', column: column.name, by }]
    }
    place(board, card, column.id, Number.MAX_SAFE_INTEGER)
    return card
  })
  return { board, card: value }
}

/**
 * Troca o título e/ou a descrição, e guarda quem trocou. O texto de outro que o dono corrige continua
 * sendo de quem escreveu; só é do dono se ele apagou tudo e escreveu de novo (`rewritten`, da tela).
 */
export async function updateCard(
  projectId: string,
  cardId: unknown,
  change: { title?: unknown; description?: unknown; rewritten?: unknown },
  by: CardActor
): Promise<{ board: Board; card: BoardCard }> {
  const title =
    change.title === undefined ? undefined : cleanText(change.title, MAX_TITLE, 'O título do card')
  const description =
    change.description === undefined
      ? undefined
      : typeof change.description === 'string'
        ? change.description.slice(0, MAX_DESCRIPTION)
        : ''
  const { board, value } = await update(projectId, by, (board) => {
    const card = cardOf(board, cardId)
    const fields: CardField[] = []
    if (title !== undefined && title !== card.title) fields.push('title')
    if (description !== undefined && description !== card.description) fields.push('description')
    if (fields.length === 0) return card
    const was = { title: card.title, description: card.description }
    if (title !== undefined) card.title = title
    if (description !== undefined) card.description = description
    card.updatedAt = Date.now()
    for (const field of fields) {
      const theirs = card.authors?.[field]?.kind !== 'user' && was[field].trim() !== ''
      const { [field]: _old, ...touched } = card.touched ?? {}
      if (by.kind === 'user' && theirs && change.rewritten !== true) {
        card.touched = { ...touched, [field]: true }
        continue
      }
      card.touched = touched
      card.authors = { ...card.authors, [field]: by }
    }
    // A descrição grava a cada pausa na digitação: trocas seguidas da mesma pessoa somam numa
    // linha só, senão uma edição longa empurraria o resto do histórico para fora do limite.
    const last = card.history.at(-1)
    if (last?.kind === 'edited' && sameActor(last.by, by)) {
      last.at = card.updatedAt
      last.fields = [...new Set([...last.fields, ...fields])]
    } else {
      addEvent(card, { at: card.updatedAt, kind: 'edited', fields, by })
    }
    return card
  })
  return { board, card: value }
}

/** Resultado de mover: `limited` = parou agora no limite de movimentos automáticos. */
export interface MoveResult {
  board: Board
  card: BoardCard
  fromColumnId: string
  moved: boolean
  limited: boolean
}

/**
 * Move o card para a posição `toIndex` da coluna (dentro da mesma coluna, só
 * reordena). Devolve também de qual coluna ele saiu, para quem precisa saber se ele
 * entrou numa coluna nova.
 *
 * Movimentos que não são seus (regra, automação, agente) contam até AUTO_MOVE_LIMIT
 * seguidos; no limite o card não sai do lugar e ganha um aviso. Um movimento seu
 * zera a conta e tira o aviso.
 */
export async function moveCard(
  projectId: string,
  cardId: unknown,
  columnId: unknown,
  toIndex: unknown,
  by: CardActor
): Promise<MoveResult> {
  const { board, value } = await update(projectId, by, (board) => {
    const card = cardOf(board, cardId)
    const target = columnOf(board, columnId)
    const from = card.columnId
    const auto = by.kind !== 'user'
    const changes = from !== target.id
    if (auto && changes && (card.autoMoves ?? 0) >= AUTO_MOVE_LIMIT) {
      // Avisa uma vez só; as tentativas seguintes também param, sem repetir o aviso.
      const first = card.warning !== LOOP_WARNING
      if (first) {
        card.warning = LOOP_WARNING
        addEvent(card, {
          at: Date.now(),
          kind: 'note',
          text: `${LOOP_WARNING} Ele ia para "${target.name}" ${describeActor(by)}. Mova o card você mesmo para as regras voltarem a valer.`
        })
      }
      return { card, from, moved: false, limited: first }
    }
    const index =
      toIndex === undefined || toIndex === null ? Number.MAX_SAFE_INTEGER : Number(toIndex)
    place(board, card, target.id, index)
    if (!auto) {
      card.autoMoves = 0
      card.warning = null
    }
    if (changes) {
      if (auto) card.autoMoves = (card.autoMoves ?? 0) + 1
      card.updatedAt = Date.now()
      addEvent(card, {
        at: card.updatedAt,
        kind: 'moved',
        from: board.columns.find((c) => c.id === from)?.name ?? 'coluna excluída',
        to: target.name,
        by
      })
    }
    return { card, from, moved: true, limited: false }
  })
  return {
    board,
    card: value.card,
    fromColumnId: value.from,
    moved: value.moved,
    limited: value.limited
  }
}

/** Liga, troca ou desliga as regras da coluna (tudo vazio = sem regra). */
export async function setColumnRules(
  projectId: string,
  columnId: unknown,
  rules: unknown
): Promise<Board> {
  const clean = cleanRules(rules)
  decided(powerKey.rule(projectId, String(columnId)))
  return (
    await update(projectId, { kind: 'user' }, (board) => {
      const column = columnOf(board, columnId)
      for (const target of [clean?.onSuccess, clean?.onFailure]) {
        if (target) columnOf(board, target)
      }
      column.rules = clean ?? undefined
    })
  ).board
}

export async function removeCard(projectId: string, cardId: unknown): Promise<Board> {
  return (
    await update(projectId, { kind: 'user' }, (board) => {
      const card = cardOf(board, cardId)
      board.cards = board.cards.filter((c) => c.id !== card.id)
    })
  ).board
}
