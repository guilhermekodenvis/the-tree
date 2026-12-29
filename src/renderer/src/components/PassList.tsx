// "Permitir as próximas 5" em andamento: para quem este agente ainda envia sem cartão, e quantas.
import type { SendPass } from '../../../shared/types'
import { Button } from './ui/Button'

interface Props {
  agent: string
  passes: SendPass[]
  onCancel(to: string): void
}

export function PassList({ agent, passes, onCancel }: Props) {
  if (passes.length === 0) return null
  return (
    <section className="waiting" aria-label="Envios já permitidos">
      <ul className="waiting__list">
        {passes.map((pass) => (
          <li key={pass.to} className="waiting__row">
            <span className="waiting__text truncate">
              {agent} pode enviar mais {pass.left} para {pass.name}
            </span>
            <Button onClick={() => onCancel(pass.to)}>Cancelar</Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
