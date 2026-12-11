import { EventEmitter } from 'events';
import { expect, it, vi } from 'vitest';
import { ANSWERING_VERSION } from '@ocs-desktop/common';
import { startAnsweringWorker } from '../src/worker/answering/entry';

const mock = vi.hoisted(() => ({ launch: vi.fn(), receive: vi.fn(), send: vi.fn(), list: vi.fn(), apply: vi.fn() }));
vi.mock('playwright-core', () => ({ chromium: { launchPersistentContext: mock.launch } }));
vi.mock('../src/worker/parent-channel', () => ({
	onParentMessage: mock.receive,
	onParentDisconnect: () => {},
	sendToParent: mock.send
}));
vi.mock('../src/worker/answering/home', () => ({ showAnsweringHome: async () => {} }));
vi.mock('../src/worker/answering/chaoxing', () => ({
	installChaoxingQuestionLayout: async () => {},
	ChaoxingPage: class {
		private readonly pageId: string;

		constructor(_page: unknown, pageId: string) {
			this.pageId = pageId;
		}

		async tab() {
			await mock.list();
			return { pageId: this.pageId };
		}

		apply = mock.apply;
	}
}));

it('原生关闭标签或窗口时，每个失效标签恰好通知主进程一次', async () => {
	const first = new EventEmitter();
	const second = new EventEmitter();
	const context = Object.assign(new EventEmitter(), { pages: () => [first, second] });
	mock.launch.mockResolvedValue(context);
	startAnsweringWorker();
	const [receive] = mock.receive.mock.calls[0];
	receive({
		v: ANSWERING_VERSION,
		id: 'open',
		type: 'browser.open',
		browserUid: 'browser-1',
		executable: 'chrome.exe',
		profile: 'test',
		serverPort: 15329
	});
	await vi.waitFor(() => expect(mock.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'open', ok: true })));
	expect(mock.launch).toHaveBeenCalledWith('test', expect.objectContaining({ headless: false, viewport: null }));
	receive({ v: ANSWERING_VERSION, id: 'tabs', type: 'browser.tabs' });
	await vi.waitFor(() => expect(mock.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'tabs', ok: true })));
	const [
		{
			value: [firstTab, secondTab]
		}
	] = mock.send.mock.calls.find(([message]) => message.id === 'tabs')!;

	first.emit('close');
	context.emit('close');
	second.emit('close');

	const events = mock.send.mock.calls.map(([message]) => message).filter(({ type }) => type === 'browser.tab-closed');
	expect(events).toEqual([
		{ v: ANSWERING_VERSION, type: 'browser.tab-closed', pageId: firstTab.pageId },
		{ v: ANSWERING_VERSION, type: 'browser.tab-closed', pageId: secondTab.pageId }
	]);
});

it('收到取消命令后跳过尚未执行的回填', async () => {
	mock.receive.mockClear();
	mock.send.mockClear();
	const page = new EventEmitter();
	mock.launch.mockResolvedValue(Object.assign(new EventEmitter(), { pages: () => [page] }));
	startAnsweringWorker();
	const [receive] = mock.receive.mock.calls[0];
	receive({
		v: ANSWERING_VERSION,
		id: 'open',
		type: 'browser.open',
		browserUid: 'browser-1',
		executable: 'chrome.exe',
		profile: 'test',
		serverPort: 15329
	});
	receive({ v: ANSWERING_VERSION, id: 'tabs', type: 'browser.tabs' });
	await vi.waitFor(() => expect(mock.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'tabs', ok: true })));
	const [
		{
			value: [{ pageId }]
		}
	] = mock.send.mock.calls.find(([message]) => message.id === 'tabs')!;
	let finishTabs!: () => void;
	mock.list.mockReturnValueOnce(new Promise<void>((resolve) => (finishTabs = resolve)));
	receive({ v: ANSWERING_VERSION, id: 'slow-tabs', type: 'browser.tabs' });
	receive({
		v: ANSWERING_VERSION,
		id: 'apply',
		type: 'question.apply',
		pageId,
		pageRevision: 'revision',
		questionId: 'question',
		fingerprint: 'fingerprint',
		answer: { optionId: 'a' },
		preserveAnswers: false,
		expiresAt: Date.now() + 10000
	});
	receive({ v: ANSWERING_VERSION, id: 'cancel', type: 'operation.cancel', requestId: 'apply' });
	finishTabs();
	await vi.waitFor(() =>
		expect(mock.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'apply', ok: true, value: 'cancelled' }))
	);
	expect(mock.apply).not.toHaveBeenCalled();
});
