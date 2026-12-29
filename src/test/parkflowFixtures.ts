import type {
  ForecastResult,
  ParkingNetworkState,
} from '../domain/parkflow'

export const testNetworkState: ParkingNetworkState = {
  stateId: 'state:test',
  asOf: '2017-06-26T12:00:00',
  lots: [
    {
      lotId: 'P-01',
      timestamp: '2017-06-26T12:00:00',
      capacity: 5500,
      occupied: 4400,
      available: 1100,
      occupancyRatio: 0.8,
      provenance: {
        source: 'test historical observation',
        sourceKind: 'historical_observed',
        qualityFlags: ['test'],
      },
    },
    {
      lotId: 'P-02',
      timestamp: '2017-06-26T12:00:00',
      capacity: 4200,
      occupied: 2100,
      available: 2100,
      occupancyRatio: 0.5,
      provenance: {
        source: 'test simulation',
        sourceKind: 'simulated',
        qualityFlags: ['test'],
      },
    },
    {
      lotId: 'P-03',
      timestamp: '2017-06-26T12:00:00',
      capacity: 3600,
      occupied: 1800,
      available: 1800,
      occupancyRatio: 0.5,
      provenance: {
        source: 'test simulation',
        sourceKind: 'simulated',
        qualityFlags: ['test'],
      },
    },
  ],
}

export const testForecast: ForecastResult = {
  forecastId: 'forecast:test',
  lotId: 'P-01',
  originObservationId: 'observation:P-01:2017-06-26T12:00:00',
  originTime: '2017-06-26T12:00:00',
  targetTime: '2017-06-26T13:00:00',
  horizonMinutes: 60,
  model: 'sae',
  occupancyRatio: 0.95,
  availableSpaces: 275,
  intervals: {
    level80: { lower: 0.93, upper: 0.97 },
    level90: { lower: 0.91, upper: 0.99 },
    level95: { lower: 0.9, upper: 0.995 },
  },
  riskLevel: 'alert',
  alert: true,
  threshold: 0.86,
  provenance: {
    source: 'test forecast',
    sourceKind: 'historical_observed',
    qualityFlags: ['test'],
  },
}
