<template>
	<div class="answering-entry">
		<a-button @click="showPanel">Agent 答题</a-button>
	</div>
	<a-modal
		v-model:visible="visible"
		title="Agent 答题"
		:footer="false"
		:width="760"
	>
		<a-space
			direction="vertical"
			fill
		>
			<a-alert
				v-if="error"
				type="error"
				>{{ error }}</a-alert
			>
			<a-space wrap>
				<a-button
					:loading="busy"
					:disabled="busy || active"
					@click="openBrowser"
					>打开专用浏览器</a-button
				>
				<a-button
					:disabled="busy || (active && run?.state !== 'AWAITING_SUBMIT')"
					@click="refresh"
					>刷新标签页</a-button
				>
				<a-button
					:disabled="busy || active || !tabs.length"
					@click="closeBrowser"
					>关闭专用浏览器</a-button
				>
			</a-space>
			<a-select
				v-model="pageId"
				placeholder="选择已登录超星并打开练习的标签页"
				:disabled="active || busy || tabsLoading"
			>
				<a-option
					v-for="tab in tabs"
					:key="tab.pageId"
					:value="tab.pageId"
				>
					{{ tab.title || '未命名' }} · {{ tab.url
					}}{{ tab.hasQuestions ? ' · 有题目' : tab.taskId ? ' · 无待答题' : '' }}
				</a-option>
			</a-select>
			<p
				v-if="selected"
				class="tab-url"
			>
				{{ selected.url }}
			</p>

			<a-collapse>
				<a-collapse-item
					key="settings"
					header="答题智能体和复核设置"
				>
					<a-alert
						v-if="workBuddyBrowserLogin"
						type="info"
					>
						请在腾讯官方网页完成 WorkBuddy 国内站授权。完成后，OCS 会自动验证连接。
						<a-button
							type="text"
							@click="cancelWorkBuddyBrowserLogin"
							>取消授权</a-button
						>
					</a-alert>
					<a-form
						v-if="settings"
						:model="settings"
						:disabled="connecting || active"
						layout="vertical"
					>
						<a-form-item label="选择本次答题智能体">
							<a-radio-group
								:model-value="providerId"
								:disabled="busy || active"
								@update:model-value="selectProvider"
							>
								<a-space
									direction="vertical"
									align="start"
								>
									<a-radio value="codex">Codex · ChatGPT 登录额度</a-radio>
									<a-radio value="workbuddy">WorkBuddy · 同账号订阅积分</a-radio>
									<a-radio value="trae">TRAE · 企业旗舰版 CLI 2.0</a-radio>
									<a-radio value="openai">OpenAI API · API 账户计费</a-radio>
									<a-radio value="deepseek">DeepSeek API · API 账户计费</a-radio>
								</a-space>
							</a-radio-group>
						</a-form-item>
						<a-form-item
							v-if="providerId"
							label="连接智能体"
						>
							<a-space
								direction="vertical"
								align="start"
								fill
							>
								<a-space
									v-if="apiProvider"
									wrap
								>
									<a-input-password
										v-model="apiKey"
										:disabled="busy || active"
										:placeholder="authorized ? '已保存密钥，可在此更换' : `输入 ${apiProviderNames[apiProvider]} Key`"
										allow-clear
									/>
									<a-button
										v-if="authorized"
										:disabled="busy || active"
										@click="removeKey"
										>移除密钥</a-button
									>
								</a-space>
								<a-space wrap>
									<a-button
										type="primary"
										:loading="connecting"
										:disabled="busy || active || (!!apiProvider && !authorized && !apiKey.trim())"
										@click="connectProvider()"
									>
										{{ waitingForLogin ? '等待登录' : verified || configured ? '重新验证连接' : '一键连接' }}
									</a-button>
									<a-button
										type="text"
										@click="openProviderGuide"
										>{{ apiProvider ? '获取 API Key' : '官方安装说明' }}</a-button
									>
									<a-button
										v-if="providerId === 'workbuddy' && windows"
										type="text"
										:disabled="busy || active"
										@click="connectProvider(false, true)"
										>使用终端登录</a-button
									>
									>
									<a-button
										v-if="providerId === 'trae' || loginCommand"
										type="text"
										@click="copyLoginCommand"
										>复制终端登录命令</a-button
									>
								</a-space>
								<span>{{ providerHint }}</span>
								<a-alert
									v-if="preparingWorkBuddy"
									type="info"
									>正在准备 WorkBuddy Code CLI。确认安装后，下载可能需要几分钟。</a-alert
								>
								<a-alert
									v-else-if="waitingForLogin && !workBuddyBrowserLogin"
									type="info"
								>
									{{
										waitingForLogin === 'workbuddy'
											? '请在 PowerShell 中选择 WorkBuddy 登录方式。授权成功后，按 Ctrl+D 退出 WorkBuddy CLI，OCS 会自动测试连接。'
											: '请按 PowerShell 中的提示完成账号授权。登录后 OCS 会自动测试连接，关闭 PowerShell 可取消。'
									}}
								</a-alert>
								<a-alert
									v-if="verified && !connecting && !connectionError"
									type="success"
									>已保存上次验证通过的连接和模型。登录有效时可直接开始答题。</a-alert
								>
								<a-alert
									v-else-if="configured && !connecting && !connectionError"
									type="info"
									>已保存智能体与模型。登录有效时可直接开始答题。</a-alert
								>
								<a-alert
									v-if="connectionError"
									type="error"
									>{{ connectionError }}</a-alert
								>
								<span v-if="codexStatus?.limits?.blocked">当前 Codex 额度已达限制。</span>
								<span
									v-for="window in codexStatus?.limits?.windows"
									:key="window.durationMinutes"
								>
									{{ quotaWindow(window.durationMinutes) }}已用 {{ window.usedPercent }}%
									<template v-if="window.resetsAt"> · {{ new Date(window.resetsAt).toLocaleString() }} 重置</template>
								</span>
							</a-space>
						</a-form-item>
						<a-form-item label="主答模型 ID">
							<a-select
								:model-value="settings.modelId || undefined"
								:options="modelOptions"
								:disabled="busy || active || !providerId"
								placeholder="选择模型，或输入模型 ID 后按回车"
								allow-search
								:allow-create="providerId !== 'codex'"
								allow-clear
								@update:model-value="(value: unknown) => setModel('modelId', value)"
							/>
						</a-form-item>
						<a-form-item
							label="主答思考强度"
							:extra="mainEffortOptions.length === 1 ? '当前模型使用默认设置' : undefined"
						>
							<a-select
								:model-value="settings.reasoningEffort ?? 'default'"
								:options="mainEffortOptions"
								:disabled="mainEffortOptions.length === 1"
								@update:model-value="(value: unknown) => setReasoningEffort('reasoningEffort', value)"
							/>
						</a-form-item>
						<a-form-item
							v-if="concurrencySettings"
							label="答题并发数"
							:extra="`同时作答的题数，上限 ${concurrencySettings.max} 题`"
						>
							<a-select
								v-model="questionConcurrency"
								:options="concurrencyOptions"
								:disabled="busy || active"
							/>
						</a-form-item>
						<a-form-item label="本次运行最多模型调用次数">
							<a-input-number
								v-model="settings.maxCalls"
								:min="1"
								:max="1000"
								:precision="0"
							/>
						</a-form-item>
						<a-form-item label="复核轮次">
							<a-input-number
								v-model="settings.reviewRounds"
								:min="0"
								:max="5"
								:precision="0"
							/>
						</a-form-item>
						<template v-if="settings.reviewRounds > 0">
							<a-form-item label="复核模式">
								<a-select v-model="settings.reviewMode">
									<a-option value="verify">看初答和理由后核验</a-option>
									<a-option value="independent">独立作答后比较</a-option>
								</a-select>
							</a-form-item>
							<a-checkbox v-model="settings.allowSameProviderReview">允许同一 Provider 复核</a-checkbox>
							<a-form-item label="复核模型 ID">
								<a-select
									:model-value="settings.reviewerModelId || undefined"
									:options="modelOptions"
									:disabled="busy || active || !providerId"
									placeholder="留空使用主答模型，也可输入模型 ID"
									allow-search
									:allow-create="providerId !== 'codex'"
									allow-clear
									@update:model-value="(value: unknown) => setModel('reviewerModelId', value)"
								/>
							</a-form-item>
							<a-form-item
								label="复核思考强度"
								:extra="reviewEffortOptions.length === 1 ? '当前模型使用默认设置' : undefined"
							>
								<a-select
									:model-value="settings.reviewerReasoningEffort ?? 'default'"
									:options="reviewEffortOptions"
									:disabled="reviewEffortOptions.length === 1"
									@update:model-value="(value: unknown) => setReasoningEffort('reviewerReasoningEffort', value)"
								/>
							</a-form-item>
						</template>
						<AnsweringPolicySettings
							v-model="settings"
							:disabled="busy || connecting || active"
							@save="saveSettings"
						/>
					</a-form>
				</a-collapse-item>
			</a-collapse>
			<a-alert
				v-if="!multipleAssessments && !canSwitchTask"
				type="info"
			>
				<template v-if="!active && selected?.taskId && !selected.hasQuestions && settings?.submitPolicy === 'auto'">
					当前任务无待答题。点击「识别并答题」后将自动跳过，继续查找下一份测验。
				</template>
				<template v-else-if="!active && settings && settings.submitPolicy !== settings.listeningSubmitPolicy">
					含听力的测验{{ settings.listeningSubmitPolicy === 'auto' ? '自动提交' : '人工提交' }}，其他测验{{
						settings.submitPolicy === 'auto' ? '自动提交' : '人工提交'
					}}。自动提交成功后继续下一任务点。
				</template>
				<template v-else-if="(active ? run?.submitPolicy : settings?.submitPolicy) === 'auto'">
					自动跳过无待答题的资料页，逐份提交测验。确认本页全部完成后继续下一任务点。
				</template>
				<template v-else>答题后请在专用浏览器里检查并提交。</template>
			</a-alert>
			<a-alert
				v-if="canSwitchTask"
				type="warning"
			>
				当前标签页已切换测验。切换任务会结束上次的回执查询，不会提交或确认上次测验。
				<a-button
					:disabled="busy || stopping"
					@click="switchTask"
					>结束等待并切换到当前测验</a-button
				>
			</a-alert>
			<a-alert
				v-if="multipleAssessments && !canSwitchTask"
				:type="manualMultiple ? 'warning' : 'info'"
			>
				<template v-if="manualMultiple">当前卡片有多份待交测验，请在专用浏览器逐份核对并手动提交。</template>
				<template v-else>当前卡片有多份测验。自动提交时按顺序作答，逐份核对提交结果，再切换到下一任务。</template>
			</a-alert>
			<a-checkbox
				v-if="providerId"
				v-model="consent"
				:disabled="active"
			>
				<template v-if="providerId === 'codex'">
					允许通过本机 Codex 将本次任务中待答题的题干、选项、题图和听力转写发送给 OpenAI，使用当前 Codex
					登录账号的额度。
				</template>
				<template v-else-if="providerId === 'workbuddy'">
					允许通过 WorkBuddy Code CLI 将本次任务中待答题的题干、选项、题图和听力转写发送给腾讯，使用登录账号的订阅积分。
				</template>
				<template v-else-if="providerId === 'trae'">
					允许通过 TraeCode CLI 发送本次任务中待答题的题干、选项、题图和听力转写，使用 TRAE 登录账号的额度。
				</template>
				<template v-else-if="providerId === 'deepseek'">
					允许将本次任务中待答题的题干、选项、题图和听力转写发送给 DeepSeek。API 使用按账户计费。
				</template>
				<template v-else>
					允许将本次任务中待答题的题干、选项、题图和听力转写发送给 OpenAI。请求关闭 Responses 存储，API 使用按账户计费。
				</template>
				多份测验按提交设置分别处理，无法区分表单时仅回填，由我手动提交。
			</a-checkbox>
			<a-space wrap>
				<a-button
					:disabled="busy || active || !tabs.length"
					@click="detect"
					>仅识别</a-button
				>
				<a-button
					type="primary"
					:disabled="busy || active || !selected?.taskId || !consent || !providerId || !settings?.modelId"
					@click="start"
					>{{ manualMultiple ? '识别并答题（手动提交）' : '识别并答题' }}</a-button
				>
				<a-button
					v-if="active && !canResume"
					:disabled="busy || stopping"
					@click="control('pause')"
					>暂停</a-button
				>
				<a-button
					v-if="canResume"
					:disabled="busy || stopping"
					@click="control('resume')"
					>重新探测并继续</a-button
				>
				<a-button
					v-if="active"
					:disabled="stopping"
					:loading="stopping"
					status="danger"
					@click="stop"
					>停止</a-button
				>
			</a-space>
			<a-alert v-if="detection">{{ detection }}</a-alert>
			<section
				v-if="autoSummary"
				class="auto-summary"
				aria-label="自动答题摘要"
			>
				<strong aria-live="polite"
					>{{ run?.autoSummary ? '本次' : '上次' }}答题总数 {{ autoSummary.submitted }} 题</strong
				>
				<span
					v-for="{ label, point, tip } in summaryLocations"
					:key="label"
				>
					{{ label }}
					<a-tooltip
						v-if="point"
						:content="tip"
					>
						<span
							class="summary-directory"
							tabindex="0"
							:aria-label="tip"
							>{{ point.directory }}</span
						>
					</a-tooltip>
					<template v-else>—</template>
				</span>
				<small>仅统计本次回填且已确认提交的题目</small>
			</section>
			<template v-if="run && (active || !differentTask)">
				<a-alert :type="run.blockedReason || run.summary.unsupported || run.summary.failed ? 'warning' : 'info'">
					<template v-if="canSwitchTask">上次测验 · </template>
					<template v-if="run.state === 'AWAITING_SUBMIT' && run.blockedReason === 'SUBMIT_UNKNOWN'"
						>等待核实提交结果</template
					>
					<template v-else>{{
						(runConcurrency ?? 1) > 1 && run.state === 'ANSWERING' ? '并发作答中' : stateLabels[run.state]
					}}</template>
					· 第 {{ run.pageNumber }} 页 · 题目 {{ run.summary.total }} · 已回填 {{ run.summary.applied }} · 已保留
					{{ run.summary.preserved }} · 已跳过 {{ run.summary.skipped }}
					<template v-if="run.pendingAssessments && !run.submission">
						· 本卡待交 {{ run.pendingAssessments }} 份</template
					>
					<template v-if="run.submission === 'confirmed'"> · 已确认本页提交</template>
					<template v-if="runConcurrency"> · 并发上限 {{ runConcurrency }} </template>
					<template v-if="run.summary.failed"> · 失败 {{ run.summary.failed }} </template>
					<template v-if="run.summary.unsupported">
						· {{ run.summary.unsupported }} 题的题面或控件无法处理，需手动答题
					</template>
					<template
						v-if="run.providerId === 'openai' && run.providerFailure?.upstreamCode === 'credit_balance_exhausted'"
					>
						· 此 API Key 所属组织的 OpenAI API 预付余额已用完。补足余额后，点击「重新探测并继续」。
					</template>
					<template v-else-if="run.blockedReason"> · {{ codeMessage(run.blockedReason) }}</template>
					<template v-else-if="run.state === 'COMPLETED' && run.summary.total === 0"> · 当页没有待答题目</template>
					<template v-if="run.providerFailure?.httpStatus"> · HTTP {{ run.providerFailure.httpStatus }} </template>
					<template v-if="run.providerFailure?.upstreamCode"> · {{ run.providerFailure.upstreamCode }} </template>
					<template v-if="run.providerFailure?.networkCode"> · {{ run.providerFailure.networkCode }} </template>
				</a-alert>
				<p
					v-for="{ label, usage } in usageRows"
					:key="label"
					class="page-usage"
				>
					<strong>{{ label }}</strong>
					<span> · {{ runProviderName }} {{ usage.calls }} 次</span>
					<template v-if="usage.calls">
						<span v-if="run.providerId === 'workbuddy'">
							· 积分 {{ formatUsage(usage.credits, usage.creditReports, usage.settledCalls) }}
						</span>
						<span> · Token {{ formatUsage(usage.tokens, usage.tokenReports, usage.settledCalls) }} </span>
						<span v-if="usage.calls > usage.settledCalls"> · {{ usage.calls - usage.settledCalls }} 次调用进行中 </span>
					</template>
				</p>
				<a-space wrap>
					<a-button
						v-if="run.state === 'AWAITING_SUBMIT'"
						:disabled="busy || stopping"
						@click="confirmSubmitted"
						>查询提交回执</a-button
					>
					<a-button
						:disabled="busy || stopping"
						@click="exportDiagnostics"
						>导出脱敏诊断</a-button
					>
				</a-space>
				<a-alert
					v-if="
						run.state === 'AWAITING_SUBMIT' &&
						(run.summary.skipped || run.summary.failed) &&
						run.blockedReason !== 'SUBMIT_MANUAL_REQUIRED'
					"
				>
					请在专用浏览器补答剩余题目并手动提交，再查询回执。
				</a-alert>
				<a-card
					v-if="gate"
					:title="reviewTitle"
				>
					<details v-if="gate.question.passage || gate.images.some((image) => image.scope === 'passage')">
						<summary>阅读材料</summary>
						<p
							v-if="gate.question.passage"
							class="question"
						>
							{{ gate.question.passage }}
						</p>
						<img
							v-for="image in gate.images.filter((item) => item.scope === 'passage')"
							:key="image.attachmentId"
							class="question-image"
							:src="'data:' + image.mime + ';base64,' + image.data"
							alt="阅读材料图片"
						/>
					</details>
					<details v-if="gate.question.listening?.transcript">
						<summary>听力转写</summary>
						<p class="question">{{ gate.question.listening.transcript }}</p>
					</details>
					<p class="question">{{ gate.question.stem }}</p>
					<img
						v-for="image in gate.images.filter((item) => item.scope === 'stem')"
						:key="image.attachmentId"
						class="question-image"
						:src="'data:' + image.mime + ';base64,' + image.data"
						alt="题干图片"
					/>
					<template v-if="gate.question.matchItems?.length">
						<p>第一组数据</p>
						<ul>
							<li
								v-for="item in gate.question.matchItems"
								:key="item.id"
							>
								{{ item.id }}. {{ item.text }}
								<img
									v-for="image in gate.images.filter(({ attachmentId }) => item.attachmentIds.includes(attachmentId))"
									:key="image.attachmentId"
									class="question-image"
									:src="'data:' + image.mime + ';base64,' + image.data"
									alt="第一组项目图片"
								/>
							</li>
						</ul>
						<p>第二组数据</p>
					</template>
					<ul v-if="gate.question.options.length">
						<li
							v-for="option in gate.question.options"
							:key="option.id"
						>
							{{
								gate.question.kind === 'matching' || gate.question.kind === 'sorting'
									? option.id + '. ' + option.text
									: option.text || option.id
							}}
							<img
								v-for="image in gate.images.filter(({ attachmentId }) => option.attachmentIds.includes(attachmentId))"
								:key="image.attachmentId"
								class="question-image"
								:src="'data:' + image.mime + ';base64,' + image.data"
								alt="选项图片"
							/>
						</li>
					</ul>
					<p>初答 {{ formatAnswer(gate.initial.answer, gate.question) }} · {{ gate.initial.rationale }}</p>
					<p
						v-for="review in gate.reviews"
						:key="review.round"
					>
						第 {{ review.round }} 轮 · {{ review.modelId }} · {{ verdictLabels[review.verdict] }} · {{ review.reason }}
						<a-button
							v-if="review.correctedAnswer"
							size="mini"
							@click="editAnswer(review.correctedAnswer)"
							>采用本轮候选</a-button
						>
					</p>
					<p class="answer-text">候选 {{ formatAnswer(gate.candidate, gate.question) }}</p>
					<template v-if="editing">
						<a-radio-group
							v-if="gate.question.kind === 'single'"
							v-model="single"
						>
							<a-radio
								v-for="option in gate.question.options"
								:key="option.id"
								:value="option.id"
								>{{ option.text || option.id }}</a-radio
							>
						</a-radio-group>
						<a-checkbox-group
							v-else-if="gate.question.kind === 'multiple'"
							v-model="multiple"
						>
							<a-checkbox
								v-for="option in gate.question.options"
								:key="option.id"
								:value="option.id"
								>{{ option.text || option.id }}</a-checkbox
							>
						</a-checkbox-group>
						<a-radio-group
							v-else-if="gate.question.kind === 'judgement'"
							v-model="judgement"
						>
							<a-radio value="true">正确</a-radio><a-radio value="false">错误</a-radio>
						</a-radio-group>
						<div v-else-if="gate.question.kind === 'matching' || gate.question.kind === 'sorting'">
							<a-form-item
								v-for="(item, index) in gate.question.matchItems ?? gate.question.options"
								:key="item.id"
								:label="gate.question.kind === 'sorting' ? '第 ' + (index + 1) + ' 位' : item.id + '. ' + item.text"
							>
								<a-select
									v-model="matches[index]"
									:options="
										gate.question.options.map((option) => ({ value: option.id, label: option.id + '. ' + option.text }))
									"
									placeholder="选择对应项"
								/>
							</a-form-item>
						</div>
						<a-textarea
							v-else-if="gate.question.kind === 'subjective'"
							v-model="subjectiveText"
							placeholder="输入主观题答案"
							:auto-size="{ minRows: 4, maxRows: 14 }"
							:max-length="MAX_SUBJECTIVE_LENGTH"
							show-word-limit
						/>
						<a-input
							v-for="(_, index) in blanks"
							v-else
							:key="index"
							v-model="blanks[index]"
							:placeholder="'第 ' + (index + 1) + ' 个空'"
						/>
					</template>
					<a-space wrap>
						<a-button
							type="primary"
							:disabled="busy || stopping"
							@click="decide(editing ? 'edit' : 'confirm')"
						>
							{{ run.state === 'BLOCKED_MANUAL' ? '确认定稿' : '确认并回填' }}
						</a-button>
						<a-button
							:disabled="busy || stopping"
							@click="editing ? (editing = false) : editAnswer(gate.candidate)"
						>
							{{ editing ? '取消修改' : '修改候选' }}
						</a-button>
						<a-button
							:disabled="busy || stopping"
							@click="decide('skip')"
							>跳过本题</a-button
						>
					</a-space>
				</a-card>
				<div
					v-if="run.questionResults?.length"
					class="question-results"
					role="region"
					aria-label="逐题答题结果"
					tabindex="0"
				>
					<table>
						<thead>
							<tr>
								<th scope="col">题号</th>
								<th scope="col">状态</th>
								<th scope="col">候选答案或原因</th>
							</tr>
						</thead>
						<tbody>
							<tr
								v-for="item in run.questionResults"
								:key="item.number"
							>
								<th scope="row">{{ item.number }}</th>
								<td>{{ questionTaskLabels[item.state] }}</td>
								<td>
									<span
										v-if="item.answer"
										class="answer-text"
										>{{ formatAnswer(item.answer) }}</span
									>
									<span
										v-if="item.appliedAnswer"
										class="answer-text"
									>
										· 实际回填 {{ formatAnswer(item.appliedAnswer) }}</span
									>
									<span v-if="item.answer && item.reason"> · </span>
									<span v-if="item.reason">{{ codeMessage(item.reason) }}</span>
								</td>
							</tr>
						</tbody>
					</table>
				</div>
			</template>
		</a-space>
	</a-modal>
</template>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { Message } from '@arco-design/web-vue';
import AnsweringPolicySettings from './AnsweringPolicySettings.vue';
import {
	ANSWERING_VERSION,
	CLI_LOGIN_ERRORS,
	DEEPSEEK_ANSWER_MODELS,
	DEFAULT_WORKBUDDY_CONCURRENCY,
	MAX_LISTENING_MINUTES,
	MAX_SUBJECTIVE_LENGTH,
	MAX_CODEX_CONCURRENCY,
	MAX_WORKBUDDY_CONCURRENCY,
	OPENAI_ANSWER_MODELS,
	TRAE_DEFAULT_MODEL,
	deepSeekEffortsForModel,
	isApiProvider,
	isCliProvider,
	isConnectableProvider,
	isTerminalRun,
	reasoningEffortsForModel,
	validAnswer,
	workBuddyModelEfforts,
	workBuddyModelLabel
} from '@ocs-desktop/common/web';
import type {
	AnswerTab,
	AnswerConnection,
	ApiProviderId,
	CliProviderId,
	CodexStatus,
	AnswerValue,
	QuestionSnapshot,
	QuestionTaskResult,
	ReasoningEffort,
	ReviewDecision,
	RunConfig,
	RunSnapshot,
	RunState
} from '@ocs-desktop/common/web';
import { bridge } from '../../utils/bridge';
import { onRendererEvent } from '../../utils/ipc';

const props = defineProps<{ browserUid: string }>();
const visible = ref(false);
const busy = ref(false);
const stopping = ref(false);
const error = ref('');
const detection = ref('');
const consent = ref(false);
const tabs = ref<AnswerTab[]>([]);
const tabsLoading = ref(false);
const pageId = ref('');
const run = ref<RunSnapshot>();
const savedSummary = ref<RunSnapshot['autoSummary']>();
const autoSummary = computed(() => (run.value ? run.value.autoSummary : savedSummary.value));
const settings = ref<RunConfig>();
const apiKey = ref('');
const savedKeys = ref<Record<ApiProviderId, boolean>>({ openai: false, deepseek: false });
const apiProviderNames: Record<ApiProviderId, string> = { openai: 'OpenAI API', deepseek: 'DeepSeek API' };
const codexStatus = ref<CodexStatus>();
const providerId = computed(() => {
	const id = settings.value?.primaryProvider;
	return isConnectableProvider(id) ? id : undefined;
});
const apiProvider = computed(() => (isApiProvider(providerId.value) ? providerId.value : undefined));
const authorized = computed(() => !!apiProvider.value && savedKeys.value[apiProvider.value]);
const concurrencySettings = computed(() => {
	if (providerId.value === 'codex') {
		return { field: 'codexConcurrency', max: MAX_CODEX_CONCURRENCY, defaultValue: MAX_CODEX_CONCURRENCY } as const;
	}
	if (providerId.value === 'workbuddy') {
		return {
			field: 'workBuddyConcurrency',
			max: MAX_WORKBUDDY_CONCURRENCY,
			defaultValue: DEFAULT_WORKBUDDY_CONCURRENCY
		} as const;
	}
	return undefined;
});
const concurrencyOptions = computed(() =>
	Array.from({ length: concurrencySettings.value?.max ?? 0 }, (_, index) => ({
		value: index + 1,
		label: index === 0 ? '1 题（逐题作答）' : `${index + 1} 题`
	}))
);
const questionConcurrency = computed({
	get: () => {
		const options = concurrencySettings.value;
		return options ? settings.value?.[options.field] ?? options.defaultValue : undefined;
	},
	set: (value: number | undefined) => {
		const field = concurrencySettings.value?.field;
		if (settings.value && field) settings.value[field] = value;
	}
});
const runConcurrency = computed(() => run.value?.workBuddyConcurrency ?? run.value?.codexConcurrency);
const runProviderName = computed(() => {
	const id = run.value?.providerId;
	if (isApiProvider(id)) return apiProviderNames[id];
	if (id === 'workbuddy') return 'WorkBuddy';
	if (id === 'trae') return 'TRAE';
	return 'Codex';
});
const summaryLocations = computed(() => {
	const summary = autoSummary.value;
	return (['start', 'end'] as const).map((key) => {
		const point = summary?.[key];
		const label = key === 'start' ? '起始' : '终止';
		return {
			label: label + '目录',
			point,
			tip: point ? `${label}页 · ${point.page}（本次第 ${point.pageNumber} 页）` : ''
		};
	});
});
const usageRows = computed(() => {
	const current = run.value;
	if (!current) return [];
	const total = { label: '当次任务总用量', usage: current.taskUsage };
	return current.pageId === pageId.value ? [{ label: '当页用量', usage: current.summary }, total] : [total];
});
const usageNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 8 });

function formatUsage(value: number, reports: number, settledCalls: number) {
	const missing = settledCalls - reports;
	if (!reports) return missing ? `未返回（${missing} 次）` : '待回报';
	return usageNumber.format(value) + (missing ? `（${missing} 次未返回）` : '');
}
const connecting = ref(false);
const preparingWorkBuddy = ref(false);
const workBuddyBrowserLogin = ref(false);
const waitingForLogin = ref<CliProviderId>();
const savedConfig = ref<RunConfig>();
const lastConnection = ref<Omit<AnswerConnection, 'codex'>>();
const connectionError = ref('');
const providerModels = computed(() =>
	lastConnection.value?.config.primaryProvider === providerId.value ? lastConnection.value?.models ?? [] : []
);
const canReuseLogin = computed(() => !!providerId.value && !apiKey.value && (!apiProvider.value || authorized.value));
const verified = computed(
	() => canReuseLogin.value && sameConnectionSettings(settings.value, lastConnection.value?.config)
);
const configured = computed(() => canReuseLogin.value && sameConnectionSettings(settings.value, savedConfig.value));

function sameConnectionSettings(current: RunConfig | undefined, saved: RunConfig | undefined) {
	if (!current?.modelId || !saved) return false;
	const reviewSettings = (config: RunConfig) =>
		config.reviewRounds > 0 && config.allowSameProviderReview
			? [config.reviewerModelId || config.modelId, config.reviewerReasoningEffort]
			: [];
	return (
		current.primaryProvider === saved.primaryProvider &&
		current.modelId === saved.modelId &&
		current.reasoningEffort === saved.reasoningEffort &&
		JSON.stringify(reviewSettings(current)) === JSON.stringify(reviewSettings(saved))
	);
}

const windows = /Windows/i.test(navigator.userAgent);
const providerGuides = {
	codex: 'https://learn.chatgpt.com/docs/codex/cli',
	workbuddy: 'https://www.codebuddy.cn/docs/cli/installation',
	trae: 'https://docs.trae.cn/cli_get-started-with-trae-cli-2',
	openai: 'https://platform.openai.com/api-keys',
	deepseek: 'https://platform.deepseek.com/api_keys'
};
const providerHint = computed(() => {
	if (providerId.value === 'trae') return 'TRAE 中国版 CLI 2.0 需要企业旗舰版账号。模型留空时使用 CLI 默认模型。';
	if (providerId.value === 'workbuddy')
		return windows
			? '连接需要 WorkBuddy Code CLI。首次连接会在浏览器中打开国内站授权，其他账号可选择使用终端登录。'
			: '连接需要 WorkBuddy Code CLI。首次连接会在浏览器中打开国内站授权，其他账号可复制终端登录命令。';
	if (windows && isCliProvider(providerId.value)) return '未登录时，一键连接会打开 PowerShell 并启动登录。';
	if (providerId.value === 'codex') return '使用本机 Codex 的 ChatGPT 登录和额度。';
	if (providerId.value === 'deepseek')
		return '密钥会在测试成功后加密保存在本机。有题图的练习请将主答及复核模型选为 deepseek-flash。';
	return '密钥会在测试成功后加密保存在本机。';
});
const loginCommand = computed(() => {
	if (providerId.value === 'codex') return 'codex login';
	if (providerId.value === 'workbuddy')
		return windows
			? `$env:CODEBUDDY_CONFIG_DIR = Join-Path $env:USERPROFILE '.ocs-workbuddy-code'; codebuddy`
			: 'CODEBUDDY_CONFIG_DIR="$HOME/.ocs-workbuddy-code" codebuddy';
	return '';
});
const modelOptions = computed(() => {
	const catalog = providerModels.value;
	const apiModels: readonly string[] = apiProvider.value === 'deepseek' ? DEEPSEEK_ANSWER_MODELS : OPENAI_ANSWER_MODELS;
	const choices = catalog.length
		? catalog
		: apiProvider.value
		? apiModels.map((id) => ({ id, name: id }))
		: providerId.value === 'trae'
		? [{ id: TRAE_DEFAULT_MODEL, name: 'TRAE 默认模型' }]
		: [];
	return [
		...new Set(
			[...choices.map(({ id }) => id), settings.value?.modelId, settings.value?.reviewerModelId].filter(
				(id): id is string => Boolean(id)
			)
		)
	].map((id) => {
		const name = choices.find((model) => model.id === id)?.name ?? id;
		if (providerId.value !== 'workbuddy') return { value: id, label: name };
		const label = workBuddyModelLabel(id, name, catalog.find((model) => model.id === id)?.creditMultiplier);
		const duplicateName = choices.some((model) => model.id !== id && model.name === name);
		return { value: id, label: label === name && duplicateName ? `${name} · ${id}` : label };
	});
});
const effortLabels: Record<ReasoningEffort, string> = {
	none: '关闭推理',
	minimal: '极低',
	low: '低',
	medium: '中',
	high: '高',
	xhigh: '很高',
	max: '最高'
};
const reviewerModel = computed(() => settings.value?.reviewerModelId || settings.value?.modelId || '');

function modelEfforts(model: string) {
	if (apiProvider.value === 'openai') return reasoningEffortsForModel(model);
	if (apiProvider.value === 'deepseek') return deepSeekEffortsForModel(model);
	const reported = providerModels.value.find(({ id }) => id === model)?.efforts ?? [];
	return providerId.value === 'workbuddy' ? workBuddyModelEfforts(model, reported) : reported;
}

function effortOptions(model: string) {
	return [
		{ value: 'default', label: '模型默认' },
		...modelEfforts(model).map((value) => ({ value, label: effortLabels[value] }))
	];
}

const mainEffortOptions = computed(() => effortOptions(settings.value?.modelId ?? ''));
const reviewEffortOptions = computed(() => effortOptions(reviewerModel.value));
const editing = ref(false);
const single = ref('');
const multiple = ref<string[]>([]);
const judgement = ref('');
const blanks = ref<string[]>([]);
const subjectiveText = ref('');
const matches = ref<string[]>([]);
const gate = computed(() => run.value?.gate);
const selected = computed(() => tabs.value.find((tab) => tab.pageId === pageId.value));
const differentTask = computed(() => {
	const current = run.value;
	const tab = selected.value;
	return (
		!!current &&
		!!tab &&
		(current.pageId !== tab.pageId || (!!tab.taskId && !!current.taskId && tab.taskId !== current.taskId))
	);
});
const canSwitchTask = computed(
	() => run.value?.state === 'AWAITING_SUBMIT' && differentTask.value && !!selected.value?.taskId
);
const active = computed(() => !!run.value && !isTerminalRun(run.value.state));
const multipleAssessments = computed(() =>
	active.value ? run.value?.multiplePendingAssessments : selected.value?.multiplePendingAssessments
);
const manualMultiple = computed(
	() =>
		multipleAssessments.value &&
		(active.value
			? run.value?.submitPolicy === 'manual'
			: settings.value?.submitPolicy === 'manual' && settings.value.listeningSubmitPolicy === 'manual')
);
const canResume = computed(
	() => run.value?.state === 'PAUSED' || (run.value?.state === 'BLOCKED_MANUAL' && !gate.value)
);
const verdictLabels = { agree: '一致', disagree: '有分歧', uncertain: '不确定' };
const stateLabels: Record<RunState, string> = {
	PREFLIGHT: '预检中',
	TRANSCRIBING: '读取题组音频并在本机转写',
	PROBING: '探测当前页',
	ANSWERING: '初答中',
	REVIEWING: '复核中',
	AWAITING_MANUAL_REVIEW: '等待人工审核',
	APPLYING: '回填并核验中',
	AWAITING_SUBMIT: '等待手动提交',
	SUBMITTING: '自动提交中',
	NAVIGATING: '检查下一任务点',
	PAUSED: '已暂停',
	BLOCKED_MANUAL: '需要人工处理',
	COMPLETED: '完成',
	PARTIALLY_COMPLETED: '部分完成',
	CANCELLED: '已停止',
	FAILED: '运行失败'
};

const questionTaskLabels: Record<QuestionTaskResult['state'], string> = {
	QUEUED: '排队中',
	ANSWERING: '作答中',
	REVIEWING: '复核中',
	READY: '答案已就绪',
	AWAITING_MANUAL_REVIEW: '待人工确认',
	APPLYING: '回填中',
	APPLIED: '已回填',
	PRESERVED: '已保留原答案',
	SKIPPED: '已跳过',
	FAILED: '失败',
	PAUSED: '已暂停',
	CANCELLED: '已取消'
};
const reviewTitle = computed(() => {
	const title = run.value?.state === 'BLOCKED_MANUAL' ? '复核分歧，等待定稿' : '逐题人工审核';
	const item = run.value?.questionResults?.find(({ questionId }) => questionId === gate.value?.question.questionId);
	return item ? `第 ${item.number} 题 · ${title}` : title;
});

function codeMessage(code: string) {
	const labels: Record<string, string> = {
		WORKER_UNAVAILABLE: '专用浏览器不可用。请检查内置 Chrome 后重新打开。',
		PLATFORM_UNSUPPORTED: '请选择已就绪的超星页面。',
		PLATFORM_MANUAL_REQUIRED: '请在浏览器完成登录或页面验证，再继续。',
		QUESTION_UNSUPPORTED: '当前题型、字体或控件暂不支持。',
		QUESTION_TYPE_UNSUPPORTED: '无法识别题型，或该题型暂不支持。',
		QUESTION_CONTENT_UNAVAILABLE: '无法完整读取题干、阅读材料或选项。',
		QUESTION_CONTROLS_UNSUPPORTED: '无法识别可回填的答题控件。',
		QUESTION_PARTIAL_ANSWER: '部分题目已有未填完的答案。已保留原内容，请在浏览器补齐后重新识别。',
		QUESTION_AUDIO_UNAVAILABLE: '无法取得当前听力题组的完整音频，请在专用浏览器中人工处理。',
		LISTENING_SETUP_REQUIRED: '听力转写环境不可用。Windows 安装版可重新运行安装程序，开发版请按说明配置。',
		LISTENING_TOO_LONG: `音频超过本机转写的 ${MAX_LISTENING_MINUTES} 分钟上限，请人工作答。`,
		LISTENING_TIMEOUT: '本机听力转写超时，请稍后重试或人工作答。',
		LISTENING_TRANSCRIPTION_FAILED: '音频未能完整转写或没有可用语音，请人工核对。',
		QUESTION_IMAGE_UNAVAILABLE: '无法获取题图或特殊字体的渲染图像。',
		PAGE_NOT_READY: '页面尚未就绪。请等题目或任务内容加载完成，再重新探测。',
		PAGE_STALE: '题面或测验已变化，请回到本次运行的测验页后重新探测。',
		REVIEW_UNAVAILABLE: '请允许使用同一供应商复核，或将复核轮次设为 0。',
		REVIEW_INCONSISTENT: '至少一轮复核存在分歧或不确定。',
		REVIEW_STALE: '审核已失效，请刷新运行状态。',
		PROVIDER_UNAUTHORIZED: '请检查密钥和系统凭证存储。',
		PROVIDER_UNAVAILABLE: '答题服务暂未完成请求，请稍后重试。',
		PROVIDER_NETWORK: '连接答题服务时发生网络错误，请检查当前代理或网络。',
		PROVIDER_TIMEOUT: '等待答题供应商响应超时，请稍后重试。',
		PROVIDER_ACCESS_DENIED: '答题服务拒绝访问，请检查 API 账号权限和接入区域。',
		PROVIDER_QUOTA: '当前供应商余额或额度不足，请检查所选账号的用量。',
		PROVIDER_RATE_LIMITED: '答题服务请求触发限流，请稍后再试。',
		PROVIDER_MODEL_UNAVAILABLE: '当前账号无法使用所选模型，或未发现可选模型。可尝试手动输入账号支持的模型 ID。',
		PROVIDER_REQUEST_INVALID: '答题服务拒绝了请求参数，请查看错误代码。',
		PROVIDER_BAD_OUTPUT: 'Agent 返回的结果未通过结构或题目校验。',
		CODEX_NOT_FOUND: '未找到本机 Codex。请安装 Codex 客户端或 CLI。',
		CODEX_LOGIN_REQUIRED: '请在本机 Codex 使用 ChatGPT 账号登录，然后刷新连接。',
		CODEX_LIMIT_REACHED: '当前 Codex 登录账号已达用量限制，请等额度恢复后再继续。',
		CODEX_UNAVAILABLE: '本机 Codex 请求失败，请检查登录、网络和客户端版本。',
		TRAE_NOT_FOUND: '未找到 TraeCode CLI 2.0。请按官方说明安装后重试。',
		TRAE_EDITOR_ONLY: '已检测到 TRAE 桌面编辑器。企业旗舰版用户安装独立的 TRAE CLI 2.0 后可连接。',
		TRAE_LOGIN_REQUIRED: 'TRAE 登录尚未完成。请使用有 CLI 权限的企业旗舰版账号授权。',
		PROVIDER_LOGIN_WINDOW_FAILED: '无法打开 PowerShell 登录窗口。请复制登录命令，在 PowerShell 手动执行。',
		TRAE_UNAVAILABLE: 'TRAE 调用失败。请检查 CLI 2.0 版本、账号权限、网络和本机沙箱初始化。',
		WORKBUDDY_NOT_FOUND: '未找到 WorkBuddy Code CLI。请按官方安装说明安装，并用 codebuddy --version 验证后重试。',
		WORKBUDDY_INSTALL_FAILED: 'WorkBuddy Code CLI 安装失败。请检查网络后重新连接，或按官方安装说明手动安装。',
		WORKBUDDY_BROWSER_LOGIN_FAILED: '浏览器授权未完成。请重试，或使用终端登录。',
		WORKBUDDY_LOGIN_REQUIRED: '请在 ~/.ocs-workbuddy-code 的 CLI 配置中登录 WorkBuddy 订阅账号。',
		WORKBUDDY_CONFIG_UNSUPPORTED: 'WorkBuddy 专用配置检测到自定义模型。请使用官方订阅模型。',
		WORKBUDDY_UNAVAILABLE: 'WorkBuddy CLI 请求未完成。请检查 CLI 版本、账号权限和网络。',
		WORKBUDDY_EFFORT_UNAVAILABLE: 'WorkBuddy 当前模型无法使用所选思考强度。请刷新模型列表并重新选择。',
		ANSWER_ABSTAINED: 'Agent 无法可靠作答。',
		BUDGET_EXCEEDED: '达到本次运行的模型调用上限。',
		APPLY_UNCONFIRMED: '回填结果未确认，请在浏览器检查当前答案。',
		SUBMIT_UNKNOWN: '尚未确认本次测验是否提交成功。请先核实浏览器中的结果，再查询提交回执，避免重复提交。',
		SUBMIT_INCOMPLETE: '提交前发现答案未填写完整。请在浏览器检查缺漏，再重新探测。',
		SUBMIT_ANSWER_CHANGED: '提交前发现答案已变动。请在浏览器核对答案和确认弹窗，再重新探测。',
		SUBMIT_CROSS_ORIGIN: '确认弹窗与答题表单位于不同来源。请在专用浏览器核对并手动提交，再查询回执。',
		SUBMIT_MULTIPLE_ASSESSMENTS: '检测到多份待交测验，已阻止自动提交。请刷新标签页，核对后逐份手动提交。',
		SUBMIT_MANUAL_REQUIRED: '请在专用浏览器补答剩余题目并手动提交，再查询回执。',
		SUBMIT_NOT_READY: '测验表单或提交按钮尚未就绪。请检查按钮是否可点击，再重新探测。',
		SUBMIT_CONTROL_BLOCKED: '已找到提交按钮，但当前无法点击。请检查页面遮挡或按钮禁用状态，再点「重新探测并继续」。',
		SUBMIT_CONFIRM_NOT_READY: '未找到可安全点击的提交确认按钮。请检查页面提示和剩余题目，再重新探测。',
		NAVIGATION_UNCONFIRMED: '未能确认已进入下一任务点，请在专用浏览器检查课程进度。',
		INVALID_CONFIG: '请检查模型 ID、复核设置和密钥格式。',
		CONCURRENT_RUN: '已有运行，请恢复或停止该运行。',
		COMMAND_INVALID: '当前状态无法执行该操作。',
		PROTOCOL_MISMATCH: '答题协议版本不一致。'
	};
	return labels[code] ?? '操作失败，请重试。';
}

function messageFor(error: unknown) {
	const message = error instanceof Error ? error.message : '';
	if (message === 'An object could not be cloned.') return '答题面板无法同步数据。请重新打开面板后重试。';
	return codeMessage(message);
}

async function action(task: () => Promise<void>) {
	if (busy.value) return;
	busy.value = true;
	error.value = '';
	try {
		await task();
	} catch (failure) {
		error.value = messageFor(failure);
	} finally {
		busy.value = false;
	}
}

function merge(value: RunSnapshot | undefined) {
	if (!value) return;
	const previous = run.value;
	if (
		!previous ||
		(value.runId === previous.runId ? value.lastSeq >= previous.lastSeq : value.startedAt > previous.startedAt)
	) {
		run.value = value;
		if (previous && (previous.pageNumber !== value.pageNumber || previous.runId !== value.runId)) detection.value = '';
		if (
			visible.value &&
			previous?.runId === value.runId &&
			previous.state !== value.state &&
			(value.state === 'AWAITING_SUBMIT' || (value.state !== 'CANCELLED' && isTerminalRun(value.state)))
		) {
			// 自动翻页仍沿用同一标签页，需同步最新测验身份及待交数量。
			const previousTabs = tabs.value;
			bridge.methods
				.answeringListTabs(props.browserUid)
				.then((next) => {
					if (
						visible.value &&
						tabs.value === previousTabs &&
						run.value?.runId === value.runId &&
						run.value.lastSeq === value.lastSeq
					)
						setTabs(next);
				})
				.catch(() => {});
		}
	}
}

let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let refreshRunId = '';
const unsubscribe = onRendererEvent('answering-run', (uid, runId, seq) => {
	if (!visible.value || uid !== props.browserUid || (run.value?.runId === runId && run.value.lastSeq >= seq)) return;
	refreshRunId = runId;
	// 并发答题时 publish 很频繁，合并成一次快照拉取，避免 IPC 与渲染风暴。
	if (refreshTimer) return;
	refreshTimer = setTimeout(() => {
		refreshTimer = undefined;
		const target = refreshRunId;
		bridge.methods
			.answeringGetRun(target)
			.then(merge)
			.catch(() => {});
	}, 80);
});
onUnmounted(() => {
	if (refreshTimer) clearTimeout(refreshTimer);
	unsubscribe();
	cancelWorkBuddyBrowserLogin();
});
watch(
	() => gate.value?.reviewToken,
	() => {
		editing.value = false;
	}
);
function isStudyTab(tab: AnswerTab) {
	return tab.platform === 'chaoxing' && /\/mycourse\/studentstudy\/?$/i.test(tab.url);
}

watch(
	[pageId, () => selected.value?.url, () => selected.value?.taskId],
	([id, url, task], [previousId, previousUrl, previousTask]) => {
		detection.value = '';
		// 同一标签首次就绪为资料页时保留刚勾选的授权，切换测验仍须重新授权。
		const tab = selected.value;
		const readyMaterial = tab && isStudyTab(tab) && !tab.hasQuestions && !previousTask && task;
		if (id !== previousId || url !== previousUrl || !readyMaterial) consent.value = false;
	}
);

// 面板可能在章节附件尚未挂载时打开。仅探测同一标签，避免覆盖刷新、手动切换或已开始的任务。
watch(
	() => {
		const tab = selected.value;
		if (visible.value && !active.value && !busy.value && !tabsLoading.value && tab && !tab.taskId && isStudyTab(tab))
			return tab.pageId;
	},
	(id, _, onCleanup) => {
		if (!id) return;
		let cancelled = false;
		let remaining = 8;
		const probe = async () => {
			const current = selected.value;
			const next = await bridge.methods.answeringListTabs(props.browserUid).catch(() => undefined);
			if (cancelled || selected.value !== current) return;
			const ready = next?.find((tab) => tab.pageId === id && tab.url === current?.url && tab.taskId);
			if (ready) {
				tabs.value = tabs.value.map((tab) => (tab.pageId === id ? ready : tab));
			} else if (--remaining > 0) timer = setTimeout(probe, 1250);
		};
		let timer = setTimeout(probe, 650);
		onCleanup(() => {
			cancelled = true;
			clearTimeout(timer);
		});
	}
);
watch(visible, (open) => {
	if (!open) {
		cancelWorkBuddyBrowserLogin();
		apiKey.value = '';
		savedConfig.value = undefined;
		lastConnection.value = undefined;
		connectionError.value = '';
		// 额度是连接时快照，关闭面板后避免显示旧账号/旧额度；重开需重新连接获取。
		codexStatus.value = undefined;
		if (refreshTimer) {
			clearTimeout(refreshTimer);
			refreshTimer = undefined;
		}
		refreshRunId = '';
	}
});

function setTabs(next: AnswerTab[]) {
	tabs.value = next;
	if (active.value) {
		pageId.value = run.value?.pageId ?? '';
		return;
	}
	const questionTabs = next.filter((tab) => tab.hasQuestions || tab.taskId);
	const studyTabs = next.filter(isStudyTab);
	const candidates = questionTabs.length
		? questionTabs
		: studyTabs.length
		? studyTabs
		: next.filter((tab) => tab.platform === 'chaoxing');
	if (candidates.some((tab) => tab.pageId === pageId.value)) return;
	if (candidates.length === 1) pageId.value = candidates[0].pageId;
	else if (candidates.length || !selected.value) pageId.value = '';
}

let showing = false;
async function showPanel() {
	visible.value = true;
	if (showing) return;
	showing = true;
	error.value = '';
	const settingsBefore = settings.value ? JSON.stringify(settings.value) : '';
	const savedBefore = savedConfig.value ? JSON.stringify(savedConfig.value) : '';
	try {
		const [{ config, hasKey, hasDeepSeekKey, lastConnection: connection }, browserRun] = await Promise.all([
			bridge.methods.answeringGetSettings(),
			bridge.methods.answeringGetBrowserRun(props.browserUid)
		]);
		if (!visible.value) return;
		// 初始加载返回前用户已改动/保存表单时，不覆盖本地编辑。
		const unchanged =
			(!settings.value || JSON.stringify(settings.value) === settingsBefore) &&
			(!savedConfig.value || JSON.stringify(savedConfig.value) === savedBefore);
		if (!connecting.value) {
			savedKeys.value = { openai: hasKey, deepseek: hasDeepSeekKey };
			lastConnection.value = connection;
			if (unchanged) {
				settings.value = config;
				savedConfig.value = { ...config };
			}
		}
		merge(browserRun);
		if (!run.value) {
			savedSummary.value = await bridge.methods.answeringGetLastAutoSummary(props.browserUid).catch(() => undefined);
			if (!visible.value) return;
		}
		// 标签页计算可能排在长命令之后，不阻塞设置与运行态展示。
		tabsLoading.value = true;
		bridge.methods
			.answeringListTabs(props.browserUid)
			.then((tabs) => {
				if (visible.value) setTabs(tabs);
			})
			.catch(() => {})
			.finally(() => {
				tabsLoading.value = false;
			});
	} catch (failure) {
		if (visible.value) error.value = messageFor(failure);
	} finally {
		showing = false;
	}
}

function refresh() {
	return action(async () => {
		const [browserTabs, browserRun] = await Promise.all([
			bridge.methods.answeringListTabs(props.browserUid).catch(() => undefined),
			bridge.methods.answeringGetBrowserRun(props.browserUid)
		]);
		merge(browserRun);
		if (browserTabs) setTabs(browserTabs);
	});
}

function refreshOnFocus() {
	if (visible.value && tabs.value.length) refresh().catch(() => {});
}

window.addEventListener('focus', refreshOnFocus);
onUnmounted(() => window.removeEventListener('focus', refreshOnFocus));

function openBrowser() {
	return action(async () => {
		setTabs(await bridge.methods.answeringOpenBrowser(props.browserUid));
	});
}

function closeBrowser() {
	return action(async () => {
		await bridge.methods.answeringCloseBrowser(props.browserUid);
		setTabs([]);
	});
}

function removeKey() {
	const id = apiProvider.value;
	if (!id) return;
	return action(async () => {
		savedKeys.value[id] =
			id === 'deepseek'
				? await bridge.methods.answeringRemoveDeepSeekKey()
				: await bridge.methods.answeringRemoveOpenAIKey();
		apiKey.value = '';
		if (lastConnection.value?.config.primaryProvider === id) lastConnection.value = undefined;
	});
}

function openProviderGuide() {
	const id = providerId.value;
	if (id) return bridge.methods.shellOpenExternal(providerGuides[id]).catch(() => Message.error('无法打开链接'));
}

async function copyLoginCommand() {
	const id = providerId.value;
	let command = loginCommand.value;
	if (id === 'trae') {
		try {
			command = await bridge.methods.answeringTraeLoginCommand();
		} catch (failure) {
			if (providerId.value === id) connectionError.value = messageFor(failure);
			return;
		}
	}
	if (!command || providerId.value !== id) return;
	try {
		await bridge.methods.clipboardWriteText(command);
		Message.success(windows ? '已复制，请粘贴到 PowerShell 执行。' : '已复制，请粘贴到终端执行。');
	} catch {
		Message.error('无法复制登录命令');
	}
}

function cancelWorkBuddyBrowserLogin() {
	if (workBuddyBrowserLogin.value) {
		return bridge.methods.answeringCancelWorkBuddyBrowserLogin().catch(() => {});
	}
}

function connectProvider(offerInstallOnly = false, useTerminal = false) {
	if (active.value || !settings.value || !providerId.value) return;
	const config = { ...settings.value };
	const key = isApiProvider(config.primaryProvider) ? apiKey.value.trim() : '';
	return action(async () => {
		connecting.value = true;
		connectionError.value = '';
		try {
			if (windows && config.primaryProvider === 'workbuddy') {
				preparingWorkBuddy.value = true;
				const installation = await bridge.methods.answeringOfferWorkBuddyCliInstall().finally(() => {
					preparingWorkBuddy.value = false;
				});
				if (installation === 'cancelled' || (offerInstallOnly && installation !== 'installed')) return;
			} else if (offerInstallOnly) return;
			if (!visible.value || active.value || providerId.value !== config.primaryProvider) return;
			const connect = () => bridge.methods.answeringConnectProvider(config, key || undefined);
			const result = await connect().catch(async (failure: unknown) => {
				const provider = config.primaryProvider;
				if (
					!visible.value ||
					!isCliProvider(provider) ||
					!(failure instanceof Error) ||
					failure.message !== CLI_LOGIN_ERRORS[provider]
				)
					throw failure;
				waitingForLogin.value = provider;
				try {
					if (provider === 'workbuddy' && !useTerminal) {
						workBuddyBrowserLogin.value = true;
						if (!(await bridge.methods.answeringLaunchWorkBuddyBrowserLogin())) return;
					} else {
						if (!windows) throw failure;
						await bridge.methods.answeringLaunchProviderLogin(provider);
					}
				} finally {
					waitingForLogin.value = undefined;
					workBuddyBrowserLogin.value = false;
				}
				if (visible.value && !active.value) return connect();
			});
			if (!result) return;
			if (key && isApiProvider(config.primaryProvider)) savedKeys.value[config.primaryProvider] = true;
			if (!visible.value) return;
			apiKey.value = '';
			settings.value = result.config;
			savedConfig.value = { ...result.config };
			lastConnection.value = { config: { ...result.config }, models: result.models };
			codexStatus.value = result.codex;
		} catch (failure) {
			if (visible.value) connectionError.value = messageFor(failure);
		} finally {
			connecting.value = false;
		}
	});
}

function quotaWindow(minutes: number) {
	if (minutes % 1440 === 0) return `${minutes / 1440} 天窗口`;
	if (minutes % 60 === 0) return `${minutes / 60} 小时窗口`;
	return `${minutes} 分钟窗口`;
}

function selectProvider(value: unknown) {
	if (!settings.value || !isConnectableProvider(value) || providerId.value === value) return;
	settings.value = {
		...settings.value,
		primaryProvider: value,
		modelId: '',
		reviewerModelId: '',
		reasoningEffort: undefined,
		reviewerReasoningEffort: undefined
	};
	apiKey.value = '';
	connectionError.value = '';
	codexStatus.value = undefined;
	consent.value = false;
	if (value === 'workbuddy' && windows) return connectProvider(true);
}

function setReasoningEffort(field: 'reasoningEffort' | 'reviewerReasoningEffort', value: unknown) {
	if (!settings.value) return;
	const model = field === 'reasoningEffort' ? settings.value.modelId : reviewerModel.value;
	settings.value[field] = modelEfforts(model).find((effort) => effort === value);
}

function setModel(field: 'modelId' | 'reviewerModelId', value: unknown) {
	if (!settings.value) return;
	settings.value[field] = typeof value === 'string' ? value.trim() : '';
	setReasoningEffort('reasoningEffort', settings.value.reasoningEffort);
	setReasoningEffort('reviewerReasoningEffort', settings.value.reviewerReasoningEffort);
}

async function persistConfig() {
	// RunConfig 字段均为基本类型，复制后再跨 Electron 进程传递。
	if (settings.value) {
		settings.value = await bridge.methods.answeringSetConfig({ ...settings.value });
		savedConfig.value = { ...settings.value };
	}
}

function saveSettings() {
	return action(async () => {
		await persistConfig();
		Message.success('答题设置已保存');
	});
}

function detect() {
	return action(async () => {
		setTabs(await bridge.methods.answeringListTabs(props.browserUid));
		if (!selected.value) {
			await nextTick();
			detection.value = tabs.value.some((tab) => tab.platform === 'chaoxing')
				? '有多个超星标签页，请选择要识别的标签页。'
				: '请在专用浏览器打开超星练习，或选择要检查的标签页。';
			return;
		}
		const found = await bridge.methods.answeringDetectCurrentPage(props.browserUid, pageId.value);
		if (!found.blockedReason && !selected.value?.taskId) {
			setTabs(await bridge.methods.answeringListTabs(props.browserUid));
			await nextTick();
		}
		if (found.blockedReason) detection.value = codeMessage(found.blockedReason);
		else if (!found.questions.length)
			detection.value =
				settings.value?.submitPolicy === 'auto'
					? '已确认没有待答题，当前仍停留在原任务。'
					: '当前任务无待答题。人工提交模式会停留在本页。';
		else {
			const unsupported = found.questions.flatMap((item) =>
				item.unsupportedReason ? [codeMessage(item.unsupportedReason)] : []
			);
			const reasons = [...new Set(unsupported)];
			const audio = new Set(found.questions.flatMap(({ listening }) => (listening?.audioId ? [listening.audioId] : [])))
				.size;
			const listeningStatus = audio ? '已找到 ' + audio + ' 段听力音频的来源。' : '';
			detection.value =
				'识别到 ' +
				found.questions.length +
				' 题，其中 ' +
				unsupported.length +
				' 题需人工处理。' +
				listeningStatus +
				reasons.join('');
		}
	});
}

function start() {
	return action(async () => {
		const previous = selected.value;
		setTabs(await bridge.methods.answeringListTabs(props.browserUid));
		if (!previous?.taskId || selected.value?.pageId !== previous.pageId || selected.value?.taskId !== previous.taskId) {
			consent.value = false;
			await nextTick();
			detection.value = '标签页或测验已变化，请核对当前页面并重新勾选后开始。';
			return;
		}
		if (!consent.value) return;
		consent.value = false;
		await persistConfig();
		detection.value = '';
		merge(
			await bridge.methods.answeringStartRun({
				schemaVersion: ANSWERING_VERSION,
				browserUid: props.browserUid,
				pageId: previous.pageId,
				taskId: previous.taskId,
				commandId: crypto.randomUUID(),
				manualSubmitForMultiple: true,
				confirmProviderData: true
			})
		);
	});
}

function switchTask() {
	return action(async () => {
		if (!canSwitchTask.value || !run.value) return;
		const previous = run.value;
		setTabs(await bridge.methods.answeringListTabs(props.browserUid));
		if (!canSwitchTask.value || run.value.runId !== previous.runId) return;
		merge(await bridge.methods.answeringStopRun(previous.runId));
		detection.value = '';
		consent.value = false;
	});
}

function control(actionName: 'pause' | 'resume' | 'stop') {
	return action(async () => {
		if (!run.value) return;
		const methods = bridge.methods;
		const runId = run.value.runId;
		merge(
			await (actionName === 'pause'
				? methods.answeringPauseRun(runId)
				: actionName === 'resume'
				? methods.answeringResumeRun(runId)
				: methods.answeringStopRun(runId))
		);
	});
}

async function stop() {
	const current = run.value;
	if (!current || stopping.value) return;
	// 停止不复用全局 busy：暂停正在等待长任务时也必须能强制终止。
	stopping.value = true;
	error.value = '';
	try {
		merge(await bridge.methods.answeringStopRun(current.runId));
	} catch (failure) {
		error.value = messageFor(failure);
	} finally {
		stopping.value = false;
	}
}

function confirmSubmitted() {
	return action(async () => {
		if (run.value) merge(await bridge.methods.answeringConfirmSubmitted(run.value.runId));
	});
}

function exportDiagnostics() {
	return action(async () => {
		if (run.value && (await bridge.methods.answeringExportDiagnostics(run.value.runId)))
			Message.success('已导出脱敏诊断。');
	});
}

function formatAnswer(answer: AnswerValue, question?: QuestionSnapshot) {
	if ('value' in answer) return answer.value ? '正确' : '错误';
	if ('matches' in answer)
		return answer.matches.map((id, index) => `${question?.matchItems?.[index]?.id ?? index + 1} → ${id}`).join(' / ');
	if ('text' in answer) return answer.text;
	if ('blanks' in answer) return answer.blanks.join(' / ');
	const ids = 'optionId' in answer ? [answer.optionId] : answer.optionIds;
	return ids
		.map((id) => {
			const optionText = question?.options.find((option) => option.id === id)?.text;
			if (optionText) return optionText;
			const number = Number(/^option-(\d+)$/.exec(id)?.[1]);
			if (!number) return id;
			return number <= 26 ? String.fromCharCode(64 + number) : `第 ${number} 项`;
		})
		.join(' / ');
}

function editAnswer(answer: AnswerValue) {
	single.value = 'optionId' in answer ? answer.optionId : '';
	multiple.value = 'optionIds' in answer ? [...answer.optionIds] : [];
	judgement.value = 'value' in answer ? String(answer.value) : '';
	blanks.value = 'blanks' in answer ? [...answer.blanks] : [];
	subjectiveText.value = 'text' in answer ? answer.text : '';
	matches.value = 'matches' in answer ? [...answer.matches] : [];
	editing.value = true;
}

function decide(decision: ReviewDecision['action']) {
	return action(async () => {
		const current = gate.value;
		const currentRun = run.value;
		if (!current || !currentRun) return;
		let answer: AnswerValue | undefined;
		if (decision === 'edit') {
			const kind = current.question.kind;
			answer =
				kind === 'single'
					? { optionId: single.value }
					: kind === 'multiple'
					? { optionIds: [...multiple.value] }
					: kind === 'judgement'
					? { value: judgement.value === 'true' }
					: kind === 'subjective'
					? { text: subjectiveText.value }
					: kind === 'matching' || kind === 'sorting'
					? { matches: [...matches.value] }
					: { blanks: [...blanks.value] };
			if (!validAnswer(current.question, answer)) {
				error.value = kind === 'subjective' ? '请填写主观题答案。' : '请填写有效选项或全部空位。';
				return;
			}
		}
		const request = {
			runId: currentRun.runId,
			questionId: current.question.questionId,
			pageRevision: current.pageRevision,
			reviewToken: current.reviewToken,
			action: decision,
			answer
		};
		merge(
			await (currentRun.state === 'BLOCKED_MANUAL'
				? bridge.methods.answeringResolveConflict(request)
				: bridge.methods.answeringResolveManualReview(request))
		);
	});
}
</script>

<style lang="less" scoped>
.answering-entry {
	margin: 0.5rem;
}
.answer-text {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}

.auto-summary {
	display: flex;
	flex-wrap: wrap;
	gap: 6px 18px;
	align-items: baseline;
	padding: 10px 12px;
	background: var(--color-fill-2);
	border-radius: 6px;
	overflow-wrap: anywhere;
	small {
		color: var(--color-text-3);
	}
	.summary-directory {
		cursor: help;
		color: rgb(var(--primary-6));
		text-decoration: underline dotted;
		text-underline-offset: 3px;
	}
}
.page-usage {
	margin: 0;
}
.question-image {
	display: block;
	max-width: 100%;
	max-height: 240px;
}
.question-results {
	max-height: 14rem;
	overflow: auto;
	table {
		width: 100%;
		border-collapse: collapse;
	}
	th,
	td {
		padding: 0.4rem 0.6rem;
		border-bottom: 1px solid var(--color-border-2);
		text-align: left;
		vertical-align: top;
	}
	th,
	td:nth-child(2) {
		white-space: nowrap;
	}
	td:last-child {
		overflow-wrap: anywhere;
	}
}
.tab-url,
.question {
	overflow-wrap: anywhere;
	white-space: pre-wrap;
}
</style>
