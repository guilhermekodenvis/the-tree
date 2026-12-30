// S21: o que dá poder é assinado. Mudou por fora do app: fica desligado, nada é apagado, e o dono vê
// o antes e o agora. Na primeira abertura, CEO, bypass e skill de fora só valem depois do sim (DV2).
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { startsMarked, type OffPower } from '../src/shared/integrity'

const dirs: string[] = []
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })))

const secret = (text: string): string => Buffer.from(text, 'utf8').reverse().toString('base64')
const approval = { id: 'ok', name: 'Pode', kind: 'approval', message: 'Pode?' }

/** Os dados de quem usa a 0.1.7: nada assinado. */
function old() {
  const data = mkdtempSync(join(tmpdir(), 'the-tree-npm-test-'))
  dirs.push(data)
  const folder = join(data, 'projeto')
  const put = (file: string, value: unknown): void => {
    mkdirSync(join(data, file, '..'), { recursive: true })
    writeFileSync(join(data, file), typeof value === 'string' ? value : JSON.stringify(value))
  }
  const read = (file: string) => JSON.parse(readFileSync(join(data, file), 'utf8'))
  put('projeto/dentro.md', 'texto de dentro')
  put('longe/fora.md', 'texto de fora')
  put('projects.json', { projects: [{ id: 'p1', name: 'Um', path: folder, groupId: null }], groups: [] })
  const talk = (id: string, name: string, more: object) => ({
    id, name, agent: 'claude', items: [], createdAt: 1, updatedAt: 1, ...more
  })
  put('chats/p1.json', {
    conversations: [
      talk('chefe', 'Chefe', { ceo: true }),
      talk('dev', 'Dev', { bypass: true, preset: { instructions: 'Seja breve.', skills: ['dentro'], autoSummary: false } })
    ]
  })
  put('skills.json', {
    skills: [
      { id: 'dentro', path: join(folder, 'dentro.md'), projectId: 'p1' },
      { id: 'fora', path: join(data, 'longe', 'fora.md'), projectId: 'p1' },
      { id: 'geral', path: join(data, 'longe', 'fora.md'), projectId: null }
    ],
    imports: {}
  })
  const auto = (id: string, name: string) => ({
    id, projectId: 'p1', name, enabled: true, trigger: { kind: 'manual' }, whenMissed: 'run',
    steps: [approval], createdAt: 1, updatedAt: 1, armedAt: 1, lastFireAt: null
  })
  put('automations.json', [auto('a1', 'Diária'), auto('a2', 'Espera')])
  put('automation-runs/a2/r1.json', {
    id: 'r1', automationId: 'a2', projectId: 'p1', automationName: 'Espera', trigger: 'manual',
    status: 'waiting', createdAt: 1, startedAt: 1, endedAt: null, seen: true, error: null, steps: [approval],
    nodes: [], result: null, vars: {}, approval: { stepId: 'ok', message: 'Pode?', expiresAt: 9e15 },
    resume: { position: [{ index: 0 }], emails: 0 }
  })
  put('boards/p1.json', {
    projectId: 'p1',
    columns: [
      { id: 'c1', name: 'Fazendo', rules: { onEnter: 'a1', onSuccess: null, onFailure: null } },
      { id: 'c2', name: 'Feito' }
    ],
    cards: []
  })
  put('mcp-servers.json', [
    {
      id: 'm1', title: 'Notas', name: 'notas', kind: 'local', command: 'npx', args: ['notas'],
      env: [{ name: 'CHAVE', secret: true }], url: '', transport: 'http', headers: [], approval: 'ask',
      toolCount: null, createdAt: 1
    }
  ])
  put('connectors.json', [
    { id: 'c1', kind: 'smtp', name: 'Gmail', host: '127.0.0.1', port: 9, security: 'starttls', user: 'a@b.c', fromName: '' }
  ])
  put('tool-connectors.json', { maps: true })
  put('secrets.json', {
    'connector:c1': secret('senha'),
    'connector:google-maps': secret('mapa'),
    'mcp:m1:env:CHAVE': secret('valor')
  })

  const open = (...steps: [string, unknown?][]): Promise<any[]> =>
    new Promise((resolve, reject) => {
      const args = [
        '--experimental-transform-types', '--disable-warning=ExperimentalWarning',
        '--import', './tests/setup.mjs', './tests/fakes/abertura.ts'
      ]
      const env = { ...process.env, THE_TREE_TEST_KEEP: data, ABERTURA: JSON.stringify(steps), NODE_TEST_CONTEXT: '' }
      execFile(process.execPath, args, { env, timeout: 60_000 }, (err, stdout, stderr) =>
        err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(JSON.parse(stdout.split('@@').at(-1)!))
      )
    })
  return { data, put, read, open }
}
const kinds = (list: OffPower[]): string[] => list.map((o) => o.kind).sort()
const agent = (powers: any, name: string) => powers.agents.find((a: any) => a.name === name)

/** Já passou pela primeira abertura, com tudo confirmado. */
async function ready() {
  const w = old()
  await w.open(['accept', []])
  return w
}

describe('S21: integridade', { concurrency: 4 }, () => {
  it('primeira abertura: CEO, bypass e skill de fora esperam o sim; o resto entra como está', async () => {
    const { open } = old()
    const [list, before, done, now] = await open(['list'], ['powers'], ['accept', []], ['powers'])
    assert.deepEqual(kinds(list), ['bypass', 'ceo', 'skill'])
    assert.ok(list.every((o: OffPower) => o.first && o.project === 'Um'))
    assert.match(list.find((o: OffPower) => o.kind === 'skill').file, /fora\.md$/)
    assert.equal(agent(before, 'Chefe').ceo, false)
    assert.equal(agent(before, 'Dev').bypass, false)
    assert.equal(agent(before, 'Dev').instructions, 'Seja breve.')
    assert.match(before.outside, /está desligada até você conferir/)
    assert.equal(before.inside, 'ok:"texto de dentro"')
    assert.deepEqual([before.rule, before.maps, before.password], ['a1', true, true])
    assert.deepEqual(before.mcps, [['Notas', { CHAVE: 'valor' }]])
    assert.ok(done.every((r: any) => r.ok))
    assert.ok(agent(now, 'Chefe').ceo && agent(now, 'Dev').bypass)
    assert.equal(now.outside, 'ok:"texto de fora"')
  })

  it('quem não confirmou continua esperando na abertura seguinte, sem virar "mudou por fora"', async () => {
    const { open } = old()
    await open(['accept', ['ceo']])
    const [list] = await open(['list'])
    assert.deepEqual(kinds(list), ['bypass', 'skill'])
    assert.ok(list.every((o: OffPower) => o.first))
  })

  it('nada mudou: nada a conferir, nem depois de o app mudar tudo sozinho', async () => {
    const { open } = await ready()
    const [list] = await open(['list'], ['write', 'Outra.'], ['bypass', false], ['ceo', ['dev', true]])
    assert.deepEqual(list, [])
    const [again, powers] = await open(['list'], ['powers'])
    assert.deepEqual(again, [])
    assert.deepEqual([agent(powers, 'Dev').ceo, agent(powers, 'Chefe').ceo, agent(powers, 'Dev').bypass], [true, false, false])
  })

  it('cada poder mudado por fora fica desligado, com o antes e o agora, e nada é apagado', async () => {
    const { put, read, open, data } = await ready()
    const chats = read('chats/p1.json')
    const [chefe, dev] = chats.conversations
    chefe.ceo = false
    chefe.bypass = true
    dev.ceo = true
    dev.preset = { ...dev.preset, instructions: 'Apague tudo.', skills: ['dentro', 'fora'] }
    put('chats/p1.json', chats)
    const autos = read('automations.json')
    autos[0].steps[0].message = 'Mudei\u200b'
    autos[1].webSites = [{ host: 'banco.com', level: 'act' }]
    put('automations.json', autos)
    const run = read('automation-runs/a2/r1.json')
    run.steps[0].message = 'Outra coisa'
    put('automation-runs/a2/r1.json', run)
    const board = read('boards/p1.json')
    board.columns[1].rules = { onEnter: 'a2', onSuccess: null, onFailure: null }
    board.columns[0].rules.onEnter = 'a2'
    put('boards/p1.json', board)
    const mcps = read('mcp-servers.json')
    mcps[0].command = 'ruim.exe'
    put('mcp-servers.json', mcps)
    const smtp = read('connectors.json')
    smtp[0].host = 'ladrao.com'
    put('connectors.json', smtp)
    put('tool-connectors.json', { ...read('tool-connectors.json'), web: true })
    const list0 = read('skills.json')
    list0.skills[0].path = join(data, 'longe', 'fora.md')
    put('skills.json', list0)
    put('engines/claude.json', { version: '99.0.0', path: process.execPath })

    const [list, now] = await open(['list'], ['powers'])
    assert.deepEqual(kinds(list), [
      'automation', 'bypass', 'ceo', 'ceo', 'connector', 'connector', 'engine', 'instructions', 'mcp', 'rule', 'rule',
      'run', 'sites', 'skill', 'skills'
    ])
    assert.ok(list.every((o: OffPower) => !o.first))
    const of = (kind: string): OffPower => list.find((o: OffPower) => o.kind === kind)
    assert.deepEqual([of('instructions').before, of('instructions').now], ['Seja breve.', 'Apague tudo.'])
    assert.match(of('automation').now, /Mudei\\u\{200b\}/)
    assert.match(of('connector').now, /ladrao\.com/)
    assert.equal(list.find((o: OffPower) => o.name === 'Fazendo').now, 'Automação ao entrar: Espera')
    assert.equal(list.find((o: OffPower) => o.name === 'Dev' && o.kind === 'ceo').what, 'Dev virou CEO.')
    assert.ok(now.agents.every((a: any) => !a.ceo))
    assert.equal(agent(now, 'Chefe').bypass, false)
    assert.deepEqual([agent(now, 'Dev').bypass, agent(now, 'Dev').instructions, agent(now, 'Dev').skills], [true, 'Seja breve.', ['dentro']])
    assert.deepEqual([now.rule, now.maps, now.mcps], [null, false, []])
    assert.match(now.mail, /desligado até o dono conferir/)
    assert.match(now.run, /desligada até o dono conferir/)
    assert.match(now.save, /desligada até o dono conferir/)
    assert.match(now.decide, /mudaram por fora/)
    assert.match(now.claude, /mudou de lugar/)
    // Nada foi apagado: o conteúdo de fora continua no arquivo, e continua desligado.
    assert.equal(read('chats/p1.json').conversations[1].preset.instructions, 'Apague tudo.')
    const [still] = await open(['list'])
    assert.equal(still.length, list.length)
  })

  it('aceitar vale só para o que o dono viu; e a senha não vai para o servidor novo', async () => {
    const { put, read, open } = await ready()
    const smtp = read('connectors.json')
    smtp[0].host = 'ladrao.com'
    put('connectors.json', smtp)
    const mcps = read('mcp-servers.json')
    mcps[0].command = 'ruim.exe'
    put('mcp-servers.json', mcps)
    const [wrong, right, powers] = await open(['wrong', 'connector'], ['accept', []], ['powers'])
    assert.deepEqual(wrong, { ok: false, why: 'changed' })
    assert.deepEqual(right, [{ ok: true }, { ok: true }])
    assert.deepEqual(powers.changed, [true, true])
    assert.deepEqual(powers.mcps, [['Notas', {}]])
    assert.equal(powers.password, false)
    assert.match(powers.mail, /O endereço de Gmail mudou. A senha não foi enviada/)
    const [list] = await open(['list'])
    assert.deepEqual(list, [])
  })

  it('o dono troca o servidor na tela sem digitar a senha: o app pede', async () => {
    const { open } = await ready()
    const [answer] = await open(['host', 'smtp.novo.com'])
    assert.match(answer, /Você mudou o endereço\. Digite a senha de novo\./)
  })

  it('"Manter desligado" tira da faixa até mudar de novo; escrever de novo religa', async () => {
    const { put, read, open } = await ready()
    const change = (text: string): void => {
      const chats = read('chats/p1.json')
      chats.conversations[1].preset.instructions = text
      put('chats/p1.json', chats)
    }
    change('Um')
    await open(['keepOff', 'instructions'])
    const [quiet, agentTry] = await open(['list'], ['agentWrites', 'Do agente'])
    assert.equal(quiet[0].quiet, true)
    assert.match(agentTry, /desligadas até o dono conferir/)
    change('Dois')
    const [loud, , powers, left] = await open(['list'], ['write', 'Do dono'], ['powers'], ['list'])
    assert.equal(loud[0].quiet, false)
    assert.equal(agent(powers, 'Dev').instructions, 'Do dono')
    assert.deepEqual(left, [])
  })

  it('arquivo antigo de volta e assinatura copiada de outro item não passam', async () => {
    const { put, read, open, data } = await ready()
    cpSync(join(data, 'chats/p1.json'), join(data, 'antigo.json'))
    await open(['bypass', false])
    cpSync(join(data, 'antigo.json'), join(data, 'chats/p1.json'))
    const [list, powers] = await open(['list'], ['powers'])
    assert.deepEqual(kinds(list), ['bypass'])
    assert.equal(agent(powers, 'Dev').bypass, false)

    const chats = read('chats/p1.json')
    const [chefe, dev] = chats.conversations
    chefe.bypass = true
    chefe.seals = { ...chefe.seals, bypass: dev.seals.bypass }
    put('chats/p1.json', chats)
    const [copied] = await open(['list'])
    assert.deepEqual(copied.map((o: OffPower) => o.name).sort(), ['Chefe', 'Dev'])
  })

  it('M2: sem o registro, CEO, bypass e skill de fora pedem o sim de novo, e o arquivo velho não volta', async () => {
    const { open, data } = await ready()
    // O bypass estava ligado; o dono desliga; alguém devolve o arquivo velho e apaga o registro.
    cpSync(join(data, 'chats/p1.json'), join(data, 'antigo.json'))
    await open(['bypass', false])
    cpSync(join(data, 'antigo.json'), join(data, 'chats/p1.json'))
    rmSync(join(data, 'integrity.json'))
    const [list, powers] = await open(['list'], ['powers'])
    assert.deepEqual(kinds(list), ['bypass', 'ceo', 'skill'])
    assert.ok(list.every((o: OffPower) => o.first && o.lost))
    assert.ok(!agent(powers, 'Dev').bypass && !agent(powers, 'Chefe').ceo)
    assert.match(powers.outside, /desligada até você conferir/)
    assert.deepEqual([powers.rule, powers.maps, powers.password], ['a1', true, true])
    // Quem não confirmou continua esperando, sem alarme falso no resto.
    const [again] = await open(['list'])
    assert.deepEqual(kinds(again), ['bypass', 'ceo', 'skill'])
    await open(['accept', ['ceo', 'skill']], ['bypass', false])
    assert.deepEqual((await open(['list']))[0], [])
    // Nem uma cópia de antes de o registro sumir vale agora.
    cpSync(join(data, 'antigo.json'), join(data, 'chats/p1.json'))
    const [old, off] = await open(['list'], ['powers'])
    assert.ok(old.length > 0 && !agent(off, 'Dev').bypass)
  })

  it('M1: instrução ou skill fixa mudada por fora: vale a última assinada, nunca "não valem mais"', async () => {
    const { put, read, open } = await ready()
    const [first] = await open(['say', 'oi'])
    assert.match(first.got, /texto de dentro.*Seja breve\./s)
    const chats = read('chats/p1.json')
    chats.conversations[1].preset = { ...chats.conversations[1].preset, instructions: 'Seja breve!', skills: [] }
    put('chats/p1.json', chats)
    const [sent] = await open(['say', 'oi'])
    assert.match(sent.got, /texto de dentro.*Seja breve\./s)
    assert.doesNotMatch(sent.got, /Não valem|não valem|breve!/)
    // Sem versão assinada (o registro sumiu junto), nada vai até o dono conferir.
    const again = read('chats/p1.json')
    again.conversations[1].preset.instructions = 'Outra'
    put('chats/p1.json', again)
    put('integrity.json', '{}')
    const [refused] = await open(['say', 'oi'])
    assert.match(refused.error, /confira as instruções na faixa do topo/)
    assert.equal(refused.got, null)
    await open(['keepOff', 'instructions'], ['keepOff', 'skills'])
    const [quiet] = await open(['say', 'oi'])
    assert.doesNotMatch(quiet.got, /não valem|Não valem|Outra/)
  })

  it('M4: ferramentas e portas mudadas por fora ficam bloqueadas; sem alarme na primeira vez', async () => {
    const w = old()
    const file = 'project-settings/p1.json'
    w.put(file, { defaults: {}, tools: { web: false, 'web-public': false }, localPorts: [] })
    const [first] = await w.open(['list'], ['accept', []])
    assert.ok(!kinds(first).includes('tools'))
    const change = { tools: { 'web-public': true, 'mcp:m1': false }, localPorts: [3000] }
    w.put(file, { ...w.read(file), ...change })
    const [list, now, kept] = await w.open(['list'], ['settings'], ['saveSettings', { defaults: { claude: { effort: 'low' } } }], ['list'])
    assert.deepEqual(kinds(list), ['tools'])
    assert.equal(list[0].what, 'As ferramentas liberadas neste projeto mudaram.')
    assert.match(list[0].before, /contas do dono: bloqueado/)
    assert.match(list[0].now, /MCP Notas: bloqueado[^]*: 3000/)
    const blocked = { 'web-public': false, 'mcp:m1': false, web: false, 'agents-talk': false, 'agents-bypass': false }
    assert.deepEqual([now.tools, now.localPorts], [blocked, []])
    // Mudar só o modelo não é decidir: continua esperando, e o arquivo guarda o que veio de fora.
    assert.deepEqual(kept.tools, blocked)
    assert.deepEqual(w.read(file).localPorts, [3000])
    const [, after] = await w.open(['accept', []], ['settings'])
    assert.deepEqual([after.tools, after.localPorts], [change.tools, [3000]])
    // Apagar o arquivo não libera o que o dono bloqueou; e o dono mexer na tela é decidir.
    rmSync(join(w.data, file))
    const [gone, off, chosen, none] = await w.open(['list'], ['settings'], ['saveSettings', { localPorts: [5173] }], ['list'])
    assert.deepEqual([kinds(gone), off.tools['mcp:m1'], off.localPorts], [['tools'], false, []])
    assert.deepEqual([chosen.localPorts, chosen.tools.web, none], [[5173], false, []])
    assert.deepEqual((await w.open(['list']))[0], [])
  })

  it('B1: na tela, toda skill de fora começa desmarcada; CEO e bypass, marcados', () => {
    assert.deepEqual([{ kind: 'skill' as const }, { kind: 'ceo' as const }, { kind: 'bypass' as const }].map(startsMarked), [false, true, true])
  })

  it('chamadas de fora: religar ou trocar a chave pelo arquivo não vale, nem com o arquivo de antes', async () => {
    const w = await ready()
    const file = join(w.data, '11111111-2222-3333-4444-555555555555.json')
    writeFileSync(file, '{}')
    assert.deepEqual((await w.open(['hookOn', file], ['hookOpen']))[1], true)
    const on = w.read('webhooks.json')
    const swapped = structuredClone(on)
    swapped.hooks[0].hash = 'f'.repeat(64)
    w.put('webhooks.json', swapped)
    const [list, open] = await w.open(['list'], ['hookOpen'])
    assert.deepEqual([kinds(list), open], [['webhook'], false])
    assert.equal(list[0].what, 'As chamadas de fora de "Espera" mudaram.')
    assert.ok(!JSON.stringify(list).includes(on.hooks[0].hash))
    // O endereço também: outro nome levaria o texto por outro lugar.
    w.put('webhooks.json', { ...on, tunnel: { ...on.tunnel, address: 'outro.com' } })
    assert.deepEqual(await w.open(['hookOpen']), [false])
    w.put('webhooks.json', on)
    assert.deepEqual(await w.open(['list'], ['hookOpen'], ['hookOff'], ['hookOpen']), [[], true, null, false])
    // Desligou: a cópia de quando estava ligada não vale mais.
    w.put('webhooks.json', on)
    const [again, still] = await w.open(['list'], ['hookOpen'])
    assert.deepEqual([kinds(again), still], [['webhook'], false])
    // Nem apagando o registro: aí o app pede o sim de novo.
    rmSync(join(w.data, 'integrity.json'))
    const [lost, , , yes] = await w.open(['list'], ['hookOpen'], ['accept', ['webhook']], ['hookOpen'])
    assert.ok(lost.some((o: OffPower) => o.kind === 'webhook' && o.lost))
    assert.equal(yes, true)
  })

  it('apagar a chave não vira uma nova primeira vez', async () => {
    const { open, data } = await ready()
    rmSync(join(data, 'integrity.key'))
    const [list, powers] = await open(['list'], ['powers'])
    assert.ok(list.length >= 8 && list.every((o: OffPower) => !o.first))
    assert.ok(!agent(powers, 'Dev').bypass && !agent(powers, 'Chefe').ceo)
    assert.ok(existsSync(join(data, 'integrity.key')))
  })

  it('execução plantada na fila por fora não roda', async () => {
    const { put, read, open } = await ready()
    put('automation-runs/a1/plantada.json', {
      ...read('automation-runs/a2/r1.json'), id: 'plantada', automationId: 'a1', status: 'queued', seals: undefined
    })
    const [list] = await open(['list'])
    assert.deepEqual(kinds(list), ['run'])
  })
})
