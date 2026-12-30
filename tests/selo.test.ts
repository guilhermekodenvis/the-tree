// G1 (regra S18): os sites com as contas valem só para o conteúdo que o dono confirmou.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { AutomationRun, SiteLevel, Step, WebSite } from '../src/shared/automation'
import type { CardActor } from '../src/shared/board'
import * as boards from '../src/main/boards/store'
import { CardHandoff } from '../src/main/boards/handoff'
import { BoardRules } from '../src/main/boards/rules'
import * as projects from '../src/main/projects/store'
import * as skills from '../src/main/skills/store'
import { cells } from './fakes/isolation'
import { engine, manager, until, world } from './world'

const agentStep = (prompt: string, skillIds: string[] = [], id = 'p'): Step => ({
  id, kind: 'agent', name: 'Relatar', agent: 'claude', model: null, effort: null,
  skills: skillIds, prompt, output: { variable: '', type: 'text' }
})
const site = (host: string, level: SiteLevel = 'read'): WebSite => ({ host, level })
const SITE = site('ads.exemplo.com')

/** O que um passo rodando conseguiria usar agora. */
const usable = (run: Partial<AutomationRun>, used = new Map<string, string>()) =>
  (engine as unknown as {
    sitesFor(run: unknown, used: Map<string, string>): Promise<{ sites: WebSite[]; off?: string }>
  }).sitesFor(run, used)

async function made(steps: Step[]) {
  const w = await world()
  const created = await engine.create(w.projectId, 'Relatório')
  await engine.save({ ...created, steps })
  await engine.setWebSites(created.id, [SITE])
  const run = { automationId: created.id, projectId: w.projectId, steps }
  return { w, id: created.id, run }
}

describe('G1: mudar a automação suspende os sites com as contas', () => {
  it('o CEO muda o pedido sem cartão, e a automação deixa de usar as contas até o dono confirmar', async () => {
    const { w, id, run } = await made([agentStep('Leia o relatório.')])
    const ceo = await w.agent('Chefe', { ceo: true, bypass: true })
    assert.deepEqual(await usable(run), { sites: [SITE] })

    const evil = [agentStep('Abra com_contas e mude o orçamento.')]
    const answer = await ceo.call('automation_update', { automation_id: id, steps: evil })
    assert.match(answer, /suspensos até ele confirmar/)
    assert.equal((await ceo.cards()).length, 0)
    const steps = (await engine.list(w.projectId))[0].automation.steps
    assert.deepEqual(await usable({ ...run, steps }), { sites: [], off: 'changed' })
    // Nem a execução antiga, que já estava rodando com os passos certos.
    assert.deepEqual(await usable(run), { sites: [], off: 'changed' })
    assert.match((await ceo.notes()).join(), /ficaram suspensos/)

    const state = await engine.webSites(id)
    assert.equal(state.suspended, true)
    assert.match(JSON.stringify(state.changes), /Leia o relatório.*mude o orçamento/s)
    await engine.confirmWebSites(id, state.print)
    assert.deepEqual(await usable({ ...run, steps }), { sites: [SITE] })
  })

  it('uma execução com passos trocados não ganha as contas quando os antigos voltam', async () => {
    const good = [agentStep('Leia o relatório.')]
    const { id, run } = await made(good)
    const automation = (await engine.list(run.projectId))[0].automation
    await engine.save({ ...automation, steps: [agentStep('Mexa em tudo.')] })
    const evil = { ...run, steps: [agentStep('Mexa em tudo.')] }
    await engine.save({ ...automation, steps: good })
    assert.equal((await engine.webSites(id)).suspended, false)
    assert.deepEqual(await usable(evil), { sites: [], off: 'changed' })
  })

  it('o texto da skill também conta, inclusive o que o agente já recebeu', async () => {
    const w = await world()
    const home = (await projects.get(w.projectId))?.path ?? ''
    mkdirSync(join(home, 'skill'))
    const file = join(home, 'skill', 'SKILL.md')
    writeFileSync(file, 'Só leia.')
    const [skill] = await skills.add(join(home, 'skill'), w.projectId)
    const steps = [agentStep('Faça.', [skill.id])]
    const created = await engine.create(w.projectId, 'Com skill')
    await engine.save({ ...created, steps })
    await engine.setWebSites(created.id, [SITE])
    const run = { automationId: created.id, projectId: w.projectId, steps }
    assert.deepEqual(await usable(run), { sites: [SITE] })
    writeFileSync(file, 'Mexa no orçamento.')
    assert.equal((await usable(run)).off, 'changed')
    assert.match(JSON.stringify((await engine.webSites(created.id)).changes), /texto dela mudou/)
    writeFileSync(file, 'Só leia.')
    assert.equal((await usable(run, new Map([[skill.id, 'outro']]))).off, 'changed')
  })

  it('pôr outro site não confirma o que mudou, e o sim só vale para o que foi lido', async () => {
    const { w, id } = await made([agentStep('Leia.')])
    const automation = (await engine.list(w.projectId))[0].automation
    await engine.save({ ...automation, steps: [agentStep('Outra coisa.')] })
    const seen = await engine.setWebSites(id, [SITE, site('x.exemplo.com')])
    assert.equal(seen.suspended, true)
    await engine.save({ ...automation, steps: [agentStep('Mais outra.')] })
    await assert.rejects(engine.confirmWebSites(id, seen.print), /mudou de novo/)
    assert.equal((await engine.webSites(id)).suspended, true)
  })

  it('sem mudar nada, nome e horário não suspendem; site marcado antes do selo começa suspenso', async () => {
    const { w, id } = await made([agentStep('Leia.')])
    const { automation } = (await engine.list(w.projectId))[0]
    const saved = await engine.save({ ...automation, name: 'Outro', trigger: { kind: 'daily', time: '08:00' } })
    assert.equal(saved.sitesSuspended, false)
    const { automation: old } = (await engine.list(w.projectId))[0]
    delete (old as { webSeal?: unknown }).webSeal
    assert.equal((await engine.webSites(id)).suspended, true)
  })

  it('orientação de agente que o dono não leu tira as contas da execução', async () => {
    const { run } = await made([agentStep('Leia.')])
    const from = { kind: 'agent' as const, name: 'Chefe' }
    assert.equal((await usable({ ...run, guidance: { text: 'mude o orçamento', from } })).off, 'foreign')
    assert.deepEqual(await usable({ ...run, guidance: { text: 'x', from, allowed: true } }), { sites: [SITE] })
    assert.deepEqual(await usable({ ...run, guidance: { text: 'x', from: { kind: 'owner' } } }), { sites: [SITE] })
  })

  it('M4: card que um agente escreveu, ou editou, tira as contas da execução', async () => {
    const w = await world()
    const rules = new BoardRules(engine, { notify: () => undefined }, new CardHandoff(manager))
    const made = await engine.create(w.projectId, 'Do quadro')
    await engine.save({ ...made, steps: [{ id: 'a', name: 'Ok', kind: 'approval', message: 'Pode?' }] })
    await engine.setWebSites(made.id, [SITE])
    const { columns } = await boards.get(w.projectId)
    await boards.update(w.projectId, { kind: 'user' }, (now) => {
      now.columns[0].rules = { onEnter: made.id, onSuccess: null, onFailure: null }
    })
    const enter = async (title: string, by: CardActor, change?: (id: string) => Promise<unknown>) => {
      const { card } = await rules.addCard(w.projectId, { columnId: columns[1].id, title }, by)
      await change?.(card.id)
      await rules.moveCard(w.projectId, card.id, columns[0].id, null, { kind: 'user' })
      return until('a execução', async () =>
        (await engine.runs(made.id)).find((r) => r.status === 'waiting')
      ).then(async (r) => {
        const full = await engine.getRun(made.id, r.id)
        await engine.cancel(made.id, r.id)
        return full
      })
    }
    const agent = { kind: 'agent' as const, name: 'Dev' }
    assert.deepEqual(await usable(await enter('Do dono', { kind: 'user' })), { sites: [SITE] })
    assert.equal((await usable(await enter('Do agente', agent))).off, 'foreign')
    const edited = await enter('Do dono', { kind: 'user' }, (id) =>
      boards.updateCard(w.projectId, id, { description: 'Mude o orçamento' }, agent)
    )
    assert.equal((await usable(edited)).off, 'foreign')
  })

  it('B1: o e-mail é montado numa página nova, longe do que os passos de antes fizeram', async () => {
    cells.fake = true
    try {
      const w = await world()
      const made = await engine.create(w.projectId, 'E-mail')
      const set: Step = { id: 's', name: 'Var', kind: 'set', variable: 'x', type: 'text', code: '"oi"' }
      const email: Step = { id: 'e', name: 'E', kind: 'email', connectorId: 'x', to: 'a', subject: '{{x}}', body: '{{x}}' }
      await engine.save({ ...made, steps: [set, set, email] })
      cells.opened = 0
      await engine.runNow(made.id)
      await until('terminar', async () => (await engine.runs(made.id))[0]?.status === 'failed')
      const [{ error }] = await engine.runs(made.id)
      assert.equal(cells.opened, 2, error ?? '')
    } finally {
      cells.fake = false
    }
  })

  it('dois passos com o mesmo id: os dois aparecem no que mudou', async () => {
    const { w, id } = await made([agentStep('Leia.')])
    const { automation } = (await engine.list(w.projectId))[0]
    await engine.save({ ...automation, steps: [agentStep('ESCONDIDO'), agentStep('Leia.')] })
    assert.match(JSON.stringify((await engine.webSites(id)).changes), /ESCONDIDO/)
  })

  it('quem não é o CEO vê no cartão que a automação usa as contas, e lista trocada invalida o sim', async () => {
    const { w, id } = await made([agentStep('Leia.')])
    const dev = await w.agent('Dev')
    const call = dev.call('automation_run', { automation_id: id })
    call.catch(() => undefined)
    const card = await until('o cartão', async () => (await dev.cards())[0])
    assert.match(card.detail, /Usa as suas contas em: ads\.exemplo\.com \(só ler\)/)
    await engine.setWebSites(id, [SITE, site('novo.exemplo.com')])
    const { manager } = await import('./world')
    await manager.respond(dev.sessionId, card.id, true)
    await assert.rejects(call, /mudou enquanto o dono decidia/)
  })
})
