import { useCallback, useEffect, useRef, useState } from 'react'
import { TEMPERATURE_UNIT_KEY, loadTemperatureUnit, readTemperatureUnit, saveTemperatureUnit } from '../lib/unitPreference.ts'
import type { TemperatureUnit } from '../types/weather.ts'

/** The user's temperature unit, remembered between visits. */
export function useTemperatureUnit() {
  const [unit, setUnitState] = useState<TemperatureUnit>(loadTemperatureUnit)
  const followsStoredUnit = useRef(true)

  useEffect(() => {
    const syncUnit = (event: StorageEvent) => {
      if (!followsStoredUnit.current || !event.storageArea
        || (event.key !== TEMPERATURE_UNIT_KEY && event.key !== null)) return
      try {
        const storage = window.localStorage
        if (event.storageArea === storage) setUnitState(readTemperatureUnit(storage))
      } catch {
        // Keep the current session's unit when browser settings block storage.
      }
    }
    window.addEventListener('storage', syncUnit)
    return () => window.removeEventListener('storage', syncUnit)
  }, [])

  const setUnit = useCallback((nextUnit: TemperatureUnit) => {
    setUnitState(nextUnit)
    followsStoredUnit.current = saveTemperatureUnit(nextUnit)
  }, [])

  return [unit, setUnit] as const
}
