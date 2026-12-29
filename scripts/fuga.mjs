// Roda só o teste da fuga (regra S20) e mostra a tabela, antes e depois: `npm run teste:fuga`.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const { status } = spawnSync(
  process.execPath,
  [
    '--experimental-transform-types',
    '--disable-warning=ExperimentalWarning',
    '--import',
    './tests/setup.mjs',
    '--test',
    '--test-force-exit',
    'tests/fuga.test.ts'
  ],
  {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, MOSTRAR_FUGA: '1' },
    stdio: 'inherit'
  }
)
process.exit(status ?? 1)
