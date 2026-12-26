/**
 * GeminiCat 控制面板本地后端（仅监听 127.0.0.1:8780）
 * 汇总 Paper 私服、Gatekeeper 门控、GeminiCat Bot 实时状态、皮肤资源、.env 配置热修改、备用 API 连通性探测与 SSE 实时事件流
 */
import { SKIN_VARIANTS } from '../bot/src/cpmSkins.js';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testProviderConnection, getConfiguredBackupProviders } from '../bot/src/plannerBridge.js';
import { getPublicTtsStatus, getTtsPreviewConfig, synthesizeTtsPcm48k } from '../bot/src/ttsProvider.js';
import { moriAnimaleseToWav } from '../bot/src/moriAnimalese.js';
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
    cachedEnvMap = { ...runtimeOverrides };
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
function getBotControlUrl() {
  return process.env.BOT_CONTROL_URL || `http://127.0.0.1:${process.env.BOT_CONTROL_PORT || 8766}`;
}
function getGatekeeperUrl() {
  return process.env.GATEKEEPER_URL || `http://${process.env.GATEKEEPER_HOST || '127.0.0.1'}:${process.env.GATEKEEPER_PORT || 8765}`;
}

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
  if (SKIN_VARIANTS.includes(raw)) return raw;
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
    const res = await fetch(`${getBotControlUrl()}${endpointPath}`, {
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
    return { reachable: true, timeout: false, status: res.status, error: null, data };
  } catch (err) {
    const isTimeout = err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
    return {
      reachable: false,
      timeout: isTimeout,
      status: isTimeout ? 504 : 503,
      error: isTimeout
        ? `控制桥请求超时（>${timeoutMs}ms）`
        : (err?.cause?.code || err?.code || err?.message || '无法连接 Bot 控制桥'),
      data: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

function inferErrorCode(data, fallbackStatus = 400) {
  if (data && typeof data.code === 'string' && data.code.trim()) return data.code.trim();
  const raw = String(data?.reason || data?.error || data?.message || '').toLowerCase();
  if (raw.includes('timeout')) return 'BRIDGE_TIMEOUT';
  if (raw.includes('not ready') || raw.includes('离线') || raw.includes('休息') || raw.includes('未上线')) return 'BOT_OFFLINE';
  if (raw.includes('tts_disabled') || raw.includes('tts')) return 'TTS_UNAVAILABLE';
  if (raw.includes('invalid') || raw.includes('unknown') || raw.includes('empty') || raw.includes('有效')) return 'INVALID_REQUEST';
  if (fallbackStatus >= 500) return 'BRIDGE_ERROR';
  return 'ACTION_REJECTED';
}

function inferErrorHttpStatus(data, currentStatus) {
  if (Number.isInteger(currentStatus) && currentStatus >= 400) return currentStatus;
  const code = inferErrorCode(data, currentStatus);
  if (code === 'BOT_OFFLINE' || code === 'BRIDGE_UNREACHABLE') return 503;
  if (code === 'BRIDGE_TIMEOUT') return 504;
  if (code === 'INVALID_REQUEST') return 400;
  return 409;
}

function normalizeBridgeFailure(fwd, fallbackError = '操作执行失败') {
  if (!fwd.reachable) {
    const code = fwd.timeout ? 'BRIDGE_TIMEOUT' : 'BRIDGE_UNREACHABLE';
    const error = fwd.timeout
      ? `猫猫 Bot 控制桥响应超时（${fwd.error || 'timeout'}）`
      : '猫猫 Bot 当前未在线或控制桥不可达，请先点击「一键启动全部」';
    return {
      status: fwd.timeout ? 504 : 503,
      body: {
        ok: false,
        error,
        reason: fwd.error || (fwd.timeout ? 'bridge_timeout' : 'bridge_unreachable'),
        code,
        state: null,
      },
    };
  }
  const data = fwd.data && typeof fwd.data === 'object' ? fwd.data : {};
  const error = String(data.error || data.message || data.reason || fallbackError).trim() || fallbackError;
  const reason = String(data.reason || data.error || data.message || 'action_rejected').trim();
  const code = inferErrorCode(data, fwd.status);
  const status = inferErrorHttpStatus(data, fwd.status);
  return {
    status,
    body: {
      ...data,
      ok: false,
      error,
      reason,
      code,
      state: data.state ?? null,
    },
  };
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
    enabled: isEnvFlagEnabled(env.TTS_ENABLED, true),
    provider: (env.TTS_PROVIDER || 'mori_animalese').trim().toLowerCase(),
    baseUrl: (env.TTS_BASE_URL || '').trim(),
    apiKey: (env.TTS_API_KEY || '').trim(),
    model: (env.TTS_MODEL || '').trim(),
    voice: (env.TTS_VOICE || '').trim(),
    format: (env.TTS_FORMAT || 'wav').trim().toLowerCase(),
    sampleRate: Number(env.TTS_SAMPLE_RATE || 24000) || 24000,
    moriPreset: (env.TTS_MORI_PRESET || 'peppy').trim().toLowerCase(),
    moriSpeed: Number(env.TTS_MORI_SPEED || 60) || 60,
    moriPitch: Number(env.TTS_MORI_PITCH || 95) || 95,
    moriVolume: env.TTS_MORI_VOLUME !== undefined && env.TTS_MORI_VOLUME !== '' ? Number(env.TTS_MORI_VOLUME) : 75,
  });
}

function buildPublicConfig(env) {
  const backups = getConfiguredBackupProviders({
    ...env,
    BACKUP_API_ORDER: 'deepseek,glm,gemini,mimo,custom',
  }).map((b) => ({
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

// ===== SSE Security Sanitization & Event Stream Hub (AUD-29 / Issue #75) =====
const SENSITIVE_KEY_RE = /(?:^|_|-)(?:bot_?token|api_?key|rcon_?pass(?:word)?|access_?token|refresh_?token|auth_?token|secret|password|passwd|credential|authorization|cookie|private_?key|token)(?:$|_|-)/i;
const SAFE_METADATA_KEYS = new Set([
  'hasKey',
  'maskedKey',
  'apiKeyConfigured',
  'passwordProtected',
]);

function collectActiveSecretValues(envMap = {}) {
  const secrets = new Set();
  const sources = [envMap, process.env];
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    for (const [k, v] of Object.entries(src)) {
      if (!SENSITIVE_KEY_RE.test(k)) continue;
      const s = String(v || '').trim();
      if (s.length >= 6) secrets.add(s);
    }
  }
  return Array.from(secrets);
}

function scrubSecretStrings(str, secretValues) {
  let out = String(str);
  for (const secret of secretValues) {
    if (secret && out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

export function sanitizeSsePayload(value, extraSecrets = []) {
  const secretValues = [
    ...collectActiveSecretValues(cachedEnvMap),
    ...(Array.isArray(extraSecrets) ? extraSecrets.filter((s) => typeof s === 'string' && s.length >= 4) : []),
  ];
  const seen = new WeakSet();

  const walk = (node) => {
    if (node === null || node === undefined) return node;
    if (typeof node === 'string') return scrubSecretStrings(node, secretValues);
    if (typeof node !== 'object') return node;
    if (seen.has(node)) return undefined;
    seen.add(node);

    if (Array.isArray(node)) {
      return node.map((item) => walk(item));
    }

    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (!SAFE_METADATA_KEYS.has(k) && SENSITIVE_KEY_RE.test(k)) {
        continue;
      }
      const cleaned = walk(v);
      if (cleaned !== undefined) {
        out[k] = cleaned;
      }
    }
    return out;
  };

  return walk(value);
}

const MAX_SSE_CLIENTS = Math.max(1, Number(process.env.PANEL_SSE_MAX_CLIENTS || 20));
const SSE_HEARTBEAT_MS = Math.max(1000, Number(process.env.PANEL_SSE_HEARTBEAT_MS || 15000));
const SSE_POLL_MS = Math.max(400, Number(process.env.PANEL_SSE_POLL_MS || 1500));

const sseClients = new Set();
let sseEventSeq = 0;
let sseHeartbeatTimer = null;
let ssePollTimer = null;
let ssePollInFlight = false;
let lastSseStateSignatures = null;
let lastSseTaskSignature = null;
let lastSseBotReachable = null;

function formatSseMessage(eventName, payload, id) {
  const safePayload = sanitizeSsePayload(payload);
  const json = JSON.stringify(safePayload);
  const lines = [];
  if (id !== undefined && id !== null) lines.push(`id: ${id}`);
  if (eventName) lines.push(`event: ${eventName}`);
  for (const line of json.split(/\r?\n/)) {
    lines.push(`data: ${line}`);
  }
  return `${lines.join('\n')}\n\n`;
}

function writeSseToClient(res, chunk) {
  if (!res || res.writableEnded || res.destroyed) {
    sseClients.delete(res);
    return false;
  }
  try {
    res.write(chunk);
    return true;
  } catch {
    sseClients.delete(res);
    try { res.end(); } catch {}
    return false;
  }
}

export function broadcastSseEvent(eventName, payload) {
  if (sseClients.size === 0) return 0;
  sseEventSeq += 1;
  const frame = formatSseMessage(eventName, payload, sseEventSeq);
  let sent = 0;
  for (const client of Array.from(sseClients)) {
    if (writeSseToClient(client, frame)) sent += 1;
  }
  if (sseClients.size === 0) stopSseBackgroundLoops();
  return sent;
}

function sendSseHeartbeat() {
  if (sseClients.size === 0) {
    stopSseBackgroundLoops();
    return;
  }
  for (const client of Array.from(sseClients)) {
    writeSseToClient(client, ': ping\n\n');
  }
  if (sseClients.size === 0) stopSseBackgroundLoops();
}

export function extractTaskPayload(botState, ts) {
  const b = botState || {};
  return {
    ts: ts || Date.now(),
    isBusy: Boolean(b.isBusy),
    isPlanning: Boolean(b.isPlanning),
    activePlan: b.activePlan || null,
    continuousWork: b.continuousWork || null,
    restCycle: b.restCycle || null,
    villageBuilding: Boolean(b.village?.building),
    villagePaused: Boolean(b.village?.paused),
    villageJob: b.village?.activeJob || null,
    recentOutcomes: Array.isArray(b.recentOutcomes) ? b.recentOutcomes : [],
  };
}

function computeSectionSignatures(dashboard) {
  return {
    services: JSON.stringify(dashboard.services || {}),
    config: JSON.stringify(dashboard.config || {}),
    ttsConfig: JSON.stringify(dashboard.ttsConfig || {}),
    botState: JSON.stringify(dashboard.botState || {}),
    logs: JSON.stringify(dashboard.logs || []),
  };
}

function computeTaskSignature(botState) {
  const taskCore = extractTaskPayload(botState, 0);
  delete taskCore.ts;
  return JSON.stringify(taskCore);
}

async function pollAndBroadcastSse() {
  if (ssePollInFlight || sseClients.size === 0) return;
  ssePollInFlight = true;
  try {
    const dashboard = await buildDashboardPayload();
    const botReachable = Boolean(dashboard.services?.bot);
    if (lastSseBotReachable === true && !botReachable) {
      broadcastSseEvent('error', {
        ts: dashboard.ts,
        source: 'bridge',
        action: 'poll',
        code: 'BRIDGE_UNREACHABLE',
        reason: 'bot_control_unreachable',
        error: '猫猫 Bot 控制桥已断开连接',
        status: 503,
      });
    }
    lastSseBotReachable = botReachable;

    const nextSigs = computeSectionSignatures(dashboard);
    if (lastSseStateSignatures) {
      const changedKeys = [];
      const diff = { ts: dashboard.ts };
      for (const key of ['services', 'config', 'ttsConfig', 'botState', 'logs']) {
        if (nextSigs[key] !== lastSseStateSignatures[key]) {
          changedKeys.push(key);
          diff[key] = dashboard[key];
        }
      }
      if (changedKeys.length > 0) {
        diff.changedKeys = changedKeys;
        broadcastSseEvent('state', diff);
      }
    }
    lastSseStateSignatures = nextSigs;

    const nextTaskSig = computeTaskSignature(dashboard.botState);
    if (lastSseTaskSignature !== null && nextTaskSig !== lastSseTaskSignature) {
      broadcastSseEvent('task', extractTaskPayload(dashboard.botState, dashboard.ts));
    }
    lastSseTaskSignature = nextTaskSig;
  } catch (err) {
    console.warn('[Panel][SSE] 状态轮询广播异常:', err?.message || err);
  } finally {
    ssePollInFlight = false;
  }
}

function triggerSseSync() {
  if (sseClients.size === 0) return;
  setImmediate(() => {
    pollAndBroadcastSse().catch(() => {});
  });
}

function startSseBackgroundLoops() {
  if (!sseHeartbeatTimer) {
    sseHeartbeatTimer = setInterval(sendSseHeartbeat, SSE_HEARTBEAT_MS);
    sseHeartbeatTimer.unref?.();
  }
  if (!ssePollTimer) {
    ssePollTimer = setInterval(() => {
      pollAndBroadcastSse().catch(() => {});
    }, SSE_POLL_MS);
    ssePollTimer.unref?.();
  }
}

function stopSseBackgroundLoops() {
  if (sseHeartbeatTimer) {
    clearInterval(sseHeartbeatTimer);
    sseHeartbeatTimer = null;
  }
  if (ssePollTimer) {
    clearInterval(ssePollTimer);
    ssePollTimer = null;
  }
}

export function getSseClientCount() {
  return sseClients.size;
}

export function closeAllSseClients() {
  stopSseBackgroundLoops();
  for (const client of Array.from(sseClients)) {
    sseClients.delete(client);
    try { client.end(); } catch {}
  }
  lastSseStateSignatures = null;
  lastSseTaskSignature = null;
  lastSseBotReachable = null;
}

export async function buildDashboardPayload() {
  const env = loadFreshEnv();
  const [paperUp, gkHealth, botState] = await Promise.all([
    checkTcpPort(env.MC_HOST || '127.0.0.1', Number(env.MC_PORT || 25565)),
    fetchJsonSafe(`${getGatekeeperUrl()}/health`, {}, 1000),
    fetchJsonSafe(`${getBotControlUrl()}/state`, {}, 1000),
  ]);

  const wandCatalog = getWandCatalogSummaries();
  const publicTts = buildPublicTtsConfig(env);

  let effectiveBotState = botState;
  const needsOfflineFallback = !effectiveBotState || !effectiveBotState.featureFlags || !effectiveBotState.runtimeConfig;
  if (needsOfflineFallback) {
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
    const offlineFallback = {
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
        sharedChestEnabled: isEnvFlagEnabled(env.SHARED_CHESTS_ENABLED, true),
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
        ttsOutput: publicTts.enabled,
        opSelfKit: isEnvFlagEnabled(env.OP_SELF_KIT, true),
        miningPartner: isEnvFlagEnabled(env.MINING_PARTNER, true),
        millenaireFoodGift: isEnvFlagEnabled(env.MILLENAIRE_FOOD_GIFT, true),
        netherSurvival: isEnvFlagEnabled(env.NETHER_SURVIVAL, true),
        elytraFlight: isEnvFlagEnabled(env.ELYTRA_FLIGHT, true),
        autoRestBreak: isEnvFlagEnabled(env.AUTO_REST_BREAK, true),
      },
    };
    effectiveBotState = effectiveBotState ? { ...offlineFallback, ...effectiveBotState } : offlineFallback;
  }

  return {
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
  };
}

function runPsScriptDetached(scriptPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { detached: true, stdio: 'ignore', windowsHide: false }
    );
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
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
    'powershell -NoProfile -ExecutionPolicy Bypass -File .\\stop_everything.ps1',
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
    'if (Test-Path ".\\paper_server_1.21.11") { powershell -NoProfile -ExecutionPolicy Bypass -File .\\paper_plugin_wand\\build_plugin.ps1 }',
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

async function handlePanelRequest(req, res, serverRef) {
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
      const fileName = ['winter_cloak', 'starry_dress'].includes(variant) ? `gemini_cat_${variant}_preview.png` : 'gemini_cat_cpm_preview.png';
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
      const fileName = ['winter_cloak', 'starry_dress'].includes(variant) ? `gemini_cat_${variant}.cpmproject` : 'gemini_cat_model.cpmproject';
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

    // AUD-29 (Issue #75): Real-time SSE event stream
    if (req.method === 'GET' && urlPath === '/api/events') {
      if (sseClients.size >= MAX_SSE_CLIENTS) {
        res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            ok: false,
            error: `SSE 实时连接数已达上限（${MAX_SSE_CLIENTS}）`,
            reason: 'sse_max_clients',
            code: 'SSE_MAX_CLIENTS',
            maxClients: MAX_SSE_CLIENTS,
          })
        );
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();
      res.write('retry: 2500\n\n');

      sseClients.add(res);
      startSseBackgroundLoops();

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        sseClients.delete(res);
        if (sseClients.size === 0) {
          stopSseBackgroundLoops();
        }
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
      res.on('error', cleanup);

      try {
        const snapshot = await buildDashboardPayload();
        if (!cleaned && sseClients.has(res)) {
          lastSseStateSignatures = computeSectionSignatures(snapshot);
          lastSseTaskSignature = computeTaskSignature(snapshot.botState);
          lastSseBotReachable = Boolean(snapshot.services?.bot);
          sseEventSeq += 1;
          writeSseToClient(res, formatSseMessage('snapshot', snapshot, sseEventSeq));
        }
      } catch (err) {
        if (!cleaned && sseClients.has(res)) {
          sseEventSeq += 1;
          writeSseToClient(
            res,
            formatSseMessage(
              'error',
              {
                ts: Date.now(),
                source: 'sse',
                action: 'snapshot',
                code: 'SNAPSHOT_FAILED',
                reason: err?.message || 'snapshot_failed',
                error: err?.message || '初始化状态快照失败',
                status: 500,
              },
              sseEventSeq
            )
          );
        }
      }
      return;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    if (req.method === 'GET' && urlPath === '/api/dashboard') {
      const payload = await buildDashboardPayload();
      res.writeHead(200);
      res.end(JSON.stringify(payload));
      return;
    }

    if (req.method === 'POST' && urlPath === '/api/tts/preview') {
      const body = await readBody(req);
      loadFreshEnv();
      const configOverride = getTtsPreviewConfig(body);
      const result = await synthesizeTtsPcm48k(body.text || '你好呀，今天一起去探险吧喵！', { configOverride });
      if (!result.ok || !result.pcm.some(sample => sample !== 0)) {
        const errors = {
          tts_disabled: '请先选择要试听的 TTS 提供方',
          tts_base_url_not_configured: '请填写 TTS 接口地址',
          mori_volume_zero: 'Mori 音量为 0，请调高后试听',
          empty_pcm: '未生成可播放的语音',
          empty_text: '请输入试听文字',
        };
        res.writeHead(422);
        res.end(JSON.stringify({ ok: false, error: errors[result.reason] || '合成失败或音频静音，请检查所选语音接口' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
      res.end(moriAnimaleseToWav(result.pcm, 48000));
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
          sharedChestEnabled: 'SHARED_CHESTS_ENABLED',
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
      // 功能区单独重新开启时，旧 disabled 配置需要恢复一个可用提供方。
      if (isEnvFlagEnabled(ttsCfg?.enabled ?? body.features?.ttsOutput, false) &&
          !ttsCfg?.provider && buildPublicTtsConfig(loadFreshEnv()).provider === 'disabled') {
        envPatch.TTS_PROVIDER = 'mori_animalese';
      }
      if (ttsCfg) {
        if (ttsCfg.provider !== undefined) {
          envPatch.TTS_PROVIDER = String(ttsCfg.provider || 'mori_animalese').trim().toLowerCase() || 'mori_animalese';
          ttsCfg.provider = envPatch.TTS_PROVIDER;
        }
        if ('enabled' in ttsCfg || envPatch.TTS_PROVIDER) {
          ttsCfg.enabled = envPatch.TTS_PROVIDER !== 'disabled' &&
            isEnvFlagEnabled(ttsCfg.enabled ?? body.features?.ttsOutput, true);
          envPatch.TTS_ENABLED = String(ttsCfg.enabled);
        }
        if (ttsCfg.moriPreset !== undefined) {
          envPatch.TTS_MORI_PRESET = String(ttsCfg.moriPreset || 'peppy').trim().toLowerCase() || 'peppy';
        }
        if (Number.isFinite(Number(ttsCfg.moriSpeed))) {
          envPatch.TTS_MORI_SPEED = String(Math.max(60, Math.min(160, Math.round(Number(ttsCfg.moriSpeed)))));
        }
        if (Number.isFinite(Number(ttsCfg.moriPitch))) {
          envPatch.TTS_MORI_PITCH = String(Math.max(70, Math.min(140, Math.round(Number(ttsCfg.moriPitch)))));
        }
        if (Number.isFinite(Number(ttsCfg.moriVolume))) {
          envPatch.TTS_MORI_VOLUME = String(Math.max(0, Math.min(100, Math.round(Number(ttsCfg.moriVolume)))));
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

      try {
        if (Object.keys(envPatch).length > 0) {
          updateEnvFile(envPatch);
        }
      } catch (err) {
        const errMsg = err?.message || '写入 .env 配置失败';
        broadcastSseEvent('error', {
          ts: Date.now(),
          source: 'settings',
          action: 'update_settings',
          code: 'CONFIG_SAVE_FAILED',
          reason: errMsg,
          error: errMsg,
          status: 500,
        });
        res.writeHead(500);
        res.end(
          JSON.stringify({
            ok: false,
            configSaved: false,
            hotReloaded: false,
            error: errMsg,
            reason: errMsg,
            code: 'CONFIG_SAVE_FAILED',
            state: null,
          })
        );
        return;
      }

      // 热推送给运行中的 Bot（无需重启！）
      const fwd = await forwardBotPost(
        '/control',
        {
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
        },
        2500
      );

      const hotReloaded = Boolean(fwd.reachable && fwd.status < 400 && fwd.data?.ok);
      let hotReloadReason = null;
      let hotReloadCode = 'HOT_RELOADED';
      if (!hotReloaded) {
        const normalized = normalizeBridgeFailure(fwd, '热推送配置到运行中 Bot 失败');
        hotReloadReason = normalized.body.error;
        hotReloadCode = normalized.body.code;
      }

      triggerSseSync();
      res.writeHead(200);
      res.end(
        JSON.stringify({
          ok: true,
          configSaved: true,
          hotReloaded,
          reason: hotReloadReason,
          error: hotReloaded ? null : hotReloadReason,
          code: hotReloadCode,
          config: buildPublicConfig(loadFreshEnv()),
          state: fwd.data?.state ?? null,
        })
      );
      return;
    }

    // AUD-26: 明确区分配置已保存 (configSaved) 与游戏内已生效 (appliedInGame)
    if (req.method === 'POST' && urlPath === '/api/skin_mode') {
      const body = await readBody(req);
      let variant = String(body?.variant || '').trim().toLowerCase();
      if (!SKIN_VARIANTS.includes(variant)) {
        variant = body?.enabled ? 'kimono' : 'vanilla';
      }
      const enabled = variant !== 'vanilla';
      const labelMap = {
        kimono: '【3D 星空和服】猫娘皮肤',
        starry_dress: '【3D 设定星空裙】猫娘皮肤',
        winter_cloak: '【3D 冬日红斗篷】猫娘皮肤',
        vanilla: '【原版 2D Slim】猫娘皮肤',
      };
      const skinLabel = labelMap[variant];

      try {
        updateEnvFile({
          CPM_3D_SKIN_ENABLED: enabled ? 'true' : 'false',
          CPM_SKIN_VARIANT: variant,
        });
      } catch (err) {
        const errMsg = err?.message || '写入 .env 皮肤配置失败';
        broadcastSseEvent('error', {
          ts: Date.now(),
          source: 'skin',
          action: 'skin_mode',
          code: 'CONFIG_SAVE_FAILED',
          reason: errMsg,
          error: errMsg,
          status: 500,
        });
        res.writeHead(500);
        res.end(
          JSON.stringify({
            ok: false,
            configSaved: false,
            appliedInGame: false,
            appliedLive: false,
            cpm3dSkinEnabled: enabled,
            cpmSkinVariant: variant,
            code: 'CONFIG_SAVE_FAILED',
            reason: errMsg,
            error: errMsg,
            message: `皮肤配置保存失败：${errMsg}`,
          })
        );
        return;
      }

      const fwd = await forwardBotPost('/skin/mode', { enabled, variant }, 6000);
      let appliedInGame = false;
      let code = 'APPLIED_IN_GAME';
      let reason = null;
      const liveCommand = fwd.data?.liveCommand ?? null;

      if (!fwd.reachable) {
        appliedInGame = false;
        code = fwd.timeout ? 'BRIDGE_TIMEOUT' : 'BRIDGE_UNREACHABLE';
        reason = fwd.timeout
          ? `Bot 控制桥响应超时（${fwd.error || 'timeout'}）`
          : '猫猫 Bot 未运行或控制桥不可达';
      } else if (fwd.status >= 400 || fwd.data?.ok === false) {
        appliedInGame = false;
        code = inferErrorCode(fwd.data, fwd.status) || 'CPM_SKIN_SWITCH_FAILED';
        reason = String(fwd.data?.error || fwd.data?.reason || fwd.data?.message || `CPM 皮肤切换失败 (HTTP ${fwd.status})`);
      } else if (fwd.data?.appliedInGame === false || (!fwd.data?.appliedInGame && !liveCommand)) {
        appliedInGame = false;
        code = fwd.data?.code || 'BOT_NOT_IN_GAME';
        reason = String(
          fwd.data?.reason ||
          fwd.data?.error ||
          'Bot 当前未连接游戏或处于休息离线状态，尚未发送游戏内换装指令'
        );
      } else {
        appliedInGame = true;
        code = 'APPLIED_IN_GAME';
        reason = null;
      }

      const message = appliedInGame
        ? `已保存配置并在游戏内实时应用${skinLabel}`
        : `已将${skinLabel}保存至 .env，但尚未在游戏内生效：${reason}`;

      if (!appliedInGame) {
        broadcastSseEvent('error', {
          ts: Date.now(),
          level: 'warn',
          source: 'skin',
          action: 'skin_mode',
          code,
          reason,
          error: message,
          status: fwd.reachable ? (fwd.status >= 400 ? fwd.status : 409) : fwd.status,
        });
      }
      triggerSseSync();

      res.writeHead(200);
      res.end(
        JSON.stringify({
          ok: appliedInGame,
          configSaved: true,
          appliedInGame,
          appliedLive: appliedInGame,
          cpm3dSkinEnabled: enabled,
          cpmSkinVariant: variant,
          liveCommand,
          code,
          reason,
          error: appliedInGame ? null : reason,
          bridgeReachable: fwd.reachable,
          bridgeStatus: fwd.status,
          bridgeResponse: fwd.data,
          message,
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

    // AUD-27: 准确透传动作结果、业务拒绝与控制桥错误，不把失败伪装为 ok: true
    if (req.method === 'POST' && urlPath === '/api/control') {
      const body = await readBody(req);

      if (body.action === 'start_stack') {
        try {
          await runPsScriptDetached(path.join(PROJECT_ROOT, 'launch_everything.ps1'));
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, message: '已触发一键启动私服 + Gatekeeper + 猫猫 Bot！' }));
        } catch (err) {
          const errMsg = err?.message || '启动脚本触发失败';
          broadcastSseEvent('error', {
            ts: Date.now(),
            source: 'control',
            action: 'start_stack',
            code: 'START_STACK_FAILED',
            reason: errMsg,
            error: errMsg,
            status: 500,
          });
          res.writeHead(500);
          res.end(JSON.stringify({ ok: false, error: errMsg, reason: errMsg, code: 'START_STACK_FAILED', state: null }));
        }
        return;
      }

      if (body.action === 'shutdown_status') {
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, stage: shutdownStage }));
        return;
      }

      if (body.action === 'stop_stack') {
        const exitPanel = body.exitPanel !== false;
        const stopRes = await stopStackSafely();
        if (!stopRes.ok) {
          const reason = stopRes.message || '关服未确认';
          broadcastSseEvent('error', {
            ts: Date.now(),
            source: 'control',
            action: 'stop_stack',
            code: 'STOP_STACK_FAILED',
            reason,
            error: reason,
            status: 503,
          });
          res.writeHead(503);
          res.end(
            JSON.stringify({
              ...stopRes,
              ok: false,
              error: reason,
              reason,
              code: 'STOP_STACK_FAILED',
              state: null,
              exitingPanel: false,
            })
          );
          return;
        }
        res.writeHead(200);
        res.end(JSON.stringify({ ...stopRes, exitingPanel: exitPanel }));
        if (exitPanel) {
          setTimeout(() => {
            closeAllSseClients();
            try {
              serverRef?.close(() => process.exit(0));
            } catch {}
            setTimeout(() => process.exit(0), 600);
          }, 1200);
        }
        return;
      }

      if (body.action === 'test_provider' && body.provider) {
        loadFreshEnv();
        const result = await testProviderConnection(body.provider, body.overrides || {});
        if (!result?.ok) {
          const errMsg = result?.error || '模型连通性测试失败';
          const status = 502;
          broadcastSseEvent('error', {
            ts: Date.now(),
            source: 'provider',
            action: `test_provider:${body.provider}`,
            code: result?.code || 'PROVIDER_TEST_FAILED',
            reason: result?.reason || errMsg,
            error: errMsg,
            status,
          });
          res.writeHead(status);
          res.end(
            JSON.stringify({
              ...result,
              ok: false,
              error: errMsg,
              reason: result?.reason || errMsg,
              code: result?.code || 'PROVIDER_TEST_FAILED',
              state: null,
            })
          );
          return;
        }
        res.writeHead(200);
        res.end(JSON.stringify(result));
        return;
      }

      const proxyToBot = async (endpoint, payload, timeoutMs, actionName) => {
        const fwd = await forwardBotPost(endpoint, payload, timeoutMs);
        if (!fwd.reachable || fwd.status >= 400 || fwd.data?.ok === false) {
          const failed = normalizeBridgeFailure(fwd, '操作未能执行');
          broadcastSseEvent('error', {
            ts: Date.now(),
            source: 'control',
            action: actionName || body.action || endpoint,
            code: failed.body.code,
            reason: failed.body.reason,
            error: failed.body.error,
            status: failed.status,
          });
          res.writeHead(failed.status);
          res.end(JSON.stringify(failed.body));
          return;
        }

        // bot/src/index.js 的 pause_at_home / resume / quick_cmd 在 Bot 离线时会静默返回 { ok: true, state: { connected: false } }
        if (
          endpoint === '/control' &&
          ['pause_at_home', 'resume', 'quick_cmd'].includes(payload?.action) &&
          fwd.data?.state &&
          fwd.data.state.connected === false
        ) {
          const errMsg = '猫猫 Bot 当前未连接游戏（离线或休息中），指令未执行';
          const failBody = {
            ok: false,
            error: errMsg,
            reason: 'bot_disconnected',
            code: 'BOT_NOT_CONNECTED',
            state: fwd.data.state,
          };
          broadcastSseEvent('error', {
            ts: Date.now(),
            source: 'control',
            action: actionName || payload.action,
            code: failBody.code,
            reason: failBody.reason,
            error: failBody.error,
            status: 503,
          });
          res.writeHead(503);
          res.end(JSON.stringify(failBody));
          return;
        }

        triggerSseSync();
        res.writeHead(fwd.status || 200);
        res.end(JSON.stringify(fwd.data));
      };

      if (body.action === 'wand_action') {
        const wand = body.wandPayload;
        if (!['give_wand', 'pause_resume_build', 'cancel_build', 'status', 'gift_food'].includes(wand?.action)) {
          const errMsg = '请在游戏内持权杖预览并确认。';
          res.writeHead(400);
          res.end(
            JSON.stringify({
              ok: false,
              error: errMsg,
              reason: 'invalid_wand_action',
              code: 'INVALID_WAND_ACTION',
              message: errMsg,
              state: null,
            })
          );
          return;
        }
        await proxyToBot('/wand/action', wand, 10000, `wand:${wand.action}`);
        return;
      }
      if (body.action === 'voice_test') {
        await proxyToBot('/voice/test', body.voicePayload || body, 28000, 'voice_test');
        return;
      }
      if (body.action === 'vision_capture') {
        await proxyToBot('/vision/capture', body.visionPayload || body, 28000, 'vision_capture');
        return;
      }

      const ctrlTimeout = body.action === 'panel_chat' ? 25000 : 8000;
      const actionLabel = body.action === 'quick_cmd' && body.command ? `quick_cmd:${body.command}` : body.action;
      await proxyToBot('/control', body, ctrlTimeout, actionLabel);
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ ok: false, error: 'Not found', reason: 'not_found', code: 'NOT_FOUND' }));
  } catch (err) {
    console.error('[Panel] 请求处理异常:', err);
    if (!res.headersSent) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      const errMsg = err?.message || 'Internal Server Error';
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: errMsg, reason: errMsg, code: 'INTERNAL_ERROR', state: null }));
    } else {
      try { res.end(); } catch {}
    }
  }
}

export function createPanelServer() {
  const srv = http.createServer((req, res) => {
    handlePanelRequest(req, res, srv);
  });
  srv.on('close', () => {
    closeAllSseClients();
  });
  return srv;
}

export const server = createPanelServer();

const isMainModule = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(__filename);
  }
})();

if (isMainModule) {
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`[Panel] GeminiCat 控制面板已在运行: http://127.0.0.1:${PANEL_PORT}`);
      process.exit(0);
    }
    console.error('[Panel] 启动异常:', err);
    process.exit(1);
  });

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      closeAllSseClients();
      try {
        server.close(() => process.exit(0));
      } catch {
        process.exit(0);
      }
      setTimeout(() => process.exit(0), 500).unref?.();
    });
  }

  server.listen(PANEL_PORT, '127.0.0.1', () => {
    console.log(`[Panel] GeminiCat 控制面板已就绪: http://127.0.0.1:${PANEL_PORT}`);
  });
}
