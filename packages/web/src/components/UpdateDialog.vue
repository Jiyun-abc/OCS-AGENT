<template>
	<a-modal
		:visible="visible"
		:title="title"
		:width="530"
		:footer="false"
		:mask-closable="false"
		:closable="!busy"
		:esc-to-close="!busy"
		@cancel="visible = false"
	>
		<div class="update-body">
			<div v-if="checking"><a-spin /> 正在检查 OCS-AGENT 的最新正式版…</div>
			<template v-else-if="release">
				<div>
					当前版本 {{ release.current }}
					<span v-if="release.latest !== release.current">最新发行版 {{ release.latest }}</span>
				</div>
				<template v-if="release.hasUpdate">
					<div v-if="release.issue">{{ release.issue }}</div>
					<template v-else>
						<p>
							{{
								release.kind === 'zip'
									? '便携版将在同级新目录解压并启动，旧目录会保留。'
									: '安装版将退出当前程序并启动新版安装包。'
							}}
						</p>
						<p v-if="ready">更新包已通过 SHA-256 校验。请保存工作后继续。</p>
						<div v-else-if="downloading">
							<a-progress :percent="progress" />
							<div>{{ progress >= 1 ? '正在校验更新包…' : '正在下载更新包…' }}</div>
						</div>
						<p v-else>Windows x64 · {{ (release.size / 1048576).toFixed(1) }} MiB · 下载后校验 SHA-256</p>
					</template>
					<div
						v-if="notes"
						class="notes"
						v-html="notes"
					></div>
				</template>
			</template>
			<div
				v-if="failure"
				role="alert"
				class="failure"
			>
				{{ failure }}
			</div>
			<div class="actions">
				<a-button
					type="text"
					@click="openRelease"
					>GitHub 发行页</a-button
				>
				<a-space>
					<a-button
						v-if="downloading"
						@click="cancel"
						>取消下载</a-button
					>
					<template v-else>
						<a-button
							:disabled="installing"
							@click="visible = false"
							>{{ release?.hasUpdate ? '稍后再说' : '关闭' }}</a-button
						>
						<a-button
							v-if="release?.hasUpdate && !release.issue"
							type="primary"
							:loading="installing"
							@click="proceed"
						>
							{{
								installing
									? '正在准备更新…'
									: ready
									? release.kind === 'zip'
										? '解压并重启'
										: '退出并安装'
									: '下载更新'
							}}
						</a-button>
						<a-button
							v-else-if="failure || release?.issue"
							type="primary"
							@click="check()"
							>重新检查</a-button
						>
					</template>
				</a-space>
			</div>
		</div>
	</a-modal>
</template>

<script setup lang="ts">
import { ref, computed, onUnmounted } from 'vue';
import { Message } from '@arco-design/web-vue';
import MarkdownIt from 'markdown-it';
import { AGENT_PROJECT_URL } from '@ocs-desktop/common/web';
import { store } from '../store';
import { bridge } from '../utils/bridge';
import { onRendererEvent } from '../utils/ipc';

const props = defineProps<{ install: (version: string) => Promise<void> }>();
const release = ref<Awaited<ReturnType<typeof bridge.methods.checkUpdate>>>();
const visible = ref(false);
const checking = ref(false);
const downloading = ref(false);
const installing = ref(false);
const ready = ref(false);
const progress = ref(0);
const failure = ref('');
const busy = computed(() => installing.value || downloading.value);
const title = computed(() =>
	checking.value
		? '检查更新'
		: !release.value
		? '检查更新失败'
		: release.value.hasUpdate
		? '发现新版本 ' + release.value.latest
		: '当前已是最新版本'
);
// 发布说明按纯 Markdown 渲染，禁用远程图片和链接，发行页单独通过固定地址打开。
const markdown = new MarkdownIt({ html: false }).disable(['image', 'link', 'autolink']);
const notes = computed(() =>
	markdown.render((release.value?.notes || '').replace(/^# .+\n/, '').split(/^## 下载/m)[0])
);

async function check(automatic = false) {
	if (busy.value || checking.value) {
		visible.value = true;
		return;
	}
	release.value = undefined;
	failure.value = '';
	ready.value = false;
	checking.value = true;
	visible.value = !automatic;
	try {
		release.value = await bridge.methods.checkUpdate();
		if (automatic && store.updater.autoCheck && release.value.hasUpdate) visible.value = true;
		return visible.value;
	} catch (e) {
		failure.value = e instanceof Error ? e.message : '无法获取 OCS-AGENT 的发行信息，请稍后重试。';
		if (automatic && !visible.value && store.updater.autoCheck) Message.warning(failure.value);
	} finally {
		checking.value = false;
	}
}

function openRelease() {
	bridge.shell
		.openExternal(release.value?.url || AGENT_PROJECT_URL + '/releases/latest')
		.catch(() => Message.error('无法打开发行页'));
}
function cancel() {
	bridge.methods.cancelUpdate().catch(() => Message.error('取消下载失败，请稍后重试。'));
}
async function proceed() {
	if (!release.value || busy.value) return;
	failure.value = '';
	try {
		if (ready.value) {
			installing.value = true;
			await props.install(release.value.latest);
		} else {
			progress.value = 0;
			downloading.value = true;
			ready.value = await bridge.methods.downloadUpdate(release.value.latest);
		}
	} catch (e) {
		ready.value = false;
		failure.value = e instanceof Error ? e.message : '更新失败，请稍后重试。';
	} finally {
		downloading.value = false;
		installing.value = false;
	}
}
const off = onRendererEvent('update-download', (percent) => {
	progress.value = Math.min(1, percent / 100);
});
onUnmounted(off);

defineExpose({ check });
</script>
<style scoped lang="less">
.update-body {
	display: grid;
	gap: 12px;
	line-height: 1.6;
}
p {
	margin: 0;
}
.notes {
	max-height: 36vh;
	overflow: auto;
	background: var(--color-fill-1);
	padding: 0 16px;
	border-radius: 6px;
	overflow-wrap: anywhere;
}
.notes :deep(h2) {
	font-size: 15px;
}
.notes :deep(ul) {
	padding-left: 18px;
}
.actions {
	display: flex;
	justify-content: space-between;
	align-items: center;
	margin-top: 6px;
}
.failure {
	color: rgb(var(--danger-6));
}
</style>
