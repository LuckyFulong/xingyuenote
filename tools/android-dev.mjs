import { existsSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const androidDir = join(root, 'android');
const assetsConfigPath = join(androidDir, 'app', 'src', 'main', 'assets', 'capacitor.config.json');
const debugApkPath = join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const liveReloadApkPath = join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-dev-livereload.apk');

function findAdb() {
  const candidates = [
    process.env.ANDROID_HOME && join(process.env.ANDROID_HOME, 'platform-tools', 'adb.exe'),
    process.env.ANDROID_SDK_ROOT && join(process.env.ANDROID_SDK_ROOT, 'platform-tools', 'adb.exe'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const which = spawnSync('adb', ['version'], { shell: true, encoding: 'utf8' });
  return which.status === 0 ? 'adb' : null;
}

function listConnectedDevices(adb) {
  if (!adb) return [];
  const res = spawnSync(adb, ['devices'], { encoding: 'utf8' });
  if (res.status !== 0) return [];
  return res.stdout
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line && /\tdevice$/.test(line))
    .map((line) => line.split('\t')[0]);
}

function firstLanIp() {
  const nets = networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return null;
}

function runOrThrow(command, args, cwd = root) {
  const res = spawnSync(command, args, { cwd, stdio: 'inherit', shell: true });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function parseArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

const subcommand = process.argv[2] ?? 'dev-apk';
const adb = findAdb();

if (subcommand === 'reverse') {
  const port = Number(parseArgValue('--port') ?? '5173');
  if (!adb) {
    console.error('[android-dev] 未找到 adb.exe，请检查 Android SDK platform-tools。');
    process.exit(1);
  }
  const devices = listConnectedDevices(adb);
  if (devices.length === 0) {
    console.error('[android-dev] 未检测到已授权的 USB 调试手机，请开启手机开发者选项和 USB 调试后重试。');
    process.exit(1);
  }
  runOrThrow(adb, ['reverse', `tcp:${port}`, `tcp:${port}`]);
  console.log(`[android-dev] 已建立 USB 端口转发：手机 127.0.0.1:${port} -> 电脑 127.0.0.1:${port}`);
  process.exit(0);
}

if (subcommand === 'dev-apk') {
  const useLan = process.argv.includes('--lan');
  const explicitUrl = parseArgValue('--url');
  const port = Number(parseArgValue('--port') ?? '5173');
  const lanIp = useLan ? firstLanIp() : null;
  if (useLan && !lanIp) {
    console.error('[android-dev] 未找到可用的局域网 IPv4 地址，请改用 --url http://<IP>:5173 或 USB 模式。');
    process.exit(1);
  }
  const serverUrl = explicitUrl ?? (lanIp ? `http://${lanIp}:${port}` : `http://127.0.0.1:${port}`);

  console.log(`[android-dev] 1/4 同步前端资源 (pnpm run cap:sync)...`);
  runOrThrow('pnpm', ['run', 'cap:sync']);

  console.log(`[android-dev] 2/4 写入真机热重载开发配置 (${serverUrl})...`);
  const config = JSON.parse(readFileSync(assetsConfigPath, 'utf8'));
  config.server = { url: serverUrl, cleartext: true };
  writeFileSync(assetsConfigPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

  console.log(`[android-dev] 3/4 编译 Live Reload 测试 APK...`);
  runOrThrow('gradlew.bat', ['assembleDebug', '--init-script', 'init-mirrors.gradle'], androidDir);
  copyFileSync(debugApkPath, liveReloadApkPath);
  console.log(`[android-dev] 已生成热重载 APK: ${liveReloadApkPath}`);

  console.log(`[android-dev] 4/4 检查真机连接...`);
  const devices = listConnectedDevices(adb);
  if (adb && devices.length > 0) {
    if (serverUrl.includes('127.0.0.1') || serverUrl.includes('localhost')) {
      spawnSync(adb, ['reverse', `tcp:${port}`, `tcp:${port}`], { stdio: 'inherit' });
    }
    runOrThrow(adb, ['install', '-r', liveReloadApkPath]);
    console.log('[android-dev] 已自动安装到手机并开启端口转发！后续修改代码直接热更新。');
  } else {
    console.log('[android-dev] 未检测到已连接的 USB 手机，跳过自动安装。');
    console.log(`[android-dev] 请将以上 APK 装到手机，并运行以下两条命令开启热更新：`);
    if (serverUrl.includes('127.0.0.1') || serverUrl.includes('localhost')) {
      console.log(`  1) 连接手机后运行: pnpm run android:reverse`);
      console.log(`  2) 确保电脑端 dev 服务运行中: pnpm dev`);
    } else {
      console.log(`  1) 确保电脑端运行局域网监听: pnpm run dev:lan`);
    }
  }
  process.exit(0);
}

console.error(`未知子命令: ${subcommand}（支持 dev-apk, reverse）`);
process.exit(1);
