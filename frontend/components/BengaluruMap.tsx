'use client'

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { AirIndex, Station } from '@/lib/schemas'
import {
  BENGALURU_CENTER,
  boundaryGeoJsonToSvgPaths,
  computeLabeledStationIds,
  computeStationViewportBounds,
  getTileLayerUrls,
  getVisibleTiles,
  hasWebGL2Support,
  isGpuInitializationError,
  lngLatToWorldPixel,
  shortAreaName,
  worldPixelToLngLat,
  type BoundaryGeoJSON,
} from '@/lib/map-utils'

const categoryColor: Record<string, string> = {
  Good: '#3E9B47',
  Satisfactory: '#8FBF3F',
  Moderate: '#F2D43D',
  Poor: '#F28C2B',
  'Very Poor': '#DC3A2F',
  Severe: '#8E1F1A',
  'Not computed': '#9A978D',
}

function checkDocumentDark(): boolean {
  if (typeof document === 'undefined') return false
  const root = document.documentElement
  if (root.classList.contains('dark')) return true
  if (root.classList.contains('light')) return false
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
}

function buildMapStyle(isDark: boolean): maplibregl.StyleSpecification {
  const baseLayer = isDark ? 'Canvas/World_Dark_Gray_Base' : 'Canvas/World_Light_Gray_Base'
  const refLayer = isDark ? 'Canvas/World_Dark_Gray_Reference' : 'Canvas/World_Light_Gray_Reference'

  return {
    version: 8,
    sources: {
      'bengaluru-base-tiles': {
        type: 'raster',
        tiles: [`https://server.arcgisonline.com/ArcGIS/rest/services/${baseLayer}/MapServer/tile/{z}/{y}/{x}`],
        tileSize: 256,
        attribution: 'Esri, HERE, Garmin, OpenStreetMap contributors',
      },
      'bengaluru-ref-tiles': {
        type: 'raster',
        tiles: [`https://server.arcgisonline.com/ArcGIS/rest/services/${refLayer}/MapServer/tile/{z}/{y}/{x}`],
        tileSize: 256,
      },
    },
    layers: [
      {
        id: 'bengaluru-base',
        type: 'raster',
        source: 'bengaluru-base-tiles',
        minzoom: 0,
        maxzoom: 16,
      },
      {
        id: 'bengaluru-reference',
        type: 'raster',
        source: 'bengaluru-ref-tiles',
        minzoom: 0,
        maxzoom: 16,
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
        'fill-opacity': isDark ? 0.08 : 0.05,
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
        'line-opacity': 0.7,
      },
    })
  }
}

function FallbackBengaluruMap({
  stations,
  latestByStation,
  selectedStationId,
  selectedStation,
  onSelectStation,
  boundary,
  isDark,
  viewport,
  onViewportChange,
  onSizeChange,
}: {
  stations: Station[]
  latestByStation: Map<string, AirIndex>
  selectedStationId: string | null
  selectedStation: Station | null
  onSelectStation: (stationId: string | null) => void
  boundary: BoundaryGeoJSON | null
  isDark: boolean
  viewport: { center: [number, number]; zoom: number }
  onViewportChange: (next: { center: [number, number]; zoom: number }) => void
  onSizeChange: (size: { width: number; height: number }) => void
}) {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ width: 720, height: 480 })
  const [failedTiles, setFailedTiles] = useState<Record<string, boolean>>({})
  const hasAutoFitRef = useRef(false)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    startCenterPx: { x: number; y: number }
  } | null>(null)
  const [isDragging, setIsDragging] = useState(false)

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const updateSize = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        const next = { width: rect.width, height: rect.height }
        setSize(next)
        onSizeChange(next)
        if (!hasAutoFitRef.current && stations.length >= 2 && !selectedStationId) {
          hasAutoFitRef.current = true
          onViewportChange(computeStationViewportBounds(stations, next.width, next.height, 64))
        }
      }
    }
    updateSize()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(updateSize)
    observer.observe(el)
    return () => observer.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stations.length])

  useEffect(() => {
    setFailedTiles({})
  }, [isDark])

  useEffect(() => {
    if (!selectedStation) return
    onViewportChange({
      center: [selectedStation.longitude, selectedStation.latitude],
      zoom: Math.max(viewport.zoom, 12.4),
    })
    // Intentionally center only when selectedStation changes, matching MapLibre flyTo behavior.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStation])

  const tiles = useMemo(
    () => getVisibleTiles(viewport.center, viewport.zoom, size.width, size.height),
    [viewport.center, viewport.zoom, size.width, size.height]
  )

  const boundaryPaths = useMemo(
    () => boundaryGeoJsonToSvgPaths(boundary, viewport.center, viewport.zoom, size.width, size.height),
    [boundary, viewport.center, viewport.zoom, size.width, size.height]
  )

  const centerWorldPx = useMemo(
    () => lngLatToWorldPixel(viewport.center[0], viewport.center[1], viewport.zoom),
    [viewport.center, viewport.zoom]
  )

  const positionedPins = useMemo(() => {
    return stations.map((st) => {
      const id = st.id || st.station_id
      const idx = latestByStation.get(id)
      const aqiVal = idx?.aqi_value ?? null
      const px = lngLatToWorldPixel(st.longitude, st.latitude, viewport.zoom)
      const left = size.width / 2 + (px.x - centerWorldPx.x)
      const top = size.height / 2 + (px.y - centerWorldPx.y)
      const priority =
        (aqiVal !== null ? 100 : 0) +
        (st.freshness_status === 'fresh' ? 20 : st.freshness_status === 'stale' ? 10 : 0)
      return { station: st, id, idx, aqiVal, left, top, priority }
    })
  }, [stations, latestByStation, viewport.zoom, size.width, size.height, centerWorldPx.x, centerWorldPx.y])

  const labeledIds = useMemo(
    () =>
      computeLabeledStationIds(
        positionedPins.map((p) => ({ id: p.id, x: p.left, y: p.top, priority: p.priority })),
        selectedStationId
      ),
    [positionedPins, selectedStationId]
  )

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startCenterPx: centerWorldPx,
    }
    setIsDragging(true)
  }

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    const dx = e.clientX - drag.startX
    const dy = e.clientY - drag.startY
    const nextCenter = worldPixelToLngLat(
      drag.startCenterPx.x - dx,
      drag.startCenterPx.y - dy,
      viewport.zoom
    )
    onViewportChange({ center: nextCenter, zoom: viewport.zoom })
  }

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null
      setIsDragging(false)
    }
  }

  const adjustZoom = (delta: number) => {
    const nextZoom = Math.max(9.5, Math.min(16, Number((viewport.zoom + delta).toFixed(2))))
    onViewportChange({ center: viewport.center, zoom: nextZoom })
  }

  const accent = isDark ? '#5CC4BE' : '#0F5C5A'

  return (
    <div
      ref={stageRef}
      className={`fallback-map-stage ${isDragging ? 'is-dragging' : ''}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      role="region"
      aria-label="Bengaluru station air quality map"
    >
      <div className="fallback-map-grid" aria-hidden="true" />
      <div className="fallback-map-tiles" aria-hidden="true">
        {tiles.map((tile) => {
          const urls = getTileLayerUrls(isDark, tile.z, tile.x, tile.y)
          const baseKey = `b-${tile.key}`
          const refKey = `r-${tile.key}`
          const style = {
            left: `${tile.left}px`,
            top: `${tile.top}px`,
            width: `${tile.size + 0.5}px`,
            height: `${tile.size + 0.5}px`,
          }
          return (
            <div key={tile.key}>
              {!failedTiles[baseKey] && (
                <img
                  src={urls.baseUrl}
                  alt=""
                  draggable={false}
                  className="fallback-map-tile"
                  style={style}
                  onError={() => {
                    setFailedTiles((prev) => (prev[baseKey] ? prev : { ...prev, [baseKey]: true }))
                  }}
                />
              )}
              {!failedTiles[refKey] && (
                <img
                  src={urls.refUrl}
                  alt=""
                  draggable={false}
                  className="fallback-map-tile"
                  style={style}
                  onError={() => {
                    setFailedTiles((prev) => (prev[refKey] ? prev : { ...prev, [refKey]: true }))
                  }}
                />
              )}
            </div>
          )
        })}
      </div>

      {boundaryPaths.length > 0 && (
        <svg
          className="fallback-map-boundary"
          width={size.width}
          height={size.height}
          viewBox={`0 0 ${size.width} ${size.height}`}
          aria-hidden="true"
        >
          {boundaryPaths.map((d, idx) => (
            <path
              key={idx}
              d={d}
              fill={accent}
              fillOpacity={isDark ? 0.08 : 0.05}
              stroke={accent}
              strokeWidth={1.75}
              strokeDasharray="6 4"
              strokeOpacity={0.7}
            />
          ))}
        </svg>
      )}

      <div className="fallback-map-markers">
        {positionedPins.map(({ station: st, id, idx, aqiVal, left, top }) => {
          const category = idx?.aqi_category ?? 'Not computed'
          const bg = aqiVal === null ? '#9A978D' : categoryColor[category] ?? '#3E9B47'
          const textColor = ['Good', 'Very Poor', 'Severe', 'Not computed'].includes(category)
            ? '#fff'
            : '#1b1b18'
          const active = selectedStationId === id
          const showLabel = active || labeledIds.has(id)

          return (
            <button
              key={id}
              type="button"
              className={`blore-pin fallback-pin ${active ? 'active' : ''} ${showLabel ? 'with-label' : 'compact'} ${aqiVal !== null ? 'has-aqi' : ''}`}
              style={{ left: `${left}px`, top: `${top}px` }}
              aria-label={`${st.name} AQI ${aqiVal ?? 'Not computed'}`}
              onClick={(e) => {
                e.stopPropagation()
                onSelectStation(id)
              }}
            >
              <span className="blore-pin-aqi" style={{ backgroundColor: bg, color: textColor }}>
                {aqiVal !== null ? String(Math.round(aqiVal)) : '—'}
              </span>
              <span className="blore-pin-name">{shortAreaName(st.name)}</span>
            </button>
          )
        })}
      </div>

      <div className="fallback-map-attribution">Esri · OpenStreetMap contributors</div>

      <div className="fallback-zoom-controls" aria-label="Map zoom controls">
        <button type="button" onClick={() => adjustZoom(0.8)} aria-label="Zoom in">
          +
        </button>
        <button type="button" onClick={() => adjustZoom(-0.8)} aria-label="Zoom out">
          −
        </button>
      </div>
    </div>
  )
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
  const isDarkRef = useRef<boolean>(false)
  const appliedThemeRef = useRef<boolean | null>(null)

  const [isDark, setIsDark] = useState(false)
  const [mapMode, setMapMode] = useState<'webgl' | 'fallback'>('webgl')
  const [boundary, setBoundary] = useState<BoundaryGeoJSON | null>(null)
  const [fallbackViewport, setFallbackViewport] = useState<{ center: [number, number]; zoom: number }>({
    center: BENGALURU_CENTER,
    zoom: 10.9,
  })
  const fallbackSizeRef = useRef({ width: 720, height: 480 })

  // Track theme changes on <html>
  useEffect(() => {
    const syncTheme = () => {
      const dark = checkDocumentDark()
      isDarkRef.current = dark
      setIsDark(dark)
    }
    syncTheme()
    const observer = new MutationObserver(syncTheme)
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
        setBoundary(geo)
        if (mapRef.current) {
          addBoundaryLayer(mapRef.current, geo, isDarkRef.current)
        }
      })
      .catch(() => {
        // Optional boundary overlay; base tiles and station pins remain active
      })
    return () => controller.abort()
  }, [])

  // Initialize MapLibre GL instance with WebGL2 guard and graceful 2D fallback
  useEffect(() => {
    if (mapMode !== 'webgl' || !containerRef.current || mapRef.current) return

    if (!hasWebGL2Support()) {
      setMapMode('fallback')
      return
    }

    const initialDark = checkDocumentDark()
    isDarkRef.current = initialDark
    appliedThemeRef.current = initialDark

    let map: maplibregl.Map | null = null
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: buildMapStyle(initialDark),
        center: BENGALURU_CENTER,
        zoom: 10.9,
        minZoom: 9.5,
        maxZoom: 16,
        attributionControl: false,
      })

      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
      map.on('load', () => {
        if (map && boundaryRef.current) {
          addBoundaryLayer(map, boundaryRef.current, isDarkRef.current)
        }
      })
      map.on('error', (event) => {
        if (isGpuInitializationError(event.error)) {
          markersRef.current.forEach((m) => m.remove())
          markersRef.current = []
          if (mapRef.current === map) {
            mapRef.current = null
          }
          try {
            map?.remove()
          } catch {
            // Ignore cleanup failure after WebGL context loss
          }
          setMapMode('fallback')
        }
      })
    } catch (err) {
      if (!isGpuInitializationError(err)) {
        console.warn('MapLibre GL initialization failed, switching to 2D map fallback.', err)
      }
      setMapMode('fallback')
      return
    }

    mapRef.current = map
    return () => {
      markersRef.current.forEach((m) => m.remove())
      markersRef.current = []
      try {
        map?.remove()
      } catch {
        // Ignore cleanup errors if WebGL context already disappeared
      }
      mapRef.current = null
    }
  }, [mapMode])

  // Update map style smoothly when dark/light changes
  useEffect(() => {
    const map = mapRef.current
    if (!map || mapMode !== 'webgl') return
    if (appliedThemeRef.current === isDark) return
    appliedThemeRef.current = isDark

    map.setStyle(buildMapStyle(isDark))
    const attachBoundary = () => {
      if (boundaryRef.current) {
        addBoundaryLayer(map, boundaryRef.current, isDark)
      }
    }
    map.once('styledata', attachBoundary)
    map.once('idle', attachBoundary)
  }, [isDark, mapMode])

  // Sync area AQI pin markers in WebGL mode with collision-free labels
  useEffect(() => {
    const map = mapRef.current
    if (!map || mapMode !== 'webgl') return

    markersRef.current.forEach((m) => m.remove())
    markersRef.current = []

    const syncLabels = () => {
      const projected = stations.map((st) => {
        const id = st.id || st.station_id
        const idx = latestByStation.get(id)
        const p = map.project([st.longitude, st.latitude])
        const priority =
          (idx?.aqi_value !== null && idx?.aqi_value !== undefined ? 100 : 0) +
          (st.freshness_status === 'fresh' ? 20 : st.freshness_status === 'stale' ? 10 : 0)
        return { id, x: p.x, y: p.y, priority }
      })
      const visibleLabels = computeLabeledStationIds(projected, selectedStationId)
      markersRef.current.forEach((m, idx) => {
        const st = stations[idx]
        if (!st) return
        const id = st.id || st.station_id
        const active = selectedStationId === id
        const showLabel = active || visibleLabels.has(id)
        const el = m.getElement()
        el.classList.toggle('with-label', showLabel)
        el.classList.toggle('compact', !showLabel)
      })
    }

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
      el.className = `blore-pin ${active ? 'active with-label' : 'compact'} ${aqiVal !== null ? 'has-aqi' : ''}`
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

    syncLabels()
    map.on('zoomend', syncLabels)
    return () => {
      map.off('zoomend', syncLabels)
    }
  }, [stations, latestByStation, selectedStationId, onSelectStation, mapMode])

  // Fly smoothly to selected area when chosen from list or marker in WebGL mode
  useEffect(() => {
    const map = mapRef.current
    if (!map || !selectedStation || mapMode !== 'webgl') return
    map.flyTo({
      center: [selectedStation.longitude, selectedStation.latitude],
      zoom: Math.max(map.getZoom(), 12.4),
      duration: 650,
    })
  }, [selectedStation, mapMode])

  const resetBounds = () => {
    onSelectStation(null)
    if (mapMode === 'fallback') {
      const { width, height } = fallbackSizeRef.current
      setFallbackViewport(computeStationViewportBounds(stations, width, height, 64))
      return
    }
    const map = mapRef.current
    if (!map) return
    if (stations.length >= 2) {
      const bounds = new maplibregl.LngLatBounds()
      stations.forEach((s) => bounds.extend([s.longitude, s.latitude]))
      map.fitBounds(bounds, { padding: 64, maxZoom: 12.2, duration: 600 })
    } else {
      map.flyTo({ center: BENGALURU_CENTER, zoom: 10.9, duration: 600 })
    }
  }

  return (
    <div className="map-canvas real-map">
      {mapMode === 'webgl' ? (
        <div ref={containerRef} className="maplibre-container" />
      ) : (
        <FallbackBengaluruMap
          stations={stations}
          latestByStation={latestByStation}
          selectedStationId={selectedStationId}
          selectedStation={selectedStation}
          onSelectStation={onSelectStation}
          boundary={boundary}
          isDark={isDark}
          viewport={fallbackViewport}
          onViewportChange={setFallbackViewport}
          onSizeChange={(sz) => {
            fallbackSizeRef.current = sz
          }}
        />
      )}
      {selectedStation && (
        <div className="area-inspector" role="region" aria-label="Selected area air quality">
          <div className="inspector-head">
            <div className="inspector-title">
              <strong>{shortAreaName(selectedStation.name)}</strong>
              <span className="muted">{selectedStation.name}</span>
            </div>
            <button type="button" className="inspector-close" onClick={resetBounds}>
              All areas
            </button>
          </div>
          <div className="inspector-metrics">
            <div className="inspector-metric-primary">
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
            <span>
              {selectedIndex?.aqi_value !== null && selectedIndex?.aqi_value !== undefined
                ? `Valid hours: ${selectedIndex.valid_hours ?? 24}/24`
                : selectedIndex?.suppression_reason === 'INSUFFICIENT_VALID_HOURS'
                  ? 'Under 16 valid hours'
                  : 'No PM readings in 24h'}
            </span>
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
