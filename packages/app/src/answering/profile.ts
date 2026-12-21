import { app, safeStorage } from 'electron';
import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import type { RunSnapshot } from '@ocs-desktop/common';

export function answerProfilePath(browserUid: string) {
	const profileId = createHash('sha256').update(browserUid).digest('hex');
	return path.join(app.getPath('userData'), 'answering', 'profiles', profileId);
}

// 每个分身只保留最后一次自动答题的摘要。与提交历史分开，恢复摘要不能恢复提交权限。
let pending = Promise.resolve();
function summaryPath(uid: string) {
	return path.join(answerProfilePath(uid), 'ocs-last-summary');
}

export function saveAutoSummary({ browserUid, autoSummary }: Pick<RunSnapshot, 'browserUid' | 'autoSummary'>) {
	if (!autoSummary) return;
	const json = JSON.stringify(autoSummary);
	pending = pending
		.then(async () => {
			if (
				!safeStorage.isEncryptionAvailable() ||
				(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
			)
				return;
			const file = summaryPath(browserUid);
			const temporary = file + '.' + randomUUID() + '.tmp';
			try {
				await fs.mkdir(path.dirname(file), { recursive: true });
				await fs.writeFile(temporary, safeStorage.encryptString(json), { mode: 0o600, flag: 'wx' });
				await fs.rename(temporary, file);
			} finally {
				await fs.rm(temporary, { force: true }).catch(() => {});
			}
		})
		.catch(() => {
			// 系统凭证或磁盘不可用时保留内存快照，不中断答题。
		});
}

export async function readAutoSummary(uid: string): Promise<RunSnapshot['autoSummary']> {
	await pending;
	try {
		const data = await fs.readFile(summaryPath(uid));
		return JSON.parse(safeStorage.decryptString(data));
	} catch {
		return undefined;
	}
}

export function flushAutoSummary() {
	return pending;
}
