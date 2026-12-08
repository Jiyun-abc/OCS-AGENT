import { execFile, spawn } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { boundedString, isRecord, TRAE_DEFAULT_MODEL } from '@ocs-desktop/common';
import { AnsweringError } from './errors';
import { StructuredAnswerProvider } from './openai';
import type { StructuredPrompt } from './openai';

const isFile = async (file: string) => (await fs.stat(file).catch(() => undefined))?.isFile() === true;
const traeHome = () => path.join(os.homedir(), '.ocs-trae-code');

async function hasWindowsTraeEditor() {
	const root = process.env.SystemRoot;
	if (!root || !path.isAbsolute(root)) return false;
	const registry = path.join(root, 'System32', 'reg.exe');
	for (const protocol of ['trae-cn', 'trae']) {
		const output = await promisify(execFile)(
			registry,
			['query', `HKCU\\Software\\Classes\\${protocol}\\shell\\open\\command`, '/ve'],
			{ windowsHide: true, timeout: 2000, maxBuffer: 8192 }
		).catch(() => undefined);
		const editor = output?.stdout.match(/\bREG_SZ\s+"([^"\r\n]+[\\/]Trae(?: CN)?\.exe)"/i)?.[1];
		if (editor && path.isAbsolute(editor) && (await isFile(editor))) return true;
	}
	return false;
}

export async function findTrae() {
	const windows = process.platform === 'win32';
	const directories = (process.env.PATH ?? '').split(path.delimiter).map((entry) => entry.trim().replace(/^"|"$/g, ''));
	if (windows) {
		const { LOCALAPPDATA, TRAECLI_INSTALL_DIR, TRAECLI_STATE_DIR } = process.env;
		if (TRAECLI_INSTALL_DIR) directories.unshift(TRAECLI_INSTALL_DIR);
		if (TRAECLI_STATE_DIR && path.isAbsolute(TRAECLI_STATE_DIR))
			directories.push(path.join(TRAECLI_STATE_DIR, 'current'));
		if (LOCALAPPDATA && path.isAbsolute(LOCALAPPDATA)) {
			directories.push(
				path.join(LOCALAPPDATA, 'Programs', 'TraeCLI', 'bin'),
				path.join(LOCALAPPDATA, 'TraeCLI', 'current')
			);
		}
	} else {
		directories.push(path.join(os.homedir(), '.local', 'bin'));
	}
	const names = windows ? ['traecli.exe', 'traex.exe'] : ['traecli', 'traex'];
	for (const directory of new Set(directories)) {
		if (!path.isAbsolute(directory)) continue;
		for (const name of names) {
			const file = path.join(directory, name);
			if (await isFile(file)) return file;
		}
	}
	if (windows && (await hasWindowsTraeEditor())) throw new AnsweringError('TRAE_EDITOR_ONLY');
	throw new AnsweringError('TRAE_NOT_FOUND');
}

export async function traeLoginCommand() {
	const executable = await findTrae();
	if (process.platform === 'win32') {
		const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;
		return `$env:TRAE_HOME = ${quote(traeHome())}; & ${quote(executable)} login`;
	}
	const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
	return `TRAE_HOME=${quote(traeHome())} ${quote(executable)} login`;
}

export function traeEnvironment() {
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
		'XDG_RUNTIME_DIR',
		'DBUS_SESSION_BUS_ADDRESS',
		'TEMP',
		'TMP',
		'TMPDIR',
		'LANG',
		'LC_ALL',
		'HTTP_PROXY',
		'HTTPS_PROXY',
		'NO_PROXY',
		'SSL_CERT_FILE'
	]);
	return {
		...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toUpperCase()))),
		TRAE_HOME: traeHome()
	};
}

function runTrae(executable: string, args: string[], prompt: string, cwd: string, signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		const child = spawn(executable, args, { cwd, env: traeEnvironment(), windowsHide: true, signal, timeout: 180000 });
		let diagnostic = '';
		for (const stream of [child.stdout, child.stderr]) {
			stream.setEncoding('utf8').on('data', (chunk: string) => {
				diagnostic = (diagnostic + chunk).slice(-16000);
			});
		}
		child.stdin.on('error', () => {});
		child.on('error', () => {});
		child.once('close', (code, exitSignal) => {
			if (signal.aborted || exitSignal === 'SIGTERM') reject(new AnsweringError('PROVIDER_TIMEOUT'));
			else if (code === 0) resolve();
			else if (
				/not logged in|login required|authentication (?:required|failed)|unauthorized|未登录|请先登录/i.test(diagnostic)
			)
				reject(new AnsweringError('TRAE_LOGIN_REQUIRED'));
			else if (/insufficient (?:credits|balance)|quota exceeded|额度不足|积分不足/i.test(diagnostic))
				reject(new AnsweringError('PROVIDER_QUOTA'));
			else if (/unknown model|model (?:not found|not available)|模型不可用/i.test(diagnostic))
				reject(new AnsweringError('PROVIDER_MODEL_UNAVAILABLE'));
			else reject(new AnsweringError('TRAE_UNAVAILABLE'));
		});
		child.stdin.end(prompt);
	});
}

export class TraeProvider extends StructuredAnswerProvider {
	private login?: Promise<void>;

	constructor(private readonly executable: string) {
		super();
	}

	protected async complete(prompt: StructuredPrompt, signal: AbortSignal) {
		if (!/^[\w.:/-]{1,150}$/.test(prompt.model)) throw new AnsweringError('PROVIDER_MODEL_UNAVAILABLE');
		const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-trae-'));
		try {
			await fs.mkdir(traeHome(), { recursive: true });
			this.login ??= runTrae(this.executable, ['login', 'status'], '', cwd, AbortSignal.timeout(10000)).catch(
				(error) => {
					// 登录检查失败可能只是瞬时超时，清掉缓存让后续请求可以重试。
					this.login = undefined;
					throw error;
				}
			);
			await this.login;
			const schema = path.join(cwd, 'schema.json');
			const output = path.join(cwd, 'response.json');
			await fs.writeFile(schema, JSON.stringify(prompt.schema));
			const args = [
				'--ask-for-approval',
				'never',
				'exec',
				'--sandbox',
				'read-only',
				'--ignore-user-config',
				'--ignore-rules',
				'--disable',
				'shell_tool',
				'--disable',
				'hooks',
				'--disable',
				'plugins',
				'--ephemeral',
				'--skip-git-repo-check',
				'--color',
				'never',
				'--output-schema',
				schema,
				'--output-last-message',
				output
			];
			if (prompt.model !== TRAE_DEFAULT_MODEL) args.push(`--model=${prompt.model}`);
			const text = [prompt.instructions, prompt.text];
			for (const [index, part] of prompt.images.entries()) {
				if (part.type === 'input_text' && part.text) text.push(part.text);
				if (part.type !== 'input_image') continue;
				const [, format, data] = /^data:image\/(png|jpeg);base64,(.+)$/.exec(part.image_url ?? '') ?? [];
				if (!format || !data) throw new AnsweringError('QUESTION_IMAGE_UNAVAILABLE');
				const image = path.join(cwd, `image-${index}.${format}`);
				await fs.writeFile(image, Buffer.from(data, 'base64'));
				args.push('--image', image);
			}
			await runTrae(this.executable, [...args, '-'], text.join('\n\n'), cwd, signal);
			try {
				if ((await fs.stat(output)).size > 32768) throw new Error();
				const raw = await fs.readFile(output, 'utf8');
				if (!boundedString(raw, 32768)) throw new Error();
				const value: unknown = JSON.parse(raw);
				if (!isRecord(value)) throw new Error();
				return { value };
			} catch {
				throw new AnsweringError('PROVIDER_BAD_OUTPUT');
			}
		} finally {
			await fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
		}
	}
}
