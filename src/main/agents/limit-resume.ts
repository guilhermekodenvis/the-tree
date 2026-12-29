// "Continuar quando o limite renovar" (regra S22). Só o dono liga, por conversa, na tela. O app
// pede "continue de onde parou" na mesma sessão, nunca reenvia a mensagem, no máximo 2 vezes por
// mensagem do dono. Se o app estava fechado (ou o computador dormindo) na hora, pergunta.
//
// Fica em <dados>/limit-resume.json, à parte das conversas: ao abrir o app é preciso saber o que
// ficou marcado sem carregar o histórico de todos os projetos. A conta das tentativas também mora
// aqui, então fechar e abrir o app não a zera.
import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { RESUMES } from '../../shared/chat'
import type { LimitResumeState } from '../../shared/types'

/** Folga depois da hora dita: o relógio de quem renova pode estar uns segundos atrás. */
const SLACK_MS = 5000
const TICK_MS = 5000
/** Buraco entre duas conferências: o computador dormiu (ou o relógio pulou). */
const GAP_MS = 60_000

interface Entry {
  projectId: string
  on: boolean
  /** Retomadas desde a última mensagem do dono. */
  tries: number
  resume: LimitResumeState | null
  /** Quando parou: na hora de voltar, um por vez, nesta ordem. */
  stoppedAt: number
}

interface Host {
  changed(projectId: string, conversationId: string): void
  note(projectId: string, conversationId: string, text: string): void
  /** Respondendo agora (esperar o dono não conta). */
  working(conversationId: string): boolean
  /** A resposta que parou veio de outro agente e o limite de mensagens (S3) já acabou. */
  turnsOver(projectId: string, conversationId: string): Promise<boolean>
  /** Pede para continuar. `n`: qual tentativa é. */
  go(projectId: string, conversationId: string, n: number): Promise<void>
}

export class LimitResume {
  private entries = new Map<string, Entry>()
  private readable = false
  private queue: Promise<void> = Promise.resolve()
  private lastTick = Date.now()
  /** O que está continuando agora: o próximo só começa quando ele terminar. */
  private current: string | null = null
  private starting = false

  constructor(private host: Host) {}

  private file(): string {
    return join(app.getPath('userData'), 'limit-resume.json')
  }

  /** Lê o que ficou marcado. O que venceu com o app fechado vira pergunta. */
  start(now = Date.now()): void {
    try {
      const saved = JSON.parse(readFileSync(this.file(), 'utf8')) as Record<string, Entry>
      this.entries = new Map(Object.entries(saved))
      this.readable = true
    } catch (err) {
      this.readable = (err as NodeJS.ErrnoException).code === 'ENOENT'
      if (!this.readable) console.error('Falha ao ler as retomadas marcadas:', err)
    }
    for (const entry of this.entries.values()) {
      const { resume } = entry
      if (resume?.state === 'offer' && resume.at <= now) entry.resume = null
      if (resume?.state === 'scheduled' && resume.at <= now) {
        entry.resume = { state: 'ask', at: resume.at, why: 'closed' }
      }
    }
    this.lastTick = now
    for (const [id, { projectId }] of this.entries) this.host.changed(projectId, id)
  }

  private save(): Promise<void> {
    if (!this.readable) return this.queue
    const text = JSON.stringify(Object.fromEntries(this.entries))
    this.queue = this.queue
      .then(async () => {
        await writeFile(`${this.file()}.tmp`, text, 'utf8')
        await rename(`${this.file()}.tmp`, this.file())
      })
      .catch((err) => console.error('Falha ao guardar as retomadas marcadas:', err))
    return this.queue
  }

  flush(): Promise<void> {
    return this.queue
  }

  /** Nada a lembrar: a conversa sai do arquivo. */
  private set(projectId: string, id: string, change: Partial<Entry>): Promise<void> {
    const before = this.entries.get(id) ?? { projectId, on: false, tries: 0, resume: null, stoppedAt: 0 }
    const next = { ...before, ...change }
    if (!next.on && next.tries === 0 && !next.resume) this.entries.delete(id)
    else this.entries.set(id, next)
    const saved = this.save()
    this.host.changed(projectId, id)
    return saved
  }

  isOn(id: string): boolean {
    return this.entries.get(id)?.on ?? false
  }

  stateOf(id: string): LimitResumeState | null {
    return this.entries.get(id)?.resume ?? null
  }

  /** A chave da conversa. Ligar com a hora já conhecida marca; desligar cancela. */
  setOn(projectId: string, id: string, on: boolean): void {
    const resume = this.stateOf(id)
    if (on && resume?.state === 'offer') {
      void this.set(projectId, id, { on, resume: { state: 'scheduled', at: resume.at } })
      return
    }
    void this.set(projectId, id, { on })
    if (!on) this.cancel(projectId, id)
  }

  /** O limite acabou no meio de uma resposta. `ai`: "Claude" ou "ChatGPT". */
  hit(projectId: string, id: string, resetsAt: number | null, ai: string, now = Date.now()): void {
    if (this.stateOf(id)) return
    const { on = false, tries = 0 } = this.entries.get(id) ?? {}
    if (tries >= RESUMES) {
      return this.host.note(projectId, id, 'Parou de novo no limite. Mande "continuar" quando quiser.')
    }
    if (resetsAt === null || resetsAt <= now) {
      return this.host.note(
        projectId,
        id,
        `O ${ai} não disse quando renova. Mande "continuar" quando voltar.`
      )
    }
    void this.set(projectId, id, {
      resume: { state: on ? 'scheduled' : 'offer', at: resetsAt },
      stoppedAt: now
    })
  }

  /** Mensagem que não é do app a caminho. A do dono começa a conta de novo. */
  wrote(projectId: string, id: string, owner: boolean): void {
    this.cancel(projectId, id)
    if (owner && this.entries.get(id)?.tries) void this.set(projectId, id, { tries: 0 })
  }

  /** Não vai mais: o dono cancelou, parou, escreveu ou mudou o agente. */
  cancel(projectId: string, id: string): void {
    const resume = this.stateOf(id)
    if (!resume) return
    void this.set(projectId, id, { resume: null })
    if (resume.state === 'scheduled') {
      this.host.note(projectId, id, 'Não vai mais continuar sozinho.')
    }
  }

  cancelAll(projectId: string): void {
    for (const [id, entry] of [...this.entries]) {
      if (entry.projectId === projectId) this.cancel(projectId, id)
    }
  }

  forget(match: (projectId: string, id: string) => boolean): void {
    for (const [id, entry] of [...this.entries]) {
      if (match(entry.projectId, id)) this.entries.delete(id)
    }
    void this.save()
  }

  /** "Continuar", quando o app perguntou. */
  async accept(projectId: string, id: string): Promise<void> {
    if (this.stateOf(id)?.state === 'ask') await this.go(projectId, id)
  }

  private async go(projectId: string, id: string): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry?.resume) return
    const { at } = entry.resume
    const n = entry.tries + 1
    // Gravado antes de pedir: se o app cair agora, a tentativa já conta.
    await this.set(projectId, id, { tries: n, resume: null })
    this.current = id
    await this.host.go(projectId, id, n).catch(() => {
      this.current = null
      void this.set(projectId, id, { resume: { state: 'ask', at, why: 'failed' } })
    })
  }

  /** Chamado de poucos em poucos segundos (um relógio só: sobrevive a dormir e acordar). */
  async tick(now = Date.now()): Promise<void> {
    const slept = now - this.lastTick > GAP_MS
    this.lastTick = now
    for (const [id, { projectId, resume }] of [...this.entries]) {
      if (resume?.state === 'offer' && resume.at <= now) {
        void this.set(projectId, id, { resume: null })
      }
    }
    const due = [...this.entries]
      .filter(([, { resume }]) => resume?.state === 'scheduled' && resume.at <= now)
      .sort(([, a], [, b]) => a.stoppedAt - b.stoppedAt)
    if (slept) {
      for (const [id, { projectId, resume }] of due) {
        void this.set(projectId, id, { resume: { state: 'ask', at: resume!.at, why: 'closed' } })
      }
      return
    }
    if (this.current && this.host.working(this.current)) return
    this.current = null
    const next = due.find(([, { resume }]) => resume!.at + SLACK_MS <= now)
    if (!next || this.starting) return
    const [id, { projectId, resume }] = next
    this.starting = true
    try {
      if (await this.host.turnsOver(projectId, id)) {
        await this.set(projectId, id, { resume: { state: 'ask', at: resume!.at, why: 'turns' } })
      } else if (this.stateOf(id)?.state === 'scheduled') await this.go(projectId, id)
    } finally {
      this.starting = false
    }
  }

  run(): NodeJS.Timeout {
    return setInterval(() => void this.tick(), TICK_MS)
  }
}
