// A hora gravada nas mensagens novas (a tela ainda não mostra).
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { addUnsent, applyEvent, setDelivered } from '../src/shared/chat'
import type { ChatItem } from '../src/shared/types'

it('mensagem, resposta, nota e erro guardam a hora, e ela não muda depois', () => {
  const start = Date.now()
  const text = (t: string) => ({ type: 'text' as const, sessionId: 's', key: 'r', text: t })
  let items: ChatItem[] = addUnsent([], 'm', { text: 'Oi', skills: [], attachments: [] })
  items = setDelivered(items, 'm')
  items = applyEvent(items, text('Olá'))
  const first = items.map((i) => ('at' in i ? i.at : 0))
  items = applyEvent(items, text(', tudo bem?'))
  assert.deepEqual(items.map((i) => ('at' in i ? i.at : 0)), first)
  items = applyEvent(items, { type: 'note', sessionId: 's', message: 'Nota' })
  items = applyEvent(items, { type: 'error', sessionId: 's', message: 'Erro' })
  assert.equal(items.length, 4)
  for (const item of items) {
    assert.ok('at' in item && item.at && item.at >= start && item.at <= Date.now(), item.kind)
  }
})
