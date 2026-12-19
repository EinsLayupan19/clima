import { useCallback, useEffect, useRef, useState } from 'react'
import { getCurrentCoordinates, LocationError } from '../lib/geolocation.ts'
import { ApiError, getWeather, reverseGeocode, searchLocation } from '../lib/weatherApi.ts'
import type { WeatherRequest, WeatherState } from '../types/weather.ts'

/**
 * Owns the request lifecycle: idle → loading → success / not-found / error.
 * Starting a new request cancels the previous one, so a slow earlier
 * response can never overwrite a newer result.
 */
export function useWeather() {
  const [state, setState] = useState<WeatherState>({ status: 'idle' })
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => () => controllerRef.current?.abort(), [])

  const load = useCallback((request: WeatherRequest) => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setState({ status: 'loading', request })

    const show = (nextState: WeatherState) => {
      if (!controller.signal.aborted) setState(nextState)
    }
    void loadWeather(request, controller.signal, show).then(show)
  }, [])

  const search = useCallback((query: string) => load({ kind: 'search', query }), [load])
  const searchMyLocation = useCallback(() => load({ kind: 'location' }), [load])

  return { state, search, searchMyLocation }
}

/** Resolves a request to the next state. Never throws. */
async function loadWeather(
  request: WeatherRequest, signal: AbortSignal, show: (state: WeatherState) => void,
): Promise<WeatherState> {
  try {
    if (request.kind === 'search') {
      const location = await searchLocation(request.query, signal)
      if (!location) return { status: 'not-found', query: request.query }

      const weather = await getWeather(location, signal)
      return { status: 'success', location, weather }
    }

    const coordinates = await getCurrentCoordinates()
    if (signal.aborted) throw signal.reason
    const placeController = new AbortController()
    const abortPlace = () => placeController.abort(signal.reason)
    signal.addEventListener('abort', abortPlace, { once: true })
    let receivedPlace = false

    try {
      const placeLookup = reverseGeocode(coordinates, placeController.signal).catch(() => null).then(place => {
        receivedPlace = true
        return place
      })
      const weather = await getWeather(coordinates, signal)
      const fallback = { status: 'success' as const, location: { name: 'Current location', ...coordinates }, weather }
      if (!receivedPlace) show(fallback)
      const place = await placeLookup
      return place ? { ...fallback, location: place } : fallback
    } finally {
      signal.removeEventListener('abort', abortPlace)
      if (!receivedPlace) placeController.abort()
    }
  } catch (error) {
    const kind =
      error instanceof ApiError || error instanceof LocationError ? error.kind : 'invalid-response'
    return { status: 'error', request, kind }
  }
}
