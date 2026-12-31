// Um projeto de mentira com o miolo de verdade do app: o mesmo AgentManager, os mesmos
// arquivos (numa pasta temporária) e as mesmas ferramentas que os agentes chamam. Só os
// agentes e a janela são de mentira.
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { AgentManager } from '../src/main/agents/manager'
import { AutomationEngine } from '../src/main/automations/engine'
import * as projects from '../src/main/projects/store'
import * as projectSettings from '../src/main/projects/settings'
import { BOARD_TOOLS } from '../src/main/tools/board'
import { PROJECT_TOOLS, setProjectActions } from '../src/main/tools/project'
import type { Caller } from '../src/main/tools/server'
import { TALK_TOOLS } from '../src/main/tools/talk'
import { WEB_TOOLS } from '../src/main/tools/web-tools'
import type { ChatItem, Conversation, ProjectToolKey } from '../src/shared/types'
import { fakeSessions, type FakeSession } from './fakes/adapters'

const data = process.env.THE_TREE_TEST_DATA
if (!data) throw new Error('Rode com "npm test": sem ele, falta a pasta de dados de mentira.')

export const manager = new AgentManager(
  () => undefined,
  () => undefined,
  () => undefined
)
export const engine = new AutomationEngine({ changed: () => undefined, notify: () => undefined })
setProjectActions({ agents: manager, engine, changed: () => undefined })

const TOOLS = [...PROJECT_TOOLS, ...TALK_TOOLS, ...BOARD_TOOLS, ...WEB_TOOLS]

export const toolNames = TOOLS.map((t) => t.name)

type Card = Extract<ChatItem, { kind: 'permission' }>

/** Espera algo que o app faz em seguida, sem dormir um tempo fixo. */
export async function until<T>(what: string, read: () => T | Promise<T>, ms = 2000): Promise<NonNullable<T>> {
  for (let tries = 0; tries < ms / 5; tries++) {
    const value = await read()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`Não aconteceu: ${what}`)
}

export interface Agent {
  id: string
  name: string
  caller: Caller
  sessionId: string
  fake: FakeSession
  items(): Promise<ChatItem[]>
  notes(): Promise<string[]>
  /** O cartão que espera o dono nesta conversa. */
  card(): Promise<Card>
  cards(): Promise<Card[]>
  /** Chama uma ferramenta, como o agente faria. */
  call(tool: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<string>
  /** Chama uma ferramenta que pede o dono, e ele responde ao cartão. */
  asks(tool: string, args: Record<string, unknown>, allow: boolean): Promise<{ card: Card; result: Promise<string> }>
  /** Diz algo e termina a resposta. */
  says(text: string): Promise<void>
}

export interface World {
  projectId: string
  list(): Promise<Conversation[]>
  /** Cria um agente, já em conversa com o dono (sem isso ele não teria como chamar nada). */
  agent(name: string, options?: { ceo?: boolean; bypass?: boolean; talking?: boolean }): Promise<Agent>
  allow(key: ProjectToolKey, on: boolean): Promise<void>
  /** O dono escreve a um agente; devolve o que o agente recebeu. */
  ownerSays(agent: Agent, text: string): Promise<string>
}

let seq = 0

export async function runTool(
  name: string,
  args: Record<string, unknown>,
  caller: Caller,
  signal = new AbortController().signal
): Promise<string> {
  const tool = TOOLS.find((t) => t.name === name)
  if (!tool) throw new Error(`Ferramenta não existe: ${name}`)
  const content = await tool.run(args, caller, signal)
  return content.map((c) => (c.type === 'text' ? c.text : '[imagem]')).join('\n')
}

export async function world(): Promise<World> {
  const project = await projects.add(mkdtempSync(join(data as string, 'projeto-')))
  const projectId = project.id

  const ownerSays = async (agent: Agent, text: string): Promise<string> => {
    const before = agent.fake.received.length
    await manager.send(projectId, agent.id, `m${++seq}`, { text })
    return until('a mensagem do dono chegar', () => agent.fake.received[before])
  }

  const make = async (conversation: Conversation, talking: boolean): Promise<Agent> => {
    const { id, name } = conversation
    const items = async (): Promise<ChatItem[]> => (await manager.open(projectId, id)).items
    const cards = async (): Promise<Card[]> =>
      (await items()).filter((i): i is Card => i.kind === 'permission' && i.state === 'pending')
    const agent: Agent = {
      id,
      name,
      caller: { projectId, actor: name, owner: '' },
      sessionId: '',
      fake: { emit: () => undefined, received: [], responded: [], interrupted: 0 },
      items,
      cards,
      // Com folga: alguns cartões só vêm depois de o Chrome responder, e a bateria enche o computador.
      card: () => until(`o cartão em ${name}`, async () => (await cards())[0], 10_000),
      notes: async () => (await items()).flatMap((i) => (i.kind === 'note' ? [i.text] : [])),
      call: (tool, args = {}, signal) => runTool(tool, args, agent.caller, signal),
      async asks(tool, args, allow) {
        const result = agent.call(tool, args)
        // Quem não pediu nada termina antes do cartão: o erro certo é o dele.
        result.catch(() => undefined)
        const card = await Promise.race([
          agent.card(),
          result.then(() => Promise.reject(new Error(`${tool} não pediu o dono.`)))
        ])
        await manager.respond(agent.sessionId, card.id, allow)
        return { card, result }
      },
      async says(text) {
        agent.fake.emit({ type: 'text', sessionId: agent.sessionId, key: `r${++seq}`, text })
        agent.fake.emit({ type: 'status', sessionId: agent.sessionId, status: 'idle' })
      }
    }
    if (talking) {
      await manager.send(projectId, id, `m${++seq}`, { text: 'Pode começar.' })
      const { live } = await manager.open(projectId, id)
      agent.sessionId = live.sessionId ?? ''
      agent.caller = { ...agent.caller, owner: agent.sessionId }
      const fake = fakeSessions.get(agent.sessionId)
      if (!fake) throw new Error('O agente de mentira não iniciou.')
      agent.fake = fake
    }
    return agent
  }

  return {
    projectId,
    list: () => manager.list(projectId),
    ownerSays,
    async agent(name, { ceo = false, bypass = false, talking = true } = {}) {
      const { id } = await manager.create(projectId, 'claude')
      await manager.rename(projectId, id, name)
      // Sem resumo automático: ele chamaria a IA de verdade.
      await manager.setPreset(projectId, id, { autoSummary: false })
      if (ceo) await manager.setCeo(projectId, id, true)
      if (bypass) await manager.setBypass(projectId, id, true)
      const conversation = (await manager.list(projectId)).find((c) => c.id === id)
      if (!conversation) throw new Error('A conversa não foi criada.')
      return make(conversation, talking)
    },
    async allow(key, on) {
      await projectSettings.update(projectId, (now) => ({ ...now, tools: { ...now.tools, [key]: on } }))
    }
  }
}
