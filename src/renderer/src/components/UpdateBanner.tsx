// Faixa no topo quando uma versão nova do The Tree já foi baixada: pergunta se pode
// reiniciar agora, e avisa quantos agentes param se você reiniciar. "Depois" esconde a faixa; a versão nova entra quando o app fechar.
import { useEffect, useState } from 'react'
import type { UpdateState } from '../../../shared/types'
import { Button } from './ui/Button'
import { Icon } from './ui/Icon'

function consequence(working: number): string {
  if (working === 0) {
    return 'Reinicie para usar. Suas conversas, abas e textos não enviados continuam.'
  }
  return working === 1
    ? 'Um agente está trabalhando e vai parar se você reiniciar agora.'
    : `${working} agentes estão trabalhando e vão parar se você reiniciar agora.`
}

export function UpdateBanner() {
  const [state, setState] = useState<UpdateState | null>(null)
  const [later, setLater] = useState<string | null>(null)

  useEffect(() => {
    void window.api.updates.state().then(setState)
    return window.api.updates.onChange(setState)
  }, [])

  if (state?.status !== 'ready' || !state.version || later === state.version) return null

  if (state.saving) {
    return (
      <div className="update-banner" role="status">
        <Icon name="refresh" />
        <span className="update-banner__text">
          Guardando uma cópia dos seus dados antes de instalar. O app reabre sozinho.
        </span>
      </div>
    )
  }

  return (
    <div className="update-banner" role="status">
      <Icon name="refresh" />
      <span className="update-banner__text">
        {state.backupFailed
          ? 'A atualização não entrou: não deu para guardar a cópia dos seus dados. Confira o espaço livre no disco e tente de novo. '
          : `A versão ${state.version} do The Tree está pronta. `}
        {(!state.backupFailed || state.working > 0) && consequence(state.working)}
      </span>
      <Button variant="accent" onClick={() => void window.api.updates.install()}>
        Reiniciar agora
      </Button>
      <Button onClick={() => setLater(state.version)}>Depois</Button>
    </div>
  )
}
