import { promises as fs } from 'fs';
import path from 'path';
import { isRecord } from '@ocs-desktop/common';

type SubmissionStatus = 'pending' | 'confirmed';

export class SubmissionHistory {
	private readonly entries = new Map<string, SubmissionStatus>();
	private readonly directory?: string;

	constructor(directory?: string) {
		this.directory = directory;
	}

	async status(key: string): Promise<SubmissionStatus | undefined> {
		if (!this.directory) return this.entries.get(key);
		const entry = path.join(this.directory, key);
		try {
			await fs.stat(path.join(entry, 'confirmed'));
			return 'confirmed';
		} catch (error) {
			if (!isRecord(error) || error.code !== 'ENOENT') throw error;
		}
		try {
			await fs.stat(entry);
			return 'pending';
		} catch (error) {
			if (!isRecord(error) || error.code !== 'ENOENT') throw error;
			return undefined;
		}
	}

	// 使用独占创建保留提交状态，确保崩溃或重启后也不会重复点击。
	async begin(key: string) {
		if (!this.directory) {
			if (this.entries.has(key)) return false;
			this.entries.set(key, 'pending');
			return true;
		}
		await fs.mkdir(this.directory, { recursive: true });
		try {
			await fs.mkdir(path.join(this.directory, key));
			return true;
		} catch (error) {
			if (!isRecord(error) || error.code !== 'EEXIST') throw error;
			return false;
		}
	}

	async confirm(key: string) {
		if (!this.directory) {
			this.entries.set(key, 'confirmed');
			return;
		}
		const entry = path.join(this.directory, key);
		await fs.mkdir(entry, { recursive: true });
		await fs.writeFile(path.join(entry, 'confirmed'), '');
	}

	async releaseUnclicked(key: string) {
		if (!this.directory) {
			this.entries.delete(key);
			return;
		}
		try {
			await fs.rmdir(path.join(this.directory, key));
		} catch (error) {
			// 并发/重复释放时目录可能已不存在，不应覆盖调用方原本的提交结果。
			if (!isRecord(error) || error.code !== 'ENOENT') throw error;
		}
	}
}
