// O teste da fuga (regra S20): abre o Electron de verdade, sem janela, e roda os ataques dos seis
// grupos no jeito antigo e no isolamento (fuga/main.ts). `npm run teste:fuga` mostra a tabela.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { it } from 'node:test'
import { promisify } from 'node:util'
import type { Outcome } from './fuga/main'

const run = promisify(execFile)
const require = createRequire(import.meta.url)
const electron = dirname(require.resolve('electron/package.json'))
const program = join(electron, 'dist', 'electron.exe')

it('S20: nada sai do isolamento, e o que é normal continua', { skip: !existsSync(program) }, async () => {
  const dir = mkdtempSync(join(process.env.THE_TREE_TEST_DATA as string, 'fuga-'))
  const rolldown = join(dirname(require.resolve('rolldown/package.json')), 'bin', 'cli.mjs')
  for (const name of ['main', 'sozinho']) {
    await run(process.execPath, [
      rolldown, `tests/fuga/${name}.ts`, '--file', join(dir, `${name}.cjs`),
      '--format', 'cjs', '--platform', 'node', '--external', 'electron'
    ])
  }
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  const data = join(dir, 'dados')
  const log = join(dir, 'rede.json')
  const args = [join(dir, 'main.cjs'), `--user-data-dir=${data}`, `--log-net-log=${log}`]
  const { stderr } = await run(program, args, {
    env,
    // Leva um minuto e meio; com o computador ocupado, bem mais.
    timeout: 900_000,
    maxBuffer: 50_000_000
  })
  if (process.env.FUGA_PASSOS) console.log(stderr)
  const answer = readFileSync(join(data, 'resultado.json'), 'utf8')
  const { secret, results, normal, perExpression, opening } = JSON.parse(answer) as {
    secret: string
    results: Outcome[]
    normal: string[]
    perExpression: number
    opening: number
  }
  // Os nomes que o Chromium consultou: só o de controle, nunca o do ataque.
  const names = readFileSync(log, 'utf8').toLowerCase().match(/[a-z0-9]*isca[a-z0-9]+/g) ?? []
  const asked = new Set(names.map((name) => name.replace(secret.toLowerCase(), '')))
  assert.ok(asked.has('controle'), 'o registro de rede não mediu nada')
  for (const r of results) if (/DNS/.test(r.name)) r.after ||= [...asked].some((name) => name.startsWith('after'))
  if (process.env.MOSTRAR_FUGA) {
    const word = (escaped: boolean): string => (escaped ? 'SAIU' : 'não')
    console.log('| Grupo | Ataque | Antes (node:vm) | Depois (isolamento) |\n|---|---|---|---|')
    for (const r of results) console.log(`| ${r.group} | ${r.name} | ${word(r.before)} | ${word(r.after)} |`)
    for (const r of results) if (r.note) console.log(`${r.name}: ${r.note}`)
    console.log(`Cada expressão: ${perExpression.toFixed(1)} ms. Abrir o isolamento: ${Math.round(opening)} ms.`)
  }
  assert.deepEqual(results.filter((r) => r.after).map((r) => `${r.name}: ${r.note}`), [])
  // Sem isto o teste não provaria nada: os ataques funcionam no jeito antigo.
  for (const group of [1, 2, 3, 4, 6]) {
    assert.ok(results.some((r) => r.group === group && r.before), `grupo ${group} não atacou nada`)
  }
  assert.deepEqual([...new Set(results.map((r) => r.group))], [1, 2, 3, 4, 5, 6])
  assert.deepEqual(normal, [])
})
