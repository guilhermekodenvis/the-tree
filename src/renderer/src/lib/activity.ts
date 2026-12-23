// Sinais das conversas (trabalhando, aguardando você, resposta nova, parou com erro) para a
// lista de agentes, os chats rápidos e as abas dos projetos. Quem decide é o processo
// principal; aqui fica só a última lista, a mesma para todas as telas.
import { useSyncExternalStore } from 'react'
import type { ConversationActivity } from '../../../shared/activity'

let current: ConversationActivity[] = []
const listeners = new Set<() => void>()

function set(list: ConversationActivity[]): void {
  current = list
  for (const listener of listeners) listener()
}

let started = false

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!started) {
    started = true
    let changed = false
    window.api.activity.onChange((list) => {
      changed = true
      set(list)
    })
    window.api.activity
      .list()
      // Uma mudança que chegou antes desta resposta é mais nova.
      .then((list) => {
        if (!changed) set(list)
      })
      .catch(() => undefined)
  }
  return () => listeners.delete(listener)
}

export function useActivity(): ConversationActivity[] {
  return useSyncExternalStore(subscribe, () => current)
}
