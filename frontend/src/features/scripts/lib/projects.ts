// 项目（脚本归属）的纯逻辑：配色、分组、筛选值；不依赖 Vue，便于单测。
import type { Tone } from '@/lib/format'
import type { Project, Script, ScriptFacets } from '@/types/api'

import { UNASSIGNED_PROJECT } from '@/api/scripts'

export { UNASSIGNED_PROJECT }

/** 项目筛选值：'all' = 全部；UNASSIGNED_PROJECT = 未归类；其余为项目 id。 */
export type ProjectFilter = 'all' | typeof UNASSIGNED_PROJECT | string

/** 启停筛选值（与列表接口的 enabled 参数一致）。 */
export type EnabledFilter = 'all' | 'true' | 'false'

/** 后端允许的项目颜色（StatusTag tone）；红色保留给失败语义。 */
export const PROJECT_TONES: readonly Tone[] = ['blue', 'green', 'violet', 'amber', 'cyan', 'gray']

/** 项目颜色的下拉选项；'' = 自动配色。 */
export const PROJECT_COLOR_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: '自动' },
  { value: 'blue', label: '蓝' },
  { value: 'green', label: '绿' },
  { value: 'violet', label: '紫' },
  { value: 'amber', label: '琥珀' },
  { value: 'cyan', label: '青' },
  { value: 'gray', label: '灰' },
]

/**
 * 项目的展示色：显式 color 优先；否则按 id 稳定散列到色板（同名/同 id 永远同色）。
 * 不在色板里的 color（手改注册表）按自动配色处理。
 */
export function projectTone(project: { id: string; color?: string | null } | null | undefined): Tone {
  const color = String(project?.color || '')
  if ((PROJECT_TONES as readonly string[]).includes(color)) return color as Tone
  if (!project) return 'gray'
  let hash = 0
  for (const char of project.id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return PROJECT_TONES[hash % PROJECT_TONES.length]!
}

/** 未归类的展示名。 */
export const UNASSIGNED_LABEL = '未归类'

/** 脚本的「有效」项目 id：指向已不存在项目的（手改/删项目未迁移）按未归类处理。 */
export function effectiveProjectId(
  script: Pick<Script, 'project_id'>,
  knownIds: ReadonlySet<string>,
): string | null {
  const id = script.project_id ?? null
  if (!id) return null
  return knownIds.has(id) ? id : null
}

export interface ScriptProjectGroup {
  projectId: string | null
  name: string
  tone: Tone
  scripts: Script[]
}

/**
 * 按项目分组（保持各组内脚本的传入顺序）：
 * 项目按注册表顺序（后端已按名称排序）在前，未归类（含指向已不存在项目的）永远最后且只在非空时出现。
 */
export function groupByProject(
  scripts: readonly Script[],
  projects: readonly Project[],
): ScriptProjectGroup[] {
  const known = new Map(projects.map((project) => [project.id, project]))
  const buckets = new Map<string | null, Script[]>()
  for (const project of projects) buckets.set(project.id, [])
  for (const script of scripts) {
    const key = effectiveProjectId(script, new Set(known.keys()))
    const list = buckets.get(key)
    if (list) list.push(script)
    else buckets.set(key, [script])
  }
  const groups: ScriptProjectGroup[] = []
  for (const project of projects) {
    const members = buckets.get(project.id) ?? []
    if (members.length === 0) continue
    groups.push({ projectId: project.id, name: project.name, tone: projectTone(project), scripts: members })
  }
  const unassigned = buckets.get(null) ?? []
  if (unassigned.length > 0) {
    groups.push({ projectId: null, name: UNASSIGNED_LABEL, tone: 'gray', scripts: unassigned })
  }
  return groups
}

/** facets.projects 里某项目的计数（未传 / 缺失时为 0）。 */
export function facetProjectCounts(facets: ScriptFacets | null | undefined): Map<string | null, number> {
  const counts = new Map<string | null, number>()
  for (const item of facets?.projects ?? []) counts.set(item.project_id, item.count)
  return counts
}

/** 禁用脚本的提示文案：带原因时给原因，否则一句话说明怎么恢复。 */
export function disabledHint(script: Pick<Script, 'disabled_reason'>): string {
  const reason = String(script.disabled_reason || '').trim()
  return reason ? `已禁用：${reason}` : '已禁用：不会出现在选择器里，也不能运行'
}

const LAST_PROJECT_KEY = 'autotest.lastProject.v1'

/** 记住上次选择的项目（新建 / 转脚本的默认归属）；localStorage 不可用时静默。 */
export function readLastProject(): string | null {
  try {
    const value = window.localStorage.getItem(LAST_PROJECT_KEY)
    return value && value !== UNASSIGNED_PROJECT ? value : null
  } catch {
    return null
  }
}

export function writeLastProject(projectId: string | null): void {
  try {
    if (projectId) window.localStorage.setItem(LAST_PROJECT_KEY, projectId)
    else window.localStorage.removeItem(LAST_PROJECT_KEY)
  } catch {
    // 无痕模式 / 禁用存储：忽略
  }
}
