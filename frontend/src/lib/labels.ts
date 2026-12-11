// 中英文双语标签统一格式：`英文（中文）`，全角括号、括号前后不留空格。
// 任一侧为空时只返回另一侧，避免出现「text（）」或「（文本）」这种空括注。
export function bilingual(en: string, zh: string): string {
  const english = String(en ?? '').trim()
  const chinese = String(zh ?? '').trim()
  if (!chinese) return english
  if (!english) return chinese
  return `${english}（${chinese}）`
}
