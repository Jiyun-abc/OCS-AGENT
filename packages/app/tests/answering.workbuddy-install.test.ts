import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AnsweringError } from '../src/answering/errors';
import { offerWorkBuddyCliInstall } from '../src/answering/workbuddy-install';

const mock = vi.hoisted(() => ({
	run: vi.fn(),
	confirm: vi.fn(),
	findCli: vi.fn(),
	getText: vi.fn(),
	download: vi.fn(),
	unzip: vi.fn()
}));
vi.mock('electron', () => ({
	BrowserWindow: { getFocusedWindow: () => undefined },
	dialog: { showMessageBox: mock.confirm }
}));
vi.mock('child_process', () => ({
	execFile: Object.assign(() => {}, { [Symbol.for('nodejs.util.promisify.custom')]: mock.run })
}));
vi.mock('../src/answering/workbuddy', () => ({
	findWorkBuddy: mock.findCli,
	workBuddyEnvironment: () => ({ CODEBUDDY_CONFIG_DIR: 'ocs-test-profile' })
}));
vi.mock('../src/utils/net', () => ({ NetUtils: { getText: mock.getText, download: mock.download } }));
vi.mock('../src/utils/unzip', () => ({ unzip: mock.unzip }));

const installedCli = { executable: 'C:\\Local\\codebuddy\\bin\\codebuddy.exe', args: [] };
const archiveName = 'codebuddy-code_Windows_x86_64.zip';
const archive = Buffer.from('test archive bytes');

function mockRelease(contents = archive) {
	const checksum = createHash('sha256').update(archive).digest('hex');
	mock.getText.mockResolvedValueOnce('2.190.0\n').mockResolvedValueOnce(`${checksum}  ${archiveName}\n`);
	mock.download.mockImplementation((_url, destination: string) => fs.writeFile(destination, contents));
}

describe.runIf(process.platform === 'win32' && process.arch === 'x64')('WorkBuddy CLI 一键安装', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mock.findCli.mockRejectedValue(new AnsweringError('WORKBUDDY_NOT_FOUND'));
		mock.run.mockResolvedValueOnce({ stdout: 'installed\r\n' });
	});

	it('有 CLI 时直接沿用现有连接入口', async () => {
		mock.findCli.mockResolvedValue(installedCli);
		await expect(offerWorkBuddyCliInstall()).resolves.toBe('not-needed');
		expect(mock.run).not.toHaveBeenCalled();
		expect(mock.confirm).not.toHaveBeenCalled();
	});

	it('未找到桌面客户端时不触发安装弹窗', async () => {
		mock.run.mockReset().mockResolvedValue({ stdout: '' });
		await expect(offerWorkBuddyCliInstall()).resolves.toBe('not-needed');
		expect(mock.confirm).not.toHaveBeenCalled();
		expect(mock.getText).not.toHaveBeenCalled();
	});

	it('取消是默认选项，取消后没有网络请求', async () => {
		mock.confirm.mockResolvedValue({ response: 0 });
		await expect(offerWorkBuddyCliInstall()).resolves.toBe('cancelled');
		expect(mock.confirm).toHaveBeenCalledWith(expect.objectContaining({ defaultId: 0, cancelId: 0 }));
		expect(mock.getText).not.toHaveBeenCalled();
	});

	it('确认后校验发布包、安装并验证 CLI，并发请求共用一次安装', async () => {
		mock.confirm.mockResolvedValue({ response: 1 });
		mock.findCli.mockRejectedValueOnce(new AnsweringError('WORKBUDDY_NOT_FOUND')).mockResolvedValue(installedCli);
		mock.run.mockResolvedValue({ stdout: '2.190.0' });
		mockRelease();
		const first = offerWorkBuddyCliInstall();
		const second = offerWorkBuddyCliInstall();
		await expect(Promise.all([first, second])).resolves.toEqual(['installed', 'installed']);
		expect(mock.confirm).toHaveBeenCalledTimes(1);
		expect(mock.download).toHaveBeenCalledTimes(1);
		const destination = mock.download.mock.calls[0][1] as string;
		const extracted = path.join(path.dirname(destination), 'cli');
		expect(mock.unzip).toHaveBeenCalledWith(destination, extracted);
		expect(mock.run).toHaveBeenNthCalledWith(2, path.join(extracted, 'codebuddy.exe'), ['install'], expect.anything());
		expect(mock.run).toHaveBeenNthCalledWith(3, installedCli.executable, ['--version'], expect.anything());
		await expect(fs.stat(destination)).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('校验失败时不解压、不运行安装，之后可以重试', async () => {
		mock.confirm.mockResolvedValue({ response: 1 });
		mockRelease(Buffer.from('corrupted archive'));
		await expect(offerWorkBuddyCliInstall()).rejects.toMatchObject({ code: 'WORKBUDDY_INSTALL_FAILED' });
		expect(mock.unzip).not.toHaveBeenCalled();
		expect(mock.run).toHaveBeenCalledTimes(1);
		mock.run.mockResolvedValueOnce({ stdout: 'installed' });
		mock.confirm.mockResolvedValueOnce({ response: 0 });
		await expect(offerWorkBuddyCliInstall()).resolves.toBe('cancelled');
	});
});
