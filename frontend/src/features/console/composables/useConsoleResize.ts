// 控制台三栏可拖动宽度：左右栏各自独立记忆（localStorage），中间镜像台自适应；
// 拖拽/方向键调整时按容器宽度夹取，保证镜像台至少保留 CONSOLE_STAGE_MIN。
import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

import {
  CONSOLE_WIDTH_STORAGE_KEYS,
  clampWidth,
  defaultConsoleWidths,
  leftWidthLimits,
  parseStoredWidth,
  rightWidthLimits,
} from '../lib/consoleLayout'

type ResizeSide = 'left' | 'right'

interface DragState {
  side: ResizeSide
  pointerId: number
  startX: number
  startWidth: number
}

function readStoredWidth(key: string): number | null {
  try {
    return parseStoredWidth(window.localStorage.getItem(key))
  } catch {
    return null
  }
}

function writeStoredWidth(key: string, value: number | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, String(value))
  } catch {
    // 隐私模式 / 禁用 storage：仅本次会话生效
  }
}

function readCompact(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(max-width: 1080px)').matches
}

function readCssDefaults(grid: HTMLElement | null): { left: number; right: number } {
  const host = grid?.parentElement ?? null
  if (host && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(host)
    const left = parseFloat(style.getPropertyValue('--console-left'))
    const right = parseFloat(style.getPropertyValue('--console-right'))
    if (Number.isFinite(left) && left > 0 && Number.isFinite(right) && right > 0) {
      return { left, right }
    }
  }
  return defaultConsoleWidths(typeof window !== 'undefined' ? window.innerWidth : 1440)
}

export function useConsoleResize(gridRef: Ref<HTMLElement | null>) {
  const leftWidth = ref<number | null>(readStoredWidth(CONSOLE_WIDTH_STORAGE_KEYS.left))
  const rightWidth = ref<number | null>(readStoredWidth(CONSOLE_WIDTH_STORAGE_KEYS.right))
  const resizing = ref<ResizeSide | null>(null)
  const compact = ref(readCompact())
  const containerWidth = ref(0)
  const defaults = ref(readCssDefaults(gridRef.value))

  let drag: DragState | null = null
  let observer: ResizeObserver | null = null
  let previousBodyCursor = ''
  let previousBodyUserSelect = ''

  // 始终用夹取后的值输出 CSS 变量：窗口缩小后不会把中间镜像台挤成 0；保留用户原始偏好不覆盖。
  // 先算左栏（右栏取原始值/默认值），再算右栏（用夹取后的左栏），保证总和始终给镜像台留出空间且无循环依赖。
  const appliedLeft = computed<number | null>(() => {
    if (leftWidth.value === null) return null
    const right = rightWidth.value ?? defaults.value.right
    return clampWidth(leftWidth.value, leftWidthLimits(containerWidth.value, right))
  })
  const appliedRight = computed<number | null>(() => {
    if (rightWidth.value === null) return null
    const left = appliedLeft.value ?? defaults.value.left
    return clampWidth(
      rightWidth.value,
      rightWidthLimits(containerWidth.value, left, !compact.value),
    )
  })

  const gridStyle = computed<Record<string, string>>(() => {
    const style: Record<string, string> = {}
    if (appliedLeft.value !== null) style['--console-left'] = `${appliedLeft.value}px`
    if (appliedRight.value !== null) style['--console-right'] = `${appliedRight.value}px`
    return style
  })

  function currentLeft(): number {
    return appliedLeft.value ?? defaults.value.left
  }

  function currentRight(): number {
    return appliedRight.value ?? defaults.value.right
  }

  function refresh(): void {
    compact.value = readCompact()
    defaults.value = readCssDefaults(gridRef.value)
    const element = gridRef.value
    const rectWidth = element?.getBoundingClientRect?.().width ?? 0
    const clientWidth = element?.clientWidth ?? 0
    containerWidth.value = Math.max(rectWidth, clientWidth)
  }

  function lockDocument(): void {
    if (typeof document === 'undefined' || !document.body) return
    previousBodyCursor = document.body.style.cursor
    previousBodyUserSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  function unlockDocument(): void {
    if (typeof document === 'undefined' || !document.body) return
    document.body.style.cursor = previousBodyCursor
    document.body.style.userSelect = previousBodyUserSelect
  }

  function startDrag(side: ResizeSide, event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (side === 'left' && compact.value) return
    event.preventDefault()
    refresh()
    drag = {
      side,
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: side === 'left' ? currentLeft() : currentRight(),
    }
    resizing.value = side
    lockDocument()
    const target = event.currentTarget as HTMLElement | null
    try {
      target?.setPointerCapture?.(event.pointerId)
    } catch {
      /* 指针捕获不可用时仍可通过元素自身事件拖动 */
    }
  }

  function onDragMove(event: PointerEvent): void {
    if (!drag || event.pointerId !== drag.pointerId) return
    const delta = event.clientX - drag.startX
    if (drag.side === 'left') {
      const limits = leftWidthLimits(containerWidth.value, currentRight())
      leftWidth.value = clampWidth(drag.startWidth + delta, limits)
    } else {
      const limits = rightWidthLimits(containerWidth.value, currentLeft(), !compact.value)
      rightWidth.value = clampWidth(drag.startWidth - delta, limits)
    }
  }

  function persist(): void {
    writeStoredWidth(CONSOLE_WIDTH_STORAGE_KEYS.left, leftWidth.value)
    writeStoredWidth(CONSOLE_WIDTH_STORAGE_KEYS.right, rightWidth.value)
  }

  function endDrag(event?: Event): void {
    if (!drag) return
    if (event && 'pointerId' in event && (event as PointerEvent).pointerId !== drag.pointerId) return
    const pointerId = drag.pointerId
    drag = null
    resizing.value = null
    unlockDocument()
    const target = event?.currentTarget as HTMLElement | null
    try {
      target?.releasePointerCapture?.(pointerId)
    } catch {
      /* noop */
    }
    persist()
  }

  function resetWidth(side: ResizeSide): void {
    if (side === 'left') leftWidth.value = null
    else rightWidth.value = null
    persist()
  }

  function onResizerKeydown(side: ResizeSide, event: KeyboardEvent): void {
    const step = event.shiftKey ? 48 : 16
    let delta = 0
    if (event.key === 'ArrowLeft') delta = -step
    else if (event.key === 'ArrowRight') delta = step
    else return
    event.preventDefault()
    refresh()
    if (side === 'left') {
      if (compact.value) return
      const limits = leftWidthLimits(containerWidth.value, currentRight())
      leftWidth.value = clampWidth(currentLeft() + delta, limits)
    } else {
      const limits = rightWidthLimits(containerWidth.value, currentLeft(), !compact.value)
      rightWidth.value = clampWidth(currentRight() - delta, limits)
    }
    persist()
  }

  onMounted(() => {
    refresh()
    if (typeof ResizeObserver !== 'undefined' && gridRef.value) {
      observer = new ResizeObserver(() => refresh())
      observer.observe(gridRef.value)
    }
    window.addEventListener('resize', refresh)
  })

  onBeforeUnmount(() => {
    observer?.disconnect()
    observer = null
    window.removeEventListener('resize', refresh)
    if (drag) {
      drag = null
      resizing.value = null
      unlockDocument()
    }
  })

  return {
    leftWidth,
    rightWidth,
    resizing,
    gridStyle,
    startDrag,
    onDragMove,
    endDrag,
    resetWidth,
    onResizerKeydown,
  }
}
