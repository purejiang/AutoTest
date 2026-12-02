// Android resource-id 规范化：元素身份只保留本地 ID，宿主包不参与匹配。
// android:id/... 保留系统命名空间，避免和 App 自己的同名 ID 混淆。
// 与后端 backend/app/android/resource_id.py 完全一致。

export function canonicalResourceId(value: string | null | undefined): string {
  const text = String(value ?? '').trim()
  if (!text) return ''
  if (text.startsWith('android:id/')) return text
  if (text.includes(':id/')) {
    const [pkg, local] = text.split(':id/')
    return pkg === 'android' ? text : (local ?? '')
  }
  if (text.startsWith('id/')) return text.slice(3)
  if (text.includes('/')) return text.split('/').pop() ?? ''
  return text
}

export function resourceIdMatches(
  nodeValue: string | null | undefined,
  wanted: string | null | undefined,
): boolean {
  const node = String(nodeValue ?? '').trim()
  const target = String(wanted ?? '').trim()
  if (!node || !target) return false
  return canonicalResourceId(node) === canonicalResourceId(target)
}
