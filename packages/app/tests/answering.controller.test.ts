import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'crypto';
import {
	ANSWERING_VERSION,
	DEFAULT_ANSWERING_CONFIG,
	DEFAULT_WORKBUDDY_CONCURRENCY,
	MAX_CODEX_CONCURRENCY
} from '@ocs-desktop/common';
import type { AnsweredEnvelope, QuestionSnapshot, RunConfig, StartRunRequest } from '@ocs-desktop/common';
import {
	confirmSubmitted,
	getBrowserRun,
	getRun,
	openBrowser,
	pauseRun,
	removeBrowser,
	resolveReview,
	resumeRun,
	startRun,
	stopRun
} from '../src/answering/controller';
import { AnsweringError } from '../src/answering/errors';

const mock = vi.hoisted(() => ({
	appData: '',
	apply: vi.fn(),
	readAudio: vi.fn(),
	transcribe: vi.fn(),
	detect: vi.fn(),
	openBrowser: vi.fn(),
	removeBrowser: vi.fn(),
	verifySubmit: vi.fn(),
	submit: vi.fn(),
	advance: vi.fn(),
	config: vi.fn(),
	provider: vi.fn(),
	answer: vi.fn(),
	verify: vi.fn()
}));

vi.mock('electron', () => ({ app: { getPath: () => mock.appData }, dialog: {} }));
vi.mock('../src/utils', () => ({ getCurrentWebContents: () => undefined }));
vi.mock('../src/ipc/events', () => ({ sendToRenderer: () => {} }));
vi.mock('../src/answering/browser-host', () => ({
	applyAnswer: mock.apply,
	readAnswerAudio: mock.readAudio,
	detectAnswerPage: mock.detect,
	openAnswerBrowser: mock.openBrowser,
	removeAnswerBrowser: mock.removeBrowser,
	advanceAnswerPage: mock.advance,
	submitAnswerPage: mock.submit,
	verifyAnswerSubmission: mock.verifySubmit
}));
vi.mock('../src/answering/listening', () => ({ transcribeListeningAudio: mock.transcribe }));
vi.mock('../src/answering/settings', () => ({
	getAnswerConfig: mock.config,
	getAnswerProvider: async (id: string) => {
		mock.provider(id);
		return { answer: mock.answer, verify: mock.verify };
	}
}));
vi.mock('fs', () => ({
	promises: {
		mkdir: async () => {},
		stat: async () => ({ size: 0 }),
		appendFile: async () => {}
	}
}));

const question: QuestionSnapshot = {
	questionId: 'question-1',
	kind: 'single',
	stem: '题干',
	options: ['a', 'b'].map((id) => ({ id, text: id, attachmentIds: [] })),
	blanks: 0,
	attachments: [],
	fingerprint: 'fingerprint',
	existingAnswer: false
};

const answer: AnsweredEnvelope = {
	schemaVersion: ANSWERING_VERSION,
	questionId: question.questionId,
	kind: 'single',
	status: 'answered',
	answer: { optionId: 'a' },
	rationale: '理由',
	abstainReason: null
};

let runId: string | undefined;

function start(
	settings: Partial<RunConfig> = {},
	receiptToken?: string,
	questions = [question],
	confirmedTaskId = 'quiz-1',
	previousSubmission?: 'pending' | 'confirmed',
	manualSubmitForMultiple = false
) {
	const request: StartRunRequest = {
		schemaVersion: ANSWERING_VERSION,
		browserUid: 'browser-1',
		pageId: 'page-1',
		taskId: confirmedTaskId,
		manualSubmitForMultiple,
		commandId: randomUUID(),
		confirmProviderData: true
	};
	mock.config.mockReturnValue({
		...DEFAULT_ANSWERING_CONFIG,
		modelId: 'model-1',
		primaryProvider: 'openai',
		reviewRounds: 0,
		...settings
	});
	mock.detect.mockResolvedValue({
		page: {
			pageId: request.pageId,
			pageRevision: 'revision-1',
			taskId: 'quiz-1',
			taskScope: 'task-1',
			questions,
			receiptToken,
			previousSubmission
		},
		attachments: {}
	});
	mock.answer.mockResolvedValue({ result: answer, tokens: 10 });
	mock.apply.mockResolvedValue('applied');
	runId = startRun(request).runId;
	expect(startRun(request).runId).toBe(runId);
	return runId;
}

function decision(id: string) {
	const gate = getRun(id).gate;
	if (!gate) throw new Error('预期审核门');
	return {
		runId: id,
		pageRevision: gate.pageRevision,
		reviewToken: gate.reviewToken,
		questionId: gate.question.questionId
	};
}

function createQuestions(count: number) {
	return Array.from({ length: count }, (_, index) => ({
		...question,
		questionId: 'question-' + (index + 1),
		fingerprint: 'fingerprint-' + (index + 1)
	}));
}

function controlAnswers() {
	const calls = new Map<
		string,
		{ complete: (optionId: string, credits?: number) => void; fail: (error: Error) => void }
	>();
	mock.answer.mockImplementation(
		(_model: string, item: QuestionSnapshot, _images: unknown, signal: AbortSignal) =>
			new Promise((resolve, reject) => {
				const onAbort = () => reject(new AnsweringError('PROVIDER_TIMEOUT'));
				signal.addEventListener('abort', onAbort, { once: true });
				calls.set(item.questionId, {
					complete: (optionId, credits) => {
						signal.removeEventListener('abort', onAbort);
						resolve({ result: { ...answer, questionId: item.questionId, answer: { optionId } }, tokens: 10, credits });
					},
					fail: (error) => {
						signal.removeEventListener('abort', onAbort);
						reject(error);
					}
				});
			})
	);
	return calls;
}

afterEach(async () => {
	if (runId) await stopRun(runId);
	runId = undefined;
	vi.resetAllMocks();
});

describe('桌面答题运行', () => {
	it('WorkBuddy 混合听力页只转写一次，四道独立判断题初答和复核均带原文', async () => {
		const transcript = '[1-3s] First the history. [4-6s] Now the steps.';
		mock.readAudio.mockResolvedValue({ data: Uint8Array.of(1) });
		mock.transcribe.mockResolvedValue(transcript);
		const items: QuestionSnapshot[] = createQuestions(9).map((item, i) => {
			if (i === 4) return { ...item, kind: 'matching', matchItems: item.options };
			const listening = { audioId: 'shared' };
			if (i < 4) return { ...item, listening };
			return {
				...item,
				listening,
				kind: 'judgement',
				options: item.options.map((option, index) => ({
					...option,
					truth: index === 0,
					text: index === 0 ? '对' : '错'
				}))
			};
		});
		const id = start(
			{
				primaryProvider: 'workbuddy',
				allowSameProviderReview: true,
				reviewRounds: 1,
				listeningManualReview: false,
				listeningSubmitPolicy: 'manual'
			},
			'receipt-1',
			items
		);
		mock.answer.mockImplementation(async (_model, item: QuestionSnapshot) => ({
			result: {
				...answer,
				questionId: item.questionId,
				kind: item.kind,
				answer:
					item.kind === 'judgement'
						? { value: false }
						: item.kind === 'matching'
						? { matches: ['a', 'b'] }
						: answer.answer
			}
		}));
		mock.verify.mockResolvedValue({ verdict: 'agree', reason: '与原文一致' });
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_SUBMIT'));
		expect(mock.readAudio).toHaveBeenCalledTimes(1);
		expect(mock.transcribe).toHaveBeenCalledTimes(1);
		for (const provider of [mock.answer, mock.verify]) {
			expect(provider).toHaveBeenCalledTimes(9);
			for (const [, item] of provider.mock.calls)
				expect(item.listening?.transcript).toBe(item.kind === 'matching' ? undefined : transcript);
		}
		expect(getRun(id).summary).toMatchObject({ total: 9, applied: 9, failed: 0 });
		expect(mock.apply.mock.calls.filter(([, command]) => command.answer.value === false)).toHaveLength(4);
		expect(mock.submit).not.toHaveBeenCalled();
	});

	it('同组听力转写一次，子题逐一审核回填，使用人工提交', async () => {
		const audio = { data: Uint8Array.of(1, 2, 3) };
		const transcript = '[1.0-2.0s] The reading is seventeen degrees.';
		mock.readAudio.mockResolvedValue(audio);
		mock.transcribe.mockResolvedValue(transcript);
		const items = createQuestions(2).map((item) => ({ ...item, listening: { audioId: 'shared-audio' } }));
		const id = start({ submitPolicy: 'auto' }, 'receipt-1', items);
		await vi.waitFor(() => expect(getRun(id).gate?.question.questionId).toBe(items[0].questionId));
		expect(mock.apply).not.toHaveBeenCalled();
		resolveReview({ ...decision(id), action: 'confirm' }, false);
		await vi.waitFor(() => expect(getRun(id).gate?.question.questionId).toBe(items[1].questionId));
		resolveReview({ ...decision(id), action: 'confirm' }, false);
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_SUBMIT'));
		expect(mock.readAudio).toHaveBeenCalledTimes(1);
		expect(mock.transcribe).toHaveBeenCalledTimes(1);
		expect(mock.answer.mock.calls.map(([, item]) => item.listening?.transcript)).toEqual([transcript, transcript]);
		expect(mock.apply).toHaveBeenCalledTimes(2);
		expect(mock.submit).not.toHaveBeenCalled();
	});

	it.each([
		[true, 'auto'],
		[false, 'manual'],
		[false, 'auto']
	] as const)('听力逐题确认 %s 和整份提交 %s 可独立设置', async (listeningManualReview, listeningSubmitPolicy) => {
		mock.readAudio.mockResolvedValue({ data: Uint8Array.of(1) });
		mock.transcribe.mockResolvedValue('Tuesday');
		mock.submit.mockResolvedValue('confirmed');
		mock.advance.mockResolvedValue('end');
		const id = start(
			{ listeningManualReview, listeningSubmitPolicy, manualReview: !listeningManualReview },
			'receipt-1',
			[{ ...question, listening: { audioId: 'audio' } }]
		);
		if (listeningManualReview) {
			await vi.waitFor(() => expect(getRun(id).gate?.question.listening?.transcript).toBe('Tuesday'));
			expect(mock.apply).not.toHaveBeenCalled();
			expect(mock.submit).not.toHaveBeenCalled();
			resolveReview({ ...decision(id), action: 'confirm' }, false);
		}
		const auto = listeningSubmitPolicy === 'auto';
		await vi.waitFor(() => expect(getRun(id).state).toBe(auto ? 'COMPLETED' : 'AWAITING_SUBMIT'));
		expect(getRun(id).submitPolicy).toBe(listeningSubmitPolicy);
		expect(mock.apply).toHaveBeenCalledTimes(1);
		expect(mock.submit).toHaveBeenCalledTimes(auto ? 1 : 0);
		expect(mock.advance).toHaveBeenCalledTimes(auto ? 1 : 0);
	});

	it('混合测验按题型审核，整份自动提交后下一份普通测验恢复人工提交', async () => {
		mock.readAudio.mockResolvedValue({ data: Uint8Array.of(1) });
		mock.transcribe.mockResolvedValue('Tuesday');
		mock.submit.mockResolvedValue('confirmed');
		mock.advance.mockResolvedValue({ state: 'advanced', taskScope: 'task-2' });
		const [first, second] = createQuestions(2);
		const id = start(
			{ primaryProvider: 'workbuddy', listeningManualReview: false, manualReview: true, listeningSubmitPolicy: 'auto' },
			'receipt-1',
			[{ ...first, listening: { audioId: 'audio' } }, second]
		);
		mock.detect.mockResolvedValue({
			page: {
				pageRevision: 'revision-2',
				taskId: 'quiz-2',
				taskScope: 'task-2',
				questions: [question],
				receiptToken: 'receipt-2'
			},
			attachments: {}
		});
		await vi.waitFor(() => expect(getRun(id).gate?.question.questionId).toBe(second.questionId));
		expect(mock.submit).not.toHaveBeenCalled();
		resolveReview({ ...decision(id), action: 'confirm' }, false);
		await vi.waitFor(() => expect(getRun(id).pageNumber).toBe(2));
		await vi.waitFor(() => expect(getRun(id).gate?.question.questionId).toBe(question.questionId));
		resolveReview({ ...decision(id), action: 'confirm' }, false);
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_SUBMIT'));
		expect(getRun(id).submitPolicy).toBe('manual');
		expect(mock.apply).toHaveBeenCalledTimes(3);
		expect(mock.submit).toHaveBeenCalledTimes(1);
	});

	it('音频读取失败时跳过听力题并停止提交', async () => {
		mock.readAudio.mockRejectedValue(new AnsweringError('QUESTION_AUDIO_UNAVAILABLE'));
		const [item] = createQuestions(1);
		const id = start({ listeningManualReview: false, listeningSubmitPolicy: 'auto' }, 'receipt-1', [
			{ ...item, listening: { audioId: 'audio' } }
		]);
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_SUBMIT'));
		expect(getRun(id).blockedReason).toBe('QUESTION_AUDIO_UNAVAILABLE');
		expect(mock.answer).not.toHaveBeenCalled();
		expect(mock.apply).not.toHaveBeenCalled();
		expect(mock.submit).not.toHaveBeenCalled();
	});

	it.each(['LISTENING_TRANSCRIPTION_FAILED', 'LISTENING_TOO_LONG', 'LISTENING_TIMEOUT'] as const)(
		'自动模式下听力转写失败（%s），其他题仍回填并等待人工提交',
		async (reason) => {
			mock.readAudio.mockResolvedValue({ data: Uint8Array.of(1) });
			mock.transcribe.mockRejectedValue(new AnsweringError(reason));
			const [first, second] = createQuestions(2);
			const id = start({ listeningManualReview: false, listeningSubmitPolicy: 'auto' }, 'receipt-1', [
				{ ...first, listening: { audioId: 'audio' } },
				second
			]);
			await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_SUBMIT'));
			expect(getRun(id).blockedReason).toBe(reason);
			expect(mock.apply).toHaveBeenCalledTimes(1);
			expect(mock.submit).not.toHaveBeenCalled();
		}
	);

	it.each([false, true])('听力人工补交确认后重新初始化阅读任务，多份测验=%s', async (multiple) => {
		mock.readAudio.mockResolvedValue({ data: Uint8Array.of(1) });
		mock.transcribe.mockRejectedValue(new AnsweringError('LISTENING_TRANSCRIPTION_FAILED'));
		const id = start(
			{
				primaryProvider: 'workbuddy',
				listeningSubmitPolicy: 'auto',
				submitPolicy: 'auto',
				listeningManualReview: true,
				manualReview: false
			},
			'listening-receipt',
			[{ ...question, listening: { audioId: 'audio' } }],
			'quiz-1',
			undefined,
			true
		);
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({
				state: 'AWAITING_SUBMIT',
				taskId: 'quiz-1',
				blockedReason: 'LISTENING_TRANSCRIPTION_FAILED',
				summary: { skipped: 1 }
			})
		);
		mock.verifySubmit.mockResolvedValue('confirmed');
		mock.submit.mockResolvedValue('confirmed');
		mock.advance.mockResolvedValueOnce({ state: 'advanced', taskScope: 'reading' }).mockResolvedValueOnce('end');
		const reading = { ...question, passage: 'Read this paragraph.' };
		mock.detect.mockResolvedValueOnce({
			page: {
				pageRevision: 'reading-page',
				taskId: 'reading-test',
				taskScope: 'reading',
				questions: [reading],
				multiplePendingAssessments: multiple,
				receiptToken: multiple ? undefined : 'reading-receipt'
			},
			attachments: {}
		});
		await confirmSubmitted(id);
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({
				state: 'COMPLETED',
				pageNumber: 2,
				taskId: 'reading-test',
				submitPolicy: multiple ? 'manual' : 'auto',
				summary: { total: 1, applied: 1, skipped: 0, unsupported: 0, calls: 1 },
				questionResults: [{ state: 'APPLIED' }]
			})
		);
		expect(getRun(id).blockedReason).toBeUndefined();
		expect(getRun(id).gate).toBeUndefined();
		expect(mock.answer.mock.calls[0][1]).toEqual(reading);
		expect(mock.transcribe).toHaveBeenCalledTimes(1);
		expect(mock.apply).toHaveBeenCalledTimes(1);
		expect(mock.submit).toHaveBeenCalledTimes(multiple ? 0 : 1);
		expect(mock.advance).toHaveBeenCalledTimes(multiple ? 1 : 2);
	});

	it('手动切离口语题后结束旧等待，不把旧回执用于新测验', async () => {
		const old = start({ submitPolicy: 'auto' }, 'oral-receipt', [
			{ ...question, kind: 'unknown', unsupportedReason: 'QUESTION_TYPE_UNSUPPORTED' }
		]);
		await vi.waitFor(() => expect(getRun(old).state).toBe('AWAITING_SUBMIT'));
		expect(mock.answer).not.toHaveBeenCalled();
		await stopRun(old);
		mock.detect.mockResolvedValueOnce({
			page: {
				pageRevision: 'revision-2',
				taskId: 'quiz-2',
				taskScope: 'task-2',
				questions: [{ ...question, passage: 'Passage' }],
				multiplePendingAssessments: true
			},
			attachments: {}
		});
		const id = start({ submitPolicy: 'auto' }, undefined, [], 'quiz-2', undefined, true);
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({ state: 'COMPLETED', taskId: 'quiz-2', summary: { applied: 1, skipped: 0 } })
		);
		await expect(confirmSubmitted(old)).rejects.toMatchObject({ code: 'COMMAND_INVALID' });
		expect(mock.verifySubmit).not.toHaveBeenCalled();
		expect(mock.submit).not.toHaveBeenCalled();
		expect(mock.advance).not.toHaveBeenCalled();
	});

	it('连续空页只更新页码和目录，翻页接口异常时停止，不重复跳转或提交', async () => {
		const id = start({ submitPolicy: 'auto' }, undefined, []);
		mock.advance
			.mockResolvedValueOnce({ state: 'advanced', taskScope: 'task-2' })
			.mockRejectedValueOnce(new Error('offline'));
		mock.detect.mockResolvedValueOnce({
			page: {
				pageRevision: 'revision-2',
				taskId: 'material-2',
				taskScope: 'task-2',
				location: { directory: 'Live Interview', page: '第 1 页' },
				questions: []
			},
			attachments: {}
		});
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({
				state: 'PARTIALLY_COMPLETED',
				blockedReason: 'NAVIGATION_UNCONFIRMED',
				pageNumber: 2,
				autoSummary: { submitted: 0, end: { directory: 'Live Interview', pageNumber: 2 } },
				summary: { total: 0, applied: 0, calls: 0 }
			})
		);
		expect(mock.advance.mock.calls.map((call) => call[2])).toEqual(['revision-1', 'revision-2']);
		expect(mock.answer).not.toHaveBeenCalled();
		expect(mock.submit).not.toHaveBeenCalled();
	});

	it('跳过空页，逐页提交并累计本次任务用量', async () => {
		const id = start({ submitPolicy: 'auto' }, undefined, []);
		mock.advance
			.mockResolvedValueOnce({ state: 'advanced', taskScope: 'task-2' })
			.mockResolvedValueOnce({ state: 'advanced', taskScope: 'task-3' })
			.mockResolvedValueOnce('end');
		mock.submit.mockResolvedValue('confirmed');
		mock.detect
			.mockResolvedValueOnce({
				page: {
					pageRevision: 'revision-2',
					taskId: 'quiz-2',
					taskScope: 'task-2',
					questions: [question],
					receiptToken: 'receipt-2'
				},
				attachments: {}
			})
			.mockResolvedValueOnce({
				page: {
					pageRevision: 'revision-3',
					taskId: 'quiz-3',
					taskScope: 'task-3',
					questions: [question],
					receiptToken: 'receipt-3'
				},
				attachments: {}
			});
		await vi.waitFor(() => expect(getRun(id).state).toBe('COMPLETED'));
		expect(mock.submit.mock.calls.map((call) => call[2])).toEqual(['receipt-2', 'receipt-3']);
		expect(mock.advance.mock.calls.map((call) => call[2])).toEqual(['revision-1', 'revision-2', 'revision-3']);
		expect(getRun(id)).toMatchObject({
			pageNumber: 3,
			submission: 'confirmed',
			summary: { total: 1, applied: 1, calls: 1, tokens: 10 },
			taskUsage: { calls: 2, settledCalls: 2, tokens: 20 }
		});
	});

	it.each(['original', 'cycle'])('翻页重复返回已处理的任务时停止，不重复答题或提交：%s', async (mode) => {
		const id = start({ submitPolicy: 'auto' }, 'receipt-1');
		mock.submit.mockResolvedValue('confirmed');
		if (mode === 'cycle') {
			mock.advance.mockResolvedValueOnce({ state: 'advanced', taskScope: 'task-2' });
			mock.detect.mockResolvedValueOnce({
				page: { pageRevision: 'revision-2', taskId: 'quiz-2', taskScope: 'task-2', questions: [] },
				attachments: {}
			});
		}
		mock.advance.mockResolvedValueOnce({ state: 'advanced', taskScope: 'task-1' }).mockResolvedValue('end');
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({
				state: 'PARTIALLY_COMPLETED',
				blockedReason: 'NAVIGATION_UNCONFIRMED'
			})
		);
		expect(mock.answer).toHaveBeenCalledTimes(1);
		expect(mock.submit).toHaveBeenCalledTimes(1);
		expect(mock.advance).toHaveBeenCalledTimes(mode === 'cycle' ? 2 : 1);
	});

	it('自动提交结果不明时停留，人工查到回执后才继续', async () => {
		const id = start({ submitPolicy: 'auto' }, 'receipt-1');
		mock.submit.mockRejectedValue(new AnsweringError('SUBMIT_UNKNOWN'));
		mock.verifySubmit.mockResolvedValueOnce('pending').mockResolvedValueOnce('confirmed');
		mock.advance.mockResolvedValue('end');
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_SUBMIT'));
		expect((await confirmSubmitted(id)).state).toBe('AWAITING_SUBMIT');
		expect(getRun(id).autoSummary?.submitted).toBe(0);
		expect(mock.advance).not.toHaveBeenCalled();
		await confirmSubmitted(id);
		await vi.waitFor(() => expect(getRun(id).state).toBe('COMPLETED'));
		expect(getRun(id).autoSummary?.submitted).toBe(1);
		expect(mock.submit).toHaveBeenCalledTimes(1);
		expect(mock.advance).toHaveBeenCalledTimes(1);
	});

	it('首份回执后等待同卡测验加载，恢复时使用原回执继续', async () => {
		const id = start({ submitPolicy: 'auto' }, 'first-receipt');
		mock.submit.mockResolvedValue('confirmed');
		mock.advance
			.mockRejectedValueOnce(new AnsweringError('PAGE_NOT_READY'))
			.mockResolvedValueOnce({ state: 'advanced', taskScope: 'task-1' })
			.mockResolvedValueOnce('end');
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({
				state: 'BLOCKED_MANUAL',
				pageNumber: 1,
				blockedReason: 'PAGE_NOT_READY',
				autoSummary: { submitted: 1 },
				submission: 'confirmed'
			})
		);
		mock.detect.mockResolvedValue({
			page: {
				pageRevision: 'revision-2',
				taskId: 'quiz-2',
				taskScope: 'task-1',
				questions: [question],
				receiptToken: 'second-receipt'
			},
			attachments: {}
		});
		resumeRun(id);
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({
				state: 'COMPLETED',
				pageNumber: 2,
				submission: 'confirmed',
				autoSummary: { submitted: 2, start: { pageNumber: 1 }, end: { pageNumber: 2 } },
				taskUsage: { calls: 2 }
			})
		);
		expect(mock.advance.mock.calls.map(([, , revision]) => revision)).toEqual([
			'revision-1',
			'revision-1',
			'revision-2'
		]);
		expect(mock.submit.mock.calls.map(([, , token]) => token)).toEqual(['first-receipt', 'second-receipt']);
	});

	it.each(['cancelled-before-click', 'cancelled'] as const)('按提交暂停时的位置恢复：%s', async (outcome) => {
		const id = start({ submitPolicy: 'auto' }, 'receipt-1');
		mock.submit
			.mockImplementationOnce(
				(_uid: string, _page: string, _receipt: string, signal: AbortSignal) =>
					new Promise((resolve) => signal.addEventListener('abort', () => resolve(outcome), { once: true }))
			)
			.mockResolvedValueOnce('confirmed');
		mock.advance.mockResolvedValue('end');
		await vi.waitFor(() => expect(mock.submit).toHaveBeenCalledTimes(1));
		expect(await pauseRun(id)).toMatchObject({ state: 'PAUSED' });
		mock.detect.mockResolvedValue({
			page: {
				pageRevision: 'revision-2',
				taskId: 'quiz-1',
				taskScope: 'task-1',
				questions: [{ ...question, existingAnswer: true, existingAnswerComplete: true }],
				receiptToken: 'receipt-2'
			},
			attachments: {}
		});
		const resumed = resumeRun(id);
		if (outcome === 'cancelled') {
			expect(resumed).toMatchObject({ state: 'AWAITING_SUBMIT', submission: 'pending' });
			expect(mock.submit).toHaveBeenCalledTimes(1);
			expect(mock.detect).toHaveBeenCalledTimes(1);
		} else {
			await vi.waitFor(() => expect(getRun(id)).toMatchObject({ state: 'COMPLETED', submission: 'confirmed' }));
			expect(mock.submit.mock.calls.map(([, , token]) => token)).toEqual(['receipt-1', 'receipt-2']);
			expect(mock.answer).toHaveBeenCalledTimes(1);
		}
	});

	it.each([
		'PAGE_STALE',
		'SUBMIT_INCOMPLETE',
		'SUBMIT_ANSWER_CHANGED',
		'SUBMIT_NOT_READY',
		'SUBMIT_CONTROL_BLOCKED',
		'SUBMIT_CONFIRM_NOT_READY'
	] as const)('提交前被拒绝时保留具体原因并允许重新探测：%s', async (reason) => {
		const id = start({ submitPolicy: 'auto' }, 'receipt-1');
		mock.submit.mockRejectedValueOnce(new AnsweringError(reason)).mockResolvedValueOnce('confirmed');
		mock.advance.mockResolvedValue('end');
		await vi.waitFor(() => expect(getRun(id)).toMatchObject({ state: 'BLOCKED_MANUAL', blockedReason: reason }));
		expect(getRun(id).submission).toBeUndefined();
		await expect(confirmSubmitted(id)).rejects.toMatchObject({ code: 'COMMAND_INVALID' });
		expect(mock.verifySubmit).not.toHaveBeenCalled();
		expect(mock.advance).not.toHaveBeenCalled();

		mock.detect.mockResolvedValue({
			page: {
				pageRevision: 'revision-2',
				taskId: 'quiz-1',
				taskScope: 'task-1',
				questions: [{ ...question, existingAnswer: true, existingAnswerComplete: true }],
				receiptToken: 'receipt-2'
			},
			attachments: {}
		});
		resumeRun(id);
		await vi.waitFor(() => expect(getRun(id)).toMatchObject({ state: 'COMPLETED', submission: 'confirmed' }));
		expect(mock.submit.mock.calls.map(([, , token]) => token)).toEqual(['receipt-1', 'receipt-2']);
		expect(mock.answer).toHaveBeenCalledTimes(1);
	});

	it.each(['manual', 'auto'] as const)('部分填好的题保留原内容并允许查询手动提交的回执：%s', async (submitPolicy) => {
		const partial: QuestionSnapshot = {
			...question,
			kind: 'completion',
			options: [],
			blanks: 2,
			existingAnswer: true,
			existingAnswerComplete: false
		};
		const id = start({ submitPolicy }, 'receipt-1', [partial]);
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({
				state: 'AWAITING_SUBMIT',
				blockedReason: 'QUESTION_PARTIAL_ANSWER',
				summary: { total: 1, skipped: 1, preserved: 0, calls: 0 }
			})
		);
		expect(getRun(id).submission).toBe('pending');
		expect(mock.apply).not.toHaveBeenCalled();
		expect(mock.submit).not.toHaveBeenCalled();
		mock.verifySubmit.mockResolvedValue('confirmed');
		mock.advance.mockResolvedValue('end');
		await confirmSubmitted(id);
		await vi.waitFor(() => expect(getRun(id)).toMatchObject({ state: 'COMPLETED', submission: 'confirmed' }));
		expect(mock.verifySubmit).toHaveBeenCalledWith('browser-1', 'page-1', 'receipt-1', expect.any(AbortSignal));
	});

	it('并发运行中临时填入的部分答案显示为待处理', async () => {
		const id = start({ primaryProvider: 'codex', submitPolicy: 'auto' }, 'receipt-1');
		mock.apply.mockResolvedValue('partial');
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({
				state: 'AWAITING_SUBMIT',
				blockedReason: 'QUESTION_PARTIAL_ANSWER',
				summary: { applied: 0, skipped: 1, preserved: 0 },
				questionResults: [{ state: 'SKIPPED', reason: 'QUESTION_PARTIAL_ANSWER' }]
			})
		);
		expect(mock.submit).not.toHaveBeenCalled();
	});

	it('多份测验无法区分且未授权手动提交时，在费用产生前停止', async () => {
		mock.detect.mockResolvedValueOnce({
			page: {
				pageRevision: 'revision-1',
				taskId: 'quiz-1',
				taskScope: 'task-1',
				questions: createQuestions(2),
				multiplePendingAssessments: true
			},
			attachments: {}
		});
		const id = start({ submitPolicy: 'auto' });
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({ state: 'FAILED', blockedReason: 'SUBMIT_MULTIPLE_ASSESSMENTS' })
		);
		expect(mock.answer).not.toHaveBeenCalled();
		expect(mock.apply).not.toHaveBeenCalled();
		expect(mock.submit).not.toHaveBeenCalled();
	});

	it('暂停时取消待回填命令，恢复后重新处理尚未写入的题', async () => {
		const id = start();
		mock.apply.mockImplementationOnce(
			(_uid, _command, signal: AbortSignal) =>
				new Promise<string>((resolve) => signal.addEventListener('abort', () => resolve('cancelled'), { once: true }))
		);
		await vi.waitFor(() => expect(mock.apply).toHaveBeenCalledTimes(1));
		await expect(pauseRun(id)).resolves.toMatchObject({ state: 'PAUSED', summary: { applied: 0 } });
		resumeRun(id);
		await vi.waitFor(() => expect(getRun(id)).toMatchObject({ state: 'COMPLETED', summary: { applied: 1 } }));
		expect(mock.apply).toHaveBeenCalledTimes(2);
	});

	it('跨来源确认交由用户提交，原任务仍能查询回执', async () => {
		const id = start({ submitPolicy: 'auto' }, 'receipt-1');
		mock.submit.mockRejectedValueOnce(new AnsweringError('SUBMIT_CROSS_ORIGIN'));
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({ state: 'AWAITING_SUBMIT', blockedReason: 'SUBMIT_CROSS_ORIGIN' })
		);
		mock.verifySubmit.mockResolvedValue('confirmed');
		mock.advance.mockResolvedValue('end');
		await confirmSubmitted(id);
		await vi.waitFor(() => expect(getRun(id)).toMatchObject({ state: 'COMPLETED', submission: 'confirmed' }));
	});

	it('跳过不支持的题后，回填其他题并允许查询人工提交的回执', async () => {
		const [supported, unsupported] = createQuestions(2);
		const id = start({ submitPolicy: 'manual' }, 'receipt-1', [
			supported,
			{ ...unsupported, unsupportedReason: 'QUESTION_UNSUPPORTED' }
		]);
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({
				state: 'AWAITING_SUBMIT',
				blockedReason: 'SUBMIT_MANUAL_REQUIRED',
				summary: { applied: 1, skipped: 1 }
			})
		);
		mock.verifySubmit.mockResolvedValueOnce('pending').mockResolvedValueOnce('confirmed');
		await expect(confirmSubmitted(id)).resolves.toMatchObject({ state: 'AWAITING_SUBMIT', submission: 'pending' });
		await expect(confirmSubmitted(id)).resolves.toMatchObject({ state: 'COMPLETED', submission: 'confirmed' });
		expect(mock.submit).not.toHaveBeenCalled();
	});

	it('只统计已交表单中本次回填的题，下一页异常时保留摘要，新任务从零开始', async () => {
		const [applied, preserved, skipped] = createQuestions(3);
		const id = start({ submitPolicy: 'auto' }, 'receipt-1', [
			applied,
			{ ...preserved, existingAnswer: true },
			{ ...skipped, unsupportedReason: 'QUESTION_UNSUPPORTED' }
		]);
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_SUBMIT'));
		expect(getRun(id)).toMatchObject({
			summary: { applied: 1, preserved: 1, skipped: 1 },
			autoSummary: { submitted: 0 }
		});
		mock.verifySubmit.mockResolvedValue('confirmed');
		mock.advance.mockResolvedValue({ state: 'advanced', taskScope: 'task-2' });
		mock.detect.mockRejectedValue(new Error('worker stopped'));
		await confirmSubmitted(id);
		await vi.waitFor(() => expect(getRun(id).state).toBe('FAILED'));
		const summary = getRun(id).autoSummary!;
		expect(summary).toMatchObject({ submitted: 1, start: { pageNumber: 1 }, end: { pageNumber: 1 } });
		summary.end!.directory = '切换后的目录';
		expect(getBrowserRun('browser-1')?.autoSummary?.end?.directory).not.toBe('切换后的目录');
		const next = start({ submitPolicy: 'auto' }, 'receipt-2');
		expect(getRun(next).autoSummary).toEqual({ submitted: 0 });
	});

	it.each(['cancelled', 'confirmed', 'unknown'] as const)('停止时保留提交命令的实际结果：%s', async (outcome) => {
		const id = start({ submitPolicy: 'auto' }, 'receipt-1');
		mock.submit.mockImplementation(
			(_uid: string, _page: string, _receipt: string, signal: AbortSignal) =>
				new Promise((resolve, reject) => {
					signal.addEventListener(
						'abort',
						() => {
							if (outcome === 'unknown') reject(new AnsweringError('SUBMIT_UNKNOWN'));
							else resolve(outcome);
						},
						{ once: true }
					);
				})
		);
		await vi.waitFor(() => expect(mock.submit).toHaveBeenCalledTimes(1));
		const stopped = await stopRun(id);
		expect(stopped.state).toBe('CANCELLED');
		expect(stopped.autoSummary?.submitted).toBe(outcome === 'confirmed' ? 1 : 0);
		expect(stopped.submission).toBe(
			outcome === 'confirmed' ? 'confirmed' : outcome === 'unknown' ? 'pending' : undefined
		);
		expect(stopped.blockedReason).toBe(outcome === 'unknown' ? 'SUBMIT_UNKNOWN' : undefined);
		expect(mock.advance).not.toHaveBeenCalled();
	});

	it('默认人工提交遇到已确认的空页时留在当前页', async () => {
		const id = start({}, undefined, []);
		await vi.waitFor(() => expect(getRun(id).state).toBe('COMPLETED'));
		expect(getRun(id)).toMatchObject({ pageNumber: 1, submitPolicy: 'manual', taskUsage: { calls: 0 } });
		expect(mock.answer).not.toHaveBeenCalled();
		expect(mock.submit).not.toHaveBeenCalled();
		expect(mock.advance).not.toHaveBeenCalled();
	});

	it('confirmed 回执跳过模型调用、回填和提交', async () => {
		const id = start({ submitPolicy: 'auto' }, 'receipt-1', [question], 'quiz-1', 'confirmed');
		mock.advance.mockResolvedValue('end');
		await vi.waitFor(() => expect(getRun(id).state).toBe('COMPLETED'));
		expect(getRun(id).submission).toBe('confirmed');
		expect(getRun(id).autoSummary?.submitted).toBe(0);
		expect(mock.answer).not.toHaveBeenCalled();
		expect(mock.apply).not.toHaveBeenCalled();
		expect(mock.submit).not.toHaveBeenCalled();
	});

	it('pending 回执仍继续作答，只阻止自动提交', async () => {
		const id = start({ submitPolicy: 'auto' }, 'receipt-1', [question], 'quiz-1', 'pending');
		mock.submit.mockRejectedValueOnce(new AnsweringError('SUBMIT_UNKNOWN'));
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_SUBMIT'));
		expect(getRun(id).submission).toBe('pending');
		expect(mock.answer).toHaveBeenCalledTimes(1);
		expect(mock.apply).toHaveBeenCalledTimes(1);
		expect(mock.submit).toHaveBeenCalledTimes(1);
	});

	it('WorkBuddy 并发提交，空出的名额马上接收下一题，按原题号汇总结果', async () => {
		const limit = DEFAULT_WORKBUDDY_CONCURRENCY;
		const id = start({ primaryProvider: 'workbuddy' }, undefined, createQuestions(limit + 1));
		const calls = controlAnswers();
		await vi.waitFor(() => expect(calls.size).toBe(limit));
		expect(mock.provider).toHaveBeenCalledWith('workbuddy');
		expect(getRun(id).workBuddyConcurrency).toBe(limit);
		expect(getRun(id).questionResults?.[limit]?.state).toBe('QUEUED');

		calls.get('question-2')!.fail(new AnsweringError('PROVIDER_TIMEOUT', undefined, { tokens: 7, credits: 0.25 }));
		await vi.waitFor(() => expect(calls.has('question-4')).toBe(true));
		expect(getRun(id).questionResults?.[0].state).toBe('ANSWERING');
		calls.get('question-4')!.complete('b', 0.5);
		await vi.waitFor(() => expect(getRun(id).questionResults?.[3].state).toBe('APPLIED'));
		expect(getRun(id).questionResults?.[0].state).toBe('ANSWERING');

		calls.get('question-3')!.complete('a');
		calls.get('question-1')!.complete('b', 0);
		await vi.waitFor(() => expect(getRun(id).state).toBe('PARTIALLY_COMPLETED'));
		expect(getRun(id).summary).toMatchObject({
			total: 4,
			applied: 3,
			failed: 1,
			calls: 4,
			tokens: 37,
			settledCalls: 4,
			tokenReports: 4,
			credits: 0.75,
			creditReports: 3
		});
		expect(getRun(id).questionResults).toMatchObject([
			{ number: 1, state: 'APPLIED', answer: { optionId: 'b' } },
			{ number: 2, state: 'FAILED', reason: 'PROVIDER_TIMEOUT' },
			{ number: 3, state: 'APPLIED', answer: { optionId: 'a' } },
			{ number: 4, state: 'APPLIED', answer: { optionId: 'b' } }
		]);
	});

	it.each(['verify', 'independent'] as const)('统计 WorkBuddy 的重试和 %s 复核请求', async (reviewMode) => {
		const id = start({ primaryProvider: 'workbuddy', reviewMode, reviewRounds: 1, allowSameProviderReview: true });
		mock.answer
			.mockRejectedValueOnce(new AnsweringError('PROVIDER_BAD_OUTPUT', undefined, { tokens: 4, credits: 0.125 }))
			.mockResolvedValueOnce({ result: answer, tokens: 5, credits: 0.25 })
			.mockResolvedValueOnce({ result: answer, tokens: 6, credits: 0.5 });
		mock.verify.mockResolvedValue({ verdict: 'agree', reason: '一致', tokens: 6, credits: 0.5 });
		await vi.waitFor(() => expect(getRun(id).state).toBe('COMPLETED'));
		expect(getRun(id).summary).toMatchObject({
			calls: 3,
			settledCalls: 3,
			tokens: 15,
			tokenReports: 3,
			credits: 0.875,
			creditReports: 3
		});
	});

	it.each(['codex', 'workbuddy'] as const)('%s 独立提交各题，先完成的题先审核', async (primaryProvider) => {
		const questions = createQuestions(3);
		const id = start({ primaryProvider, manualReview: true }, undefined, questions);
		const calls = controlAnswers();
		await vi.waitFor(() => expect(calls.size).toBe(3));
		expect(getRun(id).questionResults?.map(({ state }) => state)).toEqual(['ANSWERING', 'ANSWERING', 'ANSWERING']);

		calls.get('question-3')!.complete('a');
		await vi.waitFor(() => expect(getRun(id).gate?.question.questionId).toBe('question-3'));
		calls.get('question-2')!.fail(new AnsweringError('PROVIDER_TIMEOUT'));
		calls.get('question-1')!.complete('b');
		await vi.waitFor(() =>
			expect(getRun(id).questionResults?.map(({ state }) => state)).toEqual([
				'READY',
				'FAILED',
				'AWAITING_MANUAL_REVIEW'
			])
		);
		expect(mock.apply).not.toHaveBeenCalled();
		resolveReview({ ...decision(id), action: 'edit', answer: { optionId: 'b' } }, false);
		await vi.waitFor(() => expect(getRun(id).gate?.question.questionId).toBe('question-1'));
		resolveReview({ ...decision(id), action: 'confirm' }, false);

		await vi.waitFor(() => expect(getRun(id).state).toBe('PARTIALLY_COMPLETED'));
		expect(getRun(id).summary).toMatchObject({ total: 3, applied: 2, failed: 1, calls: 3, tokens: 20 });
		expect(getRun(id).questionResults).toMatchObject([
			{ number: 1, questionId: 'question-1', state: 'APPLIED', answer: { optionId: 'b' } },
			{ number: 2, questionId: 'question-2', state: 'FAILED', reason: 'PROVIDER_TIMEOUT' },
			{
				number: 3,
				questionId: 'question-3',
				state: 'APPLIED',
				answer: { optionId: 'a' },
				appliedAnswer: { optionId: 'b' }
			}
		]);
		expect(mock.apply.mock.calls.map((args) => args[1].questionId)).toEqual(['question-3', 'question-1']);
	});

	it('并发任务共用调用预算，已有请求可完成，超出预算的题独立标记', async () => {
		const id = start({ primaryProvider: 'codex', maxCalls: 2 }, undefined, createQuestions(3));
		const calls = controlAnswers();
		await vi.waitFor(() => expect(getRun(id).summary.failed).toBe(1));
		expect(calls.size).toBe(2);
		calls.get('question-1')!.complete('a');
		calls.get('question-2')!.complete('b');
		await vi.waitFor(() => expect(getRun(id).state).toBe('PARTIALLY_COMPLETED'));
		expect(getRun(id).summary).toMatchObject({ applied: 2, failed: 1, calls: 2 });
		expect(getRun(id).questionResults?.[2]).toMatchObject({ state: 'FAILED', reason: 'BUDGET_EXCEEDED' });
	});

	it.each([
		['codex', 'CODEX_LIMIT_REACHED'],
		['workbuddy', 'PROVIDER_QUOTA']
	] as const)('%s 账号额度阻塞后停止派题，恢复时只处理剩余题目', async (primaryProvider, reason) => {
		const items = createQuestions(4);
		const id = start({ primaryProvider, codexConcurrency: 2, workBuddyConcurrency: 2 }, undefined, items);
		const calls = controlAnswers();
		await vi.waitFor(() => expect(calls.size).toBe(2));
		const providerFailure = { httpStatus: 429 };
		calls.get('question-1')!.fail(new AnsweringError(reason, providerFailure));
		await vi.waitFor(() => expect(getRun(id).questionResults?.[0]).toMatchObject({ state: 'PAUSED', reason }));
		calls.get('question-2')!.complete('b');
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({
				state: 'BLOCKED_MANUAL',
				blockedReason: reason,
				providerFailure,
				summary: { applied: 1, calls: 2 }
			})
		);
		expect(calls.size).toBe(2);
		expect(getRun(id).questionResults?.map(({ state }) => state)).toEqual(['PAUSED', 'APPLIED', 'PAUSED', 'PAUSED']);

		mock.detect.mockResolvedValue({
			page: {
				pageRevision: 'revision-2',
				taskId: 'quiz-1',
				taskScope: 'task-1',
				questions: items.map((item, index) => ({ ...item, existingAnswer: index === 1 }))
			},
			attachments: {}
		});
		mock.answer.mockImplementation(async (_model, item) => ({
			result: { ...answer, questionId: item.questionId },
			tokens: 10
		}));
		resumeRun(id);
		await vi.waitFor(() => expect(getRun(id)).toMatchObject({ state: 'COMPLETED', summary: { applied: 4, calls: 5 } }));
		expect(mock.answer.mock.calls.filter(([, item]) => item.questionId === 'question-2')).toHaveLength(1);
	});

	it.each([undefined, ...Array.from({ length: MAX_CODEX_CONCURRENCY }, (_, index) => index + 1)])(
		'并发设置 %s 限制在途题数，停止时取消在途和排队任务',
		async (codexConcurrency) => {
			const limit = codexConcurrency ?? MAX_CODEX_CONCURRENCY;
			const questions = createQuestions(limit + 2);
			const id = start({ primaryProvider: 'codex', codexConcurrency }, undefined, questions);
			const calls = controlAnswers();
			await vi.waitFor(() => expect(calls.size).toBe(limit));
			const running = getRun(id);
			expect(running.codexConcurrency).toBe(limit);
			expect(running.questionResults?.slice(limit).map(({ state }) => state)).toEqual(['QUEUED', 'QUEUED']);

			calls.get(questions[0].questionId)!.complete('a');
			await vi.waitFor(() => expect(calls.has(questions[limit].questionId)).toBe(true));
			await vi.waitFor(() => expect(getRun(id).summary.applied).toBe(1));
			const stopped = await stopRun(id);
			expect(stopped.state).toBe('CANCELLED');
			expect(stopped.questionResults?.map(({ state }) => state)).toEqual(
				questions.map((_, index) => (index === 0 ? 'APPLIED' : 'CANCELLED'))
			);
			expect(calls.has(questions[limit + 1].questionId)).toBe(false);
		}
	);

	it('暂停后重新探测，只重新提交尚未完成的题目', async () => {
		const [first, second] = createQuestions(2);
		const id = start({ primaryProvider: 'codex' }, undefined, [first, second]);
		const calls = controlAnswers();
		await vi.waitFor(() => expect(calls.size).toBe(2));
		calls.get(first.questionId)!.complete('a');
		await vi.waitFor(() => expect(getRun(id).summary.applied).toBe(1));
		expect((await pauseRun(id)).questionResults?.map(({ state }) => state)).toEqual(['APPLIED', 'PAUSED']);

		const current = { ...second, questionId: 'question-2-after-resume' };
		mock.detect.mockResolvedValue({
			page: {
				pageId: 'page-1',
				pageRevision: 'revision-2',
				taskId: 'quiz-1',
				taskScope: 'task-1',
				questions: [{ ...first, questionId: 'question-1-after-resume', existingAnswer: true }, current]
			},
			attachments: {}
		});
		resumeRun(id);
		await vi.waitFor(() => expect(calls.has(current.questionId)).toBe(true));
		calls.get(current.questionId)!.complete('b');
		await vi.waitFor(() => expect(getRun(id).state).toBe('COMPLETED'));
		expect(getRun(id).summary).toMatchObject({ total: 2, applied: 2, calls: 3 });
		expect(getRun(id).questionResults).toMatchObject([
			{ number: 1, questionId: first.questionId, state: 'APPLIED' },
			{ number: 2, questionId: current.questionId, state: 'APPLIED' }
		]);
		expect(mock.apply.mock.calls[1][1]).toMatchObject({ pageRevision: 'revision-2', questionId: current.questionId });
	});

	it.each(['openai', 'codex'] as const)('刷新后重新作答已清空的题，并更新回填计数：%s', async (primaryProvider) => {
		const [first, second, third] = createQuestions(3);
		const id = start({ primaryProvider }, 'receipt-1', [{ ...first, existingAnswer: true }, second, third]);
		const calls = controlAnswers();
		await vi.waitFor(() => expect(calls.has(second.questionId)).toBe(true));
		calls.get(second.questionId)!.complete('a');
		await vi.waitFor(() => expect(getRun(id).summary).toMatchObject({ applied: 1, preserved: 1 }));
		await pauseRun(id);

		const reloaded = [first, second, third].map((item) => ({ ...item, questionId: item.questionId + '-reload' }));
		mock.detect.mockResolvedValue({
			page: {
				pageId: 'page-1',
				pageRevision: 'revision-2',
				taskId: 'quiz-1',
				taskScope: 'task-1',
				receiptToken: 'receipt-2',
				questions: reloaded
			},
			attachments: {}
		});
		resumeRun(id);
		for (const item of reloaded) {
			await vi.waitFor(() => expect(calls.has(item.questionId)).toBe(true));
			calls.get(item.questionId)!.complete('a');
		}
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_SUBMIT'));
		expect(getRun(id).summary).toMatchObject({ total: 3, applied: 3, preserved: 0 });
	});

	it('暂停后切换到另一份测验时阻止发送题面、回填和自动提交', async () => {
		const [first, second, other] = createQuestions(3);
		const id = start({ submitPolicy: 'auto' }, 'receipt-1', [first, second]);
		const calls = controlAnswers();
		await vi.waitFor(() => expect(calls.has(first.questionId)).toBe(true));
		calls.get(first.questionId)!.complete('a');
		await vi.waitFor(() => expect(calls.has(second.questionId)).toBe(true));
		await pauseRun(id);

		mock.detect.mockResolvedValue({
			page: {
				pageRevision: 'revision-2',
				taskId: 'different-quiz',
				taskScope: 'task-1',
				receiptToken: 'different-receipt',
				questions: [other]
			},
			attachments: {}
		});
		resumeRun(id);
		await vi.waitFor(() => expect(getRun(id)).toMatchObject({ state: 'BLOCKED_MANUAL', blockedReason: 'PAGE_STALE' }));
		expect(calls.has(other.questionId)).toBe(false);
		expect(mock.apply).toHaveBeenCalledTimes(1);
		expect(mock.submit).not.toHaveBeenCalled();
		expect(getRun(id).summary).toMatchObject({ total: 2, applied: 1 });
	});

	it('首次识别只接受启动请求中的测验身份', async () => {
		const id = start({ submitPolicy: 'auto' }, 'receipt-different-quiz', [question], 'quiz-confirmed');
		await vi.waitFor(() => expect(getRun(id)).toMatchObject({ state: 'BLOCKED_MANUAL', blockedReason: 'PAGE_STALE' }));
		expect(mock.provider).not.toHaveBeenCalled();
		expect(mock.apply).not.toHaveBeenCalled();
		expect(mock.submit).not.toHaveBeenCalled();
	});

	it('下一任务点还在加载时停留，重新探测后处理同一任务点', async () => {
		const id = start({ submitPolicy: 'auto' }, undefined, []);
		mock.submit.mockRejectedValue(new AnsweringError('SUBMIT_UNKNOWN'));
		mock.advance.mockResolvedValue({ state: 'advanced', taskScope: 'task-2' });
		mock.detect.mockResolvedValue({
			page: { pageRevision: 'revision-2', questions: [], blockedReason: 'PAGE_NOT_READY' },
			attachments: {}
		});
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({ state: 'BLOCKED_MANUAL', blockedReason: 'PAGE_NOT_READY', pageNumber: 2 })
		);
		expect(mock.advance).toHaveBeenCalledTimes(1);
		expect(mock.answer).not.toHaveBeenCalled();

		mock.detect.mockResolvedValue({
			page: {
				pageRevision: 'revision-3',
				taskId: 'quiz-2',
				taskScope: 'task-2',
				questions: [question],
				receiptToken: 'receipt-2'
			},
			attachments: {}
		});
		resumeRun(id);
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({ state: 'AWAITING_SUBMIT', pageNumber: 2, summary: { applied: 1 } })
		);
		expect(mock.advance).toHaveBeenCalledTimes(1);
	});

	it('暂停跳转时取消 Worker 操作，恢复继续原跳转', async () => {
		const id = start({ submitPolicy: 'auto' }, undefined, []);
		mock.advance
			.mockImplementationOnce(
				(_uid: string, _pageId: string, _revision: string, signal: AbortSignal) =>
					new Promise((resolve) => signal.addEventListener('abort', () => resolve('cancelled'), { once: true }))
			)
			.mockResolvedValueOnce({ state: 'advanced', taskScope: 'task-2' });
		await vi.waitFor(() => expect(mock.advance).toHaveBeenCalledTimes(1));
		expect(await pauseRun(id)).toMatchObject({ state: 'PAUSED', pageNumber: 1 });
		mock.detect.mockResolvedValue({
			page: { pageRevision: 'revision-2', taskId: 'quiz-2', taskScope: 'task-2', questions: [question] },
			attachments: {}
		});
		resumeRun(id);
		await vi.waitFor(() => expect(getRun(id).state).toBe('PARTIALLY_COMPLETED'));
		expect(mock.advance.mock.calls.map(([, , revision]) => revision)).toEqual(['revision-1', 'revision-1']);
		expect(getRun(id)).toMatchObject({ pageNumber: 2, summary: { applied: 1 } });
	});

	it('删除分身先停止等待审核的运行，结束后其他分身可启动', async () => {
		const id = start({ manualReview: true });
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_MANUAL_REVIEW'));
		let finishRemoval!: () => void;
		mock.removeBrowser.mockImplementation(
			() =>
				new Promise<void>((resolve) => {
					expect(getRun(id).state).toBe('CANCELLED');
					finishRemoval = resolve;
				})
		);
		const removing = removeBrowser('browser-1');
		expect(removeBrowser('browser-1')).toBe(removing);
		await vi.waitFor(() => expect(mock.removeBrowser).toHaveBeenCalledExactlyOnceWith('browser-1'));
		await expect(openBrowser('browser-1')).rejects.toMatchObject({ code: 'WORKER_UNAVAILABLE' });
		finishRemoval();
		await removing;
		runId = startRun({
			schemaVersion: ANSWERING_VERSION,
			browserUid: 'browser-2',
			pageId: 'page-2',
			taskId: 'quiz-1',
			commandId: randomUUID(),
			confirmProviderData: true
		}).runId;
		expect(getRun(runId).browserUid).toBe('browser-2');
	});

	it('原生标签关闭只停止对应分身和标签页的运行', async () => {
		await openBrowser('browser-1');
		await openBrowser('browser-2');
		const closeTab = mock.openBrowser.mock.calls[0][1];
		const closeOtherBrowserTab = mock.openBrowser.mock.calls[1][1];
		const id = start({ manualReview: true });
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_MANUAL_REVIEW'));
		closeTab('unrelated-page');
		closeOtherBrowserTab('page-1');
		expect(getRun(id).state).toBe('AWAITING_MANUAL_REVIEW');
		closeTab('page-1');
		await vi.waitFor(() => expect(getRun(id).state).toBe('CANCELLED'));
		expect(getRun(id).gate).toBeUndefined();
		const next = startRun({
			schemaVersion: ANSWERING_VERSION,
			browserUid: 'browser-2',
			pageId: 'page-2',
			taskId: 'quiz-1',
			commandId: randomUUID(),
			confirmProviderData: true
		});
		runId = next.runId;
		expect(next.browserUid).toBe('browser-2');
	});

	it('按运行选中的供应商处理题目和复核', async () => {
		const id = start({ primaryProvider: 'codex', reviewRounds: 1, allowSameProviderReview: true, manualReview: true });
		mock.verify.mockResolvedValue({ verdict: 'agree', reason: '检查完成', tokens: 12 });
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_MANUAL_REVIEW'));
		expect(mock.provider).toHaveBeenCalledWith('codex');
		expect(getRun(id).providerId).toBe('codex');
		expect(getRun(id).gate?.reviews[0].providerId).toBe('codex');
		expect(mock.apply).not.toHaveBeenCalled();
	});

	it('暂停发生限流的运行并将脱敏信息交给面板', async () => {
		const id = start();
		const providerFailure = { httpStatus: 429, upstreamCode: 'rate_limit_exceeded', requestId: 'req_0123456789abcd' };
		mock.answer.mockRejectedValue(new AnsweringError('PROVIDER_RATE_LIMITED', providerFailure));
		await vi.waitFor(() =>
			expect(getRun(id)).toMatchObject({
				state: 'BLOCKED_MANUAL',
				blockedReason: 'PROVIDER_RATE_LIMITED',
				providerFailure
			})
		);
		expect(mock.answer).toHaveBeenCalledTimes(1);
		expect(mock.apply).not.toHaveBeenCalled();
	});

	it.each(['gpt-5-mini', ''])('使用配置的主答和复核模型（复核配置为 %j）', async (reviewerModelId) => {
		const modelId = 'gpt-5.4-mini';
		mock.verify.mockResolvedValue({ verdict: 'agree', reason: '一致', tokens: 12 });
		const id = start({
			modelId,
			reviewerModelId,
			reasoningEffort: 'low',
			reviewerReasoningEffort: 'high',
			reviewRounds: 1,
			allowSameProviderReview: true
		});
		await vi.waitFor(() => expect(getRun(id).state).toBe('COMPLETED'));
		expect(mock.answer.mock.calls[0][0]).toBe(modelId);
		expect(mock.answer.mock.calls[0][4]).toBe('low');
		expect(mock.verify.mock.calls[0][0]).toBe(reviewerModelId || modelId);
		expect(mock.verify.mock.calls[0][5]).toBe('high');
	});

	it('独立复核使用专属思考强度', async () => {
		const id = start({
			modelId: 'gpt-5.4-mini',
			reviewerModelId: 'gpt-6-luna',
			reasoningEffort: 'none',
			reviewerReasoningEffort: 'xhigh',
			reviewMode: 'independent',
			reviewRounds: 1,
			allowSameProviderReview: true
		});
		await vi.waitFor(() => expect(getRun(id).state).toBe('COMPLETED'));
		expect(mock.answer.mock.calls.map((args) => [args[0], args[4]])).toEqual([
			['gpt-5.4-mini', 'none'],
			['gpt-6-luna', 'xhigh']
		]);
		expect(mock.verify).not.toHaveBeenCalled();
	});

	it('分歧定稿后仍需要审核，使用人工修改后的答案回填', async () => {
		const id = start({ manualReview: true, reviewRounds: 1, allowSameProviderReview: true });
		mock.verify.mockResolvedValue({
			verdict: 'disagree',
			correctedAnswer: { optionId: 'b' },
			reason: '分歧',
			tokens: 12
		});
		await vi.waitFor(() => expect(getRun(id).blockedReason).toBe('REVIEW_INCONSISTENT'));
		expect(mock.apply).not.toHaveBeenCalled();
		const first = decision(id);
		resolveReview({ ...first, action: 'confirm' }, true);
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_MANUAL_REVIEW'));
		expect(mock.apply).not.toHaveBeenCalled();
		expect(() => resolveReview({ ...first, action: 'confirm' }, false)).toThrow('REVIEW_STALE');
		const second = decision(id);
		expect(() => resolveReview({ ...second, action: 'edit', answer: { optionId: 'absent' } }, false)).toThrow(
			'COMMAND_INVALID'
		);
		resolveReview({ ...second, action: 'edit', answer: { optionId: 'b' } }, false);
		await vi.waitFor(() => expect(getRun(id).state).toBe('COMPLETED'));
		expect(mock.apply).toHaveBeenCalledTimes(1);
		expect(mock.apply.mock.calls[0][1]).toMatchObject({ answer: { optionId: 'b' }, fingerprint: 'fingerprint' });
	});

	it('复核响应连续校验失败时保持阻塞', async () => {
		const id = start({ reviewRounds: 2, allowSameProviderReview: true });
		mock.verify.mockRejectedValue(new AnsweringError('PROVIDER_BAD_OUTPUT'));
		await vi.waitFor(() => expect(getRun(id).blockedReason).toBe('PROVIDER_BAD_OUTPUT'));
		expect(mock.verify).toHaveBeenCalledTimes(2);
		expect(mock.apply).not.toHaveBeenCalled();
	});

	it('查询回执本身不会将运行标为完成', async () => {
		const id = start({}, 'submit-1');
		mock.verifySubmit.mockResolvedValueOnce('pending').mockResolvedValueOnce('confirmed');
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_SUBMIT'));
		expect(await confirmSubmitted(id)).toMatchObject({ state: 'AWAITING_SUBMIT', blockedReason: 'SUBMIT_UNKNOWN' });
		expect(await confirmSubmitted(id)).toMatchObject({ state: 'COMPLETED', submission: 'confirmed' });
		expect(mock.verifySubmit).toHaveBeenLastCalledWith('browser-1', 'page-1', 'submit-1', expect.any(AbortSignal));
	});

	it('暂停并恢复人工提交后仍可查询并完成', async () => {
		const id = start({}, 'submit-1');
		mock.verifySubmit.mockResolvedValueOnce('pending').mockResolvedValueOnce('confirmed');
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_SUBMIT'));
		expect((await pauseRun(id)).state).toBe('PAUSED');
		expect(resumeRun(id).state).toBe('AWAITING_SUBMIT');
		expect(await confirmSubmitted(id)).toMatchObject({ state: 'AWAITING_SUBMIT', blockedReason: 'SUBMIT_UNKNOWN' });
		expect(await confirmSubmitted(id)).toMatchObject({ state: 'COMPLETED', submission: 'confirmed' });
	});

	it('查询回执时暂停，恢复时完成已确认的人工提交', async () => {
		const id = start({}, 'submit-1');
		let confirm!: () => void;
		mock.verifySubmit.mockImplementation(
			() =>
				new Promise<string>((resolve) => {
					confirm = () => resolve('confirmed');
				})
		);
		await vi.waitFor(() => expect(getRun(id).state).toBe('AWAITING_SUBMIT'));
		const verification = confirmSubmitted(id);
		const pausing = pauseRun(id);
		confirm();
		await verification;
		expect(await pausing).toMatchObject({ state: 'PAUSED', submission: 'confirmed' });
		expect(resumeRun(id)).toMatchObject({ state: 'COMPLETED', submission: 'confirmed' });
	});
});
