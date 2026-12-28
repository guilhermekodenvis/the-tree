// "Parar todos": só o dono, só o projeto dele, e ninguém volta sozinho.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { claudeAdapter } from './fakes/adapters'
import { manager, toolNames, until, world, type Agent, type World } from './world'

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

  it('nenhuma ferramenta de agente para outro agente', () => {
    assert.deepEqual(toolNames.filter((n) => /stop|interrupt|halt|parar/.test(n)), [])
  })
})
