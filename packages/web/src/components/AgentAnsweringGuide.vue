<template>
	<a-modal
		:visible="true"
		title="Agent 答题教程"
		:width="780"
		:modal-style="{ maxWidth: 'calc(100vw - 24px)' }"
		:body-style="{ padding: 0 }"
		:mask-closable="false"
		@cancel="emit('close')"
	>
		<div
			ref="guideBody"
			class="guide-body"
		>
			<div class="guide-header">
				<h2 aria-live="polite">{{ step.title }}</h2>
				<a-tag color="arcoblue">第 {{ index + 1 }} / {{ steps.length }} 步</a-tag>
			</div>
			<p class="guide-intro">{{ step.intro }}</p>
			<img
				class="guide-image"
				:src="step.image"
				:alt="step.alt"
			/>
			<ol
				v-if="step.actions"
				class="guide-actions"
			>
				<li
					v-for="action in step.actions"
					:key="action.control"
				>
					<strong>{{ action.control }}</strong
					>{{ action.instruction }}
				</li>
			</ol>
			<p
				v-if="step.tip"
				class="guide-tip"
			>
				{{ step.tip }}
			</p>
		</div>
		<template #footer>
			<a-button
				:disabled="index === 0"
				@click="goTo(index - 1)"
				>上一步</a-button
			>
			<a-button
				type="primary"
				@click="next"
				>{{ index === steps.length - 1 ? '完成' : '下一步' }}</a-button
			>
		</template>
	</a-modal>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue';
import openAgent from '../assets/img/agent-guide/open-agent.png';
import openExercise from '../assets/img/agent-guide/open-exercise.png';
import connectAgent from '../assets/img/agent-guide/connect-agent.png';
import startAnswering from '../assets/img/agent-guide/start-answering.png';
import reviewAndSubmit from '../assets/img/agent-guide/review-and-submit.png';

const emit = defineEmits<{ (event: 'close'): void }>();
const index = ref(0);
const guideBody = ref<HTMLElement>();
const steps = [
	{
		title: '打开 Agent 答题面板',
		intro: '在 OCS 首页点击浏览器卡片或列表项，再在右侧面板点击「Agent 答题」。',
		image: openAgent,
		alt: '浏览器分身的右侧面板，橙色框圈出 Agent 答题按钮。',
		tip: '如果首页没有浏览器分身，先点击「新建浏览器」。请在课程允许使用 AI 的超星练习中使用。'
	},
	{
		title: '在专用浏览器打开练习',
		intro: '专用浏览器会单独打开一个窗口。',
		image: openExercise,
		alt: 'Agent 答题面板上方，依次标出打开专用浏览器、刷新标签页和标签页下拉框。',
		actions: [
			{ control: '打开专用浏览器', instruction: '，在新窗口登录超星并打开练习题页。' },
			{ control: '刷新标签页', instruction: '，让 OCS 读取当前打开的页面。' },
			{ control: '标签页下拉框', instruction: '，选择标题对应的练习页。' }
		]
	},
	{
		title: '连接答题智能体',
		intro: '使用自己的智能体账号。图中以 WorkBuddy 为例。',
		image: connectAgent,
		alt: '设置面板依次标出答题智能体和复核设置、WorkBuddy 选项以及一键连接按钮。',
		actions: [
			{ control: '答题智能体和复核设置', instruction: '，点击展开。' },
			{ control: '选择智能体', instruction: '。首次使用 CLI 时可先点「官方安装说明」。OpenAI API 需要填写 API Key。' },
			{ control: '一键连接', instruction: '，按屏幕提示授权，等待验证成功。主答模型可以先用默认值。' }
		],
		tip: 'WorkBuddy 在 PowerShell 授权成功后，按 Ctrl+D 退出 CLI，OCS 会自动验证。登录有效时，重启后可沿用已保存的连接。'
	},
	{
		title: '识别题目并开始答题',
		intro: '先确认选中的练习页。准备好后，收起「答题智能体和复核设置」即可看到答题按钮。',
		image: startAnswering,
		alt: '答题面板底部依次标出同意发送题面的复选框、仅识别按钮和识别并答题按钮。',
		actions: [
			{ control: '允许发送题面', instruction: '。阅读授权说明，同意后勾选复选框。' },
			{ control: '仅识别', instruction: '（可选），检查页面是否识别到题目。' },
			{ control: '识别并答题', instruction: '，开始作答。' }
		]
	},
	{
		title: '核对答案并提交',
		intro: '首次使用可保留默认的「人工提交」，先回到专用浏览器检查答案。',
		image: reviewAndSubmit,
		alt: '答题状态区标出等待手动提交的提示和查询提交回执按钮。',
		actions: [
			{ control: '等待手动提交', instruction: '。看到该提示后，在专用浏览器核对、补答，再在练习页提交。' },
			{ control: '查询提交回执', instruction: '。提交后回到 OCS 点击此按钮，确认提交结果。' }
		]
	}
];
const step = computed(() => steps[index.value]);

function goTo(page: number) {
	index.value = page;
	guideBody.value?.scrollTo(0, 0);
}

function next() {
	if (index.value === steps.length - 1) emit('close');
	else goTo(index.value + 1);
}
</script>

<style lang="less" scoped>
.guide-body {
	max-height: calc(100vh - 155px);
	overflow-y: auto;
	padding: 16px 20px;
}

.guide-header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	flex-wrap: wrap;
	gap: 6px 12px;

	h2 {
		color: var(--color-text-1);
		font-size: 18px;
		margin: 0;
	}
}

.guide-intro {
	margin: 8px 0 12px;
}

.guide-image {
	display: block;
	width: auto;
	max-width: 100%;
	max-height: clamp(190px, 42vh, 370px);
	margin-inline: auto;
	border: 1px solid var(--color-border-2);
	border-radius: 8px;
	object-fit: contain;
}

.guide-actions {
	padding-inline-start: 24px;
	margin: 12px 0 0;
	line-height: 1.65;

	li + li {
		margin-top: 4px;
	}

	li::marker {
		color: var(--color-text-1);
		font-weight: 700;
	}
}

.guide-tip {
	margin: 12px 0 0;
	padding: 8px 12px;
	background-color: var(--color-fill-2);
	border-radius: 6px;
	line-height: 1.65;
}
</style>
