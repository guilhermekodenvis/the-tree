// Novidades que o CEO recebe junto da mensagem do dono: a linha do painel, antes de enviar,
// e a etiqueta do balão, depois. Clicar nas duas mostra a mesma lista.
import { useEffect, useState } from 'react'
import { newsAgents, newsTime, type NewsEntry, type ProjectNews } from '../../../shared/news'
import { Icon } from './ui/Icon'

function NewsList({ entries }: { entries: NewsEntry[] }) {
  return (
    <ul className="news-list">
      {entries.map((entry) => (
        <li key={`${entry.agent}:${entry.at}:${entry.text}`}>
          <strong>{entry.name}</strong> · {newsTime(entry.at)} · {entry.text}
        </li>
      ))}
    </ul>
  )
}

/** No painel do CEO: o que vai junto na próxima mensagem. */
export function NewsLine({
  projectId,
  conversationId
}: {
  projectId: string
  conversationId: string
}) {
  const [news, setNews] = useState<ProjectNews | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let current = true
    const load = (): void => {
      window.api.conversations.news(projectId, conversationId).then(
        (next) => {
          if (current) setNews(next)
        },
        // Não deu para ler agora: a linha some, e a mensagem vai do mesmo jeito.
        () => {
          if (current) setNews(null)
        }
      )
    }
    load()
    const stop = window.api.conversations.onNews((id) => {
      if (id === projectId) load()
    })
    return () => {
      current = false
      stop()
    }
  }, [projectId, conversationId])

  if (!news) return null
  if (news.blocked) {
    return (
      <p className="news text-caption">
        Novidades desligadas: a conversa entre agentes está bloqueada neste projeto.
      </p>
    )
  }
  const count = newsAgents(news.entries)
  if (count === 0) {
    return <p className="news text-caption">Nada novo desde a sua última mensagem.</p>
  }
  return (
    <div className="news text-caption">
      <button
        type="button"
        className="link"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {count === 1
          ? '1 agente com novidades. Vai junto na sua próxima mensagem.'
          : `${count} agentes com novidades. Vão junto na sua próxima mensagem.`}
      </button>
      {open && <NewsList entries={news.entries} />}
    </div>
  )
}

/** No balão da mensagem que levou as novidades. */
export function NewsTag({ entries }: { entries: NewsEntry[] }) {
  const [open, setOpen] = useState(false)
  const count = newsAgents(entries)
  return (
    <>
      <div className="chip-row">
        <button
          type="button"
          className="chip chip--static chip--button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <Icon name="chat" />
          {count === 1 ? 'Novidades de 1 agente' : `Novidades de ${count} agentes`}
        </button>
      </div>
      {open && <NewsList entries={entries} />}
    </>
  )
}
