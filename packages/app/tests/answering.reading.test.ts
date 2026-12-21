import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { ChaoxingPage } from '../src/worker/answering/chaoxing';

const executablePath = process.env.OCS_TEST_CHROMIUM;
const origin = 'https://fixture.chaoxing.com';
const industry =
	'Industrial change\nBritain started the First Industrial Revolution using steam engines.\nSouth Africa modernized traditional manufacturing with smart factories.\nJapan connects cyberspace and the physical world.';
const sea =
	'Marine research\nA marine research team discovered rare coral reefs near a remote island.\nDivers used cameras to photograph the coral colonies.';
const pending = '<div class="testTit_status">待完成</div>';
const graded = '<div class="testTit_status testTit_status_complete">已完成</div>';
const choice = (id: string, stem: string, kind = '3') => `<div class="TiMu newTiMu" data="${kind}" id="${id}">
<input type="hidden" id="answertype${id}" value="${kind}">
<div class="Zy_TItle"><div class="clearfix"><span class="newZy_TItle">${
	kind === '3' ? '【判断题】' : '【单选题】'
}</span>${stem}</div></div>
<ul>${(kind === '3' ? ['对', '错'] : ['yes', 'no'])
	.map((v) => `<li><label><input type="radio" name="${id}" value="${v}"><span class="after">${v}</span></label></li>`)
	.join('')}</ul></div>`;
function reading(text: string, completed = true) {
	const title = `<div class="Zy_TItle clearfix"><div class="clearfix font-cxsecret qtContent">
		<span class="newZy_TItle">【阅读理解】</span><div class="article">${text.replaceAll('\n', '<br>')}</div>
	</div></div>`;
	const child = `<div class="readCompreHensionItem"><div class="clear">Private subquestion</div>
 ${
		completed
			? '<div class="newAnswerBx">My answer: B</div>'
			: '<input type="hidden" name="readCompreHension-childType" value="0"><ul>' +
			  '<li><label><input type="radio" name="a">Yes</label></li>' +
			  '<li><label><input type="radio" name="a">No</label></li></ul>'
 }</div>`;
	return `<div class="TiMu newTiMu">${title}${
		completed ? '<form>' + child + '</form>' : '<div class="readComprehensionQues">' + child + '</div>'
	}</div>`;
}
async function course(page: Page, works: string[]) {
	await page.route('**/*', (route) => {
		const path = new URL(route.request().url()).pathname;
		const body =
			path === '/mycourse/studentstudy'
				? '<input id="curCourseId" value="1"><input id="curClazzId" value="2"><input id="curChapterId" value="3"><div id="mainid"><iframe id="iframe" src="/knowledge/cards"></iframe></div>'
				: path === '/knowledge/cards'
				? works.map((_, i) => `<iframe module="work" src="/work/${i}"></iframe>`).join('')
				: path.startsWith('/work/')
				? works[Number(path.split('/').pop())]
				: '';
		return route.fulfill({ contentType: 'text/html;charset=utf-8', body: '<!doctype html>' + body });
	});
	await page.goto(origin + '/mycourse/studentstudy');
	return new ChaoxingPage(page, 'reading', executablePath);
}
describe.skipIf(!executablePath)('章节阅读材料关联', () => {
	let browser: Browser;
	beforeAll(async () => {
		browser = await chromium.launch({ executablePath, headless: true });
	});
	afterAll(async () => {
		await browser?.close();
	});
	it('嵌套测验按卡片顺序关联，前一测验含多篇材料或当前题另有正文时不借用', async () => {
		const page = await browser.newPage();
		try {
			const question = choice('a', 'The First Industrial Revolution began in Britain.');
			const embedded = (body: string) => `<iframe srcdoc="${body.replaceAll('"', '&quot;')}"></iframe>`;
			const adapter = await course(page, [
				embedded(graded + reading(industry)),
				embedded(pending + choice('nested', 'Britain started the First Industrial Revolution.')),
				graded + reading(industry) + reading(sea),
				pending + question,
				graded + reading(industry),
				pending + '<div class="passage">A different account of the First Industrial Revolution.</div>' + question
			]);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.questions).toHaveLength(3);
			expect(snapshot.questions.filter((q) => q.passage)).toMatchObject([
				{ stem: expect.stringContaining('Britain started'), passage: expect.stringContaining(industry) }
			]);
		} finally {
			await page.close();
		}
	}, 15000);

	it('明确引用上文时保留原文，出现新材料、表单或来源不完整时停止关联', async () => {
		const page = await browser.newPage();
		try {
			const related = choice('a', 'The First Industrial Revolution began in Britain.');
			const adapter = await course(page, [
				graded + reading(industry),
				pending +
					'<form>' +
					choice('b', 'What is the main idea of the passage above?', '0') +
					choice('c', 'The passage describes deep sea exploration.') +
					'</form><form>' +
					related +
					'</form>',
				graded + reading(industry + '<img alt="missing diagram">'),
				pending + related,
				graded + reading(industry),
				pending +
					choice('d', 'Read the following passage: The First Industrial Revolution started in Britain.') +
					related
			]);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.questions.map((q) => q.passage)).toEqual([
				expect.stringContaining(industry),
				undefined,
				undefined,
				undefined,
				undefined,
				undefined
			]);
		} finally {
			await page.close();
		}
	}, 15000);
	it('已批阅阅读的全文只传给相邻相关题，不含小题、选项和批阅记录', async () => {
		const page = await browser.newPage();
		try {
			const adapter = await course(page, [
				graded + reading(industry),
				pending +
					'<form>' +
					choice('a', 'The First Industrial Revolution began in Britain.') +
					choice('b', 'South Africa modernized traditional manufacturing with smart factories.') +
					choice('c', 'Japan connects cyberspace and the physical world.') +
					choice('d', 'Marine scientists identified a coral reef.') +
					'</form>'
			]);
			const { page: snapshot } = await adapter.extract(true);
			expect(snapshot.questions).toHaveLength(4);
			for (const q of snapshot.questions.slice(0, 3)) {
				expect(q.kind).toBe('judgement');
				expect(q.passage).toContain(industry);
				expect(q.passage).not.toMatch(/Private|My answer/);
			}
			expect(snapshot.questions[3].passage).toBeUndefined();
			const [first, second] = snapshot.questions;
			await expect(
				adapter.apply(snapshot.pageRevision, first.questionId, first.fingerprint, { value: true }, true)
			).resolves.toBe('applied');
			await page
				.frame({ url: origin + '/work/0' })!
				.locator('.article')
				.evaluate((el) => el.append(' Updated.'));
			await expect(
				adapter.apply(snapshot.pageRevision, second.questionId, second.fingerprint, { value: false }, true)
			).rejects.toMatchObject({ code: 'PAGE_STALE' });
			const next = await adapter.extract();
			expect(next.page.questions[1].fingerprint).not.toBe(second.fingerprint);
		} finally {
			await page.close();
		}
	}, 15000);
	it('连续两组按测验框顺序各自关联，不能跳过独立测验或向后寻找材料', async () => {
		const page = await browser.newPage();
		try {
			const a = choice('a', 'The First Industrial Revolution began in Britain.');
			const b = choice('b', 'Divers used cameras to photograph the coral colonies.');
			const adapter = await course(page, [
				pending + a,
				graded + reading(industry),
				pending + a,
				graded + reading(sea),
				pending + b + a,
				pending + b
			]);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.questions.map((q) => q.passage)).toEqual([
				undefined,
				expect.stringContaining(industry),
				expect.stringContaining(sea),
				undefined,
				undefined
			]);
		} finally {
			await page.close();
		}
	}, 15000);
	it('同表单混合题型使用最近的阅读材料，独立题面、听力及另一表单隔离', async () => {
		const page = await browser.newPage();
		try {
			const a = choice('a', 'The First Industrial Revolution began in Britain.');
			const b = choice('b', 'Divers used cameras to photograph the coral colonies.', '0');
			const adapter = await course(page, [
				pending +
					'<form>' +
					reading(industry, false) +
					a +
					reading(sea, false) +
					b +
					choice(
						'independent',
						'Read the following passage: Divers used cameras to photograph the coral colonies. They returned home.'
					) +
					choice(
						'audio',
						'<audio preload="none" src="/demo.mp3"></audio>Divers used cameras to photograph the coral colonies.'
					) +
					'</form><form>' +
					b +
					'</form>'
			]);
			const { page: snapshot } = await adapter.extract();
			expect(snapshot.questions.map((q) => q.passage)).toEqual([
				expect.stringContaining(industry),
				expect.stringContaining(industry),
				expect.stringContaining(sea),
				expect.stringContaining(sea),
				undefined,
				undefined,
				undefined
			]);
			expect(snapshot.questions[3].kind).toBe('single');
			expect(snapshot.questions[5].listening?.audioId).toBeTruthy();
		} finally {
			await page.close();
		}
	}, 15000);
});
