import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { ChaoxingPage } from '../src/worker/answering/chaoxing';

const executablePath = process.env.OCS_TEST_CHROMIUM;
const origin = 'https://fixture.chaoxing.com';
const first =
	'When students read a long story, they check each fact carefully. Each small detail may change the meaning.';
const other = 'A critical reader studies the evidence, asks questions and considers the assumptions behind each claim.';
const heading = 'Intensive Reading（详见Reading Skill-1文稿）';
const doc = (n: number, title: string, body: string) =>
	`<article><h2>Reading Skill-${n}: ${title}</h2><p>${body}</p></article>`;
const a = doc(1, 'Intensive Reading', first);
const b = doc(3, 'Critical Reading', other);
const item = (passage: string, id = 'a', stem = 'What is the main idea?') => `
<div class="TiMu"><div class="Zy_TItle"><div class="clearfix">【阅读理解】<div>${passage}</div></div></div>
<div class="readComprehensionQues"><div class="readCompreHensionItem">
<div class="clear">${stem}</div><input type="hidden" name="readCompreHension-childType" value="0">
<ul>${['yes', 'no']
	.map((v) => `<li><label><input type="radio" name="${id}"><span class="after">${v}</span></label></li>`)
	.join('')}</ul>
</div></div></div>`;
const quiz = (index: number) => `<iframe module="work" src="/work/${index}"></iframe>`;
async function fixture(page: Page, cards: string[], tests: Record<string, string>, start = 0) {
	const gets: string[] = [];
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url());
		const html = (body: string) =>
			route.fulfill({ contentType: 'text/html;charset=utf-8', body: '<!doctype html>' + body });
		if (url.pathname === '/mycourse/studentstudy')
			return html(`
			<input id="curCourseId" value="1"><input id="curClazzId" value="2"><input id="curChapterId" value="3">
			<div id="prev_tab"><ul class="prev_ul">${cards
				.map((_, i) => `<li cardid="c${i}" class="${i === start ? 'active' : ''}">Task ${i}</li>`)
				.join('')}</ul></div>
			<div id="mainid"><iframe id="iframe" src="/knowledge/cards?knowledgeid=3&num=${start}"></iframe></div>`);
		if (url.pathname === '/knowledge/cards') {
			gets.push(url.search);
			const index = Number(url.searchParams.get('num'));
			const content = url.searchParams.get('knowledgeid') === '3' ? cards[index] : index === 0 ? b : quiz(1);
			return html(`<script>window.attachments=[]</script><div class="ans-cc" id="pageDiv">${content}</div>`);
		}
		if (url.pathname.startsWith('/work/'))
			return html('<div class="testTit_status">待完成</div>' + tests[url.pathname.slice(6)]);
		if (url.pathname === '/ananas/modules/doc/index.html')
			return html('<article><h2>Intensive Reading</h2><p>' + first + '</p></article>');
		return route.abort();
	});
	await page.goto(origin + '/mycourse/studentstudy');
	const adapter = new ChaoxingPage(page, 'fixture', executablePath);
	const next = async (index: number, chapter = '3') => {
		await page.evaluate(
			async ({ index, chapter }) => {
				document.querySelector<HTMLInputElement>('#curChapterId')!.value = chapter;
				document.querySelectorAll('#prev_tab li').forEach((el, i) => el.classList.toggle('active', i === index));
				const frame = document.querySelector<HTMLIFrameElement>('#iframe')!;
				await new Promise<void>((resolve) => {
					frame.onload = () => resolve();
					frame.src = '/knowledge/cards?knowledgeid=' + chapter + '&num=' + index;
				});
			},
			{ index, chapter }
		);
	};
	return { adapter, gets, next };
}

describe.skipIf(!executablePath)('同章节跨卡文稿', () => {
	let browser: Browser;
	beforeAll(async () => {
		browser = await chromium.launch({ executablePath, headless: true });
	});
	afterAll(async () => {
		await browser?.close();
	});
	function scenario(name: string, fn: (page: Page) => Promise<void>) {
		it(
			name,
			async () => {
				const page = await browser.newPage();
				try {
					await fn(page);
				} finally {
					await page.close();
				}
			},
			20000
		);
	}
	scenario('翻页卸载旧 DOM 后跳过最近一篇，匹配嵌套文稿并实际回填', async (page) => {
		const { adapter, next, gets } = await fixture(
			page,
			[
				'<p>Reading Skill-1: Intensive Reading (精读)</p><p>导语不应进入原文</p><iframe module="insertdoc" src="/ananas/modules/doc/index.html"></iframe>',
				b,
				quiz(2)
			],
			{ 2: item(heading) }
		);
		await adapter.extract();
		await next(1);
		await adapter.extract();
		await next(2);
		const { page: s } = await adapter.extract();
		const q = s.questions[0];
		expect(q.passage).toBe('Intensive Reading\n' + first);
		expect(q.unsupportedReason).toBeUndefined();
		expect(gets).toHaveLength(3);
		await expect(
			adapter.apply(s.pageRevision, q.questionId, q.fingerprint, { optionId: 'option-1' }, true)
		).resolves.toBe('applied');
	});
	scenario('直接进入练习页只读补查，独立处理同页的多篇和多组、冲突、自带全文', async (page) => {
		const { adapter, gets } = await fixture(
			page,
			[a + b, quiz(1)],
			{
				1:
					item(heading) +
					item('Critical Reading', 'b') +
					item('Critical Reading（详见Reading Skill-1文稿）', 'c') +
					item('Local article<br>' + first, 'd') +
					item('节选：When students read a long story, they check each fact carefully...', 'e')
			},
			1
		);
		const { page: s } = await adapter.extract();
		expect(s.questions.map((q) => q.unsupportedReason)).toEqual([
			undefined,
			undefined,
			'QUESTION_CONTENT_UNAVAILABLE',
			undefined,
			undefined
		]);
		expect(s.questions[0].passage).toContain(first);
		expect(s.questions[1].passage).toContain(other);
		expect(s.questions[3].passage).toContain('Local article');
		expect(s.questions[4].passage).toContain(first);
		expect(gets).toEqual(['?knowledgeid=3&num=1', '?knowledgeid=3&num=0']);
	});
	scenario('明确续题继承，泛称不能穿过上一组', async (page) => {
		const { adapter, next } = await fixture(page, [a, quiz(1), quiz(2)], {
			1: item(heading),
			2: item('继续上一组') + item('根据上文', 'b')
		});
		await adapter.extract();
		await next(1);
		expect((await adapter.extract()).page.questions[0].passage).toContain(first);
		await next(2);
		const { page: s } = await adapter.extract();
		expect(s.questions[0].passage).toContain(first);
		expect(s.questions[1].unsupportedReason).toBe('QUESTION_CONTENT_UNAVAILABLE');
	});
	scenario('章节切换且卡片编号重复，禁止旧文稿写回及复用', async (page) => {
		const { adapter, next } = await fixture(page, [a, quiz(1)], { 1: item(heading) }, 1);
		const { page: s } = await adapter.extract();
		const q = s.questions[0];
		expect(q.passage).toContain(first);
		await page.evaluate(() => {
			document.querySelector<HTMLInputElement>('#curChapterId')!.value = '4';
		});
		await expect(
			adapter.apply(s.pageRevision, q.questionId, q.fingerprint, { optionId: 'option-1' }, true)
		).rejects.toMatchObject({ code: 'PAGE_STALE' });
		await next(1, '4');
		const newQ = (await adapter.extract()).page.questions[0];
		expect(newQ.unsupportedReason).toBe('QUESTION_CONTENT_UNAVAILABLE');
		expect(newQ.passage).not.toContain(first);
	});
	scenario('实际点击下一卡前重新提取延迟加载的文稿，标题外的导语不进入正文', async (page) => {
		const { adapter, gets } = await fixture(page, [a, quiz(1)], { 1: item(heading) });
		const source = await adapter.extract();
		await page
			.frameLocator('#iframe')
			.locator('article p')
			.evaluate((e) => {
				e.textContent += ' Extra context loaded.';
			});
		await page.evaluate(() => {
			const tabs = document.querySelectorAll<HTMLElement>('#prev_tab li');
			tabs[1].onclick = () => {
				tabs[0].className = '';
				tabs[1].className = 'active';
				document.querySelector<HTMLIFrameElement>('#iframe')!.src = '/knowledge/cards?knowledgeid=3&num=1';
			};
		});
		await expect(adapter.advance(source.page.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
		expect((await adapter.extract()).page.questions[0].passage).toContain('Extra context loaded.');
		expect(gets).toHaveLength(2);
	});
	scenario('空材料按题干明确指代补全，不为无关题补全', async (page) => {
		const { adapter } = await fixture(
			page,
			[a, quiz(1)],
			{ 1: item('', 'a', '根据上文，作者的观点是什么？') + item('', 'b', 'Which word is a verb?') },
			1
		);
		const { page: s } = await adapter.extract();
		expect(s.questions[0].passage).toContain(first);
		expect(s.questions[1].unsupportedReason).toBe('QUESTION_CONTENT_UNAVAILABLE');
	});
	scenario('一组两个小问均引用上文，不把小问当作新组', async (page) => {
		const children = item('根据上文');
		const start = children.indexOf('<div class="readCompreHensionItem">');
		const end = children.lastIndexOf('</div></div>');
		const two =
			children.slice(0, end) + children.slice(start, end).replaceAll('name="a"', 'name="b"') + children.slice(end);
		const { adapter } = await fixture(page, [a, quiz(1)], { 1: two }, 1);
		const { page: s } = await adapter.extract();
		expect(s.questions.map((q) => q.passage)).toEqual([expect.stringContaining(first), expect.stringContaining(first)]);
	});
	scenario('未标节选但同名且原句为已缓存全文的严格子段', async (page) => {
		const { adapter, next } = await fixture(page, [a, quiz(1)], {
			1: item('Intensive Reading<br>' + first.split('.')[0] + '.')
		});
		await adapter.extract();
		await next(1);
		expect((await adapter.extract()).page.questions[0].passage).toContain(first);
	});
	scenario('图片文稿不能用导语或其他篇名替代', async (page) => {
		const { adapter, next } = await fixture(
			page,
			[doc(1, 'Intensive Reading', first + '<img alt="unread">'), quiz(1)],
			{ 1: item(heading) }
		);
		await adapter.extract();
		await next(1);
		expect((await adapter.extract()).page.questions[0].unsupportedReason).toBe('QUESTION_CONTENT_UNAVAILABLE');
	});
});
