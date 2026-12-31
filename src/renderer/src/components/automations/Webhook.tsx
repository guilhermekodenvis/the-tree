// "Chamadas de fora" de uma automação (regra S15). Só esta tela liga: o dono lê o conteúdo inteiro, e o
// sim vale para ele. A chave aparece uma vez, logo depois de ser criada.
import { useCallback, useEffect, useRef, useState } from 'react'
import { formatDateTime } from '../../../../shared/automation'
import { powerKey } from '../../../../shared/integrity'
import {
  DAY_LIMIT,
  HOUR_LIMIT,
  pauseText,
  type WebhookContent,
  type WebhookKey,
  type WebhookState
} from '../../../../shared/webhook'
import { messageOf } from '../../lib/errors'
import { ChangeList } from '../ChatView'
import { OffNote } from '../OffNote'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'

function useWebhook(automationId: string): WebhookState | null {
  const [state, setState] = useState<WebhookState | null>(null)
  const load = useCallback(() => {
    window.api.webhook.state(automationId).then(setState, () => undefined)
  }, [automationId])
  useEffect(() => {
    setState(null)
    load()
    return window.api.webhook.onChanged(load)
  }, [load])
  return state
}

/** Aviso no quadro, para quem não está com o painel do Gatilho aberto. */
export function WebhookPaused({ automationId, onOpen }: { automationId: string; onOpen(): void }) {
  const state = useWebhook(automationId)
  if (!state?.paused) return null
  return (
    <p className="notice automation__notice">
      Esta automação não recebe mais chamadas de fora.{' '}
      <button type="button" className="link" onClick={onOpen}>
        Ver o motivo
      </button>
    </p>
  )
}

interface Props {
  automationId: string
  name: string
  /** A chave "Ligada" do horário: desligada, a automação também recusa chamadas. */
  enabled: boolean
}

export function Webhook({ automationId, name, enabled }: Props) {
  const state = useWebhook(automationId)
  const [reading, setReading] = useState(false)
  const [key, setKey] = useState<(WebhookKey & { fresh: boolean }) | null>(null)
  const [swapping, setSwapping] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!state) return null
  const { on, address, paused, today, createdAt } = state

  const act = async (work: Promise<unknown>): Promise<void> => {
    setError(null)
    try {
      await work
    } catch (err) {
      setError(messageOf(err))
    }
  }
  const swap = async (): Promise<void> => {
    setSwapping(false)
    setKey({ ...(await window.api.webhook.swapKey(automationId)), fresh: false })
  }

  return (
    <section className="form-field webhook" aria-label="Chamadas de fora">
      <div className="settings-row">
        <span className="form-field__label">Chamadas de fora</span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Chamadas de fora"
          className="switch switch--accent"
          disabled={!on && !address}
          onClick={() => (on ? void act(window.api.webhook.turnOff(automationId)) : setReading(true))}
        >
          {on ? 'Ligadas' : 'Desligadas'}
          <span className="switch__track">
            <span className="switch__thumb" />
          </span>
        </button>
      </div>
      <span className="form-field__hint">
        {!on && !address
          ? 'Prepare o endereço em Conectores primeiro.'
          : 'Outro sistema pode rodar esta automação pela internet. Só funciona com o The Tree aberto.'}
      </span>
      <OffNote keys={[powerKey.one('webhook', automationId)]} />
      {on && !address && (
        <p className="notice">O endereço saiu de Conectores. Nada chega até você preparar outro.</p>
      )}
      {on && !enabled && (
        <p className="notice">Esta automação está desligada: as chamadas são recusadas até você ligá-la.</p>
      )}
      {on && paused && (
        <div className="web-sites__off" role="alert">
          <p>{pauseText(paused, formatDateTime(paused.at))} As chamadas são recusadas até você confirmar.</p>
          <Button variant="accent" onClick={() => setReading(true)}>
            Ver o que mudou
          </Button>
        </div>
      )}
      {on && (
        <>
          {address && <Copy label="Endereço" text={address} button="Copiar endereço" />}
          <span className="form-field__hint">
            Chave criada em {formatDateTime(createdAt ?? 0)}. Ela não aparece de novo.
          </span>
          <span className="form-field__hint">
            Hoje: {today.accepted} {today.accepted === 1 ? 'aceita' : 'aceitas'}, {today.refused}{' '}
            {today.refused === 1 ? 'recusada' : 'recusadas'}. Limite de {HOUR_LIMIT} por hora e {DAY_LIMIT} por
            dia. As outras são recusadas.
          </span>
          {swapping ? (
            <div className="settings-confirm">
              <p>Trocar a chave? O sistema que usa a atual para de funcionar.</p>
              <div className="key-form__actions">
                <Button variant="accent" onClick={() => void act(swap())}>
                  Trocar
                </Button>
                <Button onClick={() => setSwapping(false)}>Cancelar</Button>
              </div>
            </div>
          ) : (
            <div className="key-form__actions">
              <Button onClick={() => setSwapping(true)}>Trocar a chave</Button>
            </div>
          )}
        </>
      )}
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {reading && (
        <ReadWindow
          automationId={automationId}
          name={name}
          again={on}
          onKey={(made) => {
            setReading(false)
            setKey({ ...made, fresh: true })
          }}
          onClose={() => setReading(false)}
        />
      )}
      {key && <KeyWindow made={key} fresh={key.fresh} onClose={() => setKey(null)} />}
    </section>
  )
}

/** O conteúdo inteiro. O botão só acende quando o dono chega ao fim. */
function ReadWindow({
  automationId,
  name,
  again,
  onKey,
  onClose
}: {
  automationId: string
  name: string
  /** Já estava ligada: confirma o que mudou, com a mesma chave. */
  again: boolean
  onKey(made: WebhookKey): void
  onClose(): void
}) {
  const [content, setContent] = useState<WebhookContent | null>(null)
  const [read, setRead] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const end = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    setRead(false)
    try {
      setContent(await window.api.webhook.content(automationId))
    } catch (err) {
      setError(messageOf(err))
    }
  }, [automationId])
  useEffect(() => void load(), [load])

  useEffect(() => {
    if (!content || !end.current) return
    const watch = new IntersectionObserver((seen) => {
      if (seen.some((s) => s.isIntersecting)) setRead(true)
    })
    watch.observe(end.current)
    return () => watch.disconnect()
  }, [content])

  const go = async (): Promise<void> => {
    if (!content) return
    setBusy(true)
    setError(null)
    try {
      if (again) {
        await window.api.webhook.confirm(automationId, content.print)
        onClose()
      } else onKey(await window.api.webhook.turnOn(automationId, content.print))
    } catch (err) {
      setError(messageOf(err))
      // Mudou enquanto ele lia: a tela mostra a versão nova, e ele lê de novo.
      await load()
    } finally {
      setBusy(false)
    }
  }

  const blocked = !content || content.problems.length > 0
  return (
    <Modal
      title={again ? `Confirmar chamadas de fora em "${name}"?` : `Ligar chamadas de fora em "${name}"?`}
      onClose={onClose}
      footer={
        <>
          {!blocked && !read && <span className="text-caption webhook__wait">Leia até o fim.</span>}
          <Button variant="accent" disabled={blocked || !read || busy} onClick={() => void go()}>
            {busy ? (again ? 'Confirmando…' : 'Ligando…') : again ? 'Confirmar' : 'Ligar'}
          </Button>
          <Button onClick={onClose}>Cancelar</Button>
        </>
      }
    >
      <div className="webhook__content">
        {error && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        {!content && !error && <p className="text-caption">Lendo…</p>}
        {content && (
          <>
            {content.problems.map((problem, index) => (
              <p key={index} className="notice" role="alert">
                {problem}
              </p>
            ))}
            <p>
              Quem tiver a chave roda tudo o que está abaixo, sem perguntar a você. Leia até o fim.
            </p>
            <p className="text-caption">
              O agente lê os arquivos do projeto, menos senhas e chaves (.env, .git e parecidos), e só escreve
              na pasta &quot;recebidos&quot; dele. Sem comandos, sem internet, sem as suas contas e sem as
              ferramentas do projeto. O texto que chega é só informação. A Cloudflare consegue
              ver o texto que passa. O texto fica no histórico.
            </p>
            {content.changes.length > 0 && (
              <section className="webhook__content">
                <h3 className="settings-row__name">O que mudou</h3>
                <ChangeList changes={content.changes} />
              </section>
            )}
            <h3 className="settings-row__name">O que ela faz</h3>
            {content.parts.map((part, index) => (
              <div key={index} className="chat__change">
                <span className="text-caption">{part.label}</span>
                <pre className="permission__detail">{part.text}</pre>
              </div>
            ))}
            <p className="text-caption">
              Se qualquer parte mudar, por qualquer um, as chamadas param até você ler e confirmar de novo.
              Arquivos do projeto que o agente lê enquanto roda não entram nesta conferência.
            </p>
            <div ref={end} className="webhook__end" />
          </>
        )}
      </div>
    </Modal>
  )
}

/** A única vez em que a chave aparece. */
function KeyWindow({ made, fresh, onClose }: { made: WebhookKey; fresh: boolean; onClose(): void }) {
  return (
    <Modal
      title={fresh ? 'Chamadas de fora ligadas' : 'Chave nova'}
      onClose={onClose}
      footer={
        <Button variant="accent" onClick={onClose}>
          Já copiei
        </Button>
      }
    >
      <div className="webhook__content">
        <p className="notice">Copie a chave agora. Ela não aparece de novo.</p>
        <Copy label="Endereço" text={made.address} button="Copiar endereço" />
        <Copy label="Chave" text={made.key} button="Copiar chave" />
        <p className="text-caption">
          No outro sistema, use o método POST, com o cabeçalho Authorization valendo a palavra Bearer, um
          espaço e a chave. O texto vai no corpo, com até 20 mil caracteres.
        </p>
      </div>
    </Modal>
  )
}

function Copy({ label, text, button }: { label: string; text: string; button: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="form-field">
      <span className="form-field__label">{label}</span>
      <code className="text-mono webhook__value">{text}</code>
      <div className="key-form__actions">
        <Button
          onClick={() =>
            void navigator.clipboard.writeText(text).then(
              () => setCopied(true),
              () => undefined
            )
          }
        >
          {copied ? 'Copiado' : button}
        </Button>
      </div>
    </div>
  )
}
