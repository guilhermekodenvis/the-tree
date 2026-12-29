// Menu suspenso preso a um botão, desenhado por cima de tudo (direto no <body>).
// Os menus dentro de painéis com rolagem ou com `overflow: hidden` (menu lateral,
// lista de agentes) ficavam cortados pela borda do painel; aqui ele sai do painel e
// só se ajusta para não passar da borda da janela.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

interface Props {
  /** Elemento em volta do botão que abre o menu; o menu fica logo abaixo dele. */
  anchor: RefObject<HTMLElement | null>
  /** 'start' alinha a borda esquerda do menu com a do botão; 'end', a direita. */
  align: 'start' | 'end'
  className?: string
  /** 'menu' (padrão): lista de ações. 'dialog': caixa com campos. */
  role?: 'menu' | 'dialog'
  /** Nome da caixa para leitores de tela. */
  label?: string
  onClose(): void
  children: ReactNode
}

export function FloatingMenu({ anchor, align, className, role = 'menu', label, onClose, children }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  // Mede antes de pintar, para o menu não piscar no lugar errado.
  useLayoutEffect(() => {
    const place = (): void => {
      const button = anchor.current?.getBoundingClientRect()
      const menu = ref.current
      if (!button || !menu) return
      // Folga até a borda da janela = o mesmo espaço que separa o menu do botão.
      const gap = parseFloat(getComputedStyle(menu).marginTop) || 0
      const width = menu.offsetWidth
      const wanted = align === 'start' ? button.left : button.right - width
      const left = Math.max(gap, Math.min(wanted, window.innerWidth - width - gap))
      setPosition({ left, top: button.bottom })
    }
    place()
    // O conteúdo pode mudar de largura depois de aberto (ex.: lista que termina de carregar).
    const observer = new ResizeObserver(place)
    if (ref.current) observer.observe(ref.current)
    window.addEventListener('resize', place)
    // Rolagem em qualquer painel move o botão; captura pega todas.
    window.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchor, align])

  // Quem usa passa uma função nova a cada desenho; guardada aqui, o efeito abaixo roda
  // só ao abrir (senão o foco voltaria ao primeiro item a cada atualização da tela).
  const close = useRef(onClose)
  close.current = onClose

  // Fecha ao clicar fora (menos no próprio botão, que já alterna) ou apertar Esc.
  useEffect(() => {
    const onPointer = (event: PointerEvent): void => {
      const target = event.target as Node
      if (ref.current?.contains(target) || anchor.current?.contains(target)) return
      close.current()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        close.current()
        anchor.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    ref.current?.querySelector<HTMLElement>(role === 'dialog' ? 'textarea, input, button' : 'button')?.focus()
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [anchor, role])

  return createPortal(
    <div
      ref={ref}
      role={role}
      aria-label={label}
      className={`popover popover--floating ${className ?? ''}`}
      // Antes de medir fica transparente (e não escondido), para poder receber o foco.
      style={position ? { left: position.left, top: position.top } : { opacity: 0 }}
    >
      {children}
    </div>,
    document.body
  )
}
