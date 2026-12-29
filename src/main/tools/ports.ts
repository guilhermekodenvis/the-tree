// Portas do próprio The Tree neste computador. O dono não as libera para os agentes: por elas
// uma página falaria com o servidor de ferramentas do app.
const own = new Set<number>()

export function reservePort(port: number): void {
  own.add(port)
}

export function ownPorts(): number[] {
  // Em desenvolvimento, a tela do app também vem de uma porta.
  const dev = Number(URL.parse(process.env['ELECTRON_RENDERER_URL'] ?? '')?.port)
  return dev ? [...own, dev] : [...own]
}
