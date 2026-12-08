/**
 * electron-builder beforePack 钩子：打包前确保内置拓展就绪。
 * 在打包复制文件之前执行，此时写入 resources/extensions/ 的产物会被 files 收进 asar。
 * 多平台/多架构构建会多次触发，fetch-extensions 内部缓存保证只下载一次。
 */
module.exports = async function beforePack({ electronPlatformName, arch }) {
	if (electronPlatformName === 'win32') {
		const { Arch } = require('electron-builder');
		if (process.platform !== 'win32' || arch !== Arch.x64) {
			throw new Error('请在 Windows 上构建 x64 安装包，以准备内置听力转写运行时。');
		}
		await require('./prepare-listening')();
	}
	await require('./fetch-extensions').main({ packaging: true });
};
