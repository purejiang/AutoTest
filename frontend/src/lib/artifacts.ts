// 产物展示工具：运行详情/监控里的名称、图片判断、按节点分组。
// URL 解析仍由 lib/format 的 artifactHref 负责，避免两套直链规则。
import type { Artifact } from '@/types/api'
import { artifactHref } from '@/lib/format'

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i

export function artifactDisplayName(artifact: Artifact): string {
  return artifact.name || artifact.path.split(/[\\/]/).pop() || String(artifact.id)
}

export function isImageArtifact(artifact: Artifact): boolean {
  const href = artifactHref(artifact)
  return artifact.kind === 'screenshot' || Boolean(href && IMAGE_EXT_RE.test(href))
}

export function groupArtifactsByStep(artifacts: Artifact[]): Map<number, Artifact[]> {
  const map = new Map<number, Artifact[]>()
  for (const artifact of artifacts) {
    if (artifact.step_result_id === null || artifact.step_result_id === undefined) continue
    const list = map.get(artifact.step_result_id) ?? []
    list.push(artifact)
    map.set(artifact.step_result_id, list)
  }
  return map
}

/** 可在当前页用蒙版查看的截图（排除没有直链的）。 */
export function artifactPreviewItems(
  artifacts: Artifact[],
): Array<{ artifact: Artifact; href: string }> {
  return artifacts
    .filter(isImageArtifact)
    .map((artifact) => ({ artifact, href: artifactHref(artifact) }))
    .filter((item): item is { artifact: Artifact; href: string } => Boolean(item.href))
}
