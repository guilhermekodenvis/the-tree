// Como o código das automações rodava até a 0.1.7 (node:vm), guardado só para o teste da fuga
// mostrar que os ataques funcionavam. Nada no app usa isto.
import vm from 'node:vm'

/** Tempo máximo de um trecho de código. */
const TIMEOUT_MS = 2000

/** Copia um valor para fora do contexto (sem protótipos de lá, sem funções). */
function plain(value: unknown): unknown {
  if (value === undefined) return null
  if (typeof value === 'function') throw new Error('O código devolveu uma função, não um valor.')
  return JSON.parse(JSON.stringify(value) ?? 'null')
}

function compile(code: string): vm.Script {
  const source = code.trim()
  // Primeiro como expressão ("palavras.length > 3"); se não der, como bloco com return.
  try {
    return new vm.Script(`(${source}\n)`, { filename: 'automação.js' })
  } catch {
    try {
      return new vm.Script(`(() => {\n${source}\n})()`, { filename: 'automação.js' })
    } catch (err) {
      throw new Error(`Código com erro de sintaxe: ${(err as Error).message}`)
    }
  }
}

/**
 * Contexto com as variáveis do fluxo. Elas são criadas lá dentro, a partir de texto: um
 * objeto do app no contexto é um caminho a menos para sair dele. Um a menos, não o último.
 */
function contextWith(vars: Record<string, unknown>): vm.Context {
  const context = vm.createContext(Object.create(null) as vm.Context)
  const data = JSON.stringify(JSON.stringify(vars))
  new vm.Script(`Object.assign(globalThis, JSON.parse(${data}))`).runInContext(context)
  return context
}

/** Roda o código com as variáveis do fluxo e devolve o resultado. */
export function evaluate(code: string, vars: Record<string, unknown>): unknown {
  const script = compile(code)
  const context = contextWith(vars)
  try {
    return plain(script.runInContext(context, { timeout: TIMEOUT_MS }))
  } catch (err) {
    const e = err as { code?: string; message?: string }
    if (e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
      throw new Error(`O código passou de ${TIMEOUT_MS / 1000} s (laço infinito?).`)
    }
    throw new Error(`Erro no código "${code.trim().slice(0, 80)}": ${e.message ?? String(err)}`)
  }
}
