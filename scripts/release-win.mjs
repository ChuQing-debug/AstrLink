#!/usr/bin/env node
/**
 * Windows 发版脚本：版本三源校验 → tauri build --no-bundle → Inno Setup 打包 → SHA-256。
 *
 * 用法：
 *   npm run release:win             # 全量构建 + 打包
 *   npm run release:win -- --skip-build  # 复用 target/release/astrlink.exe，只打包
 *
 * 产物：dist-installer/AstrLink_<version>_x64-setup.exe
 * 发布：脚本只打印 gh release 命令，不自动上传（Release 由维护者手动创建）。
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skipBuild = process.argv.includes('--skip-build');

const WEBVIEW2_URL = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703';
const WEBVIEW2_FILE = path.join(root, 'installer', 'MicrosoftEdgeWebview2Setup.exe');

function fail(message) {
  console.error(`\n[release] ${message}\n`);
  process.exit(1);
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function run(command, args, options = {}) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: 'inherit',
      windowsHide: true,
      ...options,
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} 退出码 ${code}`));
    });
  });
}

async function readVersionSources() {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const tauri = JSON.parse(await readFile(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const cargo = await readFile(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
  const cargoVersion = cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1];

  const expected = pkg.version;
  if (!expected || typeof expected !== 'string') fail('package.json 缺少 version');
  if (tauri.version !== expected) {
    fail(`版本不一致：package.json=${expected}，tauri.conf.json=${tauri.version}`);
  }
  if (cargoVersion !== expected) {
    fail(`版本不一致：package.json=${expected}，Cargo.toml=${cargoVersion}`);
  }
  return expected;
}

function numericVersion(version) {
  const base = version.split('-')[0];
  const parts = base.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length < 3 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 65535)) {
    fail(`版本号无法转换为 Windows 数字版本：${version}`);
  }
  return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
}

async function findIscc() {
  const candidates = [
    process.env.ISCC,
    'D:\\Program Files\\Inno Setup 7\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 7\\ISCC.exe',
    'C:\\Program Files (x86)\\Inno Setup 7\\ISCC.exe',
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Inno Setup 7', 'ISCC.exe'),
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe',
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  fail('找不到 ISCC.exe，请先安装 Inno Setup 7（winget install JRSoftware.InnoSetup）');
}

async function verifyMicrosoftSignature(filePath) {
  if (process.platform !== 'win32') return;
  const escaped = filePath.replace(/'/g, "''");
  const script = `$sig = Get-AuthenticodeSignature -LiteralPath '${escaped}'; if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Microsoft Corporation') { Write-Error "Invalid signature: $($sig.Status) / $($sig.SignerCertificate.Subject)"; exit 1 }`;
  await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
}

async function ensureWebView2Bootstrapper() {
  if (await exists(WEBVIEW2_FILE)) {
    await verifyMicrosoftSignature(WEBVIEW2_FILE);
    return;
  }
  console.log('[release] 下载 WebView2 引导程序（仅构建机需要，约 1.9 MB）…');
  const response = await fetch(WEBVIEW2_URL, { redirect: 'follow' });
  if (!response.ok) fail(`下载 WebView2 引导程序失败：HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 1_000_000) fail('WebView2 引导程序下载不完整');
  await writeFile(WEBVIEW2_FILE, buffer);
  try {
    await verifyMicrosoftSignature(WEBVIEW2_FILE);
  } catch (err) {
    await unlink(WEBVIEW2_FILE).catch(() => undefined);
    fail(`WebView2 引导程序签名校验失败，已删除文件：${err instanceof Error ? err.message : String(err)}`);
  }
}

function formatBytes(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
}

async function main() {
  const version = await readVersionSources();
  const numeric = numericVersion(version);
  const exe = path.join(root, 'src-tauri', 'target', 'release', 'astrlink.exe');
  const outputDir = path.join(root, 'dist-installer');
  const output = path.join(outputDir, `AstrLink_${version}_x64-setup.exe`);

  console.log(`[release] AstrLink ${version}（Windows 版本号 ${numeric}）`);

  if (!skipBuild) {
    console.log('[release] tauri build --no-bundle …');
    const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    await run(npx, ['tauri', 'build', '--no-bundle'], {
      shell: process.platform === 'win32',
    });
  } else {
    console.log('[release] --skip-build：复用现有 exe');
  }

  if (!(await exists(exe))) fail(`找不到构建产物：${exe}`);

  const iscc = await findIscc();
  console.log(`[release] ISCC：${iscc}`);
  await ensureWebView2Bootstrapper();
  await mkdir(outputDir, { recursive: true });

  console.log('[release] 编译 Inno Setup 安装包 …');
  await run(iscc, [
    `/DAppVersion=${version}`,
    `/DAppVersionNumeric=${numeric}`,
    `/DSourceExe=${exe}`,
    `/DOutputDir=${outputDir}`,
    path.join(root, 'installer', 'astrlink.iss'),
  ]);

  if (!(await exists(output))) fail(`安装包未生成：${output}`);
  const bytes = await readFile(output);
  const sha256 = createHash('sha256').update(bytes).digest('hex');

  console.log('\n[release] 完成');
  console.log(`  安装包：${output}`);
  console.log(`  大小：${formatBytes(bytes.length)}`);
  console.log(`  SHA-256：${sha256}`);
  console.log('\n发布命令（确认后手动执行）：');
  console.log(
    `  gh release create v${version} "${output}" --title "AstrLink v${version}" --generate-notes` +
      (version.includes('-') ? ' --prerelease' : ''),
  );
  console.log(
    '\n注意：GitHub Release 资产必须由 GitHub 返回 digest（sha256），否则应用会拒绝自动更新。',
  );
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
