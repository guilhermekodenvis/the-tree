// O endereço das chamadas de fora (S15). O app não entra na Cloudflare: o endereço e o arquivo do túnel
// são criados uma vez, por fora, e aqui o dono só diz quais são. O app guarda o caminho do arquivo e
// nunca o abre.
import { useEffect, useState } from 'react'
import type { TunnelState } from '../../../../shared/webhook'
import { messageOf } from '../../lib/errors'
import { Button } from '../ui/Button'

/** Como o cartão de Conectores conta a situação. */
export function tunnelDetail({ status, program, using }: TunnelState): string {
  if (!program) return 'Falta o programa do túnel'
  if (using.length === 0) return 'Fechado'
  if (status === 'open') return 'Aberto'
  return status === 'retrying' ? 'Sem conexão. Tentando de novo…' : 'Abrindo…'
}

export function TunnelForm({ onDone, onCancel }: { onDone(message?: string): void; onCancel(): void }) {
  const [state, setState] = useState<TunnelState | null>(null)
  const [address, setAddress] = useState('')
  const [file, setFile] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    window.api.webhook.tunnel().then(
      (now) => {
        setState(now)
        setAddress(now.address ?? '')
        setFile(now.file)
      },
      (err) => setError(messageOf(err))
    )
  }, [])

  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      await window.api.webhook.setTunnel(address, file)
      onDone('Endereço guardado. Agora ligue "Chamadas de fora" no Gatilho de uma automação.')
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="key-form"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <p>
        O endereço é criado uma vez, na sua conta da Cloudflare, fora do The Tree. Quem prepara entrega a você
        o endereço e o arquivo do túnel.
      </p>
      <p className="text-caption">
        O túnel só abre com uma automação ligada, e leva só até ela. Nada mais deste computador fica exposto. O
        The Tree guarda onde o arquivo está e nunca o abre.
      </p>
      {state && !state.program && (
        <p className="notice" role="alert">
          O programa do túnel (cloudflared, da Cloudflare) não está neste computador. Sem ele, nada de fora
          chega. Depois de instalar, volte aqui.
        </p>
      )}
      <label className="form-field">
        <span className="form-field__label">Endereço</span>
        <input
          className="field"
          spellCheck={false}
          placeholder="chamadas.seusite.com.br"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
        />
      </label>
      <div className="form-field">
        <span className="form-field__label">Arquivo do túnel</span>
        <span className="text-mono webhook__value">{file || 'Nenhum escolhido'}</span>
        <div className="key-form__actions">
          <Button
            icon="folder"
            onClick={() =>
              void window.api.webhook.pickFile().then(
                (picked) => picked && setFile(picked),
                (err) => setError(messageOf(err))
              )
            }
          >
            Escolher arquivo
          </Button>
        </div>
      </div>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      <div className="key-form__actions">
        <Button variant="accent" type="submit" disabled={saving || !address.trim() || !file}>
          {saving ? 'Guardando…' : 'Guardar'}
        </Button>
        <Button onClick={onCancel}>Cancelar</Button>
      </div>
    </form>
  )
}
