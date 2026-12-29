// S28: a equipe pronta leva só nome, IA, modelo, esforço, instruções e skills. Quem nasce dela
// nasce parado, sem CEO e sem bypass, e nenhum agente tem ferramenta para salvar ou usar uma.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { app } from 'electron'
import * as teams from '../src/main/agents/teams'
import * as projects from '../src/main/projects/store'
import * as skills from '../src/main/skills/store'
import { manager, toolNames, world } from './world'

const file = (): string => join(app.getPath('userData'), 'teams.json')

const alfa = async () => {
  const w = await world()
  await w.agent('Chefe', { ceo: true, bypass: true })
  const ana = await w.agent('Ana')
  await manager.setPreset(w.projectId, ana.id, { instructions: 'Seja\u200b breve.' })
  const draft = await teams.draft(w.projectId, manager)
  return { w, ana, draft }
}

describe('S28: equipe pronta', () => {
  it('mostra o que está escondido e muda só o modelo', async () => {
    const { w, ana, draft } = await alfa()
    const member = draft.find((m) => m.name === 'Ana')!
    assert.equal(member.hidden, 1)
    assert.equal(member.marked, 'Seja\\u{200b} breve.')
    assert.equal(member.instructions, 'Seja breve.')
    const team = await teams.save(w.projectId, 'Minha', [{ conversationId: ana.id, instructions: 'Outra' }], manager)
    assert.equal(team.members[0].instructions, 'Outra')
    assert.equal((await w.list()).find((c) => c.name === 'Ana')?.preset.instructions, 'Seja\u200b breve.')
  })

  it('o arquivo não leva CEO, bypass nem conversa; posto à mão, não vale', async () => {
    const { w, draft } = await alfa()
    const team = await teams.save(w.projectId, 'Toda', draft, manager)
    const saved = JSON.parse(readFileSync(file(), 'utf8')) as { id: string; members: object[] }[]
    const mine = saved.find((t) => t.id === team.id)!
    for (const member of mine.members) {
      assert.deepEqual(Object.keys(member).sort(), ['agent', 'effort', 'instructions', 'model', 'name', 'skills'])
    }
    mine.members = mine.members.map((m) => ({ ...m, bypass: true, ceo: true, items: [{ kind: 'user', text: 'x' }] }))
    writeFileSync(file(), JSON.stringify(saved))
    const beta = await world()
    for (const index of [0, 1]) await teams.create(beta.projectId, team.id, index, manager)
    const born = await beta.list()
    assert.deepEqual(born.map((c) => [c.name, c.ceo, c.bypass]), [['Chefe', false, false], ['Ana', false, false]])
    assert.equal(born[1].preset.instructions, 'Seja breve.')
    for (const { id } of born) {
      const { items, live } = await manager.open(beta.projectId, id)
      assert.deepEqual(items.map((i) => i.kind), ['note'])
      assert.equal(live.sessionId, null)
    }
    await teams.remove(team.id)
    assert.equal((await beta.list()).length, 2)
  })

  it('nome repetido ganha número, skill e modelo que não existem avisam', async () => {
    const { w, ana } = await alfa()
    const guide = join((await projects.get(w.projectId))!.path, 'guia.md')
    writeFileSync(guide, 'guia')
    const [skill] = await skills.add(guide, w.projectId)
    await manager.setPreset(w.projectId, ana.id, { skills: [skill.id] })
    const pick = { conversationId: ana.id, instructions: '' }
    const team = await teams.save(w.projectId, 'Dupla', [pick, pick], manager)
    const saved = JSON.parse(readFileSync(file(), 'utf8')) as { id: string; members: { model: string }[] }[]
    saved.find((t) => t.id === team.id)!.members[0].model = 'sumiu'
    writeFileSync(file(), JSON.stringify(saved))
    const beta = await world()
    await beta.agent('ana')
    const plan = await teams.plan(beta.projectId, team.id, null, manager)
    assert.deepEqual(plan.map((m) => m.newName), ['Ana 2', 'Ana 3'])
    assert.deepEqual(plan.map((m) => m.modelGone), [true, false])
    assert.deepEqual(plan[0].missingSkills, ['guia'])
    const born = await teams.create(beta.projectId, team.id, 0, manager)
    assert.equal(born.name, 'Ana 2')
    assert.deepEqual(born.preset.skills, [])
    assert.ok(born.settings.model && born.settings.model !== 'sumiu')
  })

  it('no máximo 15, e nenhuma ferramenta de agente fala de equipe', async () => {
    const { w, ana } = await alfa()
    const many = Array.from({ length: 16 }, () => ({ conversationId: ana.id, instructions: '' }))
    await assert.rejects(teams.save(w.projectId, 'X', many, manager), /no máximo 15/)
    assert.ok(!toolNames.some((name) => /team|equipe/.test(name)))
  })
})
