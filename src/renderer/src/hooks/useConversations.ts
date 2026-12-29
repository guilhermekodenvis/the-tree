// Estado das conversas com agentes, de todos os projetos. Fica no topo do app
// para que cada conversa continue viva (e recebendo eventos) enquanto você
// navega entre telas e abas.
//
// Uma conversa só inicia o processo do agente na primeira mensagem. Depois de
// fechar o app, ela fica "adormecida": ao enviar uma mensagem, o agente é iniciado
// de novo e retoma de onde parou.
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  addUnsent,
  applyEvent,
  putItem,
  removeUnsent,
  setPermission,
  setUndelivered
} from '../../../shared/chat'
import type {
  AgentId,
  AgentSettings,
  ChatDraft,
  ChatItem,
  Conversation,
  ConversationLive,
  ConversationPreset,
  ConversationUpdate,
  Attachment,
  QuestionAnswers,
  PickedSkill
} from '../../../shared/types'
import { forgetDraft, forgetQuestion, openDraft, returnToDraft, updateDraft } from '../lib/drafts'
import { messageOf } from '../lib/errors'

export interface Chat extends ConversationLive {
  items: ChatItem[]
  /** O histórico salvo já foi carregado. */
  loaded: boolean
  /** Até onde o retrato da conversa vai (ver ConversationSnapshot). */
  seq: number
  /** O que mudou enquanto o retrato não chegava. */
  early: ConversationUpdate[]
}

export interface ConversationsState {
  /** Conversas do projeto na ordem escolhida; null enquanto carrega. */
  listOf(projectId: string): Conversation[] | null
  loadList(projectId: string): void
  selectedOf(projectId: string): string | null
  select(projectId: string, conversationId: string): void
  create(projectId: string, agent: AgentId): Promise<void>
  rename(projectId: string, conversationId: string, name: string): Promise<void>
  remove(projectId: string, conversationId: string): Promise<void>
  /** Move a conversa para a posição `toIndex` da lista. */
  move(projectId: string, conversationId: string, toIndex: number): Promise<void>
  /** Liga ou desliga a aprovação automática dos pedidos de autorização. */
  setBypass(projectId: string, conversationId: string, on: boolean): Promise<void>
  /** Marca ou desmarca o CEO do projeto (marcar tira a marca de quem a tinha). */
  setCeo(projectId: string, conversationId: string, on: boolean): Promise<void>
  /** Troca o modelo e/ou o esforço da conversa. */
  setSettings(projectId: string, conversationId: string, settings: Partial<AgentSettings>): Promise<void>
  /** Troca os ajustes fixos da conversa (skills fixas, instruções, resumo automático). */
  setPreset(
    projectId: string,
    conversationId: string,
    preset: Partial<ConversationPreset>
  ): Promise<void>
  /** Apaga todas as conversas do projeto (ao remover o projeto). */
  removeAll(projectId: string): Promise<void>

  chatOf(conversationId: string): Chat | null
  loadChat(projectId: string, conversationId: string): void
  isStarting(conversationId: string): boolean
  errorOf(conversationId: string): string | null
  /** Erro em ações da lista (criar, renomear, excluir...). */
  listError: string | null
  /** `skills`: skills escolhidas com "/" para esta mensagem. */
  send(
    projectId: string,
    conversationId: string,
    text: string,
    skills?: PickedSkill[],
    attachments?: Attachment[]
  ): Promise<void>
  /** "Tentar de novo" numa mensagem não enviada: a mesma, sem duplicar. */
  retry(projectId: string, conversationId: string, messageId: string): Promise<void>
  /** "Editar" numa mensagem não enviada: volta para a caixa e sai da conversa. */
  editUnsent(projectId: string, conversationId: string, messageId: string): Promise<void>
  /** Botões de uma mensagem em espera. */
  sendWaiting(projectId: string, conversationId: string, messageId: string): Promise<void>
  cancelWaiting(projectId: string, conversationId: string, messageId: string): Promise<void>
  /** "Editar" numa mensagem sua em espera: volta para a caixa e sai da espera. */
  editWaiting(projectId: string, conversationId: string, messageId: string): Promise<void>
  respond(conversationId: string, requestId: string, allow: boolean, next?: boolean): Promise<void>
  /** Cancela o "Permitir as próximas 5" desta conversa para outra. */
  cancelPass(projectId: string, conversationId: string, to: string): Promise<void>
  /** Responde a uma pergunta com opções (null = fechar sem responder). */
  answer(conversationId: string, requestId: string, answers: QuestionAnswers | null): Promise<void>
  interrupt(conversationId: string): Promise<void>
}

type ById<T> = Record<string, T>

const without = <T>(map: ById<T>, key: string): ById<T> => {
  const { [key]: _removed, ...rest } = map
  return rest
}

export const emptyChat = (): Chat => ({
  sessionId: null,
  status: 'idle',
  starting: false,
  error: null,
  waiting: [],
  paused: null,
  passes: [],
  continueOnLimit: false,
  resume: null,
  items: [],
  loaded: false,
  seq: 0,
  early: []
})

function applyUpdate(chat: Chat, { seq, change }: ConversationUpdate): Chat {
  // O retrato já trouxe esta mudança.
  if (seq <= chat.seq) return chat
  switch (change.kind) {
    case 'event': {
      const { event } = change
      const status = event.type === 'status' ? event.status : chat.status
      return { ...chat, status, items: applyEvent(chat.items, event) }
    }
    case 'item':
      return { ...chat, items: putItem(chat.items, change.item) }
    case 'live':
      return { ...chat, ...change.live }
  }
}

export function useConversations(): ConversationsState {
  const [lists, setLists] = useState<ById<Conversation[]>>({})
  const [selected, setSelected] = useState<ById<string>>({})
  const [chats, setChats] = useState<ById<Chat>>({})
  const [listError, setListError] = useState<string | null>(null)

  // Cópias sempre atuais, para as ações não dependerem de um estado antigo.
  const chatsRef = useRef(chats)
  chatsRef.current = chats
  const listsRef = useRef(lists)
  listsRef.current = lists
  const requestedLists = useRef(new Set<string>())
  const requestedChats = useRef(new Set<string>())

  const updateChat = useCallback((conversationId: string, change: (chat: Chat) => Chat) => {
    setChats((prev) => ({ ...prev, [conversationId]: change(prev[conversationId] ?? emptyChat()) }))
  }, [])

  const addError = useCallback(
    (conversationId: string, err: unknown) => {
      updateChat(conversationId, (chat) => ({
        ...chat,
        items: applyEvent(chat.items, { type: 'error', sessionId: '', message: messageOf(err) })
      }))
    },
    [updateChat]
  )

  // Tudo que muda numa conversa chega por aqui, tenha a resposta sido pedida por esta tela ou
  // não (outro agente pode ter mandado a mensagem). Conversa que ainda não foi aberta não
  // precisa guardar nada: o retrato dela (loadChat) já virá com tudo.
  useEffect(() => {
    return window.api.conversations.onUpdate((update) => {
      const { conversationId, change } = update
      if (change.kind === 'event') {
        const { event } = change
        if (event.type === 'question' || event.type === 'question-resolved') {
          forgetQuestion(conversationId, event.requestId)
        }
      }
      setChats((prev) => {
        const chat = prev[conversationId]
        if (!chat) return prev
        const next = chat.loaded
          ? applyUpdate(chat, update)
          : { ...chat, early: [...chat.early, update] }
        return next === chat ? prev : { ...prev, [conversationId]: next }
      })
    })
  }, [])

  const refreshList = useCallback(async (projectId: string) => {
    const list = await window.api.conversations.list(projectId)
    setLists((prev) => ({ ...prev, [projectId]: list }))
    return list
  }, [])

  // Um agente criou, mudou ou apagou conversas pelas ferramentas dele: a lista se
  // atualiza (só a dos projetos que já foram abertos) e a escolhida que sumiu sai.
  useEffect(() => {
    return window.api.projects.onChanged(({ projectId, area }) => {
      if (area !== 'agents' || !requestedLists.current.has(projectId)) return
      const before = (listsRef.current[projectId] ?? []).map((c) => c.id)
      refreshList(projectId)
        .then((list) => {
          // O texto não enviado de uma conversa apagada vai junto, como na tela.
          for (const id of before) if (!list.some((c) => c.id === id)) forgetDraft(id)
          setSelected((prev) =>
            prev[projectId] && !list.some((c) => c.id === prev[projectId])
              ? list[0]
                ? { ...prev, [projectId]: list[0].id }
                : without(prev, projectId)
              : prev
          )
        })
        .catch(() => undefined)
    })
  }, [refreshList])

  const loadList = useCallback(
    (projectId: string) => {
      if (requestedLists.current.has(projectId)) return
      requestedLists.current.add(projectId)
      refreshList(projectId)
        .then((list) => {
          // Sem conversa escolhida, abre a primeira.
          setSelected((prev) => (prev[projectId] || !list[0] ? prev : { ...prev, [projectId]: list[0].id }))
        })
        .catch((err) => setListError(messageOf(err)))
    },
    [refreshList]
  )

  const loadChat = useCallback(
    (projectId: string, conversationId: string) => {
      if (requestedChats.current.has(conversationId)) return
      requestedChats.current.add(conversationId)
      // Desde já, para guardar o que mudar enquanto o retrato não chega.
      updateChat(conversationId, (chat) => chat)
      window.api.conversations
        .open(projectId, conversationId)
        .then(({ seq, items, live }) =>
          updateChat(conversationId, (chat) => {
            // O que você enviou antes de o retrato chegar, se ele ainda não tem.
            const sent = chat.items.filter((mine) => !items.some((item) => item.id === mine.id))
            const opened = { ...chat, ...live, items: [...items, ...sent], loaded: true, seq }
            return chat.early.reduce(applyUpdate, { ...opened, early: [] })
          })
        )
        .catch(() => updateChat(conversationId, (chat) => ({ ...chat, loaded: true })))
    },
    [updateChat]
  )

  /** Ações da lista: mostram o erro no topo da lista se falharem. */
  const guarded = useCallback(async (action: () => Promise<void>) => {
    setListError(null)
    try {
      await action()
    } catch (err) {
      setListError(messageOf(err))
    }
  }, [])

  const create = useCallback(
    (projectId: string, agent: AgentId) =>
      guarded(async () => {
        const conversation = await window.api.conversations.create(projectId, agent)
        requestedChats.current.add(conversation.id)
        setChats((prev) => ({ ...prev, [conversation.id]: { ...emptyChat(), loaded: true } }))
        setLists((prev) => ({ ...prev, [projectId]: [...(prev[projectId] ?? []), conversation] }))
        setSelected((prev) => ({ ...prev, [projectId]: conversation.id }))
      }),
    [guarded]
  )

  const rename = useCallback(
    (projectId: string, conversationId: string, name: string) =>
      guarded(async () => {
        await window.api.conversations.rename(projectId, conversationId, name)
        await refreshList(projectId)
      }),
    [guarded, refreshList]
  )

  const remove = useCallback(
    (projectId: string, conversationId: string) =>
      guarded(async () => {
        await window.api.conversations.remove(projectId, conversationId)
        forgetDraft(conversationId)
        const list = await refreshList(projectId)
        setChats((prev) => without(prev, conversationId))
        setSelected((prev) =>
          prev[projectId] === conversationId
            ? list[0]
              ? { ...prev, [projectId]: list[0].id }
              : without(prev, projectId)
            : prev
        )
      }),
    [guarded, refreshList]
  )

  const move = useCallback(
    (projectId: string, conversationId: string, toIndex: number) =>
      guarded(async () => {
        const list = listsRef.current[projectId] ?? []
        const from = list.findIndex((c) => c.id === conversationId)
        if (from === -1 || from === toIndex) return
        const next = [...list]
        const [moved] = next.splice(from, 1)
        next.splice(toIndex, 0, moved)
        // Mostra a nova ordem na hora; o disco é gravado em seguida.
        setLists((prev) => ({ ...prev, [projectId]: next }))
        await window.api.conversations.reorder(projectId, next.map((c) => c.id))
      }),
    [guarded]
  )

  const setBypass = useCallback(
    (projectId: string, conversationId: string, on: boolean) =>
      guarded(async () => {
        const mark = (value: boolean) =>
          setLists((prev) => ({
            ...prev,
            [projectId]: (prev[projectId] ?? []).map((c) =>
              c.id === conversationId ? { ...c, bypass: value } : c
            )
          }))
        // O interruptor muda na hora; volta se a gravação falhar.
        mark(on)
        try {
          await window.api.conversations.setBypass(projectId, conversationId, on)
        } catch (err) {
          mark(!on)
          throw err
        }
      }),
    [guarded]
  )

  const setCeo = useCallback(
    (projectId: string, conversationId: string, on: boolean) =>
      guarded(async () => {
        const before = listsRef.current[projectId]?.find((c) => c.ceo)?.id ?? null
        const mark = (ceo: string | null) =>
          setLists((prev) => ({
            ...prev,
            [projectId]: (prev[projectId] ?? []).map((c) => ({ ...c, ceo: c.id === ceo }))
          }))
        // A chave muda na hora; volta se a gravação falhar.
        mark(on ? conversationId : null)
        try {
          await window.api.conversations.setCeo(projectId, conversationId, on)
        } catch {
          mark(before)
          throw new Error('Não deu para salvar o CEO. Tente de novo.')
        }
      }),
    [guarded]
  )

  const setSettings = useCallback(
    (projectId: string, conversationId: string, change: Partial<AgentSettings>) =>
      guarded(async () => {
        const mark = (settings: (current: AgentSettings) => AgentSettings) =>
          setLists((prev) => ({
            ...prev,
            [projectId]: (prev[projectId] ?? []).map((c) =>
              c.id === conversationId ? { ...c, settings: settings(c.settings) } : c
            )
          }))
        const before = listsRef.current[projectId]?.find((c) => c.id === conversationId)?.settings
        // O seletor muda na hora; depois vale o que o processo principal confirmou.
        mark((current) => ({ ...current, ...change }))
        try {
          const saved = await window.api.conversations.setSettings(projectId, conversationId, change)
          mark(() => saved)
        } catch (err) {
          if (before) mark(() => before)
          throw err
        }
      }),
    [guarded]
  )

  const setPreset = useCallback(
    (projectId: string, conversationId: string, change: Partial<ConversationPreset>) =>
      guarded(async () => {
        const mark = (preset: (current: ConversationPreset) => ConversationPreset) =>
          setLists((prev) => ({
            ...prev,
            [projectId]: (prev[projectId] ?? []).map((c) =>
              c.id === conversationId ? { ...c, preset: preset(c.preset) } : c
            )
          }))
        const before = listsRef.current[projectId]?.find((c) => c.id === conversationId)?.preset
        // Muda na hora; depois vale o que o processo principal confirmou.
        mark((current) => ({ ...current, ...change }))
        try {
          const saved = await window.api.conversations.setPreset(projectId, conversationId, change)
          mark(() => saved)
        } catch (err) {
          if (before) mark(() => before)
          throw err
        }
      }),
    [guarded]
  )

  const removeAll = useCallback(async (projectId: string) => {
    const ids = (listsRef.current[projectId] ?? []).map((c) => c.id)
    await window.api.conversations.removeAll(projectId).catch(() => undefined)
    ids.forEach(forgetDraft)
    setLists((prev) => without(prev, projectId))
    setSelected((prev) => without(prev, projectId))
    setChats((prev) => ids.reduce((acc, id) => without(acc, id), prev))
    requestedLists.current.delete(projectId)
  }, [])

  /**
   * Envia uma mensagem (nova, ou a mesma de novo com o id dela). Ela aparece na hora; quem a
   * grava e inicia o agente é o processo principal, que conta cada passo (onUpdate).
   */
  const deliver = useCallback(
    async (projectId: string, conversationId: string, id: string, message: ChatDraft) => {
      const chat = chatsRef.current[conversationId]
      const busy = !!chat && (chat.starting || chat.status === 'running' || chat.status === 'waiting')
      // Com o agente trabalhando ela vai para "Em espera", que chega por onUpdate.
      if (!busy) {
        updateChat(conversationId, (chat) => ({
          ...chat,
          error: null,
          items: addUnsent(chat.items, id, message)
        }))
      }
      try {
        const how = await window.api.conversations.send(projectId, conversationId, id, message)
        // O agente ficou ocupado neste instante: a mensagem está em espera, não na conversa.
        if (how !== 'delivered') {
          updateChat(conversationId, (chat) => ({ ...chat, items: removeUnsent(chat.items, id) }))
        }
        // A espera encheu neste instante: o que o dono escreveu volta para a caixa.
        if (how === 'full') returnToDraft(projectId, conversationId, message)
      } catch (err) {
        updateChat(conversationId, (chat) => ({
          ...chat,
          error: messageOf(err),
          items: setUndelivered(chat.items, id)
        }))
      }
    },
    [updateChat]
  )

  const send = useCallback(
    (
      projectId: string,
      conversationId: string,
      text: string,
      skills: PickedSkill[] = [],
      attachments: Attachment[] = []
    ) => deliver(projectId, conversationId, crypto.randomUUID(), { text, skills, attachments }),
    [deliver]
  )

  const unsentOf = (conversationId: string, messageId: string): ChatDraft | null => {
    const item = chatsRef.current[conversationId]?.items.find((i) => i.id === messageId)
    if (item?.kind !== 'user' || !item.unsent) return null
    return { text: item.text, skills: item.unsent.skills, attachments: item.attachments ?? [] }
  }

  const retry = useCallback(
    async (projectId: string, conversationId: string, messageId: string) => {
      const message = unsentOf(conversationId, messageId)
      if (message) await deliver(projectId, conversationId, messageId, message)
    },
    [deliver]
  )

  const editUnsent = useCallback(
    async (projectId: string, conversationId: string, messageId: string) => {
      const message = unsentOf(conversationId, messageId)
      if (!message) return
      updateChat(conversationId, (chat) => ({ ...chat, error: null }))
      try {
        // Primeiro a caixa, depois a conversa: em nenhum momento a mensagem fica sem lugar.
        updateDraft(projectId, conversationId, () => message)
        await window.api.conversations.removeUnsent(projectId, conversationId, messageId)
        updateChat(conversationId, (chat) => ({
          ...chat,
          items: removeUnsent(chat.items, messageId)
        }))
        // Skill ou anexo que sumiu sai da mensagem, com aviso.
        await openDraft(projectId, conversationId)
      } catch (err) {
        addError(conversationId, err)
      }
    },
    [updateChat, addError]
  )

  // A tela só pede: a espera nova chega por onUpdate. Se a mensagem não chegar ao agente, ela
  // vira "Não enviada" na conversa, com o motivo.
  const sendWaiting = useCallback(
    (projectId: string, conversationId: string, messageId: string) =>
      window.api.conversations
        .sendWaiting(projectId, conversationId, messageId)
        .catch((err) =>
          updateChat(conversationId, (chat) => ({ ...chat, error: messageOf(err) }))
        ),
    [updateChat]
  )

  const cancelWaiting = useCallback(
    (projectId: string, conversationId: string, messageId: string) =>
      window.api.conversations
        .cancelWaiting(projectId, conversationId, messageId)
        .then(() => undefined)
        .catch((err) => addError(conversationId, err)),
    [addError]
  )

  const editWaiting = useCallback(
    async (projectId: string, conversationId: string, messageId: string) => {
      const message = chatsRef.current[conversationId]?.waiting.find((m) => m.id === messageId)
      if (!message || message.from) return
      const { text, skills, attachments } = message
      try {
        // Acabou de ir para o agente: nada a editar (a caixa não pode ganhar uma cópia).
        if (!(await window.api.conversations.cancelWaiting(projectId, conversationId, messageId))) {
          return
        }
        updateDraft(projectId, conversationId, () => ({ text, skills, attachments }))
        // Skill ou anexo que sumiu sai da mensagem, com aviso.
        await openDraft(projectId, conversationId)
      } catch (err) {
        addError(conversationId, err)
      }
    },
    [addError]
  )

  const respond = useCallback(
    async (conversationId: string, requestId: string, allow: boolean, next = false) => {
      const sessionId = chatsRef.current[conversationId]?.sessionId
      if (!sessionId) return
      try {
        await window.api.agents.respond(sessionId, requestId, allow, next)
        updateChat(conversationId, (chat) => ({
          ...chat,
          items: setPermission(chat.items, requestId, !allow ? 'denied' : next ? 'allowed-next' : 'allowed')
        }))
      } catch (err) {
        addError(conversationId, err)
      }
    },
    [updateChat, addError]
  )

  const cancelPass = useCallback(
    (projectId: string, conversationId: string, to: string) =>
      window.api.conversations
        .cancelPass(projectId, conversationId, to)
        .catch((err) => addError(conversationId, err)),
    [addError]
  )

  /** Responde a uma pergunta com opções; o cartão muda quando o evento de volta chega. */
  const answer = useCallback(
    async (conversationId: string, requestId: string, answers: QuestionAnswers | null) => {
      const sessionId = chatsRef.current[conversationId]?.sessionId
      if (!sessionId) return
      try {
        await window.api.agents.answer(sessionId, requestId, answers)
      } catch (err) {
        addError(conversationId, err)
      }
    },
    [addError]
  )

  const interrupt = useCallback(
    async (conversationId: string) => {
      const sessionId = chatsRef.current[conversationId]?.sessionId
      if (!sessionId) return
      try {
        await window.api.agents.interrupt(sessionId)
      } catch (err) {
        addError(conversationId, err)
      }
    },
    [addError]
  )

  return {
    listOf: (projectId) => lists[projectId] ?? null,
    loadList,
    selectedOf: (projectId) => selected[projectId] ?? null,
    select: (projectId, conversationId) =>
      setSelected((prev) => ({ ...prev, [projectId]: conversationId })),
    create,
    rename,
    remove,
    move,
    setBypass,
    setCeo,
    setSettings,
    setPreset,
    removeAll,
    chatOf: (conversationId) => chats[conversationId] ?? null,
    loadChat,
    isStarting: (conversationId) => chats[conversationId]?.starting ?? false,
    errorOf: (conversationId) => chats[conversationId]?.error ?? null,
    listError,
    send,
    retry,
    editUnsent,
    sendWaiting,
    cancelWaiting,
    editWaiting,
    respond,
    cancelPass,
    answer,
    interrupt
  }
}
