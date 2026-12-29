// Texto que atravessa de um agente para outro, ou de um agente para o dono decidir.

/** Texto escrito por agente, citado linha por linha: nada nele se parece com fala do dono (S4). */
export const quoted = (text: string): string => text.replace(/\r\n?/g, '\n').replace(/^/gm, '> ')

/**
 * Caractere que não se vê, ou que troca a ordem do texto. Ficam de fora os que só juntam as
 * partes de um emoji: sem eles o desenho muda, e eles não escondem nada.
 */
const HIDDEN =
  /(?![\n\t])(?!(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic}))(?!(?<=\p{Extended_Pictographic})\uFE0F|(?<=[\d#*])\uFE0F\u20E3)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2800\u3164\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu

/** Para mostrar sem mudar: o que não se vê aparece escrito. É o que vale para código. */
export const visible = (text: string): string =>
  text.replace(/\r\n/g, '\n').replace(HIDDEN, (c) => `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`)

/** Quantos caracteres que não se veem há no texto. */
export const hiddenIn = (text: string): number =>
  text.replace(/\r\n/g, '\n').match(HIDDEN)?.length ?? 0

/** Para guardar e enviar: sai o que não se vê, e o que o dono lê é o que a IA recebe. */
export const clean = (text: string): string => text.replace(/\r\n?/g, '\n').replace(HIDDEN, '')

/** Tudo numa linha só, para nomes e títulos. */
export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
