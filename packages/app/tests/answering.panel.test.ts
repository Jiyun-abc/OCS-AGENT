import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'path';

const executablePath = process.env.OCS_TEST_CHROMIUM;
const panel = 'https://panel.invalid/';

// 仅在浏览器里模拟桌面接口。无需打开课程、登录服务或连接真实的答题供应商。
const mockBridge = `
	import { DEFAULT_ANSWERING_CONFIG } from '@ocs-desktop/common/web';
	const config = { ...DEFAULT_ANSWERING_CONFIG, primaryProvider: 'workbuddy', modelId: 'fixture',
		submitPolicy: 'auto', listeningSubmitPolicy: 'auto' };
	const state = window.fixture = {ready: false, questions: false, probes: 0, requests: [], ...window.initialFixture};
	export const bridge = { methods: {
		answeringGetSettings: async () => ({config}),
		answeringSetConfig: async value => value,
		answeringGetBrowserRun: async () => state.run,
		answeringGetLastAutoSummary: async () => state.savedSummary,
		answeringListTabs: async () => {
			state.probes++;
			return [
				{pageId: 'other', title: '个人空间', platform: 'chaoxing', url: 'https://i.chaoxing.com/space'},
				{pageId: 'lesson', title: '学生学习页面', platform: 'chaoxing',
					url: 'https://mooc1.chaoxing.com/mycourse/studentstudy', hasQuestions: state.questions,
					taskId: state.questions ? 'quiz' : state.ready ? 'material' : undefined}
			];
		},
		answeringDetectCurrentPage: async () => ({
			questions: [], blockedReason: state.ready ? undefined : 'PAGE_NOT_READY'
		}),
		answeringStartRun: async req => { state.requests.push(req); }
	}};
`;

async function buildPanel() {
	const root = path.resolve('../web');
	const entry = path.join(root, 'answering-panel-fixture.js').replaceAll('\\', '/');
	const result = await build({
		root,
		configFile: false,
		logLevel: 'error',
		publicDir: false,
		build: {
			write: false,
			minify: false,
			rollupOptions: { input: entry, output: { inlineDynamicImports: true } }
		},
		resolve: { alias: { '@ocs-desktop/common/web': path.resolve('../common/web.ts') } },
		plugins: [
			{
				name: 'answering-panel-fixture',
				enforce: 'pre',
				resolveId(id, parent) {
					if (id === entry) return id;
					if (!parent?.includes('AnsweringPanel.vue')) return;
					if (id === '../../utils/bridge') return 'virtual:fixture-bridge';
					if (id === '../../utils/ipc') return 'virtual:fixture-ipc';
				},
				load(id) {
					if (id === 'virtual:fixture-bridge') return mockBridge;
					if (id === 'virtual:fixture-ipc') return 'export const onRendererEvent=()=>()=>{}';
					if (id === entry)
						return `
					import { createApp, h } from 'vue';
					import Arco from '@arco-design/web-vue';
					import '@arco-design/web-vue/dist/arco.css';
					import Panel from './src/components/browsers/AnsweringPanel.vue';
					createApp({render:()=>h(Panel, {browserUid:'offline'})}).use(Arco).mount('#app');
				`;
				}
			},
			vue()
		]
	});
	if (Array.isArray(result) || !('output' in result)) throw new Error('面板编译失败');
	const js = result.output.find((item) => item.type === 'chunk');
	const css = result.output.find((item) => item.type === 'asset' && item.fileName.endsWith('.css'));
	if (js?.type !== 'chunk' || css?.type !== 'asset') throw new Error('面板资源缺失');
	return { js: js.code, css: String(css.source) };
}

describe.skipIf(!executablePath)('答题面板的资料页入口', () => {
	let browser: Browser;
	let bundle: Awaited<ReturnType<typeof buildPanel>>;
	beforeAll(async () => {
		bundle = await buildPanel();
		browser = await chromium.launch({ executablePath, headless: true });
	}, 45000);
	afterAll(async () => {
		await browser?.close();
	});

	async function openPanel(page: Page) {
		page.setDefaultTimeout(6000);
		await page.route('**/*', (route) => {
			const url = route.request().url();
			if (url === panel + 'app.js')
				return route.fulfill({ contentType: 'application/javascript;charset=utf-8', body: bundle.js });
			if (url === panel + 'app.css') return route.fulfill({ contentType: 'text/css', body: bundle.css });
			if (url !== panel) return route.abort();
			return route.fulfill({
				contentType: 'text/html;charset=utf-8',
				body: `
				<!doctype html><link rel="stylesheet" href="/app.css"><div id="app"></div>
				<script type="module" src="/app.js"></script>`
			});
		});
		await page.goto(panel);
		await page.getByRole('button', { name: 'Agent 答题' }).click();
		await page.locator('p.tab-url').waitFor();
		expect(await page.locator('p.tab-url').innerText()).toContain('/mycourse/studentstudy');
		await page
			.getByText(/允许通过 WorkBuddy Code CLI/)
			.last()
			.click();
		return page.getByRole('button', { name: '识别并答题', exact: true });
	}

	it('资料页加载完成后自动更新按钮，仅识别不启动，明确点击后只启动一次', async () => {
		const page = await browser.newPage();
		try {
			const start = await openPanel(page);
			expect(await start.isEnabled()).toBe(false);
			await page.evaluate('window.fixture.ready = true');
			await page
				.getByText(/当前任务无待答题/)
				.first()
				.waitFor();
			expect(await start.isEnabled()).toBe(true);
			await page.getByRole('button', { name: '仅识别' }).click();
			await page.getByText(/已确认没有待答题/).waitFor();
			expect(await page.evaluate('window.fixture.requests')).toEqual([]);
			await start.click();
			await page.waitForFunction('window.fixture.requests.length === 1');
			expect(await page.evaluate('window.fixture.requests')).toMatchObject([
				{ pageId: 'lesson', taskId: 'material', confirmProviderData: true }
			]);
		} finally {
			await page.close();
		}
	}, 15000);

	it('刷新并切换目录后仍能查看已停止任务的总数、起止目录与页码', async () => {
		const page = await browser.newPage();
		try {
			await page.addInitScript(() => {
				if (sessionStorage.getItem('restarted')) {
					Object.assign(window, { initialFixture: { savedSummary: { submitted: 16 } } });
					return;
				}
				Object.assign(window, {
					initialFixture: {
						ready: true,
						run: {
							runId: 'last',
							pageId: 'lesson',
							taskId: 'old',
							state: 'CANCELLED',
							summary: {},
							taskUsage: {},
							autoSummary: {
								submitted: 16,
								start: { directory: '阅读训练', page: '第 2 页 · 练习', pageNumber: 1 },
								end: { directory: '写作训练', page: '第 3 页', pageNumber: 4 }
							}
						}
					}
				});
			});
			await openPanel(page);
			await page.reload();
			await page.getByRole('button', { name: 'Agent 答题' }).click();
			await page.getByText('本次答题总数 16 题').waitFor();
			await page.getByText('阅读训练', { exact: true }).hover();
			await page.getByText('起始页 · 第 2 页 · 练习（本次第 1 页）').waitFor();
			await page.getByText('写作训练', { exact: true }).hover();
			await page.getByText('终止页 · 第 3 页（本次第 4 页）').waitFor();
			await page.evaluate(() => sessionStorage.setItem('restarted', '1'));
			await page.reload();
			await page.getByRole('button', { name: 'Agent 答题' }).click();
			await page.getByText('上次答题总数 16 题').waitFor();
		} finally {
			await page.close();
		}
	}, 20000);

	it('页面变为另一份测验时不沿用原资料页的授权', async () => {
		const page = await browser.newPage();
		try {
			const start = await openPanel(page);
			await page.evaluate('window.fixture.ready = true');
			await page
				.getByText(/当前任务无待答题/)
				.first()
				.waitFor();
			await page.evaluate('window.fixture.questions = true');
			await start.click();
			await page.getByText(/标签页或测验已变化/).waitFor();
			expect(await start.isEnabled()).toBe(false);
			expect(await page.evaluate('window.fixture.requests')).toEqual([]);
		} finally {
			await page.close();
		}
	}, 15000);
});
