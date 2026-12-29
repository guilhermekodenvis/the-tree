// O isolamento de verdade só abre dentro do Electron. Os testes que precisam de {{variáveis}}
// ligam este, que só troca o nome pelo valor; os outros continuam com o de verdade (que falha).
import * as real from '../../src/main/automations/isolation'

export const cells = { fake: false }

export async function openCell(): Promise<real.Cell> {
  if (!cells.fake) return real.openCell()
  return {
    evaluate: async (code, vars) =>
      new Function(...Object.keys(vars), `return (${code})`)(...Object.values(vars)) as unknown,
    close: () => undefined
  }
}
