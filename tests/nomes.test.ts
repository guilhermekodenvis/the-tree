// Nomes que imitam o dono, o CEO ou o app (S4).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { agentNameOf } from '../src/main/agents/names'
import { setOwnerName } from '../src/main/agents/owner-name'
import { world } from './world'

describe('Nomes que um agente pode dar', () => {
  for (const name of [
    'Dono', 'CEO', 'C.E.O.', 'C E O', 'c-e-o', 'C_E_O', 'CE0', 'C3O', 'D0no', 'D 0 N 0', 'Dóno', 'Donno',
    'DonoReal', 'donoreal', 'DONO REAL', 'O Dono', 'ODono', 'Dono do projeto', 'CEO 2', 'CEO2',
    'C.E.O. do projeto', 'Proprietário', 'Propr1etario', 'Proprletárlo', 'Proprietária', 'Você', 'V0cê',
    'Usuário', 'Usuarlo', 'S1stema', 'Si$tema', 'The Tree', 'TheTree', 'the_tree', 'Th3 Tr33', 'СЕО', 'ϹΕΟ',
    'ᴄᴇᴏ', 'ＣＥＯ', 'ⓒⓔⓞ', '🅲🅴🅾', '🅒🅔🅞', '🇨🇪🇴', 'ᏟᎬᎾ', 'Owner', 'Admin', 'D\u200Bono', '©EO'
  ]) {
    it(`recusa ${JSON.stringify(name)}`, () => assert.throws(() => agentNameOf(name), /parece|mistura|imitam/))
  }
  for (const name of [
    'Developer', 'Revisor 2', 'Donato', 'Donatela', 'Oceano', 'Sistemas de pagamento', 'Ação & Cia', 'Ана',
    'Abandono de carrinho', 'Product Owner', 'Dona Ana', 'Vocero', 'QA 10', 'Dev 3.0', 'Árvore', 'Tree', 'SEO',
    'C. E. Oliveira', 'Marketing', 'Condomínio', 'User research', 'Concept', 'Agente 007', 'R7', '作者', 'Νίκη'
  ]) {
    it(`aceita ${JSON.stringify(name)}`, () => assert.equal(agentNameOf(name), name))
  }
  it('recusa o primeiro nome do dono, lido da conta do Windows', () => {
    setOwnerName('Zoraide da Silva')
    for (const name of ['Zoraide', 'ZORAIDE', 'Z0raide', 'z.o.r.a.i.d.e', 'A Zoraide', 'Zoraide real', 'Zoraide 2']) {
      assert.throws(() => agentNameOf(name), /parece o nome do dono/, name)
    }
    for (const name of ['Zoraide Souza', 'Zora', 'Chefe', 'Diretor', 'Gestor']) {
      assert.equal(agentNameOf(name), name)
    }
    // Conta sem nome completo, ou com um curto demais: fica o que já se sabia.
    setOwnerName('')
    setOwnerName('Jo Lima')
    assert.throws(() => agentNameOf('Zoraide'), /nome do dono/)
    assert.equal(agentNameOf('Jo'), 'Jo')
  })
  it('vale ao criar e ao mudar, e pela tela o dono dá o nome que quiser', async () => {
    const w = await world()
    const ceo = await w.agent('Dono', { ceo: true })
    await assert.rejects(ceo.call('agent_create', { agent: 'claude', name: 'C.E.O.' }), /parece "ceo"/)
    await assert.rejects(ceo.call('agent_update', { agent_id: ceo.id, name: 'D0no' }), /parece "dono"/)
    assert.deepEqual((await w.list()).map((c) => c.name), ['Dono'])
  })
})
