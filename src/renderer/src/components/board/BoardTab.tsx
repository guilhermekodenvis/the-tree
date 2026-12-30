// Aba "Atividades" do projeto: um quadro kanban com colunas lado a lado e cards.
//
// Arrastar usa o arrastar nativo do navegador (o mesmo da lista de conversas), sem
// biblioteca: o app já faz assim e não precisa de mais nada para colunas e cards.
// Pelo teclado, Alt+setas movem o card (↑/↓ na coluna, ←/→ entre colunas) e a coluna
// (←/→, com o foco no título dela).
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import {
  cardRunBadge,
  cardsOf,
  handedText,
  hasRules,
  type Board,
  type BoardCard,
  type BoardColumn
} from '../../../../shared/board'
import type { Project } from '../../../../shared/types'
import { useBoard, type BoardState } from '../../hooks/useBoard'
import { Button, IconButton } from '../ui/Button'
import { FloatingMenu } from '../ui/FloatingMenu'
import { Icon } from '../ui/Icon'
import { CardPanel } from './CardPanel'
import { RulesPanel } from './RulesPanel'

type Drag = { kind: 'card'; id: string } | { kind: 'column'; id: string } | null
/** Onde o card arrastado vai cair: coluna e posição entre os cards dela. */
type CardDrop = { columnId: string; index: number } | null

/** Execução a abrir na aba Automações (estado no card, link no histórico). */
export interface RunLink {
  automationId: string
  runId: string
}

interface Props {
  project: Project
  onOpenRun(target: RunLink): void
  /** Abre a conversa do agente que recebeu um card. */
  onOpenAgent(conversationId: string): void
  /** Card a abrir (clique num aviso do Windows). */
  openCard: string | null
  onCardOpened(): void
}

export function BoardTab({
  project,
  onOpenRun,
  onOpenAgent,
  openCard: target,
  onCardOpened
}: Props) {
  const state = useBoard(project.id)
  const { board } = state
  const [openCard, setOpenCard] = useState<string | null>(null)
  /** Coluna com o painel de regras aberto (no lugar do painel do card). */
  const [rulesOf, setRulesOf] = useState<string | null>(null)
  const [drag, setDrag] = useState<Drag>(null)
  const [cardDrop, setCardDrop] = useState<CardDrop>(null)
  const [columnDrop, setColumnDrop] = useState<number | null>(null)

  // Card aberto que sumiu (excluído por outro caminho): fecha o painel.
  useEffect(() => {
    if (openCard && board && !board.cards.some((c) => c.id === openCard)) setOpenCard(null)
  }, [board, openCard])

  // Clique num aviso do Windows: abre o card.
  useEffect(() => {
    if (!target) return
    setRulesOf(null)
    setOpenCard(target)
    onCardOpened()
  }, [target, onCardOpened])

  const openCardPanel = (id: string): void => {
    setRulesOf(null)
    setOpenCard(id)
  }

  if (!board) {
    return (
      <div className="board-layout">
        {state.error ? (
          <p className="notice" role="alert">
            {state.error}
          </p>
        ) : (
          <p className="tree-note">Carregando o quadro…</p>
        )}
      </div>
    )
  }

  const endDrag = (): void => {
    setDrag(null)
    setCardDrop(null)
    setColumnDrop(null)
  }

  /** Solta o card: a posição conta sem ele mesmo (ao descer na mesma coluna, uma a menos). */
  const dropCard = (cardId: string, target: NonNullable<CardDrop>): void => {
    const card = board.cards.find((c) => c.id === cardId)
    if (!card) return
    let index = target.index
    if (card.columnId === target.columnId) {
      const from = cardsOf(board, target.columnId).findIndex((c) => c.id === cardId)
      if (from < index) index -= 1
      if (from === index) return
    }
    void state.moveCard(cardId, target.columnId, index)
  }

  const dropColumn = (columnId: string, index: number): void => {
    const from = board.columns.findIndex((c) => c.id === columnId)
    const to = from < index ? index - 1 : index
    if (to !== from) void state.moveColumn(columnId, to)
  }

  const current = openCard ? (board.cards.find((c) => c.id === openCard) ?? null) : null
  const rulesColumn = rulesOf ? (board.columns.find((c) => c.id === rulesOf) ?? null) : null

  return (
    <div className="board-layout">
      <div className="board-main">
        {state.error && (
          <p className="notice board__notice" role="alert">
            {state.error}
          </p>
        )}
        <div
          className="board"
          onDragOver={(event) => {
            if (drag?.kind === 'column') event.preventDefault()
          }}
          onDrop={(event) => {
            event.preventDefault()
            if (drag?.kind === 'column' && columnDrop !== null) dropColumn(drag.id, columnDrop)
            endDrag()
          }}
        >
          {board.columns.map((column, index) => (
            <Column
              key={column.id}
              board={board}
              column={column}
              index={index}
              state={state}
              drag={drag}
              cardDrop={cardDrop}
              dropBefore={columnDrop === index}
              dropAfter={columnDrop === board.columns.length && index === board.columns.length - 1}
              selectedCard={openCard}
              onOpenCard={openCardPanel}
              onOpenRules={() => {
                setOpenCard(null)
                setRulesOf(column.id)
              }}
              onOpenRun={onOpenRun}
              onOpenAgent={onOpenAgent}
              onDragCard={(id) => setDrag({ kind: 'card', id })}
              onDragColumn={() => setDrag({ kind: 'column', id: column.id })}
              onEndDrag={endDrag}
              onCardDropTarget={setCardDrop}
              onColumnDropTarget={setColumnDrop}
              onDropCard={() => {
                if (drag?.kind === 'card' && cardDrop) dropCard(drag.id, cardDrop)
                endDrag()
              }}
              onMoveCardBy={(card, step) => {
                const list = cardsOf(board, column.id)
                const from = list.findIndex((c) => c.id === card.id)
                const to = from + step
                if (to >= 0 && to < list.length) void state.moveCard(card.id, column.id, to)
              }}
              onMoveCardTo={(card, side) => {
                const target = board.columns[index + side]
                if (target) void state.moveCard(card.id, target.id, Number.MAX_SAFE_INTEGER)
              }}
              onMoveColumnBy={(side) => {
                const to = index + side
                if (to >= 0 && to < board.columns.length) void state.moveColumn(column.id, to)
              }}
            />
          ))}
          <NewColumn onAdd={(name) => state.addColumn(name)} />
        </div>
      </div>

      {current && (
        <CardPanel
          key={current.id}
          board={board}
          card={current}
          state={state}
          onOpenRun={onOpenRun}
          onClose={() => setOpenCard(null)}
        />
      )}
      {rulesColumn && (
        <RulesPanel
          key={rulesColumn.id}
          projectId={project.id}
          board={board}
          column={rulesColumn}
          state={state}
          onClose={() => setRulesOf(null)}
        />
      )}
    </div>
  )
}

// ---- Coluna -------------------------------------------------------------------------

interface ColumnProps {
  board: Board
  column: BoardColumn
  index: number
  state: BoardState
  drag: Drag
  cardDrop: CardDrop
  dropBefore: boolean
  dropAfter: boolean
  selectedCard: string | null
  onOpenCard(id: string): void
  onOpenRules(): void
  onOpenRun(target: RunLink): void
  onOpenAgent(conversationId: string): void
  onDragCard(id: string): void
  onDragColumn(): void
  onEndDrag(): void
  onCardDropTarget(target: CardDrop): void
  onColumnDropTarget(index: number | null): void
  onDropCard(): void
  /** Sobe (-1) ou desce (+1) o card na coluna (teclado). */
  onMoveCardBy(card: BoardCard, step: number): void
  /** Leva o card para a coluna da esquerda (-1) ou da direita (+1) (teclado). */
  onMoveCardTo(card: BoardCard, side: number): void
  onMoveColumnBy(side: number): void
}

function Column(props: ColumnProps) {
  const { board, column, index, state, drag, cardDrop } = props
  const cards = cardsOf(board, column.id)
  const [mode, setMode] = useState<'view' | 'rename' | 'remove'>('view')
  const [menuOpen, setMenuOpen] = useState(false)
  const menuAnchor = useRef<HTMLDivElement>(null)

  const classes = [
    'board-column',
    drag?.kind === 'column' && drag.id === column.id ? 'board-column--dragging' : '',
    props.dropBefore ? 'board-column--drop-before' : '',
    props.dropAfter ? 'board-column--drop-after' : ''
  ]
    .filter(Boolean)
    .join(' ')

  /** Durante o arraste de card: acha a posição pelo meio de cada card sob o cursor. */
  const onCardsDragOver = (event: DragEvent<HTMLUListElement>): void => {
    if (drag?.kind !== 'card') return
    event.preventDefault()
    event.stopPropagation()
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-card]')]
    let at = items.length
    for (let i = 0; i < items.length; i++) {
      const box = items[i].getBoundingClientRect()
      if (event.clientY < box.top + box.height / 2) {
        at = i
        break
      }
    }
    if (cardDrop?.columnId !== column.id || cardDrop.index !== at) {
      props.onCardDropTarget({ columnId: column.id, index: at })
    }
  }

  return (
    <section
      className={classes}
      aria-label={`Coluna ${column.name}`}
      onDragOver={(event) => {
        if (drag?.kind !== 'column') return
        event.preventDefault()
        const box = event.currentTarget.getBoundingClientRect()
        props.onColumnDropTarget(event.clientX < box.left + box.width / 2 ? index : index + 1)
      }}
    >
      <header
        className="board-column__header"
        draggable={mode === 'view'}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = 'move'
          props.onDragColumn()
        }}
        onDragEnd={props.onEndDrag}
      >
        {mode === 'rename' ? (
          <NameField
            value={column.name}
            label="Nome da coluna"
            onDone={(name) => {
              setMode('view')
              if (name !== column.name) void state.renameColumn(column.id, name)
            }}
            onCancel={() => setMode('view')}
          />
        ) : (
          <button
            type="button"
            className="board-column__title truncate"
            title="Duplo clique renomeia. Arraste para reordenar; Alt+←/→ também move."
            onDoubleClick={() => setMode('rename')}
            onKeyDown={(event) => {
              if (event.key === 'F2') setMode('rename')
              if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                event.preventDefault()
                props.onMoveColumnBy(event.key === 'ArrowLeft' ? -1 : 1)
              }
            }}
          >
            {column.name}
          </button>
        )}
        {hasRules(column) && (
          <button
            type="button"
            className="board-column__rule"
            title="Esta coluna tem regra. Clique para ver."
            aria-label={`Regras da coluna ${column.name}`}
            onClick={props.onOpenRules}
          >
            <Icon name="flag" />
          </button>
        )}
        <span className="board-column__count" aria-label={`${cards.length} cards`}>
          {cards.length}
        </span>
        <div className="popover-anchor" ref={menuAnchor}>
          <IconButton
            icon="more"
            label={`Opções da coluna ${column.name}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          />
          {menuOpen && (
            <FloatingMenu anchor={menuAnchor} align="end" onClose={() => setMenuOpen(false)}>
              <button
                type="button"
                role="menuitem"
                className="popover__item"
                onClick={() => {
                  setMenuOpen(false)
                  setMode('rename')
                }}
              >
                <Icon name="rename" />
                Renomear
              </button>
              <button
                type="button"
                role="menuitem"
                className="popover__item"
                onClick={() => {
                  setMenuOpen(false)
                  props.onOpenRules()
                }}
              >
                <Icon name="flag" />
                Regras da coluna
              </button>
              <button
                type="button"
                role="menuitem"
                className="popover__item"
                disabled={board.columns.length <= 1}
                title={
                  board.columns.length <= 1
                    ? 'O quadro precisa de pelo menos uma coluna.'
                    : undefined
                }
                onClick={() => {
                  setMenuOpen(false)
                  setMode('remove')
                }}
              >
                <Icon name="delete" />
                Excluir coluna
              </button>
            </FloatingMenu>
          )}
        </div>
      </header>

      {mode === 'remove' && (
        <RemoveColumn
          board={board}
          column={column}
          count={cards.length}
          onConfirm={(moveTo) => {
            setMode('view')
            void state.removeColumn(column.id, moveTo)
          }}
          onCancel={() => setMode('view')}
        />
      )}

      <ul
        className="board-column__cards"
        onDragOver={onCardsDragOver}
        onDrop={(event) => {
          // Coluna solta em cima dos cards: quem trata é o quadro.
          if (drag?.kind !== 'card') return
          event.preventDefault()
          event.stopPropagation()
          props.onDropCard()
        }}
      >
        {cards.map((card, i) => (
          <CardItem
            key={card.id}
            card={card}
            selected={card.id === props.selectedCard}
            dragging={drag?.kind === 'card' && drag.id === card.id}
            dropBefore={cardDrop?.columnId === column.id && cardDrop.index === i}
            onOpen={() => props.onOpenCard(card.id)}
            onOpenRun={props.onOpenRun}
            onOpenAgent={props.onOpenAgent}
            onDragStart={() => props.onDragCard(card.id)}
            onDragEnd={props.onEndDrag}
            onKeyDown={(event) => {
              if (!event.altKey) return
              const moves: Record<string, () => void> = {
                ArrowUp: () => props.onMoveCardBy(card, -1),
                ArrowDown: () => props.onMoveCardBy(card, 1),
                ArrowLeft: () => props.onMoveCardTo(card, -1),
                ArrowRight: () => props.onMoveCardTo(card, 1)
              }
              const move = moves[event.key]
              if (move) {
                event.preventDefault()
                move()
              }
            }}
          />
        ))}
        {cardDrop?.columnId === column.id && cardDrop.index === cards.length && (
          <li className="board-card__drop-end" aria-hidden="true" />
        )}
      </ul>

      <NewCard
        onAdd={async (title) => {
          await state.addCard(column.id, title)
        }}
      />
    </section>
  )
}

function CardItem(props: {
  card: BoardCard
  selected: boolean
  dragging: boolean
  dropBefore: boolean
  onOpen(): void
  onDragStart(): void
  onDragEnd(): void
  onKeyDown(event: KeyboardEvent<HTMLButtonElement>): void
  onOpenRun(target: RunLink): void
  onOpenAgent(conversationId: string): void
}) {
  const { card } = props
  const badge = cardRunBadge(card.run)
  const classes = [
    'board-card',
    props.selected ? 'board-card--selected' : '',
    props.dragging ? 'board-card--dragging' : '',
    props.dropBefore ? 'board-card--drop-before' : ''
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <li
      className={classes}
      data-card={card.id}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move'
        // Sem dado no arraste, o Chromium do Windows às vezes não começa a arrastar.
        event.dataTransfer.setData('text/plain', card.title)
        props.onDragStart()
      }}
      onDragEnd={props.onDragEnd}
    >
      <button
        type="button"
        className="board-card__open"
        aria-current={props.selected ? 'true' : undefined}
        title="Clique para abrir. Arraste para mover; Alt+setas também move."
        onClick={props.onOpen}
        onKeyDown={props.onKeyDown}
      >
        <span className="board-card__title">{card.title}</span>
        {card.description.trim() && (
          <span className="board-card__meta" aria-label="Tem descrição">
            <Icon name="document" />
          </span>
        )}
      </button>
      {(badge || card.warning || card.handed) && (
        <div className="board-card__status">
          {badge && card.run && (
            <button
              type="button"
              className={`board-card__badge board-card__badge--${badge.tone}`}
              title="Abrir a execução da automação"
              onClick={() =>
                props.onOpenRun({ automationId: card.run!.automationId, runId: card.run!.runId })
              }
            >
              {badge.tone === 'info' && <Icon name="clock" />}
              {badge.label}
            </button>
          )}
          {card.handed && (
            <button
              type="button"
              className="board-card__badge board-card__badge--info"
              title="Abrir a conversa"
              onClick={() => props.onOpenAgent(card.handed!.agentId)}
            >
              {handedText(card.handed, Date.now())}
            </button>
          )}
          {card.warning && <span className="board-card__warning">{card.warning}</span>}
        </div>
      )}
    </li>
  )
}

/** Excluir coluna: sem cards, só confirma; com cards, pergunta para onde eles vão. */
function RemoveColumn({
  board,
  column,
  count,
  onConfirm,
  onCancel
}: {
  board: Board
  column: BoardColumn
  count: number
  onConfirm(moveTo: string | null): void
  onCancel(): void
}) {
  const others = board.columns.filter((c) => c.id !== column.id)
  const [target, setTarget] = useState(others[0]?.id ?? '')
  return (
    <div className="board-column__confirm" role="alertdialog" aria-label={`Excluir ${column.name}`}>
      {count === 0 ? (
        <span className="text-caption">Excluir a coluna &quot;{column.name}&quot;?</span>
      ) : (
        <label className="form-field">
          <span className="text-caption">
            {count === 1
              ? 'O card desta coluna vai para:'
              : `Os ${count} cards desta coluna vão para:`}
          </span>
          <select className="field" value={target} onChange={(e) => setTarget(e.target.value)}>
            {others.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="key-form__actions">
        <Button variant="accent" onClick={() => onConfirm(count === 0 ? null : target)}>
          Excluir
        </Button>
        <Button onClick={onCancel}>Cancelar</Button>
      </div>
    </div>
  )
}

/** "+ Adicionar card": Enter cria e já deixa o campo pronto para o próximo; Esc cancela. */
function NewCard({ onAdd }: { onAdd(title: string): Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (open) input.current?.focus()
  }, [open])

  if (!open) {
    return (
      <Button icon="add" className="board-column__add" onClick={() => setOpen(true)}>
        Adicionar card
      </Button>
    )
  }

  const submit = async (keepOpen: boolean): Promise<void> => {
    const clean = title.trim()
    setTitle('')
    if (!keepOpen) setOpen(false)
    if (clean) await onAdd(clean)
  }

  return (
    <div className="board-column__new">
      <textarea
        ref={input}
        className="field board-column__new-input"
        rows={2}
        maxLength={200}
        placeholder="Título do card"
        aria-label="Título do novo card"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            void submit(true)
          }
          if (event.key === 'Escape') {
            setTitle('')
            setOpen(false)
          }
        }}
        // Sair do campo com algo escrito também cria (como num bloco de notas).
        onBlur={() => void submit(false)}
      />
      <span className="text-caption">Enter cria · Esc cancela</span>
    </div>
  )
}

/** "+ Coluna" no fim do quadro. */
function NewColumn({ onAdd }: { onAdd(name: string): Promise<void> }) {
  const [open, setOpen] = useState(false)
  if (!open) {
    return (
      <div className="board-new-column">
        <Button icon="add" onClick={() => setOpen(true)}>
          Coluna
        </Button>
      </div>
    )
  }
  return (
    <div className="board-new-column">
      <NameField
        value=""
        label="Nome da nova coluna"
        placeholder="Nome da coluna"
        onDone={(name) => {
          setOpen(false)
          void onAdd(name)
        }}
        onCancel={() => setOpen(false)}
      />
    </div>
  )
}

/** Campo de nome: Enter ou sair do campo grava, Esc cancela. */
function NameField({
  value,
  label,
  placeholder,
  onDone,
  onCancel
}: {
  value: string
  label: string
  placeholder?: string
  onDone(name: string): void
  onCancel(): void
}) {
  const [name, setName] = useState(value)
  const input = useRef<HTMLInputElement>(null)
  const finished = useRef(false)

  useEffect(() => input.current?.select(), [])

  const finish = (save: boolean): void => {
    if (finished.current) return
    finished.current = true
    const clean = name.trim()
    if (save && clean) onDone(clean)
    else onCancel()
  }

  return (
    <input
      ref={input}
      className="field board-column__input"
      value={name}
      maxLength={60}
      aria-label={label}
      placeholder={placeholder}
      onChange={(event) => setName(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') finish(true)
        if (event.key === 'Escape') finish(false)
      }}
    />
  )
}
