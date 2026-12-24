// "Em espera": mensagens que vão para o agente quando ele terminar, uma de cada vez. Fica
// logo acima da caixa de mensagem e só existe quando há alguma.
import type { WaitingMessage } from '../../../shared/types'
import { Button } from './ui/Button'

interface Props {
  messages: WaitingMessage[]
  /** Por que a espera está parada; null = anda sozinha quando o agente terminar. */
  paused: string | null
  onSendNow(messageId: string): void
  onCancel(messageId: string): void
}

export function WaitingList({ messages, paused, onSendNow, onCancel }: Props) {
  if (messages.length === 0) return null
  return (
    <section className="waiting" aria-label="Em espera">
      <div className="waiting__title">Em espera</div>
      {paused && <p className="text-caption">{paused}</p>}
      <ul className="waiting__list">
        {messages.map((message) => (
          <li key={message.id} className="waiting__row">
            <span className="waiting__text truncate" title={message.text}>
              {message.from ? `De ${message.from.name}` : 'Você'}: {message.text}
            </span>
            {paused && <Button onClick={() => onSendNow(message.id)}>Enviar agora</Button>}
            <Button onClick={() => onCancel(message.id)}>Cancelar</Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
