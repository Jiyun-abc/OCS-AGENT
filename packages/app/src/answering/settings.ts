import { app, net, safeStorage, shell } from 'electron';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import {
	DEFAULT_ANSWERING_CONFIG,
	DEEPSEEK_ANSWER_MODELS,
	OPENAI_ANSWER_MODELS,
	TRAE_DEFAULT_MODEL,
	deepSeekEffortsForModel,
	isApiProvider,
	isCliProvider,
	isConnectableProvider,
	isRecord,
	reasoningEffortsForModel,
	validRunConfig
} from '@ocs-desktop/common';
import type {
	AnswerConnection,
	ApiProviderId,
	CliProviderId,
	CodexStatus,
	ProviderId,
	RunConfig
} from '@ocs-desktop/common';
import { StoreData } from '../store';
import { NetUtils } from '../utils/net';
import { AnsweringError } from './errors';
import { DeepSeekProvider, OpenAIProvider } from './openai';
import { CodexProvider, codexEnvironment, findCodex, readCodexStatus as queryCodexStatus } from './codex';
import {
	authorizeWorkBuddy,
	findWorkBuddy,
	listWorkBuddyModels,
	workBuddyEnvironment,
	WorkBuddyProvider
} from './workbuddy';
import { findTrae, traeEnvironment, TraeProvider } from './trae';
import { launchLoginWindow } from './login-window';
export { traeLoginCommand } from './trae';

const validKey = (value: unknown): value is string =>
	typeof value === 'string' && /^[A-Za-z0-9_-]{16,1024}$/.test(value);

function credentialPath(provider: ApiProviderId) {
	return path.join(app.getPath('userData'), 'answering', `${provider}.key`);
}

function restoreConfig(saved: unknown) {
	if (!isRecord(saved)) return;
	// 旧版没有独立的听力设置，升级时保留原来的逐题确认和人工提交。
	const { listeningManualReview, listeningSubmitPolicy } = DEFAULT_ANSWERING_CONFIG;
	const config = { listeningManualReview, listeningSubmitPolicy, ...saved };
	if (validRunConfig(config)) return config;
}

export function getAnswerConfig(): RunConfig {
	const saved = StoreData.get().answering?.config;
	if (!saved) {
		// 首次配置时所有题型跟随全局。已有配置仍按原值恢复。
		return { ...DEFAULT_ANSWERING_CONFIG, listeningManualReview: DEFAULT_ANSWERING_CONFIG.manualReview };
	}
	return restoreConfig(saved) ?? { ...DEFAULT_ANSWERING_CONFIG };
}

export function setAnswerConfig(config: RunConfig) {
	if (!validRunConfig(config)) throw new AnsweringError('INVALID_CONFIG');
	StoreData.set('answering.config', config);
	return config;
}

export async function getAnswerSettings() {
	const [hasKey, hasDeepSeekKey] = await Promise.all([hasAnswerKey(), hasAnswerKey('deepseek')]);
	const lastConnection = StoreData.get().answering?.lastConnection;
	const config = restoreConfig(lastConnection?.config);
	const restorable =
		lastConnection &&
		config &&
		Array.isArray(lastConnection.models) &&
		(lastConnection.config.primaryProvider !== 'openai' || hasKey) &&
		(lastConnection.config.primaryProvider !== 'deepseek' || hasDeepSeekKey);
	return {
		config: getAnswerConfig(),
		hasKey,
		hasDeepSeekKey,
		lastConnection: restorable ? { ...lastConnection, config } : undefined
	};
}

function hasSecureStorage() {
	return (
		safeStorage.isEncryptionAvailable() &&
		(process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
	);
}

export async function hasAnswerKey(provider: ApiProviderId = 'openai') {
	try {
		await fs.access(credentialPath(provider));
		return true;
	} catch {
		return false;
	}
}

export async function setAnswerKey(apiKey: string, provider: ApiProviderId = 'openai') {
	if (apiKey !== '' && !validKey(apiKey)) {
		throw new AnsweringError('INVALID_CONFIG');
	}
	const filename = credentialPath(provider);
	if (apiKey === '') {
		await fs.rm(filename, { force: true });
		return false;
	}
	if (!hasSecureStorage()) throw new AnsweringError('PROVIDER_UNAUTHORIZED');
	const temporary = filename + '.' + randomUUID() + '.tmp';
	try {
		await fs.mkdir(path.dirname(filename), { recursive: true });
		await fs.writeFile(temporary, safeStorage.encryptString(apiKey), { mode: 0o600, flag: 'wx' });
		await fs.rename(temporary, filename);
		return true;
	} finally {
		await fs.rm(temporary, { force: true }).catch(() => {});
	}
}

async function getApiProvider(provider: ApiProviderId, key?: string) {
	if (!hasSecureStorage()) throw new AnsweringError('PROVIDER_UNAUTHORIZED');
	try {
		if (key === undefined) {
			const filename = credentialPath(provider);
			if ((await fs.stat(filename)).size > 16384) throw new Error();
			key = safeStorage.decryptString(await fs.readFile(filename));
		}
		if (!validKey(key)) throw new Error();
		const Provider = provider === 'deepseek' ? DeepSeekProvider : OpenAIProvider;
		return new Provider(key, (url, init) => net.fetch(url as string, init));
	} catch {
		throw new AnsweringError('PROVIDER_UNAUTHORIZED');
	}
}

async function codexConnection() {
	// 独立 Codex CLI 不读取 Electron 的系统代理设置。
	const [executable, proxy] = await Promise.all([findCodex(), NetUtils.resolveProxy('https://chatgpt.com/')]);
	const proxyUrl = proxy && proxy.source !== 'env' ? `http://${proxy.host}:${proxy.port}` : undefined;
	return { executable, proxyUrl };
}

let workBuddyLogin: { controller: AbortController; result: Promise<boolean> } | undefined;

export function launchWorkBuddyBrowserLogin() {
	if (workBuddyLogin) return workBuddyLogin.result;
	const controller = new AbortController();
	const result = findWorkBuddy()
		.then((cli) => authorizeWorkBuddy(cli, (url) => shell.openExternal(url), controller.signal))
		.then(() => !controller.signal.aborted)
		.catch((error: unknown) => {
			if (controller.signal.aborted) return false;
			if (error instanceof AnsweringError && error.code === 'PROVIDER_TIMEOUT') {
				throw new AnsweringError('WORKBUDDY_BROWSER_LOGIN_FAILED');
			}
			throw error;
		})
		.finally(() => {
			workBuddyLogin = undefined;
		});
	workBuddyLogin = { controller, result };
	return result;
}

export function cancelWorkBuddyBrowserLogin() {
	workBuddyLogin?.controller.abort();
}

export function launchProviderLogin(provider: CliProviderId) {
	if (!isCliProvider(provider)) throw new AnsweringError('INVALID_CONFIG');
	return launchLoginWindow(provider, async () => {
		if (provider === 'codex') {
			const { executable, proxyUrl } = await codexConnection();
			return { executable, args: ['login'], env: codexEnvironment(proxyUrl) };
		}
		if (provider === 'workbuddy') {
			const command = await findWorkBuddy();
			const env = workBuddyEnvironment();
			await fs.mkdir(env.CODEBUDDY_CONFIG_DIR, { recursive: true });
			// CodeBuddy 在未登录时启动交互式 CLI 即可进入登录方式选择。
			return { ...command, env, cwd: env.CODEBUDDY_CONFIG_DIR };
		}
		const executable = await findTrae();
		const env = traeEnvironment();
		await fs.mkdir(env.TRAE_HOME, { recursive: true });
		return { executable, args: ['login'], env };
	});
}

export async function getAnswerProvider(id: ProviderId | null) {
	if (id === 'codex') {
		const { executable, proxyUrl } = await codexConnection();
		return new CodexProvider(executable, proxyUrl);
	}
	if (id === 'workbuddy') return new WorkBuddyProvider(await findWorkBuddy());
	if (id === 'trae') return new TraeProvider(await findTrae());
	if (isApiProvider(id)) return getApiProvider(id);
	throw new AnsweringError('INVALID_CONFIG');
}

let connecting = false;

export async function connectAnswerProvider(config: RunConfig, apiKey = ''): Promise<AnswerConnection> {
	if (!validRunConfig(config) || !isConnectableProvider(config.primaryProvider))
		throw new AnsweringError('INVALID_CONFIG');
	if (apiKey !== '' && (!isApiProvider(config.primaryProvider) || !validKey(apiKey)))
		throw new AnsweringError('INVALID_CONFIG');
	if (connecting) throw new AnsweringError('COMMAND_INVALID');
	connecting = true;
	try {
		const id = config.primaryProvider;
		const signal = AbortSignal.timeout(90000);
		let codex: CodexStatus | undefined;
		let models: AnswerConnection['models'];
		let provider: Awaited<ReturnType<typeof getAnswerProvider>>;
		if (id === 'codex') {
			const { executable, proxyUrl } = await codexConnection();
			codex = await queryCodexStatus(executable, proxyUrl);
			if (codex.limits?.blocked) throw new AnsweringError('CODEX_LIMIT_REACHED');
			models = [...codex.models].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
			provider = new CodexProvider(executable, proxyUrl);
		} else if (id === 'workbuddy') {
			const cli = await findWorkBuddy();
			models = await listWorkBuddyModels(cli);
			provider = new WorkBuddyProvider(cli);
		} else if (isApiProvider(id)) {
			const api = await getApiProvider(id, apiKey || undefined);
			const ids: string[] = await api.listModels(signal).catch((error: unknown) => {
				if (
					id === 'openai' &&
					config.modelId &&
					error instanceof AnsweringError &&
					error.code === 'PROVIDER_ACCESS_DENIED'
				)
					return [];
				throw error;
			});
			const choices: readonly string[] = id === 'deepseek' ? DEEPSEEK_ANSWER_MODELS : OPENAI_ANSWER_MODELS;
			const effortsFor = id === 'deepseek' ? deepSeekEffortsForModel : reasoningEffortsForModel;
			models = choices
				.filter((model) => ids.includes(model))
				.map((model) => ({
					id: model,
					name: model,
					efforts: [...effortsFor(model)]
				}));
			provider = api;
		} else {
			models = [{ id: TRAE_DEFAULT_MODEL, name: 'TRAE 默认模型', efforts: [] }];
			provider = await getAnswerProvider(id);
		}

		const modelId = config.modelId || models[0]?.id;
		if (!modelId) throw new AnsweringError('PROVIDER_MODEL_UNAVAILABLE');
		const next = { ...config, modelId };
		if (!validRunConfig(next)) throw new AnsweringError('INVALID_CONFIG');
		const probe = async (model: string, effort: RunConfig['reasoningEffort']) => {
			const { result } = await provider.answer(
				model,
				{
					questionId: 'connection-test',
					kind: 'single',
					stem: '连接测试。请选择写有 OK 的选项。',
					options: [
						{ id: 'A', text: 'OK', attachmentIds: [] },
						{ id: 'B', text: '其他', attachmentIds: [] }
					],
					blanks: 0,
					attachments: [],
					fingerprint: 'connection-test',
					existingAnswer: false
				},
				[],
				signal,
				effort
			);
			if (result.status !== 'answered' || !('optionId' in result.answer) || result.answer.optionId !== 'A') {
				throw new AnsweringError('PROVIDER_BAD_OUTPUT');
			}
		};
		await probe(modelId, config.reasoningEffort);
		if (config.reviewRounds > 0 && config.allowSameProviderReview) {
			const reviewer = config.reviewerModelId || modelId;
			if (reviewer !== modelId || config.reviewerReasoningEffort !== config.reasoningEffort) {
				await probe(reviewer, config.reviewerReasoningEffort);
			}
		}
		if (apiKey && isApiProvider(id)) await setAnswerKey(apiKey, id);
		const lastConnection = { config: next, models };
		StoreData.set('answering', { config: next, lastConnection });
		return { ...lastConnection, codex };
	} finally {
		connecting = false;
	}
}
