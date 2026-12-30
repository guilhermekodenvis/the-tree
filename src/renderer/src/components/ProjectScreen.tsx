// Tela de um projeto: nome, caminho e as abas Atividades, Agentes, Automações, Skills,
// Arquivos e Configurações.
import type { Project, ProjectGroup } from '../../../shared/types'
import type { ConversationsState } from '../hooks/useConversations'
import { AgentsTab } from './AgentsTab'
import { BoardTab } from './board/BoardTab'
import { FilesTab } from './FilesTab'
import { ProjectSettingsTab } from './ProjectSettingsTab'
import { SkillsTab } from './SkillsTab'
import { AutomationsTab, type OpenRunTarget } from './automations/AutomationsTab'
import { useUnseenAutomations } from '../hooks/useAutomations'
import { Tabs } from './ui/Tabs'

export type ProjectTab = 'files' | 'agents' | 'activities' | 'skills' | 'automations' | 'settings'

interface Props {
  project: Project
  /** Grupos da tela de projetos (para trocar o grupo nas Configurações). */
  groups: ProjectGroup[]
  tab: ProjectTab
  conversations: ConversationsState
  /** Aba de projeto que não está na frente: fica montada, só escondida. */
  hidden: boolean
  onTabChange(tab: ProjectTab): void
  /** Execução a abrir na aba Automações (clique num aviso do Windows). */
  openRun: OpenRunTarget | null
  onRunOpened(): void
  /** Abre uma execução na aba Automações (estado de um card, histórico do card). */
  onOpenRun(target: OpenRunTarget): void
  /** Card a abrir na aba Atividades (clique num aviso do Windows). */
  openCard: string | null
  onCardOpened(): void
  onRename(name: string): Promise<void>
  onMove(groupId: string | null): Promise<void>
  /** Remove o projeto da lista (e apaga as conversas dele). */
  onRemove(): Promise<void>
}

export function ProjectScreen(props: Props) {
  const { project, hidden, tab, conversations, onTabChange, openRun, onRunOpened } = props
  const unseen = useUnseenAutomations(project.id)
  return (
    <main className="screen screen--flush" hidden={hidden}>
      <header className="project-header">
        <h1 className="text-subtitle truncate">{project.name}</h1>
        <p className="text-caption text-mono truncate" title={project.path}>
          {project.path}
        </p>
        <Tabs
          label="Seções do projeto"
          active={tab}
          onChange={onTabChange}
          tabs={[
            { id: 'activities', label: 'Atividades', icon: 'board' },
            { id: 'agents', label: 'Agentes', icon: 'chat' },
            { id: 'automations', label: 'Automações', icon: 'flag', badge: unseen > 0 },
            { id: 'skills', label: 'Skills', icon: 'skill' },
            { id: 'files', label: 'Arquivos', icon: 'document' },
            { id: 'settings', label: 'Configurações', icon: 'settings' }
          ]}
        />
      </header>
      <div className="project-body" role="tabpanel">
        {tab === 'files' && <FilesTab project={project} />}
        {tab === 'agents' && <AgentsTab project={project} conversations={conversations} visible={!hidden} />}
        {tab === 'activities' && (
          <BoardTab
            project={project}
            onOpenRun={props.onOpenRun}
            onOpenAgent={(id) => {
              conversations.select(project.id, id)
              onTabChange('agents')
            }}
            openCard={props.openCard}
            onCardOpened={props.onCardOpened}
          />
        )}
        {tab === 'skills' && <SkillsTab project={project} />}
        {tab === 'automations' && (
          <AutomationsTab project={project} openTarget={openRun} onOpened={onRunOpened} />
        )}
        {tab === 'settings' && (
          <ProjectSettingsTab
            project={project}
            groups={props.groups}
            onRename={props.onRename}
            onMove={props.onMove}
            onRemove={props.onRemove}
          />
        )}
      </div>
    </main>
  )
}
