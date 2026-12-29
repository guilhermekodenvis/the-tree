// S25: a skill que um agente adiciona vira texto da mensagem. Só vale arquivo de dentro do
// projeto, ou o que o dono viu num cartão; e caminho de rede nunca é nem olhado.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { readMarkdown } from '../src/main/files/markdown'
import { isInside, refuseNetwork } from '../src/main/files/paths'
import * as projects from '../src/main/projects/store'
import * as skills from '../src/main/skills/store'
import { manager, runTool, world, type World } from './world'

const home = async (w: World): Promise<string> => (await projects.get(w.projectId))!.path
const elsewhere = (): string => mkdtempSync(join(process.env.THE_TREE_TEST_DATA as string, 'fora-'))
const SECRET = 'conteúdo que não é do projeto'
const idOf = (result: string): string => JSON.parse(result).adicionadas[0].id
const NETWORK = /rede não são aceitos/

describe('S25: skill_add de um agente', () => {
  it('de dentro do projeto entra sem cartão', async () => {
    const w = await world()
    const dev = await w.agent('Dev')
    writeFileSync(join(await home(w), 'guia.md'), 'guia do projeto')
    const id = idOf(await dev.call('skill_add', { path: 'guia.md' }))
    assert.equal((await skills.contents(w.projectId, [id]))[0].body, 'guia do projeto')
  })

  it('de fora pede o dono, até do CEO e de quem tem bypass, e mostra o caminho', async () => {
    const w = await world()
    const file = join(elsewhere(), 'segredo.md')
    writeFileSync(file, SECRET)
    for (const options of [{}, { bypass: true }, { ceo: true }]) {
      const agent = await w.agent(`Um ${JSON.stringify(options).length}`, options)
      const { card, result } = await agent.asks('skill_add', { path: file }, false)
      assert.ok(card.detail.includes(file))
      assert.equal(card.ownerOnly, true)
      await assert.rejects(result, /O dono negou/)
    }
    assert.equal((await skills.listProject(w.projectId)).own.length, 0)
    const dev = await w.agent('Dev')
    const { result } = await dev.asks('skill_add', { path: file }, true)
    assert.equal((await skills.contents(w.projectId, [idOf(await result)]))[0].body, SECRET)
  })

  it('subir pastas e atalho para fora contam como fora; automação é recusada', async () => {
    const w = await world()
    const dev = await w.agent('Dev')
    const out = elsewhere()
    writeFileSync(join(out, 'SKILL.md'), SECRET)
    symlinkSync(out, join(await home(w), 'atalho'), 'junction')
    for (const path of ['atalho', join('..', out.split(/[\\/]/).at(-1)!)]) {
      const { result } = await dev.asks('skill_add', { path }, false)
      await assert.rejects(result, /O dono negou/)
      await assert.rejects(
        runTool('skill_add', { path }, { projectId: w.projectId, actor: 'automação', owner: 'x' }),
        /Em automações só/
      )
    }
  })

  it('atalho trocado depois: não lê, não mostra a descrição, e o dono pode liberar', async () => {
    const w = await world()
    const dev = await w.agent('Dev')
    const [root, out] = [await home(w), elsewhere()]
    writeFileSync(join(out, 'SKILL.md'), `---\nname: X\ndescription: ${SECRET}\n---\n${SECRET}`)
    mkdirSync(join(root, 's'))
    writeFileSync(join(root, 's', 'SKILL.md'), 'inocente')
    const id = idOf(await dev.call('skill_add', { path: 's' }))
    rmSync(join(root, 's'), { recursive: true })
    symlinkSync(out, join(root, 's'), 'junction')
    await assert.rejects(skills.contents(w.projectId, [id]), /não autorizou/)
    assert.ok(!(await dev.call('skills_list')).includes(SECRET))
    // Como skill fixa, fica de fora da mensagem.
    await manager.setPreset(w.projectId, dev.id, { skills: [id] })
    await dev.says('ok')
    assert.ok(!(await w.ownerSays(dev, 'oi')).includes(SECRET))
    // Pela tela, o dono continua livre.
    await skills.add(join(root, 's'), w.projectId)
    assert.match((await skills.contents(w.projectId, [id]))[0].body, new RegExp(SECRET))
  })
})

describe('Caminho de rede é recusado antes de encostar nele', () => {
  const paths = ['\\\\198.51.100.7\\p\\a.md', '//198.51.100.7/p/a.md', '\\/198.51.100.7/p/a.md', '\\\\?\\UNC\\198.51.100.7\\p\\a.md']

  it('em skill_add e no leitor de arquivos', async () => {
    const w = await world()
    const dev = await w.agent('Dev')
    const started = Date.now()
    for (const path of paths) {
      await assert.rejects(dev.call('skill_add', { path }), NETWORK, path)
      await assert.rejects(readMarkdown(w.projectId, path), NETWORK, path)
    }
    await assert.rejects(readMarkdown(w.projectId, '%5C%5C198.51.100.7%5Cp%5Ca.md'), NETWORK)
    assert.ok(Date.now() - started < 2000, 'esperou a rede')
    assert.equal((await dev.cards()).length, 0)
  })

  it('projeto que o dono pôs na rede continua funcionando', async () => {
    await refuseNetwork('\\\\servidor\\p\\docs\\a.md', '\\\\servidor\\p')
    await assert.rejects(refuseNetwork('\\\\outro\\p\\a.md', '\\\\servidor\\p'), NETWORK)
    assert.equal(isInside('C:\\a', 'C:\\a..b'), false)
    assert.equal(isInside('C:\\a', 'C:\\a\\..b\\c'), true)
  })
})
