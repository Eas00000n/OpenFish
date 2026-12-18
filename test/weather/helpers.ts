// Recorded answers of the weather, place and IP services, served by a fake request(): these tests never go online.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Fetcher } from '../../src/weather/index.ts'

export const fx = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url))
export const tmpHome = () => mkdtempSync(join(tmpdir(), 'of-weather-'))

export type Answer = { status?: number; body: Buffer | string | object } | 'timeout' | 'offline' | ((url: string) => Answer)

/** routes: the first key the URL contains answers. Anything else: no network. */
export function fakeNet(routes: Record<string, Answer> = {}) {
  const calls: string[] = []
  const request: Fetcher = async (url) => {
    calls.push(url)
    const key = Object.keys(routes).find((k) => url.includes(k))
    let a: Answer | undefined = key === undefined ? 'offline' : routes[key]
    while (typeof a === 'function') a = a(url)
    if (a === 'timeout') throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
    if (a === 'offline' || a === undefined) throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })
    const b = a.body
    return { status: a.status ?? 200, body: Buffer.isBuffer(b) ? b : Buffer.from(typeof b === 'string' ? b : JSON.stringify(b)) }
  }
  return { request, calls, routes }
}

/** An open-meteo answer with a given daily feels-like range (the rest from the recording). */
export function meteo(feelsMin: number, feelsMax: number, code = 3): object {
  const d = JSON.parse(fx('open-meteo.json').toString())
  d.daily.apparent_temperature_min = [feelsMin, feelsMin]
  d.daily.apparent_temperature_max = [feelsMax, feelsMax]
  d.daily.temperature_2m_min = [feelsMin + 2, feelsMin + 2]
  d.daily.temperature_2m_max = [feelsMax + 2, feelsMax + 2]
  d.current.temperature_2m = (feelsMin + feelsMax) / 2 + 2
  d.current.apparent_temperature = (feelsMin + feelsMax) / 2
  d.current.weather_code = code
  d.daily.weather_code = [code, code]
  return d
}

export const SHANGHAI = { name: '上海', admin: '上海市', country: '中国', lat: 31.22222, lon: 121.45806, tz: 'Asia/Shanghai', source: 'search' as const }
export const LONDON = { name: 'London', country: 'United Kingdom', lat: 51.50853, lon: -0.12574, tz: 'Europe/London', source: 'search' as const }
export const SYDNEY = { name: 'Sydney', country: 'Australia', lat: -33.87, lon: 151.21, tz: 'Australia/Sydney', source: 'search' as const }
