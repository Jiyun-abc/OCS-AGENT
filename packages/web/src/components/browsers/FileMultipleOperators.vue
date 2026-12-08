<template>
	<a-row class="col-12 pt-2">
		<a-col flex="auto">
			<a-space :size="0">
				<template #split>
					<a-divider direction="vertical" />
				</template>

				<span>
					<a-tooltip
						:content="`共有 ${visibleSources.length} 个文件`"
						position="top"
						mini
					>
						<a-button
							size="mini"
							:disabled="visibleSources.length === 0"
							@click="
								() => {
									if (visibleSources.length) {
										state.selectedAll = true;
										selectAllBrowserOfCurrentFolder();
									}
								}
							"
						>
							全选
						</a-button>
					</a-tooltip>

					<a-tooltip
						v-if="state.selectedAll || currentCheckedBrowsers.length"
						:content="`共选中${currentCheckedBrowsers.length}个文件`"
						position="top"
						mini
					>
						<a-button
							size="mini"
							class="ms-2"
							@click="
								() => {
									state.selectedAll = false;
									cancelAllBrowserCheck();
								}
							"
						>
							取消
						</a-button>
					</a-tooltip>
				</span>

				<template v-if="currentCheckedBrowsers.length || state.clipboard">
					<a-tooltip
						:content="`共选中${currentCheckedBrowsers.length}个文件`"
						position="top"
						mini
					>
						<a-dropdown
							class="multi-operate"
							:popup-max-height="false"
						>
							<a-button size="mini">
								<Icon type="checklist">批量操作</Icon> <Icon type="keyboard_arrow_down" />
							</a-button>
							<template #content>
								<a-doption
									class="border-bottom"
									size="mini"
									type="text"
									:disabled="!currentCheckedBrowsers.length"
									@click="state.showChecked = true"
								>
									<Icon type="visibility"> 查看 </Icon>
								</a-doption>
								<a-doption
									style="width: 100px"
									:disabled="!currentCheckedBrowsers.length"
									@click="copy"
								>
									<Icon type="content_copy"> 复制 </Icon>
								</a-doption>
								<a-doption
									:disabled="!currentCheckedBrowsers.length"
									@click="cut"
								>
									<Icon type="content_cut"> 剪切 </Icon>
								</a-doption>
								<a-doption
									class="border-bottom"
									:disabled="!state.clipboard"
									@click="paste"
								>
									<Icon type="content_paste"> 粘贴 </Icon>
								</a-doption>

								<a-doption
									:disabled="!currentCheckedBrowsers.length"
									@click="launchAll"
								>
									<Icon type="play_arrow"> 批量运行 </Icon>
								</a-doption>
								<a-doption
									:disabled="!currentCheckedBrowsers.length"
									@click="closeAll"
								>
									<Icon type="close"> 批量关闭 </Icon>
								</a-doption>
								<a-doption
									:disabled="!currentCheckedBrowsers.length"
									@click="deleteAll"
								>
									<Icon type="delete"> 批量删除 </Icon>
								</a-doption>
							</template>
						</a-dropdown>
					</a-tooltip>
				</template>
			</a-space>
		</a-col>

		<!-- 文件操作 -->
		<FileOperators v-if="currentSearchedEntities === undefined"></FileOperators>

		<a-drawer
			v-model:visible="state.showChecked"
			:title="`已选中 ${currentCheckedBrowsers.length} 个文件`"
			:width="state.windowWidth * 0.8"
			:footer="false"
		>
			<BrowserList :entities="currentCheckedBrowsers"> </BrowserList>
		</a-drawer>
	</a-row>
</template>

<script setup lang="ts">
import { reactive, computed, h, ref, onUnmounted } from 'vue';
import { currentFolder, currentSearchedEntities } from '../../fs';
import { Browser } from '../../fs/browser';
import { Folder, root } from '../../fs/folder';
import FileOperators from './FileOperators.vue';
import { BrowserOptions } from '../../fs/interface';
import { inBrowser } from '../../utils/node';
import { store } from '../../store';
import { bridge } from '../../utils/bridge';
import { Entity } from '../../fs/entity';
import { Col, InputNumber, Message, Modal, Row, Select, Tooltip } from '@arco-design/web-vue';
import { Process } from '../../utils/process';
import { checkLaunchCapacity, warnBatchBlocked } from '../../utils/launch-check';
import BrowserList from '../BrowserList.vue';
import { LoaderCircleIcon } from 'lucide-vue-next';
import { Status } from '../../utils/statusBar';

const state = reactive({
	showChecked: false,
	clipboard: undefined as { type: 'copy'; browsers: BrowserOptions[] } | { type: 'cut'; uids: string[] } | undefined,
	selectedAll: false,
	windowWidth: window.innerWidth
});

const onWindowResize = () => {
	state.windowWidth = window.innerWidth;
};
window.addEventListener('resize', onWindowResize);
onUnmounted(() => window.removeEventListener('resize', onWindowResize));

/** 当前文件夹的浏览器 */
const currentSources = computed(
	() =>
		Object.keys(currentFolder.value.children)
			.map((key) => currentFolder.value.children[key])
			.filter((e) => e.type === 'browser') as Browser[]
);

/** 所有浏览器 */
const allSources = computed(() =>
	currentSearchedEntities.value
		? (currentSearchedEntities.value.filter((e) => e.type === 'browser') as Browser[])
		: (root().findAll((e) => e.type === 'browser') as Browser[])
);

/** 当前可见列表：搜索时用搜索结果，否则用当前文件夹 */
const visibleSources = computed(() => (currentSearchedEntities.value ? allSources.value : currentSources.value));

/** 当前选中的浏览器 */
const currentCheckedBrowsers = computed(() => visibleSources.value.filter((e) => e.checked));

function selectAllBrowserOfCurrentFolder() {
	for (const child of visibleSources.value) {
		if (child.type === 'browser') {
			child.checked = true;
		}
	}
}

function cancelAllBrowserCheck() {
	for (const child of root().findAll((e) => e.type === 'browser' && e.checked === true)) {
		if (child.type === 'browser') {
			child.checked = false;
		}
	}
}

async function launchAll() {
	const type = ref('顺序启动');
	const time = ref(3);
	Modal.confirm({
		title: '批量启动',
		simple: false,
		okText: '开始批量启动',
		cancelText: '取消',
		content: () =>
			h('div', [
				h(Row, { gutter: [24, 24] }, [
					h(Col, [
						h(Row, [
							h(Col, { flex: '140px', style: { lineHeight: '32px' } }, '启动类型：'),
							h(Col, { flex: 'auto' }, [
								h(Select, {
									modelValue: type.value,
									options: ['顺序启动', '延时启动'],
									onChange: (value) => {
										type.value = value.toString();
									}
								})
							])
						])
					]),
					type.value === '延时启动'
						? h(Col, [
								h(Row, [
									h(Col, { flex: '140px', style: { lineHeight: '32px' } }, '延时启动间隔(秒)：'),
									h(Col, { flex: 'auto' }, [
										h(Tooltip, { content: '每隔一段时间启动浏览器' }, [
											h(InputNumber, {
												modelValue: time.value,
												placeholder: '请输入延时时间(秒)',
												'onUpdate:modelValue': (value: number | undefined) => {
													time.value = Number(value ?? 0);
												}
											})
										])
									])
								])
						  ])
						: undefined
				])
			]),
		onOk() {
			multipleOperationRegister('批量启动', async (canRun) => {
				const browsers = currentCheckedBrowsers.value
					.map((e) => {
						if (!Process.isRunning(e.uid)) {
							return e;
						} else {
							return undefined;
						}
					})
					.filter((e) => e !== undefined) as Browser[];

				if (type.value === '延时启动') {
					for (let i = 0; i < browsers.length; i++) {
						if (canRun()) {
							// 每次启动前预检测：内存随已启动浏览器递减，不足时拦截剩余启动
							const guard = await checkLaunchCapacity();
							if (!guard.pass) {
								warnBatchBlocked(guard.reason || '资源不足', browsers.length - i);
								break;
							}
							await browsers[i].launch({ skipGuardCheck: true });
							await new Promise((resolve) => setTimeout(resolve, time.value * 1000));
						}
					}
				} else {
					for (let i = 0; i < browsers.length; i++) {
						if (canRun()) {
							const guard = await checkLaunchCapacity();
							if (!guard.pass) {
								warnBatchBlocked(guard.reason || '资源不足', browsers.length - i);
								break;
							}
							await browsers[i].launch({ skipGuardCheck: true });
						}
					}
				}
			});
		},
		maskClosable: false
	});
}

async function closeAll() {
	if (currentCheckedBrowsers.value.every((b) => !Process.isRunning(b.uid))) {
		Message.warning('没有浏览器正在运行');
		return;
	}
	multipleOperationRegister('批量关闭', async (canRun) => {
		for (const browser of currentCheckedBrowsers.value) {
			if (canRun()) {
				await browser.close();
			}
		}
	});
}

async function deleteAll() {
	Modal.warning({
		title: '警告',
		simple: true,
		content: '是否要删除所选的浏览器？删除后将无法找回。',
		onOk() {
			multipleOperationRegister('批量删除', async (canRun) => {
				for (const browser of currentCheckedBrowsers.value) {
					if (canRun()) {
						await Browser.from(browser.uid)?.remove();
						await new Promise((resolve) => setTimeout(resolve, 200));
					}
				}
			});
		}
	});
}

function copy() {
	state.clipboard = { type: 'copy', browsers: JSON.parse(JSON.stringify(currentCheckedBrowsers.value)) };
	Status.success(`已复制 ${currentCheckedBrowsers.value.length} 个浏览器`, { icon: 'content_copy' });
}

function cut() {
	state.clipboard = { type: 'cut', uids: currentCheckedBrowsers.value.map(({ uid }) => uid) };
	Status.success(`已剪切 ${currentCheckedBrowsers.value.length} 个浏览器`, { icon: 'content_cut' });
}

async function paste() {
	const clipboard = state.clipboard;
	if (!clipboard) return;
	state.clipboard = undefined;
	const target = currentFolder.value;
	let count = 0;
	let sameFolder = false;
	const blockedCuts: string[] = [];
	const remainingCuts = clipboard.type === 'cut' ? [...clipboard.uids] : [];
	try {
		if (clipboard.type === 'cut') {
			for (const uid of clipboard.uids) {
				const browser = Browser.from(uid);
				if (browser?.type !== 'browser') continue;
				const parent = Folder.from(browser.parent);
				if (parent?.children[uid] !== browser) continue;
				if (parent.uid === target.uid) {
					sameFolder = true;
					blockedCuts.push(uid);
					continue;
				}
				if (parent.moveEntitiesToFolder([uid], target).length) {
					count++;
					const index = remainingCuts.indexOf(uid);
					if (index >= 0) remainingCuts.splice(index, 1);
				} else blockedCuts.push(uid);
			}
			if (blockedCuts.length) state.clipboard = { type: 'cut', uids: blockedCuts };
		} else {
			const copies = await Promise.all(
				clipboard.browsers.map(async (browser) => {
					const uid = await Entity.uuid();
					const cachePath = inBrowser ? '' : await bridge.path.join(store.paths.userDataDirsFolder, uid);
					return new Browser({ ...browser, uid, cachePath, parent: target.uid, checked: false });
				})
			);
			if (!target.addCopiedBrowsers(copies)) {
				state.clipboard ??= clipboard;
				Message.warning('目标文件夹正在删除或已不存在，请选择其他文件夹粘贴。');
				return;
			}
			count = copies.length;
		}

		cancelAllBrowserCheck();
		if (count) Status.success(`已粘贴 ${count} 个浏览器`, { icon: 'content_paste' });
		else if (sameFolder) Message.warning('浏览器已在当前文件夹，剪贴板已保留');
		else if (!blockedCuts.length) Message.warning('剪切的浏览器已不存在');
	} catch (error) {
		// 粘贴中途异常时恢复尚未处理的剪贴板内容，避免用户丢失已复制/剪切的浏览器。
		state.clipboard =
			clipboard.type === 'cut' ? (remainingCuts.length ? { type: 'cut', uids: remainingCuts } : undefined) : clipboard;
		Message.error(error instanceof Error && error.message ? error.message : '粘贴失败，请重试');
	}
}

/**
 * 批量化操作的控制窗口
 */
async function multipleOperationRegister(name: string, runner: (canRun: () => boolean) => Promise<any>) {
	let canRun = true;
	const modal = Modal.info({
		title: '批量化操作',
		content: () => h('div', [h(LoaderCircleIcon, { class: 'icon-spin' }), ' 正在执行批量化操作中： ' + name]),
		maskClosable: false,
		closable: false,
		simple: false,
		okText: '暂停操作',
		okButtonProps: {
			type: 'secondary'
		},
		onOk() {
			canRun = false;
			modal.close();
		}
	});
	try {
		await runner(() => canRun);
	} catch (error) {
		Message.error(error instanceof Error && error.message ? error.message : '批量操作失败');
	} finally {
		canRun = false;
		modal.close();
	}
}
</script>

<style scoped lang="less">
.entity {
	padding: 4px 0px;
}

.notes {
	font-size: 12px;
	text-overflow: ellipsis;
	white-space: nowrap;
	overflow: hidden;
}
</style>
