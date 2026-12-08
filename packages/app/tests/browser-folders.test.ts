import { expect, it, vi } from 'vitest';
import { Folder, root } from '../../web/src/fs/folder';

const warning = vi.hoisted(() => vi.fn());
vi.mock('../../web/src/utils/statusBar', () => ({ Status: { warning } }));
vi.mock('../../web/src/fs/browser', () => ({
	Browser: class {
		constructor(options: object) {
			Object.assign(this, options);
		}
	}
}));
vi.mock('../../web/src/route', () => ({ router: {} }));
vi.mock('../../web/src/utils/entity', () => ({ resetSearch: () => {} }));
vi.mock('../../web/src/store', () => ({
	store: {
		render: {
			browser: {
				root: {
					type: 'root',
					uid: 'root',
					children: {
						target: {
							type: 'folder',
							uid: 'target',
							parent: 'root',
							children: {
								first: { uid: 'first', type: 'browser', parent: 'target' }
							}
						},
						source: {
							type: 'folder',
							uid: 'source',
							parent: 'root',
							children: {
								moved: { uid: 'moved', type: 'browser', parent: 'source' }
							}
						},
						empty: {
							type: 'folder',
							uid: 'empty',
							parent: 'root',
							children: { nested: { type: 'folder', uid: 'nested', parent: 'empty', children: {} } }
						},
						removing: {
							type: 'folder',
							uid: 'removing',
							parent: 'root',
							children: { held: { type: 'browser', uid: 'held', parent: 'removing' } }
						}
					}
				}
			}
		}
	}
}));

it('删除文件夹期间保留新移入的分身及其所在文件夹', async () => {
	const target = Folder.from('target');
	const source = Folder.from('source');
	const moved = source.children.moved;
	let finishCleanup!: () => void;
	target.children.first.remove = vi.fn(async () => {
		await new Promise<void>((resolve) => {
			finishCleanup = resolve;
		});
		delete target.children.first;
		return true;
	});

	const removing = target.remove();
	if (moved.type !== 'browser') throw new Error('样本应为浏览器分身');
	expect(target.addCopiedBrowsers([moved])).toBe(false);
	expect(target.children.moved).toBeUndefined();
	source.moveEntitiesToFolder(['moved'], target);
	finishCleanup();
	await removing;

	expect(Folder.from('target')).toBe(target);
	expect(root().find('browser', 'moved')).toBe(moved);
	expect(moved.parent).toBe('target');
	expect(target.children.first).toBeUndefined();
	expect(warning).toHaveBeenCalledTimes(1);
});

it('可以正常删除含空子目录的文件夹', async () => {
	const removed = Folder.from('empty');
	await removed.remove();
	expect(Folder.from('empty')).toBeUndefined();
	expect(removed.addCopiedBrowsers([])).toBe(false);
});

it('拒绝移出删除中的分身，删除失败释放限制后可以移动', async () => {
	const folder = Folder.from('removing');
	const destination = Folder.from('source');
	const browser = folder.children.held;
	let failCleanup!: (removed: boolean) => void;
	browser.remove = vi.fn(() => new Promise<boolean>((resolve) => (failCleanup = resolve)));

	const removing = folder.remove();
	expect(folder.moveEntitiesToFolder(['held'], destination)).toEqual([]);
	expect(destination.children.held).toBeUndefined();
	expect(browser.parent).toBe('removing');
	failCleanup(false);
	await expect(removing).resolves.toBe(false);
	expect(folder.moveEntitiesToFolder(['held'], destination)).toEqual(['held']);
	expect(destination.children.held).toBe(browser);
});

it('向下拖动排序使用移动前的目标索引', () => {
	const expanded = (uid: string) => ({
		uid,
		name: uid,
		createTime: 0,
		renaming: false,
		type: 'browser',
		parent: 'order'
	});
	const folder = new Folder({
		uid: 'order',
		name: 'order',
		createTime: 0,
		renaming: false,
		type: 'folder',
		parent: 'root',
		children: { a: expanded('a'), b: expanded('b'), c: expanded('c') }
	} as any);

	folder.moveChildToIndex('a', 2);
	expect(Object.keys(folder.children)).toEqual(['b', 'a', 'c']);

	folder.moveChildToIndex('a', 3);
	expect(Object.keys(folder.children)).toEqual(['b', 'c', 'a']);

	folder.moveChildToIndex('a', 1);
	expect(Object.keys(folder.children)).toEqual(['b', 'a', 'c']);
});
