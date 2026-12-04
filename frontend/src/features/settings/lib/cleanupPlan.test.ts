import { describe, expect, it } from 'vitest'

import type { CleanupSelectedResult } from '@/api/settings'

import {
  buildStorageBreakdown,
  cleanupConfirmText,
  CLEANUP_ITEMS,
  describeCleanupDetail,
  describeCleanupResult,
  estimateNote,
  estimateOf,
  selectedLabels,
  summarizeSelection,
} from './cleanupPlan'

const STATS = {
  db_size: 2_000_000,
  db_free_bytes: 500_000,
  artifacts_size: 3_000_000,
  reports_size: 1_000_000,
  diag_size: 400_000,
  log_size: 100_000,
  other_size: 500_000,
  data_dir_size: 7_000_000,
  scripts_dir_size: 1_000_000,
  trash_scripts: 2,
  trash_scripts_size: 200_000,
  runs: 12,
  artifacts: 30,
  oldest_run_at: null,
  retention_days: 30,
}

const ZERO_STATS = {
  db_size: 0,
  artifacts_size: 0,
  runs: 0,
  artifacts: 0,
  oldest_run_at: null,
  retention_days: 30,
}

describe('cleanupPlan 存储统计', () => {
  it('按大类分组：脚本 / 运行产物 / 日志与诊断 / 数据库 / 其他', () => {
    const breakdown = buildStorageBreakdown(STATS)
    expect(breakdown.groups.map((group) => group.id)).toEqual([
      'scripts',
      'runs',
      'logs',
      'database',
      'other',
    ])
    expect(breakdown.total).toBe(8_000_000)
    const byId = Object.fromEntries(breakdown.groups.map((group) => [group.id, group]))
    expect(byId.scripts.size).toBe(1_000_000)
    expect(byId.scripts.percent).toBe(12.5)
    expect(byId.scripts.note).toContain('2 个')
    expect(byId.scripts.items.map((item) => item.id)).toEqual(['script-list', 'script-trash'])
    expect(byId.runs.size).toBe(4_000_000)
    expect(byId.runs.items.map((item) => item.size)).toEqual([3_000_000, 1_000_000])
    expect(byId.logs.size).toBe(500_000)
    expect(byId.database.size).toBe(2_000_000)
    expect(byId.database.note).toContain('可回收')
    expect(byId.other.size).toBe(500_000)
    // 占比之和 ≈ 100（四舍五入到 0.1）
    const sum = breakdown.groups.reduce((acc, group) => acc + group.percent, 0)
    expect(Math.abs(sum - 100)).toBeLessThanOrEqual(0.2)
  })

  it('全 0 / 缺字段时 total=0、占比 0，不产生 NaN', () => {
    const breakdown = buildStorageBreakdown(ZERO_STATS)
    expect(breakdown.total).toBe(0)
    for (const group of breakdown.groups) {
      expect(group.size).toBe(0)
      expect(group.percent).toBe(0)
      expect(Number.isNaN(group.percent)).toBe(false)
    }
  })
})

describe('cleanupPlan 清理科目', () => {
  it('六个科目顺序固定且 id 唯一；可释放估算按 stats 映射', () => {
    expect(CLEANUP_ITEMS.map((item) => item.id)).toEqual([
      'expired_runs',
      'orphan_files',
      'diag_logs',
      'runtime_log',
      'vacuum',
      'script_trash',
    ])
    expect(CLEANUP_ITEMS.every((item) => item.group.length > 0)).toBe(true)
    expect(new Set(CLEANUP_ITEMS.map((item) => item.id)).size).toBe(6)
    for (const item of CLEANUP_ITEMS) expect(item.riskLabel.length).toBeGreaterThan(0)

    expect(estimateOf('diag_logs', STATS)).toBe(400_000)
    expect(estimateOf('runtime_log', STATS)).toBe(100_000)
    expect(estimateOf('vacuum', STATS)).toBe(500_000)
    // 这三项只能靠 dry_run 估算
    expect(estimateOf('expired_runs', STATS)).toBeNull()
    expect(estimateOf('orphan_files', STATS)).toBeNull()
    // 回收站脚本的占用现在可以直接从 stats 估算
    expect(estimateOf('script_trash', STATS)).toBe(200_000)
    expect(estimateNote('expired_runs', STATS)).toBe('按保留天数')
    expect(estimateNote('orphan_files', STATS)).toBe('预览时估算')
    expect(estimateOf('vacuum', undefined)).toBeNull()
  })

  it('选择汇总区分「可直接估算」与「需预览」', () => {
    expect(summarizeSelection([], STATS)).toMatchObject({ count: 0, knownBytes: 0, text: '选择要清理的科目' })
    expect(summarizeSelection(['diag_logs', 'vacuum'], STATS)).toMatchObject({
      count: 2,
      knownBytes: 900_000,
      unknownCount: 0,
    })
    const mixed = summarizeSelection(['expired_runs', 'diag_logs'], STATS)
    expect(mixed.unknownCount).toBe(1)
    expect(mixed.text).toContain('需预览估算')
    expect(selectedLabels(['script_trash', 'expired_runs'])).toEqual(['过期运行与产物', '脚本回收站'])
  })

  it('确认文案列出科目，含不可恢复科目时补充说明', () => {
    const text = cleanupConfirmText(['expired_runs', 'diag_logs'], STATS)
    expect(text).toContain('过期运行与产物')
    expect(text).toContain('镜像诊断日志')
    expect(text).toContain('不可撤销')
    expect(text).toContain('不可恢复')
    expect(cleanupConfirmText(['vacuum'], STATS)).not.toContain('不可恢复')
  })
})

describe('cleanupPlan 执行结果', () => {
  it('逐项明细文案按科目取不同字段（dry_run 用命中数）', () => {
    expect(
      describeCleanupDetail('expired_runs', { dry_run: true, runs_matched: 3, artifacts_matched: 5, files_deleted: 5 }),
    ).toBe('命中运行 3 条 · 产物 5 个 · 文件 5 个')
    expect(
      describeCleanupDetail('expired_runs', { dry_run: false, runs_deleted: 3, artifacts_deleted: 5, files_deleted: 5 }),
    ).toBe('删除运行 3 条 · 产物 5 个 · 文件 5 个')
    expect(describeCleanupDetail('orphan_files', { report_files: 1, artifact_files: 2 })).toBe(
      '无主报告 1 个 · 无主产物 2 个',
    )
    expect(describeCleanupDetail('script_trash', { scripts: 4, failed: [{}] })).toContain('跳过 1 个')
  })

  it('结果清单成功项在前、失败项在后，失败项带后端 message', () => {
    const result: CleanupSelectedResult = {
      dry_run: false,
      retention_days: 30,
      items: [
        { item: 'diag_logs', ok: true, freed_bytes: 1234, detail: { files: 2 } },
        { item: 'vacuum', ok: true, freed_bytes: 5000, detail: { before_bytes: 9000, after_bytes: 4000 } },
      ],
      failed: [{ item: 'script_trash', code: 'CONFLICT', message: '脚本正被引用' }],
      freed_bytes: 6234,
      estimated_bytes: 0,
    }
    const rows = describeCleanupResult(result)
    expect(rows.map((row) => row.item)).toEqual(['diag_logs', 'vacuum', 'script_trash'])
    expect(rows[0].label).toBe('镜像诊断日志')
    expect(rows[0].ok).toBe(true)
    expect(rows[2].ok).toBe(false)
    expect(rows[2].text).toBe('脚本正被引用')
  })
})