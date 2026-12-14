import type { TemperatureUnit } from '../types/weather.ts'

export const TEMPERATURE_UNIT_KEY = 'clima.temperatureUnit'

/**
 * Reads the saved unit. Anything missing or unexpected means Celsius, and
 * storage errors (private browsing, blocked cookies) are treated the same way.
 */
export function loadTemperatureUnit(): TemperatureUnit {
  try {
    return localStorage.getItem(TEMPERATURE_UNIT_KEY) === 'fahrenheit' ? 'fahrenheit' : 'celsius'
  } catch {
    return 'celsius'
  }
}

/** Saves the unit. If storage is unavailable the choice just lasts for this visit. */
export function saveTemperatureUnit(unit: TemperatureUnit): void {
  try {
    localStorage.setItem(TEMPERATURE_UNIT_KEY, unit)
  } catch {
    // Nothing to do: the in-memory preference still works.
  }
}
