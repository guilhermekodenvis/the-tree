// Estrutura da janela: barra de título, menu lateral e a tela atual.
// As medidas e cores vêm de design/tokens.css.
//
// Em Projetos, os projetos abertos ficam em abas, como num navegador. Cada
// projeto aberto continua montado mesmo fora da frente, para a árvore de
// arquivos, o arquivo aberto e a conversa estarem como você deixou ao voltar.
import { useCallback, useEffect, useRef, useState } from 'react'
import { QUICK_PROJECT_ID, type Project } from '../../shared/types'
import { setCatalog } from '../../shared/agents'
import { useConversations } from './hooks/useConversations'
import { useOpenProjects } from './hooks/useOpenProjects'
import { useProjects } from './hooks/useProjects'
import { NavMenu, type Section } from './components/NavMenu'
import { ProjectScreen } from './components/ProjectScreen'
import { ProjectsScreen } from './components/ProjectsScreen'
import { ProjectTabs } from './components/ProjectTabs'
import { SkillsScreen } from './components/SkillsScreen'
import { ConnectorsScreen } from './components/ConnectorsScreen'
import { ModelsScreen } from './components/ModelsScreen'
import { McpScreen } from './components/McpScreen'
import { QuickChatList, QuickChatScreen } from './components/QuickChats'
import { SearchWindow } from './components/SearchWindow'
import { WaitingForYou } from './components/WaitingForYou'
import { BackupsWindow } from './components/BackupsWindow'
import { UpdateBanner } from './components/UpdateBanner'
import { IntegrityReview } from './components/IntegrityWindow'
import type { WaitingRow } from '../../shared/activity'
import { useActivity } from './lib/activity'
import { jumpTo } from './lib/jump'
import type { OpenRunTarget } from './components/automations/AutomationsTab'
import { Button } from './components/ui/Button'
import { Icon } from './components/ui/Icon'

const NAV_KEY = 'the-tree:nav-collapsed'

/** Preferência de menu recolhido, lembrada neste computador. */
function readCollapsed(): boolean {
  try {
    return localStorage.getItem(NAV_KEY) === '1'
  } catch {
    return false
  }
}

/** "Loja · 2 agentes trabalhando"; só o nome quando ninguém trabalha. */
function contextLine(name: string, working: number): string {
  if (working === 0) return name
  return `${name} · ${working} ${working === 1 ? 'agente' : 'agentes'} trabalhando`
}

export function App() {
  // Lista de modelos nova (lançamento, Claude Code atualizado): aplica e redesenha,
  // para os menus de modelo mostrarem os novos sem reiniciar o app.
  const [, setCatalogVersion] = useState(0)
  useEffect(
    () =>
      window.api.agents.onCatalog((list) => {
        setCatalog(list)
        setCatalogVersion((n) => n + 1)
      }),
    []
  )
  const projects = useProjects()
  const conversations = useConversations()
  const tabs = useOpenProjects()
  const [section, setSection] = useState<Section>('projects')
  /** Tela de escolher projeto aberta (pelo + ou por "Selecionar projeto"). */
  const [picking, setPicking] = useState(false)
  const [collapsed, setCollapsed] = useState(readCollapsed)
  /** Execução a abrir (clique num aviso do Windows), por projeto. */
  const [openRun, setOpenRun] = useState<(OpenRunTarget & { projectId: string }) | null>(null)
  const clearOpenRun = useCallback(() => setOpenRun(null), [])
  /** Card a abrir (clique num aviso do Windows sobre o quadro). */
  const [openCard, setOpenCard] = useState<{ projectId: string; cardId: string } | null>(null)
  const clearOpenCard = useCallback(() => setOpenCard(null), [])

  // Clique num aviso de automação: abre o projeto na aba Automações, na execução.
  const { openProject: openTab, setTab } = tabs
  const showRun = useCallback(
    (target: OpenRunTarget & { projectId: string }) => {
      setSection('projects')
      setPicking(false)
      openTab(target.projectId)
      setTab(target.projectId, 'automations')
      setOpenRun(target)
    },
    [openTab, setTab]
  )
  useEffect(() => window.api.automations.onOpen(showRun), [showRun])

  // Clique num aviso sobre um card: abre o projeto na aba Atividades, no card.
  useEffect(
    () =>
      window.api.boards.onOpen((target) => {
        setSection('projects')
        setPicking(false)
        openTab(target.projectId)
        setTab(target.projectId, 'activities')
        setOpenCard(target)
      }),
    [openTab, setTab]
  )

  // Clique num aviso sobre uma conversa: abre a conversa (a própria rola para o fim). Se
  // ela não existe mais, fica a lista de agentes do projeto.
  const { select, selectedOf } = conversations
  const selectRef = useRef(select)
  selectRef.current = select
  useEffect(
    () =>
      window.api.activity.onOpen(({ projectId, conversationId }) => {
        setPicking(false)
        selectRef.current(projectId, conversationId)
        if (projectId === QUICK_PROJECT_ID) {
          setSection('quick')
          return
        }
        setSection('projects')
        openTab(projectId)
        setTab(projectId, 'agents')
      }),
    [openTab, setTab]
  )

  // Leva a uma conversa (pesquisa, "Esperando você"), na mensagem pedida ou no fim.
  const goTo = useCallback(
    async (projectId: string, conversationId: string, item: string | null): Promise<boolean> => {
      const list = await window.api.conversations.list(projectId).catch(() => [])
      if (!list.some((c) => c.id === conversationId)) return false
      setPicking(false)
      jumpTo({ conversationId, item })
      selectRef.current(projectId, conversationId)
      if (projectId === QUICK_PROJECT_ID) setSection('quick')
      else {
        setSection('projects')
        openTab(projectId)
        setTab(projectId, 'agents')
      }
      return true
    },
    [openTab, setTab]
  )

  const openWaiting = async ({ projectId, conversation, run }: WaitingRow): Promise<boolean> => {
    if (conversation) return goTo(projectId, conversation.id, conversation.item)
    if (!run) return false
    const { automationId, runId } = run
    const exists = await window.api.automations.getRun(automationId, runId).catch(() => null)
    if (!exists) return false
    showRun({ projectId, automationId, runId })
    return true
  }

  const [searching, setSearching] = useState(false)
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      // Com outra janela aberta por cima, a pesquisa ficaria presa atrás dela.
      if (!document.querySelector('[aria-modal="true"]')) setSearching(true)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  const closeSearch = useCallback(() => setSearching(false), [])

  // Conversa que está na tela: o que ela tinha de novo passa a visto, e ela não gera
  // avisos do Windows enquanto você estiver nela.
  let viewing: string | null = null
  if (section === 'quick') viewing = selectedOf(QUICK_PROJECT_ID)
  else if (section === 'projects' && !picking && tabs.active) {
    if (tabs.tabOf(tabs.active) === 'agents') viewing = selectedOf(tabs.active)
  }
  useEffect(() => void window.api.activity.viewing(viewing), [viewing])

  // Projeto removido (ou que sumiu da lista): a aba dele fecha.
  const { keepOnly } = tabs
  useEffect(() => {
    if (projects.loaded) keepOnly(projects.projects.map((p) => p.id))
  }, [projects.loaded, projects.projects, keepOnly])

  const toggleNav = (): void => {
    setCollapsed((value) => {
      try {
        localStorage.setItem(NAV_KEY, value ? '0' : '1')
      } catch {
        // Sem armazenamento local: a preferência só não é lembrada.
      }
      return !value
    })
  }

  const openProject = (project: Project): void => {
    tabs.openProject(project.id)
    setPicking(false)
  }

  // Remover um projeto também encerra e apaga as conversas dele.
  const removeProject = async (project: Project): Promise<void> => {
    await conversations.removeAll(project.id)
    await projects.remove(project)
    tabs.close(project.id)
  }

  const openProjects = tabs.open
    .map((id) => projects.projects.find((p) => p.id === id))
    .filter((p): p is Project => p !== undefined)
  const inProjects = section === 'projects'
  const showPicker = inProjects && picking
  const showEmpty = inProjects && !picking && projects.loaded && openProjects.length === 0

  // Projeto na frente e quantos agentes dele trabalham agora, na barra de título.
  const activity = useActivity()
  const inFront = inProjects && !picking ? openProjects.find((p) => p.id === tabs.active) : undefined
  const working = activity.filter((a) => a.projectId === inFront?.id && a.live === 'working').length

  return (
    <div className={`app ${collapsed ? 'app--nav-collapsed' : ''}`}>
      <header className="titlebar">
        <Icon name="tree" className="icon titlebar__logo" />
        <span className="titlebar__name">The Tree</span>
        {inFront && <span className="truncate">{contextLine(inFront.name, working)}</span>}
        <WaitingForYou projects={projects.projects} onOpen={openWaiting} />
      </header>
      <NavMenu
        active={section}
        collapsed={collapsed}
        onToggle={toggleNav}
        onSearch={() => setSearching(true)}
        onNavigate={(next) => {
          setSection(next)
          setPicking(false)
        }}
      >
        <QuickChatList
          state={conversations}
          active={section === 'quick'}
          collapsed={collapsed}
          onOpen={() => {
            setSection('quick')
            setPicking(false)
          }}
        />
      </NavMenu>
      <div className="workspace">
        <UpdateBanner />
        <IntegrityReview order={openProjects.map((p) => p.id)} />
        {inProjects && openProjects.length > 0 && (
          <ProjectTabs
            projects={openProjects}
            active={tabs.active}
            picking={picking}
            onSelect={(project) => {
              tabs.activate(project.id)
              setPicking(false)
            }}
            onClose={(project) => tabs.close(project.id)}
            onAdd={() => setPicking(true)}
          />
        )}

        {section === 'skills' && <SkillsScreen />}
        {section === 'mcp' && <McpScreen />}
        {section === 'models' && <ModelsScreen />}
        {section === 'connectors' && <ConnectorsScreen />}
        {section === 'quick' && <QuickChatScreen state={conversations} />}

        {showPicker && (
          <ProjectsScreen state={projects} onOpen={openProject} onRemove={removeProject} />
        )}

        {showEmpty && (
          <div className="empty-state">
            <Icon name="folders" className="empty-state__icon" />
            <p className="empty-state__title">Nenhum projeto aberto</p>
            <p>Abra um projeto para ver os arquivos, conversar com os agentes e usar skills.</p>
            <Button
              variant="accent"
              icon="folders"
              className="empty-state__action"
              onClick={() => setPicking(true)}
            >
              Selecionar projeto
            </Button>
          </div>
        )}

        {openProjects.map((project) => (
          <ProjectScreen
            key={project.id}
            project={project}
            groups={projects.groups}
            onRename={(name) => projects.rename(project, name)}
            onMove={(groupId) => projects.move(project, groupId)}
            onRemove={() => removeProject(project)}
            hidden={!inProjects || picking || project.id !== tabs.active}
            tab={tabs.tabOf(project.id)}
            conversations={conversations}
            onTabChange={(tab) => tabs.setTab(project.id, tab)}
            openRun={openRun?.projectId === project.id ? openRun : null}
            onRunOpened={clearOpenRun}
            onOpenRun={(target) => {
              tabs.setTab(project.id, 'automations')
              setOpenRun({ ...target, projectId: project.id })
            }}
            openCard={openCard?.projectId === project.id ? openCard.cardId : null}
            onCardOpened={clearOpenCard}
          />
        ))}
      </div>
      <BackupsWindow />
      {searching && (
        <SearchWindow projects={projects.projects} onOpen={goTo} onClose={closeSearch} />
      )}
    </div>
  )
}
