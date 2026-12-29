// Cópia dos dados antes de atualizar: o que entra, o que fica de fora, e quantas ficam.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { backupData, backupsDir, backupsMade, listBackups, rememberFailure, takeFailure, whyFailed } from '../src/main/backup'

const root = process.env.THE_TREE_TEST_DATA ?? ''
function put(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}
const at = (day: number): Date => new Date(2027, 0, day, 10, 0, 0)

describe('Cópia dos dados', () => {
  it('leva os dados e a chave que abre os segredos; deixa de fora contas, caches e programas', async () => {
    const inside = [
      'projects.json', 'secrets.json', 'Local State', 'chats/p.json', 'automation-runs/a/r.json',
      'attachments/x/foto.png', 'arquivo-de-uma-versao-futura.json'
    ]
    const outside = [
      'browser-profile/Default/Cookies', 'browser-temp/a.png', 'engines/claude/claude.exe',
      'Cache/c', 'GPUCache/c', 'Network/Cookies', 'quick-chats/trabalho.txt', 'chats/p.json.tmp', 'lockfile'
    ]
    for (const path of [...inside, ...outside]) put(path, path)
    const target = await backupData(at(1))
    for (const path of inside) assert.equal(readFileSync(join(target, path), 'utf8'), path)
    for (const path of outside) assert.equal(existsSync(join(target, path)), false, path)
    assert.equal(existsSync(join(target, 'copias')), false)
  })

  it('ficam as 2 últimas, e nada além das cópias é apagado', async () => {
    put('copias/minha-pasta/nota.txt', 'do dono')
    put('copias/versao-0.0.0_2027-01-01_09-00-00.incompleta/x', 'sobra')
    await backupData(at(2))
    await backupData(at(3))
    const names = await listBackups()
    assert.deepEqual(await backupsMade(), [3, 2].map((day) => ({ version: '0.0.0', at: at(day).getTime() })))
    assert.deepEqual(names, ['versao-0.0.0_2027-01-03_10-00-00', 'versao-0.0.0_2027-01-02_10-00-00'])
    assert.deepEqual(readdirSync(backupsDir()).sort(), ['minha-pasta', ...[...names].sort()])
    assert.ok(existsSync(join(root, 'projects.json')))
  })

  it('a falha fica escrita para a próxima abertura, uma vez, com o espaço que falta', async () => {
    const full = await whyFailed(Object.assign(new Error('cheio'), { code: 'ENOSPC' }))
    assert.equal(full.space, true)
    assert.ok((full.missingGb ?? 0) >= 1)
    assert.deepEqual(await whyFailed(new Error('outro')), { space: false, missingGb: null })
    await rememberFailure({ space: true, missingGb: 3 })
    assert.deepEqual(await takeFailure(), { space: true, missingGb: 3 })
    assert.equal(await takeFailure(), null)
  })

  it('se a cópia falha, as que já existiam continuam e nada fica pela metade', async () => {
    const before = await listBackups()
    // Mesmo nome de uma que já existe: não há como terminar.
    await assert.rejects(backupData(at(3)))
    assert.deepEqual(await listBackups(), before)
    assert.equal(readdirSync(backupsDir()).some((n) => n.endsWith('.incompleta')), false)
    rmSync(backupsDir(), { recursive: true })
    assert.deepEqual(await listBackups(), [])
  })
})
