import { chromium } from 'playwright-core';
import type { Browser, ElementHandle, Page } from 'playwright-core';

interface ResourceTree {
	frame: { id: string; url: string };
	resources: { url: string; mimeType: string; type: string }[];
	childFrames?: ResourceTree[];
}

type LoadedAsset = { body: Buffer; contentType: string };

async function readLoadedAssets(root: ElementHandle<HTMLElement | SVGElement>, urls: string[]) {
	const assets = new Map<string, LoadedAsset>();
	const owner = urls.length ? await root.ownerFrame() : null;
	if (!owner) return assets;
	const page = owner.page();
	const context = page.context();
	const client = await context.newCDPSession(owner).catch(() => context.newCDPSession(page));
	try {
		await client.send('Page.enable');
		const { frameTree } = (await client.send('Page.getResourceTree')) as { frameTree: ResourceTree };
		const frames = [frameTree];
		for (const frame of frames) frames.push(...(frame.childFrames ?? []));
		// 优先取题目所属文档实际加载的资源。
		const ordered = [...frames.filter(({ frame }) => frame.url === owner.url()), ...frames];
		for (const url of urls) {
			for (const frame of ordered) {
				const resource = frame.resources.find((item) => item.url === url && ['Image', 'Font'].includes(item.type));
				if (!resource) continue;
				const data = (await Promise.race([
					client.send('Page.getResourceContent', { frameId: frame.frame.id, url }),
					new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 5000))
				]).catch(() => undefined)) as { content: string; base64Encoded: boolean } | undefined;
				if (!data || data.content.length > 6 * 1024 * 1024) continue;
				const body = Buffer.from(data.content, data.base64Encoded ? 'base64' : 'utf8');
				if (!body.length || body.length > 4 * 1024 * 1024) continue;
				assets.set(url, { body, contentType: resource.mimeType });
				break;
			}
		}
	} finally {
		await client.detach().catch(() => {});
	}
	return assets;
}

/** 复制题目可见内容和字体，供后台 Chromium 渲染。此处在课程页运行，只读取 DOM。 */
async function readFragment(
	root: Element,
	{ index, rendered, ancestorDepth }: { index: number; rendered: boolean; ancestorDepth: number }
) {
	let owner: Element | null = root;
	for (let depth = 0; depth < ancestorDepth; depth++) owner = owner?.parentElement ?? null;
	const source = owner?.querySelectorAll('*').item(index);
	if (!source?.isConnected) return;
	const { width, height } = source.getBoundingClientRect();
	if (!width || !height || width > 4000 || height > 4000 || width * height > 4000000) return;
	const doc = source.ownerDocument;
	const inert = doc.implementation.createHTMLDocument('');
	const fontReady = await Promise.race([
		doc.fonts.ready.then(() => true),
		new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500))
	]);
	if (!fontReady) return;
	const families = new Set<string>();
	const resources = new Set<string>();
	const properties = [
		'display',
		'color',
		'background-color',
		'font-family',
		'font-size',
		'font-style',
		'font-weight',
		'font-stretch',
		'font-feature-settings',
		'font-variation-settings',
		'font-variant',
		'line-height',
		'letter-spacing',
		'word-spacing',
		'white-space',
		'overflow-wrap',
		'word-break',
		'text-align',
		'text-indent',
		'text-decoration',
		'text-transform',
		'direction',
		'vertical-align',
		'box-sizing',
		'margin',
		'padding',
		'border',
		'object-fit',
		'object-position'
	];
	const familyName = (value: string) =>
		value
			.trim()
			.replace(/^['"]|['"]$/g, '')
			.toLowerCase();
	let missingImage = false;
	function readUrl(url: string, base: string) {
		try {
			const parsed = new URL(url, base);
			if (parsed.protocol === 'data:') return parsed.href;
			if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password) {
				resources.add(parsed.href);
				return parsed.href;
			}
		} catch {
			return '';
		}
		return '';
	}
	function copy(node: Node): Node | undefined {
		if (node.nodeType === Node.TEXT_NODE) return inert.createTextNode(node.textContent ?? '');
		if (!(node instanceof Element) || node.matches('script,style,iframe,object,embed,link,input,textarea,button'))
			return;
		const style = getComputedStyle(node);
		if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return;
		const tag = node instanceof HTMLImageElement ? 'img' : node.matches('br, ruby, rt') ? node.localName : 'span';
		const clone = inert.createElement(tag);
		style.fontFamily.split(',').forEach((family) => families.add(familyName(family)));
		for (const name of properties) clone.style.setProperty(name, style.getPropertyValue(name));
		if (rendered) {
			clone.style.overflowWrap = 'anywhere';
			if (style.whiteSpace === 'nowrap') clone.style.whiteSpace = 'normal';
			if (style.whiteSpace === 'pre') clone.style.whiteSpace = 'pre-wrap';
			clone.style.lineHeight = style.lineHeight === 'normal' ? '1.6' : `max(${style.lineHeight}, 1.6em)`;
		}
		if (clone instanceof HTMLImageElement && node instanceof HTMLImageElement) {
			if (!node.complete || !node.naturalWidth) {
				missingImage = true;
				return;
			}
			const box = node.getBoundingClientRect();
			clone.style.width = `${box.width}px`;
			clone.style.height = `${box.height}px`;
			// 优先使用当前图像的像素，跨域时交由 CDP 读取已加载资源。
			let url = node.currentSrc;
			try {
				const canvas = doc.createElement('canvas');
				const scale = Math.min(1, 1600 / Math.max(node.naturalWidth, node.naturalHeight));
				canvas.width = Math.max(1, Math.round(node.naturalWidth * scale));
				canvas.height = Math.max(1, Math.round(node.naturalHeight * scale));
				canvas.getContext('2d')?.drawImage(node, 0, 0, canvas.width, canvas.height);
				url = canvas.toDataURL();
			} catch {
				// 跨域资源可能禁止读回 canvas。
			}
			const safeUrl = readUrl(url, node.baseURI);
			if (!safeUrl) missingImage = true;
			else clone.src = safeUrl;
		} else {
			for (const child of node.childNodes) {
				const value = copy(child);
				if (value) clone.appendChild(value);
			}
		}
		return clone;
	}
	const fragment = copy(source);
	if (!(fragment instanceof HTMLElement) || missingImage) return;
	fragment.style.display = 'block';
	fragment.style.boxSizing = 'border-box';
	fragment.style.margin = '0';
	fragment.style.width = `${width}px`;
	if (!Array.from(doc.fonts).every((face) => !families.has(familyName(face.family)) || face.status !== 'error')) return;
	const fonts: string[] = [];
	function collectFonts(rules: CSSRuleList, base: string) {
		for (const rule of Array.from(rules)) {
			if (rule instanceof CSSFontFaceRule && families.has(familyName(rule.style.fontFamily))) {
				fonts.push(
					rule.cssText.replace(
						/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/g,
						(_, a, b, c) => `url(${JSON.stringify(readUrl(a ?? b ?? c, base))})`
					)
				);
			} else if (rule instanceof CSSGroupingRule) collectFonts(rule.cssRules, base);
		}
	}
	for (const sheet of Array.from(doc.styleSheets)) {
		try {
			collectFonts(sheet.cssRules, sheet.href ?? doc.baseURI);
		} catch {
			// 浏览器可能限制读取跨域样式表。
		}
	}
	const loadedFamilies = Array.from(doc.fonts)
		.filter((face) => face.status === 'loaded' && families.has(familyName(face.family)))
		.map((face) => familyName(face.family));
	let background = 'white';
	for (let current: Element | null = source; current; current = current.parentElement) {
		const color = getComputedStyle(current).backgroundColor;
		if (color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)') {
			background = color;
			break;
		}
	}
	return { html: fragment.outerHTML, fonts, resources: [...resources], loadedFamilies, background, width };
}

/** 单次识别共用一个无窗口渲染页，不改变用户浏览器的滚动位置、焦点或样式。 */
export class QuestionCapture {
	private browser?: Browser;
	private page?: Page;
	private starting?: Promise<Page>;
	private resources = new Map<string, LoadedAsset>();
	private readonly executablePath?: string;

	constructor(executablePath?: string) {
		this.executablePath = executablePath;
	}

	private async openPage() {
		this.browser = await chromium.launch({
			executablePath: this.executablePath,
			headless: true,
			timeout: 5000,
			args: ['--disable-gpu']
		});
		const page = await this.browser.newPage({
			viewport: { width: 1280, height: 900 },
			deviceScaleFactor: 2,
			serviceWorkers: 'block'
		});
		await page.route('**/*', (route) => {
			const asset = this.resources.get(route.request().url());
			return asset ? route.fulfill({ ...asset, headers: { 'access-control-allow-origin': '*' } }) : route.abort();
		});
		return page;
	}

	async capture(
		root: ElementHandle<HTMLElement | SVGElement>,
		index: number,
		rendered: boolean,
		ancestorDepth: number
	) {
		const fragment = await root.evaluate(readFragment, { index, rendered, ancestorDepth });
		if (!fragment) return;
		this.starting ??= this.openPage().catch(async (error) => {
			// 启动到一半失败时先回收已创建的 headless 浏览器，避免重试时遗留孤儿进程。
			await this.browser?.close().catch(() => {});
			this.browser = undefined;
			this.page = undefined;
			this.starting = undefined;
			throw error;
		});
		this.page ??= await this.starting;
		this.resources = await readLoadedAssets(root, fragment.resources);
		const page = this.page;
		await page.setContent('<!doctype html><meta charset="utf-8"><style>body{margin:0}</style><main></main>', {
			waitUntil: 'domcontentloaded',
			timeout: 1500
		});
		await page.evaluate(
			({ html, fonts, background, width, rendered }) => {
				const style = document.createElement('style');
				style.textContent = fonts.join('\n');
				document.head.appendChild(style);
				document.body.style.backgroundColor = background;
				const container = document.querySelector('main')!;
				container.style.cssText = `box-sizing: content-box; display: flow-root; width: ${Math.ceil(width)}px`;
				if (rendered) container.style.padding = '8px';
				container.innerHTML = html;
				// 让字体和图片开始加载。
				document.body.getBoundingClientRect();
			},
			{ ...fragment, rendered }
		);
		await page.waitForFunction(
			(families) => {
				if (
					document.fonts.status !== 'loaded' ||
					!Array.from(document.images).every((image) => image.complete && image.naturalWidth)
				)
					return false;
				const loaded = new Set(
					Array.from(document.fonts)
						.filter((face) => face.status === 'loaded')
						.map((face) =>
							face.family
								.trim()
								.replace(/^['"]|['"]$/g, '')
								.toLowerCase()
						)
				);
				return families.every((family) => loaded.has(family));
			},
			fragment.loadedFamilies,
			{ timeout: 2000, polling: 50 }
		);
		const container = page.locator('main');
		const size = await container.boundingBox({ timeout: 2000 });
		if (!size || !size.height || size.width > 4000 || size.height > 4000 || size.width * size.height > 4000000) return;
		return container.screenshot({ type: 'png', scale: rendered ? 'device' : 'css', timeout: 2000 });
	}

	async close() {
		await this.browser?.close().catch(() => {});
	}
}
