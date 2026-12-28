// O que os agentes dizem quando algo dá errado: sem segredo de MCP e em português.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { codexAdapter } from '../src/main/agents/codex'
import { redact } from '../src/main/mcp/redact'
import type { ResolvedMcp } from '../src/main/mcp/store'
import type { AgentEvent } from '../src/shared/types'
import { codex } from './fakes/codex-rpc'

const SECRET = 'sk-chave+de/teste="9"'
const LOCAL: ResolvedMcp = {
  id: 'a', title: 'Meu MCP', name: 'meu', approval: 'ask', kind: 'local', command: 'x', args: [], env: { CHAVE: SECRET }
}
const REMOTE: ResolvedMcp = {
  id: 'b', title: 'Remoto', name: 'remoto', approval: 'ask', kind: 'remote', url: 'http://x', transport: 'http',
  headers: { Authorization: 'Bearer token-de-teste' }
}

/** Abre uma conversa com o Codex de mentira e devolve o que chega à tela. */
async function talk(sessionId: string): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  const tools = { treeUrl: null, mcp: [REMOTE] }
  await codexAdapter.start(sessionId, '.', (e) => events.push(e), undefined, { model: null, effort: null }, tools)
  return events
}
const messages = (events: AgentEvent[]): string[] =>
  events.flatMap((e) => (e.type === 'error' || e.type === 'note' ? [e.message] : []))

describe('Segredo de MCP nunca aparece num erro', () => {
  it('nem como veio, nem escapado, nem sem o "Bearer"', () => {
    for (const form of [SECRET, encodeURIComponent(SECRET), JSON.stringify(SECRET)]) {
      const out = redact(`falhou com ${form}!`, [LOCAL, REMOTE])
      assert.match(out, /^falhou com "?•••"?!$/)
    }
    assert.equal(redact('chave token-de-teste recusada', [REMOTE]), 'chave ••• recusada')
  })

  it('o MCP que não iniciou no Codex avisa sem a chave', async () => {
    codex.reply = (method) => {
      if (method === 'thread/start') {
        codex.handlers?.onNotification({
          method: 'mcpServer/startupStatus/updated',
          params: { name: 'meu', status: 'failed', error: `recusou ${SECRET}` }
        })
      }
      return {}
    }
    const events: AgentEvent[] = []
    const tools = { treeUrl: null, mcp: [LOCAL] }
    await codexAdapter.start('s1', '.', (e) => events.push(e), undefined, { model: null, effort: null }, tools)
    const [note] = messages(events)
    assert.match(note, /O MCP Meu MCP não iniciou: recusou •••/)
    assert.ok(!JSON.stringify(events).includes(SECRET))
  })

  it('erro no meio da conversa, no envio, ao iniciar e na queda do programa', async () => {
    codex.reply = () => ({})
    const events = await talk('s2')
    codex.handlers?.onNotification({ method: 'error', params: { error: { message: 'x token-de-teste x' } } })
    codex.reply = () => {
      throw new Error('não token-de-teste')
    }
    await assert.rejects(codexAdapter.send('s2', 'oi'), (err: Error) => !err.message.includes('token-de-teste'))
    await assert.rejects(talk('s3'), (err: Error) => !err.message.includes('token-de-teste'))
    codex.reply = () => ({})
    const fallen = await talk('s4')
    codex.handlers?.onExit(false, 'caiu\ntoken-de-teste')
    assert.equal(messages([...events, ...fallen]).length, 2)
    assert.ok(messages([...events, ...fallen]).every((m) => m.includes('•••')))
  })
})
