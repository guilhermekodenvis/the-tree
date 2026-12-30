// Abre uma segunda instância do The Tree para testar, ao lado da do dono: `npm run teste`.
//
//   npm run teste                                  -> dados em %TEMP%/the-tree-teste, porta 9222
//   npm run teste -- --dados=C:/pasta --porta=9223 -> outra pasta ou outra porta
//   npm run teste -- --sem-watch                   -> editar src/main não reinicia o app
//   npm run teste -- --conta=NOME=valor            -> variável de conta de mentira (pode repetir)
//   npm run teste -- --simular-contas              -> contas de mentira no navegador (web-sim.ts)
//   npm run teste -- --simular-agentes             -> Claude e ChatGPT de mentira (test-sims.ts)
//   npm run teste -- --simular-adiantar            -> relógio adiantado (test-sims.ts)
//   npm run teste -- --simular-tunel               -> chamadas de fora sem internet (test-sims.ts)
//   npm run teste -- --simular-uso=claude:86:65    -> o resto vai para o app como veio
//
// Nunca usa os dados do dono (%APPDATA%/the-tree), e as variáveis de conta de quem abriu não
// passam: rodando dentro de um agente, elas fariam a instância usar a conta errada.
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const OURS = /^--(dados|porta|conta)=|^--sem-watch$/

/** Os valores de uma opção nossa, na ordem. */
const values = (name) =>
  args.filter((a) => a.startsWith(`--${name}=`)).map((a) => a.slice(name.length + 3))

const fail = (message) => {
  console.error(message)
  process.exit(1)
}

const data = resolve(values('dados').at(-1) || join(tmpdir(), 'the-tree-teste'))
const owner = join(process.env.APPDATA ?? '', 'the-tree')
if (args.some((a) => a.startsWith('--user-data-dir'))) {
  fail('Use --dados=<pasta> no lugar de --user-data-dir.')
}
const inside = relative(owner, data)
if (!inside || !/^(\.\.|[a-z]:)/i.test(inside)) {
  fail(`${data} é a pasta de dados do dono. Escolha outra em --dados=<pasta>.`)
}

const port = Number(values('porta').at(-1) ?? 9222)
if (!Number.isInteger(port) || port < 1 || port > 65535) fail('--porta espera um número.')
const free = await new Promise((done) => {
  const probe = createServer()
  probe.once('error', () => done(false))
  probe.listen(port, '127.0.0.1', () => probe.close(() => done(true)))
})
if (!free) fail(`A porta ${port} está ocupada. Feche a outra instância ou use --porta=<outra>.`)

const env = Object.fromEntries(
  Object.entries(process.env).filter(
    // ELECTRON_RUN_AS_NODE faria o Electron abrir como um Node comum, sem janela.
    ([name]) => !/^(ANTHROPIC|CLAUDE|OPENAI|CODEX|GOOGLE|ELECTRON_RUN_AS_NODE)/i.test(name)
  )
)
// Sem esta marca o app recusa as contas de mentira.
env.THE_TREE_TESTE = '1'
for (const pair of values('conta')) {
  const at = pair.indexOf('=')
  if (at < 1) fail('--conta espera NOME=valor.')
  env[pair.slice(0, at)] = pair.slice(at + 1)
}

const packageFile = createRequire(import.meta.url).resolve('electron-vite/package.json')
console.log(`Instância de teste: dados em ${data}, porta ${port}.`)
const child = spawn(
  process.execPath,
  [
    join(dirname(packageFile), 'bin', 'electron-vite.js'),
    'dev',
    ...(args.includes('--sem-watch') ? [] : ['--watch']),
    '--remoteDebuggingPort',
    String(port),
    '--',
    `--user-data-dir=${data}`,
    ...args.filter((a) => !OURS.test(a))
  ],
  { cwd: root, env, stdio: 'inherit' }
)
child.on('exit', (code) => process.exit(code ?? 0))
