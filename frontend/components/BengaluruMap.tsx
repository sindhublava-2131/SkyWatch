'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { AirIndex, Station } from '@/lib/schemas'

interface BoundaryGeoJSON {
  type: 'FeatureCollection'
  features: Array<{
    type: 'Feature'
    geometry: unknown
    properties?: Record<string, unknown> | null
  }>
}

const BENGALURU_CENTER: [number, number] = [77.5946, 12.9716]

const categoryColor: Record<string, string> = {
  Good: '#3E9B47',
  Satisfactory: '#8FBF3F',
  Moderate: '#F2D43D',
  Poor: '#F28C2B',
  'Very Poor': '#DC3A2F',
  Severe: '#8E1F1A',
  'Not computed': '#9A978D',
}

function shortAreaName(fullName: string): string {
  return fullName.split(',')[0].replace(/\s*-\s*(CPCB|KSPCB)$/i, '').trim()
}

function buildMapStyle(isDark: boolean): maplibregl.StyleSpecification {
  const tileUrls = isDark
    ? [
        'https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
        'https://b.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
        'https://c.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
      ]
    : [
        'https://a.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png',
        'https://b.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png',
        'https://c.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png',
      ]

  return {
    version: 8,
    sources: {
      'bengaluru-osm': {
        type: 'raster',
        tiles: tileUrls,
        tileSize: 256,
        attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
      },
    },
    layers: [
      {
        id: 'bengaluru-base',
        type: 'raster',
        source: 'bengaluru-osm',
        minzoom: 0,
        maxzoom: 19,
      },
    ],
  }
}

function addBoundaryLayer(map: maplibregl.Map, geojson: BoundaryGeoJSON, isDark: boolean) {
  if (!map.isStyleLoaded()) return
  const accent = isDark ? '#5CC4BE' : '#0F5C5A'

  if (!map.getSource('bengaluru-boundary')) {
    map.addSource('bengaluru-boundary', {
      type: 'geojson',
      data: geojson as Parameters<typeof map.addSource>[1] extends { data?: infer D } ? D : never,
    } as maplibregl.SourceSpecification)
  }
  if (!map.getLayer('bengaluru-boundary-fill')) {
    map.addLayer({
      id: 'bengaluru-boundary-fill',
      type: 'fill',
      source: 'bengaluru-boundary',
      paint: {
        'fill-color': accent,
        'fill-opacity': isDark ? 0.06 : 0.04,
      },
    })
  }
  if (!map.getLayer('bengaluru-boundary-line')) {
    map.addLayer({
      id: 'bengaluru-boundary-line',
      type: 'line',
      source: 'bengaluru-boundary',
      paint: {
        'line-color': accent,
        'line-width': 1.75,
        'line-dasharray': [3, 2],
        'line-opacity': 0.65,
      },
    })
  }
}

export function BengaluruMap({
  stations,
  indexes,
  selectedStationId,
  onSelectStation,
}: {
  stations: Station[]
  indexes: AirIndex[]
  selectedStationId: string | null
  onSelectStation: (stationId: string | null) => void
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const markersRef = useRef<maplibregl.Marker[]>([])
  const boundaryRef = useRef<BoundaryGeoJSON | null>(null)
  const [isDark, setIsDark] = useState(false)

  // Track theme changes on <html>
  useEffect(() => {
    const checkDark = () => {
      const root = document.documentElement
      if (root.classList.contains('dark')) return true
      if (root.classList.contains('light')) return false
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
    }
    setIsDark(checkDark())
    const observer = new MutationObserver(() => setIsDark(checkDark()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])

  const latestByStation = useMemo(() => {
    const map = new Map<string, AirIndex>()
    for (const item of indexes) {
      const prev = map.get(item.station_id)
      if (!prev || item.window_end_utc > prev.window_end_utc) {
        map.set(item.station_id, item)
      }
    }
    return map
  }, [indexes])

  const selectedStation = useMemo(
    () => stations.find((s) => (s.id || s.station_id) === selectedStationId) ?? null,
    [stations, selectedStationId]
  )
  const selectedIndex = selectedStation
    ? latestByStation.get(selectedStation.id || selectedStation.station_id)
    : undefined

  // Fetch Bengaluru municipal boundary GeoJSON once
  useEffect(() => {
    const controller = new AbortController()
    fetch(
      'https://nominatim.openstreetmap.org/search?q=Bengaluru,Karnataka,India&format=geojson&polygon_geojson=1&limit=1',
      { signal: controller.signal, headers: { Accept: 'application/json' } }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((geo: BoundaryGeoJSON | null) => {
        if (!geo || !Array.isArray(geo.features) || geo.features.length === 0) return
        boundaryRef.current = geo
        if (mapRef.current) {
          addBoundaryLayer(mapRef.current, geo, isDark)
        }
      })
      .catch(() => {
        // Optional boundary overlay; base tiles and station pins remain active
      })
    return () => controller.abort()
  }, [])

  // Initialize MapLibre GL instance
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: buildMapStyle(isDark),
      center: BENGALURU_CENTER,
      zoom: 11.1,
      minZoom: 9.5,
      maxZoom: 16,
      attributionControl: false,
    })

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    map.on('load', () => {
      if (boundaryRef.current) {
        addBoundaryLayer(map, boundaryRef.current, isDark)
      }
    })

    mapRef.current = map
    return () => {
      markersRef.current.forEach((m) => m.remove())
      markersRef.current = []
      map.remove()
      mapRef.current = null
    }
  }, [])

  // Update map style smoothly when dark/light changes
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    map.setStyle(buildMapStyle(isDark))
    map.once('styledata', () => {
      if (boundaryRef.current) {
        addBoundaryLayer(map, boundaryRef.current, isDark)
      }
    })
  }, [isDark])

  // Sync area AQI pin markers
  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    markersRef.current.forEach((m) => m.remove())
    markersRef.current = []

    for (const st of stations) {
      const id = st.id || st.station_id
      const idx = latestByStation.get(id)
      const aqiVal = idx?.aqi_value ?? null
      const category = idx?.aqi_category ?? 'Not computed'
      const bg = aqiVal === null ? '#9A978D' : categoryColor[category] ?? '#3E9B47'
      const darkText = ['Good', 'Very Poor', 'Severe', 'Not computed'].includes(category) ? '#fff' : '#1b1b18'
      const active = selectedStationId === id

      const el = document.createElement('button')
      el.type = 'button'
      el.className = `blore-pin ${active ? 'active' : ''}`
      el.setAttribute('aria-label', `${st.name} AQI ${aqiVal ?? 'Not computed'}`)

      const badge = document.createElement('span')
      badge.className = 'blore-pin-aqi'
      badge.style.backgroundColor = bg
      badge.style.color = darkText
      badge.textContent = aqiVal !== null ? String(Math.round(aqiVal)) : '—'

      const label = document.createElement('span')
      label.className = 'blore-pin-name'
      label.textContent = shortAreaName(st.name)

      el.appendChild(badge)
      el.appendChild(label)

      el.addEventListener('click', (e) => {
        e.stopPropagation()
        onSelectStation(id)
      })

      const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([st.longitude, st.latitude])
        .addTo(map)
      markersRef.current.push(marker)
    }
  }, [stations, latestByStation, selectedStationId, onSelectStation])

  // Fly smoothly to selected area when chosen from list or marker
  useEffect(() => {
    const map = mapRef.current
    if (!map || !selectedStation) return
    map.flyTo({
      center: [selectedStation.longitude, selectedStation.latitude],
      zoom: Math.max(map.getZoom(), 12.4),
      duration: 650,
    })
  }, [selectedStation])

  const resetBounds = () => {
    onSelectStation(null)
    const map = mapRef.current
    if (!map) return
    if (stations.length >= 2) {
      const bounds = new maplibregl.LngLatBounds()
      stations.forEach((s) => bounds.extend([s.longitude, s.latitude]))
      map.fitBounds(bounds, { padding: 60, maxZoom: 12.2, duration: 600 })
    } else {
      map.flyTo({ center: BENGALURU_CENTER, zoom: 11.1, duration: 600 })
    }
  }

  return (
    <div className="map-canvas real-map">
      <div ref={containerRef} className="maplibre-container" />
      {selectedStation && (
        <div className="area-inspector" role="region" aria-label="Selected area air quality">
          <div className="inspector-head">
            <div>
              <strong>{shortAreaName(selectedStation.name)}</strong>
              <span className="muted">{selectedStation.name}</span>
            </div>
            <button type="button" className="inspector-close" onClick={resetBounds}>
              All areas
            </button>
          </div>
          <div className="inspector-metrics">
            <div>
              <span className="tiny">CPCB INDEX</span>
              <div className="inspector-aqi">
                <span className="mono">{selectedIndex?.aqi_value ?? '—'}</span>
                <span
                  className="category"
                  style={{
                    background: categoryColor[selectedIndex?.aqi_category ?? 'Not computed'] ?? '#9A978D',
                    color: ['Good', 'Very Poor', 'Severe'].includes(selectedIndex?.aqi_category ?? '')
                      ? '#fff'
                      : '#1b1b18',
                  }}
                >
                  {selectedIndex?.aqi_category ?? 'Not computed'}
                </span>
              </div>
            </div>
            <div>
              <span className="tiny">PM2.5 · 24H</span>
              <span className="mono">
                {selectedIndex?.pm25_24h_avg !== null && selectedIndex?.pm25_24h_avg !== undefined
                  ? `${selectedIndex.pm25_24h_avg.toFixed(1)} µg/m³`
                  : '—'}
              </span>
            </div>
            <div>
              <span className="tiny">PM10 · 24H</span>
              <span className="mono">
                {selectedIndex?.pm10_24h_avg !== null && selectedIndex?.pm10_24h_avg !== undefined
                  ? `${selectedIndex.pm10_24h_avg.toFixed(1)} µg/m³`
                  : '—'}
              </span>
            </div>
          </div>
          <div className="inspector-foot">
            <span>Freshness: {selectedStation.freshness_status}</span>
            <span>Valid hours: {selectedIndex?.valid_hours ?? 0}/24</span>
          </div>
        </div>
      )}
      {!selectedStation && (
        <button type="button" className="map-fit-btn" onClick={resetBounds}>
          Fit Bengaluru areas
        </button>
      )}
    </div>
  )
}
