import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import type { Browser } from 'playwright-core';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { ChaoxingPage } from '../src/worker/answering/chaoxing';
import { SubmissionHistory } from '../src/worker/answering/submission-history';

const origin = 'https://fixture.chaoxing.com';
const resultPath = '/mooc-ans/work/addStudentWorkNewWeb';
const imageQuestion = [
	'<div class="TiMu"><input name="type1" type="hidden" value="5"><h3>解释术语</h3>',
	'<iframe id="ue" srcdoc=\'<body contenteditable="true"><img alt="原作答"></body>\'></iframe>',
	'<textarea hidden name="answer1"></textarea></div>'
].join('');
const radioQuestion = [
	'<div class="TiMu" id="q-single"><input type="hidden" id="answertype1" value="0">',
	'<div class="Zy_TItle"><div class="clearfix">2 + 2 = ?</div></div>',
	'<ul><li><label><input type="radio" name="one" value="a"><span class="after">A. 3</span></label></li>',
	'<li><label><input type="radio" name="one" value="b" checked><span class="after">B. 4</span></label></li></ul></div>'
].join('');
const executablePath = process.env.OCS_TEST_CHROMIUM;

describe.skipIf(!executablePath)('超星提交保护', () => {
	let browser: Browser;
	beforeAll(async () => {
		browser = await chromium.launch({ executablePath, headless: true });
	});
	afterAll(async () => {
		await browser?.close();
	});

	it.each([
		['collision', '表单测验编号变化时不沿用旧回执'],
		['bypass', '增加辅助字段后仍阻止同一测验重复提交'],
		['rejected', '确认前明确拒绝且未发送请求时允许重试'],
		['early-post', '首次点击已发出 POST 时不再点击最终确认并保留提交保护'],
		['media', '富文本已有图片但提交字段不同步时阻止提交'],
		['legacy', '旧版回执只用于提示重新核验']
	] as const)(
		'%s %s',
		async (mode) => {
			const page = await browser.newPage();
			const history = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-second-audit-'));
			const posts: { id: string | null; body: string }[] = [];
			const open = () => new ChaoxingPage(page, 'quiz', undefined, new SubmissionHistory(history));
			const html = [
				'<div class="testTit_status">待完成</div>',
				'<form id="form1" method="post" action="' + resultPath + '?workId=42">',
				mode === 'media' ? imageQuestion : radioQuestion,
				'</form>',
				'<button class="btnSubmit" onclick="btnBlueSubmit()">提交</button>',
				'<div id="workpop" hidden><p id="popcontent">确认提交？</p><button id="popok">提交</button></div>',
				'<script>',
				'const frame=document.getElementById("ue");',
				'if(frame)frame.onload=()=>{const body=frame.contentDocument.body;const textarea=document.querySelector("[name=answer1]");',
				'window.UE={instants:{test:{body,iframe:frame,textarea,getContentTxt:()=>body.innerText,',
				'setContent:(html)=>{body.innerHTML=html;},sync:()=>{textarea.value=body.innerHTML;}}}};};',
				'let openCount=0;',
				'function btnBlueSubmit(){document.querySelector("#workpop").hidden=false;openCount++;',
				mode === 'rejected' ? 'if(openCount===1)document.querySelector("input[value=a]").checked=true;' : '',
				mode === 'early-post' ? 'if(openCount===1)fetch(document.querySelector("#form1").action,{method:"POST"});' : '',
				'document.querySelector("#popok").onclick=()=>{document.querySelector("#workpop").hidden=true;',
				'const form=document.querySelector("#form1"); fetch(form.action,{method:"POST",body:new URLSearchParams(new FormData(form))});};}',
				'</script>'
			].join('\n');
			try {
				await page.route(origin + '/**', async (route) => {
					const url = new URL(route.request().url());
					if (url.pathname === resultPath) {
						posts.push({ id: url.searchParams.get('workId'), body: route.request().postData() || '' });
						await route.fulfill({ json: { status: true } });
					} else await route.fulfill({ contentType: 'text/html;charset=utf-8', body: html });
				});
				await page.goto(origin + '/quiz');
				if (mode === 'media') await page.waitForFunction(() => !!(window as Window & { UE?: unknown }).UE);
				if (mode === 'legacy') {
					const address = JSON.stringify([origin, '/quiz', '', []]);
					const oldKey = createHash('sha256')
						.update(JSON.stringify([address, address, '']))
						.digest('hex');
					await new SubmissionHistory(history).confirm(oldKey);
				}
				const initialAdapter = open();
				const { page: initial } = await initialAdapter.extract();
				expect(initial.questions).toHaveLength(1);
				expect(initial.receiptToken).toBeTruthy();
				if (mode === 'legacy') {
					expect(initial.previousSubmission).toBe('pending');
					await expect(initialAdapter.verifySubmission(initial.receiptToken!)).resolves.toBe('pending');
					await expect(initialAdapter.submit(initial.receiptToken!)).rejects.toMatchObject({ code: 'SUBMIT_UNKNOWN' });
					expect(posts).toHaveLength(0);
					return;
				}
				if (mode === 'rejected' || mode === 'early-post') {
					const sent = mode === 'early-post';
					await expect(initialAdapter.submit(initial.receiptToken!)).rejects.toMatchObject({
						code: sent ? 'SUBMIT_UNKNOWN' : 'SUBMIT_ANSWER_CHANGED'
					});
					expect(posts).toHaveLength(sent ? 1 : 0);
					if (sent) await page.locator('#workpop').evaluate((el) => el.setAttribute('hidden', ''));
					else await expect(page.locator('#workpop').getAttribute('hidden')).resolves.toBe('');
					const next = open();
					const { page: fresh } = await next.extract();
					if (sent) {
						expect(fresh.previousSubmission).toBe('pending');
						await expect(next.submit(fresh.receiptToken!)).rejects.toMatchObject({ code: 'SUBMIT_UNKNOWN' });
					} else {
						expect(fresh.previousSubmission).toBeUndefined();
						await expect(next.submit(fresh.receiptToken!)).resolves.toBe('confirmed');
					}
					expect(posts).toHaveLength(1);
					return;
				}
				if (mode === 'media') {
					const item = initial.questions[0];
					expect(item).toMatchObject({ kind: 'subjective', existingAnswer: true, existingAnswerComplete: false });
					await expect(
						initialAdapter.apply(initial.pageRevision, item.questionId, item.fingerprint, { text: '候选文本' }, true)
					).resolves.toBe('partial');
					await expect(initialAdapter.submit(initial.receiptToken!)).rejects.toMatchObject({
						code: 'SUBMIT_INCOMPLETE'
					});
					expect(posts).toHaveLength(0);
					expect(await page.frameLocator('#ue').locator('img').getAttribute('alt')).toBe('原作答');
					await page.locator('[name=answer1]').evaluate((field: HTMLTextAreaElement) => {
						field.value = '<img alt="原作答">';
					});
					const next = open();
					const { page: fresh } = await next.extract();
					expect(fresh.questions[0].existingAnswerComplete).toBe(true);
					await expect(next.submit(fresh.receiptToken!)).resolves.toBe('confirmed');
					expect(new URLSearchParams(posts[0].body).get('answer1')).toContain('<img');
					return;
				}
				await expect(initialAdapter.submit(initial.receiptToken!)).resolves.toBe('confirmed');
				expect(posts.map((post) => post.id)).toEqual(['42']);
				await page.locator('#form1').evaluate((el: HTMLFormElement, scenario) => {
					if (scenario === 'collision') {
						el.action = el.action.replace('workId=42', 'workId=43');
						el.querySelector('.clearfix')!.textContent = 'A completely different quiz';
						for (const choice of el.querySelectorAll<HTMLInputElement>('input[type=radio]')) choice.checked = false;
					} else {
						const extra = document.createElement('input');
						Object.assign(extra, { type: 'hidden', name: 'taskId', value: 'job-first' });
						el.append(extra);
					}
				}, mode);
				const reopened = open();
				const { page: fresh } = await reopened.extract();
				expect(fresh.receiptToken).toBeTruthy();
				if (mode === 'collision') {
					expect(fresh.questions[0].fingerprint).not.toBe(initial.questions[0].fingerprint);
					expect(fresh.questions[0].existingAnswer).toBe(false);
					expect(fresh.previousSubmission).toBeUndefined();
					await expect(reopened.verifySubmission(fresh.receiptToken!)).resolves.toBe('pending');
					const item = fresh.questions[0];
					await expect(
						reopened.apply(
							fresh.pageRevision,
							item.questionId,
							item.fingerprint,
							{ optionId: item.options[0].id },
							true
						)
					).resolves.toBe('applied');
					await expect(reopened.submit(fresh.receiptToken!)).resolves.toBe('confirmed');
					expect(posts.map((post) => post.id)).toEqual(['42', '43']);
				} else {
					expect(fresh.previousSubmission).toBe('confirmed');
					await expect(reopened.submit(fresh.receiptToken!)).resolves.toBe('confirmed');
					expect(posts.map((post) => post.id)).toEqual(['42']);
				}
			} finally {
				try {
					await page.close();
				} finally {
					await fs.rm(history, { recursive: true, force: true });
				}
			}
		},
		20000
	);
});
