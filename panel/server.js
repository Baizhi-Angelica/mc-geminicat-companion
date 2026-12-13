/**
 * GeminiCat 控制面板本地后端（仅监听 127.0.0.1:8780）
 * 汇总 Paper 私服、Gatekeeper 门控、GeminiCat Bot 实时状态、皮肤资源、.env 配置热修改与备用 API 连通性探测
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testProviderConnection, getConfiguredBackupProviders } from '../bot/src/plannerBridge.js';
import { getPublicTtsStatus } from '../bot/src/ttsProvider.js';
import { CHEST_CATEGORIES } from '../bot/src/baseState.js';
import { getArmorSetsCatalog } from '../bot/src/millenaireGear.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const COMPANION_ROOT = path.resolve(PROJECT_ROOT, '..');
const ENV_PATH = path.resolve(PROJECT_ROOT, process.env.COMPANION_ENV_FILE || '.env');
// A launcher can override file settings for a single isolated instance.
const runtimeOverrides = Object.fromEntries([
  'DATA_DIR', 'PAPER_DIR', 'PAPER_SERVER_DIR', 'MC_HOST', 'MC_PORT', 'MC_RCON_PORT',
  'MC_RCON_PASS', 'PANEL_PORT', 'GATEKEEPER_HOST', 'GATEKEEPER_PORT', 'BOT_CONTROL_PORT',
].filter(key => process.env[key]).map(key => [key, process.env[key]]));
const PUBLIC_DIR = path.join(__dirname, 'public');

function parseDotEnv(text) {
  const out = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

let cachedEnvMtimeMs = -1;
let cachedEnvMap = {};

function loadFreshEnv(force = false) {
  if (!fs.existsSync(ENV_PATH)) {
    cachedEnvMtimeMs = -1;
    cachedEnvMap = runtimeOverrides;
    return cachedEnvMap;
  }
  try {
    const stat = fs.statSync(ENV_PATH);
    if (!force && stat.mtimeMs === cachedEnvMtimeMs) {
      return cachedEnvMap;
    }
    const parsed = { ...parseDotEnv(fs.readFileSync(ENV_PATH, 'utf-8')), ...runtimeOverrides };
    for (const [k, v] of Object.entries(parsed)) {
      process.env[k] = v;
    }
    cachedEnvMtimeMs = stat.mtimeMs;
    cachedEnvMap = parsed;
    return parsed;
  } catch {
    return cachedEnvMap;
  }
}

loadFreshEnv();

const DATA_DIR = path.resolve(PROJECT_ROOT, process.env.DATA_DIR || 'data');
const PANEL_PORT = Number(process.env.PANEL_PORT || 8780);
const BOT_CONTROL_URL = `http://127.0.0.1:${process.env.BOT_CONTROL_PORT || 8766}`;
const GATEKEEPER_URL = `http://${process.env.GATEKEEPER_HOST || '127.0.0.1'}:${process.env.GATEKEEPER_PORT || 8765}`;

function maskSecret(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function updateEnvFile(patch) {
  const existing = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf-8') : '';
  const lines = existing.split(/\r?\n/);
  const remaining = { ...patch };

  const updated = lines.map((line) => {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) return line;
    const key = m[1];
    if (Object.prototype.hasOwnProperty.call(remaining, key)) {
      const nextVal = String(remaining[key] ?? '').replace(/[\r\n]/g, '');
      delete remaining[key];
      return `${key}=${nextVal}`;
    }
    return line;
  });

  for (const [k, v] of Object.entries(remaining)) {
    updated.push(`${k}=${String(v ?? '').replace(/[\r\n]/g, '')}`);
  }

  fs.writeFileSync(ENV_PATH, updated.join('\n'), 'utf-8');
  loadFreshEnv(true);
}

function checkTcpPort(host, port, timeoutMs = 450) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, host);
  });
}

async function fetchJsonSafe(url, options = {}, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function readJsonFileSafe(p, fallback) {
  try {
    if (!fs.existsSync(p)) return fallback;
    return JSON.parse(fs.readFileSync(p, 'utf-8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function isEnvFlagEnabled(val, defaultVal = true) {
  if (val === undefined || val === null || String(val).trim() === '') return defaultVal;
  return !['0', 'false', 'no', 'off'].includes(String(val).trim().toLowerCase());
}

function resolveSkinVariant(env) {
  const raw = String(env?.CPM_SKIN_VARIANT || '').trim().toLowerCase();
  if (['kimono', 'starry_dress', 'vanilla'].includes(raw)) return raw;
  return isEnvFlagEnabled(env?.CPM_3D_SKIN_ENABLED, false) ? 'kimono' : 'vanilla';
}

let cachedWandCatalog = null;
function getWandCatalogSummaries() {
  if (cachedWandCatalog) return cachedWandCatalog;
  const catalogPath = path.join(PROJECT_ROOT, 'bot', 'blueprints', 'millenaire_catalog.json');
  const rawList = readJsonFileSafe(catalogPath, []);
  if (!Array.isArray(rawList) || !rawList.length) return [];
  cachedWandCatalog = rawList.map((bp) => {
    const levels = Array.isArray(bp.levels) ? bp.levels : [];
    const maxLevel = levels.reduce((m, l) => Math.max(m, Number(l.level || 0)), 0);
    const totalBlocks = levels.reduce((acc, l) => acc + (l.blocks?.length || 0), 0);
    return {
      id: bp.id,
      name: bp.name,
      culture: bp.culture,
      icon: bp.icon,
      category: bp.category,
      building_orientation: Number(bp.building_orientation || 0),
      width: bp.width,
      height: bp.height,
      depth: bp.depth,
      maxLevel,
      totalBlocks,
      levels: levels.map((l) => ({
        level: l.level,
        blockCount: l.blocks?.length || 0,
        footprint: l.footprint,
      })),
    };
  });
  return cachedWandCatalog;
}

function computeOfflineWarehouseIron(offlineBase) {
  let total = 0;
  for (const chest of offlineBase?.sharedChests || []) {
    const items = chest?.items || {};
    total +=
      Number(items.iron_ingot || 0) +
      Number(items.iron_block || 0) * 9 +
      Number(items.raw_iron || 0) +
      Number(items.raw_iron_block || 0) * 9;
  }
  return total;
}

async function forwardBotPost(endpointPath, payload, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${BOT_CONTROL_URL}${endpointPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
      signal: controller.signal,
    });
    const text = await res.text();
    let data = {};
    try {
      data = JSON.parse(text || '{}');
    } catch {
      data = { ok: res.ok, error: text || `HTTP ${res.status}` };
    }
    return { reachable: true, status: res.status, data };
  } catch {
    return { reachable: false, status: 503, data: null };
  } finally {
    clearTimeout(timer);
  }
}

function readRecentLogs(limit = 22) {
  const logPath = path.join(DATA_DIR, 'bot.log');
  try {
    if (!fs.existsSync(logPath)) return [];
    const stat = fs.statSync(logPath);
    if (stat.size <= 0) return [];
    // 仅从文件尾部读取最多 24KB，避免长挂机产生大日志时每 2.5s 全量 readFileSync
    const tailBytes = Math.min(stat.size, 24576);
    const buf = Buffer.allocUnsafe(tailBytes);
    const fd = fs.openSync(logPath, 'r');
    try {
      fs.readSync(fd, buf, 0, tailBytes, stat.size - tailBytes);
    } finally {
      fs.closeSync(fd);
    }
    const text = buf.toString('utf-8');
    const lines = text.split(/\r?\n/).filter(Boolean);
    if (tailBytes < stat.size && lines.length > 1) {
      lines.shift();
    }
    return lines.slice(-limit);
  } catch {
    return [];
  }
}

function buildPublicTtsConfig(env) {
  return getPublicTtsStatus({
    enabled: isEnvFlagEnabled(env.TTS_ENABLED, false),
    provider: (env.TTS_PROVIDER || 'disabled').trim().toLowerCase(),
    baseUrl: (env.TTS_BASE_URL || '').trim(),
    apiKey: (env.TTS_API_KEY || '').trim(),
    model: (env.TTS_MODEL || '').trim(),
    voice: (env.TTS_VOICE || '').trim(),
    format: (env.TTS_FORMAT || 'wav').trim().toLowerCase(),
    sampleRate: Number(env.TTS_SAMPLE_RATE || 24000) || 24000,
  });
}

function buildPublicConfig(env) {
  const backups = getConfiguredBackupProviders(env).map((b) => ({
    id: b.id,
    label: b.label,
    configured: b.configured,
    hasKey: Boolean(b.apiKey),
    maskedKey: maskSecret(b.apiKey),
    baseUrl: b.baseUrl,
    model: b.model,
  }));

  return {
    ownerUsername: env.OWNER_USERNAME || '',
    mcUsername: env.MC_USERNAME || 'GeminiCat',
    mcVersion: env.MC_VERSION || '1.21.11',
    plannerBackend: env.PLANNER_BACKEND || 'agy',
    plannerProvider: env.PLANNER_MODEL_PROVIDER || 'antigravity-acp',
    plannerModel: env.PLANNER_MODEL || 'gemini-4-hydrogen-low',
    plannerEffort: env.PLANNER_EFFORT || 'low',
    plannerCooldownMs: Number(env.PLANNER_COOLDOWN_MS || 4000),
    proactiveIntervalMs: Number(env.PROACTIVE_TASK_INTERVAL_MS || 120000),
    progressCheckinIntervalMs: Number(env.PROGRESS_CHECKIN_INTERVAL_MS || 900000),
    offlineChoreMaxMinutes: Number(env.OFFLINE_CHORE_MAX_MINUTES ?? 60),
    voiceHearDistance: Number(env.VOICE_HEAR_MAX_DISTANCE || 20),
    buildStepDelayMs: Number(env.BUILD_STEP_DELAY_MS || 140),
    cpm3dSkinEnabled: resolveSkinVariant(env) !== 'vanilla',
    cpmSkinVariant: resolveSkinVariant(env),
    backupOrder: env.BACKUP_API_ORDER || 'deepseek,glm,gemini,custom',
    backups,
    ttsConfig: buildPublicTtsConfig(env),
  };
}

function runPsScriptDetached(scriptPath) {
  spawn(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    { detached: true, stdio: 'ignore', windowsHide: false }
  ).unref();
}

// The launcher and the panel share one save/exit state machine.
let shutdownStage = 'checking';
let shutdownTask = null;

function stopStackSafely() {
  if (shutdownTask) return shutdownTask;
  shutdownStage = 'checking';
  shutdownTask = new Promise(resolve => {
    const child = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(PROJECT_ROOT, 'stop_everything.ps1'),
    ], { cwd: PROJECT_ROOT, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      for (const match of output.matchAll(/\[shutdown\] ([^\r\n]+)/g)) shutdownStage = match[1];
    });
    child.stderr.on('data', chunk => console.warn('[shutdown]', String(chunk)));
    child.on('error', err => resolve({ ok: false, message: err.message }));
    child.on('close', code => {
      const ok = code === 0 && ['confirmed','already_offline'].includes(shutdownStage);
      const message = !ok ? `关服未确认（${shutdownStage}），请检查 Paper 和 RCON 后重试。`
        : shutdownStage === 'confirmed' ? 'Paper 已确认存档并退出，Bot 与 Gatekeeper 已关闭。'
          : 'Paper 已离线，本次没有执行存档。Bot 与 Gatekeeper 已关闭。';
      resolve({ ok, stage: shutdownStage, message });
    });
  }).finally(() => { shutdownTask = null; });
  return shutdownTask;
}

let cachedVersionCheck = null;
let cachedVersionCheckAt = 0;

function readLocalGitInfo() {
  const runGit = (args) => {
    try {
      return execFileSync('git', args, { cwd: PROJECT_ROOT, encoding: 'utf-8', timeout: 3000 }).trim();
    } catch {
      return '';
    }
  };
  const localCommit = runGit(['rev-parse', 'HEAD']);
  const localBranch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']) || 'main';
  const localDate = runGit(['log', '-1', '--format=%cI']);
  const localMessage = runGit(['log', '-1', '--format=%s']);
  const remoteUrlRaw = runGit(['remote', 'get-url', 'origin']);
  let repoSlug = 'Baizhi-Angelica/mc-geminicat-companion';
  const slugMatch = remoteUrlRaw.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i);
  if (slugMatch) repoSlug = slugMatch[1];

  return {
    localCommit,
    localShort: localCommit ? localCommit.slice(0, 7) : 'unknown',
    localBranch,
    localDate,
    localMessage,
    repoSlug,
    repoUrl: `https://github.com/${repoSlug}`,
  };
}

function buildAgentUpdatePrompt(info) {
  const repoPath = PROJECT_ROOT;
  const changesText = Array.isArray(info.recentCommits) && info.recentCommits.length
    ? info.recentCommits.map((c, idx) => `   ${idx + 1}. [${c.short}] ${c.message}`).join('\n')
    : `   - [${info.remoteShort || 'latest'}] ${info.remoteMessage || 'GitHub main 最新更新'}`;

  return [
    '你是一个严谨的本地项目更新助手。请严格按照下面 7 个步骤，按顺序逐条执行命令，将我的 Minecraft AI 伙伴项目（mc-geminicat-companion）更新到 GitHub 最新版本。',
    '',
    '【项目信息】',
    `- 本地仓库路径：${repoPath}`,
    `- GitHub 仓库：${info.repoUrl}`,
    `- 当前本地版本：${info.localShort}（分支：${info.localBranch}）`,
    `- GitHub 最新版本：${info.remoteShort || 'main 最新'}（落后 ${info.behindBy ?? '未知'} 个提交）`,
    '- 本次主要更新内容：',
    changesText,
    '',
    '【严禁事项（红线，务必遵守）】',
    '1. 绝对不要修改、覆盖或删除 `.env`、`data/`、`models/`、`paper_server_1.21.11/world*`、`开玩点这里/`。',
    '2. 绝对不要自己手动重写或删改源码文件，只允许通过 `git pull` 拉取官方最新代码。',
    '3. 每一步命令必须等上一步成功后再执行；如果任意一步报错，立刻停止并把完整报错原样发给我，不要盲目重试或强行 `git reset --hard`。',
    '',
    '【必须严格按顺序执行的 7 个步骤（Windows PowerShell）】',
    '',
    '步骤 1：进入项目目录并确认路径正确',
    `cd "${repoPath}"`,
    'pwd',
    '',
    '步骤 2：先安全停止正在运行的私服、Gatekeeper 与猫猫 Bot（防止文件占用）',
    'powershell -NoProfile -ExecutionPolicy Bypass -File .\stop_everything.ps1',
    '',
    '步骤 3：检查本地是否有未提交改动；如果有，先暂存备份（绝不丢数据）',
    'git status --short',
    '# 如果上面有输出改动文件，先执行下面这句；如果输出为空则跳过：',
    'git stash push -u -m "auto-backup-before-update"',
    '',
    '步骤 4：拉取 GitHub main 分支最新代码',
    'git fetch origin main',
    'git checkout main',
    'git pull --ff-only origin main',
    'git rev-parse --short HEAD',
    '# 确认最后一行输出的短提交号与 GitHub 最新版本一致。',
    '',
    '步骤 5：更新 Bot 与控制面板所需的 Node.js 依赖（如有新增依赖）',
    'cd bot',
    'npm install',
    'cd ..',
    '',
    '步骤 6：重新编译 Paper 服务端插件 GeminiVillageWand.jar（仅当 paper_server_1.21.11 目录存在时执行）',
    'if (Test-Path ".\paper_server_1.21.11") { powershell -NoProfile -ExecutionPolicy Bypass -File .\paper_plugin_wand\build_plugin.ps1 }',
    '',
    '步骤 7：做最基本的语法自检并向我汇报完成',
    'node --check bot/src/index.js',
    'node --check panel/server.js',
    '',
    '【完成后请按下面格式回复我】',
    '- 更新前版本 -> 更新后版本（7 位提交号）',
    '- 依赖与插件编译结果（成功 / 跳过）',
    '- 提醒我双击 `0_GeminiCat控制面板.bat` 并点击「▶ 一键启动全部」即可体验新版本。',
  ].join('\n');
}

async function checkGithubVersion(force = false) {
  const now = Date.now();
  if (!force && cachedVersionCheck && now - cachedVersionCheckAt < 5 * 60 * 1000) {
    return cachedVersionCheck;
  }

  const local = readLocalGitInfo();
  const result = {
    ok: true,
    checkedAt: new Date(now).toISOString(),
    ...local,
    remoteCommit: '',
    remoteShort: '',
    remoteDate: '',
    remoteMessage: '',
    remoteUrl: `${local.repoUrl}/commits/main`,
    upToDate: null,
    updateAvailable: false,
    behindBy: 0,
    recentCommits: [],
    error: '',
  };

  try {
    const ghHeaders = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'GeminiCat-ControlPanel',
    };
    const latest = await fetchJsonSafe(
      `https://api.github.com/repos/${local.repoSlug}/commits/main`,
      { headers: ghHeaders },
      5500
    );
    if (!latest || !latest.sha) {
      result.error = '暂时无法连接 GitHub API（可稍后重试或检查本机网络/代理）';
    } else {
      result.remoteCommit = latest.sha;
      result.remoteShort = latest.sha.slice(0, 7);
      result.remoteDate = latest.commit?.committer?.date || latest.commit?.author?.date || '';
      result.remoteMessage = String(latest.commit?.message || '').split(/\r?\n/)[0].trim();
      result.remoteUrl = latest.html_url || `${local.repoUrl}/commits/main`;

      if (local.localCommit && local.localCommit === latest.sha) {
        result.upToDate = true;
        result.updateAvailable = false;
        result.behindBy = 0;
      } else if (local.localCommit) {
        const cmp = await fetchJsonSafe(
          `https://api.github.com/repos/${local.repoSlug}/compare/${local.localCommit}...main`,
          { headers: ghHeaders },
          5500
        );
        if (cmp && typeof cmp.ahead_by === 'number') {
          result.behindBy = cmp.ahead_by;
          result.upToDate = cmp.ahead_by === 0;
          result.updateAvailable = cmp.ahead_by > 0;
          if (Array.isArray(cmp.commits)) {
            result.recentCommits = cmp.commits
              .slice(-6)
              .reverse()
              .map((c) => ({
                short: String(c.sha || '').slice(0, 7),
                message: String(c.commit?.message || '').split(/\r?\n/)[0].trim(),
              }));
          }
        } else {
          result.upToDate = null;
          result.updateAvailable = false;
          result.behindBy = 0;
        }
      }
    }
  } catch (err) {
    result.error = err?.message || '检查更新失败';
  }

  result.updatePrompt = buildAgentUpdatePrompt(result);
  if (!result.error) {
    cachedVersionCheck = result;
    cachedVersionCheckAt = now;
  }
  return result;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };
    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        const err = new Error('Request body too large');
        err.statusCode = 413;
        req.destroy();
        done(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8');
      try {
        done(null, JSON.parse(raw || '{}'));
      } catch {
        done(null, {});
      }
    });
    req.on('error', (err) => done(err));
    req.on('aborted', () => done(new Error('Request aborted')));
  });
}

function streamFileSafe(res, filePath, headers) {
  const stream = fs.createReadStream(filePath);
  stream.on('open', () => {
    if (!res.headersSent) {
      res.writeHead(200, headers);
    }
    stream.pipe(res);
  });
  stream.on('error', (err) => {
    console.warn(`[Panel] 读取静态文件失败 (${path.basename(filePath)}):`, err?.message || err);
    if (!res.headersSent) {
      res.writeHead(err?.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(err?.code === 'ENOENT' ? 'File not found' : 'Failed to read file');
    } else {
      try { res.destroy(); } catch {}
    }
  });
}

const server = http.createServer(async (req, res) => {
  try {
  const urlObj = new URL(req.url || '/', `http://127.0.0.1:${PANEL_PORT}`);
  const urlPath = urlObj.pathname;

  // Static UI & skin assets
  if (req.method === 'GET' && (urlPath === '/' || urlPath === '/index.html')) {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf-8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/skin.png') {
    const skinPath = [
      path.join(PROJECT_ROOT, 'skins', 'gemini_mc_skin_slim.png'),
      path.join(COMPANION_ROOT, 'skins', 'gemini_mc_skin_slim.png'),
      path.join(PROJECT_ROOT, 'assets', 'skins', 'gemini_mc_skin_slim.png'),
    ].find((p) => fs.existsSync(p));
    if (skinPath) {
      streamFileSafe(res, skinPath, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' });
      return;
    }
    res.writeHead(404);
    res.end('skin not found');
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/skin_preview.png') {
    const prevPath = [
      path.join(PROJECT_ROOT, 'skins', 'gemini_mc_skin_preview.png'),
      path.join(COMPANION_ROOT, 'skins', 'gemini_mc_skin_preview.png'),
      path.join(PROJECT_ROOT, 'assets', 'skins', 'gemini_mc_skin_preview.png'),
    ].find((p) => fs.existsSync(p));
    if (prevPath) {
      streamFileSafe(res, prevPath, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' });
      return;
    }
    res.writeHead(404);
    res.end('preview not found');
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/cpm_preview.png') {
    const variant = String(urlObj.searchParams.get('variant') || resolveSkinVariant(loadFreshEnv())).toLowerCase();
    const fileName = variant === 'starry_dress' ? 'gemini_cat_starry_dress_preview.png' : 'gemini_cat_cpm_preview.png';
    const cpmPrev = path.join(PROJECT_ROOT, 'assets', 'cpm', fileName);
    if (fs.existsSync(cpmPrev)) {
      streamFileSafe(res, cpmPrev, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' });
      return;
    }
    res.writeHead(404);
    res.end('cpm preview not found');
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/cpm_model.cpmproject') {
    const variant = String(urlObj.searchParams.get('variant') || resolveSkinVariant(loadFreshEnv())).toLowerCase();
    const fileName = variant === 'starry_dress' ? 'gemini_cat_starry_dress.cpmproject' : 'gemini_cat_model.cpmproject';
    const cpmProj = path.join(PROJECT_ROOT, 'assets', 'cpm', fileName);
    if (fs.existsSync(cpmProj)) {
      streamFileSafe(res, cpmProj, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'no-cache',
      });
      return;
    }
    res.writeHead(404);
    res.end('cpm project not found');
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/last_vision.png') {
    const visionPath = path.join(DATA_DIR, 'last_vision.png');
    if (fs.existsSync(visionPath)) {
      streamFileSafe(res, visionPath, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' });
      return;
    }
    res.writeHead(404, { 'Cache-Control': 'no-cache' });
    res.end('last_vision.png not captured yet');
    return;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method === 'GET' && urlPath === '/api/dashboard') {
    const env = loadFreshEnv();
    const [paperUp, gkHealth, botState] = await Promise.all([
      checkTcpPort(env.MC_HOST || '127.0.0.1', Number(env.MC_PORT || 25565)),
      fetchJsonSafe(`${GATEKEEPER_URL}/health`, {}, 1000),
      fetchJsonSafe(`${BOT_CONTROL_URL}/state`, {}, 1000),
    ]);

    const wandCatalog = getWandCatalogSummaries();
    const publicTts = buildPublicTtsConfig(env);

    let effectiveBotState = botState;
    if (!effectiveBotState) {
      const offlineBase = readJsonFileSafe(path.join(DATA_DIR, 'base_state.json'), {
        home: null,
        sharedChests: [],
        introducedTips: [],
        ironKitUnlocked: false,
      });
      const offlineMemories = readJsonFileSafe(path.join(DATA_DIR, 'memory.json'), []);
      const offlineStructured = readJsonFileSafe(path.join(DATA_DIR, 'structured_memory.json'), {
        landmarks: [],
        episodes: offlineMemories.slice(-20).map((m) => ({
          ts: m.ts || null,
          title: '历史记忆',
          mood: 'cozy',
          summary: m.fact || '',
        })),
        emotion: {
          mood: 'energetic',
          label: '元气满满',
          ttsStyle: '甜美俏皮、元气满满的二次元猫娘少女',
          valence: 0.8,
          reason: '离线待机',
        },
      });
      const offlineVillage = readJsonFileSafe(path.join(DATA_DIR, 'village_buildings.json'), {
        buildings: [],
        activeJob: null,
      });
      const visionPath = path.join(DATA_DIR, 'last_vision.png');
      let offlineVisionAt = null;
      try {
        if (fs.existsSync(visionPath)) {
          offlineVisionAt = fs.statSync(visionPath).mtime.toISOString();
        }
      } catch {}
      const offlineHearDist = Number(env.VOICE_HEAR_MAX_DISTANCE || 20);
      const offlineBuildDelay = Number(env.BUILD_STEP_DELAY_MS || 140);
      effectiveBotState = {
        connected: false,
        username: env.MC_USERNAME || 'GeminiCat',
        version: env.MC_VERSION || '1.21.11',
        ownerUsername: env.OWNER_USERNAME || '',
        ownerOnline: false,
        hasOwnerJoinedThisSession: false,
        companionMode: 'offline',
        proactiveEnabled: true,
        pausedAtHome: false,
        guardMode: false,
        isBusy: false,
        isPlanning: false,
        vitals: { hp: 20, food: 20, pos: null, time: 'day', held: 'empty', freeSlots: 36, ownerDist: null },
        equipment: { head: null, torso: null, legs: null, feet: null, offhand: null, hand: null },
        inventory: [],
        activePlan: null,
        recentOutcomes: [],
        memories: offlineMemories.slice(-12),
        recentChat: [],
        base: {
          home: offlineBase.home,
          sharedChests: offlineBase.sharedChests || [],
          aggregatedChestItems: {},
          introducedTips: offlineBase.introducedTips || [],
          next121Tips: [],
        },
        planner: { lastBackend: null, lastModel: null, lastLatencyMs: null, quotaFallbackActive: false, totalCalls: 0, fallbackCalls: 0 },
        voice: {
          enabled: isEnvFlagEnabled(env.VOICE_ENABLED, true),
          connected: false,
          handshakeStage: 'offline',
          serverPort: null,
          hearDistance: offlineHearDist,
          speaking: false,
          lastTranscript: null,
          lastTranscriptAt: null,
          lastSpokenAt: null,
          recentTranscripts: [],
          error: null,
          tts: publicTts,
        },
        tts: publicTts,
        village: {
          building: false,
          paused: Boolean(offlineVillage?.activeJob?.paused),
          activeJob: offlineVillage?.activeJob || null,
          buildings: Array.isArray(offlineVillage?.buildings) ? offlineVillage.buildings : [],
        },
        opKit: {
          enabled: isEnvFlagEnabled(env.OP_SELF_KIT, true),
          ironKitUnlocked: Boolean(offlineBase.ironKitUnlocked),
          warehouseIron: computeOfflineWarehouseIron(offlineBase),
          threshold: Number(env.IRON_UPGRADE_THRESHOLD || 64),
          protectedItems: 0,
        },
        structuredMemory: {
          landmarks: Array.isArray(offlineStructured?.landmarks) ? offlineStructured.landmarks : [],
          episodes: Array.isArray(offlineStructured?.episodes) ? offlineStructured.episodes.slice(-20) : [],
          emotion: offlineStructured?.emotion || { mood: 'energetic', label: '元气满满', valence: 0.8, reason: '离线待机' },
        },
        lastVisionAt: offlineVisionAt,
        runtimeConfig: {
          plannerCooldownMs: Number(env.PLANNER_COOLDOWN_MS || 4000),
          proactiveIntervalMs: Number(env.PROACTIVE_TASK_INTERVAL_MS || 120000),
          progressCheckinIntervalMs: Number(env.PROGRESS_CHECKIN_INTERVAL_MS || 900000),
          offlineChoreMaxMinutes: Number(env.OFFLINE_CHORE_MAX_MINUTES ?? 60),
          voiceHearDistance: offlineHearDist,
          buildStepDelayMs: offlineBuildDelay,
          tts: publicTts,
        },
        featureFlags: {
          autoTpOnJoin: true,
          offlineBaseChores: true,
          sharedChestEnabled: true,
          autoSethome: true,
          autoBackOnDayDeath: true,
          guide121Enabled: true,
          advancementCheers: true,
          autoArmorEquip: true,
          autoNightHome: isEnvFlagEnabled(env.AUTO_NIGHT_HOME, true),
          bodyLanguage: isEnvFlagEnabled(env.BODY_LANGUAGE, true),
          eventChatter: isEnvFlagEnabled(env.EVENT_CHATTER, true),
          smoothFollow: isEnvFlagEnabled(env.SMOOTH_FOLLOW, true),
          voiceChat: isEnvFlagEnabled(env.VOICE_ENABLED, true),
          ttsOutput: isEnvFlagEnabled(env.TTS_ENABLED, false),
          opSelfKit: isEnvFlagEnabled(env.OP_SELF_KIT, true),
          miningPartner: isEnvFlagEnabled(env.MINING_PARTNER, true),
          millenaireFoodGift: isEnvFlagEnabled(env.MILLENAIRE_FOOD_GIFT, true),
          netherSurvival: isEnvFlagEnabled(env.NETHER_SURVIVAL, true),
          elytraFlight: isEnvFlagEnabled(env.ELYTRA_FLIGHT, true),
          autoRestBreak: isEnvFlagEnabled(env.AUTO_REST_BREAK, true),
        },
      };
    }

    res.writeHead(200);
    res.end(
      JSON.stringify({
        ts: Date.now(),
        services: {
          paper: paperUp,
          gatekeeper: Boolean(gkHealth?.ok),
          gatekeeperModelLoaded: Boolean(gkHealth?.model_loaded),
          bot: Boolean(botState),
          botConnected: Boolean(botState?.connected),
        },
        config: buildPublicConfig(env),
        ttsConfig: publicTts,
        wandCatalog,
        chestCategories: CHEST_CATEGORIES,
        gearSets: getArmorSetsCatalog(),
        botState: effectiveBotState,
        logs: readRecentLogs(24),
      })
    );
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/settings') {
    const body = await readBody(req);
    const envPatch = {};

    const directMap = {
      plannerBackend: 'PLANNER_BACKEND',
      plannerProvider: 'PLANNER_MODEL_PROVIDER',
      plannerModel: 'PLANNER_MODEL',
      plannerEffort: 'PLANNER_EFFORT',
      backupOrder: 'BACKUP_API_ORDER',
      deepseekBaseUrl: 'DEEPSEEK_BASE_URL',
      deepseekModel: 'DEEPSEEK_MODEL',
      glmBaseUrl: 'GLM_BASE_URL',
      glmModel: 'GLM_MODEL',
      geminiModel: 'GEMINI_MODEL',
      mimoBaseUrl: 'MIMO_BASE_URL',
      mimoModel: 'MIMO_PLANNER_MODEL',
      customBaseUrl: 'CUSTOM_BASE_URL',
      customModel: 'CUSTOM_MODEL',
    };
    for (const [k, envKey] of Object.entries(directMap)) {
      if (body[k] !== undefined) envPatch[envKey] = String(body[k]).trim();
    }

    // 密钥仅在用户输入新值或显式要求清空时更新
    const secretMap = {
      deepseekApiKey: 'DEEPSEEK_API_KEY',
      glmApiKey: 'GLM_API_KEY',
      geminiApiKey: 'GEMINI_API_KEY',
      customApiKey: 'CUSTOM_API_KEY',
    };
    for (const [k, envKey] of Object.entries(secretMap)) {
      if (typeof body[k] === 'string' && body[k].trim() !== '') {
        envPatch[envKey] = body[k].trim();
      } else if (body[`clear_${k}`] === true) {
        envPatch[envKey] = '';
      }
    }

    if (Number.isFinite(Number(body.proactiveIntervalMs))) {
      envPatch.PROACTIVE_TASK_INTERVAL_MS = String(Math.max(30000, Math.round(Number(body.proactiveIntervalMs))));
    }
    if (Number.isFinite(Number(body.progressCheckinIntervalMs))) {
      envPatch.PROGRESS_CHECKIN_INTERVAL_MS = String(Math.max(60000, Math.round(Number(body.progressCheckinIntervalMs))));
    }
    if (Number.isFinite(Number(body.offlineChoreMaxMinutes))) {
      envPatch.OFFLINE_CHORE_MAX_MINUTES = String(Math.max(0, Math.round(Number(body.offlineChoreMaxMinutes))));
    }
    if (Number.isFinite(Number(body.plannerCooldownMs))) {
      envPatch.PLANNER_COOLDOWN_MS = String(Math.max(1000, Math.round(Number(body.plannerCooldownMs))));
    }
    if (Number.isFinite(Number(body.voiceHearDistance))) {
      envPatch.VOICE_HEAR_MAX_DISTANCE = String(Math.max(2, Math.min(64, Math.round(Number(body.voiceHearDistance)))));
    }
    if (Number.isFinite(Number(body.buildStepDelayMs))) {
      envPatch.BUILD_STEP_DELAY_MS = String(Math.max(0, Math.min(2000, Math.round(Number(body.buildStepDelayMs)))));
    }
    if (body.features && typeof body.features === 'object') {
      const featureEnvMap = {
        autoNightHome: 'AUTO_NIGHT_HOME',
        bodyLanguage: 'BODY_LANGUAGE',
        eventChatter: 'EVENT_CHATTER',
        smoothFollow: 'SMOOTH_FOLLOW',
        voiceChat: 'VOICE_ENABLED',
        ttsOutput: 'TTS_ENABLED',
        opSelfKit: 'OP_SELF_KIT',
        miningPartner: 'MINING_PARTNER',
        millenaireFoodGift: 'MILLENAIRE_FOOD_GIFT',
        netherSurvival: 'NETHER_SURVIVAL',
        elytraFlight: 'ELYTRA_FLIGHT',
        autoRestBreak: 'AUTO_REST_BREAK',
      };
      for (const [featKey, envKey] of Object.entries(featureEnvMap)) {
        if (featKey in body.features) {
          envPatch[envKey] = body.features[featKey] ? 'true' : 'false';
        }
      }
    }

    const ttsCfg = body.ttsConfig && typeof body.ttsConfig === 'object' ? body.ttsConfig : null;
    if (ttsCfg) {
      if ('enabled' in ttsCfg) {
        envPatch.TTS_ENABLED = ttsCfg.enabled ? 'true' : 'false';
      }
      if (ttsCfg.provider !== undefined) {
        envPatch.TTS_PROVIDER = String(ttsCfg.provider || 'disabled').trim().toLowerCase() || 'disabled';
      }
      if (ttsCfg.baseUrl !== undefined) {
        envPatch.TTS_BASE_URL = String(ttsCfg.baseUrl).trim();
      }
      if (ttsCfg.model !== undefined) {
        envPatch.TTS_MODEL = String(ttsCfg.model).trim();
      }
      if (ttsCfg.voice !== undefined) {
        envPatch.TTS_VOICE = String(ttsCfg.voice).trim();
      }
      if (ttsCfg.format !== undefined) {
        envPatch.TTS_FORMAT = String(ttsCfg.format).trim().toLowerCase() === 'pcm' ? 'pcm' : 'wav';
      }
      if (Number.isFinite(Number(ttsCfg.sampleRate))) {
        envPatch.TTS_SAMPLE_RATE = String(Math.max(8000, Math.min(96000, Math.round(Number(ttsCfg.sampleRate)))));
      }
      if (ttsCfg.extraHeadersJson !== undefined) {
        envPatch.TTS_EXTRA_HEADERS_JSON = String(ttsCfg.extraHeadersJson).trim();
      }
      if (typeof ttsCfg.apiKey === 'string' && ttsCfg.apiKey.trim() !== '') {
        envPatch.TTS_API_KEY = ttsCfg.apiKey.trim();
      } else if (ttsCfg.clearApiKey === true) {
        envPatch.TTS_API_KEY = '';
      }
    }

    if (Object.keys(envPatch).length > 0) {
      updateEnvFile(envPatch);
    }

    // 热推送给运行中的 Bot（无需重启！）
    const botRes = await fetchJsonSafe(
      `${BOT_CONTROL_URL}/control`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_settings',
          settings: {
            proactiveIntervalMs: body.proactiveIntervalMs,
            progressCheckinIntervalMs: body.progressCheckinIntervalMs,
            offlineChoreMaxMinutes: body.offlineChoreMaxMinutes,
            plannerCooldownMs: body.plannerCooldownMs,
            voiceHearDistance: body.voiceHearDistance,
            buildStepDelayMs: body.buildStepDelayMs,
            features: body.features,
            ttsConfig: ttsCfg,
            envPatch,
          },
        }),
      },
      2500
    );

    res.writeHead(200);
    res.end(
      JSON.stringify({
        ok: true,
        hotReloaded: Boolean(botRes?.ok),
        config: buildPublicConfig(loadFreshEnv()),
      })
    );
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/skin_mode') {
    const body = await readBody(req);
    let variant = String(body?.variant || '').trim().toLowerCase();
    if (!['kimono', 'starry_dress', 'vanilla'].includes(variant)) {
      variant = body?.enabled ? 'kimono' : 'vanilla';
    }
    const enabled = variant !== 'vanilla';
    updateEnvFile({
      CPM_3D_SKIN_ENABLED: enabled ? 'true' : 'false',
      CPM_SKIN_VARIANT: variant,
    });
    const fwd = await forwardBotPost('/skin/mode', { enabled, variant }, 6000);
    const msgMap = {
      kimono: '已切换为【3D 星空和服】猫娘皮肤（在线时已实时推送至游戏内显示）',
      starry_dress: '已切换为【3D 设定星空裙】猫娘皮肤（在线时已实时推送至游戏内显示）',
      vanilla: '已回退为【原版 2D Slim】猫娘皮肤（在线时已实时还原为 2D 皮肤）',
    };
    res.writeHead(200);
    res.end(
      JSON.stringify({
        ok: true,
        cpm3dSkinEnabled: enabled,
        cpmSkinVariant: variant,
        appliedLive: Boolean(fwd.reachable && fwd.data?.ok),
        message: msgMap[variant],
      })
    );
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/version_check') {
    const force = urlObj.searchParams.get('force') === '1';
    const info = await checkGithubVersion(force);
    res.writeHead(200);
    res.end(JSON.stringify(info));
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/control') {
    const body = await readBody(req);

    if (body.action === 'start_stack') {
      runPsScriptDetached(path.join(PROJECT_ROOT, 'launch_everything.ps1'));
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, message: '已触发一键启动私服 + Gatekeeper + 猫猫 Bot！' }));
      return;
    }

    if (body.action === 'shutdown_status') {
      res.writeHead(200);
      res.end(JSON.stringify({ stage: shutdownStage }));
      return;
    }
    if (body.action === 'stop_stack') {
      const exitPanel = body.exitPanel !== false;
      const stopRes = await stopStackSafely();
      res.writeHead(stopRes.ok ? 200 : 503);
      res.end(JSON.stringify({ ...stopRes, exitingPanel: stopRes.ok && exitPanel }));
      if (stopRes.ok && exitPanel) {
        setTimeout(() => {
          try {
            server.close(() => process.exit(0));
          } catch {}
          setTimeout(() => process.exit(0), 600);
        }, 1200);
      }
      return;
    }

    if (body.action === 'test_provider' && body.provider) {
      loadFreshEnv();
      const result = await testProviderConnection(body.provider, body.overrides || {});
      res.writeHead(200);
      res.end(JSON.stringify(result));
      return;
    }

    const proxyToBot = async (endpoint, payload, timeoutMs) => {
      const fwd = await forwardBotPost(endpoint, payload, timeoutMs);
      if (!fwd.reachable) {
        res.writeHead(503);
        res.end(JSON.stringify({ ok: false, error: '猫猫 Bot 当前未在线，请先点击「一键启动全部」' }));
        return;
      }
      res.writeHead(fwd.status);
      res.end(JSON.stringify(fwd.data));
    };

    if (body.action === 'wand_action') {
      const wand = body.wandPayload;
      if (!['give_wand', 'pause_resume_build', 'cancel_build', 'status', 'gift_food'].includes(wand?.action)) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, message: '请在游戏内持权杖预览并确认。' }));
        return;
      }
      await proxyToBot('/wand/action', wand, 10000);
      return;
    }
    if (body.action === 'voice_test') {
      await proxyToBot('/voice/test', body.voicePayload || body, 28000);
      return;
    }
    if (body.action === 'vision_capture') {
      await proxyToBot('/vision/capture', body.visionPayload || body, 28000);
      return;
    }

    const ctrlTimeout = body.action === 'panel_chat' ? 25000 : 8000;
    await proxyToBot('/control', body, ctrlTimeout);
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  } catch (err) {
    console.error('[Panel] 请求处理异常:', err);
    if (!res.headersSent) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err?.message || 'Internal Server Error' }));
    } else {
      try { res.end(); } catch {}
    }
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`[Panel] GeminiCat 控制面板已在运行: http://127.0.0.1:${PANEL_PORT}`);
    process.exit(0);
  }
  console.error('[Panel] 启动异常:', err);
  process.exit(1);
});

server.listen(PANEL_PORT, '127.0.0.1', () => {
  console.log(`[Panel] GeminiCat 控制面板已就绪: http://127.0.0.1:${PANEL_PORT}`);
});
