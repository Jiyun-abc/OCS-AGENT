import { createHash } from 'crypto';
import type { Frame } from 'playwright-core';
import type { QuestionSnapshot } from '@ocs-desktop/common';
import { resolve } from './reading-resolver';
import type { ReadingText, ReadingGroup } from './reading-resolver';

export type ReadingPosition = { scope: string[]; cards: string[]; index: number; labels: string[] };
export type ReadingLink = { position: string; source: string; version: string; card: string };
type Block = { heading: string; body: string; complete: boolean; reference: string };
type Entry = { texts: ReadingText[]; groups: ReadingGroup[]; barrier: boolean; indexed: boolean };

const digest = (body: string) => createHash('sha256').update(body).digest('hex');

// 在已验证的章节卡片或文稿阅读器内执行。补读仅限同源、同 knowledgeid 的前置静态卡片。
// template 内的脚本、图片与任务 iframe 均不执行，不访问测验或提交接口。
async function scan({
	viewer,
	prior,
	chapter,
	index
}: {
	viewer: boolean;
	prior?: number;
	chapter: string;
	index: number;
}) {
	let root: Document | DocumentFragment = document;
	if (prior !== undefined) {
		const url = new URL(location.href);
		if (
			!/\/knowledge\/cards\/?$/i.test(url.pathname) ||
			url.searchParams.get('knowledgeid') !== chapter ||
			url.searchParams.get('num') !== String(index) ||
			prior >= index ||
			prior < 0 ||
			['cardid', 'cardId', 'cardnum'].some((k) => url.searchParams.has(k))
		)
			return;
		url.searchParams.set('num', String(prior));
		const response = await fetch(url, { redirect: 'error', mode: 'same-origin', signal: AbortSignal.timeout(1800) });
		if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return;
		const html = await response.text();
		if (html.length > 2000000) return;
		const template = document.createElement('template');
		template.innerHTML = html;
		root = template.content;
		if (!root.querySelector('#pageDiv.ans-cc') || root.querySelector('iframe,object,embed,.ans-attach-ct')) return;
	} else if (document.readyState !== 'complete') return;
	const shown = (n: Element) =>
		prior !== undefined
			? !n.closest('[hidden],[style*="display:none"]')
			: n.getClientRects().length > 0 && getComputedStyle(n).visibility === 'visible';
	const read = (n: Element) => {
		if (prior === undefined) return (n as HTMLElement).innerText?.trim() || '';
		const copy = n.cloneNode(true) as Element;
		copy.querySelectorAll('script,style,template,[hidden],[style*="display:none"]').forEach((e) => e.remove());
		copy.querySelectorAll('p,div,h1,h2,h3,h4,br').forEach((e) => e.append('\n'));
		return copy.textContent?.trim() || '';
	};
	const excluded = '.TiMu,.questionLi,.CeYan,.readComprehensionQues,.myAnswerBx,.newAnswerBx,form,.ans-job-icon';
	const busy = '[aria-busy="true"],.loading,.lazyload,[data-complete="false"]';
	const page = root.querySelector('#pageDiv.ans-cc') ?? root.querySelector('body');
	if (!page) return;
	const marker =
		Array.from(page.querySelectorAll('p,h1,h2,h3,h4,strong,b'))
			.filter((e) => shown(e) && !e.closest(excluded))
			.map(read)
			.find((s) => s.length < 180 && /^reading skill\s*[-‐‑–— ]\s*\d+\s*[:：]/i.test(s)) || '';
	const selector = 'article,.reading-material,.passage,.document-content,[data-reading-document],.pdfViewer,.textLayer';
	const blocks = Array.from(page.querySelectorAll(selector)).filter(
		(n) => shown(n) && !n.closest(excluded) && !n.parentElement?.closest(selector)
	);
	const frames = Array.from(page.querySelectorAll('iframe')).filter(shown);
	if (
		!blocks.length &&
		!frames.length &&
		(viewer || page.matches('#pageDiv.ans-cc')) &&
		!page.querySelector(excluded) &&
		(viewer || marker || page.querySelector('h1,h2,h3,.passage-title'))
	)
		blocks.push(page);
	const result: Block[] = [];
	for (const n of blocks.slice(0, 32)) {
		if (n.querySelector(excluded) || n.querySelector('iframe')) continue;
		const text = read(n);
		const lines = text
			.split(/\n+/)
			.map((s) => s.trim())
			.filter(Boolean);
		const heading = n.querySelector('h1,h2,h3,h4,.passage-title,.document-title');
		const first = lines[0] || '';
		const name =
			heading && shown(heading) ? read(heading) : first.length <= 150 && !/[.!?。！？]$/.test(first) ? first : '';
		const body = (name && text.startsWith(name) ? text.slice(name.length) : text).trim();
		const pages = n.querySelectorAll('.page[data-page-number]');
		const total = Number(n.getAttribute('data-page-count') || root.querySelector<HTMLInputElement>('#pageNumber')?.max);
		const paged = n.matches('.pdfViewer,.textLayer') || pages.length > 0;
		const verified =
			!paged ||
			(total > 0 &&
				pages.length === total &&
				Array.from(pages).every(
					(p, i) =>
						p.getAttribute('data-page-number') === String(i + 1) && !!p.querySelector('.textLayer')?.textContent?.trim()
				));
		const incomplete =
			!verified ||
			!!n.closest(busy) ||
			!!n.querySelector(busy + ', img, audio, video, svg, ' + (paged ? 'object' : 'canvas,object')) ||
			/加载中|正在加载|^loading\b|(?:\.\.\.|…)\s*$/i.test(body) ||
			(prior === undefined &&
				[n, ...Array.from(n.querySelectorAll('*'))].some((e) =>
					getComputedStyle(e).fontFamily.includes('font-cxsecret')
				));
		result.push({
			heading: name.slice(0, 200),
			body: body.slice(0, 12001),
			reference: n.getAttribute('data-reading-ref') || '',
			complete: !incomplete && body.length >= 35 && body.length + name.length + 1 <= 12000
		});
	}
	return {
		blocks: result,
		marker,
		ready: blocks.length <= 32 && !page.querySelector(busy),
		frames: frames.length,
		barrier: !!page.querySelector('audio,video,iframe[module="insertaudio"],iframe[module="insertvideo"]')
	};
}

function refs(s: string) {
	const value = s.normalize('NFKC').replace(/[‐‑–—]/g, '-');
	const matches = Array.from(value.matchAll(/\breading skill\s*[- ]\s*(\d+)\b/gi), (m) => 'Reading Skill-' + m[1]);
	for (const m of value.matchAll(/\b([Tt]ext|[Pp]assage)\s+([A-Z]|\d+)\b/g)) matches.push(m[1] + ' ' + m[2]);
	return [...new Set(matches)];
}
function makeTexts(p: ReadingPosition, blocks: Block[], marker: string) {
	const card = p.cards[p.index];
	return blocks.map((b, i) => {
		const prefix = blocks.length === 1 ? marker : '';
		const title = b.heading || prefix;
		const labels = refs(b.reference + ' ' + title + ' ' + prefix);
		const identifiers = labels.length || blocks.length !== 1 ? labels : refs(p.labels[p.index]);
		const body = [title, b.body].filter(Boolean).join('\n');
		return {
			scope: p.scope,
			card,
			id: JSON.stringify([card, i]),
			role: 'document',
			title,
			body,
			refs: identifiers,
			complete: b.complete && body.length <= 12000,
			version: digest(JSON.stringify([body, identifiers]))
		};
	});
}

async function collect(card: Frame, frames: Frame[], p: ReadingPosition): Promise<Entry> {
	const args = { chapter: p.scope[4], index: p.index, viewer: false };
	const main = await card.evaluate(scan, args);
	const blocks = main?.blocks ?? [];
	let indexed = !!main?.ready;
	for (const child of card.childFrames().filter((f) => frames.includes(f))) {
		const element = await child.frameElement();
		const moduleName = await element.getAttribute('module').finally(() => element.dispose());
		if (
			moduleName !== 'insertdoc' &&
			moduleName !== 'insertbook' &&
			!/\/ananas\/modules\/(?:pdf|doc|innerbook)\//i.test(child.url())
		)
			continue;
		const start = blocks.length;
		const queue = [child];
		for (const f of queue) {
			queue.push(...f.childFrames().filter((x) => frames.includes(x)));
			const view = await f.evaluate(scan, { ...args, viewer: true });
			if (view?.ready) blocks.push(...view.blocks);
		}
		if (blocks.length === start) blocks.push({ heading: '', body: '', complete: false, reference: '' });
	}
	if (!blocks.length && main?.marker) indexed = false;
	return { texts: makeTexts(p, blocks, main?.marker ?? ''), groups: [], indexed, barrier: !!main?.barrier };
}

const pointer = /详见|参见|见文稿|见原文|\brefer to\b/i;
const cont = /继续(?:阅读)?上(?:一组|一题)|沿用上(?:一组|题)|\b(?:continue with|based on) the same (?:passage|text)\b/i;
const article = (s: string) =>
	/根据上文|上述材料|上一篇|文中|根据原文|作者(?:认为|提到)/.test(s) ||
	/\b(?:previous (?:passage|article|text)|(?:passage|article|text) above)\b/i.test(s) ||
	/\baccording to the (?:passage|text|article)\b/i.test(s);

// 只识别明确依赖原文的小题。完整正文、独立题、听力及图片材料沿用原路径。
function classify(q: QuestionSnapshot, reading: boolean) {
	if (
		q.listening ||
		q.unsupportedReason ||
		q.attachments.some((a) => a.scope === 'passage') ||
		!['single', 'multiple', 'judgement', 'completion', 'subjective'].includes(q.kind)
	)
		return;
	const raw = (q.passage ?? '')
		.normalize('NFKC')
		.replace(/^\s*(?:\d+[.、]?\s*)?【阅读理解】/, '')
		.replace(/\(\s*\d+(?:\.\d+)?\s*分\s*\)/g, '')
		.trim();
	const cue = raw + '\n' + q.stem;
	if (/仅根据(?:本段|所给)|只根据|based only on|read the following|根据下列|阅读以下/i.test(cue)) return;
	const continuation = cont.test(cue);
	const references = refs(cue);
	const named = pointer.test(cue) || references.length > 0;
	if (!reading && !named && !article(q.stem) && !continuation) return;
	const excerpt =
		/节选|摘录|原文片段|\bexcerpt\b|\.{3}|…/i.test(raw) ||
		(/全文|整篇|whole (?:article|text|passage)|entire (?:article|text|passage)/i.test(q.stem) &&
			!raw.includes('\n') &&
			/[.!?。！？]$/.test(raw));
	const clean = raw
		.replace(/[（(]?\s*(?:详见|参见|见文稿|见原文|refer to)[^\n)）]*[)）]?/gi, '')
		.replace(/^(?:节选|摘录|原文片段|excerpt)\s*[:：]?/i, '')
		.trim();
	const lines = clean
		.split(/\n+/)
		.map((t) => t.trim())
		.filter(Boolean);
	const first = lines[0] || '';
	const title = first.length <= 150 && !/[.!?。！？…]/.test(first) && !cont.test(first) && !article(first) ? first : '';
	const instructionOnly = lines.length === 1 && (cont.test(first) || article(first)) && first.length < 85;
	const body = (instructionOnly ? [] : title ? lines.slice(1) : lines)
		.join(' ')
		.replace(/(?:\.{3}|…)+/g, ' ')
		.trim();
	const possibleExcerpt = !!body && !excerpt && !named;
	if (possibleExcerpt && (!reading || !title || body.length < 35)) return;
	if (!title && !body && !named && !continuation && !article(cue) && raw) return;
	return {
		title,
		cue: [raw, q.stem].filter((s) => pointer.test(s) || article(s) || refs(s).length || cont.test(s)).join('\n'),
		material: body ? 'excerpt' : title ? 'title' : 'none',
		excerpt: body,
		refs: references,
		depends: true,
		continuation,
		possibleExcerpt,
		multi: /比较两篇|两篇文章|both passages|compare (?:the )?two (?:texts|passages)/i.test(cue)
	};
}

export class ChapterReading {
	private key = '';
	private entries = new Map<string, Entry>();

	reset() {
		this.entries.clear();
		this.key = '';
	}

	async refreshMaterial(p: ReadingPosition, card: Frame, frames: Frame[]) {
		const key = this.identity(p);
		const entry = this.entries.get(p.cards[p.index]);
		if (!entry || entry.groups.length || this.key !== key) return;
		const next = await collect(card, frames, p);
		if (this.key === key) this.entries.set(p.cards[p.index], next);
	}

	private identity(p: ReadingPosition) {
		return JSON.stringify([p.scope, p.cards]);
	}

	async begin(p: ReadingPosition, card: Frame, frames: Frame[]) {
		const key = this.identity(p);
		if (key !== this.key) this.reset();
		this.key = key;
		const entries = new Map(this.entries);
		const current = await collect(card, frames, p);
		const id = p.cards[p.index];
		entries.set(id, current);
		let checked = false;
		let previousBlock: string | undefined;
		let blockStart = 0;
		const loadMissing = async () => {
			if (checked) return;
			checked = true;
			const missing = p.cards
				.slice(0, p.index)
				.map((c, i) => (entries.get(c)?.indexed ? -1 : i))
				.filter((i) => i >= 0);
			if (missing.length > 8) return;
			await Promise.all(
				missing.map(async (prior) => {
					const data = await card
						.evaluate(scan, { viewer: false, chapter: p.scope[4], index: p.index, prior })
						.catch(() => undefined);
					if (!data?.ready || data.frames || !data.blocks.length) return;
					const texts = makeTexts({ ...p, index: prior }, data.blocks, data.marker);
					if (texts.every((t) => t.complete))
						entries.set(p.cards[prior], { texts, groups: [], barrier: data.barrier, indexed: true });
				})
			);
		};
		return {
			commit: () => {
				if (this.key === key) this.entries = entries;
			},
			match: async (q: QuestionSnapshot, reading: boolean, local: boolean, block?: string) => {
				const input = classify(q, reading);
				// 同一大题的子题共用组前上下文，不让第一个子题截断后面的“根据上文”。
				if (!block || block !== previousBlock) blockStart = current.groups.length;
				previousBlock = block;
				const previous = p.cards
					.slice(0, p.index)
					.flatMap((c) => entries.get(c)?.groups ?? [])
					.concat(current.groups.slice(0, blockStart));
				const last = previous.at(-1);
				const group: ReadingGroup = {
					scope: p.scope,
					card: id,
					id: JSON.stringify([id, current.groups.length]),
					material: 'none',
					excluded: !input || local,
					...input
				};
				current.groups.push(group);
				if (!input || local) return;
				if (input.possibleExcerpt) {
					// 未标“节选”时只在已采集全文中核实。无法证明是严格子段则保留本地材料。
					const simplify = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
					const part = simplify(input.excerpt);
					const longer = p.cards.slice(0, p.index).some((c) =>
						entries.get(c)?.texts.some((t) => {
							const body = simplify(t.body.slice(t.title.length));
							return t.complete && body.length > part.length && body.includes(part);
						})
					);
					if (!longer) {
						group.excluded = true;
						return;
					}
				}
				if (input.multi) return null;
				if (input.continuation) {
					if (!last?.series) return null;
					group.series = last.series;
					group.continues = last.id;
				} else group.series = group.id;
				if (current.texts.length && !input.refs.length && !input.title && !input.excerpt) return null;
				if (!input.possibleExcerpt) await loadMissing();
				const cards = p.cards.map((c) => ({
					id: c,
					indexed: !!entries.get(c)?.indexed,
					barrier: entries.get(c)?.barrier
				}));
				const texts = p.cards.flatMap((c) => entries.get(c)?.texts ?? []);
				const out = resolve({ section: { scope: p.scope, cards }, texts, groups: [...previous, group] }).at(-1);
				const source = texts.find((t) => t.id === out?.source?.id);
				if (!source) {
					group.excluded = true;
					return input.possibleExcerpt ? undefined : null;
				}
				return {
					passage: source.body,
					link: { position: JSON.stringify(p), source: source.id, version: source.version, card: source.card }
				};
			}
		};
	}

	valid(p: ReadingPosition | undefined, link: ReadingLink) {
		return (
			!!p &&
			JSON.stringify(p) === link.position &&
			this.key === this.identity(p) &&
			!!this.entries.get(link.card)?.texts.some((t) => t.id === link.source && t.complete && t.version === link.version)
		);
	}
}
