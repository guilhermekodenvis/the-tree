// Ir direto a um lugar de uma conversa: a mensagem achada na pesquisa ou o cartão que espera.
// Quem pede guarda o destino aqui; a conversa, quando está na tela e carregada, vai até ele.
import { useSyncExternalStore } from 'react'

export interface Jump {
  conversationId: string
  /** `data-item` da mensagem; null = o fim da conversa. */
  item: string | null
}

let current: Jump | null = null
const listeners = new Set<() => void>()

export function jumpTo(jump: Jump | null): void {
  current = jump
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Destino pedido para esta conversa, se houver. */
export function useJump(conversationId: string): Jump | null {
  const jump = useSyncExternalStore(subscribe, () => current)
  return jump?.conversationId === conversationId ? jump : null
}
