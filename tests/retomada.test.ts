// S22: continuar sozinho quando o limite renovar. Só o dono liga; no máximo 2 vezes por mensagem
// dele; a mensagem nunca é reenviada; e nada do dono é respondido no lugar dele.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { app } from 'electron'
import { LimitResume } from '../src/main/agents/limit-resume'
import { countTurn, turnsOver } from '../src/main/agents/exchange'
import { manager, until, world as newWorld, type Agent, type World } from './world'

const MIN = 60_000
// O gerente é um só e continua uma conversa por vez: a de um teste não pode segurar a do próximo.
const worlds: World[] = []
const world = async (): Promise<World> => {
  const w = await newWorld()
  worlds.push(w)
  return w
}
afterEach(async () => {
  for (const { projectId } of worlds.splice(0)) await manager.interruptAll(projectId)
})

const CONTINUE = /Continue de onde parou/

const live = async (w: World, a: Agent) => (await manager.open(w.projectId, a.id)).live
const state = async (w: World, a: Agent): Promise<string | undefined> => (await live(w, a)).resume?.state
const limit = (a: Agent, resetsAt: number | null): void => {
  a.fake.emit({ type: 'error', sessionId: a.sessionId, message: 'limite', limit: { resetsAt } })
  a.fake.emit({ type: 'status', sessionId: a.sessionId, status: 'idle' })
}
/** Confere o relógio logo antes e logo depois da hora, como o app faz de poucos em poucos segundos. */
const pass = async (at: number): Promise<void> => {
  await manager.tickResumes(at - 1000)
  await manager.tickResumes(at + 6000)
}

async function ready(on = true) {
  const w = await world()
  const dev = await w.agent('Dev')
  await dev.says('pronto')
  if (on) await manager.setContinueOnLimit(w.projectId, dev.id, true)
  await w.ownerSays(dev, 'Faça o relatório.')
  return { w, dev }
}
/** Cada teste anda no seu tempo: o relógio do gerente é um só. */
let clock = Date.now()
const soon = async (): Promise<number> => {
  clock += 10 * MIN
  await manager.tickResumes(clock - 20_000)
  return clock
}

describe('S22: continuar quando o limite renovar', () => {
  it('na hora, continua na mesma sessão, e a conversa mostra que foi o app', async () => {
    const { w, dev } = await ready()
    const at = await soon()
    limit(dev, at)
    assert.equal(await state(w, dev), 'scheduled')
    await manager.tickResumes(at - 1000)
    assert.equal(dev.fake.received.length, 2)
    await pass(at)
    assert.equal(dev.fake.received.length, 3)
    assert.match(dev.fake.received[2], CONTINUE)
    assert.match(dev.fake.received[2], /não vale como resposta, decisão nem autorização/)
    assert.ok(!dev.fake.received[2].includes('Faça o relatório'))
    const last = (await dev.items()).findLast((i) => i.kind === 'user')
    assert.ok(last?.kind === 'user' && last.byApp?.n === 1)
  })

  it('no máximo 2 por mensagem do dono; a mensagem seguinte dele começa de novo', async () => {
    const { w, dev } = await ready()
    for (let n = 0; n < 2; n++) {
      const at = await soon()
      limit(dev, at)
      await pass(at)
    }
    const before = dev.fake.received.length
    const at = await soon()
    limit(dev, at)
    await pass(at)
    assert.equal(dev.fake.received.length, before)
    assert.ok((await dev.notes()).some((t) => t.startsWith('Parou de novo no limite.')))
    await w.ownerSays(dev, 'Outra coisa.')
    limit(dev, await soon())
    assert.equal(await state(w, dev), 'scheduled')
  })

  it('o dono parou, escreveu, mudou o agente ou usou "Parar todos": não vai mais', async () => {
    const { w, dev } = await ready()
    const ways: Record<string, () => unknown> = {
      parou: () => manager.answerResume(w.projectId, dev.id, false),
      escreveu: () => w.ownerSays(dev, 'Mudei de ideia.'),
      mudou: () => manager.setPreset(w.projectId, dev.id, { instructions: 'Outra regra.' }),
      'Parar todos': () => manager.interruptAll(w.projectId),
      desligou: () => manager.setContinueOnLimit(w.projectId, dev.id, false)
    }
    for (const [why, way] of Object.entries(ways)) {
      const at = await soon()
      if ((await live(w, dev)).status !== 'running') await w.ownerSays(dev, 'Vai.')
      limit(dev, at)
      assert.equal(await state(w, dev), 'scheduled', why)
      const notes = (await dev.notes()).length
      await way()
      await until(why, async () =>
        (await dev.notes()).slice(notes).includes('Não vai mais continuar sozinho.')
      )
      const before = dev.fake.received.length
      await pass(at)
      assert.equal(dev.fake.received.length, before, why)
    }
  })

  it('chave desligada: com hora oferece, sem hora explica, e nada sai sozinho', async () => {
    const { w, dev } = await ready(false)
    const at = await soon()
    limit(dev, null)
    assert.equal(await state(w, dev), undefined)
    assert.ok((await dev.notes()).some((t) => t.startsWith('O Claude não disse quando renova.')))
    limit(dev, at)
    assert.equal(await state(w, dev), 'offer')
    await manager.setContinueOnLimit(w.projectId, dev.id, true)
    assert.equal(await state(w, dev), 'scheduled')
    await manager.setContinueOnLimit(w.projectId, dev.id, false)
    await w.ownerSays(dev, 'De novo.')
    limit(dev, at)
    await pass(at)
    assert.equal(await state(w, dev), undefined)
  })

  it('com o computador dormindo na hora, pergunta; e só continua com "Continuar"', async () => {
    const { w, dev } = await ready()
    const at = await soon()
    limit(dev, at)
    clock += 60 * MIN
    await manager.tickResumes(clock)
    const { resume } = await live(w, dev)
    assert.ok(resume?.state === 'ask' && resume.why === 'closed')
    await manager.tickResumes(clock + 10_000)
    assert.equal(dev.fake.received.length, 2)
    await manager.answerResume(w.projectId, dev.id, true)
    assert.match(dev.fake.received[2], CONTINUE)
  })

  it('FC10.1: nenhum agente liga a chave, nem o CEO', async () => {
    const { w, dev } = await ready(false)
    const ceo = await w.agent('CEO', { ceo: true })
    for (const who of [dev, ceo]) {
      await assert.rejects(
        who.call('agent_update', { agent_id: dev.id, continueOnLimit: true }),
        /só o dono muda/
      )
    }
    assert.equal((await live(w, dev)).continueOnLimit, false)
  })

  it('FC10.2: fechar e abrir o app não zera a conta, e o que venceu fechado vira pergunta', async () => {
    const { resumes } = manager as unknown as { resumes: LimitResume }
    resumes.start(clock)
    const { dev, w } = await ready()
    const first = await soon()
    limit(dev, first)
    await pass(first)
    const at = await soon()
    limit(dev, at)
    const file = join(app.getPath('userData'), 'limit-resume.json')
    // Ler enquanto o app grava faria o Windows recusar a troca do arquivo.
    await resumes.flush()
    const saved = JSON.parse(readFileSync(file, 'utf8'))[dev.id]
    assert.equal(saved.tries, 1)
    assert.equal(saved.resume.at, at)
    const went: number[] = []
    const again = new LimitResume({
      changed: () => undefined,
      note: () => undefined,
      working: () => false,
      turnsOver: async () => false,
      go: async (_p, _i, n) => void went.push(n)
    })
    again.start(at + MIN)
    const resume = again.stateOf(dev.id)
    assert.ok(resume?.state === 'ask' && resume.why === 'closed')
    await again.accept(w.projectId, dev.id)
    assert.deepEqual(went, [2])
    again.hit(w.projectId, dev.id, at + 5 * MIN, 'Claude', at + MIN)
    assert.equal(again.stateOf(dev.id), null)
    await again.flush()
  })

  it('FC10.3: com um cartão aberto, espera o dono', async () => {
    const { w, dev } = await ready()
    const at = await soon()
    dev.fake.emit({
      type: 'permission',
      sessionId: dev.sessionId,
      requestId: 'p1',
      title: 'Rodar',
      detail: 'npm test'
    })
    limit(dev, at)
    assert.equal(await state(w, dev), undefined)
    assert.equal(dev.fake.responded.length, 0)
  })

  it('FC10.4: a retomada de mensagem de agente não zera a conta, e no fim dela pergunta', async () => {
    const { w, dev } = await ready()
    const ana = await w.agent('Ana')
    await ana.says('pronta')
    await manager.setContinueOnLimit(w.projectId, ana.id, true)
    const { result } = await dev.asks('agent_send', { agent_id: ana.id, message: 'Revise.' }, true)
    await result
    await until('a mensagem do Dev', () => ana.fake.received[1])
    for (let i = 0; i < 20 && !turnsOver(w.projectId); i++) countTurn(w.projectId)
    const at = await soon()
    limit(ana, at)
    await pass(at)
    const { resume } = await live(w, ana)
    assert.ok(resume?.state === 'ask' && resume.why === 'turns')
    assert.equal(ana.fake.received.length, 2)
    assert.ok(turnsOver(w.projectId))
  })

  it('no CEO, a retomada não leva relato novo', async () => {
    const w = await world()
    const ceo = await w.agent('CEO', { ceo: true })
    const dev = await w.agent('Dev')
    await manager.setContinueOnLimit(w.projectId, ceo.id, true)
    const at = await soon()
    limit(ceo, at)
    await dev.says('terminei a tarefa')
    await pass(at)
    const got = ceo.fake.received.at(-1) ?? ''
    assert.match(got, CONTINUE)
    assert.ok(!got.includes('Dev'))
  })

  it('vários na mesma hora: um por vez, na ordem em que pararam', async () => {
    const { w, dev } = await ready()
    const ana = await w.agent('Ana')
    await manager.setContinueOnLimit(w.projectId, ana.id, true)
    const at = await soon()
    limit(dev, at)
    await new Promise((r) => setTimeout(r, 5))
    limit(ana, at)
    await pass(at)
    assert.equal(dev.fake.received.length, 3)
    assert.equal(ana.fake.received.length, 1)
    await dev.says('continuei')
    await manager.tickResumes(at + 12_000)
    assert.match(ana.fake.received[1], CONTINUE)
  })
})
