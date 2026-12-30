// As contas de mentira do navegador (web-sim.ts) só existem na instância de teste.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { build } from 'vite'
import { AGENTS_ARG, CLOCK_ARG, TUNNEL_ARG, pretend, shiftClock } from '../src/main/test-sims'
import type { AgentEvent } from '../src/shared/types'
import { answer, SIM_ARG, SIM_ENV, wanted } from '../src/main/tools/web-sim'

/** O processo principal, montado como no `electron-vite build` ou no `dev`. */
async function bundle(mode: 'production' | 'development'): Promise<string> {
  const before = process.env.NODE_ENV
  process.env.NODE_ENV = mode
  try {
    const out = await build({
      configFile: false,
      mode,
      logLevel: 'silent',
      plugins: [
        // Imagens são do electron-vite; aqui só interessa o código.
        { name: 'imagens', enforce: 'pre', resolveId: (id: string) => (id.endsWith('?asset') ? id : null), load: (id: string) => (id.endsWith('?asset') ? 'export default ""' : null) }
      ],
      build: { ssr: 'src/main/index.ts', write: false, minify: false, rollupOptions: { external: /^(?![./]|[A-Za-z]:|\0)/ } }
    })
    const list = Array.isArray(out) ? out : [out]
    return list.flatMap((o) => ('output' in o ? o.output : [])).map((c) => ('code' in c ? c.code : '')).join('\n')
  } finally {
    if (before === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = before
  }
}

describe('Contas de mentira', () => {
  it('o app instalado não traz o simulador; o de teste traz', async () => {
    const [installed, testing] = [await bundle('production'), await bundle('development')]
    assert.ok(installed.includes('browser-profile'), 'o build montou o navegador')
    assert.match(testing, /simular-contas/)
    assert.match(testing, /simular-agentes[\s\S]*simular-adiantar/)
    assert.doesNotMatch(
      installed,
      /simular-contas|contas\.teste|startSimulator|simular-agentes|simular-adiantar|simular-tunel|tunel\.mjs|@@limite|shiftClock/
    )
  })

  it('só liga com o pedido e a marca do npm run teste, nunca empacotado', () => {
    const on = { [SIM_ENV]: '1' }
    assert.equal(wanted(false, [SIM_ARG], on), true)
    assert.equal(wanted(true, [SIM_ARG], on), false)
    assert.equal(wanted(false, [], on), false)
    assert.equal(wanted(false, [SIM_ARG], {}), false)
    for (const arg of [AGENTS_ARG, CLOCK_ARG, TUNNEL_ARG]) {
      assert.equal(wanted(false, [arg], on, arg), true)
      assert.equal(wanted(true, [arg], on, arg), false)
      assert.equal(wanted(false, [arg], {}, arg), false)
    }
    assert.match(readFileSync('scripts/teste.mjs', 'utf8'), new RegExp(`env\\.${SIM_ENV} = '1'`))
  })

  it('o agente de mentira acaba o limite, com e sem hora, e avisa que compactou', async () => {
    const [events, heard]: [AgentEvent[], string[]] = [[], []]
    const agent = pretend('claude', (text) => heard.push(text))
    const start = agent.start as unknown as (id: string, cwd: string, emit: (e: AgentEvent) => void) => Promise<void>
    await start('s', '', (e) => events.push(e))
    const say = async (text: string): Promise<AgentEvent[]> => {
      events.length = 0
      await agent.send('s', text)
      while (!events.some((e) => e.type === 'status' && e.status === 'idle')) await new Promise((r) => setTimeout(r, 50))
      return [...events]
    }
    const limit = (await say('@@limite@@ @@trabalhar:0@@')).find((e) => e.type === 'error')
    assert.ok(limit?.type === 'error' && Math.abs((limit.limit?.resetsAt ?? 0) - Date.now() - 60_000) < 5000)
    const none = (await say('@@limite-sem-hora@@ @@trabalhar:0@@')).find((e) => e.type === 'error')
    assert.ok(none?.type === 'error' && none.limit?.resetsAt === null)
    assert.ok((await say('@@compactar@@ @@trabalhar:0@@')).some((e) => e.type === 'compacted'))
    assert.equal(heard.length, 3)
  })

  it('o relógio adiantado vale para Date.now e new Date, e as datas escritas não mudam', () => {
    const before = Date.now()
    const back = shiftClock(() => 49)
    try {
      assert.ok(Date.now() - before >= 49 * 3_600_000)
      assert.ok(new Date().getTime() - before >= 49 * 3_600_000)
      assert.equal(new Date(0).toISOString(), '1970-01-01T00:00:00.000Z')
      assert.ok(new Date() instanceof Date)
    } finally {
      back()
    }
    assert.ok(Date.now() - before < 60_000)
  })

  it('o painel pede a conta, e entrar leva a ele', () => {
    assert.equal(answer('painel.teste', '/', false).to, 'http://contas.teste/login')
    const enter = answer('contas.teste', '/entrou', false)
    assert.equal(answer('painel.teste', new URL(enter.to ?? '').pathname, false).cookie?.startsWith('sessao=1'), true)
    assert.match(answer('painel.teste', '/', true).body ?? '', /Publicar/)
  })
})
