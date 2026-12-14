<template>
	<section
		class="policy-settings"
		aria-label="审核与提交"
	>
		<h3>全局审核与提交</h3>
		<div class="policy-row">
			<span class="policy-label">答案回填</span>
			<a-space wrap>
				<a-checkbox
					v-model="globalReview"
					:disabled="disabled"
					>回填前人工确认</a-checkbox
				>
				<a-checkbox
					:model-value="modelValue.preserveAnswers"
					:disabled="disabled"
					@update:model-value="(value) => update({ preserveAnswers: !!value })"
					>保留已有答案</a-checkbox
				>
			</a-space>
		</div>
		<div class="policy-row">
			<span class="policy-label">提交方式</span>
			<a-radio-group
				v-model="globalSubmit"
				:disabled="disabled"
				aria-label="全局提交方式"
			>
				<a-radio value="manual">人工提交</a-radio>
				<a-radio value="auto">自动提交</a-radio>
			</a-radio-group>
		</div>

		<div class="advanced-settings">
			<button
				type="button"
				class="advanced-toggle"
				aria-label="高级设置"
				:aria-expanded="expanded"
				@click="expanded = !expanded"
			>
				<span>高级设置</span>
				<span class="advanced-summary">{{ summary }}</span>
				<ChevronUpIcon
					v-if="expanded"
					:size="16"
				/>
				<ChevronDownIcon
					v-else
					:size="16"
				/>
			</button>
			<div
				v-if="expanded"
				class="advanced-body"
			>
				<div class="policy-row">
					<span class="policy-label">听力题回填</span>
					<a-radio-group
						v-model="listeningReview"
						:disabled="disabled"
						aria-label="听力题回填"
					>
						<a-radio value="inherit">跟随全局</a-radio>
						<a-radio value="manual">人工确认</a-radio>
						<a-radio value="auto">自动回填</a-radio>
					</a-radio-group>
				</div>
				<div class="policy-row">
					<span class="policy-label">含听力的测验</span>
					<a-radio-group
						v-model="listeningSubmit"
						:disabled="disabled"
						aria-label="含听力的测验提交方式"
					>
						<a-radio value="inherit">跟随全局</a-radio>
						<a-radio value="manual">人工提交</a-radio>
						<a-radio value="auto">自动提交</a-radio>
					</a-radio-group>
				</div>
				<p>混合测验按题型分别确认，整份按听力提交方式处理。音频读取或转写失败时需人工处理。</p>
			</div>
		</div>
		<div class="policy-actions">
			<a-button
				type="primary"
				:disabled="disabled"
				@click="emit('save')"
				>保存设置</a-button
			>
		</div>
	</section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { ChevronDownIcon, ChevronUpIcon } from 'lucide-vue-next';
import type { RunConfig, SubmitPolicy } from '@ocs-desktop/common/web';

const props = defineProps<{ modelValue: RunConfig; disabled: boolean }>();
const emit = defineEmits<{
	(event: 'update:modelValue', config: RunConfig): void;
	(event: 'save'): void;
}>();
const expanded = ref(false);
function update(changes: Partial<RunConfig>) {
	if (!props.disabled) emit('update:modelValue', { ...props.modelValue, ...changes });
}

// 只在旧配置没有标记时比较原值。独立设置即使暂时与全局相同，也应在下次修改全局时保留。
const separateReview = computed(() => {
	const config = props.modelValue;
	return config.independentListeningReview ?? config.listeningManualReview !== config.manualReview;
});
const separateSubmit = computed(() => {
	const config = props.modelValue;
	return config.independentListeningSubmit ?? config.listeningSubmitPolicy !== config.submitPolicy;
});
const globalReview = computed({
	get: () => props.modelValue.manualReview,
	set: (manualReview: boolean) =>
		update({
			manualReview,
			independentListeningReview: separateReview.value,
			listeningManualReview: separateReview.value ? props.modelValue.listeningManualReview : manualReview
		})
});
const globalSubmit = computed({
	get: () => props.modelValue.submitPolicy,
	set: (submitPolicy: SubmitPolicy) =>
		update({
			submitPolicy,
			independentListeningSubmit: separateSubmit.value,
			listeningSubmitPolicy: separateSubmit.value ? props.modelValue.listeningSubmitPolicy : submitPolicy
		})
});
type ListeningMode = 'inherit' | 'manual' | 'auto';
const listeningReview = computed<ListeningMode>({
	get: () => (!separateReview.value ? 'inherit' : props.modelValue.listeningManualReview ? 'manual' : 'auto'),
	set: (value) =>
		update({
			independentListeningReview: value !== 'inherit',
			listeningManualReview: value === 'inherit' ? props.modelValue.manualReview : value === 'manual'
		})
});
const listeningSubmit = computed<ListeningMode>({
	get: () => (separateSubmit.value ? props.modelValue.listeningSubmitPolicy : 'inherit'),
	set: (value) =>
		update({
			independentListeningSubmit: value !== 'inherit',
			listeningSubmitPolicy: value === 'inherit' ? props.modelValue.submitPolicy : value
		})
});
const summary = computed(() => {
	if (!separateReview.value && !separateSubmit.value) return '听力题跟随全局';
	const review = separateReview.value
		? props.modelValue.listeningManualReview
			? '人工确认'
			: '自动回填'
		: '回填跟随全局';
	const submit = separateSubmit.value
		? props.modelValue.listeningSubmitPolicy === 'manual'
			? '人工提交'
			: '自动提交'
		: '提交跟随全局';
	return '听力题 · ' + review + ' · ' + submit;
});
</script>

<style lang="less" scoped>
.policy-settings {
	border-top: 1px solid var(--color-border-2);
	padding-top: 16px;
	color: var(--color-text-1);
	h3 {
		font-size: 15px;
		margin: 0 0 14px;
	}
}
.policy-row {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 8px 16px;
	margin-bottom: 14px;
	.policy-label {
		width: 100px;
		color: var(--color-text-2);
	}
}
.advanced-settings {
	border: 1px solid var(--color-border-2);
	border-radius: 6px;
}
.advanced-toggle {
	display: flex;
	width: 100%;
	align-items: center;
	gap: 10px;
	padding: 12px 14px;
	border: none;
	border-radius: 6px;
	background: var(--color-fill-1);
	color: var(--color-text-1);
	font: inherit;
	font-weight: 500;
	cursor: pointer;
	&:hover {
		background: var(--color-fill-2);
	}
	&:focus-visible {
		outline: 2px solid rgb(var(--primary-6));
	}
}
.advanced-summary {
	margin-left: auto;
	color: var(--color-text-2);
	font-size: 13px;
	font-weight: 400;
}
.advanced-body {
	padding: 16px 14px;
	p {
		margin: 0;
		font-size: 13px;
		color: var(--color-text-3);
		line-height: 1.6;
	}
}
.policy-actions {
	display: flex;
	justify-content: flex-end;
	margin-top: 16px;
}
</style>
