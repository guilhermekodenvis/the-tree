// Aba "Agentes": lista de conversas do projeto à esquerda e a conversa escolhida à direita.
import { useEffect } from 'react'
import { agentName } from '../../../shared/agents'
import type { Project } from '../../../shared/types'
import { emptyChat, type ConversationsState } from '../hooks/useConversations'
import { AgentList } from './AgentList'
import { ChatView } from './ChatView'
import { Icon } from './ui/Icon'

interface Props {
  project: Project
  conversations: ConversationsState
  /** A aba do projeto está na frente (ver ChatView.visible). */
  visible: boolean
}

export function AgentsTab({ project, conversations: state, visible }: Props) {
  useEffect(() => state.loadList(project.id), [project.id, state.loadList])

  const list = state.listOf(project.id)
  const selectedId = state.selectedOf(project.id)
  const conversation = list?.find((c) => c.id === selectedId) ?? null

  useEffect(() => {
    if (conversation) state.loadChat(project.id, conversation.id)
  }, [project.id, conversation?.id, state.loadChat])

  return (
    <div className="split">
      <AgentList
        projectId={project.id}
        conversations={list ?? []}
        selected={selectedId}
        error={state.listError}
        onSelect={(id) => state.select(project.id, id)}
        onCreate={(agent) => void state.create(project.id, agent)}
        onRename={(id, name) => void state.rename(project.id, id, name)}
        onRemove={(id) => void state.remove(project.id, id)}
        onMove={(id, toIndex) => void state.move(project.id, id, toIndex)}
      />

      <section className="split__main">
        {!conversation ? (
          <div className="empty-state">
            <Icon name="chat" className="empty-state__icon" />
            <p className="empty-state__title">
              {list && list.length > 0 ? 'Escolha um agente na lista' : 'Nenhum agente neste projeto'}
            </p>
            <p>
              Cada agente é uma conversa separada com um dos modelos de IA conectados. Crie
              quantos quiser pelo + da lista.
            </p>
          </div>
        ) : (
          <ChatView
            key={conversation.id}
            projectId={project.id}
            conversationId={conversation.id}
            preset={conversation.preset}
            onPresetChange={(change) => void state.setPreset(project.id, conversation.id, change)}
            ceo={{
              on: conversation.ceo,
              current: list?.find((c) => c.ceo && c.id !== conversation.id) ?? null,
              onChange: (on) => void state.setCeo(project.id, conversation.id, on)
            }}
            chat={state.chatOf(conversation.id) ?? emptyChat()}
            title={conversation.name}
            visible={visible}
            agent={conversation.agent}
            agentName={agentName(conversation.agent)}
            starting={state.isStarting(conversation.id)}
            startError={state.errorOf(conversation.id)}
            settings={conversation.settings}
            onSettingsChange={(change) => void state.setSettings(project.id, conversation.id, change)}
            bypass={conversation.bypass}
            onBypassChange={(on) => void state.setBypass(project.id, conversation.id, on)}
            loadSkills={() => window.api.skills.available(project.id)}
            onSend={(text, skills, attachments) =>
              void state.send(project.id, conversation.id, text, skills, attachments)
            }
            onRetry={(id) => void state.retry(project.id, conversation.id, id)}
            onEditUnsent={(id) => void state.editUnsent(project.id, conversation.id, id)}
            onSendWaiting={(id) => void state.sendWaiting(project.id, conversation.id, id)}
            onCancelWaiting={(id) => void state.cancelWaiting(project.id, conversation.id, id)}
            onEditWaiting={(id) => void state.editWaiting(project.id, conversation.id, id)}
            onRespond={(requestId, allow, next) =>
              void state.respond(conversation.id, requestId, allow, next)
            }
            onCancelPass={(to) => void state.cancelPass(project.id, conversation.id, to)}
            onAnswer={(requestId, answers) => void state.answer(conversation.id, requestId, answers)}
            onInterrupt={() => void state.interrupt(conversation.id)}
          />
        )}
      </section>
    </div>
  )
}
