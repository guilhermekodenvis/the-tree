// Peças comuns dos blocos do painel: a caixa que abre no lugar do trecho, os botões que
// aparecem ao passar o mouse e o botão de copiar.
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode
} from 'react'
import { flushSync } from 'react-dom'
import { Button, IconButton } from '../ui/Button'
import { visible } from './edits'
import type { Editing, SummaryStore, Target } from './store'

export interface PanelState {
  store: SummaryStore
  /** O Markdown que está na tela. */
  text: string
  /** Painel ao lado enquanto "Abrir maior" está aberto: só mostra. */
  readOnly: boolean
}

export const PanelContext = createContext<PanelState | null>(null)

export function usePanel(): PanelState {
  const panel = useContext(PanelContext)
  if (!panel) throw new Error('Bloco do resumo fora do painel.')
  return panel
}

// ---- Caixa de edição -------------------------------------------------------------------------

function EditBox({ editing }: { editing: Editing }) {
  const { store } = usePanel()
  const { target } = editing
  const root = useRef<HTMLDivElement>(null)

  // Cursor no fim. Com várias caixas (antes, agora, motivo), começa na do "agora".
  useLayoutEffect(() => {
    const boxes = root.current?.querySelectorAll('textarea')
    const box = boxes?.[target.labels?.[1] === 'Agora' ? 1 : 0]
    box?.focus()
    box?.setSelectionRange(box.value.length, box.value.length)
  }, [target])

  // Clicar fora confirma. No "click", e não ao perder o foco: a caixa encolhe ao fechar e,
  // no meio do clique, o que você ia abrir sairia de baixo do mouse.
  useEffect(() => {
    let inside = true
    let pressed = false
    const has = (node: EventTarget | null): boolean => root.current?.contains(node as Node) ?? false
    const commit = (): void => {
      // Ao fechar, a própria caixa saindo da tela também perde o foco: não há o que confirmar.
      if (store.editing?.target === target) flushSync(() => void store.commit(target))
    }
    const onDown = (event: PointerEvent): void => {
      inside = has(event.target)
      pressed = true
    }
    const onUp = (): void => {
      pressed = false
      // Clique que não chega a ser clique (botão desligado, arrastar): confirma logo depois.
      if (!inside) window.setTimeout(commit)
    }
    const onClick = (event: Event): void => {
      if (!inside && !has(event.target)) commit()
    }
    const onLeave = (event: FocusEvent): void => {
      if (pressed || has(event.relatedTarget) || !document.hasFocus()) return
      commit()
    }
    const box = root.current
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('pointerup', onUp, true)
    document.addEventListener('click', onClick, true)
    box?.addEventListener('focusout', onLeave)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('pointerup', onUp, true)
      document.removeEventListener('click', onClick, true)
      box?.removeEventListener('focusout', onLeave)
    }
  }, [store, target])

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      // Só cancela a edição: a janela "Abrir maior" continua.
      event.stopPropagation()
      event.preventDefault()
      store.focusId = target.id
      store.cancel()
    } else if (event.key === 'Enter' && !event.shiftKey) {
      if (target.multiline && !event.ctrlKey) return
      event.preventDefault()
      store.focusId = target.id
      if (!store.commit(target)) store.focusId = null
    }
  }

  return (
    <div className="sum-edit" ref={root} onKeyDown={onKeyDown}>
      {target.values.map((_value, index) => {
        const label = target.labels?.[index]
        return (
          <label key={index} className="sum-edit__part">
            {label && <span className="text-caption">{label}</span>}
            <textarea
              className={`field sum-edit__field ${target.multiline ? 'sum-edit__field--tall' : ''}`}
              rows={1}
              aria-label={label ?? 'Editar'}
              defaultValue={editing.values[index]}
              onChange={(event) => {
                editing.values[index] = event.target.value
              }}
            />
          </label>
        )
      })}
      {editing.error && (
        <p className="notice" role="alert">
          {editing.error}
        </p>
      )}
      <span className="text-caption">
        {target.multiline ? 'Ctrl+Enter salva. Esc cancela.' : 'Enter salva. Esc cancela.'}
      </span>
    </div>
  )
}

/** Devolve o foco ao trecho quando a caixa dele fecha pelo teclado. */
function useFocusBack<T extends HTMLElement>(id: string, open: boolean) {
  const { store } = usePanel()
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    if (open || store.focusId !== id) return
    store.focusId = null
    ref.current?.focus()
  })
  return ref
}

/** Trecho que vira caixa de texto com um clique (ou Enter). */
export function Editable({
  target,
  className = '',
  children
}: {
  target: Target
  className?: string
  children: ReactNode
}) {
  const { store, readOnly } = usePanel()
  const editing = !readOnly && store.editing?.target.id === target.id ? store.editing : null
  const ref = useFocusBack<HTMLDivElement>(target.id, editing !== null)
  if (editing) return <EditBox editing={editing} />
  if (readOnly) return <div className={className}>{children}</div>

  const onClick = (event: MouseEvent): void => {
    // Link abre o link; arrastar para selecionar não abre a edição.
    if ((event.target as Element).closest('a, button, input')) return
    if (!window.getSelection()?.isCollapsed) return
    store.open(target)
  }
  return (
    <div
      ref={ref}
      className={`sum-editable ${className}`}
      tabIndex={0}
      title="Clique para editar"
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.target !== event.currentTarget) return
        event.preventDefault()
        store.open(target)
      }}
    >
      {children}
    </div>
  )
}

/** "Adicionar item", "Adicionar linha". */
export function Adder({
  label,
  target,
  onOpen
}: {
  label: string
  target: Target
  onOpen?(): void
}) {
  const { store, readOnly } = usePanel()
  const editing = !readOnly && store.editing?.target.id === target.id ? store.editing : null
  const ref = useFocusBack<HTMLDivElement>(target.id, editing !== null)
  if (readOnly) return null
  if (editing) return <EditBox editing={editing} />
  return (
    <div
      ref={ref}
      className="sum-add"
      role="button"
      tabIndex={0}
      onClick={() => {
        onOpen?.()
        store.open(target)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        onOpen?.()
        store.open(target)
      }}
    >
      {label}
    </div>
  )
}

export const Empty = () => <span className="sum-empty">vazio</span>

// ---- Copiar e apagar --------------------------------------------------------------------------

/** Copia um texto e diz "Copiado" por 2 segundos. O que não se vê na tela não vai junto. */
export function useCopy(): [boolean, (text: string) => void] {
  const { store } = usePanel()
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = (text: string): void => {
    navigator.clipboard.writeText(visible(text)).then(
      () => {
        setCopied(true)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setCopied(false), 2000)
      },
      () => store.fail('Não deu para copiar. Selecione o texto e use Ctrl+C.')
    )
  }
  return [copied, copy]
}

/** Botões que aparecem ao passar o mouse (ou com o foco do teclado). */
export function Actions({
  copy,
  onRename,
  onRemove
}: {
  copy?: () => string
  onRename?(): void
  onRemove?(): void
}) {
  const { readOnly } = usePanel()
  const [copied, toClipboard] = useCopy()
  return (
    <span className="sum-actions">
      {onRename && !readOnly && (
        <IconButton icon="rename" label="Mudar o nome" onClick={onRename} />
      )}
      {copy && <Button onClick={() => toClipboard(copy())}>{copied ? 'Copiado' : 'Copiar'}</Button>}
      {onRemove && !readOnly && (
        <IconButton icon="delete" label="Apagar" danger onClick={onRemove} />
      )}
    </span>
  )
}
