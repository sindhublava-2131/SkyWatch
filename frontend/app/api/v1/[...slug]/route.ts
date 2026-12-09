import { NextRequest, NextResponse } from 'next/server'
import fs from 'node:fs/promises'
import path from 'node:path'

export const dynamic = 'force-dynamic'

function resolveApiDir(): string {
  if (process.env.SKYWATCH_PUBLISHED_DIR) {
    return path.join(process.env.SKYWATCH_PUBLISHED_DIR, 'api', 'v1')
  }
  return path.resolve(process.cwd(), '..', 'output', 'published', 'api', 'v1')
}

async function readJsonFile(filePath: string): Promise<unknown | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8')
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug?: string[] }> }
) {
  const { slug = [] } = await context.params
  const routePath = slug.join('/')
  const sp = request.nextUrl.searchParams
  const apiDir = resolveApiDir()

  const datasetMap: Record<string, string> = {
    meta: 'meta.json',
    stations: 'stations.json',
    'aqi/cpcb-index': 'cpcb_index.json',
    'analytics/station-statistics': 'station_statistics.json',
    'analytics/trends/hourly': 'trends_hourly.json',
    'analytics/trends/daily': 'trends_daily.json',
    'analytics/weather-correlation': 'weather_correlation.json',
    alerts: 'alerts.json',
    'audit/quality-report': 'quality_report.json',
  }

  const fileName = datasetMap[routePath]
  if (!fileName) {
    return NextResponse.json({ error: `Endpoint not found: /api/v1/${routePath}` }, { status: 404 })
  }

  const data = await readJsonFile(path.join(apiDir, fileName))
  if (data === null) {
    return NextResponse.json({ error: `Published dataset unavailable: ${fileName}` }, { status: 404 })
  }

  if (!Array.isArray(data)) {
    return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } })
  }

  let rows = data as Array<Record<string, unknown>>

  if (routePath === 'stations') {
    const status = sp.get('status')
    const freshness = sp.get('freshness')
    if (status && status.toLowerCase() !== 'all') {
      rows = rows.filter((r) => String(r.status ?? '').toLowerCase() === status.toLowerCase())
    }
    if (freshness) {
      rows = rows.filter((r) => String(r.freshness_status ?? '').toLowerCase() === freshness.toLowerCase())
    }
  } else if (routePath === 'aqi/cpcb-index') {
    const stationId = sp.get('station_id')
    const cat = sp.get('aqi_category')
    const limit = Number(sp.get('limit'))
    if (stationId) rows = rows.filter((r) => String(r.station_id ?? '') === stationId)
    if (cat) rows = rows.filter((r) => String(r.aqi_category ?? '').toLowerCase() === cat.toLowerCase())
    if (Number.isFinite(limit) && limit > 0) rows = rows.slice(0, limit)
  } else if (routePath === 'analytics/station-statistics') {
    const parameter = sp.get('parameter')
    if (parameter) rows = rows.filter((r) => String(r.parameter ?? '').toLowerCase() === parameter.toLowerCase())
  } else if (routePath === 'analytics/trends/hourly' || routePath === 'analytics/trends/daily') {
    const stationId = sp.get('station_id')
    const parameter = sp.get('parameter')
    if (stationId) rows = rows.filter((r) => String(r.station_id ?? '') === stationId)
    if (parameter) rows = rows.filter((r) => String(r.parameter ?? '').toLowerCase() === parameter.toLowerCase())
  } else if (routePath === 'analytics/weather-correlation') {
    const stationId = sp.get('station_id')
    const pollutant = sp.get('pollutant')
    if (stationId) rows = rows.filter((r) => String(r.station_id ?? '') === stationId)
    if (pollutant) rows = rows.filter((r) => String(r.pollutant ?? '').toLowerCase() === pollutant.toLowerCase())
  } else if (routePath === 'alerts') {
    const severity = sp.get('severity')
    const stationId = sp.get('station_id')
    if (severity) rows = rows.filter((r) => String(r.severity ?? '').toUpperCase() === severity.toUpperCase())
    if (stationId) rows = rows.filter((r) => String(r.station_id ?? '') === stationId)
  } else if (routePath === 'audit/quality-report') {
    const runId = sp.get('run_id')
    const stage = sp.get('stage')
    if (runId) rows = rows.filter((r) => String(r.run_id ?? '') === runId)
    if (stage) rows = rows.filter((r) => String(r.stage ?? '').toLowerCase() === stage.toLowerCase())
  }

  return NextResponse.json(rows, { headers: { 'Cache-Control': 'no-store' } })
}
