/**
 * 慢规划层桥接模块（bot/src/plannerBridge.js）
 * 主引擎：官方 agy CLI (gemini-helium-low) 或 pi (antigravity-acp)
 * 自动回退链（5 小时额度耗尽 / 429 / 超时无缝切换）：DeepSeek API -> 智谱 GLM API -> Gemini 官方 API -> 自定义 OpenAI 兼容端点 -> 本地规则兜底
 */
import {
  AGY_DEFAULT, agyArgs, applyModelEffort, modelCatalog, modelFailure,
  normalizeFreePlayEffort, normalizeModelEffort, runAgy,
} from './agyModels.js';
import fs from 'node:fs';
import { MAX_PLAN_STEPS } from './planReview.js';
import { SYSTEM_PROMPT } from './contextManager.js';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveMiMoApiKey, getMiMoBaseUrl, postMiMoChatCompletion } from './mimoSpeech.js';

export const ALLOWED_ACTIONS = new Set([
  'chat',
  'follow',
  'goto',
  'mine',
  'craft',
  'smelt',
  'store',
  'withdraw',
  'torch',
  'sleep',
  'defend',
  'give',
  'fish',
  'farm',
  'flatten',
  'build',
  'upgrade_building',
  'give_wand',
  'gift_food',
  'breed',
  'look_at_scene',
  'mark_landmark',
  'nether_prepare',
  'fly_to',
  'fly_stop',
  'free_play',
  'tpa',
  'sethome',
  'home',
  'back',
  'stop',
  'flee',
  'memory',
  'idle',
]);

const TIPS_1_21 = [
  '小贴士：1.21 可以用 1 个皮革 + 1 根线合成收纳袋（Bundle），下矿装各种零碎方块超省格子哦~',
  '小贴士：1.21 的自动合成器（Crafter）配合红石能半自动做面包或矿块，回基地可以一起试试！',
  '小贴士：地下探索遇到铜块和凝灰岩砖建筑就是试炼密室（Trial Chambers），里面能刷旋风人拿风弹和重锤核心哦~',
  '小贴士：如果抓到狼，用刷子刷犰狳掉的鳞甲可以做狼铠，给狗狗穿上超耐打！',
  '小贴士：铜灯（Copper Bulb）是自带 T 触发器开关的红石灯，按一下亮再按一下灭，装饰基地超好用~',
];

let tipCursor = 0;

// 供控制面板实时展示最近一次规划使用的引擎与状态
const plannerTelemetry = {
  lastBackend: null,
  cachedTokens: null,
  lastModel: null,
  lastLatencyMs: null,
  lastAt: null,
  lastError: null,
  quotaFallbackActive: false,
  totalCalls: 0,
  fallbackCalls: 0,
};

export function getPlannerTelemetry() {
  return { ...plannerTelemetry };
}

function resolveAgyBin() {
  const selected = process.env.AGY_BIN?.trim();
  if (selected) {
    // Panel and bot can start from different working directories.
    return /[\\/]/.test(selected) ? path.resolve(import.meta.dirname, '../..', selected) : selected;
  }
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe'),
    'agy.exe',
    'agy',
  ].filter(Boolean);

  for (const c of candidates) {
    if (c.includes(path.sep) && fs.existsSync(c)) return c;
  }
  return 'agy';
}

function resolvePiBin() {
  const candidates = [
    process.env.PI_BIN,
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'node', 'pi.cmd'),
    path.join(process.env.APPDATA || '', 'npm', 'pi.cmd'),
    'pi.cmd',
    'pi',
  ].filter(Boolean);

  for (const c of candidates) {
    if (c.includes(path.sep) && fs.existsSync(c)) return c;
  }
  return process.platform === 'win32' ? 'pi.cmd' : 'pi';
}

function buildChildEnv() {
  const agyDir = path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin');
  const nodeDir = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'node');
  const extraPaths = [agyDir, nodeDir].filter((p) => p && fs.existsSync(p));
  const mergedPath = [...extraPaths, process.env.PATH || ''].join(path.delimiter);

  return {
    ...process.env,
    PATH: mergedPath,
    ...(process.env.HTTP_PROXY ? { HTTP_PROXY: process.env.HTTP_PROXY } : {}),
    ...(process.env.HTTPS_PROXY ? { HTTPS_PROXY: process.env.HTTPS_PROXY } : {}),
  };
}

let plannerRequestSeq = 0;

export function getPlannerRequestSeq() {
  return plannerRequestSeq;
}

export function createPlannerAbortError(message = 'Planner request aborted', { stale = false, code = 'PLANNER_ABORTED' } = {}) {
  const err = new Error(message);
  err.name = 'AbortError';
  err.stale = Boolean(stale);
  err.code = code;
  return err;
}

export function isPlannerAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || err.stale === true || err.code === 'PLANNER_STALE' || err.code === 'PLANNER_ABORTED'));
}

export function isPlannerRequestStale({ signal = null, requestEpoch = null, getCurrentEpoch = null } = {}) {
  if (signal?.aborted) return true;
  if (requestEpoch !== null && requestEpoch !== undefined && typeof getCurrentEpoch === 'function') {
    return getCurrentEpoch() !== requestEpoch;
  }
  return false;
}

function isExternalAbort(signal, requestEpoch = null, getCurrentEpoch = null) {
  return isPlannerRequestStale({ signal, requestEpoch, getCurrentEpoch });
}

function clampFiniteInt(val, fallback, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function sanitizeActionArgs(action, rawArgs) {
  const args = { ...rawArgs };
  if (args.count !== undefined) {
    args.count = clampFiniteInt(args.count, 1, 1, 64);
  }
  if (args.radius !== undefined) {
    const maxRadius = action === 'flatten' ? 16 : 64;
    args.radius = clampFiniteInt(args.radius, action === 'flatten' ? 4 : 24, 1, maxRadius);
  }
  if (args.maxCasts !== undefined) {
    args.maxCasts = clampFiniteInt(args.maxCasts, 5, 1, 50);
  }
  if (args.maxRange !== undefined) {
    args.maxRange = clampFiniteInt(args.maxRange, 10, 1, 32);
  }
  if (args.maxCrops !== undefined) {
    args.maxCrops = clampFiniteInt(args.maxCrops, 16, 1, 128);
  }
  if (action === 'free_play') {
    args.durationSec = 480;
    // 回合限制由会话配置或调用方显式指定，主脑无需估算探索步数。
    delete args.maxTurns;
    if (typeof args.goal === 'string') {
      args.goal = args.goal.replace(/[\r\n]+/g, ' ').trim().slice(0, 100);
    }
  }
  return args;
}

function spawnCommand(cmd, args, { timeoutMs = 45000, useShell = false, stdinText = null, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createPlannerAbortError());
      return;
    }
    const hasStdin = stdinText !== null && stdinText !== undefined;
    const child = spawn(cmd, args, {
      env: buildChildEnv(),
      shell: useShell,
      windowsHide: true,
      stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    if (hasStdin && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(String(stdinText), 'utf-8');
    }

    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      reject(createPlannerAbortError());
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      reject(new Error(`Planner CLI timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    // A chunk boundary may split a Chinese character in the JSON response.
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (signal?.aborted) {
        reject(createPlannerAbortError());
        return;
      }
      if (code !== 0) {
        const diagnostic = extractFirstJsonObject(stdout)?.error || stderr || stdout;
        reject(new Error(`CLI exited with code ${code}: ${String(diagnostic).slice(0, 300)}`));
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

function extractFirstJsonObject(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;

  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // continue
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim());
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // continue
    }
  }

  let start = trimmed.indexOf('{');
  while (start !== -1) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    let matchedEnd = -1;
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          matchedEnd = i;
          break;
        }
      }
    }
    if (matchedEnd !== -1) {
      const slice = trimmed.slice(start, matchedEnd + 1);
      try {
        const parsed = JSON.parse(slice);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {
        // continue scanning from next '{'
      }
    }
    start = trimmed.indexOf('{', start + 1);
  }
  return null;
}

function normalizeStep(stepObj) {
  if (!stepObj || typeof stepObj !== 'object') return null;
  const rawAction = String(stepObj.action || '').trim().toLowerCase();
  if (!ALLOWED_ACTIONS.has(rawAction)) return null;
  const rawArgs =
    stepObj.args && typeof stepObj.args === 'object' && !Array.isArray(stepObj.args)
      ? stepObj.args
      : {};
  const step = { action: rawAction, args: sanitizeActionArgs(rawAction, rawArgs) };
  if (['continue', 'stop', 'replan'].includes(stepObj.onFailure)) step.onFailure = stepObj.onFailure;
  return step;
}

/** 解析模型输出（兼容 agy json 信封、裸单步 JSON 与多步 steps 计划；拒绝截断 JSON、空对象 {} 或无有效字段回复） */
export function parsePlannerOutput(rawText) {
  let obj = extractFirstJsonObject(rawText);

  if (obj && typeof obj.response === 'string' && !obj.action && !Array.isArray(obj.steps)) {
    obj = extractFirstJsonObject(obj.response);
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return null;
  }

  const emote = ['happy', 'shy', 'question', 'peek'].includes(obj.emote) ? obj.emote : '';
  const rawSay = typeof obj.say === 'string' ? obj.say.replace(/[\r\n]+/g, ' ').trim().slice(0, 220) : '';
  let steps = [];
  if (Array.isArray(obj.steps) && obj.steps.length > 0) {
    steps = obj.steps.map(normalizeStep).filter(Boolean).slice(0, MAX_PLAN_STEPS);
  }
  if (!steps.length && obj.action) {
    const single = normalizeStep(obj);
    if (single) steps = [single];
  }
  const planMode = ['continue', 'append', 'replace', 'idle'].includes(obj.planMode) ? obj.planMode : null;
  if (!steps.length && (planMode === 'continue' || planMode === 'idle')) steps = [{ action: 'idle', args: {} }];
  if (!steps.length) {
    if (!rawSay && !emote) {
      return null;
    }
    steps = [{ action: 'chat', args: {} }];
  }

  const primary = steps[0];
  const goal = typeof obj.goal === 'string' ? obj.goal.replace(/[\r\n]+/g, ' ').trim().slice(0, 80) : '';
  const say = typeof obj.say === 'string' ? obj.say.replace(/[\r\n]+/g, ' ').trim().slice(0, 220) : '';
  const memory = typeof obj.memory === 'string' ? obj.memory.replace(/[\r\n]+/g, ' ').trim().slice(0, 200) : '';
  const tipId = typeof obj.tipId === 'string' ? obj.tipId.trim().slice(0, 40) : '';
  let landmark = null;
  if (obj.landmark && typeof obj.landmark === 'object' && !Array.isArray(obj.landmark)) {
    const lmName = typeof obj.landmark.name === 'string' ? obj.landmark.name.replace(/[\r\n]+/g, ' ').trim().slice(0, 60) : '';
    if (lmName) {
      landmark = {
        name: lmName,
        pos: obj.landmark.pos ?? null,
        category: typeof obj.landmark.category === 'string' ? obj.landmark.category.trim().slice(0, 30) : 'landmark',
      };
    }
  }
  const mood = typeof obj.mood === 'string' ? obj.mood.trim().toLowerCase().slice(0, 20) : '';

  return {
    goal,
    planMode,
    skipNextPlanning: obj.skipNextPlanning === true,
    priority: Number.isFinite(obj.priority) && obj.priority >= 0 && obj.priority <= 1 ? obj.priority : null,
    switchSay: typeof obj.switchSay === 'string' ? obj.switchSay.replace(/[\r\n]+/g, ' ').trim().slice(0, 80) : '',
    action: primary.action,
    args: primary.args,
    steps,
    say,
    memory,
    tipId,
    landmark,
    mood,
    emote,
  };
}

/** 本地规则兜底规划器：当主引擎与所有备用 API 均不可用时保持 Bot 可用 */
export function buildFallbackDecision(triggerEvent, snapshot = {}) {
  const inv = snapshot?.inv || {};

  if (triggerEvent.type === 'rare_fishing_loot') {
    const loot = triggerEvent.loot || {};
    const enchStr = Array.isArray(loot.enchants) && loot.enchants.length
      ? `（附魔：${loot.enchants.map((e) => `${e.name} ${e.lvl}`).join('、')}）`
      : '';
    return {
      goal: '钓鱼稀有出货播报',
      action: 'chat',
      args: {},
      steps: [{ action: 'chat', args: {} }],
      say: `喵呜！出货啦！我刚钓到了稀有宝贝 ${loot.name || '神秘宝藏'}${enchStr}，快来瞧瞧~`,
      memory: `钓鱼出货：${loot.name || 'rare_loot'}${enchStr}`,
      tipId: '',
      fallback: true,
    };
  }

  if (triggerEvent.type === 'progress_checkin_15m') {
    const tip = TIPS_1_21[tipCursor % TIPS_1_21.length];
    tipCursor += 1;
    return { goal: '1.21小贴士', action: 'chat', args: {}, steps: [{ action: 'chat', args: {} }], say: tip, memory: '', tipId: '', fallback: true };
  }

  if (triggerEvent.type === 'proactive_idle_tick') {
    const hasPickaxe = Object.keys(inv).some((k) => k.endsWith('_pickaxe'));
    if (!hasPickaxe) {
      const steps = [
        { action: 'mine', args: { target: 'log', count: 4 } },
        { action: 'craft', args: { item: 'wooden_pickaxe', count: 1 } },
      ];
      return { goal: '砍木头自制木镐', action: steps[0].action, args: steps[0].args, steps, say: '', memory: '', tipId: '', fallback: true };
    }
    if (inv.fishing_rod && snapshot?.env?.hasOpenWater !== false) {
      return { goal: '水边钓鱼', action: 'fish', args: { maxCasts: 5 }, steps: [{ action: 'fish', args: { maxCasts: 5 } }], say: '', memory: '', tipId: '', fallback: true };
    }
    if ((inv.wheat_seeds || inv.carrot || inv.potato) && (snapshot?.env?.matureCropCount ?? 0) > 0) {
      return { goal: '巡检农田', action: 'farm', args: { radius: 24 }, steps: [{ action: 'farm', args: { radius: 24 } }], say: '', memory: '', tipId: '', fallback: true };
    }
    return { goal: '收集木材', action: 'mine', args: { target: 'log', count: 16 }, steps: [{ action: 'mine', args: { target: 'log', count: 16 } }], say: '', memory: '', tipId: '', fallback: true };
  }

  if (triggerEvent.type === 'chat') {
    // 主脑不可用时只承接完整的简单祈使句，不凭话题、回忆或多步请求中的词猜动作。
    const msg = String(triggerEvent.message || '').trim()
      .replace(/^(?:猫猫[，, ]*)?(?:请)?(?:帮我|给我)?(?:去)?/, '')
      .replace(/吧?[！!。.~～]*$/, '');
    if (/^(?:砍树|砍木头|砍原木)$/i.test(msg)) {
      return { goal: '砍树囤一组木头', action: 'mine', args: { target: 'log', count: 64 }, steps: [{ action: 'mine', args: { target: 'log', count: 64 } }], say: '好哒，我去附近砍木头，砍够一组就回家整理喵~', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:挖煤|挖煤矿)$/i.test(msg)) {
      return { goal: '挖煤', action: 'mine', args: { target: 'coal', count: 4 }, steps: [{ action: 'mine', args: { target: 'coal', count: 4 } }], say: '收到，我去挖点煤矿！', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:挖铁|挖铁矿)$/i.test(msg)) {
      return { goal: '挖铁矿', action: 'mine', args: { target: 'iron', count: 4 }, steps: [{ action: 'mine', args: { target: 'iron', count: 4 } }], say: '我去附近找找铁矿~', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:挖石|挖圆石|挖石头)$/i.test(msg)) {
      return { goal: '挖圆石', action: 'mine', args: { target: 'stone', count: 6 }, steps: [{ action: 'mine', args: { target: 'stone', count: 6 } }], say: '这就去敲点圆石回来~', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:种田|收菜|种小麦|收小麦|打理农田)$/i.test(msg)) {
      return { goal: '种田收菜', action: 'farm', args: { radius: 24 }, steps: [{ action: 'farm', args: { radius: 24 } }], say: '交给我，我去巡检农田收割补种！', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:整地|平地)$/i.test(msg)) {
      return { goal: '安全整地', action: 'flatten', args: { radius: 4 }, steps: [{ action: 'flatten', args: { radius: 4 } }], say: '明白，我小心清理附近凸起的土石，不会碰你的建筑~', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:钓鱼|fish)$/i.test(msg)) {
      return { goal: '去水边钓鱼', action: 'fish', args: { maxCasts: 5 }, steps: [{ action: 'fish', args: { maxCasts: 5 } }], say: '好耶，去水边甩几杆试试手气！', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:烧矿|熔炼|烤肉|烤鱼)$/i.test(msg)) {
      return { goal: '熔炼矿石/烤食物', action: 'smelt', args: { count: 4 }, steps: [{ action: 'smelt', args: { count: 4 } }], say: '好哒，我去找熔炉帮忙烧一下~', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:存箱子|放箱子|存东西|整理背包)$/i.test(msg)) {
      return { goal: '整理存箱子', action: 'store', args: { radius: 24 }, steps: [{ action: 'store', args: { radius: 24 } }], say: '明白，我去把多余物资存进箱子~', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:插火把|点亮)$/i.test(msg)) {
      return { goal: '插火把照明', action: 'torch', args: {}, steps: [{ action: 'torch', args: {} }], say: '这就插根火把亮堂一下~', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:睡觉|上床)$/i.test(msg)) {
      return { goal: '找床睡觉', action: 'sleep', args: {}, steps: [{ action: 'sleep', args: {} }], say: '好呀，我去找张床眯一会儿~', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:打怪|护卫|保护我|清怪)$/i.test(msg)) {
      return { goal: '清理附近怪物', action: 'defend', args: { maxRange: 10 }, steps: [{ action: 'defend', args: { maxRange: 10 } }], say: '交给我，看招喵！', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:设家|定家|sethome)$/i.test(msg)) {
      return { goal: '设置基地家', action: 'sethome', args: {}, steps: [{ action: 'sethome', args: {} }], say: '好哒，把这里设为咱们的家咯~', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:回家|回基地)$/i.test(msg)) {
      return { goal: '回基地看家', action: 'home', args: {}, steps: [{ action: 'home', args: {} }], say: '收到，我先 /home 回基地看家干活去啦~', memory: '', tipId: '', fallback: true };
    }
    if (/^(?:(?:做|合成|送)(?:个|一个)?收纳袋|bundle)$/i.test(msg)) {
      return {
        goal: '合成并赠送1.21收纳袋',
        action: 'craft',
        args: { item: 'bundle', count: 1 },
        steps: [
          { action: 'craft', args: { item: 'bundle', count: 1 } },
          { action: 'give', args: { item: 'bundle', count: 1 } },
        ],
        say: '1.21 收纳袋只要 1 皮革 + 1 线就能做，能塞一堆零碎物品！我这就看看材料帮你做一个送你~',
        memory: '',
        tipId: 'bundle',
        fallback: true,
      };
    }
  }

  return {
    goal: '',
    action: 'chat',
    args: {},
    steps: [{ action: 'chat', args: {} }],
    say: '喵~我刚才走神了一下，你可以再说具体一点吗？',
    memory: '',
    tipId: '',
    fallback: true,
  };
}

function isLikelyQuotaError(msg) {
  return /quota|rate.?limit|429|exhausted|5.?hour|credit|capacity|too many requests|limit reached/i.test(String(msg || ''));
}

const catalog = modelCatalog(async bin => (await spawnCommand(bin, ['models'], { timeoutMs: 15000 })).stdout);
export const listAgyModels = (refresh = false) => catalog(resolveAgyBin(), refresh);

export function fitAgyPromptForWin32(prompt, maxChars = 28000) {
  const text = String(prompt || '');
  // libuv quotes argv on Windows. Quotes and preceding backslashes cost extra UTF-16 units.
  const cost = s => s.length + (s.match(/["\\]/g)?.length || 0);
  const unit = ch => ch === '"' || ch === '\\' ? 2 : 1;
  if (cost(text) <= maxChars) return text;
  const live = text.lastIndexOf('\n# 当前现场\n');
  if (live < 0) {
    let left = maxChars;
    let end = 0;
    while (end < text.length && (left -= unit(text[end])) >= 0) end++;
    return text.slice(0, end);
  }
  const marker = '\n# 本次探索完整历程\n';
  const hist = text.indexOf(marker);
  const gap = '\n(部分历程已省略)\n';
  // Keep the frozen instructions and the newest results, even for a single huge
  // script log or a delta with no history heading. Never cut off the live scene.
  const budget = maxChars - gap.length;
  const headEnd = hist >= 0 ? hist + marker.length : '# 新增历程\n'.length;
  const head = text.slice(0, Math.min(headEnd, Math.floor(budget / 4)));
  let left = budget - cost(head);
  let start = text.length;
  while (start > head.length && (left -= unit(text[start - 1])) >= 0) start--;
  const nextTurn = text.indexOf('\nT', start);
  if (nextTurn >= 0 && nextTurn < live) start = nextTurn + 1;
  return head + gap + text.slice(start);
}

async function callAgyCli(prompt, { model, effort, timeoutMs, signal = null, parse = parsePlannerOutput, conversationId = null }) {
  if (signal?.aborted) throw createPlannerAbortError();
  const agyBin = resolveAgyBin();
  const timeoutSec = Math.max(15, Math.round(timeoutMs / 1000));
  const safePrompt = process.platform === 'win32' ? fitAgyPromptForWin32(prompt) : prompt;
  const args = [];
  if (conversationId) args.push('--conversation', conversationId);
  args.push('-p', safePrompt, '--output-format', 'json', '--print-timeout', `${timeoutSec}s`);
  args.push(...agyArgs(model, effort));

  const { stdout } = await spawnCommand(agyBin, args, {
    timeoutMs, useShell: false, signal,
  });
  if (signal?.aborted) throw createPlannerAbortError();
  // 检查 agy json 信封里的 ERROR 状态（例如额度用尽）
  const env = extractFirstJsonObject(stdout);
  if (env && env.status === 'ERROR') {
    throw new Error(env.error || 'agy returned status=ERROR');
  }
  return {
    parsed: parse(stdout),
    model: typeof env?.model === 'string' ? env.model : model,
    requestedModel: model,
    conversationId: typeof env?.conversation_id === 'string' && env.conversation_id ? env.conversation_id : null,
    cachedTokens: cachedTokens(env),
  };
}

async function callPiCli(prompt, { provider, model, effort, timeoutMs, signal = null, parse = parsePlannerOutput }) {
  if (signal?.aborted) throw createPlannerAbortError();
  const piBin = resolvePiBin();
  const args = ['-p', '--no-session', '--no-tools'];
  if (provider && model) {
    args.push('--provider', provider, '--model', model);
  } else if (model) {
    args.push('--model', model);
  }
  if (effort) args.push('--thinking', effort === 'max' ? 'xhigh' : effort);

  const { stdout } = await spawnCommand(piBin, args, {
    timeoutMs,
    useShell: process.platform === 'win32',
    stdinText: prompt,
    signal,
  });
  if (signal?.aborted) throw createPlannerAbortError();
  return { parsed: parse(stdout), model: `${provider}/${model}` };
}

/** 规范化 OpenAI 兼容端点：兼容仅填根地址、/v1 或已带 /chat/completions 的地址 */
export function resolveOpenAIChatEndpoint(baseUrl) {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/\/chat\/completions$/i.test(clean)) return clean;
  return `${clean}/chat/completions`;
}

function isGlmOpenAICompat(baseUrl, model, providerId = '') {
  return (
    providerId === 'glm' ||
    /bigmodel\.cn|z\.ai/i.test(String(baseUrl || '')) ||
    /^glm-/i.test(String(model || '').trim())
  );
}

function extractOpenAIMessageText(data) {
  const msg = data?.choices?.[0]?.message;
  if (!msg) return '';
  let content = msg.content;
  if (Array.isArray(content)) {
    content = content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('');
  }
  // 绝不将仅含 reasoning_content/reasoning 的思考过程误当作最终 JSON 指令
  return String(content || '').trim();
}

function plannerPayload(prompt) {
  if (typeof prompt === 'string') {
    return {
      systemPrompt: SYSTEM_PROMPT,
      userPrompt: prompt.startsWith(SYSTEM_PROMPT + '\n\n') ? prompt.slice(SYSTEM_PROMPT.length + 2) : prompt,
      fullPrompt: prompt,
    };
  }
  const { systemPrompt, userPrompt } = prompt;
  return { systemPrompt, userPrompt, fullPrompt: systemPrompt + '\n\n' + userPrompt };
}

function plannerMessages(prompt) {
  const { systemPrompt, userPrompt } = prompt;
  return [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }];
}

function cachedTokens(data) {
  const count = data?.usage?.cache_read_tokens
    ?? data?.usage?.prompt_tokens_details?.cached_tokens
    ?? data?.usage?.prompt_cache_hit_tokens
    ?? data?.usageMetadata?.cachedContentTokenCount;
  return Number.isFinite(count) ? count : null;
}

/** 通用 OpenAI 兼容备用 API 调用（支持 DeepSeek、智谱 GLM 5.3/5.4、硅基流动、Ollama 等） */
async function callOpenAICompatApi(prompt, { apiKey, baseUrl, model, timeoutMs, maxTokens = 600, providerId = '', signal = null, parse = parsePlannerOutput }) {
  if (signal?.aborted) throw createPlannerAbortError();
  if (!baseUrl || !model) throw new Error('Missing baseUrl or model');
  const endpoint = resolveOpenAIChatEndpoint(baseUrl);
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort(createPlannerAbortError());
  signal?.addEventListener?.('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`OpenAI-compat provider timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  const useGlmNoThinking = isGlmOpenAICompat(baseUrl, model, providerId);

  const sendOnce = async (disableThinking) => {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const body = {
      model,
      temperature: 0.4,
      max_tokens: maxTokens,
      messages: plannerMessages(prompt),
    };
    if (disableThinking) {
      body.thinking = { type: 'disabled' };
    }

    return fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify(body),
    });
  };

  try {
    let res = await sendOnce(useGlmNoThinking);
    if (!res.ok && useGlmNoThinking && res.status === 400) {
      const firstErr = await res.text().catch(() => '');
      if (/thinking|unknown|unrecognized|extra|invalid/i.test(firstErr)) {
        res = await sendOnce(false);
      } else {
        throw new Error(`HTTP ${res.status}: ${firstErr.slice(0, 200)}`);
      }
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    const data = await res.json();
    const content = extractOpenAIMessageText(data);
    const parsed = parse(content);
    if (!parsed) throw new Error('Invalid or empty JSON output from OpenAI-compat API');
    return { parsed, model, cachedTokens: cachedTokens(data) };
  } catch (err) {
    if (signal?.aborted) throw createPlannerAbortError();
    if (timedOut) {
      const te = new Error(`OpenAI-compat provider timed out after ${timeoutMs}ms`);
      te.code = 'ETIMEDOUT';
      throw te;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onExternalAbort);
  }
}

/** Google Gemini 官方 REST API 备用调用（默认 gemini-4-hydrogen） */
async function callGeminiRestApi(prompt, { apiKey, baseUrl, model, timeoutMs, effort = 'low', maxOutputTokens = 1024, signal = null, parse = parsePlannerOutput }) {
  if (signal?.aborted) throw createPlannerAbortError();
  if (!apiKey) throw new Error('Missing GEMINI_API_KEY');
  const m = String(model || 'gemini-4-hydrogen').trim() || 'gemini-4-hydrogen';
  const root = String(baseUrl || 'https://generativelanguage.googleapis.com/v1beta').trim().replace(/\/+$/, '');
  const url = `${root}/models/${encodeURIComponent(m)}:generateContent`;
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort(createPlannerAbortError());
  signal?.addEventListener?.('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Gemini API timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  const { systemPrompt, userPrompt } = prompt;
  const useThinkingLevel = /^gemini-4/i.test(m);

  const sendOnce = async (withThinkingLevel) => {
    const generationConfig = {
      temperature: 0.4,
      maxOutputTokens,
      responseMimeType: 'application/json',
    };
    if (withThinkingLevel) {
      generationConfig.thinkingConfig = { thinkingLevel: ['xhigh', 'max'].includes(effort) ? 'high' : effort };
    }
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig,
      }),
    });
  };

  try {
    let res = await sendOnce(useThinkingLevel);
    if (!res.ok && useThinkingLevel && res.status === 400) {
      const firstErr = await res.text().catch(() => '');
      if (/thinking|unknown|invalid/i.test(firstErr)) {
        res = await sendOnce(false);
      } else {
        throw new Error(`Gemini HTTP ${res.status}: ${firstErr.slice(0, 200)}`);
      }
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const answerParts = parts.filter((p) => !p?.thought && typeof p?.text === 'string');
    const content = answerParts.map((p) => p?.text || '').join('').trim();
    const parsed = parse(content);
    if (!parsed) throw new Error('Invalid or empty JSON output from Gemini API');
    return { parsed, model: m, cachedTokens: cachedTokens(data) };
  } catch (err) {
    if (signal?.aborted) throw createPlannerAbortError();
    if (timedOut) {
      const te = new Error(`Gemini API timed out after ${timeoutMs}ms`);
      te.code = 'ETIMEDOUT';
      throw te;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onExternalAbort);
  }
}

/** 小米 MiMo 备用规划 API 调用 */
async function callMiMoPlannerApi(prompt, { model, apiKey, baseUrl, timeoutMs, maxTokens = 500, signal = null, parse = parsePlannerOutput }) {
  if (signal?.aborted) throw createPlannerAbortError();
  const m = model || 'mimo-v2.6-flash';
  const data = await postMiMoChatCompletion(
    {
      model: m,
      temperature: 0.4,
      max_tokens: maxTokens,
      messages: plannerMessages(prompt),
    },
    { apiKey, baseUrl, timeoutMs, signal }
  );
  if (signal?.aborted) throw createPlannerAbortError();
  const content = extractOpenAIMessageText(data);
  const parsed = parse(content);
  if (!parsed) throw new Error('Invalid or empty JSON output from MiMo API');
  return { parsed, model: m, cachedTokens: cachedTokens(data) };
}

function getBackupProviderDefs(env = process.env) {
  const mimoKey = env === process.env ? resolveMiMoApiKey() : (env.MIMO_API_KEY || env.XIAOMI_API_KEY || resolveMiMoApiKey()).trim();
  const mimoBaseUrl = (env.MIMO_BASE_URL || getMiMoBaseUrl()).trim();

  return {
    deepseek: {
      id: 'deepseek',
      label: 'DeepSeek API',
      configured: Boolean((env.DEEPSEEK_API_KEY || '').trim()),
      apiKey: (env.DEEPSEEK_API_KEY || '').trim(),
      baseUrl: (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1').trim(),
      model: (env.DEEPSEEK_MODEL || 'deepseek-chat').trim(),
      kind: 'openai',
    },
    glm: {
      id: 'glm',
      label: '智谱 GLM API',
      configured: Boolean((env.GLM_API_KEY || '').trim()),
      apiKey: (env.GLM_API_KEY || '').trim(),
      baseUrl: (env.GLM_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4').trim(),
      model: (env.GLM_MODEL || 'glm-5.3-flash').trim(),
      kind: 'openai',
    },
    gemini: {
      id: 'gemini',
      label: 'Gemini 官方 API',
      configured: Boolean((env.GEMINI_API_KEY || '').trim()),
      apiKey: (env.GEMINI_API_KEY || '').trim(),
      baseUrl: (env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').trim(),
      model: (env.GEMINI_MODEL || 'gemini-4-hydrogen').trim(),
      kind: 'gemini',
    },
    mimo: {
      id: 'mimo',
      label: '小米 MiMo API',
      configured: Boolean(mimoKey),
      apiKey: mimoKey,
      baseUrl: mimoBaseUrl,
      model: (env.MIMO_PLANNER_MODEL || env.MIMO_VLM_MODEL || 'mimo-v2.6-flash').trim(),
      kind: 'mimo',
    },
    custom: {
      id: 'custom',
      label: '自定义 OpenAI 兼容 API',
      configured: Boolean((env.CUSTOM_BASE_URL || '').trim() && (env.CUSTOM_MODEL || '').trim()),
      apiKey: (env.CUSTOM_API_KEY || '').trim(),
      baseUrl: (env.CUSTOM_BASE_URL || '').trim(),
      model: (env.CUSTOM_MODEL || '').trim(),
      kind: 'openai',
    },
  };
}

export function getConfiguredBackupProviders(env = process.env) {
  const rawOrder = String(env.BACKUP_API_ORDER ?? '').trim();
  const hasExplicitOrder = rawOrder.length > 0;
  const order = [
    ...new Set(
      (hasExplicitOrder ? rawOrder : 'deepseek,glm,gemini,mimo,custom')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    ),
  ];

  const defs = getBackupProviderDefs(env);

  if (!hasExplicitOrder && defs.mimo.configured && !order.includes('mimo')) {
    order.push('mimo');
  }

  return order.map((id) => defs[id]).filter(Boolean);
}

/** 供控制面板「测试连通性」按钮单独探测任意主/备用后端（支持直接传入未保存的表单覆盖值） */
export async function testProviderConnection(providerId, overrides = {}) {
  const testPrompt = 'Return ONLY one valid JSON line: {"action":"chat","args":{},"say":"ok","memory":""}';
  const apiPrompt = plannerPayload(testPrompt);
  const timeoutMs = 20000;
  const t0 = Date.now();
  const ov = overrides && typeof overrides === 'object' ? overrides : {};
  const pickStr = (overrideVal, savedVal) => {
    const s = typeof overrideVal === 'string' ? overrideVal.trim() : '';
    return s || String(savedVal || '').trim();
  };

  try {
    if (providerId === 'agy') {
      const r = await callAgyCli(testPrompt, {
        model: pickStr(ov.model, process.env.PLANNER_MODEL || AGY_DEFAULT),
        effort: pickStr(ov.effort, process.env.PLANNER_EFFORT || 'low'),
        timeoutMs,
      });
      return { ok: Boolean(r.parsed), provider: 'agy', model: r.model, latencyMs: Date.now() - t0 };
    }
    if (providerId === 'pi') {
      const r = await callPiCli(testPrompt, {
        provider: pickStr(ov.provider, process.env.PLANNER_MODEL_PROVIDER || 'antigravity-acp'),
        model: pickStr(ov.model, process.env.PI_MODEL?.trim() || process.env.PLANNER_MODEL || 'gemini-4-hydrogen-low'),
        timeoutMs,
      });
      return { ok: Boolean(r.parsed), provider: 'pi', model: r.model, latencyMs: Date.now() - t0 };
    }
    const allProviders = getConfiguredBackupProviders({
      ...process.env,
      BACKUP_API_ORDER: 'deepseek,glm,gemini,mimo,custom',
    });
    const backup = allProviders.find((b) => b.id === providerId);
    if (!backup) {
      return { ok: false, provider: providerId, error: `未知后端：${providerId}` };
    }

    const effectiveApiKey = pickStr(ov.apiKey, backup.apiKey);
    const effectiveBaseUrl = pickStr(ov.baseUrl, backup.baseUrl);
    const effectiveModel = pickStr(ov.model, backup.model);
    const usedUnsaved = Boolean(
      (typeof ov.apiKey === 'string' && ov.apiKey.trim()) ||
      (typeof ov.baseUrl === 'string' && ov.baseUrl.trim() && ov.baseUrl.trim() !== backup.baseUrl) ||
      (typeof ov.model === 'string' && ov.model.trim() && ov.model.trim() !== backup.model)
    );

    const hasRequired =
      backup.id === 'custom'
        ? Boolean(effectiveBaseUrl && effectiveModel)
        : backup.kind === 'mimo'
          ? Boolean(effectiveApiKey)
          : Boolean(effectiveApiKey && effectiveModel);

    if (!hasRequired) {
      return {
        ok: false,
        provider: providerId,
        error: backup.id === 'custom' ? '请填写 Base URL 和模型名' : '未配置 API Key 或模型名',
      };
    }

    const r =
      backup.kind === 'gemini'
        ? await callGeminiRestApi(apiPrompt, {
            apiKey: effectiveApiKey,
            baseUrl: effectiveBaseUrl,
            model: effectiveModel,
            timeoutMs,
          })
        : backup.kind === 'mimo'
          ? await callMiMoPlannerApi(apiPrompt, {
              model: effectiveModel,
              apiKey: effectiveApiKey,
              baseUrl: effectiveBaseUrl,
              timeoutMs,
            })
          : await callOpenAICompatApi(apiPrompt, {
              apiKey: effectiveApiKey,
              baseUrl: effectiveBaseUrl,
              model: effectiveModel,
              timeoutMs,
              providerId: backup.id,
            });
    return {
      ok: Boolean(r.parsed),
      provider: providerId,
      model: r.model,
      latencyMs: Date.now() - t0,
      usedUnsaved,
    };
  } catch (err) {
    return { ok: false, provider: providerId, error: err.message, latencyMs: Date.now() - t0 };
  }
}

/**
 * 调用慢规划层（主引擎 -> 已配置的备用 API 回退链 -> 本地规则兜底）
 */
export async function requestSlowPlan(
  promptOrPayload,
  triggerEvent,
  snapshot = {},
  { signal = null, requestEpoch = null, getCurrentEpoch = null } = {}
) {
  const prompt = plannerPayload(promptOrPayload);
  const throwIfStale = () => {
    if (signal?.aborted) {
      throw createPlannerAbortError('Planner request aborted', { stale: false, code: 'PLANNER_ABORTED' });
    }
    if (
      requestEpoch !== null &&
      requestEpoch !== undefined &&
      typeof getCurrentEpoch === 'function' &&
      getCurrentEpoch() !== requestEpoch
    ) {
      throw createPlannerAbortError('Planner request superseded by newer epoch', {
        stale: true,
        code: 'PLANNER_STALE',
      });
    }
  };

  throwIfStale();
  const requestSeq = ++plannerRequestSeq;
  const backend = (process.env.PLANNER_BACKEND || 'agy').trim().toLowerCase();
  const provider = (process.env.PLANNER_MODEL_PROVIDER || 'antigravity-acp').trim();
  const configuredModel = process.env.PLANNER_MODEL?.trim();
  const model = configuredModel || AGY_DEFAULT;
  const effort = (process.env.PLANNER_EFFORT || 'low').trim();
  const timeoutMs = clampFiniteInt(process.env.PLANNER_TIMEOUT_MS || 45000, 45000, 1, 300000);

  plannerTelemetry.totalCalls += 1;
  const t0 = Date.now();

  const primaryChain =
    backend === 'agy'
      ? ['agy']
      : backend === 'pi'
        ? ['pi']
        : backend === 'fallback'
          ? []
          : backend === 'deepseek' || backend === 'glm' || backend === 'gemini' || backend === 'mimo' || backend === 'custom'
            ? []
            : ['agy', 'pi'];

  // Keep the original channel order and cap the remaining chain even if
  // several configured endpoints hang. A single agy switch gets no extra time.
  const remaining = () => 2 * timeoutMs - (Date.now() - t0);
  let switchReason = '';
  let sawPrimaryFailure = false;
  let sawQuotaFailure = false;
  let lastErrMsg = null;
  let attemptIndex = 0;

  // Keep the existing pi/API order. Only the agy step shares a single budget
  // across models; never replay actions after a cancellation or a newer epoch.
  const runPrimary = () => runAgy({
    model, timeoutMs, signal, check: throwIfStale, list: listAgyModels,
    preference: process.env.AGY_FALLBACK_MODELS?.trim() || 'auto',
    invoke: (id, remaining) => callAgyCli(prompt.fullPrompt, { model: id, effort, timeoutMs: remaining, signal }),
  });

  // 1. 尝试主引擎（agy / pi）
  for (const step of primaryChain) {
    throwIfStale();
    if (remaining() <= 0) break;
    const curAttempt = attemptIndex;
    attemptIndex += 1;
    try {
      const res =
        step === 'agy'
          ? await runPrimary()
          : await callPiCli(prompt.fullPrompt, { provider, model: process.env.PI_MODEL?.trim() || configuredModel || 'gemini-4-hydrogen-low', timeoutMs: Math.min(timeoutMs, remaining()), signal });
      throwIfStale();
      if (res?.parsed) {
        if (curAttempt > 0 || sawPrimaryFailure || res.switchReason) plannerTelemetry.fallbackCalls += 1;
        plannerTelemetry.lastBackend = step;
        plannerTelemetry.cachedTokens = null;
        plannerTelemetry.lastModel = res.model;
        plannerTelemetry.lastLatencyMs = Date.now() - t0;
        plannerTelemetry.lastAt = new Date().toISOString();
        plannerTelemetry.lastError = curAttempt > 0 ? lastErrMsg : null;
        plannerTelemetry.switchReason = res.switchReason || switchReason;
        plannerTelemetry.quotaFallbackActive = Boolean(res.switchReason) || curAttempt > 0;
        return {
          ...res.parsed,
          backend: step,
          model: res.model,
          latencyMs: plannerTelemetry.lastLatencyMs,
          requestEpoch,
          requestSeq,
        };
      }
      throw new Error(`Invalid or empty JSON output from ${step}`);
    } catch (err) {
      if (isPlannerAbortError(err) || isExternalAbort(signal, requestEpoch, getCurrentEpoch)) {
        throwIfStale();
        throw err;
      }
      sawPrimaryFailure = true;
      lastErrMsg = err.message;
      switchReason ||= step + ' · ' + (modelFailure(err.message) || (isLikelyQuotaError(err.message) ? '通道额度不足' : '通道不可用'));
      if (isLikelyQuotaError(err.message)) sawQuotaFailure = true;
      console.warn(`[Planner:${step}] 调用失败${sawQuotaFailure ? '（疑似额度耗尽）' : ''}，自动切换备用通道:`, err.message);
    }
  }

  // 2. 独立解析主 API 引擎 + 去重后的备用 API 回退链（fallback 模式直接跳过）
  if (backend !== 'fallback') {
    const allDefs = getBackupProviderDefs();
    const fallbackList = getConfiguredBackupProviders().filter((b) => b.configured);
    const orderedApis = [];
    const seenIds = new Set();

    if (['deepseek', 'glm', 'gemini', 'mimo', 'custom'].includes(backend)) {
      const primaryApi = allDefs[backend];
      if (primaryApi?.configured) {
        orderedApis.push(primaryApi);
        seenIds.add(primaryApi.id);
      }
    }
    for (const b of fallbackList) {
      if (seenIds.has(b.id)) continue;
      seenIds.add(b.id);
      orderedApis.push(b);
    }

    for (const b of orderedApis) {
      throwIfStale();
      if (remaining() <= 0) break;
      const curAttempt = attemptIndex;
      attemptIndex += 1;
      try {
        const res =
          b.kind === 'gemini'
            ? await callGeminiRestApi(prompt, {
                apiKey: b.apiKey,
                baseUrl: b.baseUrl,
                model: b.model,
                timeoutMs: Math.max(1, Math.min(timeoutMs, 30000, remaining())),
                signal,
              })
            : b.kind === 'mimo'
              ? await callMiMoPlannerApi(prompt, {
                  model: b.model,
                  apiKey: b.apiKey,
                  baseUrl: b.baseUrl,
                  timeoutMs: Math.max(1, Math.min(timeoutMs, 30000, remaining())),
                  signal,
                })
              : await callOpenAICompatApi(prompt, {
                  apiKey: b.apiKey,
                  baseUrl: b.baseUrl,
                  model: b.model,
                  timeoutMs: Math.max(1, Math.min(timeoutMs, 30000, remaining())),
                  providerId: b.id,
                  signal,
                });
        throwIfStale();
        if (res?.parsed) {
          const isFallbackAttempt = curAttempt > 0 || sawPrimaryFailure;
          if (isFallbackAttempt) plannerTelemetry.fallbackCalls += 1;
          plannerTelemetry.lastBackend = `backup:${b.id}`;
          plannerTelemetry.cachedTokens = res.cachedTokens;
          plannerTelemetry.lastModel = res.model;
          plannerTelemetry.lastLatencyMs = Date.now() - t0;
          plannerTelemetry.lastAt = new Date().toISOString();
          plannerTelemetry.lastError = isFallbackAttempt ? lastErrMsg : null;
          plannerTelemetry.switchReason = switchReason;
          plannerTelemetry.quotaFallbackActive = isFallbackAttempt;
          if (isFallbackAttempt) {
            console.log(`[Planner] 已无缝回退到备用接口 ${b.label} (${res.model})`);
          }
          return {
            ...res.parsed,
            backend: `backup:${b.id}`,
            model: res.model,
            latencyMs: plannerTelemetry.lastLatencyMs,
            requestEpoch,
            requestSeq,
          };
        }
        throw new Error(`Invalid or empty JSON output from ${b.id}`);
      } catch (err) {
        if (isPlannerAbortError(err) || isExternalAbort(signal, requestEpoch, getCurrentEpoch)) {
          throwIfStale();
          throw err;
        }
        sawPrimaryFailure = true;
        lastErrMsg = err.message;
        if (isLikelyQuotaError(err.message)) sawQuotaFailure = true;
        console.warn(`[Planner:backup:${b.id}] 接口失败，尝试下一级:`, err.message);
      }
    }
  }

  throwIfStale();

  // 3. 最终本地规则兜底
  plannerTelemetry.fallbackCalls += 1;
  plannerTelemetry.cachedTokens = null;
  plannerTelemetry.lastBackend = 'fallback';
  plannerTelemetry.lastModel = 'local-rules';
  plannerTelemetry.lastLatencyMs = Date.now() - t0;
  plannerTelemetry.lastAt = new Date().toISOString();
  plannerTelemetry.lastError = lastErrMsg;
  plannerTelemetry.switchReason = switchReason;
  plannerTelemetry.quotaFallbackActive = sawPrimaryFailure;

  return {
    ...buildFallbackDecision(triggerEvent, snapshot),
    backend: 'fallback',
    model: 'local-rules',
    latencyMs: plannerTelemetry.lastLatencyMs,
    requestEpoch,
    requestSeq,
  };
}

export function resolveFreePlayEffortAndModel({
  env = process.env,
  configuredModel = env.PLANNER_MODEL,
  configuredPiModel = env.PI_MODEL,
} = {}) {
  const override = normalizeFreePlayEffort(env.FREE_PLAY_EFFORT);
  const effort = override === 'inherit' ? normalizeModelEffort(env.PLANNER_EFFORT, 'low') : override;
  const base = configuredModel?.trim();
  // inherit 保留主脑显式指定的完整模型 ID，无后缀时沿用主脑强度。
  return {
    effort,
    model: applyModelEffort(base || AGY_DEFAULT, override),
    piModel: applyModelEffort(configuredPiModel?.trim() || base || 'gemini-4-hydrogen-low', override),
  };
}

/**
 * 供自由游玩频道（free_play）单回合调用：复用与主脑一致的主引擎 + 备用 API 回退链与前缀缓存，
 * 但使用调用方提供的自由游玩 JSON 解析器，且不走本地规则假规划（所有通道不可用时干净报错退出）。
 */
export async function requestFreePlayTurn(
  promptOrPayload,
  {
    signal = null,
    requestEpoch = null,
    getCurrentEpoch = null,
    parse,
    timeoutMs: customTimeoutMs = null,
    session = null,
  } = {}
) {
  if (typeof parse !== 'function') {
    throw new Error('requestFreePlayTurn requires a parse function');
  }
  const prompt = plannerPayload(promptOrPayload);
  const throwIfStale = () => {
    if (signal?.aborted) {
      throw createPlannerAbortError('FreePlay request aborted', { stale: false, code: 'PLANNER_ABORTED' });
    }
    if (
      requestEpoch !== null &&
      requestEpoch !== undefined &&
      typeof getCurrentEpoch === 'function' &&
      getCurrentEpoch() !== requestEpoch
    ) {
      throw createPlannerAbortError('FreePlay request superseded by newer epoch', {
        stale: true,
        code: 'PLANNER_STALE',
      });
    }
  };

  throwIfStale();
  const backend = (process.env.PLANNER_BACKEND || 'agy').trim().toLowerCase();
  if (backend === 'fallback') {
    throw new Error('FreePlay disabled when PLANNER_BACKEND=fallback');
  }
  const provider = (process.env.PLANNER_MODEL_PROVIDER || 'antigravity-acp').trim();
  const configuredModel = process.env.PLANNER_MODEL?.trim();
  const { model, piModel, effort } = resolveFreePlayEffortAndModel({ configuredModel });
  const timeoutMs = clampFiniteInt(customTimeoutMs ?? (process.env.PLANNER_TIMEOUT_MS || 60000), 60000, 1, 60000);

  plannerTelemetry.totalCalls += 1;
  const t0 = Date.now();
  const remaining = () => Math.max(0, Math.min(60000, Math.round(1.6 * timeoutMs)) - (Date.now() - t0));

  const primaryChain =
    backend === 'agy'
      ? ['agy']
      : backend === 'pi'
        ? ['pi']
        : ['deepseek', 'glm', 'gemini', 'mimo', 'custom'].includes(backend)
          ? []
          : ['agy', 'pi'];

  let lastErrMsg = null;

  for (const step of primaryChain) {
    throwIfStale();
    if (remaining() <= 0) break;
    try {
      const res =
        step === 'agy'
          ? await runAgy({
              model,
              originalModel: configuredModel || AGY_DEFAULT,
              timeoutMs: Math.min(timeoutMs, remaining()),
              signal,
              check: throwIfStale,
              list: listAgyModels,
              preference: process.env.AGY_FALLBACK_MODELS?.trim() || 'auto',
              invoke: async (id, rem) => {
                const canResume = Boolean(
                  session?.conversationId &&
                  (!session.model || session.model === id) &&
                  typeof promptOrPayload?.deltaPrompt === 'string' &&
                  promptOrPayload.deltaPrompt.trim()
                );
                if (canResume) {
                  const deadline = Date.now() + rem;
                  try {
                    const resumed = await callAgyCli(promptOrPayload.deltaPrompt, {
                      model: id,
                      effort,
                      // Reserve part of this same turn for a fresh conversation.
                      timeoutMs: rem - Math.floor(rem / 4),
                      signal,
                      parse,
                      conversationId: session.conversationId,
                    });
                    if (resumed.parsed) return resumed;
                    throw new Error('Unusable FreePlay conversation response');
                  } catch (resumeErr) {
                    // Even an interrupted CLI may have appended a partial turn.
                    session.conversationId = null;
                    session.model = null;
                    session.sentHistoryLen = 0;
                    throwIfStale();
                    rem = deadline - Date.now();
                    if (rem <= 0 || isPlannerAbortError(resumeErr) || isLikelyQuotaError(resumeErr.message) ||
                        (modelFailure(resumeErr.message) && !/invalid or empty JSON/i.test(resumeErr.message))) {
                      throw resumeErr;
                    }
                  }
                }
                return callAgyCli(prompt.fullPrompt, { model: id, effort, timeoutMs: rem, signal, parse });
              },
            })
          : await callPiCli(prompt.fullPrompt, {
              provider,
              model: piModel,
              effort,
              timeoutMs: Math.min(timeoutMs, remaining()),
              signal,
              parse,
            });
      throwIfStale();
      if (res?.parsed) {
        plannerTelemetry.lastBackend = step;
        plannerTelemetry.cachedTokens = res.cachedTokens ?? null;
        plannerTelemetry.lastModel = res.model;
        plannerTelemetry.lastLatencyMs = Date.now() - t0;
        plannerTelemetry.lastAt = new Date().toISOString();
        return {
          parsed: res.parsed,
          backend: step,
          model: res.model,
          requestedModel: res.requestedModel,
          conversationId: res.conversationId || null,
          cachedTokens: res.cachedTokens ?? null,
          latencyMs: plannerTelemetry.lastLatencyMs,
        };
      }
      throw new Error(`Invalid FreePlay JSON output from ${step}`);
    } catch (err) {
      if (isPlannerAbortError(err) || isExternalAbort(signal, requestEpoch, getCurrentEpoch)) {
        throwIfStale();
        throw err;
      }
      lastErrMsg = err.message;
    }
  }

  const allDefs = getBackupProviderDefs();
  const fallbackList = getConfiguredBackupProviders().filter((b) => b.configured);
  const orderedApis = [];
  const seenIds = new Set();
  if (['deepseek', 'glm', 'gemini', 'mimo', 'custom'].includes(backend)) {
    const primaryApi = allDefs[backend];
    if (primaryApi?.configured) {
      orderedApis.push(primaryApi);
      seenIds.add(primaryApi.id);
    }
  }
  for (const b of fallbackList) {
    if (seenIds.has(b.id)) continue;
    seenIds.add(b.id);
    orderedApis.push(b);
  }

  for (const b of orderedApis) {
    throwIfStale();
    if (remaining() <= 0) break;
    try {
      const apiTimeout = Math.max(1, Math.min(timeoutMs, remaining()));
      const res =
        b.kind === 'gemini'
          ? await callGeminiRestApi(prompt, {
              apiKey: b.apiKey,
              baseUrl: b.baseUrl,
              model: b.model,
              effort,
              maxOutputTokens: 2048,
              timeoutMs: apiTimeout,
              signal,
              parse,
            })
          : b.kind === 'mimo'
            ? await callMiMoPlannerApi(prompt, {
                model: b.model,
                apiKey: b.apiKey,
                baseUrl: b.baseUrl,
                maxTokens: 1400,
                timeoutMs: apiTimeout,
                signal,
                parse,
              })
            : await callOpenAICompatApi(prompt, {
                apiKey: b.apiKey,
                baseUrl: b.baseUrl,
                model: b.model,
                maxTokens: 1400,
                timeoutMs: apiTimeout,
                providerId: b.id,
                signal,
                parse,
              });
      throwIfStale();
      if (res?.parsed) {
        plannerTelemetry.lastBackend = `backup:${b.id}`;
        plannerTelemetry.cachedTokens = res.cachedTokens;
        plannerTelemetry.lastModel = res.model;
        plannerTelemetry.lastLatencyMs = Date.now() - t0;
        plannerTelemetry.lastAt = new Date().toISOString();
        return { parsed: res.parsed, backend: `backup:${b.id}`, model: res.model, cachedTokens: res.cachedTokens, latencyMs: plannerTelemetry.lastLatencyMs };
      }
      throw new Error(`Invalid FreePlay JSON output from ${b.id}`);
    } catch (err) {
      if (isPlannerAbortError(err) || isExternalAbort(signal, requestEpoch, getCurrentEpoch)) {
        throwIfStale();
        throw err;
      }
      lastErrMsg = err.message;
    }
  }

  throwIfStale();
  throw new Error(lastErrMsg || 'No planner backend available for FreePlay');
}
