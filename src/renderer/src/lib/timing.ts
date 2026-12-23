// Tempo da resposta de cada conversa (quanto falta, quanto passou, quanto levou). O relógio
// é do processo principal; aqui a tela só soma o que correu desde o último aviso dele, para
// o minuto virar sem ele precisar avisar.
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  timingText,
  wholeMinutes,
  type ConversationTiming,
  type TimingText
} from '../../../shared/timing'

let current: ConversationTiming[] = []
const listeners = new Set<() => void>()

function set(list: ConversationTiming[]): void {
  current = list
  for (const listener of listeners) listener()
}

let started = false

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!started) {
    started = true
    let changed = false
    window.api.timing.onChange((list) => {
      changed = true
      set(list)
    })
    window.api.timing
      .list()
      // Uma mudança que chegou antes desta resposta é mais nova.
      .then((list) => {
        if (!changed) set(list)
      })
      .catch(() => undefined)
  }
  return () => listeners.delete(listener)
}

const elapsed = ({ elapsedMs, at, speed }: ConversationTiming): number =>
  at === null ? elapsedMs : elapsedMs + Math.max(0, Date.now() - at) * speed

/** O que dizer sobre o tempo desta conversa; null = nada enviado desde que o app abriu. */
export function useTiming(conversationId: string): TimingText | null {
  const list = useSyncExternalStore(subscribe, () => current)
  const timing = list.find((t) => t.conversationId === conversationId)
  const [, redraw] = useState(0)
  useEffect(() => {
    if (!timing || timing.at === null) return
    // Confere a cada segundo, mas só redesenha quando o minuto vira.
    let shown = wholeMinutes(elapsed(timing))
    const timer = window.setInterval(
      () => {
        const minutes = wholeMinutes(elapsed(timing))
        if (minutes === shown) return
        shown = minutes
        redraw((n) => n + 1)
      },
      1000 / Math.min(timing.speed, 4)
    )
    return () => window.clearInterval(timer)
  }, [timing])
  return timing ? timingText(timing, elapsed(timing)) : null
}
