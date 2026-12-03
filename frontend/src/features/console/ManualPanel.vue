<script setup lang="ts">
// 手动控制（v0.3 mockup）：单列分区「文本输入 / 应用操作 / 设备工具 / 设备信息」，
// 不再用 5 个 tab。视频录制 / 镜像录制入口收进「设备工具」，点击后从右侧抽屉打开；
// 设备操作（返回/桌面/最近/截图…）唯一入口是镜像右侧动作条，这里不再重复。
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { useDeviceAppAction, useDeviceApps, useDeviceInfo, useDeviceShell, useDeviceText, useMirrorStatus } from '@/api/devices'
import type { Device } from '@/types/api'
import { prettyJson } from '@/lib/format'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'
import MirrorVideoRecorder from '@/features/mirror/components/MirrorVideoRecorder.vue'
import RecordingBar from '@/features/mirror/components/RecordingBar.vue'

const props = withDefaults(
  defineProps<{
    serial: string
    device: Device | null
    streaming: boolean
    getSource: () => HTMLCanvasElement | null
    getOverlay: () => HTMLCanvasElement | null
    /** 深链 ?manual=record / video：打开对应录制抽屉。 */
    drawerRequest?: 'video' | 'record' | null
  }>(),
  { drawerRequest: null },
)

const emit = defineEmits<{
  hierarchy: []
  logcat: []
  network: []
  refreshDevices: []
  'drawer-close': []
}>()

const router = useRouter()
const busy = computed(() => Boolean(props.device?.busy))
// 模板里直接写 {{var}} 会被 Vue 解析器当成插值，用常量渲染成提示文案。
const varToken = '{{var}}'

// ---------------------------------------------------------------- 文本输入
const text = ref('')
const clearFirst = ref(false)
const textMutation = useDeviceText(props.serial)

function sendText(): void {
  if (!text.value.trim()) {
    ElMessage.warning('请输入要发送的文本')
    return
  }
  textMutation.mutate(
    { text: text.value, clear_first: clearFirst.value },
    {
      onSuccess: () => {
        ElMessage.success('文本已发送')
        text.value = ''
      },
    },
  )
}

// ---------------------------------------------------------------- 应用操作
const packageName = ref('')
const activity = ref('')
const appKeyword = ref('')
const appResult = ref<string | null>(null)
const appMutation = useDeviceAppAction(props.serial)
const appsQuery = useDeviceApps(computed(() => props.serial), { keyword: appKeyword })
const appOptions = computed(() =>
  (appsQuery.data.value ?? []).map((app) => ({
    value: app.package,
    label: app.label ? `${app.label} · ${app.package}` : app.package,
  })),
)

function runApp(action: 'launch' | 'stop' | 'restart' | 'clear'): void {
  if (!packageName.value.trim()) {
    ElMessage.warning('请先选择或输入 package（如 com.android.settings）')
    return
  }
  if (busy.value) return
  const execute = (): void => {
    appMutation.mutate(
      {
        action,
        package: packageName.value.trim(),
        activity: action === 'launch' || action === 'restart' ? activity.value.trim() || undefined : undefined,
      },
      {
        onSuccess: (data) => {
          appResult.value = prettyJson(data)
          ElMessage.success(`${action} 已执行`)
        },
      },
    )
  }
  if (action !== 'clear') {
    execute()
    return
  }
  void ElMessageBox.confirm(
    `清除 ${packageName.value.trim()} 的应用数据？此操作不可撤销。`,
    '清除应用数据',
    { type: 'warning', confirmButtonText: '清除数据', cancelButtonText: '取消' },
  )
    .then(execute)
    .catch(() => undefined)
}

// ---------------------------------------------------------------- 设备信息
const infoQuery = useDeviceInfo(computed(() => props.serial))
const mirrorQuery = useMirrorStatus(computed(() => props.serial))
const info = computed<Device | null>(() => infoQuery.data.value ?? props.device)
const infoState = computed(() => {
  const device = info.value
  if (!device || device.state !== 'device') return { label: '离线', tone: 'gray' as const }
  if (device.busy) return { label: '占用中', tone: 'amber' as const }
  return { label: '正常', tone: 'green' as const }
})
const systemText = computed(() => {
  const device = info.value
  if (!device?.android_version) return '—'
  return `Android ${device.android_version}${device.sdk ? ` · SDK ${device.sdk}` : ''}`
})
const resolutionText = computed(() => {
  const device = info.value
  if (!device?.screen_width || !device?.screen_height) return '—'
  return `${device.screen_width} × ${device.screen_height}`
})
const mirrorText = computed(() => {
  const data = mirrorQuery.data.value
  if (!data) return mirrorQuery.isError.value ? '状态不可用' : '查询中…'
  if (!data.active) return '未镜像'
  return `镜像中 ${data.width ?? '?'}×${data.height ?? '?'}`
})

function refreshInfo(): void {
  void infoQuery.refetch()
  void mirrorQuery.refetch()
}

// ---------------------------------------------------------------- Shell
const shellOpen = ref(false)
const command = ref('getprop ro.product.model')
const shellOutput = ref<string | null>(null)
const shellMutation = useDeviceShell(props.serial)

function runShell(): void {
  if (!command.value.trim()) {
    ElMessage.warning('请输入 shell 命令')
    return
  }
  shellMutation.mutate(
    { command: command.value.trim(), timeout_ms: 15000 },
    {
      onSuccess: (data) => {
        shellOutput.value = prettyJson(data)
        ElMessage.success('命令已执行')
      },
    },
  )
}

// ---------------------------------------------------------------- 录制抽屉
const videoOpen = ref(false)
const recordOpen = ref(false)

watch(
  () => props.drawerRequest,
  (request) => {
    if (request === 'video') videoOpen.value = true
    else if (request === 'record') recordOpen.value = true
  },
  { immediate: true },
)

function onDrawerClosed(): void {
  emit('drawer-close')
}

function goPhysicalRecording(): void {
  void router.push('/recorder?new=physical')
}
</script>

<template>
  <div class="console-manual">
    <!-- 文本输入 -->
    <section class="console-sect">
      <div class="console-sect-head">
        <span class="console-sect-title">文本输入</span>
        <span class="spacer" />
        <span class="console-xs">支持中文</span>
      </div>
      <div class="console-text-row">
        <el-input
          v-model="text"
          size="small"
          placeholder="输入要发送到设备的文本"
          :disabled="busy"
          @keyup.enter="sendText"
        />
        <el-button
          type="primary"
          size="small"
          :loading="textMutation.isPending.value"
          :disabled="busy || !text.trim()"
          @click="sendText"
        >
          <SignalIcon name="send" :size="13" /> 发送
        </el-button>
      </div>
      <div class="console-clear-first">
        <el-checkbox v-model="clearFirst" size="small">发送前清空输入框</el-checkbox>
      </div>
      <p class="console-hint">
        聚焦镜像后可直接用键盘输入；<span class="mono accent">{{ varToken }}</span> 会按变量替换。
      </p>
    </section>

    <!-- 应用操作 -->
    <section class="console-sect">
      <div class="console-sect-title">应用操作</div>
      <el-select
        v-model="packageName"
        size="small"
        class="console-package-select"
        filterable
        remote
        allow-create
        default-first-option
        clearable
        :remote-method="(value: string) => (appKeyword = value)"
        :loading="appsQuery.isFetching.value"
        placeholder="包名 · 如 com.tencent.mm"
        style="width: 100%"
      >
        <el-option
          v-for="option in appOptions"
          :key="option.value"
          :value="option.value"
          :label="option.label"
        />
      </el-select>
      <div class="console-app-actions">
        <el-button
          type="primary"
          size="small"
          :loading="appMutation.isPending.value"
          :disabled="busy || !packageName"
          @click="runApp('launch')"
        >
          <SignalIcon name="play" :size="12" /> 启动
        </el-button>
        <el-button size="small" :disabled="busy || !packageName" @click="runApp('stop')">
          <SignalIcon name="stop" :size="12" /> 停止
        </el-button>
        <el-button size="small" :disabled="busy || !packageName" @click="runApp('restart')">
          <SignalIcon name="refresh" :size="12" /> 重启
        </el-button>
        <el-button type="danger" size="small" :disabled="busy || !packageName" @click="runApp('clear')">
          <SignalIcon name="trash" :size="12" /> 清除数据
        </el-button>
      </div>
      <el-input
        v-model="activity"
        size="small"
        class="console-activity-input"
        placeholder="activity（可选，启动/重启时使用）· .MainActivity"
      />
      <pre v-if="appResult" class="pre-block console-app-output">{{ appResult }}</pre>
      <p class="console-hint">清除数据（clear）会清空应用数据，执行前会二次确认。</p>
    </section>

    <!-- 设备工具 -->
    <section class="console-sect">
      <div class="console-sect-title">设备工具</div>
      <div class="console-tool-list">
        <button type="button" class="console-tool" @click="emit('hierarchy')">
          <span class="tool-ico"><SignalIcon name="tree" :size="15" /></span>
          <span class="tool-main">设备层级<small>查看并搜索当前 UI 树</small></span>
          <SignalIcon name="chev-right" :size="13" class="tool-chev" />
        </button>
        <button type="button" class="console-tool" @click="emit('logcat')">
          <span class="tool-ico"><SignalIcon name="terminal" :size="15" /></span>
          <span class="tool-main">Logcat<small>实时日志与关键字过滤</small></span>
          <SignalIcon name="chev-right" :size="13" class="tool-chev" />
        </button>
        <button type="button" class="console-tool" @click="emit('network')">
          <span class="tool-ico"><SignalIcon name="wifi" :size="15" /></span>
          <span class="tool-main">网络<small>抓包与域名过滤</small></span>
          <SignalIcon name="chev-right" :size="13" class="tool-chev" />
        </button>
        <button type="button" class="console-tool" @click="videoOpen = true">
          <span class="tool-ico"><SignalIcon name="camera" :size="15" /></span>
          <span class="tool-main">视频录制<small>浏览器端镜像画面录制（刷新即丢失）</small></span>
          <SignalIcon name="chev-right" :size="13" class="tool-chev" />
        </button>
        <button type="button" class="console-tool" @click="recordOpen = true">
          <span class="tool-ico"><SignalIcon name="record" :size="15" /></span>
          <span class="tool-main">镜像录制<small>网页操作录制，停止后转脚本节点</small></span>
          <SignalIcon name="chev-right" :size="13" class="tool-chev" />
        </button>
        <button
          type="button"
          class="console-tool"
          :aria-expanded="shellOpen"
          @click="shellOpen = !shellOpen"
        >
          <span class="tool-ico"><SignalIcon name="code" :size="15" /></span>
          <span class="tool-main">Shell 命令<small>在设备上执行只读/调试命令</small></span>
          <SignalIcon :name="shellOpen ? 'chev-down' : 'chev-right'" :size="13" class="tool-chev" />
        </button>
      </div>
      <div v-if="shellOpen" class="console-inline-shell">
        <div class="console-text-row">
          <el-input
            v-model="command"
            size="small"
            class="code-text"
            placeholder="getprop ro.product.model"
            @keyup.enter="runShell"
          />
          <el-button size="small" :loading="shellMutation.isPending.value" @click="runShell">执行</el-button>
        </div>
        <pre v-if="shellOutput" class="pre-block console-app-output">{{ shellOutput }}</pre>
      </div>
      <p class="console-hint">以上工具都作用于当前选中设备。</p>
    </section>

    <!-- 设备信息 -->
    <section class="console-sect">
      <div class="console-sect-head">
        <span class="console-sect-title">设备信息</span>
        <span class="spacer" />
        <StatusTag :tone="infoState.tone">{{ infoState.label }}</StatusTag>
        <button type="button" class="console-icon-btn sm" title="刷新设备信息" @click="refreshInfo">
          <SignalIcon name="refresh" :size="13" label="刷新设备信息" />
        </button>
      </div>
      <div class="console-infocard">
        <div class="ir"><span>系统</span><strong>{{ systemText }}</strong></div>
        <div class="ir"><span>分辨率</span><strong>{{ resolutionText }}</strong></div>
        <div class="ir"><span>架构</span><strong>—</strong></div>
        <div class="ir"><span>电量 / 温度</span><strong>—</strong></div>
        <div class="ir"><span>镜像</span><strong>{{ mirrorText }}</strong></div>
      </div>
    </section>

    <!-- 录制抽屉（保留 v0.2 的浏览器录屏 / 镜像录制能力） -->
    <el-drawer
      v-model="videoOpen"
      title="视频录制"
      size="min(460px, 94vw)"
      append-to-body
      :modal="false"
      :lock-scroll="false"
      @closed="onDrawerClosed"
    >
      <div class="console-manual-drawer-body">
        <p class="console-manual-drawer-note">
          只保存在当前浏览器内存，刷新或关闭页面即丢失；需要保留请停止后立即下载。
        </p>
        <MirrorVideoRecorder
          :serial="serial"
          :get-source="getSource"
          :overlay="getOverlay"
          :enabled="streaming"
        />
      </div>
    </el-drawer>

    <el-drawer
      v-model="recordOpen"
      title="镜像录制"
      size="min(460px, 94vw)"
      append-to-body
      :modal="false"
      :lock-scroll="false"
      @closed="onDrawerClosed"
    >
      <div class="console-manual-drawer-body">
        <p class="console-manual-drawer-note">
          镜像上的点击/滑动会实时出现在下方；停止后转成正式节点。
          <button type="button" class="console-inline-link" @click="goPhysicalRecording">
            新建真机录制 →
          </button>
        </p>
        <RecordingBar :serial="serial" @device-change="emit('refreshDevices')" />
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.console-clear-first {
  display: block;
  margin-top: 7px;
}

.console-package-select {
  width: 100%;
}

.console-app-actions {
  margin: 8px 0;
}

.console-activity-input {
  margin-top: 2px;
}

.console-app-output {
  max-height: 140px;
  margin-top: 8px;
  overflow: auto;
}

.console-inline-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 10.5px;
  cursor: pointer;
}

.console-inline-link:hover {
  text-decoration: underline;
}
</style>