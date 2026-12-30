// Texto que passa entre agentes, medidor de uso (S6), estimativa de tempo (S10) e segredos na
// linha de comando (S11).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { clean, oneLine, quoted, visible } from '../src/main/agents/text'
import { forecast, guess, guessText, hitsOf, rangeOf, roundRange, timingText, type AnswerTime } from '../src/shared/timing'
import { limitText, usageLine, waitingLimitText, type AgentUsage } from '../src/shared/usage'

describe('Citação e texto escondido', () => {
  it('toda linha leva "> ", com qualquer quebra de linha', () => {
    assert.equal(quoted('a\r\nb\rc\n\nd'), '> a\n> b\n> c\n> \n> d')
  })
  it('o que não se vê sai na entrada e aparece escrito no código', () => {
    const hidden = 'a\u200Bb\u202Ec\u2028d\u{E0041}'
    assert.equal(clean(hidden), 'abcd')
    assert.equal(visible(hidden), 'a\\u{200b}b\\u{202e}c\\u{2028}d\\u{e0041}')
  })
  it('emoji composto continua inteiro', () => {
    for (const emoji of ['👨‍👩‍👧', '❤️', '1️⃣', '👍🏽']) assert.equal(clean(emoji), emoji)
  })
  it('nome vira uma linha só', () => assert.equal(oneLine('  a \n b\t c '), 'a b c'))
})

describe('S6: medidor de uso', () => {
  const now = new Date(2026, 11, 28, 12, 0).getTime()
  const usage = (change: Partial<AgentUsage>): AgentUsage => ({
    agent: 'claude',
    state: 'ok',
    readAt: now,
    windows: [
      { kind: 'session', hours: 5, percent: 20, resetsAt: now + 3_600_000 },
      { kind: 'week', percent: 72, resetsAt: now + 7_800_000 }
    ],
    ...change
  })
  it('mostra a janela mais cheia', () => {
    assert.equal(usageLine(usage({}), now)?.text, '72% · 2 h 10')
  })
  it('sem leitura, velha ou já renovada: "sem dado", nunca um número', () => {
    for (const change of [
      { state: 'unknown' as const },
      { readAt: now - 3_600_001 },
      { windows: [{ kind: 'week' as const, percent: 90, resetsAt: now - 1 }] },
      { windows: [] }
    ]) {
      assert.equal(usageLine(usage(change), now)?.text, 'sem dado')
    }
    assert.equal(usageLine(usage({ state: 'off' }), now), null)
  })
  it('99,6% ainda não é 100%', () => {
    const windows = [{ kind: 'week' as const, percent: 99.6, resetsAt: null }]
    assert.equal(usageLine(usage({ windows }), now)?.text, '99%')
  })
  it('o aviso de limite também explica a espera parada', () => {
    const text = limitText('codex', now + 3_600_000, now)
    assert.match(text, /^O limite de uso do ChatGPT acabou\. Renova às 13:00, daqui a 1 h 00\./)
    assert.match(waitingLimitText('codex', text) ?? '', /às 13:00/)
    assert.equal(waitingLimitText('codex', 'outro erro'), undefined)
  })
})

describe('Estimativa de tempo', () => {
  const asked = { conversation: 'c', agent: 'claude', model: 'm', effort: 'e' } as const
  const time = (seconds: number, change: Partial<AnswerTime> = {}): AnswerTime => ({
    ...asked, chars: 1, endedAt: seconds, seconds, from: null, to: null, hit: null, ...change
  })
  it('arredonda para fora e larga o começo que não diz nada', () => {
    assert.deepEqual(roundRange(2.4, 8.2), { from: 2, to: 9 })
    assert.deepEqual(roundRange(0.4, 3), { from: null, to: 3 })
    assert.deepEqual(roundRange(1, 12), { from: null, to: 15 })
    assert.deepEqual(roundRange(61, 100), { from: 60, to: 120 })
  })
  it('poucas respostas: do menor ao maior; muitas: sem as pontas', () => {
    assert.deepEqual(rangeOf([5, 2, 9, 3, 4]), { from: 2, to: 9 })
    assert.ok(rangeOf([60, 1, ...Array<number>(18).fill(4)]).to <= 5)
  })
  it('com menos de 5 respostas não prevê; prefere as da mesma conversa', () => {
    assert.equal(forecast([60, 60, 60, 60].map((s) => time(s)), asked), null)
    const here = [120, 180, 240, 300, 360].map((s) => time(s))
    const other = [3600, 3600, 3600, 3600, 3600].map((s) => time(s, { conversation: 'x' }))
    assert.deepEqual(forecast([...other, ...here], asked), { from: 2, to: 6, based: 5 })
  })
  it('antes de enviar: o tempo do meio das mesmas respostas, ou nada', () => {
    assert.equal(guess([60, 60, 60, 60].map((s) => time(s)), asked), null)
    assert.equal(guess([120, 3000, 240, 260, 230].map((s) => time(s)), asked), 4)
    assert.equal(guess([5, 5, 5, 5, 5].map((s) => time(s)), asked), 1)
    assert.equal(guessText(4, false), 'cerca de 4 min')
    assert.equal(guessText(75, true), 'cerca de 1 h 15, depois da atual')
  })
  it('acerto só depois de 10 com previsão', () => {
    const hits = Array.from({ length: 10 }, (_, i) => time(60, { hit: i < 7 }))
    assert.equal(hitsOf(hits.slice(1)), null)
    assert.equal(hitsOf(hits), 7)
  })
  it('os textos: falta, passou do previsto, esperando você', () => {
    const base = {
      conversationId: 'c', elapsedMs: 0, at: null, speed: 1, hits: null,
      state: 'working' as const, forecast: { from: 2, to: 9, based: 5 }
    }
    assert.equal(timingText(base, 0).line, 'Faltam 2 a 9 min. Trabalhando há menos de 1 min.')
    assert.equal(timingText(base, 5 * 60_000).short, 'falta até 4 min')
    assert.equal(timingText(base, 10 * 60_000).late, true)
    assert.match(timingText({ ...base, state: 'waiting' }, 60_000).line, /^Esperando você/)
  })
})

describe('S11: chave de MCP nunca vai na linha de comando', () => {
  it('Claude recebe pela entrada do processo; Codex, pelo protocolo', () => {
    const source = (file: string): string =>
      readFileSync(new URL(`../src/main/agents/${file}.ts`, import.meta.url), 'utf8')
    for (const file of ['claude', 'alone']) {
      assert.match(source(file), /mcpServersDelivery: 'initialize'/, file)
    }
    assert.match(source('codex-rpc'), /args: \['app-server'\]/)
  })
})
