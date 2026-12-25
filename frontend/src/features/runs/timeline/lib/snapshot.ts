// 设备快照字段展示：中文标签 + 单位格式化；未知字段一并保留，避免后端新增信息被静默丢弃。
import { formatBytes } from '@/lib/format'

import type { TimelineDeviceSnapshot } from '../types'

export interface SnapshotField {
  label: string
  value: string
}

export interface SnapshotGroup {
  title: string
  fields: SnapshotField[]
}

interface FieldSpec {
  key: string
  label: string
  format?: (value: unknown) => string
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function plainText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—'
  if (Array.isArray(value)) return value.map((item) => plainText(item)).join('、')
  if (isRecordLike(value)) return JSON.stringify(value)
  return String(value)
}

function kbText(value: unknown): string {
  const number = Number(value)
  return Number.isFinite(number) ? formatBytes(number * 1024) : plainText(value)
}

function pctText(value: unknown): string {
  const number = Number(value)
  return Number.isFinite(number) ? `${Math.round(number * 10) / 10}%` : plainText(value)
}

function tempText(value: unknown): string {
  const number = Number(value)
  return Number.isFinite(number) ? `${number.toFixed(1)} ℃` : plainText(value)
}

function chargingText(value: unknown): string {
  if (value === true) return '充电中'
  if (value === false) return '未充电'
  return plainText(value)
}

function onOffText(value: unknown): string {
  if (value === true) return '开启'
  if (value === false) return '关闭'
  return plainText(value)
}

function networkTypeText(value: unknown): string {
  const map: Record<string, string> = {
    wifi: 'Wi-Fi',
    mobile: '移动网络',
    ethernet: '以太网',
    vpn: 'VPN',
    other: '其他',
    none: '无',
  }
  const key = String(value ?? '')
  return map[key] ?? plainText(value)
}

function proxyText(value: unknown): string {
  if (value === null || value === undefined || value === '' || value === 'none') return '无'
  return plainText(value)
}

function buildFields(source: unknown, specs: FieldSpec[]): SnapshotField[] {
  if (!isRecordLike(source)) return []
  const fields: SnapshotField[] = []
  const known = new Set<string>()
  for (const spec of specs) {
    known.add(spec.key)
    if (!(spec.key in source)) continue
    const raw = source[spec.key]
    fields.push({ label: spec.label, value: spec.format ? spec.format(raw) : plainText(raw) })
  }
  for (const [key, raw] of Object.entries(source)) {
    if (known.has(key)) continue
    fields.push({ label: key, value: plainText(raw) })
  }
  return fields
}

const DEVICE_SPECS: FieldSpec[] = [
  { key: 'model', label: '设备型号' },
  { key: 'android', label: 'Android 版本' },
  { key: 'sdk', label: 'SDK 版本' },
  { key: 'brand', label: '品牌' },
  { key: 'abi', label: 'CPU 架构' },
  { key: 'resolution', label: '分辨率' },
]
const APP_SPECS: FieldSpec[] = [
  { key: 'package', label: '前台包名' },
  { key: 'pss_kb', label: 'PSS 内存', format: kbText },
  { key: 'rss_kb', label: 'RSS 内存', format: kbText },
  { key: 'fps', label: '当前帧率' },
  { key: 'fps_avg', label: '平均帧率' },
]
const BATTERY_SPECS: FieldSpec[] = [
  { key: 'level', label: '电量', format: pctText },
  { key: 'charging', label: '充电状态', format: chargingText },
  { key: 'temperature_c', label: '电池温度', format: tempText },
]
const STORAGE_SPECS: FieldSpec[] = [
  { key: 'use_pct', label: '使用率', format: pctText },
  { key: 'free_kb', label: '可用空间', format: kbText },
  { key: 'total_kb', label: '总容量', format: kbText },
]
const NETWORK_SPECS: FieldSpec[] = [
  { key: 'type', label: '网络类型', format: networkTypeText },
  { key: 'airplane', label: '飞行模式', format: onOffText },
  { key: 'proxy', label: '代理', format: proxyText },
]

export function buildSnapshotGroups(snapshot: TimelineDeviceSnapshot | null): SnapshotGroup[] {
  if (!snapshot) return []
  const groups: SnapshotGroup[] = [
    { title: '应用', fields: buildFields(snapshot.app, APP_SPECS) },
    { title: '电池', fields: buildFields(snapshot.battery, BATTERY_SPECS) },
    { title: '网络', fields: buildFields(snapshot.network, NETWORK_SPECS) },
    { title: '存储', fields: buildFields(snapshot.storage, STORAGE_SPECS) },
    { title: '设备', fields: buildFields(snapshot.device, DEVICE_SPECS) },
  ]
  return groups.filter((group) => group.fields.length > 0)
}
