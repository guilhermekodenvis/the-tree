// O que está na caixa de mensagem de cada conversa, fora dos componentes: a conversa é
// desmontada ao trocar de agente, de aba ou de chat, e o texto precisa continuar. Também
// deixa um anexo que ainda estava sendo copiado chegar ao rascunho depois de você sair.
//
// Cada mudança vai na hora para o processo principal, que guarda no disco
// (main/agents/drafts.ts).
import { useEffect, useSyncExternalStore } from 'react'
import { MAX_WAITING } from '../../../shared/chat'
import type { Attachment, ChatDraft, QuestionPartial } from '../../../shared/types'
import { messageOf } from './errors'

export interface DraftState {
  draft: ChatDraft
  /** O rascunho guardado já chegou; antes disso a caixa não aceita texto. */
  loaded: boolean
  /** Anexos ainda sendo copiados. */
  copying: number
  /** Skills e anexos que sumiram do disco e saíram do rascunho. */
  notices: string[]
  fileError: string | null
  /** Não deu para guardar no disco. */
  unsaved: boolean
}

const EMPTY: ChatDraft = { text: '', skills: [], attachments: [] }
const INITIAL: DraftState = {
  draft: EMPTY,
  loaded: false,
  copying: 0,
  notices: [],
  fileError: null,
  unsaved: false
}

const states = new Map<string, DraftState>()
const listeners = new Set<() => void>()

function set(conversationId: string, change: Partial<DraftState>): void {
  states.set(conversationId, { ...(states.get(conversationId) ?? INITIAL), ...change })
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useDraft(conversationId: string): DraftState {
  return useSyncExternalStore(subscribe, () => states.get(conversationId) ?? INITIAL)
}

export function isEmptyDraft(draft: ChatDraft): boolean {
  return draft.text.trim() === '' && draft.skills.length === 0 && draft.attachments.length === 0
}

/**
 * Chamado ao mostrar a conversa: traz o rascunho guardado e tira dele a skill ou o anexo
 * que sumiu do disco nesse meio tempo, com um aviso. O texto fica.
 */
export async function openDraft(projectId: string, conversationId: string): Promise<void> {
  set(conversationId, { notices: [], fileError: null })
  try {
    const stored = await window.api.drafts.get(projectId, conversationId)
    const state = states.get(conversationId)
    if (!state) return
    const base = state.loaded ? state.draft : stored.draft
    const { missingSkills, missingAttachments } = stored
    const gone = missingSkills.length > 0 || missingAttachments.length > 0
    set(conversationId, {
      loaded: true,
      draft: base,
      notices: [
        ...missingSkills.map((s) => `A skill ${s.name} não existe mais e saiu desta mensagem.`),
        ...missingAttachments.map((a) => `O anexo ${a.name} não foi encontrado. Anexe de novo.`)
      ]
    })
    if (gone) {
      updateDraft(projectId, conversationId, (draft) => ({
        ...draft,
        skills: draft.skills.filter((s) => !missingSkills.some((m) => m.id === s.id)),
        attachments: draft.attachments.filter(
          (a) => !missingAttachments.some((m) => m.path === a.path)
        )
      }))
    }
  } catch {
    // Não deu para ler: a caixa funciona, e o aviso aparece se guardar também falhar.
    set(conversationId, { loaded: true })
  }
}

/** Saiu da conversa: grava já o que ainda esperava a pausa na digitação. */
export function leaveDraft(projectId: string): void {
  window.api.drafts.flush(projectId).catch(() => undefined)
}

export function updateDraft(
  projectId: string,
  conversationId: string,
  change: (draft: ChatDraft) => ChatDraft
): void {
  const state = states.get(conversationId)
  // Conversa excluída enquanto um anexo era copiado: nada a guardar.
  if (!state) return
  const draft = change(state.draft)
  // Texto espera a pausa na digitação; skill e anexo gravam na hora.
  const now = draft.skills !== state.draft.skills || draft.attachments !== state.draft.attachments
  set(conversationId, { draft })
  window.api.drafts.save(projectId, conversationId, draft, now).then(
    () => {
      if (states.get(conversationId)?.unsaved) set(conversationId, { unsaved: false })
    },
    () => {
      if (states.has(conversationId)) set(conversationId, { unsaved: true })
    }
  )
}

/** Enviada: a caixa fica vazia e o rascunho some. */
export function clearDraft(projectId: string, conversationId: string): void {
  updateDraft(projectId, conversationId, () => EMPTY)
  set(conversationId, { notices: [], fileError: null })
}

/**
 * A mensagem não coube em espera: volta para a caixa, com aviso. Se o dono já escreveu outra
 * coisa ali, as duas ficam, a que voltou primeiro.
 */
export function returnToDraft(
  projectId: string,
  conversationId: string,
  message: ChatDraft
): void {
  updateDraft(projectId, conversationId, (draft) => ({
    text: [message.text, draft.text].filter((t) => t.trim()).join('\n\n'),
    skills: [
      ...message.skills,
      ...draft.skills.filter((s) => !message.skills.some((m) => m.id === s.id))
    ],
    attachments: [...message.attachments, ...draft.attachments]
  }))
  set(conversationId, {
    notices: [
      `Já há ${MAX_WAITING} mensagens em espera. O seu texto voltou para a caixa. Cancele uma para enviar.`
    ]
  })
}

/** Conversa excluída (o processo principal apaga o rascunho guardado). */
export function forgetDraft(conversationId: string): void {
  states.delete(conversationId)
}

// ---- Cartões de pergunta ---------------------------------------------------------------

/** Conversa dona do cartão; sem ela (histórico de automação), nada é guardado. */
export interface ConversationRef {
  projectId: string
  conversationId: string
}

const NOTHING: QuestionPartial = {}
const partials = new Map<string, QuestionPartial>()
const partialKey = (ref: ConversationRef, requestId: string): string =>
  `${ref.conversationId}|${requestId}`

function setPartial(key: string, partial: QuestionPartial): void {
  partials.set(key, partial)
  for (const listener of listeners) listener()
}

/**
 * O que já foi marcado e escrito num cartão de pergunta, lembrado até responder ou fechar.
 * Resposta sensível não passa por aqui: fica só no cartão, enquanto ele está na tela.
 */
export function useQuestionDraft(
  ref: ConversationRef,
  requestId: string
): [QuestionPartial, (change: (current: QuestionPartial) => QuestionPartial) => void] {
  const { projectId, conversationId } = ref
  const key = partialKey(ref, requestId)
  const partial = useSyncExternalStore(subscribe, () => partials.get(key) ?? NOTHING)

  useEffect(() => {
    if (partials.has(key)) return
    window.api.drafts
      .getQuestion(projectId, conversationId, requestId)
      .then((stored) => {
        if (stored && !partials.has(key)) setPartial(key, stored)
      })
      .catch(() => undefined)
  }, [key, projectId, conversationId, requestId])

  return [
    partial,
    (change) => {
      const next = change(partials.get(key) ?? NOTHING)
      setPartial(key, next)
      // Falhar aqui só custa o que está no cartão se o app fechar; a resposta segue normal.
      window.api.drafts
        .saveQuestion(projectId, conversationId, requestId, next)
        .catch(() => undefined)
    }
  ]
}

/** Pergunta nova ou já resolvida: o preenchimento anterior não vale mais. */
export function forgetQuestion(conversationId: string, requestId: string): void {
  partials.delete(`${conversationId}|${requestId}`)
}

// ---- Anexos ----------------------------------------------------------------------------

const addAttachments = (projectId: string, conversationId: string, added: Attachment[]): void =>
  updateDraft(projectId, conversationId, (draft) => ({
    ...draft,
    attachments: [...draft.attachments, ...added]
  }))

/** Guarda arquivos vindos da área de transferência ou arrastados. */
export async function attachFiles(
  projectId: string,
  conversationId: string,
  files: File[]
): Promise<void> {
  if (files.length === 0) return
  const copying = (step: number): void => {
    const state = states.get(conversationId)
    if (state) set(conversationId, { copying: state.copying + step })
  }
  set(conversationId, { fileError: null })
  copying(files.length)
  for (const file of files) {
    try {
      // Print colado vem sem nome: ganha um com data e hora.
      const name = file.name || `print-${new Date().toISOString().replace(/[:.]/g, '-')}.png`
      const bytes = new Uint8Array(await file.arrayBuffer())
      addAttachments(projectId, conversationId, [await window.api.attachments.save(name, bytes)])
    } catch (err) {
      if (states.has(conversationId)) set(conversationId, { fileError: messageOf(err) })
    } finally {
      copying(-1)
    }
  }
}

/** Escolhe arquivos no seletor do Windows. */
export async function pickFiles(projectId: string, conversationId: string): Promise<void> {
  set(conversationId, { fileError: null })
  try {
    addAttachments(projectId, conversationId, await window.api.attachments.pick())
  } catch (err) {
    if (states.has(conversationId)) set(conversationId, { fileError: messageOf(err) })
  }
}
