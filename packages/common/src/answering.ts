export const ANSWERING_VERSION = '1.0';
export const MAX_CODEX_CONCURRENCY = 5;
export const DEFAULT_WORKBUDDY_CONCURRENCY = 3;
export const MAX_WORKBUDDY_CONCURRENCY = 5;

export type TriggerMode = 'manual' | 'auto';
export type SubmitPolicy = 'manual' | 'auto';
export type ReviewMode = 'verify' | 'independent';
export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const REASONING_EFFORTS: readonly ReasoningEffort[] = [
	'none',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
	'max'
];
export const WORKBUDDY_REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type WorkBuddyReasoningEffort = (typeof WORKBUDDY_REASONING_EFFORTS)[number];

export interface WorkBuddyModel {
	id: string;
	name: string;
	efforts: WorkBuddyReasoningEffort[];
	creditMultiplier?: number;
}

// CLI 启动时的模型目录可能暂缺免积分版或其强度信息，但该模型支持直接指定 high。
export function workBuddyModelEfforts(
	id: string,
	reported: readonly ReasoningEffort[] = []
): readonly ReasoningEffort[] {
	if (id === 'hy4flash-free' && !reported.includes('high')) return [...reported, 'high'];
	return reported;
}

export function workBuddyModelLabel(id: string, name: string, creditMultiplier?: number) {
	if (id !== 'hy4flash' && id !== 'hy4flash-free') return name;
	const free = creditMultiplier === undefined ? id === 'hy4flash-free' : creditMultiplier === 0;
	const rate =
		creditMultiplier === undefined
			? ''
			: ` · ${creditMultiplier.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}×`;
	return `HY4 Flash · ${free ? '免积分版' : '消耗积分版'}${rate} · ${id}`;
}

/** 依据 OpenAI 模型文档列出支持的档位，日期快照沿用同系列的能力。 */
export function reasoningEffortsForModel(model: string): readonly ReasoningEffort[] {
	switch (model.replace(/-\d{4}-\d{2}-\d{2}$/, '')) {
		case 'gpt-6.2-astra':
		case 'gpt-6.2-sol':
			return ['low', 'medium', 'high', 'xhigh', 'max'];
		case 'gpt-6.1-terra':
		case 'gpt-6-luna':
		case 'gpt-5.6':
		case 'gpt-5.6-terra':
		case 'gpt-5.6-sol':
			return ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
		case 'gpt-5.4-mini':
			return ['none', 'low', 'medium', 'high', 'xhigh'];
		case 'gpt-5':
		case 'gpt-5-mini':
		case 'gpt-5-nano':
			return ['minimal', 'low', 'medium', 'high'];
		default:
			return [];
	}
}
export type ReviewVerdict = 'agree' | 'disagree' | 'uncertain';
export type BlockedAction = 'stay' | 'skip';
export type ProviderId = 'deepseek' | 'trae' | 'workbuddy' | 'openai' | 'codex';
export type ConnectableProvider = ProviderId;
export type ApiProviderId = Extract<ProviderId, 'openai' | 'deepseek'>;
export const CLI_LOGIN_ERRORS = {
	codex: 'CODEX_LOGIN_REQUIRED',
	workbuddy: 'WORKBUDDY_LOGIN_REQUIRED',
	trae: 'TRAE_LOGIN_REQUIRED'
} as const;
export type CliProviderId = keyof typeof CLI_LOGIN_ERRORS;
export const TRAE_DEFAULT_MODEL = 'default';
export const DEEPSEEK_IMAGE_MODEL = 'deepseek-flash';
export const DEEPSEEK_ANSWER_MODELS = [DEEPSEEK_IMAGE_MODEL, 'deepseek-v4-pro'] as const;
export const OPENAI_ANSWER_MODELS = [
	'gpt-5.4-mini',
	'gpt-6-luna',
	'gpt-6.2-sol',
	'gpt-6.2-astra',
	'gpt-5.6-terra',
	'gpt-5.6-sol',
	'gpt-5-mini',
	'gpt-4.1-mini'
] as const;

export function deepSeekEffortsForModel(model: string): readonly ReasoningEffort[] {
	return DEEPSEEK_ANSWER_MODELS.some((id) => id === model) ? ['none', 'low', 'high', 'max'] : [];
}

export function isApiProvider(id: unknown): id is ApiProviderId {
	return id === 'openai' || id === 'deepseek';
}

export function isCliProvider(id: unknown): id is CliProviderId {
	return id === 'codex' || id === 'workbuddy' || id === 'trae';
}

export function isConnectableProvider(id: unknown): id is ConnectableProvider {
	return isApiProvider(id) || isCliProvider(id);
}

export interface CodexStatus {
	models: { id: string; name: string; isDefault: boolean; efforts: ReasoningEffort[] }[];
	limits?: { blocked: boolean; windows: { durationMinutes: number; usedPercent: number; resetsAt: number }[] };
}
export type QuestionKind = 'single' | 'multiple' | 'judgement' | 'completion' | 'subjective' | 'matching' | 'sorting';
export const MAX_SUBJECTIVE_LENGTH = 6000;
export type RunState =
	| 'PREFLIGHT'
	| 'PROBING'
	| 'TRANSCRIBING'
	| 'ANSWERING'
	| 'REVIEWING'
	| 'AWAITING_MANUAL_REVIEW'
	| 'APPLYING'
	| 'AWAITING_SUBMIT'
	| 'SUBMITTING'
	| 'NAVIGATING'
	| 'PAUSED'
	| 'BLOCKED_MANUAL'
	| 'COMPLETED'
	| 'PARTIALLY_COMPLETED'
	| 'CANCELLED'
	| 'FAILED';

export type AnswerErrorCode =
	| 'PROTOCOL_MISMATCH'
	| 'INVALID_CONFIG'
	| 'COMMAND_INVALID'
	| 'CONCURRENT_RUN'
	| 'PLATFORM_UNSUPPORTED'
	| 'PLATFORM_MANUAL_REQUIRED'
	| 'QUESTION_UNSUPPORTED'
	| 'QUESTION_TYPE_UNSUPPORTED'
	| 'QUESTION_CONTENT_UNAVAILABLE'
	| 'QUESTION_CONTROLS_UNSUPPORTED'
	| 'QUESTION_PARTIAL_ANSWER'
	| 'QUESTION_IMAGE_UNAVAILABLE'
	| 'QUESTION_AUDIO_UNAVAILABLE'
	| 'LISTENING_SETUP_REQUIRED'
	| 'LISTENING_TOO_LONG'
	| 'LISTENING_TIMEOUT'
	| 'LISTENING_TRANSCRIPTION_FAILED'
	| 'PAGE_NOT_READY'
	| 'PAGE_STALE'
	| 'REVIEW_STALE'
	| 'REVIEW_UNAVAILABLE'
	| 'REVIEW_INCONSISTENT'
	| 'ANSWER_ABSTAINED'
	| 'PROVIDER_UNAUTHORIZED'
	| 'PROVIDER_UNAVAILABLE'
	| 'PROVIDER_NETWORK'
	| 'PROVIDER_TIMEOUT'
	| 'PROVIDER_ACCESS_DENIED'
	| 'PROVIDER_QUOTA'
	| 'PROVIDER_RATE_LIMITED'
	| 'PROVIDER_MODEL_UNAVAILABLE'
	| 'PROVIDER_REQUEST_INVALID'
	| 'PROVIDER_BAD_OUTPUT'
	| 'CODEX_NOT_FOUND'
	| 'CODEX_LOGIN_REQUIRED'
	| 'CODEX_LIMIT_REACHED'
	| 'CODEX_UNAVAILABLE'
	| 'WORKBUDDY_NOT_FOUND'
	| 'WORKBUDDY_INSTALL_FAILED'
	| 'WORKBUDDY_BROWSER_LOGIN_FAILED'
	| 'WORKBUDDY_LOGIN_REQUIRED'
	| 'WORKBUDDY_CONFIG_UNSUPPORTED'
	| 'WORKBUDDY_UNAVAILABLE'
	| 'WORKBUDDY_EFFORT_UNAVAILABLE'
	| 'TRAE_NOT_FOUND'
	| 'TRAE_EDITOR_ONLY'
	| 'TRAE_LOGIN_REQUIRED'
	| 'PROVIDER_LOGIN_WINDOW_FAILED'
	| 'TRAE_UNAVAILABLE'
	| 'BUDGET_EXCEEDED'
	| 'APPLY_UNCONFIRMED'
	| 'SUBMIT_INCOMPLETE'
	| 'SUBMIT_ANSWER_CHANGED'
	| 'SUBMIT_CROSS_ORIGIN'
	| 'SUBMIT_MULTIPLE_ASSESSMENTS'
	| 'SUBMIT_MANUAL_REQUIRED'
	| 'SUBMIT_NOT_READY'
	| 'SUBMIT_CONTROL_BLOCKED'
	| 'SUBMIT_CONFIRM_NOT_READY'
	| 'SUBMIT_UNKNOWN'
	| 'NAVIGATION_UNCONFIRMED'
	| 'WORKER_UNAVAILABLE';

export interface ProviderFailure {
	httpStatus?: number;
	requestId?: string;
	upstreamCode?: string;
	networkCode?: string;
}

export interface RunConfig {
	schemaVersion: typeof ANSWERING_VERSION;
	triggerMode: TriggerMode;
	submitPolicy: SubmitPolicy;
	reviewMode: ReviewMode;
	manualReview: boolean;
	listeningManualReview: boolean;
	listeningSubmitPolicy: SubmitPolicy;
	// 旧配置缺少独立设置标记，按听力值与全局值是否不同判断。
	independentListeningReview?: boolean;
	independentListeningSubmit?: boolean;
	reviewRounds: number;
	allowSameProviderReview: boolean;
	onBlocked: BlockedAction;
	primaryProvider: ProviderId | null;
	modelId: string;
	reasoningEffort?: ReasoningEffort;
	reviewerModelId: string;
	reviewerReasoningEffort?: ReasoningEffort;
	preserveAnswers: boolean;
	maxCalls: number;
	codexConcurrency?: number;
	workBuddyConcurrency?: number;
}

export interface AnswerConnection {
	config: RunConfig;
	models: { id: string; name: string; efforts: ReasoningEffort[]; creditMultiplier?: number }[];
	codex?: CodexStatus;
}

export const DEFAULT_ANSWERING_CONFIG: Readonly<RunConfig> = {
	schemaVersion: ANSWERING_VERSION,
	triggerMode: 'manual',
	submitPolicy: 'manual',
	reviewMode: 'verify',
	manualReview: false,
	listeningManualReview: true,
	listeningSubmitPolicy: 'manual',
	reviewRounds: 0,
	allowSameProviderReview: false,
	onBlocked: 'stay',
	primaryProvider: null,
	modelId: '',
	reviewerModelId: '',
	preserveAnswers: true,
	maxCalls: 100
};

export type AnswerValue =
	| { optionId: string }
	| { optionIds: string[] }
	| { value: boolean }
	| { blanks: string[] }
	| { matches: string[] }
	| { text: string };

export interface AttachmentRef {
	attachmentId: string;
	sha256: string;
	mime: 'image/png' | 'image/jpeg';
	sizeBytes: number;
	scope: 'stem' | string;
}

export type QuestionAttachment = AttachmentRef & { data: string };

export interface QuestionSnapshot {
	questionId: string;
	kind: QuestionKind | 'unknown';
	stem: string;
	passage?: string;
	listening?: { audioId?: string; transcript?: string };
	options: { id: string; text: string; attachmentIds: string[]; truth?: boolean }[];
	matchItems?: { id: string; text: string; attachmentIds: string[] }[];
	blanks: number;
	attachments: AttachmentRef[];
	fingerprint: string;
	existingAnswer: boolean;
	existingAnswerComplete?: boolean;
	unsupportedReason?: AnswerErrorCode;
}

export interface AnswerTab {
	pageId: string;
	title: string;
	url: string;
	platform?: 'chaoxing';
	hasQuestions?: boolean;
	multiplePendingAssessments?: boolean;
	taskId?: string;
}

export interface PageSnapshot extends AnswerTab {
	pageRevision: string;
	taskId: string;
	taskScope: string;
	courseId?: string;
	location?: { directory: string; page: string };
	assessmentKey?: string;
	questions: QuestionSnapshot[];
	receiptToken?: string;
	// 同一卡片可逐份核验时，当前仅提取第一份待交测验。
	pendingAssessments?: number;
	previousSubmission?: 'pending' | 'confirmed';
	blockedReason?: AnswerErrorCode;
}

interface EnvelopeBase {
	schemaVersion: typeof ANSWERING_VERSION;
	questionId: string;
	kind: QuestionKind;
	rationale: string;
}

export interface AnsweredEnvelope extends EnvelopeBase {
	status: 'answered';
	answer: AnswerValue;
	abstainReason: null;
}

export interface AbstainedEnvelope extends EnvelopeBase {
	status: 'abstain';
	answer: null;
	abstainReason: string;
}

export type AnswerEnvelope = AnsweredEnvelope | AbstainedEnvelope;

export interface ReviewRoundRecord {
	round: number;
	mode: ReviewMode;
	providerId: ProviderId;
	modelId: string;
	verdict: ReviewVerdict;
	reason: string;
	correctedAnswer?: AnswerValue;
	durationMs: number;
}

export interface ReviewGate {
	reviewToken: string;
	pageRevision: string;
	question: QuestionSnapshot;
	images: QuestionAttachment[];
	initial: AnsweredEnvelope;
	candidate: AnswerValue;
	reviews: ReviewRoundRecord[];
}

export interface QuestionTaskResult {
	questionId: string;
	number: number;
	state:
		| 'QUEUED'
		| 'ANSWERING'
		| 'REVIEWING'
		| 'READY'
		| 'AWAITING_MANUAL_REVIEW'
		| 'APPLYING'
		| 'APPLIED'
		| 'PRESERVED'
		| 'SKIPPED'
		| 'FAILED'
		| 'PAUSED'
		| 'CANCELLED';
	answer?: AnswerValue;
	appliedAnswer?: AnswerValue;
	reason?: AnswerErrorCode;
	providerFailure?: ProviderFailure;
}

export interface AnswerUsage {
	calls: number;
	tokens: number;
	settledCalls: number;
	tokenReports: number;
	credits: number;
	creditReports: number;
}

export interface RunLocation {
	directory: string;
	page: string;
	pageNumber: number;
}

export interface RunSnapshot {
	runId: string;
	autoSummary?: { submitted: number; start?: RunLocation; end?: RunLocation };
	browserUid: string;
	pageId: string;
	taskId?: string;
	pageNumber: number;
	pendingAssessments?: number;
	multiplePendingAssessments?: boolean;
	submitPolicy: SubmitPolicy;
	providerId?: ProviderId;
	codexConcurrency?: number;
	workBuddyConcurrency?: number;
	state: RunState;
	lastSeq: number;
	startedAt: number;
	updatedAt: number;
	blockedReason?: AnswerErrorCode;
	providerFailure?: ProviderFailure;
	taskUsage: AnswerUsage;
	summary: AnswerUsage & {
		total: number;
		applied: number;
		preserved: number;
		skipped: number;
		unsupported: number;
		failed: number;
	};
	questionResults?: QuestionTaskResult[];
	currentQuestion?: QuestionSnapshot;
	gate?: ReviewGate;
	submission?: 'pending' | 'confirmed';
}

export interface StartRunRequest {
	schemaVersion: typeof ANSWERING_VERSION;
	browserUid: string;
	pageId: string;
	taskId: string;
	commandId: string;
	confirmProviderData: true;
	manualSubmitForMultiple?: boolean;
}

export interface ReviewDecision {
	runId: string;
	pageRevision: string;
	questionId: string;
	reviewToken: string;
	action: 'confirm' | 'edit' | 'skip' | 'terminate';
	answer?: AnswerValue;
}

export type AnswerWorkerCommand =
	| {
			v: typeof ANSWERING_VERSION;
			id: string;
			type: 'browser.open';
			executable: string;
			profile: string;
			browserUid: string;
			serverPort: number;
	  }
	| { v: typeof ANSWERING_VERSION; id: string; type: 'browser.tabs' }
	| { v: typeof ANSWERING_VERSION; id: string; type: 'browser.close' }
	| {
			v: typeof ANSWERING_VERSION;
			id: string;
			type: 'questions.extract';
			pageId: string;
			separateAssessments?: boolean;
	  }
	| {
			v: typeof ANSWERING_VERSION;
			id: string;
			type: 'audio.read';
			pageId: string;
			pageRevision: string;
			questionId: string;
	  }
	| { v: typeof ANSWERING_VERSION; id: string; type: 'submit.verify'; pageId: string; receiptToken: string }
	| {
			v: typeof ANSWERING_VERSION;
			id: string;
			type: 'submit.perform';
			pageId: string;
			receiptToken: string;
			expiresAt: number;
	  }
	| { v: typeof ANSWERING_VERSION; id: string; type: 'operation.cancel'; requestId: string }
	| {
			v: typeof ANSWERING_VERSION;
			id: string;
			type: 'page.next';
			pageId: string;
			pageRevision: string;
			expiresAt: number;
	  }
	| {
			v: typeof ANSWERING_VERSION;
			id: string;
			type: 'question.apply';
			pageId: string;
			pageRevision: string;
			questionId: string;
			fingerprint: string;
			answer: AnswerValue;
			preserveAnswers: boolean;
			expiresAt: number;
	  };

// 20 分钟的 128 kbps MP3 约 19 MB。下载、IPC 和本机转写均保留独立上限。
export const MAX_LISTENING_MINUTES = 20;
export const MAX_LISTENING_AUDIO_BYTES = 24 * 1024 * 1024;
export const LISTENING_FETCH_TIMEOUT_MS = 16000;

export interface ListeningAudio {
	data: Uint8Array;
	expectedDuration?: number;
}

export interface WorkerDetection {
	page: PageSnapshot;
	attachments: Record<string, QuestionAttachment[]>;
}

export type AnswerWorkerValue =
	| true
	| AnswerTab[]
	| WorkerDetection
	| ListeningAudio
	| 'applied'
	| 'preserved'
	| 'partial'
	| 'confirmed'
	| 'cancelled-before-click'
	| 'cancelled'
	| 'pending'
	| { state: 'advanced'; taskScope: string }
	| 'end';
export type AnswerWorkerReply =
	| { v: typeof ANSWERING_VERSION; id: string; ok: true; value: AnswerWorkerValue }
	| { v: typeof ANSWERING_VERSION; id: string; ok: false; code: AnswerErrorCode };
export type AnswerWorkerEvent = { v: typeof ANSWERING_VERSION; type: 'browser.tab-closed'; pageId: string };

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function boundedString(value: unknown, max: number): value is string {
	return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function hasKeys(value: Record<string, unknown>, keys: string[]) {
	return (
		Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
	);
}

export function validAnswerValue(value: unknown): value is AnswerValue {
	if (!isRecord(value) || Object.keys(value).length !== 1) return false;
	if ('optionId' in value) return boundedString(value.optionId, 128);
	if ('optionIds' in value) {
		return (
			Array.isArray(value.optionIds) &&
			value.optionIds.length > 0 &&
			value.optionIds.length <= 40 &&
			value.optionIds.every((id) => boundedString(id, 128)) &&
			new Set(value.optionIds).size === value.optionIds.length
		);
	}
	if ('value' in value) return typeof value.value === 'boolean';
	if ('matches' in value) {
		return (
			Array.isArray(value.matches) &&
			value.matches.length > 0 &&
			value.matches.length <= 40 &&
			value.matches.every((id) => boundedString(id, 128))
		);
	}
	if ('text' in value) {
		return (
			boundedString(value.text, MAX_SUBJECTIVE_LENGTH) &&
			!Array.from(value.text).some((char) => {
				const code = char.charCodeAt(0);
				return code < 9 || (code > 10 && code < 13) || (code > 13 && code < 32) || code === 127;
			})
		);
	}
	return (
		Array.isArray(value.blanks) &&
		value.blanks.length > 0 &&
		value.blanks.length <= 40 &&
		value.blanks.every(
			(blank) =>
				boundedString(blank, 1000) &&
				!Array.from(blank).some((char) => {
					const code = char.charCodeAt(0);
					return code < 9 || (code > 10 && code < 32) || code === 127;
				})
		)
	);
}

export function validAnswer(question: QuestionSnapshot, answer: unknown): answer is AnswerValue {
	if (!validAnswerValue(answer)) return false;
	switch (question.kind) {
		case 'single':
			return 'optionId' in answer && question.options.some(({ id }) => answer.optionId === id);
		case 'multiple':
			return (
				'optionIds' in answer &&
				answer.optionIds.every((optionId) => question.options.some(({ id }) => id === optionId))
			);
		case 'judgement':
			return 'value' in answer && question.options.filter((option) => option.truth === answer.value).length === 1;
		case 'completion':
			return 'blanks' in answer && answer.blanks.length === question.blanks;
		case 'subjective':
			return 'text' in answer;
		case 'sorting':
			return (
				'matches' in answer &&
				answer.matches.length === question.options.length &&
				new Set(answer.matches).size === answer.matches.length &&
				answer.matches.every((id) => question.options.some((option) => option.id === id))
			);
		case 'matching':
			return (
				'matches' in answer &&
				answer.matches.length === question.matchItems?.length &&
				answer.matches.every((id) => question.options.some((option) => option.id === id))
			);
		default:
			return false;
	}
}

export function sameAnswer(a: AnswerValue, b: AnswerValue): boolean {
	if ('optionIds' in a)
		return (
			'optionIds' in b &&
			a.optionIds.length === b.optionIds.length &&
			a.optionIds.every((id) => b.optionIds.includes(id))
		);
	if ('blanks' in a)
		return (
			'blanks' in b &&
			a.blanks.length === b.blanks.length &&
			a.blanks.every((blank, index) => blank.normalize('NFC').trim() === b.blanks[index].normalize('NFC').trim())
		);
	if ('optionId' in a) return 'optionId' in b && a.optionId === b.optionId;
	if ('matches' in a) {
		return (
			'matches' in b && a.matches.length === b.matches.length && a.matches.every((id, index) => id === b.matches[index])
		);
	}
	if ('text' in a) {
		const normalize = (value: string) => value.normalize('NFC').replace(/\r\n?/g, '\n').trim();
		return 'text' in b && normalize(a.text) === normalize(b.text);
	}
	return 'value' in b && a.value === b.value;
}

export function parseAnswerEnvelope(question: QuestionSnapshot, value: unknown): AnswerEnvelope | undefined {
	if (
		!isRecord(value) ||
		!hasKeys(value, ['schemaVersion', 'questionId', 'kind', 'status', 'rationale', 'answer', 'abstainReason']) ||
		value.schemaVersion !== ANSWERING_VERSION ||
		value.questionId !== question.questionId ||
		value.kind !== question.kind ||
		question.kind === 'unknown' ||
		typeof value.rationale !== 'string' ||
		value.rationale.length > 2000
	)
		return;
	const base = {
		schemaVersion: ANSWERING_VERSION as typeof ANSWERING_VERSION,
		questionId: question.questionId,
		kind: question.kind,
		rationale: value.rationale
	};
	if (value.status === 'answered' && value.abstainReason === null && validAnswer(question, value.answer)) {
		return { ...base, status: 'answered', answer: value.answer, abstainReason: null };
	}
	if (value.status === 'abstain' && value.answer === null && boundedString(value.abstainReason, 1000)) {
		return { ...base, status: 'abstain', answer: null, abstainReason: value.abstainReason };
	}
}

export function validRunConfig(value: unknown): value is RunConfig {
	if (!isRecord(value)) return false;
	const {
		reasoningEffort,
		reviewerReasoningEffort,
		codexConcurrency,
		workBuddyConcurrency,
		independentListeningReview,
		independentListeningSubmit,
		...base
	} = value;
	if (!hasKeys(base, Object.keys(DEFAULT_ANSWERING_CONFIG))) return false;
	const model = (id: unknown): id is string => typeof id === 'string' && /^[\w.:/-]{0,150}$/.test(id);
	const validConcurrency = (count: unknown, max: number) =>
		count === undefined || (typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= max);
	const effortsFor = (id: string) => {
		if (value.primaryProvider === 'codex') return REASONING_EFFORTS;
		if (value.primaryProvider === 'workbuddy') return WORKBUDDY_REASONING_EFFORTS;
		if (value.primaryProvider === 'trae') return [];
		if (value.primaryProvider === 'deepseek') return deepSeekEffortsForModel(id);
		return reasoningEffortsForModel(id);
	};
	return (
		value.schemaVersion === ANSWERING_VERSION &&
		(value.triggerMode === 'manual' || value.triggerMode === 'auto') &&
		(value.submitPolicy === 'manual' || value.submitPolicy === 'auto') &&
		(value.onBlocked === 'stay' || value.onBlocked === 'skip') &&
		(value.reviewMode === 'verify' || value.reviewMode === 'independent') &&
		(value.primaryProvider === null || isConnectableProvider(value.primaryProvider)) &&
		model(value.modelId) &&
		model(value.reviewerModelId) &&
		validConcurrency(codexConcurrency, MAX_CODEX_CONCURRENCY) &&
		validConcurrency(workBuddyConcurrency, MAX_WORKBUDDY_CONCURRENCY) &&
		(reasoningEffort === undefined || effortsFor(value.modelId).some((effort) => effort === reasoningEffort)) &&
		(reviewerReasoningEffort === undefined ||
			effortsFor(value.reviewerModelId || value.modelId).some((effort) => effort === reviewerReasoningEffort)) &&
		typeof value.manualReview === 'boolean' &&
		(independentListeningReview === undefined || typeof independentListeningReview === 'boolean') &&
		(independentListeningSubmit === undefined || typeof independentListeningSubmit === 'boolean') &&
		typeof value.listeningManualReview === 'boolean' &&
		(value.listeningSubmitPolicy === 'manual' || value.listeningSubmitPolicy === 'auto') &&
		typeof value.allowSameProviderReview === 'boolean' &&
		typeof value.preserveAnswers === 'boolean' &&
		typeof value.reviewRounds === 'number' &&
		Number.isInteger(value.reviewRounds) &&
		value.reviewRounds >= 0 &&
		value.reviewRounds <= 5 &&
		typeof value.maxCalls === 'number' &&
		Number.isInteger(value.maxCalls) &&
		value.maxCalls >= 1 &&
		value.maxCalls <= 1000
	);
}

export function validWorkerCommand(value: unknown): value is AnswerWorkerCommand {
	if (!isRecord(value) || value.v !== ANSWERING_VERSION || !boundedString(value.id, 100)) return false;
	switch (value.type) {
		case 'browser.open':
			return (
				boundedString(value.executable, 1000) &&
				boundedString(value.profile, 1000) &&
				boundedString(value.browserUid, 128) &&
				typeof value.serverPort === 'number' &&
				Number.isInteger(value.serverPort) &&
				value.serverPort >= 1 &&
				value.serverPort <= 65535
			);
		case 'browser.tabs':
		case 'browser.close':
			return true;
		case 'questions.extract':
			return (
				boundedString(value.pageId, 100) &&
				(value.separateAssessments === undefined || typeof value.separateAssessments === 'boolean')
			);
		case 'audio.read':
			return (
				boundedString(value.pageId, 100) &&
				boundedString(value.pageRevision, 100) &&
				boundedString(value.questionId, 100)
			);
		case 'submit.verify':
			return boundedString(value.pageId, 100) && boundedString(value.receiptToken, 100);
		case 'submit.perform':
			return (
				boundedString(value.pageId, 100) &&
				boundedString(value.receiptToken, 100) &&
				typeof value.expiresAt === 'number' &&
				Number.isSafeInteger(value.expiresAt)
			);
		case 'operation.cancel':
			return boundedString(value.requestId, 100);
		case 'page.next':
			return (
				boundedString(value.pageId, 100) &&
				boundedString(value.pageRevision, 100) &&
				typeof value.expiresAt === 'number' &&
				Number.isSafeInteger(value.expiresAt)
			);
		case 'question.apply':
			return (
				boundedString(value.pageId, 100) &&
				boundedString(value.pageRevision, 100) &&
				boundedString(value.questionId, 100) &&
				boundedString(value.fingerprint, 100) &&
				typeof value.preserveAnswers === 'boolean' &&
				typeof value.expiresAt === 'number' &&
				Number.isSafeInteger(value.expiresAt) &&
				validAnswerValue(value.answer)
			);
		default:
			return false;
	}
}

export function isTerminalRun(state: RunState) {
	return state === 'COMPLETED' || state === 'PARTIALLY_COMPLETED' || state === 'FAILED' || state === 'CANCELLED';
}

export function isCancellableAnswerCommand(type: AnswerWorkerCommand['type']) {
	return (
		type === 'submit.perform' ||
		type === 'submit.verify' ||
		type === 'page.next' ||
		type === 'question.apply' ||
		type === 'audio.read'
	);
}
