import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { afterEach, expect, it, vi } from 'vitest';
import { ANSWERING_VERSION, workBuddyModelEfforts, workBuddyModelLabel } from '@ocs-desktop/common';
import type { QuestionSnapshot } from '@ocs-desktop/common';
import { authorizeWorkBuddy, findWorkBuddy, listWorkBuddyModels, WorkBuddyProvider } from '../src/answering/workbuddy';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ spawn }));

function spawnAnswerProcess(events: object[] = []) {
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		stderr: new PassThrough()
	});
	const readInput = vi.fn();
	child.stdin.on('data', (value: Buffer) => readInput(JSON.parse(value.toString())));
	const finish = (result: object) => {
		child.stdout.end(
			[...events, { type: 'result', ...result }].map((event) => JSON.stringify(event)).join('\n') + '\n'
		);
		child.emit('close', 0, null);
	};
	spawn.mockReturnValueOnce(child);
	return { child, readInput, finish };
}

function runWithResult(result: object, events: object[] = []) {
	const session = spawnAnswerProcess(events);
	session.child.stdin.on('end', () => session.finish(result));
	return session.readInput;
}

function runWithCatalog(loginRequired = false) {
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		stderr: new PassThrough(),
		kill() {
			child.stdout.end();
			queueMicrotask(() => child.emit('close', null, 'SIGTERM'));
		}
	});
	child.stdin.on('data', (value: Buffer) => {
		const { id, method } = JSON.parse(value.toString());
		const result =
			method === 'initialize'
				? { protocolVersion: 1 }
				: {
						models: {
							availableModels: [
								{
									modelId: 'deepseek-v4.1-flash',
									name: 'DeepSeek-V4.1-Flash',
									_meta: {
										effortOptions: [{ value: 'low' }, { value: 'high' }, { value: 'max' }, { value: 'enabled' }]
									}
								},
								{
									modelId: 'hy4flash-free',
									name: 'Hy4 flash',
									_meta: { credits: 'x0.00 credits' }
								},
								{
									modelId: 'hy4flash',
									name: 'Hy4 flash',
									description: 'x0.03 credits'
								}
							]
						}
				  };
		const response =
			loginRequired && method === 'session/new'
				? { id, error: { code: -32000, message: 'Authentication required' } }
				: { id, result };
		queueMicrotask(() => child.stdout.write(JSON.stringify(response) + '\n'));
	});
	spawn.mockReturnValueOnce(child);
}

afterEach(() => vi.unstubAllEnvs());

function mockAuthorization(
	onRequest: (id: number, method: string, params: unknown, send: (event: object) => void) => void
) {
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		stderr: new PassThrough(),
		kill: vi.fn(() => {
			child.stdout.end();
			queueMicrotask(() => child.emit('close', null, 'SIGTERM'));
		})
	});
	const send = (event: object) => queueMicrotask(() => child.stdout.write(`${JSON.stringify(event)}\n`));
	child.stdin.on('data', (value: Buffer) => {
		const { id, method, params } = JSON.parse(value.toString());
		onRequest(id, method, params, send);
	});
	spawn.mockImplementationOnce((_file, _args, { signal }: { signal: AbortSignal }) => {
		signal.addEventListener('abort', () => child.kill(), { once: true });
		return child;
	});
	return child;
}

it('仅打开 CLI 提供的腾讯国内站授权页，等授权确认后才返回', async () => {
	const url = 'https://copilot.tencent.com/login?state=test';
	const openBrowser = vi.fn().mockResolvedValue(undefined);
	let confirm!: () => void;
	mockAuthorization((id, method, params, send) => {
		if (method === 'initialize') send({ id, result: { protocolVersion: 1, authMethods: [{ id: 'internal' }] } });
		else if (method === 'authenticate') {
			expect(params).toEqual({ methodId: 'internal' });
			send({ method: '_codebuddy.ai/authUrl', params: { authUrl: url } });
			send({ method: '_codebuddy.ai/authUrl', params: { authUrl: url } });
			confirm = () => send({ id, result: {} });
		}
	});
	const authorization = authorizeWorkBuddy(
		{ executable: 'codebuddy', args: [] },
		openBrowser,
		AbortSignal.timeout(1000)
	);
	const settled = vi.fn();
	const done = authorization.then(settled);
	await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledExactlyOnceWith(url));
	expect(settled).not.toHaveBeenCalled();
	confirm();
	await done;
	expect(settled).toHaveBeenCalledOnce();
});

it('拒绝 CLI 返回的非官方域名，并在用户取消时终止等待', async () => {
	const openBrowser = vi.fn().mockResolvedValue(undefined);
	const cli = { executable: 'codebuddy', args: [] };
	const controller = new AbortController();
	mockAuthorization((id, method, _params, send) => {
		if (method === 'initialize') send({ id, result: { protocolVersion: 1, authMethods: [{ id: 'internal' }] } });
		else
			send({ method: '_codebuddy.ai/authUrl', params: { authUrl: 'https://copilot.tencent.com.example.com/login' } });
	});
	await expect(authorizeWorkBuddy(cli, openBrowser, controller.signal)).rejects.toMatchObject({
		code: 'WORKBUDDY_BROWSER_LOGIN_FAILED'
	});
	expect(openBrowser).not.toHaveBeenCalled();

	const waiting = mockAuthorization((id, method, _params, send) => {
		if (method === 'initialize') send({ id, result: { protocolVersion: 1, authMethods: [{ id: 'internal' }] } });
		else send({ method: '_codebuddy.ai/authUrl', params: { authUrl: 'https://copilot.tencent.com/login' } });
	});
	const result = expect(authorizeWorkBuddy(cli, openBrowser, controller.signal)).rejects.toMatchObject({
		code: 'PROVIDER_TIMEOUT'
	});
	await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledOnce());
	controller.abort();
	await result;
	expect(waiting.kill).toHaveBeenCalledOnce();
});

it.runIf(process.platform === 'win32')('Windows PATH 未刷新时也能找到官方目录的独立 CLI', async () => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-workbuddy-test-'));
	vi.stubEnv('APPDATA', directory);
	vi.stubEnv('LOCALAPPDATA', directory);
	vi.stubEnv('PATH', '');
	try {
		const bin = path.join(directory, 'codebuddy', 'bin');
		const executable = path.join(bin, 'codebuddy.exe');
		await fs.mkdir(bin, { recursive: true });
		await fs.writeFile(executable, '');
		await expect(findWorkBuddy()).resolves.toEqual({ executable, args: [] });
	} finally {
		await fs.rm(directory, { force: true, recursive: true });
	}
});

it('同名 HY4 Flash 保留各自的模型 ID、积分倍率和下拉框标签', async () => {
	runWithCatalog();
	const models = await listWorkBuddyModels({ executable: 'codebuddy', args: [] });
	const flash = models.filter(({ name }) => name === 'Hy4 flash');
	expect(flash.map(({ id }) => id)).toEqual(['hy4flash-free', 'hy4flash']);
	expect(flash.map(({ id, name, creditMultiplier }) => workBuddyModelLabel(id, name, creditMultiplier))).toEqual([
		'HY4 Flash · 免积分版 · 0.00× · hy4flash-free',
		'HY4 Flash · 消耗积分版 · 0.03× · hy4flash'
	]);
	expect(workBuddyModelLabel('hy4flash-free', 'hy4flash-free')).toBe('HY4 Flash · 免积分版 · hy4flash-free');
	expect(workBuddyModelLabel('hy4flash', 'hy4flash')).toBe('HY4 Flash · 消耗积分版 · hy4flash');
});

it('首次调用在读取模型目录时遇到登录要求也会返回登录错误', async () => {
	runWithCatalog(true);
	await expect(listWorkBuddyModels({ executable: 'codebuddy', args: [] })).rejects.toMatchObject({
		code: 'WORKBUDDY_LOGIN_REQUIRED'
	});
});

it('WorkBuddy 只读取一次终态积分，并保留校验失败请求的已报告用量', async () => {
	const question: QuestionSnapshot = {
		questionId: 'usage-test',
		kind: 'judgement',
		stem: '1+1=2',
		options: [true, false].map((truth) => ({ id: String(truth), text: String(truth), truth, attachmentIds: [] })),
		blanks: 0,
		attachments: [],
		fingerprint: 'usage-test',
		existingAnswer: false
	};
	const snapshot = {
		version: 1,
		scope: 'turn',
		kind: 'snapshot',
		total: { credits: 0.5, creditStatus: 'known', usage: { input_tokens: 12, output_tokens: 7 } }
	};
	const meta = { 'codebuddy.ai/turnUsage': snapshot };
	const event = { type: 'system', subtype: 'usage_update', _meta: meta };
	const provider = new WorkBuddyProvider({ executable: 'codebuddy', args: [] });
	runWithResult({ subtype: 'success', result: '{}', _meta: meta }, [event, event]);
	await expect(provider.answer('hy3', question, [], new AbortController().signal)).rejects.toMatchObject({
		code: 'PROVIDER_BAD_OUTPUT',
		usage: { credits: 0.5, tokens: 19 }
	});
	runWithResult({ subtype: 'error_during_execution', is_error: true }, [event]);
	await expect(provider.answer('hy3', question, [], new AbortController().signal)).rejects.toMatchObject({
		code: 'WORKBUDDY_UNAVAILABLE',
		usage: { credits: 0.5, tokens: 19 }
	});
	const unknown = { ...snapshot, total: { ...snapshot.total, creditStatus: 'unknown', credits: 0 } };
	runWithResult({ subtype: 'error_during_execution', is_error: true, _meta: { 'codebuddy.ai/turnUsage': unknown } }, [
		event
	]);
	await expect(provider.answer('hy3', question, [], new AbortController().signal)).rejects.toMatchObject({
		code: 'WORKBUDDY_UNAVAILABLE',
		usage: { credits: undefined, tokens: 19 }
	});
});

it('听力填空初答和复核均传递长转写全文，按顺序返回二十个空位', async () => {
	const transcript = '[0.0-4.0s] Start\n' + 'word '.repeat(3000) + '[604.0-606.7s] End';
	const question: QuestionSnapshot = {
		questionId: 'listening-fill',
		kind: 'completion',
		stem: '【填空题】Listen and fill in the blanks.',
		blanks: 20,
		listening: { audioId: 'local-only', transcript },
		options: [],
		attachments: [],
		fingerprint: 'hash',
		existingAnswer: false
	};
	const provider = new WorkBuddyProvider({ executable: 'codebuddy', args: [] });
	const signal = new AbortController().signal;
	const base = { schemaVersion: ANSWERING_VERSION, questionId: question.questionId, kind: question.kind };
	const blanks = Array.from({ length: 20 }, (_, index) => 'word' + index);
	const initial = runWithResult({
		subtype: 'success',
		result: JSON.stringify({ ...base, status: 'answered', answer: { blanks }, rationale: 'ok', abstainReason: null })
	});
	const { result } = await provider.answer('hy3', question, [], signal);
	if (result.status !== 'answered') throw new Error('应返回填空答案');
	expect(result.answer).toEqual({ blanks });
	const review = runWithResult({
		subtype: 'success',
		result: JSON.stringify({ ...base, verdict: 'agree', correctedAnswer: null, reason: 'ok' })
	});
	await expect(provider.verify('hy3', question, [], signal, result)).resolves.toMatchObject({ verdict: 'agree' });
	for (const input of [initial, review]) {
		const sent = JSON.parse(input.mock.calls[0][0].message.content[0].text).question;
		expect(sent).toMatchObject({ kind: 'completion', blanks: 20, listeningTranscript: transcript });
		expect(sent).not.toHaveProperty('listening');
	}
});

it('将所选模型和测试内容交给本地 CLI，不继承 API Key 或自定义端点', async () => {
	vi.stubEnv('CODEBUDDY_API_KEY', 'unused-api-key');
	vi.stubEnv('CODEBUDDY_BASE_URL', 'https://example.test');
	const input = runWithResult({ subtype: 'success', result: '{"ok":true}' });
	const provider = new WorkBuddyProvider({ executable: 'codebuddy', args: [] });
	await expect(provider.check('hy3')).resolves.toBe(true);
	const [, args, options] = spawn.mock.lastCall!;
	expect(args).toEqual(expect.arrayContaining(['--model', 'hy3', '--tools=', '--strict-mcp-config']));
	expect(args).not.toContain('--effort');
	expect(options.env).not.toHaveProperty('CODEBUDDY_API_KEY');
	expect(options.env).not.toHaveProperty('CODEBUDDY_BASE_URL');
	expect(input).toHaveBeenCalledWith({
		type: 'user',
		message: { role: 'user', content: [{ type: 'text', text: '返回连接测试结果。' }] }
	});
});

it('CLI 退出码为零但要求登录时，返回可识别的登录错误', async () => {
	runWithResult({ subtype: 'error_during_execution', is_error: true, errors: ['Authentication required'] });
	const provider = new WorkBuddyProvider({ executable: 'codebuddy', args: [] });
	await expect(provider.check('hy3')).rejects.toMatchObject({ code: 'WORKBUDDY_LOGIN_REQUIRED' });
});

it('同一个 WorkBuddy 供应商并发运行两个独立 CLI 会话，各自读取结果', async () => {
	const first = spawnAnswerProcess();
	const second = spawnAnswerProcess();
	const provider = new WorkBuddyProvider({ executable: 'codebuddy', args: [] });
	const began = spawn.mock.calls.length;
	const responses = Promise.allSettled([provider.check('hy3'), provider.check('deepseek-v4.1-flash')]);
	await vi.waitFor(() => {
		expect(first.readInput).toHaveBeenCalledTimes(1);
		expect(second.readInput).toHaveBeenCalledTimes(1);
	});
	const sessions = spawn.mock.calls.slice(began);
	expect(sessions).toHaveLength(2);
	expect(sessions[0][2].cwd).not.toBe(sessions[1][2].cwd);
	expect(sessions.every(([, args]) => args.includes('--no-session-persistence'))).toBe(true);
	const [fast, slow] = sessions[0][1].includes('deepseek-v4.1-flash') ? [first, second] : [second, first];
	fast.finish({ subtype: 'success', result: '{"ok":true}' });
	slow.finish({ subtype: 'error_during_execution', is_error: true });
	expect(await responses).toMatchObject([
		{ status: 'rejected', reason: { code: 'WORKBUDDY_UNAVAILABLE' } },
		{ status: 'fulfilled', value: true }
	]);
});

it('模型目录缺项或缺少档位时，HY4 Flash 免积分版仍能选择高且不重复显示', () => {
	expect(workBuddyModelEfforts('hy4flash-free')).toEqual(['high']);
	expect(workBuddyModelEfforts('hy4flash-free', [])).toEqual(['high']);
	expect(workBuddyModelEfforts('hy4flash-free', ['high'])).toEqual(['high']);
	expect(workBuddyModelEfforts('hy4flash', [])).toEqual([]);
});

it('HY4 Flash 免积分版选择高时，主答和复核都直接使用原模型和 high', async () => {
	const provider = new WorkBuddyProvider({ executable: 'codebuddy', args: [] });
	const question: QuestionSnapshot = {
		questionId: 'flash-test',
		kind: 'single',
		stem: '选择 OK',
		options: [
			{ id: 'A', text: 'OK', attachmentIds: [] },
			{ id: 'B', text: '其他', attachmentIds: [] }
		],
		blanks: 0,
		attachments: [],
		fingerprint: 'flash-test',
		existingAnswer: false
	};
	const base = { schemaVersion: ANSWERING_VERSION, questionId: question.questionId, kind: question.kind };
	const signal = new AbortController().signal;
	const start = spawn.mock.calls.length;
	runWithResult({
		subtype: 'success',
		result: JSON.stringify({
			...base,
			status: 'answered',
			answer: { optionId: 'A' },
			rationale: 'OK',
			abstainReason: null
		})
	});
	const { result } = await provider.answer('hy4flash-free', question, [], signal, 'high');
	if (result.status !== 'answered') throw new Error('主答失败');
	runWithResult({
		subtype: 'success',
		result: JSON.stringify({ ...base, verdict: 'agree', reason: '正确', correctedAnswer: null })
	});
	await expect(provider.verify('hy4flash-free', question, [], signal, result, 'high')).resolves.toMatchObject({
		verdict: 'agree'
	});
	const calls = spawn.mock.calls.slice(start);
	expect(calls).toHaveLength(2);
	for (const [, args] of calls) {
		expect(args).not.toContain('--acp');
		expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 4)).toEqual([
			'--model',
			'hy4flash-free',
			'--effort',
			'high'
		]);
	}
});

it('HY4 Flash 免积分版五题并发时保留高档并分别执行请求', async () => {
	const provider = new WorkBuddyProvider({ executable: 'codebuddy', args: [] });
	const inputs = Array.from({ length: 5 }, () => runWithResult({ subtype: 'success', result: '{"ok":true}' }));
	const start = spawn.mock.calls.length;
	await Promise.all(inputs.map(() => provider.check('hy4flash-free', 'high')));
	const calls = spawn.mock.calls.slice(start);
	expect(calls).toHaveLength(5);
	expect(new Set(calls.map(([, , options]) => options.cwd)).size).toBe(5);
	for (const [, args] of calls) {
		expect(args[args.indexOf('--model') + 1]).toBe('hy4flash-free');
		expect(args[args.indexOf('--effort') + 1]).toBe('high');
	}
});

it('免积分版的高档兼容处理不放行其他强度或同名积分版', async () => {
	runWithCatalog();
	const provider = new WorkBuddyProvider({ executable: 'codebuddy', args: [] });
	await expect(provider.check('hy4flash-free', 'max')).rejects.toMatchObject({ code: 'WORKBUDDY_EFFORT_UNAVAILABLE' });
	await expect(provider.check('hy4flash', 'high')).rejects.toMatchObject({ code: 'WORKBUDDY_EFFORT_UNAVAILABLE' });
});

it('只向本地 CLI 传入模型公布的强度，遇到不支持的档位不发送测试请求', async () => {
	runWithCatalog();
	runWithResult({ subtype: 'success', result: '{"ok":true}' });
	const provider = new WorkBuddyProvider({ executable: 'codebuddy', args: [] });
	await expect(provider.check('deepseek-v4.1-flash', 'max')).resolves.toBe(true);
	const [, args] = spawn.mock.lastCall!;
	expect(args.slice(args.indexOf('--effort'), args.indexOf('--effort') + 2)).toEqual(['--effort', 'max']);
	const count = spawn.mock.calls.length;
	await expect(provider.check('deepseek-v4.1-flash', 'medium')).rejects.toMatchObject({
		code: 'WORKBUDDY_EFFORT_UNAVAILABLE'
	});
	expect(spawn).toHaveBeenCalledTimes(count);
});
