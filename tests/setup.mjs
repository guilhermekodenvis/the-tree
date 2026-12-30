// Prepara o executor de testes do próprio Node (`npm test`), sem pacote a mais: ele já lê
// TypeScript, e só faltam três coisas, que ficam aqui.
// - Os imports do app não têm extensão (quem resolve é o Vite): completa com .ts.
// - `electron` só existe dentro do app: entra um de mentira, com uma pasta de dados temporária.
// - Os agentes de verdade gastariam o limite de uso: entram os de mentira (fakes/adapters.ts).
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Com THE_TREE_TEST_KEEP, a pasta é a de outra "abertura" do app, e quem a criou é que a apaga.
const kept = process.env.THE_TREE_TEST_KEEP
const data = kept ?? mkdtempSync(join(tmpdir(), 'the-tree-npm-test-'))
process.env.THE_TREE_TEST_DATA = data
// O Chrome pode segurar um arquivo da pasta por alguns segundos depois de fechar, e o Windows recusa
// apagar (EPERM). Isso não é uma falha do que foi testado: quem apaga é um processo à parte, que
// insiste por um minuto.
if (!kept) {
  process.on('exit', () => {
    const work = `require('node:fs').rmSync(process.argv[1], { recursive: true, force: true, maxRetries: 60, retryDelay: 100 })`
    spawn(process.execPath, ['-e', work, data], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
  })
}

const fake = (name) => new URL(`./fakes/${name}.ts`, import.meta.url).href
const REPLACED = {
  electron: fake('electron'),
  './claude': fake('adapters'),
  './codex': fake('adapters'),
  './codex-rpc': fake('codex-rpc'),
  './isolation': fake('isolation'),
  // Leria o uso da conta de verdade do dono a cada resposta.
  '../usage/service': fake('usage')
}

registerHooks({
  resolve(specifier, context, next) {
    // Só o manager recebe os agentes de mentira: quem testa claude.ts ou codex.ts lê o de verdade.
    const by = context.parentURL?.split('/').at(-1)
    // O uso e o isolamento também entram nas automações.
    const forced =
      specifier === './codex-rpc'
        ? by === 'codex.ts'
        : specifier === './isolation'
          ? by === 'engine.ts'
          : by === 'manager.ts' || (specifier === '../usage/service' && by === 'agent-run.ts')
    if (specifier === 'electron' || (forced && REPLACED[specifier])) {
      return { url: REPLACED[specifier], shortCircuit: true }
    }
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const base = fileURLToPath(new URL(specifier, context.parentURL))
      for (const end of ['.ts', '/index.ts']) {
        if (existsSync(base + end)) {
          return { ...next(pathToFileURL(base + end).href, context), format: 'module-typescript' }
        }
      }
    }
    return next(specifier, context)
  }
})
