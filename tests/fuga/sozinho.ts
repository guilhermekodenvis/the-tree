// Um ataque que trava o app inteiro no jeito antigo roda aqui, num processo à parte, com prazo.
// Quem chama é main.ts. O código do ataque vem em FUGA_SOZINHO.
import { evaluate } from './antigo'

try {
  const value = evaluate(process.env.FUGA_SOZINHO ?? '', {})
  process.stdout.write(`tamanho:${JSON.stringify(value).length}`)
} catch (err) {
  process.stdout.write(`erro:${(err as Error).message}`)
}
// Se o laço de eventos ficou preso, isto nunca roda e o prazo de quem chamou acaba.
setTimeout(() => process.exit(0), 50)
