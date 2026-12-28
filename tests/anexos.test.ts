// Limpeza dos anexos sem uso: apagar é sem volta, então o que importa é o que ela NÃO apaga.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { removeUnusedAttachments } from '../src/main/attachments/cleanup'
import { attachmentsDir, saveBytes } from '../src/main/attachments/store'
import * as drafts from '../src/main/agents/drafts'
import * as history from '../src/main/agents/history'
import type { Attachment } from '../src/shared/types'

const DAY = 24 * 60 * 60 * 1000
const root = dirname(attachmentsDir())

async function attach(name: string, days = 30): Promise<Attachment> {
  const saved = await saveBytes(name, new Uint8Array([1, 2, 3]))
  const when = new Date(Date.now() - days * DAY)
  await utimes(dirname(saved.path), when, when)
  return saved
}
const clean = (): Promise<number> => removeUnusedAttachments(1)

test('sai só o anexo antigo que nenhum arquivo do app cita', async () => {
  const [sent, waiting, draft, card, recent, orphan] = [
    await attach('enviado.txt'),
    await attach('esperando.txt'),
    await attach('rascunho.txt'),
    await attach('no-quadro.txt'),
    await attach('de-hoje.txt', 0),
    await attach('orfao.txt')
  ]
  const chat = await history.create('projeto-anexos', 'claude', undefined, {
    items: [{ kind: 'user', id: 'm1', text: 'veja', attachments: [sent] }],
    waiting: [{ id: 'w1', from: null, text: 'depois', skills: [], attachments: [waiting] }]
  } as never)
  await drafts.save('projeto-anexos', chat.id, { text: '', skills: [], attachments: [draft] }, true)
  await mkdir(join(root, 'boards'), { recursive: true })
  await writeFile(join(root, 'boards', 'x.json'), JSON.stringify({ texto: `Leia ${card.path}` }))
  // Uma pasta que o app não criou nunca é dele para apagar.
  const other = join(attachmentsDir(), 'minhas-coisas')
  await mkdir(other, { recursive: true })
  await utimes(other, new Date(0), new Date(0))
  await history.flush()

  assert.equal(await clean(), 1)
  assert.equal(existsSync(dirname(orphan.path)), false)
  for (const kept of [sent, waiting, draft, card, recent]) assert.ok(existsSync(kept.path), kept.name)
  assert.ok(existsSync(other))
})

test('conversa excluída: o anexo dela sai', async () => {
  const sent = await attach('da-conversa.txt')
  const chat = await history.create('projeto-anexos', 'claude', undefined, {
    items: [{ kind: 'user', id: 'm1', text: 'veja', attachments: [sent] }]
  } as never)
  await history.flush()
  assert.equal(await clean(), 0)
  await history.remove('projeto-anexos', chat.id)
  await history.flush()
  assert.equal(await clean(), 1)
  assert.equal(existsSync(sent.path), false)
})

test('um arquivo que não dá para ler: nada é apagado', async () => {
  const orphan = await attach('talvez-orfao.txt')
  // Um arquivo no lugar da pasta dá erro de leitura diferente de "não existe".
  const real = join(root, 'automation-runs')
  await rm(real, { recursive: true, force: true })
  await writeFile(real, 'não sou uma pasta')
  try {
    await assert.rejects(clean())
    assert.ok(existsSync(orphan.path))
  } finally {
    await rm(real)
  }
})
