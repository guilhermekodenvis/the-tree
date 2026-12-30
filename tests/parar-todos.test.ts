// "Parar todos": só o dono, só o projeto dele, e ninguém volta sozinho.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AutomationEngine } from '../src/main/automations/engine'
import { CardHandoff } from '../src/main/boards/handoff'
import { BoardRules } from '../src/main/boards/rules'
import * as boards from '../src/main/boards/store'
import type { Step } from '../src/shared/automation'
import { claudeAdapter } from './fakes/adapters'
import { engine, manager, toolNames, until, world, type Agent, type World } from './world'

const live = async (w: World, a: Agent) => (await manager.open(w.projectId, a.id)).live

describe('Parar todos', () => {
  it('para quem trabalha e quem espera o dono; os parados e outros projetos ficam', async () => {
    const [w, other] = [await world(), await world()]
    const [a, b, idle] = [await w.agent('Um'), await w.agent('Dois'), await w.agent('Três')]
    const far = await other.agent('Longe')
    await idle.says('pronto')
    const asked = b.call('agent_send', { agent_id: 'Um', message: 'oi' })
    asked.catch(() => undefined)
    const card = await b.card()
    await manager.send(w.projectId, a.id, 'espera-1', { text: 'depois' })

    await manager.interruptAll(w.projectId)
    assert.deepEqual([a, b, idle, far].map((x) => x.fake.interrupted), [1, 1, 0, 0])
    const state = await live(w, a)
    assert.equal(state.status, 'idle')
    assert.ok(state.paused, 'a mensagem em espera fica parada')
    assert.equal(a.fake.received.length, 1)
    await assert.rejects(asked)
    const settled = (await b.items()).find((i) => i.kind === 'permission' && i.id === card.id)
    assert.equal(settled?.kind === 'permission' && settled.state, 'cancelled')
    assert.equal((await live(other, far)).status, 'running')
    // A conversa continua aberta: o dono escreve e ela responde.
    assert.match(await w.ownerSays(b, 'pode seguir'), /pode seguir/)
  })

  it('mensagem ainda a caminho do agente não chega a ele', async () => {
    const w = await world()
    const a = await w.agent('Um', { talking: false })
    const start = claudeAdapter.start
    let go = (): void => undefined
    claudeAdapter.start = async (...args) => {
      await new Promise<void>((resolve) => (go = resolve))
      return start(...args)
    }
    try {
      const sent = manager.send(w.projectId, a.id, 'm-caminho', { text: 'comece' })
      sent.catch(() => undefined)
      await until('o agente começar a iniciar', async () => (await live(w, a)).starting)
      await new Promise((resolve) => setTimeout(resolve, 20))
      await manager.interruptAll(w.projectId)
      go()
      await assert.rejects(sent, /Você parou o agente/)
      const item = (await a.items()).find((i) => i.kind === 'user')
      assert.equal(item?.kind === 'user' && item.unsent?.state, 'failed')
      assert.equal((await live(w, a)).status, 'idle')
    } finally {
      claudeAdapter.start = start
    }
  })

  it('um recado que chega no meio não acorda quem foi parado', async () => {
    const w = await world()
    const [a, b] = [await w.agent('Um'), await w.agent('Dois')]
    const stop = claudeAdapter.interrupt
    let sent = ''
    claudeAdapter.interrupt = async (sessionId) => {
      await stop(sessionId)
      if (sessionId === b.sessionId) {
        // B ainda não parou de todo quando A já está parado.
        sent = await manager.receive(w.projectId, a.id, { id: b.id, name: 'Dois' }, 'acorda')
      }
    }
    try {
      await manager.interruptAll(w.projectId)
    } finally {
      claudeAdapter.interrupt = stop
    }
    assert.equal(sent, 'paused')
    assert.equal(a.fake.received.length, 1)
  })

  const agentStep = { id: 'a', name: 'Passo', kind: 'agent', agent: 'claude', model: null, effort: null, prompt: 'Oi', skills: [], output: { type: 'text', variable: '' } } as unknown as Step
  const approval: Step = { id: 'b', name: 'Ok', kind: 'approval', message: 'Pode?' } as Step

  it('cancela as automações: a que roda, a da fila e a que espera aprovação', async () => {
    const [w, other] = [await world(), await world()]
    const make = async (project: string, step: Step): Promise<string> => {
      const made = await engine.create(project)
      await engine.save({ ...made, steps: [step] })
      return made.id
    }
    const [busy, waits, far] = [await make(w.projectId, agentStep), await make(w.projectId, approval), await make(other.projectId, approval)]
    const status = async (id: string) => (await engine.runs(id)).map((r) => r.status).sort()
    await engine.runNow(busy)
    await until('a primeira rodar', async () => (await status(busy)).includes('running'))
    await engine.runNow(busy)
    for (const id of [waits, far]) await engine.runNow(id)
    await until('as aprovações', async () => (await status(waits))[0] === 'waiting' && (await status(far))[0] === 'waiting')

    await engine.stopProject(w.projectId)
    await until('tudo parar', async () => (await status(busy)).every((s) => s === 'cancelled'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(await status(busy), ['cancelled', 'cancelled'])
    assert.deepEqual(await status(waits), ['cancelled'])
    assert.deepEqual(await status(far), ['waiting'], 'outro projeto continua')
  })

  it('o card de uma automação parada não vai para a coluna que roda outra', async () => {
    const w = await world()
    let pending: Promise<void> = Promise.resolve()
    const own: AutomationEngine = new AutomationEngine({
      changed: () => undefined,
      notify: () => undefined,
      runChanged: (run) => void (pending = pending.then(() => rules.runChanged(run)))
    })
    const rules = new BoardRules(own, { notify: () => undefined }, new CardHandoff(manager))
    const first = await own.create(w.projectId, 'Primeira')
    await own.save({ ...first, steps: [approval] })
    const second = await own.create(w.projectId, 'Segunda')
    await own.save({ ...second, steps: [approval] })
    const board = await boards.get(w.projectId)
    const [a, b] = board.columns
    await boards.update(w.projectId, { kind: 'user' }, (now) => {
      now.columns[0].rules = { onEnter: first.id, onSuccess: null, onFailure: b.id }
      now.columns[1].rules = { onEnter: second.id, onSuccess: null, onFailure: null }
    })
    await rules.addCard(w.projectId, { columnId: a.id, title: 'Card' }, { kind: 'user' })
    await until('esperar aprovação', async () => (await own.runs(first.id))[0]?.status === 'waiting')
    await own.stopProject(w.projectId)
    await pending
    const card = (await boards.get(w.projectId)).cards[0]
    assert.equal(card.columnId, a.id)
    assert.ok(card.history.some((e) => e.kind === 'note' && /Você parou todos/.test(e.text)))
    assert.equal((await own.runs(second.id)).length, 0)
  })

  it('nenhuma ferramenta de agente para outro agente', () => {
    assert.deepEqual(toolNames.filter((n) => /stop|interrupt|halt|parar/.test(n)), [])
  })
})
