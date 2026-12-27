import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'crypto';
import path from 'path';
import os from 'os';
import fs from 'fs';
import AdmZip from 'adm-zip';
import { NetUtils } from '../src/utils/net';
import { cancelUpdate, checkUpdate, downloadUpdate, installUpdate, parseRelease } from '../src/tasks/updater';

const state = vi.hoisted(() => ({ root: '', open: vi.fn(), launch: vi.fn() }));
vi.mock('electron', () => ({
	app: {
		isPackaged: true,
		getVersion: () => '3.11.1-community.7',
		getPath: (key: string) => (key === 'exe' ? path.join(state.root, 'old', 'OCS Desktop Community.exe') : state.root),
		commandLine: { getSwitchValue: () => '' },
		relaunch: state.launch
	},
	shell: { openPath: state.open }
}));

const version = '3.11.1-community.10';
function release(ext = 'zip', data = Buffer.from('sample')) {
	const name = 'ocs-desktop-community-' + version + '-win-x64.' + ext;
	return {
		tag_name: 'v' + version,
		body: '说明',
		draft: false,
		prerelease: false,
		assets: [
			{
				name,
				state: 'uploaded',
				size: data.length,
				digest: 'sha256:' + createHash('sha256').update(data).digest('hex'),
				browser_download_url: 'https://github.com/Jiyun-abc/OCS-AGENT/releases/download/v' + version + '/' + name
			}
		]
	};
}

beforeEach(() => {
	state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocs-release-'));
	fs.mkdirSync(path.join(state.root, 'old'));
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.clearAllMocks();
	fs.rmSync(state.root, { recursive: true, force: true });
});

it('按社区版本数字比较，不覆盖同版和高版本', () => {
	for (const [n, newer] of [
		[9, true],
		[10, false],
		[11, false]
	] as const) {
		expect(parseRelease(release(), '3.11.1-community.' + n, 'zip').info.hasUpdate).toBe(newer);
	}
});

it('拒绝非正式版、错误仓库地址、缺包及缺失摘要', () => {
	const data = release();
	for (const bad of [{ draft: true }, { prerelease: true }, { tag_name: 'v3.11.2' }, { tag_name: 'broken' }]) {
		expect(() => parseRelease({ ...data, ...bad }, '3.11.1-community.8', 'zip')).toThrow(/版本信息/);
	}
	for (const invalid of [
		{ digest: '' },
		{ state: 'new' },
		{ name: 'other.zip' },
		{ browser_download_url: 'https://example.org/test.zip' }
	]) {
		const parsed = parseRelease({ ...data, assets: [{ ...data.assets[0], ...invalid }] }, '3.11.1-community.8', 'zip');
		expect(parsed.info.issue).toMatch(/校验/);
		expect(parsed.asset).toBeUndefined();
	}
});

it.each([
	[404, '未找到'],
	[403, '受限'],
	[500, 'HTTP 500'],
	[0, '网络']
])('明确反馈仓库请求异常 %i', async (status, expected) => {
	const get = vi.spyOn(NetUtils, 'get').mockRejectedValue({ response: { status } });
	await expect(checkUpdate()).rejects.toThrow(String(expected));
	expect(get.mock.calls[0][0]).toBe('https://api.github.com/repos/Jiyun-abc/OCS-AGENT/releases/latest');
});

describe.skipIf(process.platform !== 'win32' || process.arch !== 'x64')('Windows 更新', () => {
	async function offer(ext: string, data: Buffer) {
		const fixture = release(ext, data);
		vi.spyOn(NetUtils, 'get').mockResolvedValue({ data: fixture } as Awaited<ReturnType<typeof NetUtils.get>>);
		if (ext === 'exe') fs.writeFileSync(path.join(state.root, 'old', 'Uninstall OCS Desktop Community.exe'), '');
		const info = await checkUpdate();
		expect(info.kind).toBe(ext);
		expect(info.issue).toBe('');
		return fixture.assets[0];
	}
	it('安装版下载、复验后才启动安装程序，拒绝篡改', async () => {
		const data = Buffer.from('test-installer');
		const asset = await offer('exe', data);
		const download = vi.spyOn(NetUtils, 'download').mockImplementation(async (url, file) => {
			expect(url).toBe(asset.browser_download_url);
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, data);
			return file;
		});
		await expect(downloadUpdate('3.11.1-community.8', vi.fn())).rejects.toThrow(/失效/);
		expect(download).not.toHaveBeenCalled();
		expect(await downloadUpdate(version, vi.fn())).toBe(true);
		expect(state.open).not.toHaveBeenCalled();
		const file = path.join(state.root, 'updates', asset.name);
		fs.writeFileSync(file, Buffer.alloc(data.length));
		await expect(installUpdate(version)).rejects.toThrow(/校验/);
		expect(state.open).not.toHaveBeenCalled();
		await downloadUpdate(version, vi.fn());
		state.open.mockResolvedValue('');
		await installUpdate(version);
		expect(state.open).toHaveBeenCalledWith(file);
	});
	it('便携版解压到新目录，旧版不变', async () => {
		const archive = new AdmZip();
		archive.addFile('OCS Desktop Community.exe', Buffer.from('new'));
		archive.addFile('resources/app.asar', Buffer.from('bundle'));
		const data = archive.toBuffer();
		await offer('zip', data);
		vi.spyOn(NetUtils, 'download').mockImplementation(async (_, file) => {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, data);
			return file;
		});
		await downloadUpdate(version, vi.fn());
		await installUpdate(version);
		const next = state.launch.mock.calls[0][0].execPath;
		expect(fs.readFileSync(next, 'utf8')).toBe('new');
		expect(fs.readdirSync(path.join(state.root, 'old'))).toEqual([]);
	});
	it('可取消下载，错误摘要阻止更新', async () => {
		await offer('zip', Buffer.from('valid'));
		vi.spyOn(NetUtils, 'download')
			.mockImplementationOnce(async () => {
				cancelUpdate();
				return '';
			})
			.mockImplementationOnce(async (_, file) => {
				fs.mkdirSync(path.dirname(file), { recursive: true });
				fs.writeFileSync(file, 'wrong');
				return file;
			});
		expect(await downloadUpdate(version, vi.fn())).toBe(false);
		await expect(downloadUpdate(version, vi.fn())).rejects.toThrow(/校验/);
		expect(state.launch).not.toHaveBeenCalled();
	});
});
