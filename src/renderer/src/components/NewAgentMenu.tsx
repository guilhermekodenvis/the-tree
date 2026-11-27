// Menu "novo agente" / "novo chat rápido": lista só os agentes prontos para uso
// (conta conectada ou chave salva), em um menu que não é cortado pelo painel.
import { useEffect, type ReactNode, type RefObject } from 'react'
import type { AgentId } from '../../../shared/types'
import { refreshAgentStatus, useReadyAgents } from '../hooks/useReadyAgents'
import { FloatingMenu } from './ui/FloatingMenu'

interface Props {
  anchor: RefObject<HTMLElement | null>
  align: 'start' | 'end'
  title: string
  onPick(agent: AgentId): void
  onClose(): void
  /** Itens extras no fim do menu (ex.: chave do Gemini). */
  footer?: ReactNode
}

export function NewAgentMenu({ anchor, align, title, onPick, onClose, footer }: Props) {
  const agents = useReadyAgents()

  // Confere de novo ao abrir (uma conta pode ter entrado ou saído fora do app); o menu
  // já mostra o que se sabia e se atualiza sozinho quando terminar.
  useEffect(() => void refreshAgentStatus(), [])

  return (
    <FloatingMenu anchor={anchor} align={align} onClose={onClose}>
      <p className="popover__title">{title}</p>
      {agents === null && <p className="popover__hint">Conferindo os modelos conectados…</p>}
      {agents?.length === 0 && (
        <p className="popover__hint">
          Nenhum modelo conectado. Conecte o Claude ou o ChatGPT em Modelos de IA.
        </p>
      )}
      {agents?.map((agent) => (
        <button
          key={agent.id}
          type="button"
          role="menuitem"
          className="popover__item"
          onClick={() => onPick(agent.id)}
        >
          <span className={`dot dot--${agent.id}`} />
          <span className="card__body">
            <span className="popover__item-name">{agent.name}</span>
            <span className="text-caption">{agent.tool}</span>
          </span>
        </button>
      ))}
      {footer}
    </FloatingMenu>
  )
}
