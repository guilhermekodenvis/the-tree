// Cartão de pergunta com opções, quando o agente quer que você escolha algo
// (AskUserQuestion do Claude, request_user_input do ChatGPT).
//
// Cada pergunta mostra as opções com a explicação delas; dá para marcar uma (ou várias,
// quando o agente permite) e escrever outra resposta. O bypass nunca responde por você:
// pergunta não é autorização.
//
// O que você já preencheu continua no cartão se sair da conversa e voltar (lib/drafts.ts).
import { useState } from 'react'
import type { AgentQuestion, ChatItem, QuestionAnswers } from '../../../shared/types'
import { useQuestionDraft, type ConversationRef } from '../lib/drafts'
import { Button } from './ui/Button'

type QuestionItem = Extract<ChatItem, { kind: 'question' }>

interface Filled {
  picked: string[]
  other: string
}

/**
 * Opções que valem e o texto escrito. Numa pergunta de uma escolha só, escrever
 * substitui a opção marcada.
 */
function valueOf(
  q: AgentQuestion,
  filled: Filled | undefined
): { options: string[]; text: string } {
  const text = (filled?.other ?? '').trim()
  return { options: !q.multiSelect && text ? [] : (filled?.picked ?? []), text }
}

/** Cartão cancelado: mostra o que você já tinha preenchido, para poder copiar. */
function cancelledText(item: QuestionItem): string {
  const values = item.questions.map((q) => valueOf(q, item.partial?.[q.id]))
  const options = values.flatMap((v) => v.options).join(', ')
  const texts = values.flatMap((v) => (v.text ? [v.text] : [])).join('; ')
  return [
    'Pergunta cancelada',
    ...(options ? [`Você tinha marcado: ${options}`] : []),
    ...(texts ? [`Você tinha escrito: ${texts}`] : [])
  ].join('. ')
}

export function QuestionCard({
  item,
  conversation,
  onAnswer
}: {
  item: QuestionItem
  conversation?: ConversationRef
  /** Sem isso (ex.: histórico de automação), o cartão só mostra. */
  onAnswer?(answers: QuestionAnswers | null): void
}) {
  if (item.state !== 'pending' || !onAnswer || !conversation) {
    return (
      <div className="question question--done">
        {item.questions.map((q) => (
          <div key={q.id} className="question__block">
            {q.header && <span className="question__chip">{q.header}</span>}
            <div className="question__text">{q.question}</div>
            {item.state === 'answered' && (
              <div className="question__answer">
                {(item.answers?.[q.id] ?? []).join(', ') || 'Sem resposta'}
              </div>
            )}
          </div>
        ))}
        <div className="text-caption">
          {item.state === 'answered' && 'Você respondeu.'}
          {item.state === 'dismissed' &&
            'Fechada sem resposta: o agente seguiu com a opção que achou melhor.'}
          {item.state === 'cancelled' &&
            (item.partial ? (
              <span className="question__partial">{cancelledText(item)}</span>
            ) : (
              'Pergunta cancelada.'
            ))}
          {item.state === 'pending' && 'Aguardando resposta.'}
        </div>
      </div>
    )
  }
  return <QuestionForm item={item} conversation={conversation} onAnswer={onAnswer} />
}

function QuestionForm({
  item,
  conversation,
  onAnswer
}: {
  item: QuestionItem
  conversation: ConversationRef
  onAnswer(answers: QuestionAnswers | null): void
}) {
  const [draft, setDraft] = useQuestionDraft(conversation, item.id)
  // Resposta sensível (ex.: senha): só aqui, enquanto o cartão está na tela.
  const [secrets, setSecrets] = useState<Record<string, Filled>>({})
  const [sending, setSending] = useState(false)

  const filledOf = (q: AgentQuestion): Filled =>
    (q.secret ? secrets : draft)[q.id] ?? { picked: [], other: '' }
  const fill = (q: AgentQuestion, change: Partial<Filled>): void => {
    const next = { ...filledOf(q), ...change }
    if (q.secret) setSecrets((prev) => ({ ...prev, [q.id]: next }))
    else setDraft((prev) => ({ ...prev, [q.id]: next }))
  }

  const answerOf = (q: AgentQuestion): string[] => {
    const { options, text } = valueOf(q, filledOf(q))
    return text ? [...options, text] : options
  }
  const ready = item.questions.every((q) => answerOf(q).length > 0)

  const toggle = (q: AgentQuestion, label: string): void => {
    if (!q.multiSelect) return fill(q, { picked: [label], other: '' })
    const { picked } = filledOf(q)
    fill(q, {
      picked: picked.includes(label) ? picked.filter((l) => l !== label) : [...picked, label]
    })
  }

  const send = (answers: QuestionAnswers | null): void => {
    setSending(true)
    onAnswer(answers)
  }

  return (
    <div className="question" role="group" aria-label="Pergunta do agente">
      {item.questions.map((q) => (
        <fieldset key={q.id} className="question__block">
          <legend className="question__legend">
            {q.header && <span className="question__chip">{q.header}</span>}
            <span className="question__text">{q.question}</span>
          </legend>
          {q.multiSelect && <span className="text-caption">Pode marcar mais de uma.</span>}
          <div className="question__options">
            {q.options.map((option) => {
              const checked = valueOf(q, filledOf(q)).options.includes(option.label)
              return (
                <label
                  key={option.label}
                  className={`question__option ${checked ? 'question__option--on' : ''}`}
                >
                  <input
                    type={q.multiSelect ? 'checkbox' : 'radio'}
                    name={`${item.id}:${q.id}`}
                    checked={checked}
                    onChange={() => toggle(q, option.label)}
                  />
                  <span className="card__body">
                    <span className="question__label">{option.label}</span>
                    {option.description && (
                      <span className="text-caption">{option.description}</span>
                    )}
                  </span>
                </label>
              )
            })}
          </div>
          {q.allowOther && (
            <input
              className="field"
              type={q.secret ? 'password' : 'text'}
              autoComplete="off"
              aria-label={`Outra resposta para: ${q.question}`}
              placeholder={q.options.length > 0 ? 'Outra resposta (opcional)' : 'Sua resposta'}
              value={filledOf(q).other}
              onChange={(event) => fill(q, { other: event.target.value })}
            />
          )}
        </fieldset>
      ))}
      <div className="question__actions">
        <Button
          variant="accent"
          disabled={!ready || sending}
          onClick={() => {
            const answers: QuestionAnswers = {}
            for (const q of item.questions) answers[q.id] = answerOf(q)
            send(answers)
          }}
        >
          Responder
        </Button>
        <Button disabled={sending} onClick={() => send(null)}>
          Fechar sem responder
        </Button>
      </div>
    </div>
  )
}
