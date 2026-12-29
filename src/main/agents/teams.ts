// Equipe pronta (regra S28): um modelo com os agentes de um projeto, para criar outros iguais em
// outro. Só a tela chama isto: não há ferramenta de agente que salve nem use uma equipe.
//
// O modelo guarda nome, IA, modelo, esforço, instruções e skills fixas. Ao ler, só esses campos
// são olhados: bypass ou marca de CEO escritos à mão no arquivo não têm para onde ir.
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { agentInfo, isKnownAgent } from '../../shared/agents'
import {
  TEAM_MAX,
  type Conversation,
  type Team,
  type TeamDraftMember,
  type TeamMember,
  type TeamPlanMember
} from '../../shared/types'
import * as skills from '../skills/store'
import type { AgentManager } from './manager'
import { clean, hiddenIn, oneLine, visible } from './text'

const NAME_MAX = 80
const INSTRUCTIONS_MAX = 10_000

type Agents = Pick<AgentManager, 'list' | 'createFromTeam'>

const storeFile = (): string => join(app.getPath('userData'), 'teams.json')

const textOf = (value: unknown, max: number): string =>
  typeof value === 'string' ? clean(value).slice(0, max) : ''
const nameOf = (value: unknown): string => oneLine(textOf(value, NAME_MAX * 2)).slice(0, NAME_MAX)

function memberOf(raw: unknown): TeamMember | null {
  const value = (raw ?? {}) as Partial<Record<keyof TeamMember, unknown>>
  if (!isKnownAgent(value.agent) || !nameOf(value.name)) return null
  const fixed = Array.isArray(value.skills) ? (value.skills as unknown[]) : []
  return {
    name: nameOf(value.name),
    agent: value.agent,
    model: typeof value.model === 'string' ? value.model : null,
    effort: typeof value.effort === 'string' ? value.effort : null,
    instructions: textOf(value.instructions, INSTRUCTIONS_MAX),
    skills: fixed.slice(0, 20).flatMap((skill) => {
      const { id, name } = (skill ?? {}) as { id?: unknown; name?: unknown }
      return typeof id === 'string' ? [{ id, name: nameOf(name) || 'sem nome' }] : []
    })
  }
}

export async function list(): Promise<Team[]> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(storeFile(), 'utf8'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  return (Array.isArray(parsed) ? parsed : []).flatMap((raw: Partial<Team> | null) => {
    if (typeof raw?.id !== 'string' || !Array.isArray(raw.members)) return []
    const members = raw.members.map(memberOf).filter((m): m is TeamMember => m !== null)
    return [{ id: raw.id, name: nameOf(raw.name) || 'Equipe', members: members.slice(0, TEAM_MAX) }]
  })
}

async function write(teams: Team[]): Promise<void> {
  const file = storeFile()
  await mkdir(dirname(file), { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify(teams, null, 2), 'utf8')
  await rename(`${file}.tmp`, file)
}

/** Os agentes do projeto como iriam para o modelo, para o dono ler antes de salvar. */
export async function draft(projectId: string, agents: Agents): Promise<TeamDraftMember[]> {
  return (await agents.list(projectId)).map((c) => {
    const raw = c.preset.instructions
    const hidden = hiddenIn(raw)
    return {
      conversationId: c.id,
      name: c.name,
      agent: c.agent,
      instructions: clean(raw),
      hidden,
      marked: hidden > 0 ? visible(raw) : null
    }
  })
}

/** A tela só diz quem vai e com que instruções; o resto o app lê do agente. */
export async function save(
  projectId: string,
  name: string,
  picked: { conversationId: string; instructions: string }[],
  agents: Agents
): Promise<Team> {
  const title = nameOf(name)
  if (!title) throw new Error('Dê um nome para a equipe.')
  if (picked.length === 0) throw new Error('Marque pelo menos um agente.')
  if (picked.length > TEAM_MAX) throw new Error(`Uma equipe tem no máximo ${TEAM_MAX} agentes.`)
  const all = await agents.list(projectId)
  const known = new Map((await skills.available(projectId)).map((s) => [s.id, s.name]))
  const members = picked.map(({ conversationId, instructions }): TeamMember => {
    const c = all.find((one) => one.id === conversationId)
    if (!c) throw new Error('Um dos agentes não existe mais. Abra a janela de novo.')
    return {
      name: nameOf(c.name),
      agent: c.agent,
      model: c.settings.model,
      effort: c.settings.effort,
      instructions: textOf(instructions, INSTRUCTIONS_MAX),
      skills: c.preset.skills.flatMap((id) => {
        const skill = known.get(id)
        return skill ? [{ id, name: skill }] : []
      })
    }
  })
  const team: Team = { id: randomUUID(), name: title, members }
  await write([...(await list()), team])
  return team
}

export async function remove(teamId: string): Promise<void> {
  await write((await list()).filter((team) => team.id !== teamId))
}

/** Nome livre no projeto: "Ana", "Ana 2", "Ana 3"... */
function freeName(name: string, used: Set<string>): string {
  let free = name
  for (let n = 2; used.has(free.toLowerCase()); n++) free = `${name} ${n}`
  used.add(free.toLowerCase())
  return free
}

async function member(teamId: string, index: number): Promise<{ team: Team; member: TeamMember }> {
  const team = (await list()).find((one) => one.id === teamId)
  const found = team?.members[index]
  if (!team || !found) throw new Error('Esta equipe não existe mais.')
  return { team, member: found }
}

const modelGone = (m: TeamMember): boolean =>
  m.model !== null && !agentInfo(m.agent)?.models.some((choice) => choice.id === m.model)

/** O que acontece se a equipe for criada neste projeto. `picked`: só os marcados disputam nome. */
export async function plan(
  projectId: string,
  teamId: string,
  picked: number[] | null,
  agents: Agents
): Promise<TeamPlanMember[]> {
  const { team } = await member(teamId, 0)
  const used = new Set((await agents.list(projectId)).map((c) => c.name.toLowerCase()))
  const here = new Set((await skills.available(projectId)).map((s) => s.id))
  return team.members.map((m, index) => ({
    name: m.name,
    newName: !picked || picked.includes(index) ? freeName(m.name, used) : m.name,
    agent: m.agent,
    model: agentInfo(m.agent)?.models.find((c) => c.id === m.model)?.label ?? null,
    effort: agentInfo(m.agent)?.efforts.find((c) => c.id === m.effort)?.label ?? null,
    instructions: m.instructions,
    skills: m.skills.filter((s) => here.has(s.id)).map((s) => s.name),
    missingSkills: m.skills.filter((s) => !here.has(s.id)).map((s) => s.name),
    modelGone: modelGone(m)
  }))
}

/** Cria um agente da equipe, parado: sem CEO, sem bypass e sem mensagem nenhuma. */
export async function create(
  projectId: string,
  teamId: string,
  index: number,
  agents: Agents
): Promise<Conversation> {
  const { team, member: m } = await member(teamId, index)
  const used = new Set((await agents.list(projectId)).map((c) => c.name.toLowerCase()))
  const here = new Set((await skills.available(projectId)).map((s) => s.id))
  return agents.createFromTeam(projectId, m.agent, {
    team: team.name,
    name: freeName(m.name, used),
    settings: modelGone(m) ? {} : { model: m.model, effort: m.effort },
    preset: {
      instructions: m.instructions,
      skills: m.skills.filter((s) => here.has(s.id)).map((s) => s.id)
    }
  })
}
