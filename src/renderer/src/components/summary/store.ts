// Estado do painel do resumo de uma conversa: o texto na tela, a caixa aberta, a versão da
// IA que espera, o "Desfazer" e as seções abertas. Fica fora dos componentes porque o
// painel ao lado e a janela "Abrir maior" mostram o mesmo resumo e a mesma edição.
import type { ConversationSummary } from '../../../../shared/types'
import {
  SUMMARY_MAX,
  SUMMARY_TOO_BIG,
  type SummaryChange,
  type SummaryEdit
} from '../../../../shared/summary'
import { messageOf } from '../../lib/errors'
import { applyEdit, changeOf, type Edit } from './edits'
import { hasOpenTask, type Section } from './parse'

/** Um trecho que vira caixa de texto. */
export interface Target {
  id: string
  /** O que cada caixa mostra ao abrir (quase sempre uma só). */
  values: string[]
  labels?: string[]
  /** Enter quebra a linha; quem confirma é Ctrl+Enter. */
  multiline?: boolean
  /** A troca que grava o que foi digitado; null = nada a gravar. */
  save(values: string[]): Edit | null
}

export interface Editing {
  target: Target
  /** O que está escrito nas caixas agora. */
  values: string[]
  error: string | null
}

interface Undo {
  label: 'Apagado.' | 'Salvo.'
  text: string
  change: SummaryChange | null
}

const NOT_SAVED = 'Não deu para salvar. Seu texto continua aqui. Tente de novo.'

const SECTIONS_KEY = 'the-tree:summary-sections'
/** Conversas com seções lembradas; as mais antigas saem. */
const MAX_REMEMBERED = 200
/** Até este tanto de seções, todas começam abertas. */
const ALL_OPEN = 6

type Remembered = Record<string, Record<string, boolean>>

function readSections(): Remembered {
  try {
    return JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}') as Remembered
  } catch {
    return {}
  }
}

export const isDecisions = (name: string): boolean => name.trim().toLowerCase() === 'decisões'

export class SummaryStore {
  text = ''
  loaded = false
  updatedAt: number | null = null
  updating = false
  /** Erro da IA ou do carregamento. */
  error: string | null = null
  /** Erro de uma ação sem caixa aberta (marcar, apagar, copiar). */
  actionError: string | null = null
  editing: Editing | null = null
  /** "Editar o texto inteiro": o que está na caixa e como o texto era ao abrir. */
  whole: { value: string; opened: string } | null = null
  /** Versão nova que espera a edição terminar. */
  waiting: ConversationSummary | null = null
  undo: Undo | null = null
  /** Trecho que recebe o foco de volta quando a caixa fecha. */
  focusId: string | null = null

  private version = 0
  private listeners = new Set<() => void>()
  private saving = 0
  private lastSaved: ConversationSummary | null = null
  private missed: ConversationSummary | null = null
  private sections: Record<string, boolean>
  /** Como cada seção começou: marcar a última pendência não fecha a seção na sua frente. */
  private started = new Map<string, boolean>()

  constructor(
    private projectId: string,
    private conversationId: string
  ) {
    this.sections = readSections()[conversationId] ?? {}
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  snapshot = (): number => this.version

  private changed(): void {
    this.version++
    this.listeners.forEach((listener) => listener())
  }

  /** Carrega e acompanha o resumo. Ao parar (painel fechado, outra conversa), confirma a edição. */
  start(): () => void {
    const { conversations } = window.api
    let alive = true
    conversations.getSummary(this.projectId, this.conversationId).then(
      (summary) => {
        if (!alive) return
        this.loaded = true
        this.receive(summary)
      },
      (err) => {
        if (!alive) return
        this.error = messageOf(err)
        this.changed()
      }
    )
    const stop = conversations.onSummary(({ conversationId, summary }) => {
      if (conversationId !== this.conversationId || !this.loaded) return
      if (this.saving === 0) return this.receive(summary)
      // Com gravações suas a caminho, o texto que vale é o da última resposta delas.
      this.missed = summary
      this.updating = summary.updating
      this.changed()
    })
    const leave = (): void => this.finish()
    window.addEventListener('beforeunload', leave)
    return () => {
      alive = false
      stop()
      window.removeEventListener('beforeunload', leave)
      this.finish()
    }
  }

  private finish(): void {
    if (this.whole) this.saveWhole()
    else this.commit()
  }

  private receive(summary: ConversationSummary): void {
    this.updatedAt = summary.updatedAt
    this.updating = summary.updating
    this.error = summary.error
    if (summary.text !== this.text) {
      if (this.editing || this.whole) this.waiting = summary
      else this.show(summary)
    } else {
      this.waiting = null
    }
    this.changed()
  }

  private show(summary: ConversationSummary): void {
    this.text = summary.text
    this.waiting = null
    this.undo = null
  }

  async refresh(): Promise<void> {
    this.finish()
    try {
      await window.api.conversations.refreshSummary(this.projectId, this.conversationId)
    } catch (err) {
      this.error = messageOf(err)
      this.changed()
    }
  }

  // ---- Edição ------------------------------------------------------------------------------

  /** Abre a caixa de um trecho. Só uma por vez: a outra é confirmada antes. */
  open(target: Target): void {
    if (this.whole || !this.commit()) return
    this.editing = { target, values: [...target.values], error: null }
    this.actionError = null
    this.changed()
  }

  cancel(): void {
    if (!this.editing) return
    this.editing = null
    if (this.waiting) this.show(this.waiting)
    this.changed()
  }

  /** Grava a caixa aberta. false = ela continua aberta, com o motivo embaixo. */
  commit(target?: Target): boolean {
    const box = this.editing
    if (!box || (target && target !== box.target)) return true
    const same = box.values.every((value, index) => value === box.target.values[index])
    const edit = same ? null : box.target.save(box.values)
    if (!edit || applyEdit(this.text, edit) === this.text) {
      this.cancel()
      return true
    }
    const next = applyEdit(this.text, edit)
    if (this.tooBig(next)) {
      box.error = SUMMARY_TOO_BIG
      this.changed()
      return false
    }
    this.editing = null
    void this.save(next, changeOf(this.text, edit), edit.removed ? 'Apagado.' : 'Salvo.', box)
    return true
  }

  /** Mudança sem caixa: marcar uma pendência, apagar. */
  apply(edit: Edit): void {
    if (this.editing || this.whole) return
    void this.save(
      applyEdit(this.text, edit),
      changeOf(this.text, edit),
      edit.removed ? 'Apagado.' : 'Salvo.',
      null
    )
  }

  undoLast(): void {
    const last = this.undo
    if (!last || this.editing || this.whole) return
    void this.save(last.text, last.change, null, null)
  }

  private tooBig(next: string): boolean {
    return next.length > SUMMARY_MAX && next.length > this.text.length
  }

  private async save(
    next: string,
    change: SummaryChange | null,
    label: Undo['label'] | null,
    box: Editing | null
  ): Promise<void> {
    const base = this.text
    const edit: SummaryEdit = { base, text: next, change, undo: label === null }
    const { waiting } = this
    const whole = label && !change ? { value: next, opened: this.whole?.opened ?? base } : null
    this.text = next
    this.waiting = null
    this.actionError = null
    this.undo = label && {
      label,
      text: this.whole?.opened ?? base,
      change: change && { before: change.after, after: change.before }
    }
    this.saving++
    this.changed()
    try {
      this.lastSaved = await window.api.conversations.setSummary(
        this.projectId,
        this.conversationId,
        edit
      )
    } catch (err) {
      // A tela volta ao que está guardado e a caixa reabre com o que você escreveu.
      const message = messageOf(err) === SUMMARY_TOO_BIG ? SUMMARY_TOO_BIG : NOT_SAVED
      if (this.text === next) this.text = base
      this.waiting = waiting
      this.undo = null
      if (box) this.editing = { ...box, error: message }
      else this.actionError = message
      if (whole) this.whole ??= whole
    }
    this.saving--
    if (this.saving === 0) {
      const { lastSaved, missed } = this
      this.lastSaved = this.missed = null
      const newer = missed && (missed.updatedAt ?? 0) > (lastSaved?.updatedAt ?? 0)
      const latest = newer ? missed : lastSaved
      if (latest) return this.receive(latest)
    }
    this.changed()
  }

  // ---- Texto inteiro -------------------------------------------------------------------------

  openWhole(): void {
    if (!this.commit()) return
    this.whole = { value: this.text, opened: this.text }
    this.actionError = null
    this.changed()
  }

  /** Grava o texto inteiro, se mudou. false = passou do tamanho e nada foi gravado. */
  saveWhole(): boolean {
    if (!this.whole || this.whole.value === this.text) return true
    if (this.tooBig(this.whole.value)) {
      this.actionError = SUMMARY_TOO_BIG
      this.changed()
      return false
    }
    void this.save(this.whole.value, null, 'Salvo.', null)
    return true
  }

  closeWhole(): void {
    if (!this.saveWhole()) return
    this.whole = null
    // O painel é outro: as seções começam de novo pela regra.
    this.started.clear()
    if (this.waiting) this.show(this.waiting)
    this.changed()
  }

  // ---- Seções ---------------------------------------------------------------------------------

  /** Aberta ou fechada: o que você escolheu; sem escolha, a regra da primeira vez. */
  isOpen(name: string, section: Section, first: boolean, total: number): boolean {
    const chosen = this.sections[name]
    if (chosen !== undefined) return chosen
    let start = this.started.get(name)
    if (start === undefined) {
      start = total <= ALL_OPEN || first || isDecisions(name) || hasOpenTask(section)
      this.started.set(name, start)
    }
    return start
  }

  setOpen(names: string[], open: boolean): void {
    for (const name of names) this.sections[name] = open
    this.rememberSections()
    this.changed()
  }

  /** A seção mudou de nome: continua aberta ou fechada como estava. */
  renamed(from: string, to: string): void {
    if (this.sections[from] !== undefined) this.sections[to] = this.sections[from]
    const start = this.started.get(from)
    if (start !== undefined) this.started.set(to, start)
    this.rememberSections()
  }

  private rememberSections(): void {
    try {
      const all = readSections()
      delete all[this.conversationId]
      const kept = Object.entries(all).slice(1 - MAX_REMEMBERED)
      const next = { ...Object.fromEntries(kept), [this.conversationId]: this.sections }
      localStorage.setItem(SECTIONS_KEY, JSON.stringify(next))
    } catch {
      // Sem armazenamento local: só não é lembrado.
    }
  }

  fail(message: string): void {
    this.actionError = message
    this.changed()
  }
}
