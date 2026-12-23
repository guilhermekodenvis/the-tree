// Medidor de uso do Claude e do ChatGPT, fixo no rodapé do menu lateral: o quanto já foi
// usado da janela mais cheia e quanto falta para ela renovar. Só texto, e não é botão: o
// detalhe está na dica. A escolha da janela e os textos ficam em shared/usage.ts.
import { useEffect, useState } from 'react'
import { usageLine, type AgentUsage } from '../../../shared/usage'

/** O tempo que falta anda sozinho entre uma leitura e outra. */
const TICK_MS = 20_000

export function UsageMeter({ collapsed }: { collapsed: boolean }) {
  const [usages, setUsages] = useState<AgentUsage[]>([])
  const [now, setNow] = useState(Date.now)

  useEffect(() => {
    const show = (list: AgentUsage[]): void => {
      setUsages(list)
      setNow(Date.now())
    }
    // Falha nunca aparece (S6): sem resposta, o rodapé só não é desenhado.
    window.api.usage.get().then(show, () => undefined)
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS)
    const stop = window.api.usage.onChange(show)
    return () => {
      window.clearInterval(timer)
      stop()
    }
  }, [])

  const lines = usages.flatMap((usage) => {
    const line = usageLine(usage, now)
    return line ? [{ agent: usage.agent, ...line }] : []
  })
  if (lines.length === 0) return null

  return (
    <div className="usage">
      <hr className="nav__divider" />
      <ul className="usage__list" aria-label="Uso do limite das contas">
        {lines.map((line) => (
          <li
            key={line.agent}
            className="usage__line"
            title={line.hint || undefined}
            aria-label={line.hint || line.name}
          >
            <span className={`dot dot--${line.agent}`} />
            {!collapsed && <span>{line.name}</span>}
            <span className={`usage__value usage__value--${line.level}`}>
              {collapsed ? line.short : line.text}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
