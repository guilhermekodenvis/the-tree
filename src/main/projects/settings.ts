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
import { powerKey } from '../../shared/integrity'
import { closeAll, decided, forget, isOff, offOf, openAll, type Power } from '../integrity/seal'

/** O nome de cada ferramenta para os agentes e para o dono conferir. */
export const TOOL_NAMES: Record<string, string> = {
  maps: 'Google Maps',
  'web-public': 'Navegador sem as contas',
  web: 'Navegador com as contas do dono',
  board: 'Atividades',
  agents: 'Agentes',
  'agents-talk': 'Conversa entre agentes',
  'agents-bypass': 'Criar agente com bypass',
  automations: 'Automações',
  skills: 'Skills',
  settings: 'Configurações'
}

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

type Allowed = Pick<ProjectSettings, 'tools' | 'localPorts'>

/** O que é assinado (S21): ferramentas e portas. Sem nada mudado, não há o que assinar. */
function allowedOf({ tools, localPorts }: Allowed): Allowed | null {
  const keys = (Object.keys(tools) as ProjectToolKey[]).sort()
  if (keys.length === 0 && localPorts.length === 0) return null
  return { tools: Object.fromEntries(keys.map((k) => [k, tools[k]])), localPorts }
}

const powersOf = (projectId: string) => (settings: ProjectSettings): Power[] => [
  { key: powerKey.tools(projectId), kind: 'tools', value: allowedOf(settings), projectId, name: 'Ferramentas' }
]

/** As ferramentas como estão agora no arquivo, para o dono conferir. */
export async function powerOf(projectId: string): Promise<Power> {
  return powersOf(projectId)(await stored(projectId))[0]
}

/** Mudou por fora do app: até o dono conferir, o que dá mais poder fica bloqueado. */
export const held = (projectId: string): boolean => isOff(powerKey.tools(projectId))

/**
 * O que vale agora. Com a mudança por conferir: sem as contas do dono, sem conversa entre agentes,
 * sem criar agente com bypass e sem portas; e continua bloqueado o que já estava, antes ou agora.
 */
function effective(projectId: string, settings: ProjectSettings): ProjectSettings {
  const off = offOf(powerKey.tools(projectId))
  if (!off) return settings
  const before = (off.before as Allowed | null | undefined)?.tools ?? {}
  const blocked = Object.entries(before).filter(([, on]) => !on)
  return {
    ...settings,
    tools: {
      ...settings.tools,
      ...Object.fromEntries(blocked),
      web: false,
      'agents-talk': false,
      'agents-bypass': false
    },
    localPorts: []
  }
}

export async function get(projectId: string): Promise<ProjectSettings> {
  return effective(projectId, await stored(projectId))
}

/** O que está no arquivo, valendo ou não. */
async function stored(projectId: string): Promise<ProjectSettings> {
  if (projectId === QUICK_PROJECT_ID) return EMPTY
  const cached = cache.get(projectId)
  if (cached) return cached
  let raw: object = {}
  try {
    raw = Object(JSON.parse(await readFile(fileOf(projectId), 'utf8')))
  } catch (err) {
    // Sem arquivo = nada mudado ainda. Qualquer outro erro sobe, para não gravar por
    // cima de configurações que não conseguimos ler.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  // Outra leitura pode ter terminado antes: conferir de novo desfaria um sim que o dono já deu.
  const done = cache.get(projectId)
  if (done) return done
  const settings = clean(raw)
  openAll([raw], () => powersOf(projectId)(settings))
  cache.set(projectId, settings)
  return settings
}

// Uma gravação por vez: duas ao mesmo tempo poderiam deixar a mais velha por último.
let queue: Promise<unknown> = Promise.resolve()

/**
 * O dono salvou na tela. Se ele mexeu nas ferramentas ou nas portas enquanto elas esperavam a
 * conferência, vale o que ele vê: é a decisão dele.
 */
export async function save(projectId: string, input: unknown): Promise<ProjectSettings> {
  await update(projectId, (now) => {
    if (!held(projectId)) return input
    const next = clean(input)
    const same = (s: ProjectSettings): string => JSON.stringify(allowedOf(s))
    if (same(next) === same(effective(projectId, now))) {
      return { ...now, defaults: next.defaults }
    }
    decided(powerKey.tools(projectId))
    return next
  })
  return get(projectId)
}

/** Grava como está, com a assinatura de agora. */
export async function reseal(projectId: string): Promise<void> {
  await update(projectId, (now) => now)
}

/**
 * Muda a partir do que está valendo na hora de gravar. Quem lê antes e grava depois
 * (uma ferramenta de agente) passaria por cima do que o dono bloqueou nesse meio tempo.
 * Recebe o que está no arquivo (não o que `get` mostra). Se `change` falhar, nada é gravado.
 */
export function update(
  projectId: string,
  change: (current: ProjectSettings) => unknown
): Promise<ProjectSettings> {
  if (projectId === QUICK_PROJECT_ID) {
    return Promise.reject(new Error('Os chats rápidos não têm configurações.'))
  }
  const run = queue.then(async () => {
    const settings = clean(change(await stored(projectId)))
    const file = fileOf(projectId)
    await mkdir(join(file, '..'), { recursive: true })
    // Escreve num temporário e renomeia, para nunca deixar o arquivo pela metade.
    const temp = `${file}.tmp`
    const { items, done } = closeAll([settings], powersOf(projectId))
    await writeFile(temp, JSON.stringify(items[0], null, 2), 'utf8')
    await rename(temp, file)
    done()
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
  forget(projectId)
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
