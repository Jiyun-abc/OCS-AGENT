import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import {
	ANSWERING_VERSION,
	DEFAULT_SERVER_PORT,
	DEFAULT_ANSWERING_CONFIG,
	MAX_CODEX_CONCURRENCY,
	parseAnswerEnvelope,
	sameAnswer,
	validAnswer,
	validRunConfig,
	validWorkerCommand
} from '@ocs-desktop/common';
import type { QuestionSnapshot } from '@ocs-desktop/common';
import { ChaoxingPage, installChaoxingQuestionLayout } from '../src/worker/answering/chaoxing';
import { showAnsweringHome } from '../src/worker/answering/home';
import { SubmissionHistory } from '../src/worker/answering/submission-history';
import { OpenAIProvider } from '../src/answering/openai';

const question: QuestionSnapshot = {
	questionId: 'question-1',
	kind: 'single',
	stem: '选择 2 + 2 的结果',
	options: [2, 4].map((value) => ({ id: String(value), text: String(value), attachmentIds: [] })),
	blanks: 0,
	attachments: [],
	fingerprint: 'hash',
	existingAnswer: false
};

const envelope = {
	schemaVersion: ANSWERING_VERSION,
	questionId: question.questionId,
	kind: 'single',
	status: 'answered',
	answer: { optionId: '4' },
	rationale: '2 + 2 = 4',
	abstainReason: null
};

describe('答题契约', () => {
	it('检查版本和复核轮次', () => {
		expect(validRunConfig(DEFAULT_ANSWERING_CONFIG)).toBe(true);
		expect(validRunConfig({ ...DEFAULT_ANSWERING_CONFIG, reviewRounds: 6 })).toBe(false);
		expect(validRunConfig({ ...DEFAULT_ANSWERING_CONFIG, independentListeningReview: 'false' })).toBe(false);
		expect(validRunConfig({ ...DEFAULT_ANSWERING_CONFIG, independentListeningSubmit: 1 })).toBe(false);
		expect(validWorkerCommand({ v: '0.9', id: '1', type: 'browser.tabs' })).toBe(false);
		expect(validWorkerCommand({ v: ANSWERING_VERSION, id: '1', type: 'launch' })).toBe(false);
	});

	it('兼容未配置思考强度的旧设置并校验模型的可用档位', () => {
		const previous = { ...DEFAULT_ANSWERING_CONFIG, modelId: 'gpt-4.1-mini', reviewerModelId: 'gpt-6-luna' };
		expect(validRunConfig(previous)).toBe(true);
		expect(validRunConfig({ ...previous, reasoningEffort: 'low' })).toBe(false);
		expect(validRunConfig({ ...previous, reviewerReasoningEffort: 'max' })).toBe(true);
		expect(validRunConfig({ ...previous, reviewerModelId: '', reviewerReasoningEffort: 'max' })).toBe(false);
		expect(validRunConfig({ ...previous, modelId: 'gpt-6.2-sol', reasoningEffort: 'none' })).toBe(false);
		expect(validRunConfig({ ...previous, modelId: 'gpt-5.4-mini-2026-03-17', reasoningEffort: 'xhigh' })).toBe(true);
		const workBuddy = {
			...previous,
			primaryProvider: 'workbuddy',
			modelId: 'deepseek-v4.1-flash',
			reviewerModelId: ''
		};
		expect(validRunConfig({ ...workBuddy, reasoningEffort: 'max', reviewerReasoningEffort: 'low' })).toBe(true);
		expect(validRunConfig({ ...workBuddy, reasoningEffort: 'none' })).toBe(false);
	});

	it('接受旧设置和范围内的并发整数，拒绝超过上限及非法类型', () => {
		const config = { ...DEFAULT_ANSWERING_CONFIG, primaryProvider: 'codex' };
		expect(validRunConfig(config)).toBe(true);
		expect(validRunConfig({ ...config, codexConcurrency: 1 })).toBe(true);
		expect(validRunConfig({ ...config, codexConcurrency: MAX_CODEX_CONCURRENCY })).toBe(true);
		for (const codexConcurrency of [0, -1, 1.5, MAX_CODEX_CONCURRENCY + 1, '2', null]) {
			expect(validRunConfig({ ...config, codexConcurrency })).toBe(false);
		}
	});

	it('拒绝失配题目、非法选项和不一致的 abstain', () => {
		expect(parseAnswerEnvelope(question, envelope)?.status).toBe('answered');
		expect(parseAnswerEnvelope(question, { ...envelope, questionId: 'other' })).toBeUndefined();
		expect(parseAnswerEnvelope(question, { ...envelope, answer: { optionId: '9' } })).toBeUndefined();
		expect(parseAnswerEnvelope(question, { ...envelope, status: 'abstain', abstainReason: '不足' })).toBeUndefined();
	});

	it('多选按集合比较，填空保留顺序与大小写', () => {
		expect(sameAnswer({ optionIds: ['a', 'b'] }, { optionIds: ['b', 'a'] })).toBe(true);
		expect(sameAnswer({ blanks: ['A', 'b'] }, { blanks: ['a', 'b'] })).toBe(false);
		expect(sameAnswer({ blanks: ['a', 'b'] }, { blanks: ['b', 'a'] })).toBe(false);
		expect(validAnswer({ ...question, kind: 'completion', blanks: 2 }, { blanks: ['a'] })).toBe(false);
	});
});

describe('OpenAI Responses 接口', () => {
	it('听力判断初答与复核传入相同转写，区分矛盾和证据不足，只接受布尔答案', async () => {
		const transcript = '[1-3s] First the history. [4-6s] Now the steps.';
		const item: QuestionSnapshot = {
			...question,
			kind: 'judgement',
			stem: 'History comes AFTER the steps.',
			options: [false, true].map((truth) => ({
				id: String(truth),
				text: truth ? '对' : '错',
				truth,
				attachmentIds: []
			})),
			listening: { audioId: 'local', transcript }
		};
		const base = { schemaVersion: ANSWERING_VERSION, questionId: item.questionId, kind: item.kind };
		const responses = [
			{
				...base,
				status: 'answered',
				answer: { value: false },
				rationale: '[1-3s] First the history.',
				abstainReason: null
			},
			{ ...base, verdict: 'agree', reason: '[4-6s] Now the steps.', correctedAnswer: null },
			{ ...base, status: 'abstain', answer: null, rationale: '未说明年份', abstainReason: '缺少年份' }
		];
		const transport = vi.fn<typeof fetch>().mockImplementation(
			async () =>
				new Response(
					JSON.stringify({
						status: 'completed',
						output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(responses.shift()) }] }]
					})
				)
		);
		const provider = new OpenAIProvider('fixture-key', transport);
		const signal = new AbortController().signal;
		const { result } = await provider.answer('model', item, [], signal);
		if (result.status !== 'answered') throw new Error('预期模拟服务返回答案');
		expect(result.answer).toEqual({ value: false });
		await expect(provider.verify('model', item, [], signal, result)).resolves.toMatchObject({ verdict: 'agree' });
		await expect(provider.answer('model', { ...item, stem: '故事发生在去年。' }, [], signal)).resolves.toMatchObject({
			result: { status: 'abstain', answer: null }
		});
		for (const [index, [, init]] of transport.mock.calls.entries()) {
			const payload = JSON.parse(String(init?.body));
			expect(JSON.parse(payload.input[0].content[0].text).question).toMatchObject({
				listeningTranscript: transcript,
				options: item.options
			});
			expect(payload.instructions).toContain('明确矛盾');
			expect(payload.instructions).toContain('未提及');
			expect(payload.instructions).not.toContain('逐空');
			const field = index === 1 ? 'correctedAnswer' : 'answer';
			expect(payload.text.format.schema.properties[field].anyOf[0].properties.value.type).toBe('boolean');
		}
		for (const invalid of [{ value: 'false' }, { value: 0 }, { optionId: 'A' }, false, { value: true, optionId: 'B' }])
			expect(validAnswer(item, invalid)).toBe(false);
	});

	it('向模型传递连线题的两组数据，并按第一组的顺序验证答案', async () => {
		const makeItem = (id: string) => ({ id, text: '项目 ' + id, attachmentIds: [] });
		const matching: QuestionSnapshot = {
			...question,
			kind: 'matching',
			matchItems: ['1', '2'].map(makeItem),
			options: ['A', 'B'].map(makeItem)
		};
		const answer = { matches: ['B', 'A'] };
		const result = { ...envelope, kind: 'matching', answer };
		const transport = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					status: 'completed',
					output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(result) }] }]
				})
			)
		);
		const provider = new OpenAIProvider('test-key', transport);
		await expect(provider.answer('test-model', matching, [], new AbortController().signal)).resolves.toMatchObject({
			result
		});
		const payload = JSON.parse(String(transport.mock.calls[0][1]?.body));
		expect(JSON.parse(payload.input[0].content[0].text).question.matchItems).toEqual(matching.matchItems);
		expect(payload.text.format.schema.properties.answer.anyOf[0].properties.matches.items.enum).toEqual(['A', 'B']);
		expect(validAnswer(matching, { matches: ['A'] })).toBe(false);
		expect(validAnswer(matching, { matches: ['A', 'C'] })).toBe(false);
		expect(sameAnswer(answer, { matches: ['A', 'B'] })).toBe(false);
		expect(validAnswer(matching, { matches: ['A', 'A'] })).toBe(true);
	});

	it('排序题要求模型返回有序且不重复的选项字母', async () => {
		const sorting: QuestionSnapshot = {
			...question,
			kind: 'sorting',
			options: ['A', 'B'].map((id) => ({ id, text: 'Item ' + id, attachmentIds: [] }))
		};
		const result = { ...envelope, kind: 'sorting', answer: { matches: ['B', 'A'] } };
		const transport = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					status: 'completed',
					output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(result) }] }]
				})
			)
		);
		const provider = new OpenAIProvider('test-key', transport);
		await expect(provider.answer('test-model', sorting, [], new AbortController().signal)).resolves.toMatchObject({
			result
		});
		const payload = JSON.parse(String(transport.mock.calls[0][1]?.body));
		expect(payload.instructions).toContain('从左到右');
		expect(payload.text.format.schema.properties.answer.anyOf[0].properties.matches.items.enum).toEqual(['A', 'B']);
		expect(validAnswer(sorting, { matches: ['A', 'A'] })).toBe(false);
	});

	it.each([
		[400, 'unsupported_value', 'PROVIDER_REQUEST_INVALID'],
		[401, 'invalid_api_key', 'PROVIDER_UNAUTHORIZED'],
		[403, 'permission_denied', 'PROVIDER_ACCESS_DENIED'],
		[404, 'model_not_found', 'PROVIDER_MODEL_UNAVAILABLE'],
		[429, 'credit_balance_exhausted', 'PROVIDER_QUOTA'],
		[429, 'rate_limit_exceeded', 'PROVIDER_RATE_LIMITED'],
		[503, 'server_is_overloaded', 'PROVIDER_UNAVAILABLE'],
		[504, undefined, 'PROVIDER_TIMEOUT']
	])('保留 HTTP %s 和安全的错误代码 %s', async (status, upstreamCode, reason) => {
		const requestId = 'req_0123456789abcd';
		const transport = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(JSON.stringify({ error: { code: upstreamCode, message: 'private upstream content' } }), {
				status,
				headers: { 'x-request-id': requestId }
			})
		);
		const provider = new OpenAIProvider('test-key', transport);
		await expect(provider.answer('test-model', question, [], new AbortController().signal)).rejects.toMatchObject({
			message: reason,
			code: reason,
			providerFailure: { httpStatus: status, upstreamCode, requestId }
		});
		expect(transport).toHaveBeenCalledTimes(1);
	});

	it('区分代理连接错误与到达服务后收到的 HTTP 响应', async () => {
		const transport = vi.fn<typeof fetch>().mockRejectedValue(new Error('net::ERR_PROXY_CONNECTION_FAILED'));
		const provider = new OpenAIProvider('test-key', transport);
		await expect(provider.listModels(new AbortController().signal)).rejects.toMatchObject({
			code: 'PROVIDER_NETWORK',
			providerFailure: { networkCode: 'ERR_PROXY_CONNECTION_FAILED' }
		});
	});

	it('仅在选了兼容档位时写入 reasoning.effort', async () => {
		const transport = vi.fn<typeof fetch>().mockImplementation(
			async () =>
				new Response(
					JSON.stringify({
						status: 'completed',
						output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(envelope) }] }]
					})
				)
		);
		const provider = new OpenAIProvider('local-test-token', transport);
		const signal = new AbortController().signal;
		await provider.answer('gpt-4.1-mini', question, [], signal);
		await provider.answer('gpt-6-luna', question, [], signal, 'high');
		await provider.answer('gpt-6-luna', question, [], signal, 'none');
		const payloads = transport.mock.calls.map(([, options]) => JSON.parse(String(options?.body)));
		expect(payloads[0]).not.toHaveProperty('reasoning');
		expect(payloads[1].reasoning).toEqual({ effort: 'high' });
		expect(payloads[1].max_output_tokens).toBeGreaterThan(payloads[0].max_output_tokens);
		expect(payloads[2].reasoning).toEqual({ effort: 'none' });
		await expect(provider.answer('gpt-4.1-mini', question, [], signal, 'high')).rejects.toMatchObject({
			code: 'INVALID_CONFIG'
		});
		expect(transport).toHaveBeenCalledTimes(3);
	});

	it('主观题使用独立的文本答案结构，保留分段并拒绝超长结果', async () => {
		const subjective: QuestionSnapshot = { ...question, kind: 'subjective', options: [] };
		const answer = { text: '第一段说明。\n\n第二段举例。' };
		const result = { ...envelope, kind: 'subjective', answer };
		const transport = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					status: 'completed',
					output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(result) }] }]
				})
			)
		);
		const provider = new OpenAIProvider('test-key', transport);
		await expect(provider.answer('test-model', subjective, [], new AbortController().signal)).resolves.toMatchObject({
			result
		});
		const payload = JSON.parse(String(transport.mock.calls[0][1]?.body));
		expect(payload.text.format.schema.properties.answer.anyOf[0].properties).toEqual({ text: { type: 'string' } });
		expect(validAnswer(subjective, { blanks: ['第一段说明。'] })).toBe(false);
		expect(validAnswer(subjective, { text: '甲'.repeat(6001) })).toBe(false);
		expect(sameAnswer(answer, { text: answer.text.replace(/\n/g, '\r\n') })).toBe(true);
	});

	it('仅向传输层发送最小题面，独立作答不携带初答', async () => {
		const response = () =>
			new Response(
				JSON.stringify({
					status: 'completed',
					output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(envelope) }] }],
					usage: { total_tokens: 12 }
				})
			);
		const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(response()).mockResolvedValueOnce(response());
		const provider = new OpenAIProvider('test-key', transport);
		const signal = new AbortController().signal;
		const first = await provider.answer('test-model', question, [], signal);
		const next = await provider.answer('test-reviewer', question, [], signal);
		expect(first.result).toEqual(envelope);
		expect(next.tokens).toBe(12);
		for (const [url, init] of transport.mock.calls) {
			expect(url).toBe('https://api.openai.com/v1/responses');
			const request = JSON.parse(String(init?.body));
			expect(request.store).toBe(false);
			expect(request.tools).toBeUndefined();
			expect(request.previous_response_id).toBeUndefined();
			expect(request.text.format.strict).toBe(true);
			const data = JSON.parse(request.input[0].content[0].text);
			expect(data.initial).toBeUndefined();
			expect(data.question.fingerprint).toBeUndefined();
			expect(data.question.existingAnswer).toBeUndefined();
		}
	});

	it('核验时传入初答，拒绝和候选矛盾的结论', async () => {
		const transport = vi.fn<typeof fetch>().mockResolvedValue(
			new Response(
				JSON.stringify({
					status: 'completed',
					output: [
						{
							type: 'message',
							content: [
								{
									type: 'output_text',
									text: JSON.stringify({
										schemaVersion: ANSWERING_VERSION,
										questionId: question.questionId,
										kind: question.kind,
										verdict: 'agree',
										reason: '错误结论',
										correctedAnswer: { optionId: '2' }
									})
								}
							]
						}
					]
				})
			)
		);
		const initial = parseAnswerEnvelope(question, envelope);
		if (initial?.status !== 'answered') throw new Error('fixture');
		await expect(
			new OpenAIProvider('test-key', transport).verify(
				'test-model',
				question,
				[],
				new AbortController().signal,
				initial
			)
		).rejects.toMatchObject({ code: 'PROVIDER_BAD_OUTPUT' });
		const request = JSON.parse(String(transport.mock.calls[0][1]?.body));
		expect(JSON.parse(request.input[0].content[0].text).initial.answer).toEqual({ optionId: '4' });
	});
});

const testBrowserPath = process.env.OCS_TEST_CHROMIUM;
const fixtureUrl = 'https://fixture.chaoxing.com/quiz';
const secretFontFace =
	'@font-face{font-family:font-cxsecret;src:local("Arial"),local("Liberation Sans"),local("DejaVu Sans")}';
const fixture = `
	<div class="TiMu" id="q-single">
		<input type="hidden" id="answertype1" value="0">
		<div class="Zy_TItle"><div class="clearfix">2 + 2 = ?</div></div>
		<ul>
			<li><label><input type="radio" name="one" value="a"><span class="after">A. 3</span></label></li>
			<li><label><input type="radio" name="one" value="b"><span class="after">B. 4</span></label></li>
		</ul>
	</div>
	<div class="TiMu" id="q-multiple">
		<input type="hidden" id="answertype2" value="1">
		<div class="Zy_TItle"><div class="clearfix">选择偶数</div></div>
		<ul>
			<li><label><input type="checkbox" value="2"><span class="after">2</span></label></li>
			<li><label><input type="checkbox" value="3"><span class="after">3</span></label></li>
			<li><label><input type="checkbox" value="4"><span class="after">4</span></label></li>
		</ul>
	</div>
	<div class="TiMu" id="q-true">
		<input type="hidden" id="answertype3" value="3">
		<div class="Zy_TItle"><div class="clearfix">地球是行星</div></div>
		<ul>
			<li><label><input type="radio" name="three" value="a"><span class="after">正确</span></label></li>
			<li><label><input type="radio" name="three" value="b"><span class="after">错误</span></label></li>
		</ul>
	</div>
	<div class="TiMu" id="q-fill">
		<input type="hidden" id="answertype4" value="2">
		<div class="Zy_TItle"><div class="clearfix">按顺序填写</div></div>
		<textarea></textarea><textarea></textarea>
	</div>
`;

describe.skipIf(!testBrowserPath)('超星离线页面适配', () => {
	let browser: Browser;
	beforeAll(async () => {
		browser = await chromium.launch({ executablePath: testBrowserPath, headless: true });
	}, 15000);
	afterAll(async () => {
		await browser?.close();
	});

	const customPort = DEFAULT_SERVER_PORT + 1;
	const homeDocument = `http://127.0.0.1:${customPort}/index.html`;
	const homeUrl = `${homeDocument}#/bookmarks?uid=browser-1&answering=1`;
	const chaoxingHome = 'https://i.chaoxing.com/';
	const homeFixture = `<div class="bookmarks-container">
		<a class="bookmark-item" href="${chaoxingHome}">超星学习通</a>
	</div>`;

	it('已有会话的空白页可以打开导航，已打开的课程页得以保留', async () => {
		const context = await browser.newContext();
		try {
			await context.route(homeDocument, (route) =>
				route.fulfill({ contentType: 'text/html; charset=utf-8', body: homeFixture })
			);
			await context.route(fixtureUrl, (route) => route.fulfill({ contentType: 'text/html', body: fixture }));
			const exercise = await context.newPage();
			await exercise.goto(fixtureUrl);
			const blank = await context.newPage();
			await showAnsweringHome(context, 'browser-1', customPort);
			expect(blank.url()).toBe(homeUrl);
			await showAnsweringHome(context, 'browser-1', customPort);
			expect(context.pages()).toEqual([exercise, blank]);
			await blank.close();
			await showAnsweringHome(context, 'browser-1', customPort);
			expect(context.pages().map((page) => page.url())).toEqual([fixtureUrl, homeUrl]);
		} finally {
			await context.close();
		}
	});

	it.each(['连接失败', '资源未渲染'])(
		'完整导航%s时，仍可点击超星入口',
		async (failure) => {
			const context = await browser.newContext();
			let available = false;
			try {
				await context.route(homeDocument, (route) => {
					if (!available && failure === '连接失败') return route.abort('connectionrefused');
					return route.fulfill({ contentType: 'text/html; charset=utf-8', body: available ? homeFixture : '' });
				});
				await context.route(chaoxingHome, (route) =>
					route.fulfill({ contentType: 'text/html', body: '<title>Chaoxing fixture</title>' })
				);
				const failedPage = await context.newPage();
				await showAnsweringHome(context, 'browser-1', customPort);
				expect(failedPage.isClosed()).toBe(true);
				expect(context.pages()).toHaveLength(1);
				const [home] = context.pages();
				expect(home.url()).toMatch(/^data:text\/html/);
				expect(await home.title()).toBe('OCS - 快捷导航页');
				const popupEvent = home.waitForEvent('popup');
				await home.getByRole('link', { name: '超星学习通' }).click();
				const popup = await popupEvent;
				await popup.waitForURL(chaoxingHome);
				available = true;
				await showAnsweringHome(context, 'browser-1', customPort);
				expect(home.url()).toBe(homeUrl);
				expect(popup.url()).toBe(chaoxingHome);
			} finally {
				await context.close();
			}
		},
		10000
	);

	async function load(page: Page, markup: string) {
		await page.route('https://fixture.chaoxing.com/**', (route) =>
			route.fulfill({
				contentType: 'text/html; charset=utf-8',
				body: route.request().url().endsWith('/quiz') ? markup : fixture
			})
		);
		await page.goto(fixtureUrl);
		return new ChaoxingPage(page, 'page-1', testBrowserPath);
	}

	it('普通单选和填空带有字体标记时仍读取文字，不受其它字体加载失败影响', async () => {
		const page = await browser.newPage();
		try {
			const ordinary = fixture
				.replaceAll('class="clearfix"', 'class="clearfix font-cxsecret"')
				.replaceAll('class="after"', 'class="after font-cxsecret"');
			const adapter = await load(
				page,
				'<style>@font-face{font-family:QuoteFallback;src:url(data:font/woff2;base64,AAAA)}' +
					'.font-cxsecret{font-family:QuoteFallback,Arial}</style>' +
					ordinary
			);
			expect(
				await page.evaluate(async () => {
					await document.fonts.ready;
					return Array.from(document.fonts).some((face) => face.family === 'QuoteFallback' && face.status === 'error');
				})
			).toBe(true);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.questions).toHaveLength(4);
			expect(snapshot.questions.every((item) => item.stem && !item.unsupportedReason && !item.attachments.length)).toBe(
				true
			);
			expect(snapshot.questions[0].options.map(({ text }) => text)).toEqual(['3', '4']);
			expect(snapshot.questions[3]).toMatchObject({ kind: 'completion', stem: '按顺序填写', blanks: 2 });
		} finally {
			await page.close();
		}
	}, 15000);

	const listeningSection = `<div class="TiMu" data="15">
		<div class="Zy_TItle"><span class="newZy_TItle">【听力单选题】</span><audio preload="none" src="/talk.mp3"></audio></div>
		<div class="readComprehensionQues"><div class="readCompreHensionItem">
			<input type="hidden" name="readCompreHension-childType" value="0"><div class="clear">Which step?</div>
			<ul><li><label><input type="radio" name="step">Carving</label></li>
			<li><label><input type="radio" name="step">Binding</label></li></ul>
		</div></div></div>`;
	const judgement = (id: string, stem: string, yes = '对', no = '错') => `
		<div class="TiMu" data="3" id="${id}">
			<input type="hidden" id="answertype${id}" value="3">
			<div class="Zy_TItle"><div class="clearfix"><span class="newZy_TItle">【判断题】</span>${stem}</div></div>
			<ul><li><label><input type="radio" name="${id}"><span class="after">${yes}</span></label></li>
			<li><label><input type="radio" name="${id}"><span class="after">${no}</span></label></li></ul>
		</div>`;

	it('独立判断题跨连线题共享表单首段听力，保留题图、选项真值和音源复检', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await load(
				page,
				`
				<style>${secretFontFace}.glyphs{font-family:font-cxsecret,Arial}</style>
				<form>${listeningSection}
				<div class="TiMu" data="11"><input type="hidden" id="answertype2" value="11"><h3>连线题</h3></div>
				${judgement('q1', '<span class="glyphs">The passage gives the history AFTER the steps.</span>')}
				${judgement('q2', 'The example illustrates its long history.', 'A. False', 'B. True')}
				${judgement('q3', '说话人并未提到装订。', '×', '√')}
				${judgement('q4', 'Binding is the most important step.', '正确', '错误')}
				</form><form>${judgement('other', '独立判断')}</form>`
			);
			const { page: snapshot, attachments } = await adapter.extract();
			const [single, match, ...others] = snapshot.questions;
			const [first, second, third, last, other] = others;
			expect(single.listening?.audioId).toBeTruthy();
			expect(match.kind).toBe('matching');
			expect(match.listening).toBeUndefined();
			expect(other.listening).toBeUndefined();
			for (const q of [first, second, third, last]) {
				expect(q.kind).toBe('judgement');
				expect(q.unsupportedReason).toBeUndefined();
				expect(q.listening).toEqual(single.listening);
			}
			expect(first.stem).toBe('');
			expect(attachments[first.questionId][0].scope).toBe('stem');
			expect(third.stem).toContain('并未');
			for (const [q, value] of [
				[first, false],
				[second, true],
				[third, false]
			] as const) {
				await expect(adapter.apply(snapshot.pageRevision, q.questionId, q.fingerprint, { value }, true)).resolves.toBe(
					'applied'
				);
			}
			expect(await page.locator('input:checked + .after').allTextContents()).toEqual(['错', 'B. True', '×']);
			await page.locator('audio').evaluate((el) => el.setAttribute('src', '/another.mp3'));
			await expect(
				adapter.apply(snapshot.pageRevision, last.questionId, last.fingerprint, { value: false }, true)
			).rejects.toMatchObject({ code: 'PAGE_STALE' });
		} finally {
			await page.close();
		}
	}, 15000);

	it('不猜测多音源，不跨阅读材料共享，不覆盖本题音频，拒绝歧义选项', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await load(
				page,
				`
				<form>${listeningSection}<audio preload="none" src="/other.mp3"></audio>${judgement('ambiguous', '听力判断')}</form>
				<form>${listeningSection}<div class="TiMu" data="14"><h3>阅读理解</h3></div>${judgement('text', '阅读判断')}</form>
				<form>${listeningSection}${judgement('local', '判断<audio preload="none" src="/local.mp3"></audio>')}</form>
				${judgement('bad', '判断', '对', 'True')}`
			);
			const {
				page: { questions: q }
			} = await adapter.extract();
			expect(q[1].unsupportedReason).toBe('QUESTION_AUDIO_UNAVAILABLE');
			expect(q[4].listening).toBeUndefined();
			expect(q[6].listening?.audioId).toBeTruthy();
			expect(q[6].listening).not.toEqual(q[5].listening);
			expect(q[7].unsupportedReason).toBe('QUESTION_TYPE_UNSUPPORTED');
		} finally {
			await page.close();
		}
	}, 15000);

	it('按题组读取内嵌的听力音频，支持多空回填并拒绝播放器变更后的结果', async () => {
		const page = await browser.newPage();
		const player = '/ananas/modules/audio/index.html?id=unit-1';
		const media = '/unit1.mp3';
		const payload = Buffer.from('audio-bytes');
		const item = (id: string) => `
			<div class="listeningItem" id="${id}">
				<div class="clear">(1) [填空题] Write the number ___ and the day ___.</div>
				<input name="listening-childType" type="hidden" value="4">
				<textarea name="${id}-first"></textarea>
				<textarea name="${id}-second"></textarea>
			</div>`;
		const host = 'https://fixture.chaoxing.com';
		const markup = `<!doctype html><div class="TiMu listeningQues">
			<iframe src="${player}"></iframe>${item('first')}${item('second')}
		</div>`;
		let audioReads = 0;
		await page.route(host + '/**', (route) => {
			const address = new URL(route.request().url());
			if (address.pathname === media) {
				audioReads++;
				return route.fulfill({ contentType: 'audio/mpeg', body: payload });
			}
			const body = address.pathname === '/quiz' ? markup : `<audio preload="none" src="${media}"></audio>`;
			return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
		});
		try {
			await page.goto(host + '/quiz');
			const adapter = new ChaoxingPage(page, 'listening', testBrowserPath);
			const { page: snapshot } = await adapter.extract();
			const [first, second] = snapshot.questions;
			expect(snapshot.questions).toHaveLength(2);
			expect(first).toMatchObject({ kind: 'completion', blanks: 2, listening: { audioId: expect.any(String) } });
			expect(second.listening).toEqual(first.listening);
			expect(JSON.stringify(snapshot)).not.toContain('unit1.mp3');
			expect(audioReads).toBe(0);
			const bytes = await adapter.readAudio(snapshot.pageRevision, first.questionId);
			expect(Buffer.from(bytes.data)).toEqual(payload);
			expect(audioReads).toBe(1);
			await expect(
				adapter.apply(snapshot.pageRevision, first.questionId, first.fingerprint, { blanks: ['17', 'Tuesday'] }, true)
			).resolves.toBe('applied');
			expect(
				await page.locator('#first textarea').evaluateAll((all) => all.map((el) => (el as HTMLTextAreaElement).value))
			).toEqual(['17', 'Tuesday']);
			await page
				.frameLocator('iframe')
				.locator('audio')
				.evaluate((audio) => audio.setAttribute('src', '/changed.mp3'));
			await expect(
				adapter.apply(snapshot.pageRevision, second.questionId, second.fingerprint, { blanks: ['17', 'Tuesday'] }, true)
			).rejects.toMatchObject({ code: 'PAGE_STALE' });
		} finally {
			await page.close();
		}
	}, 15000);

	it('在听力复合题中回填 5、1、1 个 UEditor 空位并共享嵌入式播放器的 CDN 音频', async () => {
		const page = await browser.newPage();
		const host = 'https://fixture.chaoxing.com';
		const player = '/ananas/common-modules/audioplay/audioplay.html?objectid=fixture';
		const media = 'https://s2.cldisk.com/sv-example/audio/demo/audio.mp3';
		const payload = Buffer.from('audio-bytes');
		const parentId = '12345';
		const item = (itemId: string, count: number) => {
			const data = parentId + itemId;
			const rows = Array.from({ length: count }, (_, index) => {
				const id = data + (index + 1);
				return `
					<div class="blankItemDiv">
						<div class="InpDIV" id="inpDiv${id}"></div>
						<div class="textDIV" style="display:none">
							<textarea name="answerEditor${itemId}${index + 1}" id="answerEditor${id}"></textarea>
							<iframe></iframe>
						</div>
					</div>`;
			}).join('');
			return `
				<div class="readCompreHensionItem">
					<input type="hidden" name="readCompreHension-childType" value="2">
					<input type="hidden" name="readCompreHension-childId" value="${itemId}">
					<div class="clear">[填空题] Prompt ${itemId}</div>
					<input type="hidden" id="blankNum${data}" value="${count}">
					<ul class="readingItem${parentId}" qtype="2" data="${data}" itemId="${itemId}">${rows}</ul>
				</div>`;
		};
		const markup = `<!doctype html><form id="form1">
			<div class="TiMu newTiMu">
				<div class="Zy_TItle clearfix">1【听力题】<iframe class="ans-insertaudio-module" src="${player}"></iframe></div>
				<div class="clearfix">
					<div class="readComprehensionQues" data="${parentId}">${item('sub-a', 5)}${item('sub-b', 1)}${item('sub-c', 1)}</div>
					<input type="hidden" id="answer${parentId}" name="answer${parentId}">
				</div>
			</div>
		</form>`;
		await page.route(host + '/**', (route) =>
			route.fulfill({
				contentType: 'text/html; charset=utf-8',
				body: route.request().url().endsWith('/quiz') ? markup : `<audio preload="none"><source src="${media}"></audio>`
			})
		);
		await page.route(media, (route) =>
			route.fulfill({ contentType: 'audio/mpeg', headers: { 'Access-Control-Allow-Origin': host }, body: payload })
		);
		try {
			await page.goto(host + '/quiz');
			await page.evaluate(() => {
				const instants: Record<string, unknown> = {};
				for (const row of document.querySelectorAll('.blankItemDiv')) {
					const textarea = row.querySelector('textarea')!;
					const iframe = row.querySelector('iframe')!;
					const preview = row.querySelector('.InpDIV')!;
					const body = iframe.contentDocument!.body;
					body.contentEditable = 'true';
					instants[textarea.id] = {
						textarea,
						iframe,
						body,
						getContentTxt: () => body.textContent,
						getContent: () => body.innerHTML,
						setContent: (content: string) => {
							body.innerHTML = content;
							preview.innerHTML = content;
						},
						sync: () => {
							textarea.value = body.innerHTML;
						}
					};
				}
				Object.assign(window, { UE: { instants } });
			});
			const adapter = new ChaoxingPage(page, 'listening-composite', testBrowserPath);
			const { page: snapshot } = await adapter.extract();
			expect(
				snapshot.questions.map(({ kind, blanks, unsupportedReason }) => [kind, blanks, unsupportedReason])
			).toEqual([
				['completion', 5, undefined],
				['completion', 1, undefined],
				['completion', 1, undefined]
			]);
			const audioId = snapshot.questions[0].listening?.audioId;
			expect(audioId).toBeTruthy();
			expect(snapshot.questions.map(({ listening }) => listening?.audioId)).toEqual([audioId, audioId, audioId]);
			expect(
				Buffer.from((await adapter.readAudio(snapshot.pageRevision, snapshot.questions[0].questionId)).data)
			).toEqual(payload);
			const answers = [['one', 'two', 'three', 'four', 'five'], ['six'], ['seven']];
			for (const [index, q] of snapshot.questions.entries()) {
				await expect(
					adapter.apply(snapshot.pageRevision, q.questionId, q.fingerprint, { blanks: answers[index] }, true)
				).resolves.toBe('applied');
			}
			expect(await page.locator('.InpDIV').allTextContents()).toEqual(answers.flat());
			expect(
				await page
					.locator('textarea')
					.evaluateAll((fields) => fields.map((field) => (field as HTMLTextAreaElement).value))
			).toEqual(answers.flat().map((value) => '<p>' + value + '</p>'));
			expect(await page.locator('#answer' + parentId).inputValue()).toBe('');
		} finally {
			await page.close();
		}
	}, 15000);

	it('拒绝有多个播放器的听力题和不完整的音频响应', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await load(
				page,
				`<!doctype html>
				<div class="TiMu">
					<div class="Zy_TItle">[听力题] Number ___</div>
					<audio preload="none" src="/audio.mp3"></audio>
					<audio preload="none" src="/other.mp3"></audio>
					<input id="answertype1" value="4" type="hidden"><textarea></textarea>
				</div>
				<div class="TiMu">
					<div class="Zy_TItle">[听力题] Day ___</div>
					<audio preload="none"><source src="/partial.mp3" type="audio/mpeg"></audio>
					<input id="answertype2" value="4" type="hidden"><textarea></textarea>
				</div>`
			);
			await page.route('https://fixture.chaoxing.com/partial.mp3', (route) =>
				route.fulfill({
					status: 206,
					headers: { 'content-range': 'bytes 0-3/8' },
					contentType: 'audio/mpeg',
					body: 'part'
				})
			);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.questions[0].unsupportedReason).toBe('QUESTION_AUDIO_UNAVAILABLE');
			expect(snapshot.questions[1].listening?.audioId).toBeDefined();
			await expect(adapter.readAudio(snapshot.pageRevision, snapshot.questions[1].questionId)).rejects.toMatchObject({
				code: 'QUESTION_AUDIO_UNAVAILABLE'
			});
		} finally {
			await page.close();
		}
	}, 15000);

	it('章节阅读理解按小题识别，随题传递共享材料并核验各自的保存值', async () => {
		const page = await browser.newPage();
		const item = (number: number, existing = '') => `
			<div class="readCompreHensionItem">
				<input type="hidden" name="readCompreHension-childType" value="0">
				<div class="clear">${number}. How many points did Ada score?</div>
				<input type="hidden" id="answerreading-${number}" value="${existing}">
				<ul class="readingItem" data="reading-${number}">
					<li><label class="before"><span class="num_option" data="A">A</span></label><a class="after">Two</a></li>
					<li><label class="before"><span class="num_option" data="B">B</span></label><a class="after">Three</a></li>
				</ul>
			</div>`;
		try {
			const adapter = await load(
				page,
				`<!doctype html><div class="TiMu">
					<div class="Zy_TItle"><div class="clearfix font-cxsecret" style="font-family:Arial">
						<p>Ada scored three points.</p><p>Read the chart.</p>
						<img width="24" height="12" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='12'%3E%3Crect width='24' height='12' fill='blue'/%3E%3C/svg%3E">
					</div></div>
					<input type="hidden" id="answertype-reading" value="15">
					<div class="readComprehensionQues"><div class="readcomprehension_content">
						${item(1)}${item(2, 'B')}${item(3)}${item(4)}
					</div></div>
				</div>`
			);
			await page.evaluate(() => {
				for (const list of document.querySelectorAll<HTMLUListElement>('ul[data]')) {
					list.addEventListener('click', (event) => {
						const choice = (event.target as Element).closest('li');
						if (!choice) return;
						for (const li of list.children) li.setAttribute('aria-checked', String(li === choice));
						const key = list.getAttribute('data');
						if (key === 'reading-4') return;
						const stored = document.getElementById('answer' + key) as HTMLInputElement;
						stored.value = choice.querySelector('.num_option')!.getAttribute('data')!;
					});
				}
			});
			const { page: snapshot, attachments } = await adapter.extract();
			expect(snapshot.questions).toHaveLength(4);
			for (const [index, child] of snapshot.questions.entries()) {
				expect(child).toMatchObject({
					kind: 'single',
					stem: `${index + 1}. How many points did Ada score?`,
					attachments: [{ scope: 'passage' }]
				});
				expect(child.passage).toContain('Ada scored three points.');
				expect(child.unsupportedReason).toBeUndefined();
			}
			const [first, second, third, fourth] = snapshot.questions;
			const transport = vi.fn<typeof fetch>().mockResolvedValue(
				new Response(
					JSON.stringify({
						status: 'completed',
						output: [
							{
								type: 'message',
								content: [
									{
										type: 'output_text',
										text: JSON.stringify({
											...envelope,
											questionId: first.questionId,
											answer: { optionId: 'option-2' }
										})
									}
								]
							}
						]
					})
				)
			);
			const { result } = await new OpenAIProvider('fixture-key', transport).answer(
				'fixture-model',
				first,
				attachments[first.questionId],
				new AbortController().signal
			);
			const parts = JSON.parse(String(transport.mock.calls[0][1]?.body)).input[0].content;
			expect(JSON.parse(parts[0].text).question).toMatchObject({
				passage: first.passage,
				attachments: [{ scope: 'passage' }]
			});
			expect(parts.some(({ type }: { type: string }) => type === 'input_image')).toBe(true);
			if (result.status !== 'answered') throw new Error('预期模拟服务返回答案');
			await expect(
				adapter.apply(snapshot.pageRevision, first.questionId, first.fingerprint, result.answer, true)
			).resolves.toBe('applied');
			expect(await page.locator('#answerreading-1').inputValue()).toBe('B');
			await expect(
				adapter.apply(snapshot.pageRevision, second.questionId, second.fingerprint, { optionId: 'option-1' }, true)
			).resolves.toBe('preserved');
			expect(await page.locator('#answerreading-2').inputValue()).toBe('B');
			await expect(
				adapter.apply(snapshot.pageRevision, fourth.questionId, fourth.fingerprint, result.answer, true)
			).rejects.toMatchObject({ code: 'APPLY_UNCONFIRMED' });
			expect(await page.locator('#answerreading-4').inputValue()).toBe('');
			await page
				.locator('.Zy_TItle p')
				.first()
				.evaluate((p) => {
					p.textContent = 'The passage changed.';
				});
			await expect(
				adapter.apply(snapshot.pageRevision, third.questionId, third.fingerprint, result.answer, true)
			).rejects.toMatchObject({ code: 'PAGE_STALE' });
			expect(await page.locator('#answerreading-3').inputValue()).toBe('');
		} finally {
			await page.close();
		}
	}, 15000);

	it('同标签页切离听力，等待阅读简答编辑器，校验子题绑定和同步结果', async () => {
		const page = await browser.newPage();
		const child = (id: string, saved = '', name = id) => `
			<div class="readCompreHensionItem">
				<input type="hidden" name="readCompreHension-childType" value="4">
				<input type="hidden" name="readCompreHension-childId" value="${id}">
				<div class="clear">Question ${id}</div>
				<ul itemId="${id}" data="12${id}" qtype="4"><li>
					<iframe></iframe><textarea hidden id="answer12${id}" name="answer${name}">${saved}</textarea>
				</li></ul>
			</div>`;
		try {
			const adapter = await load(
				page,
				'<div class="testTit_status">待完成</div><div class="listeningItem"><h3>听力题</h3><audio src="/mock.mp3"></audio><input name="type1" type="hidden" value="2"><textarea></textarea></div>'
			);
			const { page: old } = await adapter.extract();
			expect(old.questions[0].listening).toBeDefined();
			await page.evaluate((children) => {
				document.body.innerHTML = `<form id="form1" method="post"><div class="TiMu">
					<div class="Zy_TItle"><div class="clearfix">Shared passage</div></div>
					<div class="readComprehensionQues" data="12">${children}</div>
				</div></form>`;
				setTimeout(() => {
					const instants: Record<string, unknown> = {};
					for (const field of document.querySelectorAll('textarea')) {
						const iframe = field.parentElement!.querySelector('iframe')!;
						const body = iframe.contentDocument!.body;
						body.contentEditable = 'true';
						body.innerHTML = field.value;
						instants[field.id] = {
							body,
							iframe,
							textarea: field,
							getContentTxt: () => body.innerText,
							setContent: (html: string) => {
								body.innerHTML = html;
							},
							sync: () => {
								if (field.name !== 'answerc') field.value = body.innerHTML;
							}
						};
					}
					Object.assign(window, { UE: { instants } });
				}, 750);
			}, child('a') + child('b', 'manual') + child('c') + child('d', '', 'wrong'));
			const { page: current } = await adapter.extract();
			expect(current.taskId).not.toBe(old.taskId);
			expect(current.receiptToken).toBeUndefined();
			expect(current.questions).toHaveLength(4);
			for (const q of current.questions) {
				expect(q).toMatchObject({ kind: 'subjective', passage: 'Shared passage' });
				expect(q.listening).toBeUndefined();
			}
			const apply = (i: number) => {
				const q = current.questions[i];
				return adapter.apply(current.pageRevision, q.questionId, q.fingerprint, { text: 'A < B' }, true);
			};
			await expect(apply(0)).resolves.toBe('applied');
			await expect(page.locator('#answer12a').inputValue()).resolves.toBe('<p>A &lt; B</p>');
			await expect(apply(1)).resolves.toBe('preserved');
			await expect(page.locator('#answer12b').inputValue()).resolves.toBe('manual');
			await expect(apply(2)).rejects.toMatchObject({ code: 'APPLY_UNCONFIRMED' });
			expect(current.questions[3].unsupportedReason).toBe('QUESTION_CONTROLS_UNSUPPORTED');
		} finally {
			await page.close();
		}
	}, 15000);

	it('识别内嵌阅读材料和标准小题控件，并报告无法回填的控件', async () => {
		const page = await browser.newPage();
		const child = (stem: string, controls: string, fields = '') => `
			<div class="readCompreHensionItem"><div class="clear">${stem}</div>${fields}<ul>${controls}</ul></div>`;
		try {
			const native = ['one', 'two']
				.map((label) => `<li><label><input type="radio" name="native"><span class="after">${label}</span></label></li>`)
				.join('');
			const custom = ['one', 'two']
				.map(
					(label) =>
						`<li role="checkbox" aria-checked="false" onclick="this.setAttribute('aria-checked', 'true')">
							<span class="after">${label}</span>
						</li>`
				)
				.join('');
			const adapter = await load(
				page,
				`<!doctype html><div class="TiMu"><div class="readComprehensionQues">
					<div class="clear">Read the passage shared by all children.</div>
					${child('Pick one.', native)}
					${child('Pick both.', custom, '<div><input type="hidden" name="readCompreHension-childType" value="1"></div>')}
					${child(
						'Unverifiable controls.',
						'<li><span class="after">one</span></li><li><span class="after">two</span></li>',
						'<input name="readCompreHension-childType" type="hidden" value="0">'
					)}
					${child(
						'Unknown type.',
						native.replaceAll('name="native"', 'name="unknown"'),
						'<input name="readCompreHension-childType" type="hidden" value="11">'
					)}
					${child('', native.replaceAll('name="native"', 'name="missing"'))}
				</div></div>`
			);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.questions.map(({ kind, unsupportedReason }) => [kind, unsupportedReason])).toEqual([
				['single', undefined],
				['multiple', undefined],
				['single', 'QUESTION_CONTROLS_UNSUPPORTED'],
				['matching', 'QUESTION_CONTROLS_UNSUPPORTED'],
				['single', 'QUESTION_CONTENT_UNAVAILABLE']
			]);
			const [one, multiple] = snapshot.questions;
			expect(one.passage).toBe('Read the passage shared by all children.');
			expect(multiple.passage).toBe(one.passage);
			await expect(
				adapter.apply(snapshot.pageRevision, one.questionId, one.fingerprint, { optionId: 'option-2' }, true)
			).resolves.toBe('applied');
			await expect(
				adapter.apply(
					snapshot.pageRevision,
					multiple.questionId,
					multiple.fingerprint,
					{ optionIds: ['option-1', 'option-2'] },
					true
				)
			).resolves.toBe('applied');
			expect(await page.locator('.readCompreHensionItem').first().locator('input:checked').count()).toBe(1);
			expect(await page.locator('[role="checkbox"][aria-checked="true"]').count()).toBe(2);
		} finally {
			await page.close();
		}
	}, 15000);

	it('章节练习的浮动题型标签保留题干字形空间，后台截图覆盖最后一行', async () => {
		const context = await browser.newContext({ viewport: { width: 620, height: 420 } });
		try {
			await installChaoxingQuestionLayout(context);
			await context.route('https://fixture.chaoxing.com/**', (route) =>
				route.fulfill({
					contentType: 'text/html; charset=utf-8',
					body:
						route.request().url() === fixtureUrl
							? '<iframe src="/exercise"></iframe>'
							: `
						<style>
							${secretFontFace}
							.font-cxsecret { overflow: hidden; font: 14px/24px font-cxsecret, Arial; }
							.newZy_TItle { float: left; height: 21px; }
							.font-cxsecret p { margin: 0; }
						</style>
						<div class="TiMu">
							<input type="hidden" id="answertype1" value="3">
							<div class="Zy_TItle"><div class="clearfix font-cxsecret">
								<span class="newZy_TItle">[判断题]</span>
								<p>Line one<br><span style="color:red">Last line</span></p>
							</div></div>
							<ul><li><label><input type="radio"><span class="after">对</span></label></li>
							<li><label><input type="radio"><span class="after">错</span></label></li></ul>
						</div>`
				})
			);
			const page = await context.newPage();
			await page.goto(fixtureUrl);
			const title = page.frameLocator('iframe').locator('.font-cxsecret');
			expect(
				await title.evaluate((element) => parseFloat(getComputedStyle(element).paddingBlockStart))
			).toBeGreaterThan(0);
			const { page: snapshot, attachments } = await new ChaoxingPage(page, 'page-1', testBrowserPath).extract();
			expect(snapshot.questions[0].unsupportedReason).toBeUndefined();
			const [stem] = attachments[snapshot.questions[0].questionId];
			expect(stem.scope).toBe('stem');
			expect(
				await page.evaluate(async (data) => {
					const image = new Image();
					image.src = 'data:image/png;base64,' + data;
					await image.decode();
					const canvas = document.createElement('canvas');
					canvas.width = image.width;
					canvas.height = image.height;
					const ctx = canvas.getContext('2d')!;
					ctx.drawImage(image, 0, 0);
					const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
					return pixels.some(
						(red, index) => index % 4 === 0 && red > 180 && pixels[index + 1] < 80 && pixels[index + 2] < 80
					);
				}, stem.data)
			).toBe(true);
		} finally {
			await context.close();
		}
	}, 15000);

	it('后台截取视口外的题面和题图时，课程页与嵌套 iframe 均保持原滚动位置', async () => {
		const page = await browser.newPage({ viewport: { width: 620, height: 420 } });
		const chapter = 'https://fixture.chaoxing.com/chapter';
		const media = 'https://assets.example/illustration.svg';
		const quiz = [
			`<style>${secretFontFace}.font-cxsecret{font-family:font-cxsecret,Arial}</style>`,
			'<main style="padding-top:1000px;padding-bottom:1000px"><div class="TiMu">',
			'<input type="hidden" id="answertype1" value="0">',
			'<div class="Zy_TItle"><div class="clearfix font-cxsecret">Test rendered in a custom font</div></div>',
			'<ul><li><label><input type="radio" name="choice"><span class="after">A. one</span></label></li>',
			'<li><label><input type="radio" name="choice"><span class="after">B. two',
			'<img width="32" height="20" src="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' ',
			"width='32' height='20'%3E%3Crect width='32' height='20' fill='red'/%3E%3C/svg%3E\">",
			`<img width="32" height="20" src="${media}">`,
			'</span></label></li></ul></div></main>'
		].join('');
		try {
			let imageRequests = 0;
			await page.route(media, (route) => {
				imageRequests++;
				return route.fulfill({
					contentType: 'image/svg+xml',
					body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="20"><rect width="32" height="20"/></svg>'
				});
			});
			await page.route('https://fixture.chaoxing.com/**', async (route) => {
				const body =
					route.request().url() === chapter
						? '<div style="height:700px"></div><iframe src="/quiz" height="220"></iframe><div style="height:900px"></div>'
						: quiz;
				await route.fulfill({ contentType: 'text/html; charset=utf-8', body });
			});
			await page.goto(chapter);
			const frames = page.frames();
			for (const frame of frames) {
				await frame.evaluate(() => {
					window.scrollTo(0, 30);
					document.body.dataset.scrollEvents = '0';
					window.addEventListener('scroll', () => {
						if (window.scrollY !== 30) document.body.dataset.scrollEvents = '1';
					});
				});
			}
			const adapter = new ChaoxingPage(page, 'page-1', testBrowserPath);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.questions[0].unsupportedReason).toBeUndefined();
			expect(snapshot.questions[0].attachments.map(({ scope }) => scope)).toEqual(['stem', 'option-2', 'option-2']);
			expect(imageRequests).toBe(1);
			for (const frame of frames) {
				await expect(frame.evaluate(() => [window.scrollY, document.body.dataset.scrollEvents])).resolves.toEqual([
					30,
					'0'
				]);
			}
		} finally {
			await page.close();
		}
	}, 15000);

	it('超星自定义字形题使用渲染图片作答，并回读无原生输入框的判断及单选控件', async () => {
		const page = await browser.newPage();
		const choices = (labels: string[]) =>
			labels
				.map(
					(label, index) => `
			<li role="radio" class="font-cxsecret before-after" onclick="selectChoice(this)">
				<label class="before"><span class="num_option">${String.fromCharCode(65 + index)}</span></label>
				<a class="after">${label}</a>
			</li>`
				)
				.join('');
		const exercise = (kind: number, variant: string, labels: string[]) => `
			<div class="TiMu">
				<input type="hidden" id="answertype-${variant}" value="${kind}">
				<div class="Zy_TItle"><div class="clearfix"><span class="glyphs">${variant}原始码点</span></div></div>
				<ul>${choices(labels)}</ul>
			</div>`;
		try {
			const adapter = await load(
				page,
				[
					`<style>${secretFontFace}.font-cxsecret,.glyphs{font-family:font-cxsecret,Arial}
					.after{display:inline-block;min-width:48px}</style>`,
					'<script>function selectChoice(el){for(const li of el.parentElement.children){',
					'li.setAttribute("aria-checked", String(li === el));',
					'li.querySelector(".num_option").classList.toggle("check_answer", li === el);}}</script>',
					exercise(3, '判断', ['对', '错']),
					exercise(0, '单选', ['甲原始码点', '乙原始码点'])
				].join('')
			);
			const { page: snapshot, attachments } = await adapter.extract();
			const [judge, single] = snapshot.questions;
			expect(
				snapshot.questions.map(({ kind, stem, unsupportedReason }) => ({ kind, stem, unsupportedReason }))
			).toEqual([
				{ kind: 'judgement', stem: '', unsupportedReason: undefined },
				{ kind: 'single', stem: '', unsupportedReason: undefined }
			]);
			expect(judge.options.map(({ truth }) => truth)).toEqual([true, false]);
			expect(single.options.map(({ text }) => text)).toEqual(['', '']);
			expect(single.attachments.map(({ scope }) => scope)).toEqual(['stem', 'option-1', 'option-2']);
			const transport = vi.fn<typeof fetch>().mockResolvedValue(
				new Response(
					JSON.stringify({
						status: 'completed',
						output: [
							{
								type: 'message',
								content: [
									{
										type: 'output_text',
										text: JSON.stringify({
											schemaVersion: ANSWERING_VERSION,
											questionId: single.questionId,
											kind: 'single',
											status: 'answered',
											rationale: '模拟图像作答',
											answer: { optionId: 'option-2' },
											abstainReason: null
										})
									}
								]
							}
						]
					})
				)
			);
			const provider = new OpenAIProvider('fixture-key', transport);
			const { result } = await provider.answer(
				'fixture-model',
				single,
				attachments[single.questionId],
				new AbortController().signal
			);
			const request = String(transport.mock.calls[0][1]?.body);
			expect(request).not.toContain('原始码点');
			expect(
				JSON.parse(request).input[0].content.filter(({ type }: { type: string }) => type === 'input_image')
			).toHaveLength(3);
			if (result.status !== 'answered') throw new Error('预期模拟服务返回答案');
			await expect(
				adapter.apply(snapshot.pageRevision, single.questionId, single.fingerprint, result.answer, true)
			).resolves.toBe('applied');
			await expect(
				adapter.apply(snapshot.pageRevision, judge.questionId, judge.fingerprint, { value: false }, true)
			).resolves.toBe('applied');
			expect(await page.locator('li[aria-checked="true"] .num_option').allTextContents()).toEqual(['B', 'B']);
		} finally {
			await page.close();
		}
	}, 15000);

	it('识别嵌套 iframe 的四类题、回填写入并回读控件', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await load(page, '<iframe src="/outer"></iframe>');
			await page.unroute('https://fixture.chaoxing.com/**');
			await page.route('https://fixture.chaoxing.com/**', (route) =>
				route.fulfill({
					contentType: 'text/html; charset=utf-8',
					body: route.request().url().endsWith('/inner')
						? fixture
						: route.request().url().endsWith('/outer')
						? '<iframe src="/inner"></iframe>'
						: '<iframe src="/outer"></iframe>'
				})
			);
			await page.reload();
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.questions.map(({ kind }) => kind)).toEqual(['single', 'multiple', 'judgement', 'completion']);
			const answers = [
				{ optionId: 'option-2' },
				{ optionIds: ['option-3', 'option-1'] },
				{ value: true },
				{ blanks: ['Hello', '<b>literal</b>'] }
			];
			for (const [index, q] of snapshot.questions.entries()) {
				await expect(
					adapter.apply(snapshot.pageRevision, q.questionId, q.fingerprint, answers[index], true)
				).resolves.toBe('applied');
			}
			const frame = page.frameLocator('iframe').frameLocator('iframe');
			expect(await frame.locator('input[name="one"]:checked').getAttribute('value')).toBe('b');
			expect(await frame.locator('#q-multiple :checked').count()).toBe(2);
			expect(await frame.locator('#q-true :checked').getAttribute('value')).toBe('a');
			expect(await frame.locator('textarea').nth(1).inputValue()).toBe('<b>literal</b>');
		} finally {
			await page.close();
		}
	}, 15000);

	it('从学校套壳页面识别延迟加载的超星课测，并跳过隐藏的题目 iframe', async () => {
		const page = await browser.newPage();
		const wrapper = 'https://school.example/lesson';
		const exercise = 'https://course.zjelib.cn/mooc-ans/work/doHomeWorkNew';
		try {
			await page.route(wrapper, (route) => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
			await page.route(exercise, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture }));
			await page.goto(wrapper);
			const adapter = new ChaoxingPage(page, 'page-1', testBrowserPath);
			expect((await adapter.tab()).hasQuestions).toBe(false);
			await page.evaluate((src) => {
				window.setTimeout(() => {
					for (const hidden of [true, false]) {
						const frame = document.createElement('iframe');
						frame.hidden = hidden;
						frame.src = src;
						document.body.appendChild(frame);
					}
				}, 1400);
			}, exercise);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.blockedReason).toBeUndefined();
			expect(snapshot.questions).toHaveLength(4);
			expect((await adapter.tab()).hasQuestions).toBe(true);
		} finally {
			await page.close();
		}
	}, 10000);

	it('识别 srcdoc 内的有效题型字段和题干，忽略套在题目外的重复容器', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await load(page, '<iframe></iframe>');
			await page.locator('iframe').evaluate((frame) => {
				(frame as HTMLIFrameElement).srcdoc = `
					<div id="sigleQuestionDiv42">
						<div class="questionLi">
							<input type="hidden" name="typeExtra" value="11">
							<input type="hidden" name="type42" value="3">
							<h3>第一组</h3>
							<div class="splitS-left"><div class="mark_name">地球是行星</div></div>
							<ul><li role="radio" aria-checked="false"><label>A 对</label></li>
								<li role="radio" aria-checked="false"><label>B 錯</label></li></ul>
						</div>
					</div>
					<div id="sigleQuestionDiv43">
						<input type="hidden" id="answertype43" value="4">
						<div class="Zy_TItle">请填空</div><textarea></textarea>
					</div>`;
			});
			const { page: snapshot } = await adapter.extract();
			expect(
				snapshot.questions.map(({ stem, kind, unsupportedReason }) => ({ stem, kind, unsupportedReason }))
			).toEqual([
				{ stem: '地球是行星', kind: 'judgement', unsupportedReason: undefined },
				{ stem: '请填空', kind: 'completion', unsupportedReason: undefined }
			]);
			expect(snapshot.questions[0].options.map(({ truth }) => truth)).toEqual([true, false]);
		} finally {
			await page.close();
		}
	});

	it('保留审核期间手动选中的答案，并拒绝变动后的题面', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await load(page, fixture);
			const { page: snapshot } = await adapter.extract();
			const [a, b] = snapshot.questions;
			await page.locator('#q-single input[value=a]').check();
			await expect(
				adapter.apply(snapshot.pageRevision, a.questionId, a.fingerprint, { optionId: 'option-2' }, true)
			).resolves.toBe('preserved');
			await page.locator('#q-multiple .clearfix').evaluate((el) => {
				el.textContent = '变化的题目';
			});
			await expect(
				adapter.apply(snapshot.pageRevision, b.questionId, b.fingerprint, { optionIds: ['option-1'] }, true)
			).rejects.toMatchObject({ code: 'PAGE_STALE' });
			expect(await page.locator('#q-multiple :checked').count()).toBe(0);
		} finally {
			await page.close();
		}
	});

	it('章节混合题等独立翻译和简答编辑器就绪后按题号回填，保留同为类型 4 的填空题', async () => {
		const page = await browser.newPage();
		const short = (id: number, name = id, label = '简答题') => `
			<div class="TiMu newTiMu" data="4">
				<div class="Zy_TItle"><i>${id}</i><div class="clearfix font-cxsecret">
					<span class="newZy_TItle">【${label}】</span><p>Write a suitable topic sentence.</p>
				</div></div>
				<ul class="Zy_ulTk"><li><span>填写答案</span>
					<textarea id="answer${id}" name="answer${name}"></textarea>
				</li></ul>
				<input type="hidden" id="answertype${id}" name="answertype${id}" value="4">
			</div>`;
		try {
			const adapter = await load(
				page,
				`<form id="form1" method="post">${fixture.slice(0, fixture.indexOf('<div class="TiMu" id="q-fill"'))}
					${short(4, 4, 'Translation')}${short(5, 5, 'Translation')}${short(6)}${short(7, 70)}
					<div class="TiMu"><input type="hidden" id="answertype8" value="4">
						<h3>【填空题】填写术语</h3><ul class="Zy_ulTk"><li><textarea name="answer8" id="answer8"></textarea></li></ul>
					</div>
				</form>`
			);
			await page.evaluate(() => {
				setTimeout(() => {
					const instants: Record<string, unknown> = {};
					for (const field of document.querySelectorAll<HTMLTextAreaElement>('.newTiMu textarea')) {
						field.style.display = 'none';
						const iframe = document.createElement('iframe');
						iframe.id = 'ue_' + field.id;
						field.before(iframe);
						const body = iframe.contentDocument!.body;
						body.contentEditable = 'true';
						instants[field.id] = {
							body,
							iframe,
							textarea: field,
							getContentTxt: () => body.textContent,
							setContent: (html: string) => {
								body.innerHTML = html;
							},
							sync: () => {
								if (field.id !== 'answer6') field.value = body.innerHTML;
							}
						};
					}
					Object.assign(window, { UE: { instants } });
				}, 650);
			});
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.questions.map((q) => q.kind)).toEqual([
				'single',
				'multiple',
				'judgement',
				'subjective',
				'subjective',
				'subjective',
				'subjective',
				'completion'
			]);
			expect(snapshot.questions.filter((q) => q.unsupportedReason)).toEqual([snapshot.questions[6]]);
			expect(snapshot.questions[6].unsupportedReason).toBe('QUESTION_CONTROLS_UNSUPPORTED');
			const apply = (index: number, text: string) => {
				const q = snapshot.questions[index];
				return adapter.apply(snapshot.pageRevision, q.questionId, q.fingerprint, { text }, true);
			};
			await expect(apply(4, 'Second')).resolves.toBe('applied');
			await expect(apply(3, 'A < B\nNext')).resolves.toBe('applied');
			await expect(page.locator('#answer4').inputValue()).resolves.toBe('<p>A &lt; B</p><p>Next</p>');
			await expect(page.locator('#answer5').inputValue()).resolves.toBe('<p>Second</p>');
			await expect(apply(5, 'Unsaved')).rejects.toMatchObject({ code: 'APPLY_UNCONFIRMED' });
			const { page: next } = await adapter.extract();
			expect(next.questions.slice(3, 6).map((q) => q.existingAnswerComplete)).toEqual([true, true, false]);
			const saved = next.questions[3];
			await expect(
				adapter.apply(next.pageRevision, saved.questionId, saved.fingerprint, { text: 'Replace' }, true)
			).resolves.toBe('preserved');
			expect(await page.locator('#answer8').inputValue()).toBe('');
		} finally {
			await page.close();
		}
	}, 15000);

	it('回填主观题的文本框、内容编辑区和 UEditor，保留原答案并同步表单', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await load(
				page,
				`
				<div class="TiMu"><input name="type1" type="hidden" value="2"><h3>简述题</h3><textarea id="plain"></textarea></div>
				<div class="TiMu"><input name="type2" type="hidden" value="5"><h3>解释术语</h3>
					<div id="edit" contenteditable="true" style="height:80px"></div>
				</div>
				<div class="TiMu"><input name="type3" type="hidden" value="6"><h3>展开论述</h3>
					<iframe id="ue" srcdoc='<body contenteditable="true"></body>'></iframe>
					<textarea hidden name="answer3"></textarea>
				</div>
				<div class="TiMu"><input name="type4" type="hidden" value="7"><h3>计算过程</h3>
					<textarea readonly>原答案</textarea>
				</div>
				<script>
					const frame = document.getElementById('ue');
					frame.onload = () => {
						const body = frame.contentDocument.body;
						window.UE = { instants: { test: {
							body, iframe: frame,
							getContentTxt: () => body.innerText,
							setContent: (html) => { body.innerHTML = html; },
							sync: () => { document.querySelector('[name=answer3]').value = body.innerHTML; }
						} } };
					};
				</script>
			`
			);
			await page.waitForFunction(() => !!(window as Window & { UE?: unknown }).UE);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.questions.map(({ kind, unsupportedReason }) => [kind, unsupportedReason])).toEqual([
				['subjective', undefined],
				['subjective', undefined],
				['subjective', undefined],
				['subjective', 'QUESTION_CONTROLS_UNSUPPORTED']
			]);
			const text = '第一段 <b>文字</b>\n\n第二段';
			await page.locator('#edit').fill('人工填写');
			const apply = (index: number, preserve: boolean) => {
				const item = snapshot.questions[index];
				return adapter.apply(snapshot.pageRevision, item.questionId, item.fingerprint, { text }, preserve);
			};
			await expect(apply(0, true)).resolves.toBe('applied');
			await expect(apply(1, true)).resolves.toBe('preserved');
			await expect(apply(2, true)).resolves.toBe('applied');
			await expect(page.locator('#plain').inputValue()).resolves.toBe(text);
			await expect(page.locator('#edit').innerText()).resolves.toBe('人工填写');
			const saved = await page.locator('[name=answer3]').inputValue();
			expect(saved).toContain('&lt;b&gt;文字&lt;/b&gt;');
			expect(saved).toContain('<p>第二段</p>');

			// 只有图像的答案也须在识别与回填时保留，并保证已同步的表单字段不变。
			await page.locator('#edit').evaluate((field) => {
				field.innerHTML = '<img alt="原答案">';
			});
			await page
				.frameLocator('#ue')
				.locator('body')
				.evaluate((field) => {
					field.innerHTML = '<img alt="原答案">';
				});
			await page.locator('[name=answer3]').evaluate((field: HTMLTextAreaElement) => {
				field.value = '<img alt="原答案">';
			});
			const { page: withImages } = await adapter.extract();
			for (const item of withImages.questions.slice(1, 3)) {
				expect(item.existingAnswer).toBe(true);
				await expect(
					adapter.apply(withImages.pageRevision, item.questionId, item.fingerprint, { text }, true)
				).resolves.toBe('preserved');
			}
			await expect(page.locator('#edit img').getAttribute('alt')).resolves.toBe('原答案');
			await expect(page.frameLocator('#ue').locator('img').getAttribute('alt')).resolves.toBe('原答案');
			await expect(page.locator('[name=answer3]').inputValue()).resolves.toBe('<img alt="原答案">');
		} finally {
			await page.close();
		}
	});

	it.each([2, 3, 5])('作业测验富文本填空的 %i 个编辑区按页面顺序回填', async (count) => {
		const page = await browser.newPage();
		const blanks = Array.from({ length: count }, (_, index) => `答案 <${index + 1}>`);
		const rows = blanks
			.map(
				(_, index) => `
			<div class="${index % 2 ? 'eidtDiv' : 'textDIV'}">
				<span>第${index + 1}空</span>
				<iframe srcdoc='<body contenteditable="true"></body>'></iframe>
				<textarea name="answer${index + 1}" hidden></textarea>
			</div>`
			)
			.join('');
		try {
			const adapter = await load(
				page,
				`
				<form><div class="questionLi">
					<h3>1.（填空题）按顺序填写</h3>
					<input type="hidden" name="type1" value="2">${rows}
				</div></form>`
			);
			const { page: initial } = await adapter.extract();
			const [item] = initial.questions;
			expect(item).toMatchObject({ kind: 'completion', blanks: count, unsupportedReason: undefined });
			await page.frameLocator('iframe').nth(0).locator('body').fill('已有答案');
			await expect(
				adapter.apply(initial.pageRevision, item.questionId, item.fingerprint, { blanks }, true)
			).resolves.toBe('partial');
			await expect(page.frameLocator('iframe').nth(0).locator('body').textContent()).resolves.toBe('已有答案');
			const { page: refreshed } = await adapter.extract();
			const [updated] = refreshed.questions;
			await expect(
				adapter.apply(refreshed.pageRevision, updated.questionId, updated.fingerprint, { blanks }, false)
			).resolves.toBe('applied');
			const submitted = await page
				.locator('form')
				.evaluate((form) => [...new FormData(form as HTMLFormElement).values()]);
			expect(submitted).toEqual(['2', ...blanks.map((_, index) => `<p>答案 &lt;${index + 1}&gt;</p>`)]);
			const { page: filled } = await adapter.extract();
			expect(filled.questions[0]).toMatchObject({ existingAnswer: true, existingAnswerComplete: true });
			await page
				.locator('textarea')
				.last()
				.evaluate((field) => field.setAttribute('readonly', ''));
			const { page: disabled } = await adapter.extract();
			expect(disabled.questions[0].unsupportedReason).toBe('QUESTION_CONTROLS_UNSUPPORTED');
		} finally {
			await page.close();
		}
	});

	it('按空位编号回填章节翻译题并核验每个编辑器的提交字段', async () => {
		const page = await browser.newPage();
		const rows = [1, 2, 3, 4]
			.map(
				(index) => `
			<div class="blankItemDiv">
				<span class="tiankong">第${index}空：</span>
				<div class="blankItemInp">
					<div id="inpDiv321${index}" class="InpDIV"></div>
					<div class="textDIV" style="display:none">
						<iframe srcdoc='<body contenteditable="true"></body>'></iframe>
						<textarea name="answerEditor321${index}" id="answerEditor321${index}"></textarea>
					</div>
				</div>
			</div>`
			)
			.join('');
		try {
			const adapter = await load(
				page,
				`
				<form><div class="TiMu">
					<h3>翻译下面四句话</h3>${rows}
					<input type="hidden" name="tiankongsize321" value="4">
					<input type="hidden" id="answertype321" name="answertype321" value="2">
				</div></form>
				<script>
					setTimeout(() => {
						window.UE = {instants: {}};
						const rows = [...document.querySelectorAll('.blankItemDiv')].reverse();
						for (const row of rows) {
							const iframe = row.querySelector('iframe');
							const textarea = row.querySelector('textarea');
							const body = iframe.contentDocument.body;
							window.UE.instants[textarea.id] = {
								iframe, textarea, body,
								getContentTxt: () => body.textContent,
								setContent: (html) => {
									body.innerHTML = html;
									row.querySelector('.InpDIV').innerHTML = html;
								},
								sync: () => { textarea.value = body.innerHTML; }
							};
						}
					}, 700);
				</script>`
			);
			const { page: snapshot } = await adapter.extract();
			const [question] = snapshot.questions;
			expect(question).toMatchObject({ kind: 'completion', blanks: 4, unsupportedReason: undefined });
			const blanks = ['First sentence.', 'Second & third.', 'This is <literal> text.', 'Fourth sentence.'];
			await expect(
				adapter.apply(snapshot.pageRevision, question.questionId, question.fingerprint, { blanks }, true)
			).resolves.toBe('applied');
			expect(await page.locator('.InpDIV').allTextContents()).toEqual(blanks);
			expect(
				await page.locator('form').evaluate((form) => [...new FormData(form as HTMLFormElement).values()])
			).toEqual([
				'<p>First sentence.</p>',
				'<p>Second &amp; third.</p>',
				'<p>This is &lt;literal&gt; text.</p>',
				'<p>Fourth sentence.</p>',
				'4',
				'2'
			]);
			const { page: after } = await adapter.extract();
			expect(after.questions[0].existingAnswer).toBe(true);
		} finally {
			await page.close();
		}
	});

	it('章节排序按页面顺序同步 Chosen、原生下拉框和隐藏答案，拒绝不完整或重复的排列', async () => {
		const page = await browser.newPage();
		const ids = [...'ABCDEF'];
		const options = ids.map((id) => `<option value="${id}"> ${id}</option>`).join('');
		const sort = (qid: number, count = ids.length) => `
			<div class="TiMu newTiMu" data="13">
				<div class="Zy_TItle"><div class="clearfix">
					<span class="newZy_TItle">【排序题】</span>Arrange in sequence.
				</div></div>
				<div class="newSort beautiSelect">
					<ul class="sortQuesOption">${ids
						.map((id) => `<li><div><i>${id}.</i><span><p>Item ${id}</p></span></div></li>`)
						.join('')}</ul>
					<ul class="sortQuesSelect">${ids
						.slice(0, count)
						.map(
							() => `
						<li><span class="matchSelect">
							<select name="dept" class="dept_select" style="display:none">
								<option value="-"> -</option>${options}
							</select>
							<div class="chosen-container"><a class="chosen-single"><span>-</span></a></div>
						</span></li>`
						)
						.join('')}</ul>
					<input type="hidden" name="answer${qid}" id="answer${qid}">
					<input type="hidden" name="answertype${qid}" id="answertype${qid}" value="13">
				</div>
			</div>`;
		try {
			const adapter = await load(
				page,
				`
				<form id="form1" method="post">${sort(11)}${sort(12)}${sort(13, 5)}</form>
				<script>
					window.jQuery = node => ({trigger(event) {
						if (event === 'chosen:updated') {
							node.parentElement.querySelector('.chosen-single span').textContent = node.value;
						}
					}});
					document.querySelectorAll('select')[6].value = 'B';
				</script>`
			);
			const { page: snapshot } = await adapter.extract();
			const [q, partial, broken] = snapshot.questions;
			expect(q).toMatchObject({ kind: 'sorting', existingAnswer: false, unsupportedReason: undefined });
			expect(q.options.map(({ id, text }) => [id, text])).toEqual(ids.map((id) => [id, 'Item ' + id]));
			expect(broken.unsupportedReason).toBe('QUESTION_CONTROLS_UNSUPPORTED');
			const apply = (item: QuestionSnapshot, matches: string[]) =>
				adapter.apply(snapshot.pageRevision, item.questionId, item.fingerprint, { matches }, true);
			for (const invalid of ['ABCDEFZ', 'ABC', 'AABCDE', 'ABCDEZ']) {
				await expect(apply(q, [...invalid])).rejects.toMatchObject({ code: 'PAGE_STALE' });
			}
			const order = [...'FBDCEA'];
			await expect(apply(partial, order)).resolves.toBe('partial');
			await expect(apply(q, order)).resolves.toBe('applied');
			const first = page.locator('.TiMu').first();
			expect(await first.locator('.chosen-single span').allTextContents()).toEqual(order);
			expect(
				await first.locator('select').evaluateAll((nodes) => nodes.map((el) => (el as HTMLSelectElement).value))
			).toEqual(order);
			expect(await page.locator('#answer11').inputValue()).toBe(order.join(''));
			expect(await page.locator('#answer12').inputValue()).toBe('');
			const { page: again } = await adapter.extract();
			expect(again.questions.map((item) => item.existingAnswerComplete)).toEqual([true, false, false]);
			const saved = again.questions[0];
			await expect(
				adapter.apply(again.pageRevision, saved.questionId, saved.fingerprint, { matches: ids }, true)
			).resolves.toBe('preserved');
			await page.locator('#answer11').evaluate((el) => {
				(el as HTMLInputElement).value = 'ABCDEF';
			});
			expect((await adapter.extract()).page.questions[0].existingAnswerComplete).toBe(false);
		} finally {
			await page.close();
		}
	});

	it('识别章节连线题，按编号回填 Chosen 并核验原生表单值', async () => {
		const page = await browser.newPage();
		const rows = (ids: string[]) => ids.map((id) => `<li><i>${id}、</i><div>选项 ${id}</div></li>`).join('');
		const selects = ['2', '1']
			.map(
				(id) => `
			<li class="lineOption" index="${id}">
				<span class="matchSelect">
					<select class="dept_select" style="display:none">
						<option selected disabled value=""></option><option value="A">A</option><option value="B">B</option>
					</select>
					<div class="chosen-container"><a class="chosen-single"><span></span></a></div>
				</span>
			</li>`
			)
			.join('');
		try {
			const adapter = await load(
				page,
				`
				<form id="form1"><div class="TiMu">
					<h3>连线题</h3>
					<ul class="firstUlList"><li class="groupTitile">第一组数据</li>${rows(['1', '2'])}</ul>
					<ul class="secondUlList"><li class="groupTitile">第二组数据</li>${rows(['A', 'B'])}</ul>
					<ul class="thirdUlList">${selects}</ul>
					<input type="hidden" name="answer123" id="answer123" value="">
					<input type="hidden" name="answertype123" id="answertype123" value="11">
				</div></form>
				<script>
					window.jQuery = (node) => ({
						trigger(event) {
							if (event === 'chosen:updated') {
								node.parentElement.querySelector('.chosen-single span').textContent = node.value;
							}
						}
					});
					function serializeMatching() {
						return [...document.querySelectorAll('.thirdUlList select')].map(select => ({
							name: select.closest('.lineOption').getAttribute('index'),
							content: select.getAttribute('value')
						})).sort((a, b) => Number(a.name) - Number(b.name));
					}
				</script>`
			);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.questions).toHaveLength(1);
			const [item] = snapshot.questions;
			expect(item).toMatchObject({
				kind: 'matching',
				unsupportedReason: undefined,
				matchItems: [
					{ id: '1', text: '选项 1' },
					{ id: '2', text: '选项 2' }
				],
				options: [
					{ id: 'A', text: '选项 A' },
					{ id: 'B', text: '选项 B' }
				]
			});
			const apply = (preserve: boolean) =>
				adapter.apply(snapshot.pageRevision, item.questionId, item.fingerprint, { matches: ['B', 'A'] }, preserve);
			await expect(apply(true)).resolves.toBe('applied');
			await expect(page.locator('.chosen-single span').allTextContents()).resolves.toEqual(['A', 'B']);
			const saved = JSON.parse(await page.locator('#answer123').inputValue());
			expect(saved).toEqual([
				{ name: '1', content: 'B' },
				{ name: '2', content: 'A' }
			]);
			expect(saved).toEqual(await page.evaluate('serializeMatching()'));
			const { page: after } = await adapter.extract();
			expect(after.questions[0].existingAnswer).toBe(true);
			await expect(
				adapter.apply(
					after.pageRevision,
					after.questions[0].questionId,
					after.questions[0].fingerprint,
					{ matches: ['A', 'B'] },
					true
				)
			).resolves.toBe('preserved');
			expect(JSON.parse(await page.locator('#answer123').inputValue())).toEqual(saved);
		} finally {
			await page.close();
		}
	});

	it('只认可同一章节测试的完成标记', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await load(page, '<div class="testTit_status">待提交</div>' + fixture);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.receiptToken).toBeTruthy();
			const token = snapshot.receiptToken ?? '';
			await expect(adapter.verifySubmission(token)).resolves.toBe('pending');
			await page.locator('.testTit_status').evaluate((el) => {
				el.classList.add('testTit_status_complete');
			});
			await expect(adapter.verifySubmission(token)).resolves.toBe('confirmed');
			await page.locator('.testTit_status').evaluate((el) => {
				el.replaceWith(el.cloneNode(true));
			});
			await expect(adapter.verifySubmission(token)).rejects.toMatchObject({ code: 'SUBMIT_UNKNOWN' });
		} finally {
			await page.close();
		}
	});

	it('刷新后通过稳定的测验编号查回执，拒绝另一份已完成的测验', async () => {
		const page = await browser.newPage();
		const quiz = 'https://fixture.chaoxing.com/work/doHomeWorkNew';
		let completed = false;
		try {
			await page.route(quiz + '**', (route) =>
				route.fulfill({
					contentType: 'text/html; charset=utf-8',
					body: completed
						? '<div class="testTit_status testTit_status_complete">已完成</div>'
						: '<div class="testTit_status">待提交</div>' + fixture
				})
			);
			await page.goto(quiz + '?workId=42&enc=before');
			const adapter = new ChaoxingPage(page, 'quiz');
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.receiptToken).toBeTruthy();
			const token = snapshot.receiptToken!;
			completed = true;
			await page.goto(quiz + '?workId=43&enc=after');
			await expect(adapter.verifySubmission(token)).rejects.toMatchObject({ code: 'SUBMIT_UNKNOWN' });
			await page.goto(quiz + '?workId=42&enc=after');
			await expect(adapter.submit(token)).rejects.toMatchObject({ code: 'PAGE_STALE' });
			await expect(adapter.verifySubmission(token)).resolves.toBe('confirmed');
		} finally {
			await page.close();
		}
	});

	it('一般测验地址重载后，用同一组题面核实完成回执', async () => {
		const page = await browser.newPage();
		try {
			let completed = false;
			await page.route(fixtureUrl, (route) =>
				route.fulfill({
					contentType: 'text/html; charset=utf-8',
					body:
						(completed
							? '<div class="testTit_status testTit_status_complete">已完成</div>'
							: '<div class="testTit_status">待提交</div>') + fixture
				})
			);
			await page.goto(fixtureUrl);
			const adapter = new ChaoxingPage(page, 'quiz');
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.receiptToken).toBeTruthy();
			completed = true;
			await page.reload();
			await expect(adapter.verifySubmission(snapshot.receiptToken!)).resolves.toBe('confirmed');
		} finally {
			await page.close();
		}
	});

	it('课程卡片相同但结果页没有测验编号和题面时，不确认旧测验回执', async () => {
		const page = await browser.newPage();
		const origin = 'https://fixture.chaoxing.com';
		let completed = false;
		try {
			await page.route(origin + '/**', (route) =>
				route.fulfill({
					contentType: 'text/html; charset=utf-8',
					body: route.request().url().endsWith('/mycourse/studentstudy')
						? '<input id="curCourseId" value="1"><input id="curClazzId" value="2"><input id="curChapterId" value="3">' +
						  '<div id="mainid"><iframe id="iframe" src="/lesson-1"></iframe></div>'
						: completed
						? '<div class="testTit_status testTit_status_complete">测验 43 已完成</div>'
						: '<div class="testTit_status">测验 42 待提交</div><input type="hidden" name="workId" value="42">' + fixture
				})
			);
			await page.goto(origin + '/mycourse/studentstudy');
			const adapter = new ChaoxingPage(page, 'quiz');
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.receiptToken).toBeTruthy();
			const token = snapshot.receiptToken!;
			await expect(adapter.verifySubmission(token)).resolves.toBe('pending');
			completed = true;
			await page.reload();
			await expect(adapter.verifySubmission(token)).rejects.toMatchObject({ code: 'SUBMIT_UNKNOWN' });
		} finally {
			await page.close();
		}
	});

	it('测验身份在刷新后保持，切换同一路径的测验编号时更新', async () => {
		const page = await browser.newPage();
		try {
			await page.route(fixtureUrl + '**', (route) =>
				route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture })
			);
			await page.goto(fixtureUrl + '?workId=42&enc=before');
			const adapter = new ChaoxingPage(page, 'quiz');
			const firstTab = await adapter.tab();
			const { page: first } = await adapter.extract();
			expect(firstTab.taskId).toBe(first.taskId);
			await page.goto(fixtureUrl + '?workId=42&enc=after');
			expect((await adapter.tab()).taskId).toBe(firstTab.taskId);
			const { page: refreshed } = await adapter.extract();
			expect(refreshed.taskId).toBe(first.taskId);
			await page.goto(fixtureUrl + '?workId=43&enc=before');
			const secondTab = await adapter.tab();
			const { page: second } = await adapter.extract();
			expect(secondTab).toMatchObject({ pageId: firstTab.pageId, url: firstTab.url, taskId: second.taskId });
			expect(second.taskId).not.toBe(first.taskId);
		} finally {
			await page.close();
		}
	});

	it.each(['mounted', 'late', 'missing-inventory'] as const)(
		'无法排除尚在加载的测验时停留：%s',
		async (variant) => {
			const page = await browser.newPage();
			const origin = 'https://fixture.chaoxing.com';
			const courseUrl = origin + '/mycourse/studentstudy';
			try {
				await page.route(origin + '/**', (route) => {
					const address = new URL(route.request().url());
					const body =
						address.pathname === '/mycourse/studentstudy'
							? `<input id="curCourseId" value="1"><input id="curClazzId" value="2">
							<input id="curChapterId" value="3">
							<div id="mainid"><iframe id="iframe" src="/lesson"></iframe></div>
							<button id="prevNextFocusNext" onclick="document.body.dataset.advanced = '1'">下一节</button>`
							: address.pathname === '/lesson'
							? '<div id="hyperlink">章节资料</div>' +
							  (variant === 'missing-inventory'
									? ''
									: '<script>window.attachments = [{jobid:"quiz", property:{module:"work"}}];</script>') +
							  (variant === 'mounted' ? '<iframe src="/quiz" data=\'{"jobid":"quiz"}\'></iframe>' : '')
							: '<p>测验加载中</p>';
					return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
				});
				await page.goto(courseUrl);
				const adapter = new ChaoxingPage(page, 'course');
				const { page: waiting } = await adapter.extract();
				expect(waiting).toMatchObject({ questions: [], blockedReason: 'PAGE_NOT_READY' });
				expect((await adapter.tab()).taskId).toBeUndefined();
				await expect(adapter.advance(waiting.pageRevision)).rejects.toMatchObject({ code: 'PAGE_NOT_READY' });
				await expect(page.locator('body').getAttribute('data-advanced')).resolves.toBeNull();

				if (variant !== 'mounted') {
					expect(page.frame({ url: origin + '/quiz' })).toBeNull();
					await page
						.frameLocator('#iframe')
						.locator('body')
						.evaluate((body) => {
							const frame = document.createElement('iframe');
							frame.src = '/quiz';
							frame.setAttribute('data', '{"jobid":"quiz"}');
							body.append(frame);
						});
					await page.frameLocator('#iframe').frameLocator('iframe').getByText('测验加载中').waitFor();
				}
				const quiz = page.frame({ url: origin + '/quiz' })!;
				await quiz.locator('body').evaluate((body, markup) => (body.innerHTML = markup), fixture);
				const { page: loaded } = await adapter.extract();
				expect(loaded.blockedReason).toBeUndefined();
				expect(loaded.questions).toHaveLength(4);
				expect((await adapter.tab()).taskId).toBe(loaded.taskId);
			} finally {
				await page.close();
			}
		},
		15000
	);

	it('回填前只手动填了一空时保留该空，并报告答案未填完', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await load(page, fixture);
			const { page: snapshot } = await adapter.extract();
			const item = snapshot.questions.find(({ kind }) => kind === 'completion')!;
			const fields = page.locator('#q-fill textarea');
			await fields.first().fill('人工答案');
			await expect(
				adapter.apply(snapshot.pageRevision, item.questionId, item.fingerprint, { blanks: ['模型一', '模型二'] }, true)
			).resolves.toBe('partial');
			await expect(fields.first().inputValue()).resolves.toBe('人工答案');
			await expect(fields.last().inputValue()).resolves.toBe('');
			const { page: refreshed } = await adapter.extract();
			expect(refreshed.questions.find(({ kind }) => kind === 'completion')).toMatchObject({
				existingAnswer: true,
				existingAnswerComplete: false
			});
		} finally {
			await page.close();
		}
	});

	it.each(['', 'AB', 'B'])(
		'阅读单选可见选择与表单保存值不一致时阻止提交：%j',
		async (saved) => {
			const page = await browser.newPage();
			try {
				const adapter = await load(
					page,
					`
				<div class="testTit_status">待完成</div>
				<form id="form1" method="post" action="/work/addStudentWorkNewWeb">
					<div class="TiMu">
						<div class="Zy_TItle"><div class="clearfix">Reading passage</div></div>
						<input type="hidden" id="answertype-reading" value="15">
						<div class="readComprehensionQues"><div class="readCompreHensionItem">
							<input type="hidden" name="readCompreHension-childType" value="0">
							<div class="clear">1. Choose the answer.</div>
							<input type="hidden" id="answerreading-1" name="answerreading-1" value="${saved}">
							<ul class="readingItem" data="reading-1">
								<li aria-checked="true">
									<label class="before"><span class="num_option" data="A">A</span></label>
									<a class="after">One</a>
								</li>
								<li aria-checked="false">
									<label class="before"><span class="num_option" data="B">B</span></label>
									<a class="after">Two</a>
								</li>
							</ul>
						</div></div>
					</div>
				</form>
				<button class="btnSubmit" onclick="btnBlueSubmit();">提交</button>
				<script>function btnBlueSubmit() { document.body.dataset.submitted = '1'; }</script>
			`
				);
				const { page: snapshot } = await adapter.extract();
				const [item] = snapshot.questions;
				expect(item).toMatchObject({ kind: 'single', existingAnswer: true, existingAnswerComplete: false });
				await expect(
					adapter.apply(
						snapshot.pageRevision,
						item.questionId,
						item.fingerprint,
						{
							optionId: item.options[0].id
						},
						true
					)
				).resolves.toBe('partial');
				await expect(adapter.submit(snapshot.receiptToken!)).rejects.toMatchObject({ code: 'SUBMIT_INCOMPLETE' });
				await expect(page.locator('body').getAttribute('data-submitted')).resolves.toBeNull();
				await expect(page.locator('#answerreading-1').inputValue()).resolves.toBe(saved);
			} finally {
				await page.close();
			}
		},
		10000
	);

	it.each([
		{ delay: '', title: '通过原生确认弹窗提交，收到回执后跳过空任务点' },
		{ delay: 'dynamic', title: '等待延迟挂载、禁用、重绘的提交控件和分步加载的确认弹窗，只提交一次' },
		{ delay: 'version-query', title: '识别超星追加参数的回执，等待完成标记和下一节按钮再翻页' },
		{ delay: 'failed-query', title: '提交返回失败时不重试、不翻页，重开仍保留待核验状态' },
		{ delay: 'submission', title: '等待原生确认弹窗时取消，随后出现的弹窗不会被提交' },
		{ delay: 'submission-disabled', title: '等待提交按钮可点击时取消，按钮恢复后不提交' },
		{ delay: 'open-cancel', title: '等待首个提交按钮时取消，不会打开确认弹窗' },
		{ delay: 'submission-answer', title: '弹窗等待期间答案被清空时拒绝最终提交' },
		{ delay: 'submission-answer-changed', title: '弹窗等待期间改选另一有效答案时拒绝最终提交' },
		{ delay: 'submission-target', title: '弹窗等待期间表单地址变化时拒绝最终提交' },
		{ delay: 'replacement', title: '最终复验过程中替换的弹窗按钮不会被点击' },
		{ delay: 'late-answer', title: '最终复验返回后发生的答案变化也会阻止提交' },
		{ delay: 'receipt-wrong-query', title: '拒绝路径相同但测验地址编号不同的成功回执' },
		{ delay: 'receipt-wrong-body', title: '拒绝地址相同但请求体测验编号不同的成功回执' },
		{ delay: 'receipt-match-query', title: '没有完成标记时确认匹配测验编号的成功响应' },
		{ delay: 'second-quiz', title: '首份回执后等候同卡后挂载的测验，答完才换卡' },
		{ delay: 'refresh-card', title: '已提交测验的同一张卡刷新后继续下一节' },
		{ delay: 'refresh-other', title: '卡片编号相同但刷新后测验身份不同则停留' },
		{ delay: 'navigation', title: '等待跳转确认时取消，恢复后仅点击尚未确认的下一节' },
		{ delay: 'card', title: '章节编号先更新时暂停，恢复后确认同一课程已加载的新卡片' },
		{ delay: 'completed-card', title: '附件清单里的测验均与已完成任务逐一对应时跳转' }
	])(
		'$title',
		async ({ delay }) => {
			const page = await browser.newPage();
			const origin = 'https://fixture.chaoxing.com';
			const historyDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-submit-test-'));
			const history = () => new SubmissionHistory(historyDirectory);
			let posts = 0;
			let releaseCard!: () => void;
			const holdCard = new Promise<void>((resolve) => {
				releaseCard = resolve;
			});
			try {
				await page.route(origin + '/**', async (route) => {
					const url = new URL(route.request().url());
					const path = url.pathname;
					if (delay === 'card' && path === '/lesson-2') await holdCard;
					if (path === '/mooc-ans/work/addStudentWorkNewWeb') {
						expect(route.request().method()).toBe('POST');
						if (delay === 'receipt-wrong-query') expect(url.searchParams.get('workId')).toBe('43');
						if (delay === 'receipt-wrong-body') expect(route.request().postDataJSON()).toEqual({ workId: '43' });
						posts++;
						await route.fulfill({ json: { status: delay !== 'failed-query' } });
						return;
					}
					const refresh = url.searchParams.has('refresh');
					const html =
						path === '/mycourse/studentstudy'
							? `
						<input id="curCourseId" value="1"><input id="curClazzId" value="2">
						<input id="curChapterId" value="3">
						<div id="prev_tab"><ul class="prev_ul"><li class="active" cardid="card-1">当前任务点</li></ul></div>
						<div id="mainid"><iframe id="iframe" data='{"jobid":"quiz-first"}' src="/lesson-1"></iframe></div>
						<button id="prevNextFocusNext" onclick="next()">下一节</button>
						<div id="workpop" hidden><p id="popcontent">确认提交？</p><button id="popok">${
							delay === 'receipt-match-query' ? '确定' : '提交'
						}</button></div>
						<div class="jobFinishTip" hidden><button class="nextChapter" onclick="move()">继续</button></div>
						<script>
							let lesson = 1;
							function next() {
								if (location.search.includes('navigation') && lesson === 1) {
									const dataset = document.documentElement.dataset;
									dataset.nextRequests = String(Number(dataset.nextRequests || 0) + 1);
									return;
								}
								move();
							}
							function move() {
								document.getElementById('curChapterId').value = String(++lesson + 2);
								document.querySelector('#prev_tab .active').setAttribute('cardid', 'card-' + lesson);
								document.getElementById('iframe').src = '/lesson-' + lesson;
								document.querySelector('.jobFinishTip').hidden = true;
								if (lesson === 3) document.getElementById('prevNextFocusNext').hidden = true;
							}
							function workPop(submit) {
								document.documentElement.dataset.submitPrompt = 'waiting';
								if (location.search.includes('dynamic')) {
									const original = document.getElementById('popok');
									original.hidden = true;
									setTimeout(() => original.hidden = false, 1300);
								}
								if (location.search.includes('submission-disabled')) document.getElementById('popok').disabled = true;
								if (!location.search.includes('submission')) document.getElementById('workpop').hidden = false;
								document.getElementById('popok').onclick = () => {
									document.getElementById('workpop').hidden = true;
									submit();
								};
							}
						</script>`
							: path === '/lesson-1' || path === '/followup-quiz'
							? `${
									path === '/lesson-1'
										? `<script>window.attachments = [
								{jobid:"quiz-first",property:{module:"work"}}
								${delay === 'second-quiz' ? ',{jobid:"quiz-second",property:{module:"work"}}' : ''}
							];</script>`
										: ''
							  }
						<div class="testTit_status${refresh ? ' testTit_status_complete' : ''}">${refresh ? '已完成' : '待完成'}</div>
						<form id="form1" method="post" action="/mooc-ans/work/addStudentWorkNewWeb${
							delay.endsWith('-query') ? '?workId=42' : ''
						}">
							${delay === 'receipt-wrong-body' ? '<input type="hidden" name="workId" value="42">' : ''}
							${fixture.slice(0, fixture.indexOf('<div class="TiMu" id="q-multiple">'))}
						</form>
						<button class="btnSubmit" onclick="btnBlueSubmit();">提交</button>
						<script>
							function btnBlueSubmit() {
								const url = new URL(document.getElementById('form1').action);
								if (${
									delay === 'version-query' || delay === 'receipt-match-query'
								}) url.search += '&ua=pc&formType=1&saveStatus=1&version=1';
								if (${delay === 'receipt-wrong-query'}) url.searchParams.set('workId', '43');
								const body = ${delay === 'receipt-wrong-body'} ? new URLSearchParams({workId: '43'}) : undefined;
								top.workPop(() => fetch(url, { method: 'POST', body }).then(() => {
									if (${delay === 'failed-query'}) return;
									if (${delay === 'version-query'}) {
										const next = top.document.getElementById('prevNextFocusNext');
										next.hidden = true;
										const marker = document.querySelector('.testTit_status');
										setTimeout(() => marker.classList.add('testTit_status_complete'), 1800);
										setTimeout(() => next.hidden = false, 2400);
										return;
									}
									if (!${delay.startsWith(
										'receipt-'
									)}) document.querySelector('.testTit_status').classList.add('testTit_status_complete');
								}));
							}
						</script>`
							: path === '/completed-quiz'
							? '<div class="testTit_status testTit_status_complete">已完成</div>'
							: path === '/helper'
							? '<p>辅助内容</p>'
							: '<a id="hyperlink" href="/resource">阅读任务点</a><iframe src="/helper" hidden></iframe>' +
							  (path === '/lesson-2' && delay === 'completed-card'
									? `<script>window.attachments = [{property:{_jobid:"quiz2",module:"work"}}];</script>
										<iframe data='{"jobid":"quiz2"}' src="/completed-quiz"></iframe>`
									: '<script>window.attachments = [];</script>');
					await route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
				});
				await page.goto(origin + '/mycourse/studentstudy' + (delay ? '?delay=' + delay : ''));
				const adapter = new ChaoxingPage(page, 'course', undefined, history());
				const { page: quiz } = await adapter.extract();
				expect(quiz.questions).toHaveLength(1);
				const [item] = quiz.questions;
				const token = quiz.receiptToken ?? '';
				await expect(adapter.submit(token)).rejects.toMatchObject({ code: 'SUBMIT_INCOMPLETE' });
				expect(posts).toBe(0);
				expect(await page.locator('html').getAttribute('data-submit-prompt')).toBeNull();
				await expect(
					adapter.apply(quiz.pageRevision, item.questionId, item.fingerprint, { optionId: item.options[1].id }, true)
				).resolves.toBe('applied');
				const submitButton = page.frameLocator('#iframe').locator('.btnSubmit');
				if (!delay) {
					await submitButton.evaluate((button) => button.setAttribute('hidden', ''));
					await expect(adapter.submit(token)).rejects.toMatchObject({ code: 'SUBMIT_NOT_READY' });
					expect(await page.locator('html').getAttribute('data-submit-prompt')).toBeNull();
					await submitButton.evaluate((button) => button.removeAttribute('hidden'));
				}
				if (delay === 'dynamic') {
					await submitButton.evaluate((button) => {
						const save = document.createElement('button');
						save.className = 'btnSave';
						save.textContent = '暂时保存';
						save.onclick = () => document.body.setAttribute('data-saved', 'yes');
						button.replaceWith(save);
						const pending = document.createElement('button');
						pending.className = 'btnSubmit';
						pending.disabled = true;
						pending.textContent = '提交';
						setTimeout(() => save.after(pending), 350);
						setTimeout(() => {
							button.setAttribute('onclick', '  btnBlueSubmit ();');
							pending.replaceWith(button);
						}, 900);
					});
				}
				await expect(adapter.submit(token, AbortSignal.abort())).resolves.toBe('cancelled-before-click');
				expect(await page.locator('html').getAttribute('data-submit-prompt')).toBeNull();
				if (delay === 'open-cancel') {
					const controller = new AbortController();
					await submitButton.evaluate((button: HTMLButtonElement) => (button.disabled = true));
					const submitting = adapter.submit(token, controller.signal);
					await page.waitForTimeout(300);
					controller.abort();
					await submitButton.evaluate((button: HTMLButtonElement) => (button.disabled = false));
					await expect(submitting).resolves.toBe('cancelled-before-click');
					await expect(page.locator('html').getAttribute('data-submit-prompt')).resolves.toBeNull();
					expect(posts).toBe(0);
					return;
				}
				if (delay === 'submission-answer' || delay === 'submission-answer-changed' || delay === 'submission-target') {
					const outcome = expect(adapter.submit(token)).rejects.toMatchObject({
						code:
							delay === 'submission-answer'
								? 'SUBMIT_INCOMPLETE'
								: delay === 'submission-answer-changed'
								? 'SUBMIT_ANSWER_CHANGED'
								: 'SUBMIT_NOT_READY'
					});
					await page.waitForFunction(() => document.documentElement.dataset.submitPrompt === 'waiting');
					const quizFrame = page.frameLocator('#iframe');
					if (delay === 'submission-answer') {
						await quizFrame.locator('input[type="radio"]:checked').evaluate((input: HTMLInputElement) => {
							input.checked = false;
						});
					} else if (delay === 'submission-answer-changed') {
						await quizFrame.locator('input[type="radio"]').first().check();
					} else {
						await quizFrame.locator('#form1').evaluate((form: HTMLFormElement) => {
							form.action += '?changed=1';
						});
					}
					await page.locator('#workpop').evaluate((element) => element.removeAttribute('hidden'));
					await outcome;
					expect(posts).toBe(0);
					return;
				}
				if (delay === 'submission-disabled') {
					const controller = new AbortController();
					const submitting = adapter.submit(token, controller.signal);
					await page.waitForFunction(() => document.documentElement.dataset.submitPrompt === 'waiting');
					await page.locator('#workpop').evaluate((element) => element.removeAttribute('hidden'));
					await page.waitForTimeout(300);
					controller.abort();
					await page.locator('#popok').evaluate((element: HTMLButtonElement) => (element.disabled = false));
					await expect(submitting).resolves.toBe('cancelled');
					expect(posts).toBe(0);
					return;
				}
				if (delay === 'submission') {
					const controller = new AbortController();
					const submitting = adapter.submit(token, controller.signal);
					await page.waitForFunction(() => document.documentElement.dataset.submitPrompt === 'waiting');
					controller.abort();
					await page.locator('#workpop').evaluate((element) => element.removeAttribute('hidden'));
					await expect(submitting).resolves.toBe('cancelled');
					expect(posts).toBe(0);
					return;
				}
				if (delay === 'replacement' || delay === 'late-answer') {
					const checks = adapter as unknown as { validateSubmission: (...args: unknown[]) => Promise<URL> };
					const validate = checks.validateSubmission.bind(checks);
					let count = 0;
					vi.spyOn(checks, 'validateSubmission').mockImplementation(async (...args) => {
						const attempt = ++count;
						if (attempt === 2 && delay === 'replacement') {
							await page.locator('#workpop').evaluate((popup) => {
								popup.querySelector('#popcontent')!.textContent = '确认退出练习？';
								const replacement = document.createElement('button');
								replacement.id = 'popok';
								replacement.textContent = '退出';
								replacement.onclick = () => document.body.setAttribute('data-exit-clicked', 'yes');
								popup.querySelector('#popok')!.replaceWith(replacement);
							});
						}
						const target = await validate(...args);
						if (attempt === 2 && delay === 'late-answer') {
							await page.frameLocator('#iframe').locator('input[type="radio"]').first().check();
						}
						return target;
					});
					await expect(adapter.submit(token)).rejects.toMatchObject({
						code: delay === 'late-answer' ? 'SUBMIT_ANSWER_CHANGED' : 'SUBMIT_NOT_READY'
					});
					expect(count).toBe(2);
					await expect(page.locator('body').getAttribute('data-exit-clicked')).resolves.toBeNull();
					expect(posts).toBe(0);
					return;
				}
				if (delay === 'receipt-wrong-query' || delay === 'receipt-wrong-body' || delay === 'failed-query') {
					await expect(adapter.submit(token)).rejects.toMatchObject({ code: 'SUBMIT_UNKNOWN' });
					await expect(adapter.verifySubmission(token)).resolves.toBe('pending');
					await expect(adapter.advance(quiz.pageRevision)).rejects.toMatchObject({ code: 'PAGE_NOT_READY' });
					expect(await page.locator('#iframe').getAttribute('src')).toBe('/lesson-1');
					expect(posts).toBe(1);
					const reopened = new ChaoxingPage(page, 'reopened', undefined, history());
					const { page: again } = await reopened.extract();
					expect(again.previousSubmission).toBe('pending');
					expect(again.receiptToken).not.toBe(token);
					await expect(reopened.verifySubmission(again.receiptToken!)).resolves.toBe('pending');
					await expect(reopened.submit(again.receiptToken!)).rejects.toMatchObject({ code: 'SUBMIT_UNKNOWN' });
					expect(posts).toBe(1);
					return;
				}
				await expect(adapter.submit(token)).resolves.toBe('confirmed');
				await expect(adapter.submit(token)).resolves.toBe('confirmed');
				expect(posts).toBe(1);
				if (delay === 'dynamic')
					expect(await page.frameLocator('#iframe').locator('body').getAttribute('data-saved')).toBeNull();
				if (delay === 'receipt-match-query') {
					await expect(adapter.advance(quiz.pageRevision)).rejects.toMatchObject({ code: 'PAGE_NOT_READY' });
					await page.reload();
					const reopened = new ChaoxingPage(page, 'reopened', undefined, history());
					const { page: again } = await reopened.extract();
					expect(again.previousSubmission).toBe('confirmed');
					expect(again.receiptToken).not.toBe(token);
					await expect(reopened.submit(again.receiptToken!)).resolves.toBe('confirmed');
					expect(posts).toBe(1);
					return;
				}
				if (delay === 'second-quiz') {
					await expect(adapter.advance(quiz.pageRevision)).rejects.toMatchObject({ code: 'PAGE_NOT_READY' });
					await expect(page.locator('#iframe').getAttribute('src')).resolves.toBe('/lesson-1');
					await page
						.frameLocator('#iframe')
						.locator('body')
						.evaluate((body) => {
							const frame = document.createElement('iframe');
							frame.src = '/followup-quiz';
							frame.setAttribute('data', '{"jobid":"quiz-second"}');
							body.append(frame);
						});
					await page.frameLocator('#iframe').frameLocator('iframe').getByText('待完成').waitFor();
					await expect(adapter.advance(quiz.pageRevision)).resolves.toEqual({
						state: 'advanced',
						taskScope: quiz.taskScope
					});
					await expect(page.locator('#iframe').getAttribute('src')).resolves.toBe('/lesson-1');
					const { page: second } = await adapter.extract();
					expect(second.taskScope).toBe(quiz.taskScope);
					expect(second.questions).toHaveLength(1);
					const [remaining] = second.questions;
					await expect(
						adapter.apply(
							second.pageRevision,
							remaining.questionId,
							remaining.fingerprint,
							{
								optionId: remaining.options[1].id
							},
							true
						)
					).resolves.toBe('applied');
					await expect(adapter.submit(second.receiptToken!)).resolves.toBe('confirmed');
					await expect(adapter.advance(second.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
					await expect(page.locator('#iframe').getAttribute('src')).resolves.toBe('/lesson-2');
					expect(posts).toBe(2);
					return;
				}
				if (delay === 'refresh-card' || delay === 'refresh-other') {
					await page.locator('#iframe').evaluate((frame: HTMLIFrameElement, different) => {
						if (different) frame.setAttribute('data', '{"jobid":"different-quiz"}');
						frame.src = '/lesson-1?refresh=1';
					}, delay === 'refresh-other');
					await page.frameLocator('#iframe').getByText('已完成').waitFor();
					await expect(page.locator('#prev_tab .active').getAttribute('cardid')).resolves.toBe('card-1');
					if (delay === 'refresh-other') {
						await expect(adapter.advance(quiz.pageRevision)).rejects.toMatchObject({ code: 'PAGE_NOT_READY' });
						await expect(page.locator('#iframe').getAttribute('src')).resolves.toBe('/lesson-1?refresh=1');
						return;
					}
				}
				if (delay === 'navigation') {
					const controller = new AbortController();
					const advancing = adapter.advance(quiz.pageRevision, controller.signal);
					await page.waitForFunction(() => document.documentElement.dataset.nextRequests === '1');
					controller.abort();
					await page.locator('.jobFinishTip').evaluate((element) => element.removeAttribute('hidden'));
					await expect(advancing).resolves.toBe('cancelled');
					expect(await page.locator('#iframe').getAttribute('src')).toBe('/lesson-1');
				}
				if (delay === 'card') {
					const controller = new AbortController();
					const advancing = adapter.advance(quiz.pageRevision, controller.signal);
					await page.waitForFunction(() => (document.querySelector('#curChapterId') as HTMLInputElement).value === '4');
					controller.abort();
					await expect(advancing).resolves.toBe('cancelled');
					releaseCard();
					await page.frameLocator('#iframe').getByText('阅读任务点').waitFor();
					const courseId = page.locator('#curCourseId');
					await courseId.evaluate((input: HTMLInputElement) => (input.value = '99'));
					await expect(adapter.advance(quiz.pageRevision)).rejects.toMatchObject({ code: 'PAGE_STALE' });
					await courseId.evaluate((input: HTMLInputElement) => (input.value = '1'));
				}
				const next = await adapter.advance(quiz.pageRevision);
				expect(next).toMatchObject({ state: 'advanced', taskScope: expect.any(String) });
				expect(await page.locator('#iframe').getAttribute('src')).toBe('/lesson-2');
				if (delay === 'dynamic' || delay === 'version-query') return;
				const { page: empty } = await adapter.extract();
				expect(next).toMatchObject({ taskScope: empty.taskScope });
				if (delay === 'navigation') expect(await page.locator('html').getAttribute('data-next-requests')).toBe('1');
				expect(empty.questions).toHaveLength(0);
				expect(empty.blockedReason).toBeUndefined();
				expect((await adapter.tab()).taskId).toBe(empty.taskId);
				await expect(adapter.advance(empty.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
				await expect(page.locator('#iframe').getAttribute('src')).resolves.toBe('/lesson-3');
			} finally {
				releaseCard();
				try {
					await page.close();
				} finally {
					await fs.rm(historyDirectory, { recursive: true, force: true });
				}
			}
		},
		15000
	);

	it('刷新同一测验页后，保留题目指纹并报告已清空的答案', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await load(page, fixture);
			const { page: before } = await adapter.extract();
			const [item] = before.questions;
			await expect(
				adapter.apply(before.pageRevision, item.questionId, item.fingerprint, { optionId: item.options[1].id }, true)
			).resolves.toBe('applied');
			const { page: applied } = await adapter.extract();
			expect(applied.questions[0]).toMatchObject({ existingAnswer: true, existingAnswerComplete: true });
			await page.reload();
			const { page: reloaded } = await adapter.extract();
			expect(reloaded.questions[0]).toMatchObject({
				fingerprint: item.fingerprint,
				existingAnswer: false,
				existingAnswerComplete: false
			});
		} finally {
			await page.close();
		}
	});

	it('到期的回填请求保持页面原样', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await load(page, fixture);
			const { page: snapshot } = await adapter.extract();
			const q = snapshot.questions[0];
			await expect(
				adapter.apply(snapshot.pageRevision, q.questionId, q.fingerprint, { optionId: 'option-2' }, true, 0)
			).rejects.toMatchObject({ code: 'PAGE_STALE' });
			expect(await page.locator(':checked').count()).toBe(0);
		} finally {
			await page.close();
		}
	});

	it('在提取前即可发现同时加载的待交测验，仍能在人工提交模式回填', async () => {
		const page = await browser.newPage();
		try {
			await page.route(fixtureUrl + '**', (route) => {
				const isQuiz = new URL(route.request().url()).searchParams.has('workId');
				return route.fulfill({
					contentType: 'text/html; charset=utf-8',
					body: isQuiz
						? '<div class="testTit_status">待完成</div>' + fixture
						: '<iframe src="/quiz?workId=1"></iframe><iframe src="/quiz?workId=2"></iframe>'
				});
			});
			await page.goto(fixtureUrl);
			const adapter = new ChaoxingPage(page, 'two-quizzes');
			const tab = await adapter.tab();
			expect(tab.multiplePendingAssessments).toBe(true);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot).toMatchObject({ taskId: tab.taskId, multiplePendingAssessments: true });
			expect(snapshot.receiptToken).toBeUndefined();
			const singles = snapshot.questions.filter(({ kind }) => kind === 'single');
			expect(singles).toHaveLength(2);
			for (const item of singles) {
				await expect(
					adapter.apply(
						snapshot.pageRevision,
						item.questionId,
						item.fingerprint,
						{ optionId: item.options[1].id },
						true
					)
				).resolves.toBe('applied');
			}
			await expect(page.frameLocator('iframe').first().locator('#q-single input:checked').inputValue()).resolves.toBe(
				'b'
			);
			await expect(page.frameLocator('iframe').last().locator('#q-single input:checked').inputValue()).resolves.toBe(
				'b'
			);
		} finally {
			await page.close();
		}
	});

	it('跨来源确认弹窗等待人工点击，并可核实同一测验的回执', async () => {
		const page = await browser.newPage();
		const parent = 'https://fixture.chaoxing.com';
		const child = 'https://lesson.chaoxing.com';
		try {
			await page.route(parent + '/**', (route) =>
				route.fulfill({
					contentType: 'text/html; charset=utf-8',
					body: `
					<iframe src="${child}/quiz?workId=42"></iframe>
					<div id="workpop" hidden><p id="popcontent">确认提交？</p><button id="popok">提交</button></div>
					<script>addEventListener('message', (event) => {
						if (event.origin !== '${child}' || event.data !== 'open-confirmation') return;
						workpop.hidden = false;
						popok.onclick = () => event.source.postMessage('confirmed', '${child}');
					});</script>`
				})
			);
			await page.route(child + '/**', (route) =>
				route.fulfill({
					contentType: 'text/html; charset=utf-8',
					body: `
					<div class="testTit_status">待提交</div>
					<form id="form1" method="post" action="/work/addStudentWorkNewWeb?workId=42">
						${fixture.slice(0, fixture.indexOf('<div class="TiMu" id="q-multiple">'))}
					</form>
					<button class="btnSubmit" onclick="btnBlueSubmit()">提交</button>
					<script>
						function btnBlueSubmit() { parent.postMessage('open-confirmation', '${parent}'); }
						addEventListener('message', (event) => {
							if (event.origin === '${parent}' && event.data === 'confirmed')
								document.querySelector('.testTit_status').classList.add('testTit_status_complete');
						});
					</script>`
				})
			);
			await page.goto(parent + '/quiz');
			const adapter = new ChaoxingPage(page, 'cross-origin-popup');
			const { page: snapshot } = await adapter.extract();
			const [item] = snapshot.questions;
			await expect(
				adapter.apply(snapshot.pageRevision, item.questionId, item.fingerprint, { optionId: item.options[1].id }, true)
			).resolves.toBe('applied');
			const token = snapshot.receiptToken!;
			await expect(adapter.submit(token)).rejects.toMatchObject({ code: 'SUBMIT_CROSS_ORIGIN' });
			await expect(adapter.verifySubmission(token)).resolves.toBe('pending');
			await page.locator('#popok').click();
			await page.frameLocator('iframe').locator('.testTit_status_complete').waitFor();
			await expect(adapter.verifySubmission(token)).resolves.toBe('confirmed');
		} finally {
			await page.close();
		}
	});

	it('检测验证码并保持页面原样', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await load(page, fixture + '<div id="captcha">验证码</div>');
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.blockedReason).toBe('PLATFORM_MANUAL_REQUIRED');
			expect(snapshot.questions).toEqual([]);
			expect(await page.locator(':checked').count()).toBe(0);
		} finally {
			await page.close();
		}
	});
});
