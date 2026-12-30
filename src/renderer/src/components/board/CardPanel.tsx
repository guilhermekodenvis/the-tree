// Painel lateral de um card: título, descrição em Markdown (editar ou ver), coluna,
// data de criação, histórico e excluir. Título e descrição gravam ao sair do campo
// (e a descrição também meio segundo depois de parar de digitar).
import { useEffect, useRef, useState } from 'react'
import { formatDateTime, RUN_STATUS_LABELS } from '../../../../shared/automation'
import {
  cardRunBadge,
  authorLabel,
  cardParts,
  describeActor,
  type Board,
  type BoardCard,
  type CardEvent
} from '../../../../shared/board'
import type { RunLink } from './BoardTab'
import type { BoardState } from '../../hooks/useBoard'
import { Markdown } from '../Markdown'
import { Button, IconButton } from '../ui/Button'
import { Icon } from '../ui/Icon'
import { Tabs } from '../ui/Tabs'

/** Uma linha do histórico, em português. */
function describeEvent(event: CardEvent): string {
  switch (event.kind) {
    case 'created':
      return `Criado em "${event.column}" ${describeActor(event.by)}`
    case 'moved':
      return `Movido de "${event.from}" para "${event.to}" ${describeActor(event.by)}`
    case 'edited': {
      const one = event.fields[0] === 'title' ? 'Título mudado' : 'Descrição mudada'
      const what = event.fields.length > 1 ? 'Título e descrição mudados' : one
      return `${what} ${describeActor(event.by)}`
    }
    case 'run':
      return event.status === 'waiting'
        ? `A automação ${event.automation} está aguardando a sua aprovação`
        : `A automação ${event.automation} rodou: ${RUN_STATUS_LABELS[event.status].toLowerCase()}`
    case 'note':
      return event.text
  }
}

export function CardPanel({
  board,
  card,
  state,
  onOpenRun,
  onClose
}: {
  board: Board
  card: BoardCard
  state: BoardState
  onOpenRun(target: RunLink): void
  onClose(): void
}) {
  const badge = cardRunBadge(card.run)
  const [title, setTitle] = useState(card.title)
  const [description, setDescription] = useState(card.description)
  const [view, setView] = useState<'edit' | 'preview'>(card.description.trim() ? 'preview' : 'edit')
  const [confirming, setConfirming] = useState(false)
  const timer = useRef<number | null>(null)
  // O que já foi mandado gravar, para não gravar duas vezes a mesma coisa.
  const savedDescription = useRef(card.description)

  // O dono esvaziou o campo antes de escrever: daí em diante o texto é todo dele.
  const emptied = useRef({ title: false, description: false })

  // Mudança vinda de fora (um agente editou): o campo acompanha, se você não está nele.
  useEffect(() => {
    setTitle(card.title)
    emptied.current.title = false
  }, [card.title])
  useEffect(() => {
    if (card.description !== savedDescription.current) {
      savedDescription.current = card.description
      setDescription(card.description)
      emptied.current.description = false
    }
  }, [card.description])

  const saveDescription = (): void => {
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = null
    if (description === savedDescription.current) return
    savedDescription.current = description
    void state.updateCard(card.id, { description, rewritten: emptied.current.description })
  }

  // Grava o que estiver pendente ao fechar o painel ou trocar de card.
  const latest = useRef(saveDescription)
  latest.current = saveDescription
  useEffect(() => () => latest.current(), [])

  const saveTitle = (): void => {
    const clean = title.trim()
    if (!clean) {
      setTitle(card.title)
      emptied.current.title = false
    }
    else if (clean !== card.title) void state.updateCard(card.id, { title: clean, rewritten: emptied.current.title })
  }

  const [titled, described] = cardParts(card)

  return (
    <aside className="step-panel card-panel" aria-label={`Card ${card.title}`}>
      <header className="step-panel__header">
        <span className="step-panel__icon">
          <Icon name="board" />
        </span>
        <span className="step-panel__kind">Card</span>
        <IconButton icon="dismiss" label="Fechar" onClick={onClose} />
      </header>

      <div className="step-panel__body">
        <label className="form-field">
          <span className="form-field__label">Título</span>
          <textarea
            className="field card-panel__title"
            rows={2}
            maxLength={200}
            value={title}
            onChange={(event) => {
              setTitle(event.target.value)
              if (!event.target.value.trim()) emptied.current.title = true
            }}
            onBlur={saveTitle}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                event.currentTarget.blur()
              }
              if (event.key === 'Escape') {
                setTitle(card.title)
                emptied.current.title = false
              }
            }}
          />
          <span className="text-caption">{authorLabel(titled)}</span>
        </label>

        <div className="form-field">
          <div className="card-panel__desc-header">
            <span className="form-field__label">Descrição</span>
            <Tabs<'edit' | 'preview'>
              label="Descrição"
              active={view}
              onChange={(next) => {
                saveDescription()
                setView(next)
              }}
              tabs={[
                { id: 'edit', label: 'Editar' },
                { id: 'preview', label: 'Visualizar' }
              ]}
            />
          </div>
          {described && <span className="text-caption">{authorLabel(described)}</span>}
          {view === 'edit' ? (
            <textarea
              className="field card-panel__description text-mono"
              placeholder="Detalhes, listas, links... (aceita Markdown)"
              maxLength={20000}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value)
                if (!event.target.value.trim()) emptied.current.description = true
                if (timer.current) window.clearTimeout(timer.current)
                timer.current = window.setTimeout(() => latest.current(), 500)
              }}
              onBlur={saveDescription}
            />
          ) : description.trim() ? (
            <div className="card-panel__preview markdown">
              <Markdown text={description} />
            </div>
          ) : (
            <p className="step-panel__note">Sem descrição. Use "Editar" para escrever uma.</p>
          )}
        </div>

        <label className="form-field">
          <span className="form-field__label">Coluna</span>
          <select
            className="field"
            value={card.columnId}
            onChange={(event) =>
              void state.moveCard(card.id, event.target.value, Number.MAX_SAFE_INTEGER)
            }
          >
            {board.columns.map((column) => (
              <option key={column.id} value={column.id}>
                {column.name}
              </option>
            ))}
          </select>
        </label>

        <p className="step-panel__note">Criado em {formatDateTime(card.createdAt)}</p>

        {card.warning && <p className="notice">{card.warning}</p>}

        {badge && card.run && (
          <div className="form-field">
            <span className="form-field__label">Automação</span>
            <div className="board-card__status">
              <button
                type="button"
                className={`board-card__badge board-card__badge--${badge.tone}`}
                onClick={() =>
                  onOpenRun({ automationId: card.run!.automationId, runId: card.run!.runId })
                }
              >
                {badge.label}
              </button>
              <span className="text-caption">Clique para abrir a execução.</span>
            </div>
          </div>
        )}

        <div className="form-field">
          <span className="form-field__label">Histórico</span>
          <ol className="card-history">
            {[...card.history].reverse().map((event, i) => (
              <li key={`${event.at}-${i}`} className="card-history__item">
                {event.kind === 'run' ? (
                  <button
                    type="button"
                    className="link card-history__link"
                    title="Abrir a execução na aba Automações"
                    onClick={() =>
                      onOpenRun({ automationId: event.automationId, runId: event.runId })
                    }
                  >
                    {describeEvent(event)}
                  </button>
                ) : (
                  <span>{describeEvent(event)}</span>
                )}
                <span className="text-caption">{formatDateTime(event.at)}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>

      <footer className="step-panel__footer">
        {confirming ? (
          <span className="step-panel__confirm">
            <span className="text-caption">Excluir este card? Não dá para desfazer.</span>
            <Button variant="accent" onClick={() => void state.removeCard(card.id)}>
              Excluir
            </Button>
            <Button onClick={() => setConfirming(false)}>Cancelar</Button>
          </span>
        ) : (
          <>
            <span className="step-panel__spacer" />
            <IconButton
              icon="delete"
              label="Excluir card"
              danger
              onClick={() => setConfirming(true)}
            />
          </>
        )}
      </footer>
    </aside>
  )
}
