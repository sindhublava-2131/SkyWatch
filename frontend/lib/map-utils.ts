export interface BoundaryGeometry {
  type?: string
  coordinates?: unknown
}

export interface BoundaryGeoJSON {
  type: 'FeatureCollection'
  features: Array<{
    type: 'Feature'
    geometry: BoundaryGeometry | null
    properties?: Record<string, unknown> | null
  }>
}

export interface VisibleTile {
  key: string
  x: number
  y: number
  z: number
  left: number
  top: number
  size: number
  subdomain: 'a' | 'b' | 'c'
}

export const BENGALURU_CENTER: [number, number] = [77.5946, 12.9716]
export const TILE_SIZE = 256
const MAX_MERCATOR_LAT = 85.05112878
const TILE_SUBDOMAINS: Array<'a' | 'b' | 'c'> = ['a', 'b', 'c']

export function shortAreaName(fullName: string): string {
  return fullName.split(',')[0].replace(/\s*-\s*(CPCB|KSPCB)$/i, '').trim()
}

export function buildTileUrl(
  isDark: boolean,
  z: number,
  x: number,
  y: number,
  subdomain: string = 'a'
): string {
  const variant = isDark ? 'dark_all' : 'rastertiles/voyager'
  return `https://${subdomain}.basemaps.cartocdn.com/${variant}/${z}/${x}/${y}@2x.png`
}

/**
 * Probes whether WebGL2 context creation works in the current browser
 * without leaving an active probe context allocated.
 */
export function hasWebGL2Support(
  doc: Pick<Document, 'createElement'> | null = typeof document !== 'undefined' ? document : null
): boolean {
  if (!doc) return false
  try {
    const canvas = doc.createElement('canvas')
    if (!canvas || typeof canvas.getContext !== 'function') return false
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      depth: true,
      stencil: true,
      premultipliedAlpha: true,
    }) as (WebGL2RenderingContext & { getExtension?: (name: string) => { loseContext?: () => void } | null }) | null
    if (!gl) return false
    gl.getExtension?.('WEBGL_lose_context')?.loseContext?.()
    return true
  } catch {
    return false
  }
}

export function isGpuInitializationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const record = err as { name?: unknown; message?: unknown }
  const name = typeof record.name === 'string' ? record.name : ''
  const message = typeof record.message === 'string' ? record.message : ''
  return (
    name === 'GPUInitializationError' ||
    message.includes('WebGL2 is required') ||
    message.includes('Failed to initialize WebGL')
  )
}

export function lngLatToWorldPixel(lng: number, lat: number, zoom: number): { x: number; y: number } {
  const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat))
  const worldSize = TILE_SIZE * Math.pow(2, zoom)
  const x = ((lng + 180) / 360) * worldSize
  const sinLat = Math.sin((clampedLat * Math.PI) / 180)
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldSize
  return { x, y }
}

export function worldPixelToLngLat(x: number, y: number, zoom: number): [number, number] {
  const worldSize = TILE_SIZE * Math.pow(2, zoom)
  const lng = (x / worldSize) * 360 - 180
  const n = Math.PI - (2 * Math.PI * y) / worldSize
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))
  return [
    Math.max(-180, Math.min(180, lng)),
    Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat)),
  ]
}

export function computeStationViewportBounds(
  stations: Array<{ longitude: number; latitude: number }>,
  width: number,
  height: number,
  padding: number = 60
): { center: [number, number]; zoom: number } {
  if (stations.length === 0) {
    return { center: BENGALURU_CENTER, zoom: 11.1 }
  }
  if (stations.length === 1) {
    return { center: [stations[0].longitude, stations[0].latitude], zoom: 12.2 }
  }

  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (const s of stations) {
    if (s.longitude < minLng) minLng = s.longitude
    if (s.longitude > maxLng) maxLng = s.longitude
    if (s.latitude < minLat) minLat = s.latitude
    if (s.latitude > maxLat) maxLat = s.latitude
  }

  const center: [number, number] = [(minLng + maxLng) / 2, (minLat + maxLat) / 2]
  const usableW = Math.max(120, width - padding * 2)
  const usableH = Math.max(120, height - padding * 2)

  // Sample at zoom 0 and scale logarithmically to fit bounds
  const sw = lngLatToWorldPixel(minLng, minLat, 0)
  const ne = lngLatToWorldPixel(maxLng, maxLat, 0)
  const spanX = Math.max(1e-6, Math.abs(ne.x - sw.x))
  const spanY = Math.max(1e-6, Math.abs(sw.y - ne.y))
  const zoomX = Math.log2(usableW / spanX)
  const zoomY = Math.log2(usableH / spanY)
  const zoom = Math.max(9.5, Math.min(12.2, Math.min(zoomX, zoomY)))

  return { center, zoom }
}

export function getVisibleTiles(
  center: [number, number],
  zoom: number,
  width: number,
  height: number
): VisibleTile[] {
  if (width <= 0 || height <= 0) return []
  const z = Math.max(1, Math.min(18, Math.floor(zoom)))
  const tilePx = TILE_SIZE * Math.pow(2, zoom - z)
  const maxIndex = Math.pow(2, z)
  const centerPx = lngLatToWorldPixel(center[0], center[1], zoom)
  const topLeftX = centerPx.x - width / 2
  const topLeftY = centerPx.y - height / 2

  const minTx = Math.floor(topLeftX / tilePx)
  const maxTx = Math.floor((topLeftX + width) / tilePx)
  const minTy = Math.floor(topLeftY / tilePx)
  const maxTy = Math.floor((topLeftY + height) / tilePx)

  const tiles: VisibleTile[] = []
  for (let ty = minTy; ty <= maxTy; ty++) {
    if (ty < 0 || ty >= maxIndex) continue
    for (let tx = minTx; tx <= maxTx; tx++) {
      const wrappedX = ((tx % maxIndex) + maxIndex) % maxIndex
      const subdomain = TILE_SUBDOMAINS[(wrappedX + ty) % TILE_SUBDOMAINS.length]
      tiles.push({
        key: `${z}/${wrappedX}/${ty}`,
        x: wrappedX,
        y: ty,
        z,
        left: tx * tilePx - topLeftX,
        top: ty * tilePx - topLeftY,
        size: tilePx,
        subdomain,
      })
    }
  }
  return tiles
}

function ringToSvgPath(
  ring: unknown,
  centerPx: { x: number; y: number },
  zoom: number,
  halfW: number,
  halfH: number
): string {
  if (!Array.isArray(ring) || ring.length < 3) return ''
  const parts: string[] = []
  for (let i = 0; i < ring.length; i++) {
    const pt = ring[i]
    if (!Array.isArray(pt) || pt.length < 2) continue
    const lng = Number(pt[0])
    const lat = Number(pt[1])
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    const world = lngLatToWorldPixel(lng, lat, zoom)
    const sx = (halfW + (world.x - centerPx.x)).toFixed(1)
    const sy = (halfH + (world.y - centerPx.y)).toFixed(1)
    parts.push(`${parts.length === 0 ? 'M' : 'L'}${sx},${sy}`)
  }
  return parts.length >= 3 ? `${parts.join(' ')} Z` : ''
}

export function boundaryGeoJsonToSvgPaths(
  geojson: BoundaryGeoJSON | null,
  center: [number, number],
  zoom: number,
  width: number,
  height: number
): string[] {
  if (!geojson || !Array.isArray(geojson.features) || width <= 0 || height <= 0) return []
  const centerPx = lngLatToWorldPixel(center[0], center[1], zoom)
  const halfW = width / 2
  const halfH = height / 2
  const paths: string[] = []

  for (const feature of geojson.features) {
    const geom = feature?.geometry
    if (!geom || !geom.coordinates) continue
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      const d = geom.coordinates
        .map((ring) => ringToSvgPath(ring, centerPx, zoom, halfW, halfH))
        .filter(Boolean)
        .join(' ')
      if (d) paths.push(d)
    } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      for (const poly of geom.coordinates) {
        if (!Array.isArray(poly)) continue
        const d = poly
          .map((ring) => ringToSvgPath(ring, centerPx, zoom, halfW, halfH))
          .filter(Boolean)
          .join(' ')
        if (d) paths.push(d)
      }
    }
  }
  return paths
}
