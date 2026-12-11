import { BrowserWindow, dialog } from 'electron';
import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { createReadStream, promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { NetUtils } from '../utils/net';
import { unzip } from '../utils/unzip';
import { AnsweringError } from './errors';
import { findWorkBuddy, workBuddyEnvironment } from './workbuddy';

// 腾讯官方 Windows 原生安装器使用的发布源与校验清单。
const releases = 'https://acc-1258344699.cos.accelerate.myqcloud.com/@tencent-ai/codebuddy-code/releases';
const archiveName = 'codebuddy-code_Windows_x86_64.zip';
const run = promisify(execFile);

async function hasWorkBuddyDesktop(powershell: string) {
	const query = String.raw`
		$uninstall = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
		             'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
		             'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
		foreach ($entry in (Get-ItemProperty -Path $uninstall -ErrorAction SilentlyContinue)) {
			if ($entry.DisplayName -notmatch '^WorkBuddy(?:\s|$)' -or $entry.Publisher -notmatch '^Tencent\b') { continue }
			$icon = ([string]$entry.DisplayIcon -replace ',\s*-?\d+$', '').Trim('"')
			if ($icon -and (Split-Path -Leaf $icon) -ieq 'WorkBuddy.exe' -and (Test-Path -LiteralPath $icon -PathType Leaf)) {
				'installed'; break
			}
			if ($entry.InstallLocation) {
				$exe = Join-Path $entry.InstallLocation 'WorkBuddy.exe'
				if (Test-Path -LiteralPath $exe -PathType Leaf) { 'installed'; break }
			}
		}`;
	const { stdout } = await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', query], {
		windowsHide: true,
		timeout: 10000
	});
	return stdout.trim() === 'installed';
}

async function downloadAndInstall() {
	const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-workbuddy-install-'));
	try {
		const options = { timeout: 15000, maxContentLength: 64 * 1024 };
		const version = (await NetUtils.getText(`${releases}/latest`, options)).trim();
		if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(version)) throw new Error('无效的 WorkBuddy CLI 版本');
		const release = `${releases}/download/${version}`;
		const entries = (await NetUtils.getText(`${release}/checksums.txt`, options))
			.split(/\r?\n/)
			.map((line) => line.trim().split(/\s+/))
			.filter(([, filename]) => filename === archiveName);
		const expected = entries.length === 1 ? entries[0][0].toLowerCase() : '';
		if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error('缺少 WorkBuddy CLI 文件校验值');

		const zip = path.join(temporary, archiveName);
		await NetUtils.download(`${release}/${archiveName}`, zip, { signal: AbortSignal.timeout(10 * 60 * 1000) });
		const hash = createHash('sha256');
		for await (const chunk of createReadStream(zip)) hash.update(chunk as Buffer);
		if (hash.digest('hex') !== expected) throw new Error('WorkBuddy CLI 下载校验失败');

		const extracted = path.join(temporary, 'cli');
		await unzip(zip, extracted);
		const executable = path.join(extracted, 'codebuddy.exe');
		await run(executable, ['install'], { cwd: extracted, windowsHide: true, timeout: 180000 });
		const cli = await findWorkBuddy();
		await run(cli.executable, [...cli.args, '--version'], {
			env: workBuddyEnvironment(),
			windowsHide: true,
			timeout: 15000
		});
	} finally {
		await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
	}
}

async function offerInstall(): Promise<'installed' | 'cancelled' | 'not-needed'> {
	const systemRoot = process.env.SystemRoot;
	if (process.platform !== 'win32' || process.arch !== 'x64' || !systemRoot || !path.isAbsolute(systemRoot)) {
		return 'not-needed';
	}
	try {
		await findWorkBuddy();
		return 'not-needed';
	} catch (error) {
		if (!(error instanceof AnsweringError) || error.code !== 'WORKBUDDY_NOT_FOUND') throw error;
	}
	const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
	if (!(await hasWorkBuddyDesktop(powershell).catch(() => false))) return 'not-needed';

	const owner = BrowserWindow.getFocusedWindow();
	const options = {
		type: 'question' as const,
		title: '安装 WorkBuddy Code CLI',
		message: '检测到这台电脑已安装 WorkBuddy，OCS 还需要 WorkBuddy Code CLI 才能连接。',
		detail: '确认后，OCS 会从腾讯官方发布源下载并安装 CLI，然后继续 WorkBuddy 连接。',
		buttons: ['取消', '一键安装并连接'],
		defaultId: 0,
		cancelId: 0
	};
	const { response } = await (owner ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options));
	if (response !== 1) return 'cancelled';
	try {
		await downloadAndInstall();
		return 'installed';
	} catch {
		throw new AnsweringError('WORKBUDDY_INSTALL_FAILED');
	}
}

let pendingInstall: ReturnType<typeof offerInstall> | undefined;

export function offerWorkBuddyCliInstall() {
	pendingInstall ??= offerInstall().finally(() => {
		pendingInstall = undefined;
	});
	return pendingInstall;
}
