import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, fetchJson, getWeather, reverseGeocode, searchLocation } from './weatherApi.ts'

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response
}

const manilaResult = {
  id: 1701668,
  name: 'Manila',
  latitude: 14.6042,
  longitude: 120.9822,
  feature_code: 'PPLC',
  country_code: 'PH',
  timezone: 'Asia/Manila',
  country: 'Philippines',
  admin1: 'National Capital Region',
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('searchLocation', () => {
  it('reports an error payload from the city service even when HTTP succeeds', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: true })))
    await expect(searchLocation('Manila')).rejects.toMatchObject({ kind: 'server' })
  })

  it.each([{ name: '   ' }, { latitude: 90.01 }, { longitude: -180.01 }])(
    'rejects an unusable geocoding result: %j',
    async (invalid) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({
        results: [{ ...manilaResult, ...invalid }],
      })))
      await expect(searchLocation('Manila')).rejects.toMatchObject({ kind: 'invalid-response' })
    },
  )

  it('rejects an array in place of a weather or geocoding response object', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse([])))
    await expect(searchLocation('Manila')).rejects.toMatchObject({ kind: 'invalid-response' })
    await expect(reverseGeocode({ latitude: 14, longitude: 121 }))
      .rejects.toMatchObject({ kind: 'invalid-response' })
  })

  it('returns the best match as an app-friendly location', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ results: [manilaResult] })))

    const location = await searchLocation('Manila')

    expect(location).toEqual({
      name: 'Manila',
      region: 'National Capital Region',
      country: 'Philippines',
      latitude: 14.6042,
      longitude: 120.9822,
    })
  })

  it('requests a single English result with the city name URL-encoded', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ results: [manilaResult] }))
    vi.stubGlobal('fetch', fetchMock)

    await searchLocation('São Paulo')

    const url = new URL(fetchMock.mock.calls[0][0])
    expect(url.origin + url.pathname).toBe('https://geocoding-api.open-meteo.com/v1/search')
    expect(url.searchParams.get('name')).toBe('São Paulo')
    expect(url.searchParams.get('count')).toBe('1')
    expect(url.searchParams.get('language')).toBe('en')
  })

  it('leaves out region and country when the API does not provide them', async () => {
    const { admin1: _admin1, country: _country, ...bare } = manilaResult
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ results: [bare] })))

    const location = await searchLocation('Manila')

    expect(location).toEqual({
      name: 'Manila',
      latitude: 14.6042,
      longitude: 120.9822,
    })
  })

  it('returns null when no city matches', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ generationtime_ms: 0.15 })))

    expect(await searchLocation('zzqxqx')).toBeNull()
  })

  it('returns null when the results list is empty', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ results: [] })))

    expect(await searchLocation('zzqxqx')).toBeNull()
  })

  it('throws an invalid-response error when a result has no coordinates', async () => {
    const { latitude: _latitude, ...broken } = manilaResult
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ results: [broken] })))

    await expect(searchLocation('Manila')).rejects.toMatchObject({ kind: 'invalid-response' })
  })

  it('throws an invalid-response error when results is not a list', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ results: 'nope' })))

    await expect(searchLocation('Manila')).rejects.toMatchObject({ kind: 'invalid-response' })
  })
})

const manilaForecast = {
  latitude: 14.586995,
  longitude: 121.002785,
  current_units: { temperature_2m: '°C', wind_speed_10m: 'km/h' },
  current: {
    time: '2026-10-20T11:45',
    interval: 900,
    temperature_2m: 34.4,
    relative_humidity_2m: 49,
    apparent_temperature: 40.8,
    is_day: 1,
    precipitation_probability: 29,
    weather_code: 1,
    wind_speed_10m: 3.1,
  },
  daily: {
    time: [
      '2026-10-20',
      '2026-10-21',
      '2026-10-22',
      '2026-10-23',
      '2026-10-24',
      '2026-10-25',
      '2026-10-26',
    ],
    weather_code: [51, 53, 51, 51, 51, 3, 53],
    temperature_2m_max: [34.5, 32.9, 33.5, 32.6, 32.3, 33.1, 33.0],
    temperature_2m_min: [27.3, 27.2, 27.5, 28.2, 26.9, 25.9, 25.6],
  },
}

describe('getWeather: daily forecast', () => {
  it('sorts valid dates and excludes extras beyond the seven-day outlook', async () => {
    const dates = ['2028-03-01', '2028-03-04', '2028-03-03', '2028-03-05', '2028-03-02',
      '2028-03-09', '2028-03-07', '2028-03-06', '2028-03-08']
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({
      ...manilaForecast,
      daily: {
        time: dates,
        weather_code: dates.map(() => 0),
        temperature_2m_max: dates.map(() => 20),
        temperature_2m_min: dates.map(() => 10),
      },
    })))
    const { forecast } = await getWeather({ latitude: 14, longitude: 121 })
    expect(forecast.map(day => day.date)).toEqual([...dates].sort().slice(0, 7))
  })

  it('skips duplicate dates and days whose lows are higher than their highs', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({
      ...manilaForecast,
      daily: {
        time: ['2028-03-01', '2028-03-01', '2028-03-02'],
        weather_code: [0, 1, 0],
        temperature_2m_max: [30, 31, 15],
        temperature_2m_min: [20, 21, 20],
      },
    })))
    const weather = await getWeather({ latitude: 14, longitude: 121 })
    expect(weather.forecast).toEqual([
      { date: '2028-03-01', isToday: true, weatherCode: 0, high: 30, low: 20 },
    ])
  })

  it('keeps valid leap days and drops impossible forecast dates', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({
      ...manilaForecast,
      daily: {
        time: ['2028-02-29', '2028-02-30', '2028-13-01'],
        weather_code: [0, 0, 0],
        temperature_2m_max: [30, 30, 30],
        temperature_2m_min: [20, 20, 20],
      },
    })))
    const weather = await getWeather({ latitude: 14, longitude: 121 })
    expect(weather.forecast.map(({ date }) => date)).toEqual(['2028-02-29'])
  })

  const manila = { latitude: 14.6042, longitude: 120.9822 }

  it('returns each forecast day with its date, condition code, high and low', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(manilaForecast)))

    const { forecast } = await getWeather(manila)

    expect(forecast).toHaveLength(7)
    expect(forecast[0]).toEqual({
      date: '2026-10-20',
      isToday: true,
      weatherCode: 51,
      high: 34.5,
      low: 27.3,
    })
    expect(forecast[6]).toEqual({
      date: '2026-10-26',
      isToday: false,
      weatherCode: 53,
      high: 33.0,
      low: 25.6,
    })
  })

  it('asks for 7 days of daily data in the location’s own time zone', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(manilaForecast))
    vi.stubGlobal('fetch', fetchMock)

    await getWeather(manila)

    const url = new URL(fetchMock.mock.calls[0][0])
    expect(url.searchParams.get('daily')?.split(',')).toEqual(
      expect.arrayContaining(['weather_code', 'temperature_2m_max', 'temperature_2m_min']),
    )
    expect(url.searchParams.get('forecast_days')).toBe('7')
    expect(url.searchParams.get('timezone')).toBe('auto')
  })

  it('skips days with missing or invalid values and keeps the rest', async () => {
    const daily = {
      ...manilaForecast.daily,
      time: ['2026-10-20', 'not-a-date', ...manilaForecast.daily.time.slice(2)],
      temperature_2m_max: [34.5, 32.9, null, ...manilaForecast.daily.temperature_2m_max.slice(3)],
      weather_code: [51, 53, 51, 'rain', ...manilaForecast.daily.weather_code.slice(4)],
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ ...manilaForecast, daily })))

    const { forecast } = await getWeather(manila)

    expect(forecast.map((day) => day.date)).toEqual([
      '2026-10-20',
      '2026-10-24',
      '2026-10-25',
      '2026-10-26',
    ])
  })

  it('only marks the location’s first forecast date as today', async () => {
    const daily = {
      ...manilaForecast.daily,
      temperature_2m_min: [null, ...manilaForecast.daily.temperature_2m_min.slice(1)],
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ ...manilaForecast, daily })))

    const { forecast } = await getWeather(manila)

    expect(forecast[0].date).toBe('2026-10-21')
    expect(forecast.some((day) => day.isToday)).toBe(false)
  })

  it('returns an empty forecast but keeps current conditions when daily data is missing', async () => {
    const { daily: _daily, ...withoutDaily } = manilaForecast
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(withoutDaily)))

    const weather = await getWeather(manila)

    expect(weather.forecast).toEqual([])
    expect(weather.current.temperature).toBe(34.4)
  })

  it('returns an empty forecast when the daily data is not in list form', async () => {
    const daily = { ...manilaForecast.daily, time: '2026-10-20' }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ ...manilaForecast, daily })))

    const { forecast } = await getWeather(manila)

    expect(forecast).toEqual([])
  })
})

describe('getWeather: current conditions', () => {
  it('reports a provider failure even when the HTTP status is successful', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: true, reason: 'Service busy' })))
    await expect(getWeather({ latitude: 14, longitude: 121 })).rejects.toMatchObject({ kind: 'server' })
  })

  const manila = { latitude: 14.6042, longitude: 120.9822 }

  it('returns current conditions as app-friendly data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(manilaForecast)))

    const weather = await getWeather(manila)

    expect(weather.current).toEqual({
      temperature: 34.4,
      feelsLike: 40.8,
      humidity: 49,
      windSpeed: 3.1,
      precipitationChance: 29,
      weatherCode: 1,
      isDay: true,
    })
  })

  it('requests the location’s current conditions in Celsius and km/h', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(manilaForecast))
    vi.stubGlobal('fetch', fetchMock)

    await getWeather(manila)

    const url = new URL(fetchMock.mock.calls[0][0])
    expect(url.origin + url.pathname).toBe('https://api.open-meteo.com/v1/forecast')
    expect(url.searchParams.get('latitude')).toBe('14.6042')
    expect(url.searchParams.get('longitude')).toBe('120.9822')
    expect(url.searchParams.get('temperature_unit')).toBe('celsius')
    expect(url.searchParams.get('wind_speed_unit')).toBe('kmh')
    expect(url.searchParams.get('current')?.split(',')).toEqual(
      expect.arrayContaining(['temperature_2m', 'weather_code', 'precipitation_probability']),
    )
  })

  it('reports night time when is_day is 0', async () => {
    const night = { ...manilaForecast, current: { ...manilaForecast.current, is_day: 0 } }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(night)))

    const weather = await getWeather(manila)

    expect(weather.current.isDay).toBe(false)
  })

  it('omits impossible optional readings without hiding temperature', async () => {
    const current = {
      ...manilaForecast.current, relative_humidity_2m: -1, precipitation_probability: 110, wind_speed_10m: -5,
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ ...manilaForecast, current })))
    const weather = await getWeather(manila)
    expect(weather.current).toMatchObject({
      temperature: 34.4, humidity: null, windSpeed: null, precipitationChance: null,
    })
  })

  it('uses null for optional values the API leaves out or sends as null', async () => {
    const {
      relative_humidity_2m: _humidity,
      apparent_temperature: _feelsLike,
      ...current
    } = manilaForecast.current
    const sparse = {
      ...manilaForecast,
      current: { ...current, precipitation_probability: null, wind_speed_10m: null },
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(sparse)))

    const weather = await getWeather(manila)

    expect(weather.current).toMatchObject({
      feelsLike: null,
      humidity: null,
      windSpeed: null,
      precipitationChance: null,
    })
  })

  it('throws an invalid-response error when the temperature is missing', async () => {
    const { temperature_2m: _temperature, ...current } = manilaForecast.current
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ ...manilaForecast, current })))

    await expect(getWeather(manila)).rejects.toMatchObject({ kind: 'invalid-response' })
  })

  it('throws an invalid-response error when the weather code is missing', async () => {
    const { weather_code: _code, ...current } = manilaForecast.current
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ ...manilaForecast, current })))

    await expect(getWeather(manila)).rejects.toMatchObject({ kind: 'invalid-response' })
  })

  it('throws an invalid-response error when there is no current block', async () => {
    const { current: _current, ...rest } = manilaForecast
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(rest)))

    await expect(getWeather(manila)).rejects.toMatchObject({ kind: 'invalid-response' })
  })

  it('throws a server error when the API rejects the request', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ error: true, reason: 'Latitude out of range' }, 400)),
    )

    await expect(getWeather(manila)).rejects.toMatchObject({ kind: 'server' })
  })
})

describe('reverseGeocode', () => {
  it('gives the optional place name less time than the forecast', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(null)))
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    try {
      const point = { latitude: 14, longitude: 121 }
      await reverseGeocode(point).catch(() => null)
      await getWeather(point).catch(() => null)
      expect(timeout.mock.calls.map(([duration]) => duration)).toEqual([3_000, 10_000])
    } finally {
      timeout.mockRestore()
    }
  })

  const coordinates = { latitude: 14.55, longitude: 121.02 }
  const makati = {
    latitude: 14.55,
    longitude: 121.02,
    city: 'Manila',
    locality: 'Makati City',
    principalSubdivision: 'National Capital Region',
    countryName: 'Philippines',
  }

  it('names the coordinates after the city, region and country', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(makati)))

    const location = await reverseGeocode(coordinates)

    expect(location).toEqual({
      name: 'Manila',
      region: 'National Capital Region',
      country: 'Philippines',
      latitude: 14.55,
      longitude: 121.02,
    })
  })

  it('asks BigDataCloud for an English place name at those coordinates', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(makati))
    vi.stubGlobal('fetch', fetchMock)

    await reverseGeocode(coordinates)

    const url = new URL(fetchMock.mock.calls[0][0])
    expect(url.origin + url.pathname).toBe(
      'https://api.bigdatacloud.net/data/reverse-geocode-client',
    )
    expect(url.searchParams.get('latitude')).toBe('14.55')
    expect(url.searchParams.get('longitude')).toBe('121.02')
    expect(url.searchParams.get('localityLanguage')).toBe('en')
  })

  it('uses the locality when there is no city', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ ...makati, city: '', locality: 'Makati City' })),
    )

    const location = await reverseGeocode(coordinates)

    expect(location?.name).toBe('Makati City')
  })

  it('leaves out an empty region and country', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(jsonResponse({ ...makati, principalSubdivision: '', countryName: '' })),
    )

    const location = await reverseGeocode(coordinates)

    expect(location).toEqual({ name: 'Manila', latitude: 14.55, longitude: 121.02 })
  })

  it('returns null when the place has no name, such as open ocean', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ ...makati, city: '', locality: '' })),
    )

    expect(await reverseGeocode(coordinates)).toBeNull()
  })

  it('throws a server error when the service fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({}, 500)))

    await expect(reverseGeocode(coordinates)).rejects.toMatchObject({ kind: 'server' })
  })
})

describe('fetchJson', () => {

  it.each(['fetch', 'body'])('keeps the caller abort reason after a late %s rejection', async (stage) => {
    const controller = new AbortController()
    const reason = new DOMException('User canceled', 'AbortError')
    const fail = async () => {
      controller.abort(reason)
      throw new Error('Transport stopped')
    }
    const fetch = stage === 'fetch' ? fail : async () => ({ ok: true, json: fail })
    vi.stubGlobal('fetch', vi.fn(fetch))
    await expect(fetchJson('https://example.test', { signal: controller.signal })).rejects.toBe(reason)
  })

  it('lets cancellation take precedence over a late HTTP error', async () => {
    const controller = new AbortController()
    const reason = new DOMException('User canceled', 'AbortError')
    const json = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async () => {
      controller.abort(reason)
      return { ok: false, status: 429, json }
    }))
    await expect(fetchJson('https://example.test', { signal: controller.signal })).rejects.toBe(reason)
    expect(json).not.toHaveBeenCalled()
  })

  it('honors an abort even when the response body resolves successfully', async () => {
    const controller = new AbortController()
    const reason = new DOMException('User canceled', 'AbortError')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => {
        controller.abort(reason)
        return { current: true }
      },
    }))
    await expect(fetchJson('https://example.test', { signal: controller.signal }))
      .rejects.toBe(reason)
  })

  it('removes fallback abort listeners after a completed request', async () => {
    const native = Object.getOwnPropertyDescriptor(AbortSignal, 'any')!
    Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true })
    const { signal } = new AbortController()
    const add = vi.spyOn(signal, 'addEventListener')
    const remove = vi.spyOn(signal, 'removeEventListener')
    try {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ ok: true })))
      await fetchJson('https://example.test', { signal })
      expect(add).toHaveBeenCalledOnce()
      expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0][1])
    } finally {
      remove.mockRestore()
      add.mockRestore()
      Object.defineProperty(AbortSignal, 'any', native)
    }
  })

  it('does not call fetch when the caller has already canceled the request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    controller.abort()
    await expect(fetchJson('https://example.test', { signal: controller.signal })).rejects.toBe(controller.signal.reason)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('times out and clears completed requests when AbortSignal.timeout is unavailable', async () => {
    const native = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout')!
    Object.defineProperty(AbortSignal, 'timeout', { value: undefined, configurable: true })
    try {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ ok: true })))
      await expect(fetchJson('https://example.test')).resolves.toEqual({ ok: true })
      vi.stubGlobal('fetch', neverRespondingFetch())
      await expect(fetchJson('https://example.test', { timeoutMs: 10 }))
        .rejects.toMatchObject({ kind: 'timeout' })
    } finally {
      Object.defineProperty(AbortSignal, 'timeout', native)
    }
  })

  it('distinguishes a canceled or timed-out response body from invalid JSON', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => Promise.resolve({
      ok: true,
      json: () => new Promise((_resolve, reject) => {
        const signal = init.signal!
        if (signal.aborted) reject(signal.reason)
        else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
    })))
    const browser = new AbortController()
    const cancellation = new DOMException('Canceled', 'AbortError')
    const request = fetchJson('https://example.test', { signal: browser.signal })
    const canceled = expect(request).rejects.toBe(cancellation)
    browser.abort(cancellation)
    await canceled
    await expect(fetchJson('https://example.test', { timeoutMs: 15 })).rejects.toMatchObject({
      kind: 'timeout',
    })
  })

  it('returns the parsed JSON body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ hello: 'world' })))

    expect(await fetchJson('https://example.test')).toEqual({ hello: 'world' })
  })

  it('throws a network error when the request cannot be sent', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

    const error = await fetchJson('https://example.test').catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ kind: 'network' })
  })

  it('throws a server error for a non-OK HTTP status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ error: true, reason: 'Bad count' }, 400)),
    )

    await expect(fetchJson('https://example.test')).rejects.toMatchObject({ kind: 'server' })
  })

  it('throws an invalid-response error when the body is not JSON', async () => {
    const notJson = {
      ok: true,
      status: 200,
      json: () => Promise.reject(new SyntaxError('Unexpected token <')),
    } as Response
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(notJson))

    await expect(fetchJson('https://example.test')).rejects.toMatchObject({
      kind: 'invalid-response',
    })
  })

  it('throws a timeout error when the server takes too long', async () => {
    vi.stubGlobal('fetch', neverRespondingFetch())

    await expect(fetchJson('https://example.test', { timeoutMs: 10 })).rejects.toMatchObject({
      kind: 'timeout',
    })
  })

  it('passes a caller abort through untouched so callers can ignore it', async () => {
    vi.stubGlobal('fetch', neverRespondingFetch())
    const controller = new AbortController()

    const request = fetchJson('https://example.test', { signal: controller.signal })
    controller.abort()
    const error = await request.catch((e: unknown) => e)

    expect(error).not.toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ name: 'AbortError' })
  })

  describe('in browsers without AbortSignal.any (Safari before 17.4)', () => {
    const originalAny = AbortSignal.any

    function removeAbortSignalAny() {
      Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true })
    }

    afterEach(() => {
      Object.defineProperty(AbortSignal, 'any', { value: originalAny, configurable: true })
    })

    it('still returns the response', async () => {
      removeAbortSignalAny()
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ ok: 1 })))

      expect(await fetchJson('https://example.test', { signal: new AbortController().signal })).toEqual(
        { ok: 1 },
      )
    })

    it('still lets the caller cancel', async () => {
      removeAbortSignalAny()
      vi.stubGlobal('fetch', neverRespondingFetch())
      const controller = new AbortController()

      const request = fetchJson('https://example.test', { signal: controller.signal })
      controller.abort()
      const error = await request.catch((e: unknown) => e)

      expect(error).toMatchObject({ name: 'AbortError' })
    })

    it('still times out', async () => {
      removeAbortSignalAny()
      vi.stubGlobal('fetch', neverRespondingFetch())

      await expect(
        fetchJson('https://example.test', { signal: new AbortController().signal, timeoutMs: 10 }),
      ).rejects.toMatchObject({ kind: 'timeout' })
    })
  })
})

/** A fetch that only settles when its signal aborts, like a hung request. */
function neverRespondingFetch() {
  return vi.fn(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      }),
  )
}
