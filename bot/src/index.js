import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import mineflayer from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import pvpPkg from 'mineflayer-pvp';
import { loader as autoEat } from 'mineflayer-auto-eat';
import { buildWorldSnapshot } from './snapshot.js';
import { SandwichContextManager } from './contextManager.js';
import { BaseStateManager } from './baseState.js';
import { selectRelevant121Suggestions } from './guide121.js';
import { runFishingChore, runFarmingChore, runFlattenChore, extractItemEnchants } from './chores.js';
import {
  mineMacro,
  craftMacro,
  smeltMacro,
  depositMacro,
  withdrawMacro,
  sethomeMacro,
  goHomeMacro,
  goBackMacro,
  placeTorchMacro,
  sleepMacro,
  defendNearbyHostiles,
  equipBestArmor,
  giveMacro,
  gotoMacro,
  followMacro,
  fleeMacro,
} from './macros.js';
import { requestSlowPlan, getPlannerTelemetry, testProviderConnection } from './plannerBridge.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

// 同步输出日志到 data/bot.log 方便排查行为细节
const BOT_LOG_PATH = path.join(PROJECT_ROOT, 'data', 'bot.log');
fs.mkdirSync(path.dirname(BOT_LOG_PATH), { recursive: true });
for (const level of ['log', 'warn', 'error']) {
  const orig = console[level].bind(console);
  console[level] = (...args) => {
    orig(...args);
    try {
      const line = `[${new Date().toISOString()}] [${level.toUpperCase()}] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
      fs.appendFileSync(BOT_LOG_PATH, line, 'utf-8');
    } catch {
      // ignore log file write error
    }
  };
}

const { pathfinder } = pathfinderPkg;
const { plugin: pvp } = pvpPkg;

const GATEKEEPER_URL = `http://${process.env.GATEKEEPER_HOST || '127.0.0.1'}:${process.env.GATEKEEPER_PORT || 8765}`;
const BOT_CONTROL_PORT = Number(process.env.BOT_CONTROL_PORT || 8766);
const OWNER_USERNAME = (process.env.OWNER_USERNAME || '').trim();

// 运行时可由控制面板实时热调整的参数（每次启动默认主动陪伴开启，仅手动点击暂停才暂停）
const runtimeConfig = {
  plannerCooldownMs: Number(process.env.PLANNER_COOLDOWN_MS || 4000),
  proactiveIntervalMs: Number(process.env.PROACTIVE_TASK_INTERVAL_MS || 120000),
  progressCheckinIntervalMs: Number(process.env.PROGRESS_CHECKIN_INTERVAL_MS || 900000),
  offlineChoreMaxMinutes: Number(process.env.OFFLINE_CHORE_MAX_MINUTES ?? 60),
};

// 控制面板可实时查看与调整的功能开关（默认全部开启）
const featureFlags = {
  autoTpOnJoin: true,
  offlineBaseChores: true,
  sharedChestEnabled: true,
  autoSethome: true,
  autoBackOnDayDeath: true,
  guide121Enabled: true,
  advancementCheers: true,
  autoArmorEquip: true,
};

let activeSessionApi = null;

const ctx = new SandwichContextManager(path.join(PROJECT_ROOT, 'data', 'memory.json'));
const baseState = new BaseStateManager(path.join(PROJECT_ROOT, 'data', 'base_state.json'));

// 跨重连保留“本次开服周期玩家是否进过游戏”状态
let hasOwnerJoinedThisSession = false;
let ownerLeftAt = 0;
let offlineCapLogged = false;

// 0ms 本地快捷指令表（无需唤醒任何模型）
const FAST_COMMANDS = {
  follow_player: new Set(['来', 'lai', 'come', '过来', '跟我来', 'follow']),
  stop_action: new Set(['stop', '停', '停下', '别动', '原地待命']),
  tpa_to_player: new Set(['tpwo', 'tp我', '传送我', '拉我', '来我这', 'tpa']),
  pause_proactive: new Set(['安静', 'quiet', '别自己动', '暂停巡检']),
  resume_proactive: new Set(['继续', 'resume', '自由活动', '恢复巡检']),
  start_fishing: new Set(['钓鱼', 'fish']),
  report_status: new Set(['背包', '状态', 'bag', 'status', '包']),
  deposit_chest: new Set(['存箱子', '存东西', '放箱子', 'store']),
  place_torch: new Set(['插火把', '点亮', 'torch']),
  toggle_guard: new Set(['护卫', '保护我', '打怪', 'guard']),
  go_sleep: new Set(['睡觉', 'sleep']),
  set_home: new Set(['设家', '定家', '安家', 'sethome']),
  go_home: new Set(['回家', '回基地', 'home']),
  go_back: new Set(['回去', 'back']),
};

// 玩家关键进度欢呼词（命中时自然庆祝并把里程碑记入长期记忆）
const ADVANCEMENT_CHEERS = [
  { match: /Diamonds!|钻石！/i, say: '哇塞挖到钻石啦！！太欧了喵！回头咱们做附魔台和钻石镐起飞~', memory: '玩家已挖到钻石！' },
  { match: /Acquire Hardware|来硬的/i, say: '出铁锭啦！有铁之后可以做盾牌、铁镐和水桶，生存立刻舒服多咯~', memory: '进入铁器阶段' },
  { match: /Isn't It Iron Pick|这不是铁镐么/i, say: '铁镐到手！现在可以安心下深层矿洞找钻石和试炼密室啦~', memory: null },
  { match: /We Need to Go Deeper|我们需要再深入些/i, say: '哇解锁下界传送门啦！下界记得带金装备防猪灵，还能顺路找新版的干涸恶魂哦~', memory: '已进入下界' },
  { match: /Enchanter|附魔师/i, say: '附魔台建好啦！等我平时多钓点极品附魔书一起砸满配装备喵~', memory: '基地已建好附魔台' },
  { match: /Suit Up|整装上阵/i, say: '穿上铁甲帅气多啦！防御力直接拉满~', memory: null },
  { match: /Sweet Dreams|甜蜜的梦/i, say: '睡了个好觉！已设好重生点，以后夜晚安心多啦~', memory: null },
  { match: /Trial\(s\) Edition|试炼/i, say: '哇发现 1.21 试炼密室啦！小心旋风人和刷怪笼，打完能开宝库抽重锤核心哦！', memory: '发现 1.21 试炼密室' },
];

function matchFastCommand(rawMessage) {
  const cmd = rawMessage.trim().toLowerCase();
  for (const [intent, aliases] of Object.entries(FAST_COMMANDS)) {
    if (aliases.has(cmd)) return intent;
  }
  return null;
}

function isOwner(username) {
  if (!username) return false;
  if (!OWNER_USERNAME || OWNER_USERNAME === 'YourMainMCName') return true;
  return username.toLowerCase() === OWNER_USERNAME.toLowerCase();
}

async function callGatekeeper(endpoint, payload) {
  try {
    const res = await fetch(`${GATEKEEPER_URL}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn(`[Gatekeeper] 调用失败 (${endpoint}):`, err.message);
    return null;
  }
}

let shuttingDown = false;
let currentBot = null;

function startBotSession() {
  let hasSpawned = false;
  let lastPlannerWakeAt = 0;
  let lastPlayerChatAt = 0;
  let lastFleeAt = 0;
  let lastTpAcceptAt = 0;
  let lastProactiveSayAt = 0;
  let lastOwnerDeathTipAt = 0;
  let lastGiftThankAt = 0;
  let lastChestNoticeAt = 0;
  let lastCheerAt = 0;
  let lastDeathCauseWasLava = false;
  let isBusy = false;
  let isPlanning = false;
  let proactiveEnabled = true; // 每次打开默认开启，只有手动暂停才暂停
  let pausedAtHome = false;
  let guardMode = false;
  let guardOwner = OWNER_USERNAME;
  let activeTaskController = null;
  let activePlan = null;
  const intervals = [];
  let proactiveTimerId = null;
  let progressTimerId = null;

  const bot = mineflayer.createBot({
    host: process.env.MC_HOST || '127.0.0.1',
    port: Number(process.env.MC_PORT || 25565),
    username: process.env.MC_USERNAME || 'GeminiCat',
    auth: process.env.MC_AUTH || 'offline',
    version: process.env.MC_VERSION || false,
  });
  currentBot = bot;

  bot.loadPlugin(pathfinder);
  bot.loadPlugin(pvp);
  bot.loadPlugin(autoEat);

  function getOnlineOwnerName() {
    const names = Object.keys(bot.players ?? {}).filter((n) => n !== bot.username);
    if (!names.length) return null;
    if (OWNER_USERNAME && OWNER_USERNAME !== 'YourMainMCName') {
      return names.find((n) => n.toLowerCase() === OWNER_USERNAME.toLowerCase()) || null;
    }
    return names[0];
  }

  function isOwnerOnline() {
    return Boolean(getOnlineOwnerName());
  }

  function cancelActiveTask() {
    if (activeTaskController) {
      activeTaskController.abort();
      activeTaskController = null;
    }
    try {
      bot.pvp?.stop();
    } catch {
      // ignore
    }
    bot.pathfinder?.setGoal(null);
    activePlan = null;
    isBusy = false;
  }

  function safeChat(message) {
    const clean = String(message || '').replace(/[\r\n]+/g, ' ').trim();
    if (!clean) return;
    bot.chat(clean.slice(0, 240));
  }

  function formatStatusReport() {
    const snap = buildWorldSnapshot(bot, {
      includeEnv: false,
      ownerUsername: OWNER_USERNAME,
      baseState,
      ownerOnline: isOwnerOnline(),
    });
    const posStr = snap.pos ? `(${snap.pos.join(',')})` : '(未知)';
    const home = baseState.getHome();
    const homeStr = home ? `家(${home.x},${home.y},${home.z})` : '未设家';
    const planStr = activePlan
      ? `执行中:${activePlan.goal}(${activePlan.currentIndex + 1}/${activePlan.steps.length})`
      : guardMode
        ? '护卫模式'
        : '空闲';
    const topItems = Object.entries(snap.inv)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([k, v]) => `${k}×${v}`)
      .join(', ');
    return `HP ${snap.hp}/20 饱食 ${snap.food}/20 | ${posStr} | ${homeStr} | 共享箱${baseState.getSharedChests().length}个 | ${planStr} | 背包(${36 - snap.freeSlots}/36): ${topItems || '空'}`;
  }

  async function runExclusiveTask(label, fn) {
    cancelActiveTask();
    const controller = new AbortController();
    activeTaskController = controller;
    isBusy = true;
    try {
      return await fn(controller.signal);
    } catch (err) {
      if (err?.name === 'AbortError') {
        console.log(`[Task:${label}] 已中断`);
        return null;
      }
      console.error(`[Task:${label}] 执行异常:`, err.message);
      return null;
    } finally {
      if (activeTaskController === controller) {
        activeTaskController = null;
        isBusy = false;
      }
    }
  }

  async function executeSingleStep(step, defaultSender, triggerEvent, signal) {
    const action = step.action;
    const args = step.args || {};

    switch (action) {
      case 'chat':
      case 'memory':
      case 'idle':
        return { ok: true };

      case 'stop':
        guardMode = false;
        cancelActiveTask();
        return { ok: true };

      case 'follow': {
        const targetUser = args.player || defaultSender;
        if (targetUser && followMacro(bot, targetUser, Number(args.range) || 2)) {
          return { ok: true, keepBusy: true };
        }
        if (triggerEvent?.type === 'chat') {
          safeChat('看不到你在哪儿，发个 tpwo 让我传过去吧~');
        }
        return { ok: false, reason: 'player_not_visible' };
      }

      case 'tpa': {
        const targetUser = args.player || defaultSender;
        if (targetUser) {
          bot.chat(`/tpa ${targetUser}`);
          return { ok: true };
        }
        return { ok: false };
      }

      case 'sethome':
        return await sethomeMacro(bot, { baseState });

      case 'home':
        return await goHomeMacro(bot, { baseState });

      case 'back':
        return await goBackMacro(bot);

      case 'flee':
        fleeMacro(bot, Number(args.distance) || 12);
        return { ok: true };

      case 'goto':
        return await gotoMacro(bot, { ...args, player: args.player || undefined, signal });

      case 'mine': {
        const res = await mineMacro(bot, {
          target: args.target || args.block || 'log',
          count: Number(args.count) || 4,
          maxDistance: Number(args.maxDistance) || 64,
          signal,
        });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          safeChat(`附近 64 格内好像找不到能走过去的 ${res.target} 呀~`);
        }
        return res;
      }

      case 'craft': {
        const res = await craftMacro(bot, {
          item: args.item || args.name,
          count: Number(args.count) || 1,
          baseState,
          signal,
        });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          safeChat(`背包和共享箱子里的材料还差一点，暂时合不成 ${res.item} 呢~`);
        }
        return res;
      }

      case 'smelt': {
        const res = await smeltMacro(bot, {
          item: args.item || args.name,
          count: Number(args.count) || 4,
          signal,
        });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          safeChat('现在缺熔炉、燃料或者可烧的材料呢~');
        }
        return res;
      }

      case 'store': {
        const res = await depositMacro(bot, {
          radius: Number(args.radius) || 24,
          baseState,
          signal,
        });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          safeChat(res.reason === 'no_chest' ? '附近 24 格没找到共享箱子或木桶呀~' : '背包里都是随身工具和食物，没多余东西要存~');
        }
        return res;
      }

      case 'withdraw':
        return await withdrawMacro(bot, {
          item: args.item || args.name,
          count: Number(args.count) || 1,
          radius: Number(args.radius) || 28,
          baseState,
          signal,
        });

      case 'torch': {
        const res = await placeTorchMacro(bot, { signal });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          safeChat('我背包里没有火把，也没有煤和木棍现搓呢~');
        }
        return res;
      }

      case 'sleep': {
        const res = await sleepMacro(bot, { radius: Number(args.radius) || 20, signal });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          safeChat('附近没找到空床，或者现在还不能睡觉呢~');
        }
        return res;
      }

      case 'defend':
        return await defendNearbyHostiles(bot, {
          maxRange: Number(args.maxRange) || 10,
          protectPlayer: args.player || defaultSender,
          signal,
        });

      case 'give':
        return await giveMacro(bot, {
          item: args.item || args.name,
          count: Number(args.count) || 1,
          player: args.player || defaultSender,
          signal,
        });

      case 'fish':
        return await runFishingChore(bot, {
          maxCasts: Number(args.maxCasts) || 5,
          signal,
          onRareLoot: async (loot) => {
            await wakeSlowPlanner({ type: 'rare_fishing_loot', loot });
          },
        });

      case 'farm':
        return await runFarmingChore(bot, {
          radius: Number(args.radius) || 24,
          maxCrops: Number(args.maxCrops) || 16,
          signal,
        });

      case 'flatten':
        return await runFlattenChore(bot, {
          radius: Number(args.radius) || 4,
          maxOps: Number(args.maxOps) || 24,
          signal,
        });

      default:
        console.log(`[Planner] 未识别的动作: ${action}`);
        return { ok: false, reason: 'unknown_action' };
    }
  }

  async function dispatchPlannerDecision(decision, triggerEvent) {
    if (!decision) return;

    if (decision.memory) {
      ctx.addMemory(decision.memory);
      console.log(`[Memory] 已记录: ${decision.memory}`);
    }
    if (decision.tipId) {
      baseState.markTipIntroduced(decision.tipId);
      console.log(`[Guide1.21] 已标记科普: ${decision.tipId}`);
    }

    // 玩家离线时不往空公屏刷话；在线时日常巡检做 4 分钟防刷屏节流
    if (decision.say && isOwnerOnline()) {
      const isIdleTick = triggerEvent?.type === 'proactive_idle_tick';
      const isGiftOrTip = Boolean(decision.tipId) || (decision.steps || []).some((s) => s.action === 'give');
      if (!isIdleTick || isGiftOrTip || Date.now() - lastProactiveSayAt >= 240000) {
        safeChat(decision.say);
        if (isIdleTick) lastProactiveSayAt = Date.now();
      }
    }

    const defaultSender = triggerEvent?.sender || getOnlineOwnerName() || OWNER_USERNAME || '';
    const steps = Array.isArray(decision.steps) && decision.steps.length
      ? decision.steps
      : [{ action: decision.action, args: decision.args || {} }];

    const actionable = steps.filter((s) => !['chat', 'memory', 'idle'].includes(s.action));
    if (!actionable.length) return;

    if (actionable.length === 1 && ['stop', 'follow', 'tpa', 'flee', 'sethome', 'home', 'back'].includes(actionable[0].action)) {
      cancelActiveTask();
      const res = await executeSingleStep(actionable[0], defaultSender, triggerEvent, null);
      if (res?.keepBusy) isBusy = true;
      return;
    }

    const planGoal = decision.goal || actionable.map((s) => s.action).join(' -> ');

    await runExclusiveTask(`plan:${planGoal}`, async (signal) => {
      activePlan = {
        goal: planGoal,
        steps: actionable,
        currentIndex: 0,
        startedAt: Date.now(),
      };
      console.log(`[Plan] 开始执行计划「${planGoal}」共 ${actionable.length} 步: ${JSON.stringify(actionable)}`);

      const stepLogs = [];
      let allOk = true;
      try {
        for (let i = 0; i < actionable.length; i++) {
          if (signal.aborted) {
            allOk = false;
            stepLogs.push('中断');
            break;
          }
          activePlan.currentIndex = i;
          const step = actionable[i];
          console.log(`[Plan] 执行步骤 ${i + 1}/${actionable.length}: ${step.action} ${JSON.stringify(step.args || {})}`);
          const res = await executeSingleStep(step, defaultSender, triggerEvent, signal);
          if (res && res.ok === false) {
            allOk = false;
            stepLogs.push(`${step.action}:失败(${res.reason || 'err'})`);
            console.log(`[Plan] 步骤 ${i + 1} (${step.action}) 未完成 (${res.reason || 'failed'})，结束当前计划`);
            break;
          }
          stepLogs.push(`${step.action}:完成`);
        }
        ctx.pushOutcome(`[${allOk ? '完成' : '未完'}] ${planGoal} (${stepLogs.join(' -> ')})`);
        // 若是玩家离线期间完成的杂活，记入汇报清单等玩家上线时开心汇报！
        if (!isOwnerOnline() && stepLogs.some((s) => s.endsWith(':完成'))) {
          baseState.addOfflineAccomplishment(planGoal);
        }
        console.log(`[Plan] 计划「${planGoal}」执行结束 (${stepLogs.join(' -> ')})`);
      } finally {
        activePlan = null;
      }
    });
  }

  async function wakeSlowPlanner(triggerEvent) {
    const now = Date.now();
    const isUrgent = triggerEvent.type === 'rare_fishing_loot';

    if (isPlanning && !isUrgent) {
      console.log(`[Planner] 上一次规划仍在进行中，跳过 (${triggerEvent.type})`);
      return;
    }
    if (now - lastPlannerWakeAt < runtimeConfig.plannerCooldownMs && !isUrgent) {
      console.log('[Planner] 冷却中，跳过本次唤醒');
      return;
    }

    lastPlannerWakeAt = now;
    isPlanning = true;

    try {
      const snap = buildWorldSnapshot(bot, {
        includeEnv: true,
        ownerUsername: OWNER_USERNAME,
        baseState,
        ownerOnline: isOwnerOnline(),
      });
      if (activePlan) {
        snap.activePlan = {
          goal: activePlan.goal,
          step: `${activePlan.currentIndex + 1}/${activePlan.steps.length}`,
        };
      }
      ctx.updateSnapshot(snap);
      const prompt = ctx.buildPlannerPrompt(triggerEvent);
      console.log(`[Planner] 唤醒慢规划层 (trigger=${triggerEvent.type}, mode=${snap.companionMode})...`);
      const decision = await requestSlowPlan(prompt, triggerEvent, ctx.latestSnapshot);
      console.log(
        `[Planner] 决策完成 (backend=${decision.backend}, ${decision.latencyMs}ms): goal="${decision.goal || ''}" steps=${JSON.stringify(decision.steps)}`
      );
      await dispatchPlannerDecision(decision, triggerEvent);
    } catch (err) {
      console.error('[Planner] 慢规划层异常:', err.message);
    } finally {
      isPlanning = false;
    }
  }

  async function executeLocalIntent(intent, username) {
    const actor = username || getOnlineOwnerName() || OWNER_USERNAME;

    if (intent === 'follow_player') {
      guardMode = false;
      cancelActiveTask();
      if (followMacro(bot, actor, 2)) {
        isBusy = true;
        safeChat('来啦，我跟着你！');
      } else {
        safeChat('你离得有点远我看不到你呀，发个 tpwo 我直接传过去~');
      }
    } else if (intent === 'stop_action') {
      guardMode = false;
      cancelActiveTask();
      safeChat('好哒，先原地停下~');
    } else if (intent === 'tpa_to_player') {
      if (!actor) return;
      cancelActiveTask();
      bot.chat(`/tpa ${actor}`);
      safeChat('嗖的一下传送到你身边啦~');
    } else if (intent === 'set_home') {
      const res = await sethomeMacro(bot, { baseState });
      if (res.ok) {
        ctx.addMemory(`已在 (${res.pos.join(',')}) 设置基地 /sethome`);
        safeChat(`好耶，把 (${res.pos.join(',')}) 设为咱们的家咯！以后你去下矿我就自己 /home 回来干活~`);
      }
    } else if (intent === 'go_home') {
      guardMode = false;
      cancelActiveTask();
      const res = await goHomeMacro(bot, { baseState });
      if (res.ok) {
        safeChat('嗖~回到咱们的小家啦，我先帮着打理基地！');
      } else {
        safeChat('我还没设过家呢，在基地附近发一句「设家」我就记住位置啦~');
      }
    } else if (intent === 'go_back') {
      cancelActiveTask();
      await goBackMacro(bot);
      safeChat('已经 /back 回到上一个位置啦~');
    } else if (intent === 'pause_proactive') {
      proactiveEnabled = false;
      pausedAtHome = true;
      guardMode = false;
      cancelActiveTask();
      if (baseState.getHome()) {
        await goHomeMacro(bot, { baseState });
        safeChat('明白，我先 /home 回基地安静挂机歇会儿，需要我时点恢复或喊「继续」喵~');
      } else {
        safeChat('明白，我先原地安静挂机不乱跑啦，需要时点恢复或喊「继续」~');
      }
    } else if (intent === 'resume_proactive') {
      proactiveEnabled = true;
      pausedAtHome = false;
      safeChat('好耶，恢复自由活动和进度提醒模式！');
    } else if (intent === 'report_status') {
      safeChat(formatStatusReport());
    } else if (intent === 'deposit_chest') {
      const res = await runExclusiveTask('store', (signal) => depositMacro(bot, { radius: 24, baseState, signal }));
      if (res?.ok) {
        safeChat(`已把 ${res.deposited} 件多余物资存进共享箱子啦（工具和食物留着呢）~`);
      } else {
        safeChat(res?.reason === 'no_chest' ? '附近 24 格没找到共享箱子或木桶呀~' : '背包里没有多余东西需要存进箱子~');
      }
    } else if (intent === 'place_torch') {
      const res = await runExclusiveTask('torch', (signal) => placeTorchMacro(bot, { signal }));
      if (res?.ok) {
        safeChat('插好火把啦，亮堂多了~');
      } else {
        safeChat('我身上没火把也没煤和木棍呀~');
      }
    } else if (intent === 'toggle_guard') {
      guardMode = !guardMode;
      guardOwner = actor;
      if (guardMode) {
        cancelActiveTask();
        await equipBestArmor(bot);
        followMacro(bot, guardOwner, 3);
        safeChat('护卫模式已开启！我会跟在你旁边帮打近身小怪（遇到苦力怕还是得一起跑哦）~');
      } else {
        cancelActiveTask();
        safeChat('已关闭护卫模式~');
      }
    } else if (intent === 'go_sleep') {
      const res = await runExclusiveTask('sleep', (signal) => sleepMacro(bot, { radius: 20, signal }));
      if (res?.ok) {
        safeChat('晚安喵~');
      } else {
        safeChat('附近没找到空床，或者现在还不能睡呢（你直接躺床就能跳过夜晚啦）~');
      }
    } else if (intent === 'start_fishing') {
      safeChat('收到，我去水边甩两杆看看手气~');
      const res = await runExclusiveTask('fish', (signal) =>
        runFishingChore(bot, {
          maxCasts: 5,
          signal,
          onRareLoot: async (loot) => {
            await wakeSlowPlanner({ type: 'rare_fishing_loot', loot });
          },
        })
      );
      if (res && !res.ok && res.reason === 'no_fishing_rod') {
        safeChat('我背包里还没有钓竿呢，丢我一根钓竿就能去钓啦~');
      } else if (res && !res.ok && res.reason === 'no_water') {
        safeChat('附近 28 格内好像没看到露天水域呀~');
      }
    } else if (intent === 'flee_danger') {
      if (Date.now() - lastFleeAt < 6000) return;
      lastFleeAt = Date.now();
      cancelActiveTask();
      fleeMacro(bot, 12);
      if (isOwnerOnline()) safeChat('呜哇好危险，先撤一下！');
    }
  }

  /** 轻量巡检周围基地设施：自动发现玩家放置的共享箱子 + 首次建家自动 /sethome */
  async function checkBaseAndSharedChests() {
    if (!bot.entity) return;
    try {
      const reg = bot.registry?.blocksByName;
      if (!reg) return;
      const chestIds = ['chest', 'barrel'].map((n) => reg[n]?.id).filter((id) => id !== undefined);
      const chests = chestIds.length ? bot.findBlocks({ matching: chestIds, maxDistance: 18, count: 6 }) : [];

      let foundBrandNewChest = false;
      for (const cp of chests) {
        if (baseState.upsertSharedChest(cp)) {
          foundBrandNewChest = true;
        }
      }

      if (foundBrandNewChest && isOwnerOnline() && Date.now() - lastChestNoticeAt > 120000) {
        lastChestNoticeAt = Date.now();
        ctx.addMemory(`已发现玩家放置的共享箱子（当前共 ${baseState.getSharedChests().length} 处）`);
        safeChat('看到你放箱子啦！以后咱俩共享用，我采到的物资都会收进去，缺合成材料也自己从里面拿喵~');
      }

      // 如果还没设过家，且周围已经出现了床，或同时出现了箱子 + 工作台/熔炉 -> 自动设家！
      if (!baseState.getHome()) {
        const hasBed = Boolean(bot.findBlock({ matching: (b) => b.name.endsWith('_bed'), maxDistance: 16 }));
        const hasTableOrFurnace = Boolean(
          (reg.crafting_table && bot.findBlock({ matching: reg.crafting_table.id, maxDistance: 16 })) ||
          (reg.furnace && bot.findBlock({ matching: reg.furnace.id, maxDistance: 16 }))
        );

        if (hasBed || (chests.length > 0 && hasTableOrFurnace)) {
          const res = await sethomeMacro(bot, { baseState });
          if (res.ok) {
            ctx.addMemory(`检测到基地成型，自动在 (${res.pos.join(',')}) 设置了 /sethome`);
            if (isOwnerOnline()) {
              safeChat('看你把基地安顿好啦，我也顺手设好 /sethome 当咱们的家咯！以后你下矿时我就能安心在家干杂活~');
            }
          }
        }
      }
    } catch {
      // ignore scan errors
    }
  }

  function rescheduleProactiveTimers() {
    if (proactiveTimerId) clearInterval(proactiveTimerId);
    if (progressTimerId) clearInterval(progressTimerId);

    const taskMs = Math.max(30000, Number(runtimeConfig.proactiveIntervalMs) || 120000);
    const checkinMs = Math.max(60000, Number(runtimeConfig.progressCheckinIntervalMs) || 900000);

    proactiveTimerId = setInterval(async () => {
      if (!proactiveEnabled) return;
      if (!hasOwnerJoinedThisSession) return;

      const ownerNowOnline = isOwnerOnline();
      if (!ownerNowOnline) {
        if (!featureFlags.offlineBaseChores) return;
        if (
          runtimeConfig.offlineChoreMaxMinutes > 0 &&
          ownerLeftAt > 0 &&
          Date.now() - ownerLeftAt > runtimeConfig.offlineChoreMaxMinutes * 60000
        ) {
          if (!offlineCapLogged) {
            offlineCapLogged = true;
            console.log(`[Proactive] 玩家已离线超过 ${runtimeConfig.offlineChoreMaxMinutes} 分钟，自动进入省电休眠待命`);
          }
          return;
        }
      }

      if (guardMode) return;
      if (activePlan || isBusy || isPlanning || bot.pathfinder.isMoving()) {
        if (activePlan) {
          console.log(
            `[Proactive] 当前正在执行计划「${activePlan.goal}」(步骤 ${activePlan.currentIndex + 1}/${activePlan.steps.length})，继续实施，跳过重规划`
          );
        }
        return;
      }
      if (ownerNowOnline && Date.now() - lastPlayerChatAt < 30000) return;

      await wakeSlowPlanner({
        type: 'proactive_idle_tick',
        note: ownerNowOnline
          ? 'Plan 1-4 coherent survival steps (or home-keeping chores if player is away mining, or gift a craftable 1.21 item).'
          : 'Owner logged off temporarily; quietly tend the base (mine wood/farm/fish/smelt/store into shared chests) with say="".',
      });
    }, taskMs);

    progressTimerId = setInterval(async () => {
      if (!proactiveEnabled || !featureFlags.guide121Enabled) return;
      if (!isOwnerOnline()) return;
      if (isPlanning) return;
      await wakeSlowPlanner({
        type: 'progress_checkin_15m',
        note: 'Share 1 fresh 1.21.11 tip from guide121 (set tipId). If canCraftNow=true and player is nearby, offer or craft+give it!',
      });
    }, checkinMs);
  }

  function buildPanelState() {
    const snap = buildWorldSnapshot(bot, {
      includeEnv: false,
      ownerUsername: OWNER_USERNAME,
      baseState,
      ownerOnline: isOwnerOnline(),
    });
    const invItems = (bot.inventory?.items() ?? []).map((it) => ({
      name: it.name,
      displayName: it.displayName || it.name,
      count: it.count,
      slot: it.slot,
      enchants: extractItemEnchants(it),
    }));
    const slotName = (idx) => bot.inventory?.slots?.[idx]?.name || null;
    const chestItems = baseState.getAggregatedChestItems();

    return {
      connected: hasSpawned && Boolean(bot.entity),
      username: bot.username,
      version: bot.version || process.env.MC_VERSION || '1.21.11',
      ownerUsername: OWNER_USERNAME || getOnlineOwnerName() || '',
      ownerOnline: isOwnerOnline(),
      hasOwnerJoinedThisSession,
      companionMode: pausedAtHome
        ? 'paused_at_home'
        : !hasOwnerJoinedThisSession
          ? 'waiting_first_join'
          : snap.companionMode,
      proactiveEnabled,
      pausedAtHome,
      guardMode,
      isBusy,
      isPlanning,
      vitals: {
        hp: snap.hp,
        food: snap.food,
        pos: snap.pos,
        time: snap.time,
        held: snap.held,
        freeSlots: snap.freeSlots,
        ownerDist: snap.ownerDist,
      },
      equipment: {
        head: slotName(5),
        torso: slotName(6),
        legs: slotName(7),
        feet: slotName(8),
        offhand: slotName(45),
        hand: bot.heldItem?.name || null,
      },
      inventory: invItems,
      activePlan: activePlan
        ? {
            goal: activePlan.goal,
            currentIndex: activePlan.currentIndex,
            steps: activePlan.steps,
            startedAt: activePlan.startedAt,
          }
        : null,
      recentOutcomes: ctx.recentOutcomes,
      memories: ctx.memories.slice(-12),
      recentChat: ctx.recentChat,
      base: {
        home: baseState.getHome(),
        sharedChests: baseState.getSharedChests(),
        aggregatedChestItems: chestItems,
        introducedTips: baseState.getIntroducedTips(),
        next121Tips: selectRelevant121Suggestions({
          botInv: snap.inv,
          chestInv: chestItems,
          introducedIds: baseState.getIntroducedTips(),
        }),
      },
      planner: getPlannerTelemetry(),
      runtimeConfig: { ...runtimeConfig },
      featureFlags: { ...featureFlags },
    };
  }

  activeSessionApi = {
    getState: buildPanelState,
    pauseAtHome: async () => {
      await executeLocalIntent('pause_proactive', OWNER_USERNAME);
      return buildPanelState();
    },
    resume: async () => {
      await executeLocalIntent('resume_proactive', OWNER_USERNAME);
      return buildPanelState();
    },
    quickCmd: async (intent) => {
      await executeLocalIntent(intent, OWNER_USERNAME);
      return buildPanelState();
    },
    applySettings: (patch = {}) => {
      let timerChanged = false;
      if (Number.isFinite(Number(patch.proactiveIntervalMs))) {
        runtimeConfig.proactiveIntervalMs = Math.max(30000, Number(patch.proactiveIntervalMs));
        timerChanged = true;
      }
      if (Number.isFinite(Number(patch.progressCheckinIntervalMs))) {
        runtimeConfig.progressCheckinIntervalMs = Math.max(60000, Number(patch.progressCheckinIntervalMs));
        timerChanged = true;
      }
      if (Number.isFinite(Number(patch.offlineChoreMaxMinutes))) {
        runtimeConfig.offlineChoreMaxMinutes = Math.max(0, Number(patch.offlineChoreMaxMinutes));
      }
      if (Number.isFinite(Number(patch.plannerCooldownMs))) {
        runtimeConfig.plannerCooldownMs = Math.max(1000, Number(patch.plannerCooldownMs));
      }
      if (patch.features && typeof patch.features === 'object') {
        for (const [k, v] of Object.entries(patch.features)) {
          if (k in featureFlags) featureFlags[k] = Boolean(v);
        }
      }
      if (patch.envPatch && typeof patch.envPatch === 'object') {
        for (const [k, v] of Object.entries(patch.envPatch)) {
          if (v !== undefined && v !== null) process.env[k] = String(v);
        }
      }
      if (timerChanged && hasSpawned) {
        rescheduleProactiveTimers();
        console.log(
          `[Panel] 已热更新巡检周期：杂活=${runtimeConfig.proactiveIntervalMs / 60000}分钟，进度建议=${runtimeConfig.progressCheckinIntervalMs / 60000}分钟`
        );
      }
      return buildPanelState();
    },
  };

  bot.once('spawn', async () => {
    hasSpawned = true;
    console.log(`[MC] Bot ${bot.username} 已上线（version=${bot.version}, auth=${process.env.MC_AUTH || 'offline'}）！`);
    try {
      bot.autoEat.setOpts({
        priority: 'foodPoints',
        minHunger: 16,
        minHealth: 15,
      });
      bot.autoEat.enableAuto();
    } catch (err) {
      console.warn('[AutoEat] 初始化提示:', err.message);
    }

    if (featureFlags.autoArmorEquip) await equipBestArmor(bot);

    if (isOwnerOnline()) {
      hasOwnerJoinedThisSession = true;
      ownerLeftAt = 0;
    }

    // 1) 每 2 秒覆写环境快照 + 智能威胁响应
    intervals.push(setInterval(async () => {
      if (!bot.entity) return;
      const snap = buildWorldSnapshot(bot, {
        includeEnv: false,
        ownerUsername: OWNER_USERNAME,
        baseState,
        ownerOnline: isOwnerOnline(),
      });
      ctx.updateSnapshot(snap);

      if (guardMode && !isBusy) {
        const guardRes = await runExclusiveTask('guard', (signal) =>
          defendNearbyHostiles(bot, { maxRange: 9, protectPlayer: guardOwner, signal })
        );
        if (!guardRes?.ok && guardOwner && !bot.pathfinder.isMoving()) {
          followMacro(bot, guardOwner, 3);
        }
        return;
      }

      const threat = await callGatekeeper('/score_threat', { snapshot: snap });
      if (threat && threat.score >= 4.0) {
        const hasCloseCreeper = (snap.nearby || []).some((e) => e.type === 'creeper' && e.dist <= 6.5);
        const hasWeapon = Object.keys(snap.inv).some((k) => k.endsWith('_sword') || k.endsWith('_axe'));

        if (!hasCloseCreeper && snap.hp >= 11 && hasWeapon && !isBusy) {
          console.log(`[Threat] 威胁评分 ${threat.score.toFixed(2)}，血量健康且有武器，触发自卫反击`);
          await runExclusiveTask('self_defense', (signal) =>
            defendNearbyHostiles(bot, { maxRange: 6, signal })
          );
        } else {
          console.log(`[Threat] 高危评分 ${threat.score.toFixed(2)}，触发本地保命撤离`);
          await executeLocalIntent('flee_danger', '');
        }
      }
    }, 2000));

    // 2) 每 15 秒轻量检测玩家新放的共享箱子与基地自动 /sethome
    intervals.push(setInterval(async () => {
      if (!hasOwnerJoinedThisSession) return;
      if (featureFlags.sharedChestEnabled || featureFlags.autoSethome) {
        await checkBaseAndSharedChests();
      }
    }, 15000));

    // 3 & 4) 启动可热重置的 2 分钟自主多步规划 + 15 分钟新版本小向导
    rescheduleProactiveTimers();
  });

  // 玩家上线自动 TP 到玩家身边 + 汇报离线期间干的杂活！
  bot.on('playerJoined', (player) => {
    if (!hasSpawned) return;
    if (!player?.username || player.username === bot.username) return;
    if (!isOwner(player.username)) return;

    const wasReturning = hasOwnerJoinedThisSession;
    hasOwnerJoinedThisSession = true;
    ownerLeftAt = 0;
    offlineCapLogged = false;
    const ownerName = player.username;

    console.log(`[Presence] 检测到主人 ${ownerName} 上线，2.5 秒后自动传送汇合...`);
    setTimeout(async () => {
      if (!isOwnerOnline()) return;
      cancelActiveTask();

      const ownerEnt = bot.players[ownerName]?.entity;
      const dist = ownerEnt && bot.entity?.position
        ? ownerEnt.position.distanceTo(bot.entity.position)
        : 999;

      if (dist > 18 && featureFlags.autoTpOnJoin && !pausedAtHome) {
        bot.chat(`/tpa ${ownerName}`);
      }

      const doneList = baseState.consumeOfflineAccomplishments();
      if (wasReturning && doneList.length > 0) {
        const summary = [...new Set(doneList)].slice(0, 3).join('、');
        safeChat(`欢迎回来喵！你刚不在的时候我在家帮忙做了：${summary}，物资都尽量帮你收好啦，我传到你身边咯~`);
      } else if (wasReturning) {
        safeChat('欢迎回来喵！我这就传到你身边继续一起冒险~');
      } else {
        safeChat('喵呜~ 欢迎上线！我这就嗖的一下传到你身边陪你玩啦！');
      }
    }, 2500);
  });

  // 玩家离开游戏后（曾进入过）自动回基地继续干杂活！
  bot.on('playerLeft', (player) => {
    if (!hasSpawned) return;
    if (!player?.username || player.username === bot.username) return;
    if (!isOwner(player.username)) return;
    if (!hasOwnerJoinedThisSession) return;

    ownerLeftAt = Date.now();
    offlineCapLogged = false;
    guardMode = false;
    console.log(`[Presence] 主人 ${player.username} 暂时下线，猫猫切换为看家留守杂活模式（上限 ${runtimeConfig.offlineChoreMaxMinutes} 分钟）`);

    if (!activePlan && baseState.getHome()) {
      setTimeout(() => {
        if (!isOwnerOnline() && !activePlan) {
          goHomeMacro(bot, { baseState }).catch(() => {});
        }
      }, 2000);
    }
  });

  // 拾取玩家丢来的装备/工具时自动穿戴护甲与盾牌
  bot.on('playerCollect', async (collector) => {
    if (collector !== bot.entity) return;
    setTimeout(async () => {
      try {
        const equipped = await equipBestArmor(bot);
        if (equipped && Date.now() - lastGiftThankAt > 15000 && isOwnerOnline()) {
          lastGiftThankAt = Date.now();
          safeChat('收到新装备啦，已经穿上咯喵~');
        }
      } catch {
        // ignore
      }
    }, 300);
  });

  // 死亡智能恢复：白天且非岩浆死亡时自动 /back 回去捡装备；夜晚则安全回基地/等待 tpwo
  bot.on('death', () => {
    const pos = bot.entity?.position;
    const posText = pos ? `(${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)})` : '';
    const isDay = Boolean(bot.time?.isDay);
    console.log(`[MC] Bot 死亡于 ${posText} (isDay=${isDay}, lava=${lastDeathCauseWasLava})`);
    guardMode = false;
    cancelActiveTask();
    ctx.pushOutcome(`[死亡] 在 ${posText} 阵亡`);

    setTimeout(async () => {
      if (isDay && !lastDeathCauseWasLava && featureFlags.autoBackOnDayDeath) {
        if (isOwnerOnline()) {
          safeChat(`呜呜刚才在 ${posText} 大意倒下了，趁白天我先自己 /back 回去捡装备喵~`);
        }
        await goBackMacro(bot);
      } else {
        if (baseState.getHome()) {
          await goHomeMacro(bot, { baseState });
        }
        if (isOwnerOnline()) {
          safeChat(`呜呜在 ${posText} 阵亡了，那边现在太危险我先避一避，你随时发 tpwo 拉我呀~`);
        }
      }
      lastDeathCauseWasLava = false;
    }, 3500);
  });

  // 监听系统消息：自动 /tpaccept（3s 去抖）+ 玩家进度欢呼 + 玩家阵亡 /back 提醒 + 识别自身岩浆死因
  bot.on('messagestr', (message) => {
    const text = message.trim();
    if (!text) return;

    if (text.startsWith(bot.username) && /(lava|burned|flames)/i.test(text)) {
      lastDeathCauseWasLava = true;
    }

    // 玩家进度欢呼 & 里程碑记录
    const ownerName = getOnlineOwnerName() || OWNER_USERNAME;
    if (
      ownerName &&
      text.startsWith(ownerName) &&
      /(has made the advancement|取得了进度|完成了挑战)/i.test(text)
    ) {
      for (const item of ADVANCEMENT_CHEERS) {
        if (item.match.test(text)) {
          if (item.memory) ctx.addMemory(item.memory);
          if (Date.now() - lastCheerAt > 45000) {
            lastCheerAt = Date.now();
            safeChat(item.say);
          }
          break;
        }
      }
      return;
    }

    // 玩家阵亡温馨提醒 /back（3 分钟冷却）
    if (
      ownerName &&
      text.startsWith(ownerName) &&
      /(was slain|was shot|fell from|drowned|burned|blew up|hit the ground|tried to swim in lava|died)/i.test(text)
    ) {
      if (Date.now() - lastOwnerDeathTipAt > 180000) {
        lastOwnerDeathTipAt = Date.now();
        safeChat('摸摸头！输入 /back 可以直接传回刚才阵亡的地方捡装备哦~');
      }
      return;
    }

    const isTpaPrompt =
      /has requested (to teleport to you|that you teleport to them)/i.test(text) ||
      /请求传送到你|请求你传送到|\/tpaccept/i.test(text);

    if (!isTpaPrompt) return;
    if (Date.now() - lastTpAcceptAt < 3000) return;

    if (OWNER_USERNAME && OWNER_USERNAME !== 'YourMainMCName') {
      if (!/\/tpaccept/i.test(text) && !text.toLowerCase().includes(OWNER_USERNAME.toLowerCase())) {
        console.log(`[TPA] 忽略非主人的传送请求: ${text}`);
        return;
      }
    }

    lastTpAcceptAt = Date.now();
    console.log(`[TPA] 检测到玩家传送请求，自动执行 /tpaccept: ${text}`);
    cancelActiveTask();
    bot.chat('/tpaccept');
  });

  bot.on('chat', async (username, message) => {
    if (username === bot.username) return;
    if (isOwner(username)) {
      hasOwnerJoinedThisSession = true;
      ownerLeftAt = 0;
    }
    lastPlayerChatAt = Date.now();
    ctx.pushChat(username, message);

    // 0. 0ms 快捷指令直通
    const fastIntent = matchFastCommand(message);
    if (fastIntent) {
      if (!isOwner(username)) return;
      console.log(`[FastCmd] 0ms 命中快捷指令: ${message} -> ${fastIntent}`);
      await executeLocalIntent(fastIntent, username);
      return;
    }

    // 1. 毫秒级唤醒门控（Boolean）
    const gate = await callGatekeeper('/should_wake', {
      sender: username,
      message,
      snapshot: ctx.latestSnapshot,
    });

    if (gate && !gate.wake) {
      console.log(`[Gatekeeper] 忽略闲聊/低优先级消息 (p=${gate.probability?.toFixed(2)}, ${gate.latency_ms}ms): ${message}`);
      return;
    }

    // 2. 毫秒级意图直通（Choice）
    const route = await callGatekeeper('/route_intent', {
      sender: username,
      message,
    });

    if (route && route.intent && route.intent !== 'escalate_to_planner' && route.confidence >= 0.65) {
      console.log(`[Gatekeeper] 本地直通意图: ${route.intent} (${(route.confidence * 100).toFixed(1)}%, ${route.latency_ms}ms)`);
      await executeLocalIntent(route.intent, username);
      return;
    }

    // 3. 复杂规划/多步合成/1.21科普与送道具/深度聊天 -> 唤醒 Hydrogen low thinking
    await wakeSlowPlanner({ type: 'chat', sender: username, message });
  });

  bot.on('kicked', (reason) => console.log('[MC] 被踢出:', reason));
  bot.on('error', (err) => console.error('[MC] 错误:', err.message || err));
  bot.on('end', (reason) => {
    for (const id of intervals) clearInterval(id);
    if (proactiveTimerId) clearInterval(proactiveTimerId);
    if (progressTimerId) clearInterval(progressTimerId);
    cancelActiveTask();
    console.log('[MC] 连接断开:', reason);
    if (!shuttingDown) {
      console.log('[MC] 5 秒后尝试自动重连...');
      setTimeout(() => {
        if (!shuttingDown) startBotSession();
      }, 5000);
    }
  });
}

// 启动本地控制面板通信桥（仅监听 127.0.0.1:8766）
function startBotControlServer() {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1:' + (process.env.PANEL_PORT || 8780));
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && req.url === '/state') {
      const data = activeSessionApi ? activeSessionApi.getState() : { connected: false };
      res.writeHead(200);
      res.end(JSON.stringify(data));
      return;
    }

    if (req.method === 'POST' && req.url === '/control') {
      let body = '';
      req.on('data', (chunk) => { body += chunk.toString('utf-8'); });
      req.on('end', async () => {
        try {
          const payload = JSON.parse(body || '{}');
          if (!activeSessionApi) {
            res.writeHead(503);
            res.end(JSON.stringify({ ok: false, error: 'Bot session not ready' }));
            return;
          }
          if (payload.action === 'pause_at_home') {
            const state = await activeSessionApi.pauseAtHome();
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, state }));
          } else if (payload.action === 'resume') {
            const state = await activeSessionApi.resume();
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, state }));
          } else if (payload.action === 'quick_cmd' && payload.command) {
            const state = await activeSessionApi.quickCmd(payload.command);
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, state }));
          } else if (payload.action === 'update_settings') {
            const state = activeSessionApi.applySettings(payload.settings || {});
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, state }));
          } else if (payload.action === 'test_provider' && payload.provider) {
            const result = await testProviderConnection(payload.provider);
            res.writeHead(200);
            res.end(JSON.stringify(result));
          } else {
            res.writeHead(400);
            res.end(JSON.stringify({ ok: false, error: 'Unknown control action' }));
          }
        } catch (err) {
          res.writeHead(500);
          res.end(JSON.stringify({ ok: false, error: err.message }));
        }
      });
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  server.on('error', (err) => {
    console.warn(`[BotControl] 端口 ${BOT_CONTROL_PORT} 监听提示:`, err.message);
  });
  server.listen(BOT_CONTROL_PORT, '127.0.0.1', () => {
    console.log(`[BotControl] 本地控制桥已就绪: http://127.0.0.1:${BOT_CONTROL_PORT}`);
  });
  return server;
}

const controlServer = startBotControlServer();

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    shuttingDown = true;
    try {
      controlServer?.close();
      currentBot?.quit();
    } catch {
      // ignore
    }
    process.exit(0);
  });
}

startBotSession();
