#!/usr/bin/env node
/**
 * WePulse 一键签名打包 & 生成 latest.json 脚本
 *
 * 用法：
 *   npm run app:release -- --notes "1. 优化待办手感\n2. 修复若干问题"
 *   npm run app:release -- --pack-only --notes "仅重新生成 latest.json"
 *   npm run app:release -- --base-url "https://moonzj.com/wepulse" --notes "..."
 *
 * 产出目录：release-upload/
 *   - latest.json
 *   - WePulse_<version>_x64-setup.exe
 * 将这两个文件上传到服务器对应静态目录即可完成发版。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const tauriConfPath = path.join(root, 'src-tauri', 'tauri.conf.json');
const presetPath = path.join(root, 'src-tauri', 'resources', 'preset.json');
const outDir = path.join(root, 'release-upload');

const args = process.argv.slice(2);
const flag = (name) => {
  const idx = args.indexOf(name);
  if (idx === -1) return undefined;
  return args[idx + 1];
};
const hasFlag = (name) => args.includes(name);

const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
const preset = JSON.parse(fs.readFileSync(presetPath, 'utf8'));
const version = tauriConf.version;
const defaultUpdateUrl = preset.updateUrl || 'https://moonzj.com/wepulse/latest.json';
const defaultBaseUrl = defaultUpdateUrl.replace(/\/latest\.json$/i, '');

const baseUrl = (flag('--base-url') || defaultBaseUrl).replace(/\/+$/, '');
const rawNotes = flag('--notes') || `WePulse v${version} 更新`;
const notes = rawNotes.replace(/\\n/g, '\n');
const packOnly = hasFlag('--pack-only');

const defaultKeyPath = path.join(os.homedir(), '.tauri', 'wepulse.key');
const keyEnv = process.env.TAURI_SIGNING_PRIVATE_KEY;

if (!packOnly) {
  let signingKey = keyEnv;
  if (!signingKey) {
    if (!fs.existsSync(defaultKeyPath)) {
      console.error(`[错误] 未找到签名私钥：${defaultKeyPath}`);
      console.error('请先设置环境变量 TAURI_SIGNING_PRIVATE_KEY，或运行：npx tauri signer generate -w ~/.tauri/wepulse.key');
      process.exit(1);
    }
    signingKey = fs.readFileSync(defaultKeyPath, 'utf8').trim();
  }

  console.log(`[1/2] 正在构建并签名 WePulse v${version}（Windows x64 MSVC 瘦身包）...`);
  const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: signingKey };
  const build = spawnSync(
    process.platform === 'win32' ? 'cmd.exe' : 'sh',
    process.platform === 'win32'
      ? ['/c', 'npm run build && npx tauri build --bundles nsis --target x86_64-pc-windows-msvc']
      : ['-c', 'npm run build && npx tauri build --bundles nsis'],
    { cwd: root, env, stdio: 'inherit' },
  );
  if (build.status !== 0) {
    process.exit(build.status ?? 1);
  }
}

const installerName = `WePulse_${version}_x64-setup.exe`;
const candidates = [
  path.join(root, 'src-tauri', 'target', 'x86_64-pc-windows-msvc', 'release', 'bundle', 'nsis', installerName),
  path.join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis', installerName),
];
const installerPath = candidates.find((p) => fs.existsSync(p));
if (!installerPath) {
  console.error(`[错误] 找不到构建产物 ${installerName}，已检查：\n- ${candidates.join('\n- ')}`);
  process.exit(1);
}

const sigPath = `${installerPath}.sig`;
if (!fs.existsSync(sigPath)) {
  console.error(`[错误] 找不到签名文件 ${sigPath}。请确认打包时携带了 TAURI_SIGNING_PRIVATE_KEY 且 tauri.conf.json 中开启了 createUpdaterArtifacts: true。`);
  process.exit(1);
}

const signature = fs.readFileSync(sigPath, 'utf8').trim();
const exeBuf = fs.readFileSync(installerPath);
const sha256 = crypto.createHash('sha256').update(exeBuf).digest('hex');
const sizeMb = (exeBuf.length / (1024 * 1024)).toFixed(2);

const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': {
      signature,
      url: `${baseUrl}/${installerName}`,
    },
  },
};

fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(installerPath, path.join(outDir, installerName));
fs.writeFileSync(path.join(outDir, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

console.log('\n[2/2] 发版文件已准备完成！');
console.log(`  输出目录：${outDir}`);
console.log(`  安装包  ：${installerName} (${sizeMb} MB)`);
console.log(`  SHA-256 ：${sha256}`);
console.log(`  更新清单：latest.json -> ${manifest.platforms['windows-x86_64'].url}`);
console.log('\n下一步：把 release-upload/ 里的这两个文件上传到服务器对应静态目录即可。');
