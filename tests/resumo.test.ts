// O resumo como painel: a leitura dos blocos (S9) e as edições do dono.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  applyEdit, appendItem, changeOf, editCell, removeLines, visible, writeFence, writeItem, writeText
} from '../src/renderer/src/components/summary/edits'
import {
  countItems, cut, dataLines, parseBlocks, parsePanel, type Block
} from '../src/renderer/src/components/summary/parse'
import { applyChanges } from '../src/shared/summary'

const TEXT = [
  '# Projeto X', '', '**Situação:** andando', '', '## Decisões', '',
  '- **Preço:** ~~10~~ → 12. Motivo: custo subiu', '- [ ] revisar', '  - [x] parte um', '',
  '## Números', '', '| Item | Valor |', '|---|---|', '| a \\| b | 2 |', '', '```progresso Etapas', 'Feito: 3', '```',
  '', '> [!RISCO] cuidado', '> com isto', ''
].join('\n')

const types = (text: string): string[] => parseBlocks(text).map((b) => b.type)
const one = <T extends Block['type']>(text: string, type: T): Extract<Block, { type: T }> => {
  const found = parseBlocks(text).find((b) => b.type === type)
  assert.ok(found, `sem ${type}`)
  return found as Extract<Block, { type: T }>
}

describe('Leitura dos blocos', () => {
  it('separa título, seções e cada tipo de bloco', () => {
    const panel = parsePanel(TEXT)
    assert.equal(panel.title && cut(TEXT, panel.title.text), 'Projeto X')
    assert.deepEqual(panel.sections.map((s) => s.heading && cut(TEXT, s.heading.text)), [null, 'Decisões', 'Números'])
    assert.deepEqual(panel.sections.map((s) => s.blocks.map((b) => b.type)), [
      ['field'], ['list'], ['table', 'fence', 'quote']
    ])
    assert.equal(countItems(panel.sections[1]), 2)
  })
  it('antes e depois, caixas e subitens', () => {
    const { items } = one(TEXT, 'list')
    const change = items[0].change
    assert.ok(change?.reason)
    assert.deepEqual([change.topic, cut(TEXT, change.before), cut(TEXT, change.after), cut(TEXT, change.reason)], ['Preço', '10', '12', 'custo subiu'])
    assert.equal(items[1].checked, false)
    assert.equal(items[1].children[0].checked, true)
  })
  it('a barra protegida não separa a célula; o bloco cercado guarda nome e título', () => {
    assert.deepEqual(one(TEXT, 'table').rows[0].cells.map((c) => cut(TEXT, c.value)), ['a \\| b', '2'])
    const fence = one(TEXT, 'fence')
    assert.deepEqual([fence.name, fence.title, fence.open], ['progresso', 'Etapas', false])
    const [line] = dataLines(TEXT, fence.content, true)
    assert.deepEqual([line.label, cut(TEXT, line.value)], ['Feito', '3'])
    assert.equal(one(TEXT, 'quote').tone, 'danger')
  })
  it('S9: HTML e o que não está na lista fechada saem como texto', () => {
    assert.deepEqual(types('<script>alert(1)</script>'), ['text'])
    assert.deepEqual(types('<img src=x onerror=alert(1)>'), ['text'])
    assert.deepEqual(types('[x](javascript:alert(1))'), ['text'])
  })
  it('texto feito para travar é lido depressa', () => {
    const nasty = [
      '*'.repeat(50_000), `${'- '.repeat(20_000)}x`, '|'.repeat(50_000), '`'.repeat(50_000),
      '**a'.repeat(15_000), '# '.repeat(20_000), '- x\n'.repeat(12_000), '> '.repeat(20_000)
    ]
    const start = performance.now()
    for (const text of nasty) parsePanel(text)
    assert.ok(performance.now() - start < 3000)
  })
})

describe('Edições do dono', () => {
  it('trocar um pedaço não mexe em mais nada', () => {
    const cell = editCell(TEXT, one(TEXT, 'table').rows[0], 1, 'x | y\nz')
    const next = applyEdit(TEXT, cell)
    assert.ok(next.includes('| a \\| b | x \\| y<br>z |'))
    assert.equal(next.replace('x \\| y<br>z', '2'), TEXT)
  })
  it('item novo segue o tipo e a conta do último', () => {
    const list = '1. a\n2. b'
    const { items, span } = one(list, 'list')
    assert.equal(applyEdit(list, appendItem(items, span.end, 'c')), '1. a\n2. b\n3. c')
  })
  it('o que ele digita não quebra a lista nem a cerca em volta', () => {
    assert.equal(writeItem('um\n# dois', { indent: '', marker: '-' }), 'um\n  \\# dois')
    assert.equal(writeText('```js\nabc'), '\\```js\nabc')
    const text = '```\noi\n```'
    const next = applyEdit(text, writeFence(text, one(text, 'fence'), '```\nx\n```'))
    assert.deepEqual(types(next), ['fence'])
  })
  it('apagar leva as linhas inteiras', () => {
    const list = '- a\n- b\n- c'
    assert.equal(applyEdit(list, removeLines(list, one(list, 'list').items[1].span)), '- a\n- c')
  })
  it('a mudança do dono entra na versão nova da IA, se o trecho ainda estiver lá', () => {
    const edit = { ...one(TEXT, 'field').value, text: 'parado' }
    const change = changeOf(TEXT, edit)
    const newer = TEXT.replace('## Números', '## Contas')
    assert.equal(applyChanges(newer, [change]), applyEdit(TEXT, edit).replace('## Números', '## Contas'))
    assert.equal(applyChanges('outro texto', [change]), null)
  })
  it('S9: o que não se vê não é mostrado nem copiado', () => {
    assert.equal(visible('a\u200Bb\u202Ec'), 'abc')
  })
})
