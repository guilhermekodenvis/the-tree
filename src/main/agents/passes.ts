// "Permitir as próximas 5" (regra S26): o dono libera, no cartão de envio, a mensagem que leu e as
// 4 seguintes do mesmo agente para o mesmo destino. Só num sentido, só na memória: fechar o app
// acaba com tudo. Nenhuma ferramenta liga, lê ou aumenta isto, e o limite de 10 (S3) continua.

/** Quantas saem sem cartão depois da que o dono leu. */
export const NEXT = 4

export interface Pass {
  from: string
  to: string
  left: number
}

const open = new Map<string, Pass[]>()

const of = (projectId: string): Pass[] => open.get(projectId) ?? []

export const passesFrom = (projectId: string, from: string): Pass[] =>
  of(projectId).filter((pass) => pass.from === from && pass.left > 0)

export function givePass(projectId: string, from: string, to: string): void {
  const others = of(projectId).filter((pass) => pass.from !== from || pass.to !== to)
  open.set(projectId, [...others, { from, to, left: NEXT }])
}

/** Gasta uma, sem esperar nada: seis envios no mesmo instante não passam das 4. */
export function takePass(projectId: string, from: string, to: string): Pass | null {
  const pass = passesFrom(projectId, from).find((one) => one.to === to)
  if (!pass) return null
  pass.left--
  return pass
}

/** O envio falhou: devolve, se o dono não acabou com ela nesse meio tempo. */
export function returnPass(projectId: string, pass: Pass): void {
  if (of(projectId).includes(pass)) pass.left++
}

/** Acaba com as que envolvem uma conversa (ou com todas do projeto). Devolve quem as tinha. */
export function dropPasses(projectId: string, match: (pass: Pass) => boolean): string[] {
  const gone = of(projectId).filter(match)
  open.set(
    projectId,
    of(projectId).filter((pass) => !gone.includes(pass))
  )
  return [...new Set(gone.map((pass) => pass.from))]
}
