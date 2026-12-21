import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { ANSWERING_VERSION, DEFAULT_ANSWERING_CONFIG, isTerminalRun } from '@ocs-desktop/common';
import type { AnswerValue, QuestionSnapshot } from '@ocs-desktop/common';
import { getRun, startRun, stopRun } from '../src/answering/controller';
import { AnswerWorkerError, ChaoxingPage } from '../src/worker/answering/chaoxing';
import { AnsweringError } from '../src/answering/errors';

const executablePath = process.env.OCS_TEST_CHROMIUM;
const origin = 'https://fixture.chaoxing.com';
const submitPath = '/mooc-ans/work/addStudentWorkNewWeb';
const courseUrl = origin + '/mycourse/studentstudy';
const context = vi.hoisted(() => ({
	logs: '',
	answer: vi.fn(),
	detect: vi.fn(),
	apply: vi.fn(),
	submit: vi.fn(),
	advance: vi.fn()
}));

vi.mock('electron', () => ({ app: { getPath: () => context.logs }, dialog: {} }));
vi.mock('../src/utils', () => ({ getCurrentWebContents: () => undefined }));
vi.mock('../src/ipc/events', () => ({ sendToRenderer: () => {} }));
vi.mock('../src/answering/listening', () => ({ transcribeListeningAudio: vi.fn() }));
vi.mock('../src/answering/browser-host', () => ({
	detectAnswerPage: context.detect,
	applyAnswer: context.apply,
	submitAnswerPage: context.submit,
	advanceAnswerPage: context.advance
}));
vi.mock('../src/answering/settings', () => ({
	getAnswerConfig: () => ({
		...DEFAULT_ANSWERING_CONFIG,
		primaryProvider: 'workbuddy',
		modelId: 'fixture',
		reviewRounds: 0,
		manualReview: false,
		submitPolicy: 'auto',
		listeningSubmitPolicy: 'auto'
	}),
	getAnswerProvider: async () => ({ answer: context.answer })
}));

// 只替换 IPC 和供应商，控制器和适配器使用真实的任务标识、题目指纹和提交回执。
function connect(adapter: ChaoxingPage) {
	const invoke = async <T>(job: Promise<T>) =>
		job.catch((error) => {
			if (error instanceof AnswerWorkerError) throw new AnsweringError(error.code);
			throw error;
		});
	context.detect.mockImplementation((_uid, _page, separate) => invoke(adapter.extract(separate)));
	context.apply.mockImplementation((_uid, command, signal) =>
		invoke(
			adapter.apply(
				command.pageRevision,
				command.questionId,
				command.fingerprint,
				command.answer as AnswerValue,
				command.preserveAnswers,
				Infinity,
				signal
			)
		)
	);
	context.submit.mockImplementation((_uid, _page, token, signal) => invoke(adapter.submit(token, signal)));
	context.advance.mockImplementation((_uid, _page, revision, signal) => invoke(adapter.advance(revision, signal)));
	context.answer.mockImplementation(async (_model, q: QuestionSnapshot) => ({
		result: { status: 'answered', questionId: q.questionId, kind: q.kind, answer: { optionId: q.options[1].id } }
	}));
}

function quiz(id: string) {
	return `<div class="testTit_status">待完成</div>
		<form id="form1" method="post" action="${submitPath}?workid=${id}&jobid=job-${id}">
			<input type="hidden" id="workId" value="${id}">
			<input type="hidden" name="jobid" value="job-${id}">
			<div class="TiMu"><input type="hidden" name="type1" value="0"><h3>Question ${id}</h3>
			<ul><li><label><input type="radio" name="one" value="a"><span class="after">A</span></label></li>
			<li><label><input type="radio" name="one" value="b"><span class="after">B</span></label></li></ul></div>
		</form><button class="btnSubmit" onclick="btnBlueSubmit()">提交</button>
		<script>
		function btnBlueSubmit() {
			top.workpop.hidden = false;
			top.popok.onclick = async () => {
				top.workpop.hidden = true;
				await fetch(form1.action + '&saveStatus=1', {method:'POST', body:new URLSearchParams(new FormData(form1))});
				location.replace('/graded?workId=${id}');
			};
		}
		</script>`;
}

// 超星的「查看作业」保留阅读大题和只读答案，待批阅时没有完成样式，也没有可提交的 form#form1。
function awaitingGrade(id: string) {
	return `<input type="hidden" id="workId" value="${id}"><input type="hidden" id="answerId" value="answer-${id}">
		<div class="fr testTit_status"><i></i> 待批阅 </div>
		<form name="form1" method="post"><div class="TiMu newTiMu ans-cc singleQuesId">
		<div class="Zy_TItle"><div class="clearfix">Reading material</div></div>
		<div class="readCompreHensionItem"><div class="clear">1. Who?</div>
		<div class="newAnswerBx"><div class="myAnswerBx">My answer</div></div></div></div></form>`;
}

async function loadCourse(page: Page, first = 0) {
	const posts: string[] = [];
	await page.route('**/*', async (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== origin) return route.abort();
		const id = url.searchParams.get('workId') || url.searchParams.get('workid') || '';
		const html = (body: string) => route.fulfill({ contentType: 'text/html;charset=utf-8', body });
		if (url.pathname === '/mycourse/studentstudy') {
			return html(`
				<input id="curCourseId" value="1"><input id="curClazzId" value="2"><input id="curChapterId" value="3">
				<div id="coursetree"><div id="cur3" class="posCatalog_active"><span class="posCatalog_name">阅读训练</span></div>
				<div id="cur4"><span class="posCatalog_name" title="写作训练">写作…</span></div></div>
				<div id="mainid"><input id="chapterIdid" value="3"><input id="cardcount" value="3">
				<div id="prev_tab"><ul class="prev_ul">${[0, 1, 2]
					.map(
						(n) => `
					<li cardid="c${n}" class="${first === n ? 'active' : ''}" onclick="selectTab(${n})">${n + 1} Task</li>`
					)
					.join('')}</ul></div>
				<iframe id="iframe" src="/mooc-ans/knowledge/cards?knowledgeid=3&num=${first}"></iframe></div>
				<div id="workpop" hidden><p id="popcontent">确认提交？</p><button id="popok">提交</button></div>
				<button id="prevNextFocusNext" onclick="nextChapter()">下一节</button>
				<script>
					window.moves = [];
					function selectTab(n){
						moves.push('tab-' + n);
						document.querySelector('.active').classList.remove('active');
						document.querySelectorAll('.prev_ul li')[n].classList.add('active');
						setTimeout(() => iframe.src = '/mooc-ans/knowledge/cards?knowledgeid=3&num=' + n, 180);
					}
					function nextChapter(){
						moves.push('chapter');
						prev_tab.remove();
						cardcount.value = '1';
						curChapterId.value = chapterIdid.value = '4';
						iframe.src = '/mooc-ans/knowledge/cards?knowledgeid=4&num=0';
						prevNextFocusNext.disabled = true;
					}
				</script>`);
		}
		if (url.pathname === '/mooc-ans/knowledge/cards') {
			const n = url.searchParams.get('num');
			const last = url.searchParams.get('knowledgeid') === '4';
			if (n === '0' && !last) {
				// 资料初始有 module，超星的 uParse 在显示时重新创建 iframe，只留下任务编号和播放器地址。
				const materials = ['insertvideo', 'insertvideo', 'insertdoc', 'insertdoc'];
				return html(`
				<script>window.mArg = {attachments:${JSON.stringify(
					materials.map((module, index) => ({ jobid: 'material-' + index, property: { module } })).reverse()
				)}}</script>
				<div id="pageDiv" class="ans-cc"><p>Reading skill</p>
				${materials
					.map((module, i) => {
						const video = module === 'insertvideo';
						const type = video ? 'ans-insertvideo-online' : 'insertdoc-online-pdf';
						return `<div class="ans-attach-ct">
						<div class="ans-job-icon">任务点已完成</div>
						<iframe jobid="material-${i}" class="ans-attach-online ${type}"
							src="/ananas/modules/${video ? 'video' : 'pdf'}/index.html?v=1"></iframe></div>`;
					})
					.join('')}</div>`);
			}
			const ids = last ? [5] : n === '1' ? [1, 2, 3] : [4];
			return html(`<script>window.attachments = ${JSON.stringify(
				ids
					.slice()
					.reverse()
					.map((i) => ({ jobid: 'job-' + i, property: { module: 'work' } }))
			)}</script>
				${ids
					.map(
						(i) => `<iframe module="work" data='{"_jobid":"job-${i}"}' src="/work/doHomeWorkNew?workId=${i}"></iframe>`
					)
					.join('')}`);
		}
		if (url.pathname === '/ananas/modules/video/index.html') return html('<video id="video_html5_api"></video>');
		if (url.pathname === '/ananas/modules/pdf/index.html') return html('<iframe id="wpsView" src="/preview"></iframe>');
		if (url.pathname === '/work/doHomeWorkNew') return html(quiz(id));
		if (url.pathname === submitPath) {
			const value = new URLSearchParams(route.request().postData() || '').get('one');
			posts.push(id + '-' + value);
			return route.fulfill({ json: { status: true } });
		}
		if (url.pathname === '/graded')
			return html(`
			<input type="hidden" id="workId" value="${id}"><div id="statusBox">加载中</div>
			<script>setTimeout(()=>{
				statusBox.className='testTit_status testTit_status_complete';
				statusBox.textContent='已完成';
			},200)</script>`);
		return html('<p>资料</p>');
	});
	await page.goto(courseUrl);
	return posts;
}

// 章节第二个标签中视频、测验和讨论区共存。清单顺序与 DOM 顺序不同，讨论区只有 property._jobid。
async function loadMixedCard(page: Page, ids: number[]) {
	const posts = await loadCourse(page, 2);
	const html = (body: string) => ({ contentType: 'text/html;charset=utf-8', body });
	await page.route('**/ananas/modules/insertbbs/index.html', (route) =>
		route.fulfill(html('<iframe id="frame_content" src="/mooc-ans/bbscircle/chapter"></iframe>'))
	);
	await page.route('**/ananas/modules/work/index.html?workId=*', (route) => {
		const id = new URL(route.request().url()).searchParams.get('workId');
		return route.fulfill(html(`<iframe id="frame_content" src="/mooc-ans/api/work?workId=${id}"></iframe>`));
	});
	await page.route('**/mooc-ans/api/work?workId=*', (route) =>
		route.fulfill(html(quiz(new URL(route.request().url()).searchParams.get('workId')!)))
	);
	await page.route('**/graded?workId=*', (route) => {
		const id = new URL(route.request().url()).searchParams.get('workId');
		return route.fulfill(
			html(`<input type="hidden" id="workId" value="${id}">
			<div class="fr testTit_status testTit_status_complete">已完成</div>
			<div class="TiMu newTiMu ans-cc singleQuesId">只读</div>`)
		);
	});
	await page.route('**/knowledge/cards?knowledgeid=3&num=1', (route) => {
		const attachments = [
			{ property: { module: 'insertbbs', _jobid: 'discussion' } },
			{ jobid: 'video', property: { module: 'insertvideo' } },
			...ids.map((id) => ({ jobid: 'job-' + id, property: { module: 'work' } }))
		];
		return route.fulfill(
			html(`<script>window.attachments=${JSON.stringify(attachments)};
			window.mArg={attachments:structuredClone(window.attachments)}</script>
			<iframe jobid="video" src="/ananas/modules/video/index.html"></iframe>
			${ids
				.map(
					(id) => `<iframe jobid="job-${id}" data='{"_jobid":"job-${id}","jobid":"job-${id}"}'
				src="/ananas/modules/work/index.html?workId=${id}"></iframe>`
				)
				.join('')}
			<iframe module="insertbbs" data='{"_jobid":"discussion"}' src="/ananas/modules/insertbbs/index.html"></iframe>`)
		);
	});
	await page.evaluate(() => {
		document.querySelectorAll('#prev_tab li')[2].remove();
		document.querySelectorAll('#prev_tab li')[1].className = 'active';
		document.querySelector<HTMLInputElement>('#cardcount')!.value = '2';
		document.querySelector<HTMLIFrameElement>('#iframe')!.src = '/mooc-ans/knowledge/cards?knowledgeid=3&num=1';
	});
	await page
		.frameLocator('#iframe')
		.frameLocator('[module=insertbbs]')
		.frameLocator('#frame_content')
		.getByText('资料')
		.waitFor();
	return posts;
}

describe.skipIf(!executablePath)('章节内多任务', () => {
	let browser: Browser;
	beforeAll(async () => {
		context.logs = await fs.mkdtemp(path.join(os.tmpdir(), 'ocs-multitask-'));
		browser = await chromium.launch({ executablePath, headless: true });
	});
	afterAll(async () => {
		await browser?.close();
		if (context.logs) await fs.rm(context.logs, { recursive: true, force: true });
	});

	it('从资料页启动，按页面顺序提交三份测验，再切第三个标签和下一章节，各答各交一次', async () => {
		const page = await browser.newPage();
		let runId = '';
		try {
			const posts = await loadCourse(page);
			await gradedPlayers(page);
			const adapter = new ChaoxingPage(page, 'course');
			const tab = await adapter.tab();
			expect(tab.taskId).toBeTruthy();
			expect(tab.hasQuestions).toBe(false);
			const preview = await adapter.extract();
			expect(preview.page.taskId).toBe(tab.taskId);
			expect(preview.page.questions).toEqual([]);
			expect(await page.evaluate('window.moves')).toEqual([]);
			connect(adapter);
			runId = startRun({
				schemaVersion: ANSWERING_VERSION,
				browserUid: 'offline',
				pageId: 'course',
				taskId: tab.taskId!,
				commandId: randomUUID(),
				confirmProviderData: true,
				manualSubmitForMultiple: true
			}).runId;
			await vi.waitFor(
				() => {
					const run = getRun(runId);
					expect(
						isTerminalRun(run.state) ||
							['AWAITING_SUBMIT', 'BLOCKED_MANUAL', 'AWAITING_MANUAL_REVIEW'].includes(run.state),
						run.state
					).toBe(true);
				},
				{ timeout: 33000, interval: 100 }
			);
			expect(getRun(runId)).toMatchObject({
				state: 'COMPLETED',
				pageNumber: 6,
				autoSummary: {
					submitted: 5,
					start: { directory: '阅读训练', page: '第 1 页 · 1 Task', pageNumber: 1 },
					end: { directory: '写作训练', page: '第 1 页', pageNumber: 6 }
				},
				taskUsage: { calls: 5 },
				submission: 'confirmed'
			});
			expect(posts).toEqual(['1-b', '2-b', '3-b', '4-b', '5-b']);
			expect(context.answer.mock.calls.map(([, item]) => item.stem)).toEqual(
				[1, 2, 3, 4, 5].map((i) => 'Question ' + i)
			);
			expect(await page.evaluate('window.moves')).toEqual(['tab-1', 'tab-2', 'chapter']);
		} finally {
			if (runId) await stopRun(runId);
			await page.close();
		}
	}, 40000);

	// 已批阅作业保留题干里的播放器，它在 #reader 内创建没有 id 的 audio。
	const playerPath = '/ananas/common-modules/audioplay/audioplay.html';
	const gradedListening = (id: string) => `
		<input type="hidden" id="workId" value="${id}">
		<div class="fr testTit_status testTit_status_complete">已完成</div>
		<div class="TiMu newTiMu ans-cc singleQuesId">
			<div class="Zy_TItle clearfix"><span class="newZy_TItle">【听力单选题】</span>
			<iframe class="ans-insertaudio-module" module="_insertaudio" src="${playerPath}?objectid=${id}"></iframe></div>
			<div class="myAnswerBx">我的答案</div>
		</div>`;

	async function gradedPlayers(page: Page) {
		await page.route('**/graded?workId=*', (route) =>
			route.fulfill({
				contentType: 'text/html;charset=utf-8',
				body: gradedListening(new URL(route.request().url()).searchParams.get('workId')!)
			})
		);
		await page.route('**' + playerPath + '?*', (route) =>
			route.fulfill({
				contentType: 'text/html;charset=utf-8',
				body: '<div id="reader"><audio controls preload="none"><source src="/recording.mp3"></audio></div>'
			})
		);
	}

	it.each([1, 2])(
		'第 %i 个标签提交完毕后评分页仍含播放器，最后一份回执确认后只翻一次',
		async (first) => {
			const page = await browser.newPage();
			try {
				const posts = await loadCourse(page, first);
				await gradedPlayers(page);
				const adapter = new ChaoxingPage(page, 'graded-listening');
				const ids = first === 1 ? [1, 2, 3] : [4];
				for (const id of ids) {
					const { page: current } = await adapter.extract(true);
					expect(current.questions.map((q) => q.stem)).toEqual(['Question ' + id]);
					const q = current.questions[0];
					await adapter.apply(current.pageRevision, q.questionId, q.fingerprint, { optionId: q.options[1].id }, true);
					await expect(adapter.submit(current.receiptToken!)).resolves.toBe('confirmed');
					await page
						.frameLocator('#iframe')
						.frameLocator('iframe')
						.nth(ids.indexOf(id))
						.frameLocator('iframe')
						.locator('audio')
						.waitFor({ state: 'attached' });
					await expect(adapter.advance(current.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
					expect(await page.evaluate('window.moves')).toEqual(
						id === ids.at(-1) ? [first === 1 ? 'tab-2' : 'chapter'] : []
					);
				}
				expect(posts).toEqual(ids.map((id) => id + '-b'));
				expect((await adapter.extract(true)).page.questions[0].stem).toBe(first === 1 ? 'Question 4' : 'Question 5');
			} finally {
				await page.close();
			}
		},
		25000
	);

	it('重开已交听力页可直接继续，回放框不能掩盖待答、未挂载或未知内容', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page, 2);
			await gradedPlayers(page);
			const card = page.frameLocator('#iframe');
			const work = card.frameLocator('iframe');
			await work.locator('body').evaluate((body, html) => (body.innerHTML = html), gradedListening('4'));
			const player = work.frameLocator('iframe');
			await player.locator('audio').waitFor({ state: 'attached' });
			const adapter = new ChaoxingPage(page, 'reopened-listening');
			expect((await adapter.tab()).taskId).toBeTruthy();
			await player
				.locator('audio')
				.evaluate((el) => el.insertAdjacentHTML('afterend', '<div class="testTit_status">待完成</div>'));
			expect((await adapter.tab()).taskId).toBeUndefined();
			await player.locator('.testTit_status').evaluate((el) => el.remove());
			await card.locator('body').evaluate(() => {
				const view = window as Window & { attachments: unknown[] };
				view.attachments.push({ jobid: 'unloaded', property: { module: 'work' } });
			});
			expect((await adapter.tab()).taskId).toBeUndefined();
			await card.locator('body').evaluate(() => (window as Window & { attachments: unknown[] }).attachments.pop());
			await page.route('**/unknown-player', (route) =>
				route.fulfill({ contentType: 'text/html', body: '<audio controls></audio>' })
			);
			await work.locator('iframe').evaluate((el: HTMLIFrameElement) => (el.src = '/unknown-player'));
			await player.locator('audio:not([preload])').waitFor({ state: 'attached' });
			expect((await adapter.tab()).taskId).toBeUndefined();
			await work.locator('iframe').evaluate((el: HTMLIFrameElement, src) => (el.src = src), playerPath + '?objectid=4');
			await player.locator('#reader audio').waitFor({ state: 'attached' });
			const { page: current } = await adapter.extract(true);
			expect(current.questions).toEqual([]);
			await expect(adapter.advance(current.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
			expect(posts).toEqual([]);
			expect(await page.evaluate('window.moves')).toEqual(['chapter']);
		} finally {
			await page.close();
		}
	}, 15000);

	it('已完成、待批阅和一题五问并存时，只识别第一个可答题并提交，待批阅后才换卡', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page, 1);
			const card = page.frameLocator('#iframe');
			const view = (i: number) => card.frameLocator('iframe').nth(i);
			await view(0)
				.locator('.testTit_status')
				.evaluate((el) => el.classList.add('testTit_status_complete'));
			await view(1)
				.locator('body')
				.evaluate((body, html) => (body.innerHTML = html), awaitingGrade('2'));
			await view(2)
				.locator('.TiMu')
				.evaluate((el) => {
					el.innerHTML = `<div class="Zy_TItle"><div class="clearfix"><p>Reading project</p>
					<p>1. Who? 2. What? 3. When? 4. Where? 5. Why?</p></div></div>
					<textarea name="one"></textarea><input type="hidden" id="answertype123" value="6">`;
				});
			await page.route('**/graded?workId=3', (route) =>
				route.fulfill({ contentType: 'text/html;charset=utf-8', body: awaitingGrade('3') })
			);
			const adapter = new ChaoxingPage(page, 'reading');
			const tab = await adapter.tab();
			const { page: current } = await adapter.extract(true);
			expect(current.questions).toHaveLength(1);
			expect(tab.multiplePendingAssessments).toBe(false);
			expect(current.taskId).toBe(tab.taskId);
			expect(current.receiptToken).toBeTruthy();
			const q = current.questions[0];
			expect(q.kind).toBe('subjective');
			expect(q.stem).toContain('Reading project 1. Who?');
			const text = '1. Clara 2. Reading 3. July 4. Library 5. To help';
			await adapter.apply(current.pageRevision, q.questionId, q.fingerprint, { text }, true);
			await expect(adapter.submit(current.receiptToken!)).resolves.toBe('confirmed');
			await expect(adapter.advance(current.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
			expect(posts).toEqual(['3-' + text]);
			expect(await page.evaluate('window.moves')).toEqual(['tab-2']);
		} finally {
			await page.close();
		}
	}, 18000);

	it('连续三份测验转为待批阅，依次核对回执，每份只交一次', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page, 1);
			await page.route('**/graded?workId=*', (route) =>
				route.fulfill({
					contentType: 'text/html;charset=utf-8',
					body: awaitingGrade(new URL(route.request().url()).searchParams.get('workId')!)
				})
			);
			const adapter = new ChaoxingPage(page, 'grading');
			for (let id = 1; id <= 3; id++) {
				const { page: current } = await adapter.extract(true);
				expect(current.questions.map((q) => q.stem)).toEqual(['Question ' + id]);
				const q = current.questions[0];
				await adapter.apply(current.pageRevision, q.questionId, q.fingerprint, { optionId: q.options[1].id }, true);
				await expect(adapter.submit(current.receiptToken!)).resolves.toBe('confirmed');
				await expect(adapter.submit(current.receiptToken!)).resolves.toBe('confirmed');
				await expect(adapter.advance(current.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
				expect(await page.evaluate('window.moves')).toEqual(id === 3 ? ['tab-2'] : []);
			}
			expect(posts).toEqual(['1-b', '2-b', '3-b']);
		} finally {
			await page.close();
		}
	}, 20000);

	it('多份测验交完后任务框改用 jobid 或仅保留测验编号，按清单核齐后只切换一次', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page, 1);
			const adapter = new ChaoxingPage(page, 'rebuilt');
			const card = page.frameLocator('#iframe');
			for (let id = 1; id <= 3; id++) {
				const { page: current } = await adapter.extract(true);
				const q = current.questions[0];
				await adapter.apply(current.pageRevision, q.questionId, q.fingerprint, { optionId: q.options[1].id }, true);
				await expect(adapter.submit(current.receiptToken!)).resolves.toBe('confirmed');
				const frame = card.locator('iframe').nth(id - 1);
				await card
					.frameLocator('iframe')
					.nth(id - 1)
					.getByText('已完成')
					.waitFor();
				await frame.evaluate((el, id) => {
					el.removeAttribute('data');
					if (id === 1) el.setAttribute('jobid', 'job-' + id);
				}, id);
				await expect(adapter.advance(current.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
				expect(await page.evaluate('window.moves')).toEqual(id === 3 ? ['tab-2'] : []);
			}
			expect(posts).toEqual(['1-b', '2-b', '3-b']);
		} finally {
			await page.close();
		}
	}, 25000);

	it.each([[1], [3]])(
		'视频和章节讨论区同页时，逐份确认 %i 份测验后进入下一节',
		async (count) => {
			const page = await browser.newPage();
			try {
				const ids = Array.from({ length: count }, (_, i) => i + 1);
				const posts = await loadMixedCard(page, ids);
				const adapter = new ChaoxingPage(page, 'mixed');
				for (const id of ids) {
					const { page: current } = await adapter.extract(true);
					const q = current.questions[0];
					expect(q.stem).toBe('Question ' + id);
					await adapter.apply(current.pageRevision, q.questionId, q.fingerprint, { optionId: q.options[1].id }, true);
					await expect(adapter.submit(current.receiptToken!)).resolves.toBe('confirmed');
					await expect(adapter.advance(current.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
					expect(await page.evaluate('window.moves')).toEqual(id === count ? ['chapter'] : []);
				}
				expect(posts).toEqual(ids.map((id) => id + '-b'));
				expect((await adapter.extract(true)).page.questions[0].stem).toBe('Question 5');
			} finally {
				await page.close();
			}
		},
		30000
	);

	it('重新进入已交的混合卡只翻页，不重交，讨论区不能掩盖未加载的测验或未知框架', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadMixedCard(page, [1]);
			const card = page.frameLocator('#iframe');
			const work = card.frameLocator('iframe[jobid="job-1"]').frameLocator('#frame_content');
			await work.locator('body').evaluate((body) => {
				body.innerHTML =
					'<div class="fr testTit_status testTit_status_complete">已完成</div><div class="TiMu newTiMu ans-cc singleQuesId">只读</div>';
			});
			const adapter = new ChaoxingPage(page, 'reopened');
			expect((await adapter.tab()).taskId).toBeTruthy();
			const discussion = card.locator('iframe[module="insertbbs"]');
			await discussion.evaluate((el) => el.setAttribute('jobid', 'job-1'));
			expect((await adapter.tab()).taskId).toBeUndefined();
			await discussion.evaluate((el) => {
				el.removeAttribute('jobid');
				const view = window as Window & { mArg?: { attachments: unknown[] } };
				view.mArg?.attachments.push({ jobid: 'more', property: { module: 'work' } });
			});
			expect((await adapter.tab()).taskId).toBeUndefined();
			await discussion.evaluate(() => {
				const view = window as Window & { mArg?: { attachments: unknown[] } };
				view.mArg?.attachments.pop();
			});
			const nested = card.frameLocator('[module=insertbbs]').locator('#frame_content');
			const discussionPage = page.frame({ url: '**/mooc-ans/bbscircle/chapter' })!;
			await nested.evaluate((el: HTMLIFrameElement) => (el.src = '/unknown'));
			await discussionPage.waitForURL('**/unknown');
			expect((await adapter.tab()).taskId).toBeUndefined();
			await nested.evaluate((el: HTMLIFrameElement) => (el.src = '/mooc-ans/bbscircle/chapter'));
			await discussionPage.waitForURL('**/mooc-ans/bbscircle/chapter');
			const { page: current } = await adapter.extract(true);
			expect(current.blockedReason).toBeUndefined();
			expect(current.questions).toEqual([]);
			await expect(adapter.advance(current.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
			expect(posts).toEqual([]);
			expect(await page.evaluate('window.moves')).toEqual(['chapter']);
		} finally {
			await page.close();
		}
	}, 15000);

	it('待批阅文字不能覆盖仍可答的表单，缺少作答记录也不能跳卡', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page, 2);
			const view = page.frameLocator('#iframe').frameLocator('iframe');
			const adapter = new ChaoxingPage(page, 'ambiguous');
			await view.locator('h3').evaluate((el) => (el.textContent = '待批阅'));
			const { page: current } = await adapter.extract(true);
			expect(current.questions).toHaveLength(1);
			const q = current.questions[0];
			await adapter.apply(current.pageRevision, q.questionId, q.fingerprint, { optionId: q.options[1].id }, true);
			await view.locator('.testTit_status').evaluate((el) => {
				el.textContent = '待批阅';
				el.insertAdjacentHTML(
					'afterend',
					'<input type="hidden" id="answerId" value="42"><div class="myAnswerBx">A</div>'
				);
			});
			expect(await adapter.verifySubmission(current.receiptToken!)).toBe('pending');
			expect((await adapter.tab()).taskId).toBeUndefined();
			await view.locator('form').evaluate((el) => el.remove());
			await view.locator('.btnSubmit').evaluate((el) => el.remove());
			await view.locator('#answerId').evaluate((el) => el.remove());
			expect((await adapter.tab()).taskId).toBeUndefined();
			expect(posts).toEqual([]);
			expect(await page.evaluate('window.moves')).toEqual([]);
		} finally {
			await page.close();
		}
	});

	it('直接从第二个标签开始，整页预览与首份作答标识一致，人工模式保留整页回填', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page, 1);
			const adapter = new ChaoxingPage(page, 'course');
			const tab = await adapter.tab();
			expect(tab.multiplePendingAssessments).toBe(true);
			const { page: all } = await adapter.extract();
			expect(all.taskId).toBe(tab.taskId);
			expect(all.questions).toHaveLength(3);
			expect(all.receiptToken).toBeUndefined();
			const { page: first } = await adapter.extract(true);
			expect(first).toMatchObject({ taskId: tab.taskId, pendingAssessments: 3, questions: [{ stem: 'Question 1' }] });
			const q = first.questions[0];
			await adapter.apply(first.pageRevision, q.questionId, q.fingerprint, { optionId: q.options[1].id }, true);
			await expect(adapter.submit(first.receiptToken!)).resolves.toBe('confirmed');
			await expect(adapter.advance(first.pageRevision)).resolves.toMatchObject({ taskScope: first.taskScope });
			const { page: second } = await adapter.extract(true);
			expect(second.taskId).not.toBe(first.taskId);
			expect(second).toMatchObject({ pendingAssessments: 2, questions: [{ stem: 'Question 2' }] });
			await expect(adapter.submit(first.receiptToken!)).rejects.toMatchObject({ code: 'PAGE_STALE' });
			await expect(adapter.submit(second.receiptToken!)).rejects.toMatchObject({ code: 'SUBMIT_INCOMPLETE' });
			expect(posts).toEqual(['1-b']);
			expect(await page.evaluate('window.moves')).toEqual([]);
		} finally {
			await page.close();
		}
	}, 15000);

	it('首份已交，缩放后的多层测验页回填五道简答题，只点击当前表单外的提交按钮', async () => {
		const page = await browser.newPage({ viewport: { width: 1280, height: 665 }, deviceScaleFactor: 2 });
		try {
			const posts = await loadCourse(page, 1);
			const fields = Array.from(
				{ length: 5 },
				(_, i) =>
					`<div class="TiMu" style="height:510px"><input type="hidden" name="type${i}" value="2">
				<h3>Question ${i + 1}</h3><textarea name="${i ? 'answer' + i : 'one'}"></textarea></div>`
			).join('');
			const body = quiz('2').replace(
				/<div class="TiMu"[\s\S]*?<script>/,
				`
				${fields}</form><div class="ZY_sub" style="text-align:center;padding:30px">
				<a class="btnSave workBtnIndex" role="button" onclick="top.saved=true">暂时保存</a>
				<a class="btnSubmit workBtnIndex" role="button" style="display:inline-block;width:92px;height:36px"
					onclick="btnBlueSubmit();"><span>提交</span></a></div><script>`
			);
			await page.route('**/ananas/modules/work/index.html', (route) =>
				route.fulfill({
					contentType: 'text/html;charset=utf-8',
					body: `<!doctype html><style>html,body,#frame_content{margin:0;width:100%;height:100%}</style>
					<iframe id="frame_content" scrolling="no" frameborder="0" src="/work/doHomeWorkNew?workId=2"></iframe>`
				})
			);
			await page.route('**/work/doHomeWorkNew?workId=2', (route) =>
				route.fulfill({
					contentType: 'text/html;charset=utf-8',
					body
				})
			);
			await page.addStyleTag({
				content: `
				body {zoom:1.15}
				#iframe {width:1000px;height:9000px;border:none}
				#workpop {position:fixed;left:40%;top:35%;background:white;z-index:100}
			`
			});
			const card = page.frameLocator('#iframe');
			await card
				.frameLocator('iframe')
				.first()
				.locator('.testTit_status')
				.evaluate((el) => el.classList.add('testTit_status_complete'));
			await card.locator('iframe').evaluateAll((items) => {
				items.forEach((item, i) => {
					item.style.cssText = 'display:block;width:96%;height:' + [4500, 2850, 850][i] + 'px';
				});
				items[1].setAttribute('src', '/ananas/modules/work/index.html');
			});
			const current = card.frameLocator('iframe').nth(1).frameLocator('#frame_content');
			await current.locator('.btnSubmit').waitFor();
			const adapter = new ChaoxingPage(page, 'scaled');
			const { page: currentQuiz } = await adapter.extract(true);
			expect(currentQuiz.pendingAssessments).toBe(2);
			expect(currentQuiz.questions).toHaveLength(5);
			for (const [index, q] of currentQuiz.questions.entries()) {
				await expect(
					adapter.apply(currentQuiz.pageRevision, q.questionId, q.fingerprint, { text: 'Review ' + index }, true)
				).resolves.toBe('applied');
			}
			await expect(adapter.submit(currentQuiz.receiptToken!)).resolves.toBe('confirmed');
			expect(posts).toEqual(['2-Review 0']);
			expect(await page.evaluate('window.saved')).toBeUndefined();
			await expect(adapter.advance(currentQuiz.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
			const { page: next } = await adapter.extract(true);
			expect(next.questions.map((q) => q.stem)).toEqual(['Question 3']);
			expect(await page.evaluate('window.moves')).toEqual([]);
		} finally {
			await page.close();
		}
	}, 20000);

	it('外层遮罩挡住测验时保留答案，解除遮挡后仅提交一次', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page, 1);
			const adapter = new ChaoxingPage(page, 'covered');
			const { page: first } = await adapter.extract(true);
			const q = first.questions[0];
			await adapter.apply(first.pageRevision, q.questionId, q.fingerprint, { optionId: q.options[1].id }, true);
			const mask = await page.addStyleTag({
				content: `
				body::after {content:""; position:fixed; inset:0; background:#3338; z-index:9999}
			`
			});
			const button = page.frameLocator('#iframe').frameLocator('iframe').first().locator('.btnSubmit');
			await button.evaluate((el) => el.addEventListener('click', () => (document.body.dataset.opened = 'yes')));
			await expect(adapter.submit(first.receiptToken!)).rejects.toMatchObject({ code: 'SUBMIT_CONTROL_BLOCKED' });
			expect(posts).toEqual([]);
			expect(await button.evaluate((el) => el.ownerDocument.body.dataset.opened)).toBeUndefined();
			await mask.evaluate((el) => el.remove());
			await expect(adapter.submit(first.receiptToken!)).resolves.toBe('confirmed');
			expect(posts).toEqual(['1-b']);
			expect(await page.evaluate('window.moves')).toEqual([]);
		} finally {
			await page.close();
		}
	}, 15000);

	it('重新打开已有两份完成记录的卡片，只提交剩余一份，再跳过已完成的第三个标签', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page, 1);
			const card = page.frameLocator('#iframe');
			// 完成页仍可能保留原题面和选项。
			const complete = (i: number) =>
				card
					.frameLocator('iframe')
					.nth(i)
					.locator('.testTit_status')
					.evaluate((el) => {
						el.classList.add('testTit_status_complete');
						el.textContent = '已完成';
					});
			await complete(0);
			await complete(1);
			const adapter = new ChaoxingPage(page, 'course');
			const tab = await adapter.tab();
			const { page: last } = await adapter.extract(true);
			expect(last.taskId).toBe(tab.taskId);
			expect(last.questions.map((q) => q.stem)).toEqual(['Question 3']);
			const q = last.questions[0];
			await adapter.apply(last.pageRevision, q.questionId, q.fingerprint, { optionId: q.options[1].id }, true);
			await expect(adapter.submit(last.receiptToken!)).resolves.toBe('confirmed');
			await expect(adapter.advance(last.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
			await complete(0);
			const done = await adapter.tab();
			expect(done.hasQuestions).toBe(false);
			expect(done.taskId).toBeTruthy();
			const { page: empty } = await adapter.extract(true);
			expect(empty.taskId).toBe(done.taskId);
			expect(empty.questions).toEqual([]);
			await expect(adapter.advance(empty.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
			expect(await page.evaluate('window.moves')).toEqual(['tab-2', 'chapter']);
			expect(posts).toEqual(['3-b']);
		} finally {
			await page.close();
		}
	}, 15000);

	it('作答期间补载第三份测验，仍按顺序逐份提交后才切换标签', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page, 1);
			const card = page.frameLocator('#iframe');
			await card
				.locator('iframe')
				.last()
				.evaluate((el) => el.remove());
			const adapter = new ChaoxingPage(page, 'course');
			for (let id = 1; id <= 3; id++) {
				const { page: current } = await adapter.extract(true);
				expect(current.questions.map((q) => q.stem)).toEqual(['Question ' + id]);
				expect(current.pendingAssessments).toBe(id === 3 ? undefined : 2);
				const q = current.questions[0];
				await adapter.apply(current.pageRevision, q.questionId, q.fingerprint, { optionId: q.options[1].id }, true);
				if (id === 1) {
					await card.locator('body').evaluate((body) => {
						const frame = document.createElement('iframe');
						frame.setAttribute('module', 'work');
						frame.setAttribute('data', '{"_jobid":"job-3"}');
						frame.src = '/work/doHomeWorkNew?workId=3';
						body.append(frame);
					});
					await card.frameLocator('iframe').last().getByText('Question 3').waitFor();
				}
				await expect(adapter.submit(current.receiptToken!)).resolves.toBe('confirmed');
				await expect(adapter.advance(current.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
				expect(await page.evaluate('window.moves')).toEqual(id < 3 ? [] : ['tab-2']);
			}
			expect(posts).toEqual(['1-b', '2-b', '3-b']);
		} finally {
			await page.close();
		}
	}, 20000);

	it('确认弹窗打开后才出现额外测验，禁止按原先的单份表单提交', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page, 1);
			const card = page.frameLocator('#iframe');
			await card.locator('iframe').evaluateAll((frames) => {
				for (const frame of frames.slice(1)) frame.setAttribute('hidden', '');
			});
			const adapter = new ChaoxingPage(page, 'course');
			const { page: snapshot } = await adapter.extract(true);
			expect(snapshot.multiplePendingAssessments).toBe(false);
			const q = snapshot.questions[0];
			await adapter.apply(snapshot.pageRevision, q.questionId, q.fingerprint, { optionId: q.options[1].id }, true);
			await card
				.frameLocator('iframe')
				.first()
				.locator('.btnSubmit')
				.evaluate((el) => {
					el.addEventListener('click', () => {
						window.parent.document.querySelector('iframe[hidden]')!.removeAttribute('hidden');
					});
				});
			await expect(adapter.submit(snapshot.receiptToken!)).rejects.toMatchObject({ code: 'PAGE_STALE' });
			expect(posts).toEqual([]);
			expect(await page.evaluate('window.moves')).toEqual([]);
		} finally {
			await page.close();
		}
	});

	it.each(['duplicate', 'wrong-job', 'wrong-form', 'wrong-target-job', 'conflicting-job'] as const)(
		'测验身份不能唯一匹配时不自动提交：%s',
		async (reason) => {
			const page = await browser.newPage();
			try {
				const posts = await loadCourse(page, 1);
				const second = page.frameLocator('#iframe').frameLocator('iframe').nth(1);
				if (reason === 'duplicate') {
					await page
						.frameLocator('#iframe')
						.locator('iframe')
						.nth(1)
						.evaluate((el: HTMLIFrameElement) => {
							el.src = '/work/doHomeWorkNew?workId=1';
							el.setAttribute('data', '{"jobid":"job-1"}');
						});
					await second.getByText('Question 1').waitFor();
				} else if (reason === 'conflicting-job') {
					await page
						.frameLocator('#iframe')
						.locator('iframe')
						.nth(1)
						.evaluate((el) => el.setAttribute('jobid', 'job-3'));
				} else if (reason === 'wrong-job') {
					await second.locator('[name=jobid]').evaluate((el: HTMLInputElement) => {
						el.value = 'job-3';
					});
				} else if (reason === 'wrong-target-job') {
					await second.locator('form').evaluate((el: HTMLFormElement) => {
						el.action = '/work/addStudentWorkNewWeb?workId=2&jobid=job-3';
					});
				} else {
					await second.locator('form').evaluate((el: HTMLFormElement) => {
						el.action = '/work/addStudentWorkNewWeb?workId=1';
					});
				}
				const adapter = new ChaoxingPage(page, 'course');
				const { page: all } = await adapter.extract(true);
				expect(all.multiplePendingAssessments).toBe(true);
				expect(all.questions).toHaveLength(3);
				expect(all.receiptToken).toBeUndefined();
				expect(posts).toEqual([]);
			} finally {
				await page.close();
			}
		}
	);

	it('检查提交弹窗时若其他测验的表单已替换，停止提交并留在原卡片', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page, 1);
			const adapter = new ChaoxingPage(page, 'course');
			const { page: snapshot } = await adapter.extract(true);
			const q = snapshot.questions[0];
			await adapter.apply(snapshot.pageRevision, q.questionId, q.fingerprint, { optionId: q.options[1].id }, true);
			await page
				.frameLocator('#iframe')
				.frameLocator('iframe')
				.first()
				.locator('.btnSubmit')
				.evaluate((el) => {
					el.addEventListener('click', () => {
						const form = window.parent.frames[1].document.querySelector('form')!;
						form.action += '&changed=1';
					});
				});
			await expect(adapter.submit(snapshot.receiptToken!)).rejects.toMatchObject({ code: 'PAGE_STALE' });
			expect(posts).toEqual([]);
			expect(await page.evaluate('window.moves')).toEqual([]);
		} finally {
			await page.close();
		}
	});

	it('章节标签先更新时不把旧文档当成新任务，跳错标签不会继续或重复点击', async () => {
		const page = await browser.newPage();
		try {
			await loadCourse(page);
			const adapter = new ChaoxingPage(page, 'course');
			const { page: initial } = await adapter.extract(true);
			await page.evaluate(() => {
				const tabs = document.querySelectorAll('.prev_ul li');
				tabs[0].classList.remove('active');
				tabs[1].classList.add('active');
			});
			expect((await adapter.tab()).taskId).toBeUndefined();
			await page.evaluate(() => {
				const tabs = document.querySelectorAll<HTMLElement>('.prev_ul li');
				tabs[1].classList.remove('active');
				tabs[0].classList.add('active');
				tabs[1].onclick = () => tabs[2].click();
			});
			await expect(adapter.advance(initial.pageRevision)).rejects.toMatchObject({ code: 'NAVIGATION_UNCONFIRMED' });
			expect(await page.evaluate('window.moves')).toEqual(['tab-2']);
		} finally {
			await page.close();
		}
	});

	it('占位框替换成播放器和文档预览后，识别结果与任务标识保持一致', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page);
			const adapter = new ChaoxingPage(page, 'course');
			const embeds = page.frameLocator('#iframe').locator('#pageDiv iframe');
			await embeds.evaluateAll((items) => {
				items.forEach((el, i) => el.setAttribute('module', i < 2 ? 'insertvideo' : 'insertdoc'));
			});
			const initial = await adapter.tab();
			expect(initial.taskId).toBeTruthy();
			await embeds.evaluateAll((items) => {
				for (const el of items) {
					const replacement = el.cloneNode(false) as HTMLIFrameElement;
					replacement.removeAttribute('module');
					el.replaceWith(replacement);
				}
			});
			await page.frameLocator('#iframe').frameLocator('#pageDiv iframe').last().locator('#wpsView').waitFor();
			expect((await adapter.tab()).taskId).toBe(initial.taskId);
			const { page: empty } = await adapter.extract(true);
			expect(empty.blockedReason).toBeUndefined();
			expect(empty.taskId).toBe(initial.taskId);
			expect(empty.questions).toEqual([]);
			await expect(adapter.advance(empty.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
			expect(await page.evaluate('window.moves')).toEqual(['tab-1']);
			expect(posts).toEqual([]);
		} finally {
			await page.close();
		}
	}, 12000);

	it('完成图标不足以跳过编号不符、用途不明或另有待挂载测验的卡片', async () => {
		const page = await browser.newPage();
		try {
			await loadCourse(page);
			const adapter = new ChaoxingPage(page, 'course');
			const card = page.frameLocator('#iframe');
			const first = card.locator('#pageDiv iframe').first();
			await first.evaluate((el) => el.setAttribute('jobid', 'unlisted'));
			expect((await adapter.tab()).taskId).toBeUndefined();
			await first.evaluate((el: HTMLIFrameElement) => {
				el.setAttribute('jobid', 'material-0');
				el.src = '/unknown';
			});
			await card.frameLocator('#pageDiv iframe').first().getByText('资料').waitFor();
			expect((await adapter.tab()).taskId).toBeUndefined();
			await first.evaluate((el: HTMLIFrameElement) => {
				el.src = '/ananas/modules/video/index.html';
				const view = window as Window & { mArg?: { attachments: unknown[] } };
				view.mArg?.attachments.push({ jobid: 'pending', property: { module: 'work' } });
			});
			await card.frameLocator('#pageDiv iframe').first().locator('video').waitFor();
			expect((await adapter.tab()).taskId).toBeUndefined();
			await card.locator('#pageDiv').evaluate((el) => {
				el.textContent = 'Reading material';
				Object.assign(window, { attachments: [] });
			});
			expect((await adapter.tab()).taskId).toBeUndefined();
			expect(await page.evaluate('window.moves')).toEqual([]);
		} finally {
			await page.close();
		}
	});

	it('资料页识别后才挂载第一份测验，留在当前卡片并从第一题开始', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page);
			const adapter = new ChaoxingPage(page, 'late');
			const { page: empty } = await adapter.extract(true);
			expect(empty.questions).toEqual([]);
			const card = page.frameLocator('#iframe');
			await card.locator('#pageDiv').evaluate((el) => {
				Object.assign(window, { attachments: [{ jobid: 'job-1', property: { module: 'work' } }] });
				el.insertAdjacentHTML(
					'beforeend',
					'<iframe module="work" data=\'{"jobid":"job-1"}\' src="/work/doHomeWorkNew?workId=1"></iframe>'
				);
			});
			await card.frameLocator('iframe[module="work"]').getByText('Question 1').waitFor();
			await expect(adapter.advance(empty.pageRevision)).resolves.toMatchObject({ taskScope: empty.taskScope });
			const { page: current } = await adapter.extract(true);
			expect(current.questions.map((q) => q.stem)).toEqual(['Question 1']);
			expect(current.receiptToken).toBeTruthy();
			expect(await page.evaluate('window.moves')).toEqual([]);
			expect(posts).toEqual([]);
		} finally {
			await page.close();
		}
	}, 10000);

	it('从文档切到含内嵌图片的空题卡，再进入测验，每个标签只点击一次', async () => {
		const page = await browser.newPage();
		try {
			const posts = await loadCourse(page);
			await page.route('**/knowledge/cards?knowledgeid=3&num=1', (route) =>
				route.fulfill({
					contentType: 'text/html;charset=utf-8',
					body: `<title>Live Interview</title>
						<div id="pageDiv" class="ans-cc"><p><img _jobid="42"
							src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="></p>
							<p>Work in pairs and conduct an interview.</p></div>
						<script>window.mArg = {attachments:[{property:{module:'insertimage',_jobid:'42'}}]};
							window.attachments = mArg.attachments;</script>`
				})
			);
			const adapter = new ChaoxingPage(page, 'illustrated');
			const { page: initial } = await adapter.extract(true);
			await expect(adapter.advance(initial.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
			const tab = await adapter.tab();
			expect(tab.taskId).toBeTruthy();
			expect(tab.hasQuestions).toBe(false);
			const { page: material } = await adapter.extract(true);
			expect(material.taskId).toBe(tab.taskId);
			expect(material.questions).toEqual([]);
			expect(material.blockedReason).toBeUndefined();
			await expect(adapter.advance(initial.pageRevision)).rejects.toMatchObject({ code: 'PAGE_STALE' });
			const card = page.frameLocator('#iframe');
			await card
				.locator('p')
				.last()
				.evaluate((el) => el.remove());
			expect((await adapter.tab()).taskId).toBe(tab.taskId);
			await card.locator('img').evaluate((el) => el.setAttribute('_jobid', 'other'));
			expect((await adapter.tab()).taskId).toBeUndefined();
			await card.locator('img').evaluate((el) => el.setAttribute('_jobid', '42'));
			await expect(adapter.advance(material.pageRevision)).resolves.toMatchObject({ state: 'advanced' });
			const { page: quiz } = await adapter.extract(true);
			expect(quiz.questions.map((q) => q.stem)).toEqual(['Question 4']);
			expect(quiz.receiptToken).toBeTruthy();
			expect(await page.evaluate('window.moves')).toEqual(['tab-1', 'tab-2']);
			expect(posts).toEqual([]);
		} finally {
			await page.close();
		}
	}, 25000);

	it('图文资料不能掩盖清单异常、未知模块、加载状态或待挂载测验', async () => {
		const page = await browser.newPage();
		try {
			await loadCourse(page);
			const adapter = new ChaoxingPage(page, 'inventory');
			const content = page.frameLocator('#iframe').locator('#pageDiv');
			await content.evaluate((el) => {
				el.innerHTML = '<img _jobid="42"><p>Live Interview</p>';
				Object.assign(window, { mArg: { attachments: [{ property: { module: 'insertimage', _jobid: '42' } }] } });
			});
			expect((await adapter.tab()).taskId).toBeTruthy();
			await content.evaluate((el) => el.setAttribute('aria-busy', 'true'));
			expect((await adapter.tab()).taskId).toBeUndefined();
			await content.evaluate((el) => el.removeAttribute('aria-busy'));
			for (const module of ['unknown', 'work']) {
				await content.evaluate((_, module) => {
					Object.assign(window, { attachments: [{ jobid: 'late', property: { module } }] });
				}, module);
				expect((await adapter.tab()).taskId).toBeUndefined();
			}
			await content.evaluate(() => {
				Object.assign(window, { mArg: {}, attachments: null });
			});
			expect((await adapter.tab()).taskId).toBeUndefined();
			expect(await page.evaluate('window.moves')).toEqual([]);
		} finally {
			await page.close();
		}
	});

	it('纯文字资料可跳过，仍在加载或声明有未挂载测验时不可跳过', async () => {
		const page = await browser.newPage();
		try {
			await loadCourse(page);
			const adapter = new ChaoxingPage(page, 'course');
			const card = page.frameLocator('#iframe');
			await card.locator('#pageDiv').evaluate((el) => {
				el.textContent = 'Reading material';
			});
			expect((await adapter.tab()).taskId).toBeTruthy();
			await card.locator('#pageDiv').evaluate((el) => {
				el.textContent = '加载中...';
			});
			expect((await adapter.tab()).taskId).toBeUndefined();
			await card.locator('#pageDiv').evaluate((el) => {
				el.textContent = 'Reading material';
				Object.assign(window, { attachments: [{ jobid: 'delayed', property: { module: 'work' } }] });
			});
			expect((await adapter.tab()).taskId).toBeUndefined();
			expect(await page.evaluate('window.moves')).toEqual([]);
		} finally {
			await page.close();
		}
	});
});
