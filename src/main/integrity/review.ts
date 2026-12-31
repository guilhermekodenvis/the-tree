// O que o dono confere (S21): junta os poderes desligados com o texto do antes e do agora, e grava
// o sim dele. A primeira abertura da 0.1.8 também mora aqui: lê tudo, assina o que já existia e
// deixa esperando quem é CEO, quem tem bypass e as skills de fora do projeto (DV2, achado M1).
import { readFile, stat } from 'node:fs/promises'
import { formatDateTime, STEP_LABELS, walk, type Step } from '../../shared/automation'
import type { AcceptResult, OffPower } from '../../shared/integrity'
import { beforeAfter } from '../../shared/lines'
import { QUICK_PROJECT_ID, type ProjectSettings } from '../../shared/types'
import * as engines from '../agents/engines'
import * as history from '../agents/history'
import type { AgentManager } from '../agents/manager'
import { visible } from '../agents/text'
import type { AutomationEngine } from '../automations/engine'
import * as automations from '../automations/store'
import * as boards from '../boards/store'
import * as connectors from '../connectors/store'
import * as mcp from '../mcp/store'
import * as settings from '../projects/settings'
import * as projects from '../projects/store'
import * as skills from '../skills/store'
import * as tools from '../tools/state'
import * as web from '../tools/web'
import * as webhooks from '../webhook/store'
import {
  adopted,
  decided,
  isFirst,
  isLost,
  keepOff,
  offList,
  offOf,
  print,
  quietOf,
  sealing,
  undecided,
  type Off,
  type Power
} from './seal'

interface Services {
  agents: AgentManager
  engine: AutomationEngine
}

let services: Services | null = null

/** O item como está agora no app. */
async function now(key: string): Promise<Power | undefined> {
  const [kind, id, more] = key.split(':')
  switch (kind) {
    case 'ceo':
    case 'bypass':
    case 'instructions':
    case 'skills':
      return history.powerOf(id, more, key)
    case 'rule':
      return boards.powerOf(id, more)
    case 'tools':
      return settings.powerOf(id)
    case 'automation':
    case 'run':
      return automations.powerOf(key)
    case 'sites':
      return id === 'web' ? web.sitesPower() : automations.powerOf(key)
    case 'skill':
      return skills.powerOf(id)
    case 'mcp':
      return mcp.powerOf(id)
    case 'connector':
      return id === 'tools' ? tools.powerOf() : connectors.powerOf(id)
    case 'engine':
      return engines.powerOf()
    case 'webhook':
      return webhooks.powerOf(id)
    default:
      return undefined
  }
}

/** Grava o item com a assinatura de agora, e o que mais o sim do dono muda. */
async function save(key: string, value: unknown): Promise<void> {
  const [kind, id, more] = key.split(':')
  const { agents, engine } = services!
  switch (kind) {
    case 'ceo':
      // Pelo caminho da tela: só um agente por projeto pode ser o CEO.
      await agents.setCeo(id, more, value === true)
      return history.saveNow(id)
    case 'bypass':
    case 'instructions':
    case 'skills':
      await history.saveNow(id)
      return agents.powerChecked(id, more)
    case 'rule':
      return boards.reseal(id)
    case 'tools':
      return settings.reseal(id)
    case 'automation':
      return automations.saveAutomations([...(await automations.loadAutomations())])
    case 'sites':
      return id === 'web'
        ? web.resealSites()
        : automations.saveAutomations([...(await automations.loadAutomations())])
    case 'run': {
      const run = (await automations.loadRuns(id)).get(more)
      if (run) await automations.saveRun(run)
      return engine.checked(id)
    }
    case 'skill':
      return skills.reseal(id)
    case 'mcp':
      return mcp.reseal()
    case 'connector':
      return id === 'tools' ? tools.reseal() : connectors.reseal()
    case 'engine':
      return engines.reseal()
    case 'webhook':
      return webhooks.save()
  }
}

/**
 * Primeira abertura: lê e assina tudo o que já existia. O que falhar fica sem assinatura e, da
 * próxima vez, aparece como mudado por fora: na dúvida, desligado. Nas outras aberturas, só lê, para
 * a faixa já dizer o que mudou.
 */
export async function startReview(given: Services): Promise<void> {
  services = given
  if (!sealing()) return
  // O registro sumiu: tudo é assinado de novo, para nenhuma assinatura de antes valer depois.
  const first = isFirst() || isLost()
  const opening = isFirst()
  const step = async (what: string, work: () => Promise<unknown>): Promise<void> => {
    await work().catch((err) => console.error(`Falha ao conferir ${what}:`, err))
  }
  const ids = [...(await projects.list()).projects.map((p) => p.id), QUICK_PROJECT_ID]
  await step('o programa do Claude', async () => (first ? engines.reseal() : engines.powerOf()))
  await step('os conectores', async () => {
    await (first ? connectors.reseal() : connectors.list())
    if (opening) await connectors.bindSecrets()
  })
  await step('as ferramentas', async () => {
    await (first ? tools.reseal() : tools.powerOf())
    if (opening) await tools.bindSecrets()
  })
  await step('os MCPs', async () => {
    await (first ? mcp.reseal() : mcp.list())
    if (opening) await mcp.bindSecrets()
  })
  await step('os sites', () => (first ? web.resealSites() : web.sitesPower()))
  await step('as skills', () => (first ? skills.reseal() : skills.listGlobal()))
  await step('as automações', async () => {
    const list = await automations.loadAutomations()
    if (first && list.length > 0) await automations.saveAutomations([...list])
    for (const a of list) {
      for (const run of (await automations.loadRuns(a.id)).values()) {
        if (first && (run.status === 'waiting' || run.status === 'queued')) await automations.saveRun(run)
      }
    }
  })
  await step('as chamadas de fora', async () => {
    const { hooks, tunnel } = await webhooks.load()
    if (first && (hooks.length > 0 || tunnel.address)) await webhooks.save()
  })
  for (const id of ids) {
    await step(`as conversas de ${id}`, async () => {
      const { conversations } = await history.load(id)
      if (first && conversations.length > 0) await history.saveNow(id)
    })
    if (id === QUICK_PROJECT_ID) continue
    await step(`as ferramentas de ${id}`, async () => {
      const { value } = await settings.powerOf(id)
      if (first && value !== null) await settings.reseal(id)
    })
    await step(`o quadro de ${id}`, async () => {
      const board = await boards.get(id)
      if (first && board.columns.some((c) => c.rules)) await boards.reseal(id)
    })
  }
  if (first) adopted()
}

// ---- O que a tela mostra --------------------------------------------------------------------

/** Endereço do túnel, ou as chamadas de uma automação: a chave nem aqui aparece. */
function webhookText(value: unknown): string {
  if (!value) return 'Desligadas'
  const v = value as { address?: string; file?: string; createdAt?: number; paused?: boolean; hash?: string }
  if (v.address) return visible(`Endereço: ${v.address}\nArquivo do túnel: ${v.file}`)
  return [
    v.paused ? 'Ligadas, em pausa' : 'Ligadas',
    `Chave criada em ${formatDateTime(Number(v.createdAt))} (marca ${visible(String(v.hash)).slice(0, 8)})`
  ].join('\n')
}

const SECRET_FREE = (value: unknown): string => JSON.stringify(value, null, 2) ?? ''

const LABELS: Record<string, string> = {
  name: 'Nome',
  title: 'Nome',
  enabled: 'Ligada',
  trigger: 'Quando roda',
  whenMissed: 'Horário perdido',
  steps: 'Passos',
  vars: 'Variáveis',
  guidance: 'Orientação',
  approval: 'Aprovação',
  resume: 'Onde parou',
  sites: 'Sites',
  onEnter: 'Automação ao entrar',
  agent: 'Entregar ao agente',
  onSuccess: 'Coluna se terminar bem',
  onFailure: 'Coluna se falhar',
  command: 'Programa',
  args: 'Opções do programa',
  url: 'Endereço',
  env: 'Variáveis',
  headers: 'Cabeçalhos',
  host: 'Servidor',
  port: 'Porta',
  security: 'Segurança',
  user: 'Usuário',
  fromName: 'Nome de quem envia',
  path: 'Arquivo',
  maps: 'Google Maps',
  web: 'Navegador',
  webPublic: 'Navegador sem as suas contas',
  webAccounts: 'Navegador com as suas contas'
}

function stepText(steps: Step[]): string {
  const out: string[] = []
  walk(steps, (step) => {
    const { id: _id, name, kind, ...rest } = step as Step & Record<string, unknown>
    out.push(`${STEP_LABELS[kind as Step['kind']]}: ${String(name ?? '')}`)
    for (const [field, value] of Object.entries(rest)) {
      // Os passos de dentro saem por conta própria, logo abaixo.
      if (Array.isArray(value) && value.some((v) => v && typeof v === 'object' && 'kind' in v)) continue
      if (value === undefined || value === null || value === '') continue
      out.push(`  ${field}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    }
  })
  return out.join('\n')
}

/** A regra de coluna com os nomes no lugar dos ids; o que não existe mais aparece como está. */
async function ruleNames(rule: Record<string, unknown>, projectId: string): Promise<Record<string, unknown>> {
  const { conversations } = await history.load(projectId)
  const { columns } = await boards.get(projectId)
  const known = [...conversations, ...columns, ...(await automations.loadAutomations())]
  return Object.fromEntries(
    Object.entries(rule).map(([field, id]) => [field, known.find((k) => k.id === id)?.name ?? id])
  )
}

/** Só o que foi mudado no projeto: ferramenta que não aparece aqui está liberada, como nasce. */
async function toolText(value: Pick<ProjectSettings, 'tools' | 'localPorts'> | null | undefined): Promise<string> {
  if (!value) return 'Todas as ferramentas liberadas e nenhuma porta deste computador.'
  const mcps = await mcp.list().catch(() => [])
  const lines = Object.entries(value.tools).map(([key, on]) => {
    const name = settings.TOOL_NAMES[key] ?? `MCP ${mcps.find((m) => key === `mcp:${m.id}`)?.title ?? key}`
    return `${name}: ${on ? 'liberado' : 'bloqueado'}`
  })
  lines.push(`Portas deste computador: ${value.localPorts.join(', ') || 'nenhuma'}`)
  return visible(lines.join('\n'))
}

/** Um valor por extenso, para o dono ler inteiro. */
async function text(kind: Off['kind'], value: unknown, projectId: string | null): Promise<string> {
  if (kind === 'webhook') return webhookText(value)
  if (kind === 'tools') return toolText(value as Parameters<typeof toolText>[0])
  if (value === null || value === undefined) return kind === 'ceo' || kind === 'bypass' ? 'Não' : 'Nada'
  if (value === true) return 'Sim'
  if (typeof value === 'string') return visible(value)
  if (kind === 'skills' && Array.isArray(value)) {
    const known = projectId ? await skills.available(projectId).catch(() => []) : []
    return value.map((id) => known.find((s) => s.id === id)?.name ?? `Skill ${String(id)}`).join('\n')
  }
  if (Array.isArray(value)) return visible(value.map(String).join('\n'))
  const lines: string[] = []
  const shape = value as Record<string, unknown>
  const fields = kind === 'rule' && projectId ? await ruleNames(shape, projectId).catch(() => shape) : shape
  for (const [field, raw] of Object.entries(fields)) {
    if (raw === undefined || raw === null || ['id', 'kind', 'projectId', 'createdAt', 'seal'].includes(field)) continue
    if (field === 'steps') {
      lines.push('Passos:', stepText(raw as Step[]))
      continue
    }
    const shown =
      typeof raw === 'boolean' ? (raw ? 'sim' : 'não') : typeof raw === 'object' ? SECRET_FREE(raw) : String(raw)
    lines.push(`${LABELS[field] ?? field}: ${shown}`)
  }
  return visible(lines.join('\n'))
}

function told(off: Off, value: unknown): { what: string; effect: string } {
  const { kind, name } = off
  // Fixas não somem: vale a última versão assinada, ou o agente não recebe mensagens.
  const kept = off.before !== undefined
  switch (kind) {
    case 'ceo':
      return {
        what: value === true ? `${name} virou CEO.` : `${name} deixou de ser CEO.`,
        effect: 'O projeto fica sem CEO'
      }
    case 'bypass':
      return {
        what: `O bypass de ${name} foi ${value === true ? 'ligado' : 'desligado'}.`,
        effect: `${name} pede autorização`
      }
    case 'instructions':
      return { what: `As instruções de ${name} mudaram.`, effect: kept ? 'Valem as instruções de antes' : `${name} não recebe mensagens até você conferir` }
    case 'skills':
      return { what: `A lista de skills fixas de ${name} mudou.`, effect: kept ? 'Valem as skills de antes' : `${name} não recebe mensagens até você conferir` }
    case 'skill':
      return { what: `A skill "${name}" mudou de lugar.`, effect: 'Os agentes não usam' }
    case 'automation':
      return { what: `A automação "${name}" mudou.`, effect: 'Ela não roda' }
    case 'sites':
      return {
        what: `Os sites liberados em "${name}" mudaram.`,
        effect: 'Navega sem as suas contas'
      }
    case 'run':
      return {
        what: `Os passos de uma execução de "${name}" que espera você mudaram.`,
        effect: 'Não dá para aprovar'
      }
    case 'rule':
      return { what: `A regra da coluna "${name}" mudou.`, effect: 'A regra não dispara' }
    case 'tools':
      return {
        what: 'As ferramentas liberadas neste projeto mudaram.',
        effect: 'Sem as suas contas, sem conversa entre agentes, sem criar com bypass e sem portas'
      }
    case 'mcp':
      return { what: `O MCP "${name}" mudou.`, effect: 'Os agentes não usam' }
    case 'connector':
      return { what: `O conector ${name} mudou.`, effect: 'Os agentes não usam' }
    case 'webhook':
      return {
        what: off.projectId
          ? `As chamadas de fora de "${name}" mudaram.`
          : 'O endereço das chamadas de fora mudou.',
        effect: 'Nada de fora chega'
      }
    case 'engine':
      return {
        what: `O programa do ${name} neste computador mudou de lugar.`,
        effect: `Os agentes do ${name} não respondem`
      }
  }
}

export async function listOff(): Promise<OffPower[]> {
  const all = new Map((await projects.list()).projects.map((p) => [p.id, p]))
  const out: OffPower[] = []
  for (const off of offList()) {
    const found = await now(off.key).catch(() => null)
    if (found === undefined) continue
    const broken = found === null
    const power = found ?? off
    const project = off.projectId ? all.get(off.projectId) : undefined
    const [before, after] = [
      off.before === undefined ? null : await text(off.kind, off.before, off.projectId),
      await text(off.kind, power.value, off.projectId)
    ]
    const what = print(power.value)
    const at = off.kind === 'skill' ? await skills.fileFor(off.key.split(':')[1]) : null
    out.push({
      key: off.key,
      kind: off.kind,
      first: off.first,
      ...(off.lost && { lost: true }),
      projectId: off.projectId,
      project: off.projectId === QUICK_PROJECT_ID ? 'Chats rápidos' : (project?.name ?? ''),
      folderMissing: project
        ? !(await stat(project.path).catch(() => null))?.isDirectory()
        : false,
      name: power.name,
      ...told({ ...off, name: power.name }, power.value),
      before,
      now: after,
      lines: before === null ? [] : beforeAfter(before, after),
      print: what,
      quiet: quietOf(off.key) === what,
      ...(broken && { broken }),
      ...(at && { file: at.file, fileMissing: at.missing, byAgent: at.byAgent })
    })
  }
  return out
}

/** O dono aceitou o que está vendo (`shown`). Se o item mudou depois, nada é aceito. */
export async function accept(key: string, shown: string): Promise<AcceptResult> {
  const off = offOf(key)
  const power = await now(key)
  // Já resolvido, ou o item saiu do app: não há o que aceitar.
  if (!off || !power) return { ok: true }
  if (print(power.value) !== shown) return { ok: false, why: 'changed' }
  const was = decided(key)
  try {
    await save(key, power.value)
    return { ok: true }
  } catch (err) {
    console.error('Falha ao gravar o sim do dono:', err)
    if (was) undecided(was)
    return { ok: false, why: 'failed' }
  }
}

export function refuse(key: string, shown: string): void {
  if (typeof shown === 'string') keepOff(key, shown)
}

/** O texto de uma skill desligada, para o dono ler antes de decidir. */
export async function skillText(key: string): Promise<string> {
  const off = offOf(key)
  if (off?.kind !== 'skill') throw new Error('Esta skill não está mais esperando você.')
  const { file, missing } = await skills.fileFor(key.split(':')[1])
  if (missing) throw new Error('O arquivo não existe mais.')
  return visible((await readFile(file, 'utf8')).slice(0, 200_000))
}
