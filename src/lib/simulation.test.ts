import { describe, expect, it } from 'vitest'
import { chooseRecommendedSpot, createParkingSpots, getSpotStates } from './simulation'

describe('representative parking spot helpers', () => {
  it('does not recommend an occupied space when the lot is full', () => {
    const spots = createParkingSpots()
    const states = getSpotStates(spots, 0, 48, null)

    expect(states.every((state) => state === 'occupied')).toBe(true)
    expect(chooseRecommendedSpot(spots, states, 0)).toBeNull()
  })

  it('keeps reserved spaces distinct from occupied and recommended spaces', () => {
    const spots = createParkingSpots()
    const base = getSpotStates(spots, 2750, 48, null)
    const availableIds = spots
      .filter((spot) => base[spot.id] === 'available')
      .map((spot) => spot.id)
    const recommended = availableIds[0]
    const reserved = availableIds.slice(1, 4)
    const states = getSpotStates(spots, 2750, 48, recommended, reserved)

    expect(states[recommended]).toBe('recommended')
    expect(reserved.map((id) => states[id])).toEqual(['reserved', 'reserved', 'reserved'])
    expect(states.filter((state) => state === 'occupied').length).toBeGreaterThan(0)
  })
})
