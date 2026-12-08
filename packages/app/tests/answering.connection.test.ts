import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ANSWERING_VERSION, DEFAULT_ANSWERING_CONFIG } from '@ocs-desktop/common';
import type { RunConfig } from '@ocs-desktop/common';
import { connectAnswerProvider, getAnswerSettings } from '../src/answering/settings';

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
const credential = () => path.join(directory, 'answering', 'openai.key');

beforeEach(async () => {
	vi.resetAllMocks();
	directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-connection-test-'));
	mocks.getPath.mockReturnValue(directory);
});

afterEach(async () => {
	await fs.rm(directory, { recursive: true, force: true });
});

function queueResponse(optionId: string) {
	mocks.fetch.mockResolvedValueOnce(Response.json({ data: [{ id: 'gpt-4.1-mini' }] }));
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
	await expect(getAnswerSettings()).resolves.toEqual({ config: result.config, hasKey: true, lastConnection });
	await fs.rm(credential());
	await expect(getAnswerSettings()).resolves.toEqual({
		config: result.config,
		hasKey: false,
		lastConnection: undefined
	});
	expect(mocks.fetch).not.toHaveBeenCalled();
});

it('兼容旧版只保存智能体和模型的设置', async () => {
	const saved = { ...DEFAULT_ANSWERING_CONFIG, primaryProvider: 'workbuddy', modelId: 'hy4std' };
	mocks.getConfig.mockReturnValue({ answering: { config: saved } });
	await expect(getAnswerSettings()).resolves.toEqual({ config: saved, hasKey: false, lastConnection: undefined });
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
