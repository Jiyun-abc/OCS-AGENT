import { app, dialog } from 'electron';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import {
	ANSWERING_VERSION,
	DEFAULT_WORKBUDDY_CONCURRENCY,
	MAX_CODEX_CONCURRENCY,
	isConnectableProvider,
	boundedString,
	isRecord,
	isTerminalRun,
	sameAnswer,
	validAnswer
} from '@ocs-desktop/common';
import type {
	AnswerErrorCode,
	AnswerUsage,
	AnsweredEnvelope,
	AnswerValue,
	PageSnapshot,
	ProviderFailure,
	QuestionAttachment,
	QuestionSnapshot,
	QuestionTaskResult,
	ReviewDecision,
	ReviewGate,
	ReviewRoundRecord,
	RunConfig,
	RunSnapshot,
	RunState,
	StartRunRequest
} from '@ocs-desktop/common';
import { sendToRenderer } from '../ipc/events';
import { getCurrentWebContents } from '../utils';
import {
	advanceAnswerPage,
	applyAnswer,
	closeAnswerBrowser,
	detectAnswerPage,
	listAnswerTabs,
	openAnswerBrowser,
	removeAnswerBrowser,
	submitAnswerPage,
	verifyAnswerSubmission,
	readAnswerAudio
} from './browser-host';
import { AnsweringError } from './errors';
import type { ModelUsage } from './errors';
import { getAnswerConfig, getAnswerProvider } from './settings';
import { transcribeListeningAudio } from './listening';
import { flushAutoSummary, readAutoSummary, saveAutoSummary } from './profile';

type SettledQuestionState = 'APPLIED' | 'PRESERVED' | 'SKIPPED' | 'FAILED' | 'PARTIAL';
const questionCountKey = {
	APPLIED: 'applied',
	PRESERVED: 'preserved',
	SKIPPED: 'skipped',
	FAILED: 'failed',
	PARTIAL: 'skipped'
} as const;
const accountProviderErrors = new Set<AnswerErrorCode>([
	'PROVIDER_UNAUTHORIZED',
	'PROVIDER_ACCESS_DENIED',
	'PROVIDER_QUOTA',
	'PROVIDER_RATE_LIMITED',
	'CODEX_LOGIN_REQUIRED',
	'CODEX_LIMIT_REACHED',
	'WORKBUDDY_LOGIN_REQUIRED',
	'TRAE_LOGIN_REQUIRED'
]);

type ActiveRun = {
	snapshot: RunSnapshot;
	config: RunConfig;
	manualSubmitForMultiple: boolean;
	handled: Map<string, SettledQuestionState>;
	results: Map<string, QuestionTaskResult>;
	abort: AbortController;
	providerBlock?: AnsweringError;
	job?: Promise<void>;
	stop?: 'PAUSED' | 'CANCELLED';
	receiptToken?: string;
	submissionCount?: { key: string; applied: number };
	countedAssessments: Set<string>;
	submissionRevision?: string;
	nextRevision?: string;
	courseId?: string;
	taskId?: string;
	taskScope?: string;
	visited: Map<string, Set<string>>;
	resolve?: (decision: ReviewDecision) => void;
};

const runs = new Map<string, ActiveRun>();
const recentCommands = new Map<string, StartRunRequest & { runId: string }>();
const browserRemovals = new Map<string, Promise<void>>();
let logQueue = Promise.resolve();

function emptyUsage(): AnswerUsage {
	return { calls: 0, tokens: 0, settledCalls: 0, tokenReports: 0, credits: 0, creditReports: 0 };
}

function emptyPageSummary(): RunSnapshot['summary'] {
	return { total: 0, applied: 0, preserved: 0, skipped: 0, unsupported: 0, failed: 0, ...emptyUsage() };
}

function snapshot(run: ActiveRun): RunSnapshot {
	return {
		...run.snapshot,
		taskId: run.taskId,
		autoSummary: run.snapshot.autoSummary && structuredClone(run.snapshot.autoSummary),
		summary: { ...run.snapshot.summary },
		taskUsage: { ...run.snapshot.taskUsage },
		questionResults:
			run.snapshot.codexConcurrency || run.snapshot.workBuddyConcurrency
				? [...run.results.values()].map((result) => ({ ...result }))
				: undefined
	};
}

function transition(run: ActiveRun, state: RunState, reason?: AnswerErrorCode, providerFailure?: ProviderFailure) {
	const data = run.snapshot;
	data.state = state;
	data.blockedReason = reason;
	data.providerFailure = providerFailure;
	if (isTerminalRun(state)) {
		data.currentQuestion = undefined;
		data.gate = undefined;
		run.receiptToken = undefined;
		run.submissionCount = undefined;
		run.countedAssessments.clear();
		run.submissionRevision = undefined;
		run.nextRevision = undefined;
		run.handled.clear();
		run.visited.clear();
	}
	publish(run);
	const date = new Date(data.updatedAt).toISOString();
	const line =
		JSON.stringify({
			v: 1,
			ts: date,
			runId: data.runId,
			seq: data.lastSeq,
			level: state === 'FAILED' ? 'ERROR' : reason ? 'WARN' : 'INFO',
			event: isTerminalRun(state) ? 'run.ended' : 'run.state',
			state,
			reason,
			providerFailure,
			elapsedMs: data.updatedAt - data.startedAt,
			pageNumber: data.pageNumber,
			summary: { ...data.summary },
			taskUsage: { ...data.taskUsage }
		}) + '\n';
	logQueue = logQueue
		.then(async () => {
			const dir = path.join(app.getPath('logs'), 'answering', date.slice(0, 10));
			await fs.mkdir(dir, { recursive: true });
			const log = path.join(dir, 'events.jsonl');
			const size = await fs
				.stat(log)
				.then((stat) => stat.size)
				.catch(() => 0);
			if (size + Buffer.byteLength(line) > 5 * 1024 * 1024) {
				await fs.rename(log, path.join(dir, 'events.' + randomUUID() + '.jsonl'));
			}
			await fs.appendFile(log, line, { mode: 0o600 });
		})
		.catch(() => {});
}

function publish({ snapshot: data }: ActiveRun) {
	data.lastSeq++;
	data.updatedAt = Date.now();
	sendToRenderer(getCurrentWebContents(), 'answering-run', data.browserUid, data.runId, data.lastSeq);
}

function browserId(value: unknown): asserts value is string {
	if (!boundedString(value, 128)) throw new AnsweringError('COMMAND_INVALID');
}

function requireRun(runId: string) {
	if (typeof runId !== 'string') throw new AnsweringError('COMMAND_INVALID');
	const run = runs.get(runId);
	if (!run) throw new AnsweringError('COMMAND_INVALID');
	return run;
}

function ensureActive(run: ActiveRun) {
	if (run.abort.signal.aborted) throw new AnsweringError('COMMAND_INVALID');
}

function getActiveRun() {
	return [...runs.values()].find(({ snapshot }) => !isTerminalRun(snapshot.state));
}

function reviewGate(
	run: ActiveRun,
	state: 'AWAITING_MANUAL_REVIEW' | 'BLOCKED_MANUAL',
	gate: Omit<ReviewGate, 'reviewToken'>
) {
	ensureActive(run);
	return new Promise<ReviewDecision>((resolve, reject) => {
		const signal = run.abort.signal;
		const cleanup = () => {
			signal.removeEventListener('abort', abort);
			run.resolve = undefined;
			run.snapshot.gate = undefined;
		};
		const abort = () => {
			cleanup();
			reject(new AnsweringError('COMMAND_INVALID'));
		};
		run.resolve = (decision) => {
			cleanup();
			// 先推进到 APPLYING，避免 resolveReview 返回“gate 已清空但状态仍是审核态”的快照，
			// 让面板短暂误显示“重新探测并继续”。
			transition(run, 'APPLYING');
			resolve(decision);
		};
		signal.addEventListener('abort', abort, { once: true });
		run.snapshot.gate = { ...gate, reviewToken: randomUUID() };
		transition(run, state, state === 'BLOCKED_MANUAL' ? 'REVIEW_INCONSISTENT' : undefined);
	});
}

async function providerCall<T extends ModelUsage>(run: ActiveRun, request: () => Promise<T>) {
	const { summary, taskUsage } = run.snapshot;
	for (let attempts = 0; ; attempts++) {
		ensureActive(run);
		if (run.providerBlock) throw run.providerBlock;
		if (taskUsage.calls >= run.config.maxCalls) throw new AnsweringError('BUDGET_EXCEEDED');
		summary.calls++;
		taskUsage.calls++;
		let usage: ModelUsage | undefined;
		try {
			const result = await request();
			usage = result;
			ensureActive(run);
			return result;
		} catch (error) {
			if (error instanceof AnsweringError) {
				usage ??= error.usage;
				if (accountProviderErrors.has(error.code)) run.providerBlock ??= error;
			}
			if (attempts >= 1 || !(error instanceof AnsweringError) || error.code !== 'PROVIDER_BAD_OUTPUT') throw error;
		} finally {
			for (const totals of [summary, taskUsage]) {
				totals.settledCalls++;
				if (usage?.tokens !== undefined) {
					totals.tokens += usage.tokens;
					totals.tokenReports++;
				}
				if (usage?.credits !== undefined) {
					totals.credits += usage.credits;
					totals.creditReports++;
				}
			}
			publish(run);
		}
	}
}

function choose(run: ActiveRun, decision: ReviewDecision, fallback: AnswerValue) {
	if (decision.action === 'terminate') {
		run.stop = 'CANCELLED';
		run.abort.abort();
		ensureActive(run);
	}
	return decision.action === 'skip' ? undefined : decision.answer ?? fallback;
}

async function prepareAnswer(
	run: ActiveRun,
	provider: Awaited<ReturnType<typeof getAnswerProvider>>,
	question: QuestionSnapshot,
	images: QuestionAttachment[],
	onReview: (initial: AnsweredEnvelope) => void
) {
	const config = run.config;
	const signal = run.abort.signal;
	const { result: initial } = await providerCall(run, () =>
		provider.answer(config.modelId, question, images, signal, config.reasoningEffort)
	);
	if (initial.status !== 'answered') throw new AnsweringError('ANSWER_ABSTAINED');
	const reviews: ReviewRoundRecord[] = [];
	const modelId = config.reviewerModelId || config.modelId;

	for (let round = 1; round <= config.reviewRounds; round++) {
		onReview(initial);
		const started = performance.now();
		const review =
			config.reviewMode === 'verify'
				? await providerCall(run, () =>
						provider.verify(modelId, question, images, signal, initial, config.reviewerReasoningEffort)
				  )
				: await providerCall(run, async () => {
						const { result, ...usage } = await provider.answer(
							modelId,
							question,
							images,
							signal,
							config.reviewerReasoningEffort
						);
						if (result.status !== 'answered') throw new AnsweringError('PROVIDER_BAD_OUTPUT', undefined, usage);
						return {
							verdict: sameAnswer(initial.answer, result.answer) ? ('agree' as const) : ('disagree' as const),
							reason: result.rationale,
							correctedAnswer: result.answer,
							...usage
						};
				  });
		reviews.push({
			round,
			mode: config.reviewMode,
			providerId: config.primaryProvider!,
			modelId,
			verdict: review.verdict,
			reason: review.reason,
			correctedAnswer: review.correctedAnswer,
			durationMs: Math.round(performance.now() - started)
		});
	}
	return { question, images, initial, reviews };
}

function finishQuestion(run: ActiveRun, fingerprint: string, state: SettledQuestionState, report?: QuestionTaskResult) {
	run.snapshot.summary[questionCountKey[state]]++;
	run.handled.set(fingerprint, state);
	if (report) {
		report.state = state === 'PARTIAL' ? 'SKIPPED' : state;
		if (state === 'PARTIAL') report.reason = 'QUESTION_PARTIAL_ANSWER';
	}
}

function hasPartialAnswer(question: QuestionSnapshot) {
	return question.existingAnswer && question.existingAnswerComplete === false;
}

function checkQuestion(run: ActiveRun, question: QuestionSnapshot) {
	if (run.config.preserveAnswers && question.existingAnswer && !hasPartialAnswer(question)) return 'PRESERVED';
	if (question.unsupportedReason) {
		run.snapshot.summary.unsupported++;
		return 'SKIPPED';
	}
	if (run.config.preserveAnswers && hasPartialAnswer(question)) return 'PARTIAL';
}

async function applyPreparedAnswer(
	run: ActiveRun,
	pageRevision: string,
	prepared: Awaited<ReturnType<typeof prepareAnswer>>,
	report?: QuestionTaskResult
) {
	const data = run.snapshot;
	const { question, initial, reviews } = prepared;
	let candidate: AnswerValue | undefined = initial.answer;
	const gate = { pageRevision, ...prepared };
	const conflict = reviews.some(({ verdict }) => verdict !== 'agree');
	const manualReview = question.listening ? run.config.listeningManualReview : run.config.manualReview;
	if (report && (conflict || manualReview)) report.state = 'AWAITING_MANUAL_REVIEW';
	if (conflict) {
		candidate = choose(run, await reviewGate(run, 'BLOCKED_MANUAL', { ...gate, candidate }), candidate);
	}
	if (candidate && manualReview) {
		candidate = choose(run, await reviewGate(run, 'AWAITING_MANUAL_REVIEW', { ...gate, candidate }), candidate);
	}
	ensureActive(run);
	if (!candidate) return 'SKIPPED';
	if (report) report.state = 'APPLYING';
	transition(run, 'APPLYING');
	const result = await applyAnswer(
		data.browserUid,
		{
			type: 'question.apply',
			pageId: data.pageId,
			pageRevision,
			questionId: question.questionId,
			fingerprint: question.fingerprint,
			answer: candidate,
			preserveAnswers: run.config.preserveAnswers
		},
		run.abort.signal
	);
	if (result === 'cancelled') {
		ensureActive(run);
		throw new AnsweringError('APPLY_UNCONFIRMED');
	}
	if (report && result === 'applied' && !sameAnswer(initial.answer, candidate)) report.appliedAnswer = candidate;
	if (result === 'partial') return 'PARTIAL';
	return result === 'applied' ? 'APPLIED' : 'PRESERVED';
}

type DetectedPage = { page: PageSnapshot; attachments: Record<string, QuestionAttachment[]> };

async function executeSequential(run: ActiveRun, account: DetectedPage, pending: QuestionSnapshot[]) {
	let provider: Awaited<ReturnType<typeof getAnswerProvider>> | undefined;
	for (const question of pending) {
		ensureActive(run);
		run.snapshot.currentQuestion = question;
		const status = checkQuestion(run, question);
		if (status) {
			finishQuestion(run, question.fingerprint, status);
			continue;
		}
		provider ??= await getAnswerProvider(run.config.primaryProvider);
		transition(run, 'ANSWERING');
		const prepared = await prepareAnswer(run, provider, question, account.attachments[question.questionId] ?? [], () =>
			transition(run, 'REVIEWING')
		);
		const state = await applyPreparedAnswer(run, account.page.pageRevision, prepared);
		finishQuestion(run, question.fingerprint, state);
	}
}

async function executeParallel(
	run: ActiveRun,
	account: DetectedPage,
	pending: QuestionSnapshot[],
	concurrency: number
) {
	const current = new Set(pending.map(({ fingerprint }) => fingerprint));
	for (const [fingerprint] of run.results) {
		if (run.handled.has(fingerprint) || current.has(fingerprint)) continue;
		// 旧题面已不复存在：丢弃未完成的旧结果，不把它计入 skipped，避免虚增汇总并阻断自动提交。
		run.results.delete(fingerprint);
	}
	const tasks = pending.flatMap((question) => {
		const number = run.results.get(question.fingerprint)?.number ?? run.results.size + 1;
		const status = checkQuestion(run, question);
		const report: QuestionTaskResult = { questionId: question.questionId, number, state: 'QUEUED' };
		run.results.set(question.fingerprint, report);
		if (!status) return [{ question, report }];
		report.reason = status === 'SKIPPED' ? question.unsupportedReason : undefined;
		finishQuestion(run, question.fingerprint, status, report);
		return [];
	});
	run.snapshot.summary.total = run.results.size;
	if (!tasks.length) return;
	transition(run, 'ANSWERING');
	const signal = run.abort.signal;
	const fail = ({ question, report }: (typeof tasks)[number], error: unknown) => {
		if (signal.aborted) return;
		const providerBlocked = error instanceof AnsweringError && accountProviderErrors.has(error.code);
		report.state = providerBlocked ? 'PAUSED' : 'FAILED';
		report.reason = error instanceof AnsweringError ? error.code : 'WORKER_UNAVAILABLE';
		report.providerFailure = error instanceof AnsweringError ? error.providerFailure : undefined;
		if (!providerBlocked) finishQuestion(run, question.fingerprint, 'FAILED');
		publish(run);
	};

	// CLI 供应商为每次模型请求开启独立会话，审核和浏览器回填共用串行队列。
	const provider = await getAnswerProvider(run.config.primaryProvider);
	ensureActive(run);
	let next = 0;
	let applyQueue = Promise.resolve();
	const answerNext = async () => {
		while (!signal.aborted && !run.providerBlock && next < tasks.length) {
			const task = tasks[next++];
			const { question, report } = task;
			try {
				report.state = 'ANSWERING';
				const prepared = prepareAnswer(
					run,
					provider,
					question,
					account.attachments[question.questionId] ?? [],
					(initial) => {
						report.state = 'REVIEWING';
						report.answer = initial.answer;
						publish(run);
					}
				);
				publish(run);
				const result = await prepared;
				report.answer = result.initial.answer;
				report.state = 'READY';
				publish(run);
				applyQueue = applyQueue.then(async () => {
					if (signal.aborted) return;
					run.snapshot.currentQuestion = question;
					try {
						const state = await applyPreparedAnswer(run, account.page.pageRevision, result, report);
						finishQuestion(run, question.fingerprint, state, report);
					} catch (error) {
						fail(task, error);
					} finally {
						run.snapshot.currentQuestion = undefined;
						if (!signal.aborted) transition(run, 'ANSWERING');
					}
				});
			} catch (error) {
				fail(task, error);
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(tasks.length, concurrency) }, answerNext));
	await applyQueue;
	if (run.providerBlock) {
		for (const { report } of tasks.slice(next)) {
			report.state = 'PAUSED';
			report.reason = run.providerBlock.code;
		}
		throw run.providerBlock;
	}
}

async function executePage(run: ActiveRun) {
	const data = run.snapshot;
	const separateAssessments = run.config.submitPolicy === 'auto' || run.config.listeningSubmitPolicy === 'auto';
	const account = await detectAnswerPage(data.browserUid, data.pageId, separateAssessments);
	ensureActive(run);
	if (account.page.blockedReason) throw new AnsweringError(account.page.blockedReason);
	if (
		(run.courseId && run.courseId !== account.page.courseId) ||
		(run.taskScope && run.taskScope !== account.page.taskScope) ||
		(run.taskId && run.taskId !== account.page.taskId)
	) {
		throw new AnsweringError('PAGE_STALE');
	}
	// 同一卡片允许先后加载不同测验。翻页后再次探测到同一份内容时禁止重新作答。
	const tasks = run.visited.get(account.page.taskScope) ?? new Set<string>();
	if (!run.taskId && tasks.has(account.page.taskId)) {
		transition(run, 'PARTIALLY_COMPLETED', 'NAVIGATION_UNCONFIRMED');
		return;
	}
	tasks.add(account.page.taskId);
	run.visited.set(account.page.taskScope, tasks);
	run.courseId ??= account.page.courseId;
	run.taskId = account.page.taskId;
	run.taskScope = account.page.taskScope;
	// 只记录身份校验通过的页面。补载同卡测验时运行序号会增加，目录内的真实页码保持不变。
	if (data.autoSummary) {
		const location = {
			...(account.page.location ?? { directory: account.page.title || '独立测验', page: '当前标签页' }),
			pageNumber: data.pageNumber
		};
		data.autoSummary.start ??= location;
		data.autoSummary.end = location;
		saveAutoSummary(data);
		publish(run);
	}
	run.submissionCount = undefined;
	// 一份测验只有一次提交，混合题型按听力测验设置处理。翻页后重新判定。
	data.submitPolicy = account.page.questions.some((question) => question.listening)
		? run.config.listeningSubmitPolicy
		: run.config.submitPolicy;
	data.pendingAssessments = account.page.pendingAssessments;
	data.multiplePendingAssessments = account.page.multiplePendingAssessments;
	if (account.page.multiplePendingAssessments && !account.page.receiptToken && data.submitPolicy === 'auto') {
		if (!run.manualSubmitForMultiple) {
			transition(run, data.pageNumber > 1 ? 'PARTIALLY_COMPLETED' : 'FAILED', 'SUBMIT_MULTIPLE_ASSESSMENTS');
			return;
		}
		// 只有无法隔离表单或确认测验身份时，才按授权退回手动提交。
		data.submitPolicy = 'manual';
	}
	if (account.page.receiptToken && account.page.previousSubmission) {
		data.summary.total = account.page.questions.length;
		if (account.page.previousSubmission === 'confirmed') {
			run.receiptToken = account.page.receiptToken;
			run.submissionRevision = account.page.pageRevision;
			markSubmitted(run);
			if (!run.nextRevision) transition(run, 'COMPLETED');
			return;
		}
		// 上一次提交状态未知时仍继续作答；回执在答题结束、准备提交前再挂到 run 上，
		// 避免中途暂停后 resume 误判为“等待提交”。
		data.submission = 'pending';
		if (!account.page.questions.length) {
			run.receiptToken = account.page.receiptToken;
			run.submissionRevision = account.page.pageRevision;
			transition(run, 'AWAITING_SUBMIT', 'SUBMIT_UNKNOWN');
			return;
		}
	}
	if (!account.page.questions.length && data.summary.total === 0) {
		if (data.submitPolicy === 'auto') run.nextRevision = account.page.pageRevision;
		else transition(run, 'COMPLETED');
		return;
	}
	for (const question of account.page.questions) {
		const state = run.handled.get(question.fingerprint);
		const complete = question.existingAnswerComplete ?? question.existingAnswer;
		// 多选题的“完整”无法从 DOM 核实：本次运行已由 Agent 回填的多选题不要因重识别被降级为部分作答；
		// 用户若手动改动选项，提交前仍会被答案状态校验拦截。
		const unverifiableApplied = question.kind === 'multiple' && state === 'APPLIED';
		const answerChanged =
			(!unverifiableApplied && (state === 'APPLIED' || state === 'PRESERVED') && !complete) ||
			(state === 'PARTIAL' && !hasPartialAnswer(question));
		if (answerChanged && state) {
			data.summary[questionCountKey[state]]--;
			run.handled.delete(question.fingerprint);
		}
	}
	const pending = account.page.questions.filter(({ fingerprint }) => !run.handled.has(fingerprint));
	data.summary.total = Math.max(data.summary.total, run.handled.size + pending.length);
	const transcripts = new Map<string, { text: string } | { reason: AnswerErrorCode }>();
	let listeningFailure: AnswerErrorCode | undefined;
	for (const question of pending) {
		if (question.listening && question.unsupportedReason) listeningFailure ??= question.unsupportedReason;
		const audioId = question.listening?.audioId;
		if (!audioId || question.unsupportedReason || (run.config.preserveAnswers && question.existingAnswer)) continue;
		if (!transcripts.has(audioId)) {
			transition(run, 'TRANSCRIBING');
			try {
				const audio = await readAnswerAudio(
					data.browserUid,
					data.pageId,
					account.page.pageRevision,
					question.questionId,
					run.abort.signal
				);
				ensureActive(run);
				const text = await transcribeListeningAudio(audio, run.abort.signal);
				transcripts.set(audioId, { text });
			} catch (error) {
				ensureActive(run);
				const reason = error instanceof AnsweringError ? error.code : 'LISTENING_TRANSCRIPTION_FAILED';
				// 单题音频不可用或本机转写环境缺失时只降级该音频，继续作答同页其余题目；
				// 转写失败时必须人工处理，不能自动提交。
				const degraded =
					reason === 'QUESTION_AUDIO_UNAVAILABLE' ||
					reason === 'LISTENING_TOO_LONG' ||
					reason === 'LISTENING_TIMEOUT' ||
					reason === 'LISTENING_TRANSCRIPTION_FAILED' ||
					reason === 'LISTENING_SETUP_REQUIRED';
				if (!degraded) throw error;
				transcripts.set(audioId, { reason });
			}
		}
		ensureActive(run);
		const transcript = transcripts.get(audioId)!;
		if ('text' in transcript) question.listening = { audioId, transcript: transcript.text };
		else {
			question.unsupportedReason = transcript.reason;
			listeningFailure ??= transcript.reason;
		}
	}
	const concurrency = data.workBuddyConcurrency ?? data.codexConcurrency;
	if (concurrency) await executeParallel(run, account, pending, concurrency);
	else await executeSequential(run, account, pending);
	ensureActive(run);
	const needsManualCompletion = !!(data.summary.skipped || data.summary.failed);
	const manualReason =
		listeningFailure ??
		([...run.handled.values()].includes('PARTIAL')
			? 'QUESTION_PARTIAL_ANSWER'
			: needsManualCompletion
			? 'SUBMIT_MANUAL_REQUIRED'
			: undefined);
	if (account.page.receiptToken && data.summary.total > 0) {
		run.receiptToken = account.page.receiptToken;
		run.submissionRevision = account.page.pageRevision;
		// 按这份表单仍存在的已回填题目冻结待确认数量，排除保留答案和重新探测前的旧题。
		if (data.autoSummary) {
			const applied = account.page.questions.filter((question) => run.handled.get(question.fingerprint) === 'APPLIED');
			run.submissionCount = {
				key: account.page.assessmentKey ?? account.page.taskId,
				applied: new Set(applied.map((question) => question.fingerprint)).size
			};
		}
		data.currentQuestion = undefined;
		data.submission = 'pending';
		if (data.submitPolicy === 'manual' || needsManualCompletion || listeningFailure) {
			transition(run, 'AWAITING_SUBMIT', manualReason);
			return;
		}
		transition(run, 'SUBMITTING');
		try {
			const result = await submitAnswerPage(data.browserUid, data.pageId, run.receiptToken, run.abort.signal);
			if (result !== 'confirmed') {
				const beforeClick = result === 'cancelled-before-click';
				if (beforeClick) {
					run.receiptToken = undefined;
					run.submissionRevision = undefined;
				}
				if (beforeClick || run.stop) data.submission = undefined;
				if (run.stop) finishInterruption(run, run.stop);
				else if (beforeClick) transition(run, 'BLOCKED_MANUAL', 'SUBMIT_NOT_READY');
				else transition(run, 'AWAITING_SUBMIT');
				return;
			}
		} catch (error) {
			const code = error instanceof AnsweringError ? error.code : undefined;
			const rejected =
				code === 'PAGE_STALE' ||
				code === 'SUBMIT_INCOMPLETE' ||
				code === 'SUBMIT_ANSWER_CHANGED' ||
				code === 'SUBMIT_MULTIPLE_ASSESSMENTS' ||
				code === 'SUBMIT_NOT_READY' ||
				code === 'SUBMIT_CONTROL_BLOCKED' ||
				code === 'SUBMIT_CONFIRM_NOT_READY' ||
				code === 'PLATFORM_MANUAL_REQUIRED' ||
				code === 'PLATFORM_UNSUPPORTED';
			const reason = rejected || code === 'SUBMIT_CROSS_ORIGIN' ? code : 'SUBMIT_UNKNOWN';
			if (rejected) {
				run.receiptToken = undefined;
				run.submissionRevision = undefined;
				data.submission = undefined;
			}
			if (run.stop) finishInterruption(run, run.stop, reason);
			else transition(run, rejected ? 'BLOCKED_MANUAL' : 'AWAITING_SUBMIT', reason);
			return;
		}
		markSubmitted(run);
		ensureActive(run);
		return;
	}
	if (data.submitPolicy === 'auto' && data.summary.total > 0 && !data.summary.skipped && !data.summary.failed) {
		transition(run, 'PARTIALLY_COMPLETED', 'SUBMIT_NOT_READY');
		return;
	}
	if (data.summary.failed && data.summary.failed === data.summary.total) transition(run, 'FAILED');
	else transition(run, data.summary.skipped || data.summary.failed ? 'PARTIALLY_COMPLETED' : 'COMPLETED', manualReason);
}

function markSubmitted(run: ActiveRun) {
	const count = run.submissionCount;
	if (count && run.snapshot.autoSummary && !run.countedAssessments.has(count.key)) {
		run.snapshot.autoSummary.submitted += count.applied;
		run.countedAssessments.add(count.key);
		saveAutoSummary(run.snapshot);
	}
	run.submissionCount = undefined;
	run.snapshot.submission = 'confirmed';
	run.receiptToken = undefined;
	if (run.snapshot.submitPolicy === 'auto') run.nextRevision = run.submissionRevision;
	run.submissionRevision = undefined;
}

async function execute(run: ActiveRun) {
	const data = run.snapshot;
	if (!run.nextRevision) await executePage(run);
	while (run.nextRevision) {
		ensureActive(run);
		transition(run, 'NAVIGATING');
		let result: Awaited<ReturnType<typeof advanceAnswerPage>>;
		try {
			result = await advanceAnswerPage(data.browserUid, data.pageId, run.nextRevision, run.abort.signal);
		} catch (error) {
			const reason = error instanceof AnsweringError ? error.code : 'NAVIGATION_UNCONFIRMED';
			if (reason === 'PAGE_NOT_READY' && data.submission === 'confirmed' && run.stop !== 'CANCELLED') {
				if (run.stop) finishInterruption(run, run.stop, reason);
				else transition(run, 'BLOCKED_MANUAL', reason);
				return;
			}
			run.nextRevision = undefined;
			const state =
				run.stop === 'CANCELLED'
					? 'CANCELLED'
					: reason === 'PAGE_NOT_READY' && data.submission !== 'confirmed'
					? 'BLOCKED_MANUAL'
					: 'PARTIALLY_COMPLETED';
			transition(run, state, reason);
			return;
		}
		if (result === 'cancelled') {
			if (run.stop) finishInterruption(run, run.stop);
			else transition(run, 'PARTIALLY_COMPLETED', 'NAVIGATION_UNCONFIRMED');
			return;
		}
		run.nextRevision = undefined;
		if (result === 'end') {
			ensureActive(run);
			transition(run, 'COMPLETED');
			return;
		}
		if (result.taskScope !== run.taskScope && run.visited.has(result.taskScope)) {
			transition(run, 'PARTIALLY_COMPLETED', 'NAVIGATION_UNCONFIRMED');
			return;
		}
		data.pageNumber++;
		data.pendingAssessments = undefined;
		data.multiplePendingAssessments = undefined;
		data.summary = emptyPageSummary();
		data.submission = undefined;
		data.currentQuestion = undefined;
		run.taskId = undefined;
		run.taskScope = result.taskScope;
		run.handled.clear();
		run.results.clear();
		ensureActive(run);
		transition(run, 'PROBING');
		await executePage(run);
	}
}

function finishInterruption(run: ActiveRun, state: 'PAUSED' | 'CANCELLED', reason?: AnswerErrorCode) {
	for (const result of run.results.values()) {
		if (!['APPLIED', 'PRESERVED', 'SKIPPED', 'FAILED'].includes(result.state)) result.state = state;
	}
	transition(run, state, reason);
}

function launch(run: ActiveRun) {
	run.abort = new AbortController();
	run.providerBlock = undefined;
	run.stop = undefined;
	transition(run, 'PROBING');
	run.job = execute(run)
		.catch((error) => {
			if (run.stop) finishInterruption(run, run.stop);
			else if (error instanceof AnsweringError) transition(run, 'BLOCKED_MANUAL', error.code, error.providerFailure);
			else transition(run, 'FAILED', 'WORKER_UNAVAILABLE');
		})
		.finally(() => {
			run.job = undefined;
		});
}

export function startRun(request: StartRunRequest): RunSnapshot {
	if (!isRecord(request) || request.schemaVersion !== ANSWERING_VERSION) throw new AnsweringError('PROTOCOL_MISMATCH');
	browserId(request.browserUid);
	if (browserRemovals.has(request.browserUid)) throw new AnsweringError('WORKER_UNAVAILABLE');
	if (
		!boundedString(request.commandId, 100) ||
		!boundedString(request.pageId, 100) ||
		!boundedString(request.taskId, 100) ||
		request.confirmProviderData !== true
	) {
		throw new AnsweringError('COMMAND_INVALID');
	}
	const previous = recentCommands.get(request.commandId);
	if (previous) {
		if (
			previous.browserUid !== request.browserUid ||
			previous.pageId !== request.pageId ||
			previous.taskId !== request.taskId ||
			previous.manualSubmitForMultiple !== request.manualSubmitForMultiple
		)
			throw new AnsweringError('COMMAND_INVALID');
		return snapshot(requireRun(previous.runId));
	}
	if (getActiveRun()) throw new AnsweringError('CONCURRENT_RUN');
	const config = getAnswerConfig();
	if (config.triggerMode !== 'manual') throw new AnsweringError('PLATFORM_UNSUPPORTED');
	if (!isConnectableProvider(config.primaryProvider) || !config.modelId) throw new AnsweringError('INVALID_CONFIG');
	if (config.reviewRounds > 0 && !config.allowSameProviderReview) throw new AnsweringError('REVIEW_UNAVAILABLE');
	const now = Date.now();
	const data: RunSnapshot = {
		runId: randomUUID(),
		browserUid: request.browserUid,
		pageId: request.pageId,
		pageNumber: 1,
		submitPolicy: config.submitPolicy,
		providerId: config.primaryProvider,
		codexConcurrency: config.primaryProvider === 'codex' ? config.codexConcurrency ?? MAX_CODEX_CONCURRENCY : undefined,
		workBuddyConcurrency:
			config.primaryProvider === 'workbuddy' ? config.workBuddyConcurrency ?? DEFAULT_WORKBUDDY_CONCURRENCY : undefined,
		state: 'PREFLIGHT',
		lastSeq: 0,
		startedAt: now,
		updatedAt: now,
		autoSummary:
			config.submitPolicy === 'auto' || config.listeningSubmitPolicy === 'auto' ? { submitted: 0 } : undefined,
		summary: emptyPageSummary(),
		taskUsage: emptyUsage()
	};
	const run: ActiveRun = {
		snapshot: data,
		config,
		manualSubmitForMultiple: request.manualSubmitForMultiple === true,
		taskId: request.taskId,
		visited: new Map(),
		countedAssessments: new Set(),
		handled: new Map(),
		results: new Map(),
		abort: new AbortController()
	};
	runs.set(data.runId, run);
	saveAutoSummary(data);
	recentCommands.set(request.commandId, { ...request, runId: data.runId });
	if (recentCommands.size > 50) {
		const oldest = recentCommands.keys().next().value as string;
		const oldRun = recentCommands.get(oldest);
		if (oldRun && isTerminalRun(requireRun(oldRun.runId).snapshot.state)) {
			runs.delete(oldRun.runId);
			recentCommands.delete(oldest);
		}
	}
	launch(run);
	return snapshot(run);
}

export function getRun(runId: string) {
	return snapshot(requireRun(runId));
}

export function getBrowserRun(browserUid: string) {
	browserId(browserUid);
	const run = [...runs.values()].reverse().find(({ snapshot }) => snapshot.browserUid === browserUid);
	return run ? snapshot(run) : undefined;
}

export function getLastAutoSummary(browserUid: string) {
	browserId(browserUid);
	return readAutoSummary(browserUid);
}

export async function openBrowser(browserUid: string) {
	browserId(browserUid);
	if (browserRemovals.has(browserUid)) throw new AnsweringError('WORKER_UNAVAILABLE');
	return openAnswerBrowser(browserUid, (pageId) => {
		const active = getActiveRun();
		if (active?.snapshot.browserUid === browserUid && (pageId === undefined || active.snapshot.pageId === pageId)) {
			stopRun(active.snapshot.runId).catch(() => {});
		}
	});
}

export async function listTabs(browserUid: string) {
	browserId(browserUid);
	return listAnswerTabs(browserUid);
}

export async function closeBrowser(browserUid: string) {
	browserId(browserUid);
	const active = getActiveRun();
	if (active?.snapshot.browserUid === browserUid) await stopRun(active.snapshot.runId);
	await closeAnswerBrowser(browserUid);
}

export function removeBrowser(browserUid: string) {
	browserId(browserUid);
	const removing = browserRemovals.get(browserUid);
	if (removing) return removing;
	const operation = Promise.resolve()
		.then(async () => {
			const active = getActiveRun();
			if (active?.snapshot.browserUid === browserUid) await stopRun(active.snapshot.runId);
			await flushAutoSummary();
			await removeAnswerBrowser(browserUid);
		})
		.finally(() => browserRemovals.delete(browserUid));
	browserRemovals.set(browserUid, operation);
	return operation;
}

export async function detectCurrentPage(
	browserUid: string,
	pageId: string
): Promise<{ questions: QuestionSnapshot[]; blockedReason?: AnswerErrorCode }> {
	browserId(browserUid);
	if (!boundedString(pageId, 100)) throw new AnsweringError('COMMAND_INVALID');
	if (getActiveRun()) throw new AnsweringError('CONCURRENT_RUN');
	const { page } = await detectAnswerPage(browserUid, pageId);
	return { questions: page.questions, blockedReason: page.blockedReason };
}

async function interrupt(run: ActiveRun, state: 'PAUSED' | 'CANCELLED') {
	if (isTerminalRun(run.snapshot.state)) return snapshot(run);
	if (run.stop !== 'CANCELLED') run.stop = state;
	run.abort.abort();
	if (run.job) await run.job;
	else finishInterruption(run, run.stop);
	return snapshot(run);
}

export function pauseRun(runId: string) {
	return interrupt(requireRun(runId), 'PAUSED');
}

export function stopRun(runId: string) {
	return interrupt(requireRun(runId), 'CANCELLED');
}

export function resumeRun(runId: string) {
	const run = requireRun(runId);
	if (run.job || (run.snapshot.state !== 'PAUSED' && run.snapshot.state !== 'BLOCKED_MANUAL')) {
		throw new AnsweringError('COMMAND_INVALID');
	}
	if (run.receiptToken) {
		run.stop = undefined;
		run.abort = new AbortController();
		run.snapshot.submission = 'pending';
		transition(run, 'AWAITING_SUBMIT');
	} else if (run.snapshot.submission === 'confirmed' && !run.nextRevision) {
		transition(run, 'COMPLETED');
	} else {
		launch(run);
	}
	return snapshot(run);
}

export async function confirmSubmitted(runId: string): Promise<RunSnapshot> {
	const run = requireRun(runId);
	if (run.snapshot.state !== 'AWAITING_SUBMIT' || !run.receiptToken || run.job) {
		throw new AnsweringError('COMMAND_INVALID');
	}
	const { browserUid, pageId } = run.snapshot;
	run.job = verifyAnswerSubmission(browserUid, pageId, run.receiptToken, run.abort.signal)
		.then((result) => {
			if (result === 'confirmed') markSubmitted(run);
			ensureActive(run);
			if (result !== 'confirmed') transition(run, 'AWAITING_SUBMIT', 'SUBMIT_UNKNOWN');
			else if (!run.nextRevision) transition(run, 'COMPLETED');
		})
		.catch((error) => {
			if (run.stop) finishInterruption(run, run.stop);
			else transition(run, 'AWAITING_SUBMIT', error instanceof AnsweringError ? error.code : 'SUBMIT_UNKNOWN');
		})
		.finally(() => {
			run.job = undefined;
		});
	await run.job;
	if (run.nextRevision && !run.stop) launch(run);
	return snapshot(run);
}

export async function exportDiagnostics(runId: string) {
	const {
		state,
		startedAt,
		updatedAt,
		lastSeq,
		summary,
		pageNumber,
		submitPolicy,
		taskUsage,
		blockedReason,
		providerFailure,
		submission,
		questionResults,
		codexConcurrency,
		workBuddyConcurrency
	} = snapshot(requireRun(runId));
	const result = await dialog.showSaveDialog({
		title: '导出答题诊断',
		defaultPath: 'ocs-answering-' + runId + '.json',
		filters: [{ name: 'JSON', extensions: ['json'] }]
	});
	if (result.canceled || !result.filePath) return false;
	const report = {
		schemaVersion: ANSWERING_VERSION,
		runId,
		state,
		startedAt,
		updatedAt,
		lastSeq,
		summary,
		pageNumber,
		submitPolicy,
		taskUsage,
		codexConcurrency,
		workBuddyConcurrency,
		blockedReason,
		providerFailure,
		submission,
		questionResults: questionResults?.map(({ number, state, reason, providerFailure }) => ({
			number,
			state,
			reason,
			providerFailure
		}))
	};
	await fs.writeFile(result.filePath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
	return true;
}

export function resolveReview(decision: ReviewDecision, conflict: boolean) {
	if (!isRecord(decision) || !['confirm', 'edit', 'skip', 'terminate'].includes(decision.action)) {
		throw new AnsweringError('COMMAND_INVALID');
	}
	const run = requireRun(decision.runId);
	const gate = run.snapshot.gate;
	if (
		!gate ||
		!run.resolve ||
		run.snapshot.state !== (conflict ? 'BLOCKED_MANUAL' : 'AWAITING_MANUAL_REVIEW') ||
		gate.question.questionId !== decision.questionId ||
		gate.pageRevision !== decision.pageRevision ||
		gate.reviewToken !== decision.reviewToken
	)
		throw new AnsweringError('REVIEW_STALE');
	if (
		(decision.action === 'edit' && !validAnswer(gate.question, decision.answer)) ||
		(decision.action !== 'edit' && decision.answer !== undefined)
	)
		throw new AnsweringError('COMMAND_INVALID');
	run.resolve(decision);
	return snapshot(run);
}
