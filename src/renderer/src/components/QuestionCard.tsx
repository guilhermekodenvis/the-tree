// Cartão de pergunta com opções, quando o agente quer que você escolha algo
// (AskUserQuestion do Claude, request_user_input do ChatGPT).
//
// Cada pergunta mostra as opções com a explicação delas; dá para marcar uma (ou várias,
// quando o agente permite) e escrever outra resposta. O bypass nunca responde por você:
// pergunta não é autorização.
import { useState } from 'react'
import type { AgentQuestion, ChatItem, QuestionAnswers } from '../../../shared/types'
import { Button } from './ui/Button'

type QuestionItem = Extract<ChatItem, { kind: 'question' }>

export function QuestionCard({
  item,
  onAnswer
}: {
  item: QuestionItem
  /** Sem isso (ex.: histórico de automação), o cartão só mostra. */
  onAnswer?(answers: QuestionAnswers | null): void
}) {
  // Opções marcadas e texto escrito, por pergunta.
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [other, setOther] = useState<Record<string, string>>({})
  const [sending, setSending] = useState(false)

  const answerOf = (q: AgentQuestion): string[] => {
    const text = (other[q.id] ?? '').trim()
    const chosen = picked[q.id] ?? []
    // Numa pergunta de uma escolha só, escrever substitui a opção marcada.
    if (!q.multiSelect && text) return [text]
    return text ? [...chosen, text] : chosen
  }
  const ready = item.questions.every((q) => answerOf(q).length > 0)

  if (item.state !== 'pending' || !onAnswer) {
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
          {item.state === 'cancelled' && 'Pergunta cancelada.'}
          {item.state === 'pending' && 'Aguardando resposta.'}
        </div>
      </div>
    )
  }

  const toggle = (q: AgentQuestion, label: string): void =>
    setPicked((prev) => {
      const current = prev[q.id] ?? []
      if (!q.multiSelect) return { ...prev, [q.id]: [label] }
      return {
        ...prev,
        [q.id]: current.includes(label) ? current.filter((l) => l !== label) : [...current, label]
      }
    })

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
              const checked =
                (picked[q.id] ?? []).includes(option.label) &&
                !(!q.multiSelect && (other[q.id] ?? '').trim())
              return (
                <label
                  key={option.label}
                  className={`question__option ${checked ? 'question__option--on' : ''}`}
                >
                  <input
                    type={q.multiSelect ? 'checkbox' : 'radio'}
                    name={`${item.id}:${q.id}`}
                    checked={checked}
                    onChange={() => {
                      toggle(q, option.label)
                      if (!q.multiSelect) setOther((prev) => ({ ...prev, [q.id]: '' }))
                    }}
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
              value={other[q.id] ?? ''}
              onChange={(event) => setOther((prev) => ({ ...prev, [q.id]: event.target.value }))}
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
