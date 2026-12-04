// 存储统计 / 清理中心的纯逻辑（无 Vue 依赖）：
// - 把 /maintenance/stats 拆成「科目 + 大小 + 占比」；
// - 清理科目元数据、可释放估算、选择汇总、确认文案、执行结果文案。
// 组件只做渲染与请求编排，口径都在这里，便于单测。
import { formatBytes } from '@/lib/format'
import type {
  CleanupItemId,
  CleanupSelectedItemResult,
  CleanupSelectedResult,
} from '@/api/settings'

/** 面板需要的 stats 子集（后端字段可缺省，旧版本/失败时为 undefined）。 */
export interface PlanStats {
  db_size: number
  db_free_bytes?: number
  artifacts_size: number
  reports_size?: number
  diag_size?: number
  log_size?: number
  other_size?: number
  data_dir_size?: number
  scripts_dir_size?: number
  trash_scripts?: number
  trash_scripts_size?: number
  runs: number
  artifacts: number
  oldest_run_at: string | null
  retention_days: number
}

// ---------------------------------------------------------------- 存储统计（按大类分组）

/** 大类下的子项（如「运行产物」下的产物/报告）；没有子项的大类为空数组。 */
export interface StorageItem {
  id: string
  label: string
  size: number
}

export type StorageGroupId = 'scripts' | 'runs' | 'logs' | 'database' | 'other'

export interface StorageGroup {
  id: StorageGroupId
  label: string
  size: number
  /** 0–100，保留一位小数。 */
  percent: number
  /** 副标：数据库可回收、脚本回收站数量等。 */
  note: string | null
  items: StorageItem[]
}

export interface StorageBreakdown {
  groups: StorageGroup[]
  /** 数据目录 + 脚本目录的总占用（占比分母）。 */
  total: number
}

function safeNumber(value: unknown): number {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : 0
}

function percentOf(size: number, total: number): number {
  if (total <= 0) return 0
  return Math.round((size / total) * 1000) / 10
}

/**
 * 按大类拆存储占用（用户视角）：
 * - 脚本：脚本列表 + 回收站（脚本目录整体）
 * - 运行产物：运行产物文件 + 运行报告
 * - 日志与诊断：运行日志 + 镜像诊断日志
 * - 数据库：SQLite（db + WAL + shm）
 * - 其他：data_dir 里未归类杂项（配置/变量等）
 */
export function buildStorageBreakdown(stats: PlanStats): StorageBreakdown {
  const scriptsTotal = safeNumber(stats.scripts_dir_size)
  const trashSize = safeNumber(stats.trash_scripts_size)
  const scriptsActive = Math.max(0, scriptsTotal - trashSize)
  const artifacts = safeNumber(stats.artifacts_size)
  const reports = safeNumber(stats.reports_size)
  const diag = safeNumber(stats.diag_size)
  const log = safeNumber(stats.log_size)
  const db = safeNumber(stats.db_size)
  const other = safeNumber(stats.other_size)
  const total = scriptsTotal + artifacts + reports + diag + log + db + other

  const groups: StorageGroup[] = [
    {
      id: 'scripts',
      label: '脚本',
      size: scriptsTotal,
      percent: percentOf(scriptsTotal, total),
      note: safeNumber(stats.trash_scripts) > 0 ? `回收站 ${safeNumber(stats.trash_scripts)} 个` : null,
      items: [
        { id: 'script-list', label: '脚本列表', size: scriptsActive },
        { id: 'script-trash', label: '回收站', size: trashSize },
      ],
    },
    {
      id: 'runs',
      label: '运行产物',
      size: artifacts + reports,
      percent: percentOf(artifacts + reports, total),
      note: null,
      items: [
        { id: 'run-artifacts', label: '产物文件', size: artifacts },
        { id: 'run-reports', label: '运行报告', size: reports },
      ],
    },
    {
      id: 'logs',
      label: '日志与诊断',
      size: log + diag,
      percent: percentOf(log + diag, total),
      note: null,
      items: [
        { id: 'run-log', label: '运行日志', size: log },
        { id: 'mirror-diag', label: '镜像诊断', size: diag },
      ],
    },
    {
      id: 'database',
      label: '数据库',
      size: db,
      percent: percentOf(db, total),
      note: safeNumber(stats.db_free_bytes) > 0 ? `可回收 ${formatBytes(safeNumber(stats.db_free_bytes))}` : null,
      items: [],
    },
    {
      id: 'other',
      label: '其他',
      size: other,
      percent: percentOf(other, total),
      note: '配置 / 变量等',
      items: [],
    },
  ]
  return { groups, total }
}

// ---------------------------------------------------------------- 清理科目

export type CleanupRisk = 'safe' | 'caution' | 'danger'

export type CleanupGroup = '运行产物' | '日志与诊断' | '数据库' | '脚本'

export interface CleanupItemMeta {
  id: CleanupItemId
  label: string
  desc: string
  risk: CleanupRisk
  riskLabel: string
  group: CleanupGroup
}

/** 清理科目清单（顺序即 UI 顺序；与后端 cleanup-selected 的 item id 一一对应）。 */
export const CLEANUP_ITEMS: readonly CleanupItemMeta[] = [
  {
    id: 'expired_runs',
    label: '过期运行与产物',
    desc: '按保留天数删除已结束的运行记录、产物文件与报告；进行中的任务不会被删除。',
    risk: 'danger',
    riskLabel: '不可恢复',
    group: '运行产物',
  },
  {
    id: 'orphan_files',
    label: '无主文件',
    desc: '清理 reports / artifacts 目录里数据库已无引用的文件；仍被引用的文件不会动。',
    risk: 'safe',
    riskLabel: '只删无引用',
    group: '运行产物',
  },
  {
    id: 'diag_logs',
    label: '镜像诊断日志',
    desc: 'data/diag 下的镜像性能 JSONL；只影响事后分析，不影响运行记录。',
    risk: 'safe',
    riskLabel: '可重建',
    group: '日志与诊断',
  },
  {
    id: 'runtime_log',
    label: '运行日志',
    desc: 'autotest.log 轮转一次并删除旧备份；当前日志从新文件继续记录。',
    risk: 'safe',
    riskLabel: '可重建',
    group: '日志与诊断',
  },
  {
    id: 'vacuum',
    label: '数据库整理',
    desc: 'checkpoint + VACUUM 回收 SQLite 空闲页与 WAL；执行瞬间数据库短暂不可写。',
    risk: 'caution',
    riskLabel: '短暂锁库',
    group: '数据库',
  },
  {
    id: 'script_trash',
    label: '脚本回收站',
    desc: '永久删除回收站里的脚本；仍被引用/占用的条目跳过并在结果里报告。',
    risk: 'caution',
    riskLabel: '永久删除',
    group: '脚本',
  },
]

export function cleanupItemMeta(id: CleanupItemId): CleanupItemMeta {
  return CLEANUP_ITEMS.find((item) => item.id === id) ?? CLEANUP_ITEMS[0]
}

/**
 * 按 stats 能直接算出的可释放大小（字节）。
 * 过期运行 / 无主文件 / 脚本回收站无法从 stats 精确推算，返回 null（由「预览」dry_run 估算）。
 */
export function estimateOf(
  id: CleanupItemId,
  stats: PlanStats | null | undefined,
): number | null {
  if (!stats) return null
  switch (id) {
    case 'diag_logs':
      return safeNumber(stats.diag_size)
    case 'runtime_log':
      return safeNumber(stats.log_size)
    case 'vacuum':
      return safeNumber(stats.db_free_bytes)
    case 'script_trash':
      return safeNumber(stats.trash_scripts_size)
    default:
      return null
  }
}

/** 无法给出精确大小科目时的副标（如回收站条目数）。 */
export function estimateNote(id: CleanupItemId, stats: PlanStats | null | undefined): string | null {
  if (id === 'expired_runs') return '按保留天数'
  if (id === 'orphan_files') return '预览时估算'
  return null
}

export interface SelectionSummary {
  count: number
  /** stats 可直接推算的字节（不含需预览的科目）。 */
  knownBytes: number
  /** 需要 dry_run 才能估算的项目数。 */
  unknownCount: number
  /** 底部汇总文案（不含「已选 N 项」前缀）。 */
  text: string
}

/** 选择汇总：「已选 N 项 · 预计释放 X（+ N 项需预览估算）」。 */
export function summarizeSelection(
  items: readonly CleanupItemId[],
  stats: PlanStats | null | undefined,
): SelectionSummary {
  const count = items.length
  if (count === 0) return { count: 0, knownBytes: 0, unknownCount: 0, text: '选择要清理的科目' }
  let knownBytes = 0
  let unknownCount = 0
  for (const id of items) {
    const estimate = estimateOf(id, stats)
    if (estimate === null) unknownCount += 1
    else knownBytes += estimate
  }
  const parts: string[] = []
  if (knownBytes > 0) parts.push(`预计释放 ${formatBytes(knownBytes)}`)
  if (unknownCount > 0) {
    parts.push(knownBytes > 0 ? `另 ${unknownCount} 项需预览估算` : `${unknownCount} 项需预览估算`)
  }
  return { count, knownBytes, unknownCount, text: parts.join(' · ') || '预计释放 —' }
}

/** 按清单顺序返回选中科目的显示名（确认弹窗/结果用）。 */
export function selectedLabels(items: readonly CleanupItemId[]): string[] {
  return CLEANUP_ITEMS.filter((item) => items.includes(item.id)).map((item) => item.label)
}

/** 「清理选中项」二次确认文案：列出科目 + 不可恢复说明 + 预计释放。 */
export function cleanupConfirmText(
  items: readonly CleanupItemId[],
  stats: PlanStats | null | undefined,
): string {
  const labels = selectedLabels(items)
  const summary = summarizeSelection(items, stats)
  const destructive = items.some((id) => id === 'expired_runs' || id === 'script_trash')
  const estimate =
    summary.knownBytes > 0
      ? `按当前统计预计释放 ${formatBytes(summary.knownBytes)}（可用「预览」校正）。`
      : '预计释放量以「预览」结果为准。'
  const risky = destructive ? '过期运行与回收站脚本删除后不可恢复。' : ''
  return `将清理 ${labels.length} 项：${labels.join('、')}。${estimate}${risky}此操作不可撤销。`
}

// ---------------------------------------------------------------- 执行结果

function num(detail: Record<string, unknown>, key: string): number {
  return safeNumber(detail[key])
}

/** 单项执行明细文案（来自后端 detail，字段随科目不同）。 */
export function describeCleanupDetail(id: string, detail: Record<string, unknown>): string {
  const dry = detail.dry_run === true
  switch (id) {
    case 'expired_runs': {
      if (dry) {
        return `命中运行 ${num(detail, 'runs_matched')} 条 · 产物 ${num(detail, 'artifacts_matched')} 个 · 文件 ${num(detail, 'files_deleted')} 个`
      }
      return `删除运行 ${num(detail, 'runs_deleted')} 条 · 产物 ${num(detail, 'artifacts_deleted')} 个 · 文件 ${num(detail, 'files_deleted')} 个`
    }
    case 'orphan_files':
      return `无主报告 ${num(detail, 'report_files')} 个 · 无主产物 ${num(detail, 'artifact_files')} 个`
    case 'vacuum':
      return `数据库 ${formatBytes(num(detail, 'before_bytes'))} → ${formatBytes(num(detail, 'after_bytes'))}`
    case 'diag_logs':
      return `诊断日志 ${num(detail, 'files')} 个文件`
    case 'runtime_log':
      return `日志 ${num(detail, 'files')} 个文件`
    case 'script_trash': {
      const failed = Array.isArray(detail.failed) ? detail.failed.length : 0
      return `脚本 ${num(detail, 'scripts')} 个${failed > 0 ? ` · 跳过 ${failed} 个（被引用/占用）` : ''}`
    }
    default:
      return ''
  }
}

export interface CleanupResultRow {
  item: string
  label: string
  ok: boolean
  freedBytes: number
  /** 单行说明：成功看明细，失败看错误信息。 */
  text: string
}

/** 把 cleanup-selected 的响应摊平成结果清单（成功项在前、失败项在后）。 */
export function describeCleanupResult(result: CleanupSelectedResult): CleanupResultRow[] {
  const rows: CleanupResultRow[] = result.items.map(
    (item: CleanupSelectedItemResult) => ({
      item: item.item,
      label: cleanupItemMeta(item.item).label,
      ok: item.ok,
      freedBytes: item.freed_bytes,
      text: describeCleanupDetail(item.item, item.detail),
    }),
  )
  for (const failure of result.failed) {
    rows.push({
      item: failure.item,
      label: cleanupItemMeta(failure.item as CleanupItemId).label,
      ok: false,
      freedBytes: 0,
      text: failure.message,
    })
  }
  return rows
}
