import type {
  ApiErrorKind,
  Coordinates,
  CurrentWeather,
  DailyForecast,
  Location,
  WeatherReport,
} from '../types/weather.ts'

const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search'
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast'
// Open-Meteo has no reverse geocoding. BigDataCloud's client-side endpoint is
// free, needs no key, and is meant for looking up the device's own position.
const REVERSE_GEOCODING_URL = 'https://api.bigdatacloud.net/data/reverse-geocode-client'
const REQUEST_TIMEOUT_MS = 10_000
const PLACE_NAME_TIMEOUT_MS = 3_000
const FORECAST_DAYS = 7

const DAILY_VARIABLES = ['weather_code', 'temperature_2m_max', 'temperature_2m_min']

const CURRENT_VARIABLES = [
  'temperature_2m',
  'apparent_temperature',
  'relative_humidity_2m',
  'wind_speed_10m',
  'precipitation_probability',
  'weather_code',
  'is_day',
]

export class ApiError extends Error {
  readonly kind: ApiErrorKind

  constructor(kind: ApiErrorKind, message: string) {
    super(message)
    this.name = 'ApiError'
    this.kind = kind
  }
}

interface FetchJsonOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

/**
 * Fetches a URL and parses its JSON body.
 * Failures become an ApiError, except a caller-initiated abort, which is
 * rethrown as-is so the caller can tell "cancelled" apart from "failed".
 */
export async function fetchJson(
  url: string,
  { signal, timeoutMs = REQUEST_TIMEOUT_MS }: FetchJsonOptions = {},
): Promise<unknown> {
  if (signal?.aborted) throw signal.reason
  const fallback = typeof AbortSignal.timeout === 'function' ? null : new AbortController()
  const timeout = fallback?.signal ?? AbortSignal.timeout(timeoutMs)
  const timer = fallback === null ? undefined : setTimeout(() => fallback.abort(), timeoutMs)
  const linked = signal ? anySignal([signal, timeout]) : undefined
  try {
    return await readJsonResponse(url, linked?.signal ?? timeout, timeout, signal)
  } finally {
    clearTimeout(timer)
    linked?.dispose()
  }
}

async function readJsonResponse(
  url: string, combined: AbortSignal, timeout: AbortSignal, signal?: AbortSignal,
): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(url, { signal: combined })
  } catch {
    if (signal?.aborted) throw signal.reason
    if (timeout.aborted) throw new ApiError('timeout', 'The request timed out.')
    throw new ApiError('network', 'The request could not be sent.')
  }

  if (signal?.aborted) throw signal.reason
  if (timeout.aborted) throw new ApiError('timeout', 'The request timed out.')

  if (response.status === 429) {
    throw new ApiError('rate-limit', 'The weather provider is receiving too many requests.')
  }
  if (!response.ok) {
    throw new ApiError('server', `The server responded with status ${response.status}.`)
  }

  try {
    const data = await response.json()
    if (signal?.aborted) throw signal.reason
    if (timeout.aborted) throw timeout.reason
    return data
  } catch {
    if (signal?.aborted) throw signal.reason
    if (timeout.aborted) throw new ApiError('timeout', 'The request timed out.')
    throw new ApiError('invalid-response', 'The response was not valid JSON.')
  }
}

/**
 * A signal that aborts when any of the given signals does. Uses AbortSignal.any()
 * where it exists, and links the signals by hand in browsers that lack it
 * (Safari before 17.4).
 */
function anySignal(signals: AbortSignal[]): { signal: AbortSignal; dispose: () => void } {
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any(signals), dispose: () => {} }
  }

  const controller = new AbortController()
  const listeners = new Map<AbortSignal, () => void>()
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      break
    }
    const listener = () => controller.abort(signal.reason)
    listeners.set(signal, listener)
    signal.addEventListener('abort', listener, { once: true })
  }
  return {
    signal: controller.signal,
    dispose: () => {
      for (const [signal, listener] of listeners) signal.removeEventListener('abort', listener)
    },
  }
}

/** Finds the best-matching place for a city name, or null if nothing matches. */
export async function searchLocation(
  query: string,
  signal?: AbortSignal,
): Promise<Location | null> {
  const params = new URLSearchParams({
    name: query,
    count: '1',
    language: 'en',
    format: 'json',
  })
  const data = await fetchJson(`${GEOCODING_URL}?${params}`, { signal })
  return parseGeocodingResponse(data)
}

function parseGeocodingResponse(data: unknown): Location | null {
  if (!isRecord(data)) throw invalidResponse()
  if (data.error === true) throw new ApiError('server', 'The location service could not complete the search.')

  // Open-Meteo omits `results` entirely when nothing matches.
  if (data.results === undefined) return null
  if (!Array.isArray(data.results)) throw invalidResponse()
  if (data.results.length === 0) return null

  const result: unknown = data.results[0]
  if (!isRecord(result)) throw invalidResponse()
  const name = nonEmptyString(result.name)
  const { latitude, longitude } = result
  if (!name || !isFiniteNumber(latitude) || !isFiniteNumber(longitude)
      || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
    throw invalidResponse()
  }

  const location: Location = { name, latitude, longitude }
  const region = nonEmptyString(result.admin1)
  const country = nonEmptyString(result.country)
  if (region) location.region = region
  if (country) location.country = country
  return location
}

/** Names the place at some coordinates, or returns null if it has no name (open sea). */
export async function reverseGeocode(
  coordinates: Coordinates,
  signal?: AbortSignal,
): Promise<Location | null> {
  const params = new URLSearchParams({
    latitude: String(coordinates.latitude),
    longitude: String(coordinates.longitude),
    localityLanguage: 'en',
  })
  const data = await fetchJson(`${REVERSE_GEOCODING_URL}?${params}`, { signal, timeoutMs: PLACE_NAME_TIMEOUT_MS })
  if (!isRecord(data)) throw invalidResponse()

  const name = nonEmptyString(data.city) ?? nonEmptyString(data.locality)
  if (!name) return null

  const location: Location = { name, ...coordinates }
  const region = nonEmptyString(data.principalSubdivision)
  const country = nonEmptyString(data.countryName)
  if (region) location.region = region
  if (country) location.country = country
  return location
}

/** Fetches current conditions and the 7-day forecast for a location in one request. */
export async function getWeather(
  location: Coordinates,
  signal?: AbortSignal,
): Promise<WeatherReport> {
  const params = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    current: CURRENT_VARIABLES.join(','),
    daily: DAILY_VARIABLES.join(','),
    forecast_days: String(FORECAST_DAYS),
    // Daily dates follow the location's calendar, not the browser's.
    timezone: 'auto',
    temperature_unit: 'celsius',
    wind_speed_unit: 'kmh',
  })
  const data = await fetchJson(`${FORECAST_URL}?${params}`, { signal })
  if (isRecord(data) && data.error === true) throw new ApiError('server', 'The weather service could not return a forecast.')

  return {
    current: parseCurrentWeather(data),
    forecast: parseDailyForecast(data),
  }
}

function parseCurrentWeather(data: unknown): CurrentWeather {
  if (!isRecord(data) || !isRecord(data.current)) {
    throw new ApiError('invalid-response', 'The weather data was missing current conditions.')
  }

  const current = data.current
  if (!isFiniteNumber(current.temperature_2m) || !isFiniteNumber(current.weather_code)) {
    throw new ApiError('invalid-response', 'The weather data was missing required values.')
  }

  return {
    temperature: current.temperature_2m,
    feelsLike: optionalNumber(current.apparent_temperature),
    humidity: optionalNumber(current.relative_humidity_2m, 0, 100),
    windSpeed: optionalNumber(current.wind_speed_10m, 0),
    precipitationChance: optionalNumber(current.precipitation_probability, 0, 100),
    weatherCode: current.weather_code,
    // Assume daytime if the flag is missing; it only changes the icon.
    isDay: current.is_day !== 0,
  }
}

/**
 * Reads the daily forecast leniently: a broken day is skipped and a missing
 * forecast becomes an empty list, so current conditions can still be shown.
 */
function parseDailyForecast(data: unknown): DailyForecast[] {
  if (!isRecord(data) || !isRecord(data.daily)) return []

  const { time, weather_code, temperature_2m_max, temperature_2m_min } = data.daily
  if (
    !Array.isArray(time) ||
    !Array.isArray(weather_code) ||
    !Array.isArray(temperature_2m_max) ||
    !Array.isArray(temperature_2m_min)
  ) {
    return []
  }

  // With timezone=auto, Open-Meteo's first daily date is today at the location.
  const today: unknown = time[0]
  const forecast: DailyForecast[] = []
  const seenDates = new Set<string>()

  time.forEach((date: unknown, index) => {
    const weatherCode: unknown = weather_code[index]
    const high: unknown = temperature_2m_max[index]
    const low: unknown = temperature_2m_min[index]

    if (
      isIsoDate(date) &&
      !seenDates.has(date) &&
      isFiniteNumber(weatherCode) &&
      isFiniteNumber(high) &&
      isFiniteNumber(low) &&
      high >= low
    ) {
      seenDates.add(date)
      forecast.push({ date, isToday: date === today, weatherCode, high, low })
    }
  })

  return forecast.sort((first, second) => first.date.localeCompare(second.date)).slice(0, FORECAST_DAYS)
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function optionalNumber(value: unknown, min = -Infinity, max = Infinity): number | null {
  return isFiniteNumber(value) && value >= min && value <= max ? value : null
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function invalidResponse() {
  return new ApiError('invalid-response', 'The location data was not in the expected format.')
}
