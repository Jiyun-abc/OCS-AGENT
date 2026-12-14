import { spawn } from 'child_process';
import type { ChildProcessWithoutNullStreams } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { createInterface } from 'readline';
import { isRecord, WORKBUDDY_REASONING_EFFORTS, workBuddyModelEfforts } from '@ocs-desktop/common';
import type { ReasoningEffort, WorkBuddyModel } from '@ocs-desktop/common';
import { AnsweringError } from './errors';
import type { ModelUsage } from './errors';
import { StructuredAnswerProvider } from './openai';
import type { StructuredPrompt } from './openai';

interface WorkBuddyCommand {
	executable: string;
	args: string[];
}

const profile = path.join(os.homedir(), '.ocs-workbuddy-code');
const npmPackage = '@tencent-ai/codebuddy-code';
const modelId = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/;
const loginRequired =
	/auth(?:entication)? required|not logged in|login required|please (?:log in|login|use \/login)|未登录|请先登录/i;
const isFile = (file: string) =>
	fs.stat(file).then(
		(stat) => stat.isFile(),
		() => false
	);

export async function findWorkBuddy(): Promise<WorkBuddyCommand> {
	const windows = process.platform === 'win32';
	const entries = (process.env.PATH ?? '').split(path.delimiter).filter((entry) => path.isAbsolute(entry));
	const npmBin = process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : undefined;
	for (const dir of new Set([...(windows && npmBin ? [npmBin] : []), ...entries])) {
		const binary = path.join(dir, windows ? 'codebuddy.exe' : 'codebuddy');
		if (await isFile(binary)) return { executable: binary, args: [] };
		if (!windows) continue;
		// npm 的 .cmd 包装器需要 shell。直接用 Node 执行官方包的入口。
		const script = path.join(dir, 'node_modules', npmPackage, 'bin', 'codebuddy');
		if (!(await isFile(script))) continue;
		for (const nodeDir of [dir, ...entries]) {
			const node = path.join(nodeDir, 'node.exe');
			if (await isFile(node)) return { executable: node, args: [script] };
		}
	}
	// 从桌面启动的 OCS 可能尚未继承官方安装器更新后的 PATH。
	const nativeDir = windows
		? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'codebuddy', 'bin')
		: path.join(os.homedir(), '.local', 'bin');
	const executable = path.join(nativeDir, windows ? 'codebuddy.exe' : 'codebuddy');
	if (await isFile(executable)) return { executable, args: [] };
	throw new AnsweringError('WORKBUDDY_NOT_FOUND');
}

export function workBuddyEnvironment() {
	const retained = [
		'PATH',
		'SYSTEMROOT',
		'SYSTEMDRIVE',
		'WINDIR',
		'COMSPEC',
		'PATHEXT',
		'USERPROFILE',
		'HOME',
		'APPDATA',
		'LOCALAPPDATA',
		'TEMP',
		'TMP',
		'TMPDIR',
		'LANG',
		'LC_ALL',
		'HTTP_PROXY',
		'HTTPS_PROXY',
		'NO_PROXY',
		'NODE_EXTRA_CA_CERTS'
	];
	return {
		...Object.fromEntries(Object.entries(process.env).filter(([key]) => retained.includes(key.toUpperCase()))),
		CODEBUDDY_CONFIG_DIR: profile,
		CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS: '1',
		NO_COLOR: '1'
	};
}

function runCli(
	command: WorkBuddyCommand,
	flags: string[],
	input: string | ((child: ChildProcessWithoutNullStreams, stop: () => void) => void),
	cwd: string,
	signal: AbortSignal,
	timeout = 180000
) {
	return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
		const child = spawn(command.executable, [...command.args, ...flags], {
			cwd,
			env: workBuddyEnvironment(),
			windowsHide: true,
			timeout,
			signal
		});
		let stdout = '';
		let stderr = '';
		let overflow = false;
		let stopped = false;
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
			if (overflow) return;
			stdout += chunk;
			if (stdout.length > 4 * 1024 * 1024) {
				overflow = true;
				child.kill();
			}
		});
		child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
			stderr = (stderr + chunk).slice(-16000);
		});
		child.stdin.on('error', () => {});
		child.once('error', () => {});
		// 等待进程和管道关闭后再清理临时目录。
		child.once('close', (code, exitSignal) => {
			if (signal.aborted || (!stopped && !overflow && exitSignal === 'SIGTERM'))
				reject(new AnsweringError('PROVIDER_TIMEOUT'));
			else if (overflow) reject(new AnsweringError('PROVIDER_BAD_OUTPUT'));
			else resolve({ code, stdout, stderr });
		});
		if (typeof input === 'string') child.stdin.end(input);
		else
			input(child, () => {
				stopped = true;
				child.kill();
			});
	});
}

function readCliEvent(line: string) {
	if (!line.startsWith('{')) return;
	try {
		const event: unknown = JSON.parse(line);
		if (isRecord(event)) return event;
	} catch {
		// 启动诊断不一定采用 JSONL。
	}
}

const acpFlags = [
	'--acp',
	'--tools=',
	'--strict-mcp-config',
	'--no-session-persistence',
	'--setting-sources',
	'project,local'
];
const acpInitialize = {
	protocolVersion: 1,
	clientCapabilities: {},
	clientInfo: { name: 'OCS Desktop', version: '1.0.0' }
};

function sendAcp(child: ChildProcessWithoutNullStreams, id: number, method: string, params: object) {
	child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
}

function workBuddyLoginUrl(value: unknown) {
	if (typeof value !== 'string' || value.length >= 8192) return;
	try {
		const url = new URL(value);
		if (!url.username && !url.password && url.origin === 'https://copilot.tencent.com' && url.pathname === '/login') {
			return url.href;
		}
	} catch {
		// ACP 返回无效授权地址时，不启动浏览器。
	}
}

export async function authorizeWorkBuddy(
	cli: WorkBuddyCommand,
	openBrowser: (url: string) => Promise<void>,
	signal: AbortSignal
) {
	const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-workbuddy-auth-'));
	try {
		let requested = false;
		let authorized = false;
		let opening: Promise<boolean> | undefined;
		await runCli(
			cli,
			acpFlags,
			(child, stop) => {
				const lines = createInterface({ input: child.stdout });
				const finish = () => {
					lines.close();
					stop();
				};
				lines.on('line', (line) => {
					const event = readCliEvent(line);
					if (!event || signal.aborted) return;
					if (event.id === 1 && !requested) {
						const methods = isRecord(event.result) && event.result.protocolVersion === 1 && event.result.authMethods;
						if (
							!Array.isArray(methods) ||
							!methods.some(
								(method: unknown) =>
									isRecord(method) && method.id === 'internal' && (method.type === undefined || method.type === 'agent')
							)
						)
							return finish();
						requested = true;
						sendAcp(child, 2, 'authenticate', { methodId: 'internal' });
					} else if (requested && event.id === undefined && event.method === '_codebuddy.ai/authUrl' && !opening) {
						const url = workBuddyLoginUrl(isRecord(event.params) && event.params.authUrl);
						if (!url) return finish();
						opening = openBrowser(url).then(
							() => true,
							() => {
								finish();
								return false;
							}
						);
					} else if (requested && event.id === 2) {
						authorized = !event.error && isRecord(event.result);
						finish();
					}
				});
				sendAcp(child, 1, 'initialize', acpInitialize);
			},
			cwd,
			signal,
			5 * 60 * 1000
		);
		if (!authorized || (opening && !(await opening))) throw new AnsweringError('WORKBUDDY_BROWSER_LOGIN_FAILED');
	} finally {
		await fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
	}
}

async function discoverModels(cli: WorkBuddyCommand, cwd: string): Promise<WorkBuddyModel[]> {
	const { stdout } = await runCli(
		cli,
		acpFlags,
		(child, stop) => {
			createInterface({ input: child.stdout }).on('line', (line) => {
				const event = readCliEvent(line);
				if (event?.id === 1 && isRecord(event.result)) sendAcp(child, 2, 'session/new', { cwd, mcpServers: [] });
				if (event?.id === 2 || (event?.id === 1 && event.error)) stop();
			});
			sendAcp(child, 1, 'initialize', acpInitialize);
		},
		cwd,
		AbortSignal.timeout(12000)
	);
	const reply = stdout
		.split(/\r?\n/)
		.map(readCliEvent)
		.find((event) => event?.id === 2 || (event?.id === 1 && event.error));
	const error = reply?.error;
	if (isRecord(error) && typeof error.message === 'string' && loginRequired.test(error.message)) {
		throw new AnsweringError('WORKBUDDY_LOGIN_REQUIRED');
	}
	const session = reply?.result;
	if (!isRecord(session) || !isRecord(session.models) || !Array.isArray(session.models.availableModels)) return [];
	return session.models.availableModels.flatMap((item: unknown) => {
		if (!isRecord(item) || typeof item.modelId !== 'string' || !modelId.test(item.modelId)) return [];
		const metadata: Record<string, unknown> = isRecord(item._meta) ? item._meta : {};
		const options = Array.isArray(metadata.effortOptions) ? metadata.effortOptions : [];
		const credits = typeof metadata.credits === 'string' ? metadata.credits : item.description;
		const multiplier =
			typeof credits === 'string' ? /^x(\d{1,4}(?:\.\d{1,6})?)\s+credits$/i.exec(credits)?.[1] : undefined;
		return [
			{
				id: item.modelId,
				name: typeof item.name === 'string' && item.name.length <= 150 ? item.name : item.modelId,
				...(multiplier === undefined ? {} : { creditMultiplier: Number(multiplier) }),
				efforts: WORKBUDDY_REASONING_EFFORTS.filter((value) =>
					options.some((option: unknown) => isRecord(option) && option.value === value)
				)
			}
		];
	});
}

export async function listWorkBuddyModels(cli?: WorkBuddyCommand): Promise<WorkBuddyModel[]> {
	cli ??= await findWorkBuddy();
	const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-workbuddy-'));
	try {
		const catalog = await discoverModels(cli, cwd).catch((error: unknown) => {
			if (error instanceof AnsweringError && error.code === 'WORKBUDDY_LOGIN_REQUIRED') throw error;
			return [];
		});
		if (catalog.length) return catalog;
		const { code, stdout } = await runCli(cli, ['--help'], '', cwd, AbortSignal.timeout(15000));
		if (code !== 0) throw new AnsweringError('WORKBUDDY_UNAVAILABLE');
		// 部分版本只公布当前 CLI 支持的模型，最终账号权限由测试请求验证。
		const models = /--model <model>[^\r\n]*Currently supported:\s*\(([^)]*)\)/.exec(stdout)?.[1];
		const ids = [
			...new Set(
				(models ?? '')
					.split(',')
					.map((id) => id.trim())
					.filter((id) => modelId.test(id))
			)
		];
		return ids.map((id) => ({ id, name: id, efforts: [] }));
	} finally {
		await fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
	}
}

function readTurnTotal(event: Record<string, unknown> | undefined) {
	const meta = event?._meta;
	const usage = isRecord(meta) ? meta['codebuddy.ai/turnUsage'] : undefined;
	if (isRecord(usage) && usage.version === 1 && usage.scope === 'turn' && usage.kind === 'snapshot') {
		if (isRecord(usage.total)) return usage.total;
	}
}

function readWorkBuddyUsage(
	result: Record<string, unknown> | undefined,
	events: (Record<string, unknown> | undefined)[]
): ModelUsage {
	// 每个进程只有一轮请求。终态和用量事件可能重复报告同一份累计数据。
	const total =
		readTurnTotal(result) ??
		events
			.filter((event) => event?.type === 'system' && event.subtype === 'usage_update')
			.map(readTurnTotal)
			.find(Boolean);
	const credits = total?.credits;
	const knownCredits =
		total?.creditStatus === 'known' && typeof credits === 'number' && Number.isFinite(credits) && credits >= 0
			? credits
			: undefined;
	const tokensFrom = (usage: unknown) => {
		if (!isRecord(usage)) return;
		const { input_tokens: input, output_tokens: output } = usage;
		if (
			typeof input === 'number' &&
			typeof output === 'number' &&
			input >= 0 &&
			output >= 0 &&
			Number.isSafeInteger(input) &&
			Number.isSafeInteger(output)
		)
			return input + output;
	};
	return { tokens: tokensFrom(result?.usage) ?? tokensFrom(total?.usage), credits: knownCredits };
}

function failure(stdout: string, stderr: string, usage: ModelUsage) {
	const diagnostic = (stdout.slice(-12000) + '\n' + stderr).toLowerCase();
	if (loginRequired.test(diagnostic)) return new AnsweringError('WORKBUDDY_LOGIN_REQUIRED', undefined, usage);
	if (/insufficient credits|quota exceeded|积分不足|额度不足/.test(diagnostic))
		return new AnsweringError('PROVIDER_QUOTA', undefined, usage);
	if (/unknown model|model not found|model is not available|模型不可用|找不到模型/.test(diagnostic))
		return new AnsweringError('PROVIDER_MODEL_UNAVAILABLE', undefined, usage);
	return new AnsweringError('WORKBUDDY_UNAVAILABLE', undefined, usage);
}

export class WorkBuddyProvider extends StructuredAnswerProvider {
	private readonly command: WorkBuddyCommand;
	private catalog?: Promise<WorkBuddyModel[]>;

	constructor(command: WorkBuddyCommand) {
		super();
		this.command = command;
	}

	protected async complete(prompt: StructuredPrompt, signal: AbortSignal) {
		if (typeof prompt.model !== 'string' || !modelId.test(prompt.model))
			throw new AnsweringError('PROVIDER_MODEL_UNAVAILABLE');
		// 自定义模型可走独立 API 账单。专用登录目录只允许使用官方模型目录。
		try {
			await fs.lstat(path.join(profile, 'models.json'));
			throw new AnsweringError('WORKBUDDY_CONFIG_UNSUPPORTED');
		} catch (error) {
			if (!isRecord(error) || error.code !== 'ENOENT') throw error;
		}
		const content: object[] = [{ type: 'text', text: prompt.text }];
		for (const part of prompt.images) {
			if (part.type === 'input_text') content.push({ type: 'text', text: part.text });
			else if (part.image_url) {
				const [, media, data] = /^data:(image\/(?:jpeg|png));base64,(.+)$/.exec(part.image_url) ?? [];
				if (!media || !data) throw new AnsweringError('QUESTION_UNSUPPORTED');
				content.push({ type: 'image', source: { type: 'base64', media_type: media, data } });
			}
		}
		const input = JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
		const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-workbuddy-'));
		try {
			const effort = prompt.effort;
			// 已知可用的档位直接交给 CLI，避免模型列表暂时缺项导致整批并发题被误拒。
			if (effort && !workBuddyModelEfforts(prompt.model).includes(effort)) {
				this.catalog ??= discoverModels(this.command, cwd).catch((error) => {
					// 模型目录查询可能因瞬时失败被缓存成 rejected Promise，清掉后允许下次重试。
					this.catalog = undefined;
					throw error;
				});
				const model = (await this.catalog).find(({ id }) => id === prompt.model);
				if (!model?.efforts.some((option) => option === effort))
					throw new AnsweringError('WORKBUDDY_EFFORT_UNAVAILABLE');
			}
			if (signal.aborted) throw new AnsweringError('PROVIDER_TIMEOUT');
			const flags = [
				'--print',
				'--input-format',
				'stream-json',
				'--output-format',
				'stream-json',
				'--model',
				prompt.model,
				...(effort ? ['--effort', effort] : []),
				'--agent',
				'cli',
				'--tools=',
				'--disallowedTools',
				'*',
				'--permission-mode',
				'dontAsk',
				'--strict-mcp-config',
				'--setting-sources',
				'project,local',
				'--no-session-persistence',
				'--max-turns',
				'1',
				'--system-prompt',
				prompt.instructions + '\n只输出符合该 JSON Schema 的 JSON。\n' + JSON.stringify(prompt.schema)
			];
			const { code, stdout, stderr } = await runCli(this.command, flags, input, cwd, signal);
			const events = stdout.split(/\r?\n/).map(readCliEvent).reverse();
			const result = events.find((event) => event?.type === 'result');
			const usage = readWorkBuddyUsage(result, events);
			if (code !== 0 || result?.is_error) throw failure(stdout, stderr, usage);
			if (!result || result.subtype !== 'success' || typeof result.result !== 'string')
				throw new AnsweringError('PROVIDER_BAD_OUTPUT', undefined, usage);
			try {
				return { value: JSON.parse(result.result) as unknown, ...usage };
			} catch {
				throw new AnsweringError('PROVIDER_BAD_OUTPUT', undefined, usage);
			}
		} finally {
			await fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
		}
	}

	async check(model: string, effort?: ReasoningEffort) {
		const { value } = await this.complete(
			{
				model,
				effort,
				instructions: '这是一次连接测试。请返回 {"ok":true}。',
				text: '返回连接测试结果。',
				images: [],
				schema: { type: 'object', properties: { ok: { const: true } }, required: ['ok'], additionalProperties: false },
				review: false
			},
			AbortSignal.timeout(45000)
		);
		if (!isRecord(value) || value.ok !== true) throw new AnsweringError('PROVIDER_BAD_OUTPUT');
		return true;
	}
}
