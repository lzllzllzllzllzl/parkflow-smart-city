import { Activity, ArrowLeft, ArrowRight, RotateCcw, Route, ShieldAlert } from 'lucide-react'
import type { ForecastResult, TwinFrame } from '../domain/parkflow'
import { formatNumber } from '../lib/simulation'

const steps = [
  { id: 'observe', label: '实测' },
  { id: 'forecast', label: '预警' },
  { id: 'divert', label: '分流' },
] as const

export type PeakDemoStep = (typeof steps)[number]['id']

interface PeakDemoProps {
  step: PeakDemoStep
  replay: { forecast: ForecastResult; frame: TwinFrame } | null
  pending: boolean
  onStepChange: (step: PeakDemoStep) => void
}

const percent = (ratio: number) => (ratio * 100).toFixed(1)

export default function PeakDemo({ step, replay, pending, onStepChange }: PeakDemoProps) {
  const index = steps.findIndex(({ id }) => id === step)
  const previous = steps[index - 1]
  const next = steps[index + 1]

  return (
    <section className={`peak-demo peak-demo--${step}`} aria-label="高峰分流演示">
      <div className="peak-demo-heading">
        <h1>午间高峰分流</h1>
        <ol className="peak-demo-steps">
          {steps.map(({ id, label }, stepIndex) => (
            <li
              key={id}
              aria-current={step === id ? 'step' : undefined}
              className={stepIndex < index ? 'complete' : undefined}
            >
              <span>{label}</span>
            </li>
          ))}
        </ol>
      </div>

      <div className="peak-demo-stage" aria-live="polite" aria-atomic="true">
        {replay ? <DemoReadout key={step} step={step} {...replay} /> : (
          <p>{pending ? '正在准备历史回放…' : '当前数据缺少这段高峰分流回放。'}</p>
        )}
      </div>

      <div className="peak-demo-actions">
        <button
          type="button"
          className="city-primary-button"
          disabled={!replay}
          onClick={() => onStepChange(next?.id ?? 'observe')}
        >
          {step === 'observe' ? <>查看预警 <ArrowRight size={17} /></> : (
            step === 'forecast' ? <>模拟分流 <Route size={17} /></> : <>重播演示 <RotateCcw size={17} /></>
          )}
        </button>
        {previous && (
          <button type="button" className="peak-demo-back" onClick={() => onStepChange(previous.id)}>
            <ArrowLeft size={15} /> 上一步
          </button>
        )}
      </div>
    </section>
  )
}

function DemoReadout({ step, forecast, frame }: {
  step: PeakDemoStep
  forecast: ForecastResult
  frame: TwinFrame
}) {
  const main = frame.observed.lots.find((lot) => lot.lotId === 'P-01')!

  if (step === 'observe') {
    return (
      <div className="peak-demo-readout">
        <Activity className="peak-demo-icon" size={23} />
        <h2>{forecast.originTime.slice(11, 16)} 主场实测占用</h2>
        <div className="peak-demo-value">{percent(main.occupancyRatio)}<span>%</span></div>
        <p>P-01 还有 <strong>{formatNumber(main.available)}</strong> 个空位</p>
      </div>
    )
  }

  if (step === 'forecast') {
    return (
      <div className="peak-demo-readout">
        <ShieldAlert className="peak-demo-icon" size={23} />
        <h2>{forecast.targetTime.slice(11, 16)} 主场预测占用</h2>
        <div className="peak-demo-value">{percent(forecast.occupancyRatio)}<span>%</span></div>
        <p>超过 <strong>{percent(forecast.threshold)}%</strong> 预警线，建议引导车辆前往 P-02。</p>
      </div>
    )
  }

  const feedback = frame.execution
  if (feedback?.status !== 'executed') return <p>这段回放未产生分流结果。</p>

  const north = feedback.before.lots.find((lot) => lot.lotId === 'P-02')!
  return (
    <div className="peak-demo-readout">
      <Route className="peak-demo-icon" size={23} />
      <h2>模拟分流至 P-02</h2>
      <div className="peak-demo-value">{formatNumber(feedback.metrics.divertedVehicles)}<span>辆</span></div>
      <dl className="peak-demo-impact">
        {([
          ['P-01 主场', main.occupancyRatio, feedback.metrics.p01ProjectedOccupancy],
          ['P-02 北场', north.occupancyRatio, feedback.metrics.p02ProjectedOccupancy],
        ] as const).map(([label, before, after]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{percent(before)}% <ArrowRight size={13} /> <strong>{percent(after)}%</strong></dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
