import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { ANSWERING_VERSION } from '@ocs-desktop/common';
import type { AnswerWorkerCommand, AnswerWorkerValue } from '@ocs-desktop/common';
import {
	advanceAnswerPage,
	applyAnswer,
	openAnswerBrowser,
	removeAnswerBrowser,
	submitAnswerPage
} from '../src/answering/browser-host';
import { readAutoSummary, saveAutoSummary } from '../src/answering/profile';

const mock = vi.hoisted(() => ({ directory: '', fork: vi.fn() }));
vi.mock('electron', () => ({
	app: { getPath: () => mock.directory, getAppPath: () => mock.directory, on: () => {} },
	safeStorage: {
		isEncryptionAvailable: () => true,
		getSelectedStorageBackend: () => 'mock',
		encryptString: (text: string) => Buffer.from(text),
		decryptString: (value: Buffer) => value.toString()
	},
	utilityProcess: { fork: mock.fork }
}));
vi.mock('../src/store', () => ({ StoreData: { get: () => ({ server: { port: 15330 } }) } }));
vi.mock('@ocs-desktop/common/node', () => ({ getValidBrowsers: () => [{ path: 'chrome.exe' }] }));

const browserUid = 'answering-host-test';
const child = new EventEmitter();
const reply = (id: string, value: AnswerWorkerValue) =>
	child.emit('message', { v: ANSWERING_VERSION, id, ok: true, value });
const postMessage = vi.fn((command: AnswerWorkerCommand) => {
	if (command.type === 'browser.open' || command.type === 'browser.close') reply(command.id, true);
	if (command.type === 'browser.tabs') reply(command.id, []);
});
const kill = vi.fn(() => child.emit('exit', 0));

beforeEach(async () => {
	mock.directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-answering-host-'));
	mock.fork.mockImplementation(() => {
		queueMicrotask(() => child.emit('spawn'));
		return Object.assign(child, { postMessage, kill });
	});
});

afterEach(async () => {
	await removeAnswerBrowser(browserUid);
	await fs.rm(mock.directory, { recursive: true, force: true });
	child.removeAllListeners();
	vi.clearAllMocks();
});

it('按分身顺序写入最新摘要，重新读取不串号，删除分身时同时清理', async () => {
	const start = { directory: '第一章', page: '练习', pageNumber: 1 };
	const autoSummary = { submitted: 16, start, end: start };
	saveAutoSummary({ browserUid, autoSummary: { submitted: 0 } });
	saveAutoSummary({ browserUid, autoSummary });
	await expect(readAutoSummary(browserUid)).resolves.toEqual(autoSummary);
	await expect(readAutoSummary('other')).resolves.toBeUndefined();
	await removeAnswerBrowser(browserUid);
	await expect(readAutoSummary(browserUid)).resolves.toBeUndefined();
});

it.each([
	{ type: 'submit.perform', result: 'confirmed', execute: submitAnswerPage },
	{ type: 'submit.perform', result: 'cancelled-before-click', execute: submitAnswerPage },
	{ type: 'page.next', result: 'cancelled', execute: advanceAnswerPage }
] as const)('发送按请求关联的取消消息，并等待实际结果：$type', async ({ type, result, execute }) => {
	await openAnswerBrowser(browserUid);
	expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'browser.open', serverPort: 15330 }));
	const controller = new AbortController();
	const pending = execute(browserUid, 'page-1', 'snapshot-1', controller.signal);
	await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type })));
	const [operation] = postMessage.mock.calls.find(([command]) => command.type === type)!;
	controller.abort();
	expect(postMessage).toHaveBeenLastCalledWith(
		expect.objectContaining({ type: 'operation.cancel', requestId: operation.id })
	);
	reply(operation.id, result);
	await expect(pending).resolves.toBe(result);
});

it('自动提交开始前已取消时不发送提交命令', async () => {
	await openAnswerBrowser(browserUid);
	await expect(submitAnswerPage(browserUid, 'page-1', 'receipt-1', AbortSignal.abort())).resolves.toBe(
		'cancelled-before-click'
	);
	expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'submit.perform' }));
});

it('回填命令传递取消请求，并返回 Worker 的实际执行结果', async () => {
	await openAnswerBrowser(browserUid);
	const controller = new AbortController();
	const command = {
		type: 'question.apply',
		pageId: 'page-1',
		pageRevision: 'revision',
		questionId: 'question-1',
		fingerprint: 'fingerprint',
		answer: { optionId: 'a' },
		preserveAnswers: false
	} as const;
	const pending = applyAnswer(browserUid, command, controller.signal);
	await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: command.type })));
	const [operation] = postMessage.mock.calls.find(([message]) => message.type === command.type)!;
	controller.abort();
	expect(postMessage).toHaveBeenLastCalledWith(
		expect.objectContaining({ type: 'operation.cancel', requestId: operation.id })
	);
	reply(operation.id, 'cancelled');
	await expect(pending).resolves.toBe('cancelled');
	await expect(applyAnswer(browserUid, command, controller.signal)).resolves.toBe('cancelled');
	expect(postMessage.mock.calls.filter(([message]) => message.type === command.type)).toHaveLength(1);
});

it('关闭专用浏览器，并清理该分身的配置目录', async () => {
	await openAnswerBrowser(browserUid);
	const [opening] = postMessage.mock.calls.find(([command]) => command.type === 'browser.open')!;
	if (opening.type !== 'browser.open') throw new Error('缺少浏览器启动命令');
	await fs.mkdir(opening.profile, { recursive: true });
	const profileFile = path.join(opening.profile, 'test-profile-data');
	await fs.writeFile(profileFile, 'test');
	const otherProfile = path.join(path.dirname(opening.profile), 'another-profile');
	await fs.mkdir(otherProfile);

	await removeAnswerBrowser(browserUid);

	expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'browser.close' }));
	expect(kill).toHaveBeenCalledTimes(1);
	await expect(fs.stat(opening.profile)).rejects.toMatchObject({ code: 'ENOENT' });
	await expect(fs.stat(otherProfile)).resolves.toBeDefined();
});

it('转发有效的原生标签关闭事件，Worker 退出时通知剩余会话关闭', async () => {
	const onTabClosed = vi.fn();
	await openAnswerBrowser(browserUid, onTabClosed);
	child.emit('message', { v: ANSWERING_VERSION, type: 'browser.tab-closed', pageId: '' });
	child.emit('message', { v: '0.0', type: 'browser.tab-closed', pageId: 'page-2' });
	expect(onTabClosed).not.toHaveBeenCalled();
	child.emit('message', { v: ANSWERING_VERSION, type: 'browser.tab-closed', pageId: 'page-1' });
	expect(onTabClosed).toHaveBeenCalledExactlyOnceWith('page-1');
	child.emit('exit', 1);
	expect(onTabClosed).toHaveBeenCalledTimes(2);
	expect(onTabClosed).toHaveBeenLastCalledWith();
});
