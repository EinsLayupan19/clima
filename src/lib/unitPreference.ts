import type { TemperatureUnit } from '../types/weather.ts'

export const TEMPERATURE_UNIT_KEY = 'clima.temperatureUnit'

/** Reads the unit from an available storage area. */
export function readTemperatureUnit(storage: Storage): TemperatureUnit {
  return storage.getItem(TEMPERATURE_UNIT_KEY) === 'fahrenheit' ? 'fahrenheit' : 'celsius'
}

/**
 * Reads the saved unit. Anything missing or unexpected means Celsius, and
 * storage errors (private browsing, blocked cookies) are treated the same way.
 */
export function loadTemperatureUnit(): TemperatureUnit {
  try {
    return readTemperatureUnit(localStorage)
  } catch {
    return 'celsius'
  }
}

/** Saves the unit. If storage is unavailable the choice just lasts for this visit. */
export function saveTemperatureUnit(unit: TemperatureUnit): boolean {
  try {
    localStorage.setItem(TEMPERATURE_UNIT_KEY, unit)
    return true
  } catch {
    return false
  }
}
