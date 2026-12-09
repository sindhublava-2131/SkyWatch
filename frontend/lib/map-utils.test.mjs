import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BENGALURU_CENTER,
  boundaryGeoJsonToSvgPaths,
  buildTileUrl,
  computeLabeledStationIds,
  computeStationViewportBounds,
  getTileLayerUrls,
  getVisibleTiles,
  hasWebGL2Support,
  isGpuInitializationError,
  lngLatToWorldPixel,
  shortAreaName,
  worldPixelToLngLat,
} from './map-utils.ts'

test('hasWebGL2Support returns false when document is missing or getContext("webgl2") returns null', () => {
  assert.equal(hasWebGL2Support(null), false)

  const fakeDocNullGl = {
    createElement: () => ({ getContext: () => null }),
  }
  assert.equal(hasWebGL2Support(fakeDocNullGl), false)

  const fakeDocThrows = {
    createElement: () => ({
      getContext: () => {
        throw new Error('Blocked by policy')
      },
    }),
  }
  assert.equal(hasWebGL2Support(fakeDocThrows), false)
})

test('hasWebGL2Support returns true and releases probe context when WebGL2 is available', () => {
  let lost = false
  const fakeDocValid = {
    createElement: () => ({
      getContext: (type) =>
        type === 'webgl2'
          ? {
              getExtension: (ext) =>
                ext === 'WEBGL_lose_context'
                  ? {
                      loseContext: () => {
                        lost = true
                      },
                    }
                  : null,
            }
          : null,
    }),
  }

  assert.equal(hasWebGL2Support(fakeDocValid), true)
  assert.equal(lost, true)
})

test('isGpuInitializationError detects MapLibre GPUInitializationError variants', () => {
  const named = new Error('Something failed')
  named.name = 'GPUInitializationError'
  assert.equal(isGpuInitializationError(named), true)

  const messaged = new Error('WebGL2 is required to display this map.')
  assert.equal(isGpuInitializationError(messaged), true)

  assert.equal(isGpuInitializationError(new Error('Network timeout')), false)
  assert.equal(isGpuInitializationError(null), false)
})

test('lngLatToWorldPixel and worldPixelToLngLat round-trip Bengaluru coordinates', () => {
  const zoom = 11.1
  const px = lngLatToWorldPixel(BENGALURU_CENTER[0], BENGALURU_CENTER[1], zoom)
  const [lng, lat] = worldPixelToLngLat(px.x, px.y, zoom)
  assert.ok(Math.abs(lng - BENGALURU_CENTER[0]) < 1e-6)
  assert.ok(Math.abs(lat - BENGALURU_CENTER[1]) < 1e-6)
})

test('computeStationViewportBounds handles empty, single, and multiple stations', () => {
  const empty = computeStationViewportBounds([], 800, 500)
  assert.deepEqual(empty, { center: BENGALURU_CENTER, zoom: 10.9 })

  const single = computeStationViewportBounds([{ longitude: 77.62, latitude: 12.93 }], 800, 500)
  assert.deepEqual(single, { center: [77.62, 12.93], zoom: 12.2 })

  const multi = computeStationViewportBounds(
    [
      { longitude: 77.50, latitude: 12.90 },
      { longitude: 77.70, latitude: 13.05 },
    ],
    800,
    500
  )
  assert.ok(Math.abs(multi.center[0] - 77.6) < 1e-6)
  assert.ok(Math.abs(multi.center[1] - 12.975) < 1e-6)
  assert.ok(multi.zoom >= 9.5 && multi.zoom <= 12.2)
})

test('getVisibleTiles returns bounded Mercator tiles and keyless Esri tile URLs', () => {
  const tiles = getVisibleTiles(BENGALURU_CENTER, 11.1, 800, 500)
  assert.ok(tiles.length >= 6)
  for (const tile of tiles) {
    assert.equal(tile.z, 11)
    assert.ok(tile.x >= 0 && tile.x < Math.pow(2, 11))
    assert.ok(tile.y >= 0 && tile.y < Math.pow(2, 11))
    const light = getTileLayerUrls(false, tile.z, tile.x, tile.y)
    const dark = getTileLayerUrls(true, tile.z, tile.x, tile.y)
    assert.match(light.baseUrl, new RegExp(`World_Light_Gray_Base/MapServer/tile/${tile.z}/${tile.y}/${tile.x}$`))
    assert.match(light.refUrl, new RegExp(`World_Light_Gray_Reference/MapServer/tile/${tile.z}/${tile.y}/${tile.x}$`))
    assert.match(dark.baseUrl, new RegExp(`World_Dark_Gray_Base/MapServer/tile/${tile.z}/${tile.y}/${tile.x}$`))
    assert.match(dark.refUrl, new RegExp(`World_Dark_Gray_Reference/MapServer/tile/${tile.z}/${tile.y}/${tile.x}$`))
    assert.equal(buildTileUrl(false, tile.z, tile.x, tile.y), light.baseUrl)
    assert.ok(!light.baseUrl.includes('cartocdn'))
  }
})

test('computeLabeledStationIds prevents overlapping pin labels and prioritizes selected station', () => {
  const pins = [
    { id: 'dense-low', x: 200, y: 200, priority: 10 },
    { id: 'dense-high', x: 215, y: 205, priority: 120 },
    { id: 'far-away', x: 450, y: 320, priority: 10 },
  ]
  const selectedNone = computeLabeledStationIds(pins, null)
  assert.equal(selectedNone.has('dense-high'), true)
  assert.equal(selectedNone.has('dense-low'), false)
  assert.equal(selectedNone.has('far-away'), true)

  const selectedLow = computeLabeledStationIds(pins, 'dense-low')
  assert.equal(selectedLow.has('dense-low'), true)
  assert.equal(selectedLow.has('dense-high'), false)
  assert.equal(selectedLow.has('far-away'), true)
})

test('boundaryGeoJsonToSvgPaths renders Polygon and MultiPolygon features', () => {
  const geo = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [77.55, 12.95],
              [77.65, 12.95],
              [77.65, 13.02],
              [77.55, 13.02],
              [77.55, 12.95],
            ],
          ],
        },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: [
            [
              [
                [77.58, 12.96],
                [77.60, 12.96],
                [77.60, 12.98],
                [77.58, 12.96],
              ],
            ],
          ],
        },
      },
    ],
  }
  const paths = boundaryGeoJsonToSvgPaths(geo, BENGALURU_CENTER, 11.1, 800, 500)
  assert.equal(paths.length, 2)
  assert.ok(paths[0].startsWith('M'))
  assert.ok(paths[0].endsWith('Z'))
})

test('shortAreaName formats Bengaluru station names', () => {
  assert.equal(shortAreaName('BTM Layout, Bengaluru - CPCB'), 'BTM Layout')
  assert.equal(shortAreaName('Shivapura_Peenya, Bengaluru - KSPCB'), 'Shivapura Peenya')
  assert.equal(shortAreaName('SIPCOT Phase-1, Hosur - TNPCB'), 'SIPCOT Phase-1')
})
