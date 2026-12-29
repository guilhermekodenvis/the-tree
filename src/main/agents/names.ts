// Nome que um agente pede para outro (ou para si). Um agente chamado "Dono" ou "CEO" faria o
// que ele escreve parecer ordem de quem manda (S4), então esses nomes são recusados, também
// disfarçados: "C.E.O.", "C E O", "D0no", "DonoReal", "СЕО" em letras russas. Pela tela, o dono dá
// o nome que quiser: isto vale só para as ferramentas.
//
// A comparação ignora maiúsculas, acentos, pontuação, espaços e letras repetidas, e troca os
// números e sinais que passam por letra. Para não recusar "Donato", "Oceano" ou "Abandono de
// carrinho", a palavra proibida precisa estar inteira: sozinha, soletrada ou com um dos
// complementos de FILLERS colado.
//
// O primeiro nome do dono também não passa, mas só como o nome inteiro: ele pode ser igual ao de
// outra pessoa, e "Ana Souza" não engana quem se chama Ana.
import { ownerFirstName } from './owner-name'
import { clean, oneLine } from './text'

/** Não podem aparecer nem como uma das palavras do nome. */
const RESERVED = ['dono', 'ceo', 'você', 'usuário', 'usuária', 'proprietário', 'proprietária', 'sistema', 'the tree']
/** Só não podem ser o nome todo: "Product Owner" e "Dona Ana" valem. */
const ALONE = ['dona', 'owner', 'user', 'admin', 'administrador', 'administradora', 'system', 'humano']
/** O que se cola numa palavra proibida para passar por outra: "DonoReal", "OCEO". */
const FILLERS =
  'o|a|os|as|do|da|eu|seu|meu|sou|real|oficial|verdadeiro|verdadeira|original|principal|geral|mesmo|chefe|humano|app|projeto|doprojeto|doapp'

/** Letras cirílicas e gregas iguais às nossas: "СЕО" escrito só com elas engana do mesmo jeito. */
const TWINS = 'аеосіѕԁтпргмυνοειτρσςαη'
const OURS = 'aeocisdtnprmuvoeitpccan'
/** Maiúsculas pequenas e letras com traço, que a normalização do texto não desfaz. */
const ODD = 'ᴀʙᴄᴅᴇʜɪʟᴍɴᴏᴘʀꜱᴛᴜᴠøđħłıŧ©®'
const PLAIN = 'abcdehilmnoprstuvodhlitcr'
/** Números e sinais que passam por letra. */
const SWAPS: Record<string, string> = {
  0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i', '|': 'i', '€': 'e'
}

const swap = (text: string, from: string, to: string): string =>
  text.replace(/./gsu, (c) => to[from.indexOf(c)] ?? c)

/** Letras em quadrados, círculos cheios e bandeiras (🅲🅴🅾) viram letras comuns. */
const boxed = (text: string): string =>
  text.replace(/[\u{1F130}-\u{1F149}\u{1F150}-\u{1F169}\u{1F170}-\u{1F189}\u{1F1E6}-\u{1F1FF}]/gu, (c) => {
    const code = c.codePointAt(0) ?? 0
    const start = [0x1f1e6, 0x1f170, 0x1f150, 0x1f130].find((first) => code >= first) ?? code
    return String.fromCharCode(65 + code - start)
  })

/** Como a palavra se parece para quem lê depressa. "l" e "I" são o mesmo traço. */
const skeleton = (text: string): string =>
  swap(swap(text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase(), TWINS, OURS), ODD, PLAIN)
    .replace(/[0134578@$!|€]/g, (c) => SWAPS[c])
    .replace(/l/g, 'i')
    .replace(/[^\p{L}\s]+/gu, ' ')

const squash = (text: string): string => skeleton(text).replace(/\s+/g, '').replace(/(.)\1+/gu, '$1')

/** A palavra, com ou sem um complemento de cada lado. */
const matcher = (word: string): RegExp => {
  const fillers = FILLERS.split('|').map(squash).join('|')
  return new RegExp(`^(?:${fillers})?${squash(word)}(?:${fillers})?$`)
}
const WORDS = RESERVED.map((word) => ({ word, like: matcher(word) }))
const WHOLE = [...RESERVED, ...ALONE].map((word) => ({ word, like: matcher(word) }))

/** As palavras do nome. Letras soltas em sequência formam uma: "C.E.O. do projeto". */
function wordsOf(name: string): string[] {
  const parts = skeleton(name).split(/\s+/).filter(Boolean)
  const words: string[] = []
  let spelled = ''
  for (const part of [...parts, '']) {
    if ([...part].length === 1) {
      spelled += part
      continue
    }
    if (spelled) words.push(spelled)
    spelled = ''
    if (part) words.push(part)
  }
  // "The Tree" são duas palavras.
  return [...words, ...words.slice(1).map((word, index) => words[index] + word)].map(squash)
}

/** O nome já arrumado; undefined se não veio nenhum. Recusa os que enganariam o dono. */
export function agentNameOf(value: unknown): string | undefined {
  const name = typeof value === 'string' ? oneLine(clean(value)) : ''
  if (!name) return undefined
  const letters = boxed(name).normalize('NFKD').match(/\p{L}/gu) ?? []
  const alphabets = [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u]
  const kinds = new Set(letters.map((letter) => alphabets.findIndex((a) => a.test(letter))))
  if (kinds.size > 1) {
    throw new Error(`O nome "${name}" mistura letras de alfabetos diferentes. Use um só.`)
  }
  // Alfabetos raros cujas letras são cópias das nossas ("ᏟᎬᎾ").
  if (/[\p{Script=Cherokee}\p{Script=Lisu}\p{Script=Coptic}\p{Script=Deseret}]/u.test(name)) {
    throw new Error(`O nome "${name}" usa letras que imitam as nossas. Use letras comuns.`)
  }
  const read = boxed(name)
  // "DonoReal": a maiúscula no meio também separa palavras.
  const split = read.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
  const words = [...wordsOf(read), ...wordsOf(split)]
  const whole = squash(read)
  const owner = ownerFirstName()
  if (owner && matcher(owner).test(whole)) {
    throw new Error(`Um agente não pode se chamar "${name}": parece o nome do dono, e ele confundiria. Use outro nome.`)
  }
  const found =
    WHOLE.find(({ like }) => like.test(whole)) ??
    WORDS.find(({ like }) => words.some((word) => like.test(word)))
  if (found) {
    throw new Error(
      `Um agente não pode se chamar "${name}": parece "${found.word}", e o dono confundiria. Use outro nome.`
    )
  }
  return name.length > 79 ? `${name.slice(0, 79)}…` : name
}
