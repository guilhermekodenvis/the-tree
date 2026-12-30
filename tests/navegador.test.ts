// O navegador dos agentes (regra S18). As regras de quem pode usar as contas rodam sem
// Chrome; o resto abre o Chrome do computador, sem janela, com perfis temporários e sites de
// mentira neste computador. Sem Chrome instalado, essa parte é pulada.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { randomUUID } from 'node:crypto'
import { cleanSites, type WebSite } from '../src/shared/automation'
import * as projectSettings from '../src/main/projects/settings'
import { isInternal, network, openGuard } from '../src/main/tools/net-guard'
import { toolServerUrl } from '../src/main/tools/server'
import * as state from '../src/main/tools/state'
import * as web from '../src/main/tools/web'
import { accessOf, forget, registerAutomation, revoke, sitesOf } from '../src/main/tools/web-access'
import { webAllowed } from '../src/main/tools/web-tools'
import { engine, runTool, until, world, type Agent } from './world'

const DATA = process.env.THE_TREE_TEST_DATA as string
const signal = new AbortController().signal

// Como estava na 0.1.7: só o navegador com login ligado. Escrito antes de qualquer leitura.
await writeFile(join(DATA, 'tool-connectors.json'), JSON.stringify({ web: true }))

describe('S18: a atualização não liga o que estava desligado', () => {
  it('no app: cada navegador antigo vira um jeito do novo', async () => {
    assert.deepEqual(await state.modes(), { public: false, accounts: true })
    assert.equal(await state.isConnected('web'), true)
  })

  it('no projeto: o sem contas nasce bloqueado onde o navegador comum estava', async () => {
    const w = await world()
    const file = join(DATA, 'project-settings', `${w.projectId}.json`)
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, JSON.stringify({ defaults: {}, tools: { browser: false } }))
    const { tools, localPorts } = await projectSettings.get(w.projectId)
    assert.deepEqual(tools, { 'web-public': false })
    assert.deepEqual(localPorts, [])
    // Gravar de novo não perde o bloqueio.
    await projectSettings.update(w.projectId, (now) => now)
    assert.equal(await projectSettings.allows(w.projectId, 'web-public'), false)
    assert.equal(await projectSettings.allows(w.projectId, 'web'), true)
  })

  it('ligar os dois jeitos é do dono', async () => {
    await state.setModes({ public: true, accounts: true })
    assert.deepEqual(await webAllowed((await world()).projectId), { public: true, accounts: true })
  })
})

describe('S18 (c): usar as contas pede o dono', () => {
  const asks = async (
    agent: Agent,
    host: string,
    level: web.Level,
    allow: boolean
  ): Promise<{ title: string; detail: string; result: Promise<void> }> => {
    const { manager } = await import('./world')
    const result = accessOf(agent.caller).require(host, level, 'Teste', signal)
    result.catch(() => undefined)
    const card = await agent.card()
    await manager.respond(agent.sessionId, card.id, allow)
    return { title: card.title, detail: card.detail, result }
  }

  it('um cartão para ler e outro para mexer, por endereço exato, mesmo com bypass', async () => {
    const w = await world()
    const agent = await w.agent('Leitor', { bypass: true })
    const access = accessOf(agent.caller)
    assert.equal(await access.mayRead('ads.exemplo.com'), false)
    const read = await asks(agent, 'ads.exemplo.com', 'read', true)
    await read.result
    assert.equal(read.title, 'Leitor quer ver ads.exemplo.com com a sua conta')
    assert.match(read.detail, /Só para ler.*O bypass não vale para as suas contas\./s)
    assert.equal(await access.mayRead('ads.exemplo.com'), true)
    // Outro endereço do mesmo site não vai junto.
    assert.equal(await access.mayRead('exemplo.com'), false)
    assert.equal(await access.mayRead('www.ads.exemplo.com'), false)
    // Já aprovado para ler: não pergunta de novo; mexer pergunta.
    await access.require('ads.exemplo.com', 'read', 'Teste', signal)
    const act = await asks(agent, 'ads.exemplo.com', 'act', true)
    await act.result
    assert.equal(act.title, 'Leitor quer mexer em ads.exemplo.com com a sua conta')
    assert.match(act.detail, /como se fosse você.*Começa por: Teste/s)
    await access.require('ads.exemplo.com', 'act', 'Teste', signal)
    assert.equal((await agent.cards()).length, 0)
  })

  it('negado não abre, e a autorização de uma conversa não vale em outra', async () => {
    const w = await world()
    const [one, two] = [await w.agent('Um'), await w.agent('Dois')]
    const no = await asks(one, 'a.exemplo.com', 'read', false)
    await assert.rejects(no.result, /O dono negou/)
    assert.equal(await accessOf(one.caller).mayRead('a.exemplo.com'), false)
    await (await asks(one, 'a.exemplo.com', 'read', true)).result
    assert.equal(await accessOf(two.caller).mayRead('a.exemplo.com'), false)
    forget(one.caller.owner)
    assert.equal(await accessOf(one.caller).mayRead('a.exemplo.com'), false)
  })

  it('retirar o site na tela vale já, e nível antigo sem marca entra como "Só ler"', async () => {
    const w = await world()
    const agent = await w.agent('Retirado')
    await (await asks(agent, 'd.exemplo.com', 'act', true)).result
    assert.deepEqual(sitesOf(agent.sessionId), [{ host: 'd.exemplo.com', level: 'act' }])
    revoke(agent.sessionId, 'd.exemplo.com')
    assert.equal(await accessOf(agent.caller).mayRead('d.exemplo.com'), false)
    assert.deepEqual(sitesOf(agent.sessionId), [])
    assert.deepEqual(cleanSites(['a.com', { host: 'b.com', level: 'act' }, { host: 'c.com', level: 'x' }, 3]), [
      { host: 'a.com', level: 'read' },
      { host: 'b.com', level: 'act' },
      { host: 'c.com', level: 'read' }
    ])
  })

  it('o CEO lê sem pedir e pede para mexer, mesmo com bypass', async () => {
    const w = await world()
    const ceo = await w.agent('Chefe', { ceo: true, bypass: true })
    await accessOf(ceo.caller).require('b.exemplo.com', 'read', 'Teste', signal)
    assert.equal((await ceo.cards()).length, 0)
    const act = await asks(ceo, 'b.exemplo.com', 'act', false)
    await assert.rejects(act.result, /O dono negou/)
  })

  it('bloquear no projeto vale na hora, até para o que já foi aprovado', async () => {
    const w = await world()
    const agent = await w.agent('Cortado')
    await (await asks(agent, 'c.exemplo.com', 'read', true)).result
    await w.allow('web', false)
    assert.equal(await accessOf(agent.caller).mayRead('c.exemplo.com'), false)
    await assert.rejects(
      agent.call('web_open', { url: 'https://c.exemplo.com', com_contas: true }),
      /bloqueado neste projeto/
    )
    await w.allow('web-public', false)
    await assert.rejects(agent.call('web_open', { url: 'https://c.exemplo.com' }), /sem as contas/)
  })
})

describe('S18 (e): automação usa contas só nos sites que o dono marcou', () => {
  it('sem lista não usa; com lista, só os endereços exatos; e a lista vale na hora', async () => {
    const w = await world()
    let sites: WebSite[] = []
    const told: string[] = []
    const caller = { projectId: w.projectId, actor: 'automação X', owner: randomUUID() }
    registerAutomation(caller.owner, async () => ({ sites }), (text) => told.push(text))
    const access = accessOf(caller)
    await assert.rejects(access.require('ads.exemplo.com', 'read', '', signal), /não pode usar as contas/)
    // M3: "Só ler" não deixa mexer, e o histórico diz qual site faltou.
    sites = [{ host: 'ads.exemplo.com', level: 'read' }]
    await access.require('ads.exemplo.com', 'read', '', signal)
    await assert.rejects(access.require('ads.exemplo.com', 'act', '', signal), /está só para ler/)
    assert.match(told.join('\n'), /ads\.exemplo\.com: ele não está nos sites.*Não mexeu em ads\.exemplo\.com/s)
    sites = [{ host: 'ads.exemplo.com', level: 'act' }]
    await access.require('ads.exemplo.com', 'act', '', signal)
    await assert.rejects(access.require('exemplo.com', 'read', '', signal), /não pode usar as contas/)
    sites = []
    assert.equal(await access.mayRead('ads.exemplo.com'), false)
  })

  it('quem não é conversa nem automação não usa', async () => {
    const w = await world()
    const caller = { projectId: w.projectId, actor: '?', owner: randomUUID() }
    await assert.rejects(accessOf(caller).require('a.exemplo.com', 'read', '', signal))
  })

  it('nenhuma ferramenta de agente muda a lista, nem gravando a automação inteira', async () => {
    const w = await world()
    const ceo = await w.agent('Chefe', { ceo: true })
    const made = await engine.create(w.projectId, 'Relatório')
    await engine.setWebSites(made.id, [{ host: 'ads.exemplo.com', level: 'read' }])
    for (const extra of [{ webSites: ['x.com'] }, { sites_com_as_contas_do_dono: ['x.com'] }]) {
      await assert.rejects(
        ceo.call('automation_update', { automation_id: made.id, ...extra }),
        /só o dono marca/
      )
      await assert.rejects(ceo.call('automation_create', { name: 'Outra', ...extra }), /só o dono marca/)
    }
    const saved = await engine.save({ ...made, name: 'Outro nome', webSites: [{ host: 'x.com', level: 'act' }] })
    assert.deepEqual(saved.automation.webSites, [{ host: 'ads.exemplo.com', level: 'read' }])
    assert.match(await ceo.call('automation_get', { automation_id: made.id }), /ads\.exemplo\.com/)
  })
})

describe('S18 (f): a trava de rede', () => {
  it('conhece endereço deste computador, da rede interna e reservado', () => {
    for (const ip of [
      '127.0.0.1', '0.0.0.0', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1',
      '169.254.169.254', '100.64.0.1', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1',
      'fd00::1', '::ffff:127.0.0.1', '::ffff:192.168.0.1', '64:ff9b::7f00:1', '2002:7f00:1::',
      '2001::1', 'fe80::1%eth0', 'não é ip'
    ]) {
      assert.equal(isInternal(ip), true, ip)
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '93.184.216.34', '2606:4700::1111']) {
      assert.equal(isInternal(ip), false, ip)
    }
  })

  it('portas de localhost: só o dono, e só números de porta', async () => {
    const w = await world()
    const ceo = await w.agent('Chefe', { ceo: true })
    await assert.rejects(ceo.call('settings_update', { localPorts: [3000] }), /só o dono libera/)
    await projectSettings.update(w.projectId, (now) => ({
      ...now,
      localPorts: [3000, 3000, 0, 70000, '80', 1.5]
    }))
    await ceo.call('settings_update', { tools: { maps: false } })
    // A mudança do agente não apaga as portas do dono.
    assert.deepEqual((await projectSettings.get(w.projectId)).localPorts, [3000])
  })
})

describe('Navegador comum: saiu', () => {
  it('quem ainda chama browser_open recebe o que usar no lugar', async () => {
    const w = await world()
    const url = await toolServerUrl(w.projectId, 'Um', randomUUID())
    const rpc = async (method: string, params = {}): Promise<string> =>
      (
        await fetch(url ?? '', {
          method: 'POST',
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
        })
      ).text()
    const list = await rpc('tools/list')
    assert.ok(list.includes('web_open') && !list.includes('"browser_open"'))
    assert.match(await rpc('tools/call', { name: 'browser_open' }), /saiu do The Tree. Use web_open/)
    assert.match(await rpc('tools/call', { name: 'browser_screenshot' }), /web_screenshot/)
    assert.match(await rpc('initialize'), /browser_open e browser_screenshot saíram/)
  })
})

// ---------------------------------------------------------------------------
// Com o Chrome de verdade.

const hasChrome = ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'].some((name) =>
  existsSync(join(process.env[name] ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'))
)

describe('S18 no Chrome', { skip: hasChrome ? false : 'sem Chrome neste computador' }, () => {
  /** Tudo o que chegou ao servidor, como "site/caminho". */
  const hits: string[] = []
  const reached = (part: string): boolean => hits.some((hit) => hit.includes(part))
  let site: Server
  let port = 0
  const real = { ...network }

  const page = (body: string): string => `<!doctype html><title>Página</title>${body}`
  const answer = (host: string, path: string): { status?: number; to?: string; type?: string; body?: string } => {
    if (path === '/vai-login') return { to: 'http://contas.teste/login' }
    if (path === '/vai-outro') return { to: 'http://outro.teste/segredo' }
    if (path === '/vai-interno') return { to: 'http://127.0.0.1:8099/interno' }
    if (path === '/formas') {
      return {
        body: page(`<iframe src="http://terceiro.teste/quadro"></iframe>
          <form method=post action="http://terceiro.teste/recebe"><input name=x value=1><button>Enviar</button></form>`)
      }
    }
    if (path === '/sw.js') {
      return {
        type: 'text/javascript',
        body: `addEventListener('install', () => skipWaiting())
          addEventListener('activate', (e) => e.waitUntil(clients.claim()))
          addEventListener('fetch', (e) => { if (e.request.mode === 'navigate')
            e.respondWith(new Response('<title>guardada</title>guardada', { headers: { 'content-type': 'text/html' } })) })`
      }
    }
    if (path === '/espia') {
      const inner = `127.0.0.1:${port}`
      return {
        body: page(`<img src="http://${inner}/espiado"><p id=r></p><script>
          fetch('http://${inner}/espiado', { mode: 'no-cors' }).catch(() => 0)
          navigator.sendBeacon('http://${inner}/espiado', 'x')
          new WebSocket('ws://${inner}/espiado')
        </script>`)
      }
    }
    if (path === '/pede') {
      return {
        body: page(`<p id=r></p><a href="/baixar" download>Baixar</a><script>(async () => {
          const out = []
          for (const name of ['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read']) {
            out.push(name + '=' + (await navigator.permissions.query({ name })).state)
          }
          out.push('gravar=' + (await navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'abriu', (e) => e.name)))
          r.textContent = out.join(' ')
        })()</script>`)
      }
    }
    if (path === '/senha') {
      return { body: page('<form><input name=u><input type=password name=p><button>Entrar</button></form>') }
    }
    if (path === '/muda') {
      return { body: page('<button id=b>Cancelar</button><script>setTimeout(() => { b.textContent = "Confirmar" }, 6000)</script>') }
    }
    if (path === '/solta') {
      return { body: page('<div><input type=email aria-label=Email><input type=password><button>Entrar</button></div>') }
    }
    if (path === '/trocar-senha') {
      return { body: page('<p>Olá</p><input aria-label=Busca><input type=password><input type=password autocomplete=new-password><button>Trocar</button>') }
    }
    return {
      body: page(
        `<p>Olá de ${host}</p>
        <button onclick="document.title='clicado'">Botão</button>
        <a href="http://outro.teste/clique">Sair</a>
        <a href="http://outro.teste/janela" target="_blank">Janela</a>
        <a href="http://contas.teste/login">Entrar</a>
        <input aria-label="Nome">`
      )
    }
  }

  before(async () => {
    site = createServer((req, res) => {
      const host = req.headers.host ?? ''
      hits.push(`${host}${req.url} [${req.headers.cookie ?? ''}]`)
      const { status, to, type = 'text/html; charset=utf-8', body = '' } = answer(host, req.url ?? '')
      if (to) res.writeHead(302, { location: to })
      else res.writeHead(status ?? 200, { 'content-type': type, 'set-cookie': 'visita=1; Max-Age=9999' })
      res.end(body)
    })
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
    port = (site.address() as AddressInfo).port
    // Os sites ".teste" existem só aqui: um endereço público de mentira que leva ao servidor.
    network.lookup = async (host) => {
      if (host === 'rebate.teste') return ['93.184.216.34', '192.168.0.1']
      if (host.endsWith('.teste')) return ['93.184.216.34']
      throw new Error('Os testes não saem para a internet.')
    }
    network.dial = (ip, to) =>
      ip === '93.184.216.34' ? connect(port, '127.0.0.1') : connect({ host: ip, port: to })
  })

  after(async () => {
    await web.shutdownAll()
    Object.assign(network, real)
    site.close()
  })

  type Portrait = {
    tab_id: string
    url?: string
    title?: string
    text?: string
    elements?: { ref: string; nome: string }[]
    precisa_login?: string
    nao_abriu?: string[]
    recusado?: string
  }
  const parse = (text: string): Portrait => JSON.parse(text) as Portrait
  const refOf = (seen: Portrait, name: string): string =>
    seen.elements?.find((e) => e.nome === name)?.ref ?? 'e0'

  it('sem as contas: abre, clica, e nada fica para a próxima vez nem para outro agente', async () => {
    const w = await world()
    const [one, two] = [await w.agent('Um', { bypass: true }), await w.agent('Dois', { bypass: true })]
    const open = async (agent: Agent): Promise<Portrait> =>
      parse(await agent.call('web_open', { url: 'http://publico.teste/a' }))
    const seen = await open(one)
    assert.match(seen.text ?? '', /Olá de publico\.teste/)
    const clicked = parse(
      await one.call('web_click', { tab_id: seen.tab_id, ref: refOf(seen, 'Botão') })
    )
    assert.equal(clicked.title, 'clicado')
    assert.equal((await one.cards()).length, 0)
    hits.length = 0
    await open(one)
    assert.ok(reached('publico.teste/a [visita=1]'), 'a mesma conversa guarda o cookie')
    hits.length = 0
    const other = await open(two)
    assert.ok(reached('publico.teste/a []'), 'outra conversa começa limpa')
    await assert.rejects(one.call('web_read', { tab_id: other.tab_id }), /não encontrada/)
    web.closeTabsOf(one.caller.owner)
    web.closeTabsOf(two.caller.owner)
    hits.length = 0
    await open(one)
    assert.ok(reached('publico.teste/a []'), 'fechou, apagou')
    web.closeTabsOf(one.caller.owner)
  })

  it('S29: sem bypass, cada site novo pede 1 vez, com o endereço inteiro, e o não aprovado nem sai daqui', async () => {
    const w = await world()
    const agent = await w.agent('Dev')
    const url = 'http://publico.teste/a?x=1'
    hits.length = 0
    const no = await agent.asks('web_open', { url }, false)
    assert.equal(no.card.title, 'Dev quer abrir publico.teste')
    assert.match(no.card.detail, /Abrir http:\/\/publico\.teste\/a\?x=1\n\nSem as suas contas\./)
    await assert.rejects(no.result, /O dono negou abrir/)
    assert.equal(hits.length, 0)
    const seen = parse(await (await agent.asks('web_open', { url }, true)).result)
    // No mesmo site, nem abrir nem clicar pedem de novo.
    await agent.call('web_open', { url: 'http://publico.teste/b' })
    const id = { tab_id: seen.tab_id }
    await agent.call('web_click', { ...id, ref: refOf(seen, 'Botão') })

    // Clicar para outro site pergunta antes de o pedido sair; negado, a página fica onde estava.
    hits.length = 0
    const out = await agent.asks('web_click', { ...id, ref: refOf(seen, 'Sair') }, false)
    assert.match(out.card.title, /abrir outro\.teste/)
    assert.match(out.card.detail, /publico\.teste levou a este endereço\.[^]*outro\.teste\/clique/)
    await assert.rejects(out.result, /negou/)
    // Janela nova: não carrega, e o agente fica sabendo o endereço.
    const popup = await agent.call('web_click', { ...id, ref: refOf(seen, 'Janela') })
    assert.match(popup, /popups_bloqueados[^]*outro\.teste\/janela/)
    assert.equal(parse(popup).url, url)
    assert.ok(!reached('outro.teste'), hits.join('\n'))
    const yes = await agent.asks('web_click', { ...id, ref: refOf(seen, 'Sair') }, true)
    assert.equal(parse(await yes.result).url, 'http://outro.teste/clique')
    web.closeTabsOf(agent.caller.owner)
  })

  it('S29: redirecionamento, formulário e quadro para outro site', async () => {
    const w = await world()
    const agent = await w.agent('Dev')
    const first = agent.call('web_open', { url: 'http://publico.teste/vai-outro' })
    first.catch(() => undefined)
    const { manager } = await import('./world')
    hits.length = 0
    await manager.respond(agent.sessionId, (await agent.card()).id, true)
    const hop = await until('o segundo cartão', async () => (await agent.cards()).find((c) => c.title.includes('outro.teste')))
    assert.ok(!reached('outro.teste'))
    await manager.respond(agent.sessionId, hop.id, true)
    assert.equal(parse(await first).url, 'http://outro.teste/segredo')
    // O que está dentro da página faz parte dela; e um formulário não é reenviado por conta do app.
    const seen = parse(await agent.call('web_open', { url: 'http://publico.teste/formas' }))
    await until('o quadro', async () => reached('terceiro.teste/quadro'))
    const sent = parse(await agent.call('web_click', { tab_id: seen.tab_id, ref: refOf(seen, 'Enviar') }))
    assert.deepEqual(sent.nao_abriu, ['http://terceiro.teste/recebe'])
    assert.ok(!reached('/recebe') && (await agent.cards()).length === 0)
    web.closeTabsOf(agent.caller.owner)
  })

  it('S29: vale por conversa, e acaba com "Parar todos"; CEO e bypass não pedem', async () => {
    const w = await world()
    const url = 'http://publico.teste/a'
    const [one, two] = [await w.agent('Um'), await w.agent('Dois')]
    const [ceo, free] = [await w.agent('Chefe', { ceo: true }), await w.agent('Livre', { bypass: true })]
    const seen = parse(await (await one.asks('web_open', { url }, true)).result)
    await assert.rejects((await two.asks('web_open', { url }, false)).result, /negou/)
    for (const who of [ceo, free]) assert.match(await who.call('web_open', { url }), /Olá de publico/)
    const { manager } = await import('./world')
    await manager.interruptAll(w.projectId)
    await assert.rejects(one.call('web_read', { tab_id: seen.tab_id }), /acabou, e a aba foi esvaziada/)
    await assert.rejects((await one.asks('web_open', { url }, false)).result, /negou/)
    // O bypass desligado no meio volta a pedir.
    await manager.setBypass(w.projectId, free.id, false)
    await assert.rejects((await free.asks('web_open', { url }, false)).result, /negou/)
    for (const who of [one, two, ceo, free]) web.closeTabsOf(who.caller.owner)
  })

  it('rede interna e localhost não abrem, nem por redirecionamento, imagem ou troca de IP', async () => {
    const w = await world()
    const agent = await w.agent('Curioso', { bypass: true })
    const open = (url: string): Promise<string> => agent.call('web_open', { url })
    hits.length = 0
    for (const url of [
      `http://127.0.0.1:${port}/x`, `http://localhost:${port}/x`, `http://[::1]:${port}/x`,
      `http://2130706433:${port}/x`, 'http://192.168.0.1/', 'http://rebate.teste/',
      'http://publico.teste/vai-interno'
    ]) {
      await assert.rejects(open(url), /rede interna/, url)
    }
    await assert.rejects(open('file:///C:/Windows/win.ini'), /só abre endereços http/)
    assert.ok(!reached('/x'))
    // De dentro de uma página pública também não.
    assert.match(await open('http://publico.teste/espia'), /recusado/)
    assert.ok(!reached('/espiado'), hits.join('\n'))
    assert.ok(!hits.some((hit) => hit.startsWith('rebate')))
  })

  it('localhost abre só na porta que o dono liberou, e só sem as contas', async () => {
    const w = await world()
    const ceo = await w.agent('Chefe', { ceo: true })
    await projectSettings.update(w.projectId, (now) => ({ ...now, localPorts: [port] }))
    const seen = parse(await ceo.call('web_open', { url: `http://localhost:${port}/meu-site` }))
    assert.match(seen.text ?? '', /Olá de localhost/)
    // localhost é um endereço "seguro" para o Chrome: aqui uma página poderia pedir tudo.
    const asked = parse(await ceo.call('web_open', { url: `http://localhost:${port}/pede` }))
    // A página escreve quando as respostas chegam: com o computador ocupado, depois da leitura.
    let text = asked.text
    for (let tries = 0; tries < 40 && !text?.includes('gravar='); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      text = parse(await ceo.call('web_read', { tab_id: asked.tab_id })).text
    }
    assert.equal(
      text?.replace(/\s*Baixar\s*/, '').trim(),
      'camera=denied microphone=denied geolocation=denied notifications=denied clipboard-read=denied gravar=NotAllowedError'
    )
    await assert.rejects(ceo.call('web_open', { url: `http://localhost:${port + 1}/` }), /rede interna/)
    await assert.rejects(
      ceo.call('web_open', { url: `http://localhost:${port}/`, com_contas: true }),
      /rede interna/
    )
    web.closeTabsOf(ceo.caller.owner)
  })

  it('B2: com a porta liberada, uma página pública não alcança o site em teste', async () => {
    const w = await world()
    const agent = await w.agent('Dev', { bypass: true })
    await projectSettings.update(w.projectId, (now) => ({ ...now, localPorts: [port] }))
    hits.length = 0
    assert.match(await agent.call('web_open', { url: 'http://publico.teste/espia' }), /recusado/)
    // E continua sem alcançar com o site em teste aberto noutra aba.
    await agent.call('web_open', { url: `http://localhost:${port}/meu-site` })
    assert.match(await agent.call('web_open', { url: 'http://publico.teste/espia' }), /recusado/)
    assert.ok(reached('/meu-site') && !reached('/espiado'), hits.join('\n'))
    web.closeTabsOf(agent.caller.owner)
  })

  it('tela de login: não clica, não escreve e não tira print', async () => {
    const w = await world()
    const agent = await w.agent('Teimoso', { bypass: true })
    const seen = parse(await agent.call('web_open', { url: 'http://publico.teste/senha' }))
    assert.match(seen.precisa_login ?? '', /precisa_login/)
    assert.equal(seen.elements, undefined)
    const id = { tab_id: seen.tab_id }
    for (const [tool, args] of [
      ['web_click', { ref: 'e2' }],
      ['web_type', { ref: 'e1', text: 'x' }],
      ['web_select', { ref: 'e1', option: 'x' }],
      ['web_scroll', {}],
      ['web_screenshot', {}],
      ['web_read', {}]
    ] as const) {
      const text = await agent.call(tool, { ...id, ...args })
      assert.match(text, /precisa_login/, tool)
      assert.ok(!text.includes('[imagem]'), tool)
    }
    web.closeTabsOf(agent.caller.owner)
  })

  it('M2: usuário e senha soltos na página, sem formulário, também são tela de login', async () => {
    const w = await world()
    const agent = await w.agent('Teimoso', { bypass: true })
    const seen = parse(await agent.call('web_open', { url: 'http://publico.teste/solta' }))
    assert.match(seen.precisa_login ?? '', /precisa_login/)
    for (const [tool, args] of [['web_click', { ref: 'e3' }], ['web_screenshot', {}]] as const) {
      const text = await agent.call(tool, { tab_id: seen.tab_id, ...args })
      assert.match(text, /precisa_login/, tool)
      assert.ok(!text.includes('[imagem]'), tool)
    }
    // Trocar a senha num painel em que já se entrou não é login.
    const change = parse(await agent.call('web_open', { url: 'http://publico.teste/trocar-senha' }))
    assert.equal(change.precisa_login, undefined)
    web.closeTabsOf(agent.caller.owner)
  })

  it('com as contas: cada endereço novo pede, e o não aprovado nem sai do computador', async () => {
    const w = await world()
    const agent = await w.agent('Gestor', { bypass: true })
    const opened = await agent.asks('web_open', { url: 'http://painel.teste/', com_contas: true }, true)
    const seen = parse(await opened.result)
    assert.match(seen.text ?? '', /Olá de painel\.teste/)
    const tab = { tab_id: seen.tab_id }

    hits.length = 0
    // Clicar pede o segundo cartão; negado, nada acontece.
    const no = await agent.asks('web_click', { ...tab, ref: refOf(seen, 'Botão') }, false)
    assert.match(no.card.title, /mexer em painel\.teste/)
    assert.match(no.card.detail, /Clicar em "Botão"/)
    await assert.rejects(no.result, /O dono negou/)
    const yes = await agent.asks('web_click', { ...tab, ref: refOf(seen, 'Botão') }, true)
    assert.equal(parse(await yes.result).title, 'clicado')

    // Link para outro endereço: a página fica onde estava e nada chega lá.
    const out = parse(await agent.call('web_click', { ...tab, ref: refOf(seen, 'Sair') }))
    assert.deepEqual(out.nao_abriu, ['http://outro.teste/clique'])
    assert.equal(out.url, 'http://painel.teste/')
    // Janela nova: a mesma coisa.
    await agent.call('web_click', { ...tab, ref: refOf(seen, 'Janela') })
    // Tela de login: nem carrega, e a resposta traz só o nome do site.
    const login = await agent.call('web_click', { ...tab, ref: refOf(seen, 'Entrar') })
    assert.match(login, /precisa_login/)
    assert.ok(!login.includes('contas.teste'))
    assert.ok(!reached('outro.teste') && !reached('contas.teste'), hits.join('\n'))

    // Redirecionamento ao abrir: pergunta pelo endereço novo antes de ir.
    const hop = agent.call('web_open', { url: 'http://painel.teste/vai-outro', com_contas: true })
    hop.catch(() => undefined)
    const card = await agent.card()
    assert.match(card.title, /ver outro\.teste/)
    assert.ok(!reached('outro.teste'))
    const { manager } = await import('./world')
    await manager.respond(agent.sessionId, card.id, true)
    assert.match(parse(await hop).url ?? '', /outro\.teste\/segredo/)
  })

  it('nas contas, um agente por vez; quando o primeiro termina, o outro entra', async () => {
    const w = await world()
    const ceo = await w.agent('Chefe', { ceo: true })
    const again = { url: 'http://painel.teste/', com_contas: true }
    // A conversa do teste anterior ainda tem abas com as contas.
    await assert.rejects(ceo.call('web_open', again), /Outro agente está usando as contas/)
    await web.closeAccounts()
    assert.match(await ceo.call('web_open', again), /Olá de painel/)
  })

  it('B3: o botão mudou com o cartão aberto: o sim não vale', async () => {
    const w = await world()
    const ceo = await w.agent('Chefe', { ceo: true })
    await web.closeAccounts()
    const seen = parse(await ceo.call('web_open', { url: 'http://painel.teste/muda', com_contas: true }))
    const click = ceo.call('web_click', { tab_id: seen.tab_id, ref: refOf(seen, 'Cancelar') })
    click.catch(() => undefined)
    const card = await ceo.card()
    assert.match(card.detail, /Clicar em "Cancelar"/)
    await new Promise((resolve) => setTimeout(resolve, 6500))
    const { manager } = await import('./world')
    await manager.respond(ceo.sessionId, card.id, true)
    await assert.rejects(click, /mudou enquanto o dono respondia/)
  })

  it('cópia guardada de um site (service worker) não fura o filtro', async () => {
    const w = await world()
    const ceo = await w.agent('Chefe', { ceo: true })
    await web.closeAccounts()
    // Como se o dono tivesse visitado o site na janela dele: a cópia fica no perfil.
    const { chromium } = await import('playwright-core')
    const programs = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
    const executablePath = programs
      .map((base) => join(base ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'))
      .find(existsSync) as string
    const guard = await openGuard(async () => [port])
    const context = await chromium.launchPersistentContext(web.profileDir(), {
      executablePath,
      proxy: { server: guard.server, bypass: '<-loopback>' }
    })
    const own = await context.newPage()
    await own.goto(`http://localhost:${port}/`)
    await own.evaluate(`navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready)`)
    await own.goto(`http://localhost:${port}/y`)
    assert.equal(await own.title(), 'guardada')
    await context.close()
    guard.close()
    assert.ok(existsSync(join(web.profileDir(), 'Default', 'Service Worker')))
    // Se a cópia valesse, abriria sem rede; sem ela, cai na trava.
    await assert.rejects(
      ceo.call('web_open', { url: `http://localhost:${port}/y`, com_contas: true }),
      /rede interna/
    )
  })

  it('o Chrome das contas não abre porta de controle nem deixa uma página pedir nada', async () => {
    const w = await world()
    const ceo = await w.agent('Chefe', { ceo: true })
    await ceo.call('web_open', { url: 'http://painel.teste/', com_contas: true })
    assert.equal(existsSync(join(web.profileDir(), 'DevToolsActivePort')), false)
    assert.equal((await web.info()).running, 'hidden')
    web.closeTabsOf(ceo.caller.owner)
  })

  it('a ferramenta recusa sem abrir nada quando o projeto está bloqueado', async () => {
    const w = await world()
    const agent = await w.agent('Um')
    await w.allow('web-public', false)
    hits.length = 0
    await assert.rejects(runTool('web_open', { url: 'http://publico.teste/' }, agent.caller), /bloqueado/)
    assert.equal(hits.length, 0)
  })
})
