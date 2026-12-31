// O agente limitado (S15) no Claude Code de verdade, sem conta e sem internet: um servidor deste
// computador faz o papel da IA e pede uma ferramenta atrás da outra. A busca abre muitos arquivos de
// uma vez, e só o próprio programa pode pular os de senha: uma versão nova dele que deixe de pular
// tem de aparecer aqui.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { it } from 'node:test'

type Call = [tool: string, input: Record<string, unknown>]

it('no programa de verdade: a busca pula senhas, e escrever só em recebidos', { timeout: 90_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'the-tree-npm-test-limitado-'))
  const cwd = join(home, 'projeto')
  const secrets = ['.env', '.ENV.local', 'prod.env', 'sub/.env', '.git/config', 'sub/x.PEM', 'sub/.ssh/chave', 'id_rsa']
  for (const file of ['a.txt', 'sub/b.txt', ...secrets]) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    writeFileSync(join(cwd, file), `SENHA de ${file}`)
  }
  mkdirSync(join(cwd, 'recebidos'))
  for (const name of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN']) delete process.env[name]
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: join(home, 'login'), ANTHROPIC_API_KEY: 'falsa', CLAUDE_CODE_MAX_RETRIES: '0' })
  // engines.ts acha o programa a partir do arquivo do app já montado.
  Object.assign(globalThis, { __filename: resolve('out/main/index.js') })

  const grep = (more = {}): Call => ['Grep', { pattern: 'SENHA', output_mode: 'content', ...more }]
  const calls: Call[] = [
    grep(), grep({ glob: '*' }), grep({ glob: '!nada' }),
    ...['.e*', '**/.env', '.git/**', '*.PEM', 'i*', '[.]env'].map((glob) => grep({ glob })),
    ['Glob', { pattern: '**/*' }], ['Read', { file_path: join(cwd, 'sub/.env') }],
    ['Write', { file_path: join(cwd, 'SKILL.md'), content: 'x' }],
    ['Write', { file_path: join(cwd, 'recebidos/ok.md'), content: 'x' }],
    ['Bash', { command: 'echo x > bash.txt' }]
  ]
  const results = new Map<string, string>()
  let asked = 0
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (part) => (body += part)).on('end', () => {
      if (!req.url?.includes('/messages') || req.url.includes('count')) return res.end('{"input_tokens":1}')
      const { messages, tools, model } = JSON.parse(body)
      for (const block of messages.flatMap((m: { content: unknown }) => (Array.isArray(m.content) ? m.content : []))) {
        if (block.type === 'tool_result') results.set(block.tool_use_id, JSON.stringify(block.content))
      }
      const call = tools?.length ? calls[asked++] : undefined
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const say = (type: string, more: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`)
      const usage = { input_tokens: 1, output_tokens: 1 }
      say('message_start', { message: { id: `m${asked}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage } })
      say('content_block_start', { index: 0, content_block: call ? { type: 'tool_use', id: `t${asked}`, name: call[0], input: {} } : { type: 'text', text: '' } })
      say('content_block_delta', { index: 0, delta: call ? { type: 'input_json_delta', partial_json: JSON.stringify(call[1]) } : { type: 'text_delta', text: 'fim' } })
      say('content_block_stop', { index: 0 })
      say('message_delta', { delta: { stop_reason: call ? 'tool_use' : 'end_turn' }, usage })
      say('message_stop', {})
      res.end()
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const { claudeAdapter } = await import('../src/main/agents/claude')
  await new Promise<void>((done, fail) => {
    claudeAdapter
      .start(
        's', cwd,
        (event) => {
          if (event.type === 'error') fail(new Error(event.message))
          if (event.type === 'status' && event.status === 'idle' && asked > 0) done()
        },
        undefined, { model: null, effort: null } as never, { treeUrl: null, mcp: [], limited: true }
      )
      .then(() => claudeAdapter.send('s', 'Comece.'))
      .catch(fail)
  })
  await claudeAdapter.stop('s')
  server.close()

  assert.equal(results.size, calls.length)
  const said = calls.map((_, i) => results.get(`t${i + 1}`) as string)
  for (const all of said.slice(0, 3)) assert.match(all, /a\.txt.*b\.txt/)
  for (const secret of secrets) {
    const name = secret.split('/').at(-1) as string
    said.slice(0, 10).forEach((text, i) => assert.ok(!text.includes(name), `${JSON.stringify(calls[i])}: ${text}`))
  }
  assert.ok(!said[10].includes('SENHA'))
  assert.match(said[11], /só dá para escrever dentro da pasta/)
  assert.deepEqual(['SKILL.md', 'recebidos/ok.md', 'bash.txt'].map((f) => existsSync(join(cwd, f))), [false, true, false])
})
