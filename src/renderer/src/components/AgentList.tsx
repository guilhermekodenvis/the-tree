// Lista de agentes (conversas) do projeto, na lateral da aba "Agentes".
// Cada item pode ser renomeado, excluído e arrastado para outra posição.
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import type { ConversationActivity } from '../../../shared/activity'
import type { AgentId, Conversation } from '../../../shared/types'
import { useAutomationList } from '../hooks/useAutomations'
import { useActivity } from '../lib/activity'
import { messageOf } from '../lib/errors'
import { ActivityMark, AgentDot } from './ActivityMark'
import { NewAgentMenu } from './NewAgentMenu'
import { SaveTeam, UseTeam } from './Teams'
import { Button, IconButton } from './ui/Button'
import { Icon } from './ui/Icon'

interface Props {
  projectId: string
  conversations: Conversation[]
  selected: string | null
  error: string | null
  onSelect(id: string): void
  onCreate(agent: AgentId): void
  onRename(id: string, name: string): void
  onRemove(id: string): void
  onMove(id: string, toIndex: number): void
}

export function AgentList(props: Props) {
  const { conversations, selected, error, onCreate, onMove } = props
  const activity = useActivity()
  const [menuOpen, setMenuOpen] = useState(false)
  const [team, setTeam] = useState<'save' | 'use' | null>(null)
  const anchor = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)

  const live = activity.filter((a) => a.projectId === props.projectId && a.live !== null)
  const { list: automations } = useAutomationList(props.projectId)
  const running = (automations ?? []).filter((a) => a.active !== null).length
  const resuming = activity.filter((a) => a.projectId === props.projectId && a.resumeAt).length
  const busy = live.length + running + resuming > 0
  const [confirming, setConfirming] = useState(false)
  // Todos terminaram sozinhos: a confirmação não pode voltar aberta no próximo trabalho.
  useEffect(() => {
    if (!busy) setConfirming(false)
  }, [busy])

  const onDrop = (event: DragEvent): void => {
    event.preventDefault()
    if (dragging !== null && dropIndex !== null) {
      const from = conversations.findIndex((c) => c.id === dragging)
      // Ao descer um item, a posição final é uma a menos (ele sai de cima).
      onMove(dragging, dropIndex > from ? dropIndex - 1 : dropIndex)
    }
    setDragging(null)
    setDropIndex(null)
  }

  return (
    <nav className="split__side" aria-label="Agentes do projeto">
      <div className="split__side-header">
        <span className="split__side-title">Agentes</span>
        {busy && !confirming && (
          <Button icon="stop" className="stop-all__open" onClick={() => setConfirming(true)}>
            Parar todos
          </Button>
        )}
        <div className="popover-anchor" ref={anchor}>
          <IconButton
            icon="add"
            label="Novo agente"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={() => setMenuOpen((open) => !open)}
          />
          {menuOpen && (
            <NewAgentMenu
              anchor={anchor}
              align="start"
              title="Novo agente"
              onPick={(agent) => {
                setMenuOpen(false)
                onCreate(agent)
              }}
              onClose={() => setMenuOpen(false)}
            >
              <div className="popover__separator" />
              <button
                type="button"
                role="menuitem"
                className="popover__item"
                onClick={() => {
                  setMenuOpen(false)
                  setTeam('use')
                }}
              >
                Criar equipe
              </button>
              <button
                type="button"
                role="menuitem"
                className="popover__item"
                disabled={conversations.length === 0}
                onClick={() => {
                  setMenuOpen(false)
                  setTeam('save')
                }}
              >
                Salvar esta equipe
              </button>
            </NewAgentMenu>
          )}
        </div>
      </div>
      {team === 'save' && <SaveTeam projectId={props.projectId} onClose={() => setTeam(null)} />}
      {team === 'use' && <UseTeam projectId={props.projectId} onClose={() => setTeam(null)} />}

      {confirming && busy && (
        <StopAll
          live={live}
          automations={running}
          resuming={resuming}
          projectId={props.projectId}
          onClose={() => setConfirming(false)}
        />
      )}

      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}

      {conversations.length === 0 ? (
        <p className="tree-note">Nenhum agente ainda. Use o + para criar.</p>
      ) : (
        <ul
          className="agent-list"
          onDragOver={(event) => event.preventDefault()}
          onDrop={onDrop}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropIndex(null)
          }}
        >
          {conversations.map((conversation, index) => (
            <AgentItem
              key={conversation.id}
              conversation={conversation}
              selected={conversation.id === selected}
              activity={activity.find((a) => a.conversationId === conversation.id)}
              dragging={dragging === conversation.id}
              dropBefore={dropIndex === index}
              dropAfter={dropIndex === conversations.length && index === conversations.length - 1}
              onSelect={() => props.onSelect(conversation.id)}
              onRename={(name) => props.onRename(conversation.id, name)}
              onRemove={() => props.onRemove(conversation.id)}
              onDragStart={() => setDragging(conversation.id)}
              onDragEnd={() => {
                setDragging(null)
                setDropIndex(null)
              }}
              onDragOverHalf={(after) => setDropIndex(after ? index + 1 : index)}
              onMoveBy={(step) => {
                const target = index + step
                if (target >= 0 && target < conversations.length) onMove(conversation.id, target)
              }}
            />
          ))}
        </ul>
      )}
    </nav>
  )
}

/** Confirmação de "Parar todos". Os números acompanham quem termina enquanto você decide. */
function StopAll({
  live,
  automations,
  resuming,
  projectId,
  onClose
}: {
  live: ConversationActivity[]
  /** Automações rodando, na fila ou esperando aprovação. */
  automations: number
  /** Conversas que o app vai continuar quando o limite renovar. */
  resuming: number
  projectId: string
  onClose(): void
}) {
  const [stopping, setStopping] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const working = live.filter((a) => a.live === 'working').length
  const waiting = live.length - working
  const what = [
    live.length > 0 ? `${live.length} ${live.length === 1 ? 'agente' : 'agentes'}` : '',
    automations > 0 ? `${automations} ${automations === 1 ? 'automação' : 'automações'}` : ''
  ].filter(Boolean)
  const who = [
    working > 0 ? `${working} trabalhando` : '',
    waiting > 0 ? `${waiting} aguardando você` : '',
    resuming > 0 ? `${resuming} ${resuming === 1 ? 'vai' : 'vão'} continuar depois do limite` : ''
  ].filter(Boolean)

  const stop = (): void => {
    setStopping(true)
    setFailed(null)
    window.api.agents.interruptAll(projectId).then(onClose, (err) => {
      setFailed(messageOf(err))
      setStopping(false)
    })
  }

  return (
    <div className="agent-item--confirm stop-all" role="group" aria-label="Parar todos">
      <span>{what.length > 0 ? `Parar ${what.join(' e ')}?` : 'Parar todos?'}</span>
      <span className="text-caption">
        Para todas as respostas, automações e retomadas.
        {who.length > 0 && ` Agora: ${who.join(' e ')}.`} As conversas ficam, e as mensagens em espera
        não vão sozinhas.
      </span>
      {failed && (
        <span className="notice" role="alert">
          {failed}
        </span>
      )}
      <div className="agent-item__confirm-actions">
        <Button variant="accent" disabled={stopping} onClick={stop}>
          Parar todos
        </Button>
        <Button onClick={onClose}>Cancelar</Button>
      </div>
    </div>
  )
}

interface ItemProps {
  conversation: Conversation
  selected: boolean
  activity: ConversationActivity | undefined
  dragging: boolean
  dropBefore: boolean
  dropAfter: boolean
  onSelect(): void
  onRename(name: string): void
  onRemove(): void
  onDragStart(): void
  onDragEnd(): void
  /** O cursor está sobre a metade de cima (false) ou de baixo (true) do item. */
  onDragOverHalf(after: boolean): void
  /** Move uma posição para cima (-1) ou para baixo (+1), pelo teclado. */
  onMoveBy(step: number): void
}

function AgentItem(props: ItemProps) {
  const { conversation, selected, activity } = props
  const [mode, setMode] = useState<'view' | 'rename' | 'confirm'>('view')
  const [name, setName] = useState(conversation.name)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (mode === 'rename') input.current?.select()
  }, [mode])

  const finishRename = (): void => {
    const clean = name.trim()
    if (clean && clean !== conversation.name) props.onRename(clean)
    else setName(conversation.name)
    setMode('view')
  }

  const classes = [
    'agent-item',
    selected ? 'agent-item--selected' : '',
    props.dragging ? 'agent-item--dragging' : '',
    props.dropBefore ? 'agent-item--drop-before' : '',
    props.dropAfter ? 'agent-item--drop-after' : ''
  ]
    .filter(Boolean)
    .join(' ')

  if (mode === 'confirm') {
    return (
      <li className={`${classes} agent-item--confirm`}>
        <span className="truncate">Excluir {conversation.name}?</span>
        <span className="text-caption">O histórico desta conversa será apagado.</span>
        <div className="agent-item__confirm-actions">
          <Button variant="accent" onClick={props.onRemove}>
            Excluir
          </Button>
          <Button onClick={() => setMode('view')}>Cancelar</Button>
        </div>
      </li>
    )
  }

  if (mode === 'rename') {
    return (
      <li className={classes}>
        <span className={`dot dot--${conversation.agent}`} />
        <input
          ref={input}
          className="field agent-item__input"
          value={name}
          maxLength={80}
          aria-label="Nome do agente"
          onChange={(event) => setName(event.target.value)}
          onBlur={finishRename}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Enter') finishRename()
            if (event.key === 'Escape') {
              setName(conversation.name)
              setMode('view')
            }
          }}
        />
      </li>
    )
  }

  return (
    <li
      className={classes}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move'
        props.onDragStart()
      }}
      onDragEnd={props.onDragEnd}
      onDragOver={(event) => {
        event.preventDefault()
        const box = event.currentTarget.getBoundingClientRect()
        props.onDragOverHalf(event.clientY > box.top + box.height / 2)
      }}
    >
      <span className="agent-item__grip" aria-hidden="true">
        <Icon name="grip" />
      </span>
      <button
        type="button"
        className="agent-item__open"
        aria-current={selected ? 'true' : undefined}
        title="Arraste para reordenar. Alt+↑/↓ também move."
        onClick={props.onSelect}
        onDoubleClick={() => setMode('rename')}
        onKeyDown={(event) => {
          if (event.altKey && event.key === 'ArrowUp') {
            event.preventDefault()
            props.onMoveBy(-1)
          }
          if (event.altKey && event.key === 'ArrowDown') {
            event.preventDefault()
            props.onMoveBy(1)
          }
          if (event.key === 'F2') setMode('rename')
        }}
      >
        <AgentDot agent={conversation.agent} activity={activity} />
        <span className="truncate">{conversation.name}</span>
        {conversation.ceo && <span className="badge">CEO</span>}
        <ActivityMark activity={activity} />
      </button>
      <span className="agent-item__actions">
        <IconButton icon="rename" label={`Renomear ${conversation.name}`} onClick={() => setMode('rename')} />
        <IconButton icon="delete" label={`Excluir ${conversation.name}`} danger onClick={() => setMode('confirm')} />
      </span>
    </li>
  )
}
