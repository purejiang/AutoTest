// 运行提示落位：观察舞台与画布尺寸，算出租给提示的空白区。
//
// 注意两点：
//   1. 画布尺寸由 CanvasRenderer 在自己的 ResizeObserver 里改，和这里的测量存在
//      一两帧的先后差，所以用 rAF 合并测量，避免同一帧里连算多次；
//   2. 一旦退到舞台外的整行横幅（bar），舞台会变矮，重新测量可能又“看起来放得下”。
//      为避免锁屏期间来回跳，bar 在本轮运行内锁存，运行/暂停结束再重置。

import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

import { planRunHint, type RunHintPlacement } from '../lib/runHintPlacement'

interface RunHintPlacementOptions {
  /** 运行锁定或暂停中；false 时不显示提示。 */
  active: Ref<boolean>
  stageRef: Ref<HTMLElement | null>
  canvasRef: Ref<HTMLCanvasElement | null>
}

export function useRunHintPlacement(options: RunHintPlacementOptions): Ref<RunHintPlacement> {
  const placement = ref<RunHintPlacement>({ kind: 'hidden' })
  let observer: ResizeObserver | null = null
  let frame = 0
  let barLatched = false

  function measure(): void {
    frame = 0
    if (!options.active.value) {
      placement.value = { kind: 'hidden' }
      return
    }
    if (barLatched) {
      placement.value = { kind: 'bar' }
      return
    }
    const stage = options.stageRef.value
    const canvas = options.canvasRef.value
    if (!stage || !canvas) {
      placement.value = { kind: 'hidden' }
      return
    }
    const stageRect = stage.getBoundingClientRect()
    const canvasRect = canvas.getBoundingClientRect()
    const next = planRunHint(
      { width: stageRect.width, height: stageRect.height },
      {
        left: canvasRect.left - stageRect.left,
        top: canvasRect.top - stageRect.top,
        width: canvasRect.width,
        height: canvasRect.height,
      },
    )
    if (next.kind === 'bar') barLatched = true
    placement.value = next
  }

  function schedule(): void {
    if (typeof requestAnimationFrame !== 'function') {
      measure()
      return
    }
    if (frame) return
    frame = requestAnimationFrame(measure)
  }

  function bind(): void {
    observer?.disconnect()
    observer = null
    if (typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver(schedule)
    const stage = options.stageRef.value
    const canvas = options.canvasRef.value
    if (stage) observer.observe(stage)
    if (canvas) observer.observe(canvas)
  }

  watch(options.active, (active) => {
    if (!active) barLatched = false
    schedule()
  })

  watch([options.stageRef, options.canvasRef], () => {
    bind()
    schedule()
  })

  onMounted(() => {
    bind()
    window.addEventListener('resize', schedule)
    window.addEventListener('orientationchange', schedule)
    schedule()
  })

  onBeforeUnmount(() => {
    observer?.disconnect()
    observer = null
    if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
    window.removeEventListener('resize', schedule)
    window.removeEventListener('orientationchange', schedule)
  })

  return placement
}
