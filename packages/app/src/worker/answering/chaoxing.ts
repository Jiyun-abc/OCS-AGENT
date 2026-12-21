import { createHash, randomUUID } from 'crypto';
import type { BrowserContext, ElementHandle, Frame, Locator, Page, Request, Response } from 'playwright-core';
import type {
	AnswerErrorCode,
	AnswerTab,
	AnswerValue,
	QuestionAttachment,
	QuestionSnapshot,
	PageSnapshot,
	WorkerDetection
} from '@ocs-desktop/common';
import { isRecord, validAnswer } from '@ocs-desktop/common';
import { QuestionCapture } from './capture';
import { fetchListeningAudio, resolveListeningAudio } from './listening';
import type { AudioSource } from './listening';
import { readingCandidates, sharesReading } from './reading';
import { ChapterReading } from './chapter-reading';
import type { ReadingLink, ReadingPosition } from './chapter-reading';
import { SubmissionHistory } from './submission-history';

const questionRoot =
	':is(.questionLi, .TiMu, [id^="sigleQuestionDiv"], .readComprehensionQues .readCompreHensionItem, .listenComprehensionItem, .listeningComprehensionItem, .listeningCompreHensionItem, .listenCompreHensionItem, .listeningItem)';
const leafQuestions = `${questionRoot}:not(:has(${questionRoot}))`;
const questionRoots = `${leafQuestions}:visible`;
const statusSelector = ':is(.testTit_status, .testTit_status_complete)';
const testStatus = `${statusSelector}:visible`;
const submitControl = ':is(.btnSubmit, .ZY_sub [onclick*="btnBlueSubmit"])';
const submitButton = `${submitControl}:visible`;
const workPopup = '#workpop:visible, #confirmSubWin:visible';
const confirmControl = '#workpop #popok, #confirmSubWin .bluebtn[onclick*="submitCheckTimes"]';
const courseCard = '#mainid iframe#iframe';
const coursePager = ':is(#prevNextFocus, #mainid .pagination, #mainid .pager, #mainid nav[aria-label="分页"])';
const pagerAction = ':is(button, a, [role="button"], .prev_next.next)';
// 已知的非测验任务内容，沿用 OCS 脚本 searchJob 的页面信号。
const nonAssessmentContent = ':is(#video, #audio, #img.imglook, .swiper-container, #hyperlink):visible';
const nonAssessmentModules = new Set(['insertbook', 'insertdoc', 'insertflash', 'insertaudio', 'insertvideo']);
const materialModulePath =
	/\/ananas\/modules\/(?:video|richvideo|cxvideo|erya|audio|pdf|doc|innerbook|flash|downloadfile)\//i;
const questionAudioPath =
	/^\/ananas\/(?:common-modules\/audioplay\/audioplay\.html|modules\/audio\/(?:index\.html)?)$/i;
const workModulePath = /\/(?:ananas\/modules\/work|mooc-ans\/api\/work)(?:\/|$)/i;
const discussionModulePath = /^\/ananas\/modules\/insertbbs\/(?:index\.html)?$/i;
const chapterDiscussionPath = /^\/mooc-ans\/bbscircle\/chapter\/?$/i;
const chaoxingDomains = [
	'chaoxing.com',
	'xueyinonline.com',
	'xuexi365.com',
	'hnsyu.net',
	'qutjxjy.cn',
	'ynny.cn',
	'hnvist.cn',
	'fjlecb.cn',
	'gdhkmooc.com',
	'cugbonline.cn',
	'zjelib.cn',
	'cqrspx.cn',
	'neauce.com',
	'zhihui-yun.com',
	'cqie.cn',
	'ccqmxx.com',
	'jxgmxy.com',
	'jnzyjsxy.cn',
	'smjyxy.cn'
];
const chaoxingExercisePath =
	/\/(?:mycourse\/studentstudy|work\/(?:doHomeWorkNew|dowork)|exam\/(?:preview|test))(?:\/|$)/i;
// 初始化脚本早于文档模式判定，属性选择器在标准模式和怪异模式中匹配同一批元素。
const layoutRoot = ':is([class~="questionLi"], [class~="TiMu"], [id^="sigleQuestionDiv"])';
const layoutTitle = ':is([class~="Zy_TItle"], .mark_name)';
const questionLayout = `
	${layoutRoot} ${layoutTitle} .font-cxsecret,
	${layoutRoot} ${layoutTitle}.font-cxsecret {
		padding-block: 0.3em !important;
		overflow-wrap: anywhere;
	}
`;
const maxImageBytes = 2 * 1024 * 1024;
const maxPageImageBytes = 24 * 1024 * 1024;
const maxQuestions = 200;
const assessmentIdentityIds = ['workid', 'examid', 'testid', 'exampaperid', 'paperid'];
const assessmentIds = [...assessmentIdentityIds, 'jobid', 'taskid'];
const coursePositionIds = ['knowledgeid', 'chapterid', 'cardid'];
const courseParams = [...coursePositionIds, 'courseid', 'clazzid', 'classid', 'num', 'cardnum'];

type CoursePosition = {
	reading?: ReadingPosition;
	id: string;
	chapter: string;
	position: string;
	cardUrl: string;
	nextTab?: string;
	location: PageSnapshot['location'];
};
type FrameAssessment = {
	key: string;
	formIds: string;
	formAction?: string;
	identity?: string | null;
	jobId?: string | null;
};

type PendingAssessment = {
	frame: Frame;
	assessment: FrameAssessment;
	jobId?: string;
	order: number[];
};

type SubmissionReceipt = {
	token: string;
	attemptKey: string;
	legacyAttemptKeys: string[];
	frame: Frame;
	epoch: number;
	pageUrl: string;
	frameUrl: string;
	marker: ElementHandle<HTMLElement | SVGElement>;
	signatures: string[];
	sharedPassages?: Map<number, string | ReadingLink>;
	answerStates: (string | undefined)[];
	scope: string;
	assessment: FrameAssessment;
	jobId?: string;
	separateAssessments: boolean;
	sequence?: PendingAssessment[];
	attempted?: boolean;
	confirmed?: boolean;
	confirmedFromHistoryOrResponse?: boolean;
};

type CapturedQuestion = {
	root: ElementHandle<HTMLElement | SVGElement>;
	frame: Frame;
	index: number;
	signature: string;
	snapshot: QuestionSnapshot;
	sharedPassage?: string | ReadingLink;
	audio?: AudioSource;
};

export class AnswerWorkerError extends Error {
	constructor(readonly code: AnswerErrorCode) {
		super(code);
	}
}

export function isChaoxingPage(url: string) {
	try {
		const { protocol, hostname, pathname } = new URL(url);
		if (protocol !== 'https:') return false;
		return (
			chaoxingDomains.some((domain) => hostname === domain || hostname.endsWith('.' + domain)) ||
			(/\.(?:edu|org)\.cn$/.test(hostname) && chaoxingExercisePath.test(pathname))
		);
	} catch {
		return false;
	}
}

export function installChaoxingQuestionLayout(context: BrowserContext) {
	return context.addInitScript(
		({ domains, exercisePath, css }) => {
			let owner: Window = window;
			try {
				while (['about:blank', 'about:srcdoc'].includes(owner.location.href) && owner.parent !== owner) {
					owner = owner.parent;
				}
				const { protocol, hostname, pathname } = owner.location;
				if (protocol !== 'https:') return;
				if (
					!domains.some((domain) => hostname === domain || hostname.endsWith('.' + domain)) &&
					!(/\.(?:edu|org)\.cn$/.test(hostname) && new RegExp(exercisePath, 'i').test(pathname))
				)
					return;
			} catch {
				return;
			}
			// 题干容器的 overflow:hidden 用于包住浮动题型标签，留出字形上伸和下伸的空间。
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(css);
			document.adoptedStyleSheets.push(sheet);
		},
		{ domains: chaoxingDomains, exercisePath: chaoxingExercisePath.source, css: questionLayout }
	);
}

export function displayUrl(url: string) {
	try {
		const parsed = new URL(url);
		return parsed.protocol === 'https:' || parsed.protocol === 'http:'
			? parsed.origin + parsed.pathname
			: parsed.protocol;
	} catch {
		return '';
	}
}

function hash(data: string | Buffer) {
	return createHash('sha256').update(data).digest('hex');
}

function assessmentAddress(address: string, stableOnly = false) {
	const url = new URL(address);
	const params = [...url.searchParams.entries()];
	const stableParams = params.map(([name, value]) => [name.toLowerCase(), value]);
	const hasId = stableParams.some(([key, value]) => value && assessmentIds.includes(key));
	const hasPosition = stableParams.some(([key, value]) => value && coursePositionIds.includes(key));
	// 只有地址本身包含稳定标识时，才排除会随刷新变化的参数。
	const identityParams =
		stableOnly || hasId || hasPosition
			? stableParams.filter(([key]) => assessmentIds.includes(key) || courseParams.includes(key))
			: params;
	identityParams.sort(([left], [right]) => left.localeCompare(right));
	return { key: JSON.stringify([url.origin, url.pathname, url.hash, identityParams]), hasId };
}

function assessmentScope(url: string, course?: CoursePosition) {
	return course ? JSON.stringify([course.id, course.position]) : assessmentAddress(url).key;
}

function readAssessmentFields(keys: string[]) {
	const fields: [string, string][] = [];
	for (const field of document.querySelectorAll<HTMLInputElement>('input[type="hidden"]')) {
		const name = [field.name, field.id].map((value) => value.toLowerCase()).find((value) => keys.includes(value));
		if (name && field.value.trim() && field.value.length <= 200) fields.push([name, field.value.trim()]);
	}
	return fields.sort();
}

async function frameAssessment(frame: Frame): Promise<FrameAssessment> {
	const addresses = [];
	for (let current: Frame | null = frame; current; current = current.parentFrame()) {
		addresses.push(assessmentAddress(current.url()));
	}
	const [fields, actions] = await Promise.all([
		frame.evaluate(readAssessmentFields, assessmentIds),
		frame
			.locator('form#form1[method="post" i]')
			.evaluateAll((forms: HTMLFormElement[]) => forms.map((form) => form.action))
	]);
	const formAction = actions.length === 1 ? actions[0] : undefined;
	const parameters = (address: string) =>
		Array.from(new URL(address).searchParams, ([name, value]) => [name.toLowerCase(), value.trim()]);
	const sources = [formAction ? parameters(formAction) : [], parameters(frame.url()), fields];
	const ids = sources.flat();
	const jobs = new Set(ids.filter(([name, value]) => name === 'jobid' && value).map(([, value]) => value));
	let identity: FrameAssessment['identity'];
	for (const name of assessmentIdentityIds) {
		const values = new Set(ids.filter(([key, value]) => key === name && value).map(([, value]) => value));
		if (values.size > 1) {
			identity = null;
			break;
		}
	}
	if (identity !== null) {
		for (const source of sources) {
			const name = assessmentIdentityIds.find((id) => source.some(([key, value]) => key === id && value));
			const value = source.find(([key, value]) => key === name && value)?.[1];
			if (value) {
				identity = JSON.stringify([name, value]);
				break;
			}
		}
	}
	return {
		key: JSON.stringify(addresses.map(({ key }) => key)),
		formIds: fields.length ? JSON.stringify(fields) : '',
		formAction,
		jobId: jobs.size > 1 ? null : [...jobs][0],
		identity
	};
}

function assessmentFrameKey(assessment: FrameAssessment, signatures: string[]) {
	return JSON.stringify([assessment.key, assessment.identity ?? signatures]);
}

function submissionTarget(frame: Frame, action: string) {
	const target = new URL(action);
	return target.origin === new URL(frame.url()).origin && /\/work\/addStudentWorkNewWeb\/?$/i.test(target.pathname)
		? target
		: undefined;
}

async function questionSignatures(roots: Locator, count: number) {
	const questions = await Promise.all(
		Array.from({ length: count }, (_, index) =>
			roots.nth(index).evaluate(inspectQuestion, undefined, { timeout: 1000 })
		)
	);
	return questions.map(({ signature }) => signature);
}

// 「查看作业」待批阅页仍含 TiMu 和只读阅读小题，且没有完成样式。只认状态栏和作答记录，
// 不在题干中搜索关键字。状态和表单冲突时既不能确认回执，也不能再次提交。
function readTestStatus(nodes: Element[] | Element, submitSelector: string) {
	const markers = Array.isArray(nodes) ? nodes : [nodes];
	if (markers.length !== 1) return { count: markers.length, completed: false, pending: markers.length };
	const marker = markers[0];
	if (!marker.isConnected || !marker.getClientRects().length || getComputedStyle(marker).visibility !== 'visible')
		return { count: 0, completed: false, pending: 0 };
	if (marker.classList.contains('testTit_status_complete')) return { count: 1, completed: true, pending: 0 };
	const label = marker.textContent?.replace(/\s+/g, '') ?? '';
	if (!/^(?:待批阅|待批改|待评分|已提交)$/.test(label)) return { count: 1, completed: false, pending: 1 };
	const doc = marker.ownerDocument;
	const record = doc.querySelector<HTMLInputElement>('input[type="hidden"]#answerId')?.value.trim();
	const question = ':is(.TiMu, .questionLi, [id^="sigleQuestionDiv"])';
	const fields =
		':is(textarea, [contenteditable="true"], input:not([type="hidden"]), select, [name$="-childType"], [id^="answertype"])';
	const editable = doc.querySelector(
		`${submitSelector}, form#form1[action*="addStudentWorkNewWeb"], ${question} ${fields}`
	);
	const completed = !!record && record !== '0' && !!doc.querySelector('.myAnswerBx, .newAnswerBx') && !editable;
	return { count: 1, completed, pending: 0 };
}

function testState(frame: Frame) {
	return frame.locator(testStatus).evaluateAll(readTestStatus, submitControl);
}

async function isCompletedTest(frame: Frame) {
	return (await testState(frame)).completed;
}

function withinFrame(frame: Frame, container: Frame) {
	for (let current: Frame | null = frame; current; current = current.parentFrame()) {
		if (current === container) return true;
	}
	return false;
}

function submissionConfirmation(control: Element | null): control is HTMLElement {
	const view = control?.ownerDocument.defaultView;
	if (!view || !(control instanceof view.HTMLElement) || !control.isConnected) return false;
	const popup = control.closest('#workpop, #confirmSubWin');
	if (!popup?.getClientRects().length || !control.getClientRects().length) return false;
	const local = popup.id === 'confirmSubWin';
	if (local && !/^\s*submitCheckTimes\s*\(\s*\)\s*;?\s*$/.test(control.getAttribute('onclick') ?? '')) return false;
	const messages = popup.querySelectorAll<HTMLElement>(local ? '#tipContent' : '#popcontent');
	const buttons = popup.querySelectorAll(local ? '.bluebtn' : '#popok');
	return (
		buttons.length === 1 &&
		buttons[0] === control &&
		messages.length === 1 &&
		/^(确定|确认)提交[？?。！!]?$/u.test(messages[0].innerText.replace(/\s/g, '')) &&
		/^(提交|确认|确定)$/u.test(control.innerText.replace(/\s/g, ''))
	);
}

// 多层 iframe 缩放后，浏览器试点使用的顶层坐标可能落入导航栏或另一份测验。
// 从按钮中心逐层核对实际命中的节点。跨域、遮挡或不可用时绝不据此放行。
function submissionPoint(control: Element, center: boolean) {
	if (center) control.scrollIntoView({ block: 'center', inline: 'center' });
	const rect = control.getBoundingClientRect();
	let x = rect.left + rect.width / 2;
	let y = rect.top + rect.height / 2;
	const positions = [rect.width, rect.height];
	for (let node = control; ; ) {
		const doc = node.ownerDocument;
		const view = doc.defaultView;
		if (
			!view ||
			!node.isConnected ||
			node.closest(':disabled, [disabled], [aria-disabled="true"], [inert], .disabled') ||
			view.getComputedStyle(node).pointerEvents === 'none' ||
			!node.contains(doc.elementFromPoint(x, y))
		)
			return;
		for (let parent: Element | null = node; parent; parent = parent.parentElement) {
			const style = view.getComputedStyle(parent);
			if (style.opacity === '0' || style.visibility !== 'visible') return;
		}
		positions.push(x, y);
		if (view === view.top) return positions.join(',');
		const frame = view.frameElement as HTMLIFrameElement | null;
		if (!frame || !frame.offsetWidth || !frame.offsetHeight) return;
		const bounds = frame.getBoundingClientRect();
		const style = frame.ownerDocument.defaultView!.getComputedStyle(frame);
		x = bounds.left + ((frame.clientLeft + parseFloat(style.paddingLeft) + x) * bounds.width) / frame.offsetWidth;
		y = bounds.top + ((frame.clientTop + parseFloat(style.paddingTop) + y) * bounds.height) / frame.offsetHeight;
		node = frame;
	}
}

// 等待时只试点，不排队真实点击。每次从 locator 重新取得控件，兼容禁用期间的节点替换。
async function readyControl(locator: Locator, deadline: number, purpose: 'navigation' | 'submission' = 'navigation') {
	const remaining = deadline - Date.now();
	if (remaining <= 0 || (await locator.count()) !== 1) return;
	const control = await locator.elementHandle({ timeout: Math.min(remaining, 300) }).catch(() => null);
	if (!control) return;
	try {
		await control.click({ trial: true, timeout: Math.min(remaining, 450) });
		if (
			await control.evaluate(
				(el) =>
					!el.closest('[disabled], [aria-disabled="true"], [inert], .disabled') && getComputedStyle(el).opacity !== '0'
			)
		)
			return control;
	} catch {
		// 仅提交控件允许在试点失败后按 DOM 复核。两次命中位置和节点都须一致。
		if (purpose === 'submission' && Date.now() + 60 < deadline) {
			const point = await control.evaluate(submissionPoint, true).catch(() => undefined);
			if (point) {
				await new Promise((resolve) => setTimeout(resolve, 60));
				if (Date.now() < deadline && point === (await control.evaluate(submissionPoint, false).catch(() => undefined)))
					return control;
			}
		}
	}
	await control.dispose().catch(() => {});
}

// 超星 version(form.action) 会追加客户端参数。原有参数必须完整保留，禁止变更测验编号或将暂存当成提交。
function matchesSubmissionTarget(url: URL, target: URL) {
	if (url.searchParams.getAll('saveStatus').some((status) => status !== '1')) return false;
	if (url.href === target.href) return true;
	if (url.origin !== target.origin || url.pathname !== target.pathname) return false;
	const extras = new Set(['ua', 'formType', 'saveStatus', 'version']);
	for (const key of new Set([...target.searchParams.keys(), ...url.searchParams.keys()])) {
		const actual = url.searchParams.getAll(key);
		if (extras.has(key) && !target.searchParams.has(key)) {
			if (actual.length !== 1) return false;
		} else if (JSON.stringify(actual) !== JSON.stringify(target.searchParams.getAll(key))) return false;
	}
	return true;
}

/**
 * 页面信号来自 ocsjs e6ca2c6 的 commonWork、getQuestionType 和 chapterTest。
 * Copyright (c) 2022 enncy, MIT（见 packages/app/LICENSES/ocsjs-LICENSE.txt）。
 * 此函数跨 Playwright 边界执行，读取与回填使用同一结构解析。
 */
function inspectQuestion(
	root: Element,
	command?: { signature: string; answer: AnswerValue; preserveAnswers: boolean; expiresAt: number; linked?: boolean }
) {
	const visible = (el: Element) =>
		el.isConnected &&
		el.getClientRects().length > 0 &&
		!['hidden', 'collapse'].includes(getComputedStyle(el).visibility);
	const list = <T extends Element>(selector: string) => Array.from(root.querySelectorAll<T>(selector));
	const guard = () =>
		Array.from(root.ownerDocument.querySelectorAll('#captcha, .geetest_panel, .captcha-container, .yidun_popup')).some(
			visible
		);
	const reading = root.classList.contains('readCompreHensionItem');
	const readingGroup = reading ? root.closest('.readComprehensionQues') : null;
	const passageRoot = readingGroup?.closest(':is(.questionLi, .TiMu, [id^="sigleQuestionDiv"])') ?? readingGroup;
	const listeningGroup = root.closest(
		'.listenComprehensionQues, .listeningComprehensionQues, .listeningCompreHensionQues, .listenCompreHensionQues, .listeningQues'
	);
	const questionContainer = ':is(.questionLi, .TiMu, [id^="sigleQuestionDiv"])';
	const audioGroup = listeningGroup ?? passageRoot ?? root.parentElement?.closest(questionContainer) ?? root;
	const audioPlayers = (scope: Element) =>
		Array.from(scope.querySelectorAll<HTMLAudioElement | HTMLIFrameElement>('audio, iframe[src]')).filter((element) => {
			if (element.closest('[hidden]')) return false;
			if (element instanceof HTMLAudioElement) return true;
			try {
				const url = new URL(element.src);
				return (
					visible(element) &&
					/(?:^|\/)ananas\/(?:modules\/audio(?:\/|$)|common-modules\/audioplay\/audioplay\.html$)/i.test(url.pathname)
				);
			} catch {
				return false;
			}
		});
	const localPlayers = audioPlayers(audioGroup).filter((element) => {
		const container = element.closest(questionContainer);
		return !container || container.contains(audioGroup) || container === root;
	});
	// 章节听力测验会把判断题拆到独立大题，中间还可能有连线题。只复用同一表单开头
	// 明示的听力材料，避免把另一份测验、阅读材料或多个播放器中的任意一个绑定到判断题。
	const sharedPlayers = () => {
		if (audioGroup !== root || reading || listeningGroup || !root.matches('.TiMu[data="3"]')) return;
		const form = root.closest('form');
		if (!form) return;
		const [first, ...rest] = Array.from(form.querySelectorAll(questionContainer)).filter(visible);
		if (
			!first?.matches('.TiMu') ||
			!/^【听力/.test(first.querySelector('.Zy_TItle .newZy_TItle')?.textContent?.trim() ?? '') ||
			!rest.includes(root) ||
			!rest.every((item) => item.matches('.TiMu[data="11"], .TiMu[data="3"]'))
		)
			return;
		const candidates = audioPlayers(form);
		return candidates.length === 1 && first.contains(candidates[0]) ? candidates : [];
	};
	const players = localPlayers.length ? localPlayers : sharedPlayers();
	const player = players?.length === 1 ? players[0] : undefined;
	const sources =
		player instanceof HTMLAudioElement ? player.querySelectorAll<HTMLSourceElement>('source[src]') : undefined;
	const playerUrl =
		player instanceof HTMLAudioElement
			? player.currentSrc || player.src || (sources?.length === 1 ? sources[0].src : '')
			: player?.src;
	const audio = playerUrl ? { url: playerUrl, embedded: player instanceof HTMLIFrameElement } : undefined;
	const namedListening = Array.from(audioGroup.querySelectorAll('.type_tips, .mark_name, .Zy_Tit1, .Zy_TItle')).some(
		(element) => /^(?:\s*\d+[.、)）]?\s*)?[【[(（]?听力(?:题|理解)/.test(element.textContent?.trim() ?? '')
	);
	const listening = !!listeningGroup || players !== undefined || namedListening;
	// 超星也会给普通题面加上该类，按元素生效的字体族决定是否截图。
	const customFont = (element: Element) =>
		getComputedStyle(element)
			.fontFamily.split(',')
			.some(
				(family) =>
					family
						.trim()
						.replace(/^['"]|['"]$/g, '')
						.toLowerCase() === 'font-cxsecret'
			);
	const usesCustomFont = (node: Element | undefined) => {
		if (!node) return false;
		return (
			customFont(node) ||
			Array.from(node.querySelectorAll('*')).some((element) => visible(element) && customFont(element))
		);
	};
	const normalize = (value: string) => value.normalize('NFC').replace(/\s+/g, ' ').trim();
	const text = (node: Element | null) =>
		node ? normalize((node as HTMLElement).innerText || node.textContent || '') : '';
	const titles = [
		'.splitS-left .mark_name',
		'.Zy_TItle .clearfix',
		'.mark_name',
		'.Zy_TItle',
		':scope > h3, :scope > p'
	];
	const findTitle = (owner: Element, selectors: string[], accept = (_element: Element) => true) =>
		selectors
			.flatMap((selector) => Array.from(owner.querySelectorAll(selector)))
			.find((el) => accept(el) && visible(el) && (text(el) || Array.from(el.querySelectorAll('img')).some(visible)));
	const title = findTitle(root, reading || listening ? [':scope > .clear', ...titles] : titles);
	const firstReadingItem = readingGroup?.querySelector('.readCompreHensionItem');
	const beforeReadingItems = (element: Element) =>
		!!firstReadingItem &&
		!element.closest('.readCompreHensionItem') &&
		!element.contains(firstReadingItem) &&
		!!(element.compareDocumentPosition(firstReadingItem) & Node.DOCUMENT_POSITION_FOLLOWING);
	const passageTitle =
		readingGroup && passageRoot
			? findTitle(readingGroup, [...titles, ':scope > .clear'], beforeReadingItems) ??
			  findTitle(
					passageRoot,
					titles,
					(element) => !element.closest('.readComprehensionQues') && beforeReadingItems(element)
			  )
			: undefined;
	const renderPassage = usesCustomFont(passageTitle);
	const passage =
		passageTitle && !renderPassage
			? ((passageTitle as HTMLElement).innerText || passageTitle.textContent || '').normalize('NFC').trim()
			: undefined;
	const renderStem = !!usesCustomFont(title);
	const stem = renderStem ? '' : text(title ?? null);
	const typeField =
		(reading || listening ? root.querySelector<HTMLInputElement>('input[name$="-childType"]') : null) ??
		list<HTMLInputElement>('input[name^="type"]').find((input) => /^type\d+$/.test(input.name)) ??
		root.querySelector<HTMLInputElement>('input[id^="answertype"], input[name="type"]');
	const declaredType = typeField?.value.trim();
	const options = list<HTMLElement>('.answerBg .answer_p, ul li .after, ul li label:not(.before)').filter((option) => {
		const member = option.closest('li')?.querySelector('.after');
		return visible(option) && (!member || option === member);
	});
	const controls = options.map((option) => {
		const ancestor = option.closest('li, [role="radio"], [role="checkbox"], .answerBg') ?? option.parentElement;
		const inputs = Array.from(
			ancestor?.querySelectorAll<HTMLInputElement>('input[type="radio"], input[type="checkbox"]') ?? []
		);
		return {
			input: inputs.length === 1 ? inputs[0] : undefined,
			active: option.closest('[aria-checked], [role="radio"], [role="checkbox"]') ?? ancestor,
			option
		};
	});
	const blanks = list<HTMLTextAreaElement>('textarea').filter(visible);
	const choiceType = ({ input, active }: (typeof controls)[number]) => input?.type ?? active?.getAttribute('role');
	const inferredReadingType =
		reading && controls.length >= 2 && controls.every((control) => choiceType(control) === 'radio')
			? '0'
			: reading && controls.length >= 2 && controls.every((control) => choiceType(control) === 'checkbox')
			? '1'
			: undefined;
	const listeningFill = listening && /^\s*(?:(?:\(?\d+\)?)[.、]?\s*)?[【[(（]?填空题/.test(text(title ?? null));
	const type = !reading && listeningFill && blanks.length ? '4' : declaredType || inferredReadingType;
	const chapterQuestionId = /^answertype(\d+)$/.exec(typeField?.id ?? '')?.[1];
	// 超星的听力与阅读理解共用子题结构。子题控件 ID 含父题号，表单字段名只含子题号。
	const item = reading && type === '2' ? root.querySelector<HTMLElement>('ul[qtype="2"][data][itemid]') : null;
	// 阅读简答子题用 qtype=4 和单个 UEditor，普通填空题也可能使用类型 4。
	const readingShort = reading && type === '4' ? root.querySelector('ul[qtype="4"][itemid]') : null;
	const readingItem = item ?? readingShort;
	const itemId = readingItem?.getAttribute('itemid');
	const parentId = readingGroup?.getAttribute('data');
	const validReadingItem =
		!!itemId &&
		!!parentId &&
		readingItem?.getAttribute('data') === parentId + itemId &&
		root.querySelector<HTMLInputElement>('input[name="readCompreHension-childId"]')?.value === itemId;
	const readingFill = !!item && validReadingItem;
	const fillId = readingFill ? parentId + itemId : chapterQuestionId;
	const fillCount = readingFill
		? list<HTMLInputElement>('input[type="hidden"][id^="blankNum"]').find((input) => input.id === 'blankNum' + fillId)
		: chapterQuestionId && (type === '2' || type === '4')
		? root.querySelector<HTMLInputElement>(`input[type="hidden"][name="tiankongsize${chapterQuestionId}"]`)
		: null;
	const fillRows = fillCount ? list<HTMLElement>('.blankItemDiv') : [];
	const chapterFill = !!item || (!!fillCount && fillRows.length > 0);
	// 章节独立简答、翻译和普通填空都可能是类型 4。独立简答由题型标签和单题答案区标明，
	// UEditor 初始化前可见的 textarea 只是提交字段，不能当作普通填空直接写入。
	const chapterShort =
		!reading &&
		!listening &&
		type === '4' &&
		chapterQuestionId &&
		!fillCount &&
		!root.querySelector('.blankItemDiv') &&
		/^(?:\d+[.、]?\s*)?【\s*(?:简答题|翻译题|Translation)\s*】/i.test(text(title ?? null))
			? root.querySelector('ul.Zy_ulTk')
			: null;
	const shortAnswer = readingShort ?? chapterShort;
	// 作业和测验的每一空放在独立的编辑区，可能在 iframe 内编辑、由外层 textarea 提交。
	const fillArea = '.textDIV, .eidtDiv';
	const examRows =
		!reading && !chapterShort && !chapterFill && (type === '2' || type === '4')
			? list<HTMLElement>(fillArea).filter(
					(row) => visible(row) && !title?.contains(row) && !row.querySelector(fillArea)
			  )
			: [];
	const namedFill = /^\s*[\d.、\s]*[【[(（]?填空题/.test(text(title ?? null));
	const examFill =
		(type === '4' || examRows.length > 1 || namedFill) &&
		examRows.some((row) => row.querySelector('iframe, input[type="text"], input:not([type])'));
	const subjective =
		!!shortAnswer ||
		(['2', '5', '6', '7', '9', '10'].includes(type ?? '') &&
			!(type === '2' && (chapterFill || examFill || namedFill || blanks.length > 1)));
	const kind: QuestionSnapshot['kind'] =
		type === '0'
			? 'single'
			: type === '1'
			? 'multiple'
			: type === '3'
			? 'judgement'
			: type === '11'
			? 'matching'
			: type === '13'
			? 'sorting'
			: subjective
			? 'subjective'
			: type === '2' || type === '4'
			? 'completion'
			: 'unknown';

	type Editor = {
		body?: HTMLElement;
		iframe?: HTMLIFrameElement;
		container?: HTMLElement;
		textarea?: HTMLTextAreaElement;
		getContentTxt?: () => string;
		getContent?: () => string;
		setContent?: (value: string) => void;
		sync?: () => void;
	};
	const owner = root.ownerDocument;
	const view = owner.defaultView as (Window & { UE?: { instants?: Record<string, Editor> } }) | null;
	const richEditors =
		subjective || chapterFill || examFill
			? Object.values(view?.UE?.instants ?? {}).filter(
					(editor) =>
						!!editor?.iframe &&
						root.contains(editor.iframe) &&
						!!editor.body?.isContentEditable &&
						typeof editor.getContentTxt === 'function' &&
						typeof editor.setContent === 'function' &&
						typeof editor.sync === 'function'
			  )
			: [];
	const editable = subjective
		? list<HTMLElement>('[contenteditable="true"], [contenteditable="plaintext-only"]').filter(
				(element) => visible(element) && !title?.contains(element) && !element.closest('[aria-readonly="true"]')
		  )
		: [];
	const editor = richEditors.length === 1 ? richEditors[0] : undefined;
	const editableField = !richEditors.length && editable.length === 1 && !blanks.length ? editable[0] : undefined;
	const textArea =
		!richEditors.length && !editable.length && blanks.length === 1 && !blanks[0].matches(':disabled, [readonly]')
			? blanks[0]
			: undefined;
	const readSubjective = () => editor?.getContentTxt?.() ?? editableField?.innerText ?? textArea?.value ?? '';
	const mediaSelector = 'img, video, audio, iframe, object, embed, canvas, svg, math';
	const possibleFields = list<HTMLTextAreaElement>('textarea[name]');
	const savedSubjective = editor?.textarea ?? (possibleFields.length === 1 ? possibleFields[0] : undefined);
	const shortFieldId = chapterShort ? chapterQuestionId : validReadingItem ? parentId + itemId : undefined;
	const validShortField =
		!!shortAnswer &&
		!!shortFieldId &&
		!!savedSubjective &&
		possibleFields.length === 1 &&
		possibleFields[0] === savedSubjective &&
		shortAnswer.contains(savedSubjective) &&
		savedSubjective.id === 'answer' + shortFieldId &&
		savedSubjective.name === 'answer' + (chapterShort ? chapterQuestionId : itemId) &&
		!!savedSubjective.form?.contains(root) &&
		(!chapterShort || savedSubjective.form.elements.namedItem(savedSubjective.name) === savedSubjective) &&
		!savedSubjective.matches(':disabled, [readonly]');
	const shortAnswerReady =
		validShortField &&
		(editor
			? !!editor.iframe &&
			  shortAnswer.contains(editor.iframe) &&
			  editor.iframe.contentDocument?.body === editor.body &&
			  (!chapterShort || (visible(editor.iframe) && editor.textarea === savedSubjective))
			: !chapterShort && !shortAnswer.querySelector('iframe') && textArea === savedSubjective);
	const subjectiveContent = (html: string) => {
		const template = owner.createElement('template');
		template.innerHTML = html.replace(/<\/(?:div|p)>|<br\s*\/?>/gi, ' ');
		const text = cleanFillText(template.content.textContent ?? '');
		const media = Array.from(template.content.querySelectorAll(mediaSelector), (node) => node.outerHTML);
		return text || media.length ? JSON.stringify([text, media]) : undefined;
	};
	const editorContent = () => subjectiveContent((editor?.body ?? editableField)?.innerHTML ?? '');
	const savedEditorContent = () => subjectiveContent(savedSubjective?.value ?? '');
	const hasSubjectiveAnswer = () => !!(cleanFillText(readSubjective()) || editorContent() || savedEditorContent());
	const subjectiveComplete = () => {
		if (shortAnswer && editor) return !!editorContent() && editorContent() === savedEditorContent();
		const form = owner.querySelector('form#form1[method="post" i]');
		if (editableField) {
			// 有可核对的同步字段时保持严格校验；没有同步 textarea 的纯 contenteditable 由平台 JS 读取，
			// 只要编辑器有内容就视为完成。
			const savedField =
				!!form && !!savedSubjective?.name && savedSubjective.form === form && !savedSubjective.matches(':disabled');
			return savedField
				? !!editorContent() && editorContent() === savedEditorContent()
				: !!cleanFillText(readSubjective()) || !!editorContent();
		}
		if (!form) return hasSubjectiveAnswer();
		if (!savedSubjective?.name || savedSubjective.form !== form || savedSubjective.matches(':disabled')) return false;
		if (textArea) return savedSubjective === textArea && !!cleanFillText(textArea.value);
		const value = editorContent();
		return !!value && value === savedEditorContent();
	};
	function editorHtml(input: string) {
		// 模型文字使用 DOM 文本节点转义。
		const container = owner.createElement('div');
		for (const line of input.split('\n')) {
			const paragraph = owner.createElement('p');
			if (line) paragraph.textContent = line;
			else paragraph.append(owner.createElement('br'));
			container.append(paragraph);
		}
		return container.innerHTML;
	}
	function writeEditor(target: Editor, input: string) {
		target.setContent?.(editorHtml(input));
		target.sync?.();
	}
	function writeSubjective(value: string) {
		const input = value.replace(/\r\n?/g, '\n');
		if (editor) {
			writeEditor(editor, input);
			const withoutWhitespace = (text: string) => text.replace(/\s/g, '');
			return (
				!!editor.iframe?.isConnected &&
				withoutWhitespace(readSubjective()) === withoutWhitespace(input) &&
				(!shortAnswer || (!!savedSubjective?.isConnected && subjectiveComplete()))
			);
		}
		const field = editableField ?? textArea;
		if (!field) return false;
		if (editableField) {
			const lines = input.split('\n');
			editableField.replaceChildren(
				...lines.flatMap((line, index) =>
					index ? [owner.createElement('br'), owner.createTextNode(line)] : [owner.createTextNode(line)]
				)
			);
		} else if (textArea) textArea.value = input;
		field.dispatchEvent(new Event('input', { bubbles: true }));
		field.dispatchEvent(new Event('change', { bubbles: true }));
		return field.isConnected && readSubjective().trim() === input.trim();
	}

	const expectedBlanks = Number(fillCount?.value);
	const editorFields =
		chapterFill &&
		Number.isInteger(expectedBlanks) &&
		expectedBlanks > 0 &&
		expectedBlanks <= 40 &&
		expectedBlanks === fillRows.length
			? Array.from({ length: expectedBlanks }, (_, index) => {
					const suffix = fillId + String(index + 1);
					const fieldName = 'answerEditor' + (readingFill ? itemId + String(index + 1) : suffix);
					const preview = root.querySelector(`.InpDIV[id="inpDiv${suffix}"]`);
					const row = preview?.closest('.blankItemDiv');
					const field = row?.querySelector<HTMLTextAreaElement>(`.textDIV textarea[id="answerEditor${suffix}"]`);
					if (
						!preview ||
						!row ||
						!visible(row) ||
						!field?.form ||
						field.name !== fieldName ||
						field.matches(':disabled, [readonly]')
					)
						return undefined;
					const target = richEditors.find(
						({ textarea, iframe, getContent }) =>
							textarea === field && row.contains(iframe ?? null) && (!readingFill || typeof getContent === 'function')
					);
					return { target, field, preview };
			  })
			: [];
	const richFillReady = editorFields.length > 0 && editorFields.every((entry) => !!entry?.target);
	const examFields = examFill
		? examRows.map((row) => {
				const fields = row.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>(
					'textarea, input[type="text"], input:not([type])'
				);
				const frames = Array.from(row.querySelectorAll('iframe')).filter(visible);
				const field = fields.length === 1 ? fields[0] : undefined;
				if (!field?.name || !field.form?.contains(root) || field.matches(':disabled, [readonly]') || frames.length > 1)
					return undefined;
				const frame = frames[0];
				if (!frame) return visible(field) ? { field } : undefined;
				const body = frame.contentDocument?.body;
				if (field.tagName !== 'TEXTAREA' || visible(field) || !body?.isContentEditable) return undefined;
				const target = richEditors.find((editor) => editor.iframe === frame && editor.textarea === field);
				return { field, frame, body, target };
		  })
		: [];
	const examFillReady =
		!!examFields.length &&
		examFields.length <= 40 &&
		examFields.every(Boolean) &&
		new Set(examFields.map((entry) => entry?.field.name)).size === examFields.length &&
		blanks.every((blank) => examFields.some((entry) => entry?.field === blank));
	const pendingEditors =
		(validShortField && !shortAnswerReady) ||
		(!!editorFields.length && editorFields.every(Boolean) && !richFillReady) ||
		(examFill &&
			examRows.some((row, index) => {
				if (examFields[index]) return false;
				const frame = row.querySelector('iframe');
				const field = row.querySelector('textarea[name]');
				return (
					!!frame?.contentDocument &&
					!!field &&
					!field.matches(':disabled, [readonly]') &&
					!frame.contentDocument.body?.isContentEditable
				);
			}));
	const cleanFillText = (value: string) =>
		value
			.replace(/[\u200B\uFEFF]/g, '')
			.replace(/\s+/g, ' ')
			.trim();
	function getFormText(html: string) {
		const template = owner.createElement('template');
		template.innerHTML = html.replace(/<\/(?:div|p)>|<br\s*\/?>/gi, ' ');
		return cleanFillText(template.content.textContent ?? '');
	}
	const getEditorText = (target: Editor) =>
		getFormText(readingFill ? target.getContent?.() ?? '' : target.body?.innerHTML ?? '');
	const examAnswerComplete = (entry: NonNullable<(typeof examFields)[number]>, desired?: string) => {
		const { body, field, frame } = entry;
		if (!field.isConnected) return false;
		if (!body) return desired === undefined ? !!cleanFillText(field.value) : field.value === desired;
		const answer = subjectiveContent(body.innerHTML);
		return (
			frame?.isConnected &&
			frame.contentDocument?.body === body &&
			!!answer &&
			answer === subjectiveContent(field.value) &&
			(desired === undefined || answer === subjectiveContent(editorHtml(desired.replace(/\r\n?/g, '\n'))))
		);
	};
	function writeBlanks(answers: string[]) {
		if (chapterFill) {
			for (const [index, entry] of editorFields.entries()) {
				if (!entry?.target?.iframe?.isConnected || !entry.field.isConnected || guard()) return false;
				writeEditor(entry.target, answers[index].replace(/\r\n?/g, '\n'));
			}
			return editorFields.every((entry, index) => {
				const desired = cleanFillText(answers[index]);
				return (
					entry?.target &&
					entry.field.isConnected &&
					entry.preview.isConnected &&
					getEditorText(entry.target) === desired &&
					getFormText(entry.field.value) === desired &&
					getFormText(entry.preview.innerHTML) === desired
				);
			});
		}
		if (examFill) {
			for (const [index, entry] of examFields.entries()) {
				if (!entry?.field.isConnected || guard()) return false;
				const { field, body, frame, target } = entry;
				const value = answers[index];
				if (body) {
					if (!frame?.isConnected || frame.contentDocument?.body !== body || !body.isContentEditable) return false;
					if (target) writeEditor(target, value.replace(/\r\n?/g, '\n'));
					else {
						const html = editorHtml(value.replace(/\r\n?/g, '\n'));
						body.innerHTML = html;
						field.value = html;
						body.dispatchEvent(new Event('input', { bubbles: true }));
					}
				} else field.value = value;
				field.dispatchEvent(new Event('input', { bubbles: true }));
				field.dispatchEvent(new Event('change', { bubbles: true }));
			}
			return examFields.every((entry, index) => !!entry && examAnswerComplete(entry, answers[index]));
		}
		blanks.forEach((blank, index) => {
			blank.value = answers[index];
			blank.dispatchEvent(new Event('input', { bubbles: true }));
			blank.dispatchEvent(new Event('change', { bubbles: true }));
		});
		return blanks.every((blank, index) => blank.isConnected && blank.value === answers[index]);
	}

	const readingChoice =
		(reading || (listening && typeField?.name.endsWith('-childType'))) &&
		['single', 'multiple', 'judgement'].includes(kind);
	const readingAnswers = readingChoice ? list<HTMLInputElement>('input[type="hidden"][id^="answer"]') : [];
	const readingAnswer = readingAnswers.length === 1 ? readingAnswers[0] : undefined;
	const readingRadios =
		readingChoice && !readingAnswers.length
			? controls.flatMap(({ input }) => (input?.type === 'radio' ? [input] : []))
			: [];
	const radio = readingRadios[0];
	const isolatedRadioGroup =
		!radio ||
		(!!radio.name &&
			readingRadios.length === controls.length &&
			Array.from(root.ownerDocument.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
				.filter((input) => input.name === radio.name && input.form === radio.form)
				.every((input) => readingRadios.includes(input)) &&
			readingRadios.every((input) => input.name === radio.name && input.form === radio.form));
	const choiceCodes = readingChoice
		? controls.map(
				({ option }) =>
					option
						.closest('li')
						?.querySelector('.num_option[data], .num_option_dx[data], .saveSingleSelect[data]')
						?.getAttribute('data') ?? ''
		  )
		: [];
	const readingControlsReady =
		!readingChoice ||
		(readingAnswers.length === 0
			? isolatedRadioGroup &&
			  controls.every(
					(control) =>
						choiceType(control) === (kind === 'multiple' ? 'checkbox' : 'radio') &&
						(control.input || ['true', 'false'].includes(control.active?.getAttribute('aria-checked') ?? ''))
			  )
			: !!readingAnswer &&
			  choiceCodes.every((code) => /^[A-Z]$/.test(code)) &&
			  new Set(choiceCodes).size === choiceCodes.length &&
			  options.every((option) => 'answer' + option.closest('ul[data]')?.getAttribute('data') === readingAnswer.id));
	const getSelected = (control: (typeof controls)[number], index: number) => {
		if (control.input) return control.input.checked;
		const checked = control.active?.getAttribute('aria-checked');
		if (checked === 'true' || checked === 'false') return checked === 'true';
		return (
			!!control.active?.querySelector('[class*="check_answer"]') ||
			(!!readingAnswer && !!choiceCodes[index] && readingAnswer.value.includes(choiceCodes[index]))
		);
	};

	const images: { index: number; scope: string; source: string; rendered: boolean; id: string }[] = [];
	const captureRoot = passageRoot ?? root;
	let captureAncestorDepth = 0;
	for (let node = root; node !== captureRoot && node.parentElement; node = node.parentElement) captureAncestorDepth++;
	const descendants = Array.from(captureRoot.querySelectorAll('*'));
	function addImage(node: Element, scope: string, source: string, rendered: boolean) {
		const id = 'image-' + (images.length + 1);
		images.push({ index: descendants.indexOf(node), scope, source, rendered, id });
		return id;
	}
	function readImages(node: Element | undefined, scope: string, rendered: boolean) {
		if (!node) return [];
		if (rendered) return [addImage(node, scope, text(node), true)];
		return Array.from(node.querySelectorAll('img'))
			.filter(visible)
			.map((image) => addImage(image, scope, image.currentSrc || image.src, false));
	}
	const stemImages = readImages(title, 'stem', renderStem);
	const passageImages = readImages(passageTitle, 'passage', renderPassage);
	function optionGroup(selector: string, side: 'left' | 'right' | 'sort') {
		return list<HTMLElement>(selector)
			.filter(visible)
			.map((row) => {
				const id = text(row.querySelector(':scope > i'))
					.replace(/[.、．)）]+$/, '')
					.trim();
				const content = row.querySelector(side === 'sort' ? ':scope > span' : ':scope > div') ?? undefined;
				const rendered = usesCustomFont(content);
				return {
					id,
					text: rendered ? '' : text(content ?? null),
					attachmentIds: readImages(content, side === 'sort' ? id : `match-${side}:${id}`, rendered)
				};
			});
	}
	const matchItems = kind === 'matching' ? optionGroup('.firstUlList > li:not(.groupTitile)', 'left') : undefined;
	const sorting = kind === 'sorting';
	const dropdown = sorting || kind === 'matching';
	const choices = sorting
		? optionGroup('.sortQuesOption > li > div', 'sort')
		: kind === 'matching'
		? optionGroup('.secondUlList > li:not(.groupTitile)', 'right')
		: undefined;
	const values: QuestionSnapshot['options'] =
		choices ??
		options.map((option, index) => {
			const id = 'option-' + (index + 1);
			let label = text(option).replace(/^[A-Z][.、．)）]\s*/, '');
			let truth: boolean | undefined;
			if (kind === 'judgement') {
				label = label.replace(/^[A-Z]\s+/, '');
				if (/^(true|正确|正確|对|對|是|√|✓)$/i.test(label)) truth = true;
				if (/^(false|错误|錯誤|错|錯|否|×|✗)$/i.test(label)) truth = false;
			}
			const rendered = truth === undefined && !!usesCustomFont(option);
			return { id, text: rendered ? '' : label, attachmentIds: readImages(option, id, rendered), truth };
		});
	// 排序按页面位置取值，连线按左侧编号取值。两者都可能由 Chosen 代理显示。
	const matchRows = dropdown
		? list<HTMLSelectElement>(sorting ? '.sortQuesSelect select' : '.thirdUlList .lineOption select.dept_select').map(
				(select, index) => ({
					select,
					id: sorting ? String(index + 1) : select.closest('.lineOption')?.getAttribute('index'),
					values: Array.from(select.options)
						.filter((option) => !option.matches(':disabled') && !!option.value && (!sorting || option.value !== '-'))
						.map((option) => option.value),
					chosen: select.parentElement?.querySelector('.chosen-container')
				})
		  )
		: [];
	const matchField = typeField?.previousElementSibling;
	const matchAnswer =
		chapterQuestionId &&
		matchField instanceof HTMLInputElement &&
		matchField.type === 'hidden' &&
		matchField.name === 'answer' + chapterQuestionId &&
		!matchField.matches(':disabled')
			? matchField
			: undefined;
	const jquery = (
		view as
			| (Window & {
					jQuery?: (element: Element) => { trigger: (event: string) => void };
			  })
			| null
	)?.jQuery;
	const matchedSelects = sorting ? matchRows : matchItems?.map(({ id }) => matchRows.find((row) => row.id === id));
	const consistentDropdowns = !!(
		matchAnswer &&
		(sorting
			? choices?.length === matchRows.length &&
			  matchAnswer.id === 'answer' + chapterQuestionId &&
			  !!matchAnswer.form?.contains(root) &&
			  matchAnswer.form.elements.namedItem(matchAnswer.name) === matchAnswer &&
			  matchRows.every(({ select }) => select.form === matchAnswer.form && typeField?.parentElement?.contains(select))
			: matchItems?.length &&
			  matchItems.length <= 40 &&
			  matchItems.length === matchRows.length &&
			  new Set(matchItems.map(({ id }) => id)).size === matchItems.length &&
			  matchItems.every(({ id }) => /^\d+$/.test(id))) &&
		choices &&
		choices.length >= 2 &&
		choices.length <= 40 &&
		new Set(choices.map(({ id }) => id)).size === choices.length &&
		choices.every(({ id }) => (sorting ? /^[A-Z]$/ : /^[A-Z]{1,2}$/).test(id)) &&
		matchedSelects?.every(
			(row) =>
				row &&
				!row.select.multiple &&
				!row.select.matches(':disabled') &&
				(row.chosen
					? visible(row.chosen) && !row.chosen.classList.contains('chosen-disabled') && typeof jquery === 'function'
					: visible(row.select)) &&
				row.values.length === choices.length &&
				choices.every(({ id }) => row.values.includes(id))
		)
	);
	const rowAnswered = (row: (typeof matchRows)[number]) => row.values.includes(row.select.value);
	function writeDropdowns(matches: string[]) {
		if (!matchAnswer || !matchedSelects || matchedSelects.length !== matches.length) return false;
		const rows = matchedSelects.flatMap((row, index) =>
			row?.values.includes(matches[index]) ? [{ ...row, value: matches[index] }] : []
		);
		if (rows.length !== matches.length) return false;
		for (const { select, chosen, value } of rows) {
			if (!select.isConnected || guard()) return false;
			select.value = value;
			// 超星的表单序列化读取 select 的 value 属性。
			select.setAttribute('value', value);
			select.dispatchEvent(new Event('input', { bubbles: true }));
			select.dispatchEvent(new Event('change', { bubbles: true }));
			if (chosen) jquery?.(select).trigger('chosen:updated');
		}
		if (
			!rows.every(
				({ select, chosen, value }) =>
					select.isConnected &&
					select.value === value &&
					select.getAttribute('value') === value &&
					(!chosen || text(chosen.querySelector('.chosen-single span')) === text(select.selectedOptions[0]))
			)
		)
			return false;
		// 与页面 setSortQuesAnswer 一致，排序答案直接拼接字母。
		const saved = sorting
			? matches.join('')
			: JSON.stringify(
					rows.map(({ id, value }) => ({ name: id, content: value })).sort((a, b) => Number(a.name) - Number(b.name))
			  );
		matchAnswer.value = saved;
		return matchAnswer.isConnected && matchAnswer.value === saved;
	}
	const controlsReady = controls.every(({ input, active }) =>
		input
			? !input.disabled
			: !!active &&
			  (active.hasAttribute('aria-checked') || active !== root) &&
			  active.getAttribute('aria-disabled') !== 'true'
	);
	const fillReady = chapterFill
		? richFillReady
		: examFill
		? examFillReady
		: blanks.length > 0 && blanks.length <= 40 && blanks.every((blank) => !blank.disabled && !blank.readOnly);
	const missingPassage = reading && !passage && !passageImages.length;
	const incompleteContent =
		!visible(root) ||
		(!stem && !stemImages.length) ||
		stem.length > 12000 ||
		(reading && (passage?.length ?? 0) > 12000) ||
		(kind !== 'completion' &&
			[...values, ...(matchItems ?? [])].some(
				(option) => (!option.text && !option.attachmentIds.length) || option.text.length > 3000
			));
	const unsupportedControls =
		(!!shortAnswer && !shortAnswerReady) ||
		!readingControlsReady ||
		(dropdown
			? !consistentDropdowns
			: kind === 'subjective'
			? !(editor || editableField || textArea)
			: kind === 'completion'
			? !fillReady
			: values.length < 2 || values.length > 40 || !controlsReady);
	const unsupportedType =
		kind === 'unknown' ||
		(kind === 'judgement' &&
			(values.length !== 2 ||
				values[0].truth === undefined ||
				values[1].truth === undefined ||
				values[0].truth === values[1].truth));
	const unsupportedReason: AnswerErrorCode | undefined = unsupportedType
		? 'QUESTION_TYPE_UNSUPPORTED'
		: incompleteContent
		? 'QUESTION_CONTENT_UNAVAILABLE'
		: unsupportedControls
		? 'QUESTION_CONTROLS_UNSUPPORTED'
		: undefined;
	const selected = () => controls.map(getSelected);
	const savedChoicesMatch = (choices: boolean[]) => {
		if (!readingAnswer?.isConnected) return false;
		const codes = choiceCodes.filter((_, index) => choices[index]).sort();
		return (
			codes.length > 0 &&
			(kind === 'multiple' || codes.length === 1) &&
			Array.from(readingAnswer.value.trim()).sort().join('') === codes.join('')
		);
	};
	const preselected = () =>
		dropdown
			? matchRows.some(rowAnswered) || (sorting && /[A-Z]/.test(matchAnswer?.value ?? ''))
			: subjective
			? hasSubjectiveAnswer()
			: chapterFill
			? editorFields.some(
					(entry) =>
						entry?.target &&
						(getEditorText(entry.target) || entry.target.body?.querySelector('img, video, audio, iframe'))
			  )
			: examFill
			? examFields.some(
					(entry) =>
						entry &&
						(entry.body
							? subjectiveContent(entry.body.innerHTML) || subjectiveContent(entry.field.value)
							: cleanFillText(entry.field.value))
			  )
			: selected().some(Boolean) || blanks.some((blank) => !!blank.value.trim()) || !!readingAnswer?.value.trim();
	const answerComplete = () =>
		!unsupportedReason &&
		(dropdown
			? matchRows.every(rowAnswered) &&
			  (!sorting ||
					(new Set(matchRows.map(({ select }) => select.value)).size === matchRows.length &&
						matchAnswer?.value === matchRows.map(({ select }) => select.value).join('')))
			: subjective
			? subjectiveComplete()
			: chapterFill
			? editorFields.every((entry) => {
					if (!entry?.target) return false;
					const answer = getEditorText(entry.target);
					return !!answer && getFormText(entry.field.value) === answer;
			  })
			: examFill
			? examFields.every((entry) => !!entry && examAnswerComplete(entry))
			: kind === 'completion'
			? blanks.every((blank) => !!blank.value.trim())
			: readingAnswer
			? savedChoicesMatch(selected())
			: preselected());
	const signature = JSON.stringify({
		location: root.ownerDocument.location.href,
		audio,
		listening,
		platformId:
			root.id ||
			root.getAttribute('data-questionid') ||
			readingAnswer?.id ||
			(shortAnswer ? savedSubjective?.id : undefined),
		readingAnswerId: readingAnswer?.id,
		kind,
		stem,
		passage,
		values,
		matchItems,
		sortingField: sorting ? matchAnswer?.name : undefined,
		matchingControls: matchAnswer && matchRows.map(({ id, values }) => [id, values]),
		blanks: chapterFill ? expectedBlanks : examFill ? examFields.length : blanks.length,
		blankIds: chapterFill
			? editorFields.map((entry) => entry?.field.id)
			: examFill
			? examFields.map((entry) => entry && [entry.field.name, entry.field.id, entry.frame?.id])
			: blanks.map((blank) => blank.id || blank.name),
		subjectiveControl: editor?.iframe?.id || editor?.container?.id || editableField?.id || textArea?.id,
		controlValues: controls.map(({ input }) => input?.value),
		choiceCodes,
		images
	});
	let result:
		| 'applied'
		| 'preserved'
		| 'partial'
		| 'PAGE_STALE'
		| 'APPLY_UNCONFIRMED'
		| 'PLATFORM_MANUAL_REQUIRED'
		| undefined;
	if (command) {
		if (Date.now() > command.expiresAt) result = 'PAGE_STALE';
		else if (guard()) result = 'PLATFORM_MANUAL_REQUIRED';
		else if (unsupportedReason || (missingPassage && !command.linked) || command.signature !== signature)
			result = 'PAGE_STALE';
		else if (command.preserveAnswers && preselected()) result = answerComplete() ? 'preserved' : 'partial';
		else if ('matches' in command.answer) {
			result = writeDropdowns(command.answer.matches) ? 'applied' : 'APPLY_UNCONFIRMED';
		} else if ('text' in command.answer) {
			result = writeSubjective(command.answer.text) ? 'applied' : 'APPLY_UNCONFIRMED';
		} else if ('blanks' in command.answer) {
			result = writeBlanks(command.answer.blanks) ? 'applied' : 'APPLY_UNCONFIRMED';
		} else {
			const answer = command.answer;
			const desired = values.map((option) =>
				'optionId' in answer
					? option.id === answer.optionId
					: 'optionIds' in answer
					? answer.optionIds.includes(option.id)
					: option.truth === answer.value
			);
			const initial = selected();
			controls.forEach(({ input, option }, index) => {
				if (
					root.isConnected &&
					!guard() &&
					initial[index] !== desired[index] &&
					(kind === 'multiple' || desired[index])
				)
					(input && visible(input) ? input : option).click();
			});
			result =
				root.isConnected &&
				selected().every((checked, index) => desired[index] === checked) &&
				(!readingAnswer || savedChoicesMatch(desired))
					? 'applied'
					: 'APPLY_UNCONFIRMED';
		}
	}
	const completeAnswer = answerComplete();
	// 多选题无法从 DOM 判断是否已勾全；已有勾选一律按“部分作答”上报，避免自动提交不完整答案。
	const existingComplete = kind === 'multiple' && preselected() ? false : completeAnswer;
	const answerState = completeAnswer
		? JSON.stringify(
				dropdown
					? [matchRows.map(({ select }) => [select.value, select.getAttribute('value')]), matchAnswer?.value]
					: subjective
					? [readSubjective(), savedSubjective?.value, (editor?.body ?? editableField)?.innerHTML]
					: chapterFill
					? editorFields.map((entry) => [entry?.field.value, entry?.target && getEditorText(entry.target)])
					: examFill
					? examFields.map((entry) => [entry?.field.value, entry?.body?.innerHTML])
					: kind === 'completion'
					? blanks.map(({ value }) => value)
					: [selected(), readingAnswer?.value]
		  )
		: undefined;
	return {
		reading,
		groupIndex: readingGroup
			? Array.from(document.querySelectorAll('.readComprehensionQues')).indexOf(readingGroup)
			: -1,
		missingPassage,
		signature,
		kind,
		stem,
		passage,
		values,
		matchItems,
		blanks: subjective ? 0 : chapterFill ? editorFields.length : examFill ? examFields.length : blanks.length,
		images,
		captureAncestorDepth,
		listening,
		audio:
			audio && player instanceof HTMLAudioElement && Number.isFinite(player.duration)
				? { ...audio, duration: player.duration }
				: audio,
		existingAnswer: preselected(),
		pendingEditors,
		completeAnswer: existingComplete,
		answerState,
		unsupportedReason,
		result
	};
}

async function captureImage(
	capture: QuestionCapture,
	root: CapturedQuestion['root'],
	image: ReturnType<typeof inspectQuestion>['images'][number],
	ancestorDepth: number
) {
	try {
		const bytes = await capture.capture(root, image.index, image.rendered, ancestorDepth);
		if (!bytes || bytes.length > maxImageBytes) return;
		return {
			attachmentId: image.id,
			mime: 'image/png' as const,
			sizeBytes: bytes.length,
			sha256: hash(bytes),
			scope: image.scope,
			data: bytes.toString('base64')
		};
	} catch {
		return undefined;
	}
}

export class ChaoxingPage {
	private readonly chapterReading = new ChapterReading();
	private epoch = 0;
	private pageRevision = '';
	private receipt?: SubmissionReceipt;
	private completedJobs = new Map<string, string>();
	private completedScope?: string;
	private course?: CoursePosition;
	private navigation?: { prompted: boolean; document: ElementHandle<Element>; nextTab?: string };
	private emptyPage = false;

	private readonly questions = new Map<string, CapturedQuestion>();

	constructor(
		readonly page: Page,
		private readonly pageId: string,
		private readonly executablePath?: string,
		private readonly submissionHistory = new SubmissionHistory()
	) {
		const affectsQuestions = (frame: Frame) =>
			this.receipt?.frame === frame || [...this.questions.values()].some((question) => question.frame === frame);
		// 只有主文档导航或题目所在 frame 变化才使当前捕获/回执失效；广告等无关 iframe 活动不应打断答题。
		page.on('framenavigated', (frame) => {
			if (frame === page.mainFrame()) this.chapterReading.reset();
			if (frame === page.mainFrame() || affectsQuestions(frame)) this.epoch++;
		});
		page.on('framedetached', (frame) => {
			if (affectsQuestions(frame)) this.epoch++;
		});
	}

	private async visibleFrames(frames: Frame[]) {
		const visible = new Map<Frame, Promise<boolean>>();
		function frameVisible(frame: Frame): Promise<boolean> {
			const previous = visible.get(frame);
			if (previous) return previous;
			const parent = frame.parentFrame();
			const next = (async () => {
				if (!parent) return !frame.isDetached();
				if (!(await frameVisible(parent))) return false;
				const element = await frame.frameElement().catch(() => undefined);
				if (!element) return false;
				try {
					return await element.isVisible().catch(() => false);
				} finally {
					await element.dispose().catch(() => {});
				}
			})();
			visible.set(frame, next);
			return next;
		}
		const visibleFrames = await Promise.all(frames.map(frameVisible));
		return frames.filter((_, index) => visibleFrames[index]);
	}

	private async answerFrames(): Promise<Frame[]> {
		const frames = await this.visibleFrames(this.page.frames());
		const eligible = await Promise.all(
			frames.map(async (frame) => {
				const url = frame.url();
				if (isChaoxingPage(url)) return true;
				if (url !== 'about:blank' && url !== 'about:srcdoc') return false;
				// 空白 / srcdoc 子文档只能继承可信父文档的来源。
				let parent = frame.parentFrame();
				while (parent && ['about:blank', 'about:srcdoc'].includes(parent.url())) parent = parent.parentFrame();
				const parentUrl = parent?.url() ?? '';
				if (!isChaoxingPage(parentUrl)) return false;
				const origin = await frame.evaluate(() => window.origin).catch(() => '');
				return origin === new URL(parentUrl).origin;
			})
		);
		return frames.filter((_, index) => eligible[index]);
	}

	async tab(): Promise<AnswerTab> {
		const epoch = this.epoch;
		const frames = await this.answerFrames();
		const activeCounts = await this.questionCounts(frames);
		const tab = await this.describeTab(frames, activeCounts.some(Boolean));
		if (frames.length) {
			// 标签查询不截取题图，也不改变 Worker 当前捕获的题目和回执。
			[tab.taskId, tab.multiplePendingAssessments] = await Promise.all([
				this.tabTaskId(frames, activeCounts, epoch).catch(() => undefined),
				this.multiplePendingAssessments(frames).catch(() => undefined)
			]);
		}
		return tab;
	}

	private async tabTaskId(frames: Frame[], activeCounts: number[], epoch: number) {
		const course = await this.coursePosition();
		if (!(await this.courseReady(frames, course))) return;
		const scope = assessmentScope(this.page.url(), course);
		if (!activeCounts.some(Boolean) && !(await this.canAdvanceWithoutQuestions(frames, course))) return;
		if (activeCounts.reduce((total, count) => total + count, 0) > maxQuestions) return;
		const keys = await Promise.all(
			frames.map(async (frame, index) => {
				const count = activeCounts[index];
				if (!count) return;
				const assessment = await frameAssessment(frame);
				const signatures = assessment.identity ? [] : await questionSignatures(frame.locator(questionRoots), count);
				return assessmentFrameKey(assessment, signatures);
			})
		);
		if (assessmentScope(this.page.url(), await this.coursePosition()) !== scope || epoch !== this.epoch) return;
		return hash(JSON.stringify([scope, keys.filter(Boolean).sort()]));
	}

	private questionCounts(frames: Frame[]) {
		return Promise.all(
			frames.map(async (frame) => {
				const count = await frame
					.locator(questionRoots)
					.count()
					.catch(() => 0);
				if (!count) return 0;
				const state = await testState(frame).catch(() => undefined);
				return state && !state.completed && (!state.count || state.pending) ? count : 0;
			})
		);
	}

	private async describeTab(frames: Frame[], hasQuestions: boolean): Promise<AnswerTab> {
		return {
			pageId: this.pageId,
			title: (await this.page.title().catch(() => '')).slice(0, 300),
			url: displayUrl(this.page.url()).slice(0, 1000),
			platform: frames.length ? 'chaoxing' : undefined,
			hasQuestions
		};
	}

	private async getBlockedReason(frames?: Frame[]): Promise<AnswerErrorCode | undefined> {
		const scope = frames ?? (await this.answerFrames());
		if (!scope.length) return 'PLATFORM_UNSUPPORTED';
		for (const frame of scope) {
			if (/^https:\/\/(?:passport2?|sso)\.chaoxing\.com(?=[:/]|$)/i.test(frame.url())) {
				return 'PLATFORM_MANUAL_REQUIRED';
			}
			const indicators = frame.locator(
				'#captcha:visible, .geetest_panel:visible, .captcha-container:visible, .yidun_popup:visible, #verifyCodeWin:visible'
			);
			if (await indicators.count()) return 'PLATFORM_MANUAL_REQUIRED';
		}
	}

	private async clear() {
		const stale = [...this.questions.values()];
		this.questions.clear();
		await Promise.all(stale.map(({ root }) => root.dispose().catch(() => {})));
	}

	async extract(separateAssessments = false): Promise<WorkerDetection> {
		const capture = new QuestionCapture(this.executablePath);
		try {
			return await this.extractPage(capture, separateAssessments);
		} finally {
			await capture.close();
		}
	}

	private async extractPage(capture: QuestionCapture, separateAssessments: boolean): Promise<WorkerDetection> {
		this.pageRevision = '';
		this.course = undefined;
		await this.navigation?.document.dispose().catch(() => {});
		this.navigation = undefined;
		this.emptyPage = false;
		const oldReceipt = this.receipt;
		this.receipt = undefined;
		await oldReceipt?.marker.dispose().catch(() => {});
		await this.clear();
		await this.page.waitForLoadState('domcontentloaded', { timeout: 5000 });
		const started = Date.now();
		let signature = '';
		let stableSince = started;
		while (Date.now() - started < 3500) {
			if (this.page.isClosed()) throw new AnswerWorkerError('PAGE_NOT_READY');
			const scope = await this.answerFrames();
			const counts = await this.questionCounts(scope);
			const shape = JSON.stringify([this.epoch, counts]);
			if (signature !== shape) {
				signature = shape;
				stableSince = Date.now();
			}
			if (Date.now() - stableSince >= 300) {
				if (counts.some(Boolean)) {
					if (!separateAssessments || !(await this.loadingAssessment(scope, counts))) break;
				} else if (await this.canAdvanceWithoutQuestions(scope, await this.coursePosition()).catch(() => false)) break;
			}
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		const epoch = this.epoch;
		const frames = await this.answerFrames();
		const blockedReason = await this.getBlockedReason(frames);
		const course = blockedReason ? undefined : await this.coursePosition();
		const scope = assessmentScope(this.page.url(), course);
		const page: PageSnapshot = {
			...(await this.describeTab(frames, false)),
			pageRevision: randomUUID(),
			taskId: hash(scope),
			taskScope: hash(scope),
			courseId: course && hash(course.id),
			location: course?.location,
			questions: [],
			blockedReason
		};
		const attachments: WorkerDetection['attachments'] = {};
		let pageBytes = 0;
		if (blockedReason) return { page, attachments };
		if (!(await this.courseReady(frames, course))) {
			page.blockedReason = 'PAGE_NOT_READY';
			return { page, attachments };
		}
		const readingCard = course?.reading && (await this.courseFrame(frames, course));
		if (!readingCard) this.chapterReading.reset();
		const chapter =
			course?.reading && readingCard ? await this.chapterReading.begin(course.reading, readingCard, frames) : undefined;
		const multiple = await this.multiplePendingAssessments(frames);
		if (separateAssessments && (await this.loadingAssessment(frames, await this.questionCounts(frames)))) {
			page.blockedReason = 'PAGE_NOT_READY';
			return { page, attachments };
		}
		const sequence =
			separateAssessments && multiple && course ? await this.assessmentSequence(frames, course) : undefined;
		page.pendingAssessments = sequence?.length;
		const pendingReceipts: Pick<
			SubmissionReceipt,
			'frame' | 'signatures' | 'answerStates' | 'assessment' | 'sharedPassages'
		>[] = [];
		const assessmentKeys: string[] = [];
		let waitForEditorsUntil = 0;
		let waitForAudioUntil = 0;
		for (const frame of frames) {
			const status = await testState(frame);
			if (status.count && !status.completed && !status.pending) throw new AnswerWorkerError('PAGE_NOT_READY');
			if (status.completed) {
				continue;
			}
			const roots = frame.locator(questionRoots);
			const count = await roots.count();
			const signatures: string[] = [];
			const answerStates: (string | undefined)[] = [];
			if (!count) continue;
			const assessment = await frameAssessment(frame);
			if (sequence) {
				const member = sequence.find((entry) => entry.frame === frame);
				if (!member || !assessment.identity || assessment.identity !== member.assessment.identity)
					throw new AnswerWorkerError('PAGE_STALE');
				// 标签的任务标识仍涵盖本卡全部待交测验；只捕获当前测验的题目、音频及回填句柄。
				if (member !== sequence[0]) {
					assessmentKeys.push(assessmentFrameKey(assessment, []));
					continue;
				}
			}
			const sharedPassages = new Map<number, string | ReadingLink>();
			const readingItems: { reading: boolean; groupIndex: number }[] = [];
			if (status.pending === 1) pendingReceipts.push({ frame, signatures, answerStates, assessment, sharedPassages });
			if (count + page.questions.length > maxQuestions) throw new AnswerWorkerError('QUESTION_UNSUPPORTED');
			for (let index = 0; index < count; index++) {
				const root = await roots.nth(index).elementHandle({ timeout: 2000 });
				if (!root) throw new AnswerWorkerError('PAGE_STALE');
				let retained = false;
				try {
					let data = await root.evaluate(inspectQuestion, undefined);
					if (data.pendingEditors) {
						waitForEditorsUntil ||= Date.now() + 2500;
						while (data.pendingEditors && Date.now() < waitForEditorsUntil) {
							await new Promise((resolve) => setTimeout(resolve, 125));
							data = await root.evaluate(inspectQuestion, undefined);
						}
					}
					let audio = data.audio && (await resolveListeningAudio(frame, data.audio));
					if (data.listening && !audio) {
						waitForAudioUntil ||= Date.now() + 1800;
						while (data.listening && !audio && Date.now() < waitForAudioUntil) {
							await new Promise((resolve) => setTimeout(resolve, 150));
							data = await root.evaluate(inspectQuestion, undefined);
							audio = data.audio && (await resolveListeningAudio(frame, data.audio));
						}
					}
					signatures.push(data.signature);
					answerStates.push(data.answerState);
					const questionId = randomUUID();
					const bytes: QuestionAttachment[] = [];
					readingItems.push({ reading: data.reading, groupIndex: data.groupIndex });
					let unsupportedReason: AnswerErrorCode | undefined = data.unsupportedReason;
					if (data.missingPassage && !chapter && !unsupportedReason) unsupportedReason = 'QUESTION_CONTENT_UNAVAILABLE';
					if (data.listening && !audio) unsupportedReason = 'QUESTION_AUDIO_UNAVAILABLE';
					if (!unsupportedReason && data.images.length > 12) unsupportedReason = 'QUESTION_IMAGE_UNAVAILABLE';
					let questionBytes = 0;
					for (const image of unsupportedReason ? [] : data.images) {
						const attachment = await captureImage(capture, root, image, data.captureAncestorDepth);
						if (!attachment || pageBytes + questionBytes + attachment.sizeBytes > maxPageImageBytes) {
							unsupportedReason = 'QUESTION_IMAGE_UNAVAILABLE';
							break;
						}
						questionBytes += attachment.sizeBytes;
						bytes.push(attachment);
					}
					if (data.signature !== (await root.evaluate(inspectQuestion, undefined)).signature)
						throw new AnswerWorkerError('PAGE_STALE');
					const refs = unsupportedReason ? [] : bytes.map(({ data, ...ref }) => ref);
					const snapshot: QuestionSnapshot = {
						questionId,
						kind: data.kind,
						stem: data.stem,
						passage: data.passage,
						listening: data.listening ? { audioId: audio && hash(audio.url) } : undefined,
						options: data.values,
						matchItems: data.matchItems,
						blanks: data.blanks,
						attachments: refs,
						fingerprint: hash(JSON.stringify([frames.indexOf(frame), index, data.signature, refs, audio?.url])),
						existingAnswer: data.existingAnswer,
						existingAnswerComplete: data.completeAnswer,
						unsupportedReason
					};
					page.questions.push(snapshot);
					if (!unsupportedReason) {
						pageBytes += questionBytes;
						this.questions.set(questionId, { root, frame, index, signature: data.signature, snapshot, audio });
						attachments[questionId] = bytes;
						retained = true;
					}
				} finally {
					if (!retained) await root.dispose();
				}
			}
			// 关联只补充题面，不合并测验、表单、回执或提交身份。
			const questions = page.questions.slice(-count);
			const candidates = questions.some((q) => !q.passage && !q.listening && !q.unsupportedReason)
				? await this.readingSources(frame, frames, course)
				: [];
			for (const [index, snapshot] of questions.entries()) {
				const captured = this.questions.get(snapshot.questionId);
				const local = candidates[index];
				const share =
					!!local && sharesReading(snapshot, local) && !/(?:详见|参见|reading skill\s*[- ]\s*\d+)/i.test(snapshot.stem);
				const { reading, groupIndex } = readingItems[index];
				const groupKey = groupIndex >= 0 ? JSON.stringify([frames.indexOf(frame), groupIndex]) : undefined;
				const match =
					chapter && readingCard && withinFrame(frame, readingCard)
						? await chapter.match(snapshot, reading, share, groupKey)
						: undefined;
				if (!captured) continue;
				const passage = share ? local : match?.passage;
				const binding = share ? local : match?.link;
				if (!passage || !binding) {
					if (
						match === null ||
						(reading && !snapshot.passage && !snapshot.attachments.some((a) => a.scope === 'passage')) ||
						(!chapter && reading && /详见\s*Reading Skill\s*[- ]\s*\d+/i.test(snapshot.passage ?? ''))
					) {
						snapshot.unsupportedReason = 'QUESTION_CONTENT_UNAVAILABLE';
						this.questions.delete(snapshot.questionId);
						await captured.root.dispose();
					}
					continue;
				}
				snapshot.passage = passage;
				captured.sharedPassage = binding;
				snapshot.fingerprint = hash(JSON.stringify([snapshot.fingerprint, binding]));
				sharedPassages.set(index, binding);
			}
			assessmentKeys.push(assessmentFrameKey(assessment, signatures));
		}
		if (epoch !== this.epoch) throw new AnswerWorkerError('PAGE_STALE');
		page.taskId = hash(JSON.stringify([scope, assessmentKeys.sort()]));
		page.hasQuestions = page.questions.length > 0;
		page.multiplePendingAssessments = await this.multiplePendingAssessments(frames);
		if (
			sequence &&
			(pendingReceipts.length !== 1 ||
				assessmentKeys.length !== sequence.length ||
				pendingReceipts[0].frame !== sequence[0].frame ||
				!page.multiplePendingAssessments)
		)
			throw new AnswerWorkerError('PAGE_STALE');
		if ((!page.multiplePendingAssessments || sequence) && pendingReceipts.length === 1) {
			const pending = pendingReceipts[0];
			const { frame } = pending;
			const marker = await frame.locator(testStatus).first().elementHandle({ timeout: 1000 });
			if (marker && epoch === this.epoch) {
				const card = course && (await this.courseFrame(frames, course));
				const work = card && (await this.cardInventory(card))?.work;
				const { assessment, signatures } = pending;
				const frameUrl = new URL(frame.url());
				const topUrl = new URL(this.page.url());
				const stableScope = course
					? scope
					: [
							topUrl.origin,
							topUrl.pathname,
							...['courseid', 'clazzid', 'classid'].map(
								(name) => topUrl.searchParams.get(name) ?? frameUrl.searchParams.get(name)
							)
					  ];
				const stableSignatures = signatures.map((signature) => {
					const question = JSON.parse(signature);
					delete question.location;
					return question;
				});
				const attemptKey = hash(
					JSON.stringify([
						'submission-v2',
						stableScope,
						frameUrl.origin,
						assessment.identity || [frameUrl.pathname, stableSignatures]
					])
				);
				// 旧版记录缺少表单目标，只能作为需要重新核验的证据。
				const legacyScope = course ? scope : assessmentAddress(this.page.url(), true).key;
				const legacyFrame = assessmentAddress(frame.url(), true).key;
				const strongFormIds = assessment.formIds
					? (JSON.parse(assessment.formIds) as [string, string][]).filter(([name]) =>
							assessmentIdentityIds.includes(name)
					  )
					: [];
				const legacyAttemptKeys = [
					...new Set([assessment.formIds, strongFormIds.length ? JSON.stringify(strongFormIds) : '', ''])
				].map((fields) => hash(JSON.stringify([legacyScope, legacyFrame, fields])));
				page.receiptToken = randomUUID();
				page.assessmentKey = attemptKey;
				page.previousSubmission = await this.submissionHistory.status(attemptKey);
				if (page.previousSubmission === 'confirmed' && !assessment.identity) page.previousSubmission = 'pending';
				if (
					!page.previousSubmission &&
					(await Promise.all(legacyAttemptKeys.map((key) => this.submissionHistory.status(key)))).some(Boolean)
				) {
					page.previousSubmission = 'pending';
				}
				this.receipt = {
					...pending,
					separateAssessments,
					sequence,
					attemptKey,
					legacyAttemptKeys,
					confirmed: page.previousSubmission === 'confirmed',
					confirmedFromHistoryOrResponse: page.previousSubmission === 'confirmed',
					token: page.receiptToken,
					epoch,
					pageUrl: this.page.url(),
					frameUrl: frame.url(),
					marker,
					scope,
					jobId: card && work?.size ? await this.assessmentJobId(frame, card, work) : undefined
				};
			} else {
				// 页面在提取期间变化时回执不会建立，及时释放 marker，避免反复识别累积句柄。
				await marker?.dispose().catch(() => {});
			}
		}
		this.course = course;
		this.emptyPage = !page.hasQuestions && (await this.canAdvanceWithoutQuestions(frames, course));
		if (!page.hasQuestions && !this.emptyPage) page.blockedReason = 'PAGE_NOT_READY';
		const verifiedCourse = await this.coursePosition();
		if (
			assessmentScope(this.page.url(), verifiedCourse) !== scope ||
			epoch !== this.epoch ||
			JSON.stringify(course?.reading) !== JSON.stringify(verifiedCourse?.reading)
		)
			throw new AnswerWorkerError('PAGE_STALE');
		chapter?.commit();
		this.pageRevision = page.pageRevision;
		this.capturedEpoch = epoch;
		return { page, attachments };
	}

	private sameReceiptDocument(receipt: SubmissionReceipt) {
		return (
			receipt.epoch === this.epoch &&
			!receipt.frame.isDetached() &&
			receipt.pageUrl === this.page.url() &&
			receipt.frameUrl === receipt.frame.url()
		);
	}

	private async refreshReceipt(receipt: SubmissionReceipt, frames: Frame[], completedCard?: Frame) {
		const epoch = this.epoch;
		const course = await this.coursePosition();
		if (assessmentScope(this.page.url(), course) !== receipt.scope) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		const matches: { frame: Frame; assessment: FrameAssessment }[] = [];
		const jobIds = completedCard && receipt.jobId ? new Set([receipt.jobId]) : undefined;
		const originalAddress = assessmentAddress(receipt.frameUrl);
		for (const frame of frames) {
			if (new URL(frame.url()).origin !== new URL(receipt.frameUrl).origin) continue;
			if ((await frame.locator(testStatus).count()) !== 1) continue;
			if (completedCard && (!withinFrame(frame, completedCard) || !(await isCompletedTest(frame)))) continue;
			const assessment = await frameAssessment(frame);
			if (
				assessment.identity === null ||
				(assessment.identity && receipt.assessment.identity && assessment.identity !== receipt.assessment.identity)
			)
				continue;
			const sameAssessment = !!assessment.identity && assessment.identity === receipt.assessment.identity;
			if (jobIds && (assessment.jobId === null || (assessment.jobId && !jobIds.has(assessment.jobId)))) continue;
			const sameJob =
				!!jobIds &&
				!!completedCard &&
				!!(await this.assessmentJobId(
					frame,
					completedCard,
					jobIds,
					receipt.confirmed && sameAssessment ? receipt.jobId : undefined
				));
			if (jobIds && !sameJob) continue;
			// 卡片刷新参数可变，只有测验自身的稳定地址或卡片清单中的任务编号可以跨这层变化。
			const sameQuizAddress =
				!!completedCard && originalAddress.hasId && assessmentAddress(frame.url()).key === originalAddress.key;
			if (assessment.key !== receipt.assessment.key && !sameJob && !sameQuizAddress && !sameAssessment) continue;
			if (!sameJob && !sameQuizAddress && !sameAssessment) {
				// 地址和表单缺少测验标识时，须能核对同一组题面。
				const roots = frame.locator(questionRoots);
				const count = await roots.count();
				if (!count || count !== receipt.signatures.length) continue;
				const signatures = await questionSignatures(roots, count);
				if (signatures.some((signature, index) => signature !== receipt.signatures[index])) continue;
			}
			matches.push({ frame, assessment });
		}
		if (matches.length !== 1 || epoch !== this.epoch) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		const [{ frame, assessment }] = matches;
		const marker = await frame.locator(testStatus).first().elementHandle({ timeout: 1000 });
		const currentScope = assessmentScope(this.page.url(), await this.coursePosition());
		if (!marker || frame.isDetached() || currentScope !== receipt.scope || epoch !== this.epoch) {
			await marker?.dispose().catch(() => {});
			throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		}
		const oldMarker = receipt.marker;
		Object.assign(receipt, { frame, marker, epoch, assessment, pageUrl: this.page.url(), frameUrl: frame.url() });
		this.course = course;
		await oldMarker.dispose().catch(() => {});
	}

	// 提交后答题框可能跳转到评分页，或在原文档替换状态节点。原始提交前始终禁止重绑。
	async verifySubmission(token: string, allowRefresh = true, signal?: AbortSignal) {
		if (signal?.aborted) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		const receipt = this.receipt;
		if (!receipt || receipt.token !== token) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		const frames = await this.answerFrames();
		if (signal?.aborted) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		const blocked = await this.getBlockedReason(frames);
		if (blocked) throw new AnswerWorkerError(blocked);
		const replaced =
			allowRefresh &&
			(receipt.jobId || receipt.assessment.identity) &&
			!(await receipt.marker.evaluate((marker) => marker.isConnected).catch(() => false));
		if (!this.sameReceiptDocument(receipt) || replaced) {
			if (!allowRefresh) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
			if (signal?.aborted) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
			const course = await this.coursePosition();
			const card = course && (await this.courseFrame(frames, course));
			if (this.course && !card) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
			await this.refreshReceipt(receipt, frames, card);
			if (signal?.aborted) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		}
		if (!frames.includes(receipt.frame) || (await receipt.frame.locator(testStatus).count()) !== 1)
			throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		const assessment = await frameAssessment(receipt.frame);
		if (signal?.aborted) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		if (
			assessment.key !== receipt.assessment.key ||
			assessment.identity === null ||
			(assessment.identity && assessment.identity !== receipt.assessment.identity) ||
			(assessment.formAction && assessment.formAction !== receipt.assessment.formAction)
		) {
			throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		}
		if (receipt.confirmedFromHistoryOrResponse) return 'confirmed' as const;
		const { count, completed } = await receipt.marker.evaluate(readTestStatus, submitControl);
		if (
			count !== 1 ||
			assessmentScope(this.page.url(), await this.coursePosition()) !== receipt.scope ||
			!this.sameReceiptDocument(receipt)
		) {
			throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		}
		receipt.confirmed = completed;
		if (completed) await this.submissionHistory.confirm(receipt.attemptKey);
		return completed ? ('confirmed' as const) : ('pending' as const);
	}

	private async hasPendingTest(frames: Frame[]) {
		for (const frame of frames) {
			if (await isCompletedTest(frame)) continue;
			if (await frame.locator(`${testStatus}, ${submitButton}, ${questionRoots}`).count()) return true;
		}
		return false;
	}

	private async multiplePendingAssessments(frames: Frame[]) {
		const states = await Promise.all(frames.map(testState));
		return states.reduce((total, state) => total + (state.completed ? 0 : state.count), 0) > 1;
	}

	private async loadingAssessment(frames: Frame[], counts: number[]) {
		const loading = await Promise.all(
			frames.map(async (frame, index) => {
				const state = await testState(frame);
				return !state.completed && !!state.count && (!state.pending || !counts[index]);
			})
		);
		return loading.some(Boolean);
	}

	// 同一卡片上的多份作业各有独立的 iframe。按页面顺序处理，不能假设附件清单和加载顺序相同。
	private async assessmentSequence(frames: Frame[], course: CoursePosition): Promise<PendingAssessment[] | undefined> {
		const card = await this.courseFrame(frames, course);
		if (!card) return;
		const work = (await this.cardInventory(card))?.work;
		const sequence: PendingAssessment[] = [];
		for (const frame of frames) {
			const { completed, pending, count } = await testState(frame);
			if (completed) continue;
			const roots = await frame.locator(questionRoots).count();
			const buttons = await frame.locator(submitButton).count();
			if (!count && !roots && !buttons) continue;
			if (frame === card || !withinFrame(frame, card) || pending !== 1 || !roots || buttons !== 1 || count !== 1)
				return;
			const assessment = await frameAssessment(frame);
			if (!assessment.identity || !assessment.formAction || !submissionTarget(frame, assessment.formAction)) return;
			const jobId = work?.size ? await this.assessmentJobId(frame, card, work) : undefined;
			if (work?.size && !jobId) return;
			// 提交地址、测验地址和隐藏表单字段中的任务编号必须一致，并与卡片的任务框对应。
			if (assessment.jobId === null || (jobId && assessment.jobId && assessment.jobId !== jobId)) return;
			if (
				sequence.some(
					(entry) =>
						entry.assessment.identity === assessment.identity ||
						(jobId && entry.jobId === jobId) ||
						withinFrame(frame, entry.frame) ||
						withinFrame(entry.frame, frame)
				)
			)
				return;
			const order: number[] = [];
			for (let current: Frame | null = frame; current && current !== card; current = current.parentFrame()) {
				const element = await current.frameElement();
				const index = await element
					.evaluate((el: Element) => Array.from(el.ownerDocument.querySelectorAll('iframe, frame')).indexOf(el))
					.finally(() => element.dispose().catch(() => {}));
				if (index < 0) return;
				order.unshift(index);
			}
			sequence.push({ frame, assessment, jobId, order });
		}
		if (sequence.length < 2) return;
		return sequence.sort((left, right) => {
			for (let index = 0; index < Math.min(left.order.length, right.order.length); index++) {
				if (left.order[index] !== right.order[index]) return left.order[index] - right.order[index];
			}
			return left.order.length - right.order.length;
		});
	}

	private async cardInventory(card: Frame) {
		// 章节卡片的附件清单先于部分任务 iframe 出现。字段来自 OCS 脚本的 searchJob。
		const attachments = await card
			.evaluate(() => {
				if (document.readyState !== 'complete') return;
				type Attachment = { jobid?: unknown; property?: { _jobid?: unknown; jobid?: unknown; module?: unknown } };
				const view = window as Window & { attachments?: Attachment[]; mArg?: { attachments?: Attachment[] } };
				// 站点可能在重建预览时暂时清空一份清单。两份内容不同时也不能遗漏待挂载的测验。
				const original = view.mArg?.attachments;
				const current = view.attachments;
				const attachments =
					Array.isArray(current) && Array.isArray(original) && current !== original
						? current.concat(original)
						: current ?? original;
				if (!Array.isArray(attachments)) return;
				return Array.from(attachments, (entry) => {
					const id = entry?.jobid || entry?.property?._jobid || entry?.property?.jobid;
					const module = entry?.property?.module;
					return {
						id: typeof id === 'string' || typeof id === 'number' ? String(id).trim() : '',
						module: typeof module === 'string' ? module : ''
					};
				});
			})
			.catch(() => undefined);
		if (!attachments) return;
		const work = new Set<string>();
		const materials = new Set<string>();
		const images = new Set<string>();
		const discussions = new Set<string>();
		for (const { id, module } of attachments) {
			if (module === 'work' && id) work.add(id);
			else if (module === 'insertbbs' && id) discussions.add(id);
			// 图文卡把正文图片也列为附件。图片不承载 iframe，不能用它的编号放行其他模块。
			else if (module === 'insertimage' && id) images.add(id);
			else if (!nonAssessmentModules.has(module)) return;
			else if (id) materials.add(id);
		}
		return { work, materials, images, discussions };
	}

	private async assessmentJobId(frame: Frame, card: Frame, work: Set<string>, confirmedJob?: string) {
		if (!withinFrame(frame, card)) return;
		for (let current: Frame | null = frame; current; current = current.parentFrame()) {
			const element = await current.frameElement().catch(() => undefined);
			try {
				// 评分页重建任务框时可能只保留 jobid。两个来源不一致时不能用其中一个抵销清单。
				const ids = await element?.evaluate((el: Element) => {
					const data = el.getAttribute('data');
					const value = data ? JSON.parse(data) : null;
					return [el.getAttribute('jobid'), value?.jobid, value?._jobid]
						.map((id) => String(id ?? '').trim())
						.filter(Boolean);
				});
				if (ids?.length) return new Set(ids).size === 1 && work.has(ids[0]) ? ids[0] : undefined;
			} catch {
				// 中间包装框可能没有可识别的任务数据，继续核对外层任务框。
			} finally {
				await element?.dispose().catch(() => {});
			}
			if (current === card) break;
		}
		// 只读结果页有时连任务框属性也被移除。仅允许同卡、同来源、同测验的已确认回执补足编号。
		if (confirmedJob && work.has(confirmedJob)) return confirmedJob;
	}

	private async courseFrame(frames: Frame[], course: CoursePosition) {
		const element = await this.page
			.locator(courseCard)
			.elementHandle({ timeout: 1000 })
			.catch(() => undefined);
		if (!element) return;
		const card = await element.contentFrame().catch(() => null);
		await element.dispose().catch(() => {});
		if (card?.url() === course.cardUrl && frames.includes(card)) return card;
	}

	private async readingSources(frame: Frame, frames: Frame[], course?: CoursePosition) {
		const card = course && (await this.courseFrame(frames, course));
		return readingCandidates(frame, card, frames, questionRoots, testStatus);
	}

	private async courseReady(frames: Frame[], course?: CoursePosition) {
		// 标签先变色、iframe 后导航期间，不能把旧文档作为新的独立测验。
		if (course) return !!(await this.courseFrame(frames, course));
		return (
			!/\/mycourse\/studentstudy\/?$/i.test(new URL(this.page.url()).pathname) ||
			!(await this.page.locator(courseCard).count())
		);
	}

	private async canAdvanceWithoutQuestions(frames: Frame[], course?: CoursePosition) {
		if (await this.hasPendingTest(frames)) return false;
		if (!course) return (await Promise.all(frames.map(isCompletedTest))).some(Boolean);
		const card = await this.courseFrame(frames, course);
		if (!card) return false;
		const inventory = await this.cardInventory(card);
		if (!inventory) return false;
		const { work } = inventory;
		// 章节资料页常同时挂载文档预览、播放器和它们自己的子框架。
		// 先核对清单和可见待答标记，再按卡片声明的模块识别这些子树。
		const materials: Frame[] = [];
		const discussions = new Set<Frame>();
		for (const child of card.childFrames()) {
			const element = await child.frameElement().catch(() => undefined);
			if (!element) return false;
			try {
				// uParse 会把带 module 的占位框替换为只有 jobid 和播放器地址的 iframe。
				// 必须同时匹配资料清单和模块地址，不能仅凭“任务点已完成”或播放器样式跳过。
				const { module, jobId, src } = await element.evaluate((el: HTMLIFrameElement) => ({
					module: el.getAttribute('module'),
					jobId: el.getAttribute('jobid')?.trim(),
					src: el.src
				}));
				const sourcePath = src && isChaoxingPage(src) ? new URL(src).pathname : '';
				// 章节讨论与测验均有 frame_content，不能凭框架名区分。核对清单、模块地址及任务编号。
				if (module === 'insertbbs' || discussionModulePath.test(sourcePath)) {
					if ((module && module !== 'insertbbs') || !discussionModulePath.test(sourcePath)) return false;
					const id = await this.assessmentJobId(child, card, inventory.discussions);
					if (!id || work.has(id)) return false;
					discussions.add(child);
					continue;
				}
				if (
					!work.size &&
					(module === 'work' || workModulePath.test(sourcePath) || chaoxingExercisePath.test(sourcePath))
				)
					return false;
				if (
					module
						? nonAssessmentModules.has(module)
						: jobId && inventory.materials.has(jobId) && !work.has(jobId) && materialModulePath.test(sourcePath)
				)
					materials.push(child);
			} finally {
				await element.dispose().catch(() => {});
			}
		}
		const contentFrames = [card];
		for (const frame of contentFrames) contentFrames.push(...frame.childFrames());
		const visible = await this.visibleFrames(contentFrames);
		const containers = new Set(visible.map((frame) => frame.parentFrame()));
		const completedTests = new Set<Frame>();
		for (const frame of visible) {
			// 只放行已识别的讨论外框和直接嵌入的章节讨论页，其他子框架仍需逐一检查。
			const parent = frame.parentFrame();
			if (discussions.has(frame) || (parent && discussions.has(parent))) {
				const expected = discussions.has(frame) ? discussionModulePath : chapterDiscussionPath;
				if (!frames.includes(frame) || !expected.test(new URL(frame.url()).pathname)) return false;
				continue;
			}
			if (materials.some((parent) => withinFrame(frame, parent))) {
				const path = new URL(frame.url()).pathname;
				if (chaoxingExercisePath.test(path) || workModulePath.test(path)) return false;
				continue;
			}
			if (!frames.includes(frame)) return false;
			if (await isCompletedTest(frame)) {
				let confirmedJob: string | undefined;
				if (work.size && this.completedScope === assessmentScope(this.page.url(), course)) {
					const assessment = await frameAssessment(frame);
					if (assessment.identity) {
						confirmedJob = this.completedJobs.get(JSON.stringify([new URL(frame.url()).origin, assessment.identity]));
						if (assessment.jobId === null || (confirmedJob && assessment.jobId && confirmedJob !== assessment.jobId))
							return false;
					}
				}
				const id = work.size ? await this.assessmentJobId(frame, card, work, confirmedJob) : undefined;
				if (confirmedJob && id !== confirmedJob) return false;
				if (id) work.delete(id);
				completedTests.add(frame);
				continue;
			}
			const path = new URL(frame.url()).pathname;
			if (chaoxingExercisePath.test(path)) return false;
			if (!containers.has(frame) && !(await frame.locator(nonAssessmentContent).count())) {
				// 已批阅听力题仍嵌有回放框，播放器生成的 audio 没有 id。仅识别已完成测验
				// 的直接子框，不抵扣任务清单，也不跳过其他框架的检查。
				if (
					parent &&
					completedTests.has(parent) &&
					questionAudioPath.test(path) &&
					(await frame.locator('audio').count())
				)
					continue;
				// 图文卡可能只有一张图片。无文字时须核对已加载的正文图片与清单，不能放行空壳。
				if (
					frame !== card ||
					!(await card.locator('#pageDiv.ans-cc:visible').evaluateAll(
						(nodes, images) => {
							if (
								nodes.length !== 1 ||
								document.querySelector('iframe[module="work"], .ans-work-module, [aria-busy="true"]')
							)
								return false;
							const content = nodes[0] as HTMLElement;
							const text = content.innerText.trim();
							if (text) return !/^(?:正在)?加载|^loading\b/i.test(text);
							return Array.from(content.querySelectorAll<HTMLImageElement>('img[_jobid]')).some(
								(img) =>
									images.includes(img.getAttribute('_jobid') ?? '') &&
									img.complete &&
									img.naturalWidth > 0 &&
									img.getClientRects().length > 0 &&
									getComputedStyle(img).visibility === 'visible'
							);
						},
						[...inventory.images]
					))
				)
					return false;
			}
		}
		return visible.includes(card) && work.size === 0;
	}

	private async coursePosition(): Promise<CoursePosition | undefined> {
		if (!isChaoxingPage(this.page.url()) || !/\/mycourse\/studentstudy\/?$/i.test(new URL(this.page.url()).pathname))
			return;
		const course = await this.page.evaluate((cardSelector) => {
			const value = (id: string) => document.querySelector<HTMLInputElement>(id)?.value;
			const iframe = document.querySelector<HTMLIFrameElement>(cardSelector);
			const course = value('#curCourseId');
			const group = value('#curClazzId');
			const chapter = value('#mainid #chapterIdid') || value('#curChapterId');
			const tabs = Array.from(document.querySelectorAll('#prev_tab .prev_ul li'));
			const active = tabs.filter((el) => el.classList.contains('active'));
			const task = active[0]?.getAttribute('cardid');
			const count = Number(value('#cardcount'));
			if (count > 1 && count !== tabs.length) return;
			if (
				tabs.length > 1 &&
				(active.length !== 1 ||
					!task ||
					tabs.some((tab) => !tab.getAttribute('cardid')) ||
					new Set(tabs.map((tab) => tab.getAttribute('cardid'))).size !== tabs.length)
			)
				return;
			if (!course || !group || !chapter || !iframe?.getAttribute('src')) return;
			const index = tabs.indexOf(active[0]);
			const address = new URL(iframe.src);
			if (/\/knowledge\/cards\/?$/i.test(address.pathname)) {
				const number = address.searchParams.get('num');
				const knowledge = address.searchParams.get('knowledgeid');
				if ((number !== null && index >= 0 && Number(number) !== index) || (knowledge && knowledge !== chapter)) return;
			}
			// 目录高亮可能晚于章节切换，优先取与当前章节编号相符的节点。
			const activeChapter = document.querySelector('.posCatalog_active');
			const item = document.getElementById('cur' + chapter) || (!activeChapter?.id ? activeChapter : null);
			const name = item?.querySelector('.posCatalog_name, [onclick^="getTeacherAjax"]') ?? item;
			const clean = (text?: string | null) => text?.replace(/\s+/g, ' ').trim().slice(0, 160);
			const directory = clean(name?.getAttribute('title')) || clean(name?.textContent) || '章节 ' + chapter;
			const number = address.searchParams.get('num');
			const pageNumber = index >= 0 ? index + 1 : number && /^\d{1,5}$/.test(number) ? Number(number) + 1 : 1;
			const tabTitle = clean(active[0]?.getAttribute('title')) || clean(active[0]?.textContent);
			return {
				id: JSON.stringify([location.origin, course, group]),
				reading:
					tabs.length > 1 &&
					/\/knowledge\/cards\/?$/i.test(address.pathname) &&
					address.searchParams.get('knowledgeid') === chapter &&
					number === String(index)
						? {
								scope: [location.origin, value('#curUserId') || '', course, group, chapter],
								cards: tabs.map((el) => el.getAttribute('cardid')!),
								index,
								labels: tabs.map((el) => clean(el.getAttribute('title')) || clean(el.textContent) || '')
						  }
						: undefined,
				location: { directory, page: '第 ' + pageNumber + ' 页' + (tabTitle ? ' · ' + tabTitle : '') },
				chapter,
				task,
				nextTab: index >= 0 ? tabs[index + 1]?.getAttribute('cardid') : undefined,
				cardUrl: iframe.src
			};
		}, courseCard);
		if (!course) return;
		return {
			id: course.id,
			reading: course.reading && {
				...course.reading,
				scope: course.reading.scope.map((v, i) => (i === 1 ? JSON.stringify([this.pageId, v]) : v))
			},
			location: course.location,
			chapter: course.chapter,
			nextTab: course.nextTab || undefined,
			position: JSON.stringify([course.chapter, course.task ?? assessmentAddress(course.cardUrl).key]),
			cardUrl: course.cardUrl
		};
	}

	private async validateSubmission(receipt: SubmissionReceipt, frames: Frame[], phase: 'prepare' | 'confirm') {
		const { frame } = receipt;
		const blocked = await this.getBlockedReason(frames);
		if (blocked) throw new AnswerWorkerError(blocked);
		if (!frames.includes(frame) || !this.sameReceiptDocument(receipt)) throw new AnswerWorkerError('PAGE_STALE');
		if ((await testState(frame)).pending !== 1) throw new AnswerWorkerError('SUBMIT_NOT_READY');
		const roots = frame.locator(questionRoots);
		const count = await roots.count();
		if (count !== receipt.signatures.length) throw new AnswerWorkerError('PAGE_STALE');
		if (receipt.sequence || (await this.multiplePendingAssessments(frames))) {
			const course = await this.coursePosition();
			const current = receipt.separateAssessments && course ? await this.assessmentSequence(frames, course) : undefined;
			if (!current) throw new AnswerWorkerError('SUBMIT_MULTIPLE_ASSESSMENTS');
			const selected = current[0];
			if (
				selected.frame !== frame ||
				selected.assessment.identity !== receipt.assessment.identity ||
				selected.jobId !== receipt.jobId ||
				selected.assessment.formIds !== receipt.assessment.formIds
			)
				throw new AnswerWorkerError('PAGE_STALE');
			// 作答期间可能继续加载同卡的独立测验。已有表单不能被替换或重排，打开弹窗后也不能新增。
			const previous = receipt.sequence;
			if (!previous && phase === 'confirm') throw new AnswerWorkerError('PAGE_STALE');
			const known =
				previous && phase === 'prepare' && current.length > previous.length
					? current.filter((entry) => previous.some((item) => item.frame === entry.frame))
					: current;
			if (
				previous &&
				(previous.length !== known.length ||
					previous.some(
						(item, index) =>
							item.frame !== known[index].frame ||
							item.jobId !== known[index].jobId ||
							item.assessment.identity !== known[index].assessment.identity ||
							item.assessment.formIds !== known[index].assessment.formIds ||
							item.assessment.formAction !== known[index].assessment.formAction
					))
			)
				throw new AnswerWorkerError('PAGE_STALE');
			receipt.sequence = current;
		} else if (await this.hasPendingTest(frames.filter((item) => item !== frame))) {
			throw new AnswerWorkerError('SUBMIT_NOT_READY');
		}
		if (receipt.sharedPassages?.size) {
			const current = await this.readingSources(frame, frames, this.course);
			const position = (await this.coursePosition())?.reading;
			for (const [index, passage] of receipt.sharedPassages)
				if (typeof passage === 'string' ? current[index] !== passage : !this.chapterReading.valid(position, passage))
					throw new AnswerWorkerError('PAGE_STALE');
		}
		for (let index = 0; index < count; index++) {
			const question = await roots.nth(index).evaluate(inspectQuestion, undefined);
			if (question.signature !== receipt.signatures[index]) throw new AnswerWorkerError('PAGE_STALE');
			if (question.answerState === undefined) throw new AnswerWorkerError('SUBMIT_INCOMPLETE');
			if (question.answerState !== receipt.answerStates[index]) {
				throw new AnswerWorkerError('SUBMIT_ANSWER_CHANGED');
			}
		}
		const action = await frame
			.locator('form#form1[method="post" i]')
			.evaluate((el) => (el as HTMLFormElement).action, undefined, { timeout: 1000 });
		const target = submissionTarget(frame, action);
		if (receipt.assessment.identity === null || action !== receipt.assessment.formAction)
			throw new AnswerWorkerError('SUBMIT_NOT_READY');
		if (
			assessmentScope(this.page.url(), await this.coursePosition()) !== receipt.scope ||
			!this.sameReceiptDocument(receipt)
		)
			throw new AnswerWorkerError('PAGE_STALE');
		if (!target) throw new AnswerWorkerError('SUBMIT_NOT_READY');
		return target;
	}

	private async prepareSubmission(receipt: SubmissionReceipt, cancelled: () => boolean, deadline: number) {
		const { frame } = receipt;
		const button = frame.locator(submitButton);
		let awaitingControl = false;
		while (Date.now() < deadline && !cancelled()) {
			if (!this.sameReceiptDocument(receipt)) throw new AnswerWorkerError('PAGE_STALE');
			const trigger = await readyControl(button, deadline, 'submission');
			awaitingControl = !trigger;
			if (trigger) {
				try {
					const frames = await this.answerFrames();
					for (const item of frames) {
						if (await item.locator(workPopup).count()) throw new AnswerWorkerError('SUBMIT_CONFIRM_NOT_READY');
					}
					if (
						receipt.separateAssessments &&
						(await this.loadingAssessment(frames, await this.questionCounts(frames)))
					) {
						await trigger.dispose().catch(() => {});
						await new Promise((resolve) => setTimeout(resolve, 100));
						continue;
					}
					const target = await this.validateSubmission(receipt, frames, 'prepare');
					return { frame, frames, trigger, target };
				} catch (error) {
					await trigger.dispose().catch(() => {});
					throw error;
				}
			}
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		if (!cancelled()) {
			if (awaitingControl && (await button.count()) === 1) throw new AnswerWorkerError('SUBMIT_CONTROL_BLOCKED');
			throw new AnswerWorkerError('SUBMIT_NOT_READY');
		}
	}

	private async commitSubmission(
		receipt: SubmissionReceipt,
		button: ElementHandle<Element>,
		target: URL,
		cancelled: () => boolean,
		expiresAt: number,
		beforeDispatch: () => void
	) {
		const popupPath: number[] = [];
		let popupFrame = await button.ownerFrame();
		if (!popupFrame) throw new AnswerWorkerError('SUBMIT_NOT_READY');
		for (let parent = popupFrame.parentFrame(); parent; parent = popupFrame.parentFrame()) {
			// 用浏览器自己的 frame 顺序定位弹窗，避免依赖 Playwright 的挂载顺序。
			const iframe = await popupFrame.frameElement();
			const index = await iframe
				.evaluate((element: HTMLIFrameElement) =>
					Array.from(element.ownerDocument.defaultView!.frames).indexOf(element.contentWindow!)
				)
				.finally(() => iframe.dispose().catch(() => {}));
			if (index < 0) throw new AnswerWorkerError('SUBMIT_NOT_READY');
			popupPath.unshift(index);
			popupFrame = parent;
		}
		const marker = randomUUID();
		await button.evaluate((element, id) => element.setAttribute('data-ocs-confirm', id), marker);
		try {
			// 在同一段同步脚本内读取答题文档并点击已核验的弹窗按钮。
			// 只序列化本模块的固定函数，题面和答案经 Playwright 参数传递。
			const checks = await receipt.frame.evaluateHandle<
				[typeof inspectQuestion, typeof submissionConfirmation, typeof readAssessmentFields, typeof readTestStatus]
			>(
				`[(${inspectQuestion.toString()}),(${submissionConfirmation.toString()}),` +
					`(${readAssessmentFields.toString()}),(${readTestStatus.toString()})]`
			);
			try {
				if (cancelled()) return 'cancelled' as const;
				beforeDispatch();
				const result = await checks.evaluate(
					([inspect, isConfirmation, readIds, status], input): AnswerErrorCode | 'cancelled' | 'clicked' => {
						if (Date.now() >= input.expiresAt) return 'cancelled';
						if (location.href !== input.frameUrl) return 'PAGE_STALE';
						const ids = readIds(input.idNames);
						if ((ids.length ? JSON.stringify(ids) : '') !== input.formIds) return 'PAGE_STALE';
						let popup: Document;
						try {
							let popupWindow = window.top;
							for (const index of input.popupPath) popupWindow = popupWindow?.frames[index] ?? null;
							if (!popupWindow) return 'SUBMIT_NOT_READY';
							popup = popupWindow.document;
						} catch {
							return 'SUBMIT_CROSS_ORIGIN';
						}
						const control = popup.querySelector(`[data-ocs-confirm="${input.marker}"]`);
						const visible = (element: Element) => {
							const { width, height } = element.getBoundingClientRect();
							return width > 0 && height > 0 && getComputedStyle(element).visibility === 'visible';
						};
						const guard = '#captcha, .geetest_panel, .captcha-container, .yidun_popup, #verifyCodeWin';
						if (
							Array.from(document.querySelectorAll(guard)).some(visible) ||
							Array.from(popup.querySelectorAll(guard)).some(visible)
						)
							return 'PLATFORM_MANUAL_REQUIRED';
						const markers = Array.from(document.querySelectorAll(input.statusSelector)).filter(visible);
						if (status(markers, input.submitControl).pending !== 1) return 'SUBMIT_NOT_READY';
						const roots = Array.from(document.querySelectorAll(input.selector)).filter(visible);
						if (roots.length !== input.signatures.length) return 'PAGE_STALE';
						for (const [index, root] of roots.entries()) {
							const { signature, answerState } = inspect(root);
							if (signature !== input.signatures[index]) return 'PAGE_STALE';
							if (answerState === undefined) return 'SUBMIT_INCOMPLETE';
							if (answerState !== input.answerStates[index]) return 'SUBMIT_ANSWER_CHANGED';
						}
						const forms = document.querySelectorAll<HTMLFormElement>('form#form1[method="post" i]');
						if (
							forms.length !== 1 ||
							forms[0].action !== input.target ||
							!isConfirmation(control) ||
							!visible(control) ||
							control.matches(':disabled') ||
							control.closest('[disabled], [aria-disabled="true"], [inert], .disabled') ||
							getComputedStyle(control).pointerEvents === 'none'
						)
							return 'SUBMIT_NOT_READY';
						if (Date.now() >= input.expiresAt) return 'cancelled';
						control.click();
						return 'clicked';
					},
					{
						popupPath,
						marker,
						selector: leafQuestions,
						statusSelector,
						submitControl,
						frameUrl: receipt.frameUrl,
						idNames: assessmentIds,
						formIds: receipt.assessment.formIds,
						signatures: receipt.signatures,
						answerStates: receipt.answerStates,
						target: target.href,
						expiresAt
					}
				);
				return result;
			} finally {
				await checks.dispose().catch(() => {});
			}
		} finally {
			await button
				.evaluate((element, id) => {
					if (element.getAttribute('data-ocs-confirm') === id) element.removeAttribute('data-ocs-confirm');
				}, marker)
				.catch(() => {});
		}
	}

	async submit(
		token: string,
		signal?: AbortSignal,
		expiresAt = Infinity
	): Promise<'confirmed' | 'cancelled' | 'cancelled-before-click'> {
		const cancelled = () => signal?.aborted || Date.now() >= expiresAt;
		if (cancelled()) return 'cancelled-before-click';
		const receipt = this.receipt;
		if (!receipt || receipt.token !== token) throw new AnswerWorkerError('PAGE_STALE');
		const status = await this.verifySubmission(token, !!receipt.attempted, signal).catch((error) => {
			if (receipt.attempted) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
			if (error instanceof AnswerWorkerError && error.code !== 'SUBMIT_UNKNOWN') throw error;
			throw new AnswerWorkerError('PAGE_STALE');
		});
		if (status === 'confirmed') return 'confirmed';
		if (
			receipt.attempted ||
			(
				await Promise.all(
					[receipt.attemptKey, ...receipt.legacyAttemptKeys].map((key) => this.submissionHistory.status(key))
				)
			).some(Boolean)
		)
			throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		const prepared = await this.prepareSubmission(receipt, cancelled, Math.min(expiresAt, Date.now() + 5000)).catch(
			(error) => {
				if (error instanceof AnswerWorkerError) throw error;
				throw new AnswerWorkerError('SUBMIT_NOT_READY');
			}
		);
		if (!prepared) return 'cancelled-before-click';
		const { frame, frames, trigger, target } = prepared;
		const targetAddress = new URL(target);
		targetAddress.hash = '';
		const identity: [string, string] | undefined = receipt.assessment.identity
			? JSON.parse(receipt.assessment.identity)
			: undefined;
		const requests = new Map<Request, boolean>();
		let observedPost = false;
		const trackRequest = (request: Request) => {
			if (request.method() !== 'POST') return;
			const url = new URL(request.url());
			let fromAssessment = false;
			try {
				fromAssessment = !request.serviceWorker() && request.frame() === frame;
			} catch {
				// 导航刚开始时，请求可能尚未关联到 frame。仍按提交地址观察 POST。
			}
			if (fromAssessment || (url.origin === targetAddress.origin && url.pathname === targetAddress.pathname)) {
				observedPost = true;
			}
			if (!fromAssessment || !matchesSubmissionTarget(url, targetAddress)) return;
			let body: unknown;
			try {
				body = request.postDataJSON();
			} catch {
				// 无法读出请求体时，仍可使用地址标识或同一测验的完成标记。
			}
			const ids = [...url.searchParams.entries(), ...(isRecord(body) ? Object.entries(body) : [])];
			const values = identity
				? ids.filter(([name]) => name.toLowerCase() === identity[0]).map(([, value]) => String(value).trim())
				: [];
			requests.set(request, !!identity && values.length > 0 && values.every((value) => value === identity[1]));
		};

		// 评分页可能在响应体可读之前就销毁旧文档。并行观察匹配的响应和平台完成标记。
		let responseStatus: boolean | undefined;
		const trackResponse = (response: Response) => {
			if (!requests.has(response.request())) return;
			// POST 后可重定向到评分页。重定向本身不代表成功或失败，继续核对完成标记。
			if (response.status() >= 300 && response.status() < 400) return;
			if (!response.ok()) {
				responseStatus = false;
				return;
			}
			if (!requests.get(response.request())) return;
			response
				.json()
				.then((body: unknown) => {
					if (isRecord(body) && typeof body.status === 'boolean') responseStatus = body.status;
				})
				.catch(() => {});
		};
		let confirm: ElementHandle<Element> | undefined;
		let claimed = false;
		let triggerMayHaveClicked = false;
		let finalClickMayHaveRun = false;
		let released = false;
		let crossOriginPrompt = false;
		// 未观测到确认弹窗、POST 和最终点击，且回执文档未变化时，说明最终提交按钮没有被点过，
		// 可以释放保留状态并允许重试；若文档已导航或已观测到 POST，则保留 pending 避免重复提交。
		const canRelease = () => {
			try {
				return (
					claimed &&
					!released &&
					!observedPost &&
					!finalClickMayHaveRun &&
					(!triggerMayHaveClicked || this.sameReceiptDocument(receipt))
				);
			} catch {
				return false;
			}
		};
		const releaseClaim = async () => {
			if (!canRelease()) return false;
			try {
				await this.submissionHistory.releaseUnclicked(receipt.attemptKey);
			} catch {
				return false;
			}
			released = true;
			receipt.attempted = false;
			return true;
		};
		this.page.on('request', trackRequest);
		try {
			if (cancelled()) return 'cancelled-before-click';
			// 首次点击可能直接提交，必须先独占保留状态并监听 POST。
			claimed = await this.submissionHistory.begin(receipt.attemptKey);
			if (!claimed) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
			if (cancelled()) return 'cancelled-before-click';
			receipt.attempted = true;
			triggerMayHaveClicked = true;
			const opened = await trigger.evaluate(
				(control, { deadline, action, selector }) => {
					const forms = document.querySelectorAll<HTMLFormElement>('form#form1[method="post" i]');
					const candidates = Array.from(document.querySelectorAll(selector)).filter(
						(el) => el.getClientRects().length && getComputedStyle(el).visibility === 'visible'
					);
					const handler = control.getAttribute('onclick');
					if (
						Date.now() >= deadline ||
						forms.length !== 1 ||
						forms[0].action !== action ||
						!(control instanceof HTMLElement) ||
						!control.isConnected ||
						!control.getClientRects().length ||
						candidates.length !== 1 ||
						candidates[0] !== control ||
						(handler
							? !/^\s*(?:return\s+)?btnBlueSubmit\s*\(/.test(handler)
							: !control.matches('.ZY_sub .btnSubmit:is(button[type="button"], [role="button"])')) ||
						!/^提交(?:答案)?$/.test(
							(control instanceof HTMLInputElement ? control.value : control.innerText).replace(/\s/g, '')
						) ||
						control.matches(':disabled') ||
						control.closest('[disabled], [aria-disabled="true"], [inert], .disabled') ||
						getComputedStyle(control).pointerEvents === 'none'
					)
						return false;
					control.click();
					return true;
				},
				{ deadline: expiresAt, action: target.href, selector: submitControl }
			);
			if (!opened) {
				triggerMayHaveClicked = false;
				if (cancelled()) return 'cancelled-before-click';
				throw new AnswerWorkerError('SUBMIT_NOT_READY');
			}

			const deadline = Math.min(expiresAt, Date.now() + 6000);
			while (Date.now() < deadline && !confirm) {
				if (cancelled()) return 'cancelled';
				const popupFrames = await this.answerFrames().catch(() => frames);
				const blocked = await this.getBlockedReason(popupFrames);
				if (blocked) throw new AnswerWorkerError(blocked);
				if (observedPost || receipt.epoch !== this.epoch) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
				// 确认弹窗可能出现在点击后新建的 iframe 中，每轮重新解析可见 frame。
				let popupFound = false;
				for (const item of popupFrames) {
					const popup = item.locator(workPopup);
					const count = await popup.count();
					if (!count) continue;
					if (receipt.sequence && !withinFrame(frame, item) && !withinFrame(item, frame))
						throw new AnswerWorkerError('SUBMIT_CONFIRM_NOT_READY');
					if (count !== 1 || popupFound) throw new AnswerWorkerError('SUBMIT_CONFIRM_NOT_READY');
					popupFound = true;
					const candidate = await readyControl(
						item.locator(confirmControl).filter({ visible: true }),
						deadline,
						'submission'
					);
					if (candidate && (await candidate.evaluate(submissionConfirmation).catch(() => false))) confirm = candidate;
					else await candidate?.dispose().catch(() => {});
				}
				if (!confirm) await new Promise((resolve) => setTimeout(resolve, 100));
			}
			if (cancelled()) return 'cancelled';
			if (receipt.epoch !== this.epoch) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
			if (!confirm) throw new AnswerWorkerError('SUBMIT_CONFIRM_NOT_READY');
			const currentTarget = await this.validateSubmission(receipt, await this.answerFrames(), 'confirm').catch(
				(error) => {
					if (error instanceof AnswerWorkerError) throw error;
					throw new AnswerWorkerError('SUBMIT_NOT_READY');
				}
			);
			if (target.href !== currentTarget.href) throw new AnswerWorkerError('SUBMIT_NOT_READY');
			if (cancelled()) return 'cancelled';
			this.page.on('response', trackResponse);
			const result = await this.commitSubmission(receipt, confirm, target, cancelled, expiresAt, () => {
				if (observedPost) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
				finalClickMayHaveRun = true;
			}).catch((error) => {
				// 确认点击触发同步导航时，evaluate 可能来不及返回。只查回执，不再点击。
				if (finalClickMayHaveRun && (observedPost || !this.sameReceiptDocument(receipt))) return 'clicked' as const;
				throw error;
			});
			if (result !== 'clicked') {
				finalClickMayHaveRun = false;
				if (result === 'cancelled') return 'cancelled';
				throw new AnswerWorkerError(result);
			}
			const verifyBy = Math.min(expiresAt, Date.now() + 8500);
			while (!cancelled() && Date.now() < verifyBy) {
				if (responseStatus === false || this.page.isClosed()) break;
				if (responseStatus === true) {
					await this.submissionHistory.confirm(receipt.attemptKey);
					receipt.confirmed = true;
					receipt.confirmedFromHistoryOrResponse = true;
					return 'confirmed';
				}
				if ((await this.verifySubmission(token, true, signal).catch(() => 'pending')) === 'confirmed')
					return 'confirmed';
				await new Promise((resolve) => setTimeout(resolve, 180));
			}
			throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		} catch (error) {
			if (error instanceof AnswerWorkerError && error.code === 'SUBMIT_CROSS_ORIGIN') crossOriginPrompt = true;
			if (claimed && (observedPost || finalClickMayHaveRun)) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
			if (await releaseClaim()) {
				// 已明确没有点击最终提交按钮：返回可重试错误，避免 controller 保留 pending 回执。
				// 跨域弹窗需要保留原错误码和弹窗，让用户手动确认。
				if (error instanceof AnswerWorkerError && error.code !== 'SUBMIT_UNKNOWN') throw error;
				throw new AnswerWorkerError('SUBMIT_NOT_READY');
			}
			throw error;
		} finally {
			try {
				// 失败在最终点击之前时，关闭本次打开的确认弹窗，避免下次提交被残留 #workpop 挡住。
				// 跨域弹窗需要用户手动点击，不能自动隐藏。
				if (confirm && !finalClickMayHaveRun && !observedPost && !crossOriginPrompt) {
					await confirm
						.evaluate((control) => {
							const popup = control.closest<HTMLElement>('#workpop, #confirmSubWin');
							if (!control.isConnected || !popup) return;
							// 平台用 jQuery.show() 重开弹窗，不能留下它不会移除的 hidden 属性。
							if (popup.style.display || popup.classList.contains('maskDiv')) popup.style.display = 'none';
							else popup.hidden = true;
						})
						.catch(() => {});
				}
				await trigger.dispose().catch(() => {});
				await confirm?.dispose().catch(() => {});
				await releaseClaim();
			} finally {
				this.page.off('request', trackRequest);
				this.page.off('response', trackResponse);
			}
		}
	}

	private async recheckCompletedReceipt(receipt: SubmissionReceipt, card: Frame, frames: Frame[]) {
		if (this.completedScope !== receipt.scope) {
			this.completedScope = receipt.scope;
			this.completedJobs.clear();
		}
		if (receipt.jobId && receipt.assessment.identity) {
			const key = JSON.stringify([new URL(receipt.frameUrl).origin, receipt.assessment.identity]);
			this.completedJobs.set(key, receipt.jobId);
		}
		if (frames.includes(receipt.frame) && this.sameReceiptDocument(receipt)) {
			const status = await receipt.marker.evaluate(readTestStatus, submitControl).catch(() => undefined);
			if (status?.completed && this.sameReceiptDocument(receipt) && (await isCompletedTest(receipt.frame))) return;
		}
		await this.refreshReceipt(receipt, frames, card).catch((error) => {
			if (error instanceof AnswerWorkerError && error.code === 'SUBMIT_UNKNOWN')
				throw new AnswerWorkerError('PAGE_NOT_READY');
			throw error;
		});
	}

	private async nextControl(course: CoursePosition) {
		// 章节内先切到相邻卡片。下一节按钮可能直接离开当前章节。
		if (course.nextTab) return this.page.locator('#prev_tab .prev_ul li.active + li[cardid]:visible');
		const primary = this.page.locator('#prevNextFocusNext:visible');
		if (await primary.count()) return primary;
		// 仅在课程分页区查找，避免误点题内翻页、目录或隐藏的跳转确认按钮。
		const pager = this.page.locator(`${coursePager}:visible`);
		const actions = pager.locator(`${pagerAction}:visible`);
		const named = actions
			.filter({ hasText: /^\s*下一(?:节|页|章)\s*[>›»]?\s*$/u })
			.or(pager.locator(':is([rel="next"], [aria-label="下一页"], [aria-label="下一节"]):visible'));
		if (await named.count()) return named;
		const active = pager.locator(':is([aria-current="page"], .active, .current):visible');
		if ((await active.count()) === 1) {
			const number = (await active.innerText({ timeout: 300 })).trim();
			if (/^\d{1,6}$/.test(number)) {
				const adjacent = actions.filter({ hasText: new RegExp(`^\\s*${Number(number) + 1}\\s*$`) });
				if (await adjacent.count()) return adjacent;
			}
		}
		return this.page.locator('#prev_tab .prev_ul li.active + li[cardid]:visible');
	}

	private async paginationEnd(disabled: boolean) {
		return this.page.evaluate(
			({ selector, disabled }) => {
				if (document.readyState !== 'complete' || document.querySelector('#mainid[aria-busy="true"]')) return 'unknown';
				if (document.querySelector('#prev_tab .prev_ul li.active ~ li')) return 'more';
				const chapters = Array.from(
					document.querySelectorAll('#coursetree .posCatalog_select, #coursetree .posCatalog_active')
				);
				const current = chapters.findIndex((el) => el.classList.contains('posCatalog_active'));
				if (current >= 0 && current < chapters.length - 1) return 'more';
				let terminal = disabled || current >= 0 || !!document.querySelector('#prevNextFocusPrev');
				for (const pager of document.querySelectorAll(selector)) {
					if (pager.closest('[aria-busy="true"]')) return 'unknown';
					if (!pager.getClientRects().length) continue;
					const active = pager.querySelector<HTMLElement>('[aria-current="page"], .active, .current');
					const number = Number(active?.innerText);
					const buttons = Array.from(pager.querySelectorAll<HTMLElement>('button, a, [role="button"]'));
					if (number > 0 && buttons.some((el) => Number(el.innerText) > number)) return 'more';
					if (number > 0 || buttons.some((el) => /^上一[页节章]$/.test(el.innerText.trim()))) terminal = true;
				}
				return terminal ? 'end' : 'unknown';
			},
			{ selector: coursePager, disabled }
		);
	}

	private async loadedCourse(position: CoursePosition, previous: CoursePosition, oldDocument: ElementHandle<Element>) {
		const frames = await this.answerFrames();
		const card = await this.courseFrame(frames, position);
		if (!card || !(await card.evaluate(() => document.readyState === 'complete' && !!document.body))) return false;
		// 章节编号可能先变，旧卡仍留在页面。复用相同地址时也必须看到新文档。
		if (
			position.cardUrl === previous.cardUrl &&
			(await oldDocument.evaluate((el) => el.isConnected).catch(() => false))
		)
			return false;
		const content = frames.filter((frame) => withinFrame(frame, card));
		for (const frame of content) {
			if ((await testState(frame)).pending && (await frame.locator(questionRoots).count())) return true;
		}
		return this.canAdvanceWithoutQuestions(frames, position);
	}

	async advance(revision: string, signal?: AbortSignal, expiresAt = Infinity) {
		const cancelled = () => signal?.aborted || Date.now() >= expiresAt;
		// 成功回执常早于测验 iframe 刷新、附件清单和下一节按钮。只重试点击前的只读检查。
		const multiple = this.receipt?.confirmed && this.receipt.scope === this.completedScope && this.completedJobs.size;
		const readyBy = Math.min(expiresAt, Date.now() + (multiple ? 7500 : 4500));
		while (!cancelled()) {
			try {
				return await this.advanceOnce(revision, cancelled, readyBy);
			} catch (error) {
				if (
					this.navigation ||
					(!this.receipt?.confirmed && !this.emptyPage) ||
					Date.now() >= readyBy ||
					(error instanceof AnswerWorkerError ? error.code !== 'PAGE_NOT_READY' : this.page.isClosed())
				)
					throw error;
				await new Promise((resolve) => setTimeout(resolve, 150));
			}
		}
		return 'cancelled' as const;
	}

	private async advanceOnce(revision: string, cancelled: () => boolean, readyBy: number) {
		if (cancelled()) return 'cancelled' as const;
		const confirmed = this.receipt?.confirmed ? this.receipt : undefined;
		if (revision !== this.pageRevision || (!this.navigation && !confirmed && this.capturedEpoch !== this.epoch)) {
			throw new AnswerWorkerError('PAGE_STALE');
		}
		const epoch = this.epoch;
		const frames = await this.answerFrames();
		const blocked = await this.getBlockedReason(frames);
		if (blocked) throw new AnswerWorkerError(blocked);
		if (!this.navigation && !confirmed && !this.emptyPage) throw new AnswerWorkerError('PAGE_NOT_READY');
		let previous = this.course;
		if (!previous) {
			if (!confirmed && !(await this.canAdvanceWithoutQuestions(frames))) throw new AnswerWorkerError('PAGE_NOT_READY');
			if (isChaoxingPage(this.page.url()) && /\/mycourse\/studentstudy\/?$/i.test(new URL(this.page.url()).pathname)) {
				throw new AnswerWorkerError('PAGE_NOT_READY');
			}
			return 'end' as const;
		}
		const current = await this.coursePosition();
		if (current && current.id !== previous.id) throw new AnswerWorkerError('PAGE_STALE');
		if (!this.navigation) {
			if (!current) throw new AnswerWorkerError('PAGE_NOT_READY');
			if (current.position !== previous.position || (!confirmed && current.cardUrl !== previous.cardUrl))
				throw new AnswerWorkerError('PAGE_STALE');
			const card = await this.courseFrame(frames, current);
			if (!card || !(await card.locator('body').count())) throw new AnswerWorkerError('PAGE_NOT_READY');
			const cardFrames = frames.filter((frame) => withinFrame(frame, card));
			if (confirmed) await this.recheckCompletedReceipt(confirmed, card, cardFrames);
			// 资料页也可能在首次探测后才挂载测验，此时重新识别原卡，不点击下一卡。
			const pending = await this.questionCounts(cardFrames);
			if (await this.loadingAssessment(cardFrames, pending)) throw new AnswerWorkerError('PAGE_NOT_READY');
			if (cancelled()) return 'cancelled' as const;
			if (epoch !== this.epoch) throw new AnswerWorkerError('PAGE_NOT_READY');
			if (pending.some(Boolean)) {
				this.pageRevision = '';
				return { state: 'advanced' as const, taskScope: hash(assessmentScope(this.page.url(), current)) };
			}
			if (!(await this.canAdvanceWithoutQuestions(frames, current))) throw new AnswerWorkerError('PAGE_NOT_READY');
			previous = this.course = current;
			const next = await this.nextControl(current);
			const count = await next.count();
			if (count > 1) throw new AnswerWorkerError('PAGE_NOT_READY');
			const disabled =
				count === 1 &&
				(await next.evaluate(
					(el) => el.matches(':disabled') || !!el.closest('[disabled], [aria-disabled="true"], [inert], .disabled'),
					undefined,
					{ timeout: 300 }
				));
			if (!count || disabled) {
				if (Date.now() < readyBy) throw new AnswerWorkerError('PAGE_NOT_READY');
				const end = await this.paginationEnd(disabled);
				if (end === 'more') throw new AnswerWorkerError('NAVIGATION_UNCONFIRMED');
				if (end !== 'end') throw new AnswerWorkerError('PAGE_NOT_READY');
				return 'end' as const;
			}
			const ready = await readyControl(next, Date.now() + 500);
			if (!ready) throw new AnswerWorkerError('PAGE_NOT_READY');
			try {
				if (await ready.evaluate((el) => !!el.closest('[aria-busy="true"]')))
					throw new AnswerWorkerError('PAGE_NOT_READY');
				// 文稿阅读器可能晚于卡片加载。在最后一次位置核对前刷新资料页快照。
				if (current.reading && this.emptyPage && current.nextTab)
					await this.chapterReading.refreshMaterial(current.reading, card, await this.answerFrames());
				const beforeClick = await this.coursePosition();
				if (beforeClick && (beforeClick.id !== current.id || beforeClick.position !== current.position))
					throw new AnswerWorkerError('PAGE_STALE');
				if (
					epoch !== this.epoch ||
					beforeClick?.cardUrl !== current.cardUrl ||
					beforeClick.nextTab !== current.nextTab ||
					(current.nextTab && (await ready.getAttribute('cardid')) !== current.nextTab)
				)
					throw new AnswerWorkerError('PAGE_NOT_READY');
				// 等待按钮、滚动期间卡片还可能补载测验。点击前重新核对清单和所有测验状态。
				if (!(await this.canAdvanceWithoutQuestions(await this.answerFrames(), current)))
					throw new AnswerWorkerError('PAGE_NOT_READY');
				const document = await card.locator('html').elementHandle({ timeout: 500 });
				if (!document) throw new AnswerWorkerError('PAGE_NOT_READY');
				if (cancelled()) {
					await document.dispose().catch(() => {});
					return 'cancelled' as const;
				}
				// 发出点击前即保留导航状态。中途暂停或执行上下文消失时只核对目标，不重发点击。
				this.navigation = { prompted: false, document, nextTab: current.nextTab };
				await ready.click({ timeout: 1000 }).catch(() => {
					throw new AnswerWorkerError('NAVIGATION_UNCONFIRMED');
				});
			} finally {
				await ready.dispose().catch(() => {});
			}
		}
		const navigation = this.navigation;
		if (!navigation) throw new AnswerWorkerError('NAVIGATION_UNCONFIRMED');
		const deadline = Date.now() + 12000;
		while (Date.now() < deadline) {
			if (cancelled()) return 'cancelled' as const;
			// 切换章节的瞬间旧 iframe 可能已销毁。等新文档稳定，不能再次发起翻页。
			const state = await Promise.all([this.getBlockedReason(), this.coursePosition()]).catch(() => undefined);
			if (!state) {
				if (this.page.isClosed()) throw new AnswerWorkerError('NAVIGATION_UNCONFIRMED');
				await new Promise((resolve) => setTimeout(resolve, 150));
				continue;
			}
			const [blocked, position] = state;
			if (blocked) throw new AnswerWorkerError(blocked);
			if (position && position.id !== previous.id) throw new AnswerWorkerError('PAGE_STALE');
			if (position && position.position !== previous.position) {
				if (navigation.nextTab && position.position !== JSON.stringify([previous.chapter, navigation.nextTab]))
					throw new AnswerWorkerError('NAVIGATION_UNCONFIRMED');
				const loaded = await this.loadedCourse(position, previous, navigation.document).catch(() => false);
				const stable = loaded && (await this.coursePosition().catch(() => undefined));
				if (
					stable &&
					stable.id === previous.id &&
					stable.position === position.position &&
					stable.cardUrl === position.cardUrl
				) {
					this.pageRevision = '';
					await navigation.document.dispose().catch(() => {});
					this.navigation = undefined;
					return { state: 'advanced' as const, taskScope: hash(assessmentScope(this.page.url(), position)) };
				}
			}
			if (cancelled()) return 'cancelled' as const;
			const proceed = this.page.locator('.jobFinishTip:visible .nextChapter:visible');
			if (
				!navigation.nextTab &&
				!navigation.prompted &&
				position?.position === previous.position &&
				position.cardUrl === previous.cardUrl &&
				(await proceed.count()) === 1
			) {
				const control = await readyControl(proceed, deadline);
				if (control) {
					try {
						if (cancelled()) return 'cancelled' as const;
						navigation.prompted = true;
						await control.click({ timeout: 1000 });
					} finally {
						await control.dispose().catch(() => {});
					}
				}
			}
			await new Promise((resolve) => setTimeout(resolve, 150));
		}
		throw new AnswerWorkerError('NAVIGATION_UNCONFIRMED');
	}

	private capturedEpoch = -1;

	async readAudio(pageRevision: string, questionId: string, signal?: AbortSignal) {
		if (signal?.aborted) throw new AnswerWorkerError('PAGE_STALE');
		const question = this.questions.get(questionId);
		if (
			pageRevision !== this.pageRevision ||
			this.epoch !== this.capturedEpoch ||
			!question?.audio ||
			question.frame.isDetached()
		) {
			throw new AnswerWorkerError('PAGE_STALE');
		}
		const blocked = await this.getBlockedReason(await this.answerFrames());
		if (blocked) throw new AnswerWorkerError(blocked);
		await this.confirmAudioSource(question);
		if (signal?.aborted) throw new AnswerWorkerError('PAGE_STALE');
		const audio = await fetchListeningAudio(question.audio, signal);
		if (signal?.aborted) throw new AnswerWorkerError('PAGE_STALE');
		await this.confirmAudioSource(question);
		if (this.epoch !== this.capturedEpoch || pageRevision !== this.pageRevision)
			throw new AnswerWorkerError('PAGE_STALE');
		if (!audio) throw new AnswerWorkerError('QUESTION_AUDIO_UNAVAILABLE');
		return audio;
	}

	private async confirmAudioSource(question: CapturedQuestion) {
		if (!question.audio) return;
		const current = await question.root.evaluate(inspectQuestion, undefined).catch(() => undefined);
		const source = current?.audio && (await resolveListeningAudio(question.frame, current.audio));
		if (
			current?.signature !== question.signature ||
			source?.url !== question.audio.url ||
			source?.frame !== question.audio.frame
		) {
			throw new AnswerWorkerError('PAGE_STALE');
		}
	}

	async apply(
		pageRevision: string,
		questionId: string,
		fingerprint: string,
		answer: AnswerValue,
		preserveAnswers: boolean,
		expiresAt = Date.now() + 11000,
		signal?: AbortSignal
	) {
		if (signal?.aborted) return 'cancelled' as const;
		const question = this.questions.get(questionId);
		if (
			this.pageRevision !== pageRevision ||
			this.capturedEpoch !== this.epoch ||
			!question ||
			question.frame.isDetached() ||
			question.snapshot.fingerprint !== fingerprint ||
			!validAnswer(question.snapshot, answer)
		) {
			throw new AnswerWorkerError('PAGE_STALE');
		}
		const frames = await this.answerFrames();
		if (!frames.includes(question.frame)) throw new AnswerWorkerError('PAGE_STALE');
		const blockedReason = await this.getBlockedReason(frames);
		if (blockedReason) throw new AnswerWorkerError(blockedReason);
		if (this.capturedEpoch !== this.epoch) throw new AnswerWorkerError('PAGE_STALE');
		if (question.audio) {
			await this.confirmAudioSource(question);
			if (this.capturedEpoch !== this.epoch) throw new AnswerWorkerError('PAGE_STALE');
		}
		if (question.sharedPassage) {
			const valid =
				typeof question.sharedPassage === 'string'
					? (await this.readingSources(question.frame, frames, this.course))[question.index] === question.sharedPassage
					: this.chapterReading.valid((await this.coursePosition())?.reading, question.sharedPassage);
			if (!valid || this.capturedEpoch !== this.epoch) throw new AnswerWorkerError('PAGE_STALE');
		}
		if (signal?.aborted) return 'cancelled' as const;
		// 同一条命令只消费一次，回读未确认也不自动重试。
		this.questions.delete(questionId);
		try {
			const { result, answerState } = await question.root.evaluate(inspectQuestion, {
				signature: question.signature,
				linked: typeof question.sharedPassage === 'object',
				answer,
				preserveAnswers,
				expiresAt
			});
			if (result === 'applied' || result === 'preserved') {
				if (this.receipt?.frame === question.frame) {
					this.receipt.answerStates[question.index] = answerState;
				}
				return result;
			}
			if (result === 'partial') return result;
			throw new AnswerWorkerError(result ?? 'APPLY_UNCONFIRMED');
		} finally {
			await question.root.dispose().catch(() => {});
		}
	}
}
