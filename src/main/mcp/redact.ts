// Tira de um texto de erro os segredos dos MCPs: um servidor (ou o agente) pode repetir o que
// recebeu, e erro vai para a tela, para o histórico e para o aviso do Windows.
import type { AgentEvent } from '../../shared/types'
import type { ResolvedMcp } from './store'

/** O valor e as formas em que ele costuma voltar num erro. */
function formsOf(value: string): string[] {
  // "Bearer abc": o servidor costuma repetir só a chave.
  const bare = value.replace(/^(?:bearer|basic|token)\s+/i, '').trim()
  return [value, bare].flatMap((v) => [v, encodeURIComponent(v), JSON.stringify(v).slice(1, -1)])
}

export function redact(text: string, servers: ResolvedMcp[]): string {
  const secrets = servers
    .flatMap((s) => Object.values(s.kind === 'local' ? s.env : s.headers))
    .flatMap(formsOf)
    .filter((v) => v.length >= 4)
  // Os maiores primeiro: um pode ser pedaço do outro.
  return [...new Set(secrets)]
    .sort((a, b) => b.length - a.length)
    .reduce((clean, secret) => clean.split(secret).join('•••'), text)
}

/** Os erros e avisos que um agente manda para a conversa saem sem os segredos dos MCPs dele. */
export const redacting =
  (emit: (event: AgentEvent) => void, servers: ResolvedMcp[]): ((event: AgentEvent) => void) =>
  (event) =>
    emit(
      event.type === 'error' || event.type === 'note'
        ? { ...event, message: redact(event.message, servers) }
        : event
    )
