// "Sites com a sua conta" de uma automação (regra S18). Ela roda sem ninguém olhando, então não
// há cartão: vale só o que o dono marcou aqui, para o conteúdo que ele viu. Mudou o que ela faz,
// os sites param de valer até ele ler o que mudou e confirmar. Grava à parte dos passos, por um
// caminho que nenhuma ferramenta de agente tem.
import { useCallback, useEffect, useState } from 'react'
import { SITE_LEVELS, type AutomationSites, type SiteLevel, type WebSite } from '../../../../shared/automation'
import { messageOf } from '../../lib/errors'
import { ChangeList } from '../ChatView'
import { Button, IconButton } from '../ui/Button'

interface Props {
  automationId: string
  /** Muda quando a automação foi gravada: lê de novo. */
  stamp: string
  /** Sem passo de agente e sem site marcado, a seção não aparece. */
  hasAgent: boolean
}

export function WebSites({ automationId, stamp, hasAgent }: Props) {
  const [state, setState] = useState<AutomationSites | null>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    () =>
      window.api.automations
        .webSites(automationId)
        .then(setState)
        .catch((err) => setError(messageOf(err))),
    [automationId]
  )
  useEffect(() => void load(), [load, stamp])

  const act = async (work: Promise<AutomationSites>): Promise<boolean> => {
    setError(null)
    try {
      setState(await work)
      return true
    } catch (err) {
      await load()
      setError(messageOf(err))
      return false
    }
  }

  if (!state || (!hasAgent && state.sites.length === 0)) return null
  const { sites, suspended, changes, print } = state

  const save = (next: WebSite[]): Promise<boolean> =>
    act(window.api.automations.setWebSites(automationId, next))
  const add = async (): Promise<void> => {
    if (!text.trim()) return
    // Nasce em "Só ler"; repetir um site da lista não muda o que ele já tem.
    if (await save([{ host: text, level: 'read' }, ...sites])) setText('')
  }

  return (
    <section className="form-field web-sites" aria-label="Sites com a sua conta">
      <span className="form-field__label">Sites com a sua conta</span>
      {suspended && (
        <div className="web-sites__off" role="alert">
          <p>
            Esta automação mudou depois do seu sim. Ela não usa as suas contas até você ler o que mudou e
            confirmar.
          </p>
          <ChangeList changes={changes} />
          <Button
            variant="accent"
            onClick={() => void act(window.api.automations.confirmWebSites(automationId, print))}
          >
            Li e confirmo
          </Button>
        </div>
      )}
      {sites.length === 0 ? (
        <span className="form-field__hint">
          Sem sites aqui, esta automação navega sem as suas contas.
        </span>
      ) : (
        <ul className="web-sites__list">
          {sites.map((site) => (
            <li key={site.host} className="web-sites__row">
              <span className="truncate" title={site.host}>
                {site.host}
              </span>
              <select
                className="field"
                value={site.level}
                aria-label={`O que a automação pode em ${site.host}`}
                onChange={(event) => {
                  const level = event.target.value as SiteLevel
                  void save(sites.map((s) => (s === site ? { ...s, level } : s)))
                }}
              >
                {Object.entries(SITE_LEVELS).map(([level, name]) => (
                  <option key={level} value={level}>
                    {name}
                  </option>
                ))}
              </select>
              <IconButton
                icon="dismiss"
                label={`Retirar ${site.host}`}
                onClick={() => void save(sites.filter((s) => s !== site))}
              />
            </li>
          ))}
        </ul>
      )}
      {sites.some((site) => site.level === 'act') && (
        <p className="notice">A automação vai poder clicar e escrever neste site sem perguntar.</p>
      )}
      <form
        className="web-sites__row"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <input
          className="field"
          spellCheck={false}
          value={text}
          placeholder="ads.google.com"
          aria-label="Endereço do site"
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit">Adicionar site</Button>
      </form>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
