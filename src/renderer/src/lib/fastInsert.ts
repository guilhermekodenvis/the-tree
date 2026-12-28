// Texto grande que chega de uma vez como digitação (ditado por voz, programa que escreve no
// lugar do dono) trava a caixa: o Chromium põe linha por linha e refaz a conta da caixa inteira
// a cada uma. Com 1.300 linhas eram 14 segundos. Colar não passa por aqui e já é rápido.
//
// Aqui o bloco entra inteiro, de uma vez. Isso não entra no desfazer do navegador, então o
// Ctrl+Z logo depois é feito aqui.

/** Menos linhas que isto entram pelo caminho normal, em que nada se percebe. */
const MANY_LINES = 50

/** Liga numa caixa de texto; devolve como desligar. Serve de `ref`. */
export function fastInsert(field: HTMLTextAreaElement | null): (() => void) | undefined {
  if (!field) return undefined
  let undo: { value: string; start: number; end: number; after: string } | null = null
  const told = (): boolean => field.dispatchEvent(new Event('input', { bubbles: true }))

  const onBeforeInput = (event: InputEvent): void => {
    const text = event.data
    if (event.inputType !== 'insertText' || !text || text.split('\n').length < MANY_LINES) return
    event.preventDefault()
    const { value, selectionStart: start, selectionEnd: end } = field
    field.setRangeText(text, start, end, 'end')
    undo = { value, start, end, after: field.value }
    told()
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    const back = event.ctrlKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z'
    if (!back || !undo || field.value !== undo.after) return
    event.preventDefault()
    // (setRangeText e não `value`: pelo segundo, o React não ficaria sabendo da mudança.)
    field.setRangeText(undo.value, 0, field.value.length)
    field.setSelectionRange(undo.start, undo.end)
    undo = null
    told()
  }
  field.addEventListener('beforeinput', onBeforeInput)
  field.addEventListener('keydown', onKeyDown)
  return () => {
    field.removeEventListener('beforeinput', onBeforeInput)
    field.removeEventListener('keydown', onKeyDown)
  }
}
