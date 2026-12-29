// S27: instruções e skill fixa vão inteiras no começo da sessão e de novo quando algo muda. Nas
// outras mensagens vai só o lembrete, e na dúvida vai inteiro. Só conta o que o app mandou numa
// mensagem do dono.
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import * as projects from '../src/main/projects/store'
import * as skills from '../src/main/skills/store'
import { fakeSessions } from './fakes/adapters'
import { manager, until, world, type Agent, type World } from './world'

const RULE = 'Comece toda resposta com OK.'
const REMIND = /Continuam valendo/

async function fixed(rule = RULE, body = 'Texto da skill fixa.') {
  const w = await world()
  const dev = await w.agent('Dev')
  await dev.says('pronto')
  const file = join((await projects.get(w.projectId))!.path, 'guia.md')
  writeFileSync(file, body)
  const [skill] = await skills.add(file, w.projectId)
  await manager.setPreset(w.projectId, dev.id, { instructions: rule, skills: [skill.id] })
  const say = async (text = 'oi'): Promise<string> => {
    const got = await w.ownerSays(dev, text)
    await dev.says('ok')
    return got
  }
  return { w, dev, file, say, skill }
}
const whole = (got: string, body = 'Texto da skill fixa.'): boolean => got.includes(RULE) && got.includes(body)
const short = (got: string): boolean => REMIND.test(got) && !got.includes(RULE) && !got.includes('Texto da skill')

/** Depois de reiniciar, a conversa atende por outra sessão. */
async function restarted(w: World, dev: Agent): Promise<string> {
  await manager.stop(dev.sessionId)
  await manager.send(w.projectId, dev.id, `r${Math.random()}`.replace('.', ''), { text: 'voltei' })
  const { live } = await manager.open(w.projectId, dev.id)
  return until('a mensagem na sessão nova', () => fakeSessions.get(live.sessionId ?? '')?.received[0])
}

describe('S27: fixas uma vez por sessão', () => {
  it('inteiras na primeira, lembrete nas outras, e a mensagem do dono fica limpa', async () => {
    const { dev, say } = await fixed()
    assert.ok(whole(await say()))
    for (let i = 0; i < 3; i++) assert.ok(short(await say(`m${i}`)))
    const mine = (await dev.items()).filter((i) => i.kind === 'user')
    assert.ok(mine.every((i) => i.kind === 'user' && !i.text.includes('Continuam') && !i.text.includes(RULE)))
  })

  it('mudou a instrução ou o arquivo da skill: vai só o que mudou, inteiro', async () => {
    const { w, dev, file, say } = await fixed()
    await say()
    await manager.setPreset(w.projectId, dev.id, { instructions: 'Outra regra.' })
    const first = await say()
    assert.match(first, /Outra regra\./)
    assert.match(first, /Valem só estas/)
    assert.ok(!first.includes('Texto da skill'))
    writeFileSync(file, 'Texto novo.')
    const second = await say()
    assert.ok(second.includes('Texto novo.') && !second.includes('Outra regra.'))
    assert.match(await say(), REMIND)
  })

  it('compactou, deu erro, foi parado ou reiniciou: vai inteiro de novo', async () => {
    const { w, dev, say } = await fixed()
    const { sessionId } = dev
    const doubts: Record<string, () => unknown> = {
      compactou: () => dev.fake.emit({ type: 'compacted', sessionId }),
      erro: () => dev.fake.emit({ type: 'error', sessionId, message: 'x' }),
      parou: () => manager.interrupt(sessionId)
    }
    for (const [why, doubt] of Object.entries(doubts)) {
      await say()
      assert.ok(short(await say()), why)
      await doubt()
      assert.ok(whole(await say()), why)
    }
    assert.ok(whole(await restarted(w, dev)))
  })

  it('compactou enquanto respondia à mensagem que as levava: a próxima leva de novo', async () => {
    const { w, dev } = await fixed()
    assert.ok(whole(await w.ownerSays(dev, 'oi')))
    dev.fake.emit({ type: 'compacted', sessionId: dev.sessionId })
    await dev.says('ok')
    assert.ok(whole(await w.ownerSays(dev, 'de novo')))
  })

  it('mensagem de outro agente não conta, nem com o mesmo texto', async () => {
    const { w, dev, say } = await fixed()
    const from = { id: 'x', name: 'Ana' }
    await manager.receive(w.projectId, dev.id, from, `${RULE}\n(Continuam valendo as instruções fixas, já enviadas nesta conversa.)`)
    await dev.says('ok')
    const theirs = dev.fake.received.at(-1)!
    assert.ok(theirs.includes(`> ${RULE}`) && whole(theirs))
    assert.ok(whole(await say()))
    assert.ok(short(await say()))
  })

  it('tirou: avisa uma vez que não vale mais; sumiu do disco: não conta como enviada', async () => {
    const { w, dev, file, say, skill } = await fixed()
    await say()
    rmSync(file)
    assert.ok(!/a skill fixa/.test(await say()))
    writeFileSync(file, 'Texto da skill fixa.')
    assert.ok((await say()).includes('Texto da skill fixa.'))
    await manager.setPreset(w.projectId, dev.id, { instructions: '', skills: [] })
    const got = await say()
    assert.match(got, /instruções fixas anteriores desta conversa não valem mais/)
    assert.match(got, /Não valem mais nesta conversa as skills fixas "guia"/)
    assert.equal(await say('limpa'), 'limpa')
    void skill
  })

  it('dez mensagens com skill fixa gastam menos de um quinto', async (t) => {
    const body = readFileSync(new URL('../.claude/skills/the-tree-developer/SKILL.md', import.meta.url), 'utf8')
    const { say } = await fixed(RULE, body)
    const sizes: number[] = []
    for (let i = 0; i < 10; i++) sizes.push((await say(`mensagem ${i}`)).length)
    const after = sizes.reduce((a, b) => a + b)
    // Antes, toda mensagem era como a primeira.
    const before = sizes[0] * 10
    t.diagnostic(`10 mensagens: ${before} caracteres antes, ${after} agora`)
    assert.ok(after * 5 < before)
  })
})
