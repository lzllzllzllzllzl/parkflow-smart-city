import { HttpParkingDataRepository } from './httpDataService'
import { StaticHistoricalRepository } from './dataService'

export function createParkingDataRepository() {
  const baseUrl = import.meta.env.BASE_URL
  const apiBaseUrl = import.meta.env.VITE_API_BASE_URL
  return apiBaseUrl
    ? new HttpParkingDataRepository(apiBaseUrl, baseUrl)
    : new StaticHistoricalRepository(baseUrl)
}
