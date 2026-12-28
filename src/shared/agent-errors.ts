// O que dizer ao dono quando o Claude ou o ChatGPT param com erro. Eles falam em inglês, para
// programadores, e às vezes só "unknown". Aqui o erro vira uma frase em português com o que
// fazer. Motivo que o app não conhece aparece como veio, entre aspas; sem motivo nenhum, a
// frase diz isso, em vez de inventar um.
import type { AgentId } from './types'

const NAMES: Record<AgentId, string> = { claude: 'Claude', codex: 'ChatGPT' }
/** Motivo desconhecido maior que isto é cortado. */
const MAX_REASON = 300

export interface AgentFailure {
  /** Código do Claude Code ou do Codex, quando há. */
  code?: string
  /** Número da resposta do serviço (401, 529...), quando há. */
  status?: number | null
  /** O texto original. */
  text?: string
}

type Kind =
  | 'login'
  | 'account'
  | 'billing'
  | 'speed'
  | 'busy'
  | 'service'
  | 'network'
  | 'model'
  | 'long'
  | 'answer'
  | 'image'
  | 'policy'
  | 'lost'
  | 'closed'
  | 'steps'
  | 'busy-turn'

const AGAIN = 'Envie a mensagem de novo em instantes.'

const TEXTS: Record<Kind, (name: string) => string> = {
  login: (n) => `O ${n} não aceitou a conta. Entre de novo em Modelos de IA, no menu ao lado, e reenvie a mensagem.`,
  account: (n) => `A conta do ${n} precisa da sua atenção: ela está bloqueada, sem permissão ou esperando uma confirmação. Entre no site dela para resolver.`,
  billing: (n) => `A conta do ${n} está com um problema de cobrança ou sem saldo. Confira o pagamento no site dela.`,
  speed: (n) => `O ${n} recebeu pedidos demais em pouco tempo. Espere um minuto e envie a mensagem de novo.`,
  busy: (n) => `O serviço do ${n} está cheio agora. ${AGAIN}`,
  service: (n) => `O serviço do ${n} falhou do lado deles. ${AGAIN}`,
  network: (n) => `Não deu para falar com o ${n}. Confira a internet e envie a mensagem de novo.`,
  model: (n) => `O ${n} não aceitou o modelo desta conversa. Escolha outro modelo no alto da conversa.`,
  long: (n) => `A conversa ficou longa demais para o ${n}. Crie um agente novo e leve o resumo desta conversa para ele.`,
  answer: (n) => `A resposta do ${n} passou do tamanho máximo e foi cortada. Peça para ele continuar de onde parou.`,
  image: (n) => `O ${n} não conseguiu abrir uma das imagens. Tire a imagem ou anexe uma menor.`,
  policy: (n) => `O ${n} recusou este pedido pelas regras de uso dele. Escreva de outro jeito.`,
  lost: (n) => `O ${n} não achou o histórico desta conversa neste computador, então não consegue continuar daqui. Crie um agente novo e leve o resumo desta conversa para ele.`,
  closed: (n) => `O programa do ${n} fechou sozinho. Envie a mensagem de novo: ele continua de onde parou.`,
  steps: (n) => `O ${n} parou porque chegou ao máximo de passos de uma resposta. Peça para ele continuar.`,
  'busy-turn': (n) => `O ${n} ainda estava terminando a resposta anterior. ${AGAIN}`
}

const CODES: Record<string, Kind> = {
  // Claude Code
  authentication_failed: 'login',
  oauth_org_not_allowed: 'account',
  account_on_hold: 'account',
  verification_required: 'account',
  cloud_credential_error: 'login',
  billing_error: 'billing',
  rate_limit: 'speed',
  overloaded: 'busy',
  server_error: 'service',
  model_not_found: 'model',
  max_output_tokens: 'answer',
  error_max_turns: 'steps',
  // Codex
  contextWindowExceeded: 'long',
  apiKeySpendLimitExceeded: 'billing',
  projectSpendLimitExceeded: 'billing',
  organizationSpendLimitExceeded: 'billing',
  rateLimitExceeded: 'speed',
  flexUnavailable: 'busy',
  serverOverloaded: 'busy',
  policyCapacityUnavailable: 'busy',
  modelNotFound: 'model',
  cyberPolicy: 'policy',
  bioPolicy: 'policy',
  misalignmentPolicyViolation: 'policy',
  internalServerError: 'service',
  unauthorized: 'login',
  httpConnectionFailed: 'network',
  responseStreamConnectionFailed: 'network',
  responseStreamDisconnected: 'network',
  responseTooManyFailedAttempts: 'network',
  activeTurnNotSteerable: 'busy-turn'
}

/** O que cada motivo costuma trazer escrito. Vale o primeiro que servir. */
const PATTERNS: [RegExp, Kind][] = [
  [/prompt is too long|context (?:window|length)|maximum context|input is too long|ran out of room/i, 'long'],
  [/no conversation found|no rollout found|thread not found|session .*not found/i, 'lost'],
  [/credit balance|insufficient_quota|insufficient credit|payment required|billing/i, 'billing'],
  [/invalid api key|\/login|oauth token|not logged in|invalid authentication|authentication_error|token (?:has )?expired|refresh token/i, 'login'],
  [/image .*(?:exceed|too large|could not|dimensions)|(?:could not|unable to) process image/i, 'image'],
  [/model.*(?:not (?:found|supported|available|exist)|does not exist|may not exist)|not_found_error.*model/i, 'model'],
  [/overloaded|at capacity|high demand/i, 'busy'],
  [/too many requests|rate.?limit/i, 'speed'],
  [/usage polic|violat.*polic|content_filter/i, 'policy'],
  [/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|fetch failed|unable to connect|connection (?:error|refused|reset|closed)|network|timed? ?out|stream disconnected|error sending request|dns error/i, 'network'],
  [/internal server error|api_error|bad gateway|service unavailable/i, 'service'],
  [/exited with code|process (?:exited|terminated|aborted)|encerrou \(c[oó]digo|terminated by signal/i, 'closed']
]

function byStatus(status: number | null | undefined): Kind | null {
  if (status === 401) return 'login'
  if (status === 402) return 'billing'
  if (status === 403) return 'account'
  if (status === 429) return 'speed'
  if (status === 413) return 'long'
  if (status === 529 || status === 503) return 'busy'
  return status && status >= 500 ? 'service' : null
}

/** O motivo de dentro do JSON do serviço, sem os códigos em volta; vazio se não há. */
function reasonOf(text: string): string {
  const inner = /"(?:message|detail)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1]
  let reason = text
  if (inner !== undefined) {
    try {
      reason = JSON.parse(`"${inner}"`) as string
    } catch {
      reason = inner
    }
  }
  reason = reason
    .replace(/^API Error:?\s*(?:\d{3}\b)?[\s:·-]*/i, '')
    .replace(/\s*\(?request[ _]id:?\s*\S+\)?/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  // "unknown", "error" e parecidos não são motivo.
  if (/^(?:unknown(?: error)?|other|error|undefined|null|error_during_execution|\{\}|)$/i.test(reason)) return ''
  return reason.length > MAX_REASON ? `${reason.slice(0, MAX_REASON).trimEnd()}…` : reason
}

/** A frase que aparece na conversa, no aviso do Windows e no histórico de uma automação. */
export function agentErrorText(agent: AgentId, { code, status, text = '' }: AgentFailure): string {
  const name = NAMES[agent]
  const fromText = status ?? (Number(/\bAPI Error:? (\d{3})\b|\bstatus(?: code)?:? (\d{3})\b/i.exec(text)?.slice(1).find(Boolean)) || null)
  // O texto é mais preciso que "unknown" ou "badRequest"; um código certo é mais que os dois.
  const kind =
    (code ? CODES[code] : undefined) ??
    PATTERNS.find(([pattern]) => pattern.test(text))?.[1] ??
    byStatus(fromText)
  if (kind === 'network' && fromText) {
    // O serviço chegou a responder: o problema não é a internet do dono.
    const known = byStatus(fromText)
    if (known) return TEXTS[known](name)
  }
  // Serviço cheio chega com o mesmo código de serviço quebrado.
  if (kind === 'service' && (byStatus(fromText) === 'busy' || /overloaded/i.test(text))) {
    return TEXTS.busy(name)
  }
  if (kind) return TEXTS[kind](name)
  const reason = reasonOf(text)
  return reason
    ? `O ${name} parou com um erro. Ele disse: "${reason}"`
    : `O ${name} parou e não disse o motivo. Envie a mensagem de novo. Se repetir, crie um agente novo e leve o resumo desta conversa para ele.`
}
