// Ponte segura entre a interface e o processo principal.
// A interface não acessa o Node diretamente; só o que for exposto aqui em window.api.
import { contextBridge, ipcRenderer } from 'electron'
import type {
  AccountId,
  ConversationSummary,
  ConversationUpdate,
  FilesChanged,
  ProjectChange,
  TreeApi,
  WebBrowserInfo,
  UpdateState
} from '../shared/types'
import type { AgentCatalog } from '../shared/agents'
import type { AgentUsage } from '../shared/usage'
import type { ConversationActivity } from '../shared/activity'
import type { ConversationTiming } from '../shared/timing'

/** Escuta um canal de avisos do processo principal; devolve a função para parar. */
function listen<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_e: unknown, payload: T): void => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: TreeApi = {
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    pick: (groupId) => ipcRenderer.invoke('projects:pick', groupId),
    add: (path, groupId) => ipcRenderer.invoke('projects:add', path, groupId ?? null),
    remove: (id) => ipcRenderer.invoke('projects:remove', id),
    rename: (id, name) => ipcRenderer.invoke('projects:rename', id, name),
    move: (id, groupId) => ipcRenderer.invoke('projects:move', id, groupId),
    openFolder: (id) => ipcRenderer.invoke('projects:openFolder', id),
    getSettings: (id) => ipcRenderer.invoke('projects:getSettings', id),
    saveSettings: (id, settings) => ipcRenderer.invoke('projects:saveSettings', id, settings),
    onChanged: (listener) => listen<ProjectChange>('projects:changed', listener)
  },
  groups: {
    create: (name) => ipcRenderer.invoke('groups:create', name),
    rename: (id, name) => ipcRenderer.invoke('groups:rename', id, name),
    remove: (id) => ipcRenderer.invoke('groups:remove', id),
    reorder: (ids) => ipcRenderer.invoke('groups:reorder', ids)
  },
  files: {
    list: (projectId, dir) => ipcRenderer.invoke('files:list', projectId, dir),
    read: (projectId, path) => ipcRenderer.invoke('files:read', projectId, path),
    write: (projectId, path, content) =>
      ipcRenderer.invoke('files:write', projectId, path, content),
    watch: (projectId) => ipcRenderer.invoke('files:watch', projectId),
    unwatch: (projectId) => ipcRenderer.invoke('files:unwatch', projectId),
    onChanged: (listener) => listen<FilesChanged>('files:changed', listener),
    readMarkdown: (projectId, path, base) => ipcRenderer.invoke('files:readMarkdown', projectId, path, base)
  },
  skills: {
    listGlobal: () => ipcRenderer.invoke('skills:listGlobal'),
    listProject: (projectId) => ipcRenderer.invoke('skills:listProject', projectId),
    available: (projectId) => ipcRenderer.invoke('skills:available', projectId),
    pick: (kind, projectId) => ipcRenderer.invoke('skills:pick', kind, projectId),
    add: (path, projectId) => ipcRenderer.invoke('skills:add', path, projectId),
    remove: (id) => ipcRenderer.invoke('skills:remove', id),
    importToProject: (projectId, skillId) =>
      ipcRenderer.invoke('skills:importToProject', projectId, skillId),
    removeFromProject: (projectId, skillId) =>
      ipcRenderer.invoke('skills:removeFromProject', projectId, skillId)
  },
  teams: {
    list: () => ipcRenderer.invoke('teams:list'),
    draft: (projectId) => ipcRenderer.invoke('teams:draft', projectId),
    save: (projectId, name, picked) => ipcRenderer.invoke('teams:save', projectId, name, picked),
    remove: (teamId) => ipcRenderer.invoke('teams:remove', teamId),
    plan: (projectId, teamId, picked) =>
      ipcRenderer.invoke('teams:plan', projectId, teamId, picked),
    create: (projectId, teamId, index) =>
      ipcRenderer.invoke('teams:create', projectId, teamId, index)
  },
  studio: {
    open: (skillId) => ipcRenderer.invoke('studio:open', skillId),
    propose: (draft, talk) => ipcRenderer.invoke('studio:propose', draft, talk),
    test: (draft, request) => ipcRenderer.invoke('studio:test', draft, request),
    stop: () => ipcRenderer.invoke('studio:stop'),
    preview: (skillId, draft) => ipcRenderer.invoke('studio:preview', skillId, draft),
    save: (skillId, projectId, draft, seen) =>
      ipcRenderer.invoke('studio:save', skillId, projectId, draft, seen)
  },
  system: {
    showInFolder: (path) => ipcRenderer.invoke('system:showInFolder', path),
    accent: () => ipcRenderer.invoke('system:accent'),
    onAccent: (listener) => listen<string | null>('system:accent-changed', listener)
  },
  activity: {
    list: () => ipcRenderer.invoke('activity:list'),
    onChange: (listener) => listen<ConversationActivity[]>('activity:changed', listener),
    viewing: (conversationId) => ipcRenderer.invoke('activity:viewing', conversationId),
    onOpen: (listener) =>
      listen<{ projectId: string; conversationId: string }>('conversations:open', listener)
  },
  timing: {
    list: () => ipcRenderer.invoke('timing:list'),
    guess: (projectId, conversationId) => ipcRenderer.invoke('timing:guess', projectId, conversationId),
    onChange: (listener) => listen<ConversationTiming[]>('timing:changed', listener)
  },
  usage: {
    get: () => ipcRenderer.invoke('usage:get'),
    onChange: (listener) => listen<AgentUsage[]>('usage:changed', listener)
  },
  updates: {
    state: () => ipcRenderer.invoke('updates:state'),
    check: () => ipcRenderer.invoke('updates:check'),
    install: (withoutBackup) => ipcRenderer.invoke('updates:install', withoutBackup),
    onChange: (listener) => listen<UpdateState>('updates:changed', listener)
  },
  backups: {
    list: () => ipcRenderer.invoke('backups:list'),
    openFolder: () => ipcRenderer.invoke('backups:openFolder'),
    onOpen: (listener) => listen<null>('backups:open', listener)
  },
  attachments: {
    save: (name, bytes) => ipcRenderer.invoke('attachments:save', name, bytes),
    pick: () => ipcRenderer.invoke('attachments:pick')
  },
  accounts: {
    status: () => ipcRenderer.invoke('accounts:status'),
    login: (id) => ipcRenderer.invoke('accounts:login', id),
    logout: (id) => ipcRenderer.invoke('accounts:logout', id),
    onLoginLink: (listener) =>
      listen<{ id: AccountId; url: string }>('accounts:loginLink', listener)
  },
  connectors: {
    list: () => ipcRenderer.invoke('connectors:list'),
    save: (input) => ipcRenderer.invoke('connectors:save', input),
    remove: (id) => ipcRenderer.invoke('connectors:remove', id),
    test: (id) => ipcRenderer.invoke('connectors:test', id),
    tools: () => ipcRenderer.invoke('connectors:tools'),
    connectTool: (id, key) => ipcRenderer.invoke('connectors:connectTool', id, key),
    disconnectTool: (id) => ipcRenderer.invoke('connectors:disconnectTool', id),
    testTool: (id) => ipcRenderer.invoke('connectors:testTool', id)
  },
  webBrowser: {
    info: () => ipcRenderer.invoke('webBrowser:info'),
    openLogin: () => ipcRenderer.invoke('webBrowser:openLogin'),
    signOutAll: () => ipcRenderer.invoke('webBrowser:signOutAll'),
    setAllowedSites: (sites) => ipcRenderer.invoke('webBrowser:setAllowedSites', sites),
    setModes: (modes) => ipcRenderer.invoke('webBrowser:setModes', modes),
    onChanged: (listener) => listen<WebBrowserInfo>('webBrowser:changed', listener),
    sites: (conversationId) => ipcRenderer.invoke('webBrowser:sites', conversationId),
    removeSite: (conversationId, host) =>
      ipcRenderer.invoke('webBrowser:removeSite', conversationId, host),
    onSites: (listener) => listen<null>('webBrowser:sites', listener)
  },
  integrity: {
    list: () => ipcRenderer.invoke('integrity:list'),
    accept: (key, print) => ipcRenderer.invoke('integrity:accept', key, print),
    keepOff: (key, print) => ipcRenderer.invoke('integrity:keepOff', key, print),
    skillText: (key) => ipcRenderer.invoke('integrity:skillText', key),
    onChanged: (listener) => listen<null>('integrity:changed', listener)
  },
  boards: {
    get: (projectId) => ipcRenderer.invoke('boards:get', projectId),
    addColumn: (projectId, name) => ipcRenderer.invoke('boards:addColumn', projectId, name),
    renameColumn: (projectId, columnId, name) =>
      ipcRenderer.invoke('boards:renameColumn', projectId, columnId, name),
    moveColumn: (projectId, columnId, toIndex) =>
      ipcRenderer.invoke('boards:moveColumn', projectId, columnId, toIndex),
    removeColumn: (projectId, columnId, moveCardsTo) =>
      ipcRenderer.invoke('boards:removeColumn', projectId, columnId, moveCardsTo),
    addCard: (projectId, columnId, title) =>
      ipcRenderer.invoke('boards:addCard', projectId, columnId, title),
    updateCard: (projectId, cardId, change) =>
      ipcRenderer.invoke('boards:updateCard', projectId, cardId, change),
    moveCard: (projectId, cardId, columnId, toIndex) =>
      ipcRenderer.invoke('boards:moveCard', projectId, cardId, columnId, toIndex),
    removeCard: (projectId, cardId) => ipcRenderer.invoke('boards:removeCard', projectId, cardId),
    setRules: (projectId, columnId, rules) =>
      ipcRenderer.invoke('boards:setRules', projectId, columnId, rules),
    onChanged: (listener) => listen<string>('boards:changed', listener),
    onOpen: (listener) =>
      listen<{ projectId: string; cardId: string }>('boards:open', listener)
  },
  mcp: {
    list: () => ipcRenderer.invoke('mcp:list'),
    save: (draft) => ipcRenderer.invoke('mcp:save', draft),
    remove: (id) => ipcRenderer.invoke('mcp:remove', id),
    test: (id) => ipcRenderer.invoke('mcp:test', id)
  },
  webhook: {
    state: (id) => ipcRenderer.invoke('webhook:state', id),
    content: (id) => ipcRenderer.invoke('webhook:content', id),
    turnOn: (id, print) => ipcRenderer.invoke('webhook:turnOn', id, print),
    confirm: (id, print) => ipcRenderer.invoke('webhook:confirm', id, print),
    swapKey: (id) => ipcRenderer.invoke('webhook:swapKey', id),
    turnOff: (id) => ipcRenderer.invoke('webhook:turnOff', id),
    tunnel: () => ipcRenderer.invoke('webhook:tunnel'),
    setTunnel: (address, file) => ipcRenderer.invoke('webhook:setTunnel', address, file),
    removeTunnel: () => ipcRenderer.invoke('webhook:removeTunnel'),
    pickFile: () => ipcRenderer.invoke('webhook:pickFile'),
    onChanged: (listener) => listen<null>('webhook:changed', () => listener())
  },
  automations: {
    list: (projectId) => ipcRenderer.invoke('automations:list', projectId),
    unseen: (projectId) => ipcRenderer.invoke('automations:unseen', projectId),
    create: (projectId, name) => ipcRenderer.invoke('automations:create', projectId, name),
    save: (automation) => ipcRenderer.invoke('automations:save', automation),
    setWebSites: (id, sites) => ipcRenderer.invoke('automations:setWebSites', id, sites),
    webSites: (id) => ipcRenderer.invoke('automations:webSites', id),
    confirmWebSites: (id, print) => ipcRenderer.invoke('automations:confirmWebSites', id, print),
    remove: (id) => ipcRenderer.invoke('automations:remove', id),
    run: (id, guidance) => ipcRenderer.invoke('automations:run', id, guidance),
    runs: (id) => ipcRenderer.invoke('automations:runs', id),
    getRun: (id, runId) => ipcRenderer.invoke('automations:getRun', id, runId),
    markSeen: (id, runId) => ipcRenderer.invoke('automations:markSeen', id, runId),
    cancel: (id, runId) => ipcRenderer.invoke('automations:cancel', id, runId),
    decide: (id, runId, approve, reason) =>
      ipcRenderer.invoke('automations:decide', id, runId, approve, reason),
    waiting: () => ipcRenderer.invoke('automations:waiting'),
    onChanged: (listener) => listen<string>('automations:changed', listener),
    onOpen: (listener) =>
      listen<{ projectId: string; automationId: string; runId: string }>('automations:open', listener)
  },
  conversations: {
    list: (projectId) => ipcRenderer.invoke('conversations:list', projectId),
    search: (projectId, term) => ipcRenderer.invoke('conversations:search', projectId, term),
    open: (projectId, id) => ipcRenderer.invoke('conversations:open', projectId, id),
    onUpdate: (listener) => listen<ConversationUpdate>('conversations:update', listener),
    send: (projectId, conversationId, messageId, message) =>
      ipcRenderer.invoke('conversations:send', projectId, conversationId, messageId, message),
    news: (projectId, conversationId) =>
      ipcRenderer.invoke('conversations:news', projectId, conversationId),
    onNews: (listener) => listen<string>('conversations:newsChanged', listener),
    removeUnsent: (projectId, conversationId, messageId) =>
      ipcRenderer.invoke('conversations:removeUnsent', projectId, conversationId, messageId),
    sendWaiting: (projectId, conversationId, messageId) =>
      ipcRenderer.invoke('conversations:sendWaiting', projectId, conversationId, messageId),
    setContinueOnLimit: (projectId, conversationId, on) =>
      ipcRenderer.invoke('conversations:setContinueOnLimit', projectId, conversationId, on),
    answerResume: (projectId, conversationId, go) =>
      ipcRenderer.invoke('conversations:answerResume', projectId, conversationId, go),
    cancelPass: (projectId, conversationId, to) =>
      ipcRenderer.invoke('conversations:cancelPass', projectId, conversationId, to),
    cancelWaiting: (projectId, conversationId, messageId) =>
      ipcRenderer.invoke('conversations:cancelWaiting', projectId, conversationId, messageId),
    create: (projectId, agent) => ipcRenderer.invoke('conversations:create', projectId, agent),
    rename: (projectId, id, name) => ipcRenderer.invoke('conversations:rename', projectId, id, name),
    remove: (projectId, id) => ipcRenderer.invoke('conversations:remove', projectId, id),
    reorder: (projectId, ids) => ipcRenderer.invoke('conversations:reorder', projectId, ids),
    setBypass: (projectId, conversationId, on) =>
      ipcRenderer.invoke('conversations:setBypass', projectId, conversationId, on),
    setCeo: (projectId, conversationId, on) =>
      ipcRenderer.invoke('conversations:setCeo', projectId, conversationId, on),
    setSettings: (projectId, conversationId, settings) =>
      ipcRenderer.invoke('conversations:setSettings', projectId, conversationId, settings),
    removeAll: (projectId) => ipcRenderer.invoke('conversations:removeAll', projectId),
    setPreset: (projectId, conversationId, preset) =>
      ipcRenderer.invoke('conversations:setPreset', projectId, conversationId, preset),
    getSummary: (projectId, conversationId) =>
      ipcRenderer.invoke('conversations:getSummary', projectId, conversationId),
    setSummary: (projectId, conversationId, value) =>
      ipcRenderer.invoke('conversations:setSummary', projectId, conversationId, value),
    refreshSummary: (projectId, conversationId) =>
      ipcRenderer.invoke('conversations:refreshSummary', projectId, conversationId),
    onSummary: (listener) =>
      listen<{ projectId: string; conversationId: string; summary: ConversationSummary }>(
        'conversations:summary',
        listener
      )
  },
  drafts: {
    get: (projectId, conversationId) => ipcRenderer.invoke('drafts:get', projectId, conversationId),
    save: (projectId, conversationId, draft, now) =>
      ipcRenderer.invoke('drafts:save', projectId, conversationId, draft, now),
    getQuestion: (projectId, conversationId, requestId) =>
      ipcRenderer.invoke('drafts:getQuestion', projectId, conversationId, requestId),
    saveQuestion: (projectId, conversationId, requestId, partial) =>
      ipcRenderer.invoke('drafts:saveQuestion', projectId, conversationId, requestId, partial),
    flush: (projectId) => ipcRenderer.invoke('drafts:flush', projectId)
  },
  agents: {
    catalog: () => ipcRenderer.invoke('agents:catalog'),
    onCatalog: (listener) => listen<AgentCatalog[]>('agents:catalog', listener),
    respond: (sessionId, requestId, allow, next) =>
      ipcRenderer.invoke('agents:respond', sessionId, requestId, allow, next),
    answer: (sessionId, requestId, answers) =>
      ipcRenderer.invoke('agents:answer', sessionId, requestId, answers),
    interrupt: (sessionId) => ipcRenderer.invoke('agents:interrupt', sessionId),
    interruptAll: (projectId) => ipcRenderer.invoke('agents:interruptAll', projectId),
    stop: (sessionId) => ipcRenderer.invoke('agents:stop', sessionId)
  }
}

contextBridge.exposeInMainWorld('api', api)
