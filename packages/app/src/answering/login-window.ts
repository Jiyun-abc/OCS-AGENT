import { execFile } from 'child_process';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { CLI_LOGIN_ERRORS, isRecord } from '@ocs-desktop/common';
import type { CliProviderId } from '@ocs-desktop/common';
import { AnsweringError } from './errors';

interface LoginCommand {
	executable: string;
	args: string[];
	env: Record<string, string | undefined>;
	cwd?: string;
}

const loginWindows = new Map<CliProviderId, Promise<void>>();

export function launchLoginWindow(provider: CliProviderId, command: () => Promise<LoginCommand>) {
	const existing = loginWindows.get(provider);
	if (existing) return existing;
	const pending = openLoginWindow(provider, command).finally(() => loginWindows.delete(provider));
	loginWindows.set(provider, pending);
	return pending;
}

async function openLoginWindow(provider: CliProviderId, resolveCommand: () => Promise<LoginCommand>) {
	const root = process.env.SystemRoot;
	if (process.platform !== 'win32' || !root || !path.isAbsolute(root)) {
		throw new AnsweringError('PROVIDER_LOGIN_WINDOW_FAILED');
	}
	const { executable, args, env, cwd = os.homedir() } = await resolveCommand();
	const powershell = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
	// 程序和参数经环境变量传递，使用独立交互式控制台完成官方登录。
	const login = [
		'$global:LASTEXITCODE = 1',
		'$loginArgs = ConvertFrom-Json -InputObject $env:OCS_AGENT_LOGIN_ARGS',
		'& $env:OCS_AGENT_LOGIN_EXE @loginArgs',
		'$result = $LASTEXITCODE',
		"if ($result -ne 0) { Read-Host 'Login was not completed. Press Enter to close this window' | Out-Null }",
		'exit $result'
	].join('; ');
	const start = [
		"$ErrorActionPreference = 'Stop'",
		`$arguments = '-NoLogo -NoProfile -Command "${login.replace(/'/g, "''")}"'`,
		'try { $terminal = Start-Process -FilePath $env:OCS_LOGIN_POWERSHELL ' +
			'-ArgumentList $arguments -PassThru -WindowStyle Normal } catch { exit 125 }',
		'$terminal.WaitForExit()',
		'if ($terminal.ExitCode -ne 0) { exit 1 }',
		'exit 0'
	].join('; ');
	try {
		await promisify(execFile)(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', start], {
			cwd,
			windowsHide: true,
			// 登录窗口可能长期不关闭；超时后释放连接流程，避免面板永久占用 busy。
			timeout: 10 * 60 * 1000,
			env: {
				...env,
				OCS_LOGIN_POWERSHELL: powershell,
				OCS_AGENT_LOGIN_EXE: executable,
				OCS_AGENT_LOGIN_ARGS: JSON.stringify(args)
			}
		});
	} catch (error) {
		if (isRecord(error) && error.code === 1) throw new AnsweringError(CLI_LOGIN_ERRORS[provider]);
		throw new AnsweringError('PROVIDER_LOGIN_WINDOW_FAILED');
	}
}
