export type ReadingSection = { scope: string[]; cards: { id: string; indexed: boolean; barrier?: boolean }[] };
export type ReadingText = {
	scope: string[];
	card: string;
	id: string;
	role: string;
	title: string;
	aliases?: string[];
	refs: string[];
	body: string;
	complete: boolean;
	version: string;
};
export type ReadingGroup = {
	scope: string[];
	card: string;
	id: string;
	title?: string;
	cue?: string;
	depends?: boolean;
	refs?: string[];
	sourceId?: string;
	series?: string;
	continues?: string;
	excluded?: boolean;
	localOnly?: boolean;
	multi?: boolean;
	targetScope?: string[];
	parsedPointer?: boolean;
	barrier?: boolean;
	excerpt?: string;
	material: string;
};
type ReadingResult = {
	scope: string[];
	card: string;
	group: string;
	status: 'blocked' | 'review' | 'linked' | 'independent' | 'local';
	reason: string;
	evidence: { key: string; hits: string[] }[];
	source: { card: string; id: string; version: string } | null;
	alternatives: string[][];
};
type Previous = { q: ReadingGroup; out: ReadingResult };
// 纯函数，输入来自同一次采集快照。只输出引用，不复制正文。
const valid = (x?: string) => typeof x === 'string' && x.trim() !== '';
const scopeOK = (s: string[]) => Array.isArray(s) && s.length === 5 && s.every(valid);
const same = (s: string[], t: string[]) => scopeOK(s) && scopeOK(t) && s.every((v, i) => v === t[i]);
const norm = (s?: string) =>
	(s ?? '')
		.normalize('NFKC')
		.toLowerCase()
		.replace(/[‐‑‒–—−]/g, '-')
		.replace(/\s+/g, ' ')
		.trim();
const title = (s?: string) =>
	norm(s)
		.replace(/^reading skill\s*[- ]?\d*\s*[:：]\s*/, '')
		.replace(/\s*\([\p{Script=Han}\s]+\)$/u, '')
		.trim();
const generic = (name: string) =>
	/^(?:reading(?: skill(?:\s*[- ]\s*\d+)?| comprehension)?|exercise|skill practice|test|passage|text)$/.test(name) ||
	/^(?:阅读理解|练习|文稿|课文|文章|材料|章节测验)$/.test(name);
const tokens = (s?: string) => norm(s).match(/[a-z0-9]+|[\p{Script=Han}]/gu) ?? [];
const ref = (s?: string) => norm(s).replace(/^reading skill\s*[- ]\s*(\d+)$/, 'reading skill-$1');
const contains = (body: string, words: string[]) =>
	(' ' + tokens(body).join(' ') + ' ').includes(' ' + words.join(' ') + ' ');

function decide(section: ReadingSection, texts: ReadingText[], q: ReadingGroup, prev?: Previous): ReadingResult {
	const { scope, cards } = section;
	const ids = cards.map((c) => c.id);
	const at = ids.indexOf(q.card);
	const evidence: ReadingResult['evidence'] = [];
	const result = (status: ReadingResult['status'], reason: string, candidates: ReadingText[] = []): ReadingResult => ({
		scope: q.scope,
		card: q.card,
		group: q.id,
		status,
		reason,
		evidence,
		source:
			status === 'linked' ? { card: candidates[0].card, id: candidates[0].id, version: candidates[0].version } : null,
		alternatives: status === 'review' ? candidates.map((t) => [t.card, t.id]) : []
	});
	const review = (why: string, pool?: ReadingText[]) => result('review', why, pool);
	if (!same(scope, q.scope) || at < 0 || !ids.every(valid) || new Set(ids).size !== ids.length)
		return result('blocked', 'invalid_scope_or_card');
	if (q.excluded) return result('independent', 'separate_task');
	if (q.multi) return review('multiple_sources');
	if (q.localOnly || q.material === 'full') return result('local', 'use_local');
	if (!['none', 'title', 'excerpt'].includes(q.material)) return review('unverified_material');

	// 采集器只传题组说明、材料标注与确有指代的题干，不传选项或答案。
	const cue = norm(q.cue);
	const refs = new Set((q.refs ?? []).map(ref).filter(valid));
	for (const m of (cue + ' ' + norm(q.title)).matchAll(/\breading skill\s*[- ]\s*(\d+)\b/g))
		refs.add('reading skill-' + m[1]);
	const previous = /上一篇|上一份文稿|上一段文章|\bprevious (?:passage|text|article)\b/.test(cue);
	const above = /根据上文|上述材料|\b(?:passage|article|text) above\b/.test(cue);
	const pointer = /详见|参见|见文稿|\brefer to\b/.test(cue);
	const dependent =
		q.depends ||
		previous ||
		above ||
		pointer ||
		refs.size ||
		q.continues ||
		q.sourceId ||
		/文中|根据原文|\baccording to the (?:passage|article|text)\b/.test(cue);
	if (!dependent) return result('independent', 'no_dependency');
	if (refs.size > 1) return review('multiple_references');
	if (q.targetScope && !same(scope, q.targetScope)) return result('blocked', 'foreign_reference');
	// 先按范围、目录顺序过滤。相同小标题的材料由本页逻辑处理。
	let pool = texts.filter(
		(t) => same(t.scope, scope) && ids.includes(t.card) && ids.indexOf(t.card) < at && t.role === 'document'
	);
	if (cards.slice(0, at).some((c) => c.indexed !== true)) return review('incomplete_index');
	if (pool.some((t) => !valid(t.id)) || new Set(pool.map((t) => t.id)).size !== pool.length)
		return review('invalid_source_ids');
	const all = pool;
	const tests: [string, (t: ReadingText) => boolean][] = [];
	if (q.sourceId) tests.push(['source_id', (t) => t.id === q.sourceId]);
	if (refs.size) tests.push(['reference', (t) => (t.refs ?? []).map(ref).includes([...refs][0])]);
	if (pointer && !refs.size && !q.sourceId && !q.parsedPointer) return review('unparsed_pointer');
	const name = title(q.title);
	if (name && !generic(name))
		tests.push(['title', (t) => [t.title, ...(t.aliases ?? [])].some((a) => title(a) === name)]);
	const words = tokens(q.excerpt);
	const long =
		words.filter((w) => /^[a-z]/.test(w)).length >= 8 || words.filter((w) => /\p{Script=Han}/u.test(w)).length >= 16;
	if (q.material === 'excerpt' && !words.length) return review('missing_excerpt');
	if (long) {
		// 未读正文不能当作已排除。先用独立元数据缩小范围。
		const possible = all.filter((t) => tests.every(([, test]) => test(t)));
		if (possible.some((t) => !t.complete || !valid(t.body))) return review('body_unavailable', possible);
		tests.push(['excerpt', (t) => contains(t.body, words)]);
	}
	if (previous || (above && !tests.length && !q.continues)) {
		const last = Math.max(-1, ...all.map((t) => ids.indexOf(t.card)));
		if (
			q.barrier ||
			cards.slice(Math.max(0, last), at).some((c) => c.barrier) ||
			(prev && same(prev.q.scope, scope) && ids.indexOf(prev.q.card) > last)
		)
			return review('interrupted');
		tests.push(['previous_page_with_text', (t) => ids.indexOf(t.card) === last]);
	}
	if (q.continues) {
		if (
			!prev ||
			prev.q.id !== q.continues ||
			prev.out.status !== 'linked' ||
			!same(prev.q.scope, scope) ||
			!valid(q.series) ||
			q.series !== prev.q.series ||
			q.barrier
		)
			return review('broken_chain');
		const from = ids.indexOf(prev.q.card);
		if (
			from < 0 ||
			at < from ||
			at - from > 1 ||
			(at !== from && (cards[from].barrier || all.some((t) => t.card === prev.q.card)))
		)
			return review('interrupted');
		tests.push(['continuation', (t) => t.id === prev.out.source?.id]);
	}
	if (!tests.length) return review('insufficient_evidence');
	for (const [key, test] of tests) {
		const hits = all.filter(test);
		evidence.push({ key, hits: hits.map((t) => t.id) });
		pool = pool.filter(test);
	}
	if (!pool.length) {
		const nonempty = evidence.filter((e) => e.hits.length);
		return review(
			nonempty.length ? 'conflict_or_missing_evidence' : 'source_not_found',
			all.filter((t) => nonempty.some((e) => e.hits.includes(t.id)))
		);
	}
	if (pool.length !== 1) return review('ambiguous', pool);
	const t = pool[0];
	if (!t.complete || !valid(t.body) || !valid(t.version)) return review('body_unavailable', pool);
	if (words.length && !contains(t.body, words)) return review('excerpt_mismatch', pool);
	if (q.material === 'excerpt' && !long && !refs.size && !q.sourceId) return review('short_excerpt', pool);
	return result('linked', 'unique_verified', pool);
}

// groups 按小标题目录、页内 DOM 次序排列，包含中途的独立题组。
export function resolve({
	section,
	texts,
	groups
}: {
	section: ReadingSection;
	texts: ReadingText[];
	groups: ReadingGroup[];
}) {
	let prev: Previous | undefined;
	return groups.map((q) => {
		const out = decide(section, texts, q, prev);
		prev = { q, out };
		return out;
	});
}
