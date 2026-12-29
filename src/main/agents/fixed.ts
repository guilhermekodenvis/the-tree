// Instruções e skills fixas de uma conversa (regra S27): o texto inteiro vai no começo da sessão e
// de novo quando muda, quando a sessão reinicia ou quando a conversa é compactada. Nas outras
// mensagens, uma linha lembra que elas valem. Na dúvida, vai inteiro.
//
// O que conta como "já enviado" é só o que o próprio app mandou numa mensagem DO DONO. O texto de
// outro agente ou do relato ao CEO nunca é olhado para isso, mesmo que seja igual.
import type { ConversationRecord } from '../../shared/types'
import type { SkillContent } from '../skills/store'
import { withSkills } from '../skills/prompt'

export interface FixedSkill extends SkillContent {
  id: string
}

/** O que esta sessão tem certeza de ter recebido inteiro. */
export interface Given {
  instructions: string | null
  skills: Map<string, string>
}

/** O que a conversa já recebeu algum dia: para dizer que deixou de valer. */
export type EverGiven = NonNullable<ConversationRecord['fixedSent']>

const printOf = (skill: SkillContent): string => `${skill.name}\n${skill.file}\n${skill.body}`

const join = (parts: string[]): string =>
  parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}`

export function withFixed(
  message: string,
  /** Escolhidas com "/" nesta mensagem: vão sempre inteiras. */
  picked: SkillContent[],
  fixed: { instructions: string; skills: FixedSkill[] },
  given: Given | undefined,
  ever: EverGiven | undefined,
  /** Ids das skills fixas da conversa, mesmo as que não deu para ler agora. */
  wanted: string[]
): { text: string; given: Given; ever: EverGiven } {
  const instructions = fixed.instructions.trim()
  const fresh = fixed.skills.filter((s) => given?.skills.get(s.id) !== printOf(s))
  const sameText = instructions !== '' && given?.instructions === instructions
  const quoted = (names: string[]): string => join(names.map((name) => `"${name}"`))

  const still = [
    ...(sameText ? ['as instruções fixas'] : []),
    ...fixed.skills.filter((s) => !fresh.includes(s)).map((s) => `a skill fixa "${s.name}"`)
  ]
  const over = Object.entries(ever?.skills ?? {})
    .filter(([id]) => !wanted.includes(id))
    .map(([, name]) => name)

  const lines = [
    withSkills(message, [...picked, ...fresh]),
    ...(fresh.length > 0
      ? [`(Fixa nesta conversa, vale também nas próximas mensagens: ${quoted(fresh.map((s) => s.name))}.)`]
      : []),
    ...(over.length > 0 ? [`(Não valem mais nesta conversa as skills fixas ${quoted(over)}.)`] : []),
    ...(instructions && !sameText
      ? [
          `${ever?.instructions ? 'Instruções fixas desta conversa. Valem só estas, no lugar de qualquer outra anterior' : 'Instruções fixas desta conversa'} (valem para toda mensagem, também as próximas):\n${instructions}`
        ]
      : []),
    ...(!instructions && ever?.instructions
      ? ['(As instruções fixas anteriores desta conversa não valem mais.)']
      : []),
    ...(still.length > 0 ? [`(Continuam valendo ${join(still)}, já enviadas nesta conversa.)`] : [])
  ]
  return {
    text: lines.join('\n\n'),
    given: {
      instructions: instructions || null,
      skills: new Map(fixed.skills.map((s) => [s.id, printOf(s)]))
    },
    ever: {
      instructions: instructions !== '',
      skills: {
        ...Object.fromEntries(
          Object.entries(ever?.skills ?? {}).filter(([id]) => wanted.includes(id))
        ),
        ...Object.fromEntries(fixed.skills.map((s) => [s.id, s.name]))
      }
    }
  }
}
