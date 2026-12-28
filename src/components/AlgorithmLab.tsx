import { useMemo } from 'react'
import { ArrowDownRight, ArrowUpRight, Info } from 'lucide-react'
import ForecastChart from './ForecastChart'
import {
  MODEL_META,
  calculateMetrics,
  forecastSeries,
  formatNumber,
  type Dataset,
  type ForecastModel,
  type ModelMetrics,
} from '../lib/simulation'

interface AlgorithmLabProps {
  dataset: Dataset
  model: ForecastModel
  onModelChange: (model: ForecastModel) => void
  currentSlot: number
  horizon: number
  onHorizonChange: (horizon: number) => void
}

const modelOrder: ForecastModel[] = ['adaptive', 'movingAverage', 'persistence']

export default function AlgorithmLab({
  dataset,
  model,
  onModelChange,
  currentSlot,
  horizon,
  onHorizonChange,
}: AlgorithmLabProps) {
  const forecasts = useMemo(
    () => ({
      adaptive: forecastSeries(dataset.current, dataset.history, 'adaptive'),
      movingAverage: forecastSeries(
        dataset.current,
        dataset.history,
        'movingAverage',
      ),
      persistence: forecastSeries(dataset.current, dataset.history, 'persistence'),
    }),
    [dataset],
  )

  const metrics = useMemo(
    () =>
      Object.fromEntries(
        modelOrder.map((key) => [
          key,
          calculateMetrics(dataset.current, forecasts[key]),
        ]),
      ) as Record<ForecastModel, ModelMetrics>,
    [dataset, forecasts],
  )

  const activeMetrics = metrics[model]
  const bestMae = Math.min(...modelOrder.map((key) => metrics[key].mae))

  return (
    <section className="panel algorithm-panel" aria-labelledby="algorithm-title">
      <div className="panel-heading">
        <div>
          <span className="section-kicker">02 / FORECAST LAB</span>
          <h2 id="algorithm-title">先预测，再决策</h2>
        </div>
        <span className="data-badge">SIMULATED</span>
      </div>

      <p className="panel-intro">
        用同一段 15 分钟粒度序列比较三个预测器。自适应集成融合历史 profile、近期水平与局部趋势，避免把 Q-learning 误用为连续值预测器。
      </p>

      <div className="model-tabs" role="tablist" aria-label="预测模型">
        {modelOrder.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={model === key}
            className={model === key ? 'model-tab active' : 'model-tab'}
            onClick={() => onModelChange(key)}
          >
            <span>{MODEL_META[key].shortLabel}</span>
            {metrics[key].mae === bestMae && <em>BEST</em>}
          </button>
        ))}
      </div>

      <div className="chart-heading">
        <div>
          <strong>{MODEL_META[model].label}</strong>
          <span>{MODEL_META[model].description}</span>
        </div>
        <div className="chart-heading-right">
          <div className="horizon-control" aria-label="预测窗口">
            {[4, 8, 12].map((value) => (
              <button
                key={value}
                type="button"
                className={horizon === value ? 'active' : ''}
                onClick={() => onHorizonChange(value)}
                aria-pressed={horizon === value}
              >
                {value * 15}m
              </button>
            ))}
          </div>
          <div className="chart-legend">
            <span><i className="legend-line actual" />实际值</span>
            <span><i className="legend-line forecast" />预测值</span>
          </div>
        </div>
      </div>

      <ForecastChart
        actual={dataset.current}
        forecast={forecasts[model]}
        currentSlot={currentSlot}
        horizon={horizon}
      />

      <div className="metric-grid">
        <div className="metric-cell">
          <span>MAE</span>
          <strong>{formatNumber(activeMetrics.mae, 1)}</strong>
          <small>车位 / 时间片</small>
        </div>
        <div className="metric-cell">
          <span>RMSE</span>
          <strong>{formatNumber(activeMetrics.rmse, 1)}</strong>
          <small>惩罚大幅偏差</small>
        </div>
        <div className="metric-cell">
          <span>R²</span>
          <strong>{activeMetrics.r2.toFixed(3)}</strong>
          <small>解释力，而非准确率</small>
        </div>
        <div className="metric-cell">
          <span>WAPE</span>
          <strong>{activeMetrics.wape.toFixed(1)}%</strong>
          <small>容量归一化误差</small>
        </div>
      </div>

      <div className="model-comparison">
        <div className="comparison-heading">
          <span>模型对照</span>
          <span>MAE · 越低越好</span>
        </div>
        {modelOrder.map((key) => {
          const width = (metrics[key].mae / metrics.persistence.mae) * 100
          return (
            <div className="comparison-row" key={key}>
              <span>{MODEL_META[key].shortLabel}</span>
              <div className="comparison-track">
                <i
                  className={key === model ? 'active' : ''}
                  style={{ width: `${Math.max(8, width)}%` }}
                />
              </div>
              <strong>{formatNumber(metrics[key].mae, 1)}</strong>
            </div>
          )
        })}
      </div>

      <div className="method-note">
        <Info size={16} />
        <p>
          这是可复现的模拟实验，不是真实 KLCC 传感器结果。下一步应替换为多年、多停车场数据，并做滚动时序验证。
        </p>
      </div>

      <div className="forecast-takeaway">
        {model === 'adaptive' ? <ArrowDownRight size={18} /> : <ArrowUpRight size={18} />}
        <span>
          {model === 'adaptive'
            ? '自适应集成在模拟序列上取得最低 MAE，作为决策层的预测输入更稳定。'
            : '当前基线用于展示对照价值；单模型不应直接驱动现实决策。'}
        </span>
      </div>
    </section>
  )
}
