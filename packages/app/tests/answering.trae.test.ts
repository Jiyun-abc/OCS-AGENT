import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ANSWERING_VERSION, CLI_LOGIN_ERRORS, TRAE_DEFAULT_MODEL } from '@ocs-desktop/common';
import type { CliProviderId, QuestionSnapshot } from '@ocs-desktop/common';
import { findTrae, traeLoginCommand, TraeProvider } from '../src/answering/trae';
import { launchLoginWindow } from '../src/answering/login-window';

const mocks = vi.hoisted(() => ({ homedir: vi.fn(), spawn: vi.fn(), execFile: vi.fn() }));
vi.mock('child_process', () => ({ spawn: mocks.spawn, execFile: mocks.execFile }));
vi.mock('os', async (importOriginal) => {
	const original = await importOriginal<typeof import('os')>();
	return { ...original, default: { ...original, homedir: mocks.homedir } };
});

const question: QuestionSnapshot = {
	questionId: 'trae-check',
	kind: 'single',
	stem: '请选择标有 OK 的选项。',
	options: [{ id: 'A', text: 'OK', attachmentIds: [] }],
	blanks: 0,
	attachments: [],
	fingerprint: 'trae-check',
	existingAnswer: false
};
let directory: string;

beforeEach(async () => {
	vi.resetAllMocks();
	directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-trae-test-'));
	mocks.homedir.mockReturnValue(directory);
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await fs.rm(directory, { recursive: true, force: true });
});

it.runIf(process.platform === 'win32')('Windows 在 PATH 尚未更新时查找官方 CLI 并生成绝对路径登录命令', async () => {
	vi.stubEnv('PATH', '');
	vi.stubEnv('LOCALAPPDATA', directory);
	vi.stubEnv('TRAECLI_INSTALL_DIR', undefined);
	vi.stubEnv('TRAECLI_STATE_DIR', undefined);
	const bin = path.join(directory, 'Programs', 'TraeCLI', 'bin');
	const file = path.join(bin, 'traex.exe');
	await fs.mkdir(bin, { recursive: true });
	await fs.writeFile(file, '');
	await expect(findTrae()).resolves.toBe(file);
	await expect(traeLoginCommand()).resolves.toContain(`& '${file}' login`);
	expect(mocks.execFile).not.toHaveBeenCalled();
});

it.runIf(process.platform === 'win32')('Windows 识别安装于其他盘的编辑器并区分只有 IDE 的情况', async () => {
	vi.stubEnv('PATH', '');
	vi.stubEnv('LOCALAPPDATA', directory);
	vi.stubEnv('TRAECLI_INSTALL_DIR', undefined);
	vi.stubEnv('TRAECLI_STATE_DIR', undefined);
	const editor = path.join(directory, 'Trae CN.exe');
	await fs.writeFile(editor, '');
	mocks.execFile.mockImplementation((_file, _args, _options, finish) => {
		finish(null, { stdout: `    (Default)    REG_SZ    "${editor}" "--open-url" "%1"` });
	});
	await expect(findTrae()).rejects.toMatchObject({ code: 'TRAE_EDITOR_ONLY' });
});

it.runIf(process.platform === 'win32').each<CliProviderId>(['codex', 'workbuddy', 'trae'])(
	'%s 共用一个交互式登录窗口，取消后可以重新打开',
	async (provider) => {
		const bin = path.join(directory, "CLI's bin");
		const executable = path.join(bin, provider === 'workbuddy' ? 'node.exe' : `${provider}.exe`);
		const loginArgs = provider === 'workbuddy' ? [path.join(bin, 'codebuddy')] : ['login'];
		const env = { TEST_LOGIN_PROFILE: directory };
		const command = vi.fn(async () => ({ executable, args: loginArgs, env }));
		mocks.execFile.mockImplementationOnce((_file, _args, _options, finish) => finish({ code: 1 }));
		mocks.execFile.mockImplementationOnce((_file, _args, _options, finish) => finish(null, { stdout: '' }));
		const first = launchLoginWindow(provider, command);
		expect(launchLoginWindow(provider, command)).toBe(first);
		await expect(first).rejects.toMatchObject({ code: CLI_LOGIN_ERRORS[provider] });
		await expect(launchLoginWindow(provider, command)).resolves.toBeUndefined();
		expect(command).toHaveBeenCalledTimes(2);
		const [shell, args, options] = mocks.execFile.mock.calls[0];
		expect(shell).toMatch(/WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i);
		expect(args.at(-1)).toContain('Start-Process');
		expect(args.at(-1)).toContain('& $env:OCS_AGENT_LOGIN_EXE @loginArgs');
		expect(args.at(-1)).not.toContain(executable);
		expect(options).toMatchObject({
			windowsHide: true,
			env: { ...env, OCS_AGENT_LOGIN_EXE: executable, OCS_AGENT_LOGIN_ARGS: JSON.stringify(loginArgs) }
		});
	}
);

function fakeProcess(onInput: (child: EventEmitter, prompt: string) => void) {
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		stderr: new PassThrough()
	});
	let prompt = '';
	child.stdin.setEncoding('utf8').on('data', (chunk) => (prompt += chunk));
	child.stdin.on('end', () => onInput(child, prompt));
	return child;
}

it('检查本地登录，并通过同一只读 CLI 调用解析结构化答题结果', async () => {
	let cwd = '';
	let input = '';
	mocks.spawn.mockImplementationOnce(() => fakeProcess((child) => child.emit('close', 0)));
	mocks.spawn.mockImplementationOnce((_exe, args: string[], options: { cwd: string }) => {
		cwd = options.cwd;
		return fakeProcess((child, prompt) => {
			input = prompt;
			fs.writeFile(
				args[args.indexOf('--output-last-message') + 1],
				JSON.stringify({
					schemaVersion: ANSWERING_VERSION,
					questionId: question.questionId,
					kind: question.kind,
					status: 'answered',
					answer: { optionId: 'A' },
					rationale: '',
					abstainReason: null
				})
			).then(
				() => child.emit('close', 0),
				() => child.emit('close', 1)
			);
		});
	});
	const provider = new TraeProvider('traecli');
	await expect(provider.answer(TRAE_DEFAULT_MODEL, question, [], AbortSignal.timeout(2000))).resolves.toMatchObject({
		result: { answer: { optionId: 'A' } }
	});
	expect(mocks.spawn.mock.calls[0][1]).toEqual(['login', 'status']);
	const args: string[] = mocks.spawn.mock.calls[1][1];
	expect(args.slice(0, 5)).toEqual(['--ask-for-approval', 'never', 'exec', '--sandbox', 'read-only']);
	expect(args).toContain('--ignore-user-config');
	expect(args).toContain('--ephemeral');
	expect(args.at(-1)).toBe('-');
	expect(args.some((arg) => arg.startsWith('--model='))).toBe(false);
	expect(args).not.toContain(question.stem);
	expect(input).toContain(question.stem);
	await expect(fs.access(cwd)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('登录缺失时停止连接并返回可操作的错误码', async () => {
	mocks.spawn.mockImplementationOnce(() =>
		fakeProcess((child) => {
			(child as ReturnType<typeof fakeProcess>).stderr.write('Not logged in');
			child.emit('close', 1);
		})
	);
	const provider = new TraeProvider('traecli');
	await expect(provider.answer(TRAE_DEFAULT_MODEL, question, [], AbortSignal.timeout(2000))).rejects.toMatchObject({
		code: 'TRAE_LOGIN_REQUIRED'
	});
	expect(mocks.spawn).toHaveBeenCalledTimes(1);
});
