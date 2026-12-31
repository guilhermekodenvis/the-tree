// Ferramentas para os agentes cuidarem do próprio projeto, como o dono faz nas abas:
// Agentes (conversas), Automações, Skills e Configurações. (Atividades fica em
// board.ts; os arquivos o agente já mexe com as ferramentas dele.)
//
// Regras:
// - Só o projeto da conversa que chama (nunca outro projeto); chats rápidos não têm.
// - Cada grupo é liberado ou bloqueado na aba Configurações, como as outras ferramentas.
// - Mudar a própria conversa é direto; mudar outra pede o dono (menos o CEO); apagar outra
//   pede sempre. O bypass não aprova esses cartões. Toda mudança deixa uma nota na conversa
//   mudada. Agentes de automação não mudam nem apagam ninguém.
// - Criar um agente é direto, menos com bypass ou com o primeiro prompt: aí só o CEO cria
//   sem pedir (o prompt é uma mensagem entre agentes e conta no limite delas).
// - O agente não liga o bypass de uma conversa que já existe (aprovar tudo sozinho é decisão
//   do dono), não marca nem desmarca o CEO do projeto e não apaga a própria conversa.
// - Automação não é atalho para o bypass: o agente de uma automação roda sempre com bypass, o
//   código decide o que ela faz e o e-mail sai da conta do dono. Criar, mudar ou rodar uma
//   que tenha passo de agente, código ou e-mail pede o dono (menos o CEO). Apagar pede sempre.
// - O que o dono lê num cartão é o que a IA recebe: caracteres que não se veem saem na entrada.
// - O agente bloqueia ferramentas, nunca libera; na chave "Configurações" ele não mexe.
// - Skill nova escrita por agente que não é o CEO só entra depois de o dono ler o texto (S24).
// - Skills removidas saem do app, nunca do disco; uma skill global não sai do app pelo
//   agente, só do projeto.
// - Toda mudança avisa a tela (onChanged), que se atualiza sozinha.
import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { AGENTS, agentInfo, isKnownAgent, resolveSettings } from '../../shared/agents'
import {
  SITE_LEVELS,
  codeOf,
  describeTrigger,
  formatDateTime,
  RUN_STATUS_LABELS,
  RUN_TRIGGER_LABELS,
  STEP_LABELS,
  stepProblems,
  walk,
  type Automation,
  type Step,
  type StepKind,
  type Trigger,
  type VarType
} from '../../shared/automation'
import {
  SKILL_MAX,
  type AgentId,
  type AgentSettings,
  type ChatItem,
  type Conversation,
  type ConversationPreset,
  type LongText,
  type NoteChange,
  type ProjectChange,
  type ProjectToolKey,
  type Skill,
  type SkillDraft
} from '../../shared/types'
import type { AgentManager, OwnerAnswer } from '../agents/manager'
import { agentNameOf } from '../agents/names'
import { clean, oneLine, quoted, visible } from '../agents/text'
import { askTurns, countTurn, turnsOver, TURNS } from '../agents/exchange'
import type { AutomationEngine } from '../automations/engine'
import { cleanText } from '../automations/guidance'
import * as boards from '../boards/store'
import * as projects from '../projects/store'
import * as projectSettings from '../projects/settings'
import * as skills from '../skills/store'
import * as mcpStore from '../mcp/store'
import { isConnected, modes } from './state'
import type { Caller, Content, ToolDef } from './server'

/** Parte do projeto que mudou, para a tela recarregar só ela. */
export type ProjectArea = ProjectChange['area']

/** O que as ferramentas precisam do resto do app (ligado em ipc.ts). */
export interface ProjectActions {
  agents: AgentManager
  engine: AutomationEngine
  changed(projectId: string, area: ProjectArea): void
}

let actions: ProjectActions | null = null

export function setProjectActions(next: ProjectActions): void {
  actions = next
}

export function need(): ProjectActions {
  if (!actions) throw new Error('O projeto não está disponível agora.')
  return actions
}

const json = (value: unknown): Content[] => [{ type: 'text', text: JSON.stringify(value, null, 1) }]
const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined
const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max)}…` : text

// ---------------------------------------------------------------------------
// Agentes (conversas do projeto)

/** "claude" ou "chatgpt" (o nome que o dono vê); "codex" também vale. */
function agentIdOf(value: unknown): AgentId {
  const text = (str(value) ?? '').toLowerCase()
  const id = text === 'chatgpt' || text === 'gpt' || text === 'openai' ? 'codex' : text
  if (!isKnownAgent(id)) throw new Error('Informe "agent": "claude" ou "chatgpt".')
  return id
}

/** Modelo ou esforço pelo id ("claude-opus-5-5") ou pelo nome da tela ("Opus 5.5"). */
function choiceOf(
  agent: AgentId,
  field: 'models' | 'efforts',
  value: unknown
): string | undefined {
  const text = str(value)
  if (!text) return undefined
  const list = agentInfo(agent)?.[field] ?? []
  const found = list.find(
    (c) => c.id === text || c.label.toLowerCase() === text.toLowerCase()
  )
  if (!found) {
    const kind = field === 'models' ? 'Modelo' : 'Esforço'
    throw new Error(
      `${kind} desconhecido para o ${agentInfo(agent)?.name}: "${text}". Opções: ${list.map((c) => c.label).join(', ')}.`
    )
  }
  return found.id
}

function labelOf(agent: AgentId, field: 'models' | 'efforts', id: string | null): string | null {
  return agentInfo(agent)?.[field].find((c) => c.id === id)?.label ?? id
}

/** Skills por id ou nome, entre as que o projeto pode usar. */
async function skillIdsOf(projectId: string, value: unknown): Promise<string[] | undefined> {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error('"skills" deve ser uma lista de ids ou nomes.')
  const { own, imported } = await skills.listProject(projectId)
  const all = [...own, ...imported, ...(await skills.listGlobal())]
  return value.map((item) => {
    const text = String(item ?? '').trim()
    const named = (s: Skill): boolean => s.name.toLowerCase() === text.toLowerCase()
    const skill =
      all.find((s) => s.id === text) ?? all.find((s) => !s.missing && named(s)) ?? all.find(named)
    if (!skill) {
      throw new Error(
        `Skill não encontrada neste projeto: "${text}". Veja as disponíveis em skills_list.`
      )
    }
    if (skill.missing) throw new Error(unreadable(skill))
    return skill.id
  })
}

const unreadable = (skill: Skill): string =>
  `Não deu para ler o arquivo da skill "${skill.name}": ${skill.path}`

/** Agente pelo id ou pelo nome. Com nomes iguais só o id serve: adivinhar mexeria no errado. */
export function conversationOf(list: Conversation[], value: unknown): Conversation {
  const text = str(value) ?? ''
  const byId = list.find((c) => c.id === text)
  const named = list.filter((c) => c.name.trim().toLowerCase() === text.toLowerCase())
  if (!byId && named.length > 1) {
    throw new Error(
      `Há ${named.length} agentes com o nome "${text}". Use o id: ${named.map((c) => `"${c.name}" (${agentInfo(c.agent)?.name}), id ${c.id}`).join('; ')}.`
    )
  }
  const found = byId ?? named[0]
  if (!found) {
    throw new Error(
      `Agente não encontrado: "${text}". Agentes do projeto: ${list.map((c) => c.name).join(', ') || 'nenhum'}.`
    )
  }
  return found
}

async function viewAgents(projectId: string, caller: Caller) {
  const { agents } = need()
  const names = new Map((await skills.available(projectId)).map((s) => [s.id, s.name]))
  const self = agents.conversationOfSession(caller.owner)
  return (await agents.list(projectId)).map((c) => ({
    id: c.id,
    nome: c.name,
    agente: agentInfo(c.agent)?.name ?? c.agent,
    modelo: labelOf(c.agent, 'models', c.settings.model),
    esforco: labelOf(c.agent, 'efforts', c.settings.effort),
    bypass: c.bypass,
    skills_fixas: c.preset.skills.map((id) => names.get(id) ?? id),
    instrucoes_fixas: c.preset.instructions,
    resumo_automatico: c.preset.autoSummary,
    ...(c.id === self ? { esta_conversa: true } : {})
  }))
}

/** O que a ferramenta pediu, já conferido (nada é mudado se algo não valer). */
interface WantedChanges {
  name?: string
  settings: Partial<AgentSettings>
  preset: Partial<ConversationPreset>
}

async function wantedOf(
  projectId: string,
  agent: AgentId,
  args: Record<string, unknown>
): Promise<WantedChanges> {
  const name = agentNameOf(args.name)
  const model = choiceOf(agent, 'models', args.model)
  const effort = choiceOf(agent, 'efforts', args.effort)
  const skillIds = await skillIdsOf(projectId, args.skills)
  return {
    ...(name ? { name } : {}),
    settings: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) },
    preset: {
      ...(skillIds ? { skills: [...new Set(skillIds)].slice(0, 20) } : {}),
      ...(typeof args.instructions === 'string'
        ? { instructions: clean(args.instructions).slice(0, 10_000) }
        : {}),
      ...(typeof args.auto_summary === 'boolean' ? { autoSummary: args.auto_summary } : {})
    }
  }
}

/** Uma mudança de verdade (o valor novo é outro), com os textos da nota. */
interface AgentChange extends NoteChange {
  /** "as instruções fixas", para "{agente} mudou ...". */
  what: string
  /** "as próprias instruções fixas", quando o agente muda a si mesmo. */
  own: string
  /** Frase inteira quando é a única mudança; sem ela, a frase leva a data. */
  alone?: string
}

/** O que muda de fato na conversa, comparado com o que ela tem agora. */
async function changesOf(
  projectId: string,
  now: Conversation,
  wanted: WantedChanges
): Promise<{ changes: AgentChange[]; next: Parameters<AgentManager['change']>[2] }> {
  const changes: AgentChange[] = []
  const next: Parameters<AgentManager['change']>[2] = {}
  if (wanted.name && wanted.name !== now.name) {
    next.name = wanted.name
    changes.push({
      label: 'Nome',
      before: now.name,
      after: wanted.name,
      what: 'o nome',
      own: 'o próprio nome',
      alone: `mudou o nome de "${now.name}" para "${wanted.name}".`
    })
  }
  const settings = resolveSettings(now.agent, { ...now.settings, ...wanted.settings })
  if (settings.model !== now.settings.model || settings.effort !== now.settings.effort) {
    next.settings = settings
    const text = (s: AgentSettings): string =>
      `${labelOf(now.agent, 'models', s.model)}, esforço ${labelOf(now.agent, 'efforts', s.effort)}`
    const model = settings.model !== now.settings.model
    changes.push({
      label: 'Modelo',
      before: text(now.settings),
      after: text(settings),
      what: model ? 'o modelo' : 'o esforço',
      own: model ? 'o próprio modelo' : 'o próprio esforço',
      alone: `mudou o modelo para ${text(settings)}.`
    })
  }
  const preset = { ...now.preset, ...wanted.preset }
  if (preset.instructions !== now.preset.instructions) {
    changes.push({
      label: 'Instruções fixas',
      before: now.preset.instructions,
      after: preset.instructions,
      what: 'as instruções fixas',
      own: 'as próprias instruções fixas'
    })
  }
  if (preset.skills.join('\n') !== now.preset.skills.join('\n')) {
    const names = new Map((await skills.available(projectId)).map((s) => [s.id, s.name]))
    const text = (ids: string[]): string => ids.map((id) => names.get(id) ?? id).join('\n')
    changes.push({
      label: 'Skills fixas',
      before: text(now.preset.skills),
      after: text(preset.skills),
      what: 'as skills fixas',
      own: 'as próprias skills fixas'
    })
  }
  if (preset.autoSummary !== now.preset.autoSummary) {
    const text = (on: boolean): string => (on ? 'Ligado' : 'Desligado')
    changes.push({
      label: 'Resumo automático',
      before: text(now.preset.autoSummary),
      after: text(preset.autoSummary),
      what: 'o resumo automático',
      own: 'o próprio resumo automático',
      alone: `${preset.autoSummary ? 'ligou' : 'desligou'} o resumo automático.`
    })
  }
  if (changes.some((c) => !['Nome', 'Modelo'].includes(c.label))) next.preset = preset
  return { changes, next }
}

/** A nota que fica na conversa mudada. Mudanças feitas juntas viram uma nota só. */
function noteOf(author: string, own: boolean, changes: AgentChange[]): ChatItem {
  const list = new Intl.ListFormat('pt-BR').format(changes.map((c) => (own ? c.own : c.what)))
  const only = changes.length === 1 && !own ? changes[0].alone : undefined
  const text = `${own ? 'Este agente' : author} ${only ?? `mudou ${list} em ${formatDateTime(Date.now())}.`}`
  return {
    kind: 'note',
    id: randomUUID(),
    at: Date.now(),
    text,
    changes: changes.map(({ label, before, after }) => ({ label, before, after }))
  }
}

/** Conversa de quem chama. Passos de automação não são uma conversa: não mexem em agentes. */
function selfOf(list: Conversation[], caller: Caller): Conversation {
  const id = need().agents.conversationOfSession(caller.owner)
  const self = list.find((c) => c.id === id)
  if (!self) throw new Error('Em automações não dá para mudar nem apagar agentes.')
  return self
}

/** Cartão na conversa de quem pediu; só segue se o dono permitir (o bypass não aprova). */
async function askOwner(
  caller: Caller,
  title: string,
  detail: string,
  signal: AbortSignal,
  more: LongText[] = []
): Promise<void> {
  const answer = await need().agents.askOwner(caller.owner, title, detail, signal, undefined, more)
  if (answer === 'denied') {
    throw new Error('O dono negou este pedido. Nada mudou. Não tente de novo sem ele pedir.')
  }
  if (answer === 'cancelled') {
    throw new Error('O pedido foi cancelado antes de o dono responder. Nada mudou.')
  }
}

/** O que muda para o dono quando o alvo do pedido age sozinho. */
export const bypassWarning = (name: string): string =>
  `${name} está com o bypass ligado: vai agir sem pedir autorização.`

/** Marca do dono: um agente que tente mudá-la fica sabendo que não pode, em vez de nada. */
function refuseCeo(args: Record<string, unknown>): void {
  if ('ceo' in args) throw new Error('O CEO do projeto só o dono marca, na tela.')
}

/**
 * O texto das skills do projeto citadas num cartão, com o arquivo de cada uma. O nome sozinho
 * não diz o que ela manda fazer. O app só sabe quem escreveu as que um agente criou por
 * skill_create; o arquivo pode ter mudado depois, por isso o texto aparece sempre.
 */
async function skillTexts(projectId: string, ids: string[]): Promise<string[]> {
  const { own } = await skills.listProject(projectId)
  return Promise.all(
    own
      .filter((skill) => ids.includes(skill.id))
      .map(async (skill) => {
        const [content] = await skills.contents(projectId, [skill.id]).catch(() => [])
        return [
          `Skill "${skill.name}", arquivo ${content?.file ?? skill.path}`,
          ...(skill.byAgent
            ? ['Esta skill foi escrita por um agente. Leia antes de permitir.']
            : []),
          content ? `Texto da skill:\n${content.body || '(vazia)'}` : 'Não deu para ler o arquivo.'
        ].join('\n')
      })
  )
}

/**
 * Regra S25: a skill vira texto da mensagem, então adicionar um arquivo é ler o arquivo. De
 * fora da pasta do projeto só com o sim do dono (também para o CEO), e o bypass não o dá.
 */
async function authorizeOutsideSkills(
  caller: Caller,
  outside: skills.FoundSkill[],
  signal: AbortSignal
): Promise<void> {
  const { agents } = need()
  const id = agents.conversationOfSession(caller.owner)
  const self = (await agents.list(caller.projectId)).find((c) => c.id === id)
  if (!self) {
    throw new Error('Em automações só dá para adicionar skills de dentro da pasta do projeto.')
  }
  const files = outside.map((f) => f.file)
  await askOwner(
    caller,
    `${self.name} quer usar ${files.length === 1 ? 'um arquivo' : `${files.length} arquivos`} de fora do projeto como skill`,
    `Quem usar a skill recebe o texto inteiro do arquivo.\n\n${files.join('\n')}`,
    signal
  )
  // O dono pode ter bloqueado as skills com o cartão aberto.
  if (!(await projectSettings.allows(caller.projectId, 'skills'))) {
    throw new Error('Esta ferramenta está bloqueada neste projeto.')
  }
}

/** O sim do dono vale para o texto que ele leu: se o arquivo mudou com o cartão aberto, o pedido cai. */
async function sameTexts(shown: unknown, read: () => Promise<unknown>): Promise<void> {
  if (JSON.stringify(await read()) === JSON.stringify(shown)) return
  throw new Error(
    'O texto de uma skill mudou depois que o dono abriu o pedido, e o sim dele não vale para o texto novo. Nada mudou. Peça de novo.'
  )
}

/**
 * O mesmo para o cartão de mudar um agente, que pode trazer várias: cada texto inteiro vai
 * recolhido, e o que o dono não pode deixar de ver (quem escreveu, arquivo ilegível) à vista.
 */
async function newSkills(
  projectId: string,
  ids: string[]
): Promise<{ warnings: string[]; more: LongText[] }> {
  const warnings: string[] = []
  const more: LongText[] = []
  for (const skill of (await skills.available(projectId)).filter((s) => ids.includes(s.id))) {
    const [content] = await skills.contents(projectId, [skill.id]).catch(() => [])
    if (skill.byAgent) {
      warnings.push(`A skill "${skill.name}" foi escrita por um agente. Leia antes de permitir.`)
    }
    if (content) {
      const text = `Arquivo: ${content.file}\n\n${content.body || '(vazia)'}`
      more.push({ label: `Texto da skill "${skill.name}"`, text })
    } else warnings.push(unreadable(skill))
  }
  return { warnings, more }
}

/**
 * Cartão de criação com bypass ou com o primeiro prompt, e pergunta do limite (S3); se os
 * dois valem, é um cartão só. O que o app avisa vem antes do que o agente escreveu.
 */
async function askToCreate(
  caller: Caller,
  self: Conversation,
  agent: AgentId,
  wanted: WantedChanges,
  bypass: boolean,
  prompt: string,
  over: boolean,
  texts: string[],
  signal: AbortSignal
): Promise<OwnerAnswer> {
  const defaults = await projectSettings.newConversationSettings(caller.projectId, agent)
  const settings = resolveSettings(agent, { ...defaults, ...wanted.settings })
  const names = new Map((await skills.available(caller.projectId)).map((s) => [s.id, s.name]))
  const fixed = (wanted.preset.skills ?? []).map((id) => names.get(id) ?? id)
  const request = bypass
    ? `${self.name} quer criar um agente com bypass`
    : `${self.name} quer criar um agente e enviar o primeiro prompt`
  const lines = [
    ...(over ? [`${request}. Permitir libera mais ${TURNS} mensagens.`] : []),
    ...(bypass ? ['Com bypass, ele altera arquivos e roda comandos sem perguntar.'] : []),
    ...(wanted.name ? [`Nome: ${wanted.name}`] : []),
    `IA: ${agentInfo(agent)?.name}`,
    `Modelo: ${labelOf(agent, 'models', settings.model)}`,
    `Esforço: ${labelOf(agent, 'efforts', settings.effort)}`,
    ...(fixed.length > 0 ? [`Skills fixas: ${fixed.join(', ')}`] : []),
    ...(wanted.preset.instructions ? [`Instruções fixas: ${wanted.preset.instructions}`] : []),
    ...(prompt ? [`Primeiro prompt: ${prompt}`] : []),
    ...texts.map((s) => `\n${s}`)
  ]
  return need().agents.askOwner(
    caller.owner,
    over ? `Os agentes trocaram ${TURNS} mensagens sem você` : request,
    lines.join('\n'),
    signal,
    over
      ? {
          title: 'Os agentes pararam para perguntar',
          detail: `Trocaram ${TURNS} mensagens sem você.`
        }
      : undefined
  )
}

const AGENT_FIELDS = {
  name: { type: 'string', description: 'Nome do agente na lista (ex.: "Developer").' },
  model: {
    type: 'string',
    description:
      'Modelo, pelo nome da tela (ex.: "Opus 5.6"). As opções atuais de cada IA vêm em agents_list.'
  },
  effort: {
    type: 'string',
    description: 'Esforço, pelo nome da tela (ex.: "Alto"). As opções vêm em agents_list.'
  },
  instructions: {
    type: 'string',
    description: 'Instruções fixas, que valem em toda a conversa ("" apaga).'
  },
  skills: {
    type: 'array',
    items: { type: 'string' },
    description: 'Skills fixas (ids ou nomes, veja skills_list), que valem em toda a conversa. [] tira todas.'
  },
  auto_summary: {
    type: 'boolean',
    description: 'Resumo em tempo real atualizado sozinho depois de cada resposta.'
  }
}

const AGENT_TOOLS: ToolDef[] = [
  {
    connector: 'agents',
    name: 'agents_list',
    description:
      'Lista os agentes (conversas) do projeto, na ordem da aba Agentes: id, nome, Claude ou ChatGPT, modelo, esforço, bypass, skills e instruções fixas. A sua própria conversa vem marcada com esta_conversa.',
    inputSchema: { type: 'object', properties: {} },
    async run(_args, caller) {
      return json({
        agentes: await viewAgents(caller.projectId, caller),
        opcoes: AGENTS.map((a) => ({
          agente: a.name,
          // Só os atuais; os antigos continuam aceitos para quem já usa.
          modelos: a.models.filter((c) => c.recent !== false).map((c) => c.label),
          esforcos: a.efforts.map((c) => c.label)
        }))
      })
    }
  },
  {
    connector: 'agents',
    name: 'agent_create',
    description:
      'Cria um agente (conversa) novo na aba Agentes do projeto, com o Claude ou o ChatGPT. Sem modelo/esforço, usa o padrão do projeto. Com "prompt", ele já começa a trabalhar; sem, a conversa espera o dono escrever. Criar com bypass ou com prompt pode pedir a autorização do dono: a resposta só vem depois que ele decidir.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: ['claude', 'chatgpt'], description: 'Qual IA.' },
        ...AGENT_FIELDS,
        bypass: {
          type: 'boolean',
          description:
            'true = ele altera arquivos e roda comandos sem perguntar ao dono. Padrão: false. Depois de criado, só o dono muda.'
        },
        prompt: {
          type: 'string',
          description:
            'Primeira mensagem para ele, completa: ele não vê a sua conversa e sabe que veio de você, não do dono. A resposta não volta sozinha.'
        }
      },
      required: ['agent'],
      additionalProperties: false
    },
    waits: true,
    async run(args, caller, signal) {
      const { agents, changed } = need()
      const { projectId } = caller
      refuseCeo(args)
      const extra = Object.keys(args).find(
        (key) => !['agent', 'bypass', 'prompt', ...Object.keys(AGENT_FIELDS)].includes(key)
      )
      if (extra) {
        throw new Error(`"${extra}" não existe aqui. O agente é sempre criado neste projeto.`)
      }
      if (args.bypass !== undefined && typeof args.bypass !== 'boolean') {
        throw new Error('Informe "bypass" como true ou false.')
      }
      if (args.prompt !== undefined && typeof args.prompt !== 'string') {
        throw new Error('Informe "prompt" como texto.')
      }
      const bypass = args.bypass === true
      const prompt = typeof args.prompt === 'string' ? clean(args.prompt).trim() : ''
      const agent = agentIdOf(args.agent)
      // Confere modelo, esforço e skills antes de criar, para não sobrar conversa pela metade.
      const wanted = await wantedOf(projectId, agent, args)
      let author =
        (await agents.list(projectId)).find(
          (c) => c.id === agents.conversationOfSession(caller.owner)
        )?.name ?? caller.actor
      let allowed = false
      // Só com bypass ou prompt há o que autorizar. O dono pode demorar: confere tudo de novo
      // a cada volta.
      while (bypass || prompt) {
        if (bypass && !(await projectSettings.allows(projectId, 'agents-bypass'))) {
          throw new Error(
            'Criar agente com bypass está bloqueado neste projeto. Crie sem bypass ou peça ao dono.'
          )
        }
        if (prompt && !(await projectSettings.allows(projectId, 'agents-talk'))) {
          throw new Error(
            'A conversa entre agentes está bloqueada neste projeto. Crie sem "prompt" ou peça ao dono.'
          )
        }
        const id = agents.conversationOfSession(caller.owner)
        const self = (await agents.list(projectId)).find((c) => c.id === id)
        if (!self) {
          throw new Error(
            'Em automações não dá para criar agente com bypass nem com o primeiro prompt.'
          )
        }
        author = self.name
        const over = prompt !== '' && turnsOver(projectId)
        if (!over && (self.ceo || allowed)) {
          // Sem espera entre conferir o limite e contar: duas criações juntas não passam.
          if (prompt) countTurn(projectId)
          break
        }
        const read = (): Promise<string[]> => skillTexts(projectId, bypass ? (wanted.preset.skills ?? []) : [])
        const texts = await read()
        const ask = (): Promise<OwnerAnswer> =>
          askToCreate(caller, self, agent, wanted, bypass, prompt, over, texts, signal)
        const { answer, mine } = over
          ? await askTurns(projectId, signal, ask)
          : { answer: await ask(), mine: true }
        if (answer === 'denied') {
          throw new Error('O dono negou a criação. Não tente de novo sem ele pedir.')
        }
        if (answer === 'cancelled' && (mine || signal.aborted)) {
          throw new Error('O pedido foi cancelado antes de o dono responder. Nada foi criado.')
        }
        // Se o cartão era de outro agente, o dono liberou o limite, não esta criação.
        if (answer === 'allowed' && mine) {
          await sameTexts(texts, read)
          allowed = true
        }
      }
      const self = agents.conversationOfSession(caller.owner)
      // Agente de automação não é uma conversa do projeto: só o nome dele aparece.
      const by = { id: self ?? 'automation', name: author }
      const conversation = await agents.createBy(by, projectId, agent, { ...wanted, bypass })
      changed(projectId, 'agents')
      let sent: string | undefined
      if (prompt && self) {
        sent = await agents
          .receive(projectId, conversation.id, by, prompt)
          .then(
            () =>
              'Primeiro prompt entregue. A resposta não volta sozinha: o dono decide o próximo passo.',
            (err: Error) =>
              `O agente foi criado, mas o primeiro prompt não chegou a ele: ${err.message} Ele ficou na conversa como "Não enviada", e só o dono pode tentar de novo.`
          )
      }
      return json({
        criado: (await viewAgents(projectId, caller)).find((c) => c.id === conversation.id),
        ...(sent ? { primeiro_prompt: sent } : {})
      })
    }
  },
  {
    connector: 'agents',
    name: 'agent_update',
    description:
      'Muda um agente do projeto (pelo id ou nome): nome, modelo, esforço, instruções fixas, skills fixas e resumo automático. Só o que vier muda. Mudar outro agente pode pedir a autorização do dono: a resposta só vem depois que ele decidir. O bypass e o CEO do projeto só o dono muda.',
    inputSchema: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: 'Id ou nome do agente (veja agents_list).' },
        ...AGENT_FIELDS
      },
      required: ['agent_id']
    },
    waits: true,
    async run(args, caller, signal) {
      const { agents, changed } = need()
      const { projectId } = caller
      refuseCeo(args)
      if ('bypass' in args) {
        throw new Error('Em conversas que já existem, o bypass só o dono liga.')
      }
      const extra = Object.keys(args).find((key) => key !== 'agent_id' && !(key in AGENT_FIELDS))
      if (extra) throw new Error(`"${extra}" não existe aqui, ou só o dono muda, na tela.`)
      const list = await agents.list(projectId)
      const self = selfOf(list, caller)
      const target = conversationOf(list, args.agent_id)
      const own = target.id === self.id
      const wanted = await wantedOf(projectId, target.agent, args)
      let { changes, next } = await changesOf(projectId, target, wanted)
      if (changes.length > 0 && !own && !self.ceo) {
        const added = (next.preset?.skills ?? []).filter((id) => !target.preset.skills.includes(id))
        const shown = await newSkills(projectId, added)
        const { warnings, more } = shown
        const detail = [
          ...(target.bypass ? [bypassWarning(target.name)] : []),
          ...warnings,
          ...changes.map(
            (c) => `${c.label}\nAntes: ${c.before || 'Nenhuma'}\nDepois: ${c.after || 'Nenhuma'}`
          )
        ].join('\n\n')
        await askOwner(caller, `${self.name} quer mudar ${target.name}`, detail, signal, more)
        // O dono pode ter bloqueado as ferramentas de agentes com o cartão aberto.
        if (!(await projectSettings.allows(projectId, 'agents'))) {
          throw new Error('Esta ferramenta está bloqueada neste projeto. Nada mudou.')
        }
        await sameTexts(shown, () => newSkills(projectId, added))
        // E pode ter demorado: compara com o que a conversa tem agora.
        const now = (await agents.list(projectId)).find((c) => c.id === target.id)
        if (!now) throw new Error('Esta conversa não existe mais.')
        ;({ changes, next } = await changesOf(projectId, now, wanted))
      }
      if (changes.length > 0) {
        await agents.change(projectId, target.id, next, noteOf(self.name, own, changes), {
          by: { id: self.id, name: self.name },
          what: changes.map((c) => c.what)
        })
        changed(projectId, 'agents')
      }
      return json({
        ...(changes.length === 0 ? { aviso: 'Nada mudou: o agente já estava assim.' } : {}),
        atualizado: (await viewAgents(projectId, caller)).find((c) => c.id === target.id)
      })
    }
  },
  {
    connector: 'agents',
    name: 'agent_delete',
    description:
      'Apaga um agente (conversa) do projeto e o histórico dele. Não dá para desfazer; não apaga a sua própria conversa. Sempre pede a autorização do dono: a resposta só vem depois que ele decidir.',
    inputSchema: {
      type: 'object',
      properties: { agent_id: { type: 'string', description: 'Id ou nome do agente.' } },
      required: ['agent_id']
    },
    waits: true,
    async run(args, caller, signal) {
      const { agents, changed } = need()
      const { projectId } = caller
      const list = await agents.list(projectId)
      const self = selfOf(list, caller)
      const target = conversationOf(list, args.agent_id)
      if (target.id === self.id) {
        throw new Error('Esta é a sua própria conversa: só o dono pode apagá-la.')
      }
      // Sempre pede, até para o CEO: o histórico se perde e não dá para desfazer.
      await askOwner(
        caller,
        `${self.name} quer apagar ${target.name}`,
        'O histórico e o texto não enviado desta conversa serão apagados. Não dá para desfazer.',
        signal
      )
      // O dono pode ter bloqueado as ferramentas de agentes com o cartão aberto.
      if (!(await projectSettings.allows(projectId, 'agents'))) {
        throw new Error('Esta ferramenta está bloqueada neste projeto. Nada mudou.')
      }
      const now = (await agents.list(projectId)).find((c) => c.id === target.id)
      if (!now) throw new Error('Esta conversa não existe mais.')
      await agents.remove(projectId, now.id, { id: self.id, name: self.name })
      await agents.addNote(
        projectId,
        self.id,
        `${now.name} foi apagado em ${formatDateTime(Date.now())}, com a sua autorização.`
      )
      changed(projectId, 'agents')
      return json({ apagado: now.name })
    }
  }
]

// ---------------------------------------------------------------------------
// Automações

const VAR_TYPES: VarType[] = ['text', 'number', 'boolean', 'list', 'object']
const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/

function triggerOf(value: unknown): Trigger {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const time = typeof raw.time === 'string' && TIME.test(raw.time) ? raw.time : null
  const needTime = (): string => {
    if (!time) throw new Error('Informe "time" no formato HH:MM (ex.: "09:00").')
    return time.padStart(5, '0')
  }
  switch (raw.kind) {
    case 'manual':
      return { kind: 'manual' }
    case 'once': {
      if (typeof raw.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date)) {
        throw new Error('Informe "date" no formato AAAA-MM-DD.')
      }
      return { kind: 'once', date: raw.date, time: needTime() }
    }
    case 'daily':
      return { kind: 'daily', time: needTime() }
    case 'weekly': {
      const days = Array.isArray(raw.days)
        ? [...new Set(raw.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))]
        : []
      if (days.length === 0) throw new Error('Informe "days": dias da semana, 0 = domingo ... 6 = sábado.')
      return { kind: 'weekly', days, time: needTime() }
    }
    case 'monthly': {
      const day = Number(raw.day)
      if (!Number.isInteger(day) || day < 1 || day > 31) throw new Error('Informe "day" de 1 a 31.')
      return { kind: 'monthly', day, time: needTime() }
    }
    default:
      throw new Error('"trigger.kind" deve ser manual, once, daily, weekly ou monthly.')
  }
}

/**
 * Passos vindos do agente, completados como a tela faria ao criar cada um (o que não
 * vier fica no padrão). Tipo desconhecido é recusado: um passo estranho quebraria o
 * quadro do fluxo.
 */
function stepsOf(value: unknown): Step[] {
  if (!Array.isArray(value)) throw new Error('"steps" deve ser uma lista de passos.')
  /** Campo de código, como veio: no cartão, o que não se vê aparece escrito. */
  const code = (raw: Record<string, unknown>, key: string, fallback = ''): string =>
    typeof raw[key] === 'string' ? (raw[key] as string) : fallback
  /** Texto que alguém vai ler: sai o que não se vê. */
  const text = (raw: Record<string, unknown>, key: string, fallback = ''): string =>
    clean(code(raw, key, fallback))
  const varType = (v: unknown): VarType => (VAR_TYPES.includes(v as VarType) ? (v as VarType) : 'text')
  const convert = (item: unknown): Step => {
    const raw = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const kind = raw.kind as StepKind
    if (!(kind in STEP_LABELS)) {
      throw new Error(
        `Passo com "kind" desconhecido: "${String(raw.kind)}". Use: ${Object.keys(STEP_LABELS).join(', ')}.`
      )
    }
    const id = typeof raw.id === 'string' && raw.id ? raw.id : randomUUID()
    const name = oneLine(text(raw, 'name')).slice(0, 80) || STEP_LABELS[kind]
    switch (kind) {
      case 'agent': {
        const agent = raw.agent === undefined ? 'claude' : agentIdOf(raw.agent)
        const output = (raw.output && typeof raw.output === 'object' ? raw.output : {}) as Record<
          string,
          unknown
        >
        return {
          id,
          kind,
          name,
          agent,
          model: choiceOf(agent, 'models', raw.model) ?? resolveSettings(agent, undefined).model,
          effort: choiceOf(agent, 'efforts', raw.effort) ?? resolveSettings(agent, undefined).effort,
          skills: Array.isArray(raw.skills) ? raw.skills.filter((s): s is string => typeof s === 'string') : [],
          prompt: text(raw, 'prompt'),
          output: { variable: text(output, 'variable'), type: varType(output.type) }
        }
      }
      case 'set':
        return { id, kind, name, variable: text(raw, 'variable'), type: varType(raw.type), code: code(raw, 'code') }
      case 'if':
        return {
          id,
          kind,
          name,
          condition: code(raw, 'condition'),
          then: raw.then === undefined ? [] : stepsOf(raw.then),
          else: raw.else === undefined ? [] : stepsOf(raw.else)
        }
      case 'loop':
        return {
          id,
          kind,
          name,
          mode: raw.mode === 'times' ? 'times' : 'each',
          list: code(raw, 'list'),
          count: code(raw, 'count', '3'),
          item: text(raw, 'item', 'item'),
          index: text(raw, 'index', 'indice'),
          body: raw.body === undefined ? [] : stepsOf(raw.body)
        }
      case 'email':
        return {
          id,
          kind,
          name,
          connectorId: str(raw.connectorId) ?? null,
          to: text(raw, 'to'),
          subject: text(raw, 'subject'),
          body: text(raw, 'body')
        }
      case 'approval':
        return {
          id,
          kind,
          name,
          message: text(raw, 'message'),
          rejected: raw.rejected === undefined ? [] : stepsOf(raw.rejected)
        }
      case 'result': {
        const type = ['text', 'list', 'link', 'file'].includes(raw.type as string)
          ? (raw.type as 'text' | 'list' | 'link' | 'file')
          : 'text'
        return { id, kind, name, type, value: code(raw, 'value') }
      }
      case 'moveCard':
        return { id, kind, name, columnId: str(raw.columnId) ?? null }
    }
  }
  return value.map(convert)
}

/** O que falta configurar em cada passo (a tela mostra o mesmo aviso). */
function problemsOf(steps: Step[]): { passo: string; problemas: string[] }[] {
  const found: { passo: string; problemas: string[] }[] = []
  walk(steps, (step) => {
    const problems = stepProblems(step)
    if (problems.length) found.push({ passo: step.name, problemas: problems })
  })
  return found
}

async function automationOf(projectId: string, value: unknown): Promise<Automation> {
  const text = str(value) ?? ''
  const all = (await need().engine.list(projectId, false)).map((s) => s.automation)
  const found =
    all.find((a) => a.id === text) ?? all.find((a) => a.name.toLowerCase() === text.toLowerCase())
  if (!found) {
    throw new Error(
      `Automação não encontrada: "${text}". Automações do projeto: ${all.map((a) => a.name).join(', ') || 'nenhuma'}.`
    )
  }
  return found
}

/** Monta a automação nova a partir dos campos que vieram (o resto continua igual). */
function withChanges(current: Automation, args: Record<string, unknown>): Automation {
  if ('webSites' in args || 'sites_com_as_contas_do_dono' in args) {
    throw new Error('Os sites em que a automação usa as contas só o dono marca, na tela.')
  }
  const name = typeof args.name === 'string' ? clip(oneLine(clean(args.name)), 79) : ''
  return {
    ...current,
    ...(name ? { name } : {}),
    ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
    ...(args.trigger !== undefined ? { trigger: triggerOf(args.trigger) } : {}),
    ...(args.when_missed === 'skip' || args.when_missed === 'run'
      ? { whenMissed: args.when_missed }
      : {}),
    ...(args.steps !== undefined ? { steps: stepsOf(args.steps) } : {})
  }
}

/** A automação chama agente, roda código ou envia e-mail (também dentro de "se" e de loops). */
function needsOwner(automation: Automation): boolean {
  let found = false
  walk(automation.steps, (step) => {
    if (step.kind === 'agent' || step.kind === 'email' || codeOf(step).length > 0) found = true
  })
  return found
}

/** Trecho da automação que o dono precisa ler inteiro. */
interface Excerpt {
  label: string
  code: string
}

/** Todo o código da automação, um trecho por campo, inteiro. O dos e-mails vai em emailsIn. */
function codeIn(automation: Automation): Excerpt[] {
  const found: Excerpt[] = []
  walk(automation.steps, (step) => {
    if (step.kind === 'email') return
    for (const { field, code } of codeOf(step)) {
      found.push({ label: `Passo "${visible(oneLine(step.name))}": ${visible(field)}`, code: visible(code) })
    }
  })
  return found
}

/** O pedido de cada passo de agente. */
function promptsIn(automation: Automation): Excerpt[] {
  const found: Excerpt[] = []
  walk(automation.steps, (step) => {
    if (step.kind !== 'agent') return
    const label = `Pedido ao agente, passo "${visible(oneLine(step.name))}"`
    found.push({ label, code: visible(step.prompt) || '(vazio)' })
  })
  return found
}

/** Cada passo de e-mail por extenso: para onde vai e o que diz. */
function emailsIn(automation: Automation): (Excerpt & { to: string })[] {
  const found: (Excerpt & { to: string })[] = []
  walk(automation.steps, (step) => {
    if (step.kind !== 'email') return
    const [to, subject, body] = [step.to, step.subject, step.body].map((field) => visible(field))
    found.push({
      label: `E-mail do passo "${visible(oneLine(step.name))}"`,
      code: `Para: ${to || '(vazio)'}\nAssunto: ${subject || '(vazio)'}\nTexto:\n${body || '(vazio)'}`,
      to: oneLine(to)
    })
  })
  return found
}

/** O que o dono precisa ler antes de deixar a automação de um agente rodar. */
async function describeForOwner(projectId: string, automation: Automation): Promise<string> {
  const names = new Map((await skills.available(projectId)).map((s) => [s.id, s.name]))
  const agents: string[] = []
  const used: string[] = []
  let runsCode = false
  walk(automation.steps, (step) => {
    if (codeOf(step).length > 0) runsCode = true
    if (step.kind !== 'agent') return
    const model = labelOf(step.agent, 'models', step.model)
    const effort = labelOf(step.agent, 'efforts', step.effort)
    const fixed = step.skills.map((id) => names.get(id) ?? id)
    used.push(...step.skills)
    agents.push(
      `Passo de agente "${step.name}" (${agentInfo(step.agent)?.name}, ${model}, esforço ${effort})` +
        `${fixed.length > 0 ? `\nSkills: ${fixed.join(', ')}` : ''}\n${step.prompt || '(sem prompt)'}`
    )
  })
  const code = codeIn(automation)
  const emails = emailsIn(automation)
  const sites = automation.webSites ?? []
  return [
    ...(sites.length > 0
      ? [
          `Usa as suas contas em: ${sites.map((s) => `${s.host} (${SITE_LEVELS[s.level].toLowerCase()})`).join(', ')}. Se o que ela faz mudar, isso fica suspenso até você confirmar na aba Automações.`
        ]
      : []),
    ...(runsCode
      ? ['Esta automação roda código isolado, que decide o que ela faz.']
      : []),
    ...(agents.length > 0
      ? ['Agentes de automação rodam com bypass: alteram arquivos e rodam comandos sem perguntar.']
      : []),
    ...(emails.length > 0 ? ['Esta automação envia e-mail pela sua conta, sem perguntar.'] : []),
    `Quando roda: ${describeTrigger(automation.trigger)}${automation.enabled ? '' : ' (desligada)'}`,
    ...(code.length + agents.length + emails.length === 0
      ? ['Esta mudança tira os passos de agente, os de e-mail e o código.']
      : []),
    ...emails.map(({ label, code }) => `${label}\n${code}`),
    ...code.map(({ label, code }) => `Código. ${label}\n${code}`),
    ...agents,
    ...(await skillTexts(projectId, used))
  ].join('\n\n')
}

/** Nome da automação dentro de uma frase: uma linha, sem nada escondido, e curto. */
const shortName = (automation: Automation): string => visible(clip(oneLine(automation.name), 80))

/** O que muda o que a automação faz. (A data do último disparo muda sozinha.) */
const contentOf = (a: Automation): string =>
  JSON.stringify([a.name, a.enabled, a.trigger, a.whenMissed, a.steps, a.webSites ?? []])

/**
 * Regras S12, S13 e S14. Um agente que não é o CEO só cria, muda ou roda uma automação com passo
 * de agente, código ou e-mail se o dono permitir: o agente dela age com bypass, que quem pede
 * pode não ter, o código decide o que ela faz (mesmo isolado, S20) e o e-mail sai da
 * conta do dono. Apagar pede para qualquer uma: não dá para desfazer. Devolve true se o dono foi
 * perguntado. `versions`: como a automação é e, se for mudar, como ficará.
 */
async function authorizeAutomation(
  caller: Caller,
  verb: 'criar' | 'mudar' | 'rodar' | 'apagar',
  versions: Automation[],
  signal: AbortSignal,
  guidance = ''
): Promise<boolean> {
  const erase = verb === 'apagar'
  if (!erase && !versions.some(needsOwner)) return false
  const { agents } = need()
  const id = agents.conversationOfSession(caller.owner)
  const self = (await agents.list(caller.projectId)).find((c) => c.id === id)
  if (!self) {
    throw new Error(
      erase
        ? 'Em automações não dá para apagar automações.'
        : 'Em automações não dá para criar, mudar nem rodar automações com passo de agente, com código ou com e-mail.'
    )
  }
  if (self.ceo) return false
  const next = versions[versions.length - 1]
  const renamed = versions[0].name === next.name ? '' : `Nome novo: ${next.name}\n\n`
  const read = (): Promise<string> =>
    erase ? Promise.resolve('') : describeForOwner(caller.projectId, next)
  const shown = await read()
  await askOwner(
    caller,
    `${self.name} quer ${verb} a automação ${shortName(versions[0])}`,
    erase
      ? 'A automação e o histórico de execuções dela serão apagados. Não dá para desfazer.'
      : (guidance ? `Orientação que ele escreveu para esta execução:\n${quoted(visible(guidance))}\n\n` : '') +
          renamed +
          shown,
    signal
  )
  await sameTexts(shown, read)
  // O dono pode ter bloqueado as automações com o cartão aberto.
  if (!(await projectSettings.allows(caller.projectId, 'automations'))) {
    throw new Error('Esta ferramenta está bloqueada neste projeto.')
  }
  return true
}

/**
 * As automações que um card nesta coluna faz rodar: a dela e as das colunas para onde ele segue
 * sozinho (regra de fim e passo "Mover card"). Sem isso, uma coluna inofensiva levaria a outra.
 */
async function firedBy(projectId: string, columnId: string): Promise<Automation[]> {
  const [{ columns }, all] = [await boards.get(projectId), await need().engine.list(projectId, false)]
  const [seen, fired] = [new Set<string>(), new Map<string, Automation>()]
  const next = [columnId]
  for (let id = next.pop(); id !== undefined; id = next.pop()) {
    if (seen.has(id)) continue
    seen.add(id)
    const rules = boards.rulesOf(projectId, columns.find((c) => c.id === id))
    // Coluna ligada a um agente tem o cartão dela (S23), e uma automação nunca o aciona.
    if (!rules?.onEnter || rules.agent) continue
    const automation = all.find((s) => s.automation.id === rules.onEnter)?.automation
    if (!automation) continue
    fired.set(automation.id, automation)
    const follow = [rules.onSuccess, rules.onFailure]
    walk(automation.steps, (step) => void (step.kind === 'moveCard' && follow.push(step.columnId)))
    next.push(...follow.filter((to): to is string => Boolean(to)))
  }
  return [...fired.values()]
}

/**
 * Regra S30: criar ou mover um card para uma coluna que roda automação é outro jeito de a rodar, com
 * o texto do card como pedido. Quem não é o CEO passa pelo mesmo cartão de automation_run. Lança se
 * o dono negar: o card não entra. `card`: null = vai ser criado, com o texto de `text`.
 */
export async function authorizeCard(
  caller: Caller,
  columnId: string,
  cardId: string | null,
  text: { title: string; description: string },
  signal: AbortSignal
): Promise<void> {
  const { projectId } = caller
  const read = async () => {
    const board = await boards.get(projectId)
    const card = board.cards.find((c) => c.id === cardId)
    if (cardId !== null && !card) throw new Error('Este card não existe mais.')
    const { title, description } = card ?? text
    const automations = (await firedBy(projectId, columnId)).filter(needsOwner)
    const parts = await Promise.all(
      automations.map(async (a) => `Automação "${shortName(a)}"\n${await describeForOwner(projectId, a)}`)
    )
    return { title, description, column: board.columns.find((c) => c.id === columnId)?.name ?? '', automations, parts }
  }
  const shown = await read()
  if (shown.automations.length === 0) return
  const { agents } = need()
  const id = agents.conversationOfSession(caller.owner)
  const self = (await agents.list(projectId)).find((c) => c.id === id)
  if (!self) {
    throw new Error(
      'Em automações, um agente não põe card em coluna que roda automação com passo de agente, com código ou com e-mail. Nada mudou. O dono pode usar o passo "Mover card" ou a regra da coluna.'
    )
  }
  if (self.ceo) return
  const cardName = visible(clip(oneLine(shown.title), 80))
  const names = shown.automations.map(shortName).join(', ')
  await askOwner(
    caller,
    `${self.name} quer ${cardId === null ? 'criar' : 'mover'} o card "${cardName}" ${cardId === null ? 'em' : 'para'} "${visible(oneLine(shown.column))}", que roda a automação ${names}`,
    [
      `Título do card:\n${quoted(visible(shown.title))}`,
      `Descrição do card:\n${shown.description ? quoted(visible(shown.description)) : '(vazia)'}`,
      ...shown.parts
    ].join('\n\n'),
    signal
  )
  const now = await read()
  const same = (r: typeof now): string =>
    JSON.stringify([r.title, r.description, r.column, r.parts, r.automations.map(contentOf)])
  if (same(now) !== same(shown)) {
    throw new Error('O card, a coluna ou a automação mudou enquanto o dono decidia. Nada foi feito. Peça de novo.')
  }
  if (!(await projectSettings.allows(projectId, 'board'))) {
    throw new Error('Esta ferramenta está bloqueada neste projeto.')
  }
}

/**
 * O outro lado da S30: com o card na fila, ou ainda a caminho de outra coluna que roda automação,
 * trocar o texto dele seria trocar o pedido que o dono leu.
 */
export async function refuseCardEdit(caller: Caller, cardId: unknown): Promise<void> {
  const { projectId, owner } = caller
  const run = (await boards.get(projectId)).cards.find((c) => c.id === cardId)?.run
  if (!run || !['queued', 'running', 'waiting'].includes(run.status)) return
  const { agents } = need()
  const id = agents.conversationOfSession(owner)
  const self = (await agents.list(projectId)).find((c) => c.id === id)
  if (!self || self.ceo) return
  const ahead = (await firedBy(projectId, run.columnId)).filter(
    (a) => run.status === 'queued' || a.id !== run.automationId
  )
  if (ahead.some(needsOwner)) {
    throw new Error('Uma automação ainda vai ler este card. Espere ela terminar para mudar o texto.')
  }
}

/** O dono decidiu sobre o que leu no cartão: se a automação mudou nesse meio tempo, não vale. */
async function unchanged(projectId: string, seen: Automation): Promise<void> {
  const now = (await need().engine.list(projectId, false)).find((s) => s.automation.id === seen.id)
  if (!now || contentOf(now.automation) !== contentOf(seen)) {
    throw new Error('A automação mudou enquanto o dono decidia. Nada foi feito. Leia de novo.')
  }
}

/**
 * Nota na conversa de quem criou, mudou ou apagou a automação. Sem cartão (o CEO), o dono não viu
 * o código nem os e-mails: vão na nota, também ao rodar.
 */
async function noteAutomation(
  caller: Caller,
  what: 'criada' | 'mudada' | 'posta para rodar' | 'apagada',
  automation: Automation,
  asked: boolean,
  guidance = '',
  suspended = false
): Promise<void> {
  const { agents } = need()
  const id = agents.conversationOfSession(caller.owner)
  if (!id) return
  const told = asked || what === 'apagada'
  const emails = told ? [] : emailsIn(automation)
  const to = clip(emails.map((email) => email.to || '(vazio)').join(', '), 1000)
  await agents.addNote(
    caller.projectId,
    id,
    `Automação "${shortName(automation)}" ${what} em ${formatDateTime(Date.now())}${asked ? ', com a sua autorização' : ''}.` +
      (emails.length > 0 ? ` Envia e-mail para: ${to}.` : '') +
      (what === 'mudada' && suspended
        ? ' Os sites com as suas contas ficaram suspensos: confirme na aba Automações.'
        : ''),
    [
      ...(guidance && !told ? [{ label: 'Orientação desta execução', code: visible(guidance) }] : []),
      ...emails,
      ...(told ? [] : [...codeIn(automation), ...promptsIn(automation)])
    ].map(({ label, code }) => ({ label, after: code }))
  )
}

const STEPS_HELP =
  'Passos (lista, na ordem; "if" e "loop" têm passos dentro). Cada passo: {kind, name, ...}. ' +
  'agent: {agent: "claude"|"chatgpt", model?, effort?, skills?: [ids], prompt (aceita {{variavel}}), ' +
  'output: {variable, type}}. set: {variable, type, code (JavaScript)}. if: {condition (JavaScript), ' +
  'then: [passos], else: [passos]}. loop: {mode: "each"|"times", list (JavaScript, no each), count ' +
  '(no times), item, index, body: [passos]}. email: {connectorId, to, subject, body}. approval: ' +
  '{message, rejected?: [passos que rodam se o dono rejeitar; a execução termina neles]}. result: {type: "text"|"list"|"link"|"file", value}. moveCard: {columnId} (só em ' +
  'execuções disparadas por um card). type de variável: text, number, boolean, list, object. ' +
  'Variáveis de sempre: agora, execucao, card, orientacao (texto escrito ao rodar) e motivo (o que o ' +
  'dono escreveu ao aprovar ou rejeitar); as duas são vazias sem texto e não valem no "to" do email.'

const AUTOMATION_FIELDS = {
  name: { type: 'string', description: 'Nome da automação.' },
  enabled: { type: 'boolean', description: 'Ligada (o horário dispara) ou desligada.' },
  trigger: {
    type: 'object',
    description:
      'Quando dispara: {kind: "manual"} | {kind: "once", date: "AAAA-MM-DD", time: "HH:MM"} | {kind: "daily", time} | {kind: "weekly", days: [0-6, 0 = domingo], time} | {kind: "monthly", day: 1-31, time}.'
  },
  when_missed: {
    type: 'string',
    enum: ['run', 'skip'],
    description: 'Se o app estava fechado na hora: roda ao voltar (run) ou pula (skip).'
  },
  steps: { type: 'array', items: { type: 'object' }, description: STEPS_HELP }
}

const AUTOMATION_TOOLS: ToolDef[] = [
  {
    connector: 'automations',
    name: 'automations_list',
    description:
      'Lista as automações do projeto: id, nome, ligada, quando dispara, próxima execução, execução em andamento e quantos passos tem.',
    inputSchema: { type: 'object', properties: {} },
    async run(_args, caller) {
      // Sem as chamadas de fora (S15): nenhum agente sabe que elas existem.
      const list = await need().engine.list(caller.projectId, false)
      return json(
        list.map(({ automation: a, nextRunAt, active }) => ({
          id: a.id,
          nome: a.name,
          ligada: a.enabled,
          gatilho: describeTrigger(a.trigger),
          proxima_execucao: nextRunAt ? formatDateTime(nextRunAt) : null,
          em_andamento: active ? RUN_STATUS_LABELS[active.status] : null,
          passos: a.steps.length
        }))
      )
    }
  },
  {
    connector: 'automations',
    name: 'automation_get',
    description:
      'Mostra uma automação inteira (pelo id ou nome): gatilho e todos os passos, no mesmo formato aceito por automation_update, e o que falta configurar.',
    inputSchema: {
      type: 'object',
      properties: { automation_id: { type: 'string', description: 'Id ou nome da automação.' } },
      required: ['automation_id']
    },
    async run(args, caller) {
      const a = await automationOf(caller.projectId, args.automation_id)
      return json({
        id: a.id,
        name: a.name,
        enabled: a.enabled,
        trigger: a.trigger,
        gatilho: describeTrigger(a.trigger),
        when_missed: a.whenMissed,
        steps: a.steps,
        sites_com_as_contas_do_dono: a.webSites ?? [],
        falta_configurar: problemsOf(a.steps)
      })
    }
  },
  {
    connector: 'automations',
    name: 'automation_create',
    description:
      'Cria uma automação no projeto. Sem gatilho, ela é só manual ("Rodar agora"). Devolve o id e o que falta configurar nos passos. Com passo de agente, com código ou com e-mail, pode pedir a autorização do dono: a resposta só vem depois que ele decidir.',
    inputSchema: { type: 'object', properties: AUTOMATION_FIELDS, required: ['name'] },
    waits: true,
    async run(args, caller, signal) {
      const { engine } = need()
      // Confere tudo antes de criar, para não sobrar uma automação vazia se algo vier errado.
      const wanted = withChanges(
        {
          id: '',
          projectId: caller.projectId,
          name: 'Nova automação',
          enabled: true,
          trigger: { kind: 'manual' },
          whenMissed: 'run',
          steps: [],
          createdAt: 0,
          updatedAt: 0,
          armedAt: 0,
          lastFireAt: null
        },
        args
      )
      const asked = await authorizeAutomation(caller, 'criar', [wanted], signal)
      // Vazia até a gravação de baixo: sem passos, nada roda no meio.
      const created = await engine.create(caller.projectId, wanted.name)
      const { enabled, trigger, whenMissed, steps } = wanted
      const saved = await engine.save({ ...created, enabled, trigger, whenMissed, steps }, caller.actor)
      await noteAutomation(caller, 'criada', saved.automation, asked)
      return json({
        criada: saved.automation.id,
        nome: saved.automation.name,
        gatilho: describeTrigger(saved.automation.trigger),
        falta_configurar: problemsOf(saved.automation.steps)
      })
    }
  },
  {
    connector: 'automations',
    name: 'automation_update',
    description:
      'Muda uma automação (pelo id ou nome): nome, ligada, gatilho, o que fazer se o horário passar e os passos. "steps" substitui a lista inteira: leia antes com automation_get e devolva a lista completa. Com passo de agente, com código ou com e-mail, pode pedir a autorização do dono: a resposta só vem depois que ele decidir.',
    inputSchema: {
      type: 'object',
      properties: {
        automation_id: { type: 'string', description: 'Id ou nome da automação.' },
        ...AUTOMATION_FIELDS
      },
      required: ['automation_id']
    },
    waits: true,
    async run(args, caller, signal) {
      const current = await automationOf(caller.projectId, args.automation_id)
      const next = withChanges(current, args)
      if (contentOf(next) === contentOf(current)) {
        return json({ aviso: 'Nada mudou: a automação já estava assim.' })
      }
      const asked = await authorizeAutomation(caller, 'mudar', [current, next], signal)
      if (asked) await unchanged(caller.projectId, current)
      const saved = await need().engine.save(next, caller.actor)
      await noteAutomation(caller, 'mudada', saved.automation, asked, '', saved.sitesSuspended)
      return json({
        atualizada: saved.automation.id,
        ...(saved.sitesSuspended
          ? { aviso: 'Os sites com as contas do dono ficaram suspensos até ele confirmar na tela o que mudou.' }
          : {}),
        gatilho: describeTrigger(saved.automation.trigger),
        falta_configurar: problemsOf(saved.automation.steps)
      })
    }
  },
  {
    connector: 'automations',
    name: 'automation_delete',
    description:
      'Apaga uma automação do projeto e o histórico de execuções dela (execuções na fila são canceladas). Não dá para desfazer. Pode pedir a autorização do dono: a resposta só vem depois que ele decidir.',
    inputSchema: {
      type: 'object',
      properties: { automation_id: { type: 'string', description: 'Id ou nome da automação.' } },
      required: ['automation_id']
    },
    waits: true,
    async run(args, caller, signal) {
      const automation = await automationOf(caller.projectId, args.automation_id)
      const asked = await authorizeAutomation(caller, 'apagar', [automation], signal)
      if (asked) await unchanged(caller.projectId, automation)
      await need().engine.remove(automation.id)
      await noteAutomation(caller, 'apagada', automation, asked)
      return json({ apagada: automation.name })
    }
  },
  {
    connector: 'automations',
    name: 'automation_run',
    description:
      'Roda a automação agora (como o botão "Rodar agora"), com uma orientação opcional para esta execução. Devolve o id da execução; acompanhe com automation_runs e automation_run_get. Com passo de agente, com código ou com e-mail, pode pedir a autorização do dono: a resposta só vem depois que ele decidir.',
    inputSchema: {
      type: 'object',
      properties: {
        automation_id: { type: 'string', description: 'Id ou nome da automação.' },
        orientacao: {
          type: 'string',
          description:
            'Texto para esta execução, até 4.000 caracteres. Vai citado, com o seu nome, a todos os passos de agente e fica no histórico. O dono lê o texto inteiro.'
        }
      },
      required: ['automation_id']
    },
    waits: true,
    async run(args, caller, signal) {
      const guidance = cleanText(args.orientacao, 'A orientação')
      const automation = await automationOf(caller.projectId, args.automation_id)
      const asked = await authorizeAutomation(caller, 'rodar', [automation], signal, guidance)
      if (asked) await unchanged(caller.projectId, automation)
      const { agents, engine } = need()
      const id = agents.conversationOfSession(caller.owner)
      const self = (await agents.list(caller.projectId)).find((c) => c.id === id)
      const run = await engine.runNow(automation.id, {
        text: guidance,
        from: { kind: 'agent', name: self?.name ?? caller.actor },
        allowed: asked
      })
      if (!asked && (guidance || codeIn(automation).length + emailsIn(automation).length > 0)) {
        await noteAutomation(caller, 'posta para rodar', automation, asked, guidance)
      }
      return json({ execucao: run })
    }
  },
  {
    connector: 'automations',
    name: 'automation_runs',
    description: 'Últimas execuções de uma automação: id, como começou, situação, datas e erro.',
    inputSchema: {
      type: 'object',
      properties: {
        automation_id: { type: 'string', description: 'Id ou nome da automação.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Quantas (padrão 10).' }
      },
      required: ['automation_id']
    },
    async run(args, caller) {
      const automation = await automationOf(caller.projectId, args.automation_id)
      const limit = typeof args.limit === 'number' ? Math.min(Math.max(args.limit, 1), 50) : 10
      const runs = (await need().engine.runs(automation.id))
        .filter((r) => r.trigger !== 'webhook')
        .slice(0, limit)
      return json(
        runs.map((r) => ({
          id: r.id,
          origem: RUN_TRIGGER_LABELS[r.trigger],
          situacao: RUN_STATUS_LABELS[r.status],
          criada: formatDateTime(r.createdAt),
          terminou: r.endedAt ? formatDateTime(r.endedAt) : null,
          erro: r.error
        }))
      )
    }
  },
  {
    connector: 'automations',
    name: 'automation_run_get',
    description:
      'Detalhes de uma execução: situação, erro, resultado final, variáveis no fim e o que cada passo recebeu e entregou.',
    inputSchema: {
      type: 'object',
      properties: {
        automation_id: { type: 'string', description: 'Id ou nome da automação.' },
        run_id: { type: 'string', description: 'Id da execução (veja automation_runs).' }
      },
      required: ['automation_id', 'run_id']
    },
    async run(args, caller) {
      const automation = await automationOf(caller.projectId, args.automation_id)
      const run = await need().engine.getRun(automation.id, String(args.run_id ?? ''))
      // A mesma resposta de uma execução que nunca existiu.
      if (run.trigger === 'webhook') throw new Error('Esta execução não existe mais.')
      const names = new Map<string, string>()
      walk(run.steps, (s) => names.set(s.id, s.name))
      const short = (value: unknown): unknown => {
        const text = typeof value === 'string' ? value : JSON.stringify(value ?? null)
        return text.length > 3000 ? `${text.slice(0, 3000)}… (cortado)` : value
      }
      return json({
        situacao: RUN_STATUS_LABELS[run.status],
        erro: run.error,
        resultado: run.result ? { tipo: run.result.type, valor: short(run.result.value) } : null,
        variaveis: short(run.vars),
        orientacao: run.guidance
          ? {
              de: run.guidance.from.kind === 'agent' ? `agente ${run.guidance.from.name} (não é o dono)` : 'o dono',
              texto: run.guidance.text
            }
          : null,
        aguardando_aprovacao: run.approval?.message ?? null,
        passos: run.nodes.map((n) => ({
          passo: names.get(n.stepId) ?? n.stepId,
          volta: n.iteration.length ? n.iteration : undefined,
          situacao: n.status,
          recebeu: n.input === null ? undefined : short(n.input),
          entregou: short(n.output),
          decisao: n.decision
            ? { aprovou: n.decision.approved, motivo: n.decision.reason || null }
            : undefined,
          erro: n.error ?? undefined
        }))
      })
    }
  }
]

// ---------------------------------------------------------------------------
// Skills

/**
 * Regra S24: skill nova escrita por agente que não é o CEO só depois de o dono ler o texto num
 * cartão. A do CEO entra e deixa nota. Devolve a conversa que leva a nota.
 */
async function authorizeSkill(
  caller: Caller,
  draft: SkillDraft,
  whole: string,
  signal: AbortSignal
): Promise<{ conversationId: string; asked: boolean }> {
  const { agents } = need()
  const id = agents.conversationOfSession(caller.owner)
  const self = (await agents.list(caller.projectId)).find((c) => c.id === id)
  if (!self) throw new Error('Em automações não dá para criar skills.')
  if (self.ceo) return { conversationId: self.id, asked: false }
  await askOwner(
    caller,
    `${self.name} quer criar a skill "${visible(clip(oneLine(draft.name), 80))}"`,
    `Quem usar a skill segue este texto:\n\n${quoted(visible(whole))}`,
    signal
  )
  // O dono pode ter bloqueado as skills com o cartão aberto.
  if (!(await projectSettings.allows(caller.projectId, 'skills'))) {
    throw new Error('Esta ferramenta está bloqueada neste projeto.')
  }
  return { conversationId: self.id, asked: true }
}

const SKILL_TOOLS: ToolDef[] = [
  {
    connector: 'skills',
    name: 'skills_list',
    description:
      'Lista as skills que o projeto pode usar: as do projeto, as globais trazidas para ele e as demais globais (que dá para trazer com skill_import). Cada uma com id, nome, descrição e arquivo.',
    inputSchema: { type: 'object', properties: {} },
    async run(_args, caller) {
      const mine = await skills.listProject(caller.projectId)
      const imported = new Set(mine.imported.map((s) => s.id))
      const others = (await skills.listGlobal()).filter((s) => !imported.has(s.id))
      const view = (s: (typeof mine.own)[number]) => ({
        id: s.id,
        nome: s.name,
        descricao: s.description,
        arquivo: s.path,
        ...(s.missing ? { faltando_no_disco: true } : {})
      })
      return json({
        do_projeto: mine.own.map(view),
        globais_trazidas: mine.imported.map(view),
        outras_globais: others.map(view)
      })
    }
  },
  {
    connector: 'skills',
    name: 'skill_create',
    description:
      'Cria uma skill do projeto: grava <pasta do projeto>/.claude/skills/<nome>/SKILL.md com o nome, a descrição e as instruções, e a adiciona à aba Skills. Se você não é o CEO, o dono lê o texto e autoriza antes. Para mudar o texto depois, edite o arquivo.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Nome da skill.' },
        description: { type: 'string', description: 'Quando usar a skill (uma ou duas frases).' },
        instructions: { type: 'string', description: 'As instruções, em Markdown.' }
      },
      required: ['name', 'description', 'instructions']
    },
    async run(args, caller, signal) {
      const draft: SkillDraft = {
        name: str(args.name) ?? '',
        description: str(args.description) ?? '',
        text: typeof args.instructions === 'string' ? args.instructions.trim() : ''
      }
      if (!draft.name || !draft.text) throw new Error('Informe "name" e "instructions".')
      if (draft.text.length > SKILL_MAX) throw new Error('A skill passou de 200 mil caracteres.')
      const whole = skills.compose(draft)
      const { conversationId, asked } = await authorizeSkill(caller, draft, whole, signal)
      const { skill, file } = await skills.createFile(draft, caller.projectId, true)
      await need().agents.addNote(
        caller.projectId,
        conversationId,
        `Skill "${visible(clip(oneLine(draft.name), 80))}" criada em ${formatDateTime(Date.now())}${asked ? ', com a sua autorização' : ''}.`,
        asked ? [] : [{ label: 'Texto da skill', after: visible(whole) }]
      )
      need().changed(caller.projectId, 'skills')
      return json({ criada: skill.id, nome: skill.name, arquivo: file })
    }
  },
  {
    connector: 'skills',
    name: 'skill_add',
    description:
      'Adiciona à aba Skills do projeto uma skill que já existe no disco: uma pasta com SKILL.md, uma pasta com várias delas, ou um arquivo .md. Caminho absoluto ou relativo à pasta do projeto. Arquivo de fora da pasta do projeto pede autorização ao dono.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Caminho da pasta ou do arquivo.' } },
      required: ['path']
    },
    async run(args, caller, signal) {
      const project = await projects.get(caller.projectId)
      if (!project) throw new Error('Este projeto não existe mais.')
      const raw = str(args.path)
      if (!raw) throw new Error('Informe o caminho em "path".')
      const path = isAbsolute(raw) || /^[\\/]{2}/.test(raw) ? raw : resolve(project.path, raw)
      const found = await skills.inspect(path, project.path)
      const outside = found.filter((f) => !f.inside)
      if (outside.length > 0) await authorizeOutsideSkills(caller, outside, signal)
      const added = await skills.addFound(found, caller.projectId)
      need().changed(caller.projectId, 'skills')
      return json({ adicionadas: added.map((s) => ({ id: s.id, nome: s.name })) })
    }
  },
  {
    connector: 'skills',
    name: 'skill_import',
    description: 'Traz uma skill global (de outras_globais em skills_list) para a aba Skills do projeto.',
    inputSchema: {
      type: 'object',
      properties: { skill_id: { type: 'string', description: 'Id ou nome da skill global.' } },
      required: ['skill_id']
    },
    async run(args, caller) {
      const text = str(args.skill_id) ?? ''
      const globals = await skills.listGlobal()
      const skill =
        globals.find((s) => s.id === text) ??
        globals.find((s) => s.name.toLowerCase() === text.toLowerCase())
      if (!skill) throw new Error(`Skill global não encontrada: "${text}".`)
      await skills.importToProject(caller.projectId, skill.id)
      need().changed(caller.projectId, 'skills')
      return json({ trazida: skill.name })
    }
  },
  {
    connector: 'skills',
    name: 'skill_remove',
    description:
      'Tira uma skill da aba Skills do projeto. Skill do projeto sai do app (o arquivo continua no disco); skill global só deixa de estar no projeto (continua no menu Skills).',
    inputSchema: {
      type: 'object',
      properties: { skill_id: { type: 'string', description: 'Id ou nome da skill.' } },
      required: ['skill_id']
    },
    async run(args, caller) {
      const text = str(args.skill_id) ?? ''
      const { own, imported } = await skills.listProject(caller.projectId)
      const match = (s: { id: string; name: string }) =>
        s.id === text || s.name.toLowerCase() === text.toLowerCase()
      const local = own.find(match)
      const global = imported.find(match)
      if (local) await skills.remove(local.id)
      else if (global) await skills.removeFromProject(caller.projectId, global.id)
      else throw new Error(`Skill não encontrada na aba Skills do projeto: "${text}".`)
      need().changed(caller.projectId, 'skills')
      return json({ removida: (local ?? global)?.name })
    }
  }
]

// ---------------------------------------------------------------------------
// Configurações

/** Nomes das ferramentas na aba Configurações (chave → nome na tela). */
const { TOOL_NAMES } = projectSettings

async function toolKeys(): Promise<{ key: ProjectToolKey; name: string; connected: boolean }[]> {
  const list: { key: ProjectToolKey; name: string; connected: boolean }[] = []
  const browser = await modes()
  list.push(
    { key: 'maps', name: TOOL_NAMES.maps, connected: await isConnected('maps') },
    { key: 'web-public', name: TOOL_NAMES['web-public'], connected: browser.public },
    { key: 'web', name: TOOL_NAMES.web, connected: browser.accounts }
  )
  const own = [
    'board',
    'agents',
    'agents-talk',
    'agents-bypass',
    'automations',
    'skills',
    'settings'
  ] as const
  for (const key of own) {
    list.push({ key, name: TOOL_NAMES[key], connected: true })
  }
  for (const mcp of await mcpStore.list()) {
    list.push({ key: `mcp:${mcp.id}`, name: `MCP ${mcp.title}`, connected: true })
  }
  return list
}

async function viewSettings(projectId: string) {
  const project = await projects.get(projectId)
  if (!project) throw new Error('Este projeto não existe mais.')
  const { groups } = await projects.list()
  const settings = await projectSettings.get(projectId)
  return {
    nome: project.name,
    pasta: project.path,
    grupo: groups.find((g) => g.id === project.groupId)?.name ?? null,
    grupos_existentes: groups.map((g) => g.name),
    conversas_novas: AGENTS.map((a) => {
      const current = resolveSettings(a.id, settings.defaults[a.id])
      return {
        agente: a.name,
        modelo: labelOf(a.id, 'models', current.model),
        esforco: labelOf(a.id, 'efforts', current.effort)
      }
    }),
    ferramentas: (await toolKeys()).map((t) => ({
      chave: t.key,
      nome: t.name,
      liberada: t.connected && settings.tools[t.key] !== false,
      ...(t.connected ? {} : { desligada_no_app: true })
    })),
    portas_locais_no_navegador: settings.localPorts
  }
}

const SETTINGS_TOOLS: ToolDef[] = [
  {
    connector: 'settings',
    name: 'settings_get',
    description:
      'Configurações do projeto (aba Configurações): nome, pasta, grupo, modelo e esforço das conversas novas de cada IA e quais ferramentas os agentes podem usar.',
    inputSchema: { type: 'object', properties: {} },
    async run(_args, caller) {
      return json(await viewSettings(caller.projectId))
    }
  },
  {
    connector: 'settings',
    name: 'settings_update',
    description:
      'Muda as configurações do projeto: nome, grupo (nome de um grupo existente; "" = sem grupo), modelo/esforço das conversas novas e ferramentas a bloquear. Só o que vier muda; vale para as próximas conversas. Liberar uma ferramenta bloqueada só o dono faz, e na chave "Configurações" só ele mexe.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Nome do projeto no app (a pasta não muda).' },
        group: { type: 'string', description: 'Nome do grupo, ou "" para "Sem grupo".' },
        new_conversations: {
          type: 'object',
          description:
            'Padrões das conversas novas: {"claude": {"model": "Opus 5.5", "effort": "Alto"}, "chatgpt": {"model": "6.2 Sol", "effort": "Médio"}}.'
        },
        tools: {
          type: 'object',
          description:
            'Ferramentas a bloquear, por chave (veja settings_get): {"web": false, "mcp:<id>": false}. Liberar (true) só o dono faz.'
        }
      }
    },
    async run(args, caller) {
      const { projectId } = caller
      const project = await projects.get(projectId)
      if (!project) throw new Error('Este projeto não existe mais.')
      refuseCeo(args)
      if ('localPorts' in args || 'portas_locais_no_navegador' in args) {
        throw new Error('As portas locais do navegador só o dono libera, na aba Configurações.')
      }
      // Confere tudo antes de gravar qualquer coisa.
      let groupId: string | null | undefined
      if (typeof args.group === 'string') {
        const wanted = args.group.trim()
        if (!wanted) groupId = null
        else {
          const { groups } = await projects.list()
          const group = groups.find((g) => g.name.toLowerCase() === wanted.toLowerCase())
          if (!group) {
            throw new Error(`Grupo não encontrado: "${wanted}". Grupos: ${groups.map((g) => g.name).join(', ')}.`)
          }
          groupId = group.id
        }
      }
      const current = await projectSettings.get(projectId)
      const defaults = { ...current.defaults }
      if (args.new_conversations && typeof args.new_conversations === 'object') {
        for (const [key, value] of Object.entries(args.new_conversations as Record<string, unknown>)) {
          const agent = agentIdOf(key)
          const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
          const model = choiceOf(agent, 'models', raw.model)
          const effort = choiceOf(agent, 'efforts', raw.effort)
          defaults[agent] = {
            ...resolveSettings(agent, defaults[agent]),
            ...(model ? { model } : {}),
            ...(effort ? { effort } : {})
          }
        }
      }
      const blocked: ProjectToolKey[] = []
      if (args.tools && typeof args.tools === 'object') {
        const known = new Set((await toolKeys()).map((t) => t.key as string))
        for (const [key, value] of Object.entries(args.tools as Record<string, unknown>)) {
          if (key === 'settings') {
            throw new Error('A liberação das ferramentas "Configurações" só o dono muda, na tela.')
          }
          if (key === 'ceo') refuseCeo({ ceo: value })
          if (!known.has(key)) throw new Error(`Ferramenta desconhecida: "${key}". Veja as chaves em settings_get.`)
          if (typeof value !== 'boolean') throw new Error(`Use true ou false em "${key}".`)
          // Bloquear, o agente pode; liberar o que está bloqueado, só o dono.
          if (!value) blocked.push(key as ProjectToolKey)
          else if (current.tools[key as ProjectToolKey] === false) {
            throw new Error('Só o dono libera ferramentas, na aba Configurações do projeto.')
          }
        }
      }
      if (blocked.length > 0 && projectSettings.held(projectId)) {
        throw new Error('As ferramentas deste projeto mudaram por fora do app e estão desligadas até o dono conferir.')
      }
      const name = str(args.name)
      if (name && name !== project.name) {
        await projects.renameProject(projectId, clip(name, 80))
      }
      if (groupId !== undefined && groupId !== project.groupId) {
        await projects.moveProject(projectId, groupId)
      }
      // Só acrescenta bloqueios ao que vale agora: o que o dono bloqueou enquanto isto
      // rodava continua bloqueado.
      await projectSettings.update(projectId, (now) => ({
        ...now,
        defaults: args.new_conversations ? defaults : now.defaults,
        tools: { ...now.tools, ...Object.fromEntries(blocked.map((key) => [key, false])) }
      }))
      need().changed(projectId, 'settings')
      need().changed(projectId, 'project')
      return json(await viewSettings(projectId))
    }
  }
]

/** Todas as ferramentas do projeto, por grupo (a aba Configurações libera cada grupo). */
export const PROJECT_TOOLS: ToolDef[] = [
  ...AGENT_TOOLS,
  ...AUTOMATION_TOOLS,
  ...SKILL_TOOLS,
  ...SETTINGS_TOOLS
]
