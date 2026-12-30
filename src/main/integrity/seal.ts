// Assinatura do que dá poder (S21): quem é CEO, bypass, instruções e skills fixas, automações e
// execuções em espera, regras de coluna, MCPs, conectores, sites e o programa do Claude.
//
// Cada item leva a assinatura no mesmo arquivo do dado, com um contador. O app confere ao ler o
// arquivo, e depois disso só usa o que está na memória: mudar o arquivo com o app aberto não muda
// nada. Assinatura errada, ausente ou velha: aquele poder fica desligado (`isOff`), nada é apagado, e
// o dono vê o antes e o agora e decide (integrity/review.ts).
//
// O registro (<dados>/integrity.json) guarda o último valor e o contador de cada item, e é gravado
// DEPOIS do arquivo do dado: uma queda no meio deixa o dado um passo à frente, o que é aceito.
// A chave fica em <dados>/integrity.key, no cofre do Windows.
//
// Limite honesto: denuncia, não impede. Um agente com bypass decidido roda com a mesma conta do
// Windows e consegue abrir o cofre ou trocar o próprio app.
import { app, safeStorage } from 'electron'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PowerKind } from '../../shared/integrity'

export interface Seal {
  n: number
  mac: string
}
export type Seals = Record<string, Seal>

/** Um campo que dá poder, como está agora. `value` null = não dá poder nenhum. */
export interface Power {
  key: string
  kind: PowerKind
  value: unknown
  projectId: string | null
  name: string
  /** Na primeira abertura, só vale depois do sim do dono (os outros entram como estão). */
  ask?: boolean
}

export interface Off extends Power {
  first: boolean
  /** O registro sumiu: o que o dono já tinha confirmado precisa do sim de novo. */
  lost: boolean
  /** Último valor assinado; undefined = o app não guardou. */
  before: unknown
  /** A assinatura que estava no arquivo: volta para lá enquanto o dono não decide. */
  seal: Seal | undefined
}

interface Ledger {
  /** A primeira abertura terminou: daqui em diante, assinatura ausente é mudança por fora. */
  adopted: boolean
  items: Record<string, { n: number; value: unknown }>
  /** Esperando o sim da primeira abertura, ou de novo, porque o registro sumiu. */
  first: Record<string, true | 'lost'>
  /**
   * O registro sumiu ou não confere, com a chave no lugar: só até tudo ser relido e assinado de novo.
   * Sem registro, uma assinatura velha parece boa (era assim que um bypass desligado voltava).
   */
  lost?: boolean
  /** Quando o registro sumiu, os contadores recomeçam daqui: nenhuma assinatura de antes passa. */
  base?: number
  /** "Manter desligado", para o conteúdo com esta impressão. */
  quiet: Record<string, string>
}

const EMPTY: Ledger = { adopted: false, items: {}, first: {}, quiet: {} }

let key: Buffer | null = null
let ledger: Ledger = structuredClone(EMPTY)
const off = new Map<string, Off>()
let changed: () => void = () => undefined

const ledgerFile = (): string => join(app.getPath('userData'), 'integrity.json')
const keyFile = (): string => join(app.getPath('userData'), 'integrity.key')

export const print = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex')

const sign = (text: string): string => createHmac('sha256', key!).update(text).digest('hex')
const macOf = (item: string, n: number, value: unknown): string =>
  sign(JSON.stringify([item, n, value ?? null]))

function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}

const read = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** Não há registro que valha. `hadKey`: a chave é a de antes, então as assinaturas ainda conferem. */
function restart(known: boolean, hadKey: boolean): void {
  ledger = { ...structuredClone(EMPTY), adopted: known }
  if (hadKey) Object.assign(ledger, { lost: true, base: Date.now() })
}

/** Antes de ler qualquer dado. Sem o cofre do Windows não há como assinar: fica sem conferir. */
export function startSeals(onChange: () => void): void {
  changed = onChange
  off.clear()
  ledger = structuredClone(EMPTY)
  if (!safeStorage.isEncryptionAvailable()) {
    console.error('O cofre do Windows não está disponível: os dados não serão conferidos.')
    key = null
    return
  }
  let savedKey: string | null = null
  let saved: string | null = null
  try {
    savedKey = read(keyFile())
    saved = read(ledgerFile())
    if (savedKey) key = Buffer.from(safeStorage.decryptString(Buffer.from(savedKey, 'base64')), 'hex')
  } catch (err) {
    console.error('Falha ao ler a chave de integridade:', err)
    key = null
  }
  // Um dos dois já existiu: não é a primeira abertura, mesmo que alguém tenha apagado o outro.
  const known = savedKey !== null || saved !== null
  if (!key || key.length !== 32) {
    key = randomBytes(32)
    writeFileSync(keyFile(), safeStorage.encryptString(key.toString('hex')).toString('base64'))
  }
  try {
    const { body, mac } = JSON.parse(saved ?? '{}') as { body?: string; mac?: string }
    if (body && mac && same(mac, sign(body))) ledger = { ...EMPTY, ...(JSON.parse(body) as Ledger) }
    else restart(known, savedKey !== null)
  } catch {
    restart(known, savedKey !== null)
  }
}

/** A chave existe: o app está conferindo. (Nos testes que não são disto, não está.) */
export const sealing = (): boolean => key !== null
export const isFirst = (): boolean => sealing() && !ledger.adopted
/** Falta reler e assinar tudo de novo, porque o registro sumiu. */
export const isLost = (): boolean => sealing() && ledger.lost === true

let queue: Promise<void> = Promise.resolve()
let waiting = false

function saveLedger(): void {
  if (waiting || !key) return
  waiting = true
  queue = queue.then(async () => {
    waiting = false
    const body = JSON.stringify(ledger)
    const temp = `${ledgerFile()}.tmp`
    await writeFile(temp, JSON.stringify({ body, mac: sign(body) }), 'utf8')
    await rename(temp, ledgerFile())
  }).catch((err) => console.error('Falha ao gravar o registro de integridade:', err))
}

export const flushSeals = (): Promise<void> => queue

/** Tudo o que já existia foi lido e assinado. */
export function adopted(): void {
  ledger.adopted = true
  delete ledger.lost
  saveLedger()
}

// ---- Ler e gravar -----------------------------------------------------------------------

/** Execução que já acabou não dá poder: some do registro em vez de guardar "nada". */
const passing = (kind: PowerKind): boolean => kind === 'run'

function check(power: Power, seal: Seal | undefined): void {
  const { key: item, value } = power
  const known = ledger.items[item]
  const nothing = value === null || value === undefined
  if (nothing && passing(power.kind)) return
  if (seal && Number.isInteger(seal.n) && same(String(seal.mac), macOf(item, seal.n, value))) {
    if (ledger.lost && !known && power.ask && !nothing) {
      // A assinatura é boa, mas pode ser velha, e isto dá poder demais para valer na dúvida.
      ledger.first[item] = 'lost'
      saveLedger()
    } else if (known ? seal.n >= known.n : ledger.lost || seal.n > (ledger.base ?? 0)) {
      if (!known || seal.n > known.n) {
        ledger.items[item] = { n: seal.n, value: value ?? null }
        saveLedger()
      }
      return
    }
  } else if (!seal && !known && nothing) return
  else if (!seal && !known && !ledger.adopted) {
    if (!power.ask) return
    ledger.first[item] = true
    saveLedger()
  }
  off.set(item, { ...power, first: item in ledger.first, lost: ledger.first[item] === 'lost', before: known?.value, seal })
  changed()
}

type Sealed<T> = T & { seals?: Seals }

/** Confere os itens lidos do disco. Devolve sem as assinaturas: na memória elas não servem. */
export function openAll<T extends object>(items: Sealed<T>[], powersOf: (item: T) => Power[]): T[] {
  return items.map((sealed) => {
    const { seals, ...item } = sealed
    if (key) for (const power of powersOf(item as T)) check(power, seals?.[power.kind])
    return item as T
  })
}

/** Assina os itens que vão para o disco. Depois de gravar, chame `done`. */
export function closeAll<T extends object>(
  items: T[],
  powersOf: (item: T) => Power[]
): { items: T[]; done(): void } {
  if (!key) return { items, done: () => undefined }
  const fresh: { power: Power; n: number }[] = []
  const sealed = items.map((item) => {
    const seals: Seals = {}
    for (const power of powersOf(item)) {
      const held = off.get(power.key)
      if (held) {
        if (held.seal) seals[power.kind] = held.seal
        continue
      }
      const known = ledger.items[power.key]
      const nothing = power.value === null || power.value === undefined
      if (nothing && (!known || passing(power.kind))) {
        if (known) fresh.push({ power, n: 0 })
        continue
      }
      const next = !known ? 1 : print(known.value) === print(power.value) ? known.n : known.n + 1
      const n = Math.max(next, (ledger.base ?? 0) + 1)
      seals[power.kind] = { n, mac: macOf(power.key, n, power.value) }
      if (n !== known?.n) fresh.push({ power, n })
    }
    return Object.keys(seals).length > 0 ? { ...item, seals } : item
  })
  return {
    items: sealed,
    done() {
      for (const { power, n } of fresh) {
        if (n === 0) delete ledger.items[power.key]
        else if (n >= (ledger.items[power.key]?.n ?? 0)) {
          ledger.items[power.key] = { n, value: structuredClone(power.value ?? null) }
        }
      }
      if (fresh.length > 0) saveLedger()
    }
  }
}

// ---- O que está desligado -----------------------------------------------------------------

export const isOff = (item: string): boolean => off.has(item)
export const offList = (): Off[] => [...off.values()]
export const offOf = (item: string): Off | undefined => off.get(item)
export const quietOf = (item: string): string | undefined => ledger.quiet[item]

/** O dono decidiu na tela (aceitou, ou mudou ele mesmo): a próxima gravação assina como está. */
export function decided(item: string): Off | undefined {
  const was = off.get(item)
  if (!was) return undefined
  off.delete(item)
  delete ledger.first[item]
  delete ledger.quiet[item]
  saveLedger()
  changed()
  return was
}

/** Não deu para gravar o sim: volta a ficar desligado. */
export function undecided(was: Off): void {
  if (was.first) ledger.first[was.key] = was.lost ? 'lost' : true
  off.set(was.key, was)
  saveLedger()
  changed()
}

/** "Manter desligado": sai da faixa, e volta a aparecer nela se mudar de novo. */
export function keepOff(item: string, what: string): void {
  if (!off.has(item)) return
  ledger.quiet[item] = what
  saveLedger()
  changed()
}

/** O item saiu do app. `id`: qualquer parte da chave. */
export function forget(id: string): void {
  const mine = (item: string): boolean => item.split(':').includes(id)
  let any = false
  for (const item of [...off.keys()]) if (mine(item)) any = off.delete(item)
  for (const map of [ledger.items, ledger.first, ledger.quiet] as Record<string, unknown>[]) {
    for (const item of Object.keys(map)) if (mine(item)) delete map[item]
  }
  saveLedger()
  if (any) changed()
}
