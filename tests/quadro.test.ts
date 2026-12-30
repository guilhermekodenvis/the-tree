// Quadro de atividades: quem escreveu cada texto do card (achado P9 da revisão da 0.1.8).
import assert from 'node:assert/strict'
import { it } from 'node:test'
import * as store from '../src/main/boards/store'
import { world } from './world'

const you = { kind: 'user' as const }

it('editar um card guarda quem editou, no histórico e em cada texto', async () => {
  const w = await world()
  const dev = await w.agent('Dev')
  const { id } = (await store.addCard(w.projectId, { title: 'Tarefa', description: 'Do dono' }, you)).card
  const read = async () => (await store.get(w.projectId)).cards.find((c) => c.id === id)!
  assert.deepEqual((await read()).authors, { title: you, description: you })

  await dev.call('card_update', { card_id: id, description: 'Do agente' })
  const agent = { kind: 'agent', name: 'Dev' }
  assert.deepEqual((await read()).authors, { title: you, description: agent })
  const event = (await read()).history.at(-1)!
  assert.deepEqual({ ...event, at: 0 }, { at: 0, kind: 'edited', fields: ['description'], by: agent })

  // Seguidas, da mesma pessoa: uma linha só. De outra pessoa: outra linha.
  await dev.call('card_update', { card_id: id, title: 'Outra' })
  await store.updateCard(w.projectId, id, { description: 'Do dono de novo' }, you)
  const edits = (await read()).history.filter((e) => e.kind === 'edited')
  assert.deepEqual(edits.map((e) => [e.fields, e.by]), [
    [['description', 'title'], agent],
    [['description'], you]
  ])
  // A correção do dono não torna dele o texto do agente (S23); apagar tudo e escrever de novo, sim.
  assert.deepEqual((await read()).authors, { title: agent, description: agent })
  assert.deepEqual((await read()).touched, { description: true })
  await store.updateCard(w.projectId, id, { description: 'Todo do dono', rewritten: true }, you)
  assert.deepEqual((await read()).authors, { title: agent, description: you })
})

it('gravar o mesmo texto não muda o autor nem o histórico', async () => {
  const w = await world()
  const dev = await w.agent('Dev')
  const { card } = await store.addCard(w.projectId, { title: 'Tarefa', description: 'Texto' }, you)
  await dev.call('card_update', { card_id: card.id, title: 'Tarefa', description: 'Texto' })
  const now = (await store.get(w.projectId)).cards.find((c) => c.id === card.id)!
  assert.deepEqual(now.authors, { title: you, description: you })
  assert.equal(now.history.length, 1)
})
