// Chamadas de fora (regra S15): outro sistema roda uma automação pela internet. O que a tela vê.
import type { NoteChange } from './types'

export const HOUR_LIMIT = 10
export const DAY_LIMIT = 50
/** Tamanho máximo do texto que chega. */
export const TEXT_LIMIT = 20_000

/** Por que as chamadas de uma automação pararam de valer. */
export interface WebhookPause {
  at: number
  what: 'automation' | 'skill' | 'mail' | 'sites'
  /** Quem mudou; vazio = não se sabe. */
  by: string
}

/** "Chamadas de fora" no painel de uma automação. A chave nunca vem aqui. */
export interface WebhookState {
  on: boolean
  /** Endereço inteiro para chamar; null = nenhum endereço preparado em Conectores. */
  address: string | null
  createdAt: number | null
  paused: WebhookPause | null
  today: { accepted: number; refused: number }
}

/** O conteúdo inteiro que o dono lê antes de ligar, ou de confirmar depois de uma mudança. */
export interface WebhookContent {
  /** Impressão do que está na tela: só isto é autorizado. */
  print: string
  parts: { label: string; text: string }[]
  /** O que mudou desde o último sim; vazio ao ligar. */
  changes: NoteChange[]
  /** Por que não dá para ligar. */
  problems: string[]
}

/** Saindo uma vez só: o app guarda apenas o resumo criptográfico da chave. */
export interface WebhookKey {
  address: string
  key: string
}

export type TunnelStatus = 'closed' | 'opening' | 'open' | 'retrying'

export interface TunnelState {
  /** O endereço preparado, ou null. */
  address: string | null
  /** Arquivo que o programa do túnel usa. O app guarda só o caminho e nunca o abre. */
  file: string
  /** O programa (cloudflared) existe neste computador. */
  program: boolean
  status: TunnelStatus
  /** Automações com as chamadas ligadas. */
  using: { projectId: string; automationId: string; name: string; project: string }[]
}

export const pauseText = (pause: WebhookPause, when: string): string => {
  const what = {
    automation: 'a automação mudou',
    skill: 'o texto de uma skill mudou',
    mail: 'uma conta de e-mail mudou',
    sites: 'os sites mudaram'
  }[pause.what]
  return `Pausado: ${what} em ${when}${pause.by ? `, por ${pause.by}` : ''}.`
}
