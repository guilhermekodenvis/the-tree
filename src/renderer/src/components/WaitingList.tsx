// "Em espera": mensagens que vão para o agente quando ele terminar, uma de cada vez. Fica
// logo acima da caixa de mensagem e só existe quando há alguma.
import type { WaitingMessage } from '../../../shared/types'
import { isEmptyDraft, useDraft } from '../lib/drafts'
import { Button } from './ui/Button'

interface Props {
  conversationId: string
  messages: WaitingMessage[]
  /** Por que a espera está parada; null = anda sozinha quando o agente terminar. */
  paused: string | null
  onSendNow(messageId: string): void
  onCancel(messageId: string): void
  /** Só nas suas: a de outro agente fica como ele escreveu. */
  onEdit(messageId: string): void
}

/** O começo do que vai: o texto ou, sem ele, quantos anexos e que skills. */
function startOf({ text, attachments, skills }: WaitingMessage): string {
  if (text.trim()) return text
  if (attachments.length > 0) {
    return attachments.length === 1 ? '1 anexo' : `${attachments.length} anexos`
  }
  return skills.map((s) => s.name).join(', ')
}

export function WaitingList({
  conversationId,
  messages,
  paused,
  onSendNow,
  onCancel,
  onEdit
}: Props) {
  // "Editar" devolve tudo à caixa: só com ela vazia, para não passar por cima de outro texto.
  const { draft, copying } = useDraft(conversationId)
  const occupied = !isEmptyDraft(draft) || copying > 0
  if (messages.length === 0) return null
  return (
    <section className="waiting" aria-label="Em espera">
      <div className="waiting__title">Em espera</div>
      {paused && <p className="text-caption">{paused}</p>}
      <ul className="waiting__list">
        {messages.map((message) => (
          <li key={message.id} className="waiting__row">
            <span className="waiting__text truncate" title={message.text}>
              {message.from ? `De ${message.from.name}` : 'Você'}: {startOf(message)}
            </span>
            {paused && <Button onClick={() => onSendNow(message.id)}>Enviar agora</Button>}
            {!message.from && (
              <Button
                disabled={occupied}
                title={occupied ? 'Envie ou apague o texto da caixa primeiro.' : undefined}
                onClick={() => onEdit(message.id)}
              >
                Editar
              </Button>
            )}
            <Button onClick={() => onCancel(message.id)}>Cancelar</Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
