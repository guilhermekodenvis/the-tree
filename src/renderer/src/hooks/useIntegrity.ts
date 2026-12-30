// Poderes desligados até o dono conferir (S21): uma lista só para a tela toda, e o pedido de abrir a
// janela de conferir, que vem da faixa ou do lugar do item.
import { useSyncExternalStore } from 'react'
import type { OffPower } from '../../../shared/integrity'

let items: OffPower[] = []
let loaded = false
let started = false
let opened: { key: string | null } | null = null
const listeners = new Set<() => void>()
const tell = (): void => listeners.forEach((listener) => listener())

function load(): void {
  window.api.integrity.list().then(
    (list) => {
      items = list
      loaded = true
      tell()
    },
    (err) => console.error('Falha ao ler o que falta conferir:', err)
  )
}

function subscribe(listener: () => void): () => void {
  if (!started) {
    started = true
    window.api.integrity.onChanged(load)
    load()
  }
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useOffPowers = (): OffPower[] => useSyncExternalStore(subscribe, () => items)
/** A primeira resposta já chegou. */
export const useOffLoaded = (): boolean => useSyncExternalStore(subscribe, () => loaded)

/** A janela de conferir; `key`: o item que o dono quer ver. */
export const useReviewOpen = (): { key: string | null } | null =>
  useSyncExternalStore(subscribe, () => opened)

export function openReview(key: string | null = null): void {
  opened = { key }
  tell()
}

export function closeReview(): void {
  opened = null
  tell()
}
