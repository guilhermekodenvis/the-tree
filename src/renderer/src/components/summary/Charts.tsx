// Gráficos do painel. O app desenha em SVG a partir de números lidos do texto; nada do
// bloco é executado (S9b). Uma medida por gráfico, uma cor só.
import { useState } from 'react'
import { Inline } from './Inline'
import { cut, dataLines, type DataLine, type Span } from './parse'

export type ChartKind = 'barras' | 'linha' | 'prazos'

export interface ChartPoint {
  label: string
  /** Como foi escrito. */
  shown: string
  value: number
}

export interface ChartData {
  title: string
  unit: string
  lines: DataLine[]
  /** null = não dá para desenhar: aparece a tabela, com ou sem aviso. */
  chart: { kind: ChartKind; points: ChartPoint[] } | null
  warning: string | null
}

const LIMITS: Record<ChartKind, [min: number, max: number]> = {
  barras: [2, 8],
  linha: [3, 24],
  prazos: [2, 10]
}

const BROKEN = 'Não deu para desenhar o gráfico. Estes são os dados.'
const TOO_MANY = 'São muitos pontos para um gráfico. Estes são os dados.'

/** Número no formato brasileiro (1.250,50); qualquer outro jeito de escrever não é número. */
export function brazilianNumber(text: string): number | null {
  if (!/^-?(\d{1,3}(\.\d{3})+|\d+)(,\d+)?$/.test(text)) return null
  const value = Number(text.replace(/\./g, '').replace(',', '.'))
  return Number.isFinite(value) ? value : null
}

function brazilianDate(text: string): number | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text)
  if (!match) return null
  const [day, month, year] = match.slice(1).map(Number)
  const date = new Date(year, month - 1, day)
  const real =
    date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
  return real ? date.getTime() : null
}

/** null = nenhuma linha "Rótulo: valor": o bloco sai como texto. */
export function readChart(text: string, content: Span): ChartData | null {
  const settings = new Map<string, string>()
  let lines = dataLines(text, content, true)
  // tipo, titulo e unidade vêm primeiro; daí em diante, tudo é ponto.
  for (;;) {
    const match =
      lines[0] && /^(tipo|t[ií]tulo|unidade)\s*:\s*(.*)$/i.exec(cut(text, lines[0].span))
    if (!match) break
    settings.set(match[1].toLowerCase().replace('í', 'i'), match[2])
    lines = lines.slice(1)
  }
  if (!lines.some((line) => line.label !== null)) return null

  const kind = (settings.get('tipo') ?? '').toLowerCase()
  const known = kind === 'barras' || kind === 'linha' || kind === 'prazos' ? kind : null
  const points: ChartPoint[] = []
  for (const line of lines) {
    const shown = cut(text, line.value)
    const value = known === 'prazos' ? brazilianDate(shown) : brazilianNumber(shown)
    if (line.label === null || value === null || (known === 'barras' && value < 0)) break
    points.push({ label: line.label, shown, value })
  }
  const data = {
    title: settings.get('titulo') ?? '',
    unit: settings.get('unidade') ?? '',
    lines,
    chart: null
  }
  if (!known || points.length < lines.length) return { ...data, warning: BROKEN }
  const [min, max] = LIMITS[known]
  if (points.length > max) return { ...data, warning: TOO_MANY }
  if (points.length < min) return { ...data, warning: null }
  return { ...data, chart: { kind: known, points }, warning: null }
}

const describe = ({ title, unit }: ChartData, points: ChartPoint[]): string =>
  [
    `Gráfico${title ? `: ${title}` : ''}${unit ? ` (${unit})` : ''}.`,
    ...points.map((point) => `${point.label}: ${point.shown}.`)
  ].join(' ')

export function Chart({ data }: { data: ChartData }) {
  if (!data.chart) return null
  const { kind, points } = data.chart
  return (
    <div role="img" aria-label={describe(data, points)}>
      {kind === 'barras' ? (
        <Bars points={points} />
      ) : kind === 'linha' ? (
        <Trend points={points} />
      ) : (
        <Dates points={points} />
      )}
    </div>
  )
}

function Bars({ points }: { points: ChartPoint[] }) {
  const top = Math.max(...points.map((point) => point.value)) || 1
  // Espaço do maior valor escrito: a barra mais comprida não o empurra para fora.
  const room = Math.max(...points.map((point) => point.shown.length)) + 1
  return (
    <div className="sum-bars">
      {points.map((point, index) => (
        <div key={index}>
          <div className="sum-bars__label">
            <Inline text={point.label} />
          </div>
          <div className="sum-bars__row">
            <svg
              className="sum-bars__bar"
              style={{ width: `calc((100% - ${room}ch) * ${point.value / top})` }}
            >
              <rect width="100%" height="100%" />
            </svg>
            <span>{point.shown}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

/** Altura do desenho, nas unidades do SVG; a largura acompanha o painel. */
const HEIGHT = 120
/** Folga em cima e embaixo, para o ponto mais alto caber inteiro. */
const PAD = 8

function Trend({ points }: { points: ChartPoint[] }) {
  const [active, setActive] = useState<number | null>(null)
  const values = points.map((point) => point.value)
  const low = Math.min(...values)
  const range = Math.max(...values) - low || 1
  const y = (value: number): number => HEIGHT - PAD - ((value - low) / range) * (HEIGHT - 2 * PAD)
  const x = (index: number): number => 3 + (index / (points.length - 1)) * 94
  const band = 94 / (points.length - 1)
  const crossesZero = low < 0 && low + range > 0
  return (
    <div className="sum-trend" onPointerLeave={() => setActive(null)}>
      <svg className="sum-trend__plot" height={HEIGHT}>
        <line className="sum-trend__base" x1="0" x2="100%" y1={HEIGHT - 1} y2={HEIGHT - 1} />
        {crossesZero && <line className="sum-trend__base" x1="0" x2="100%" y1={y(0)} y2={y(0)} />}
        {points.slice(1).map((point, index) => (
          <line
            key={index}
            className="sum-trend__line"
            x1={`${x(index)}%`}
            y1={y(points[index].value)}
            x2={`${x(index + 1)}%`}
            y2={y(point.value)}
          />
        ))}
        {points.map((point, index) => (
          <circle
            key={index}
            className="sum-trend__point"
            cx={`${x(index)}%`}
            cy={y(point.value)}
            r={index === active ? 5 : 3}
          />
        ))}
        {/* A área que responde ao mouse é a faixa inteira do ponto, não só a bolinha. */}
        {points.map((_point, index) => (
          <rect
            key={index}
            className="sum-trend__hit"
            x={`${x(index) - band / 2}%`}
            width={`${band}%`}
            height={HEIGHT}
            onPointerEnter={() => setActive(index)}
          />
        ))}
      </svg>
      {active !== null && (
        <div
          className="sum-trend__tip"
          style={{
            // Perto das pontas, a dica encosta na borda em vez de sair do painel.
            left: `${x(active)}%`,
            top: y(points[active].value),
            translate: `${-x(active)}% ${y(points[active].value) > HEIGHT / 2 ? 'calc(-100% - 8px)' : '8px'}`
          }}
        >
          <Inline text={points[active].label} />: {points[active].shown}
        </div>
      )}
      <div className="sum-trend__ends">
        <span>
          <Inline text={points[0].label} />
        </span>
        <span>
          <Inline text={points[points.length - 1].label} />
        </span>
      </div>
    </div>
  )
}

function Dates({ points }: { points: ChartPoint[] }) {
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const sorted = [...points].sort((a, b) => a.value - b.value)
  const next = sorted.findIndex((point) => point.value >= today)
  const at = next === -1 ? sorted.length : next
  const rows: (ChartPoint | null)[] = [...sorted.slice(0, at), null, ...sorted.slice(at)]
  return (
    <div className="sum-dates">
      {rows.map((point, index) => (
        <div key={index} className={`sum-dates__row ${point ? '' : 'sum-dates__row--today'}`}>
          <svg className="sum-dates__rail">
            <line
              x1="50%"
              x2="50%"
              y1={index === 0 ? 10 : 0}
              y2={index === rows.length - 1 ? 10 : '100%'}
            />
            {point ? <circle cx="50%" cy="10" r="4" /> : <rect y="9" width="100%" height="2" />}
          </svg>
          {point ? (
            <div className="sum-dates__text">
              <span className="text-caption">{point.shown}</span>
              <span>
                <Inline text={point.label} />
              </span>
            </div>
          ) : (
            <strong>Hoje</strong>
          )}
        </div>
      ))}
    </div>
  )
}
