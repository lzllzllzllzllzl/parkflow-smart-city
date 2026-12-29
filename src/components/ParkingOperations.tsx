import { useEffect, useRef } from 'react'
import { Activity, ArrowRight, Check, CircleParking, Info, Route, ShieldAlert } from 'lucide-react'
import type { DecisionCommand, ForecastResult, TwinFrame } from '../domain/parkflow'
import { createParkingSpots, formatNumber } from '../lib/simulation'
import type { StrategyComparison } from '../services/strategyEvaluation'

const parkingSpots = createParkingSpots()
const percent = (ratio: number) => `${(ratio * 100).toFixed(1)}%`

interface DecisionPanelProps {
  forecast: ForecastResult
  decision: DecisionCommand
  frame: TwinFrame
  pending: boolean
  onApply: () => void
}

export function DecisionPanel({ forecast, decision, frame, pending, onApply }: DecisionPanelProps) {
  const resultRef = useRef<HTMLDivElement>(null)
  const awaitingResult = useRef(false)
  const divertedVehicles = decision.parameters.divertedVehicles ?? 0
  const reserveCount = decision.parameters.reservedSpotCount ?? 0
  const overflow = decision.action === 'recommend_overflow'
  const reserve = decision.action === 'reserve_near_entrance'
  const feedback = frame.execution
  const targetTime = forecast.targetTime.slice(11, 16)
  const state = overflow ? 'alert' : reserve ? 'watch' : 'normal'
  const Icon = overflow ? Route : reserve ? ShieldAlert : Check
  let title = '照常引导车辆进场'
  let reason = `预计占用低于预警线，${targetTime} 主场预计还有 ${formatNumber(forecast.availableSpaces)} 个空位。`
  let actionLabel = ''

  useEffect(() => {
    if (!feedback || !awaitingResult.current) return
    awaitingResult.current = false
    resultRef.current?.focus()
  }, [feedback])

  if (overflow) {
    title = divertedVehicles > 0 ? `引导 ${formatNumber(divertedVehicles)} 辆车去北场` : '关注主场拥挤'
    reason = divertedVehicles > 0
      ? 'KLCC 主场的预计占用已达到预警线。提前把部分车流引到 P-02 北场，给主场腾出空间。'
      : 'KLCC 主场的预计占用已达到预警线。P-02 北场目前没有可接纳的空位。'
    if (divertedVehicles > 0) actionLabel = '模拟分流到北场'
  } else if (reserve) {
    title = `先留出 ${reserveCount} 个入口车位`
    reason = `预计占用低于预警线。这次预测范围较宽，模型给出的上限是 ${percent(forecast.intervals.level90.upper)}。入口附近留些车位，方便临时调度。`
    if (reserveCount > 0) actionLabel = '模拟预留车位'
  }

  return (
    <>
      <section className={`decision-card ${state}`} aria-labelledby="decision-title" aria-busy={pending}>
        <div className="decision-card-heading">
          <span className="decision-state">{overflow ? '预计拥挤' : reserve ? '先做准备' : '正常通行'}</span>
          <span className="decision-icon"><Icon size={20} aria-hidden="true" /></span>
        </div>
        <h3 id="decision-title">{title}</h3>
        <dl className="decision-numbers">
          <div><dt>{targetTime} 预计占用</dt><dd>{percent(forecast.occupancyRatio)}</dd></div>
          <div><dt>预警线</dt><dd>{percent(forecast.threshold)}</dd></div>
        </dl>
        <p>{reason}</p>
        {!feedback && actionLabel && (
          <button
            type="button"
            className="hud-apply-button"
            disabled={pending}
            onClick={() => {
              awaitingResult.current = true
              onApply()
            }}
          >
            {reserve ? <CircleParking size={17} /> : <Route size={17} />}
            {actionLabel}
            <ArrowRight size={15} />
          </button>
        )}
      </section>
      <div className="decision-result-region" ref={resultRef} role="status" tabIndex={-1}>
        {feedback && <SimulationResult frame={frame} feedback={feedback} />}
      </div>
    </>
  )
}

function SimulationResult({ frame, feedback }: {
  frame: TwinFrame
  feedback: NonNullable<TwinFrame['execution']>
}) {
  const { divertedVehicles, reservedSpotCount } = feedback.metrics
  const reserved = parkingSpots.filter(({ id }) => frame.spotStates[id] === 'reserved')

  return (
    <section className="decision-result" aria-label="模拟结果">
      <span className="decision-result-label">
        {feedback.status === 'executed' ? <Check size={15} /> : <Info size={15} />}
        模拟结果
      </span>
      {divertedVehicles > 0 ? (
        <>
          <h3>已把 {formatNumber(divertedVehicles)} 辆车引到北场</h3>
          <dl className="decision-lot-changes">
            {feedback.before.lots.filter(({ lotId }) => lotId === 'P-01' || lotId === 'P-02').map((lot) => {
              const after = feedback.after.lots.find(({ lotId }) => lotId === lot.lotId)
              if (!after) return null
              const change = after.available - lot.available
              return (
                <div key={lot.lotId}>
                  <dt>{lot.lotId === 'P-01' ? 'P-01 主场' : 'P-02 北场'}</dt>
                  <dd><span>{formatNumber(lot.available)}</span><ArrowRight size={13} /><strong>{formatNumber(after.available)}</strong> 个空位</dd>
                  <small>{change > 0 ? '腾出' : '使用'} {formatNumber(Math.abs(change))} 个车位</small>
                </div>
              )
            })}
          </dl>
        </>
      ) : reservedSpotCount > 0 ? (
        <>
          <h3>入口附近已留出 {reservedSpotCount} 个车位</h3>
          <p>地图上的黄色车位现在留作备用。</p>
          <ul className="decision-reserved-spots" aria-label="已预留车位">
            {reserved.map(({ code }) => <li key={code}>{code}</li>)}
          </ul>
        </>
      ) : (
        <h3>入口附近没有可预留的车位</h3>
      )}
    </section>
  )
}

const strategies: Record<string, { label: string; description: string }> = {
  'threshold-rule-v1': {
    label: '固定阈值',
    description: '按预设的占用率和排队人数决定何时留位或分流。',
  },
  'q-learning-restored-v1': {
    label: 'Q-Learning',
    description: '从历史仿真学习，遇到类似车流时选择调度动作。',
  },
  'one-step-optimizer-v1': {
    label: '逐步择优',
    description: '试算各个动作在下一时段的效果，选择得分最高的动作。',
  },
}

const actionLabels = {
  maintain: '照常放行',
  divert_north: '改用北侧入口',
  recommend_overflow: '建议分流',
  reserve_near_entrance: '预留车位',
} as const

interface StrategyPanelProps {
  date: string
  comparison: StrategyComparison | null
  loading: boolean
  error: string | null
  canCompare: boolean
  onCompare: () => void
}

export function StrategyPanel({ date, comparison, loading, error, canCompare, onCompare }: StrategyPanelProps) {
  const results = comparison && [...comparison.results].sort((left, right) => left.compositeScore - right.compositeScore)

  return (
    <div className="strategy-panel" aria-busy={loading}>
      <div className="strategy-intro">
        <h3>同一天，三种调度方案</h3>
        <p>{date} · {comparison ? `已模拟 ${comparison.evaluationSteps} 个 15 分钟时段` : '用同一批历史车流估算，比较各方案的动作和结果。'}</p>
      </div>
      {results && comparison ? (
        <>
          <ol className="strategy-list" aria-label="调度方案排名">
            {results.map((result) => {
              const best = result.policyId === comparison.recommendedPolicyId
              const actions = (Object.keys(actionLabels) as Array<keyof typeof actionLabels>)
                .filter((action) => result.actionCounts[action] > 0)
                .map((action) => `${actionLabels[action]} ${result.actionCounts[action]} 次`)
              return (
                <li className={best ? 'strategy-option is-best' : 'strategy-option'} key={result.policyId}>
                  <header>
                    <h4>{strategies[result.policyId]?.label ?? result.policyId}</h4>
                    {best && <span><Check size={12} />本日综合最优</span>}
                  </header>
                  <p>{actions.join(' · ')}</p>
                  <dl className="strategy-outcomes">
                    <div><dt>平均排队</dt><dd>{formatNumber(result.avgQueue, 1)} <small>辆</small></dd></div>
                    <div><dt>北场接收</dt><dd>{formatNumber(result.divertedVehicles)} <small>辆</small></dd></div>
                    <div><dt>未能停入</dt><dd>{formatNumber(result.overflowVehicles)} <small>辆</small></dd></div>
                  </dl>
                  <div className="strategy-score">综合评分 <strong>{result.compositeScore.toFixed(3)}</strong></div>
                </li>
              )
            })}
          </ol>
          <p className="hud-panel-footnote">综合评分计入等待、满场、绕行、运营成本和主场占用率。得分越低越好。</p>
        </>
      ) : (
        <>
          <ul className="strategy-list">
            {Object.entries(strategies).map(([id, { label, description }]) => (
              <li className="strategy-option" key={id}><h4>{label}</h4><p>{description}</p></li>
            ))}
          </ul>
          <button type="button" className="hud-apply-button" onClick={onCompare} disabled={!canCompare || loading}>
            <Activity size={17} />{loading ? '正在比较…' : '比较三种方案'}<ArrowRight size={15} />
          </button>
          {error && <p className="strategy-error" role="alert">{error}</p>}
        </>
      )}
    </div>
  )
}
