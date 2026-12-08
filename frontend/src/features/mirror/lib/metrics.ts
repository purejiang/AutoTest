// 镜像指标展示格式（纯函数，单测覆盖）。

/** HUD 延迟：无值/未出帧显示 —；小于 10ms 保留一位小数，避免被取整成 0。 */
export function formatLatencyMs(ms?: number | null): string {
  const value = Number(ms)
  if (!Number.isFinite(value) || value <= 0) return '— ms'
  if (value < 10) return `${value.toFixed(1)} ms`
  return `${Math.round(value)} ms`
}
