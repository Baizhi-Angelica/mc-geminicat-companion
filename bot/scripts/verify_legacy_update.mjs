/**
 * node bot/scripts/verify_legacy_update.mjs [旧提交，默认 1853d77]
 * 仅对本地临时裸库切换 main。请在候选提交已提交且含旧版历史时运行。
 * Windows 从旧快捷方式进入。其他平台以 pwsh 直接运行它指向的原版脚本。
 * 这个夹具专测更新时序，不负责启动玩家的服务或修改现有安装。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-upgrade-'));
const remote = path.join(temp, 'remote.git');
const windows = process.platform === 'win32';
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(?:GIT_|COMPANION_|PAPER_|MC_|GATEKEEPER_|DATA_DIR|PANEL_PORT|BOT_CONTROL_PORT)/i.test(key)) delete env[key];
}

function run(cwd, exe, args, status = 0) {
  const result = spawnSync(exe, args, { cwd, env, input: exe === 'cmd.exe' ? '\n' : undefined, encoding: 'utf8', timeout: 60000 });
  if (result.error) throw result.error;
  assert.equal(result.status, status, exe + '\n' + result.stdout + result.stderr);
  return result.stdout.trim();
}
const git = (cwd, ...args) => run(cwd, 'git', args);
function put(dir, name, content) {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}
function update(dir, status = 0) {
  // 隔离副本没有活动服务。绝不让测试触碰主机上的私服进程。
  if (windows) {
    return run(path.join(dir, '开玩点这里'), 'cmd.exe', ['/d', '/c', '4_一键更新.bat', '-SkipStop'], status);
  }
  return run(dir, 'pwsh', ['-NoProfile', '-File', './update.ps1', '-SkipStop'], status);
}

try {
  if (!windows) {
    const shim = put(temp, 'git.exe', '#!/bin/sh\nexec git "$@"\n');
    fs.chmodSync(shim, 0o755);
    env.PATH = temp + path.delimiter + env.PATH;
  }
  const old = git(root, 'rev-parse', '--verify', (process.argv[2] || '1853d77') + '^{commit}');
  const candidate = git(root, 'rev-parse', 'HEAD');
  assert.notEqual(old, candidate);
  git(root, 'merge-base', '--is-ancestor', old, candidate);
  git(root, 'clone', '--quiet', '--bare', '--local', root, remote);
  const setMain = sha => git(remote, 'update-ref', 'refs/heads/main', sha);
  for (const variant of ['venv', 'clean', 'retry', 'pending']) {
    const dir = path.join(temp, '本地 repo ' + variant);
    setMain(old);
    git(temp, 'clone', '--quiet', '--local', '--branch', 'main', remote, dir);
    const head = () => git(dir, 'rev-parse', 'HEAD');
    assert.equal(head(), old);
    const read = name => fs.readFileSync(path.join(dir, name));
    const requirements = read('gatekeeper/requirements.txt');
    const oldScript = read('update.ps1');
    const paper = 'paper_server_1.21.11/';
    const skins = paper + 'plugins/GeminiVillageWand/cpm_skins';
    const keep = new Map([
      ['.env', 'OWNER_USERNAME=Alice\nGATEKEEPER_PORT=18767\nCUSTOM_SECRET=fixture\n'],
      ['data/running_pids.json', '{"gatekeeper":1,"gatekeeperPort":8765}'],
      ['data/structured_memory.json', '{"episodes":["保留"]}'],
      [paper + 'plugins/GeminiVillageWand.jar', 'unchanged plugin'],
      [paper + 'world/level.dat', 'world'], [paper + 'server.properties', 'server-port=25565'],
      [paper + 'plugins/SkinsRestorer/skins/custom.customskin', 'skin'],
      ['开玩点这里/4_一键更新.bat', read('4_一键更新.bat')],
    ]);
    // 故意放入不可执行的 Python。旧逻辑一旦进入 pip 分支，首次升级就会失败。
    if (variant !== 'clean') keep.set('gatekeeper/.venv/Scripts/python.exe', 'must not run');
    for (const [key, value] of keep) put(dir, key, value);
    const marker = path.join(dir, '.git/companion-update-pending');
    if (variant === 'pending') fs.writeFileSync(marker, old);
    setMain(candidate);
    if (variant === 'retry') {
      const obstruction = put(dir, skins, 'simulate skin sync failure after pull');
      update(dir, 1);
      assert.equal(head(), candidate);
      assert.equal(fs.readFileSync(marker, 'utf8').trim(), old);
      fs.unlinkSync(obstruction);
    }
    for (const pass of [1, 2]) {
      update(dir);
      assert.equal(head(), candidate);
      assert.notDeepEqual(read('update.ps1'), oldScript);
      assert.equal(fs.existsSync(marker), false);
      assert.deepEqual(read('gatekeeper/requirements.txt'), requirements);
      assert.equal(git(dir, 'diff', '--no-renames', '--name-only', old, candidate, '--', 'gatekeeper/requirements.txt'), '');
      assert.equal(fs.existsSync(path.join(dir, 'gatekeeper/.venv')), variant !== 'clean');
      assert.equal(fs.readdirSync(path.join(dir, skins)).filter(x => x.endsWith('.b64')).length, 6);
      for (const [key, value] of keep) assert.deepEqual(read(key), Buffer.from(value), key);
      console.log(variant, pass, head().slice(0, 8), 'ok');
    }
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
