import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from '../src/worker/answering/reading-resolver';

const example = JSON.parse(readFileSync(new URL('./reading-example.json', import.meta.url)));
const {
	section,
	texts,
	groups: [first]
} = example;
const [a, b] = texts;
const scope = section.scope;
const foreign = [...scope.slice(0, 4), 'chapter-214'];
const base = { scope, card: 'c4', id: 'g', material: 'none', depends: true };
const quote = 'students first identify the main claim. They then examine each sentence';
const second = { ...base, id: 'g2', series: first.series, continues: first.id, card: 'c5' };
const run = (q, candidates = texts, s = section) => resolve({ section: s, texts: candidates, groups: [q] })[0];
function check(out, expected) {
	assert.equal(out.status, expected === 'doc1' || expected === 'doc3' ? 'linked' : expected);
	if (out.status === 'linked') assert.equal(out.source.id, expected);
	else assert.equal(out.source, null);
}
const coLocated = [a, { ...b, card: 'c1' }];
const sameName = [a, { ...b, title: 'Intensive Reading' }];
const cases = [
	['截图指名 1，跳过 3', first, 'doc1'],
	['只采到 3，不能代替 1', first, 'review', [b]],
	['指定文稿无全文', first, 'review', [{ ...a, complete: false }, b]],
	['大小写、全角、连接号和空格', { ...first, cue: '详见 Reading Skill — １ 文稿', title: 'INTENSIVE reading' }, 'doc1'],
	['阅读组只有唯一专名', { ...base, material: 'title', title: 'Critical Reading' }, 'doc3'],
	['专名相同但无阅读依赖', { ...base, depends: false, title: 'Critical Reading' }, 'independent'],
	['通用标题与题型不够', { ...base, title: 'Reading Skill' }, 'review'],
	['根据文章不等于上一篇', { ...base, cue: 'According to the passage' }, 'review'],
	['明确上一篇，取最近的唯一文本', { ...base, cue: '根据上一篇' }, 'doc3'],
	['最近页多文，不能猜最后一篇', { ...base, cue: '根据上文' }, 'review', coLocated],
	['一页两篇，明确编号', first, 'doc1', coLocated],
	['编号与标题相反', { ...first, title: 'Critical Reading' }, 'review'],
	['ID 与编号冲突', { ...first, sourceId: 'doc3' }, 'review'],
	['未知的明确引用禁止按标题兜底', { ...first, cue: '详见卷外附录' }, 'review'],
	['编号和摘录冲突', { ...first, material: 'excerpt', excerpt: b.body }, 'review'],
	['长摘录唯一', { ...base, material: 'excerpt', excerpt: quote }, 'doc1'],
	[
		'中文摘录唯一',
		{ ...base, material: 'excerpt', excerpt: '观察者沿着河岸记录了十种不同鸟类的活动规律' },
		'doc1',
		[{ ...a, body: '清晨，观察者沿着河岸记录了十种不同鸟类的活动规律。' }, b]
	],
	['短摘录不给结论', { ...base, material: 'excerpt', excerpt: 'main claim' }, 'review'],
	['短摘录与明确编号不合', { ...first, material: 'excerpt', excerpt: 'different conclusion' }, 'review'],
	['同名不按距离打破平局', { ...base, title: 'Intensive Reading' }, 'review', sameName],
	['同名用摘录消歧', { ...base, material: 'excerpt', title: 'Intensive Reading', excerpt: quote }, 'doc1', sameName],
	['同摘录多篇', { ...base, material: 'excerpt', excerpt: quote }, 'review', [a, { ...b, body: a.body }]],
	[
		'未读候选也可能包含摘录',
		{ ...base, material: 'excerpt', excerpt: quote },
		'review',
		[a, { ...b, complete: false }]
	],
	['完整正文优先', { ...first, material: 'full' }, 'local'],
	['只要求按本段', { ...first, localOnly: true }, 'local'],
	['独立语法或听力', { ...first, excluded: true }, 'independent'],
	['多材料综合题', { ...first, multi: true }, 'review'],
	['图片或未加载', { ...first, material: 'unknown' }, 'review'],
	['同一小标题不建跨页边', first, 'review', [{ ...a, card: 'c4' }]],
	['后页不回填', first, 'review', [{ ...a, card: 'c5' }]],
	['题组缺少大标题', { ...first, scope: scope.slice(0, 4) }, 'blocked'],
	['明确跨章', { ...first, targetScope: foreign }, 'blocked'],
	['题组不属于当前快照', { ...first, scope: foreign }, 'blocked'],
	[
		'前置卡片未索引',
		first,
		'review',
		texts,
		{ scope, cards: section.cards.map((c, i) => ({ ...c, indexed: i !== 1 })) }
	],
	['相对指代被新边界截断', { ...base, cue: '根据上文', barrier: true }, 'review'],
	['标题和编号相符但版本丢失', first, 'review', [{ ...a, version: '' }]]
];
for (const [name, q, status, candidates, s] of cases) test(name, () => check(run(q, candidates, s), status));

test('范围中任何一项不同都不能参与消歧，不能泄露候选', () => {
	for (let i = 0; i < scope.length; i++) {
		const other = { ...a, scope: scope.with(i, 'other') };
		const out = run(first, [other]);
		check(out, 'review');
		assert.deepEqual(out.alternatives, []);
		assert.ok(out.evidence.every((e) => !e.hits.length));
		assert.deepEqual(run(first, [other, b, a]), run(first));
	}
});
test('同页两组分别指向两文，中间的独立题不继承', () => {
	const groups = [first, { ...base, excluded: true }, { ...base, id: 'last', title: 'Critical Reading' }];
	const results = resolve({ section, texts: coLocated, groups });
	results.forEach((out, i) => check(out, ['doc1', 'independent', 'doc3'][i]));
});
for (const [name, next, status] of [
	['连续练习明确续接', second, 'doc1'],
	['连续练习没有续接信息', { ...second, continues: undefined }, 'review'],
	['其他系列', { ...second, series: 'another' }, 'review'],
	['续题出现独立新全文', { ...second, material: 'full' }, 'local'],
	['续题与标题冲突', { ...second, title: 'Critical Reading' }, 'review'],
	['中间出现新材料', { ...second, barrier: true }, 'review']
])
	test(name, () => check(resolve({ section, texts, groups: [first, next] })[1], status));
test('前组未解决不能沿用', () => check(resolve({ section, texts: [b], groups: [first, second] })[1], 'review'));
test('候选到达次序不影响命中', () => assert.deepEqual(run(first), run(first, [b, a])));
test('同名的导语不是全文来源', () => {
	const intro = { ...a, id: 'intro', role: 'intro' };
	check(run(first, [intro, a]), 'doc1');
	check(run(first, [intro]), 'review');
});
test('跨过独立组后，不能沿用旧绑定或泛称上文', () => {
	for (const q of [second, { ...base, id: 'next', card: 'c5', cue: '根据上文' }]) {
		check(resolve({ section, texts, groups: [first, { ...base, excluded: true }, q] })[2], 'review');
	}
});
test('相邻仅有题组，后一组可以重新点名更早文稿', () => {
	check(
		resolve({ section, texts, groups: [first, { ...base, id: 'next', card: 'c5', title: 'Critical Reading' }] })[1],
		'doc3'
	);
});
test('编号独立成标题', () => check(run({ ...base, title: 'Reading Skill-1' }), 'doc1'));
test('编号与位置不相同，按文稿元数据查找', () => check(run(first, [{ ...a, card: 'c2' }, b]), 'doc1'));
test('材料缺失时不默认读取同名异章记录', () => {
	const out = run(first, [{ ...a, scope: foreign }, b]);
	check(out, 'review');
	assert.equal(out.reason, 'source_not_found');
});
