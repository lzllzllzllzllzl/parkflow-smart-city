import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  Car,
  CarFront,
  Check,
  CloudRain,
  Compass,
  Info,
  Layers3,
  MapPin,
  Maximize2,
  Navigation,
  Pause,
  Play,
  Route,
  ShieldAlert,
  SlidersHorizontal,
  Sun,
  Users,
  X,
  Zap,
} from 'lucide-react'
import ParkingScene from './components/ParkingScene'
import PeakDemo, { type PeakDemoStep } from './components/PeakDemo'
import {
  CAPACITY,
  SCENARIOS,
  createParkingSpots,
  formatNumber,
  slotToTime,
  type CameraView,
  type LayerKey,
  type Scenario,
  type SpotKind,
} from './lib/simulation'
import {
  paperModelLabels,
  paperModelOrder,
  type DayPoint,
  type Horizon,
  type PaperModel,
  type SaeModelDocument,
} from './lib/sae'
import { useParkFlowController, type ParkFlowSelection } from './hooks/useParkFlowController'
import { applyDecision } from './services/twinSimulator'
import {
  compareStrategies,
  demandFromDayPoints,
  type StrategyComparison,
} from './services/strategyEvaluation'

const PARKING_SPOTS = createParkingSpots()
const SCENARIO_ORDER: Scenario[] = ['clear', 'rain', 'event']
const HORIZONS: Array<{
  value: Horizon
  minutes: 15 | 60 | 120 | 180
  label: string
}> = [
  { value: 1, minutes: 15, label: '15m' },
  { value: 4, minutes: 60, label: '60m' },
  { value: 8, minutes: 120, label: '120m' },
  { value: 12, minutes: 180, label: '180m' },
]

const PEAK_REPLAY = {
  selectedDate: '2017-06-26',
  slot: 48,
  scenario: 'clear',
  horizonMinutes: 60,
  model: 'sae',
} as const satisfies ParkFlowSelection

const strategyLabels: Record<string, string> = {
  'threshold-rule-v1': '阈值规则',
  'q-learning-restored-v1': 'Q-Learning',
  'one-step-optimizer-v1': '一步优化',
}

const spotKindLabel: Record<SpotKind, string> = {
  standard: '标准车位',
  accessible: '无障碍车位',
  ev: '充电车位',
}

const spotStateLabel = {
  available: '可用',
  occupied: '已占用',
  recommended: '策略推荐',
  reserved: '预约保留',
}

const numberValue = (value: unknown) => Number(value ?? 0)

function MiniForecast({
  points,
  currentSlot,
}: {
  points: DayPoint[]
  currentSlot: number
}) {
  const width = 320
  const height = 118
  const pad = 6
  const x = (slot: number) => pad + (slot / 95) * (width - pad * 2)
  const y = (value: number) => pad + (1 - value) * (height - pad * 2)
  const line = (key: 'actual' | 'prediction') => {
    let path = ''
    let penDown = false
    points.forEach((point) => {
      const value = point[key]
      if (value === null || !Number.isFinite(value)) {
        penDown = false
        return
      }
      path += `${penDown ? 'L' : 'M'} ${x(point.slot)} ${y(value)} `
      penDown = true
    })
    return path.trim()
  }
  const band = points.length
    ? `M ${points.map((point) => `${x(point.slot)} ${y(point.upper90)}`).join(' L ')} L ${points
        .slice()
        .reverse()
        .map((point) => `${x(point.slot)} ${y(point.lower90)}`)
        .join(' L ')} Z`
    : ''
  const current = points.find((point) => point.slot === currentSlot)

  return (
    <svg
      className="mini-forecast occupancy-forecast"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="实际占用率、预测占用率与 90% 风险带"
    >
      <defs>
        <linearGradient id="riskBand" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.26" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.04" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((value) => (
        <line
          key={value}
          x1={pad}
          x2={width - pad}
          y1={y(value)}
          y2={y(value)}
          stroke="var(--line-strong)"
          strokeWidth="0.7"
          strokeDasharray="2 4"
        />
      ))}
      <line
        x1={pad}
        x2={width - pad}
        y1={y(0.9)}
        y2={y(0.9)}
        stroke="var(--warning)"
        strokeWidth="1"
        strokeDasharray="4 4"
      />
      <text x={width - pad} y={y(0.9) - 4} textAnchor="end" className="risk-threshold-label">
        90% 风险阈值
      </text>
      <path d={band} fill="url(#riskBand)" />
      <path d={line('actual')} fill="none" stroke="var(--ink)" strokeWidth="1.7" />
      <path
        d={line('prediction')}
        fill="none"
        stroke="var(--accent)"
        strokeWidth="1.7"
        strokeDasharray="5 4"
      />
      {current && (
        <>
          <line
            x1={x(current.slot)}
            x2={x(current.slot)}
            y1={pad}
            y2={height - pad}
            stroke="var(--ink)"
            strokeWidth="0.8"
            strokeDasharray="2 3"
            opacity="0.4"
          />
          <circle
            cx={x(current.slot)}
            cy={y(current.prediction)}
            r="3.2"
            fill="var(--accent)"
            stroke="var(--panel)"
            strokeWidth="1.5"
          />
        </>
      )}
    </svg>
  )
}

function LayerToggle({
  label,
  icon,
  enabled,
  onToggle,
}: {
  label: string
  icon: React.ReactNode
  enabled: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      className="hud-layer-row"
      aria-pressed={enabled}
      onClick={onToggle}
    >
      <span>{icon}{label}</span>
      <i className={enabled ? 'hud-switch active' : 'hud-switch'}><b /></i>
    </button>
  )
}

function MethodDrawer({
  onClose,
  modelDoc,
  horizon,
}: {
  onClose: () => void
  modelDoc: SaeModelDocument
  horizon: Horizon
}) {
  const artifact = modelDoc.horizons[String(horizon)]
  const ridge = artifact.ridge
  const momentum = artifact.damped_momentum
  const sae = artifact.sae

  return (
    <div className="method-backdrop" role="presentation" onClick={onClose}>
      <aside
        className="method-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="method-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="method-drawer-header">
          <div>
            <h2 id="method-title">SAE-CRB 预测方法</h2>
          </div>
          <button type="button" className="hud-icon-button" onClick={onClose} aria-label="关闭方法说明">
            <X size={16} />
          </button>
        </div>

        <p className="method-lead">
          预测目标是 KLCC 停车场的占用率，而不是直接预测空位数。系统对每一个预测起点，
          直接估计未来 15 / 60 / 120 / 180 分钟的占用率，并给出不确定性范围。
        </p>

        <div className="method-step">
          <span>01</span>
          <div>
            <h3>数据治理</h3>
            <p>
              47,605 条原始记录被整理为 15 分钟网格；FULL 视为零空位，OPEN 视为缺失；
              传感器卡死和极端跳变被隔离，短缺口使用因果前向插补，前导缺失保持为空。
            </p>
          </div>
        </div>
        <div className="method-step">
          <span>02</span>
          <div>
            <h3>特征构建</h3>
            <p>
              使用当前与滞后占用率、昨日/上周同一时刻、4/16/96 槽滚动统计，
              以及目标时间的日历谐波、星期、年周期和趋势，共 33 个特征。
            </p>
          </div>
        </div>
        <div className="method-step">
          <span>03</span>
          <div>
            <h3>Seasonal–Adaptive Ensemble</h3>
            <p>
              Ridge 直接回归未来占用率，Damped Momentum 提取局部趋势；
              验证集选择两者权重。当前 {HORIZONS.find((item) => item.value === horizon)?.label}
              {' '}模型：Ridge α={ridge.alpha?.toFixed(2)}，Momentum β={momentum.beta?.toFixed(2)}，
              SAE Ridge 权重={numberValue(sae.ridgeWeight).toFixed(2)}。
            </p>
            <code>SAE = w · Ridge + (1 − w) · Damped Momentum</code>
          </div>
        </div>
        <div className="method-step">
          <span>04</span>
          <div>
            <h3>Conformal 风险带与 Guidance Alert</h3>
            <p>
              用验证集残差和最近 16 槽波动率构建 80% / 90% / 95% 风险带；
              预警阈值在验证集上按 F1 选择。预警使用点预测，不使用风险带上界。
            </p>
          </div>
        </div>

        <div className="method-caveat">
          <Info size={16} />
          <p>
            这是历史回放，不是实时传感器流。短缺口已改为因果前向插补，训练/验证/测试按目标时间划分，
            调参与 Conformal 校准使用不同验证子集。
          </p>
        </div>
      </aside>
    </div>
  )
}

export default function App() {
  const [selectedDate, setSelectedDate] = useState<string>(PEAK_REPLAY.selectedDate)
  const [scenario, setScenario] = useState<Scenario>('clear')
  const [slot, setSlot] = useState<number>(PEAK_REPLAY.slot)
  const [playing, setPlaying] = useState(false)
  const [horizon, setHorizon] = useState<Horizon>(4)
  const [model, setModel] = useState<PaperModel>('sae')
  const [activeTab, setActiveTab] = useState<'forecast' | 'alert' | 'method' | 'strategy'>('forecast')
  const [cameraView, setCameraView] = useState<CameraView>('overview')
  const [layers, setLayers] = useState<Record<LayerKey, boolean>>({
    cars: true,
    sensors: true,
    route: true,
  })
  const [selectedSpot, setSelectedSpot] = useState<number | null>(null)
  const [showControls, setShowControls] = useState(false)
  const [showMethod, setShowMethod] = useState(false)
  const [demoStep, setDemoStep] = useState<PeakDemoStep | null>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [strategyComparison, setStrategyComparison] = useState<StrategyComparison | null>(null)
  const [strategyLoading, setStrategyLoading] = useState(false)
  const [strategyError, setStrategyError] = useState<string | null>(null)
  const cityAppRef = useRef<HTMLDivElement>(null)
  const strategySelection = `${selectedDate}:${horizon}:${model}`
  const strategySelectionRef = useRef(strategySelection)
  strategySelectionRef.current = strategySelection

  const horizonMinutes = HORIZONS.find((item) => item.value === horizon)?.minutes ?? 60
  const {
    assets,
    loadError,
    dataMode,
    dates,
    originResult: currentResult,
    networkState,
    forecast,
    decision,
    selectionReady,
    baseFrame,
    frame,
    transition,
    persistence,
    dayPoints,
    displaySlot,
    getDaySeries,
    responseApplied,
    applyResponse,
  } = useParkFlowController(demoStep ? PEAK_REPLAY : {
    selectedDate,
    slot,
    scenario,
    horizonMinutes,
    model,
  })

  useEffect(() => {
    if (dates.length && !dates.includes(selectedDate)) setSelectedDate(dates[0])
  }, [dates, selectedDate])

  useEffect(() => {
    if (!playing || demoStep) return
    const timer = window.setInterval(() => {
      setSlot((current) => (current + 1) % 96)
    }, 850)
    return () => window.clearInterval(timer)
  }, [playing, demoStep])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (showMethod) setShowMethod(false)
      else if (demoStep) setDemoStep(null)
      else if (showControls) setShowControls(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [demoStep, showControls, showMethod])

  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange)
  }, [])

  useEffect(() => {
    setStrategyComparison(null)
    setStrategyError(null)
  }, [selectedDate, horizon, model])

  const runStrategyComparison = async () => {
    if (!selectionReady || !dayPoints.length || strategyLoading) return
    setStrategyLoading(true)
    setStrategyError(null)
    try {
      const trainingPoints = (
        await Promise.all(
          ['2017-03-02', '2017-03-04', '2017-03-05'].map((date) => getDaySeries(date)),
        )
      ).flat()
      if (strategySelectionRef.current !== strategySelection) return
      const training = demandFromDayPoints(trainingPoints)
      const evaluation = demandFromDayPoints(dayPoints)
      if (!training.length || !evaluation.length) {
        throw new Error('当前模型或日期缺少可用于策略评估的相邻占用记录。')
      }
      setStrategyComparison(
        compareStrategies(training, evaluation, { episodes: 64, seed: 20261229 }),
      )
    } catch (error) {
      if (strategySelectionRef.current === strategySelection) {
        setStrategyError(error instanceof Error ? error.message : String(error))
      }
    } finally {
      setStrategyLoading(false)
    }
  }

  const metricRows = useMemo(() => {
    if (!assets) return []
    return assets.evaluation.metrics.filter(
      (row) => numberValue(row.horizon) === horizon,
    )
  }, [assets, horizon])

  const activeMetric = metricRows.find((row) => row.model === model)
  const bestMae = Math.min(...metricRows.map((row) => numberValue(row.mae_pp)))
  const alertMetric = assets?.evaluation.alerts.find(
    (row) => numberValue(row.horizon) === horizon && row.model === model,
  )
  const intervalMetric = assets?.evaluation.intervals.find(
    (row) =>
      numberValue(row.horizon) === horizon &&
      row.model === model &&
      numberValue(row.nominal_level) === 0.9,
  )

  const peakReplayReady = selectionReady &&
    forecast?.originTime === `${PEAK_REPLAY.selectedDate}T${slotToTime(PEAK_REPLAY.slot)}:00` &&
    decision?.action === 'recommend_overflow' &&
    (decision.parameters.divertedVehicles ?? 0) > 0
  const demoTransition = useMemo(() => {
    if (demoStep !== 'divert' || !peakReplayReady || !networkState || !decision) return null
    return applyDecision({ state: networkState, slot: displaySlot, decision }, () => decision.issuedAt)
  }, [demoStep, peakReplayReady, networkState, decision, displaySlot])

  const mainState = networkState?.lots.find((lot) => lot.lotId === 'P-01')
  const currentAvailable = mainState?.available ?? 0
  const currentOccupancy = mainState?.occupancyRatio ?? 0
  const p02ObservedOccupancy =
    networkState?.lots.find((lot) => lot.lotId === 'P-02')?.occupancyRatio ?? 0
  const forecastAvailable = forecast?.availableSpaces ?? 0
  const riskUpperAvailable = forecast
    ? Math.round((1 - forecast.intervals.level90.upper) * CAPACITY)
    : 0
  const alertActive = forecast?.alert ?? false
  const watchActive = forecast?.riskLevel === 'watch'
  const alertLevel = forecast?.riskLevel ?? 'normal'
  const dataModeLabel =
    dataMode === 'api'
      ? assets?.meta?.source === 'neon' ? 'Neon 数据' : 'API 数据'
      : dataMode === 'static_fallback' ? '离线回放' : '本地数据'
  const northAvailable = frame?.projected.lots.find((lot) => lot.lotId === 'P-02')?.available ?? 0
  const southAvailable = frame?.projected.lots.find((lot) => lot.lotId === 'P-03')?.available ?? 0
  const spotStates = frame?.spotStates ?? []

  const selectedSpotInfo =
    selectedSpot !== null ? PARKING_SPOTS[selectedSpot] : null
  const quality = assets?.evaluation.dataQuality
  const modelDoc = assets?.modelDoc

  const toggleFullscreen = async () => {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await cityAppRef.current?.requestFullscreen()
  }

  const toggleLayer = (key: LayerKey) =>
    setLayers((current) => ({ ...current, [key]: !current[key] }))

  if (loadError) {
    return (
      <div className="loading-city">
        <ShieldAlert size={28} />
        <h1>模型数据加载失败</h1>
        <p>{loadError}</p>
      </div>
    )
  }

  if (!assets || !modelDoc || !currentResult || !networkState || !forecast || !decision || !frame) {
    return (
      <div className="loading-city">
        <span className="loading-orbit"><CarFront size={24} /></span>
        <h1>正在载入 KLCC 研究模型</h1>
        <p>SAE-CRB · 51,067 个时间槽 · 4 个预测跨度</p>
      </div>
    )
  }

  const divertedVehicles = decision.parameters.divertedVehicles ?? 0
  const reservedSpots = decision.parameters.reservedSpotCount ?? 0
  const recommendationText = decision.action === 'recommend_overflow'
    ? divertedVehicles > 0
      ? `建议将 ${formatNumber(divertedVehicles)} 辆车引导至 P-02 北场。`
      : '已触发高占用预警，当前可分流车辆为 0 辆。'
    : decision.action === 'reserve_near_entrance'
      ? `建议保留 ${reservedSpots} 个近入口车位。`
      : '当前维持常规引导。'
  const feedback = transition?.feedback
  const canApply = selectionReady && !feedback && (divertedVehicles > 0 || reservedSpots > 0)
  const recommendedStrategy = strategyComparison?.results.find(
    (result) => result.policyId === strategyComparison.recommendedPolicyId,
  )
  const strategyScores = strategyComparison?.results.map((result) => result.compositeScore) ?? []
  const strategyScoreFloor = Math.min(0, ...strategyScores)
  const strategyScoreRange = Math.max(0, ...strategyScores) - strategyScoreFloor
  const demoFrame = demoTransition?.frame ?? baseFrame
  const riskLabel = alertActive ? '高占用预警' : watchActive ? '风险观察' : '常规'

  return (
    <div className={demoStep ? 'city-app is-presenting' : 'city-app'} ref={cityAppRef} id="top">
      <header className="city-topbar">
        <a className="city-brand" href="#top" aria-label="ParkFlow 智慧城市">
          <span className="city-brand-mark"><CarFront size={20} strokeWidth={1.8} /></span>
          <span>
            ParkFlow
            <small>停车数字孪生</small>
          </span>
        </a>
        <div className="city-breadcrumb">
          <MapPin size={14} />
          <strong>吉隆坡 · KLCC</strong>
        </div>
        <div className="city-top-actions">
          {!demoStep && (
            <>
              <span className="city-live-pill"><i />{dataModeLabel}</span>
              <button
                type="button"
                className="hud-icon-button"
                onClick={() => setShowControls((open) => !open)}
                aria-label="场景设置"
                aria-controls="city-controls"
                aria-expanded={showControls}
                title="场景设置"
              >
                <SlidersHorizontal size={17} />
              </button>
              <button
                type="button"
                className="hud-icon-button city-method-button"
                onClick={() => setShowMethod(true)}
                aria-label="查看预测方法"
                title="预测方法"
              >
                <Info size={17} />
              </button>
            </>
          )}
          <button
            type="button"
            className="hud-icon-button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? '退出全屏' : '全屏智慧城市'}
            title={isFullscreen ? '退出全屏' : '全屏'}
          >
            <Maximize2 size={17} />
          </button>
          <button
            type="button"
            className={demoStep ? 'city-demo-button' : 'city-demo-button city-primary-button'}
            onClick={() => setDemoStep(demoStep ? null : 'observe')}
            disabled={!demoStep && !dates.includes(PEAK_REPLAY.selectedDate)}
          >
            {demoStep ? <><X size={16} />退出演示</> : <><Play size={15} fill="currentColor" />高峰分流演示</>}
          </button>
        </div>
      </header>

      <main className="city-canvas-layer" aria-label="KLCC 停车数字孪生" aria-busy={!selectionReady}>
        <ParkingScene
          scenario={demoStep ? PEAK_REPLAY.scenario : scenario}
          slot={displaySlot}
          frame={demoStep && demoFrame ? demoFrame : frame}
          selectedSpot={demoStep ? null : selectedSpot}
          cameraView={demoStep === 'divert' ? 'transfer' : demoStep ? 'overview' : cameraView}
          layers={demoStep ? { cars: true, sensors: false, route: demoStep !== 'observe' } : layers}
          showRisk={demoStep !== 'observe' && (!demoStep || peakReplayReady)}
          onSelectSpot={demoStep ? undefined : setSelectedSpot}
        />
        <div className="scene-heading">
          {demoStep ? <strong>KLCC 停车场网络</strong> : <h1>KLCC 停车场网络</h1>}
          <span>{currentResult.originTime.slice(0, 10)} · {slotToTime(displaySlot)} 历史回放</span>
        </div>
        {!demoStep && (
          <div className="hud-camera-list" aria-label="镜头视角">
            {([
              ['overview', Compass, '城市全景'],
              ['entrance', Navigation, '入口视角'],
              ['aisle', Car, '车位视角'],
            ] as const).map(([key, Icon, label]) => (
              <button
                key={key}
                type="button"
                className={cameraView === key ? 'active' : ''}
                onClick={() => setCameraView(key)}
                aria-pressed={cameraView === key}
                aria-label={label}
                title={label}
              >
                <Icon size={15} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        )}

        {!demoStep && showControls && (
          <aside id="city-controls" className="hud-panel city-control-rail" aria-label="场景设置">
            <div className="hud-panel-heading">
              <h2>场景设置</h2>
              <button type="button" className="hud-icon-button" onClick={() => setShowControls(false)} aria-label="关闭场景设置">
                <X size={17} />
              </button>
            </div>

            <div className="hud-section">
              <div className="hud-label"><span>回放日期</span></div>
              <select
                className="hud-date-select"
                value={selectedDate}
                onChange={(event) => setSelectedDate(event.target.value)}
                aria-label="选择历史回放日期"
              >
                {dates.map((date) => (
                  <option key={date} value={date}>{date}</option>
                ))}
              </select>
            </div>

            <div className="hud-section">
              <div className="hud-label"><span>视觉天气</span><small>仅影响场景</small></div>
              <div className="hud-scenario-grid">
                {SCENARIO_ORDER.map((key) => {
                  const Icon = key === 'clear' ? Sun : key === 'rain' ? CloudRain : Users
                  return (
                    <button
                      key={key}
                      type="button"
                      className={scenario === key ? 'active' : ''}
                      onClick={() => setScenario(key)}
                      aria-pressed={scenario === key}
                    >
                      <Icon size={16} />
                      <span>{SCENARIOS[key].shortLabel}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="hud-section">
              <div className="hud-label"><span>城市图层</span><Layers3 size={14} /></div>
              <LayerToggle label="车辆层" icon={<Car size={14} />} enabled={layers.cars} onToggle={() => toggleLayer('cars')} />
              <LayerToggle label="传感网络" icon={<Zap size={14} />} enabled={layers.sensors} onToggle={() => toggleLayer('sensors')} />
              <LayerToggle label="推荐路线" icon={<Route size={14} />} enabled={layers.route} onToggle={() => toggleLayer('route')} />
            </div>

            <div className="hud-section city-lot-summary">
              <div className="hud-label"><span>停车场占用率</span></div>
              {[
                ['P-01', 'KLCC MAIN', currentAvailable, CAPACITY, true],
                ['P-02', 'NORTH DECK', northAvailable, 4200, false],
                ['P-03', 'SOUTH LOT', southAvailable, 3600, false],
              ].map(([id, name, available, capacity, real]) => {
                const ratio = 1 - Number(available) / Number(capacity)
                return (
                  <div className="hud-lot-row" key={String(id)}>
                    <span className="hud-lot-id">{id}</span>
                    <div>
                      <strong>{name} <em>{real ? '实测' : '模拟'}</em></strong>
                      <i><b style={{ width: `${ratio * 100}%` }} /></i>
                    </div>
                    <em>{Math.round(ratio * 100)}%</em>
                  </div>
                )
              })}
            </div>

            <div className="hud-section data-quality-card">
              <div className="hud-label"><span>数据质量</span><small>2016–2017</small></div>
              <div><span>原始记录</span><strong>{formatNumber(numberValue(quality?.rows_total))}</strong></div>
              <div><span>数值记录</span><strong>{formatNumber(numberValue(quality?.rows_numeric))}</strong></div>
              <div><span>隔离异常</span><strong>{formatNumber(numberValue(quality?.quarantined_points))}</strong></div>
              <div><span>短缺口插补</span><strong>{formatNumber(numberValue(quality?.interpolated_slots))}</strong></div>
              <div><span>最终网格缺失</span><strong>{(numberValue(quality?.full_grid_missing_rate) * 100).toFixed(1)}%</strong></div>
            </div>

          </aside>
        )}
        {!demoStep && selectedSpotInfo && (
          <div className="hud-selection">
            <div className="hud-selection-top">
              <div><span>代表性车位</span><strong>{selectedSpotInfo.code}</strong></div>
              <button type="button" onClick={() => setSelectedSpot(null)} aria-label="关闭车位详情"><X size={16} /></button>
            </div>
            <div className="hud-selection-meta">
              <span>{spotKindLabel[selectedSpotInfo.kind]}</span>
              <strong>{spotStateLabel[spotStates[selectedSpotInfo.id]]}</strong>
            </div>
          </div>
        )}
        {!demoStep && (
          <div className="city-corner-note">
            <span>代表性车位</span>
            <span><i className="available" />可用</span>
            <span><i className="occupied" />占用</span>
            <span><i className="recommended" />推荐</span>
          </div>
        )}
      </main>

      {demoStep ? (
        <PeakDemo
          step={demoStep}
          replay={peakReplayReady && demoFrame ? { forecast, frame: demoFrame } : null}
          pending={!selectionReady}
          onStepChange={setDemoStep}
        />
      ) : (
        <>
          <aside className="hud-panel city-data-rail" aria-label="城市数据与策略">
            <div className="hud-panel-heading">
              <h2>P-01 主停车场</h2>
              <span className="hud-demo-badge">{paperModelLabels[model]}</span>
            </div>

            <section className={`forecast-summary ${alertLevel}`} aria-label="占用预测">
              <div className="forecast-summary-heading">
                <span>{forecast.targetTime.slice(11, 16)} 预测占用</span>
                <button
                  type="button"
                  className="forecast-risk"
                  onClick={() => setActiveTab('alert')}
                >
                  {alertLevel === 'normal' ? <Activity size={13} /> : <ShieldAlert size={13} />}
                  {riskLabel}
                </button>
              </div>
              <div className="forecast-hero">{(forecast.occupancyRatio * 100).toFixed(1)}<span>%</span></div>
              <div className="forecast-meter" aria-hidden="true">
                <b style={{ width: `${forecast.occupancyRatio * 100}%` }} />
                <i style={{ left: `${forecast.threshold * 100}%` }} />
              </div>
              <div className="forecast-summary-caption">
                <span>{currentResult.originTime.slice(11, 16)} 实测 <strong>{(currentOccupancy * 100).toFixed(1)}%</strong></span>
                <span>预警线 {(forecast.threshold * 100).toFixed(1)}%</span>
              </div>
            </section>

            <div className="hud-metric-grid">
              <div><span>当前空位</span><strong>{formatNumber(currentAvailable)}</strong><small>容量 {formatNumber(CAPACITY)}</small></div>
              <div><span>预测空位</span><strong>{formatNumber(forecastAvailable)}</strong><small>90% 区间下界 {formatNumber(riskUpperAvailable)}</small></div>
            </div>

            <div className="hud-tabs" role="tablist" aria-label="数据面板">
              {([
                ['forecast', '预测'],
                ['alert', '预警'],
                ['strategy', '策略'],
                ['method', '方法'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === key}
                  className={activeTab === key ? 'active' : ''}
                  onClick={() => setActiveTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="hud-tab-content">
              {activeTab === 'forecast' && (
                <>
                  <div className="hud-chart-heading">
                    <strong>全天占用率</strong>
                    <div className="hud-chart-legend">
                      <span><i />实际</span>
                      <span><b />预测</span>
                      <span><em />风险带</span>
                    </div>
                  </div>
                  <MiniForecast points={dayPoints} currentSlot={displaySlot} />
                  <div className="hud-model-pills">
                    {paperModelOrder.map((key) => (
                      <button
                        key={key}
                        type="button"
                        className={model === key ? 'active' : ''}
                        onClick={() => setModel(key)}
                      >
                        {paperModelLabels[key]}
                        {metricRows.find((row) => row.model === key)?.mae_pp === bestMae && <em>最低误差</em>}
                      </button>
                    ))}
                  </div>
                  <div className="hud-stat-row">
                    <div><span>MAE</span><strong>{numberValue(activeMetric?.mae_pp).toFixed(3)}</strong></div>
                    <div><span>RMSE</span><strong>{numberValue(activeMetric?.rmse_pp).toFixed(3)}</strong></div>
                    <div><span>R²</span><strong>{numberValue(activeMetric?.r2).toFixed(3)}</strong></div>
                    <div><span>WAPE</span><strong>{numberValue(activeMetric?.wape_percent).toFixed(1)}%</strong></div>
                  </div>
                  <div className="hud-comparison">
                    {paperModelOrder.map((key) => {
                      const row = metricRows.find((item) => item.model === key)
                      const mae = numberValue(row?.mae_pp)
                      return (
                        <div key={key}>
                          <span>{paperModelLabels[key]}</span>
                          <i><b style={{ width: `${Math.max(8, (mae / Math.max(...metricRows.map((item) => numberValue(item.mae_pp)))) * 100)}%` }} /></i>
                          <strong>{mae.toFixed(2)}</strong>
                        </div>
                      )
                    })}
                  </div>
                  <button type="button" className="hud-text-button" onClick={() => setShowMethod(true)}>
                    <Info size={14} /> 查看预测是怎么做的 <ArrowUpRight size={14} />
                  </button>
                </>
              )}

              {activeTab === 'alert' && (
                <>
                  <div className={`hud-alert-status ${alertLevel}`}>
                    <div>
                      <span>运营响应</span>
                      <strong>{feedback ? '模拟响应' : riskLabel}</strong>
                    </div>
                    <ShieldAlert size={26} />
                  </div>
                  <div className="hud-alert-compare">
                    <div><span>点预测</span><strong>{(currentResult.prediction * 100).toFixed(1)}%</strong></div>
                    <div><span>预警阈值</span><strong>{(currentResult.threshold * 100).toFixed(1)}%</strong></div>
                    <div><span>90% 上界</span><strong>{(currentResult.upper90 * 100).toFixed(1)}%</strong></div>
                  </div>
                  <div className="hud-response-card">
                    <span>{feedback ? '模拟执行反馈' : '建议动作'}</span>
                    <p>{feedback?.status === 'executed'
                      ? feedback.metrics.divertedVehicles > 0
                        ? `已模拟分流 ${feedback.metrics.divertedVehicles} 辆至 P-02 北场。`
                        : `已模拟保留 ${feedback.metrics.reservedSpotCount} 个近入口车位。`
                      : feedback ? '当前场景没有可用于此响应的车位。' : recommendationText}</p>
                    {feedback && (
                      <small>
                        P-01 {(currentOccupancy * 100).toFixed(1)}% → {(feedback.metrics.p01ProjectedOccupancy * 100).toFixed(1)}%
                        {' · '}P-02 {(p02ObservedOccupancy * 100).toFixed(1)}% → {(feedback.metrics.p02ProjectedOccupancy * 100).toFixed(1)}%
                        {persistence ? ` · ${persistence.status === 'persisted' ? 'DB 已持久化' : persistence.status === 'failed' ? 'DB 持久化失败' : '演示反馈保留在浏览器'}` : ''}
                      </small>
                    )}
                  </div>
                  <button
                    type="button"
                    className={responseApplied ? 'hud-apply-button applied' : 'hud-apply-button'}
                    onClick={applyResponse}
                    disabled={!canApply}
                  >
                    {responseApplied ? <Check size={16} /> : <Route size={16} />}
                    {responseApplied ? '已模拟执行' : feedback ? '模拟结束' : canApply ? '模拟执行建议' : '暂无可执行动作'}
                  </button>
                  <div className="hud-alert-metrics">
                    <div><span>Precision</span><strong>{numberValue(alertMetric?.precision).toFixed(3)}</strong></div>
                    <div><span>Recall</span><strong>{numberValue(alertMetric?.recall).toFixed(3)}</strong></div>
                    <div><span>F1</span><strong>{numberValue(alertMetric?.f1).toFixed(3)}</strong></div>
                    <div><span>误报/天</span><strong>{numberValue(alertMetric?.false_alarms_per_day).toFixed(2)}</strong></div>
                  </div>
                  <p className="hud-panel-footnote">
                    90% 风险带经验覆盖率：
                    {intervalMetric ? (numberValue(intervalMetric.empirical_coverage) * 100).toFixed(1) : '—'}%。
                    预警是决策支持，不是已经训练好的干预策略。
                  </p>
                </>
              )}

              {activeTab === 'strategy' && (
                <>
                  <div className="hud-chart-heading">
                    <div><strong>策略对比</strong><span>规则 / Q-Learning / 一步优化</span></div>
                  </div>
                  {!strategyComparison && (
                    <button
                      type="button"
                      className="hud-text-button"
                      onClick={runStrategyComparison}
                      disabled={strategyLoading || !selectionReady || !dayPoints.length}
                    >
                      <Activity size={14} /> {strategyLoading ? '正在训练与评估…' : '运行留出日策略对比'}
                    </button>
                  )}
                  {strategyError && (
                    <div className="hud-response-card">
                      <span>策略评估失败</span>
                      <p>{strategyError}</p>
                    </div>
                  )}
                  {strategyComparison && (
                    <>
                      {recommendedStrategy && (
                        <div className="hud-response-card">
                          <span>推荐策略 · 综合评分越低越好</span>
                          <p>
                            {strategyLabels[strategyComparison.recommendedPolicyId] ?? strategyComparison.recommendedPolicyId}
                            {' · '}{recommendedStrategy.compositeScore.toFixed(3)}
                          </p>
                        </div>
                      )}
                      <div className="hud-comparison strategy-scores">
                        {strategyComparison.results.map((result) => {
                          const barWidth = (result.compositeScore - strategyScoreFloor) / (strategyScoreRange || 1) * 100
                          return (
                            <div key={result.policyId}>
                              <span>{strategyLabels[result.policyId] ?? result.policyId}</span>
                              <i><b style={{ width: `${Math.max(8, barWidth)}%` }} /></i>
                              <strong>{result.compositeScore.toFixed(3)}</strong>
                            </div>
                          )
                        })}
                      </div>
                      <p className="hud-panel-footnote">
                        评估覆盖 {strategyComparison.evaluationSteps} 个 15 分钟时段。三种策略根据当时可得的预测选动作，共用从历史占用变化推算的净车流。
                      </p>
                    </>
                  )}
                </>
              )}

              {activeTab === 'method' && (
                <div className="hud-method">
                  <div className="hud-method-card">
                    <span>TARGET · 目标</span>
                    <strong>占用率 y = 1 − 空位 / 5,500</strong>
                    <p>直接预测未来 15 / 60 / 120 / 180 分钟，而不是递归外推。</p>
                  </div>
                  <div className="hud-method-card">
                    <span>FEATURES · 特征</span>
                    <strong>局部 + 周季节 + 滚动 + 日历</strong>
                    <p>33 个特征在预测起点已知，日历特征对应目标时间。</p>
                  </div>
                  <div className="hud-method-card accent">
                    <span>SAE-CRB · 主算法</span>
                    <strong>Ridge + Damped Momentum + Conformal</strong>
                    <p>验证集选择集成权重和预警阈值，测试集只做最终评估。</p>
                  </div>
                  <button type="button" className="hud-text-button" onClick={() => setShowMethod(true)}>
                    展开完整预测流程 <ArrowUpRight size={14} />
                  </button>
                  <div className="hud-method-note"><Info size={14} /><span>策略页可运行规则、Q-Learning 与一步优化的留出日仿真对比。</span></div>
                </div>
              )}
            </div>
          </aside>

          <div className="city-bottom-dock">
            <button
              type="button"
              className="city-play-button"
              onClick={() => setPlaying((current) => !current)}
              aria-label={playing ? '暂停城市模拟' : '播放城市模拟'}
            >
              {playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
            </button>
            <div className="city-time-readout"><span>{slotToTime(displaySlot)}</span><small>回放时间</small></div>
            <div className="city-timeline">
              <input
                type="range"
                min="0"
                max="95"
                value={displaySlot}
                onChange={(event) => setSlot(Number(event.target.value))}
                aria-label="城市模拟时间"
                style={{ '--range-progress': `${(displaySlot / 95) * 100}%` } as React.CSSProperties}
              />
              <div><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:45</span></div>
            </div>
            <div className="city-horizon">
              <span>预测跨度</span>
              {HORIZONS.map((item) => (
                <button key={item.value} type="button" className={horizon === item.value ? 'active' : ''} onClick={() => setHorizon(item.value)}>{item.label}</button>
              ))}
            </div>
          </div>
        </>
      )}

      {showMethod && (
        <MethodDrawer onClose={() => setShowMethod(false)} modelDoc={modelDoc} horizon={horizon} />
      )}
    </div>
  )
}
