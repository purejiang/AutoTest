import { describe, expect, it } from 'vitest'

import {
  RUN_HINT_PILL_MIN_GUTTER,
  RUN_HINT_PILL_MIN_STAGE_WIDTH,
  RUN_HINT_STRIP_MIN_GUTTER,
  RUN_HINT_STRIP_MIN_STAGE_HEIGHT,
  planRunHint,
} from './runHintPlacement'

describe('run hint placement', () => {
  it('hides when the canvas has no frame yet', () => {
    expect(planRunHint({ width: 800, height: 600 }, null)).toEqual({ kind: 'hidden' })
    expect(planRunHint({ width: 800, height: 600 }, { left: 100, top: 0, width: 0, height: 600 })).toEqual({
      kind: 'hidden',
    })
  })

  it('places a portrait picture strip in the right gutter first', () => {
    const placement = planRunHint(
      { width: 1000, height: 600 },
      { left: 350, top: 0, width: 300, height: 600 },
    )
    expect(placement).toEqual({ kind: 'strip', edge: 'right', x: 825, y: 300 })
  })

  it('falls back to the left gutter when the right side is too narrow', () => {
    const placement = planRunHint({ width: 400, height: 600 }, { left: 300, top: 0, width: 65, height: 600 })
    expect(placement).toEqual({ kind: 'strip', edge: 'left', x: 150, y: 300 })
  })

  it('uses the bar when neither side gutter fits a portrait strip', () => {
    expect(planRunHint({ width: 400, height: 600 }, { left: 30, top: 0, width: 340, height: 600 })).toEqual({
      kind: 'bar',
    })
  })

  it('uses the bar when the stage is too short for a portrait strip', () => {
    expect(planRunHint({ width: 1000, height: 180 }, { left: 400, top: 0, width: 200, height: 180 })).toEqual(
      { kind: 'bar' },
    )
  })

  it('places a landscape picture pill in the bottom gutter first', () => {
    const placement = planRunHint(
      { width: 1000, height: 800 },
      { left: 0, top: 119, width: 1000, height: 562 },
    )
    expect(placement).toEqual({ kind: 'pill', edge: 'bottom', x: 500, y: 740.5 })
  })

  it('falls back to the top gutter when the bottom is too narrow', () => {
    const placement = planRunHint(
      { width: 1000, height: 800 },
      { left: 0, top: 200, width: 1000, height: 562 },
    )
    expect(placement).toEqual({ kind: 'pill', edge: 'top', x: 500, y: 100 })
  })

  it('uses the bar for a landscape picture with no usable vertical gutter', () => {
    expect(planRunHint({ width: 1000, height: 600 }, { left: 0, top: 19, width: 1000, height: 562 })).toEqual(
      { kind: 'bar' },
    )
  })

  it('uses the bar when the stage is too narrow for a pill', () => {
    expect(
      planRunHint(
        { width: RUN_HINT_PILL_MIN_STAGE_WIDTH - 1, height: 600 },
        { left: 0, top: 100, width: RUN_HINT_PILL_MIN_STAGE_WIDTH - 1, height: 300 },
      ),
    ).toEqual({ kind: 'bar' })
  })

  it('respects the gutter thresholds', () => {
    // 竖屏：两侧各留 35/36px。
    expect(
      planRunHint(
        { width: 300, height: 600 },
        {
          left: RUN_HINT_STRIP_MIN_GUTTER - 1,
          top: 0,
          width: 300 - (RUN_HINT_STRIP_MIN_GUTTER - 1) * 2,
          height: 600,
        },
      ),
    ).toEqual({ kind: 'bar' })
    expect(
      planRunHint(
        { width: 300, height: 600 },
        { left: RUN_HINT_STRIP_MIN_GUTTER, top: 0, width: 300 - RUN_HINT_STRIP_MIN_GUTTER * 2, height: 600 },
      ).kind,
    ).toBe('strip')

    // 竖屏：舞台高度 199/200。
    expect(
      planRunHint(
        { width: 600, height: RUN_HINT_STRIP_MIN_STAGE_HEIGHT - 1 },
        {
          left: 250,
          top: 0,
          width: 100,
          height: RUN_HINT_STRIP_MIN_STAGE_HEIGHT - 1,
        },
      ),
    ).toEqual({ kind: 'bar' })
    expect(
      planRunHint(
        { width: 600, height: RUN_HINT_STRIP_MIN_STAGE_HEIGHT },
        { left: 250, top: 0, width: 100, height: RUN_HINT_STRIP_MIN_STAGE_HEIGHT },
      ).kind,
    ).toBe('strip')

    // 横屏：下方留白 55/56px。
    expect(
      planRunHint(
        { width: 1000, height: 300 + RUN_HINT_PILL_MIN_GUTTER - 1 },
        { left: 0, top: 0, width: 1000, height: 300 },
      ),
    ).toEqual({ kind: 'bar' })
    expect(
      planRunHint(
        { width: 1000, height: 300 + RUN_HINT_PILL_MIN_GUTTER },
        { left: 0, top: 0, width: 1000, height: 300 },
      ).kind,
    ).toBe('pill')
  })

  it('treats a square picture like a landscape one', () => {
    expect(planRunHint({ width: 1000, height: 600 }, { left: 200, top: 0, width: 600, height: 600 })).toEqual(
      { kind: 'bar' },
    )
  })

  it('clamps negative gutters when the canvas overflows the stage', () => {
    expect(
      planRunHint({ width: 500, height: 500 }, { left: -20, top: -10, width: 600, height: 600 }),
    ).toEqual({ kind: 'bar' })
  })
})
