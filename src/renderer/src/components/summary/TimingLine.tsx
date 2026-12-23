// Linha do app, logo abaixo da barra do painel: quanto falta, quanto passou ou quanto levou
// a resposta desta conversa. Não faz parte do resumo, não se edita e não vai para agente.
import { useMemo } from 'react'
import { useTiming } from '../../lib/timing'
import { Icon } from '../ui/Icon'

export function TimingLine({ conversationId }: { conversationId: string }) {
  const timing = useTiming(conversationId)
  // O leitor de tela ouve o começo, "passou do previsto" e o fim, não cada minuto.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const spoken = useMemo(() => timing?.line ?? '', [timing?.phase])
  if (!timing) return null
  const { line, hint, late } = timing
  return (
    <div className="timing">
      <p
        className={`timing__line text-caption ${late ? 'timing__line--late' : ''}`}
        tabIndex={hint ? 0 : undefined}
        title={hint ?? undefined}
      >
        <Icon name="clock" />
        <span>{line}</span>
      </p>
      {hint && (
        // O mouse vê a dica do Windows; o teclado, esta.
        <span className="timing__hint" aria-hidden="true">
          {hint}
        </span>
      )}
      <span className="visually-hidden" role="status">
        {spoken}
      </span>
    </div>
  )
}
