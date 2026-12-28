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
  Sparkles,
  Sun,
  Users,
  X,
  Zap,
} from 'lucide-react'
import ParkingScene from './components/ParkingScene'
import {
  CAPACITY,
  MODEL_META,
  POLICY_ACTIONS,
  SCENARIOS,
  calculateMetrics,
  chooseRecommendedSpot,
  createParkingSpots,
  forecastSeries,
  formatNumber,
  generateDataset,
  getActionImpact,
  getSpotStates,
  recommendPolicy,
  slotToTime,
  trainQLearning,
  type CameraView,
  type ForecastModel,
  type LayerKey,
  type ModelMetrics,
  type Scenario,
  type SpotKind,
} from './lib/simulation'

const PARKING_SPOTS = createParkingSpots()
const MODEL_ORDER: ForecastModel[] = ['adaptive', 'movingAverage', 'persistence']
const SCENARIO_ORDER: Scenario[] = ['clear', 'rain', 'event']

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

function MiniForecast({
  actual,
  forecast,
  currentSlot,
}: {
  actual: number[]
  forecast: number[]
  currentSlot: number
}) {
  const width = 320
  const height = 104
  const pad = 5
  const x = (index: number) => pad + (index / (actual.length - 1)) * (width - pad * 2)
  const y = (value: number) => pad + (1 - value / CAPACITY) * (height - pad * 2)
  const line = (values: number[]) =>
    values.map((value, index) => `${index ? 'L' : 'M'} ${x(index)} ${y(value)}`).join(' ')

  return (
    <svg
      className="mini-forecast"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="停车空位预测缩略图"
    >
      <defs>
        <linearGradient id="miniFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2f6fed" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#2f6fed" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        d={`${line(actual)} L ${x(actual.length - 1)} ${height - pad} L ${x(0)} ${height - pad} Z`}
        fill="url(#miniFill)"
      />
      <path d={line(actual)} fill="none" stroke="#17231d" strokeWidth="1.8" />
      <path
        d={line(forecast)}
        fill="none"
        stroke="#2f6fed"
        strokeWidth="1.8"
        strokeDasharray="5 4"
      />
      <line
        x1={x(currentSlot)}
        x2={x(currentSlot)}
        y1={pad}
        y2={height - pad}
        stroke="#17231d"
        strokeWidth="1"
        strokeDasharray="2 3"
        opacity="0.45"
      />
      <circle
        cx={x(currentSlot)}
        cy={y(actual[currentSlot])}
        r="3.2"
        fill="#17231d"
        stroke="#ffffff"
        strokeWidth="1.5"
      />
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

export default function App() {
  const [scenario, setScenario] = useState<Scenario>('clear')
  const [slot, setSlot] = useState(40)
  const [playing, setPlaying] = useState(false)
  const [model, setModel] = useState<ForecastModel>('adaptive')
  const [horizon, setHorizon] = useState(8)
  const [cameraView, setCameraView] = useState<CameraView>('overview')
  const [layers, setLayers] = useState<Record<LayerKey, boolean>>({
    cars: true,
    sensors: true,
    route: true,
  })
  const [selectedSpot, setSelectedSpot] = useState<number | null>(null)
  const [policyApplied, setPolicyApplied] = useState(false)
  const [activeTab, setActiveTab] = useState<'forecast' | 'policy' | 'method'>('forecast')
  const [isFullscreen, setIsFullscreen] = useState(false)
  const cityAppRef = useRef<HTMLDivElement>(null)

  const dataset = useMemo(() => generateDataset(scenario), [scenario])
  const training = useMemo(
    () => trainQLearning(dataset.current, scenario),
    [dataset, scenario],
  )
  const forecasts = useMemo(
    () =>
      Object.fromEntries(
        MODEL_ORDER.map((key) => [
          key,
          forecastSeries(dataset.current, dataset.history, key),
        ]),
      ) as Record<ForecastModel, number[]>,
    [dataset],
  )
  const metrics = useMemo(
    () =>
      Object.fromEntries(
        MODEL_ORDER.map((key) => [
          key,
          calculateMetrics(dataset.current, forecasts[key]),
        ]),
      ) as Record<ForecastModel, ModelMetrics>,
    [dataset, forecasts],
  )

  const currentAvailable = dataset.current[slot]
  const occupancy = CAPACITY - currentAvailable
  const occupancyRatio = occupancy / CAPACITY
  const northAvailable = clamp(Math.round(currentAvailable * 0.95 + 900), 0, 4200)
  const southAvailable = clamp(Math.round(currentAvailable * 0.75 + 650), 0, 3600)
  const recommendation = useMemo(
    () => recommendPolicy(training, slot, currentAvailable, scenario),
    [training, slot, currentAvailable, scenario],
  )
  const baseSpotStates = useMemo(
    () => getSpotStates(PARKING_SPOTS, currentAvailable, slot, -1),
    [currentAvailable, slot],
  )
  const recommendedSpot = useMemo(
    () =>
      chooseRecommendedSpot(
        PARKING_SPOTS,
        baseSpotStates,
        recommendation.action.id,
      ),
    [baseSpotStates, recommendation.action.id],
  )
  const spotStates = useMemo(
    () => getSpotStates(PARKING_SPOTS, currentAvailable, slot, recommendedSpot),
    [currentAvailable, slot, recommendedSpot],
  )

  const predictedNext = forecasts[model][Math.min(95, slot + 2)]
  const actionImpact = getActionImpact(recommendation.action.id, occupancyRatio)
  const searchTime = Math.max(
    0.8,
    1.7 +
      occupancyRatio * 4.6 -
      (policyApplied ? (actionImpact.searchReduction / 100) * 2.1 : 0),
  )
  const selectedSpotInfo =
    selectedSpot !== null ? PARKING_SPOTS[selectedSpot] : null
  const activeMetrics = metrics[model]
  const bestMae = Math.min(...MODEL_ORDER.map((key) => metrics[key].mae))

  useEffect(() => {
    if (!playing) return
    const timer = window.setInterval(() => {
      setSlot((current) => (current + 1) % 96)
    }, 850)
    return () => window.clearInterval(timer)
  }, [playing])

  useEffect(() => {
    setPolicyApplied(false)
  }, [scenario, recommendation.action.id])

  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange)
  }, [])

  const toggleFullscreen = async () => {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await cityAppRef.current?.requestFullscreen()
  }

  const toggleLayer = (key: LayerKey) =>
    setLayers((current) => ({ ...current, [key]: !current[key] }))

  return (
    <div className="city-app" ref={cityAppRef}>
      <div className="city-canvas-layer">
        <ParkingScene
          scenario={scenario}
          slot={slot}
          available={currentAvailable}
          northAvailable={northAvailable}
          southAvailable={southAvailable}
          spotStates={spotStates}
          recommendedSpot={recommendedSpot}
          selectedSpot={selectedSpot}
          cameraView={cameraView}
          layers={layers}
          policyApplied={policyApplied}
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
          <strong>LIVE OPERATIONS</strong>
        </div>
        <div className="city-top-actions">
          <span className="city-live-pill"><i /> LIVE · 15 MIN</span>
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

      <aside className="hud-panel city-control-rail" aria-label="城市场景控制">
        <div className="hud-panel-heading">
          <div>
            <span>SCENARIO CONTROL</span>
            <h2>城市控制台</h2>
          </div>
          <SlidersIcon />
        </div>

        <div className="hud-section">
          <div className="hud-label"><span>场景条件</span><small>{SCENARIOS[scenario].label}</small></div>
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
          <LayerToggle label="策略路线" icon={<Route size={14} />} enabled={layers.route} onToggle={() => toggleLayer('route')} />
        </div>

        <div className="hud-section city-lot-summary">
          <div className="hud-label"><span>停车场网络</span><small>3 FACILITIES</small></div>
          {[
            ['P-01', 'KLCC MAIN', currentAvailable, CAPACITY],
            ['P-02', 'NORTH DECK', northAvailable, 4200],
            ['P-03', 'SOUTH LOT', southAvailable, 3600],
          ].map(([id, name, available, capacity]) => {
            const ratio = 1 - Number(available) / Number(capacity)
            return (
              <div className="hud-lot-row" key={String(id)}>
                <span className="hud-lot-id">{id}</span>
                <div>
                  <strong>{name}</strong>
                  <i><b style={{ width: `${ratio * 100}%` }} /></i>
                </div>
                <em>{Math.round(ratio * 100)}%</em>
              </div>
            )
          })}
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
            <><MapPin size={16} /><span>点击城市中的车位查看实时状态</span></>
          )}
        </div>
      </aside>

      <aside className="hud-panel city-data-rail" aria-label="城市数据与策略">
        <div className="hud-panel-heading">
          <div>
            <span>LIVE OPERATIONS</span>
            <h2>运行仪表盘</h2>
          </div>
          <span className="hud-demo-badge">DEMO DATA</span>
        </div>

        <div className="hud-metric-grid">
          <div><span>可用空位</span><strong>{formatNumber(currentAvailable)}</strong><small>/ {formatNumber(CAPACITY)}</small></div>
          <div><span>占用率</span><strong>{Math.round(occupancyRatio * 100)}<em>%</em></strong><small>{slotToTime(slot)} · 当前</small></div>
          <div><span>30 分钟预测</span><strong>{formatNumber(predictedNext)}</strong><small>{MODEL_META[model].shortLabel}</small></div>
          <div><span>平均找位</span><strong>{searchTime.toFixed(1)}<em>min</em></strong><small>{policyApplied ? '含策略收益' : '常规引导'}</small></div>
        </div>

        <div className="hud-tabs" role="tablist" aria-label="数据面板">
          {([
            ['forecast', '预测'],
            ['policy', '策略'],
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
                <div><strong>{MODEL_META[model].label}</strong><span>实际 / 预测空位</span></div>
                <div className="hud-chart-legend"><span><i />实际</span><span><b />预测</span></div>
              </div>
              <MiniForecast actual={dataset.current} forecast={forecasts[model]} currentSlot={slot} />
              <div className="hud-model-pills">
                {MODEL_ORDER.map((key) => (
                  <button
                    key={key}
                    type="button"
                    className={model === key ? 'active' : ''}
                    onClick={() => setModel(key)}
                  >
                    {MODEL_META[key].shortLabel}
                    {metrics[key].mae === bestMae && <em>BEST</em>}
                  </button>
                ))}
              </div>
              <div className="hud-stat-row">
                <div><span>MAE</span><strong>{activeMetrics.mae.toFixed(1)}</strong></div>
                <div><span>RMSE</span><strong>{activeMetrics.rmse.toFixed(1)}</strong></div>
                <div><span>R²</span><strong>{activeMetrics.r2.toFixed(3)}</strong></div>
                <div><span>WAPE</span><strong>{activeMetrics.wape.toFixed(1)}%</strong></div>
              </div>
              <div className="hud-comparison">
                {MODEL_ORDER.map((key) => (
                  <div key={key}>
                    <span>{MODEL_META[key].shortLabel}</span>
                    <i><b style={{ width: `${Math.max(10, (metrics[key].mae / metrics.persistence.mae) * 100)}%` }} /></i>
                    <strong>{metrics[key].mae.toFixed(0)}</strong>
                  </div>
                ))}
              </div>
            </>
          )}

          {activeTab === 'policy' && (
            <>
              <div className="hud-policy-card">
                <div className="hud-policy-top"><span>当前策略</span><small>state {recommendation.stateKey}</small></div>
                <div className="hud-policy-main">
                  <span style={{ color: recommendation.action.color }}><Route size={20} /></span>
                  <div><strong>{recommendation.action.label}</strong><p>{recommendation.action.description}</p></div>
                </div>
                <div className="hud-confidence"><span>置信度</span><strong>{Math.round(recommendation.confidence * 100)}%</strong></div>
                <i className="hud-confidence-track"><b style={{ width: `${recommendation.confidence * 100}%` }} /></i>
              </div>
              <div className="hud-impact-row">
                <div><span>搜索时间</span><strong>↓ {actionImpact.searchReduction}%</strong></div>
                <div><span>入口拥堵</span><strong>↓ {actionImpact.congestionReduction}%</strong></div>
                <div><span>训练状态</span><strong>{training.states}<small> states</small></strong></div>
              </div>
              <div className="hud-qvalues">
                <div className="hud-label"><span>Q(s, a)</span><small>{training.episodes} EPISODES</small></div>
                {POLICY_ACTIONS.map((action) => {
                  const maxQ = Math.max(...recommendation.qValues)
                  const minQ = Math.min(...recommendation.qValues)
                  const normalized = maxQ === minQ ? 0.5 : (recommendation.qValues[action.id] - minQ) / (maxQ - minQ)
                  return (
                    <div key={action.id}>
                      <span>{action.shortLabel}</span>
                      <i><b style={{ width: `${18 + normalized * 82}%`, background: action.id === recommendation.action.id ? action.color : '#aeb8ae' }} /></i>
                      <strong>{recommendation.qValues[action.id].toFixed(2)}</strong>
                    </div>
                  )
                })}
              </div>
              <button
                type="button"
                className={policyApplied ? 'hud-apply-button applied' : 'hud-apply-button'}
                onClick={() => setPolicyApplied((current) => !current)}
              >
                {policyApplied ? <Check size={16} /> : <Sparkles size={16} />}
                {policyApplied ? '策略已进入城市' : '把策略应用到城市'}
              </button>
            </>
          )}

          {activeTab === 'method' && (
            <div className="hud-method">
              <div className="hud-method-card">
                <span>STATE · 状态</span>
                <strong>时段 × 占用率 × 场景</strong>
                <p>2 小时时间片、5 档占用率、3 类场景，共构成可枚举状态空间。</p>
              </div>
              <div className="hud-method-card">
                <span>ACTION · 动作</span>
                <strong>引导 / 分流 / 备用场 / 预约</strong>
                <p>Q-learning 不再预测连续空位数，而是选择现实可执行的运营动作。</p>
              </div>
              <div className="hud-method-card accent">
                <span>REWARD · 奖励</span>
                <strong>吞吐 − 搜索 − 拥堵 − 溢出</strong>
                <p>把驾驶员、运营方与城市容量同时纳入目标，形成决策闭环。</p>
              </div>
              <div className="hud-method-note"><Info size={14} /><span>模拟数据仅用于演示方法结构，不代表真实 KLCC 运行结果。</span></div>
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
        <div className="city-time-readout"><span>{slotToTime(slot)}</span><small>SIM TIME</small></div>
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
          <span>预测窗口</span>
          {[4, 8, 12].map((value) => (
            <button key={value} type="button" className={horizon === value ? 'active' : ''} onClick={() => setHorizon(value)}>{value * 15}m</button>
          ))}
        </div>
        <div className="city-dock-status">
          <Activity size={15} />
          <span>{policyApplied ? 'POLICY ACTIVE' : 'FORECAST MODE'}</span>
        </div>
      </div>

      <div className="city-corner-note">
        <span><i className="available" />可用</span>
        <span><i className="occupied" />占用</span>
        <span><i className="recommended" />策略推荐</span>
      </div>

      <a className="city-help-link" href="#top" aria-label="方法说明" onClick={(event) => { event.preventDefault(); setActiveTab('method') }}>
        <Info size={14} /> 方法说明
      </a>
    </div>
  )
}

function SlidersIcon() {
  return (
    <span className="hud-sliders-icon" aria-hidden="true">
      <i /><i /><i />
    </span>
  )
}
