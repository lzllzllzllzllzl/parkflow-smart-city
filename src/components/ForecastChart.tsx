import { useMemo, useState } from 'react'
import { CAPACITY, SLOT_COUNT, formatNumber, slotToTime } from '../lib/simulation'

interface ForecastChartProps {
  actual: number[]
  forecast: number[]
  currentSlot: number
  horizon: number
}

const WIDTH = 820
const HEIGHT = 300
const PADDING = { top: 26, right: 22, bottom: 38, left: 54 }
const PLOT_WIDTH = WIDTH - PADDING.left - PADDING.right
const PLOT_HEIGHT = HEIGHT - PADDING.top - PADDING.bottom

const xForSlot = (slot: number) =>
  PADDING.left + (slot / (SLOT_COUNT - 1)) * PLOT_WIDTH
const yForValue = (value: number) =>
  PADDING.top + (1 - value / CAPACITY) * PLOT_HEIGHT

const buildLine = (values: number[]) =>
  values
    .map((value, index) => `${index === 0 ? 'M' : 'L'} ${xForSlot(index)} ${yForValue(value)}`)
    .join(' ')

export default function ForecastChart({
  actual,
  forecast,
  currentSlot,
  horizon,
}: ForecastChartProps) {
  const [hoverSlot, setHoverSlot] = useState<number | null>(null)
  const actualPath = useMemo(() => buildLine(actual), [actual])
  const forecastPath = useMemo(() => buildLine(forecast), [forecast])
  const forecastEnd = Math.min(SLOT_COUNT - 1, currentSlot + horizon)
  const bandPath = useMemo(() => {
    const upper = forecast
      .slice(currentSlot, forecastEnd + 1)
      .map((value, offset) => {
        const slot = currentSlot + offset
        return `${xForSlot(slot)} ${yForValue(Math.min(CAPACITY, value + 120))}`
      })
    const lower = forecast
      .slice(currentSlot, forecastEnd + 1)
      .map((value, offset) => {
        const slot = currentSlot + offset
        return `${xForSlot(slot)} ${yForValue(Math.max(0, value - 120))}`
      })
      .reverse()
    if (!upper.length) return ''
    return `M ${upper.join(' L ')} L ${lower.join(' L ')} Z`
  }, [forecast, currentSlot, forecastEnd])

  const handleMove = (event: React.MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const relativeX = ((event.clientX - rect.left) / rect.width) * WIDTH
    const slot = Math.round(
      ((relativeX - PADDING.left) / PLOT_WIDTH) * (SLOT_COUNT - 1),
    )
    setHoverSlot(Math.max(0, Math.min(SLOT_COUNT - 1, slot)))
  }

  return (
    <div className="forecast-chart">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label="24 小时停车空位实际值与预测值对比"
        onMouseMove={handleMove}
        onMouseLeave={() => setHoverSlot(null)}
      >
        <defs>
          <linearGradient id="forecastBand" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2f6fed" stopOpacity="0.2" />
            <stop offset="100%" stopColor="#2f6fed" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        <rect
          x={xForSlot(currentSlot)}
          y={PADDING.top}
          width={Math.max(0, xForSlot(forecastEnd) - xForSlot(currentSlot))}
          height={PLOT_HEIGHT}
          fill="#2f6fed"
          opacity="0.045"
        />

        {[0, 1000, 2000, 3000, 4000, 5000].map((value) => (
          <g key={value}>
            <line
              x1={PADDING.left}
              x2={WIDTH - PADDING.right}
              y1={yForValue(value)}
              y2={yForValue(value)}
              stroke="#d9ddd5"
              strokeWidth="1"
              strokeDasharray={value === 0 ? undefined : '3 5'}
            />
            <text
              x={PADDING.left - 12}
              y={yForValue(value) + 4}
              textAnchor="end"
              className="chart-axis-label"
            >
              {value === 0 ? '0' : `${value / 1000}k`}
            </text>
          </g>
        ))}

        {[0, 24, 48, 72, 95].map((slot) => (
          <text
            key={slot}
            x={xForSlot(slot)}
            y={HEIGHT - 12}
            textAnchor={slot === 0 ? 'start' : slot === 95 ? 'end' : 'middle'}
            className="chart-axis-label"
          >
            {slotToTime(slot)}
          </text>
        ))}

        <path d={bandPath} fill="url(#forecastBand)" />
        <path
          d={actualPath}
          fill="none"
          stroke="#17231d"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={forecastPath}
          fill="none"
          stroke="#2f6fed"
          strokeWidth="2.4"
          strokeDasharray="7 6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        <line
          x1={xForSlot(currentSlot)}
          x2={xForSlot(currentSlot)}
          y1={PADDING.top}
          y2={HEIGHT - PADDING.bottom}
          stroke="#17231d"
          strokeWidth="1"
          strokeDasharray="2 4"
          opacity="0.55"
        />
        <circle
          cx={xForSlot(currentSlot)}
          cy={yForValue(actual[currentSlot])}
          r="4.5"
          fill="#17231d"
          stroke="#ffffff"
          strokeWidth="2"
        />

        {hoverSlot !== null && (
          <g>
            <line
              x1={xForSlot(hoverSlot)}
              x2={xForSlot(hoverSlot)}
              y1={PADDING.top}
              y2={HEIGHT - PADDING.bottom}
              stroke="#2f6fed"
              strokeWidth="1"
              opacity="0.45"
            />
            <circle
              cx={xForSlot(hoverSlot)}
              cy={yForValue(actual[hoverSlot])}
              r="4"
              fill="#17231d"
              stroke="#ffffff"
              strokeWidth="2"
            />
            <circle
              cx={xForSlot(hoverSlot)}
              cy={yForValue(forecast[hoverSlot])}
              r="4"
              fill="#2f6fed"
              stroke="#ffffff"
              strokeWidth="2"
            />
          </g>
        )}
      </svg>

      {hoverSlot !== null && (
        <div
          className="chart-tooltip"
          style={{
            left: `${(xForSlot(hoverSlot) / WIDTH) * 100}%`,
            top: `${(yForValue(actual[hoverSlot]) / HEIGHT) * 100}%`,
          }}
        >
          <strong>{slotToTime(hoverSlot)}</strong>
          <span>实际 {formatNumber(actual[hoverSlot])}</span>
          <span>预测 {formatNumber(forecast[hoverSlot])}</span>
        </div>
      )}
    </div>
  )
}
