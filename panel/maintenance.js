import path from 'node:path';
import { promises as fs, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const exists = file => fs.access(file).then(() => true, () => false);

export async function notices(root, acknowledge) {
  const entries = JSON.parse(await fs.readFile(path.join(root, 'updates/notices.json'), 'utf8'));
  const git = async (...args) => (await run('git', args, {
    cwd: root, windowsHide: true, timeout: 2500,
  })).stdout.trim();
  let state;
  try {
    state = path.resolve(root, await git('rev-parse', '--git-path', 'companion-update/notices'));
  } catch {
    return { entries, unread: [] };
  }
  const unread = [];
  // A pre-bootstrap updater cannot write .new. A recent fast-forward in the
  // local reflog distinguishes that first jump from a fresh clone/checkout.
  let previous;
  for (const entry of entries) {
    if (!/^[a-z0-9.-]+$/i.test(entry.id)) continue;
    const name = path.join(state, entry.id);
    if (acknowledge === entry.id) {
      await fs.mkdir(state, { recursive: true });
      await fs.writeFile(name + '.read', '');
    }
    if (await exists(name + '.read')) continue;
    if (await exists(name + '.new')) {
      unread.push(entry.id);
      continue;
    }
    if (previous === undefined) {
      previous = entries;
      const history = (await git('reflog', '-30', '--format=%H %gs')).split('\n');
      const before = history.findIndex(row => / (pull|merge) .*Fast-forward/i.test(row));
      if (before >= 0 && history[before + 1]) {
        const base = history[before + 1].split(' ')[0];
        const file = 'updates/notices.json';
        previous = await git('ls-tree', '--name-only', base, '--', file)
          ? JSON.parse(await git('show', base + ':' + file)) : [];
      }
    }
    if (!previous.some(old => old.id === entry.id)) {
      unread.push(entry.id);
      await fs.mkdir(state, { recursive: true });
      await fs.writeFile(name + '.new', 'legacy');
    }
  }
  return { entries, unread };
}

const legacyModel = 'models/embeddinggemma-2-text-270m.litertlm';
// SHA-256 of the original litert-community Hugging Face LFS object.
// Never remove a different model merely because its filename matches.
const modelHash = '2d079ee2f6f066b1f368e8d7c819f55214eaef1d0513b312321901f30ab286fb';
const venv = 'gatekeeper/.venv';
async function digest(file, format) {
  const hash = createHash('sha256');
  for await (const piece of createReadStream(file)) hash.update(piece);
  return hash.digest(format);
}

async function idle(root) {
  // Do not trust stale PID files. Refuse to clean if we cannot establish
  // whether Windows still has a process using the old interpreter/model.
  if (process.platform !== 'win32') return false;
  const script = `$ErrorActionPreference='Stop'
    $root=$env:COMPANION_CHECK_ROOT
    $matchesRoot=Get-CimInstance Win32_Process | Where-Object {
      $_.ExecutablePath -like '*python*.exe' -or $_.Name -like 'python*.exe'
    } | Where-Object {
      !$_.CommandLine -or $_.CommandLine -match 'gatekeeper|embeddinggemma-2-text-270m' -or
      ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($root,[StringComparison]::OrdinalIgnoreCase))
    }
    if ($matchesRoot) { 'busy' } else { 'idle' }`;
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, timeout: 8000, env: { ...process.env, COMPANION_CHECK_ROOT: root },
  });
  return stdout.trim() === 'idle';
}

function requireSafe(ok) {
  if (!ok) throw new Error('无法确认组件归属、内容或停用状态，已保留');
}

async function checked(file) {
  const stat = await fs.lstat(file);
  requireSafe(!stat.isSymbolicLink() && (stat.isDirectory() || (stat.isFile() && stat.nlink === 1)));
  return stat;
}

// Only the private Python venv created by the old setup is eligible. Check
// wheel inventories rather than guessing ownership from extensions alone.
async function verifyVenv(base, files) {
  const site = 'Lib/site-packages/';
  requireSafe(files.has('pyvenv.cfg') && files.has('Scripts/python.exe'));
  const config = await fs.readFile(path.join(base, 'pyvenv.cfg'), 'utf8');
  requireSafe(/^include-system-site-packages\s*=\s*false\s*$/mi.test(config));
  requireSafe(config.toLowerCase().includes(base.toLowerCase()) && !process.env.VIRTUAL_ENV);
  const known = new Map();
  const installed = new Set();
  for (const file of files.keys()) {
    const dist = file.match(/^Lib\/site-packages\/([\w.]+)-[^/]+\.dist-info\/RECORD$/);
    if (!dist) continue;
    installed.add(dist[1].toLowerCase().replaceAll('.', '_'));
    known.set(file, null);
    const records = await fs.readFile(path.join(base, file), 'utf8');
    for (const line of records.split(/\r?\n/)) {
      const match = line.match(/^(.+),sha256=([\w-]+),\d+$/);
      if (match) known.set(path.posix.normalize(site + match[1].replaceAll('\\','/')), match[2]);
    }
  }
  for (const name of ['mediapipe', 'uvicorn', 'fastapi', 'huggingface_hub']) requireSafe(installed.has(name));
  // Another project's extra distributions indicate a reused environment,
  // even if its wheel records and all hashes are valid.
  const normalized = name => name.toLowerCase().replace(/[-_.]+/g, '_');
  const allowed = new Set(['pip','setuptools','wheel','mediapipe','fastapi','uvicorn','huggingface_hub','pydantic','python_dotenv']);
  const deps = new Map();
  for (const [file, item] of files) {
    const meta = file.match(/^Lib\/site-packages\/([\w.]+)-[^/]+\.dist-info\/METADATA$/);
    if (!meta) continue;
    const text = await fs.readFile(item.path, 'utf8');
    const imports = [...text.matchAll(/^Requires-Dist:\s*([a-z0-9._-]+)/gim)];
    deps.set(normalized(meta[1]), imports.map(m => normalized(m[1])));
  }
  for (const name of allowed) for (const dep of deps.get(name) || []) allowed.add(dep);
  for (const name of installed) requireSafe(allowed.has(name));
  for (const [file, item] of files) {
    if (file === '.gitignore') {
      // Python 3.13+ creates this exact ignore file inside fresh venvs.
      const text = await fs.readFile(item.path, 'utf8');
      requireSafe(text.replaceAll('\r','').trim() === '# Created by venv; see https://docs.python.org/3/library/venv.html\n*');
      continue;
    }
    if (/^(pyvenv\.cfg|Scripts\/(pythonw?\.exe|activate(\.bat|\.ps1)?|deactivate\.bat))$/i.test(file)) continue;
    if (/\.dist-info\/REQUESTED$/.test(file) && !item.stat.size) continue;
    const source = file.replace(/__pycache__\/([^/]+)\.cpython-\d+(\.opt-\d+)?\.pyc$/, '$1.py');
    requireSafe(known.has(source));
    if (source === file && known.get(file)) requireSafe(await digest(item.path, 'base64url') === known.get(file));
  }
}

export async function inspectComponent(root, id, confirmation, isIdle = idle) {
  requireSafe(['model', 'venv'].includes(id));
  const folder = id === 'model' ? legacyModel : venv;
  const dir = await fs.realpath(root);
  const base = path.join(dir, folder);
  const result = { id, path: base, bytes: 0, safe: false };
  try {
    requireSafe((await checked(path.dirname(base))).isDirectory());
    const files = new Map(), directories = [];
    async function visit(file) {
      const stat = await checked(file);
      if (stat.isDirectory()) {
        requireSafe(id === 'venv');
        const children = await fs.readdir(file);
        // Empty personal folders have no package inventory to verify.
        if (!children.length) requireSafe(path.relative(base, file) === 'Include');
        for (const child of children) await visit(path.join(file, child));
        directories.push(file);
      } else {
        result.bytes += stat.size;
        files.set(path.relative(base, file).split(path.sep).join('/'), { path: file, stat });
      }
    }
    await visit(base);
    if (id === 'model') requireSafe(await digest(base, 'hex') === modelHash);
    else await verifyVenv(base, files);
    requireSafe(await isIdle(dir));
    if (confirmation !== undefined) {
      requireSafe(confirmation?.exclusive === true && confirmation.path === base && confirmation.bytes === result.bytes);
      // Delete only the verified inventory. Never recursively remove anything
      // added after preview, and never take a path from the request.
      for (const { path: file, stat } of files.values()) {
        const current = await checked(file);
        requireSafe(current.ino === stat.ino && current.ctimeMs === stat.ctimeMs && path.relative(file, await fs.realpath(file)) === '');
        await fs.unlink(file);
      }
      for (const folder of directories) await fs.rmdir(folder);
      result.removed = true;
    }
    result.safe = true;
  } catch (err) {
    if (!confirmation && err.code === 'ENOENT') return null;
    result.reason = '未能确认独占、内容或停用状态，无法自动清理。';
  }
  return result;
}
