// Pesquisar chats (N2): o que entra, o que nunca aparece, e o trecho marcado.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { search } from '../src/main/agents/search'
import { find, fold, marked } from '../src/shared/search'
import type { ChatItem } from '../src/shared/types'
import { toolNames, world } from './world'

let n = 0
/** Projeto fechado: o arquivo está no disco e nada dele na memória. */
function closed(name: string, items: ChatItem[], extra: Record<string, unknown> = {}): string {
  const id = `fechado-${++n}`
  const dir = join(process.env.THE_TREE_TEST_DATA ?? '', 'chats')
  mkdirSync(dir, { recursive: true })
  const record = { id: `c${n}`, agent: 'claude', name, items, createdAt: 1, updatedAt: n, ...extra }
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ conversations: [record] }))
  return id
}
const user = (id: string, text: string): ChatItem => ({ kind: 'user', id, text })
const reply = (id: string, text: string): ChatItem => ({ kind: 'assistant', id, text })

describe('Pesquisar chats', () => {
  it('acha no nome e no texto, sem ligar para maiúscula nem acento', async () => {
    const id = closed('Decisão da Vitrine', [user('a', 'Olá'), reply('b', 'A **decisão** é a segunda.')])
    const { results } = await search(id, 'DECISAO')
    assert.equal(results.length, 1)
    assert.deepEqual(results[0].nameMatch, { before: '', match: 'Decisão', after: ' da Vitrine' })
    assert.deepEqual(results[0].hits, [
      { itemId: 'b', kind: 'assistant', before: 'A ', match: 'decisão', after: ' é a segunda.' }
    ])
  })

  it('acha na conversa aberta, com o que acabou de chegar', async () => {
    const w = await world()
    const dev = await w.agent('Dev')
    await dev.says('A senha do cofre é azul-petróleo')
    const { results } = await search(w.projectId, 'petroleo')
    assert.equal(results[0].hits[0].match, 'petróleo')
    assert.equal(results[0].conversationId, dev.id)
  })

  it('resposta secreta, cartão, ferramenta, nota e mensagem de outro agente nunca aparecem', async () => {
    const word = 'jabuticaba'
    const question = {
      kind: 'question', id: 'q', state: 'answered',
      questions: [{ id: 'x', header: word, question: word, options: [], multiple: false, secret: true }],
      answers: { x: [word] }, partial: { answers: { x: word } }
    } as unknown as ChatItem
    const id = closed('Conversa', [
      question,
      { kind: 'permission', id: 'p', title: word, detail: word, state: 'allowed' },
      { kind: 'tool', id: 't', name: word, detail: word },
      { kind: 'note', id: 'n', text: word, changes: [{ label: word, after: word }] },
      { kind: 'error', id: 'e', text: word },
      { kind: 'user', id: 'u', text: word, from: { id: 'z', name: 'Outro' } },
      { kind: 'user', id: 'v', text: 'oi', skills: [word], news: [{ name: word }] } as unknown as ChatItem
    ], { preset: { instructions: word }, summary: { text: word } })
    assert.deepEqual(await search(id, word), { results: [], failed: 0 })
  })

  it('até 3 trechos, os mais recentes, e a conta do resto', async () => {
    const id = closed('X', Array.from({ length: 5 }, (_, i) => reply(`m${i}`, `vaso número ${i}`)))
    const [found] = (await search(id, 'vaso')).results
    assert.deepEqual(found.hits.map((h) => h.itemId), ['m4', 'm3', 'm2'])
    assert.equal(found.more, 2)
  })

  it('menos de 2 letras, projeto sem conversas e conversa estragada', async () => {
    const id = closed('Vaso', [user('a', 'vaso')])
    assert.deepEqual((await search(id, 'v')).results, [])
    assert.deepEqual((await search(id, { toString: () => 'vaso' })).results, [])
    assert.deepEqual(await search('nunca-aberto', 'vaso'), { results: [], failed: 0 })
    assert.equal((await search(closed('Vaso', null as unknown as ChatItem[]), 'vaso')).failed, 1)
    await assert.rejects(search('../secrets', 'vaso'), /inválido/)
  })

  it('o trecho certo em texto com emoji e acento solto', () => {
    const text = '🌵🌵 cafe\u0301 com pão'
    const cut = (term: string): string => {
      const range = find(text, fold(text), fold(term))
      assert.ok(range)
      return text.slice(range.start, range.end)
    }
    assert.equal(cut('café'), 'cafe\u0301')
    assert.equal(cut('PAO'), 'pão')
    const long = `${'palavra '.repeat(40)}alvo${' depois'.repeat(60)}`
    const shown = marked(long, find(long, fold(long), 'alvo')!)
    assert.match(shown.before, /^…palavra/)
    assert.ok(shown.after.endsWith('…') && shown.after.length < 140)
  })

  it('nenhuma ferramenta de agente pesquisa', () => {
    assert.deepEqual(toolNames.filter((name) => /search|pesquis|find/.test(name)), [])
  })
})
