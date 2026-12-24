// Chats rápidos: conversas fora de qualquer projeto, para tirar uma dúvida ou fazer
// uma tarefa rápida. A lista fica no menu lateral; a conversa abre na área de
// trabalho. Por baixo, são conversas do "projeto" interno QUICK_PROJECT_ID, então
// têm o mesmo chat das conversas de projeto (modelo, bypass, skills globais, anexos).
import { useEffect, useRef, useState } from 'react'
import { agentName } from '../../../shared/agents'
import { signalLabel, type ConversationActivity } from '../../../shared/activity'
import { QUICK_PROJECT_ID, type AgentId, type Conversation } from '../../../shared/types'
import { emptyChat, type ConversationsState } from '../hooks/useConversations'
import { refreshAgentStatus, useReadyAgents } from '../hooks/useReadyAgents'
import { useActivity } from '../lib/activity'
import { ActivityMark, AgentDot, attentionOf } from './ActivityMark'
import { ChatView } from './ChatView'
import { NewAgentMenu } from './NewAgentMenu'
import { Button, IconButton } from './ui/Button'
import { Icon } from './ui/Icon'

/** Nome automático ("Claude 2"): é trocado pela primeira mensagem. */
const DEFAULT_NAME = /^(Claude|ChatGPT)( \d+)?$/

interface ListProps {
  state: ConversationsState
  /** A área de trabalho está mostrando um chat rápido. */
  active: boolean
  collapsed: boolean
  onOpen(): void
}

/** Seção "Chats rápidos" do menu lateral. */
export function QuickChatList({ state, active, collapsed, onOpen }: ListProps) {
  const activity = useActivity()
  const [menu, setMenu] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)

  useEffect(() => state.loadList(QUICK_PROJECT_ID), [state.loadList])
  // Confere as contas já ao abrir o app (o ChatGPT leva uns 15 s), para os menus de
  // novo agente não ficarem esperando no primeiro clique.
  useEffect(() => void refreshAgentStatus(), [])

  const list = state.listOf(QUICK_PROJECT_ID) ?? []
  const selected = state.selectedOf(QUICK_PROJECT_ID)

  const create = async (agent: AgentId): Promise<void> => {
    setMenu(false)
    await state.create(QUICK_PROJECT_ID, agent)
    onOpen()
  }

  return (
    <div className="quick">
      <hr className="nav__divider" />
      <div className="quick__header">
        <span className="quick__label">Chats rápidos</span>
        <div className="popover-anchor" ref={anchor}>
          <IconButton
            icon="add"
            label="Novo chat rápido"
            aria-haspopup="menu"
            aria-expanded={menu}
            onClick={() => setMenu((open) => !open)}
          />
          {menu && (
            <NewAgentMenu
              anchor={anchor}
              align="start"
              title="Novo chat rápido com"
              onPick={(agent) => void create(agent)}
              onClose={() => setMenu(false)}
            />
          )}
        </div>
      </div>
      <ul className="quick__list">
        {list.map((conversation) => (
          <QuickItem
            key={conversation.id}
            conversation={conversation}
            activity={activity.find((a) => a.conversationId === conversation.id)}
            selected={active && conversation.id === selected}
            collapsed={collapsed}
            renaming={renaming === conversation.id}
            confirming={confirming === conversation.id}
            onOpen={() => {
              state.select(QUICK_PROJECT_ID, conversation.id)
              onOpen()
            }}
            onRename={() => setRenaming(conversation.id)}
            onRenamed={(name) => {
              setRenaming(null)
              if (name && name !== conversation.name) {
                void state.rename(QUICK_PROJECT_ID, conversation.id, name)
              }
            }}
            onAskRemove={() => setConfirming(conversation.id)}
            onRemove={(remove) => {
              setConfirming(null)
              if (remove) void state.remove(QUICK_PROJECT_ID, conversation.id)
            }}
          />
        ))}
      </ul>
    </div>
  )
}

function QuickItem(props: {
  conversation: Conversation
  activity: ConversationActivity | undefined
  selected: boolean
  collapsed: boolean
  renaming: boolean
  confirming: boolean
  onOpen(): void
  onRename(): void
  onRenamed(name: string): void
  onAskRemove(): void
  onRemove(remove: boolean): void
}) {
  const { conversation, activity, selected, collapsed, renaming, confirming } = props
  // Recolhido, a bolinha é pequena para acertar com o mouse: a dica do botão também diz.
  const signal = attentionOf(activity) ?? activity?.live

  if (confirming) {
    return (
      <li className="quick-item quick-item--confirm">
        <span className="text-caption truncate">Excluir "{conversation.name}"?</span>
        <Button variant="accent" onClick={() => props.onRemove(true)}>
          Excluir
        </Button>
        <Button onClick={() => props.onRemove(false)}>Não</Button>
      </li>
    )
  }

  return (
    <li className={`quick-item ${selected ? 'quick-item--active' : ''}`}>
      {renaming ? (
        <input
          className="field quick-item__input"
          defaultValue={conversation.name}
          maxLength={80}
          autoFocus
          aria-label="Nome do chat"
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => props.onRenamed(e.currentTarget.value.trim())}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') props.onRenamed('')
          }}
        />
      ) : (
        <>
          <button
            type="button"
            className="nav-link quick-item__open"
            aria-current={selected ? 'page' : undefined}
            title={
              collapsed
                ? `${conversation.name}${signal ? `\n${signalLabel(signal, activity?.from)}` : ''}`
                : `${conversation.name} · ${agentName(conversation.agent)}`
            }
            onClick={props.onOpen}
            onDoubleClick={props.onRename}
          >
            <AgentDot agent={conversation.agent} activity={activity} corner={collapsed} />
            <span className="nav-link__label truncate">{conversation.name}</span>
            {!collapsed && <ActivityMark activity={activity} />}
          </button>
          {!collapsed && (
            <span className="quick-item__tools">
              <IconButton icon="rename" label="Renomear" onClick={props.onRename} />
              <IconButton icon="delete" label="Excluir chat" danger onClick={props.onAskRemove} />
            </span>
          )}
        </>
      )}
    </li>
  )
}

/** Área de trabalho de um chat rápido. */
export function QuickChatScreen({ state }: { state: ConversationsState }) {
  const agents = useReadyAgents()
  const list = state.listOf(QUICK_PROJECT_ID)
  const selected = state.selectedOf(QUICK_PROJECT_ID)
  const conversation = list?.find((c) => c.id === selected) ?? null

  useEffect(() => {
    if (conversation) state.loadChat(QUICK_PROJECT_ID, conversation.id)
  }, [conversation?.id, state.loadChat])

  if (!conversation) {
    return (
      <div className="empty-state">
        <Icon name="chat" className="empty-state__icon" />
        <p className="empty-state__title">Nenhum chat rápido aberto</p>
        <p>Converse fora dos projetos, para tirar uma dúvida ou fazer uma tarefa rápida.</p>
        {agents?.length === 0 && (
          <p className="text-caption">
            Nenhum modelo conectado. Conecte o Claude ou o ChatGPT em Modelos de IA.
          </p>
        )}
        <div className="screen__actions empty-state__action">
          {agents?.map((agent) => (
            <Button
              key={agent.id}
              icon="add"
              onClick={() => void state.create(QUICK_PROJECT_ID, agent.id)}
            >
              {agent.name}
            </Button>
          ))}
        </div>
      </div>
    )
  }

  const chat = state.chatOf(conversation.id) ?? emptyChat()

  return (
    <ChatView
      key={conversation.id}
      projectId={QUICK_PROJECT_ID}
      conversationId={conversation.id}
      preset={conversation.preset}
      onPresetChange={(change) => void state.setPreset(QUICK_PROJECT_ID, conversation.id, change)}
      chat={chat}
      title={conversation.name}
      visible
      agent={conversation.agent}
      agentName={agentName(conversation.agent)}
      starting={state.isStarting(conversation.id)}
      startError={state.errorOf(conversation.id)}
      settings={conversation.settings}
      onSettingsChange={(change) =>
        void state.setSettings(QUICK_PROJECT_ID, conversation.id, change)
      }
      bypass={conversation.bypass}
      onBypassChange={(on) => void state.setBypass(QUICK_PROJECT_ID, conversation.id, on)}
      loadSkills={() => window.api.skills.available(QUICK_PROJECT_ID)}
      onSend={(text, skills, attachments) => {
        // Primeira mensagem dá nome ao chat (a lista fica legível).
        if (chat.items.length === 0 && DEFAULT_NAME.test(conversation.name) && text.trim()) {
          const name = text.trim().replace(/\s+/g, ' ')
          void state.rename(
            QUICK_PROJECT_ID,
            conversation.id,
            name.length > 40 ? `${name.slice(0, 40)}…` : name
          )
        }
        void state.send(QUICK_PROJECT_ID, conversation.id, text, skills, attachments)
      }}
      onRetry={(id) => void state.retry(QUICK_PROJECT_ID, conversation.id, id)}
      onEditUnsent={(id) => void state.editUnsent(QUICK_PROJECT_ID, conversation.id, id)}
      onSendWaiting={(id) => void state.sendWaiting(QUICK_PROJECT_ID, conversation.id, id)}
      onCancelWaiting={(id) => void state.cancelWaiting(QUICK_PROJECT_ID, conversation.id, id)}
      onEditWaiting={(id) => void state.editWaiting(QUICK_PROJECT_ID, conversation.id, id)}
      onRespond={(requestId, allow) => void state.respond(conversation.id, requestId, allow)}
      onAnswer={(requestId, answers) => void state.answer(conversation.id, requestId, answers)}
      onInterrupt={() => void state.interrupt(conversation.id)}
    />
  )
}
