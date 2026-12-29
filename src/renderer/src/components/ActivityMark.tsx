// Sinais de uma conversa numa lista: o ponto do agente (pulsa enquanto ele trabalha) e o
// que vem depois do nome ("Espera você", resposta nova, parou com erro).
import { ACTIVITY_LABEL, signalLabel, type ActivitySignal } from '../../../shared/activity'
import type { ConversationActivity } from '../../../shared/activity'
import { whenText } from '../../../shared/usage'
import type { AgentId } from '../../../shared/types'

/** Bolinha de um sinal, com a dica dele (ou outra, como a contagem da aba). */
export function SignalDot({ signal, hint }: { signal: ActivitySignal; hint?: string }) {
  const label = hint ?? ACTIVITY_LABEL[signal]
  return (
    <span
      className={`badge-dot badge-dot--${signal}`}
      role="img"
      aria-label={label}
      title={label}
    />
  )
}

/** O que pede a sua atenção vem antes do que é só novidade. */
export function attentionOf(activity: ConversationActivity | undefined): ActivitySignal | null {
  return activity?.live === 'waiting' ? 'waiting' : (activity?.unseen ?? null)
}

interface Props {
  agent: AgentId
  activity: ConversationActivity | undefined
  /** Menu recolhido: não cabe texto, o sinal fica no canto do ponto. */
  corner?: boolean
}

export function AgentDot({ agent, activity, corner = false }: Props) {
  const working = activity?.live === 'working'
  const signal = corner ? attentionOf(activity) : null
  return (
    <span className="dot-anchor">
      <span
        className={`dot dot--${agent} ${working ? 'dot--busy' : ''}`}
        {...(working && {
          role: 'img',
          'aria-label': ACTIVITY_LABEL.working,
          title: ACTIVITY_LABEL.working
        })}
      />
      {signal && <SignalDot signal={signal} hint={signalLabel(signal, activity?.from)} />}
    </span>
  )
}

export function ActivityMark({ activity }: { activity: ConversationActivity | undefined }) {
  return (
    <>
      {activity?.live === 'waiting' && (
        <span className="waiting-mark" title={ACTIVITY_LABEL.waiting}>
          Espera você
        </span>
      )}
      {activity?.resumeAt && !activity.live && (
        <span className="resume-mark truncate">
          Continua {whenText(activity.resumeAt, Date.now())}
        </span>
      )}
      {activity?.unseen && <SignalDot signal={activity.unseen} hint={signalLabel(activity.unseen, activity.from)} />}
    </>
  )
}
