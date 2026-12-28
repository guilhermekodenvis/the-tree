// Borda que se arrasta para mudar o tamanho de uma parte da tela. O tamanho escolhido é
// uma preferência só, para todas as conversas, e fica lembrado neste computador.
// Duplo clique volta ao padrão; com o foco nela, as setas do teclado também movem.
//
// O mínimo e o máximo são do CSS da parte que muda (dependem do tamanho da janela). Aqui o
// arrasto parte sempre do tamanho que está na tela, então não há trecho "morto".
import { useRef, useSyncExternalStore, type RefObject } from 'react'

const KEY_STEP = 24

const listeners = new Set<() => void>()
const sizes = new Map<string, number | null>()

function read(key: string): number | null {
  const known = sizes.get(key)
  if (known !== undefined) return known
  let value: number | null = null
  try {
    const saved = Number(localStorage.getItem(key))
    if (Number.isFinite(saved) && saved > 0) value = saved
  } catch {
    // Sem armazenamento local: fica o padrão.
  }
  sizes.set(key, value)
  return value
}

/** Muda já na tela; `keep` também guarda (no fim do arrasto, não a cada pixel). */
function write(key: string, value: number | null, keep: boolean): void {
  sizes.set(key, value)
  for (const listener of listeners) listener()
  if (!keep) return
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, String(value))
  } catch {
    // Sem armazenamento local: só não é lembrado.
  }
}

/** Tamanho escolhido pelo dono; null = o padrão. Muda em todas as conversas abertas. */
export function useSize(key: string): number | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => read(key)
  )
}

interface Props {
  storageKey: string
  label: string
  /** A parte que muda de tamanho; a borda fica em cima dela ('top') ou à esquerda ('left'). */
  target: RefObject<HTMLElement | null>
  edge: 'top' | 'left'
  /** Guarda em % da largura disponível, para acompanhar a janela; sem isso, em pixels. */
  relative?: boolean
}

export function ResizeHandle({ storageKey, label, target, edge, relative = false }: Props) {
  const start = useRef<{ at: number; size: number; moved: boolean } | null>(null)
  const top = edge === 'top'

  const measure = (): number => {
    const box = target.current?.getBoundingClientRect()
    return box ? (top ? box.height : box.width) : 0
  }
  const set = (pixels: number, keep: boolean): void => {
    const parent = target.current?.parentElement?.getBoundingClientRect()
    const total = parent ? (top ? parent.height : parent.width) : 0
    const size = Math.max(1, pixels)
    if (!relative) write(storageKey, Math.round(size), keep)
    else if (total > 0) write(storageKey, Math.round((size / total) * 1000) / 10, keep)
  }
  /** Guarda o que ficou na tela, já dentro do mínimo e do máximo. */
  const settle = (): void => {
    if (start.current?.moved) set(measure(), true)
    start.current = null
  }

  return (
    <div
      className={`resize-handle resize-handle--${edge}`}
      role="separator"
      aria-orientation={top ? 'horizontal' : 'vertical'}
      aria-label={label}
      title="Arraste para mudar o tamanho. Duplo clique volta ao padrão."
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = { at: top ? event.clientY : event.clientX, size: measure(), moved: false }
      }}
      onPointerMove={(event) => {
        const from = start.current
        if (!from) return
        const delta = from.at - (top ? event.clientY : event.clientX)
        if (delta === 0 && !from.moved) return
        from.moved = true
        set(from.size + delta, false)
      }}
      onPointerUp={settle}
      onLostPointerCapture={settle}
      onDoubleClick={() => write(storageKey, null, true)}
      onKeyDown={(event) => {
        const grow = top ? 'ArrowUp' : 'ArrowLeft'
        const shrink = top ? 'ArrowDown' : 'ArrowRight'
        if (event.key !== grow && event.key !== shrink) return
        event.preventDefault()
        set(measure() + (event.key === grow ? KEY_STEP : -KEY_STEP), true)
      }}
    />
  )
}
