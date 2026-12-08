import { app, utilityProcess } from 'electron';
import type { UtilityProcess } from 'electron';
import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { getValidBrowsers } from '@ocs-desktop/common/node';
import {
	ANSWERING_VERSION,
	MAX_LISTENING_AUDIO_BYTES,
	boundedString,
	isCancellableAnswerCommand,
	isRecord
} from '@ocs-desktop/common';
import type { AnswerErrorCode, AnswerWorkerCommand, AnswerWorkerReply, AnswerWorkerValue } from '@ocs-desktop/common';

import { StoreData } from '../store';
import { Logger } from '../logger';
import { AnsweringError } from './errors';

type WithoutProtocol<C> = C extends AnswerWorkerCommand ? Omit<C, 'v' | 'id'> : never;

class BrowserWorker {
	private readonly child: UtilityProcess;
	private readonly pending = new Map<string, (reply: AnswerWorkerReply) => void>();
	private readonly ready: Promise<void>;
	private exited = false;

	constructor(onExit: () => void, onTabClosed: (pageId: string) => void) {
		this.child = utilityProcess.fork(path.join(app.getAppPath(), 'out/main/script.js'), ['--ocs-answering-worker'], {
			stdio: 'ignore'
		});
		this.ready = new Promise((resolve, reject) => {
			this.child.once('spawn', resolve);
			this.child.once('exit', () => {
				this.exited = true;
				reject(new AnsweringError('WORKER_UNAVAILABLE'));
				for (const [id, finish] of this.pending)
					finish({ v: ANSWERING_VERSION, id, ok: false, code: 'WORKER_UNAVAILABLE' });
				onExit();
			});
		});
		this.child.on('message', (reply: unknown) => {
			if (!isRecord(reply)) return;
			if (reply.type === 'browser.tab-closed') {
				if (reply.v === ANSWERING_VERSION && boundedString(reply.pageId, 100)) onTabClosed(reply.pageId);
				return;
			}
			if (typeof reply.id !== 'string') return;
			const finish = this.pending.get(reply.id);
			if (!finish) return;
			if (reply.v !== ANSWERING_VERSION) {
				finish({ v: ANSWERING_VERSION, id: reply.id, ok: false, code: 'PROTOCOL_MISMATCH' });
			} else if (typeof reply.ok === 'boolean') {
				finish(reply as AnswerWorkerReply);
			}
		});
	}

	send(
		command: WithoutProtocol<AnswerWorkerCommand>,
		timeout = 30000,
		signal?: AbortSignal
	): Promise<AnswerWorkerValue> {
		const id = randomUUID();
		return new Promise((resolve, reject) => {
			let sent = false;
			const cancel = () => {
				if (!isCancellableAnswerCommand(command.type) || !sent || this.exited) return;
				try {
					this.child.postMessage({ v: ANSWERING_VERSION, id: randomUUID(), type: 'operation.cancel', requestId: id });
				} catch {
					// 通道关闭时由退出监听或请求超时处理。
				}
			};
			const fail = (code: AnswerErrorCode) => finish({ v: ANSWERING_VERSION, id, ok: false, code });
			const timer = setTimeout(() => {
				cancel();
				if (command.type === 'submit.perform') fail('SUBMIT_UNKNOWN');
				else if (command.type === 'page.next') fail('NAVIGATION_UNCONFIRMED');
				else if (command.type === 'question.apply') fail('APPLY_UNCONFIRMED');
				else if (command.type === 'audio.read') fail('QUESTION_AUDIO_UNAVAILABLE');
				else fail('WORKER_UNAVAILABLE');
			}, timeout);
			const finish = (reply: AnswerWorkerReply) => {
				clearTimeout(timer);
				signal?.removeEventListener('abort', cancel);
				this.pending.delete(id);
				if (reply.ok) resolve(reply.value);
				else reject(new AnsweringError(reply.code));
			};
			this.pending.set(id, finish);
			signal?.addEventListener('abort', cancel, { once: true });
			this.ready
				.then(() => {
					if (!this.pending.has(id)) return;
					if (this.exited) fail('WORKER_UNAVAILABLE');
					else if (signal?.aborted)
						finish({
							v: ANSWERING_VERSION,
							id,
							ok: true,
							value: command.type === 'submit.perform' ? 'cancelled-before-click' : 'cancelled'
						});
					else {
						this.child.postMessage({ ...command, v: ANSWERING_VERSION, id });
						sent = true;
					}
				})
				.catch(() => fail('WORKER_UNAVAILABLE'));
		});
	}

	async close() {
		try {
			await this.send({ type: 'browser.close' }, 6000);
		} finally {
			this.child.kill();
		}
	}
}

const browsers = new Map<
	string,
	{
		worker: BrowserWorker;
		opening: Promise<AnswerWorkerValue>;
		launchCommand: WithoutProtocol<Extract<AnswerWorkerCommand, { type: 'browser.open' }>>;
		closing?: Promise<void>;
	}
>();

function answerProfilePath(browserUid: string) {
	const profileId = createHash('sha256').update(browserUid).digest('hex');
	return path.join(app.getPath('userData'), 'answering', 'profiles', profileId);
}

export async function openAnswerBrowser(browserUid: string, onTabClosed?: (pageId?: string) => void) {
	let entry = browsers.get(browserUid);
	if (entry?.closing) throw new AnsweringError('WORKER_UNAVAILABLE');
	if (!entry) {
		const executable = getValidBrowsers()[0]?.path;
		if (!executable) throw new AnsweringError('WORKER_UNAVAILABLE');
		const profile = answerProfilePath(browserUid);
		const worker = new BrowserWorker(
			() => {
				if (browsers.get(browserUid)?.worker !== worker) return;
				browsers.delete(browserUid);
				onTabClosed?.();
			},
			(pageId) => {
				if (browsers.get(browserUid)?.worker === worker) onTabClosed?.(pageId);
			}
		);
		const launchCommand = {
			type: 'browser.open',
			executable,
			profile,
			browserUid,
			serverPort: StoreData.get().server.port
		} as const;
		entry = { worker, opening: worker.send(launchCommand, 40000), launchCommand };
		browsers.set(browserUid, entry);
	} else {
		// Chromium 窗口被用户关掉时保留其独立 profile，允许重新打开。
		const current = entry;
		entry.opening = current.opening.then(() => current.worker.send(current.launchCommand, 40000));
	}
	try {
		await entry.opening;
	} catch (error) {
		await closeAnswerBrowser(browserUid).catch(() => {});
		throw error;
	}
	return listAnswerTabs(browserUid);
}

export async function listAnswerTabs(browserUid: string) {
	const entry = browsers.get(browserUid);
	if (!entry || entry.closing) return [];
	await entry.opening;
	const value = await entry.worker.send({ type: 'browser.tabs' }, 15000);
	if (!Array.isArray(value)) throw new AnsweringError('PROTOCOL_MISMATCH');
	return value;
}

export async function closeAnswerBrowser(browserUid: string) {
	const entry = browsers.get(browserUid);
	if (!entry) return;
	if (!entry.closing) {
		entry.closing = entry.opening
			.catch(() => {})
			.then(() => entry.worker.close())
			.finally(() => {
				if (browsers.get(browserUid) === entry) browsers.delete(browserUid);
			});
	}
	await entry.closing;
}

export async function removeAnswerBrowser(browserUid: string) {
	try {
		await closeAnswerBrowser(browserUid);
	} catch {
		// worker 已退出或关闭超时：BrowserWorker.close 已 kill 子进程，继续清理 profile 即可。
	}
	const profile = answerProfilePath(browserUid);
	const removeProfile = () =>
		fs.rm(profile, {
			recursive: true,
			force: true,
			maxRetries: 10,
			retryDelay: 500
		});
	try {
		await removeProfile();
	} catch {
		// Windows 句柄可能尚未释放；后台重试，避免登录态 profile 长期残留。
		Logger('answering-browser').warn('答题 profile 首次清理失败，将后台重试', browserUid);
		setTimeout(() => {
			removeProfile().catch(() => {});
		}, 5000);
		setTimeout(() => {
			removeProfile().catch(() => {});
		}, 15000);
	}
}

export async function detectAnswerPage(browserUid: string, pageId: string) {
	const entry = browsers.get(browserUid);
	if (!entry || entry.closing) throw new AnsweringError('WORKER_UNAVAILABLE');
	await entry.opening;
	const value = await entry.worker.send({ type: 'questions.extract', pageId });
	if (
		typeof value !== 'object' ||
		Array.isArray(value) ||
		!('page' in value) ||
		value.page.pageId !== pageId ||
		(!value.page.blockedReason && (!boundedString(value.page.taskId, 100) || !boundedString(value.page.taskScope, 100)))
	) {
		throw new AnsweringError('PROTOCOL_MISMATCH');
	}
	return value;
}

export async function readAnswerAudio(
	browserUid: string,
	pageId: string,
	pageRevision: string,
	questionId: string,
	signal?: AbortSignal
) {
	const entry = browsers.get(browserUid);
	if (!entry || entry.closing) throw new AnsweringError('WORKER_UNAVAILABLE');
	await entry.opening;
	const value = await entry.worker.send({ type: 'audio.read', pageId, pageRevision, questionId }, 20000, signal);
	if (
		!isRecord(value) ||
		!('data' in value) ||
		!(value.data instanceof Uint8Array) ||
		!value.data.byteLength ||
		value.data.byteLength > MAX_LISTENING_AUDIO_BYTES
	) {
		throw new AnsweringError('QUESTION_AUDIO_UNAVAILABLE');
	}
	const expectedDuration =
		'expectedDuration' in value && typeof value.expectedDuration === 'number' ? value.expectedDuration : undefined;
	return { data: value.data, expectedDuration };
}

export async function applyAnswer(
	browserUid: string,
	command: Omit<WithoutProtocol<Extract<AnswerWorkerCommand, { type: 'question.apply' }>>, 'expiresAt'>,
	signal: AbortSignal
) {
	if (signal.aborted) return 'cancelled';
	const entry = browsers.get(browserUid);
	if (!entry || entry.closing) throw new AnsweringError('WORKER_UNAVAILABLE');
	const value = await entry.worker.send({ ...command, expiresAt: Date.now() + 11000 }, 12000, signal);
	if (value !== 'applied' && value !== 'preserved' && value !== 'partial' && value !== 'cancelled')
		throw new AnsweringError('PROTOCOL_MISMATCH');
	return value;
}

export async function verifyAnswerSubmission(
	browserUid: string,
	pageId: string,
	receiptToken: string,
	signal?: AbortSignal
) {
	const entry = browsers.get(browserUid);
	if (!entry || entry.closing) throw new AnsweringError('SUBMIT_UNKNOWN');
	const value = await entry.worker.send({ type: 'submit.verify', pageId, receiptToken }, 10000, signal);
	if (value !== 'confirmed' && value !== 'pending') throw new AnsweringError('PROTOCOL_MISMATCH');
	return value;
}

export async function submitAnswerPage(browserUid: string, pageId: string, receiptToken: string, signal: AbortSignal) {
	if (signal.aborted) return 'cancelled-before-click';
	const entry = browsers.get(browserUid);
	if (!entry || entry.closing) throw new AnsweringError('SUBMIT_NOT_READY');
	const value = await entry.worker.send(
		{ type: 'submit.perform', pageId, receiptToken, expiresAt: Date.now() + 23000 },
		24000,
		signal
	);
	if (value !== 'confirmed' && value !== 'cancelled' && value !== 'cancelled-before-click')
		throw new AnsweringError('SUBMIT_UNKNOWN');
	return value;
}

export async function advanceAnswerPage(browserUid: string, pageId: string, pageRevision: string, signal: AbortSignal) {
	if (signal.aborted) return 'cancelled';
	const entry = browsers.get(browserUid);
	if (!entry || entry.closing) throw new AnsweringError('NAVIGATION_UNCONFIRMED');
	const value = await entry.worker.send(
		{ type: 'page.next', pageId, pageRevision, expiresAt: Date.now() + 21000 },
		22000,
		signal
	);
	if (value === 'end' || value === 'cancelled') return value;
	if (isRecord(value) && value.state === 'advanced' && boundedString(value.taskScope, 100))
		return { state: 'advanced' as const, taskScope: value.taskScope };
	throw new AnsweringError('PROTOCOL_MISMATCH');
}

app.on('before-quit', () => {
	for (const uid of browsers.keys()) closeAnswerBrowser(uid).catch(() => {});
});
