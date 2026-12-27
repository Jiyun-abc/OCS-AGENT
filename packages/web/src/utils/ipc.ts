import type { IpcEventMap, OcsEventSubscriber } from '@ocs-desktop/common/web';
import { store } from '../store';

/**
 * 类型化事件监听（主进程 → 渲染进程）。
 * 频道与负载由 @ocs-desktop/common/web 的 IpcEventMap 契约约束，
 * 实际订阅由 preload 注入的 window.ocs.on 完成（contextIsolation 下渲染进程不持有 ipcRenderer）；
 * 纯浏览器宿主无注入，返回空取消函数。
 * 返回取消订阅函数。
 */
export function onRendererEvent<K extends keyof IpcEventMap>(
	channel: K,
	callback: (...args: IpcEventMap[K]) => void
): () => void {
	// eslint-disable-next-line no-undef
	const subscriber = ((window as any).ocs?.on ?? undefined) as OcsEventSubscriber | undefined;
	if (!subscriber) return () => {};
	return subscriber(channel, callback);
}

/** 更新弹窗/更新日志弹窗的 markdown 样式（注入一次，两处共用） */
export function ensureUpdaterChangelogStyle() {
	if (document.getElementById('updater-changelog-style')) {
		return;
	}
	const style = document.createElement('style');
	style.id = 'updater-changelog-style';
	style.textContent = `
		.update-changelog-content { max-height: 50vh; overflow-y: auto; margin-top: 8px; padding-right: 6px; }
		.update-changelog-content h2 { font-size: 15px; margin: 12px 0 4px; }
		.update-changelog-content h3 { font-size: 13px; margin: 8px 0 2px; }
		.update-changelog-content ul { padding-left: 18px; margin: 4px 0; }
		.update-changelog-content li { font-size: 13px; line-height: 1.7; }
		.update-changelog-content a { color: rgb(var(--primary-6)); cursor: pointer; }
	`;
	document.head.appendChild(style);
}

export function activeIpcRenderListener() {
	// 显示浏览器
	onRendererEvent('show-browser-in-app', (uid) => {
		store.render.browser.currentBrowserUid = uid;
	});
}
