// Os blocos do painel, um componente para cada (capítulo 10, seção B). Cada trecho
// editável diz como a sua troca é gravada; o resto do texto nunca é tocado.
import { Component, useState, type ReactNode } from 'react'
import { Button } from '../ui/Button'
import { brazilianNumber, Chart, readChart, type ChartData } from './Charts'
import {
  appendItem,
  appendRow,
  editCell,
  readCell,
  readFence,
  readItem,
  readQuote,
  removeLines,
  visible,
  writeFence,
  writeItem,
  writeLine,
  writeQuote,
  writeText,
  writeValue,
  type Edit
} from './edits'
import { Inline } from './Inline'
import { Actions, Adder, Editable, Empty, useCopy, usePanel } from './parts'
import { cut, dataLines, type Block, type DataLine, type Item, type Span } from './parse'
import type { Target } from './store'

type Of<T extends Block['type']> = Extract<Block, { type: T }>

/** Lista ou tabela com mais do que isto mostra só o começo. */
const FOLD_FROM = 12
const FOLD_TO = 8
/** Um resumo com milhares de linhas abre aos poucos, senão a janela trava. */
const FOLD_STEP = 500
/** Linhas à vista de um trecho longo. */
const TEXT_LINES = 6
const MAX_NUMBERS = 4
const MAX_PROGRESS = 6
/** Valor mais comprido que isto ocupa a linha inteira. */
const WIDE_NUMBER = 12

/** Se um bloco falhar ao ser desenhado, só ele vira texto (B.14). */
export class BlockGuard extends Component<
  { source: string; children: ReactNode },
  { bad: string | null }
> {
  state = { bad: null as string | null }

  static getDerivedStateFromError(): { bad: string } {
    return { bad: '' }
  }

  componentDidCatch(err: unknown): void {
    console.error('Bloco do resumo não desenhado:', err)
    this.setState({ bad: this.props.source })
  }

  componentDidUpdate(): void {
    // O texto mudou: tenta desenhar de novo.
    if (this.state.bad && this.state.bad !== this.props.source) this.setState({ bad: null })
  }

  render(): ReactNode {
    if (this.state.bad === null) return this.props.children
    return <pre className="sum-raw">{visible(this.props.source)}</pre>
  }
}

export function BlockView({ block }: { block: Block }) {
  switch (block.type) {
    case 'heading':
      return <Heading block={block} />
    case 'text':
      return <TextBlock block={block} />
    case 'field':
      return <LooseField block={block} />
    case 'list':
      return <List block={block} />
    case 'table':
      return <Table block={block} />
    case 'quote':
      return <Quote block={block} />
    case 'rule':
      return <hr className="sum-rule" />
    case 'fence':
      return <Fence block={block} />
  }
}

// ---- Título e texto ----------------------------------------------------------------------------

export function renameTarget(
  text: string,
  block: Of<'heading'>,
  done?: (name: string) => void
): Target {
  return {
    id: `title:${block.span.start}`,
    values: [cut(text, block.text)],
    save: ([value]) => {
      const edit = writeLine(text, block.text, value)
      // Um título não pode ficar sem nome.
      if (!edit.text.trim()) return null
      done?.(edit.text.trim())
      return edit
    }
  }
}

function Heading({ block }: { block: Of<'heading'> }) {
  const { store, text } = usePanel()
  const target = renameTarget(text, block)
  const name = cut(text, block.text)
  return (
    <div className="sum-hover">
      {store.editing?.target.id === target.id ? (
        <Editable target={target}>{null}</Editable>
      ) : (
        <h4 className="sum-subtitle">
          <Inline text={name} />
        </h4>
      )}
      <Actions
        copy={() => name}
        onRename={() => store.open(target)}
        onRemove={() => store.apply(removeLines(text, block.span))}
      />
    </div>
  )
}

function TextBlock({ block }: { block: Of<'text'> }) {
  const { store, text } = usePanel()
  const source = cut(text, block.span)
  return (
    <div className="sum-hover">
      <Editable
        className="sum-text"
        target={{
          id: `text:${block.span.start}`,
          values: [source],
          multiline: true,
          save: ([value]) =>
            value.trim() ? { ...block.span, text: writeText(value) } : removeLines(text, block.span)
        }}
      >
        <Inline text={source} />
      </Editable>
      <Actions copy={() => source} onRemove={() => store.apply(removeLines(text, block.span))} />
    </div>
  )
}

// ---- Campo ---------------------------------------------------------------------------------------

function FieldView({
  id,
  label,
  value,
  save,
  bare
}: {
  id: string
  label: string
  value: string
  save(value: string): Edit
  /** Tem subitens embaixo: sem valor, não precisa dizer "vazio". */
  bare?: boolean
}) {
  return (
    <div className="sum-field">
      <span className="sum-field__label">
        <Inline text={label} />
      </span>
      <Editable
        className="sum-field__value"
        target={{ id, values: [value], save: ([next]) => save(next) }}
      >
        {value ? <Inline text={value} /> : bare ? null : <Empty />}
      </Editable>
    </div>
  )
}

/** Valor que é só um link copia o endereço. */
const fieldCopy = (value: string): string => /^\[[^\]]*\]\((\S+)\)$/.exec(value)?.[1] ?? value

function LooseField({ block }: { block: Of<'field'> }) {
  const { store, text } = usePanel()
  const value = readItem(text, block.value)
  return (
    <div className="sum-hover">
      <FieldView
        id={`field:${block.span.start}`}
        label={block.label}
        value={value}
        save={(next) => writeValue(text, block.value, next, { indent: '', marker: '' })}
      />
      <Actions
        copy={() => fieldCopy(value)}
        onRemove={() => store.apply(removeLines(text, block.span))}
      />
    </div>
  )
}

// ---- Listas ----------------------------------------------------------------------------------------

/** `reveal` mostra tudo: um item novo entra no fim, que precisa estar à vista. */
function useFold(total: number): [shown: number, reveal: () => void, button: ReactNode] {
  const [limit, setLimit] = useState(FOLD_TO)
  const reveal = (): void => setLimit(Infinity)
  if (total <= FOLD_FROM) return [total, reveal, null]
  const rest = total - limit
  const button = (
    <button
      type="button"
      className="link sum-more"
      onClick={() => setLimit(rest > 0 ? limit + Math.min(rest, FOLD_STEP) : FOLD_TO)}
    >
      {rest > 0 ? `Mostrar mais ${Math.min(rest, FOLD_STEP)}` : 'Mostrar menos'}
    </button>
  )
  return [Math.min(limit, total), reveal, button]
}

function List({ block }: { block: Of<'list'> }) {
  const { text } = usePanel()
  const { items, span } = block
  const [shown, unfold, more] = useFold(items.length)
  return (
    <div>
      <ul className="sum-list">
        {items.slice(0, shown).map((item, index) => (
          <ItemView key={index} item={item} depth={1} />
        ))}
      </ul>
      {more}
      <Adder
        label="Adicionar item"
        onOpen={unfold}
        target={{
          id: `add:${span.start}`,
          values: [''],
          save: ([value]) => (value.trim() ? appendItem(items, span.end, value) : null)
        }}
      />
    </div>
  )
}

function ItemView({ item, depth }: { item: Item; depth: number }) {
  const { store, text, readOnly } = usePanel()
  const remove = (): Edit => removeLines(text, item.span)
  const value = readItem(text, item.own)
  const done = item.checked === true

  let content: ReactNode
  if (item.change) content = <BeforeAfterView item={item} />
  else if (item.field) {
    const { label, value: at } = item.field
    content = (
      <FieldView
        id={`item:${item.span.start}`}
        label={label}
        value={readItem(text, at)}
        save={(next) => writeValue(text, at, next, item)}
        bare={item.children.length > 0}
      />
    )
  } else {
    content = (
      <Editable
        className={`sum-text ${done ? 'sum-done' : ''}`}
        target={{
          id: `item:${item.span.start}`,
          values: [value],
          save: ([next]) => (next.trim() ? { ...item.own, text: writeItem(next, item) } : remove())
        }}
      >
        {value ? <Inline text={value} /> : <Empty />}
      </Editable>
    )
  }

  return (
    <li>
      <div className="sum-hover sum-item">
        {item.checked !== null ? (
          <input
            type="checkbox"
            className="sum-item__check"
            aria-label={value}
            checked={done}
            disabled={readOnly}
            onChange={() =>
              store.apply({ start: item.checkAt, end: item.checkAt + 1, text: done ? ' ' : 'x' })
            }
          />
        ) : item.field || item.change ? null : (
          <span className="sum-item__marker">{/\d/.test(item.marker) ? item.marker : '•'}</span>
        )}
        <div className="sum-item__body">{content}</div>
        <Actions
          copy={() => (item.field ? fieldCopy(readItem(text, item.field.value)) : value)}
          onRemove={() => store.apply(remove())}
        />
      </div>
      {item.children.length > 0 && (
        // Do terceiro nível para baixo, o recuo não aumenta mais.
        <ul className={`sum-list ${depth < 3 ? 'sum-list--nested' : ''}`}>
          {item.children.map((child, index) => (
            <ItemView key={index} item={child} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  )
}

function BeforeAfterView({ item }: { item: Item }) {
  const { text } = usePanel()
  const change = item.change
  if (!change) return null
  const before = readItem(text, change.before)
  const after = readItem(text, change.after)
  const reason = change.reason ? readItem(text, change.reason) : ''

  const save = (values: string[]): Edit => {
    // "~~" dentro do "antes" fecharia o riscado no meio.
    const [was, now, why] = values.map((value) => writeItem(value.replace(/~~/g, ''), item))
    if (!was && !now && !why) return removeLines(text, item.span)
    const ending = (): string => {
      if (!why) return ''
      if (!change.reason) return `${now.endsWith('.') ? '' : '.'} Motivo: ${why}`
      return text.slice(change.after.end, change.reason.start) + why
    }
    if (!was) return { start: change.before.start - 2, end: item.own.end, text: now + ending() }
    const arrow = text.slice(change.before.end, change.after.start)
    const gap = /\s$/.test(arrow) || !now ? '' : ' '
    return {
      start: change.before.start,
      end: item.own.end,
      text: was + arrow + gap + now + ending()
    }
  }

  return (
    <Editable
      className="sum-change"
      target={{
        id: `item:${item.span.start}`,
        values: [before, after, reason],
        labels: ['Antes', 'Agora', 'Motivo'],
        save
      }}
    >
      {change.topic && (
        <span className="sum-field__label">
          <Inline text={change.topic} />
        </span>
      )}
      <span className="sum-change__before">
        <Inline text={before} />
      </span>
      <strong>{after ? <Inline text={after} /> : <Empty />}</strong>
      {reason && (
        <span className="text-caption">
          <Inline text={reason} />
        </span>
      )}
    </Editable>
  )
}

// ---- Tabela -------------------------------------------------------------------------------------------

function Table({ block }: { block: Of<'table'> }) {
  const { store, text } = usePanel()
  const { header, rows, span, indent } = block
  const [shown, unfold, more] = useFold(rows.length)
  const columns = rows.reduce((max, row) => Math.max(max, row.cells.length), header.cells.length)
  const names = Array.from({ length: columns }, (_none, index) => {
    const cell = header.cells[index]
    return cell ? readCell(cut(text, cell.value)) : ''
  })
  return (
    <div className="sum-hover">
      <div className="sum-scroll">
        <table className="sum-table">
          <thead>
            <tr>
              {names.map((name, index) => (
                <th key={index} scope="col">
                  <Inline text={name} />
                </th>
              ))}
              <th className="sum-table__actions" />
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, shown).map((row, line) => {
              const values = names.map((_name, index) => {
                const cell = row.cells[index]
                return cell ? readCell(cut(text, cell.value)) : ''
              })
              return (
                <tr key={line} className="sum-hover">
                  {values.map((value, index) => (
                    <td key={index}>
                      <Editable
                        className="sum-text"
                        target={{
                          id: `cell:${row.span.start}:${index}`,
                          values: [value],
                          save: ([next]) => editCell(text, row, index, next)
                        }}
                      >
                        {value ? <Inline text={value} /> : <Empty />}
                      </Editable>
                    </td>
                  ))}
                  <td className="sum-table__actions">
                    <Actions
                      copy={() => values.join(' | ')}
                      onRemove={() => store.apply(removeLines(text, row.span))}
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {more}
      <Adder
        label="Adicionar linha"
        onOpen={unfold}
        target={{
          id: `add:${span.start}`,
          values: names.map(() => ''),
          labels: names.map((name, index) => name || `Coluna ${index + 1}`),
          save: (values) =>
            values.some((value) => value.trim()) ? appendRow(span.end, indent, values) : null
        }}
      />
      <Actions copy={() => cut(text, span)} onRemove={() => store.apply(removeLines(text, span))} />
    </div>
  )
}

// ---- Aviso, risco e citação -----------------------------------------------------------------------------

function Quote({ block }: { block: Of<'quote'> }) {
  const { store, text } = usePanel()
  const { tone, body, span } = block
  const value = readQuote(text, body)
  return (
    <div className={`sum-hover sum-quote ${tone ? `sum-quote--${tone}` : ''}`}>
      {tone && (
        <strong className="sum-quote__tone">{tone === 'warning' ? 'Aviso' : 'Risco'}</strong>
      )}
      <Editable
        className="sum-text"
        target={{
          id: `quote:${span.start}`,
          values: [value],
          save: ([next]) => (next.trim() ? writeQuote(text, body, next) : removeLines(text, span))
        }}
      >
        {value ? <Inline text={value} /> : <Empty />}
      </Editable>
      <Actions copy={() => value} onRemove={() => store.apply(removeLines(text, span))} />
    </div>
  )
}

// ---- Blocos cercados ---------------------------------------------------------------------------------------

function Fence({ block }: { block: Of<'fence'> }) {
  const { text } = usePanel()
  const name = block.name.toLowerCase()
  if (name === 'prompt') return <Copyable block={block} title={block.title} />
  if (name === 'numeros' || name === 'progresso') {
    const lines = dataLines(text, block.content, name === 'progresso')
    if (lines.some((line) => line.label !== null)) {
      return name === 'numeros' ? (
        <Numbers block={block} lines={lines} />
      ) : (
        <Progress block={block} lines={lines} />
      )
    }
  }
  if (name === 'grafico') {
    const data = readChart(text, block.content)
    if (data) return <ChartBlock block={block} data={data} />
  }
  return <Copyable block={block} raw title={[block.name, block.title].filter(Boolean).join(' ')} />
}

const fenceTarget = (text: string, block: Of<'fence'>): Target => ({
  id: `fence:${block.span.start}`,
  values: [readFence(text, block.content, block.indent)],
  multiline: true,
  save: ([value]) => (value.trim() ? writeFence(text, block, value) : removeLines(text, block.span))
})

/**
 * Trecho para copiar e bloco que o app não conhece. Com o texto cortado, o primeiro clique
 * em "Copiar" abre o texto; só o segundo copia: nada escondido vai para a cola (S9c).
 */
function Copyable({ block, title, raw }: { block: Of<'fence'>; title: string; raw?: boolean }) {
  const { store, text } = usePanel()
  const [open, setOpen] = useState(false)
  const [copied, copy] = useCopy()
  const target = fenceTarget(text, block)
  const value = visible(target.values[0])
  const lines = value.split('\n')
  const folds = lines.length > TEXT_LINES
  const folded = folds && !open
  return (
    <div className="sum-hover sum-copy">
      <div className="sum-copy__bar">
        <span className={raw ? 'text-caption' : 'sum-copy__title'}>{visible(title)}</span>
        <Button onClick={() => (folded ? setOpen(true) : copy(value))}>
          {copied ? 'Copiado' : 'Copiar'}
        </Button>
      </div>
      <Editable className="sum-raw" target={target}>
        {folded ? lines.slice(0, TEXT_LINES).join('\n') : value || <Empty />}
      </Editable>
      {folds && (
        <div className="sum-copy__fold">
          {folded && (
            <span className="text-caption">
              Mostrando {TEXT_LINES} de {lines.length} linhas
            </span>
          )}
          <button type="button" className="link sum-more" onClick={() => setOpen(folded)}>
            {folded ? 'Mostrar tudo' : 'Mostrar menos'}
          </button>
        </div>
      )}
      <Actions onRemove={() => store.apply(removeLines(text, block.span))} />
    </div>
  )
}

/** Uma linha "Rótulo: valor" desenhada como campo, ou como texto se não tiver rótulo. */
function DataField({ line, save }: { line: DataLine; save(value: string): Edit }) {
  const { text } = usePanel()
  const value = cut(text, line.value)
  if (line.label === null) {
    return (
      <div className="sum-text">
        <Inline text={value} />
      </div>
    )
  }
  return <FieldView id={`data:${line.span.start}`} label={line.label} value={value} save={save} />
}

function Numbers({ block, lines }: { block: Of<'fence'>; lines: DataLine[] }) {
  const { store, text } = usePanel()
  const labeled = lines.filter((line) => line.label !== null)
  const big = new Set(labeled.slice(0, MAX_NUMBERS))
  const save =
    (at: Span) =>
    (value: string): Edit =>
      writeLine(text, at, value)
  return (
    <div className="sum-hover sum-hover--low">
      <div className="sum-numbers">
        {[...big].map((line) => {
          const value = cut(text, line.value)
          return (
            <div
              key={line.span.start}
              className={value.length > WIDE_NUMBER ? 'sum-numbers__wide' : ''}
            >
              <Editable
                className="sum-numbers__value"
                target={{
                  id: `data:${line.span.start}`,
                  values: [value],
                  save: ([next]) => save(line.value)(next)
                }}
              >
                {value ? <Inline text={value} /> : <Empty />}
              </Editable>
              <span className="text-caption">
                <Inline text={line.label ?? ''} />
              </span>
            </div>
          )
        })}
      </div>
      {lines
        .filter((line) => !big.has(line))
        .map((line) => (
          <DataField key={line.span.start} line={line} save={save(line.value)} />
        ))}
      <Actions
        copy={() => readFence(text, block.content, block.indent)}
        onRemove={() => store.apply(removeLines(text, block.span))}
      />
    </div>
  )
}

/** De 0 a 1; null = não dá para fazer barra ("5/0", "130%", "quase"). */
function shareOf(value: string): number | null {
  const [, part, total] = /^(\S+)\s*\/\s*(\S+)$/.exec(value) ?? []
  const percent = /^(\S+?)\s*%$/.exec(value)?.[1]
  const done = brazilianNumber(percent ?? part ?? '')
  const whole = percent ? 100 : brazilianNumber(total ?? '')
  if (done === null || !whole) return null
  const share = done / whole
  return share >= 0 && share <= 1 ? share : null
}

function Progress({ block, lines }: { block: Of<'fence'>; lines: DataLine[] }) {
  const { store, text } = usePanel()
  return (
    <div className="sum-hover">
      {lines.map((line, index) => {
        const share =
          line.label !== null && index < MAX_PROGRESS ? shareOf(cut(text, line.value)) : null
        return (
          <div key={line.span.start} className="sum-progress">
            <DataField
              line={line}
              // O último ": " separa o rótulo: outro dentro do valor mudaria o rótulo.
              save={(value) => writeLine(text, line.value, value.replace(/:\s/g, ':'))}
            />
            {share !== null && (
              <svg className="sum-progress__bar" aria-hidden="true">
                <rect className="sum-progress__track" width="100%" height="100%" />
                <rect width={`${share * 100}%`} height="100%" />
              </svg>
            )}
          </div>
        )
      })}
      <Actions
        copy={() => readFence(text, block.content, block.indent)}
        onRemove={() => store.apply(removeLines(text, block.span))}
      />
    </div>
  )
}

function ChartBlock({ block, data }: { block: Of<'fence'>; data: ChartData }) {
  const { store, text, readOnly } = usePanel()
  const target = fenceTarget(text, block)
  const editing = !readOnly && store.editing?.target.id === target.id
  return (
    <figure className="sum-hover sum-chart">
      {(data.title || data.unit) && (
        <figcaption className="sum-subtitle">
          <Inline text={data.title} />
          {data.unit && (
            <span className="text-caption">
              {' '}
              (<Inline text={data.unit} />)
            </span>
          )}
        </figcaption>
      )}
      {data.warning && <p className="text-caption">{data.warning}</p>}
      {data.chart ? <Chart data={data} /> : <ChartTable lines={data.lines} />}
      {editing ? (
        <Editable target={target}>{null}</Editable>
      ) : (
        !readOnly && (
          <button type="button" className="link sum-more" onClick={() => store.open(target)}>
            Editar dados
          </button>
        )
      )}
      <Actions
        copy={() => readFence(text, block.content, block.indent)}
        onRemove={() => store.apply(removeLines(text, block.span))}
      />
    </figure>
  )
}

/** Os dados como foram escritos, quando não dá para desenhar. */
function ChartTable({ lines }: { lines: DataLine[] }) {
  const { text } = usePanel()
  const [shown, , more] = useFold(lines.length)
  return (
    <>
      <div className="sum-scroll">
        <table className="sum-table">
          <tbody>
            {lines.slice(0, shown).map((line) => (
              <tr key={line.span.start}>
                {line.label === null ? (
                  <td colSpan={2}>
                    <Inline text={cut(text, line.value)} />
                  </td>
                ) : (
                  <>
                    <td>
                      <Inline text={line.label} />
                    </td>
                    <td>
                      <Inline text={cut(text, line.value)} />
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {more}
    </>
  )
}
