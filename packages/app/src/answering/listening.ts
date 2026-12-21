import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { app } from 'electron';
import { MAX_LISTENING_MINUTES } from '@ocs-desktop/common';
import type { ListeningAudio } from '@ocs-desktop/common';
import { AnsweringError } from './errors';

const maxTranscriptLength = 30000;
const transcriptionTimeoutMs = 6 * 60 * 1000;

// 音频只走本机进程的标准输入，不保存到磁盘，也不传给答题供应商。
const transcribe = `
import io, json, math, sys

def check_duration(duration):
    if not math.isfinite(duration) or duration <= 0:
        sys.exit(11)
    if duration > ${MAX_LISTENING_MINUTES * 60}:
        sys.exit(12)

try:
    import av
    from faster_whisper import WhisperModel
    model = WhisperModel(sys.argv[1], device="cpu", compute_type="int8", local_files_only=True)
except Exception:
    sys.exit(10)

try:
    audio = io.BytesIO(sys.stdin.buffer.read())
    with av.open(audio) as container:
        if not container.streams.audio or not container.duration:
            sys.exit(11)
        check_duration(container.duration / av.time_base)
    audio.seek(0)
    segments, info = model.transcribe(audio, language="en", vad_filter=True)
    expected = float(sys.argv[2])
    check_duration(info.duration)
    if expected > 0 and abs(expected - info.duration) > max(1.5, expected * 0.03):
        sys.exit(11)
    lines = [
        f"[{part.start:.1f}-{part.end:.1f}s] {part.text.strip()}"
        for part in segments
        if part.text.strip()
    ]
    text = "\\n".join(lines)
    if not text or len(text) > ${maxTranscriptLength}:
        sys.exit(11)
    print(json.dumps(text))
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
			{ signal, timeout: transcriptionTimeoutMs, windowsHide: true, maxBuffer: 256 * 1024 },
			(error, stdout) => {
				if (error) {
					if (error.code === 10) reject(new AnsweringError('LISTENING_SETUP_REQUIRED'));
					else if (error.code === 12) reject(new AnsweringError('LISTENING_TOO_LONG'));
					else if (error.killed && !signal.aborted) reject(new AnsweringError('LISTENING_TIMEOUT'));
					else reject(new AnsweringError('LISTENING_TRANSCRIPTION_FAILED'));
					return;
				}
				try {
					const value: unknown = JSON.parse(stdout);
					if (typeof value === 'string' && value.trim() && value.length <= maxTranscriptLength) {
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
