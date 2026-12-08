const { execFileSync } = require('child_process');
const { createHash } = require('crypto');
const { createReadStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const staging = path.resolve(__dirname, '../resources/.listening-build');
const revision = 'd1d751a5f8271d482d14ca55d9e2deeebbae577f';
const repository = 'Systran/faster-whisper-small.en';
const modelFiles = {
	'config.json': '666a9605530ac1f61fa8177f3702b4dacec9966749e42610839fcc32661d5fae',
	'model.bin': '62b2a45b05ee59acb4a5341b33ee35e041395d378d418a18acfe4c9e768ee37a',
	'tokenizer.json': '929c5252409436dce1b38a75d1abbcb5e132d170d8e324e4e04ed915fa2d22df',
	'vocabulary.txt': 'ff77588746d3a2595d32ab5b69ffd7b95ce2441ac57533cb66fc3eb575a115cf',
	'README.md': 'c87ff776137c2ecb30ee3b324b4cf5f38abf9423464613641ee45430bf580851'
};

async function matchesSha256(file, expected) {
	if (!existsSync(file)) return false;
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest('hex') === expected;
}

async function download(file, sha256, urls) {
	if (await matchesSha256(file, sha256)) return;
	const pending = file + '.download';
	for (const url of urls) {
		try {
			console.log(`[listening] 下载 ${path.basename(file)}：${new URL(url).hostname}`);
			execFileSync(
				'curl.exe',
				[
					'--fail',
					'--location',
					'--silent',
					'--show-error',
					'--connect-timeout',
					'12',
					'--max-time',
					'300',
					'-o',
					pending,
					url
				],
				{ stdio: 'inherit' }
			);
			if (!(await matchesSha256(pending, sha256))) throw new Error('SHA256 不匹配');
			renameSync(pending, file);
			return;
		} catch (error) {
			console.warn(`[listening] ${new URL(url).hostname}：${error.message}`);
		} finally {
			rmSync(pending, { force: true });
		}
	}
	throw new Error(`无法获取经过校验的听力资源：${path.basename(file)}`);
}

module.exports = async function prepareListening() {
	const model = path.join(staging, 'model');
	const python = path.join(staging, 'python');
	const archive = path.join(staging, 'python-3.12.10-embed-amd64.zip');
	mkdirSync(model, { recursive: true });

	await download(archive, '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3', [
		'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip'
	]);
	for (const [name, sha256] of Object.entries(modelFiles)) {
		await download(path.join(model, name), sha256, [
			`https://www.modelscope.cn/models/${repository}/resolve/master/${name}`,
			`https://huggingface.co/${repository}/resolve/${revision}/${name}`,
			`https://hf-mirror.com/${repository}/resolve/${revision}/${name}`
		]);
	}
	await download(path.join(model, 'LICENSE'), 'b5d65a59060e68c4ff940e1eddfa6f94b2d68fdf58ed7f4dd57721c997e35e9d', [
		'https://raw.githubusercontent.com/openai/whisper/v20250625/LICENSE'
	]);

	// 每次从干净的嵌入式 Python 安装 wheel，避免混入开发机全局包或旧构建残留。
	rmSync(python, { recursive: true, force: true });
	new AdmZip(archive).extractAllTo(python, true);
	writeFileSync(path.join(python, 'python312._pth'), 'python312.zip\n.\nsite-packages\n');
	const executable = path.join(python, 'python.exe');
	execFileSync(
		'uv',
		[
			'--no-config',
			'pip',
			'install',
			'--python',
			executable,
			'--target',
			path.join(python, 'site-packages'),
			'--default-index',
			'https://pypi.org/simple',
			'--only-binary',
			':all:',
			'--no-deps',
			'-r',
			path.join(__dirname, 'listening-requirements.txt')
		],
		{ stdio: 'inherit' }
	);
	execFileSync(
		executable,
		[
			'-I',
			'-B',
			'-c',
			'import av, sys; from faster_whisper import WhisperModel; WhisperModel(sys.argv[1], device="cpu", compute_type="int8", local_files_only=True)',
			model
		],
		{ stdio: 'inherit' }
	);
};
