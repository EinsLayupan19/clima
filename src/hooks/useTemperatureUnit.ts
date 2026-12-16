import { useCallback, useEffect, useState } from 'react'
import { TEMPERATURE_UNIT_KEY, loadTemperatureUnit, saveTemperatureUnit } from '../lib/unitPreference.ts'
import type { TemperatureUnit } from '../types/weather.ts'

/** The user's temperature unit, remembered between visits. */
export function useTemperatureUnit() {
  const [unit, setUnitState] = useState<TemperatureUnit>(loadTemperatureUnit)

  useEffect(() => {
    const syncUnit = (event: StorageEvent) => {
      if (!event.storageArea || (event.key !== TEMPERATURE_UNIT_KEY && event.key !== null)) return
      try {
        if (event.storageArea === window.localStorage) setUnitState(loadTemperatureUnit())
      } catch {
        // Keep the current session's unit when browser settings block storage.
      }
    }
    window.addEventListener('storage', syncUnit)
    return () => window.removeEventListener('storage', syncUnit)
  }, [])

  const setUnit = useCallback((nextUnit: TemperatureUnit) => {
    setUnitState(nextUnit)
    saveTemperatureUnit(nextUnit)
  }, [])

  return [unit, setUnit] as const
}
