// O primeiro nome do dono, para nenhum agente se passar por ele (S4). Vem da conta do Windows
// e fica só na memória: não é gravado, não vai para a tela nem para as IAs.
import { execFile } from 'node:child_process'
import { userInfo } from 'node:os'

/** Curto demais ("Jo") recusaria nomes comuns de agente. */
const MIN_LETTERS = 3

const firstOf = (full: string): string | null => {
  const first = full.trim().split(/[\s.]+/)[0] ?? ''
  return (first.match(/\p{L}/gu)?.length ?? 0) >= MIN_LETTERS ? first : null
}

let first: string | null = null
try {
  // Até o nome completo chegar, e se ele não vier: o nome de usuário.
  first = firstOf(userInfo().username)
} catch {
  // Conta sem nome de usuário: só o nome completo serve.
}

export const ownerFirstName = (): string | null => first

/** Nome completo da conta; vazio mantém o que já se sabia. */
export function setOwnerName(full: string): void {
  first = firstOf(full) ?? first
}

/** Lê o nome completo na conta do Windows ("Configurações > Contas"). Nunca falha. */
export function learnOwnerName(): void {
  execFile(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8;([adsi]"WinNT://$env:USERDOMAIN/$env:USERNAME,user").FullName.ToString()'
    ],
    { windowsHide: true, timeout: 20_000 },
    (err, out) => {
      if (!err) setOwnerName(out)
    }
  )
}
