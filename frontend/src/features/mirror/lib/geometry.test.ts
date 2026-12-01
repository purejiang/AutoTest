import { describe, expect, it } from 'vitest'

import {
  boundsToBox,
  boxToImage,
  cropViewBox,
  deviceToNormalized,
  geometryFromHello,
  normalizedToDevice,
} from './geometry'

const geometry = {
  displayWidth: 1080,
  displayHeight: 2400,
  cropRect: [100, 200, 800, 1600] as [number, number, number, number],
}

describe('mirror geometry', () => {
  it('builds from hello and falls back to full display', () => {
    expect(geometryFromHello(null)).toBeNull()
    expect(
      geometryFromHello({
        serial: 's',
        sessionId: '',
        width: 800,
        height: 1600,
        rotation: 0,
        codec: '',
        displayWidth: 1080,
        displayHeight: 2400,
        cropRect: [0, 0, 1080, 2400],
      }),
    ).toEqual({ displayWidth: 1080, displayHeight: 2400, cropRect: [0, 0, 1080, 2400] })
    expect(
      geometryFromHello({
        serial: 's',
        sessionId: '',
        width: 800,
        height: 1600,
        rotation: 0,
        codec: '',
      }),
    ).toEqual({ displayWidth: 800, displayHeight: 1600, cropRect: [0, 0, 800, 1600] })
  })

  it('maps device/normalized coordinates with crop', () => {
    expect(deviceToNormalized(100, 200, geometry)).toEqual({ nx: 0, ny: 0 })
    expect(deviceToNormalized(900, 1800, geometry)).toEqual({ nx: 1, ny: 1 })
    expect(normalizedToDevice(0.5, 0.5, geometry)).toEqual({ x: 500, y: 1000 })
    expect(deviceToNormalized(0, 0, geometry)).toEqual({ nx: 0, ny: 0 })
    expect(cropViewBox(geometry)).toBe('100 200 800 1600')
  })

  it('converts bounds and image scaling', () => {
    expect(boundsToBox([10, 20, 30, 40])).toEqual({ x: 10, y: 20, width: 20, height: 20 })
    expect(boundsToBox([30, 40, 10, 20])).toEqual({ x: 10, y: 20, width: 20, height: 20 })
    expect(boundsToBox([0, 0, Number.NaN, 2])).toBeNull()
    expect(
      boxToImage({ x: 10, y: 20, width: 30, height: 40 }, geometry, 540, 1200),
    ).toEqual({ x: 5, y: 10, width: 15, height: 20 })
  })
})
