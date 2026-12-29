// Configurações de cada projeto (aba Configurações), num arquivo por projeto em
// <dados do app>/project-settings/<projectId>.json.
//
// O arquivo guarda só o que foi mudado. O padrão é "tudo que está ligado no app vale
// no projeto", para nada que já funcionava parar ao atualizar o app. Os chats rápidos
// (QUICK_PROJECT_ID) não têm aba de configurações e usam sempre o padrão.
import { app } from 'electron'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AGENTS, agentInfo } from '../../shared/agents'
import {
  QUICK_PROJECT_ID,
  type AgentId,
  type AgentSettings,
  type ProjectSettings,
  type ProjectToolKey
} from '../../shared/types'

const EMPTY: ProjectSettings = { defaults: {}, tools: {}, localPorts: [] }

const cache = new Map<string, ProjectSettings>()

function fileOf(projectId: string): string {
  // O id é um UUID gerado pelo app; a checagem impede um caminho estranho de escapar da pasta.
  if (!/^[\w-]+$/.test(projectId)) throw new Error(`Id de projeto inválido: ${projectId}`)
  return join(app.getPath('userData'), 'project-settings', `${projectId}.json`)
}

const TOOL_KEY = /^(maps|web|web-public|board|agents|agents-talk|agents-bypass|automations|skills|settings|mcp:[\w-]+)$/

/**
 * Limpa o que veio do disco ou da tela: só modelos e esforços que o agente oferece
 * e só chaves de ferramenta conhecidas, com valor sim/não. O resto é descartado.
 */
function clean(raw: unknown): ProjectSettings {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<ProjectSettings>
  const defaults: ProjectSettings['defaults'] = {}
  for (const agent of AGENTS) {
    const saved = input.defaults?.[agent.id]
    if (!saved || typeof saved !== 'object') continue
    const pick: Partial<AgentSettings> = {}
    if (agent.models.some((c) => c.id === saved.model)) pick.model = saved.model
    if (agent.efforts.some((c) => c.id === saved.effort)) pick.effort = saved.effort
    if (pick.model || pick.effort) defaults[agent.id] = pick
  }
  const tools: ProjectSettings['tools'] = {}
  // Até a 0.1.7 o navegador sem login era outra ferramenta ('browser'): quem o tinha bloqueado
  // no projeto continua com ele bloqueado.
  const old = (input.tools as Record<string, unknown> | undefined)?.browser
  if (typeof old === 'boolean') tools['web-public'] = old
  for (const [key, value] of Object.entries(input.tools ?? {})) {
    if (TOOL_KEY.test(key) && typeof value === 'boolean') tools[key as ProjectToolKey] = value
  }
  const ports = Array.isArray(input.localPorts) ? input.localPorts : []
  const localPorts = [...new Set(ports)]
    .filter((port) => Number.isInteger(port) && port > 0 && port < 65536)
    .slice(0, 10)
  return { defaults, tools, localPorts }
}

export async function get(projectId: string): Promise<ProjectSettings> {
  if (projectId === QUICK_PROJECT_ID) return EMPTY
  const cached = cache.get(projectId)
  if (cached) return cached
  let settings = EMPTY
  try {
    settings = clean(JSON.parse(await readFile(fileOf(projectId), 'utf8')))
  } catch (err) {
    // Sem arquivo = nada mudado ainda. Qualquer outro erro sobe, para não gravar por
    // cima de configurações que não conseguimos ler.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  cache.set(projectId, settings)
  return settings
}

// Uma gravação por vez: duas ao mesmo tempo poderiam deixar a mais velha por último.
let queue: Promise<unknown> = Promise.resolve()

export function save(projectId: string, input: unknown): Promise<ProjectSettings> {
  return update(projectId, () => input)
}

/**
 * Muda a partir do que está valendo na hora de gravar. Quem lê antes e grava depois
 * (uma ferramenta de agente) passaria por cima do que o dono bloqueou nesse meio tempo.
 * Se `change` falhar, nada é gravado.
 */
export function update(
  projectId: string,
  change: (current: ProjectSettings) => unknown
): Promise<ProjectSettings> {
  if (projectId === QUICK_PROJECT_ID) {
    return Promise.reject(new Error('Os chats rápidos não têm configurações.'))
  }
  const run = queue.then(async () => {
    const settings = clean(change(await get(projectId)))
    const file = fileOf(projectId)
    await mkdir(join(file, '..'), { recursive: true })
    // Escreve num temporário e renomeia, para nunca deixar o arquivo pela metade.
    const temp = `${file}.tmp`
    await writeFile(temp, JSON.stringify(settings, null, 2), 'utf8')
    await rename(temp, file)
    cache.set(projectId, settings)
    return settings
  })
  queue = run.catch(() => undefined)
  return run
}

/** Apaga as configurações do projeto (ao remover o projeto do app). */
export async function remove(projectId: string): Promise<void> {
  await queue
  cache.delete(projectId)
  await rm(fileOf(projectId), { force: true })
}

/** Modelo e esforço de uma conversa nova do agente neste projeto. */
export async function newConversationSettings(
  projectId: string,
  agent: AgentId
): Promise<Partial<AgentSettings> | undefined> {
  if (!agentInfo(agent)) return undefined
  return (await get(projectId)).defaults[agent]
}

/** O projeto deixa o agente usar esta ferramenta? (Ausente = sim.) */
export async function allows(projectId: string, key: ProjectToolKey): Promise<boolean> {
  return (await get(projectId)).tools[key] !== false
}
