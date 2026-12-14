import { useCallback, useEffect, useState } from 'react'
import { TEMPERATURE_UNIT_KEY, loadTemperatureUnit, saveTemperatureUnit } from '../lib/unitPreference.ts'
import type { TemperatureUnit } from '../types/weather.ts'

/** The user's temperature unit, remembered between visits. */
export function useTemperatureUnit() {
  const [unit, setUnitState] = useState<TemperatureUnit>(loadTemperatureUnit)

  useEffect(() => {
    const syncUnit = (event: StorageEvent) => {
      if (event.storageArea === window.localStorage && (event.key === TEMPERATURE_UNIT_KEY || event.key === null)) {
        setUnitState(loadTemperatureUnit())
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
