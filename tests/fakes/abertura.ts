// Uma abertura do app, num processo só dela: lê os dados do disco como quem acabou de abrir, faz o
// que o teste pediu e fecha. Usado por integridade.test.ts.
import { safeStorage } from 'electron'
import * as history from '../../src/main/agents/history'
import * as engines from '../../src/main/agents/engines'
import * as automations from '../../src/main/automations/store'
import * as boards from '../../src/main/boards/store'
import * as connectors from '../../src/main/connectors/store'
import * as mcp from '../../src/main/mcp/store'
import * as settings from '../../src/main/projects/settings'
import * as skills from '../../src/main/skills/store'
import * as tools from '../../src/main/tools/state'
import { Webhooks } from '../../src/main/webhook/service'
import { pretendTunnel } from '../../src/main/webhook/tunnel'
import { fakeSessions } from './adapters'
import { accept, listOff, refuse, startReview } from '../../src/main/integrity/review'
import { flushSeals, startSeals } from '../../src/main/integrity/seal'

;(safeStorage as unknown as { on: boolean }).on = true
startSeals(() => undefined)
const { engine, manager } = await import('../world')
// Nunca o programa de verdade, mesmo num computador que o tenha.
pretendTunnel({ program: process.execPath, args: ['-e', ''] })
const webhooks = new Webhooks({ engine, changed: () => undefined, notify: () => undefined, onPort: () => undefined })
await startReview({ agents: manager, engine })

const tried = async (work: () => unknown): Promise<string> => {
  try {
    return `ok:${JSON.stringify(await work())}`
  } catch (err) {
    return (err as Error).message
  }
}
/** O que cada poder está deixando fazer agora. */
const powers = async () => ({
  agents: (await manager.list('p1')).map(({ name, ceo, bypass, preset }) => ({
    name,
    ceo,
    bypass,
    instructions: preset.instructions,
    skills: preset.skills
  })),
  outside: await tried(async () => (await skills.contents('p1', ['fora']))[0].body),
  inside: await tried(async () => (await skills.contents('p1', ['dentro']))[0].body),
  rule: boards.rulesOf('p1', (await boards.get('p1')).columns[0])?.onEnter ?? null,
  mcps: (await mcp.resolvedWhere(async () => true)).map((m) => [m.title, m.kind === 'local' ? m.env : null]),
  changed: [(await connectors.list())[0]?.addressChanged, (await mcp.list())[0]?.addressChanged],
  password: (await connectors.list())[0]?.hasPassword,
  mail: await tried(() => connectors.send('c1', { to: [], subject: '', text: '' })),
  maps: await tools.isConnected('maps'),
  claude: await tried(() => typeof engines.claudeExecutable()),
  run: await tried(() => engine.runNow('a1')),
  save: await tried(async () => (await engine.save((await automations.loadAutomations())[0])).automation.id),
  decide: await tried(() => engine.decide('a2', 'r1', false))
})

const actions: Record<string, (arg: never) => unknown> = {
  async hookOn(file: string) {
    await webhooks.setTunnel('chamadas.exemplo.com.br', file)
    return tried(async () => (await webhooks.turnOn('a2', (await webhooks.content('a2')).print)).key.length)
  },
  hookOff: () => webhooks.turnOff('a2'),
  /** O receptor abre? Só se há algo ligado que valha. */
  async hookOpen() {
    await webhooks.start()
    const open = webhooks.port !== null
    await webhooks.stop()
    return open
  },
  list: listOff,
  powers,
  async accept(kinds: string[]) {
    const out: unknown[] = []
    for (const off of await listOff()) {
      if (kinds.length === 0 || kinds.includes(off.kind)) out.push(await accept(off.key, off.print))
    }
    return out
  },
  async wrong(kind: string) {
    const off = (await listOff()).find((o) => o.kind === kind)!
    return accept(off.key, 'outra coisa')
  },
  async keepOff(kind: string) {
    const off = (await listOff()).find((o) => o.kind === kind)!
    refuse(off.key, off.print)
  },
  async write(text: string) {
    await manager.setPreset('p1', 'dev', { instructions: text })
  },
  async agentWrites(text: string) {
    const { preset } = (await manager.list('p1')).find((c) => c.id === 'dev')!
    return tried(() => manager.change('p1', 'dev', { preset: { ...preset, instructions: text } }))
  },
  /** O dono escreve ao agente: o que ele recebeu, ou por que não foi. */
  async say(text: string) {
    const id = `m${Date.now()}`
    const error = await tried(() => manager.send('p1', 'dev', id, { text }))
    const { live } = await manager.open('p1', 'dev')
    const got = fakeSessions.get(live.sessionId ?? '')?.received.at(-1) ?? null
    if (live.sessionId) await manager.stop(live.sessionId)
    return { error, got }
  },
  settings: () => settings.get('p1'),
  async saveSettings(change: object) {
    return settings.save('p1', { ...(await settings.get('p1')), ...change })
  },
  bypass: (on: boolean) => manager.setBypass('p1', 'dev', on),
  ceo: ([id, on]: [string, boolean]) => manager.setCeo('p1', id, on),
  async host(host: string) {
    const [c] = await connectors.list()
    return tried(() => connectors.upsert({ ...c, host } as never))
  }
}

const out: unknown[] = []
for (const [name, arg] of JSON.parse(process.env.ABERTURA ?? '[]') as [string, never][]) {
  out.push((await actions[name](arg)) ?? null)
}
await history.flush()
await flushSeals()
await new Promise((resolve) => setTimeout(resolve, 50))
await flushSeals()
process.stdout.write(`\n@@${JSON.stringify(out)}`)
process.exit(0)
