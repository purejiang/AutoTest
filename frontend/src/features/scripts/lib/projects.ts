// 项目（脚本归属）的纯逻辑：分组、筛选值、上次项目记忆；不依赖 Vue，便于单测。
// 展示形态：项目是「容器」信息，用中性 chip（components/ProjectChip.vue）而不是彩色 tag——
// 颜色只留给类型 / 状态，项目名本身已经唯一，不需要靠颜色区分。
import type { Project, Script, ScriptFacets } from '@/types/api'

import { UNASSIGNED_PROJECT } from '@/api/scripts'

export { UNASSIGNED_PROJECT }

/** 项目筛选值：'all' = 全部；UNASSIGNED_PROJECT = 未归类；其余为项目 id。 */
export type ProjectFilter = 'all' | typeof UNASSIGNED_PROJECT | string

/** 启停筛选值（与列表接口的 enabled 参数一致）。 */
export type EnabledFilter = 'all' | 'true' | 'false'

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
  const known = new Set(projects.map((project) => project.id))
  const buckets = new Map<string | null, Script[]>()
  for (const project of projects) buckets.set(project.id, [])
  for (const script of scripts) {
    const key = effectiveProjectId(script, known)
    const list = buckets.get(key)
    if (list) list.push(script)
    else buckets.set(key, [script])
  }
  const groups: ScriptProjectGroup[] = []
  for (const project of projects) {
    const members = buckets.get(project.id) ?? []
    if (members.length === 0) continue
    groups.push({ projectId: project.id, name: project.name, scripts: members })
  }
  const unassigned = buckets.get(null) ?? []
  if (unassigned.length > 0) {
    groups.push({ projectId: null, name: UNASSIGNED_LABEL, scripts: unassigned })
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
