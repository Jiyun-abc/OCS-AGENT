import { chromium } from 'playwright-core';
import type { BrowserContext, Page } from 'playwright-core';
import { randomUUID } from 'crypto';
import path from 'path';
import { ANSWERING_VERSION, isCancellableAnswerCommand, isRecord, validWorkerCommand } from '@ocs-desktop/common';
import type { AnswerWorkerCommand, AnswerWorkerEvent, AnswerWorkerReply, AnswerWorkerValue } from '@ocs-desktop/common';
import { onParentDisconnect, onParentMessage, sendToParent } from '../parent-channel';
import { AnswerWorkerError, ChaoxingPage, installChaoxingQuestionLayout } from './chaoxing';
import { SubmissionHistory } from './submission-history';
import { showAnsweringHome } from './home';

export function startAnsweringWorker() {
	let context: BrowserContext | undefined;
	const tabs = new Map<string, ChaoxingPage>();
	const operations = new Map<string, AbortController>();
	let commands = Promise.resolve();
	let closing = false;

	function removeTab(pageId: string) {
		if (!tabs.delete(pageId) || closing) return;
		const event: AnswerWorkerEvent = { v: ANSWERING_VERSION, type: 'browser.tab-closed', pageId };
		sendToParent(event);
	}

	function register(page: Page, executablePath: string, submissionHistory: SubmissionHistory) {
		const id = randomUUID();
		tabs.set(id, new ChaoxingPage(page, id, executablePath, submissionHistory));
		page.once('close', () => removeTab(id));
	}

	async function open({
		executable,
		profile,
		browserUid,
		serverPort
	}: Extract<AnswerWorkerCommand, { type: 'browser.open' }>): Promise<true> {
		if (context) {
			await showAnsweringHome(context, browserUid, serverPort);
			return true;
		}
		const browser = await chromium.launchPersistentContext(profile, {
			executablePath: executable,
			headless: false,
			// 真实窗口的视口随窗口尺寸和系统 DPI 变化。
			viewport: null,
			timeout: 25000,
			args: ['--disable-extensions']
		});
		context = browser;
		const submissionHistory = new SubmissionHistory(path.join(profile, 'ocs-submission-history'));
		browser.on('page', (page) => register(page, executable, submissionHistory));
		browser.once('close', () => {
			context = undefined;
			for (const pageId of tabs.keys()) removeTab(pageId);
		});
		for (const page of browser.pages()) register(page, executable, submissionHistory);
		try {
			await installChaoxingQuestionLayout(browser);
			await showAnsweringHome(browser, browserUid, serverPort);
		} catch (error) {
			await browser.close().catch(() => {});
			throw error;
		}
		return true;
	}

	async function execute(
		command: Exclude<AnswerWorkerCommand, { type: 'operation.cancel' }>
	): Promise<AnswerWorkerValue> {
		if (command.type === 'browser.open') return open(command);
		if (command.type === 'browser.close') {
			await context?.close();
			return true;
		}
		if (command.type === 'browser.tabs') {
			const listed = await Promise.all([...tabs.values()].map((item) => item.tab()));
			return listed.filter(({ pageId }) => tabs.has(pageId));
		}
		const item = tabs.get(command.pageId);
		if (!item) throw new AnswerWorkerError('PAGE_NOT_READY');
		if (command.type === 'questions.extract') return item.extract(command.separateAssessments);
		if (command.type === 'audio.read')
			return item.readAudio(command.pageRevision, command.questionId, operations.get(command.id)?.signal);
		if (command.type === 'submit.verify')
			return item.verifySubmission(command.receiptToken, true, operations.get(command.id)?.signal);
		if (command.type === 'submit.perform') {
			return item.submit(command.receiptToken, operations.get(command.id)?.signal, command.expiresAt);
		}
		if (command.type === 'page.next') {
			return item.advance(command.pageRevision, operations.get(command.id)?.signal, command.expiresAt);
		}
		if (command.type === 'question.apply') {
			return item.apply(
				command.pageRevision,
				command.questionId,
				command.fingerprint,
				command.answer,
				command.preserveAnswers,
				command.expiresAt,
				operations.get(command.id)?.signal
			);
		}
		throw new AnswerWorkerError('COMMAND_INVALID');
	}

	function reply(message: AnswerWorkerReply) {
		sendToParent(message);
	}

	onParentMessage((message: unknown) => {
		if (closing || !isRecord(message) || typeof message.id !== 'string' || message.id.length > 100) return;
		if (!validWorkerCommand(message)) {
			reply({
				v: ANSWERING_VERSION,
				id: message.id,
				ok: false,
				code: message.v === ANSWERING_VERSION ? 'COMMAND_INVALID' : 'PROTOCOL_MISMATCH'
			});
			return;
		}
		// 取消请求须立即处理，不能排到正在等待确认弹窗的操作之后。
		if (message.type === 'operation.cancel') {
			operations.get(message.requestId)?.abort();
			return;
		}
		if (isCancellableAnswerCommand(message.type)) operations.set(message.id, new AbortController());
		commands = commands
			.then(async () => {
				if (closing) return;
				try {
					const cancelled = operations.get(message.id)?.signal.aborted;
					const value = !cancelled
						? await execute(message)
						: message.type === 'submit.perform'
						? 'cancelled-before-click'
						: 'cancelled';
					reply({ v: ANSWERING_VERSION, id: message.id, ok: true, value });
				} catch (error) {
					const code =
						error instanceof AnswerWorkerError
							? error.code
							: message.type === 'question.apply'
							? 'APPLY_UNCONFIRMED'
							: message.type === 'questions.extract' || message.type === 'page.next'
							? 'PAGE_NOT_READY'
							: 'WORKER_UNAVAILABLE';
					reply({ v: ANSWERING_VERSION, id: message.id, ok: false, code });
				} finally {
					operations.delete(message.id);
				}
			})
			.catch(() => {});
	});

	function dispose() {
		if (closing) return;
		closing = true;
		for (const operation of operations.values()) operation.abort();
		const timer = setTimeout(() => process.exit(0), 5000);
		commands
			.then(() => context?.close())
			.catch(() => {})
			.finally(() => {
				clearTimeout(timer);
				process.exit(0);
			});
	}

	onParentDisconnect(dispose);
	process.on('SIGINT', dispose);
	process.on('SIGTERM', dispose);
	process.on('unhandledRejection', (reason) => {
		console.error('answering worker unhandledRejection：', reason);
	});
	process.on('uncaughtException', (error) => {
		console.error('answering worker uncaughtException：', error);
		process.exit(1);
	});
}
