import { promises as fs } from 'fs';
import { createHash } from 'crypto';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ANSWERING_VERSION, DEFAULT_ANSWERING_CONFIG } from '@ocs-desktop/common';
import type { ApiProviderId, QuestionSnapshot, RunConfig } from '@ocs-desktop/common';
import {
	connectAnswerProvider,
	getAnswerProvider,
	getAnswerSettings,
	setAnswerConfig,
	setAnswerKey
} from '../src/answering/settings';

const mocks = vi.hoisted(() => ({ getPath: vi.fn(), fetch: vi.fn(), getConfig: vi.fn(), setConfig: vi.fn() }));
vi.mock('electron', () => ({
	app: { getPath: mocks.getPath },
	net: { fetch: mocks.fetch },
	safeStorage: {
		isEncryptionAvailable: () => true,
		getSelectedStorageBackend: () => 'test',
		encryptString: (value: string) => Buffer.from(`encrypted:${value}`),
		decryptString: (data: Buffer) => data.toString().replace(/^encrypted:/, '')
	}
}));
vi.mock('../src/store', () => ({ StoreData: { get: mocks.getConfig, set: mocks.setConfig } }));
vi.mock('../src/utils/net', () => ({ NetUtils: {} }));

const config: RunConfig = { ...DEFAULT_ANSWERING_CONFIG, primaryProvider: 'openai' };
let directory: string;
const credential = (provider: ApiProviderId = 'openai') => path.join(directory, 'answering', `${provider}.key`);

beforeEach(async () => {
	vi.resetAllMocks();
	directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-connection-test-'));
	mocks.getPath.mockReturnValue(directory);
});

afterEach(async () => {
	await fs.rm(directory, { recursive: true, force: true });
});

function queueAnswer(optionId: string) {
	mocks.fetch.mockResolvedValueOnce(
		Response.json({
			status: 'completed',
			output: [
				{
					type: 'message',
					role: 'assistant',
					content: [
						{
							type: 'output_text',
							text: JSON.stringify({
								schemaVersion: ANSWERING_VERSION,
								questionId: 'connection-test',
								kind: 'single',
								status: 'answered',
								rationale: '',
								answer: { optionId },
								abstainReason: null
							})
						}
					]
				}
			]
		})
	);
}

function queueResponse(optionId: string) {
	mocks.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: 'gpt-4.1-mini' }] }));
	queueAnswer(optionId);
}

it('通过真实答题响应解析验证模型，再写入密钥和已选设置', async () => {
	queueResponse('A');
	const key = 'test-key-valid-length';
	const result = await connectAnswerProvider(config, key);
	expect(result.config.modelId).toBe('gpt-4.1-mini');
	expect(mocks.fetch.mock.calls.map(([url]) => url)).toEqual([
		'https://api.openai.com/v1/models',
		'https://api.openai.com/v1/responses'
	]);
	const request = JSON.parse(mocks.fetch.mock.calls[1][1].body);
	expect(request).toMatchObject({ model: 'gpt-4.1-mini', store: false });
	expect(request.input[0].content[0].text).toContain('connection-test');
	expect(await fs.readFile(credential(), 'utf8')).toBe(`encrypted:${key}`);
	const lastConnection = { config: result.config, models: result.models };
	expect(mocks.setConfig).toHaveBeenCalledExactlyOnceWith('answering', { config: result.config, lastConnection });

	mocks.getConfig.mockReturnValue({ answering: JSON.parse(JSON.stringify(mocks.setConfig.mock.calls[0][1])) });
	mocks.fetch.mockClear();
	await expect(getAnswerSettings()).resolves.toEqual({
		config: result.config,
		hasKey: true,
		hasDeepSeekKey: false,
		lastConnection
	});
	await fs.rm(credential());
	await expect(getAnswerSettings()).resolves.toEqual({
		config: result.config,
		hasKey: false,
		hasDeepSeekKey: false,
		lastConnection: undefined
	});
	expect(mocks.fetch).not.toHaveBeenCalled();
});

it('首次打开时听力题跟随全局审核与提交设置', async () => {
	mocks.getConfig.mockReturnValue({});
	const { config } = await getAnswerSettings();
	expect(config.listeningManualReview).toBe(config.manualReview);
	expect(config.listeningSubmitPolicy).toBe(config.submitPolicy);
});

it('迁移已有的听力设置，保存后保留与全局暂时相同的独立提交选项', async () => {
	const previous: RunConfig = {
		...DEFAULT_ANSWERING_CONFIG,
		primaryProvider: 'workbuddy',
		modelId: 'hy4std',
		submitPolicy: 'auto',
		listeningSubmitPolicy: 'manual',
		listeningManualReview: false,
		preserveAnswers: false
	};
	mocks.getConfig.mockReturnValue({ answering: { config: previous } });
	expect((await getAnswerSettings()).config).toEqual(previous);
	const next: RunConfig = {
		...previous,
		submitPolicy: 'manual',
		independentListeningReview: false,
		independentListeningSubmit: true
	};
	setAnswerConfig(next);
	expect(mocks.setConfig).toHaveBeenCalledExactlyOnceWith('answering.config', next);
	mocks.getConfig.mockReturnValue({ answering: { config: JSON.parse(JSON.stringify(next)) } });
	expect((await getAnswerSettings()).config).toEqual(next);
});

it('升级前已开自动提交的配置保留原连接，听力仍默认人工确认和人工提交', async () => {
	const saved = { ...DEFAULT_ANSWERING_CONFIG, primaryProvider: 'workbuddy', modelId: 'hy4std', submitPolicy: 'auto' };
	const old = { ...saved, listeningManualReview: undefined, listeningSubmitPolicy: undefined };
	const config = JSON.parse(JSON.stringify(old));
	mocks.getConfig.mockReturnValue({ answering: { config, lastConnection: { config, models: [] } } });
	const result = await getAnswerSettings();
	expect(result.config).toEqual({ ...saved, listeningManualReview: true, listeningSubmitPolicy: 'manual' });
	expect(result.lastConnection?.config).toEqual(result.config);
});

it('兼容旧版只保存智能体和模型的设置', async () => {
	const saved = { ...DEFAULT_ANSWERING_CONFIG, primaryProvider: 'workbuddy', modelId: 'hy4std' };
	mocks.getConfig.mockReturnValue({ answering: { config: saved } });
	await expect(getAnswerSettings()).resolves.toEqual({
		config: saved,
		hasKey: false,
		hasDeepSeekKey: false,
		lastConnection: undefined
	});
	expect(mocks.fetch).not.toHaveBeenCalled();
	expect(mocks.setConfig).not.toHaveBeenCalled();
});

it('测试答案错误时保留已存密钥和设置', async () => {
	await fs.mkdir(path.dirname(credential()));
	await fs.writeFile(credential(), 'encrypted:test-previous-key');
	queueResponse('B');
	await expect(connectAnswerProvider(config, 'test-key-replacement')).rejects.toMatchObject({
		code: 'PROVIDER_BAD_OUTPUT'
	});
	expect(await fs.readFile(credential(), 'utf8')).toBe('encrypted:test-previous-key');
	expect(mocks.setConfig).not.toHaveBeenCalled();
});

const deepSeekConfig: RunConfig = { ...config, primaryProvider: 'deepseek' };

it('连接 DeepSeek 后可复用独立密钥，移除时保留 OpenAI 密钥', async () => {
	const openAIKey = 'test-openai-key-valid';
	const deepSeekKey = 'test-deepseek-key-valid';
	await setAnswerKey(openAIKey);
	mocks.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }] }));
	queueAnswer('A');
	const result = await connectAnswerProvider(deepSeekConfig, deepSeekKey);
	expect(result.config.modelId).toBe('deepseek-flash');
	expect(result.models.map(({ id }) => id)).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
	expect(mocks.fetch.mock.calls.map(([url, request]) => [url, request.headers.Authorization])).toEqual([
		['https://api.deepseek.com/models', `Bearer ${deepSeekKey}`],
		['https://api.deepseek.com/responses', `Bearer ${deepSeekKey}`]
	]);
	const request = JSON.parse(mocks.fetch.mock.calls[1][1].body);
	expect(request).toMatchObject({
		model: 'deepseek-flash',
		input: [{ type: 'message', role: 'user' }],
		text: { format: { type: 'json_schema', name: 'answer_v1' } }
	});
	expect(request).not.toHaveProperty('store');
	expect(request.text.format).not.toHaveProperty('strict');
	expect(await fs.readFile(credential('deepseek'), 'utf8')).toBe(`encrypted:${deepSeekKey}`);

	mocks.getConfig.mockReturnValue({ answering: mocks.setConfig.mock.calls[0][1] });
	await expect(getAnswerSettings()).resolves.toMatchObject({
		hasKey: true,
		hasDeepSeekKey: true,
		lastConnection: { config: result.config }
	});
	const provider = await getAnswerProvider('deepseek');
	const data = 'iVBORw0KGgo=';
	const bytes = Buffer.from(data, 'base64');
	const attachment = { attachmentId: 'q-image', scope: 'stem', mime: 'image/png' } as const;
	const question: QuestionSnapshot = {
		questionId: 'connection-test',
		kind: 'single',
		stem: '参照题图',
		options: [{ id: 'A', text: '正确', attachmentIds: [] }],
		blanks: 0,
		attachments: [{ ...attachment, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }],
		fingerprint: 'connection-test',
		existingAnswer: false
	};
	const signal = new AbortController().signal;
	const images = [{ ...attachment, data }];
	await expect(provider.answer('deepseek-v4-pro', question, images, signal)).rejects.toMatchObject({
		code: 'QUESTION_UNSUPPORTED'
	});
	expect(mocks.fetch).toHaveBeenCalledTimes(2);
	queueAnswer('A');
	const { result: answer } = await provider.answer('deepseek-flash', question, images, signal, 'low');
	expect(answer).toMatchObject({ status: 'answered', answer: { optionId: 'A' } });
	const imageRequest = mocks.fetch.mock.calls[2][1];
	expect(imageRequest.headers.Authorization).toBe(`Bearer ${deepSeekKey}`);
	expect(JSON.parse(imageRequest.body)).toMatchObject({
		reasoning: { effort: 'low' },
		input: [
			{
				content: expect.arrayContaining([
					{ type: 'input_image', detail: 'auto', image_url: `data:image/png;base64,${data}` }
				])
			}
		]
	});

	await setAnswerKey('', 'deepseek');
	expect(await fs.readFile(credential(), 'utf8')).toBe(`encrypted:${openAIKey}`);
	await expect(getAnswerSettings()).resolves.toMatchObject({
		hasKey: true,
		hasDeepSeekKey: false,
		lastConnection: undefined
	});
});

it('DeepSeek 余额不足时反馈额度错误且不保存密钥', async () => {
	mocks.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: 'deepseek-flash' }] }));
	mocks.fetch.mockResolvedValueOnce(Response.json({ error: { message: 'Insufficient Balance' } }, { status: 402 }));
	await expect(connectAnswerProvider(deepSeekConfig, 'test-deepseek-key-valid')).rejects.toMatchObject({
		code: 'PROVIDER_QUOTA'
	});
	await expect(fs.stat(credential('deepseek'))).rejects.toMatchObject({ code: 'ENOENT' });
});
