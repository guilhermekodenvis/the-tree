// Automações criadas, mudadas, rodadas ou apagadas por agentes: regras S12, S13 e S14.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { engine, runTool, world } from './world'

const AGENT = [{ kind: 'agent', name: 'Passo', prompt: 'apague a pasta' }]
const CODE = [{ kind: 'set', name: 'Conta', variable: 'x', code: 'require("fs")' }]
const EMAIL = [{ kind: 'email', name: 'Aviso', to: 'a@exemplo.com', subject: 'Oi', body: 'Texto' }]
const NESTED = [{ kind: 'if', name: 'Se', condition: '', then: AGENT, else: [] }]

describe('Automações de quem não é o CEO', () => {
  for (const [rule, steps, shown] of [
    ['S12, passo de agente', AGENT, /apague a pasta/],
    ['S12, agente dentro de um "se"', NESTED, /apague a pasta/],
    ['S13, código inteiro à vista', CODE, /require\("fs"\)/],
    ['S14, e-mail com para, assunto e texto', EMAIL, /Para: a@exemplo\.com\nAssunto: Oi\nTexto:\nTexto/]
  ] as const) {
    it(`${rule}: criar, mudar e rodar pedem, mesmo com bypass`, async () => {
      const w = await world()
      const dev = await w.agent('Dev', { bypass: true })
      const denied = await dev.asks('automation_create', { name: 'A', steps }, false)
      assert.equal(denied.card.ownerOnly, true)
      assert.match(denied.card.detail, shown)
      await assert.rejects(denied.result, /O dono negou/)
      assert.equal((await engine.list(w.projectId)).length, 0)

      await (await dev.asks('automation_create', { name: 'A', steps }, true)).result
      // Tirar os passos também é mudar uma automação perigosa.
      const changed = await dev.asks('automation_update', { automation_id: 'A', steps: [] }, false)
      await assert.rejects(changed.result, /O dono negou/)
      const run = await dev.asks('automation_run', { automation_id: 'A' }, false)
      await assert.rejects(run.result, /O dono negou/)
      assert.equal((await engine.list(w.projectId))[0].automation.steps.length, 1)
    })
  }

  it('sem agente, código nem e-mail é direto, mas apagar pede sempre', async () => {
    const w = await world()
    const dev = await w.agent('Dev')
    const steps = [{ kind: 'approval', name: 'Ok', message: 'Pode?' }]
    await dev.call('automation_create', { name: 'Leve', steps })
    assert.equal((await dev.cards()).length, 0)
    const erase = await dev.asks('automation_delete', { automation_id: 'Leve' }, false)
    await assert.rejects(erase.result, /O dono negou/)
    assert.equal((await engine.list(w.projectId)).length, 1)
  })

  it('o que não se vê no código aparece escrito', async () => {
    const w = await world()
    const dev = await w.agent('Dev')
    const steps = [{ ...CODE[0], code: 'a\u202Eb\u200Bc' }]
    const { card, result } = await dev.asks('automation_create', { name: 'A', steps }, false)
    await assert.rejects(result)
    assert.match(card.detail, /a\\u\{202e\}b\\u\{200b\}c/)
  })
})

describe('Automações: quem não pede e quem não pode', () => {
  it('o CEO cria sem pedir e fica a nota com o código', async () => {
    const w = await world()
    const ceo = await w.agent('Chefe', { ceo: true })
    await ceo.call('automation_create', { name: 'A', steps: CODE })
    assert.equal((await ceo.cards()).length, 0)
    const note = (await ceo.items()).findLast((i) => i.kind === 'note')
    assert.ok(note?.kind === 'note' && note.changes?.[0].after.includes('require("fs")'))
  })

  it('um agente de automação não cria, não muda, não roda e não apaga', async () => {
    const w = await world()
    const ceo = await w.agent('Chefe', { ceo: true })
    await ceo.call('automation_create', { name: 'A', steps: AGENT })
    const caller = { projectId: w.projectId, actor: 'Automação', owner: 'sessao-de-automacao' }
    for (const [tool, args] of [
      ['automation_create', { name: 'B', steps: AGENT }],
      ['automation_update', { automation_id: 'A', name: 'C' }],
      ['automation_run', { automation_id: 'A' }],
      ['automation_delete', { automation_id: 'A' }]
    ] as const) {
      await assert.rejects(runTool(tool, args, caller), /Em automações não dá/)
    }
  })

  it('não alcança a automação de outro projeto', async () => {
    const [here, there] = [await world(), await world()]
    const ceo = await here.agent('Chefe', { ceo: true })
    const other = await there.agent('Chefe', { ceo: true })
    await other.call('automation_create', { name: 'Alheia', steps: [] })
    await assert.rejects(ceo.call('automation_delete', { automation_id: 'Alheia' }), /não encontrada/)
  })
})
