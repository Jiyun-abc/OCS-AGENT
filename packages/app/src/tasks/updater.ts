import { app, shell } from 'electron';
import { createHash } from 'crypto';
import { createReadStream, existsSync, promises as fs } from 'fs';
import path from 'path';
import { gt, valid } from 'semver';
import { AGENT_PROJECT_URL, AGENT_REPOSITORY } from '@ocs-desktop/common';
import { NetUtils, isDownloadAborted } from '../utils/net';
import { execFile } from 'child_process';
import { promisify } from 'util';

const api = 'https://api.github.com/repos/' + AGENT_REPOSITORY + '/releases/latest';
const executable = 'OCS Desktop Community.exe';
type Asset = { name: string; browser_download_url: string; digest: string; size: number; state: string };
type Release = { draft: boolean; prerelease: boolean; tag_name: string; body: string; assets: Asset[] };

function packageKind() {
	if (!app.isPackaged || process.platform !== 'win32' || process.arch !== 'x64') return 'manual';
	return existsSync(path.join(path.dirname(app.getPath('exe')), 'Uninstall OCS Desktop Community.exe')) ? 'exe' : 'zip';
}

export function parseRelease(data: Release, current: string, kind: string) {
	const tag = data?.tag_name;
	if (
		data?.draft !== false ||
		data.prerelease !== false ||
		typeof tag !== 'string' ||
		!/^v\d+\.\d+\.\d+-community\.\d+$/.test(tag) ||
		!valid(tag) ||
		!valid(current)
	) {
		throw new Error('OCS-AGENT 仓库返回的版本信息无效，请稍后重试。');
	}
	const latest = tag.slice(1);
	const hasUpdate = gt(latest, current);
	const url = AGENT_PROJECT_URL + '/releases/tag/' + tag;
	const notes = typeof data.body === 'string' ? data.body.slice(0, 16000) : '';
	const info = { current, latest, hasUpdate, url, notes, kind, size: 0, issue: '' };
	if (!hasUpdate) return { info };
	if (kind === 'manual') {
		info.issue = '仅 Windows x64 正式打包的应用支持直接更新，请前往发行页查看。';
		return { info };
	}
	const name = 'ocs-desktop-community-' + latest + '-win-x64.' + kind;
	const download = AGENT_PROJECT_URL + '/releases/download/' + tag + '/' + name;
	const asset = Array.isArray(data.assets) && data.assets.find((a) => a?.name === name);
	if (
		!asset ||
		asset.state !== 'uploaded' ||
		asset.browser_download_url !== download ||
		!Number.isSafeInteger(asset.size) ||
		asset.size <= 0 ||
		!/^sha256:[a-f0-9]{64}$/.test(asset.digest)
	) {
		info.issue = '发行版缺少匹配的 Windows x64 更新包或有效的 SHA-256 校验信息，请稍后重试或查看发行页。';
		return { info };
	}
	info.size = asset.size;
	return { info, asset };
}

// 渲染层只能确认已检查的版本，不能指定下载地址、校验值或执行路径。
let offer: ReturnType<typeof parseRelease> | undefined;
let active: AbortController | undefined;
let installing = false;

export async function checkUpdate() {
	if (active || installing) throw new Error('正在更新，请稍候。');
	offer = undefined;
	const response = await NetUtils.get(api, {
		headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'OCS-AGENT', 'Cache-Control': 'no-cache' },
		timeout: 15000,
		signal: AbortSignal.timeout(20000),
		maxContentLength: 2 * 1024 * 1024,
		maxRedirects: 0
	}).catch((e) => {
		const status = e.response?.status;
		if (status === 403 || status === 429) throw new Error('GitHub 请求受限，请稍后重试。');
		if (status === 404) throw new Error('未找到 OCS-AGENT 仓库或公开的正式发行版。');
		if (status) throw new Error('读取 OCS-AGENT 仓库失败（HTTP ' + status + '），请稍后重试。');
		throw new Error('无法连接 GitHub，请检查网络和代理设置后重试。');
	});
	offer = parseRelease(response.data, app.getVersion(), packageKind());
	return offer.info;
}

function packagePath(asset: Asset) {
	return path.join(app.getPath('userData'), 'updates', asset.name);
}

async function verify(asset: Asset, file: string) {
	if ((await fs.stat(file)).size !== asset.size) return false;
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return 'sha256:' + hash.digest('hex') === asset.digest;
}

export function cancelUpdate() {
	active?.abort();
}

function selected(version: string) {
	if (active || installing) throw new Error('更新任务正在进行，请稍候。');
	if (!offer?.asset || offer.info.latest !== version) throw new Error('版本信息已失效，请重新检查更新。');
	return { info: offer.info, asset: offer.asset };
}

export async function downloadUpdate(
	version: string,
	progress: (percent: number, total: number, received: number) => void
) {
	const { asset } = selected(version);
	const file = packagePath(asset);
	const temp = file + '.part';
	const controller = new AbortController();
	active = controller;
	try {
		if (existsSync(file) && (await verify(asset, file))) return true;
		await NetUtils.download(asset.browser_download_url, temp, { onProgress: progress, signal: controller.signal });
		if (controller.signal.aborted) return false;
		if (!(await verify(asset, temp))) {
			await fs.rm(temp, { force: true });
			throw new Error('更新包校验失败，请重新下载。');
		}
		await fs.rename(temp, file);
		return !controller.signal.aborted;
	} catch (e) {
		if (controller.signal.aborted || isDownloadAborted(e)) return false;
		if (e instanceof Error && e.message.startsWith('更新包校验失败')) throw e;
		throw new Error('更新包下载失败，请检查网络、代理和磁盘可用空间后重试。');
	} finally {
		active = undefined;
	}
}

function updatePortableShortcut(next: string) {
	const link = path.join(app.getPath('desktop'), 'OCS 修改版.lnk');
	if (!existsSync(link)) return;
	try {
		const old = shell.readShortcutLink(link);
		if (old.target.toLowerCase() === app.getPath('exe').toLowerCase()) {
			shell.writeShortcutLink(link, 'update', {
				target: next,
				cwd: path.dirname(next),
				icon: next,
				iconIndex: 0,
				description: 'OCS AGENT'
			});
		}
	} catch {
		// 桌面可能由组织管理，不影响启动新版。
	}
}

export async function installUpdate(version: string) {
	const { info, asset } = selected(version);
	installing = true;
	try {
		const file = packagePath(asset);
		if (!(await verify(asset, file).catch(() => false))) throw new Error('更新包缺失或校验失败，请重新下载。');
		if (info.kind === 'exe') {
			const error = await shell.openPath(file);
			if (error) throw new Error('无法启动安装程序：' + error);
			return;
		}
		// 便携版解压到新建的同级目录，不覆盖运行中的文件或用户自行放入的资料。
		const dest = await fs
			.mkdtemp(path.join(path.dirname(path.dirname(app.getPath('exe'))), 'OCS-AGENT-' + version + '-'))
			.catch(() => {
				throw new Error('无法在当前目录旁创建便携版目录，请检查写入权限或从发行页手动下载。');
			});
		const next = path.join(dest, executable);
		try {
			// 用 Windows 自带的 tar 流式解压大文件，避免主进程处理超大 ZIP 时阻塞。
			const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
			await promisify(execFile)(tar, ['-xf', file, '-C', dest], { windowsHide: true, timeout: 600000 });
			await fs.access(next);
			// 用目录清单确认归档存在，避免 Electron 将另一版本的 app.asar 当作当前程序的虚拟目录打开。
			if (!(await fs.readdir(path.join(dest, 'resources'))).includes('app.asar'))
				throw new Error('更新包缺少 app.asar');
			const custom = app.commandLine.getSwitchValue('user-data-dir');
			app.relaunch({ execPath: next, args: custom ? ['--user-data-dir=' + custom] : [] });
		} catch (error) {
			console.error('准备便携版更新失败', error);
			// Electron 的 fs 会将 asar 当作目录，清理时使用原生文件系统。
			// eslint-disable-next-line @typescript-eslint/no-var-requires
			const nativeFs: typeof fs = process.versions.electron ? require('original-fs').promises : fs;
			await nativeFs.rm(dest, { recursive: true, force: true }).catch(() => {});
			throw new Error('便携版解压或启动失败，请检查目录写入权限和磁盘空间。旧版已保留。');
		}
		updatePortableShortcut(next);
		await fs.rm(file, { force: true }).catch(() => {});
	} finally {
		installing = false;
	}
}
