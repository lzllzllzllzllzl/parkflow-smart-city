import { ArrowRight, Check, Route, Sparkles } from 'lucide-react'
import {
  POLICY_ACTIONS,
  formatNumber,
  getActionImpact,
  type PolicyRecommendation,
  type QLearningResult,
} from '../lib/simulation'

interface DecisionPanelProps {
  recommendation: PolicyRecommendation
  training: QLearningResult
  occupancyRatio: number
  applied: boolean
  onApply: () => void
}

export default function DecisionPanel({
  recommendation,
  training,
  occupancyRatio,
  applied,
  onApply,
}: DecisionPanelProps) {
  const impact = getActionImpact(recommendation.action.id, occupancyRatio)
  const maxQ = Math.max(...recommendation.qValues)
  const minQ = Math.min(...recommendation.qValues)

  return (
    <section className="panel decision-panel" aria-labelledby="decision-title">
      <div className="panel-heading">
        <div>
          <span className="section-kicker">03 / POLICY LAYER</span>
          <h2 id="decision-title">让模型给出行动</h2>
        </div>
        <span className="policy-live"><i /> Q-LEARNING</span>
      </div>

      <p className="panel-intro">
        预测回答“未来有多少空位”，策略回答“现在该做什么”。这里把 Q-learning 放到正确的序贯决策位置。
      </p>

      <div className="recommendation-card">
        <div className="recommendation-topline">
          <span>当前推荐</span>
          <span>state {recommendation.stateKey}</span>
        </div>
        <div className="recommendation-main">
          <div
            className="recommendation-icon"
            style={{ color: recommendation.action.color }}
          >
            <Route size={24} strokeWidth={1.8} />
          </div>
          <div>
            <h3>{recommendation.action.label}</h3>
            <p>{recommendation.action.description}</p>
          </div>
        </div>
        <div className="confidence-row">
          <span>策略置信度</span>
          <strong>{Math.round(recommendation.confidence * 100)}%</strong>
        </div>
        <div className="confidence-track">
          <i style={{ width: `${recommendation.confidence * 100}%` }} />
        </div>
      </div>

      <div className="impact-grid">
        <div>
          <span>搜索时间</span>
          <strong>↓ {impact.searchReduction}%</strong>
          <small>相对常规引导</small>
        </div>
        <div>
          <span>入口拥堵</span>
          <strong>↓ {impact.congestionReduction}%</strong>
          <small>相对常规引导</small>
        </div>
        <div>
          <span>训练状态</span>
          <strong>{training.states}</strong>
          <small>{training.episodes} episodes</small>
        </div>
      </div>

      <div className="q-values">
        <div className="q-values-heading">
          <span>动作价值 Q(s, a)</span>
          <span>越高越优</span>
        </div>
        {POLICY_ACTIONS.map((action) => {
          const value = recommendation.qValues[action.id]
          const normalized =
            maxQ === minQ ? 0.5 : (value - minQ) / (maxQ - minQ)
          return (
            <div className="q-value-row" key={action.id}>
              <span>{action.shortLabel}</span>
              <div>
                <i
                  className={action.id === recommendation.action.id ? 'active' : ''}
                  style={{
                    width: `${18 + normalized * 82}%`,
                    background:
                      action.id === recommendation.action.id
                        ? action.color
                        : '#c8cec6',
                  }}
                />
              </div>
              <strong>{formatNumber(value, 2)}</strong>
            </div>
          )
        })}
      </div>

      <button
        type="button"
        className={applied ? 'apply-button applied' : 'apply-button'}
        onClick={onApply}
      >
        {applied ? <Check size={18} /> : <Sparkles size={18} />}
        {applied ? '策略已应用到场景' : '应用策略到 3D 场景'}
        {!applied && <ArrowRight size={18} />}
      </button>

      <p className="decision-footnote">
        奖励 = 吞吐量 − 搜索时间 − 入口拥堵 − 容量溢出。真实部署还需要离线评估与安全约束。
      </p>
    </section>
  )
}
