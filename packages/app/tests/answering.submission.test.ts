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
const listeningQuestion = `<div class="TiMu listeningQues">
	<audio preload="none" src="/unit.mp3"></audio>
	<div class="listeningItem">
		<div class="clear">(1) [填空题] Write the day ___.</div>
		<input name="listening-childType" type="hidden" value="4">
		<textarea name="day"></textarea>
	</div>
</div>`;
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

	it('提交后答题框跳转评分页，依次使用下一节、下一页和相邻页码，到禁用的末页停止', async () => {
		const page = await browser.newPage();
		const posts: number[] = [];
		try {
			await page.route(origin + '/**', async (route) => {
				const url = new URL(route.request().url());
				const id = Number(url.searchParams.get('workId'));
				const html = (body: string) => route.fulfill({ contentType: 'text/html;charset=utf-8', body });
				if (url.pathname === '/mycourse/studentstudy') {
					return html(`
						<input id="curCourseId" value="1"><input id="curClazzId" value="2"><input id="curChapterId" value="1">
						<div id="mainid"><iframe id="iframe" src="/card?workId=1"></iframe></div>
						<div id="prevNextFocus"><div id="prevNextFocusNext" role="button" onclick="move(2)">下一节</div></div>
						<div id="workpop" hidden><p id="popcontent">确认提交？</p><button id="popok">提交</button></div>
						<button onclick="move(99)">下一页</button>
						<script>
							window.moves = [];
							function move(id) {
								window.moves.push(id);
								curChapterId.value = id;
								prevNextFocus.innerHTML = '';
								setTimeout(() => iframe.src = '/card?workId=' + id, 200);
							}
							function graded(id) {
								if (id === 2) {
									prevNextFocus.innerHTML = '<button disabled onclick="move(3)">下一页</button>';
									setTimeout(() => prevNextFocus.firstChild.disabled = false, 700);
								}
								if (id === 3) setTimeout(() => {
									prevNextFocus.innerHTML = '<div class="pagination"><button onclick="move(2)">2</button>' +
										'<span aria-current="page">3</span><button onclick="move(4)">4</button></div>';
								}, 400);
								if (id === 4) prevNextFocus.innerHTML =
									'<button aria-disabled="true" onclick="move(1)">下一节</button>';
							}
						</script>`);
				}
				if (url.pathname === '/card') {
					return html(`<script>window.attachments = [{jobid:'task-${id}',property:{module:'work'}}];
						setTimeout(() => {
							const quiz = document.createElement('iframe');
							quiz.setAttribute('data', JSON.stringify({jobid:'task-${id}'}));
							quiz.src = '/work/doHomeWorkNew?workId=${id}';
							document.body.replaceChildren(quiz);
						}, 300);</script><body>加载中</body>`);
				}
				if (url.pathname === '/work/doHomeWorkNew') {
					return html(`<div class="testTit_status">待完成</div>
						<form id="form1" method="post" action="${resultPath}?workId=${id}">${radioQuestion}</form>
						<button class="btnSubmit" onclick="btnBlueSubmit()">提交</button>
						<script>
							function btnBlueSubmit(){
								top.workpop.hidden = false;
								top.popok.onclick = async () => {
									top.workpop.hidden = true;
									// 由测试页主动导航，避免浏览器跟随 303 时绕过离线路由。
									const response = await fetch(form1.action, {method:'POST', redirect:'manual'});
									if (${id} === 3 && response.type !== 'opaqueredirect') return;
									if (${id} === 2) {
										const done = document.createElement('div');
										done.className = 'testTit_status testTit_status_complete';
										done.textContent = '已完成';
										document.body.replaceChildren(done);
										top.graded(2);
										return;
									}
									location.replace('/work/selectWorkQuestionYiPiYue?workId=${id}');
								};
							}
						</script>`);
				}
				if (url.pathname === resultPath) {
					posts.push(id);
					if (id === 3)
						return route.fulfill({
							status: 303,
							headers: { location: '/work/selectWorkQuestionYiPiYue?workId=3' }
						});
					// 没有可直接确认成功的 JSON，必须在同一任务点核验重载后的评分页。
					return route.fulfill({ json: { url: '/result' } });
				}
				return html(`<div id="result">加载中</div><script>
					setTimeout(() => {
						result.className='testTit_status testTit_status_complete';
						result.textContent='已完成';
						top.graded(${id});
					}, 350);
				</script>`);
			});
			await page.goto(origin + '/mycourse/studentstudy');
			const adapter = new ChaoxingPage(page, 'graded');
			for (let id = 1; id <= 4; id++) {
				const { page: snapshot } = await adapter.extract();
				expect(snapshot.receiptToken).toBeTruthy();
				await expect(adapter.submit(snapshot.receiptToken!), `第 ${id} 页回执`).resolves.toBe('confirmed');
				const result = await adapter.advance(snapshot.pageRevision);
				if (id === 4) expect(result).toBe('end');
				else expect(result).toMatchObject({ state: 'advanced' });
			}
			expect(posts).toEqual([1, 2, 3, 4]);
			expect(await page.evaluate('window.moves')).toEqual([2, 3, 4]);
		} finally {
			await page.close();
		}
	}, 32000);

	it('下一节禁用但目录仍有后续章节时不误报末页，只有上一节且目录已到末尾时正常结束', async () => {
		const page = await browser.newPage();
		try {
			await page.route(origin + '/**', (route) =>
				route.fulfill({
					contentType: 'text/html;charset=utf-8',
					body: route.request().url().endsWith('/card')
						? '<script>window.attachments=[]</script><div id="hyperlink">课程资料</div>'
						: `<input id="curCourseId" value="1"><input id="curClazzId" value="2"><input id="curChapterId" value="3">
					<div id="mainid"><iframe id="iframe" src="/card"></iframe></div>
					<div id="prevNextFocus">
						<button id="prevNextFocusPrev" onclick="document.body.dataset.clicked=1">上一节</button>
						<button id="prevNextFocusNext" class="disabled" onclick="document.body.dataset.clicked=1">下一节</button>
					</div>
					<div id="coursetree">
						<div><span class="posCatalog_select posCatalog_active">4.2</span></div>
						<div><span class="posCatalog_select" id="later">5.1</span></div>
					</div>`
				})
			);
			await page.goto(origin + '/mycourse/studentstudy');
			const adapter = new ChaoxingPage(page, 'terminal');
			const { page: snapshot } = await adapter.extract();
			await expect(adapter.advance(snapshot.pageRevision)).rejects.toMatchObject({ code: 'NAVIGATION_UNCONFIRMED' });
			await page.locator('#later, #prevNextFocusNext').evaluateAll((elements) => elements.forEach((el) => el.remove()));
			await expect(adapter.advance(snapshot.pageRevision)).resolves.toBe('end');
			expect(await page.locator('body').getAttribute('data-clicked')).toBeNull();
		} finally {
			await page.close();
		}
	}, 20000);

	it('仅点击可用的章节提交链接和本页确认弹窗，忽略暂存与隐藏副本', async () => {
		const page = await browser.newPage();
		let posts = 0;
		try {
			await page.route(origin + '/**', async (route) => {
				if (route.request().method() === 'POST') {
					posts++;
					await route.fulfill({ json: { status: true } });
					return;
				}
				await route.fulfill({
					contentType: 'text/html;charset=utf-8',
					body: `
						<div class="testTit_status">待完成</div>
						<form id="form1" method="post" action="${resultPath}?workid=42">${radioQuestion}</form>
						<div class="ZY_sub">
							<a class="btnSave" onclick="document.body.dataset.saved='yes'">暂时保存</a>
							<a class="btnSubmit" hidden onclick="btnBlueSubmit()">提交</a>
							<a class="btnSubmit workBtnIndex" role="button" aria-disabled="true"
								onclick="btnBlueSubmit();"><span>提交</span></a>
						</div>
						<div id="confirmSubWin" hidden>
							<p id="tipContent">确认提交？</p>
							<a class="bluebtn" role="button" onclick="submitCheckTimes();">确定</a>
						</div>
						<script>
							function btnBlueSubmit() {
								if (document.querySelector('.workBtnIndex').hasAttribute('aria-disabled')) {
									document.body.dataset.early='yes';
									return;
								}
								confirmSubWin.hidden = false;
							}
							function submitCheckTimes() {
								fetch(form1.action + '&ua=pc&formType=1&saveStatus=1&version=1', { method: 'POST' });
							}
						</script>`
				});
			});
			await page.goto(origin + '/quiz');
			const adapter = new ChaoxingPage(page, 'local');
			const { page: initial } = await adapter.extract();
			const submission = adapter.submit(initial.receiptToken!);
			await page.waitForTimeout(600);
			await page.locator('.workBtnIndex').evaluate((el) => el.removeAttribute('aria-disabled'));
			await expect(submission).resolves.toBe('confirmed');
			expect(posts).toBe(1);
			expect(await page.locator('[data-saved], [data-early]').count()).toBe(0);
		} finally {
			await page.close();
		}
	}, 12000);

	it.each([
		['listening', '听力子题回填后提交一次并读取成功回执'],
		['collision', '表单测验编号变化时不沿用旧回执'],
		['bypass', '增加辅助字段后仍阻止同一测验重复提交'],
		['rejected', '确认前明确拒绝且未发送请求时允许重试'],
		['warning', '未完成题目的警告不自动确认，保留具体错误且不发出请求'],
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
				mode === 'media' ? imageQuestion : mode === 'listening' ? listeningQuestion : radioQuestion,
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
				mode === 'warning' ? 'document.querySelector("#popcontent").textContent="您还有未做完的题，确认提交吗？";' : '',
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
				if (mode === 'listening') {
					const [item] = initial.questions;
					expect(item.listening?.audioId).toBeTruthy();
					await expect(
						initialAdapter.apply(initial.pageRevision, item.questionId, item.fingerprint, { blanks: ['Tuesday'] }, true)
					).resolves.toBe('applied');
					await expect(initialAdapter.submit(initial.receiptToken!)).resolves.toBe('confirmed');
					expect(posts).toHaveLength(1);
					expect(new URLSearchParams(posts[0].body).get('day')).toBe('Tuesday');
					expect((await open().extract()).page.previousSubmission).toBe('confirmed');
					return;
				}
				if (mode === 'warning') {
					await expect(initialAdapter.submit(initial.receiptToken!)).rejects.toMatchObject({
						code: 'SUBMIT_CONFIRM_NOT_READY'
					});
					expect(posts).toHaveLength(0);
					expect(await page.locator('#workpop').isVisible()).toBe(true);
					expect((await open().extract()).page.previousSubmission).toBeUndefined();
					return;
				}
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
