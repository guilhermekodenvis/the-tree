// Janela por cima da tela: título, X, Esc para fechar, e o Tab não sai dela.
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { IconButton } from './Button'

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'

interface Props {
  title: string
  className?: string
  onClose(): void
  children: ReactNode
  /** Fica embaixo, sem rolar com o conteúdo. */
  footer?: ReactNode
}

export function Modal({ title, className = '', onClose, children, footer }: Props) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    if (!box.current?.contains(before)) box.current?.focus()
    return () => before?.focus?.()
  }, [])
  // O botão com o foco sumiu ou desligou: sem isto o Esc e o Tab parariam de funcionar.
  useEffect(() => {
    if (document.activeElement === document.body) box.current?.focus()
  })

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onClose()
    }
    if (event.key !== 'Tab') return
    const all = [...(box.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
    if (all.length === 0) return
    const at = document.activeElement
    const [first, last] = [all[0], all[all.length - 1]]
    if (event.shiftKey ? at === first || at === box.current : at === last) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
    }
  }

  return (
    <div className="modal-backdrop">
      <div
        ref={box}
        className={`modal ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="modal__header">
          <h2 className="modal__title">{title}</h2>
          <IconButton icon="dismiss" label="Fechar" onClick={onClose} />
        </header>
        <div className="modal__body">{children}</div>
        {footer && <footer className="modal__footer">{footer}</footer>}
      </div>
    </div>
  )
}
