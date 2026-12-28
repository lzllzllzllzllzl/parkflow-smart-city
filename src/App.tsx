import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  Car,
  CarFront,
  Check,
  Clock3,
  CloudRain,
  Compass,
  Gauge,
  Info,
  Layers3,
  MapPin,
  Maximize2,
  Navigation,
  Pause,
  Play,
  Route,
  ShieldAlert,
  Sun,
  Users,
  X,
  Zap,
} from 'lucide-react'
import ParkingScene from './components/ParkingScene'
import {
  CAPACITY,
  SCENARIOS,
  chooseRecommendedSpot,
  createParkingSpots,
  formatNumber,
  getSpotStates,
  slotToTime,
  type CameraView,
  type LayerKey,
  type Scenario,
  type SpotKind,
} from './lib/simulation'
import {
  buildDaySeries,
  nearestValidOrigin,
  paperModelLabels,
  paperModelOrder,
  type DayPoint,
  type EvaluationDocument,
  type Horizon,
  type OccupancySeries,
  type PaperModel,
  type SaeModelDocument,
} from './lib/sae'

const PARKING_SPOTS = createParkingSpots()
const SCENARIO_ORDER: Scenario[] = ['clear', 'rain', 'event']
const HORIZONS: Array<{ value: Horizon; label: string }> = [
  { value: 1, label: '15m' },
  { value: 4, label: '60m' },
  { value: 8, label: '120m' },
  { value: 12, label: '180m' },
]

const spotKindLabel: Record<SpotKind, string> = {
  standard: '标准车位',
  accessible: '无障碍车位',
  ev: '充电车位',
}

const spotStateLabel = {
  available: '可用',
  occupied: '已占用',
  recommended: '策略推荐',
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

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
      aria-label="占用率实际值、SAE 预测与 90% Conformal 风险带"
    >
      <defs>
        <linearGradient id="riskBand" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2f6fed" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#2f6fed" stopOpacity="0.04" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((value) => (
        <line
          key={value}
          x1={pad}
          x2={width - pad}
          y1={y(value)}
          y2={y(value)}
          stroke="#dce2d8"
          strokeWidth="0.7"
          strokeDasharray="2 4"
        />
      ))}
      <line
        x1={pad}
        x2={width - pad}
        y1={y(0.9)}
        y2={y(0.9)}
        stroke="#d97706"
        strokeWidth="1"
        strokeDasharray="4 4"
      />
      <text x={width - pad} y={y(0.9) - 4} textAnchor="end" className="risk-threshold-label">
        90% 风险阈值
      </text>
      <path d={band} fill="url(#riskBand)" />
      <path d={line('actual')} fill="none" stroke="#17231d" strokeWidth="1.7" />
      <path
        d={line('prediction')}
        fill="none"
        stroke="#2f6fed"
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
            stroke="#17231d"
            strokeWidth="0.8"
            strokeDasharray="2 3"
            opacity="0.4"
          />
          <circle
            cx={x(current.slot)}
            cy={y(current.prediction)}
            r="3.2"
            fill="#2f6fed"
            stroke="#ffffff"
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
            <span>HOW THE FORECAST WORKS</span>
            <h2 id="method-title">现在的预测是怎么做的</h2>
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
              传感器卡死和极端跳变被隔离，短缺口在日内插补。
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
            这是历史回放，不是实时传感器流。论文管线中的短缺口插补是双向的，
            真正实时部署需改为因果预处理；Q-learning 是下一步的干预策略，
            当前论文只提供预警，没有声称已经学会分流或定价策略。
          </p>
        </div>
      </aside>
    </div>
  )
}

export default function App() {
  const [assets, setAssets] = useState<{
    series: OccupancySeries
    modelDoc: SaeModelDocument
    evaluation: EvaluationDocument
  } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selectedDate, setSelectedDate] = useState('2017-06-26')
  const [scenario, setScenario] = useState<Scenario>('clear')
  const [slot, setSlot] = useState(48)
  const [playing, setPlaying] = useState(false)
  const [horizon, setHorizon] = useState<Horizon>(4)
  const [model, setModel] = useState<PaperModel>('sae')
  const [activeTab, setActiveTab] = useState<'forecast' | 'alert' | 'method'>('forecast')
  const [cameraView, setCameraView] = useState<CameraView>('overview')
  const [layers, setLayers] = useState<Record<LayerKey, boolean>>({
    cars: true,
    sensors: true,
    route: true,
  })
  const [selectedSpot, setSelectedSpot] = useState<number | null>(null)
  const [responseApplied, setResponseApplied] = useState(false)
  const [showMethod, setShowMethod] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const cityAppRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const base = import.meta.env.BASE_URL
    Promise.all([
      fetch(`${base}data/klcc-occupancy.json`).then((response) => response.json()),
      fetch(`${base}data/sae-crb.json`).then((response) => response.json()),
      fetch(`${base}data/klcc-evaluation.json`).then((response) => response.json()),
    ])
      .then(([series, modelDoc, evaluation]) => {
        setAssets({ series, modelDoc, evaluation })
        const dates = Array.from(
          new Set((evaluation.testOrigins['1'] as string[]).map((value) => value.slice(0, 10))),
        ).sort()
        if (dates.length && !dates.includes(selectedDate)) setSelectedDate(dates[0])
      })
      .catch((error: unknown) => {
        setLoadError(error instanceof Error ? error.message : String(error))
      })
  }, [])

  useEffect(() => {
    if (!playing) return
    const timer = window.setInterval(() => {
      setSlot((current) => (current + 1) % 96)
    }, 850)
    return () => window.clearInterval(timer)
  }, [playing])

  useEffect(() => {
    setResponseApplied(false)
  }, [selectedDate, slot, horizon, model])

  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange)
  }, [])

  const dates = useMemo(() => {
    if (!assets) return []
    return Array.from(
      new Set(assets.evaluation.testOrigins['1'].map((value) => value.slice(0, 10))),
    ).sort()
  }, [assets])

  const currentResult = useMemo(() => {
    if (!assets) return null
    return nearestValidOrigin(
      assets.series,
      assets.modelDoc,
      selectedDate,
      slot,
      horizon,
      model,
    )
  }, [assets, selectedDate, slot, horizon, model])

  const dayPoints = useMemo(() => {
    if (!assets) return []
    return buildDaySeries(assets.series, assets.modelDoc, selectedDate, horizon, model)
  }, [assets, selectedDate, horizon, model])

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

  const currentAvailable = currentResult
    ? Math.round((1 - currentResult.originOccupancy) * CAPACITY)
    : 0
  const currentOccupancy = currentResult?.originOccupancy ?? 0
  const forecastAvailable = currentResult
    ? Math.round((1 - currentResult.prediction) * CAPACITY)
    : 0
  const riskUpperAvailable = currentResult
    ? Math.round((1 - currentResult.upper90) * CAPACITY)
    : 0
  const alertActive = Boolean(currentResult?.alert)
  const watchActive = Boolean(currentResult && currentResult.upper90 >= 0.9)
  const alertLevel = alertActive ? 'alert' : watchActive ? 'watch' : 'normal'
  const displaySlot = currentResult
    ? Number(currentResult.originTime.slice(11, 13)) * 4 +
      Math.floor(Number(currentResult.originTime.slice(14, 16)) / 15)
    : slot
  const horizonLabel = HORIZONS.find((item) => item.value === horizon)?.label ?? '60m'

  const northAvailable = clamp(
    Math.round(currentAvailable * (scenario === 'event' ? 0.55 : 0.78) + 520),
    0,
    4200,
  )
  const southAvailable = clamp(
    Math.round(currentAvailable * (scenario === 'rain' ? 0.62 : 0.9) + 260),
    0,
    3600,
  )

  const baseSpotStates = useMemo(
    () => getSpotStates(PARKING_SPOTS, currentAvailable, displaySlot, -1),
    [currentAvailable, displaySlot],
  )
  const recommendedSpot = useMemo(
    () =>
      chooseRecommendedSpot(
        PARKING_SPOTS,
        baseSpotStates,
        alertActive ? 2 : watchActive ? 3 : 0,
      ),
    [baseSpotStates, alertActive, watchActive],
  )
  const spotStates = useMemo(
    () => getSpotStates(PARKING_SPOTS, currentAvailable, displaySlot, recommendedSpot),
    [currentAvailable, displaySlot, recommendedSpot],
  )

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

  if (!assets || !modelDoc || !currentResult) {
    return (
      <div className="loading-city">
        <span className="loading-orbit"><CarFront size={24} /></span>
        <h1>正在载入 KLCC 研究模型</h1>
        <p>SAE-CRB · 51,067 个时间槽 · 4 个预测跨度</p>
      </div>
    )
  }

  const recommendationText = alertActive
    ? '启动高占用预警：北入口分流，并将溢出车辆引导至 P-02 备用停车场。'
    : watchActive
      ? '进入观察状态：保留近入口车位，持续监测 90% 风险带。'
      : '当前无需预警，保持常规入口引导与车位推荐。'

  return (
    <div className="city-app" ref={cityAppRef} id="top">
      <div className="city-canvas-layer">
        <ParkingScene
          scenario={scenario}
          slot={displaySlot}
          available={currentAvailable}
          northAvailable={northAvailable}
          southAvailable={southAvailable}
          spotStates={spotStates}
          recommendedSpot={recommendedSpot}
          selectedSpot={selectedSpot}
          cameraView={cameraView}
          layers={layers}
          policyApplied={responseApplied}
          alertActive={alertActive}
          watchActive={watchActive}
          onSelectSpot={setSelectedSpot}
        />
      </div>
      <div className="city-atmosphere" />

      <header className="city-topbar">
        <a className="city-brand" href="#top" aria-label="ParkFlow 智慧城市">
          <span className="city-brand-mark"><CarFront size={19} strokeWidth={1.8} /></span>
          <span>
            ParkFlow
            <small>SMART CITY OS</small>
          </span>
        </a>
        <div className="city-breadcrumb">
          <span>KLCC DIGITAL TWIN</span>
          <i>/</i>
          <strong>HISTORICAL REPLAY</strong>
        </div>
        <div className="city-top-actions">
          <span className={alertActive ? 'city-live-pill alert' : 'city-live-pill'}>
            <i /> {alertActive ? 'GUIDANCE ALERT' : 'SAE-CRB ONLINE'}
          </span>
          <button
            type="button"
            className="hud-icon-button"
            onClick={() => setShowMethod(true)}
            aria-label="查看预测方法"
            title="预测方法"
          >
            <Info size={16} />
          </button>
          <button
            type="button"
            className="hud-icon-button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? '退出全屏' : '全屏智慧城市'}
          >
            <Maximize2 size={16} />
          </button>
        </div>
      </header>

      {(alertActive || watchActive) && (
        <div className={alertActive ? 'city-alert-banner alert' : 'city-alert-banner watch'}>
          <ShieldAlert size={16} />
          <strong>{alertActive ? '高占用预警' : '风险带接近阈值'}</strong>
          <span>
            {selectedDate} · {horizonLabel} · 预测占用 {(currentResult.prediction * 100).toFixed(1)}%
          </span>
        </div>
      )}

      <aside className="hud-panel city-control-rail" aria-label="城市场景控制">
        <div className="hud-panel-heading">
          <div>
            <span>SCENARIO CONTROL</span>
            <h2>城市控制台</h2>
          </div>
          <span className="hud-sliders-icon" aria-hidden="true"><i /><i /><i /></span>
        </div>

        <div className="hud-section">
          <div className="hud-label"><span>回放日期</span><small>TEST PERIOD</small></div>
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
          <div className="hud-label"><span>视觉天气</span><small>不参与模型</small></div>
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
          <div className="hud-label"><span>镜头视角</span><small>ORBIT ENABLED</small></div>
          <div className="hud-camera-list">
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
              >
                <Icon size={15} />
                {label}
                {cameraView === key && <Check size={13} />}
              </button>
            ))}
          </div>
        </div>

        <div className="hud-section">
          <div className="hud-label"><span>城市图层</span><Layers3 size={14} /></div>
          <LayerToggle label="车辆层" icon={<Car size={14} />} enabled={layers.cars} onToggle={() => toggleLayer('cars')} />
          <LayerToggle label="传感网络" icon={<Zap size={14} />} enabled={layers.sensors} onToggle={() => toggleLayer('sensors')} />
          <LayerToggle label="推荐路线" icon={<Route size={14} />} enabled={layers.route} onToggle={() => toggleLayer('route')} />
        </div>

        <div className="hud-section city-lot-summary">
          <div className="hud-label"><span>停车场网络</span><small>P-01 REAL · P-02/03 SIM</small></div>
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
                  <strong>{name} {real ? <em>REAL</em> : <em>SIM</em>}</strong>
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

        <div className={selectedSpotInfo ? 'hud-selection has-selection' : 'hud-selection'}>
          {selectedSpotInfo ? (
            <>
              <div className="hud-selection-top">
                <div><span>SELECTED BAY</span><strong>{selectedSpotInfo.code}</strong></div>
                <button type="button" onClick={() => setSelectedSpot(null)} aria-label="关闭车位详情"><X size={14} /></button>
              </div>
              <div className="hud-selection-meta">
                <span>{spotKindLabel[selectedSpotInfo.kind]}</span>
                <strong>{spotStateLabel[spotStates[selectedSpotInfo.id]]}</strong>
              </div>
            </>
          ) : (
            <><MapPin size={16} /><span>车位级状态为代表性可视化，不是真实车位传感器</span></>
          )}
        </div>
      </aside>

      <aside className="hud-panel city-data-rail" aria-label="城市数据与策略">
        <div className="hud-panel-heading">
          <div>
            <span>SAE-CRB / REAL DATA</span>
            <h2>运行仪表盘</h2>
          </div>
          <span className="hud-demo-badge">KLCC 2016–17</span>
        </div>

        <div className="hud-metric-grid">
          <div><span>当前可用空位</span><strong>{formatNumber(currentAvailable)}</strong><small>/ {formatNumber(CAPACITY)}</small></div>
          <div><span>当前占用率</span><strong>{(currentOccupancy * 100).toFixed(1)}<em>%</em></strong><small>{currentResult.originTime.slice(11, 16)} · 实际</small></div>
          <div><span>{horizonLabel} 预测空位</span><strong>{formatNumber(forecastAvailable)}</strong><small>{paperModelLabels[model]}</small></div>
          <div><span>90% 风险空位下界</span><strong>{formatNumber(riskUpperAvailable)}</strong><small>对应占用率 {(currentResult.upper90 * 100).toFixed(1)}%</small></div>
        </div>

        <div className="hud-tabs" role="tablist" aria-label="数据面板">
          {([
            ['forecast', '预测'],
            ['alert', '预警'],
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
                <div><strong>{paperModelLabels[model]}</strong><span>占用率 · 实际 / 预测 / 90% 风险带</span></div>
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
                    {metricRows.find((row) => row.model === key)?.mae_pp === bestMae && <em>BEST</em>}
                  </button>
                ))}
              </div>
              <div className="hud-stat-row">
                <div><span>MAE</span><strong>{numberValue(activeMetric?.mae_pp).toFixed(3)}</strong></div>
                <div><span>RMSE</span><strong>{numberValue(activeMetric?.rmse_pp).toFixed(3)}</strong></div>
                <div><span>R²</span><strong>{numberValue(activeMetric?.r2).toFixed(3)}</strong></div>
                <div><span>sMAPE</span><strong>{numberValue(activeMetric?.smape_percent).toFixed(1)}%</strong></div>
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
                  <span>{alertActive ? 'GUIDANCE ALERT' : watchActive ? 'WATCH' : 'NORMAL'}</span>
                  <strong>{alertActive ? '高占用预警' : watchActive ? '风险观察' : '常规运行'}</strong>
                </div>
                <ShieldAlert size={26} />
              </div>
              <div className="hud-alert-compare">
                <div><span>点预测</span><strong>{(currentResult.prediction * 100).toFixed(1)}%</strong></div>
                <div><span>预警阈值</span><strong>{(currentResult.threshold * 100).toFixed(1)}%</strong></div>
                <div><span>90% 上界</span><strong>{(currentResult.upper90 * 100).toFixed(1)}%</strong></div>
              </div>
              <div className="hud-alert-metrics">
                <div><span>Precision</span><strong>{numberValue(alertMetric?.precision).toFixed(3)}</strong></div>
                <div><span>Recall</span><strong>{numberValue(alertMetric?.recall).toFixed(3)}</strong></div>
                <div><span>F1</span><strong>{numberValue(alertMetric?.f1).toFixed(3)}</strong></div>
                <div><span>误报/天</span><strong>{numberValue(alertMetric?.false_alarms_per_day).toFixed(2)}</strong></div>
              </div>
              <div className="hud-response-card">
                <span>建议运营响应</span>
                <p>{recommendationText}</p>
              </div>
              <button
                type="button"
                className={responseApplied ? 'hud-apply-button applied' : 'hud-apply-button'}
                onClick={() => setResponseApplied((current) => !current)}
                disabled={alertLevel === 'normal'}
              >
                {responseApplied ? <Check size={16} /> : <Route size={16} />}
                {responseApplied ? '响应已应用到城市' : alertLevel === 'normal' ? '当前无需干预' : '把建议应用到城市'}
              </button>
              <p className="hud-panel-footnote">
                90% 风险带经验覆盖率：
                {intervalMetric ? (numberValue(intervalMetric.empirical_coverage) * 100).toFixed(1) : '—'}%。
                预警是决策支持，不是已经训练好的干预策略。
              </p>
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
              <div className="hud-method-note"><Info size={14} /><span>Q-learning 留待下一步：需要动作日志或可信模拟器才能评估真实干预效果。</span></div>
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
        <div className="city-time-readout"><span>{slotToTime(displaySlot)}</span><small>ORIGIN TIME</small></div>
        <div className="city-timeline">
          <input
            type="range"
            min="0"
            max="95"
            value={slot}
            onChange={(event) => setSlot(Number(event.target.value))}
            aria-label="城市模拟时间"
            style={{ '--range-progress': `${(slot / 95) * 100}%` } as React.CSSProperties}
          />
          <div><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:45</span></div>
        </div>
        <div className="city-horizon">
          <span>预测跨度</span>
          {HORIZONS.map((item) => (
            <button key={item.value} type="button" className={horizon === item.value ? 'active' : ''} onClick={() => setHorizon(item.value)}>{item.label}</button>
          ))}
        </div>
        <div className={alertActive ? 'city-dock-status alert' : 'city-dock-status'}>
          <Activity size={15} />
          <span>{alertActive ? 'ALERT ACTIVE' : watchActive ? 'WATCH MODE' : 'FORECAST MODE'}</span>
        </div>
      </div>

      <div className="city-corner-note">
        <span><i className="available" />可用</span>
        <span><i className="occupied" />占用</span>
        <span><i className="recommended" />推荐</span>
      </div>

      <button className="city-help-link" type="button" onClick={() => setShowMethod(true)}>
        <Info size={14} /> 预测方法
      </button>

      {showMethod && (
        <MethodDrawer onClose={() => setShowMethod(false)} modelDoc={modelDoc} horizon={horizon} />
      )}
    </div>
  )
}
