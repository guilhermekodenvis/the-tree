// Quantos agentes estão com uma resposta em andamento (trabalhando ou esperando você), em
// conversas e em passos de automação. A faixa de atualização usa isto para avisar quem vai
// parar se o app reiniciar.
const working = new Set<string>()
let notify: (count: number) => void = () => undefined

export function setWorking(sessionId: string, on: boolean): void {
  const before = working.size
  if (on) working.add(sessionId)
  else working.delete(sessionId)
  if (working.size !== before) notify(working.size)
}

export function onWorking(listener: (count: number) => void): void {
  notify = listener
  listener(working.size)
}
