import type { Frame } from 'playwright-core';
import { LISTENING_FETCH_TIMEOUT_MS, MAX_LISTENING_AUDIO_BYTES } from '@ocs-desktop/common';
import type { ListeningAudio } from '@ocs-desktop/common';

interface Player {
	url: string;
	embedded: boolean;
	duration?: number;
}

export interface AudioSource {
	frame: Frame;
	url: string;
	expectedDuration?: number;
}

function httpsUrl(value: string) {
	try {
		const url = new URL(value);
		return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : undefined;
	} catch {
		return undefined;
	}
}

function isChaoxingHost(host: string) {
	return host === 'chaoxing.com' || host.endsWith('.chaoxing.com');
}

function isAudioHost(url: URL) {
	return (
		isChaoxingHost(url.hostname) ||
		(/^s\d+\.cldisk\.com$/.test(url.hostname) && /^\/sv-[a-z0-9-]+\/audio\//i.test(url.pathname))
	);
}

export async function resolveListeningAudio(owner: Frame, player: Player): Promise<AudioSource | undefined> {
	const playerUrl = httpsUrl(player.url);
	if (!playerUrl) return;
	let frame = owner;
	let address = playerUrl;
	let expectedDuration = player.duration;
	if (player.embedded) {
		const children = owner.childFrames().filter((child) => child.url() === playerUrl.href);
		if (children.length !== 1 || !isChaoxingHost(playerUrl.hostname)) return;
		frame = children[0];
		const media = await frame
			.evaluate(() => {
				const elements = document.querySelectorAll('audio');
				if (elements.length !== 1) return undefined;
				const audio = elements[0];
				const sources = audio.querySelectorAll<HTMLSourceElement>('source[src]');
				return {
					url: audio.currentSrc || audio.src || (sources.length === 1 ? sources[0].src : ''),
					duration: Number.isFinite(audio.duration) ? audio.duration : undefined
				};
			})
			.catch(() => undefined);
		const url = media && httpsUrl(media.url);
		if (!url) return;
		address = url;
		expectedDuration = media?.duration;
	}
	const origin = httpsUrl(frame.url())?.origin ?? httpsUrl(frame.parentFrame()?.url() ?? '')?.origin;
	if (address.origin !== origin && !isAudioHost(address)) return;
	address.hash = '';
	return { frame, url: address.href, expectedDuration };
}

export async function fetchListeningAudio(
	source: AudioSource,
	signal?: AbortSignal
): Promise<ListeningAudio | undefined> {
	// 同源请求使用播放器所在页面已有的会话。跨域请求遵循浏览器的媒体站点策略。
	const result = await source.frame
		.evaluate(
			async ({ url, limit, timeout }) => {
				const response = await fetch(url, {
					credentials: 'same-origin',
					redirect: 'error',
					signal: AbortSignal.timeout(timeout)
				});
				const contentType = response.headers.get('content-type')?.split(';')[0];
				if (
					response.status !== 200 ||
					!response.body ||
					Number(response.headers.get('content-length')) > limit ||
					(!contentType?.startsWith('audio/') &&
						contentType !== 'application/octet-stream' &&
						contentType !== 'video/mp4' &&
						contentType !== 'application/ogg')
				)
					return null;
				const reader = response.body.getReader();
				const chunks: Uint8Array[] = [];
				let total = 0;
				for (;;) {
					const { value, done } = await reader.read();
					if (done) break;
					total += value.length;
					if (total > limit) {
						await reader.cancel();
						return null;
					}
					chunks.push(value);
				}
				if (!total) return null;
				const bytes = new Uint8Array(total);
				let offset = 0;
				for (const chunk of chunks) {
					bytes.set(chunk, offset);
					offset += chunk.length;
				}
				return new Promise<string>((resolve, reject) => {
					const file = new FileReader();
					file.onload = () => resolve(String(file.result).split(',')[1]);
					file.onerror = reject;
					file.readAsDataURL(new Blob([bytes]));
				});
			},
			{ url: source.url, limit: MAX_LISTENING_AUDIO_BYTES, timeout: LISTENING_FETCH_TIMEOUT_MS }
		)
		// 页面内 fetch 因跨域/转址/超时 reject 时得到 undefined，交给下方无会话回退读取；
		// 页面内明确返回 null（状态码/类型/大小不合法）则不回退。
		.catch(() => undefined);
	if (signal?.aborted) return;
	if (result) return { data: Buffer.from(result, 'base64'), expectedDuration: source.expectedDuration };

	// 部分超星 CDN 允许播放器加载及直接读取其原始资源，但不提供跨域读取响应头。只对这些 HTTPS 主机
	// 读取播放器已经声明的资源，用无会话、无转址的请求，不尝试补充凭证。
	const url = httpsUrl(source.url);
	const owner = httpsUrl(source.frame.url());
	if (result === null || !url || !owner || url.origin === owner.origin || !isAudioHost(url)) return;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), LISTENING_FETCH_TIMEOUT_MS);
	const onAbort = () => controller.abort();
	signal?.addEventListener('abort', onAbort, { once: true });
	try {
		const response = await fetch(url, { redirect: 'error', signal: controller.signal });
		const contentType = response.headers.get('content-type')?.split(';')[0];
		if (
			response.status !== 200 ||
			!response.body ||
			Number(response.headers.get('content-length')) > MAX_LISTENING_AUDIO_BYTES ||
			(!contentType?.startsWith('audio/') &&
				contentType !== 'application/octet-stream' &&
				contentType !== 'video/mp4' &&
				contentType !== 'application/ogg')
		) {
			await response.body?.cancel();
			return;
		}
		const reader = response.body.getReader();
		const chunks: Uint8Array[] = [];
		let total = 0;
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			total += value.length;
			if (total > MAX_LISTENING_AUDIO_BYTES) {
				await reader.cancel();
				return;
			}
			chunks.push(value);
		}
		if (total) return { data: Buffer.concat(chunks, total), expectedDuration: source.expectedDuration };
	} catch {
		return undefined;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', onAbort);
	}
}
