import { execFile, spawn } from 'child_process';
import type { ChildProcessWithoutNullStreams } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { createInterface } from 'readline';
import { promisify } from 'util';
import { boundedString, isRecord, REASONING_EFFORTS } from '@ocs-desktop/common';
import type { CodexStatus } from '@ocs-desktop/common';
import { AnsweringError } from './errors';
import { StructuredAnswerProvider } from './openai';
import type { StructuredPrompt } from './openai';

const args = [
	'app-server',
	'--listen',
	'stdio://',
	'-c',
	'model_provider="openai"',
	'-c',
	'web_search="disabled"',
	'--disable',
	'apps',
	'--disable',
	'shell_tool',
	'--disable',
	'memories',
	'--disable',
	'code_mode',
	'--disable',
	'multi_agent',
	'--disable',
	'multi_agent_v2'
];

export async function findCodex() {
	const win = process.platform === 'win32';
	const name = win ? 'codex.exe' : 'codex';
	const explicit = process.env.CODEX_CLIENT_BIN;
	const entries = (process.env.PATH ?? '').split(path.delimiter).filter((entry) => path.isAbsolute(entry));
	const npmBin = process.env.APPDATA && path.join(process.env.APPDATA, 'npm');
	const npmDirs = win && npmBin ? [...new Set([...entries, npmBin])] : entries;
	const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
	const npmVendor = ['vendor', triple, 'bin', name];
	const npmCodex = (dir: string) => {
		const scope = path.join(dir, 'node_modules', '@openai');
		const nativePackage = `codex-win32-${process.arch}`;
		return [
			path.join(scope, nativePackage, ...npmVendor),
			path.join(scope, 'codex', 'node_modules', '@openai', nativePackage, ...npmVendor),
			path.join(scope, 'codex', ...npmVendor),
			path.join(scope, 'codex', 'vendor', triple, 'codex', name)
		];
	};
	const locations = [
		...(explicit && path.isAbsolute(explicit) ? [explicit] : []),
		...entries.map((entry) => path.join(entry, name)),
		...(win ? npmDirs.flatMap(npmCodex) : [])
	];
	for (const file of locations) {
		if (win && (!file.toLowerCase().endsWith('.exe') || /[\\/]Microsoft[\\/]WindowsApps[\\/]/i.test(file))) continue;
		if (
			await fs.stat(file).then(
				(stat) => stat.isFile(),
				() => false
			)
		)
			return file;
	}
	if (win) {
		try {
			const { stdout } = await promisify(execFile)(
				'powershell.exe',
				[
					'-NoProfile',
					'-NonInteractive',
					'-Command',
					'Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation'
				],
				{ timeout: 5000, windowsHide: true }
			);
			const location = stdout.trim();
			if (path.isAbsolute(location)) {
				const file = path.join(location, 'app', 'resources', name);
				if ((await fs.stat(file)).isFile()) return file;
			}
		} catch {
			// 也支持 PATH 中单独安装的 CLI。
		}
	}
	throw new AnsweringError('CODEX_NOT_FOUND');
}

export function codexEnvironment(proxyUrl?: string) {
	// 只向官方 Codex CLI 透传运行所需的环境变量，避免把用户的其他 API Key/账号变量带进子进程。
	const allowed = new Set([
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
		'XDG_CONFIG_HOME',
		'TEMP',
		'TMP',
		'TMPDIR',
		'LANG',
		'LC_ALL',
		'HTTP_PROXY',
		'HTTPS_PROXY',
		'NO_PROXY',
		'SSL_CERT_FILE',
		'NODE_EXTRA_CA_CERTS',
		'CODEX_HOME'
	]);
	const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toUpperCase())));
	if (proxyUrl) {
		env.HTTP_PROXY = proxyUrl;
		env.HTTPS_PROXY = proxyUrl;
	}
	return env;
}

class AppServer {
	private readonly child: ChildProcessWithoutNullStreams;
	private readonly pending = new Map<number, (value: Record<string, unknown> | AnsweringError) => void>();
	private seq = 0;
	private failure?: AnsweringError;
	readonly closed: Promise<AnsweringError>;
	readonly exited: Promise<void>;
	onEvent?: (method: string, params: Record<string, unknown>) => void;

	constructor(executable: string, directory: string, signal: AbortSignal, proxyUrl?: string) {
		const env = codexEnvironment(proxyUrl);
		const permissions = [
			'-c',
			'default_permissions="ocs_answer"',
			'-c',
			`permissions.ocs_answer.filesystem={${JSON.stringify(directory.replace(/\\/g, '/'))}="read"}`,
			'-c',
			'permissions.ocs_answer.network.enabled=false'
		];
		this.child = spawn(executable, [...args, ...permissions], { cwd: directory, windowsHide: true, env });
		this.child.stderr.resume();
		this.child.stdin.on('error', () => this.fail(new AnsweringError('CODEX_UNAVAILABLE')));
		this.exited = new Promise((resolve) => this.child.once('close', () => resolve()));
		this.closed = new Promise((resolve) => {
			const abort = () => this.fail(new AnsweringError('PROVIDER_TIMEOUT'));
			const finished = () => {
				signal.removeEventListener('abort', abort);
				this.fail(new AnsweringError('CODEX_UNAVAILABLE'));
				resolve(this.failure!);
			};
			this.child.once('error', finished);
			this.child.once('close', finished);
			signal.addEventListener('abort', abort, { once: true });
			if (signal.aborted) abort();
		});
		createInterface({ input: this.child.stdout }).on('line', (line) => this.receive(line));
	}

	private receive(line: string) {
		let message: unknown;
		try {
			message = JSON.parse(line);
		} catch {
			return;
		}
		if (!isRecord(message)) return;
		if (typeof message.method === 'string') {
			if (message.id !== undefined) {
				this.fail(new AnsweringError('CODEX_UNAVAILABLE'));
			} else if (isRecord(message.params)) this.onEvent?.(message.method, message.params);
		} else if (typeof message.id === 'number') {
			const finish = this.pending.get(message.id);
			this.pending.delete(message.id);
			finish?.(isRecord(message.result) ? message.result : new AnsweringError('CODEX_UNAVAILABLE'));
		}
	}

	private fail(error: AnsweringError) {
		if (this.failure) return;
		this.failure = error;
		for (const finish of this.pending.values()) finish(error);
		this.pending.clear();
		this.child.kill();
	}

	request(method: string, params?: object) {
		return new Promise<Record<string, unknown>>((resolve, reject) => {
			if (this.failure) return reject(this.failure);
			const id = ++this.seq;
			this.pending.set(id, (value) => (value instanceof AnsweringError ? reject(value) : resolve(value)));
			this.child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
		});
	}

	async initialize() {
		await this.request('initialize', {
			clientInfo: { name: 'ocs_desktop', title: 'OCS Desktop', version: '1.0' },
			capabilities: { experimentalApi: true }
		});
		this.child.stdin.write('{"method":"initialized"}\n');
		const { account } = await this.request('account/read', { refreshToken: false });
		if (!isRecord(account) || account.type !== 'chatgpt') throw new AnsweringError('CODEX_LOGIN_REQUIRED');
	}

	async close() {
		this.fail(new AnsweringError('CODEX_UNAVAILABLE'));
		await this.exited;
	}
}

async function usingCodex<T>(
	executable: string,
	signal: AbortSignal,
	work: (rpc: AppServer, cwd: string) => Promise<T>,
	timeout = 18000,
	proxyUrl?: string
) {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-codex-'));
	const controller = new AbortController();
	const abort = () => controller.abort();
	const timer = setTimeout(abort, timeout);
	signal.addEventListener('abort', abort, { once: true });
	if (signal.aborted) abort();
	try {
		const rpc = new AppServer(executable, directory, controller.signal, proxyUrl);
		try {
			await rpc.initialize();
			return await work(rpc, directory);
		} finally {
			await rpc.close();
		}
	} finally {
		clearTimeout(timer);
		signal.removeEventListener('abort', abort);
		await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
	}
}

export async function readCodexStatus(executable?: string, proxyUrl?: string): Promise<CodexStatus> {
	return usingCodex(
		executable ?? (await findCodex()),
		new AbortController().signal,
		async (rpc) => {
			const [list, usage] = await Promise.all([
				rpc.request('model/list', { limit: 100 }),
				rpc.request('account/rateLimits/read').catch(() => undefined)
			]);
			if (!Array.isArray(list.data)) throw new AnsweringError('PROVIDER_BAD_OUTPUT');
			const models = list.data.flatMap((item: unknown) => {
				if (!isRecord(item) || !boundedString(item.model, 150) || item.hidden === true) return [];
				if (Array.isArray(item.inputModalities) && !item.inputModalities.includes('image')) return [];
				const efforts = Array.isArray(item.supportedReasoningEfforts) ? item.supportedReasoningEfforts : [];
				return [
					{
						id: item.model,
						name: boundedString(item.displayName, 150) ? item.displayName : item.model,
						isDefault: item.isDefault === true,
						efforts: REASONING_EFFORTS.filter((effort) =>
							efforts.some((entry: unknown) => isRecord(entry) && entry.reasoningEffort === effort)
						)
					}
				];
			});
			const rateLimits = usage?.rateLimits;
			if (!isRecord(rateLimits)) return { models };
			const windows = [rateLimits.primary, rateLimits.secondary].flatMap((window) => {
				if (
					!isRecord(window) ||
					typeof window.usedPercent !== 'number' ||
					typeof window.windowDurationMins !== 'number'
				)
					return [];
				return [
					{
						durationMinutes: window.windowDurationMins,
						usedPercent: window.usedPercent,
						resetsAt: typeof window.resetsAt === 'number' ? window.resetsAt * 1000 : 0
					}
				];
			});
			return { models, limits: { blocked: Boolean(rateLimits.rateLimitReachedType), windows } };
		},
		18000,
		proxyUrl
	);
}

function turnError(turn: Record<string, unknown>) {
	const error = isRecord(turn.error) ? turn.error : {};
	const detail = error.codexErrorInfo;
	if (detail === 'usageLimitExceeded') return 'CODEX_LIMIT_REACHED';
	// 仅对明确的额度错误分类，原始消息可能含题目或路径。
	if (typeof error.message === 'string' && /usage limit|rate limit/i.test(error.message)) return 'CODEX_LIMIT_REACHED';
	return 'CODEX_UNAVAILABLE';
}

export class CodexProvider extends StructuredAnswerProvider {
	private readonly executable: string;

	constructor(executable: string, private readonly proxyUrl?: string) {
		super();
		this.executable = executable;
	}

	protected async complete(prompt: StructuredPrompt, signal: AbortSignal) {
		return usingCodex(
			this.executable,
			signal,
			async (rpc, cwd) => {
				const config = (await rpc.request('config/read', { includeLayers: false })).config;
				const servers = isRecord(config) && isRecord(config.mcp_servers) ? Object.keys(config.mcp_servers) : [];
				const { thread } = await rpc.request('thread/start', {
					model: prompt.model,
					modelProvider: 'openai',
					cwd,
					environments: [],
					approvalPolicy: 'never',
					ephemeral: true,
					baseInstructions: prompt.instructions,
					config: { mcp_servers: Object.fromEntries(servers.map((name) => [name, { enabled: false }])) }
				});
				if (!isRecord(thread) || typeof thread.id !== 'string') throw new AnsweringError('PROVIDER_BAD_OUTPUT');
				const input: object[] = [{ type: 'text', text: prompt.text }];
				for (const part of prompt.images) {
					if (part.type === 'input_text') input.push({ type: 'text', text: part.text });
					else if (part.image_url) input.push({ type: 'image', url: part.image_url });
				}
				let text = '';
				let tokens: number | undefined;
				const completed = new Promise<Record<string, unknown>>((resolve) => {
					rpc.onEvent = (method, params) => {
						if (params.threadId !== thread.id) return;
						if (method === 'item/completed' && isRecord(params.item) && params.item.type === 'agentMessage') {
							if (typeof params.item.text === 'string') text = params.item.text;
						} else if (
							method === 'thread/tokenUsage/updated' &&
							isRecord(params.tokenUsage) &&
							isRecord(params.tokenUsage.total)
						) {
							const n = params.tokenUsage.total.totalTokens;
							if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) tokens = n;
						} else if (method === 'turn/completed' && isRecord(params.turn)) resolve(params.turn);
					};
				});
				await rpc.request('turn/start', {
					threadId: thread.id,
					environments: [],
					input,
					outputSchema: prompt.schema,
					...(prompt.effort ? { effort: prompt.effort } : {})
				});
				const turn = await Promise.race([
					completed,
					rpc.closed.then((error) => {
						throw new AnsweringError(error.code, error.providerFailure, { tokens });
					})
				]);
				if (turn.status !== 'completed') throw new AnsweringError(turnError(turn), undefined, { tokens });
				try {
					if (!boundedString(text, 24000)) throw new Error();
					return { value: JSON.parse(text) as unknown, tokens };
				} catch {
					throw new AnsweringError('PROVIDER_BAD_OUTPUT', undefined, { tokens });
				}
			},
			180000,
			this.proxyUrl
		);
	}
}
