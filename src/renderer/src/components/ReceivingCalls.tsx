// "Recebendo chamadas de fora", no menu, acima do medidor (S15): fica à vista enquanto o túnel está de
// pé. O clique abre a lista das automações que podem ser rodadas pela internet.
import { useEffect, useState } from 'react'
import type { TunnelState } from '../../../shared/webhook'
import { Icon } from './ui/Icon'
import { Modal } from './ui/Modal'

export function ReceivingCalls({ collapsed }: { collapsed: boolean }) {
  const [tunnel, setTunnel] = useState<TunnelState | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const load = (): void => void window.api.webhook.tunnel().then(setTunnel, () => undefined)
    load()
    return window.api.webhook.onChanged(load)
  }, [])

  if (!tunnel || tunnel.status === 'closed') return null
  const n = tunnel.using.length
  const text = tunnel.status === 'open' ? 'Recebendo chamadas de fora' : 'Abrindo as chamadas de fora…'
  const tip =
    n === 1 ? '1 automação pode ser rodada pela internet.' : `${n} automações podem ser rodadas pela internet.`
  return (
    <>
      <button type="button" className="receiving" title={`${text}. ${tip}`} onClick={() => setOpen(true)}>
        <Icon name="globe" />
        {!collapsed && <span>{text}</span>}
      </button>
      {open && (
        <Modal title="Chamadas de fora" onClose={() => setOpen(false)}>
          <div className="webhook__content">
            <p>
              {tunnel.status === 'retrying' && 'Sem conexão. Tentando de novo… '}
              {tip} Para desligar, abra a automação e clique em Gatilho.
            </p>
            <ul className="settings-list">
              {tunnel.using.map((u) => (
                <li key={u.automationId} className="settings-row">
                  <div className="card__body">
                    <span className="settings-row__name">{u.name}</span>
                    <span className="text-caption">{u.project}</span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </Modal>
      )}
    </>
  )
}
