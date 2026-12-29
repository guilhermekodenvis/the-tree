// O limite de uso acabou no meio de uma resposta (S22): continuar sozinho na hora, cancelar, ou a
// pergunta de quando a hora passou com o app fechado. Só o dono responde aqui.
import type { LimitResumeState } from '../../../shared/types'
import { whenText } from '../../../shared/usage'
import { Button } from './ui/Button'

interface Props {
  resume: LimitResumeState | null
  /** Nome da IA ("Claude"). */
  ai: string
  onTurnOn(): void
  onAnswer(go: boolean): void
}

export function ResumeLine({ resume, ai, onTurnOn, onAnswer }: Props) {
  if (!resume) return null
  const when = whenText(resume.at, Date.now())
  const text = {
    offer: () => `O limite do ${ai} acabou. Renova ${when}.`,
    scheduled: () => `O limite do ${ai} acabou. Continua sozinho ${when}.`,
    closed: () => `O limite renovou ${when}, com o app fechado. Continuar de onde parou?`,
    turns: () =>
      `O limite renovou ${when}, mas os agentes já trocaram 10 mensagens sem você. Continuar de onde parou?`,
    failed: () => `O limite renovou ${when}, mas não deu para continuar. Tentar de onde parou?`
  }[resume.state === 'ask' ? resume.why : resume.state]()
  return (
    <section className="waiting" aria-label="Limite de uso">
      <div className="waiting__row resume-line">
        <span className="resume-line__text" role="status">
          {text}
        </span>
        {resume.state === 'offer' && <Button onClick={onTurnOn}>Continuar sozinho {when}</Button>}
        {resume.state === 'scheduled' && <Button onClick={() => onAnswer(false)}>Cancelar</Button>}
        {resume.state === 'ask' && (
          <>
            <Button variant="accent" onClick={() => onAnswer(true)}>
              Continuar
            </Button>
            <Button onClick={() => onAnswer(false)}>Deixar parado</Button>
          </>
        )}
      </div>
    </section>
  )
}
