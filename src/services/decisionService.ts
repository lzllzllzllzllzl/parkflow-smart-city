import {
  decisionCommandSchema,
  parseWithSchema,
  type DecisionCommand,
  type DecisionContext,
} from '../domain/parkflow'

export interface DecisionPolicy {
  readonly policyId: string
  decide(context: DecisionContext): DecisionCommand
}

export class ThresholdDecisionPolicy implements DecisionPolicy {
  readonly policyId = 'threshold-v2'

  constructor(private readonly now: () => string = () => new Date().toISOString()) {}

  decide(context: DecisionContext): DecisionCommand {
    const { forecast, state, constraints } = context
    const main = state.lots.find((lot) => lot.lotId === 'P-01')
    if (!main) throw new Error('Decision context must contain P-01')

    if (forecast.alert || forecast.riskLevel === 'alert') {
      const north = state.lots.find((lot) => lot.lotId === 'P-02')
      const requested = Math.max(
        1,
        Math.ceil((forecast.occupancyRatio - forecast.threshold) * main.capacity),
      )
      const divertedVehicles = Math.min(
        constraints.maxDivertedVehicles,
        north?.available ?? 0,
        requested,
      )
      return this.command(
        context,
        'recommend_overflow',
        ['P-02'],
        `Predicted occupancy ${(forecast.occupancyRatio * 100).toFixed(1)}% exceeds the alert threshold ${(forecast.threshold * 100).toFixed(1)}%; divert up to ${divertedVehicles} vehicles to P-02.`,
        {
          divertedVehicles,
          routeTargetLotId: 'P-02',
        },
      )
    }

    if (
      forecast.riskLevel === 'watch' ||
      forecast.intervals.level90.upper >= constraints.watchThreshold
    ) {
      return this.command(
        context,
        'reserve_near_entrance',
        ['P-01'],
        `The 90% upper occupancy bound ${(forecast.intervals.level90.upper * 100).toFixed(1)}% is above the watch threshold; reserve ${constraints.reservedSpotCount} near-entrance spaces.`,
        {
          reservedSpotCount: constraints.reservedSpotCount,
          routeTargetLotId: 'P-01',
        },
      )
    }

    return this.command(
      context,
      'maintain',
      ['P-01'],
      `Predicted occupancy ${(forecast.occupancyRatio * 100).toFixed(1)}% and the 90% upper bound ${(forecast.intervals.level90.upper * 100).toFixed(1)}% remain below intervention thresholds.`,
      { routeTargetLotId: 'P-01' },
    )
  }

  private command(
    context: DecisionContext,
    action: DecisionCommand['action'],
    targetLotIds: string[],
    reason: string,
    parameters: DecisionCommand['parameters'],
  ): DecisionCommand {
    return parseWithSchema(
      decisionCommandSchema,
      {
        commandId: `command:${globalThis.crypto.randomUUID()}`,
        policyId: this.policyId,
        action,
        targetLotIds,
        reason,
        basedOnForecastId: context.forecast.forecastId,
        issuedAt: this.now(),
        status: 'proposed',
        parameters,
      },
      'decision command',
    )
  }
}
