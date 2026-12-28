// O que os agentes dizem quando algo dá errado: sem segredo de MCP e em português.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { codexAdapter } from '../src/main/agents/codex'
import { redact } from '../src/main/mcp/redact'
import { agentErrorText, type AgentFailure } from '../src/shared/agent-errors'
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

describe('Erros dos agentes em português', () => {
  const claude = (failure: AgentFailure): string => agentErrorText('claude', failure)
  for (const [failure, expected] of [
    [{ code: 'authentication_failed' }, /não aceitou a conta.*Modelos de IA/],
    [{ code: 'overloaded', text: 'API Error: 529 {"type":"error"}' }, /está cheio agora/],
    [{ code: 'server_error', text: 'API Error: 500 Internal server error' }, /falhou do lado deles/],
    [{ code: 'server_error', text: 'API Error: 529 Overloaded' }, /está cheio agora/],
    [{ code: 'model_not_found' }, /Escolha outro modelo/],
    [{ code: 'invalid_request', text: 'Prompt is too long' }, /longa demais/],
    [{ code: 'unknown', text: 'API Error: Unable to connect to API (ENOTFOUND)' }, /Confira a internet/],
    [{ code: 'unknown', text: 'API Error: 503 Service Unavailable' }, /falhou do lado|está cheio/],
    [{ text: 'Claude Code process exited with code 1' }, /fechou sozinho/],
    [{ text: 'No conversation found with session ID: abc' }, /não achou o histórico/],
    [{ code: 'error_max_turns' }, /máximo de passos/]
  ] as [AgentFailure, RegExp][]) {
    it(JSON.stringify(failure), () => assert.match(claude(failure), expected))
  }

  it('motivo que o app não conhece aparece como veio, sem os códigos em volta', () => {
    const text = 'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"tools.3: \\"x\\" is bad"},"request_id":"req_1"}'
    assert.equal(claude({ code: 'invalid_request', text }), 'O Claude parou com um erro. Ele disse: "tools.3: "x" is bad"')
  })

  it('sem motivo, diz isso em vez de inventar', () => {
    for (const text of ['', 'unknown', 'Unknown error', undefined]) {
      assert.match(claude({ code: 'unknown', text }), /parou e não disse o motivo/)
    }
  })

  it('nenhuma frase tem travessão nem o código do erro', () => {
    for (const code of ['unknown', 'overloaded', 'billing_error', 'account_on_hold', 'max_output_tokens']) {
      assert.doesNotMatch(claude({ code }), /—|_|unknown/)
    }
  })

  it('o Codex: código com e sem número, erro repetido uma vez só e queda', async () => {
    codex.reply = () => ({})
    const events = await talk('e1')
    const send = (method: string, params: Record<string, unknown>): void =>
      codex.handlers?.onNotification({ method, params })
    send('error', { willRetry: true, error: { message: 'Reconnecting' } })
    send('error', { error: { message: 'x', codexErrorInfo: 'serverOverloaded' } })
    send('turn/completed', { turn: { status: 'failed', error: { message: 'x' } } })
    send('turn/started', { turn: { id: '2' } })
    const lost = { responseStreamDisconnected: { httpStatusCode: null } }
    send('error', { error: { message: 'stream disconnected before completion', codexErrorInfo: lost } })
    const refused = { httpConnectionFailed: { httpStatusCode: 401 } }
    send('error', { error: { message: 'unexpected status 401', codexErrorInfo: refused } })
    codex.handlers?.onExit(false, 'O Codex encerrou (código 1).')
    const got = messages(events)
    assert.equal(got.length, 4)
    assert.match(got[0], /ChatGPT está cheio agora/)
    assert.match(got[1], /Confira a internet/)
    assert.match(got[2], /não aceitou a conta/)
    assert.match(got[3], /fechou sozinho/)
  })
})
