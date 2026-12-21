import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { transcribeListeningAudio } from '../src/answering/listening';

// 用标准 Python 执行生产转写脚本，仅替换需要模型文件和音频的两个库。
const python = process.platform === 'win32' ? 'python' : 'python3';
const available =
	spawnSync(python, ['-I', '-c', 'import sys; assert sys.version_info >= (3, 8)'], {
		windowsHide: true
	}).status === 0;
vi.mock('electron', () => ({ app: { getPath: () => '.' } }));
vi.mock('fs', () => ({ promises: { access: async () => {} } }));
vi.mock('child_process', async (importOriginal) => {
	const real = await importOriginal<typeof import('child_process')>();
	return {
		...real,
		execFile: (_file: string, args: string[], options: object, callback: () => void) => {
			const index = args.indexOf('-c') + 1;
			args[index] =
				`
import sys, json, contextlib
from types import SimpleNamespace as Obj
def open_audio(audio):
    duration, _, _ = json.load(audio)
    return contextlib.nullcontext(Obj(duration=duration, streams=Obj(audio=[1])))
def recognize(audio, **kwargs):
    _, duration, text = json.load(audio)
    return [Obj(start=0, end=duration, text=text)], Obj(duration=duration)
sys.modules['av'] = Obj(open=open_audio, time_base=1)
sys.modules['faster_whisper'] = Obj(WhisperModel=lambda *a, **k: Obj(transcribe=recognize))
` + args[index];
			return real.execFile(python, args, options, callback);
		}
	};
});

function transcribe(container: number, decoded: number, expectedDuration: number, text = 'speech') {
	const data = Buffer.from(JSON.stringify([container, decoded, text]));
	return transcribeListeningAudio({ data, expectedDuration }, new AbortController().signal);
}

describe.skipIf(!available)('听力时长与结果回传', () => {
	it('支持超过十分钟的章节录音并完整回传长文本', async () => {
		const text = 'word '.repeat(3000) + 'end';
		await expect(transcribe(606.677, 606.68, 607, text)).resolves.toBe('[0.0-606.7s] ' + text);
		await expect(transcribe(1200, 1200, 1200)).resolves.toContain('speech');
	});

	it('容器或解码时长超限时均返回明确原因', async () => {
		await expect(transcribe(1201, 1200, 1200)).rejects.toMatchObject({ code: 'LISTENING_TOO_LONG' });
		await expect(transcribe(1200, 1201, 1200)).rejects.toMatchObject({ code: 'LISTENING_TOO_LONG' });
	});

	it('不使用残缺音频、空白或超长转写作答', async () => {
		const failed = { code: 'LISTENING_TRANSCRIPTION_FAILED' };
		await expect(transcribe(607, 580, 607)).rejects.toMatchObject(failed);
		await expect(transcribe(607, 607, 607, ' ')).rejects.toMatchObject(failed);
		await expect(transcribe(607, 607, 607, 'a'.repeat(30001))).rejects.toMatchObject(failed);
	});
});
