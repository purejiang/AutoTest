// 采样桶边界：相邻采样点的中点，桶之间不重叠。

export function isoToMs(value?: string | null): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

export function msToIso(ms: number): string {
  return new Date(ms).toISOString()
}

/** 生成有序且不重叠的桶边界 [startMs, ..., endMs]。 */
export function buildBoundaries(
  sampleMs: Array<number | null | undefined>,
  startMs: number,
  endMs: number,
): number[] {
  const lo = Math.min(startMs, endMs)
  const hi = Math.max(startMs, endMs)
  const samples = Array.from(
    new Set(
      sampleMs
        .filter((at): at is number => typeof at === 'number' && Number.isFinite(at) && at > lo && at < hi)
        .map((at) => Math.round(at)),
    ),
  ).sort((a, b) => a - b)
  const mids = samples.slice(0, -1).map((at, index) => Math.floor((at + samples[index + 1]) / 2))
  return Array.from(new Set([lo, ...mids.filter((at) => at > lo && at < hi), hi])).sort((a, b) => a - b)
}

/** 找到 atMs 所在桶的 [start, end)（半开区间）。 */
export function findBucket(
  boundaries: number[],
  atMs: number,
): { start: number; end: number } | null {
  if (boundaries.length < 2) return null
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    if (atMs >= boundaries[i] && atMs < boundaries[i + 1]) {
      return { start: boundaries[i], end: boundaries[i + 1] }
    }
  }
  if (atMs === boundaries[boundaries.length - 1]) {
    return { start: boundaries[boundaries.length - 2], end: boundaries[boundaries.length - 1] }
  }
  return null
}

export function bucketFromSamples(
  sampleMs: Array<number | null | undefined>,
  atMs: number,
  runStartMs: number,
  runEndMs: number,
): { start: number; end: number } | null {
  return findBucket(buildBoundaries(sampleMs, runStartMs, runEndMs), atMs)
}
