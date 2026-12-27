// 旧客户端缺少社区版更新器，只引导用户到同一个 GitHub 正式发行页。
const { app, dialog, shell } = require('electron');
const releases = 'https://github.com/Jiyun-abc/OCS-AGENT/releases/latest';

app.whenReady().then(async () => {
	try {
		const { response } = await dialog.showMessageBox({
			title: 'OCS AGENT',
			message: '当前版本过旧，请下载 OCS-AGENT 最新发行版。',
			buttons: ['打开发行页', '取消'],
			cancelId: 1
		});
		if (response === 0) await shell.openExternal(releases);
	} catch {
		dialog.showErrorBox('无法打开发行页', releases);
	} finally {
		app.quit();
	}
});
