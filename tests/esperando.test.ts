// "Esperando você" (M1): o que aparece, em que ordem, e que a lista só leva ao lugar.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { activityList } from '../src/main/agents/activity'
import { since, waitingLabel, waitingRows } from '../src/shared/activity'
import type { AgentQuestion } from '../src/shared/types'
import { engine, until, world } from './world'

describe('Esperando você', () => {
  it('a pergunta entra com tipo e horário, sem o texto dela, e sai ao ser respondida', async () => {
    const w = await world()
    const dev = await w.agent('Dev')
    const questions = [{ id: 'x', question: 'Qual a senha?', secret: true }] as unknown as AgentQuestion[]
    dev.fake.emit({ type: 'status', sessionId: dev.sessionId, status: 'waiting' })
    dev.fake.emit({ type: 'question', sessionId: dev.sessionId, requestId: 'q1', questions })
    const mine = () => waitingRows(activityList().filter((a) => a.projectId === w.projectId), [])
    const { waiting } = mine()
    assert.equal(waiting.length, 1)
    assert.ok(Math.abs(Date.now() - (waiting[0].at ?? 0)) < 5000)
    assert.deepEqual({ ...waiting[0], at: 0 }, {
      key: dev.id, type: 'question', projectId: w.projectId, at: 0,
      conversation: { id: dev.id, item: 'question-q1' }
    })
    assert.doesNotMatch(JSON.stringify(activityList()), /senha/)

    dev.fake.emit({
      type: 'question-resolved', sessionId: dev.sessionId, requestId: 'q1', state: 'answered', answers: {}
    })
    assert.equal(mine().waiting.length, 0)
  })

  it('com dois pedidos abertos, respondido o primeiro, a linha passa a levar ao segundo', async () => {
    const w = await world()
    const dev = await w.agent('Dev')
    const { sessionId } = dev
    const item = () =>
      waitingRows(activityList(), []).waiting.find((r) => r.key === dev.id)?.conversation?.item
    for (const requestId of ['p1', 'p2']) {
      dev.fake.emit({ type: 'permission', sessionId, requestId, title: 'Rodar', detail: 'x' })
    }
    dev.fake.emit({ type: 'status', sessionId, status: 'waiting' })
    assert.equal(item(), 'permission-p1')
    dev.fake.emit({ type: 'permission-resolved', sessionId, requestId: 'p1', state: 'allowed' })
    assert.equal(item(), 'permission-p2')
  })

  it('a aprovação de uma automação entra, e sai quando o dono decide', async () => {
    const w = await world()
    const automation = await engine.create(w.projectId, 'Publicar')
    await engine.save({
      ...automation,
      steps: [{ id: 'a', name: 'Ok?', kind: 'approval', message: 'Publico?' } as never]
    })
    const runId = await engine.runNow(automation.id)
    const mine = async () => (await engine.waiting()).filter((a) => a.projectId === w.projectId)
    const [found] = await until('a aprovação esperar', async () => {
      const list = await mine()
      return list.length > 0 ? list : null
    })
    assert.equal(found.runId, runId)
    assert.equal(found.name, 'Publicar')
    assert.ok(found.at)
    assert.equal(waitingRows([], [found]).waiting[0].type, 'approval')
    await engine.decide(automation.id, runId, true)
    await until('a espera acabar', async () => (await mine()).length === 0)
  })

  it('espera mais antiga primeiro, sem horário no alto; resposta mais recente primeiro', () => {
    const conv = (conversationId: string, at?: number) => ({
      projectId: 'p', conversationId, live: 'waiting' as const, unseen: null,
      wait: { id: 'i', type: 'permission' as const, at }
    })
    const done = (conversationId: string, unseenAt?: number) => ({
      projectId: 'p', conversationId, live: null, unseen: 'new' as const, unseenAt
    })
    const { waiting, answers } = waitingRows(
      [conv('b', 20), conv('a', 10), conv('velha'), done('x', 1), done('y', 2)],
      [{ projectId: 'p', automationId: 'm', runId: 'r', name: 'n', at: 15 }]
    )
    assert.deepEqual(waiting.map((r) => r.key), ['velha', 'a', 'r', 'b'])
    assert.deepEqual(answers.map((r) => r.key), ['y', 'x'])
  })

  it('os textos da etiqueta e do tempo', () => {
    assert.deepEqual(
      [waitingLabel(1, 3), waitingLabel(2, 0), waitingLabel(0, 1), waitingLabel(0, 2), waitingLabel(0, 0)],
      ['1 espera você', '2 esperam você', '1 resposta nova', '2 respostas novas', null]
    )
    const min = 60_000
    assert.deepEqual(
      [0, 59, 61, 60 * 24, 60 * 72].map((m) => since(0, m * min)),
      ['agora', 'há 59 min', 'há 1 h', 'há 1 dia', 'há 3 dias']
    )
  })

  it('a lista não tem como responder, autorizar nem aprovar', () => {
    const file = new URL('../src/renderer/src/components/WaitingForYou.tsx', import.meta.url)
    const calls = readFileSync(file, 'utf8').match(/window\.api[\s\S]*?\w+\(/g) ?? []
    assert.deepEqual(
      calls.map((c) => c.replace(/\s/g, '')),
      ['window.api.automations.waiting(', 'window.api.automations.onChanged(', 'window.api.conversations.list(']
    )
  })
})
