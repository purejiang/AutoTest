// 运行提示（镜像锁定/暂停）的落位计算：只做几何，不碰 DOM，方便单测。
//
// 规则（决策见 v0.2.8 反馈）：
//   - 竖屏画面（高 > 宽）：画面两侧通常有留白 -> 优先右侧、再左侧，整句文字竖排；
//   - 横屏/正方形画面：画面上方或下方通常有留白 -> 优先下方、再上方，整句文字横排；
//   - 对应方向都放不下时不覆盖画面，交给舞台外的整行横幅（bar）。
// 坐标均为“相对舞台内容盒”的中心点；组件用 translate(-50%, -50%) 落位。

// 竖排是单列 12px 文字 + 顶部图标，约 28px 宽；整句约 260px 高，舞台至少要能放下。
export const RUN_HINT_STRIP_MIN_GUTTER = 36
export const RUN_HINT_STRIP_MIN_STAGE_HEIGHT = 360
// 横排是“图标 + 整句 12px 文字”，约 320px 宽、34px 高；阈值保持保守，避免回归。
export const RUN_HINT_PILL_MIN_GUTTER = 56
export const RUN_HINT_PILL_MIN_STAGE_WIDTH = 380

export interface StageSize {
  width: number
  height: number
}

/** 画布相对舞台内容盒的位置与尺寸；画布已按 contain 排成画面本身。 */
export interface CanvasBox {
  left: number
  top: number
  width: number
  height: number
}

export interface RunHintStrip {
  kind: 'strip'
  edge: 'left' | 'right'
  x: number
  y: number
}

export interface RunHintPill {
  kind: 'pill'
  edge: 'top' | 'bottom'
  x: number
  y: number
}

export type RunHintPlacement = { kind: 'hidden' } | { kind: 'bar' } | RunHintStrip | RunHintPill

/** 画布矩形是否可用（未出帧时为 0）。 */
function usable(canvas: CanvasBox | null): canvas is CanvasBox {
  return Boolean(canvas && canvas.width >= 1 && canvas.height >= 1)
}

export function planRunHint(stage: StageSize, canvas: CanvasBox | null): RunHintPlacement {
  if (!usable(canvas) || stage.width < 1 || stage.height < 1) return { kind: 'hidden' }

  const top = Math.max(0, canvas.top)
  const left = Math.max(0, canvas.left)
  const right = Math.max(0, stage.width - canvas.left - canvas.width)
  const bottom = Math.max(0, stage.height - canvas.top - canvas.height)

  if (canvas.height > canvas.width) {
    // 竖屏画面：侧边留白放竖排提示，先右后左。
    for (const edge of ['right', 'left'] as const) {
      const gutter = edge === 'right' ? right : left
      if (gutter < RUN_HINT_STRIP_MIN_GUTTER || stage.height < RUN_HINT_STRIP_MIN_STAGE_HEIGHT) {
        continue
      }
      return {
        kind: 'strip',
        edge,
        x: edge === 'right' ? canvas.left + canvas.width + right / 2 : left / 2,
        y: stage.height / 2,
      }
    }
  } else {
    // 横屏/正方形画面：上下留白放横排提示，先下后上。
    for (const edge of ['bottom', 'top'] as const) {
      const gutter = edge === 'bottom' ? bottom : top
      if (gutter < RUN_HINT_PILL_MIN_GUTTER || stage.width < RUN_HINT_PILL_MIN_STAGE_WIDTH) {
        continue
      }
      return {
        kind: 'pill',
        edge,
        x: stage.width / 2,
        y: edge === 'bottom' ? canvas.top + canvas.height + bottom / 2 : top / 2,
      }
    }
  }

  return { kind: 'bar' }
}
