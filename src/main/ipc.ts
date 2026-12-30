// Liga cada chamada da interface (window.api.*) ao serviço correspondente.
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { cleanSites, type Automation, type ConnectorInput, type WebSite } from '../shared/automation'
import type {
  AccountId,
  AgentId,
  AgentSettings,
  ProjectSettings,
  SkillDraft,
  StudioLine,
  ToolConnectorId,
  WebBrowserInfo
} from '../shared/types'
import { mkdir } from 'node:fs/promises'
import * as projects from './projects/store'
import * as projectSettings from './projects/settings'
import * as mcpStore from './mcp/store'
import * as boards from './boards/store'
import { CardHandoff } from './boards/handoff'
import { accept, listOff, refuse, skillText, startReview } from './integrity/review'
import { startSeals } from './integrity/seal'
import { BoardRules, type RuleHooks } from './boards/rules'
import { setBoardActions } from './tools/board'
import { setProjectActions } from './tools/project'
import { LOOP_WARNING } from '../shared/board'
import type { SummaryEdit } from '../shared/summary'
import { testMcp } from './mcp/test'
import * as files from './files/service'
import * as watcher from './files/watcher'
import { readMarkdown } from './files/markdown'
import * as teams from './agents/teams'
import * as skills from './skills/store'
import * as studio from './skills/studio'
import { AgentManager } from './agents/manager'
import { loadCatalog, startCatalog } from './agents/catalog'
import { currentCatalog, resolveSettings } from '../shared/agents'
import { accentColor, watchAccent } from './accent'
import { search } from './agents/search'
import { AutomationEngine, type EngineHooks } from './automations/engine'
import * as connectors from './connectors/store'
import * as accounts from './accounts/service'
import * as attachments from './attachments/store'
import * as toolState from './tools/state'
import { TOOL_CONNECTORS } from './tools/state'
import * as mapsTools from './tools/maps'
import { ownPorts, reservePort } from './tools/ports'
import { Webhooks } from './webhook/service'
import * as web from './tools/web'
import * as webAccess from './tools/web-access'
import { refreshUsage, startUsage } from './usage/service'
import { currentUsage } from './usage/state'
import { activityList, setViewing, startActivity, windowFocused } from './agents/activity'
import type { ConversationTarget } from './agents/activity'
import { startTiming, timingGuess, timingList } from './agents/timing'
import { backupsDir, backupsMade } from './backup'
import { checkNow, installNow, updateState } from './updater'

/** Envia um aviso para todas as janelas abertas. */
function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(channel, payload)
}

export function registerIpc(hooks: {
  /** Aviso do Windows sobre uma execução (clicar abre a execução). */
  notify: EngineHooks['notify']
  /** Aviso do Windows sobre um card do quadro (clicar abre o card). */
  notifyCard: RuleHooks['notify']
  /** Aviso do Windows sem destino (clicar só mostra o app). */
  notifyPlain(title: string, body: string): void
  /** Aviso do Windows sobre uma conversa (clicar abre a conversa). */
  notifyConversation(
    target: ConversationTarget,
    title: string,
    body: string
  ): { close(): void } | null
  /** A janela está à vista (nem escondida nem minimizada). */
  visible(): boolean
  /** A janela está em uso: na frente e com o foco. */
  inUse(): boolean
}): {
  agents: AgentManager
  engine: AutomationEngine
  webhooks: Webhooks
} {
  // Antes de ler qualquer dado: confere a assinatura do que dá poder (S21).
  let telling: NodeJS.Timeout | null = null
  startSeals(() => {
    telling ??= setTimeout(() => {
      telling = null
      broadcast('integrity:changed', null)
    }, 100)
  })

  // Modelos de cada IA: o guardado vale desde já (antes de qualquer conversa); depois o
  // app consulta o Claude Code e o Codex e avisa a tela se a lista mudou.
  loadCatalog()
  startCatalog((list) => broadcast('agents:catalog', list))
  ipcMain.handle('agents:catalog', () => currentCatalog())

  // Medidor de uso das duas contas, no rodapé do menu.
  startUsage({
    changed: (list) => broadcast('usage:changed', list),
    visible: hooks.visible,
    onVisible: (listener) => app.on('browser-window-focus', listener),
    dev: !app.isPackaged
  })
  ipcMain.handle('usage:get', () => currentUsage())

  // Sinais das conversas e avisos do Windows quando elas terminam ou esperam você.
  void startActivity({
    changed: (list) => broadcast('activity:changed', list),
    inUse: hooks.inUse,
    notify: hooks.notifyConversation
  })
  app.on('browser-window-focus', windowFocused)
  ipcMain.handle('activity:list', () => activityList())
  ipcMain.handle('activity:viewing', (_e, id: unknown) =>
    setViewing(typeof id === 'string' ? id : null)
  )

  // Quanto tempo cada resposta está levando e a previsão dela.
  void startTiming((list) => broadcast('timing:changed', list))
  ipcMain.handle('timing:list', () => timingList())
  ipcMain.handle('timing:guess', async (_e, projectId: string, conversationId: string) => {
    const found = (await agents.list(projectId)).find((c) => c.id === conversationId)
    return found ? timingGuess(found.id, found.agent, resolveSettings(found.agent, found.settings)) : null
  })

  const agents = new AgentManager(
    (update) => broadcast('conversations:update', update),
    (change) => broadcast('conversations:summary', change),
    (projectId) => broadcast('conversations:newsChanged', projectId)
  )
  agents.startResumes()
  // O motor e as regras do quadro se conhecem: a execução avisa o quadro (estado no
  // card, mover ao terminar) e o passo "Mover card" passa pelas regras.
  let reviewing: NodeJS.Timeout | null = null
  const engine: AutomationEngine = new AutomationEngine({
    notify: hooks.notify,
    changed: (projectId) => {
      broadcast('automations:changed', projectId)
      // Mudou o que uma automação faz: as chamadas de fora dela param na hora (S15).
      reviewing ??= setTimeout(() => {
        reviewing = null
        webhooks.review().catch((err) => console.error('Falha ao conferir as chamadas de fora:', err))
      }, 300)
    },
    outsideMayStart: (run) => webhooks.mayStart(run),
    runChanged: (run) => {
      rules.runChanged(run).catch((err) => console.error('Falha nas regras do quadro:', err))
    },
    moveCard: async (projectId, cardId, columnId, automationName) => {
      const result = await rules.moveCard(projectId, cardId, columnId, null, {
        kind: 'automation',
        name: automationName
      })
      if (!result.moved) throw new Error(LOOP_WARNING)
    }
  })
  const webhooks = new Webhooks({
    engine,
    changed: () => broadcast('webhook:changed', null),
    notify: hooks.notifyPlain,
    onPort: reservePort
  })
  const rules = new BoardRules(engine, { notify: hooks.notifyCard }, new CardHandoff(agents))
  // As ferramentas "Atividades" dos agentes criam e movem cards pelas mesmas regras.
  setBoardActions(rules)
  // Ferramentas dos agentes para as abas do projeto: usam os mesmos serviços da tela e
  // avisam a tela do que mudou (as automações já avisam pelo próprio motor).
  setProjectActions({
    agents,
    engine,
    changed: (projectId, area) => {
      broadcast('projects:changed', { projectId, area })
      // Bloquear a conversa entre agentes desliga as novidades do CEO.
      if (area === 'settings') agents.newsChanged(projectId)
    }
  })

  const reviewed = startReview({ agents, engine })
  ipcMain.handle('integrity:list', async () => {
    // Na primeira abertura, só depois de ler tudo a lista está inteira.
    await reviewed
    return listOff()
  })
  ipcMain.handle('integrity:accept', async (_e, key: unknown, shown: unknown) => {
    const result = await accept(text(key), text(shown))
    // As telas abertas mostram o item ligado de novo.
    const [kind, projectId] = text(key).split(':')
    if (['ceo', 'bypass', 'instructions', 'skills'].includes(kind)) {
      broadcast('projects:changed', { projectId, area: 'agents' })
    }
    if (kind === 'tools') {
      broadcast('projects:changed', { projectId, area: 'settings' })
      agents.newsChanged(projectId)
    }
    if (kind === 'webhook') await webhooks.sync()
    if (kind === 'automation' || kind === 'run' || kind === 'sites') {
      for (const p of (await projects.list()).projects) broadcast('automations:changed', p.id)
    }
    if (kind === 'rule') broadcast('boards:changed', projectId)
    return result
  })
  ipcMain.handle('integrity:keepOff', (_e, key: unknown, shown: unknown) =>
    refuse(text(key), text(shown))
  )
  ipcMain.handle('integrity:skillText', (_e, key: unknown) => skillText(text(key)))

  ipcMain.handle('projects:list', () => projects.list())
  ipcMain.handle('projects:add', (_e, path: string, groupId: string | null) =>
    projects.add(path, groupId ?? null)
  )
  ipcMain.handle('projects:remove', async (_e, id: string) => {
    await projects.remove(id)
    await skills.removeProject(id)
    await engine.removeProject(id)
    await projectSettings.remove(id)
    await boards.remove(id)
  })
  /** Só projetos que existem: a tela não escolhe caminhos nem ids inventados. */
  const projectOf = async (id: unknown) => {
    const project = typeof id === 'string' ? await projects.get(id) : undefined
    if (!project) throw new Error('Este projeto não existe mais.')
    return project
  }
  ipcMain.handle('projects:openFolder', async (_e, id: unknown) => {
    const failure = await shell.openPath((await projectOf(id)).path)
    if (failure) throw new Error(`Não foi possível abrir a pasta: ${failure}`)
  })
  ipcMain.handle('projects:getSettings', async (_e, id: unknown) =>
    projectSettings.get((await projectOf(id)).id)
  )
  ipcMain.handle('projects:saveSettings', async (_e, id: unknown, settings: unknown) => {
    const project = await projectOf(id)
    const ports = (settings as Partial<ProjectSettings> | null)?.localPorts
    if (Array.isArray(ports) && ports.some((port) => ownPorts().includes(port))) {
      throw new Error('Esta porta é do The Tree e não pode ser liberada.')
    }
    const saved = await projectSettings.save(project.id, settings)
    agents.newsChanged(project.id)
    return saved
  })
  ipcMain.handle('projects:rename', (_e, id: string, name: string) =>
    projects.renameProject(id, name)
  )
  ipcMain.handle('projects:move', (_e, id: string, groupId: string | null) =>
    projects.moveProject(id, groupId ?? null)
  )
  ipcMain.handle('groups:create', (_e, name?: string) => projects.createGroup(name))
  ipcMain.handle('groups:rename', (_e, id: string, name: string) => projects.renameGroup(id, name))
  ipcMain.handle('groups:remove', (_e, id: string) => projects.removeGroup(id))
  ipcMain.handle('groups:reorder', (_e, ids: string[]) => projects.reorderGroups(ids))
  ipcMain.handle('projects:pick', async (event, groupId: string | null) => {
    const options: Electron.OpenDialogOptions = {
      title: 'Adicionar projeto',
      buttonLabel: 'Adicionar',
      properties: ['openDirectory']
    }
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return projects.add(result.filePaths[0], groupId ?? null)
  })

  ipcMain.handle('files:list', (_e, projectId: string, dir: string) => files.list(projectId, dir))
  ipcMain.handle('files:read', (_e, projectId: string, path: string) => files.read(projectId, path))
  ipcMain.handle('files:write', (_e, projectId: string, path: string, content: string) =>
    files.write(projectId, path, content)
  )
  ipcMain.handle('files:watch', (_e, projectId: string) =>
    watcher.watch(projectId, (change) => broadcast('files:changed', change))
  )
  ipcMain.handle('files:readMarkdown', (_e, projectId: string, path: string, base?: string) =>
    readMarkdown(projectId, String(path ?? ''), typeof base === 'string' ? base : undefined)
  )
  ipcMain.handle('files:unwatch', (_e, projectId: string) => watcher.unwatch(projectId))


  ipcMain.handle('skills:listGlobal', () => skills.listGlobal())
  ipcMain.handle('skills:listProject', (_e, projectId: string) => skills.listProject(projectId))
  ipcMain.handle('skills:available', (_e, projectId: string) => skills.available(projectId))
  ipcMain.handle(
    'skills:pick',
    async (event, kind: 'folder' | 'file', projectId: string | null) => {
      if (projectId !== null && !(await projects.get(projectId))) {
        throw new Error('Este projeto não existe mais.')
      }
      const options: Electron.OpenDialogOptions =
        kind === 'file'
          ? {
              title: 'Adicionar skill (arquivo)',
              buttonLabel: 'Adicionar',
              properties: ['openFile'],
              filters: [{ name: 'Instruções da skill', extensions: ['md', 'markdown', 'txt'] }]
            }
          : {
              title: 'Adicionar skill (pasta com SKILL.md)',
              buttonLabel: 'Adicionar',
              properties: ['openDirectory']
            }
      const win = BrowserWindow.fromWebContents(event.sender)
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || result.filePaths.length === 0) return []
      return skills.add(result.filePaths[0], projectId ?? null)
    }
  )
  ipcMain.handle('skills:add', async (_e, path: string, projectId: string | null) => {
    if (projectId !== null && !(await projects.get(projectId))) {
      throw new Error('Este projeto não existe mais.')
    }
    return skills.add(path, projectId ?? null)
  })
  ipcMain.handle('skills:remove', (_e, id: string) => skills.remove(id))
  ipcMain.handle('skills:importToProject', (_e, projectId: string, skillId: string) =>
    skills.importToProject(projectId, skillId)
  )
  ipcMain.handle('skills:removeFromProject', (_e, projectId: string, skillId: string) =>
    skills.removeFromProject(projectId, skillId)
  )

  ipcMain.handle('teams:list', () => teams.list())
  ipcMain.handle('teams:draft', (_e, projectId: string) => teams.draft(projectId, agents))
  ipcMain.handle(
    'teams:save',
    (_e, projectId: string, name: string, picked: { conversationId: string; instructions: string }[]) =>
      teams.save(projectId, name, Array.isArray(picked) ? picked : [], agents)
  )
  ipcMain.handle('teams:remove', (_e, teamId: string) => teams.remove(teamId))
  ipcMain.handle('teams:plan', (_e, projectId: string, teamId: string, picked: number[] | null) =>
    teams.plan(projectId, teamId, Array.isArray(picked) ? picked : null, agents)
  )
  ipcMain.handle('teams:create', async (_e, projectId: string, teamId: string, index: number) => {
    if (!(await projects.get(projectId))) throw new Error('Este projeto não existe mais.')
    const created = await teams.create(projectId, teamId, Number(index), agents)
    broadcast('projects:changed', { projectId, area: 'agents' })
    return created
  })

  // Estúdio de skills: a tela manda o texto; o caminho do arquivo só o app conhece.
  const users = { agents, engine }
  const cleanDraft = (draft: SkillDraft): SkillDraft => ({
    name: String(draft?.name ?? ''),
    description: String(draft?.description ?? ''),
    text: String(draft?.text ?? '')
  })
  ipcMain.handle('studio:open', (_e, id: string) => studio.open(id))
  ipcMain.handle('studio:propose', (_e, draft: SkillDraft, talk: StudioLine[]) =>
    studio.propose(cleanDraft(draft), Array.isArray(talk) ? talk : [])
  )
  ipcMain.handle('studio:test', (_e, draft: SkillDraft, request: string) =>
    studio.test(cleanDraft(draft), String(request))
  )
  ipcMain.handle('studio:stop', () => studio.stop())
  ipcMain.handle('studio:preview', (_e, id: string | null, draft: SkillDraft) =>
    studio.preview(id ?? null, cleanDraft(draft), users)
  )
  ipcMain.handle(
    'studio:save',
    (_e, id: string | null, projectId: string | null, draft: SkillDraft, seen: string) =>
      studio.save(id ?? null, projectId ?? null, cleanDraft(draft), String(seen), users)
  )

  ipcMain.handle('system:accent', () => accentColor())
  watchAccent((color) => broadcast('system:accent-changed', color))
  ipcMain.handle('system:showInFolder', (_e, path: string) => {
    if (typeof path === 'string' && path) shell.showItemInFolder(path)
  })

  ipcMain.handle('connectors:list', () => connectors.list())
  ipcMain.handle('connectors:save', (_e, input: ConnectorInput) => connectors.upsert(input))
  ipcMain.handle('connectors:remove', (_e, id: string) => connectors.remove(id))
  ipcMain.handle('connectors:test', (_e, id: string) => connectors.test(id))

  const toolId = (id: unknown): ToolConnectorId => {
    if (!TOOL_CONNECTORS.includes(id as ToolConnectorId)) throw new Error('Conector desconhecido.')
    return id as ToolConnectorId
  }
  ipcMain.handle('connectors:tools', () => toolState.statusAll())
  ipcMain.handle('connectors:connectTool', async (_e, id: unknown, key: unknown) => {
    const which = toolId(id)
    await toolState.connect(which, typeof key === 'string' ? key : undefined)
    return toolState.status(which)
  })
  ipcMain.handle('connectors:disconnectTool', async (_e, id: unknown) => {
    const which = toolId(id)
    await toolState.disconnect(which)
    return toolState.status(which)
  })
  ipcMain.handle('connectors:testTool', (_e, id: unknown) => {
    const which = toolId(id)
    return which === 'maps' ? mapsTools.test() : web.test()
  })

  // Navegador. A tela só recebe a situação (contas = nomes de sites).
  const webInfo = async (): Promise<WebBrowserInfo> => ({
    ...(await web.info()),
    modes: await toolState.modes()
  })
  webAccess.setChanged(() => broadcast('webBrowser:sites', null))
  ipcMain.handle('webBrowser:sites', (_e, conversationId: string) =>
    webAccess.sitesOf(agents.sessionOfConversation(conversationId))
  )
  ipcMain.handle('webBrowser:removeSite', (_e, conversationId: string, host: string) => {
    const session = agents.sessionOfConversation(conversationId)
    webAccess.revoke(session, host)
    return webAccess.sitesOf(session)
  })
  web.setHooks({
    changed: () => void webInfo().then((info) => broadcast('webBrowser:changed', info)),
    notify: hooks.notifyPlain
  })
  ipcMain.handle('webBrowser:info', () => webInfo())
  ipcMain.handle('webBrowser:openLogin', async () => {
    await web.openLogin()
    return webInfo()
  })
  ipcMain.handle('webBrowser:signOutAll', async () => {
    await web.signOutAll()
    return webInfo()
  })
  ipcMain.handle('webBrowser:setModes', async (_e, modes: unknown) => {
    const raw = (modes ?? {}) as Record<string, unknown>
    await toolState.setModes({ public: raw.public === true, accounts: raw.accounts === true })
    return webInfo()
  })
  ipcMain.handle('webBrowser:setAllowedSites', async (_e, sites: unknown) => {
    if (!Array.isArray(sites)) throw new Error('Lista de sites inválida.')
    await web.setAllowedSites(sites.filter((s): s is string => typeof s === 'string'))
    return webInfo()
  })

  // Quadro de atividades. Só projetos que existem; o resto é conferido no serviço
  // (coluna e card existem, textos limpos). Mudanças vindas da tela não voltam como
  // aviso: a tela já recebe o quadro novo como resposta.
  const boardOf = async (id: unknown): Promise<string> => (await projectOf(id)).id
  const you = { kind: 'user' as const }
  boards.setHooks({
    changed: (projectId, by) => {
      if (by.kind !== 'user') broadcast('boards:changed', projectId)
    }
  })
  // (p = projeto, c = coluna, k = card; tudo chega como unknown e é conferido.)
  ipcMain.handle('boards:get', async (_e, p: unknown) => boards.get(await boardOf(p)))
  ipcMain.handle('boards:addColumn', async (_e, p: unknown, name: unknown) =>
    boards.addColumn(await boardOf(p), name)
  )
  ipcMain.handle('boards:renameColumn', async (_e, p: unknown, c: unknown, name: unknown) =>
    boards.renameColumn(await boardOf(p), c, name)
  )
  ipcMain.handle('boards:moveColumn', async (_e, p: unknown, c: unknown, toIndex: unknown) =>
    boards.moveColumn(await boardOf(p), c, toIndex)
  )
  ipcMain.handle('boards:removeColumn', async (_e, p: unknown, c: unknown, moveTo: unknown) =>
    boards.removeColumn(await boardOf(p), c, moveTo)
  )
  // Criar, mover e excluir cards passam pelas regras das colunas.
  ipcMain.handle('boards:addCard', async (_e, p: unknown, c: unknown, title: unknown) => {
    return (await rules.addCard(await boardOf(p), { columnId: c, title }, you)).board
  })
  ipcMain.handle('boards:updateCard', async (_e, p: unknown, k: unknown, change: unknown) => {
    const { title, description, rewritten } = (change && typeof change === 'object' ? change : {}) as {
      title?: unknown
      description?: unknown
      rewritten?: unknown
    }
    return (await boards.updateCard(await boardOf(p), k, { title, description, rewritten }, you)).board
  })
  ipcMain.handle('boards:moveCard', async (_e, p: unknown, k: unknown, c: unknown, at: unknown) => {
    return (await rules.moveCard(await boardOf(p), k, c, at, you)).board
  })
  ipcMain.handle('boards:removeCard', async (_e, p: unknown, k: unknown) =>
    rules.removeCard(await boardOf(p), k)
  )
  ipcMain.handle('boards:setRules', async (_e, p: unknown, c: unknown, columnRules: unknown) =>
    boards.setColumnRules(await boardOf(p), c, columnRules)
  )

  ipcMain.handle('mcp:list', () => mcpStore.list())
  ipcMain.handle('mcp:save', (_e, draft: unknown) => mcpStore.upsert(draft))
  ipcMain.handle('mcp:remove', (_e, id: unknown) => {
    if (typeof id !== 'string') throw new Error('MCP desconhecido.')
    return mcpStore.remove(id)
  })
  ipcMain.handle('mcp:test', async (_e, id: unknown) => {
    if (typeof id !== 'string') throw new Error('MCP desconhecido.')
    const result = await testMcp(await mcpStore.resolved(id))
    await mcpStore.setToolCount(id, result.tools.length)
    return result
  })

  ipcMain.handle('webhook:state', (_e, id: unknown) => webhooks.state(text(id)))
  ipcMain.handle('webhook:content', (_e, id: unknown) => webhooks.content(text(id)))
  ipcMain.handle('webhook:turnOn', (_e, id: unknown, print: unknown) => webhooks.turnOn(text(id), print))
  ipcMain.handle('webhook:confirm', (_e, id: unknown, print: unknown) => webhooks.confirm(text(id), print))
  ipcMain.handle('webhook:swapKey', (_e, id: unknown) => webhooks.swapKey(text(id)))
  ipcMain.handle('webhook:turnOff', (_e, id: unknown) => webhooks.turnOff(text(id)))
  ipcMain.handle('webhook:tunnel', () => webhooks.tunnel())
  ipcMain.handle('webhook:setTunnel', (_e, address: unknown, file: unknown) =>
    webhooks.setTunnel(address, file)
  )
  ipcMain.handle('webhook:removeTunnel', () => webhooks.removeTunnel())
  ipcMain.handle('webhook:pickFile', async (event) => {
    const options: Electron.OpenDialogOptions = {
      title: 'Escolher o arquivo do túnel',
      buttonLabel: 'Escolher',
      filters: [{ name: 'Arquivo do túnel', extensions: ['json'] }],
      properties: ['openFile']
    }
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle('automations:list', (_e, projectId: string) => engine.list(projectId))
  ipcMain.handle('automations:unseen', (_e, projectId: string) => engine.unseen(projectId))
  ipcMain.handle('automations:waiting', () => engine.waiting())
  ipcMain.handle('automations:create', (_e, projectId: string, name?: string) =>
    engine.create(projectId, name)
  )
  ipcMain.handle('automations:save', (_e, automation: Automation) => engine.save(automation))
  ipcMain.handle('automations:setWebSites', (_e, id: string, sites: unknown) => {
    if (!Array.isArray(sites)) throw new Error('Lista de sites inválida.')
    const clean = sites.map((site: Partial<WebSite> | null) => {
      const host = typeof site?.host === 'string' ? web.cleanHost(site.host) : null
      if (!host) throw new Error('Escreva um endereço, como ads.google.com')
      return { host, level: site?.level }
    })
    return engine.setWebSites(id, cleanSites(clean))
  })
  ipcMain.handle('automations:webSites', (_e, id: string) => engine.webSites(id))
  ipcMain.handle('automations:confirmWebSites', (_e, id: string, print: unknown) =>
    engine.confirmWebSites(id, print)
  )
  ipcMain.handle('automations:remove', (_e, id: string) => engine.remove(id))
  ipcMain.handle('automations:run', (_e, id: string, guidance?: unknown) =>
    engine.runNow(id, { text: guidance, from: { kind: 'owner' } })
  )
  ipcMain.handle('automations:runs', (_e, id: string) => engine.runs(id))
  ipcMain.handle('automations:getRun', (_e, id: string, runId: string) => engine.getRun(id, runId))
  ipcMain.handle('automations:markSeen', (_e, id: string, runId: string) =>
    engine.markSeen(id, runId)
  )
  ipcMain.handle('automations:cancel', (_e, id: string, runId: string) => engine.cancel(id, runId))
  ipcMain.handle('automations:decide', (_e, id: string, runId: string, approve: boolean, reason?: unknown) =>
    engine.decide(id, runId, approve === true, reason)
  )

  ipcMain.handle('conversations:list', (_e, projectId: string) => agents.list(projectId))
  ipcMain.handle('conversations:search', (_e, projectId: string, term: unknown) =>
    search(projectId, term)
  )
  ipcMain.handle('conversations:open', (_e, projectId: string, id: string) =>
    agents.open(projectId, id)
  )
  ipcMain.handle('conversations:create', (_e, projectId: string, agent: AgentId) =>
    agents.create(projectId, agent)
  )
  ipcMain.handle('conversations:rename', (_e, projectId: string, id: string, name: string) =>
    agents.rename(projectId, id, name)
  )
  ipcMain.handle('conversations:remove', (_e, projectId: string, id: string) =>
    agents.remove(projectId, id)
  )
  ipcMain.handle('conversations:reorder', (_e, projectId: string, ids: string[]) =>
    agents.reorder(projectId, ids)
  )
  ipcMain.handle('conversations:setBypass', (_e, projectId: string, id: string, on: boolean) =>
    agents.setBypass(projectId, id, on === true)
  )
  ipcMain.handle('conversations:setCeo', (_e, projectId: string, id: string, on: boolean) =>
    agents.setCeo(projectId, id, on === true)
  )
  ipcMain.handle(
    'conversations:setSettings',
    (_e, projectId: string, id: string, settings: Partial<AgentSettings>) =>
      agents.setSettings(projectId, id, {
        ...(typeof settings?.model === 'string' ? { model: settings.model } : {}),
        ...(typeof settings?.effort === 'string' ? { effort: settings.effort } : {})
      })
  )
  ipcMain.handle('conversations:removeAll', (_e, projectId: string) => agents.removeAll(projectId))
  // Painel ao lado do chat: ajustes fixos e resumo em tempo real. (Ids inválidos caem
  // no "Esta conversa não existe mais." do histórico.)
  const text = (value: unknown): string => (typeof value === 'string' ? value : '')
  const summaryEdit = (value: unknown): SummaryEdit => {
    const edit = (value && typeof value === 'object' ? value : {}) as Partial<SummaryEdit>
    if (typeof edit.text !== 'string') throw new Error('Resumo inválido.')
    const { change } = edit
    return {
      base: text(edit.base),
      text: edit.text,
      change: change ? { before: text(change.before), after: text(change.after) } : null,
      undo: edit.undo === true
    }
  }
  ipcMain.handle('conversations:setPreset', (_e, p: unknown, id: unknown, preset: unknown) =>
    agents.setPreset(text(p), text(id), (preset && typeof preset === 'object' ? preset : {}) as object)
  )
  ipcMain.handle('conversations:getSummary', (_e, p: unknown, id: unknown) =>
    agents.summaries.get(text(p), text(id))
  )
  ipcMain.handle('conversations:setSummary', (_e, p: unknown, id: unknown, value: unknown) =>
    agents.summaries.setByUser(text(p), text(id), summaryEdit(value))
  )
  ipcMain.handle('conversations:refreshSummary', (_e, p: unknown, id: unknown) =>
    agents.summaries.refresh(text(p), text(id))
  )

  ipcMain.handle(
    'conversations:send',
    (_e, p: unknown, id: unknown, messageId: unknown, message: unknown) =>
      agents.send(text(p), text(id), text(messageId), message)
  )
  ipcMain.handle('conversations:sendWaiting', (_e, p: unknown, id: unknown, m: unknown) =>
    agents.sendWaiting(text(p), text(id), text(m))
  )
  ipcMain.handle('conversations:setContinueOnLimit', (_e, p: unknown, id: unknown, on: unknown) =>
    agents.setContinueOnLimit(text(p), text(id), on === true)
  )
  ipcMain.handle('conversations:answerResume', (_e, p: unknown, id: unknown, go: unknown) =>
    agents.answerResume(text(p), text(id), go === true)
  )
  ipcMain.handle('conversations:cancelPass', (_e, p: unknown, id: unknown, to: unknown) =>
    agents.endPasses(text(p), text(id), text(to))
  )
  ipcMain.handle('conversations:cancelWaiting', (_e, p: unknown, id: unknown, m: unknown) =>
    agents.cancelWaiting(text(p), text(id), text(m))
  )
  ipcMain.handle('conversations:news', (_e, p: unknown, id: unknown) =>
    agents.news(text(p), text(id))
  )
  ipcMain.handle('conversations:removeUnsent', (_e, p: unknown, id: unknown, m: unknown) =>
    agents.removeUnsent(text(p), text(id), text(m))
  )

  // O que você ainda não enviou. (O conteúdo é conferido no manager.)
  ipcMain.handle('drafts:get', (_e, p: unknown, id: unknown) => agents.getDraft(text(p), text(id)))
  ipcMain.handle('drafts:save', (_e, p: unknown, id: unknown, draft: unknown, now: unknown) =>
    agents.saveDraft(text(p), text(id), draft, now === true)
  )
  ipcMain.handle('drafts:getQuestion', (_e, p: unknown, id: unknown, request: unknown) =>
    agents.getQuestionDraft(text(p), text(id), text(request))
  )
  ipcMain.handle(
    'drafts:saveQuestion',
    (_e, p: unknown, id: unknown, request: unknown, partial: unknown) =>
      agents.saveQuestionDraft(text(p), text(id), text(request), partial)
  )
  ipcMain.handle('drafts:flush', (_e, p: unknown) => agents.flushDrafts(text(p)))

  ipcMain.handle('updates:state', () => updateState())
  ipcMain.handle('updates:check', () => checkNow())
  ipcMain.handle('updates:install', (_e, withoutBackup: unknown) =>
    installNow(withoutBackup === true)
  )
  ipcMain.handle('backups:list', () => backupsMade())
  ipcMain.handle('backups:openFolder', async () => {
    await mkdir(backupsDir(), { recursive: true })
    await shell.openPath(backupsDir())
  })

  ipcMain.handle('attachments:save', (_e, name: string, bytes: Uint8Array) =>
    attachments.saveBytes(String(name ?? 'anexo'), bytes)
  )
  ipcMain.handle('attachments:pick', async (event) => {
    const options: Electron.OpenDialogOptions = {
      title: 'Anexar arquivos',
      buttonLabel: 'Anexar',
      properties: ['openFile', 'multiSelections']
    }
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? [] : attachments.copyFiles(result.filePaths)
  })

  const ACCOUNTS: AccountId[] = ['claude', 'codex']
  const accountId = (id: unknown): AccountId => {
    if (!ACCOUNTS.includes(id as AccountId)) throw new Error('Conector desconhecido.')
    return id as AccountId
  }
  ipcMain.handle('accounts:status', () => accounts.status())
  ipcMain.handle('accounts:login', (_e, id: unknown) => {
    const which = accountId(id)
    return accounts
      .login(which, (url) => broadcast('accounts:loginLink', { id: which, url }))
      .finally(() => refreshUsage(which))
  })
  ipcMain.handle('accounts:logout', (_e, id: unknown) => {
    const which = accountId(id)
    return accounts.logout(which).finally(() => refreshUsage(which))
  })
  ipcMain.handle(
    'agents:respond',
    (_e, sessionId: string, requestId: string, allow: boolean, next?: boolean) =>
      agents.respond(sessionId, requestId, allow === true, next === true)
  )
  // Resposta a uma pergunta com opções: só listas de textos por pergunta (ou null).
  ipcMain.handle('agents:answer', (_e, sessionId: unknown, requestId: unknown, answers: unknown) => {
    let clean: Record<string, string[]> | null = null
    if (answers && typeof answers === 'object') {
      clean = {}
      for (const [id, list] of Object.entries(answers as Record<string, unknown>)) {
        if (Array.isArray(list)) {
          clean[id] = list.filter((v): v is string => typeof v === 'string').map((v) => v.slice(0, 5000))
        }
      }
    }
    return agents.answer(String(sessionId), String(requestId), clean)
  })
  ipcMain.handle('agents:interrupt', (_e, sessionId: string) => agents.interrupt(sessionId))
  ipcMain.handle('agents:interruptAll', async (_e, projectId: unknown) => {
    // Os dois ao mesmo tempo, e um que falhe não deixa o outro rodando.
    const results = await Promise.allSettled([
      agents.interruptAll(String(projectId)),
      engine.stopProject(String(projectId))
    ])
    for (const result of results) if (result.status === 'rejected') throw result.reason
  })
  ipcMain.handle('agents:stop', (_e, sessionId: string) => agents.stop(sessionId))

  return { agents, engine, webhooks }
}
