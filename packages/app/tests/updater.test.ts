import { beforeEach, describe, expect, it, vi } from 'vitest';
import { updater, updateApp } from '../src/tasks/updater';

const mocks = vi.hoisted(() => ({
	app: { isPackaged: true, getVersion: () => '3.11.1' },
	existsSync: vi.fn(),
	probeNetwork: vi.fn(),
	checkForUpdates: vi.fn(),
	downloadUpdate: vi.fn(),
	set: vi.fn()
}));

vi.mock('electron', () => ({ app: mocks.app, dialog: {}, clipboard: {} }));
vi.mock('fs', () => ({ existsSync: mocks.existsSync }));
vi.mock('electron-updater', () => ({
	autoUpdater: {
		on: vi.fn(),
		checkForUpdates: mocks.checkForUpdates,
		downloadUpdate: mocks.downloadUpdate
	}
}));
vi.mock('../src/utils/net', () => ({ NetUtils: { probeNetwork: mocks.probeNetwork } }));
vi.mock('../src/logger', () => ({ Logger: () => ({ info: vi.fn(), error: vi.fn() }) }));
vi.mock('../src/store', () => ({ StoreData: { get: () => ({}), set: mocks.set } }));
vi.mock('../src/utils', () => ({}));
vi.mock('../src/ipc/events', () => ({}));

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal('process', Object.assign(Object.create(process), { resourcesPath: 'resources' }));
});

describe('试用包更新配置', () => {
	it('缺少发布配置时跳过网络检查和下载', async () => {
		mocks.existsSync.mockReturnValue(false);
		expect(await updater()).toMatchObject({ current: '3.11.1', hasUpdate: false });
		await updateApp();
		expect(mocks.probeNetwork).not.toHaveBeenCalled();
		expect(mocks.checkForUpdates).not.toHaveBeenCalled();
		expect(mocks.downloadUpdate).not.toHaveBeenCalled();
	});

	it('含发布配置的构建继续走原有更新流程', async () => {
		vi.useFakeTimers();
		try {
			mocks.existsSync.mockReturnValue(true);
			mocks.probeNetwork.mockResolvedValue(true);
			mocks.checkForUpdates.mockResolvedValue({ updateInfo: { version: '3.11.2' } });
			expect(await updater()).toMatchObject({ latest: '3.11.2', hasUpdate: true });
			await updateApp();
			expect(mocks.checkForUpdates).toHaveBeenCalledOnce();
			expect(mocks.downloadUpdate).toHaveBeenCalledOnce();
		} finally {
			vi.clearAllTimers();
			vi.useRealTimers();
		}
	});
});
