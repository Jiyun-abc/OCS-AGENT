import { createHash, randomUUID } from 'crypto';
import type { BrowserContext, ElementHandle, Frame, Locator, Page, Request } from 'playwright-core';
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
import { SubmissionHistory } from './submission-history';

const questionRoot =
	':is(.questionLi, .TiMu, [id^="sigleQuestionDiv"], .readComprehensionQues .readCompreHensionItem, .listenComprehensionItem, .listeningComprehensionItem, .listeningCompreHensionItem, .listenCompreHensionItem, .listeningItem)';
const leafQuestions = `${questionRoot}:not(:has(${questionRoot}))`;
const questionRoots = `${leafQuestions}:visible`;
const pendingTest = '.testTit_status:not(.testTit_status_complete):visible';
const completedTest = '.testTit_status_complete:visible';
const testStatus = `${pendingTest}, ${completedTest}`;
const submitButton = '.btnSubmit[onclick^="btnBlueSubmit("]:visible';
const workPopup = '#workpop:visible';
const courseCard = '#mainid iframe#iframe';
// 已知的非测验任务内容，沿用 OCS 脚本 searchJob 的页面信号。
const nonAssessmentContent = ':is(#video, #audio, #img.imglook, .swiper-container, #hyperlink):visible';
const nonAssessmentModules = new Set(['insertbook', 'insertdoc', 'insertflash', 'insertaudio', 'insertvideo']);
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

type CoursePosition = { id: string; position: string; cardUrl: string };
type FrameAssessment = {
	key: string;
	formIds: string;
	formAction?: string;
	identity?: string | null;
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
	answerStates: (string | undefined)[];
	scope: string;
	assessment: FrameAssessment;
	jobId?: string;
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
		identity
	};
}

function assessmentFrameKey(assessment: FrameAssessment, signatures: string[]) {
	return JSON.stringify([assessment.key, assessment.identity ?? signatures]);
}

async function questionSignatures(roots: Locator, count: number) {
	const questions = await Promise.all(
		Array.from({ length: count }, (_, index) =>
			roots.nth(index).evaluate(inspectQuestion, undefined, { timeout: 1000 })
		)
	);
	return questions.map(({ signature }) => signature);
}

async function isCompletedTest(frame: Frame) {
	return (await frame.locator(completedTest).count()) === 1 && !(await frame.locator(pendingTest).count());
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
	const popup = control.closest('#workpop');
	if (!popup?.getClientRects().length || !control.getClientRects().length) return false;
	const messages = popup.querySelectorAll<HTMLElement>('#popcontent');
	const buttons = popup.querySelectorAll('#popok');
	return (
		buttons.length === 1 &&
		buttons[0] === control &&
		messages.length === 1 &&
		/^(确定|确认)提交[？?。！!]?$/u.test(messages[0].innerText.replace(/\s/g, '')) &&
		/^(提交|确认|确定)$/u.test(control.innerText.trim())
	);
}

/**
 * 页面信号来自 ocsjs e6ca2c6 的 commonWork、getQuestionType 和 chapterTest。
 * Copyright (c) 2022 enncy, MIT（见 packages/app/LICENSES/ocsjs-LICENSE.txt）。
 * 此函数跨 Playwright 边界执行，读取与回填使用同一结构解析。
 */
function inspectQuestion(
	root: Element,
	command?: { signature: string; answer: AnswerValue; preserveAnswers: boolean; expiresAt: number }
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
	const players = Array.from(
		audioGroup.querySelectorAll<HTMLAudioElement | HTMLIFrameElement>('audio, iframe[src]')
	).filter((element) => {
		const container = element.closest(questionContainer);
		if (element.closest('[hidden]') || (container && !container.contains(audioGroup) && container !== root))
			return false;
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
	const player = players.length === 1 ? players[0] : undefined;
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
	const listening = !!listeningGroup || !!players.length || namedListening;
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
	const itemId = item?.getAttribute('itemid');
	const parentId = readingGroup?.getAttribute('data');
	const readingFill =
		!!itemId &&
		!!parentId &&
		item?.getAttribute('data') === parentId + itemId &&
		root.querySelector<HTMLInputElement>('input[name="readCompreHension-childId"]')?.value === itemId;
	const fillId = readingFill ? parentId + itemId : chapterQuestionId;
	const fillCount = readingFill
		? list<HTMLInputElement>('input[type="hidden"][id^="blankNum"]').find((input) => input.id === 'blankNum' + fillId)
		: chapterQuestionId && (type === '2' || type === '4')
		? root.querySelector<HTMLInputElement>(`input[type="hidden"][name="tiankongsize${chapterQuestionId}"]`)
		: null;
	const fillRows = fillCount ? list<HTMLElement>('.blankItemDiv') : [];
	const chapterFill = !!item || (!!fillCount && fillRows.length > 0);
	// 作业和测验的每一空放在独立的编辑区，可能在 iframe 内编辑、由外层 textarea 提交。
	const fillArea = '.textDIV, .eidtDiv';
	const examRows =
		!reading && !chapterFill && (type === '2' || type === '4')
			? list<HTMLElement>(fillArea).filter(
					(row) => visible(row) && !title?.contains(row) && !row.querySelector(fillArea)
			  )
			: [];
	const namedFill = /^\s*[\d.、\s]*[【[(（]?填空题/.test(text(title ?? null));
	const examFill =
		(type === '4' || examRows.length > 1 || namedFill) &&
		examRows.some((row) => row.querySelector('iframe, input[type="text"], input:not([type])'));
	const subjective =
		['2', '5', '6', '7', '9', '10'].includes(type ?? '') &&
		!(type === '2' && (chapterFill || examFill || namedFill || blanks.length > 1));
	const kind: QuestionSnapshot['kind'] =
		type === '0'
			? 'single'
			: type === '1'
			? 'multiple'
			: type === '3'
			? 'judgement'
			: type === '11'
			? 'matching'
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
			return !!editor.iframe?.isConnected && withoutWhitespace(readSubjective()) === withoutWhitespace(input);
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
	function matchingGroup(selector: string, side: 'left' | 'right') {
		return list<HTMLElement>(selector)
			.filter(visible)
			.map((row) => {
				const id = text(row.querySelector(':scope > i'))
					.replace(/[.、．)）]+$/, '')
					.trim();
				const content = row.querySelector(':scope > div') ?? undefined;
				const rendered = usesCustomFont(content);
				return {
					id,
					text: rendered ? '' : text(content ?? null),
					attachmentIds: readImages(content, `match-${side}:${id}`, rendered)
				};
			});
	}
	const matchItems = kind === 'matching' ? matchingGroup('.firstUlList > li:not(.groupTitile)', 'left') : undefined;
	const choices = kind === 'matching' ? matchingGroup('.secondUlList > li:not(.groupTitile)', 'right') : undefined;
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
	const matchRows =
		kind === 'matching'
			? list<HTMLSelectElement>('.thirdUlList .lineOption select.dept_select').map((select) => ({
					select,
					id: select.closest('.lineOption')?.getAttribute('index'),
					values: Array.from(select.options)
						.filter((option) => !option.matches(':disabled') && !!option.value)
						.map((option) => option.value),
					chosen: select.parentElement?.querySelector('.chosen-container')
			  }))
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
	const matchedSelects = matchItems?.map(({ id }) => matchRows.find((row) => row.id === id));
	const consistentMatching = !!(
		matchAnswer &&
		matchItems?.length &&
		matchItems.length <= 40 &&
		matchItems.length === matchRows.length &&
		new Set(matchItems.map(({ id }) => id)).size === matchItems.length &&
		matchItems.every(({ id }) => /^\d+$/.test(id)) &&
		choices &&
		choices.length >= 2 &&
		choices.length <= 40 &&
		new Set(choices.map(({ id }) => id)).size === choices.length &&
		choices.every(({ id }) => /^[A-Z]{1,2}$/.test(id)) &&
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
	function writeMatching(matches: string[]) {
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
		const saved = JSON.stringify(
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
	const incompleteContent =
		!visible(root) ||
		(!stem && !stemImages.length) ||
		stem.length > 12000 ||
		(reading && ((!passage && !passageImages.length) || (passage?.length ?? 0) > 12000)) ||
		(kind !== 'completion' &&
			[...values, ...(matchItems ?? [])].some(
				(option) => (!option.text && !option.attachmentIds.length) || option.text.length > 3000
			));
	const unsupportedControls =
		!readingControlsReady ||
		(kind === 'matching'
			? !consistentMatching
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
		kind === 'matching'
			? matchRows.some(rowAnswered)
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
		(kind === 'matching'
			? matchRows.every(rowAnswered)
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
		platformId: root.id || root.getAttribute('data-questionid') || readingAnswer?.id,
		readingAnswerId: readingAnswer?.id,
		kind,
		stem,
		passage,
		values,
		matchItems,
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
		else if (unsupportedReason || command.signature !== signature) result = 'PAGE_STALE';
		else if (command.preserveAnswers && preselected()) result = answerComplete() ? 'preserved' : 'partial';
		else if ('matches' in command.answer) {
			result = writeMatching(command.answer.matches) ? 'applied' : 'APPLY_UNCONFIRMED';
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
				kind === 'matching'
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
	private epoch = 0;
	private pageRevision = '';
	private receipt?: SubmissionReceipt;
	private course?: CoursePosition;
	private navigation?: { prompted: boolean; clicked?: boolean };
	private emptyPage = false;

	private readonly questions = new Map<string, CapturedQuestion>();

	constructor(
		readonly page: Page,
		private readonly pageId: string,
		private readonly executablePath?: string,
		private readonly submissionHistory = new SubmissionHistory()
	) {
		const affectsQuestions = (frame: Frame) =>
			[...this.questions.values()].some((question) => question.frame === frame);
		// 只有主文档导航或题目所在 frame 变化才使当前捕获/回执失效；广告等无关 iframe 活动不应打断答题。
		page.on('framenavigated', (frame) => {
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
		const counts = await this.questionCounts(frames);
		const tab = await this.describeTab(frames, counts.some(Boolean));
		if (frames.length) {
			// 标签查询不截取题图，也不改变 Worker 当前捕获的题目和回执。
			[tab.taskId, tab.multiplePendingAssessments] = await Promise.all([
				this.tabTaskId(frames, counts, epoch).catch(() => undefined),
				this.multiplePendingAssessments(frames).catch(() => undefined)
			]);
		}
		return tab;
	}

	private async tabTaskId(frames: Frame[], counts: number[], epoch: number) {
		const course = await this.coursePosition();
		const scope = assessmentScope(this.page.url(), course);
		const activeCounts = await Promise.all(
			frames.map(async (frame, index) => (counts[index] && !(await isCompletedTest(frame)) ? counts[index] : 0))
		);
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
			frames.map((frame) =>
				frame
					.locator(questionRoots)
					.count()
					.catch(() => 0)
			)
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

	async extract(): Promise<WorkerDetection> {
		const capture = new QuestionCapture(this.executablePath);
		try {
			return await this.extractPage(capture);
		} finally {
			await capture.close();
		}
	}

	private async extractPage(capture: QuestionCapture): Promise<WorkerDetection> {
		this.pageRevision = '';
		this.course = undefined;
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
			if (counts.some(Boolean) && Date.now() - stableSince >= 300) break;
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
			questions: [],
			blockedReason
		};
		const attachments: WorkerDetection['attachments'] = {};
		let pageBytes = 0;
		if (blockedReason) return { page, attachments };
		const pendingReceipts: Pick<SubmissionReceipt, 'frame' | 'signatures' | 'answerStates' | 'assessment'>[] = [];
		const assessmentKeys: string[] = [];
		let waitForEditorsUntil = 0;
		let waitForAudioUntil = 0;
		for (const frame of frames) {
			if (await isCompletedTest(frame)) {
				continue;
			}
			const roots = frame.locator(questionRoots);
			const count = await roots.count();
			const signatures: string[] = [];
			const answerStates: (string | undefined)[] = [];
			if (!count) continue;
			const assessment = await frameAssessment(frame);
			if ((await frame.locator(pendingTest).count()) === 1)
				pendingReceipts.push({ frame, signatures, answerStates, assessment });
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
					let unsupportedReason: AnswerErrorCode | undefined = data.unsupportedReason;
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
			assessmentKeys.push(assessmentFrameKey(assessment, signatures));
		}
		if (epoch !== this.epoch) throw new AnswerWorkerError('PAGE_STALE');
		page.taskId = hash(JSON.stringify([scope, assessmentKeys.sort()]));
		page.hasQuestions = page.questions.length > 0;
		page.multiplePendingAssessments = await this.multiplePendingAssessments(frames);
		if (!page.multiplePendingAssessments && pendingReceipts.length === 1) {
			const pending = pendingReceipts[0];
			const { frame } = pending;
			const marker = await frame.locator(pendingTest).first().elementHandle({ timeout: 1000 });
			if (marker && epoch === this.epoch) {
				const card = course && (await this.courseFrame(frames, course));
				const work = card && (await this.declaredWork(card));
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
		if (assessmentScope(this.page.url(), await this.coursePosition()) !== scope || epoch !== this.epoch)
			throw new AnswerWorkerError('PAGE_STALE');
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
			if ((await frame.locator(testStatus).count()) !== 1) continue;
			if (completedCard && (!withinFrame(frame, completedCard) || !(await isCompletedTest(frame)))) continue;
			const assessment = await frameAssessment(frame);
			if (
				assessment.identity === null ||
				(assessment.identity && receipt.assessment.identity && assessment.identity !== receipt.assessment.identity)
			)
				continue;
			const sameAssessment = !!assessment.identity && assessment.identity === receipt.assessment.identity;
			const sameJob = !!jobIds && !!completedCard && !!(await this.assessmentJobId(frame, completedCard, jobIds));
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

	// 只核验同一章节测验。人工查询可在核实身份后切换到重载的文档。
	async verifySubmission(token: string, allowRefresh = true, signal?: AbortSignal) {
		if (signal?.aborted) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		const receipt = this.receipt;
		if (!receipt || receipt.token !== token) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		const frames = await this.answerFrames();
		if (signal?.aborted) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
		const blocked = await this.getBlockedReason(frames);
		if (blocked) throw new AnswerWorkerError(blocked);
		if (!this.sameReceiptDocument(receipt)) {
			if (!allowRefresh) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
			if (signal?.aborted) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
			await this.refreshReceipt(receipt, frames);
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
		const completed = await receipt.marker.evaluate((el) =>
			el.isConnected && el.getClientRects().length > 0 ? el.classList.contains('testTit_status_complete') : null
		);
		if (
			completed === null ||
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
			if (await frame.locator(`${pendingTest}, ${submitButton}, ${questionRoots}`).count()) return true;
		}
		return false;
	}

	private async multiplePendingAssessments(frames: Frame[]) {
		const counts = await Promise.all(frames.map((frame) => frame.locator(pendingTest).count()));
		return counts.reduce((total, count) => total + count, 0) > 1;
	}

	private async declaredWork(card: Frame) {
		// 章节卡片的附件清单先于部分任务 iframe 出现。字段来自 OCS 脚本的 searchJob。
		const attachments = await card
			.evaluate(() => {
				if (document.readyState !== 'complete') return;
				type Attachment = { jobid?: unknown; property?: { _jobid?: unknown; module?: unknown } };
				const { attachments } = window as Window & { attachments?: Attachment[] };
				if (!Array.isArray(attachments)) return;
				return Array.from(attachments, (entry) => {
					const id = entry?.jobid || entry?.property?._jobid;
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
		for (const { id, module } of attachments) {
			if (module === 'work' && id) work.add(id);
			else if (!nonAssessmentModules.has(module)) return;
		}
		return work;
	}

	private async assessmentJobId(frame: Frame, card: Frame, work: Set<string>) {
		if (!withinFrame(frame, card)) return;
		for (let current: Frame | null = frame; current; current = current.parentFrame()) {
			const element = await current.frameElement().catch(() => undefined);
			try {
				const data = await element?.getAttribute('data').catch(() => null);
				const value: unknown = data ? JSON.parse(data) : null;
				const id = isRecord(value) ? String(value.jobid || value._jobid || '').trim() : '';
				if (work.has(id)) return id;
			} catch {
				// 中间包装框可能没有可识别的任务数据，继续核对外层任务框。
			} finally {
				await element?.dispose().catch(() => {});
			}
			if (current === card) return;
		}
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

	private async canAdvanceWithoutQuestions(frames: Frame[], course?: CoursePosition) {
		if (await this.hasPendingTest(frames)) return false;
		if (!course) return (await Promise.all(frames.map(isCompletedTest))).some(Boolean);
		const card = await this.courseFrame(frames, course);
		if (!card) return false;
		const work = await this.declaredWork(card);
		if (!work) return false;
		const contentFrames = [card];
		for (const frame of contentFrames) contentFrames.push(...frame.childFrames());
		const visible = await this.visibleFrames(contentFrames);
		const containers = new Set(visible.map((frame) => frame.parentFrame()));
		for (const frame of visible) {
			if (!frames.includes(frame)) return false;
			if (await isCompletedTest(frame)) {
				const id = work.size ? await this.assessmentJobId(frame, card, work) : undefined;
				if (id) work.delete(id);
				continue;
			}
			if (chaoxingExercisePath.test(new URL(frame.url()).pathname)) return false;
			if (!containers.has(frame) && !(await frame.locator(nonAssessmentContent).count())) return false;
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
			const chapter = value('#curChapterId');
			const task = document.querySelector('#prev_tab .prev_ul li.active')?.getAttribute('cardid');
			if (!course || !group || !chapter || !iframe?.getAttribute('src')) return;
			return {
				id: JSON.stringify([location.origin, course, group]),
				chapter,
				task,
				cardUrl: iframe.src
			};
		}, courseCard);
		if (!course) return;
		return {
			id: course.id,
			position: JSON.stringify([course.chapter, course.task ?? assessmentAddress(course.cardUrl).key]),
			cardUrl: course.cardUrl
		};
	}

	private async validateSubmission(receipt: SubmissionReceipt, frames: Frame[]) {
		const { frame } = receipt;
		const blocked = await this.getBlockedReason(frames);
		if (blocked) throw new AnswerWorkerError(blocked);
		if (!frames.includes(frame) || !this.sameReceiptDocument(receipt)) throw new AnswerWorkerError('PAGE_STALE');
		const roots = frame.locator(questionRoots);
		const count = await roots.count();
		if (count !== receipt.signatures.length) throw new AnswerWorkerError('PAGE_STALE');
		const otherFrames = frames.filter((item) => item !== frame);
		if (await this.multiplePendingAssessments(frames)) throw new AnswerWorkerError('SUBMIT_MULTIPLE_ASSESSMENTS');
		if (await this.hasPendingTest(otherFrames)) throw new AnswerWorkerError('SUBMIT_NOT_READY');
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
		const target = new URL(action);
		if (receipt.assessment.identity === null || action !== receipt.assessment.formAction)
			throw new AnswerWorkerError('SUBMIT_NOT_READY');
		if (
			assessmentScope(this.page.url(), await this.coursePosition()) !== receipt.scope ||
			!this.sameReceiptDocument(receipt)
		)
			throw new AnswerWorkerError('PAGE_STALE');
		if (target.origin !== new URL(frame.url()).origin || !/\/work\/addStudentWorkNewWeb\/?$/i.test(target.pathname))
			throw new AnswerWorkerError('SUBMIT_NOT_READY');
		return target;
	}

	private async prepareSubmission(receipt: SubmissionReceipt) {
		const frames = await this.answerFrames();
		const { frame } = receipt;
		const button = frame.locator(submitButton);
		if ((await button.count()) !== 1) throw new AnswerWorkerError('SUBMIT_NOT_READY');
		for (const item of frames) {
			if (await item.locator(workPopup).count()) throw new AnswerWorkerError('SUBMIT_NOT_READY');
		}
		const target = await this.validateSubmission(receipt, frames);
		return { frame, frames, button, target };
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
				[typeof inspectQuestion, typeof submissionConfirmation, typeof readAssessmentFields]
			>(
				`[(${inspectQuestion.toString()}),(${submissionConfirmation.toString()}),(${readAssessmentFields.toString()})]`
			);
			try {
				if (cancelled()) return 'cancelled' as const;
				beforeDispatch();
				const result = await checks.evaluate(
					([inspect, isConfirmation, readIds], input): AnswerErrorCode | 'cancelled' | 'clicked' => {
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
						const control = popup.querySelector(`#popok[data-ocs-confirm="${input.marker}"]`);
						const visible = (element: Element) => {
							const { width, height } = element.getBoundingClientRect();
							return width > 0 && height > 0 && getComputedStyle(element).visibility === 'visible';
						};
						const guard = '#captcha, .geetest_panel, .captcha-container, .yidun_popup';
						if (
							Array.from(document.querySelectorAll(guard)).some(visible) ||
							Array.from(popup.querySelectorAll(guard)).some(visible)
						)
							return 'PLATFORM_MANUAL_REQUIRED';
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
							control.closest('[aria-disabled="true"], [inert]')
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
		const status = await this.verifySubmission(token, false).catch((error) => {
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
		const { frame, frames, button, target } = await this.prepareSubmission(receipt).catch((error) => {
			if (error instanceof AnswerWorkerError) throw error;
			throw new AnswerWorkerError('SUBMIT_NOT_READY');
		});
		if (cancelled()) return 'cancelled-before-click';
		const trigger = await button.elementHandle({ timeout: 1000 }).catch(() => undefined);
		if (!trigger) throw new AnswerWorkerError('SUBMIT_NOT_READY');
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
			if (!fromAssessment || request.url() !== targetAddress.href) return;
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
			try {
				await trigger.click({ trial: true, timeout: 2000 });
			} catch {
				if (cancelled()) return 'cancelled-before-click';
				throw new AnswerWorkerError('SUBMIT_NOT_READY');
			}
			if (cancelled()) return 'cancelled-before-click';
			// 首次点击可能直接提交，必须先独占保留状态并监听 POST。
			claimed = await this.submissionHistory.begin(receipt.attemptKey);
			if (!claimed) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
			if (cancelled()) return 'cancelled-before-click';
			receipt.attempted = true;
			triggerMayHaveClicked = true;
			const opened = await trigger.evaluate(
				(control, { deadline, action }) => {
					const forms = document.querySelectorAll<HTMLFormElement>('form#form1[method="post" i]');
					if (
						Date.now() >= deadline ||
						forms.length !== 1 ||
						forms[0].action !== action ||
						!(control instanceof HTMLElement) ||
						!control.isConnected ||
						!control.getClientRects().length ||
						!control.matches('.btnSubmit[onclick^="btnBlueSubmit("]') ||
						control.matches(':disabled') ||
						control.closest('[aria-disabled="true"], [inert]')
					)
						return false;
					control.click();
					return true;
				},
				{ deadline: expiresAt, action: target.href }
			);
			if (!opened) {
				triggerMayHaveClicked = false;
				if (cancelled()) return 'cancelled-before-click';
				throw new AnswerWorkerError('SUBMIT_NOT_READY');
			}

			const deadline = Date.now() + 6000;
			while (Date.now() < deadline && !confirm) {
				if (cancelled()) return 'cancelled';
				const blocked = await this.getBlockedReason();
				if (blocked || receipt.epoch !== this.epoch) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
				// 确认弹窗可能出现在点击后新建的 iframe 中，每轮重新解析可见 frame。
				for (const item of await this.answerFrames().catch(() => frames)) {
					const popup = item.locator(workPopup);
					const count = await popup.count();
					if (!count) continue;
					if (count !== 1 || confirm) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
					confirm = (await popup.locator('#popok:visible').elementHandle({ timeout: 1000 })) ?? undefined;
					if (!confirm || !(await confirm.evaluate(submissionConfirmation)))
						throw new AnswerWorkerError('SUBMIT_UNKNOWN');
				}
				if (!confirm) await new Promise((resolve) => setTimeout(resolve, 100));
			}
			if (cancelled()) return 'cancelled';
			if (!confirm || receipt.epoch !== this.epoch) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
			try {
				// 稳定、可点等待期间只执行试点，取消时没有真实点击排队。
				await confirm.click({ trial: true, timeout: 2000 });
			} catch {
				if (cancelled()) return 'cancelled';
				throw new AnswerWorkerError('SUBMIT_NOT_READY');
			}
			if (cancelled()) return 'cancelled';
			const currentTarget = await this.validateSubmission(receipt, await this.answerFrames()).catch((error) => {
				if (error instanceof AnswerWorkerError) throw error;
				throw new AnswerWorkerError('SUBMIT_NOT_READY');
			});
			if (target.href !== currentTarget.href) throw new AnswerWorkerError('SUBMIT_NOT_READY');
			if (cancelled()) return 'cancelled';
			const response = this.page
				.waitForResponse((candidate) => requests.has(candidate.request()), { timeout: 8000 })
				.catch(() => undefined);
			const result = await this.commitSubmission(receipt, confirm, target, cancelled, expiresAt, () => {
				if (observedPost) throw new AnswerWorkerError('SUBMIT_UNKNOWN');
				finalClickMayHaveRun = true;
			});
			if (result !== 'clicked') {
				finalClickMayHaveRun = false;
				if (result === 'cancelled') return 'cancelled';
				throw new AnswerWorkerError(result);
			}
			const reply = await response;
			const body: unknown =
				reply?.ok() && requests.get(reply.request()) ? await reply.json().catch(() => undefined) : undefined;
			if (isRecord(body) && body.status === true) {
				await this.submissionHistory.confirm(receipt.attemptKey);
				receipt.confirmed = true;
				receipt.confirmedFromHistoryOrResponse = true;
				return 'confirmed';
			}
			await frame
				.locator(completedTest)
				.first()
				.waitFor({ state: 'visible', timeout: 1200 })
				.catch(() => {});
			if ((await this.verifySubmission(token, false).catch(() => 'pending')) === 'confirmed') {
				receipt.confirmed = true;
				return 'confirmed';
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
					const popupFrame = await confirm.ownerFrame().catch(() => null);
					await popupFrame
						?.evaluate(() => {
							const popup = document.querySelector<HTMLElement>('#workpop');
							if (!popup) return;
							popup.setAttribute('hidden', '');
							popup
								.querySelectorAll('[data-ocs-confirm]')
								.forEach((element) => element.removeAttribute('data-ocs-confirm'));
						})
						.catch(() => {});
				}
				await trigger.dispose().catch(() => {});
				await confirm?.dispose().catch(() => {});
				await releaseClaim();
			} finally {
				this.page.off('request', trackRequest);
			}
		}
	}

	private async recheckCompletedReceipt(receipt: SubmissionReceipt, card: Frame, frames: Frame[]) {
		if (frames.includes(receipt.frame) && this.sameReceiptDocument(receipt)) {
			await receipt.frame
				.locator(completedTest)
				.first()
				.waitFor({ state: 'visible', timeout: 1200 })
				.catch(() => {});
			const completed = await receipt.marker
				.evaluate((marker) => marker.isConnected && marker.classList.contains('testTit_status_complete'))
				.catch(() => false);
			if (completed && this.sameReceiptDocument(receipt) && (await isCompletedTest(receipt.frame))) return;
		}
		await this.refreshReceipt(receipt, frames, card).catch((error) => {
			if (error instanceof AnswerWorkerError && error.code === 'SUBMIT_UNKNOWN')
				throw new AnswerWorkerError('PAGE_NOT_READY');
			throw error;
		});
	}

	async advance(revision: string, signal?: AbortSignal, expiresAt = Infinity) {
		const cancelled = () => signal?.aborted || Date.now() >= expiresAt;
		if (cancelled()) return 'cancelled' as const;
		const confirmed = this.receipt?.confirmed ? this.receipt : undefined;
		if (revision !== this.pageRevision || (!this.navigation && !confirmed && this.capturedEpoch !== this.epoch)) {
			throw new AnswerWorkerError('PAGE_STALE');
		}
		const epoch = this.epoch;
		const frames = await this.answerFrames();
		const blocked = await this.getBlockedReason(frames);
		if (blocked) throw new AnswerWorkerError(blocked);
		if (
			!this.navigation &&
			!confirmed &&
			(!this.emptyPage || !(await this.canAdvanceWithoutQuestions(frames, this.course)))
		) {
			throw new AnswerWorkerError('PAGE_NOT_READY');
		}
		let previous = this.course;
		if (!previous) {
			if (isChaoxingPage(this.page.url()) && /\/mycourse\/studentstudy\/?$/i.test(new URL(this.page.url()).pathname)) {
				throw new AnswerWorkerError('PAGE_NOT_READY');
			}
			return 'end' as const;
		}
		const current = await this.coursePosition();
		if (current && current.id !== previous.id) throw new AnswerWorkerError('PAGE_STALE');
		// 上次 advance 在点击前被暂停：恢复时若位置未变化，允许重新发起点击。
		// 已经发出过 next.click（clicked=true）时必须继续等待/点击“继续”，避免重复切换任务点。
		if (
			this.navigation &&
			!this.navigation.clicked &&
			current &&
			current.position === previous.position &&
			current.cardUrl === previous.cardUrl
		) {
			this.navigation = undefined;
		}
		if (!this.navigation) {
			if (!current) throw new AnswerWorkerError('PAGE_NOT_READY');
			if (current.position !== previous.position || (!confirmed && current.cardUrl !== previous.cardUrl))
				throw new AnswerWorkerError('PAGE_STALE');
			const card = await this.courseFrame(frames, current);
			if (!card || !(await card.locator('body').count())) throw new AnswerWorkerError('PAGE_NOT_READY');
			if (confirmed) {
				const cardFrames = frames.filter((frame) => withinFrame(frame, card));
				await this.recheckCompletedReceipt(confirmed, card, cardFrames);
				const pending = await Promise.all(
					cardFrames.map(
						async (frame) => !(await isCompletedTest(frame)) && !!(await frame.locator(questionRoots).count())
					)
				);
				if (cancelled()) return 'cancelled' as const;
				if (epoch !== this.epoch) throw new AnswerWorkerError('PAGE_NOT_READY');
				if (pending.some(Boolean)) {
					this.pageRevision = '';
					return { state: 'advanced' as const, taskScope: hash(confirmed.scope) };
				}
				if (!(await this.canAdvanceWithoutQuestions(frames, current))) throw new AnswerWorkerError('PAGE_NOT_READY');
			}
			previous = this.course = current;
			const next = this.page.locator('#prevNextFocusNext:not([aria-disabled="true"]):visible');
			if (!(await next.count())) {
				const remaining = this.page.locator(
					'#prev_tab .prev_ul li.active ~ li, #coursetree .posCatalog_active ~ .posCatalog_select, #coursetree li:has(> .posCatalog_active) ~ li .posCatalog_select'
				);
				if (await remaining.count()) throw new AnswerWorkerError('NAVIGATION_UNCONFIRMED');
				return 'end' as const;
			}
			const beforeClick = await this.coursePosition();
			if (cancelled()) return 'cancelled' as const;
			if (beforeClick && (beforeClick.id !== current.id || beforeClick.position !== current.position))
				throw new AnswerWorkerError('PAGE_STALE');
			if (epoch !== this.epoch || beforeClick?.cardUrl !== current.cardUrl)
				throw new AnswerWorkerError(confirmed ? 'PAGE_NOT_READY' : 'PAGE_STALE');
			const navigation = { prompted: false, clicked: false };
			this.navigation = navigation;
			await next.click({ timeout: 3000 });
			navigation.clicked = true;
		}
		const deadline = Date.now() + 12000;
		while (Date.now() < deadline) {
			const blocked = await this.getBlockedReason();
			if (blocked) throw new AnswerWorkerError(blocked);
			const position = await this.coursePosition();
			if (position && position.id !== previous.id) throw new AnswerWorkerError('PAGE_STALE');
			if (position && position.position !== previous.position && position.cardUrl !== previous.cardUrl) {
				const loaded = (await this.answerFrames()).find((frame) => frame.url() === position.cardUrl);
				if (loaded && (await loaded.locator('body').count())) {
					this.pageRevision = '';
					this.navigation = undefined;
					return { state: 'advanced' as const, taskScope: hash(assessmentScope(this.page.url(), position)) };
				}
			}
			if (cancelled()) return 'cancelled' as const;
			const proceed = this.page.locator('.jobFinishTip:visible .nextChapter:visible');
			if (
				!this.navigation.prompted &&
				position?.position === previous.position &&
				position.cardUrl === previous.cardUrl &&
				(await proceed.count()) === 1
			) {
				if (cancelled()) return 'cancelled' as const;
				this.navigation.prompted = true;
				await proceed.click({ timeout: 2000 });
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
		if (signal?.aborted) return 'cancelled' as const;
		// 同一条命令只消费一次，回读未确认也不自动重试。
		this.questions.delete(questionId);
		try {
			const { result, answerState } = await question.root.evaluate(inspectQuestion, {
				signature: question.signature,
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
