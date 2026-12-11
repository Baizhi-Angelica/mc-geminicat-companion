/**
 * GeminiCat 控制面板本地后端（仅监听 127.0.0.1:8780）
 * 汇总 Paper 私服、Gatekeeper 门控、GeminiCat Bot 实时状态、皮肤资源、.env 配置热修改与备用 API 连通性探测
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testProviderConnection, getConfiguredBackupProviders } from '../bot/src/plannerBridge.js';
import { getPublicTtsStatus } from '../bot/src/ttsProvider.js';
import { CHEST_CATEGORIES } from '../bot/src/baseState.js';
import { getArmorSetsCatalog } from '../bot/src/millenaireGear.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const COMPANION_ROOT = path.resolve(PROJECT_ROOT, '..');
const ENV_PATH = path.join(PROJECT_ROOT, '.env');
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
    cachedEnvMap = {};
    return {};
  }
  try {
    const stat = fs.statSync(ENV_PATH);
    if (!force && stat.mtimeMs === cachedEnvMtimeMs) {
      return cachedEnvMap;
    }
    const parsed = parseDotEnv(fs.readFileSync(ENV_PATH, 'utf-8'));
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
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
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
  const logPath = path.join(PROJECT_ROOT, 'data', 'bot.log');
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

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk.toString('utf-8'); });
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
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
      path.join(COMPANION_ROOT, 'skins', 'gemini_mc_skin_slim.png'),
      path.join(PROJECT_ROOT, 'assets', 'skins', 'gemini_mc_skin_slim.png'),
    ].find((p) => fs.existsSync(p));
    if (skinPath) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' });
      fs.createReadStream(skinPath).pipe(res);
      return;
    }
    res.writeHead(404);
    res.end('skin not found');
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/skin_preview.png') {
    const prevPath = [
      path.join(COMPANION_ROOT, 'skins', 'gemini_mc_skin_preview.png'),
      path.join(PROJECT_ROOT, 'assets', 'skins', 'gemini_mc_skin_preview.png'),
    ].find((p) => fs.existsSync(p));
    if (prevPath) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' });
      fs.createReadStream(prevPath).pipe(res);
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
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' });
      fs.createReadStream(cpmPrev).pipe(res);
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
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(cpmProj).pipe(res);
      return;
    }
    res.writeHead(404);
    res.end('cpm project not found');
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/last_vision.png') {
    const visionPath = path.join(PROJECT_ROOT, 'data', 'last_vision.png');
    if (fs.existsSync(visionPath)) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' });
      fs.createReadStream(visionPath).pipe(res);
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
      checkTcpPort('127.0.0.1', Number(env.MC_PORT || 25565)),
      fetchJsonSafe(`${GATEKEEPER_URL}/health`, {}, 1000),
      fetchJsonSafe(`${BOT_CONTROL_URL}/state`, {}, 1000),
    ]);

    const wandCatalog = getWandCatalogSummaries();
    const publicTts = buildPublicTtsConfig(env);

    let effectiveBotState = botState;
    if (!effectiveBotState) {
      const offlineBase = readJsonFileSafe(path.join(PROJECT_ROOT, 'data', 'base_state.json'), {
        home: null,
        sharedChests: [],
        introducedTips: [],
        ironKitUnlocked: false,
      });
      const offlineMemories = readJsonFileSafe(path.join(PROJECT_ROOT, 'data', 'memory.json'), []);
      const offlineStructured = readJsonFileSafe(path.join(PROJECT_ROOT, 'data', 'structured_memory.json'), {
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
      const offlineVillage = readJsonFileSafe(path.join(PROJECT_ROOT, 'data', 'village_buildings.json'), {
        buildings: [],
        activeJob: null,
      });
      const visionPath = path.join(PROJECT_ROOT, 'data', 'last_vision.png');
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

  if (req.method === 'POST' && urlPath === '/api/control') {
    const body = await readBody(req);

    if (body.action === 'start_stack') {
      runPsScriptDetached(path.join(PROJECT_ROOT, 'launch_everything.ps1'));
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, message: '已触发一键启动私服 + Gatekeeper + 猫猫 Bot！' }));
      return;
    }

    if (body.action === 'stop_stack') {
      runPsScriptDetached(path.join(PROJECT_ROOT, 'stop_everything.ps1'));
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, message: '已触发安全存档并关闭全部服务！' }));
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
      await proxyToBot('/wand/action', body.wandPayload || body, 10000);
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
