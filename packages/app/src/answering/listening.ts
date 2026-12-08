import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { app } from 'electron';
import type { ListeningAudio } from '@ocs-desktop/common';
import { AnsweringError } from './errors';

// 音频只走本机进程的标准输入，不保存到磁盘，也不传给答题供应商。
const transcribe = `
import io, json, math, sys

try:
    import av
    from faster_whisper import WhisperModel
    model = WhisperModel(sys.argv[1], device="cpu", compute_type="int8", local_files_only=True)
except Exception:
    sys.exit(10)

try:
    audio = io.BytesIO(sys.stdin.buffer.read())
    with av.open(audio) as container:
        if not container.streams.audio or not container.duration or container.duration / av.time_base > 600:
            sys.exit(11)
    audio.seek(0)
    segments, info = model.transcribe(audio, language="en", vad_filter=True)
    expected = float(sys.argv[2])
    if not math.isfinite(info.duration) or not 0 < info.duration <= 600:
        sys.exit(11)
    if expected > 0 and abs(expected - info.duration) > max(1.5, expected * 0.03):
        sys.exit(11)
    lines = [
        f"[{part.start:.1f}-{part.end:.1f}s] {part.text.strip()}"
        for part in segments
        if part.text.strip()
    ]
    if not lines or sum(map(len, lines)) > 12000:
        sys.exit(11)
    print(json.dumps("\\n".join(lines)))
except Exception:
    sys.exit(11)
`;

export async function transcribeListeningAudio({ data, expectedDuration }: ListeningAudio, signal: AbortSignal) {
	const runtime = path.join(app.getPath('userData'), 'answering', 'listening');
	const bundled = app.isPackaged && process.platform === 'win32' && process.arch === 'x64';
	const resources = bundled ? path.join(process.resourcesPath, 'listening') : runtime;
	const python = bundled
		? path.join(resources, 'python', 'python.exe')
		: path.join(runtime, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
	const model = path.join(resources, 'model');
	try {
		await Promise.all([fs.access(python), fs.access(path.join(model, 'model.bin'))]);
	} catch {
		throw new AnsweringError('LISTENING_SETUP_REQUIRED');
	}
	signal.throwIfAborted();
	return new Promise<string>((resolve, reject) => {
		const child = execFile(
			python,
			['-I', '-B', '-c', transcribe, model, String(expectedDuration ?? 0)],
			{ signal, timeout: 180000, windowsHide: true, maxBuffer: 128 * 1024 },
			(error, stdout) => {
				if (error) {
					reject(new AnsweringError(error.code === 10 ? 'LISTENING_SETUP_REQUIRED' : 'LISTENING_TRANSCRIPTION_FAILED'));
					return;
				}
				try {
					const value: unknown = JSON.parse(stdout);
					if (typeof value === 'string' && value.trim() && value.length <= 12500) {
						resolve(value);
						return;
					}
				} catch {
					// 转写子进程只应返回一份 JSON 文本。
				}
				reject(new AnsweringError('LISTENING_TRANSCRIPTION_FAILED'));
			}
		);
		child.stdin?.on('error', () => {});
		child.stdin?.end(data);
	});
}
