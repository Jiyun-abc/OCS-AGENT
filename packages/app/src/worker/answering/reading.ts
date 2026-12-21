import type { Frame } from 'playwright-core';
import type { QuestionSnapshot } from '@ocs-desktop/common';

// 与题目提取共用可见叶子列表。阅读大题的若干子题只算一个来源，批阅页也可能只剩大题本身。
function readingLayout(roots: Element[]) {
	const sources: string[] = [];
	const materials = Array.from(document.querySelectorAll('.passage, .reading-material, .passage-title')).filter(
		(node) => node.getClientRects().length && getComputedStyle(node).visibility === 'visible'
	);
	const before = (a: Element, b: Element) =>
		!a.contains(b) && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
	let blocks = 0;
	let previous: Element | null = null;
	let scope: Element | null | undefined;
	let source: number | 'previous' | null = 'previous';
	const refs = roots.map((root) => {
		const group = root.closest('.readComprehensionQues');
		const block = group?.closest('.TiMu, .questionLi, [id^="sigleQuestionDiv"]') ?? group ?? root;
		const form = block.closest('form, .CeYan');
		if (scope !== undefined && scope !== form) source = null;
		scope = form;
		if (block === previous) return null;
		blocks++;
		// 独立正文也可能是题块的前置兄弟节点。新正文之后不能再沿用旧材料。
		if (materials.some((node) => (!previous || before(previous, node)) && before(node, block))) source = null;
		previous = block;
		const title =
			block.querySelector<HTMLElement>('.Zy_TItle > .clearfix, .mark_name') ??
			block.querySelector<HTMLElement>('.Zy_TItle, :scope > .clear, :scope > h3');
		const text = title?.innerText.normalize('NFC').trim() ?? '';
		if (group || block.querySelector('.readCompreHensionItem') || /【阅读理解】/.test(text)) {
			// 仅读取标题区正文，不能把子题、答题记录、媒体或需要截图的字体当作普通原文。
			source = null;
			if (
				title &&
				title.getClientRects().length &&
				getComputedStyle(title).visibility === 'visible' &&
				text.length >= 40 &&
				text.length <= 12000 &&
				!title.querySelector(
					'img, audio, video, iframe, canvas, svg, .readCompreHensionItem, .newAnswerBx, .myAnswerBx'
				) &&
				!/【听力/.test(text) &&
				![title, ...Array.from(title.querySelectorAll('*'))].some((el) =>
					getComputedStyle(el).fontFamily.includes('font-cxsecret')
				)
			) {
				source = sources.push(text) - 1;
			}
			return null;
		}
		const newMaterial =
			/【听力|(?:阅读|根据)(?:以下|下列|下面)|\bfollowing (?:passage|text|article)\b/i.test(text) ||
			/\b(?:passage|text)\s+(?:[A-Z]|\d+)\s*[:：]/i.test(text) ||
			(text.length > 300 && (title?.querySelectorAll('p').length ?? 0) > 1);
		if (
			block.closest('.listeningQues, .listenComprehensionQues') ||
			block.querySelector('audio, .ans-insertaudio-module, .passage, .reading-material') ||
			newMaterial
		)
			source = null;
		return source;
	});
	return { refs, sources, blocks };
}

// 任务包装层可能嵌套。按卡片 DOM 顺序找紧邻的前一个可见任务，不能按网络加载顺序或跨卡片回溯。
async function previousTask(frame: Frame, card: Frame, frames: Frame[], status: string) {
	let branch = frame;
	while (branch.parentFrame() && branch.parentFrame() !== card) branch = branch.parentFrame()!;
	if (branch.parentFrame() !== card) return;
	if (branch !== frame && (await singleTest(branch, frames, status)) !== frame) return;
	const element = await branch.frameElement();
	try {
		const previous = await element.evaluateHandle((el: Element) => {
			const siblings = Array.from(document.querySelectorAll('iframe, frame')).filter(
				(item) => item.getClientRects().length && getComputedStyle(item).visibility === 'visible'
			);
			return siblings[siblings.indexOf(el) - 1];
		});
		try {
			return await previous.asElement()?.contentFrame();
		} finally {
			await previous.dispose();
		}
	} finally {
		await element.dispose();
	}
}

async function singleTest(task: Frame, frames: Frame[], status: string) {
	let test: Frame | undefined;
	const pending = [task];
	while (pending.length) {
		const child = pending.pop()!;
		const count = await child.locator(status).count();
		if (count > 1 || (count && test)) return;
		if (count) test = child;
		pending.push(...child.childFrames().filter((item) => frames.includes(item)));
	}
	return test;
}

async function previousReading(frame: Frame, card: Frame, frames: Frame[], roots: string, status: string) {
	const task = await previousTask(frame, card, frames, status);
	if (!task || !frames.includes(task)) return;
	// 只接收唯一测验中的唯一阅读大题，不在多个来源之间猜测。
	const test = await singleTest(task, frames, status);
	if (!test) return;
	const prior = await test.locator(roots).evaluateAll(readingLayout);
	if (prior.blocks === 1) return prior.sources[0];
}

export async function readingCandidates(
	frame: Frame,
	card: Frame | undefined,
	frames: Frame[],
	roots: string,
	status: string
) {
	const layout = await frame.locator(roots).evaluateAll(readingLayout);
	const external =
		card && layout.refs.includes('previous') && (await frame.locator(status).count()) === 1
			? await previousReading(frame, card, frames, roots, status)
			: undefined;
	return layout.refs.map((ref) => (ref === 'previous' ? external : ref === null ? undefined : layout.sources[ref]));
}

const ignored = new Set(
	(
		'this that these those with from were have been what which when where their they into about according ' +
		'passage paragraph text article following above statement true false'
	).split(' ')
);

function terms(text: string) {
	const words = text.toLowerCase().match(/[a-z]{4,}|[\p{Script=Han}]+/gu) ?? [];
	return words.flatMap((word) => {
		if (/^[a-z]/.test(word)) return ignored.has(word) ? [] : [word];
		return Array.from(word.slice(1), (_, i) => word.slice(i, i + 2));
	});
}

// 相邻只是候选条件。逐题核对原文中的连续词组和关键词，不能仅凭“判断题”或“the passage”关联。
export function sharesReading(question: QuestionSnapshot, passage: string) {
	if (
		question.passage ||
		question.attachments.some((image) => image.scope === 'passage') ||
		question.listening ||
		question.unsupportedReason ||
		!['judgement', 'single', 'multiple', 'completion', 'subjective'].includes(question.kind)
	)
		return false;
	const stem = question.stem.replace(/【[^】]*】/g, '');
	// 明确指向上文的概括题可能没有重复的实词。普通的“the passage”仍需内容佐证。
	if (
		/\b(?:(?:passage|text|article) above|(?:preceding|above) (?:passage|text|article))\b|根据上文|上述材料/i.test(stem)
	)
		return true;
	const words = terms(stem);
	const source = terms(passage.replace(/【[^】]*】/g, ''));
	const available = new Set(source);
	const distinct = new Set(words);
	const matches = [...distinct].filter((word) => available.has(word)).length;
	const pairs = new Set(source.slice(1).map((word, i) => source[i] + ' ' + word));
	const phrase = words.some((word, i) => i > 0 && pairs.has(words[i - 1] + ' ' + word));
	const reference = /\b(?:passage|paragraph|article|text)\b|上文|原文|文中|上述材料/i.test(stem);
	return (
		(matches >= 3 && matches >= distinct.size * 0.4 && (phrase || reference || matches >= 5)) ||
		(matches >= 2 && (phrase || reference) && matches >= distinct.size * 0.6)
	);
}
