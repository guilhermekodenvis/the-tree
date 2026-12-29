// "Rodar agora": o botão abre uma caixa com a orientação opcional desta execução.
// Enter roda, Shift+Enter quebra a linha; vazio roda sem texto. A caixa fechada ou com erro
// guarda o que foi escrito.
import { useRef, useState } from 'react'
import { GUIDANCE_LIMIT } from '../../../../shared/automation'
import { Button } from '../ui/Button'
import { FloatingMenu } from '../ui/FloatingMenu'

/** A partir daqui o contador aparece. */
export const COUNT_FROM = 3500

const number = (n: number): string => n.toLocaleString('pt-BR')

/** "3.620 de 4.000", só perto do limite. */
export function TextCount({ length }: { length: number }) {
  if (length < COUNT_FROM) return null
  return (
    <span className={`text-count ${length > GUIDANCE_LIMIT ? 'text-count--over' : ''}`} role="status">
      {number(length)} de {number(GUIDANCE_LIMIT)}
    </span>
  )
}

interface Props {
  disabled: boolean
  title?: string
  /** O texto chega a algum passo; se não, a caixa avisa. */
  used: boolean
  /** Põe para rodar; erro = não começou. */
  onRun(guidance: string): Promise<void>
}

export function RunNow({ disabled, title, used, onRun }: Props) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [running, setRunning] = useState(false)
  const [failed, setFailed] = useState(false)
  const length = text.trim().length
  const blocked = running || length > GUIDANCE_LIMIT

  const run = async (): Promise<void> => {
    if (blocked) return
    setRunning(true)
    setFailed(false)
    try {
      await onRun(text.trim())
      setText('')
      setOpen(false)
    } catch {
      setFailed(true)
    } finally {
      setRunning(false)
    }
  }

  return (
    <span ref={anchor}>
      <Button
        variant="accent"
        icon="play"
        disabled={disabled}
        title={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((now) => !now)}
      >
        Rodar agora
      </Button>
      {open && (
        <FloatingMenu
          anchor={anchor}
          align="end"
          role="dialog"
          label="Rodar agora"
          className="popover--wide run-now"
          onClose={() => setOpen(false)}
        >
          <label className="form-field">
            <span className="form-field__label">Orientação para esta execução (opcional)</span>
            <textarea
              className="field run-now__text"
              rows={3}
              value={text}
              placeholder="Ex.: foque só nos clientes de Portugal"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
                e.preventDefault()
                void run()
              }}
            />
          </label>
          <p className="text-caption">O texto fica no histórico. Os agentes deste projeto podem ler.</p>
          {!used && length > 0 && (
            <p className="text-caption">Esta automação não usa a orientação. O texto só fica no histórico.</p>
          )}
          {failed && (
            <p className="notice" role="alert">
              Não deu para começar. Tente de novo.
            </p>
          )}
          <div className="run-now__actions">
            <TextCount length={length} />
            <Button variant="accent" icon="play" disabled={blocked} onClick={() => void run()}>
              {running ? 'Rodando…' : 'Rodar'}
            </Button>
          </div>
        </FloatingMenu>
      )}
    </span>
  )
}
