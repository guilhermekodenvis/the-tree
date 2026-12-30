// S26: "Permitir as próximas 5" vale para a mensagem que o dono leu e mais 4, de um agente para
// outro, num sentido só. Acaba quando o dono fala com um dos dois, muda um deles ou para todos.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { countTurn, TURNS } from '../src/main/agents/exchange'
import { manager, until, world, type Agent, type World } from './world'

const send = (from: Agent, to: string, message = 'oi'): Promise<string> =>
  from.call('agent_send', { agent_id: to, message })

/** Cartão aberto pelo envio; o dono aperta "Permitir as próximas 5". */
async function pass(dev: Agent, to: string, text = 'a que o dono leu'): Promise<string> {
  const sent = send(dev, to, text)
  const card = await dev.card()
  assert.equal(card.offersNext, true)
  await manager.respond(dev.sessionId, card.id, true, true)
  return sent
}
/** Pede e o dono nega: prova que este envio ainda passa por ele. */
async function asks(from: Agent, to: string): Promise<{ offersNext?: true }> {
  const { card, result } = await from.asks('agent_send', { agent_id: to, message: 'x' }, false)
  await assert.rejects(result, /negou/)
  return card
}
const passes = async (w: World, agent: Agent) => (await manager.open(w.projectId, agent.id)).live.passes

const pair = async () => {
  const w = await world()
  const dev = await w.agent('Dev')
  const ana = await w.agent('Ana')
  for (const one of [dev, ana]) await one.says('pronto')
  return { w, dev, ana }
}

describe('S26: permitir as próximas 5', () => {
  it('a do cartão e mais 4, uma de cada vez; a sexta pede de novo', async () => {
    const { w, dev, ana } = await pair()
    assert.match(await pass(dev, 'Ana'), /entregue|espera/)
    assert.deepEqual((await passes(w, dev)).map((p) => [p.name, p.left]), [['Ana', 4]])
    // Seis no mesmo instante: só quatro saem.
    const six = Array.from({ length: 6 }, (_, i) => send(dev, 'Ana', `n${i}`).then(() => 'saiu', () => 'negada'))
    await until('os dois cartões', async () => (await dev.cards()).length === 2)
    assert.deepEqual(await passes(w, dev), [])
    for (const card of await dev.cards()) await manager.respond(dev.sessionId, card.id, false)
    assert.deepEqual((await Promise.all(six)).filter((r) => r === 'saiu').length, 4)
    // A Ana recebeu com o nome de quem escreveu.
    assert.ok(ana.fake.received.at(-1)?.includes('[Mensagem de "Dev", outro agente'))
    const states = (await dev.items()).flatMap((i) => (i.kind === 'permission' ? [i.state] : []))
    assert.equal(states[0], 'allowed-next')
  })

  it('não vale na volta nem para outro destino, e nenhum outro cartão oferece', async () => {
    const { w, dev, ana } = await pair()
    await w.agent('Bia')
    await pass(dev, 'Ana')
    await asks(ana, 'Dev')
    await asks(dev, 'Bia')
    const { card, result } = await dev.asks('agent_update', { agent_id: 'Bia', name: 'Bela' }, false)
    result.catch(() => undefined)
    assert.equal(card.offersNext, undefined)
    // Pedir "as próximas" num cartão que não oferece permite só aquele.
    const update = dev.call('agent_update', { agent_id: 'Bia', name: 'Bela' })
    await manager.respond(dev.sessionId, (await dev.card()).id, true, true)
    await update
    await asks(dev, 'Bela')
  })

  it('acaba se o dono escrever a um dos dois, mudar um deles, cancelar ou parar todos', async () => {
    const { w, dev, ana } = await pair()
    const ends: Record<string, () => Promise<unknown>> = {
      'escreveu à Ana': () => w.ownerSays(ana, 'oi'),
      'mudou a Ana': () => manager.setPreset(w.projectId, ana.id, { instructions: `i${Math.random()}` }),
      'mudou o Dev': () => manager.setBypass(w.projectId, dev.id, true),
      cancelou: async () => manager.endPasses(w.projectId, dev.id, ana.id),
      'marcou CEO': () => manager.setCeo(w.projectId, ana.id, true),
      'parou todos': () => manager.interruptAll(w.projectId)
    }
    for (const [why, end] of Object.entries(ends)) {
      await ana.says('livre')
      await pass(dev, 'Ana')
      await ana.says('livre')
      assert.equal((await passes(w, dev)).length, 1, why)
      await end()
      assert.deepEqual(await passes(w, dev), [], why)
      await asks(dev, 'Ana')
    }
  })

  it('B4: um card só com texto do dono também encerra; o de um agente, não', async () => {
    const { w, dev, ana } = await pair()
    await pass(dev, 'Ana')
    await ana.says('livre')
    await manager.receive(w.projectId, ana.id, { id: 'x', name: 'Bia', agent: 'claude' } as never, 'oi')
    assert.equal((await passes(w, dev)).length, 1)
    await ana.says('livre')
    await manager.receive(w.projectId, ana.id, undefined, 'Faça o texto.')
    assert.deepEqual(await passes(w, dev), [])
    await asks(dev, 'Ana')
  })

  it('no limite de 10, pergunta com saldo e sem o botão', async () => {
    const { w, dev, ana } = await pair()
    for (let i = 0; i < TURNS - 2; i++) countTurn(w.projectId)
    await pass(dev, 'Ana')
    await send(dev, 'Ana')
    const { card, result } = await dev.asks('agent_send', { agent_id: ana.id, message: 'x' }, false)
    await assert.rejects(result, /negou/)
    assert.match(card.title, /trocaram 10 mensagens/)
    assert.equal(card.offersNext, undefined)
    assert.equal((await passes(w, dev))[0].left, 3)
  })

  it('envio que falha não gasta', async () => {
    const { w, dev, ana } = await pair()
    await pass(dev, 'Ana')
    await ana.says('livre')
    const receive = manager.receive
    manager.receive = () => Promise.reject(new Error('caiu.'))
    await assert.rejects(send(dev, 'Ana'), /não chegou/)
    manager.receive = receive
    assert.equal((await passes(w, dev))[0].left, 4)
  })

  it('não se liga por ferramenta', async () => {
    const { dev } = await pair()
    await assert.rejects(dev.call('agent_send', { agent_id: 'Ana', message: 'x', next: 5 }), /não existe aqui/)
  })
})
