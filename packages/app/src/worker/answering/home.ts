import type { BrowserContext, Page } from 'playwright-core';
import { DEFAULT_SERVER_PORT } from '@ocs-desktop/common';

// 本地服务或渲染资源不可用时，仍提供可以直接打开超星的入口。
const offlineHome = `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>OCS - 快捷导航页</title>
<style>
body{margin:0;background:#f4f7fb;color:#19253a;font:16px system-ui,sans-serif}
main{max-width:44rem;margin:12vh auto;padding:0 1.5rem}
h1{font-size:2rem;margin:0 0 1rem}p{color:#52617a}
a{display:inline-flex;gap:.75rem;align-items:center;background:white;border:1px solid #c6d3e5;
border-radius:.75rem;padding:1rem;color:#174b99;text-decoration:none;font-weight:600}
a:hover,a:focus-visible{background:#e6f0ff;outline:2px solid #336dcc}
span{background:#d92839;color:white;border-radius:.4rem;padding:.25rem .55rem}
</style>
<main><h1>快捷导航页</h1><p>完整导航暂不可用，可直接进入超星学习通。</p>
<a href="https://i.chaoxing.com/" target="_blank" rel="noopener noreferrer"><span aria-hidden="true">超</span>超星学习通</a>
</main></html>`)}`;

export async function showAnsweringHome(browser: BrowserContext, browserUid: string, serverPort = DEFAULT_SERVER_PORT) {
	const params = new URLSearchParams({ uid: browserUid, answering: '1' });
	const url = `http://127.0.0.1:${serverPort}/index.html#/bookmarks?${params}`;
	const pages = browser.pages();
	const fullHome = pages.find((page) => page.url() === url);
	let home =
		fullHome ??
		pages.find((page) => page.url() === offlineHome) ??
		pages.find((page) => ['about:blank', 'chrome://newtab/'].includes(page.url())) ??
		(await browser.newPage());
	const shortcut = (page: Page) => page.locator('.bookmarks-container a.bookmark-item[href]').first();
	try {
		if (!fullHome || !(await shortcut(home).isVisible())) {
			const response = await home.goto(url, { waitUntil: 'domcontentloaded', timeout: 4000 });
			if (response && !response.ok()) throw new Error('导航页加载失败');
			await shortcut(home).waitFor({ state: 'visible', timeout: 2500 });
		}
	} catch {
		// Chromium 仍可能在原标签页提交错误页，独立标签页不会被这次导航打断。
		const fallback = await browser.newPage();
		try {
			await fallback.goto(offlineHome, { waitUntil: 'domcontentloaded', timeout: 2500 });
		} catch (error) {
			await fallback.close().catch(() => {});
			throw error;
		}
		await home.close().catch(() => {});
		home = fallback;
	}
	await home.bringToFront();
}
