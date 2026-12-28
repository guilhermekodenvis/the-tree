// Fila de mensagens de uma conversa e como os eventos viram itens.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { addUnsent, applyEvent, MAX_WAITING, setQuestion, settleSaved } from '../src/shared/chat'
import type { ChatItem } from '../src/shared/types'
import { manager, until, world, type Agent, type World } from './world'

const waiting = async (w: World, a: Agent): Promise<string[]> =>
  (await manager.open(w.projectId, a.id)).live.waiting.map((m) => m.text)
const send = (w: World, a: Agent, id: string): Promise<string> =>
  manager.send(w.projectId, a.id, id, { text: id })

describe('Mensagens em espera', () => {
  it('com o agente ocupado esperam, até 5, e vão uma de cada vez, na ordem', async () => {
    const w = await world()
    const a = await w.agent('Um')
    for (let i = 1; i <= MAX_WAITING; i++) assert.equal(await send(w, a, `e${i}`), 'waiting')
    assert.equal(await send(w, a, 'e6'), 'full')
    assert.equal(await manager.cancelWaiting(w.projectId, a.id, 'e2'), true)
    await a.says('primeira')
    await until('a próxima ir', () => a.fake.received[1])
    assert.equal(a.fake.received[1], 'e1')
    assert.deepEqual(await waiting(w, a), ['e3', 'e4', 'e5'])
  })

  it('parar ou dar erro segura a espera; "Enviar agora" destrava', async () => {
    const w = await world()
    const a = await w.agent('Um')
    await send(w, a, 'e1')
    await send(w, a, 'e2')
    await manager.interrupt(a.sessionId)
    const { live } = await manager.open(w.projectId, a.id)
    assert.ok(live.paused)
    assert.deepEqual(await waiting(w, a), ['e1', 'e2'])
    await manager.sendWaiting(w.projectId, a.id, 'e2')
    assert.equal(a.fake.received[1], 'e2')
    await a.says('ok')
    await until('a outra ir', () => a.fake.received[2])
    assert.equal(a.fake.received[2], 'e1')
  })

  it('a mesma mensagem não vai duas vezes', async () => {
    const w = await world()
    const a = await w.agent('Um')
    await send(w, a, 'e1')
    await assert.rejects(send(w, a, 'e1'), /já está em espera/)
  })

  it('a fila cheia recusa também a mensagem de outro agente', async () => {
    const w = await world()
    const a = await w.agent('Um')
    const ceo = await w.agent('Chefe', { ceo: true })
    for (let i = 1; i <= MAX_WAITING; i++) await send(w, a, `e${i}`)
    await assert.rejects(ceo.call('agent_send', { agent_id: 'Um', message: 'oi' }), /já tem 5/)
  })
})

describe('Bypass', () => {
  it('aprova o pedido do agente, mas não o cartão que é do dono', async () => {
    const w = await world()
    const dev = await w.agent('Dev', { bypass: true })
    await w.agent('Par')
    const { sessionId } = dev
    dev.fake.emit({ type: 'permission', sessionId, requestId: 'p1', title: 'Rodar', detail: 'x' })
    await until('o bypass aprovar', () => dev.fake.responded[0])
    assert.deepEqual(dev.fake.responded, [{ requestId: 'p1', allow: true }])
    const result = dev.call('agent_send', { agent_id: 'Par', message: 'oi' })
    const card = await dev.card()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal((await dev.cards()).length, 1)
    await manager.respond(sessionId, card.id, false)
    await assert.rejects(result)
  })
})

describe('Itens da conversa', () => {
  it('pedaços do mesmo texto se juntam, mesmo com uma nota no meio', () => {
    const text = (key: string, t: string) => ({ type: 'text', sessionId: 's', key, text: t }) as const
    let items: ChatItem[] = applyEvent([], text('a', 'Olá'))
    items = applyEvent(items, { type: 'note', sessionId: 's', message: 'nota' })
    items = applyEvent(items, text('a', ', mundo'))
    assert.deepEqual(items.map((i) => (i.kind === 'assistant' ? i.text : i.kind)), ['Olá, mundo', 'note'])
  })

  it('"Tentar de novo" não duplica nem troca de quem é a mensagem', () => {
    const draft = { text: 'oi', skills: [], attachments: [] }
    const first = addUnsent([], 'm', { ...draft, from: { id: 'x', name: 'Par' } })
    const again = addUnsent(first, 'm', draft)
    assert.equal(again.length, 1)
    assert.ok(again[0].kind === 'user' && again[0].from?.name === 'Par')
  })

  it('resposta secreta não fica guardada', () => {
    const question: ChatItem = {
      kind: 'question',
      id: 'q',
      state: 'pending',
      questions: [
        { id: 'a', header: '', question: 'Senha?', options: [], multiSelect: false, allowOther: true, secret: true }
      ]
    }
    const [done] = setQuestion([question], 'q', 'answered', { a: ['1234'] })
    assert.ok(done.kind === 'question')
    assert.deepEqual(done.answers, { a: ['•••'] })
  })

  it('ao reabrir, pedido pendente cai e mensagem a caminho fica "Não enviada"', () => {
    const items = settleSaved([
      { kind: 'permission', id: 'p', title: '', detail: '', state: 'pending' },
      ...addUnsent([], 'm', { text: 'oi', skills: [], attachments: [] })
    ])
    assert.ok(items[0].kind === 'permission' && items[0].state === 'cancelled')
    assert.ok(items[1].kind === 'user' && items[1].unsent?.state === 'failed')
  })
})
