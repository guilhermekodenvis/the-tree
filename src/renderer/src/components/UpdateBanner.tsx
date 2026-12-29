// Faixa no topo quando uma versão nova do The Tree já foi baixada: pergunta se pode reiniciar
// agora, e avisa quantos agentes param se você reiniciar. "Depois" esconde a faixa; a versão
// nova entra quando o app fechar. Se a cópia dos dados falhou, diz por quê e deixa você
// escolher atualizar sem ela, em dois cliques.
import { useEffect, useState, type ReactNode } from 'react'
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

function failure(version: string, failed: NonNullable<UpdateState['backupFailed']>): string {
  if (!failed.space) {
    return `A versão ${version} não entrou: não deu para guardar a cópia dos seus dados. Nada foi perdido.`
  }
  const free = failed.missingGb ? `Libere cerca de ${failed.missingGb} GB` : 'Libere espaço'
  return `A versão ${version} não entrou: falta espaço no disco para a cópia dos seus dados. ${free} e tente de novo.`
}

export function UpdateBanner() {
  const [state, setState] = useState<UpdateState | null>(null)
  const [later, setLater] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    void window.api.updates.state().then(setState)
    return window.api.updates.onChange(setState)
  }, [])

  if (state?.status !== 'ready' || !state.version || later === state.version) return null
  const { version, working, backupFailed: failed } = state
  const more = working > 0 ? ` ${consequence(working)}` : ''

  let text: string
  let buttons: ReactNode = null
  if (state.saving) {
    text = 'Guardando uma cópia dos seus dados antes de instalar. O app reabre sozinho.'
  } else if (failed && confirming) {
    text = `Sem a cópia, se a versão ${version} estragar algo, não dá para trazer de volta suas conversas e configurações de hoje.${more}`
    buttons = (
      <>
        <Button onClick={() => void window.api.updates.install(true)}>Atualizar mesmo assim</Button>
        <Button variant="accent" onClick={() => setConfirming(false)}>
          Cancelar
        </Button>
      </>
    )
  } else if (failed) {
    text = failure(version, failed) + more
    buttons = (
      <>
        <Button variant="accent" onClick={() => void window.api.updates.install()}>
          Tentar de novo
        </Button>
        <Button onClick={() => setConfirming(true)}>Atualizar sem cópia</Button>
        <Button onClick={() => setLater(version)}>Depois</Button>
      </>
    )
  } else {
    text = `A versão ${version} do The Tree está pronta. ${consequence(working)}`
    buttons = (
      <>
        <Button variant="accent" onClick={() => void window.api.updates.install()}>
          Reiniciar agora
        </Button>
        <Button onClick={() => setLater(version)}>Depois</Button>
      </>
    )
  }

  return (
    <div className="update-banner" role="status">
      <Icon name="refresh" />
      <span className="update-banner__text">{text}</span>
      {buttons}
    </div>
  )
}
