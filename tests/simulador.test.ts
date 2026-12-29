// As contas de mentira do navegador (web-sim.ts) só existem na instância de teste.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { build } from 'vite'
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
    assert.doesNotMatch(installed, /simular-contas|contas\.teste|startSimulator/)
  })

  it('só liga com o pedido e a marca do npm run teste, nunca empacotado', () => {
    const on = { [SIM_ENV]: '1' }
    assert.equal(wanted(false, [SIM_ARG], on), true)
    assert.equal(wanted(true, [SIM_ARG], on), false)
    assert.equal(wanted(false, [], on), false)
    assert.equal(wanted(false, [SIM_ARG], {}), false)
    assert.match(readFileSync('scripts/teste.mjs', 'utf8'), new RegExp(`env\\.${SIM_ENV} = '1'`))
  })

  it('o painel pede a conta, e entrar leva a ele', () => {
    assert.equal(answer('painel.teste', '/', false).to, 'http://contas.teste/login')
    const enter = answer('contas.teste', '/entrou', false)
    assert.equal(answer('painel.teste', new URL(enter.to ?? '').pathname, false).cookie?.startsWith('sessao=1'), true)
    assert.match(answer('painel.teste', '/', true).body ?? '', /Publicar/)
  })
})
