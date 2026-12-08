import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { describe, expect, it, vi } from 'vitest';
import { ANSWERING_VERSION } from '@ocs-desktop/common';
import type { QuestionSnapshot } from '@ocs-desktop/common';
import { CodexProvider, codexEnvironment } from '../src/answering/codex';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ spawn, execFile: vi.fn() }));

function fakeSession(threadId: string) {
	const output = new PassThrough();
	const input = new PassThrough();
	const child = Object.assign(new EventEmitter(), {
		stdout: output,
		stdin: input,
		stderr: new PassThrough(),
		kill() {
			output.end();
			queueMicrotask(() => child.emit('close'));
			return true;
		}
	});
	const send = (message: object) => output.write(JSON.stringify(message) + '\n');
	const requests: { method: string; id?: number; params?: Record<string, unknown> }[] = [];
	input.on('data', (data: Buffer) => {
		const request = JSON.parse(data.toString());
		requests.push(request);
		if (request.id === undefined) return;
		const results: Record<string, object> = {
			'account/read': { account: { type: 'chatgpt' } },
			'config/read': { config: {} },
			'thread/start': { thread: { id: threadId } },
			'turn/start': { turn: { id: 'turn-' + threadId } }
		};
		queueMicrotask(() => send({ id: request.id, result: results[request.method] ?? {} }));
	});
	return {
		child,
		requests,
		finish(status: 'completed' | 'failed', questionId: string) {
			if (status === 'completed') {
				const answer = {
					schemaVersion: ANSWERING_VERSION,
					questionId,
					kind: 'judgement',
					status: 'answered',
					rationale: '样题核验',
					abstainReason: null,
					answer: { value: true }
				};
				send({
					method: 'item/completed',
					params: { threadId, item: { type: 'agentMessage', text: JSON.stringify(answer) } }
				});
			}
			send({ method: 'turn/completed', params: { threadId, turn: { status } } });
		}
	};
}

function sample(questionId: string): QuestionSnapshot {
	return {
		questionId,
		kind: 'judgement',
		stem: '1 + 1 = 2',
		options: [true, false].map((truth) => ({ id: String(truth), text: String(truth), truth, attachmentIds: [] })),
		blanks: 0,
		attachments: [],
		fingerprint: questionId,
		existingAnswer: false
	};
}

describe('Codex 独立会话', () => {
	it('同时发出不同会话的请求，按各自的完成消息结算', async () => {
		const first = fakeSession('thread-a');
		const second = fakeSession('thread-b');
		spawn.mockReturnValueOnce(first.child).mockReturnValueOnce(second.child);
		const proxy = 'http://127.0.0.1:7890';
		const provider = new CodexProvider('mock-codex', proxy);
		const abort = new AbortController();
		const a = provider.answer('model', sample('question-a'), [], abort.signal);
		const b = provider.answer('model', sample('question-b'), [], abort.signal);
		const results = Promise.allSettled([a, b]);
		try {
			await vi.waitFor(() => {
				expect(first.requests.some(({ method }) => method === 'turn/start')).toBe(true);
				expect(second.requests.some(({ method }) => method === 'turn/start')).toBe(true);
			});
			const sessions = [first, second].map(({ requests }) => ({
				turn: requests.find(({ method }) => method === 'turn/start')!.params!,
				thread: requests.find(({ method }) => method === 'thread/start')!.params!
			}));
			for (const item of sessions) expect(item.thread.ephemeral).toBe(true);
			for (const [, , options] of spawn.mock.calls) {
				expect(options.env).toMatchObject({ HTTP_PROXY: proxy, HTTPS_PROXY: proxy });
			}
			expect(sessions.map(({ turn }) => turn.threadId)).toEqual(['thread-a', 'thread-b']);
			expect(
				sessions.map(({ turn }) => JSON.parse((turn.input as { text: string }[])[0].text).question.questionId).sort()
			).toEqual(['question-a', 'question-b']);
			const secondId = JSON.parse((sessions[1].turn.input as { text: string }[])[0].text).question.questionId as string;
			second.finish('completed', secondId);
			await expect(secondId === 'question-a' ? a : b).resolves.toMatchObject({
				result: { questionId: secondId, answer: { value: true } }
			});
			first.finish('failed', '');
			await expect(secondId === 'question-a' ? b : a).rejects.toMatchObject({ code: 'CODEX_UNAVAILABLE' });
		} finally {
			abort.abort();
			await results;
		}
	});

	it('不向 Codex CLI 透传用户其他密钥环境变量', () => {
		process.env.OCS_TEST_SECRET = 'super-secret';
		try {
			const env = codexEnvironment();
			expect(env.OCS_TEST_SECRET).toBeUndefined();
			expect(env.OPENAI_API_KEY).toBeUndefined();
			expect(env.PATH).toBe(process.env.PATH);
		} finally {
			delete process.env.OCS_TEST_SECRET;
		}
	});
});
