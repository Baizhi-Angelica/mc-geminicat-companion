import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import mineflayer from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import pvpPkg from 'mineflayer-pvp';
import { loader as autoEat } from 'mineflayer-auto-eat';
import { buildWorldSnapshot } from './snapshot.js';
import { SandwichContextManager } from './contextManager.js';
import { BaseStateManager, CHEST_CATEGORIES, normalizeChestCategory } from './baseState.js';
import { selectRelevant121Suggestions } from './guide121.js';
import { runFishingChore, runFarmingChore, runFlattenChore, breedAnimalsMacro, extractItemEnchants } from './chores.js';
import { attachBodyLanguage } from './bodyLanguage.js';
import { attachEventChatter } from './eventChatter.js';
import { createMillenaireBuilder, computeGroundYOffset } from './millenaireBuilder.js';
import { attachFoodGifter, giftMillenaireFood, matchFoodByQuery, claimActiveFoodOffer } from './millenaireFoods.js';
import { giftMillenaireGear, matchGearByQuery } from './millenaireGear.js';
import {
  syncPersonalKit,
  refreshOneNearbyStaleChest,
  isProtectedPersonalGear,
  isOpSelfKitEnabled,
  computeWarehouseIronCount,
  getIronUpgradeThreshold,
  ensureCommandFeedbackDisabled,
} from './opKitManager.js';
import { attachMiningPartner } from './miningPartner.js';
import { attachNetherSurvival, isNonOverworldDimension } from './netherSurvival.js';
import { createElytraFlightController } from './elytraFlight.js';
import {
  createRestCycleManager,
  DEFAULT_REST_REMINDER_MESSAGE,
} from './restScheduler.js';
import { attachVoiceChatClient, normalizeEchoText } from './voiceChatClient.js';
import { getTtsConfig, getPublicTtsStatus, isTtsEnabled, synthesizeTtsPcm48k } from './ttsProvider.js';
import { StructuredMemoryManager } from './structuredMemory.js';
import { describeSceneWithVlm, renderFirstPersonPng } from './visionVlm.js';
import {
  buildSafeMovements,
  isEntityReachableForCombat,
  isHostileThreatEntity,
  isEngageableHostile,
  isUndeadBurningInDaylight,
  detectImmediateHazard,
  isTreeMineTarget,
  patchBotDigTimeFor121,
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
  stopFollowMacro,
  isFollowActive,
  fleeMacro,
} from './macros.js';
import { requestSlowPlan, getPlannerTelemetry, testProviderConnection, isPlannerAbortError } from './plannerBridge.js';

const require = createRequire(import.meta.url);
let movementPlugin = null;
try {
  const movementPkg = require('mineflayer-movement');
  movementPlugin = movementPkg?.plugin || movementPkg?.default?.plugin || null;
} catch {
  movementPlugin = null;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
dotenv.config({ path: path.resolve(PROJECT_ROOT, process.env.COMPANION_ENV_FILE || '.env') });
const DATA_DIR = path.resolve(PROJECT_ROOT, process.env.DATA_DIR || 'data');
const buildingsPath = path.join(DATA_DIR, 'village_buildings.json');

// 同步输出日志到 data/bot.log 方便排查行为细节
const BOT_LOG_PATH = path.join(DATA_DIR, 'bot.log');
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
if (!Number.isInteger(BOT_CONTROL_PORT) || BOT_CONTROL_PORT < 1 || BOT_CONTROL_PORT > 65535) {
  throw new Error('Invalid BOT_CONTROL_PORT');
}
const OWNER_USERNAME = (process.env.OWNER_USERNAME || '').trim();

function isEnvFlagEnabled(name, defaultEnabled = true) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return defaultEnabled;
  return !['0', 'false', 'no', 'off'].includes(String(raw).trim().toLowerCase());
}

function getWoodSearchRadius() {
  return Math.max(24, Math.min(256, Number(process.env.WOOD_SEARCH_RADIUS || 128) || 128));
}

function isOverworld(targetBot) {
  const dim = String(targetBot?.game?.dimension || '').toLowerCase();
  return dim === 'overworld' || dim === 'minecraft:overworld';
}

function clampIntArg(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function clampCoordArg(value, min = -30000000, max = 30000000) {
  const n = Number(value);
  if (!Number.isFinite(n)) return NaN;
  return Math.max(min, Math.min(max, n));
}

function isSleepableNight(bot) {
  const thunderstorm = Boolean(bot.isRaining && (bot.thunderState ?? 0) > 0);
  if (thunderstorm) return true;
  const tod = bot.time?.timeOfDay;
  if (typeof tod !== 'number' || !Number.isFinite(tod)) return false;
  return tod >= 12542 && tod <= 23459;
}

function getNightCycleKey(bot) {
  const day = Number.isFinite(bot.time?.day) ? bot.time.day : 0;
  const thunderstorm = Boolean(bot.isRaining && (bot.thunderState ?? 0) > 0);
  const tod = Number.isFinite(bot.time?.timeOfDay) ? bot.time.timeOfDay : 0;
  if (thunderstorm && !(tod >= 12542 && tod <= 23459)) {
    return `storm:${day}:${Math.floor(tod / 6000)}`;
  }
  return `night:${day}`;
}

// 运行时可由控制面板实时热调整的参数（每次启动默认主动陪伴开启，仅手动点击暂停才暂停）
const initialTtsConfig = getTtsConfig();
const runtimeConfig = {
  plannerCooldownMs: Number(process.env.PLANNER_COOLDOWN_MS || 4000),
  proactiveIntervalMs: Number(process.env.PROACTIVE_IDLE_INTERVAL_MS || process.env.PROACTIVE_TASK_INTERVAL_MS || 360000),
  progressCheckinIntervalMs: Number(process.env.PROGRESS_CHECKIN_INTERVAL_MS || 900000),
  offlineChoreMaxMinutes: Number(process.env.OFFLINE_CHORE_MAX_MINUTES ?? 60),
  voiceHearDistance: Number(process.env.VOICE_HEAR_MAX_DISTANCE || 20),
  buildStepDelayMs: Number(process.env.BUILD_STEP_DELAY_MS || 140),
  tts: {
    provider: initialTtsConfig.provider,
    baseUrl: initialTtsConfig.baseUrl,
    apiKey: initialTtsConfig.apiKey,
    model: initialTtsConfig.model,
    voice: initialTtsConfig.voice,
    format: initialTtsConfig.format,
    sampleRate: initialTtsConfig.sampleRate,
    timeoutMs: initialTtsConfig.timeoutMs,
    extraHeadersJson: initialTtsConfig.extraHeadersJson,
  },
};

// 控制面板可实时查看与调整的功能开关（TTS 输出默认关闭，其余陪伴功能默认开启）
const featureFlags = {
  autoTpOnJoin: true,
  offlineBaseChores: true,
  sharedChestEnabled: isEnvFlagEnabled('SHARED_CHESTS_ENABLED', true),
  autoSethome: true,
  autoBackOnDayDeath: true,
  guide121Enabled: true,
  advancementCheers: true,
  autoArmorEquip: true,
  autoNightHome: isEnvFlagEnabled('AUTO_NIGHT_HOME', true),
  bodyLanguage: isEnvFlagEnabled('BODY_LANGUAGE', true),
  eventChatter: isEnvFlagEnabled('EVENT_CHATTER', true),
  smoothFollow: isEnvFlagEnabled('SMOOTH_FOLLOW', true),
  voiceChat: isEnvFlagEnabled('VOICE_ENABLED', true),
  ttsOutput: isEnvFlagEnabled('TTS_ENABLED', false),
  opSelfKit: isEnvFlagEnabled('OP_SELF_KIT', true),
  miningPartner: isEnvFlagEnabled('MINING_PARTNER', true),
  millenaireFoodGift: isEnvFlagEnabled('MILLENAIRE_FOOD_GIFT', true),
  netherSurvival: isEnvFlagEnabled('NETHER_SURVIVAL', true),
  elytraFlight: isEnvFlagEnabled('ELYTRA_FLIGHT', true),
  autoRestBreak: isEnvFlagEnabled('AUTO_REST_BREAK', true),
};

function getLiveTtsConfig() {
  return {
    ...runtimeConfig.tts,
    enabled: featureFlags.ttsOutput,
  };
}

let activeSessionApi = null;
let lastVisionAt = null;
let lastVisionDesc = null;

const structuredMemory = new StructuredMemoryManager(
  path.join(DATA_DIR, 'structured_memory.json'),
  path.join(DATA_DIR, 'memory.json')
);
const ctx = new SandwichContextManager(path.join(DATA_DIR, 'memory.json'), {
  structuredMemory,
});
const baseState = new BaseStateManager(path.join(DATA_DIR, 'base_state.json'));

function isSharedChestsEnabled() {
  if (!featureFlags.sharedChestEnabled) return false;
  if (!isEnvFlagEnabled('SHARED_CHESTS_ENABLED', true)) return false;
  if (typeof baseState.isSharedChestsEnabled === 'function' && baseState.isSharedChestsEnabled() === false) {
    return false;
  }
  return true;
}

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
  toggle_guard: new Set(['护卫', '保护我', '打怪', 'guard', 'fight']),
  go_sleep: new Set(['睡觉', 'sleep']),
  set_home: new Set(['设家', '定家', '安家', 'sethome']),
  go_home: new Set(['回家', '回基地', 'home']),
  go_back: new Set(['回去', 'back']),
  mine_wood: new Set(['砍树', '砍点树', '砍木头', 'kanshu', 'chop', 'wood', 'tree']),
  mine_ore: new Set(['挖矿', '去挖矿', '采矿', 'wakuang', 'mine']),
  give_wand: new Set(['权杖', '给权杖', '营造权杖', '村杖', 'wand']),
  upgrade_building: new Set(['升级建筑', '升级房子', 'upgrade']),
  pause_build: new Set(['暂停建造', '暂停施工']),
  resume_build: new Set(['继续建造', '继续施工']),
  cancel_build: new Set(['取消建造', '停止建造']),
  gift_food: new Set(['送吃的', '给牛肚', '给炖肉', '做好吃的', '投喂']),
  look_scene: new Set(['看看', '看看这个', '好看吗', '风景怎么样', '看看我盖的']),
  emote_beg: new Set(['卖萌', '撒娇', '卖个萌', '贴贴']),
  emote_shy: new Set(['害羞', '脸红', '好可爱', '真可爱']),
  emote_starry: new Set(['星星眼', '哇塞', '厉害']),
  emote_sing: new Set(['哼歌', '唱歌', '开心']),
  emote_question: new Set(['歪头', '问号', '？']),
  emote_cry: new Set(['委屈', '哭哭']),
  emote_angry: new Set(['生气', '气鼓鼓']),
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
  const trimmed = String(rawMessage || '').trim();
  const cmd = trimmed.toLowerCase();
  for (const [intent, aliases] of Object.entries(FAST_COMMANDS)) {
    if (aliases.has(cmd)) return { intent, meta: {} };
  }
  const lmMatch = trimmed.match(/^(?:记住这里叫|记地标)\s*(.+)$/);
  if (lmMatch && lmMatch[1].trim()) {
    return { intent: 'mark_landmark', meta: { name: lmMatch[1].trim().slice(0, 60) } };
  }
  const chestTagMatch = trimmed.match(
    /^(?:把?(?:面前|最近|这个)?箱子)?(?:标记为?|设为|分类为?)\s*(矿石|矿物|金属|木头|木材|原木|农作物|作物|食物|美食|附魔书|附魔|装备|武器|工具|石材|石头|建材|建筑|杂项|通用|默认|自动|清除)箱?$/
  );
  if (chestTagMatch && chestTagMatch[1]) {
    return { intent: 'tag_chest', meta: { category: chestTagMatch[1] } };
  }
  const botGearMatch = trimmed.match(/^(?:给猫猫|帮猫猫|猫猫)(?:穿|换上?|发|来)(?:一套|一件|一把)?\s*(.+)$/);
  if (botGearMatch && botGearMatch[1] && matchGearByQuery(botGearMatch[1].trim())) {
    return { intent: 'gift_gear', meta: { query: botGearMatch[1].trim(), forBot: true } };
  }
  const ownerGearMatch = trimmed.match(/^(?:给我|来一套|来一件|来一把|发一套|发一件|发一把|换一套|送我)\s*(.+)$/);
  if (ownerGearMatch && ownerGearMatch[1] && matchGearByQuery(ownerGearMatch[1].trim())) {
    return { intent: 'gift_gear', meta: { query: ownerGearMatch[1].trim(), forBot: false } };
  }
  return null;
}

const PREEMPTING_INTENTS = new Set([
  'follow_player',
  'stop_action',
  'tpa_to_player',
  'go_home',
  'go_back',
  'pause_proactive',
  'toggle_guard',
  'deposit_chest',
  'place_torch',
  'go_sleep',
  'start_fishing',
  'mine_wood',
  'mine_ore',
  'pause_build',
  'resume_build',
  'cancel_build',
  'gift_food',
  'flee_danger',
]);

const SUPPORTED_QUICK_INTENTS = new Set([
  ...PREEMPTING_INTENTS,
  'set_home',
  'resume_proactive',
  'report_status',
  'give_wand',
  'upgrade_building',
  'look_scene',
  'mark_landmark',
  'tag_chest',
  'gift_gear',
  'emote_beg',
  'emote_shy',
  'emote_starry',
  'emote_sing',
  'emote_question',
  'emote_cry',
  'emote_angry',
]);

function normalizeCommandFingerprint({ intent = '', message = '', actor = '' } = {}) {
  const cleanActor = String(actor || '').trim().toLowerCase() || 'owner';
  const cleanIntent = String(intent || '').trim().toLowerCase();
  if (cleanIntent) {
    return `intent:${cleanIntent}:${cleanActor}`;
  }
  const normMsg = normalizeEchoText(message);
  if (!normMsg) return '';
  return `msg:${normMsg}:${cleanActor}`;
}

function getRestBlockMessage(reason) {
  if (reason === 'rest_transitioning') return '猫猫正在准备回家下线休息中，暂时不接收新指令喵~';
  if (reason === 'resting') return '猫猫正在离线休息中，休息结束后会自动上线喵~';
  if (reason === 'reconnecting') return '猫猫休息结束正在重新上线中，请稍等几秒喵~';
  return 'Bot 当前离线或尚未进入世界';
}

function isOwner(username) {
  if (!username) return false;
  if (!OWNER_USERNAME || OWNER_USERNAME === 'YourMainMCName') return true;
  return username.toLowerCase() === OWNER_USERNAME.toLowerCase();
}

async function callGatekeeper(endpoint, payload, { timeoutMs = 5000 } = {}) {
  const controller = new AbortController();
  const ms = Math.max(500, Math.min(30000, Number(timeoutMs) || 5000));
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(`${GATEKEEPER_URL}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn(`[Gatekeeper] 调用失败 (${endpoint}):`, err?.name === 'AbortError' ? `timeout(${ms}ms)` : err.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

let shuttingDown = false;
let currentBot = null;
let reconnectTimerId = null;
let reconnectScheduledAt = 0;
let reconnectScheduledReason = null;
let reconnectInFlight = false;
let consecutiveReconnectFailures = 0;

const restCycle = createRestCycleManager({
  isEnabled: () => featureFlags.autoRestBreak,
});

function getNextReconnectBackoffMs() {
  const step = Math.min(consecutiveReconnectFailures, 4);
  return Math.min(60000, 5000 * (2 ** step));
}

function scheduleReconnect(delayMs, reason = 'reconnect') {
  if (shuttingDown) return false;
  if (reconnectInFlight) {
    console.log(`[Reconnect] 已有重连流程正在执行，忽略重复调度 (${reason})`);
    return false;
  }

  let effectiveReason = reason;
  let effectiveDelay = Math.max(1000, Number(delayMs) || 5000);
  if (restCycle.isResting() && effectiveReason !== 'rest_break_complete') {
    effectiveReason = 'rest_break_complete';
    effectiveDelay = Math.max(1000, restCycle.getRemainingRestMs() + 500);
  }

  const targetAt = Date.now() + effectiveDelay;
  if (
    reconnectTimerId &&
    reconnectScheduledReason === effectiveReason &&
    Math.abs(reconnectScheduledAt - targetAt) <= 1500
  ) {
    return false;
  }

  if (reconnectTimerId) {
    clearTimeout(reconnectTimerId);
    reconnectTimerId = null;
  }
  reconnectScheduledAt = targetAt;
  reconnectScheduledReason = effectiveReason;

  reconnectTimerId = setTimeout(() => {
    reconnectTimerId = null;
    reconnectScheduledAt = 0;
    reconnectScheduledReason = null;
    if (shuttingDown || currentBot || reconnectInFlight) return;
    if (restCycle.isResting()) {
      scheduleReconnect(restCycle.getRemainingRestMs() + 500, 'rest_break_complete');
      return;
    }
    if (effectiveReason === 'rest_break_complete' || restCycle.isRestingOffline()) {
      const recon = restCycle.beginReconnect();
      if (!recon.ok) {
        if (recon.reason === 'rest_not_elapsed') {
          scheduleReconnect((recon.remainingMs || 1000) + 500, 'rest_break_complete');
        }
        return;
      }
      consecutiveReconnectFailures = 0;
      console.log('[RestCycle] 10 分钟休息结束，猫猫伸个懒腰重新上线继续工作啦喵~');
    }
    reconnectInFlight = true;
    try {
      if (!currentBot) {
        startBotSession();
      }
    } finally {
      reconnectInFlight = false;
    }
  }, effectiveDelay);
  return true;
}

function startBotSession() {
  if (shuttingDown) return;
  if (restCycle.isResting()) {
    const remMs = restCycle.getRemainingRestMs();
    console.log(`[RestCycle] 当前仍在离线休息中（剩余 ${Math.ceil(remMs / 1000)} 秒），暂不重连`);
    scheduleReconnect(remMs + 500, 'rest_break_complete');
    return;
  }
  if (currentBot) {
    console.warn('[MC] 检测到已有活跃会话，跳过重复 startBotSession');
    return;
  }
  let hasSpawned = false;
  let lastAutonomousPlannerWakeAt = 0;
  let lastPlayerPlannerWakeAt = 0;
  let lastProactiveLlmAt = 0;
  let proactiveConsecutiveFailures = 0;
  let lastPlayerChatAt = 0;
  let lastFleeAt = 0;
  let lastFleeLogAt = 0;
  let lastHurtAt = 0;
  let lastTpAcceptAt = 0;
  let lastProactiveSayAt = 0;
  let lastOwnerDeathTipAt = 0;
  let lastGiftThankAt = 0;
  let lastChestNoticeAt = 0;
  let lastCheerAt = 0;
  let lastDeathCauseWasLava = false;
  let isBusy = false;
  let activePlanningCount = 0;
  let proactiveEnabled = true; // 每次打开默认开启，只有手动暂停才暂停
  let pausedAtHome = false;
  let nightHomeStandby = false; // 夜间无人自动归巢睡觉/待机临时状态（不覆盖手动暂停语义）
  let nightHomeTriggeredKey = null;
  let nightSleepRetryAt = 0;
  let nightHomeBusy = false;
  let guardMode = false;
  let guardOwner = OWNER_USERNAME;
  let modeToken = 0;
  let companionActionMode = 'idle'; // 'idle' | 'follow' | 'guard' | 'work'
  let activeTaskController = null;
  let activeTaskLabel = null;
  let activeTaskSource = null; // 'player' | 'autonomous' | 'system' | null
  let activePlan = null;
  let continuousWork = null;
  let threatLoopBusy = false;
  let deathRecoveryPromise = null;
  let interruptedBuildResumeAfter = 0;
  let dangerPausedEpoch = -1;
  const intervals = [];
  let proactiveTimerId = null;
  let progressTimerId = null;
  let scaleFixTimerId = null;
  let bodyLanguage = null;
  let eventChatter = null;
  let millenaireBuilder = null;
  let foodGifter = null;
  let miningPartner = null;
  let voiceChatClient = null;
  let netherSurvival = null;
  let elytraFlight = null;
  let kitSyncTimerId = null;
  let sessionEnded = false;
  let cancelEpoch = 0;
  let deathEpoch = 0;
  let deathRecoveryTimerId = null;
  let buildPauseReason = null; // 'night' | 'danger' | 'manual_stop' | 'rest_break' | null
  let resolveDeathRecovery = null;
  const sessionTimeouts = new Set();
  const activePlannerControllers = new Map(); // AbortController -> { kind, epoch, startedAt }
  const COMMAND_DEDUP_WINDOW_MS = Math.max(500, Number(process.env.COMMAND_DEDUP_WINDOW_MS || 1500));
  const recentCommands = new Map(); // fingerprint -> { ts, source, intent }

  function bumpCancelEpoch() {
    cancelEpoch += 1;
    return cancelEpoch;
  }

  function bumpModeToken(nextMode = null) {
    modeToken += 1;
    if (nextMode !== null) {
      companionActionMode = nextMode;
    }
    return modeToken;
  }

  function exitGuardMode(reason = 'exit_guard') {
    const wasGuard = guardMode;
    guardMode = false;
    modeToken += 1;
    if (companionActionMode === 'guard') {
      companionActionMode = 'idle';
    }
    if (continuousWork?.mode === 'guard') {
      continuousWork = null;
    }
    if (wasGuard) {
      try {
        if (typeof bot?.pvp?.forceStop === 'function') bot.pvp.forceStop();
        else bot?.pvp?.stop?.();
      } catch {
        // ignore
      }
      stopFollowMacro(bot);
      console.log(`[Guard] 已退出护卫模式 (${reason}, modeToken=${modeToken})`);
    }
    return modeToken;
  }

  function isDuplicateCommand(fingerprint, source = 'chat', intent = '', now = Date.now()) {
    if (!fingerprint || (continuousWork && ['stop_action', 'go_home'].includes(intent))) return false;
    for (const [k, rec] of recentCommands.entries()) {
      if (now - rec.ts > COMMAND_DEDUP_WINDOW_MS) {
        recentCommands.delete(k);
      }
    }
    const existing = recentCommands.get(fingerprint);
    if (existing && now - existing.ts <= COMMAND_DEDUP_WINDOW_MS) {
      return true;
    }
    recentCommands.set(fingerprint, { ts: now, source, intent });
    return false;
  }

  const UNREACHABLE_TARGET_TTL_MS = 15 * 60 * 1000;
  const unreachableTargets = new Map();

  function markTargetUnreachable(key, reason = 'unreachable') {
    const cleanKey = String(key || '').trim().toLowerCase();
    if (!cleanKey) return;
    unreachableTargets.set(cleanKey, {
      until: Date.now() + UNREACHABLE_TARGET_TTL_MS,
      reason: String(reason || 'unreachable'),
    });
  }

  function isTargetUnreachable(key) {
    const cleanKey = String(key || '').trim().toLowerCase();
    if (!cleanKey) return false;
    const rec = unreachableTargets.get(cleanKey);
    if (!rec) return false;
    if (Date.now() >= rec.until) {
      unreachableTargets.delete(cleanKey);
      return false;
    }
    return true;
  }

  function makeUnreachableEntry(target, reason = 'unreachable', remainingSec = null) {
    const entry = {
      target: String(target || '').trim().toLowerCase(),
      reason: String(reason || 'unreachable'),
      remainingSec: Number.isFinite(Number(remainingSec)) ? Math.max(1, Math.ceil(Number(remainingSec))) : null,
    };
    Object.defineProperty(entry, 'toString', {
      value: () => entry.target,
      enumerable: false,
      configurable: true,
    });
    return entry;
  }

  function getActiveUnreachableTargets() {
    const now = Date.now();
    const list = [];
    for (const [k, rec] of unreachableTargets.entries()) {
      if (now >= rec.until) {
        unreachableTargets.delete(k);
      } else {
        const remainingSec = Math.max(1, Math.ceil((rec.until - now) / 1000));
        list.push(makeUnreachableEntry(k, rec.reason, remainingSec));
      }
    }
    return list;
  }

  function mergeUnreachableTargets(existingList, cooledDownList) {
    const byTarget = new Map();
    if (Array.isArray(existingList)) {
      for (const item of existingList) {
        if (typeof item === 'string') {
          const clean = item.trim().toLowerCase();
          if (clean && !byTarget.has(clean)) {
            byTarget.set(clean, makeUnreachableEntry(clean, 'unreachable', null));
          }
        } else if (item && typeof item === 'object') {
          const clean = String(item.target || '').trim().toLowerCase();
          if (!clean) continue;
          const remSec = Number.isFinite(Number(item.remainingSec))
            ? Number(item.remainingSec)
            : Number.isFinite(Number(item.remainingMin))
              ? Number(item.remainingMin) * 60
              : null;
          byTarget.set(clean, makeUnreachableEntry(clean, item.reason || 'unreachable', remSec));
        }
      }
    }
    if (Array.isArray(cooledDownList)) {
      for (const item of cooledDownList) {
        if (!item || !item.target) continue;
        const clean = String(item.target).trim().toLowerCase();
        if (!clean) continue;
        byTarget.set(clean, makeUnreachableEntry(clean, item.reason || 'unreachable', item.remainingSec));
      }
    }
    return [...byTarget.values()];
  }

  function getStepCooldownKey(step) {
    if (!step?.action) return '';
    if (step.action === 'mine') {
      const target = String(step.args?.target || step.args?.block || 'log').trim().toLowerCase();
      return `mine:${target}`;
    }
    if (['breed', 'fish', 'farm', 'store'].includes(step.action)) {
      return step.action;
    }
    return '';
  }

  function abortActivePlanners({ onlyAutonomous = false } = {}) {
    let abortedCount = 0;
    for (const [ctrl, meta] of [...activePlannerControllers.entries()]) {
      if (onlyAutonomous && meta?.kind !== 'autonomous') {
        continue;
      }
      try {
        ctrl.abort();
      } catch {
        // ignore
      }
      activePlannerControllers.delete(ctrl);
      abortedCount += 1;
    }
    activePlanningCount = activePlannerControllers.size;
    return abortedCount;
  }

  function hasActivePlannerOfKind(kind) {
    for (const meta of activePlannerControllers.values()) {
      if (meta?.kind === kind) return true;
    }
    return false;
  }

  function isBotConnected() {
    return (
      !sessionEnded &&
      !shuttingDown &&
      currentBot === bot &&
      Boolean(bot._client) &&
      !bot._client.ended
    );
  }

  function isSessionActive({ allowDuringRestTransition = false } = {}) {
    if (!isBotConnected()) return false;
    if (!hasSpawned || !bot.entity) return false;
    if (allowDuringRestTransition) {
      return !restCycle.isResting() && !restCycle.isReconnectingFromRest();
    }
    return restCycle.canAcceptCommands();
  }

  function scheduleSessionTimeout(fn, delayMs) {
    const id = setTimeout(() => {
      sessionTimeouts.delete(id);
      if (!isBotConnected() || restCycle.isRestingOffline()) return;
      Promise.resolve().then(fn).catch((err) => {
        console.warn('[SessionTimer] callback error:', err?.message || err);
      });
    }, delayMs);
    sessionTimeouts.add(id);
    return id;
  }

  function cleanupSessionModules({ pauseBuildReason = 'disconnect' } = {}) {
    sessionEnded = true;
    bumpCancelEpoch();
    deathEpoch += 1;
    abortActivePlanners();
    for (const id of intervals) {
      clearInterval(id);
    }
    intervals.length = 0;
    if (proactiveTimerId) {
      clearInterval(proactiveTimerId);
      proactiveTimerId = null;
    }
    if (progressTimerId) {
      clearInterval(progressTimerId);
      progressTimerId = null;
    }
    if (scaleFixTimerId) {
      clearTimeout(scaleFixTimerId);
      scaleFixTimerId = null;
    }
    if (deathRecoveryTimerId) {
      clearTimeout(deathRecoveryTimerId);
      sessionTimeouts.delete(deathRecoveryTimerId);
      deathRecoveryTimerId = null;
    }
    for (const id of sessionTimeouts) {
      clearTimeout(id);
    }
    sessionTimeouts.clear();
    if (resolveDeathRecovery) {
      resolveDeathRecovery();
      resolveDeathRecovery = null;
    }
    if (kitSyncTimerId) {
      clearTimeout(kitSyncTimerId);
      kitSyncTimerId = null;
    }
    if (millenaireBuilder?.getStatus?.()?.building) {
      millenaireBuilder.pauseBuild({ reason: pauseBuildReason });
    }
    cancelActiveTask({ preserveBuild: true, pauseBuildReason });
    bodyLanguage?.stop();
    bodyLanguage = null;
    eventChatter?.stop();
    eventChatter = null;
    miningPartner?.stop();
    miningPartner = null;
    voiceChatClient?.stop();
    voiceChatClient = null;
    netherSurvival?.stop();
    netherSurvival = null;
    elytraFlight?.stop().catch(() => {});
    elytraFlight = null;
    foodGifter?.stop?.();
    foodGifter = null;
    ctx.setMillenaireBuilder(null);
    stopFollowMacro(bot);
    if (activeSessionApi === sessionApi) activeSessionApi = null;
  }

  function schedulePhysicsScaleFix(reason = 'spawn') {
    if (!isEnvFlagEnabled('PHYSICS_SCALE_FIX', true)) return;
    if (scaleFixTimerId) clearTimeout(scaleFixTimerId);
    scaleFixTimerId = setTimeout(() => {
      scaleFixTimerId = null;
      if (!isSessionActive() || !bot.username) return;
      try {
        bot.chat(`/attribute ${bot.username} minecraft:scale base set 0.9999999`);
        console.log(`[Physics] 已发送 Paper 1.21.11 scale 微调 (${reason}): /attribute ${bot.username} minecraft:scale base set 0.9999999`);
      } catch (err) {
        console.warn(`[Physics] 发送 scale 修复指令失败 (${reason}):`, err.message);
      }
    }, 1500);
  }

  const bot = mineflayer.createBot({
    host: process.env.MC_HOST || '127.0.0.1',
    port: Number(process.env.MC_PORT || 25565),
    username: process.env.MC_USERNAME || 'GeminiCat',
    auth: process.env.MC_AUTH || 'offline',
    version: process.env.MC_VERSION || false,
  });
  patchBotDigTimeFor121(bot);
  currentBot = bot;

  bot.loadPlugin(pathfinder);
  bot.loadPlugin(pvp);
  bot.loadPlugin(autoEat);
  if (movementPlugin) {
    try {
      bot.loadPlugin(movementPlugin);
    } catch (err) {
      console.warn('[Movement] 加载 mineflayer-movement 跳过:', err.message);
    }
  }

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

  function cancelActiveTask({ preserveBuild = true, preserveContinuous = false, pauseBuildReason = null } = {}) {
    if (!preserveContinuous) {
      if (continuousWork?.targetStack) {
        ctx.pushOutcome('[中断] ' + continuousWork.name + ' ' + continuousWork.currentCount + '/' + continuousWork.targetStack);
      }
      continuousWork = null;
    }
    if (preserveBuild && millenaireBuilder?.getStatus?.()?.building) {
      const existingPausedReason = millenaireBuilder?.getStatus?.()?.activeJob?.pausedReason;
      const isNightLocked = existingPausedReason === 'night' || buildPauseReason === 'night';
      const effectiveReason = pauseBuildReason || (isNightLocked ? 'night' : 'interrupted');
      if (!isNightLocked || effectiveReason === 'manual_stop' || effectiveReason === 'rest_break' || effectiveReason === 'disconnect') {
        millenaireBuilder.pauseBuild({ reason: effectiveReason });
      }
      if (effectiveReason === 'night' || effectiveReason === 'danger' || effectiveReason === 'manual_stop') {
        buildPauseReason = effectiveReason;
      }
    } else if (pauseBuildReason === 'manual_stop' && millenaireBuilder?.getStatus?.()?.activeJob) {
      buildPauseReason = 'manual_stop';
    }
    if (activeTaskController) {
      activeTaskController.abort();
      activeTaskController = null;
    }
    try {
      if (typeof bot.pvp?.forceStop === 'function') bot.pvp.forceStop();
      else bot.pvp?.stop();
    } catch {
      // ignore
    }
    stopFollowMacro(bot);
    bot.pathfinder?.setGoal(null);
    activePlan = null;
    activeTaskLabel = null;
    isBusy = false;
  }

  function deliverFoodWithoutInterruptingBuild({ query = '', culture = '', reason = 'owner_request' } = {}) {
    const ownerName = getOnlineOwnerName() || OWNER_USERNAME;
    const food = matchFoodByQuery(query, culture);
    if (!ownerName || !food || !bot?.entity) return { ok: false, reason: 'cannot_deliver' };
    ensureCommandFeedbackDisabled(bot);
    const count = food.id === 'inuitmeatystew' || food.id === 'tripes' ? 2 : 1;
    bot.chat(`/millfood ${ownerName} ${food.id} ${count}`);
    safeChat(`猫猫正在专心盖房子腾不开手，先把刚炖好的「${food.zhName}」直接端到你背包里喵~`);
    return { ok: true, food, count, deliveredMode: 'non_interrupting_build' };
  }

  function registerProtectedRegionInPaper(spec, worldName = 'world') {
    if (!spec || !bot?.entity) return;
    try {
      const cleanName = String(spec.name || spec.id || 'village_building').replace(/[\r\n]+/g, ' ').trim();
      const buf = Number.isFinite(Number(spec.buffer)) ? Number(spec.buffer) : 8;
      bot.chat(
        `/millprotect add ${spec.id} ${worldName} ${spec.minX} ${spec.minY} ${spec.minZ} ${spec.maxX} ${spec.maxY} ${spec.maxZ} ${buf} ${cleanName}`
      );
    } catch {
      // ignore command send error
    }
  }

  function registerShopBuildingInPaper(buildingRecord, worldName = 'world') {
    if (!buildingRecord || !buildingRecord.anchor || !bot?.entity) return;
    const bpId = String(buildingRecord.blueprintId || '').trim();
    if (!millenaireBuilder?.isShopBlueprint(bpId)) return;
    try {
      const a = buildingRecord.anchor;
      const id = String(buildingRecord.id || `${bpId}@${a.x},${a.y},${a.z}`).replace(/\s+/g, '_');
      const minX = Math.floor(Number(a.x));
      const minY = Math.floor(Number(a.y));
      const minZ = Math.floor(Number(a.z));
      const maxX = minX + Math.max(1, Number(buildingRecord.width || 8)) - 1;
      const maxY = minY + Math.max(1, Number(buildingRecord.height || 8)) - 1;
      const maxZ = minZ + Math.max(1, Number(buildingRecord.depth || 8)) - 1;
      const cleanName = String(buildingRecord.name || bpId).replace(/[\r\n]+/g, ' ').trim();
      bot.chat(
        `/millshop register ${id} ${bpId} ${worldName} ${minX} ${minY} ${minZ} ${maxX} ${maxY} ${maxZ} ${cleanName}`
      );
    } catch {
      // ignore command send error
    }
  }

  function safeChat(message, opts = {}) {
    if (!isBotConnected()) return false;
    if (restCycle.isRestingOffline() && !opts.allowDuringRest) return false;
    const clean = String(message || '').replace(/[\r\n]+/g, ' ').trim();
    if (!clean) return false;
    try {
      bot.chat(clean.slice(0, 240));
      if (!clean.startsWith('/')) {
        ctx.pushChat(bot.username || 'GeminiCat', clean.slice(0, 240));
        voiceChatClient?.recordBotOutput?.(clean.slice(0, 240));
      }
    } catch {
      return false;
    }
    if (
      featureFlags.voiceChat &&
      featureFlags.ttsOutput &&
      isTtsEnabled(getLiveTtsConfig()) &&
      !opts.silentVoice &&
      !clean.startsWith('/')
    ) {
      voiceChatClient
        ?.speakText(clean, {
          urgent: Boolean(opts.urgent),
          moodStyle: opts.moodStyle || structuredMemory.getMood().ttsStyle,
        })
        .catch(() => {});
    }
    return true;
  }

  function schedulePersonalKitSync(delayMs = 2500) {
    if (kitSyncTimerId) clearTimeout(kitSyncTimerId);
    kitSyncTimerId = setTimeout(() => {
      kitSyncTimerId = null;
      if (!isSessionActive()) return;
      syncPersonalKit(bot, {
        baseState,
        structuredMemory,
        say: safeChat,
        bodyLanguage,
        isEnabled: () => featureFlags.opSelfKit,
        isBusy: () => isBusy || Boolean(activePlan),
      }).catch(() => {});
    }, delayMs);
  }

  function formatStatusReport() {
    const snap = buildWorldSnapshot(bot, {
      includeEnv: false,
      ownerUsername: OWNER_USERNAME,
      baseState,
      ownerOnline: isOwnerOnline(),
      millenaireBuilder,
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

  async function runExclusiveTask(label, fn, { preserveContinuous = false, source = null } = {}) {
    if (!isSessionActive()) return null;
    cancelActiveTask({ preserveContinuous });
    const controller = new AbortController();
    activeTaskController = controller;
    activeTaskLabel = label;
    activeTaskSource =
      source ||
      (String(label || '').startsWith('local_chore:') ? 'autonomous' : 'system');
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
        activeTaskLabel = null;
        activeTaskSource = null;
        isBusy = false;
      }
    }
  }

  const CONTINUOUS_STACK_TARGET = 64;
  const MINE_YIELD_ITEMS = new Set([
    'coal',
    'raw_iron',
    'raw_copper',
    'raw_gold',
    'diamond',
    'emerald',
    'redstone',
    'lapis_lazuli',
    'quartz',
    'amethyst_shard',
    'coal_ore',
    'deepslate_coal_ore',
    'iron_ore',
    'deepslate_iron_ore',
    'copper_ore',
    'deepslate_copper_ore',
    'gold_ore',
    'deepslate_gold_ore',
    'cobblestone',
    'cobbled_deepslate',
  ]);
  const FISH_YIELD_ITEMS = new Set([
    'cod',
    'salmon',
    'tropical_fish',
    'pufferfish',
    'cooked_cod',
    'cooked_salmon',
  ]);
  const SOFT_SKIPPABLE_STEP_REASONS = new Set([
    'no_mature_crops',
    'no_water',
    'no_hostiles',
    'no_breedable_animals_or_food',
    'nothing_to_store',
    'nothing_to_flatten',
    'already_bright',
  ]);

  function countInventoryLogs() {
    let total = 0;
    for (const it of bot.inventory?.items?.() ?? []) {
      if (it?.name && (it.name.endsWith('_log') || it.name.endsWith('_stem'))) {
        total += Number(it.count || 0);
      }
    }
    return total;
  }

  function countInventoryMineYield() {
    let total = 0;
    for (const it of bot.inventory?.items?.() ?? []) {
      if (it?.name && MINE_YIELD_ITEMS.has(it.name)) {
        total += Number(it.count || 0);
      }
    }
    return total;
  }

  function countInventoryFish() {
    let total = 0;
    for (const it of bot.inventory?.items?.() ?? []) {
      if (it?.name && FISH_YIELD_ITEMS.has(it.name)) {
        total += Number(it.count || 0);
      }
    }
    return total;
  }

  async function finishContinuousStackAndGoHome(mode, announceMsg, count, signal) {
    if (continuousWork) continuousWork.returning = true;
    bodyLanguage?.trigger('celebrate');
    if (signal?.aborted) {
      return { wentHome: false, storedItems: false, storedCount: 0 };
    }
    let homeRes = null;
    let storeRes = null;
    if (baseState.getHome()) {
      homeRes = await goHomeMacro(bot, { baseState }).catch(() => ({ ok: false, reason: 'home_error' }));
      if (homeRes?.ok && !signal?.aborted) {
        await new Promise((r) => setTimeout(r, 700));
        if (!signal?.aborted && isSessionActive()) {
          storeRes = await depositMacro(bot, { radius: 24, baseState, signal }).catch(() => ({ ok: false, reason: 'store_error' }));
        }
      }
    }
    if (signal.aborted || !isSessionActive()) return;
    const wentHome = Boolean(homeRes?.ok);
    const storedCount = Number(storeRes?.storedCount ?? storeRes?.deposited ?? 0);
    const storedItems = Boolean(storeRes?.ok && storedCount > 0);
    const modeLabel = mode === 'tree' ? '砍树' : mode === 'mine' ? '挖矿' : mode === 'fish' ? '钓鱼' : mode;
    if (wentHome && storedItems) {
      ctx.pushOutcome(`[完成] 持续${modeLabel}达成一组(${count}/${CONTINUOUS_STACK_TARGET})并回家整理入箱(${storedCount}件)`);
      if (announceMsg && isOwnerOnline()) {
        safeChat(announceMsg);
      }
    } else if (wentHome) {
      ctx.pushOutcome(`[完成] 持续${modeLabel}达成一组(${count}/${CONTINUOUS_STACK_TARGET})并已回家(未入箱)`);
      if (isOwnerOnline()) {
        safeChat(`主人主人，持续${modeLabel}达成一组（${count}个）并回到基地啦，不过附近暂时没有可存入的共享箱子/多余物资喵~`);
      }
    } else {
      ctx.pushOutcome(`[完成] 持续${modeLabel}达成一组(${count}/${CONTINUOUS_STACK_TARGET})(未回家)`);
      if (isOwnerOnline()) {
        safeChat(`主人主人，持续${modeLabel}达成一组（${count}个）啦！暂时没能自动回基地，我先停下等你指令喵~`);
      }
    }
    return { wentHome, storedItems, storedCount };
  }

  function startContinuousWorkMode(mode, actor, { silentStart = false } = {}) {
    if (!isSessionActive()) return { ok: false, reason: 'session_inactive' };
    const name = { tree: '砍树', mine: '挖矿', fish: '钓鱼' }[mode];
    if (!name) return { ok: false, reason: 'unknown_continuous_mode' };
    exitGuardMode(`continuous:${mode}`);
    const workToken = bumpModeToken('work');
    const label = `continuous:${mode}`;
    const modeInfo = {
      mode,
      name,
      currentCount: 0,
      actor: actor || getOnlineOwnerName() || OWNER_USERNAME,
      targetStack: CONTINUOUS_STACK_TARGET,
      startedAt: Date.now(),
    };

    // 同步占用任务槽并注册中断信号，语音和面板只等启动回执。
    void runExclusiveTask(label, async (signal) => {
      continuousWork = modeInfo;
      try {
        if (mode === 'tree') {
          const woodRadius = getWoodSearchRadius();
          if (!silentStart && isOwnerOnline()) {
            safeChat('收到！我去持续砍树啦，砍满一组（64个）就自动回家收拾家务喵~（发 stop 或 home 可随时叫停）');
          }
          let emptyBatches = 0;
          while (!signal.aborted && isSessionActive()) {
            const curLogs = countInventoryLogs();
            modeInfo.currentCount = curLogs;
            if (curLogs >= CONTINUOUS_STACK_TARGET) {
              await finishContinuousStackAndGoHome(
                'tree',
                '主人主人，我已经砍一组木头啦，先回家收拾家务~',
                curLogs,
                signal
              );
              return { ok: true, completedStack: true, count: curLogs };
            }
            const freeSlots = typeof bot.inventory?.emptySlotCount === 'function'
              ? bot.inventory.emptySlotCount()
              : 10;
            if (freeSlots <= 0 && curLogs < CONTINUOUS_STACK_TARGET) {
              if (isOwnerOnline()) {
                safeChat(`背包塞满啦（当前 ${curLogs} 个原木），我先回家存一下箱子再继续喵~`);
              }
              if (baseState.getHome()) {
                const homeRes = await goHomeMacro(bot, { baseState }).catch(() => ({ ok: false }));
                if (homeRes?.ok && !signal.aborted) {
                  await new Promise((r) => setTimeout(r, 600));
                  if (!signal.aborted && isSessionActive()) {
                    await depositMacro(bot, { radius: 24, baseState, signal }).catch(() => {});
                  }
                }
                if (
                  !signal.aborted &&
                  typeof bot.inventory?.emptySlotCount === 'function' &&
                  bot.inventory.emptySlotCount() > 0
                ) {
                  continue;
                }
              }
              break;
            }
            const batchNeed = Math.min(16, Math.max(4, CONTINUOUS_STACK_TARGET - curLogs));
            const res = await mineMacro(bot, {
              target: 'log',
              count: batchNeed,
              maxDistance: woodRadius,
              onRareMine: () => bodyLanguage?.trigger('celebrate'),
              signal,
            });
            if (signal.aborted || !isSessionActive()) break;
            const afterLogs = countInventoryLogs();
            modeInfo.currentCount = afterLogs;
            if (afterLogs >= CONTINUOUS_STACK_TARGET) {
              await finishContinuousStackAndGoHome(
                'tree',
                '主人主人，我已经砍一组木头啦，先回家收拾家务~',
                afterLogs,
                signal
              );
              return { ok: true, completedStack: true, count: afterLogs };
            }
            if (!res?.ok || !res.mined) {
              emptyBatches += 1;
              if (emptyBatches >= 2) {
                if (isOwnerOnline()) {
                  safeChat(
                    afterLogs > 0
                      ? `附近 ${woodRadius} 格内暂时没有更多可砍的树啦，目前背包有 ${afterLogs} 个原木，我先停下等你指令喵~`
                      : `附近 ${woodRadius} 格内好像找不到能走过去的树呀~`
                  );
                }
                bodyLanguage?.trigger('shake');
                break;
              }
            } else {
              emptyBatches = 0;
            }
          }
          return { ok: true, count: countInventoryLogs() };
        }

        if (mode === 'mine') {
          if (!silentStart && isOwnerOnline()) {
            safeChat('收到！进入持续挖矿模式，挖满一组（64个矿石/圆石）就自动回家存箱子喵~（发 stop 或 home 可随时叫停）');
          }
          const targetOrder = ['coal', 'iron', 'copper', 'gold', 'diamond', 'stone'];
          let emptySweeps = 0;
          while (!signal.aborted && isSessionActive()) {
            const curYield = countInventoryMineYield();
            modeInfo.currentCount = curYield;
            if (curYield >= CONTINUOUS_STACK_TARGET) {
              await finishContinuousStackAndGoHome(
                'mine',
                '主人主人，我已经挖够一组矿石啦，先回家收拾家务~',
                curYield,
                signal
              );
              return { ok: true, completedStack: true, count: curYield };
            }
            let minedThisSweep = 0;
            for (const target of targetOrder) {
              if (signal.aborted || !isSessionActive()) break;
              const nowYield = countInventoryMineYield();
              modeInfo.currentCount = nowYield;
              if (nowYield >= CONTINUOUS_STACK_TARGET) break;
              const batchNeed = Math.min(16, Math.max(4, CONTINUOUS_STACK_TARGET - nowYield));
              const res = await mineMacro(bot, {
                target,
                count: batchNeed,
                maxDistance: 48,
                onRareMine: () => bodyLanguage?.trigger('celebrate'),
                signal,
              });
              if (res?.mined > 0) {
                minedThisSweep += res.mined;
                break;
              }
            }
            if (signal.aborted || !isSessionActive()) break;
            const afterYield = countInventoryMineYield();
            modeInfo.currentCount = afterYield;
            if (afterYield >= CONTINUOUS_STACK_TARGET) {
              await finishContinuousStackAndGoHome(
                'mine',
                '主人主人，我已经挖够一组矿石啦，先回家收拾家务~',
                afterYield,
                signal
              );
              return { ok: true, completedStack: true, count: afterYield };
            }
            if (minedThisSweep === 0) {
              emptySweeps += 1;
              if (emptySweeps >= 1) {
                if (isOwnerOnline()) {
                  safeChat(
                    afterYield > 0
                      ? `附近 48 格内暂时找不到更多露天矿石/石头啦，目前背包有 ${afterYield} 个，先原地等你指令喵~`
                      : '附近 48 格内暂时没有露天可挖的矿石或石头呀~'
                  );
                }
                bodyLanguage?.trigger('shake');
                break;
              }
            } else {
              emptySweeps = 0;
            }
          }
          return { ok: true, count: countInventoryMineYield() };
        }

        if (mode === 'fish') {
          if (!silentStart && isOwnerOnline()) {
            safeChat('收到！进入持续钓鱼模式，钓满一组（64条鱼）就自动回家收拾家务喵~（发 stop 或 home 可随时叫停）');
          }
          let emptyBatches = 0;
          while (!signal.aborted && isSessionActive()) {
            const curFish = countInventoryFish();
            modeInfo.currentCount = curFish;
            if (curFish >= CONTINUOUS_STACK_TARGET) {
              await finishContinuousStackAndGoHome(
                'fish',
                '主人主人，我已经钓满一组鱼啦，先回家收拾家务~',
                curFish,
                signal
              );
              return { ok: true, completedStack: true, count: curFish };
            }
            const batchCasts = Math.min(8, Math.max(3, CONTINUOUS_STACK_TARGET - curFish));
            const res = await runFishingChore(bot, {
              maxCasts: batchCasts,
              signal,
              onRareLoot: async (loot) => {
                if (!isSessionActive() || signal?.aborted) return;
                bodyLanguage?.trigger('celebrate');
                await wakeSlowPlanner({ type: 'rare_fishing_loot', loot });
              },
            });
            if (signal.aborted || !isSessionActive()) break;
            const afterFish = countInventoryFish();
            modeInfo.currentCount = afterFish;
            if (afterFish >= CONTINUOUS_STACK_TARGET) {
              await finishContinuousStackAndGoHome(
                'fish',
                '主人主人，我已经钓满一组鱼啦，先回家收拾家务~',
                afterFish,
                signal
              );
              return { ok: true, completedStack: true, count: afterFish };
            }
            if (res && !res.ok && res.reason === 'no_fishing_rod') {
              if (isOwnerOnline()) {
                safeChat('我背包里还没有钓竿呢，丢我一根钓竿就能继续钓啦~');
              }
              bodyLanguage?.trigger('shake');
              break;
            }
            if (res && !res.ok && res.reason === 'no_water') {
              if (isOwnerOnline()) {
                safeChat('附近 28 格内好像没看到露天水域呀，带我去水边再发 fish 吧~');
              }
              bodyLanguage?.trigger('shake');
              break;
            }
            if (!res?.ok) {
              emptyBatches += 1;
              if (emptyBatches >= 2) break;
            } else {
              emptyBatches = 0;
            }
          }
          return { ok: true, count: countInventoryFish() };
        }
      } catch (err) {
        if (!signal.aborted) modeInfo.error = err.message || '任务异常';
        throw err;
      } finally {
        if (continuousWork === modeInfo) {
          if (modeInfo.error) ctx.pushOutcome('[失败] ' + name + '：' + modeInfo.error);
          else if (!modeInfo.returning) ctx.pushOutcome('[结束] ' + name + ' ' + modeInfo.currentCount + '/' + modeInfo.targetStack);
          continuousWork = null;
        }
        if (modeToken === workToken) companionActionMode = 'idle';
      }
    }, { source: 'player' });
    return { ok: true, started: true, mode, message: '已开始' + name };
  }

  async function executeSingleStep(step, defaultSender, triggerEvent, signal) {
    if (!isSessionActive() || signal?.aborted) {
      return { ok: false, reason: 'session_inactive' };
    }
    const action = step.action;
    const args = step.args || {};

    switch (action) {
      case 'chat':
      case 'memory':
      case 'idle':
        return { ok: true };

      case 'stop':
        bumpCancelEpoch();
        abortActivePlanners();
        exitGuardMode('night_home');
        cancelActiveTask({ pauseBuildReason: 'manual_stop' });
        return { ok: true };

      case 'follow': {
        const targetUser = args.player || defaultSender;
        if (targetUser && followMacro(bot, targetUser, clampIntArg(args.range, 2, 1, 16), {
          smoothEnabled: featureFlags.smoothFollow,
          isSmoothEnabled: () => featureFlags.smoothFollow,
        })) {
          continuousWork = { mode: 'follow', actor: targetUser, startedAt: Date.now() };
          return { ok: true };
        }
        if (triggerEvent?.type === 'chat') {
          safeChat('看不到你在哪儿，发个 tpwo 让我传过去吧~');
          bodyLanguage?.trigger('shake');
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
        if (triggerEvent?.type === 'chat') {
          bumpCancelEpoch();
          abortActivePlanners();
          if (millenaireBuilder?.getStatus?.()?.activeJob) {
            buildPauseReason = 'manual_stop';
          }
        }
        return await goHomeMacro(bot, { baseState });

      case 'back':
        return await goBackMacro(bot);

      case 'flee':
        fleeMacro(bot, clampIntArg(args.distance, 12, 4, 48));
        return { ok: true };

      case 'goto': {
        const sanitizedGoto = { ...args, player: args.player || undefined, signal };
        if (args.x !== undefined || args.z !== undefined) {
          const gx = clampCoordArg(args.x);
          const gz = clampCoordArg(args.z);
          if ((!Number.isFinite(gx) || !Number.isFinite(gz)) && !sanitizedGoto.player) {
            return { ok: false, reason: 'invalid_coordinates' };
          }
          if (Number.isFinite(gx)) sanitizedGoto.x = gx;
          if (Number.isFinite(gz)) sanitizedGoto.z = gz;
          if (args.y !== undefined) {
            const gy = clampCoordArg(args.y, -64, 320);
            if (Number.isFinite(gy)) sanitizedGoto.y = gy;
            else delete sanitizedGoto.y;
          }
        }
        if (args.range !== undefined) {
          sanitizedGoto.range = clampIntArg(args.range, 2, 1, 16);
        }
        return await gotoMacro(bot, sanitizedGoto);
      }

      case 'mine': {
        const rawTarget = args.target || args.block || 'log';
        const isTree = isTreeMineTarget(rawTarget);
        const defaultRadius = isTree ? getWoodSearchRadius() : 48;
        const mineMaxDist = isTree
          ? clampIntArg(args.maxDistance, defaultRadius, 8, 256)
          : clampIntArg(args.maxDistance, 48, 4, 64);
        const res = await mineMacro(bot, {
          target: rawTarget,
          count: clampIntArg(args.count, 4, 1, 64),
          maxDistance: mineMaxDist,
          onRareMine: () => bodyLanguage?.trigger('celebrate'),
          signal,
        });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          safeChat(`附近 ${mineMaxDist} 格内好像找不到能走过去的 ${res.target} 呀~`);
          bodyLanguage?.trigger('shake');
        }
        return res;
      }

      case 'craft': {
        const res = await craftMacro(bot, {
          item: args.item || args.name,
          count: clampIntArg(args.count, 1, 1, 64),
          baseState,
          signal,
        });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          safeChat(`背包和共享箱子里的材料还差一点，暂时合不成 ${res.item} 呢~`);
          bodyLanguage?.trigger('shake');
        }
        return res;
      }

      case 'smelt': {
        const res = await smeltMacro(bot, {
          item: args.item || args.name,
          count: clampIntArg(args.count, 4, 1, 64),
          baseState,
          signal,
        });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          safeChat('现在缺熔炉、燃料或者可烧的材料呢~');
          bodyLanguage?.trigger('shake');
        }
        return res;
      }

      case 'store': {
        const res = await depositMacro(bot, {
          radius: clampIntArg(args.radius, 24, 4, 48),
          baseState,
          signal,
        });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          safeChat(res.reason === 'no_chest' ? '附近 24 格没找到共享箱子或木桶呀~' : '背包里都是随身工具和食物，没多余东西要存~');
          bodyLanguage?.trigger('shake');
        }
        return res;
      }

      case 'withdraw':
        return await withdrawMacro(bot, {
          item: args.item || args.name,
          count: clampIntArg(args.count, 1, 1, 64),
          radius: clampIntArg(args.radius, 28, 4, 48),
          baseState,
          signal,
        });

      case 'torch': {
        const res = await placeTorchMacro(bot, { baseState, signal });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          safeChat('我背包里没有火把，也没有煤和木棍现搓呢~');
          bodyLanguage?.trigger('shake');
        }
        return res;
      }

      case 'sleep': {
        const res = await sleepMacro(bot, { radius: clampIntArg(args.radius, 20, 4, 48), signal });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          if (res.reason === 'unsafe_dimension_bed_explosion') {
            safeChat('这里不是主世界喵！在下界或末地躺床会直接炸床的，猫猫绝对不睡~');
          } else {
            safeChat('附近没找到空床，或者现在还不能睡觉呢~');
          }
          bodyLanguage?.trigger('shake');
        }
        return res;
      }

      case 'nether_prepare': {
        if (!netherSurvival) return { ok: false, reason: 'nether_survival_not_ready' };
        const goldRes = await netherSurvival.ensureGoldArmor();
        const fireRes = await netherSurvival.ensureFireResistance({ force: Boolean(args.drinkNow), reason: 'manual_prepare' });
        if (triggerEvent?.type === 'chat') {
          safeChat('下界安全装备检查完成喵！金靴和抗火保障都就位啦~');
        }
        return { ok: Boolean(goldRes?.ok || fireRes?.ok), goldRes, fireRes };
      }

      case 'fly_to': {
        if (!featureFlags.elytraFlight) return { ok: false, reason: 'elytra_disabled' };
        if (!elytraFlight) return { ok: false, reason: 'elytra_not_ready' };
        let tx = clampCoordArg(args.x);
        let ty = clampCoordArg(args.y, -64, 320);
        let tz = clampCoordArg(args.z);
        if ((!Number.isFinite(tx) || !Number.isFinite(tz)) && args.landmark) {
          const lm = (structuredMemory.getLandmarks?.() || []).find((l) =>
            String(l.name || '').toLowerCase().includes(String(args.landmark).toLowerCase())
          );
          if (lm) {
            tx = clampCoordArg(lm.x);
            ty = clampCoordArg(lm.y, -64, 320);
            tz = clampCoordArg(lm.z);
          }
        }
        if ((!Number.isFinite(tx) || !Number.isFinite(tz)) && args.player) {
          const pEnt = bot.players?.[args.player]?.entity;
          if (pEnt?.position) {
            tx = clampCoordArg(pEnt.position.x);
            ty = clampCoordArg(pEnt.position.y, -64, 320);
            tz = clampCoordArg(pEnt.position.z);
          }
        }
        if (!Number.isFinite(tx) || !Number.isFinite(tz)) {
          return { ok: false, reason: 'invalid_coordinates' };
        }
        const res = await elytraFlight.flyTo({
          x: tx,
          y: Number.isFinite(ty) ? ty : undefined,
          z: tz,
          cruiseAltitude: args.cruiseAltitude != null ? clampIntArg(args.cruiseAltitude, 120, 64, 320) : undefined,
          signal,
        });
        if (res && !res.ok && triggerEvent?.type === 'chat') {
          safeChat('当前鞘翅或烟花条件不太够，先暂时不起飞啦喵~');
        }
        return res;
      }

      case 'fly_stop': {
        if (!elytraFlight) return { ok: false, reason: 'elytra_not_ready' };
        return await elytraFlight.stop();
      }

      case 'defend':
        return await defendNearbyHostiles(bot, {
          maxRange: clampIntArg(args.maxRange, 10, 2, 24),
          protectPlayer: args.player || defaultSender,
          signal,
        });

      case 'give': {
        const res = await giveMacro(bot, {
          item: args.item || args.name,
          count: clampIntArg(args.count, 1, 1, 64),
          player: args.player || defaultSender,
          baseState,
          signal,
        });
        if (res && !res.ok && res.reason === 'personal_op_gear' && triggerEvent?.type === 'chat') {
          safeChat('这件是我的随身工具/装备喵，不能直接交出去啦~');
          bodyLanguage?.trigger('shake');
        }
        return res;
      }

      case 'fish':
        return await runFishingChore(bot, {
          maxCasts: clampIntArg(args.maxCasts, 5, 1, 32),
          signal,
          onRareLoot: async (loot) => {
            if (!isSessionActive() || signal?.aborted) return;
            bodyLanguage?.trigger('celebrate');
            await wakeSlowPlanner({ type: 'rare_fishing_loot', loot });
          },
        });

      case 'farm':
        return await runFarmingChore(bot, {
          radius: clampIntArg(args.radius, 24, 4, 48),
          maxCrops: clampIntArg(args.maxCrops, 16, 1, 64),
          signal,
        });

      case 'flatten':
        return await runFlattenChore(bot, {
          radius: clampIntArg(args.radius, 4, 1, 16),
          maxOps: clampIntArg(args.maxOps, 24, 1, 128),
          signal,
        });

      case 'build':
      case 'upgrade_building': {
        if (triggerEvent?.type === 'chat') {
          const target = defaultSender || getOnlineOwnerName();
          if (target) bot.chat(`/execute as ${target} run wand`);
          safeChat('请持权杖右键空地新建或右键指定建筑升级，预览后12秒内再次右键确认。');
        }
        return { ok: false, reason: 'wand_authorization_required' };
      }

      case 'give_wand': {
        const targetPlayer = args.player || defaultSender || getOnlineOwnerName() || OWNER_USERNAME;
        if (!targetPlayer) return { ok: false, reason: 'no_player' };
        bot.chat(`/execute as ${targetPlayer} run wand`);
        safeChat('已给你发放 ✦ 千年村庄·营造权杖 ✦ 啦！右键地面预览，12秒内再右键确认开工，潜行右键打开蓝图菜单喵~');
        return { ok: true };
      }

      case 'gift_food': {
        const query = args.dish || args.food || args.query || args.item || '';
        const culture = args.culture || '';
        if (millenaireBuilder?.getStatus?.()?.building) {
          return deliverFoodWithoutInterruptingBuild({ query, culture, reason: args.reason || 'owner_request' });
        }
        if (foodGifter) {
          return await foodGifter.giftNow({
            query,
            culture,
            reason: args.reason || 'owner_request',
            signal,
          });
        }
        return await giftMillenaireFood(bot, {
          query,
          culture,
          reason: args.reason || 'owner_request',
          ownerName: args.player || defaultSender || getOnlineOwnerName() || OWNER_USERNAME,
          say: safeChat,
          bodyLanguage,
          structuredMemory,
          signal,
        });
      }

      case 'breed':
        return await breedAnimalsMacro(bot, {
          radius: clampIntArg(args.radius, 20, 4, 48),
          signal,
        });

      case 'look_at_scene': {
        const ownerPos =
          defaultSender && bot.players?.[defaultSender]?.entity?.position
            ? bot.players[defaultSender].entity.position.offset(0, 1.2, 0)
            : null;
        const targetPos = args.targetPos || ctx.latestSnapshot?.playerLookingAt?.pos || ownerPos;
        const vis = await describeSceneWithVlm(bot, {
          question: args.question || triggerEvent?.message || '看看周围',
          targetPos,
          outPath: path.join(DATA_DIR, 'last_vision.png'),
          snapshot: ctx.latestSnapshot,
        });
        if (!isSessionActive() || signal?.aborted) {
          return { ok: false, reason: 'session_inactive' };
        }
        if (vis.ok) {
          lastVisionAt = new Date().toISOString();
          if (vis.description) lastVisionDesc = vis.description;
        }
        safeChat(vis.description);
        return { ok: vis.ok };
      }

      case 'mark_landmark': {
        const ownerPos =
          defaultSender && bot.players?.[defaultSender]?.entity?.position
            ? bot.players[defaultSender].entity.position
            : null;
        const lmPos = args.pos || ownerPos || bot.entity?.position;
        const lm = structuredMemory.addLandmark(
          args.name || '纪念地标',
          lmPos,
          args.category || 'landmark'
        );
        if (lm) {
          safeChat(`记住啦！永久地标「${lm.name}」已记录在 (${lm.x},${lm.y},${lm.z}) 喵~`);
        }
        return { ok: Boolean(lm) };
      }

      default:
        console.log(`[Planner] 未识别的动作: ${action}`);
        return { ok: false, reason: 'unknown_action' };
    }
  }

  function isAutonomousExecutionBlocked() {
    return (
      !isSessionActive() ||
      !proactiveEnabled ||
      nightHomeStandby ||
      pausedAtHome ||
      Boolean(bot.isSleeping) ||
      guardMode ||
      Boolean(continuousWork) ||
      Boolean(activePlan) ||
      isBusy ||
      Boolean(millenaireBuilder?.getStatus?.()?.building) ||
      Boolean(bot.pathfinder?.isMoving?.())
    );
  }

  async function dispatchPlannerDecision(decision, triggerEvent, { expectedEpoch = cancelEpoch } = {}) {
    if (!decision || !isSessionActive() || cancelEpoch !== expectedEpoch) return;
    const isAutonomousTickEarly =
      triggerEvent?.type === 'proactive_idle_tick' || triggerEvent?.type === 'progress_checkin_15m';
    if (isAutonomousTickEarly && isAutonomousExecutionBlocked()) return;

    if (decision.mood) {
      structuredMemory.setMood(decision.mood, decision.goal || decision.say || '');
    }
    if (decision.landmark?.name) {
      const senderName = triggerEvent?.sender || getOnlineOwnerName() || OWNER_USERNAME;
      const lmPos =
        decision.landmark.pos ||
        (senderName && bot.players?.[senderName]?.entity?.position) ||
        bot.entity?.position;
      structuredMemory.addLandmark(
        decision.landmark.name,
        lmPos,
        decision.landmark.category || 'landmark'
      );
    }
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
    const rawSteps = Array.isArray(decision.steps) && decision.steps.length
      ? decision.steps
      : [{ action: decision.action, args: decision.args || {} }];

    const isAutonomousTick =
      triggerEvent?.type === 'proactive_idle_tick' || triggerEvent?.type === 'progress_checkin_15m';
    const steps = isAutonomousTick
      ? rawSteps.filter((s) => s.action !== 'build' && s.action !== 'upgrade_building')
      : rawSteps;

    const actionable = steps.filter((s) => !['chat', 'memory', 'idle'].includes(s.action));
    if (!actionable.length) return;

    if (isAutonomousTick && isAutonomousExecutionBlocked()) return;

    if (actionable.length === 1 && ['stop', 'follow', 'tpa', 'flee', 'sethome', 'home', 'back'].includes(actionable[0].action)) {
      if (!isSessionActive() || cancelEpoch !== expectedEpoch) return;
      if (isAutonomousTick && isAutonomousExecutionBlocked()) return;
      cancelActiveTask();
      const res = await executeSingleStep(actionable[0], defaultSender, triggerEvent, null);
      if (actionable[0].action === 'follow' && res?.ok && isSessionActive() && cancelEpoch === expectedEpoch) {
        continuousWork = { mode: 'follow', actor: actionable[0].args?.player || defaultSender, startedAt: Date.now() };
      }
      return;
    }

    // 玩家在聊天里单独要求砍树时，自动走持续砍满一组（64个）流程，避免只砍 4 节就停
    if (
      triggerEvent?.type === 'chat' &&
      actionable.length === 1 &&
      actionable[0].action === 'mine' &&
      isTreeMineTarget(actionable[0].args?.target || actionable[0].args?.block || 'log')
    ) {
      if (!isSessionActive() || cancelEpoch !== expectedEpoch) return;
      startContinuousWorkMode('tree', defaultSender, { silentStart: Boolean(decision.say) });
      return;
    }

    const planGoal = decision.goal || actionable.map((s) => s.action).join(' -> ');

    await runExclusiveTask(`plan:${planGoal}`, async (signal) => {
      if (!isSessionActive() || signal.aborted || cancelEpoch !== expectedEpoch) return;
      const myPlan = {
        goal: planGoal,
        steps: actionable,
        currentIndex: 0,
        startedAt: Date.now(),
      };
      activePlan = myPlan;
      console.log(`[Plan] 开始执行计划「${planGoal}」共 ${actionable.length} 步: ${JSON.stringify(actionable)}`);

      const stepLogs = [];
      let allOk = true;
      let productiveSteps = 0;
      try {
        for (let i = 0; i < actionable.length; i++) {
          if (!isSessionActive() || signal.aborted || activePlan !== myPlan || cancelEpoch !== expectedEpoch) {
            allOk = false;
            stepLogs.push('中断');
            break;
          }
          myPlan.currentIndex = i;
          const step = actionable[i];
          const cooldownKey = getStepCooldownKey(step);
          if (isAutonomousTick && cooldownKey && isTargetUnreachable(cooldownKey)) {
            stepLogs.push(`${step.action}:冷却跳过(${cooldownKey})`);
            console.log(`[Plan] 步骤 ${i + 1} (${step.action}) 目标 ${cooldownKey} 仍在不可达冷却期内，跳过`);
            if (i === actionable.length - 1) allOk = false;
            continue;
          }
          console.log(`[Plan] 执行步骤 ${i + 1}/${actionable.length}: ${step.action} ${JSON.stringify(step.args || {})}`);
          const res = await executeSingleStep(step, defaultSender, triggerEvent, signal);
          if (!isSessionActive() || signal.aborted || cancelEpoch !== expectedEpoch) {
            allOk = false;
            stepLogs.push('中断');
            break;
          }
          if (res && res.ok === false) {
            if (
              cooldownKey &&
              (res.reason === 'none_reachable' ||
                res.reason === 'not_found' ||
                res.reason === 'no_water' ||
                res.reason === 'no_breedable_animals_or_food' ||
                res.reason === 'no_chest' ||
                res.reason === 'no_mature_crops' ||
                step.action === 'breed' ||
                step.action === 'fish')
            ) {
              markTargetUnreachable(cooldownKey, res.reason || 'failed');
            }
            if (SOFT_SKIPPABLE_STEP_REASONS.has(res.reason) && i < actionable.length - 1) {
              stepLogs.push(`${step.action}:跳过(${res.reason})`);
              console.log(`[Plan] 步骤 ${i + 1} (${step.action}) 无可执行目标 (${res.reason})，跳过并继续下一步`);
              continue;
            }
            allOk = false;
            stepLogs.push(`${step.action}:失败(${res.reason || 'err'})`);
            console.log(`[Plan] 步骤 ${i + 1} (${step.action}) 未完成 (${res.reason || 'failed'})，结束当前计划`);
            break;
          }
          if (step.action === 'breed' && Number(res?.fed ?? 1) === 0) {
            markTargetUnreachable('breed', '0_fed');
          }
          productiveSteps += 1;
          stepLogs.push(`${step.action}:完成`);
        }
        if (isSessionActive() && cancelEpoch === expectedEpoch) {
          ctx.pushOutcome(`[${allOk ? '完成' : '未完'}] ${planGoal} (${stepLogs.join(' -> ')})`);
          if (!isOwnerOnline() && productiveSteps > 0) {
            baseState.addOfflineAccomplishment(planGoal);
          }
        }
        if (productiveSteps > 0 && allOk) {
          proactiveConsecutiveFailures = 0;
        } else if (isAutonomousTick) {
          proactiveConsecutiveFailures = Math.min(4, proactiveConsecutiveFailures + 1);
        }
        console.log(`[Plan] 计划「${planGoal}」执行结束 (${stepLogs.join(' -> ')})`);
      } finally {
        if (activePlan === myPlan) {
          activePlan = null;
        }
      }
      if (allOk && triggerEvent?.type === 'chat' && isSessionActive() && cancelEpoch === expectedEpoch) {
        bodyLanguage?.trigger('nod');
      }
    });
  }

  async function wakeSlowPlanner(triggerEvent, { expectedEpoch = cancelEpoch } = {}) {
    if (!isSessionActive()) {
      return { ok: false, reason: restCycle.getBlockReason() || 'bot_offline' };
    }
    const myEpoch = expectedEpoch;
    const isAutonomousTick =
      triggerEvent?.type === 'proactive_idle_tick' || triggerEvent?.type === 'progress_checkin_15m';
    const isUrgent = triggerEvent?.type === 'rare_fishing_loot';
    const plannerKind = isUrgent ? 'urgent' : isAutonomousTick ? 'autonomous' : 'player';
    const now = Date.now();

    if (plannerKind === 'autonomous') {
      if (activePlannerControllers.size > 0) {
        console.log(`[Planner] 已有规划任务运行中，跳过自主唤醒 (${triggerEvent.type})`);
        return { ok: false, reason: 'planner_busy' };
      }
      if (now - lastAutonomousPlannerWakeAt < runtimeConfig.plannerCooldownMs) {
        console.log('[Planner] 自主规划冷却中，跳过本次唤醒');
        return { ok: false, reason: 'autonomous_cooldown' };
      }
      lastAutonomousPlannerWakeAt = now;
    } else if (plannerKind === 'player') {
      // 玩家显式请求绝不受自主唤醒冷却阻塞，并立即中止正在进行的自主规划
      abortActivePlanners({ onlyAutonomous: true });
      if (hasActivePlannerOfKind('player')) {
        // 中止更早轮次的玩家规划，确保最新玩家指令优先
        let abortedOlderPlayer = false;
        for (const [ctrl, meta] of [...activePlannerControllers.entries()]) {
          if (meta?.kind === 'player' && meta.epoch !== myEpoch) {
            try {
              ctrl.abort();
            } catch {
              // ignore
            }
            activePlannerControllers.delete(ctrl);
            abortedOlderPlayer = true;
          }
        }
        activePlanningCount = activePlannerControllers.size;
        if (!abortedOlderPlayer && hasActivePlannerOfKind('player')) {
          const busyMsg = '我还在思考刚才那个请求呢，稍等一下下喵~';
          safeChat(busyMsg);
          return { ok: false, reason: 'planner_busy', feedback: busyMsg };
        }
      }
      lastPlayerPlannerWakeAt = now;
    }

    const plannerController = new AbortController();
    activePlannerControllers.set(plannerController, {
      kind: plannerKind,
      epoch: myEpoch,
      startedAt: now,
    });
    activePlanningCount = activePlannerControllers.size;

    let decision = null;
    try {
      const snap = buildWorldSnapshot(bot, {
        includeEnv: true,
        ownerUsername: OWNER_USERNAME,
        baseState,
        ownerOnline: isOwnerOnline(),
        millenaireBuilder,
      });
      if (activePlan) {
        snap.activePlan = {
          goal: activePlan.goal,
          step: `${activePlan.currentIndex + 1}/${activePlan.steps.length}`,
        };
      }
      if (continuousWork) {
        snap.continuousWork = { ...continuousWork };
      }
      const cooledDown = getActiveUnreachableTargets();
      const mergedUnreachable = mergeUnreachableTargets(snap.unreachableTargets, cooledDown);
      if (mergedUnreachable.length > 0) {
        snap.unreachableTargets = mergedUnreachable;
      }
      ctx.updateSnapshot(snap);
      const enrichedTrigger =
        mergedUnreachable.length > 0
          ? {
              ...triggerEvent,
              note: `${triggerEvent.note || ''} Avoid cooled-down unreachable targets: ${mergedUnreachable
                .map((x) => {
                  const rem = x.remainingSec != null ? `,${Math.max(1, Math.ceil(x.remainingSec / 60))}m` : '';
                  return `${x.target}(${x.reason}${rem})`;
                })
                .join(', ')}.`.trim(),
            }
          : triggerEvent;
      const prompt = ctx.buildPlannerPrompt(enrichedTrigger);
      console.log(`[Planner] 唤醒慢规划层 (trigger=${triggerEvent.type}, kind=${plannerKind}, epoch=${myEpoch}, mode=${snap.companionMode})...`);
      decision = await requestSlowPlan(prompt, enrichedTrigger, ctx.latestSnapshot, {
        signal: plannerController.signal,
        requestEpoch: myEpoch,
        getCurrentEpoch: () => cancelEpoch,
      });
      if (!isSessionActive() || plannerController.signal.aborted || cancelEpoch !== myEpoch) {
        console.log('[Planner] 会话已下线、进入休息或收到中断指令，丢弃过期规划结果');
        return { ok: false, stale: true, reason: 'stale_epoch' };
      }
      if (isAutonomousTick && isAutonomousExecutionBlocked()) {
        console.log(`[Planner] Bot 当前已忙碌/离开空闲态，丢弃过期自主规划 (${triggerEvent.type})`);
        return { ok: false, stale: true, reason: 'autonomous_blocked' };
      }
      console.log(
        `[Planner] 决策完成 (backend=${decision.backend}, ${decision.latencyMs}ms): goal="${decision.goal || ''}" steps=${JSON.stringify(decision.steps)}`
      );
    } catch (err) {
      if (
        isPlannerAbortError(err) ||
        plannerController.signal.aborted ||
        !isSessionActive() ||
        cancelEpoch !== myEpoch
      ) {
        console.log('[Planner] 会话已下线、进入休息或收到中断指令，丢弃过期规划结果');
        return { ok: false, stale: true, reason: 'stale_epoch' };
      }
      console.error('[Planner] 慢规划层异常:', err.message);
      return { ok: false, reason: 'planner_error', error: err.message };
    } finally {
      activePlannerControllers.delete(plannerController);
      // 拿到规划结果后立刻解锁 activePlanningCount，避免耗时任务执行期间吞掉玩家公屏聊天！
      activePlanningCount = activePlannerControllers.size;
    }

    if (decision) {
      if (!isSessionActive() || plannerController.signal.aborted || cancelEpoch !== myEpoch) {
        console.log('[Planner] 会话已下线、进入休息或收到中断指令，丢弃过期规划结果');
        return { ok: false, stale: true, reason: 'stale_epoch' };
      }
      if (isAutonomousTick && isAutonomousExecutionBlocked()) {
        console.log(`[Planner] Bot 当前已忙碌/离开空闲态，丢弃过期自主规划 (${triggerEvent.type})`);
        return { ok: false, stale: true, reason: 'autonomous_blocked' };
      }
      dispatchPlannerDecision(decision, triggerEvent, { expectedEpoch: myEpoch }).catch((err) => {
        console.error('[Plan] 计划调度异常:', err.message);
      });
      return { ok: true, decision, epoch: myEpoch };
    }
    return { ok: false, reason: 'empty_decision' };
  }

  async function executeLocalIntent(intent, username, meta = {}) {
    if (!isSessionActive()) {
      const reason = restCycle.getBlockReason() || 'bot_offline';
      return { ok: false, reason, error: getRestBlockMessage(reason) };
    }
    const actor = username || getOnlineOwnerName() || OWNER_USERNAME;

    if (intent === 'follow_player') {
      bumpCancelEpoch();
      abortActivePlanners();
      exitGuardMode('follow_player');
      const myModeToken = bumpModeToken('follow');
      dangerPausedEpoch = -1;
      cancelActiveTask();
      if (followMacro(bot, actor, 2, {
        smoothEnabled: featureFlags.smoothFollow,
        isSmoothEnabled: () => featureFlags.smoothFollow,
      })) {
        continuousWork = { mode: 'follow', actor, modeToken: myModeToken, startedAt: Date.now() };
        safeChat('来啦，我会一直跟着你！（发 stop 或 home 结束跟随）');
        return { ok: true, mode: 'follow', modeToken: myModeToken };
      } else {
        companionActionMode = 'idle';
        safeChat('你离得有点远我看不到你呀，发个 tpwo 我直接传过去~');
        bodyLanguage?.trigger('shake');
        return { ok: false, reason: 'target_out_of_range', modeToken: myModeToken };
      }
    } else if (intent === 'stop_action') {
      bumpCancelEpoch();
      abortActivePlanners();
      voiceChatClient?.invalidatePendingTranscripts?.('stop_action');
      exitGuardMode('stop_action');
      const myModeToken = bumpModeToken('idle');
      dangerPausedEpoch = -1;
      cancelActiveTask({ pauseBuildReason: 'manual_stop' });
      safeChat('好哒，先原地停下~');
      bodyLanguage?.trigger('nod');
      return { ok: true, mode: 'idle', modeToken: myModeToken };
    } else if (intent === 'tpa_to_player') {
      if (!actor) return { ok: false, reason: 'missing_actor', error: '未找到目标玩家' };
      bumpCancelEpoch();
      abortActivePlanners();
      dangerPausedEpoch = -1;
      cancelActiveTask();
      bot.chat(`/tpa ${actor}`);
      safeChat('嗖的一下传送到你身边啦~');
      return { ok: true };
    } else if (intent === 'set_home') {
      const res = await sethomeMacro(bot, { baseState });
      if (res.ok) {
        ctx.addMemory(`已在 (${res.pos.join(',')}) 设置基地 /sethome`);
        safeChat(`好耶，把 (${res.pos.join(',')}) 设为咱们的家咯！以后你去下矿我就自己 /home 回来干活~`);
        bodyLanguage?.trigger('nod');
      }
      return { ok: Boolean(res?.ok), ...(res?.ok ? {} : { reason: res?.reason || 'sethome_failed' }) };
    } else if (intent === 'go_home') {
      bumpCancelEpoch();
      abortActivePlanners();
      voiceChatClient?.invalidatePendingTranscripts?.('go_home');
      exitGuardMode('go_home');
      bumpModeToken('idle');
      dangerPausedEpoch = -1;
      cancelActiveTask({ pauseBuildReason: 'manual_stop' });
      const res = await goHomeMacro(bot, { baseState });
      if (res.ok) {
        safeChat('嗖~回到咱们的小家啦，我先帮着打理基地！');
        return { ok: true };
      } else {
        safeChat('我还没设过家呢，在基地附近发一句「设家」我就记住位置啦~');
        bodyLanguage?.trigger('shake');
        return { ok: false, reason: res?.reason || 'no_home' };
      }
    } else if (intent === 'go_back') {
      bumpCancelEpoch();
      abortActivePlanners();
      dangerPausedEpoch = -1;
      cancelActiveTask();
      await goBackMacro(bot);
      safeChat('已经 /back 回到上一个位置啦~');
      return { ok: true };
    } else if (intent === 'pause_proactive') {
      bumpCancelEpoch();
      abortActivePlanners();
      voiceChatClient?.invalidatePendingTranscripts?.('pause_proactive');
      proactiveEnabled = false;
      pausedAtHome = true;
      exitGuardMode('pause_proactive');
      bumpModeToken('idle');
      dangerPausedEpoch = -1;
      cancelActiveTask({ pauseBuildReason: 'manual_stop' });
      if (baseState.getHome()) {
        await goHomeMacro(bot, { baseState });
        safeChat('明白，我先 /home 回基地安静挂机歇会儿，需要我时点恢复或喊「继续」喵~');
      } else {
        safeChat('明白，我先原地安静挂机不乱跑啦，需要时点恢复或喊「继续」~');
      }
      bodyLanguage?.trigger('nod');
      return { ok: true, pausedAtHome: true };
    } else if (intent === 'resume_proactive') {
      proactiveEnabled = true;
      pausedAtHome = false;
      safeChat('好耶，恢复自由活动和进度提醒模式！');
      bodyLanguage?.trigger('nod');
    } else if (intent === 'report_status') {
      safeChat(formatStatusReport());
    } else if (intent === 'deposit_chest') {
      const res = await runExclusiveTask('store', (signal) => depositMacro(bot, { radius: 24, baseState, signal }));
      if (res?.ok) {
        safeChat(`已把 ${res.deposited} 件多余物资存进共享箱子啦（工具和食物留着呢）~`);
        bodyLanguage?.trigger('nod');
      } else {
        safeChat(res?.reason === 'no_chest' ? '附近 24 格没找到共享箱子或木桶呀~' : '背包里没有多余东西需要存进箱子~');
        bodyLanguage?.trigger('shake');
      }
    } else if (intent === 'place_torch') {
      const res = await runExclusiveTask('torch', (signal) => placeTorchMacro(bot, { baseState, signal }));
      if (res?.ok) {
        safeChat('插好火把啦，亮堂多了~');
        bodyLanguage?.trigger('nod');
      } else {
        safeChat('我身上没火把也没煤和木棍呀~');
        bodyLanguage?.trigger('shake');
      }
    } else if (intent === 'toggle_guard') {
      const explicitFight = String(meta?.message || '').trim().toLowerCase() === 'fight';
      const nextGuard = explicitFight ? true : !guardMode;
      const myEpoch = bumpCancelEpoch();
      abortActivePlanners();
      dangerPausedEpoch = -1;
      guardOwner = actor;
      if (nextGuard) {
        const myModeToken = bumpModeToken('guard');
        cancelActiveTask();
        guardMode = true;
        const guardWork = { mode: 'guard', actor: guardOwner, modeToken: myModeToken, startedAt: Date.now() };
        continuousWork = guardWork;
        await equipBestArmor(bot, { preserveElytra: Boolean(elytraFlight?.getStatus?.()?.isFlying) });
        if (
          !isSessionActive() ||
          !guardMode ||
          modeToken !== myModeToken ||
          cancelEpoch !== myEpoch ||
          continuousWork !== guardWork
        ) {
          return { ok: false, reason: 'superseded', modeToken };
        }
        followMacro(bot, guardOwner, 3, {
          smoothEnabled: featureFlags.smoothFollow,
          isSmoothEnabled: () => featureFlags.smoothFollow,
        });
        safeChat('护卫战斗模式已开启！我会跟在你旁边自动迎敌（发 stop 或 home 结束）~');
        return { ok: true, mode: 'guard', guardMode: true, modeToken: myModeToken };
      } else {
        const myModeToken = exitGuardMode('manual_toggle_off');
        cancelActiveTask();
        safeChat('已关闭护卫模式~');
        bodyLanguage?.trigger('nod');
        return { ok: true, mode: 'idle', guardMode: false, modeToken: myModeToken };
      }
    } else if (intent === 'go_sleep') {
      const res = await runExclusiveTask('sleep', (signal) => sleepMacro(bot, { radius: 20, signal }));
      if (res?.ok) {
        safeChat('晚安喵~');
      } else {
        safeChat('附近没找到空床，或者现在还不能睡呢（你直接躺床就能跳过夜晚啦）~');
        bodyLanguage?.trigger('shake');
      }
    } else if (intent === 'start_fishing') {
      return startContinuousWorkMode('fish', actor);
    } else if (intent === 'mine_wood') {
      return startContinuousWorkMode('tree', actor);
    } else if (intent === 'mine_ore') {
      return startContinuousWorkMode('mine', actor);
    } else if (intent === 'give_wand') {
      if (!actor) {
        safeChat('我看不到你的玩家名呀，你在游戏里打 /wand 也能直接领营造权杖哦~');
        return;
      }
      bot.chat(`/execute as ${actor} run wand`);
      safeChat('给你递上 ✦ 千年村庄·营造权杖 ✦ 啦！右键地面预览，12秒内再右键确认开工，潜行右键打开蓝图菜单喵~');
      bodyLanguage?.trigger('nod');
    } else if (intent === 'upgrade_building') {
      safeChat('请持营造权杖右键要升级的建筑，预览后12秒内再次右键确认。');
    } else if (intent === 'pause_build') {
      const res = millenaireBuilder?.pauseBuild({ reason: 'manual' });
      if (res?.ok) {
        buildPauseReason = 'manual_stop';
        safeChat('好哒，先把建造进度保存暂停啦，喊「继续建造」就能断点续建喵~');
        bodyLanguage?.trigger('nod');
      } else {
        safeChat('目前没有正在施工的建筑哦~');
      }
    } else if (intent === 'resume_build') {
      if (!millenaireBuilder) return;
      buildPauseReason = null;
      safeChat('收到，继续刚才的断点施工喵！');
      const res = await runExclusiveTask('resume_build', (signal) =>
        millenaireBuilder.resumeBuild({ signal })
      );
      if (res && !res.ok && res.reason === 'no_paused_job') {
        safeChat('目前没有已暂停的建造任务呀~');
      }
    } else if (intent === 'cancel_build') {
      const res = await millenaireBuilder?.cancelBuild();
      safeChat(res?.message || '当前没有施工任务。');
    } else if (intent === 'gift_food') {
      if (!foodGifter) {
        safeChat('我还在准备村庄小厨房，稍等一下下喵~');
        return;
      }
      const query = meta?.query || meta?.message || '';
      const culture = meta?.culture || '';
      if (millenaireBuilder?.getStatus?.()?.building) {
        deliverFoodWithoutInterruptingBuild({ query, culture, reason: 'owner_request' });
        return;
      }
      await runExclusiveTask('gift_food', (signal) =>
        foodGifter.giftNow({
          query,
          culture,
          reason: 'owner_request',
          signal,
        })
      );
    } else if (intent === 'emote_beg') {
      bodyLanguage?.trigger('beg');
      safeChat('喵呜~ 主人摸摸头嘛 (=^･ω･^=)');
    } else if (intent === 'emote_shy') {
      bodyLanguage?.trigger('shy');
      safeChat('呜哇突然夸人家会害羞的啦喵 ⁄(⁄ ⁄•⁄ω⁄•⁄ ⁄)⁄');
    } else if (intent === 'emote_starry') {
      bodyLanguage?.trigger('starry');
      safeChat('哇啊啊星星眼模式启动 ★ω★');
    } else if (intent === 'emote_sing') {
      bodyLanguage?.trigger('sing');
      safeChat('啦啦啦~ 今天也是元气满满的一天喵 ♪');
    } else if (intent === 'emote_question') {
      bodyLanguage?.trigger('question');
      safeChat('嗯？怎么啦主人喵？');
    } else if (intent === 'emote_cry') {
      bodyLanguage?.trigger('cry');
      safeChat('呜呜呜人家好委屈喵 T_T');
    } else if (intent === 'emote_angry') {
      bodyLanguage?.trigger('angry');
      safeChat('哼！猫猫气鼓鼓啦，哄不好那种喵！');
    } else if (intent === 'look_scene') {
      const ownerPos =
        actor && bot.players?.[actor]?.entity?.position
          ? bot.players[actor].entity.position.offset(0, 1.2, 0)
          : null;
      const targetPos = ctx.latestSnapshot?.playerLookingAt?.pos || ownerPos;
      const vis = await describeSceneWithVlm(bot, {
        question: meta?.message || '看看周围',
        targetPos,
        outPath: path.join(DATA_DIR, 'last_vision.png'),
        snapshot: ctx.latestSnapshot,
      });
      if (vis.ok) {
          lastVisionAt = new Date().toISOString();
          if (vis.description) lastVisionDesc = vis.description;
        }
      safeChat(vis.description);
    } else if (intent === 'mark_landmark') {
      const lmPos =
        (actor && bot.players?.[actor]?.entity?.position) ||
        bot.entity?.position;
      const lm = structuredMemory.addLandmark(meta?.name, lmPos, 'landmark');
      if (lm) {
        safeChat(`记住啦！永久地标「${lm.name}」已登记在 (${lm.x},${lm.y},${lm.z}) 喵~`);
        bodyLanguage?.trigger('nod');
      } else {
        safeChat('告诉我这个地标想叫什么名字呀~');
      }
    } else if (intent === 'tag_chest') {
      const reg = bot.registry?.blocksByName;
      const chestIds = reg ? ['chest', 'barrel'].map((n) => reg[n]?.id).filter((id) => id !== undefined) : [];
      const nearestChest = chestIds.length ? bot.findBlock({ matching: chestIds, maxDistance: 12 }) : null;
      if (!nearestChest?.position) {
        safeChat('附近 12 格内没找到箱子或木桶呀，站到箱子旁边再叫我标记喵~');
        bodyLanguage?.trigger('shake');
      } else {
        const normalized = normalizeChestCategory(meta?.category);
        const rec = baseState.setChestCategory(nearestChest.position, normalized);
        const label = normalized ? (CHEST_CATEGORIES[normalized] || normalized) : '自动识别';
        safeChat(`记好啦！箱子 (${rec.x},${rec.y},${rec.z}) 已设为「${label}」分类箱，以后存东西优先按类放进去喵~`);
        bodyLanguage?.trigger('nod');
      }
    } else if (intent === 'gift_gear') {
      const targetPlayer = actor && actor !== bot.username ? actor : OWNER_USERNAME;
      const res = await giftMillenaireGear(bot, {
        query: meta?.query || '',
        targetName: targetPlayer,
        forBot: Boolean(meta?.forBot),
        count: Number(meta?.count || 1),
        say: safeChat,
        bodyLanguage,
        structuredMemory,
      });
      if (!res?.ok) {
        safeChat(res?.error || '装备发放失败了喵~');
        bodyLanguage?.trigger('question');
      }
      return res;
    } else if (intent === 'flee_danger') {
      if (!isSessionActive()) return { ok: false, reason: 'inactive' };
      const now = Date.now();
      if (now - lastFleeAt < 10000) return { ok: false, reason: 'flee_cooldown' };
      lastFleeAt = now;
      const wasBuilding = Boolean(millenaireBuilder?.getStatus?.()?.building);
      const reasonText = meta?.reason ? String(meta.reason) : '';
      structuredMemory.setMood('shaken', reasonText || 'encountered danger');
      const preserveManualStop = buildPauseReason === 'manual_stop' || buildPauseReason === 'rest_break';
      cancelActiveTask({ pauseBuildReason: wasBuilding && !preserveManualStop ? 'danger' : null });
      if (wasBuilding && !preserveManualStop) {
        buildPauseReason = 'danger';
        dangerPausedEpoch = cancelEpoch;
        interruptedBuildResumeAfter = now + 8000;
      }
      fleeMacro(bot, 12, { threatPos: meta?.threatPos || null });
      if (now - lastFleeLogAt >= 10000) {
        lastFleeLogAt = now;
        console.log(`[Threat] 触发保命撤离${reasonText ? `：${reasonText}` : ''}`);
        if (isOwnerOnline()) {
          safeChat(reasonText ? `好危险先撤：${reasonText}！` : '呜哇好危险，先撤一下！', { urgent: true });
        }
      }
      return { ok: true };
    }
  }

  async function exitNightHomeStandby(reason) {
    if (!nightHomeStandby) return;
    nightHomeStandby = false;
    nightSleepRetryAt = 0;
    if (!isBotConnected() || restCycle.isRestingOffline()) return;
    if (bot.isSleeping) {
      try {
        await bot.wake();
      } catch {
        // server may already wake bot at dawn
      }
    }
    if (!isSessionActive()) return;
    console.log(`[NightHome] ${reason}，自动醒来并恢复原有陪伴/杂活行为`);

    const pausedJob = millenaireBuilder?.getStatus?.()?.activeJob;
    if (
      pausedJob &&
      (pausedJob.pausedReason === 'night' || buildPauseReason === 'night') &&
      buildPauseReason !== 'manual_stop' &&
      pausedJob.pausedReason !== 'manual_stop' &&
      pausedJob.pausedReason !== 'manual' &&
      isOverworld(bot) &&
      !pausedAtHome &&
      !isSleepableNight(bot) &&
      !millenaireBuilder?.getStatus?.()?.building
    ) {
      if (isOwnerOnline()) {
        safeChat(`天亮啦喵！继续回去施工「${pausedJob.name}」~`);
      }
      scheduleSessionTimeout(() => {
        if (
          !isSessionActive() ||
          pausedAtHome ||
          isSleepableNight(bot) ||
          !isOverworld(bot) ||
          buildPauseReason === 'manual_stop'
        ) {
          return;
        }
        buildPauseReason = null;
        runExclusiveTask('resume_night_build', (signal) =>
          millenaireBuilder.resumeBuild({ signal })
        ).catch(() => {});
      }, 1200);
    }
  }

  async function triggerHumanlikeRestBreak() {
    if (!isSessionActive()) return false;
    if (!restCycle.beginRestTransition()) return false;
    try {
      console.log('[RestCycle] 连续工作已满设定时长，准备提醒主人并回家自动下线休息');
      bumpCancelEpoch();
      abortActivePlanners();
      voiceChatClient?.invalidatePendingTranscripts?.('rest_break');
      exitGuardMode('rest_break');
      bumpModeToken('idle');
      dangerPausedEpoch = -1;
      stopFollowMacro(bot);
      if (millenaireBuilder?.getStatus?.()?.building) {
        millenaireBuilder.pauseBuild({ reason: 'rest_break' });
      }
      cancelActiveTask({ preserveBuild: true, pauseBuildReason: 'rest_break' });

      const restMins = Math.max(1, Math.round(restCycle.getStatus().restDurationMinutes));
      const reminder =
        restMins === 10
          ? DEFAULT_REST_REMINDER_MESSAGE
          : `连续忙活一小时啦喵~ 主人也记得喝点水、看看远处放松一下眼睛哦！猫猫先回家休息 ${restMins} 分钟，一会儿再回来陪你~`;
      bodyLanguage?.trigger('sleepy');
      safeChat(reminder, { allowDuringRest: true });

      if (baseState.getHome() && isBotConnected()) {
        try {
          await goHomeMacro(bot, { baseState });
        } catch {
          // ignore home teleport error before offline rest
        }
      }
      if (sessionEnded || !isBotConnected()) {
        return true;
      }

      // 留出 1.5s 让聊天消息与 /home 传送在服务端完成同步
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (sessionEnded || !isBotConnected()) {
        return true;
      }

      const restInfo = restCycle.enterRest();
      const mins = Math.round(restInfo.restDurationMs / 60000);
      console.log(
        `[RestCycle] 进入离线休息 ${mins} 分钟（预计 ${new Date(restInfo.restUntil).toLocaleTimeString()} 自动重新上线）`
      );
      cleanupSessionModules({ pauseBuildReason: 'rest_break' });
      try {
        if (typeof bot.quit === 'function') {
          bot.quit('rest_break');
        } else if (typeof bot.end === 'function') {
          bot.end('rest_break');
        }
      } catch {
        // ignore disconnect error
      }
      scheduleReconnect(restInfo.restDurationMs, 'rest_break_complete');
      return true;
    } catch (err) {
      console.warn('[RestCycle] 触发自动休息异常:', err?.message || err);
      if (!sessionEnded && restCycle.isTransitioningToRest() && !restCycle.isResting()) {
        restCycle.abortRestTransition();
      }
      return false;
    }
  }

  async function checkNightHomeState() {
    if (!isSessionActive() || (bot.health ?? 0) <= 0) return;
    if (isNonOverworldDimension(bot)) {
      if (nightHomeStandby) {
        await exitNightHomeStandby('已离开主世界');
      }
      return;
    }
    if (nightHomeBusy) return;

    const ownerNowOnline = isOwnerOnline();
    const sleepable = isSleepableNight(bot);
    const buildStatus = millenaireBuilder?.getStatus?.();
    const isBuildingNow = Boolean(buildStatus?.building);
    const hasNightPausedBuild = buildStatus?.activeJob?.pausedReason === 'night';
    const shouldSleepNow =
      featureFlags.autoNightHome &&
      sleepable &&
      !pausedAtHome &&
      (!ownerNowOnline || isBuildingNow || hasNightPausedBuild);

    if (!shouldSleepNow) {
      if (nightHomeStandby) {
        const reason = !sleepable
          ? '天亮啦'
          : !featureFlags.autoNightHome
            ? '已关闭夜间自动回家开关'
            : pausedAtHome
              ? '已切换到手动暂停'
              : '主人已上线';
        await exitNightHomeStandby(reason);
      }
      return;
    }

    const cycleKey = getNightCycleKey(bot);
    nightHomeStandby = true;

    if (nightHomeTriggeredKey !== cycleKey || isBuildingNow) {
      nightHomeTriggeredKey = cycleKey;
      nightHomeBusy = true;
      try {
        bumpCancelEpoch();
        abortActivePlanners();
        guardMode = false;
        if (isBuildingNow) {
          buildPauseReason = 'night';
          millenaireBuilder.pauseBuild({ reason: 'night' });
          if (ownerNowOnline) {
            safeChat('天黑啦喵！先把施工进度存好回床休息，等你也上床睡觉或天亮后我再继续盖~');
          }
        }
        cancelActiveTask({ preserveBuild: true, pauseBuildReason: isBuildingNow ? 'night' : null });
        if (baseState.getHome()) {
          console.log('[NightHome] 入夜，暂停施工/杂活并 /home 回家准备睡觉');
          await goHomeMacro(bot, { baseState });
        } else {
          console.log('[NightHome] 入夜（未设家），就地找床睡觉或安全待机');
        }
        if (
          !isSessionActive() ||
          !nightHomeStandby ||
          !isSleepableNight(bot) ||
          !featureFlags.autoNightHome ||
          pausedAtHome ||
          (isOwnerOnline() && !millenaireBuilder?.getStatus?.()?.activeJob)
        ) {
          return;
        }
        const sleepRes = await runExclusiveTask('night_sleep', (signal) =>
          sleepMacro(bot, { radius: 24, signal })
        );
        if (sleepRes?.ok) {
          console.log('[NightHome] 已成功上床睡觉，等待天亮继续');
        } else {
          nightSleepRetryAt = Date.now() + 30000;
          console.log(`[NightHome] 暂未能入睡 (${sleepRes?.reason || 'no_bed'})，安全待机并将按冷却重试`);
        }
      } finally {
        nightHomeBusy = false;
      }
      return;
    }

    if (!bot.isSleeping && !isBusy && Date.now() >= nightSleepRetryAt) {
      nightSleepRetryAt = Date.now() + 30000;
      nightHomeBusy = true;
      try {
        const sleepRes = await runExclusiveTask('night_sleep', (signal) =>
          sleepMacro(bot, { radius: 24, signal })
        );
        if (sleepRes?.ok) {
          console.log('[NightHome] 重试找床成功，已躺上床睡觉');
        }
      } finally {
        nightHomeBusy = false;
      }
    }
  }

  /** 轻量巡检周围基地设施：自动发现玩家放置的共享箱子 + 首次建家自动 /sethome */
  async function checkBaseAndSharedChests() {
    if (!isSessionActive()) return;
    try {
      const reg = bot.registry?.blocksByName;
      if (!reg) return;
      const needAutoSethome = Boolean(featureFlags.autoSethome && !baseState.getHome());
      const sharedChestsActive = isSharedChestsEnabled();
      const chestIds = (sharedChestsActive || needAutoSethome)
        ? ['chest', 'barrel'].map((n) => reg[n]?.id).filter((id) => id !== undefined)
        : [];
      const chests = chestIds.length
        ? bot.findBlocks({ matching: chestIds, maxDistance: 18, count: 6 })
        : [];

      if (sharedChestsActive) {
        let foundBrandNewChest = false;
        for (const cp of chests) {
          if (millenaireBuilder?.isTempChestPos?.(cp)) continue;
          const isNew =
            typeof baseState.touchSharedChestDiscovery === 'function'
              ? baseState.touchSharedChestDiscovery(cp)
              : baseState.upsertSharedChest(cp, null, { preserveSyncAt: true });
          if (isNew) {
            foundBrandNewChest = true;
          }
        }

        if (foundBrandNewChest && isOwnerOnline() && Date.now() - lastChestNoticeAt > 120000) {
          lastChestNoticeAt = Date.now();
          ctx.addMemory(`已发现玩家放置的共享箱子（当前共 ${baseState.getSharedChests().length} 处）`);
          safeChat('看到你放箱子啦！以后咱俩共享用，我采到的物资都会收进去，缺合成材料也自己从里面拿喵~');
        }
      }

      // 如果还没设过家，且周围已经出现了床，或同时出现了箱子 + 工作台/熔炉 -> 自动设家！
      if (needAutoSethome) {
        const bedIds = Object.values(reg)
          .filter((b) => b && typeof b.name === 'string' && b.name.endsWith('_bed') && Number.isInteger(b.id))
          .map((b) => b.id);
        const hasBed = Boolean(bedIds.length && bot.findBlock({ matching: bedIds, maxDistance: 16 }));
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
    if (proactiveTimerId) {
      clearInterval(proactiveTimerId);
      proactiveTimerId = null;
    }
    if (progressTimerId) {
      clearInterval(progressTimerId);
      progressTimerId = null;
    }
    if (!isSessionActive()) return;

    const taskMs = Math.max(60000, Number(runtimeConfig.proactiveIntervalMs) || 360000);
    const checkinMs = Math.max(60000, Number(runtimeConfig.progressCheckinIntervalMs) || 900000);

    proactiveTimerId = setInterval(async () => {
      try {
        if (!isSessionActive()) return;
        if (!proactiveEnabled) return;
        if (nightHomeStandby || bot.isSleeping) return;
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

        if (guardMode || continuousWork) return;
        if (activePlan || isBusy || activePlanningCount > 0 || bot.pathfinder.isMoving()) {
          if (activePlan) {
            console.log(
              `[Proactive] 当前正在执行计划「${activePlan.goal}」(步骤 ${activePlan.currentIndex + 1}/${activePlan.steps.length})，继续实施，跳过重规划`
            );
          }
          return;
        }
        if (ownerNowOnline && Date.now() - lastPlayerChatAt < 30000) return;

        // 0ms 本地快捷巡检：在 home_keeping / owner_offline_chore 场景下，若有成熟农田或背包>=60%满，直接本地执行，不消耗慢规划 LLM 额度
        const quickSnap = buildWorldSnapshot(bot, {
          includeEnv: true,
          ownerUsername: OWNER_USERNAME,
          baseState,
          ownerOnline: ownerNowOnline,
          millenaireBuilder,
        });
        const isRoutineChoreMode =
          quickSnap.companionMode === 'home_keeping' || quickSnap.companionMode === 'owner_offline_chore';
        if (isRoutineChoreMode) {
          const matureCrops = Number(quickSnap.env?.matureCropCount ?? 0);
          const freeSlots = Number(quickSnap.freeSlots ?? 36);
          const invFillRatio = (36 - freeSlots) / 36;
          const hasSharedChests = baseState.getSharedChests().length > 0;

          if (matureCrops > 0 && !isTargetUnreachable('farm')) {
            console.log(`[Proactive:Local] 检测到 ${matureCrops} 株成熟庄稼，0ms 本地执行收割+整理（免唤醒 LLM）`);
            await runExclusiveTask('local_chore:farm_store', async (signal) => {
              if (!isSessionActive() || signal.aborted) return;
              const farmRes = await runFarmingChore(bot, { radius: 24, maxCrops: 16, signal });
              if (!isSessionActive() || signal.aborted) return;
              if (farmRes && farmRes.ok === false) {
                markTargetUnreachable('farm', farmRes.reason || 'failed');
                return;
              }
              proactiveConsecutiveFailures = 0;
              let storeRes = null;
              if (hasSharedChests && isSharedChestsEnabled() && !isTargetUnreachable('store')) {
                storeRes = await depositMacro(bot, { radius: 24, baseState, signal }).catch(() => null);
              }
              const storedCount = Number(storeRes?.storedCount ?? storeRes?.deposited ?? 0);
              const didStore = Boolean(storeRes?.ok && storedCount > 0);
              if (!ownerNowOnline && isSessionActive()) {
                baseState.addOfflineAccomplishment(didStore ? '收割成熟农田并整理入箱' : '收割成熟农田');
              }
            });
            return;
          }

          if (invFillRatio >= 0.6 && hasSharedChests && !isTargetUnreachable('store')) {
            console.log(`[Proactive:Local] 背包占用 ${Math.round(invFillRatio * 100)}%，0ms 本地整理存箱（免唤醒 LLM）`);
            await runExclusiveTask('local_chore:store', async (signal) => {
              if (!isSessionActive() || signal.aborted) return;
              const storeRes = await depositMacro(bot, { radius: 24, baseState, signal });
              if (!isSessionActive() || signal.aborted) return;
              if (storeRes?.ok) {
                proactiveConsecutiveFailures = 0;
                if (!ownerNowOnline) {
                  baseState.addOfflineAccomplishment('整理多余物资存入共享箱');
                }
              } else if (storeRes?.reason === 'no_chest' || storeRes?.reason === 'nothing_to_store') {
                markTargetUnreachable('store', storeRes.reason);
              }
            });
            return;
          }
        }

        // 慢规划 LLM 冷却与失败退避：在线至少 6 分钟，离线留守至少 10 分钟，每次连续空/失败计划 +4 分钟（上限 20 分钟）
        const baseLlmCooldownMs = ownerNowOnline
          ? Math.max(360000, taskMs)
          : Math.max(600000, taskMs);
        const backoffMs = Math.min(1200000, baseLlmCooldownMs + proactiveConsecutiveFailures * 240000);
        if (lastProactiveLlmAt > 0 && Date.now() - lastProactiveLlmAt < backoffMs) {
          return;
        }
        lastProactiveLlmAt = Date.now();

        await wakeSlowPlanner({
          type: 'proactive_idle_tick',
          note: ownerNowOnline
            ? 'Plan 1-4 coherent survival steps (or home-keeping chores if player is away mining, or gift a craftable 1.21 item).'
            : 'Owner logged off temporarily; quietly tend the base (mine wood/farm/fish/smelt/store into shared chests) with say="".',
        });
      } catch (err) {
        console.warn('[Proactive] 巡检定时器异常:', err.message);
      }
    }, Math.min(taskMs, 120000));

    progressTimerId = setInterval(async () => {
      try {
        if (!isSessionActive()) return;
        if (!proactiveEnabled || !featureFlags.guide121Enabled) return;
        if (nightHomeStandby || pausedAtHome || bot.isSleeping) return;
        if (!isOwnerOnline()) return;
        if (guardMode || continuousWork) return;
        if (
          activePlan ||
          isBusy ||
          activePlanningCount > 0 ||
          millenaireBuilder?.getStatus?.()?.building ||
          bot.pathfinder?.isMoving?.()
        ) {
          return;
        }
        await wakeSlowPlanner({
          type: 'progress_checkin_15m',
          note: 'Share 1 fresh 1.21.11 tip from guide121 (set tipId). If canCraftNow=true and player is nearby, offer or craft+give it!',
        });
      } catch (err) {
        console.warn('[Proactive] 进度科普定时器异常:', err.message);
      }
    }, checkinMs);
  }

  function buildPanelState() {
    const snap = buildWorldSnapshot(bot, {
      includeEnv: false,
      ownerUsername: OWNER_USERNAME,
      baseState,
      ownerOnline: isOwnerOnline(),
      millenaireBuilder,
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
      connected: isSessionActive(),
      username: bot.username,
      version: bot.version || process.env.MC_VERSION || '1.21.11',
      ownerUsername: OWNER_USERNAME || getOnlineOwnerName() || '',
      ownerOnline: isOwnerOnline(),
      hasOwnerJoinedThisSession,
      companionMode: pausedAtHome
        ? 'paused_at_home'
        : nightHomeStandby
          ? 'night_standby'
          : !hasOwnerJoinedThisSession
            ? 'waiting_first_join'
            : snap.companionMode,
      proactiveEnabled,
      pausedAtHome,
      guardMode,
      companionActionMode,
      modeToken,
      commandEpoch: cancelEpoch,
      continuousWork: continuousWork?.targetStack ? { ...continuousWork } : null,
      isBusy,
      isPlanning: activePlanningCount > 0,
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
      voice: voiceChatClient
        ? voiceChatClient.getStatus()
        : {
            enabled: featureFlags.voiceChat,
            connected: false,
            handshakeStage: 'offline',
            serverPort: null,
            hearDistance: runtimeConfig.voiceHearDistance,
            speaking: false,
            lastTranscript: null,
            lastTranscriptAt: null,
            lastSpokenAt: null,
            recentTranscripts: [],
            error: null,
            tts: getPublicTtsStatus(getLiveTtsConfig()),
          },
      tts: getPublicTtsStatus(getLiveTtsConfig()),
      village: millenaireBuilder
        ? millenaireBuilder.getStatus()
        : { building: false, paused: false, activeJob: null, buildings: [] },
      opKit: {
        enabled: featureFlags.opSelfKit && isOpSelfKitEnabled(),
        ironKitUnlocked: baseState.isIronKitUnlocked(),
        warehouseIron: computeWarehouseIronCount(baseState, bot),
        threshold: getIronUpgradeThreshold(),
        protectedItems: (bot.inventory?.items() ?? []).filter((it) =>
          isProtectedPersonalGear(it, { ironKitUnlocked: baseState.isIronKitUnlocked() })
        ).length,
      },
      structuredMemory: structuredMemory.getStateForPanel(),
      lastVisionAt,
      lastVisionDesc,
      runtimeConfig: {
        ...runtimeConfig,
        tts: getPublicTtsStatus(getLiveTtsConfig()),
      },
      featureFlags: { ...featureFlags },
    };
  }

  const sessionApi = {
    isSessionActive,
    getState: buildPanelState,
    getCatalog: () => (millenaireBuilder ? millenaireBuilder.getCatalogSummaries() : []),
    getPreviewBlocks: async (opts) => (millenaireBuilder ? await millenaireBuilder.getPreviewBlocks(opts) : null),
    handleWandAction: async (payload = {}) => {
      const action = String(payload.action || '').trim().toLowerCase();
      if (action !== 'status' && !isSessionActive()) {
        const reason = restCycle.getBlockReason() || 'bot_offline';
        return { ok: false, reason, error: getRestBlockMessage(reason) };
      }
      const player = payload.player || getOnlineOwnerName() || OWNER_USERNAME;
      if (action === 'give_wand') {
        if (!player || !bot?.entity) return { ok: false, message: 'Bot 或玩家不在线' };
        const id = payload.blueprintId;
        if (!millenaireBuilder?.getCatalogSummaries().some(bp => bp.id === id) || !/^[\w.-]+$/.test(id)) {
          return { ok: false, message: '请选择有效的蓝图。' };
        }
        bot.chat(`/execute as ${player} run wand ${id}`);
        return { ok: true, message: '请持权杖右键空地新建或右键建筑升级，预览后12秒内再次右键确认。' };
      }

      if (action === 'gift_food') {
        if (!bot?.entity) return { ok: false, error: 'Bot 未上线' };
        if (!foodGifter) return { ok: false, error: '美食投喂模块尚未就绪' };
        const query = payload.dish || payload.food || payload.query || '';
        const culture = payload.culture || '';
        if (millenaireBuilder?.getStatus?.()?.building) {
          const res = deliverFoodWithoutInterruptingBuild({ query, culture, reason: 'owner_request' });
          return { ok: true, message: res.ok ? '猫猫正在盖房子，先把千年特色美食直接端到你背包里啦喵~' : '目前无法送达美食。' };
        }
        runExclusiveTask('wand_gift_food', (signal) =>
          foodGifter.giftNow({ query, culture, reason: 'owner_request', signal })
        ).catch((err) => {
          console.warn('[Wand] gift_food 异步任务异常:', err?.message || err);
        });
        return { ok: true, message: '猫猫正在挑选一道千年村庄特色美食并亲自送到你身边喵~' };
      }

      if (!millenaireBuilder) {
        return { ok: false, error: 'MillenaireBuilder not initialized' };
      }

      if (action === 'status') {
        const st = millenaireBuilder.getStatus();
        const msg = st.activeJob
          ? `施工中「${st.activeJob.name}」Lv.${st.activeJob.level} (${st.activeJob.placed}/${st.activeJob.total}, ${st.paused ? '已暂停' : st.activeJob.phase}) | 已建成 ${st.buildings.length} 座`
          : `当前空闲，村庄已建成 ${st.buildings.length} 座建筑`;
        return { ok: true, status: st, message: msg };
      }

      if (action === 'pause_resume_build' || action === 'toggle_pause') {
        const st = millenaireBuilder.getStatus();
        if (st.paused && st.activeJob) {
          buildPauseReason = null;
          runExclusiveTask('wand_resume', (signal) => millenaireBuilder.resumeBuild({ signal })).catch((err) => {
            console.warn('[Wand] resumeBuild 异步任务异常:', err?.message || err);
          });
          return { ok: true, message: `已恢复建造「${st.activeJob.name}」！` };
        }
        const r = millenaireBuilder.pauseBuild({ reason: 'manual' });
        if (r.ok) buildPauseReason = 'manual_stop';
        return r.ok
          ? { ok: true, message: '已暂停当前施工并保留断点进度。' }
          : { ok: false, message: '目前没有正在施工的建筑。' };
      }

      if (action === 'cancel_build' || action === 'stop') {
        return millenaireBuilder.cancelBuild();
      }

      if (action === 'demolish_building') return millenaireBuilder.removeBuilding(payload);
      if (action === 'demolition_receipt') return millenaireBuilder.confirmDemolition(payload);
      if (action === 'crate_receipt') return millenaireBuilder.confirmChestCleanup(payload);
      if (['build_new', 'build_marvel', 'upgrade_building'].includes(action)) {
        const { previewOnly, ...request } = payload;
        if (previewOnly === true) return millenaireBuilder.registerPreview(request);
        const accepted = await millenaireBuilder.startBuild(request);
        if (accepted.ok) {
          buildPauseReason = null;
          runExclusiveTask('wand_build', signal => millenaireBuilder.resumeBuild({ signal }))
            .catch(err => safeChat(`施工中断，已保留断点：${err.message}`));
        }
        return accepted;
      }

      return { ok: false, error: `Unknown wand action: ${action}` };
    },
    testVoice: async ({ text, moodStyle, speak = true } = {}) => {
      const liveTtsCfg = getLiveTtsConfig();
      if (!isTtsEnabled(liveTtsCfg)) {
        return {
          ok: false,
          pcmSamples: 0,
          reason: 'tts_disabled',
          message: 'TTS 语音输出当前已关闭；可在 .env 或控制面板填写自定义 TTS 接口并开启 TTS 开关后试听。',
          voiceStatus: voiceChatClient ? voiceChatClient.getStatus() : null,
        };
      }
      const sampleText = String(text || '喵呜~ 语音与简单语音链路测试一切正常哟！').trim();
      try {
        const ttsRes = await synthesizeTtsPcm48k(sampleText, {
          moodStyle: moodStyle || structuredMemory.getMood().ttsStyle,
          configOverride: liveTtsCfg,
        });
        if (!ttsRes.ok || !ttsRes.pcm?.length) {
          return {
            ok: false,
            pcmSamples: 0,
            reason: ttsRes.reason || 'tts_failed',
            voiceStatus: voiceChatClient ? voiceChatClient.getStatus() : null,
            error: ttsRes.reason || 'TTS synthesis failed',
          };
        }
        let speakRes = null;
        if (speak && voiceChatClient?.getStatus?.()?.connected) {
          speakRes = await voiceChatClient.speakText(sampleText, { urgent: false, moodStyle });
        }
        return {
          ok: true,
          provider: ttsRes.provider,
          pcmSamples: ttsRes.pcm.length,
          speakResult: speakRes,
          voiceStatus: voiceChatClient ? voiceChatClient.getStatus() : null,
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          pcmSamples: 0,
          voiceStatus: voiceChatClient ? voiceChatClient.getStatus() : null,
          error: err.message,
        };
      }
    },
    captureVision: async ({ question = '看看周围', targetPos = null, describe = true } = {}) => {
      if (!isSessionActive()) {
        return { ok: false, error: 'Bot 当前离线或正在休息中' };
      }
      const outPath = path.join(DATA_DIR, 'last_vision.png');
      if (describe === false) {
        const ren = await renderFirstPersonPng(bot, { targetPos, outPath });
        if (ren.ok) lastVisionAt = new Date().toISOString();
        return {
          ok: ren.ok,
          imagePath: ren.path || outPath,
          description: null,
          renderMs: ren.renderMs || 0,
          width: ren.width || 640,
          height: ren.height || 360,
        };
      }
      const vis = await describeSceneWithVlm(bot, {
        question,
        targetPos,
        outPath,
        snapshot: ctx.latestSnapshot,
      });
      if (vis.ok && isSessionActive()) {
        lastVisionAt = new Date().toISOString();
        if (vis.description) lastVisionDesc = vis.description;
      }
      return vis;
    },
    pauseAtHome: async () => {
      const res = await dispatchPlayerCommand({
        username: OWNER_USERNAME,
        intent: 'pause_proactive',
        source: 'panel',
      });
      return { ...res, state: buildPanelState() };
    },
    resume: async () => {
      const res = await dispatchPlayerCommand({
        username: OWNER_USERNAME,
        intent: 'resume_proactive',
        source: 'panel',
      });
      return { ...res, state: buildPanelState() };
    },
    quickCmd: async (intent) => {
      const res = await dispatchPlayerCommand({
        username: getOnlineOwnerName() || OWNER_USERNAME,
        intent,
        source: 'panel',
      });
      return { ...res, state: buildPanelState() };
    },
    triggerEmote: (emoteId, opts) => (isSessionActive() ? bodyLanguage?.trigger?.(emoteId, opts) : false),
    panelChat: async (message) => {
      if (!isSessionActive()) {
        const reason = restCycle.getBlockReason() || 'bot_offline';
        return { ok: false, reason, error: getRestBlockMessage(reason), state: buildPanelState() };
      }
      const clean = String(message || '').trim();
      if (!clean) return { ok: false, reason: 'empty_message', error: 'Empty message', state: buildPanelState() };
      const sender =
        OWNER_USERNAME && OWNER_USERNAME !== 'YourMainMCName' ? OWNER_USERNAME : '主人';
      const res = await dispatchPlayerCommand({ username: sender, message: clean, source: 'panel' });
      return { ...res, state: buildPanelState() };
    },
    setChestCategory: (pos, category) => {
      if (!pos || !Number.isFinite(Number(pos.x)) || !Number.isFinite(Number(pos.y)) || !Number.isFinite(Number(pos.z))) {
        return { ok: false, error: 'Invalid chest coordinates' };
      }
      const rec = baseState.setChestCategory(
        { x: Number(pos.x), y: Number(pos.y), z: Number(pos.z) },
        category
      );
      return { ok: Boolean(rec), chest: rec, state: buildPanelState() };
    },
    giftMillGear: async ({ query = '', forBot = false, count = 1 } = {}) => {
      if (!isSessionActive()) {
        return { ok: false, error: 'Bot 当前离线或正在休息中', state: buildPanelState() };
      }
      const res = await giftMillenaireGear(bot, {
        query,
        targetName: getOnlineOwnerName() || OWNER_USERNAME,
        forBot: Boolean(forBot),
        count,
        say: safeChat,
        bodyLanguage,
        structuredMemory,
      });
      return { ...res, state: buildPanelState() };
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
      if (Number.isFinite(Number(patch.voiceHearDistance))) {
        runtimeConfig.voiceHearDistance = Math.max(2, Math.min(64, Number(patch.voiceHearDistance)));
      }
      if (Number.isFinite(Number(patch.buildStepDelayMs))) {
        runtimeConfig.buildStepDelayMs = Math.max(0, Math.min(2000, Number(patch.buildStepDelayMs)));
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
        if ('AUTO_NIGHT_HOME' in patch.envPatch && !(patch.features && 'autoNightHome' in patch.features)) {
          featureFlags.autoNightHome = isEnvFlagEnabled('AUTO_NIGHT_HOME', true);
        }
        if ('BODY_LANGUAGE' in patch.envPatch && !(patch.features && 'bodyLanguage' in patch.features)) {
          featureFlags.bodyLanguage = isEnvFlagEnabled('BODY_LANGUAGE', true);
        }
        if ('EVENT_CHATTER' in patch.envPatch && !(patch.features && 'eventChatter' in patch.features)) {
          featureFlags.eventChatter = isEnvFlagEnabled('EVENT_CHATTER', true);
        }
        if ('SMOOTH_FOLLOW' in patch.envPatch && !(patch.features && 'smoothFollow' in patch.features)) {
          featureFlags.smoothFollow = isEnvFlagEnabled('SMOOTH_FOLLOW', true);
        }
        if ('VOICE_ENABLED' in patch.envPatch && !(patch.features && 'voiceChat' in patch.features)) {
          featureFlags.voiceChat = isEnvFlagEnabled('VOICE_ENABLED', true);
        }
        if ('TTS_ENABLED' in patch.envPatch && !(patch.features && 'ttsOutput' in patch.features)) {
          featureFlags.ttsOutput = isEnvFlagEnabled('TTS_ENABLED', false);
        }
        if (
          'TTS_PROVIDER' in patch.envPatch ||
          'TTS_BASE_URL' in patch.envPatch ||
          'TTS_API_KEY' in patch.envPatch ||
          'TTS_MODEL' in patch.envPatch ||
          'TTS_VOICE' in patch.envPatch ||
          'TTS_FORMAT' in patch.envPatch ||
          'TTS_SAMPLE_RATE' in patch.envPatch ||
          'TTS_TIMEOUT_MS' in patch.envPatch ||
          'TTS_EXTRA_HEADERS_JSON' in patch.envPatch
        ) {
          const envTts = getTtsConfig();
          runtimeConfig.tts = {
            ...runtimeConfig.tts,
            provider: envTts.provider,
            baseUrl: envTts.baseUrl,
            apiKey: envTts.apiKey,
            model: envTts.model,
            voice: envTts.voice,
            format: envTts.format,
            sampleRate: envTts.sampleRate,
            timeoutMs: envTts.timeoutMs,
            extraHeadersJson: envTts.extraHeadersJson,
          };
        }
        if ('OP_SELF_KIT' in patch.envPatch && !(patch.features && 'opSelfKit' in patch.features)) {
          featureFlags.opSelfKit = isEnvFlagEnabled('OP_SELF_KIT', true);
        }
        if ('MINING_PARTNER' in patch.envPatch && !(patch.features && 'miningPartner' in patch.features)) {
          featureFlags.miningPartner = isEnvFlagEnabled('MINING_PARTNER', true);
        }
        if ('MILLENAIRE_FOOD_GIFT' in patch.envPatch && !(patch.features && 'millenaireFoodGift' in patch.features)) {
          featureFlags.millenaireFoodGift = isEnvFlagEnabled('MILLENAIRE_FOOD_GIFT', true);
        }
        if ('SHARED_CHESTS_ENABLED' in patch.envPatch && !(patch.features && 'sharedChestEnabled' in patch.features)) {
          featureFlags.sharedChestEnabled = isEnvFlagEnabled('SHARED_CHESTS_ENABLED', true);
        }
      }
      const ttsPatch = patch.ttsConfig || patch.tts;
      if (ttsPatch && typeof ttsPatch === 'object') {
        if ('enabled' in ttsPatch) {
          featureFlags.ttsOutput = Boolean(ttsPatch.enabled);
        }
        const merged = getTtsConfig({
          ...runtimeConfig.tts,
          ...(ttsPatch.provider !== undefined ? { provider: ttsPatch.provider } : {}),
          ...(ttsPatch.baseUrl !== undefined ? { baseUrl: ttsPatch.baseUrl } : {}),
          ...(ttsPatch.model !== undefined ? { model: ttsPatch.model } : {}),
          ...(ttsPatch.voice !== undefined ? { voice: ttsPatch.voice } : {}),
          ...(ttsPatch.format !== undefined ? { format: ttsPatch.format } : {}),
          ...(ttsPatch.sampleRate !== undefined ? { sampleRate: ttsPatch.sampleRate } : {}),
          ...(ttsPatch.timeoutMs !== undefined ? { timeoutMs: ttsPatch.timeoutMs } : {}),
          ...(ttsPatch.extraHeadersJson !== undefined ? { extraHeadersJson: ttsPatch.extraHeadersJson } : {}),
          ...(typeof ttsPatch.apiKey === 'string' && ttsPatch.apiKey.trim() !== ''
            ? { apiKey: ttsPatch.apiKey.trim() }
            : {}),
          ...(ttsPatch.clearApiKey === true || ttsPatch.clear_ttsApiKey === true ? { apiKey: '' } : {}),
        });
        runtimeConfig.tts = {
          provider: merged.provider,
          baseUrl: merged.baseUrl,
          apiKey: merged.apiKey,
          model: merged.model,
          voice: merged.voice,
          format: merged.format,
          sampleRate: merged.sampleRate,
          timeoutMs: merged.timeoutMs,
          extraHeadersJson: merged.extraHeadersJson,
        };
      }
      if (timerChanged && isSessionActive()) {
        rescheduleProactiveTimers();
        console.log(
          `[Panel] 已热更新巡检周期：杂活=${runtimeConfig.proactiveIntervalMs / 60000}分钟，进度建议=${runtimeConfig.progressCheckinIntervalMs / 60000}分钟`
        );
      }
      return buildPanelState();
    },
    shutdown: () => {
      cleanupSessionModules();
    },
  };
  activeSessionApi = sessionApi;

  bot.once('spawn', async () => {
    if (sessionEnded || !isBotConnected()) return;
    hasSpawned = true;
    consecutiveReconnectFailures = 0;
    restCycle.markSessionOnline();
    patchBotDigTimeFor121(bot);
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

    if (featureFlags.autoArmorEquip) await equipBestArmor(bot, { preserveElytra: Boolean(elytraFlight?.getStatus?.()?.isFlying) });
    if (sessionEnded || !isBotConnected()) return;
    // 初始化寻路快失败上限 & 给 mineflayer-pvp 注入安全寻路配置（防拆家/搭土塔）
    bot.pathfinder.thinkTimeout = 1500;
    bot.pathfinder.searchRadius = 48;
    if (bot.pvp) {
      bot.pvp.movements = buildSafeMovements(bot, { allowClearFoliage: true, canOpenDoors: true });
    }
    if (bot.movement?.goals?.Default) {
      try {
        bot.movement.setGoal(bot.movement.goals.Default);
      } catch {
        // ignore
      }
    }
    schedulePhysicsScaleFix('spawn');

    bodyLanguage?.stop();
    bodyLanguage = attachBodyLanguage(bot, {
      ownerUsername: OWNER_USERNAME,
      isEnabled: () => featureFlags.bodyLanguage,
      isBusy: () =>
        isBusy ||
        activePlanningCount > 0 ||
        Boolean(activePlan) ||
        guardMode ||
        nightHomeStandby ||
        isFollowActive(bot) ||
        Boolean(millenaireBuilder?.getStatus?.()?.building),
      getLastPlayerChatAt: () => lastPlayerChatAt,
      getOwnerName: () => getOnlineOwnerName() || OWNER_USERNAME,
    });

    eventChatter?.stop();
    eventChatter = attachEventChatter(bot, {
      ownerUsername: OWNER_USERNAME,
      isEnabled: () => featureFlags.eventChatter,
      isOwnerOnline,
      isNightStandby: () => nightHomeStandby,
      isPausedAtHome: () => pausedAtHome,
      getLastFleeAt: () => lastFleeAt,
      getOwnerName: () => getOnlineOwnerName() || OWNER_USERNAME,
      say: safeChat,
    });

    foodGifter = attachFoodGifter(bot, {
      isEnabled: () => featureFlags.millenaireFoodGift,
      isBusy: () =>
        isBusy ||
        activePlanningCount > 0 ||
        Boolean(activePlan) ||
        nightHomeStandby ||
        Boolean(millenaireBuilder?.getStatus?.()?.building),
      getOwnerEntity: () => {
        const name = getOnlineOwnerName() || OWNER_USERNAME;
        if (!name || name === 'YourMainMCName') {
          return Object.values(bot.players ?? {}).find((p) => p?.username !== bot.username && p?.entity)?.entity || null;
        }
        return bot.players?.[name]?.entity || null;
      },
      getOwnerName: () => getOnlineOwnerName() || OWNER_USERNAME,
      say: safeChat,
      bodyLanguage,
      structuredMemory,
    });

    if (sessionEnded || !isBotConnected()) return;
    millenaireBuilder = createMillenaireBuilder({
      buildingsPath,
      bot,
      baseState,
      structuredMemory,
      say: safeChat,
      bodyLanguage,
      getStepDelayMs: () => runtimeConfig.buildStepDelayMs,
      onRegionChange: (spec, finishedJobId) => {
        if (spec) registerProtectedRegionInPaper(spec);
        if (finishedJobId && isSessionActive()) bot.chat(`/millprotect remove site-${finishedJobId}`);
      },
      onBuildComplete: ({ blueprint, building }) => {
        if (!isSessionActive()) return;
        if (building) {
          registerShopBuildingInPaper(building, 'world');
        }
        if (!featureFlags.millenaireFoodGift || !foodGifter) return;
        scheduleSessionTimeout(() => {
          if (!isSessionActive() || !isOwnerOnline()) return;
          foodGifter?.triggerHousewarmingGift(blueprint?.culture || '', blueprint?.name || '')?.catch?.(() => {});
        }, 1200);
      },
    });
    if (sessionEnded || !isBotConnected()) return;
    bot.isTempChestPos = millenaireBuilder.isTempChestPos;
    ctx.setMillenaireBuilder(millenaireBuilder);

    miningPartner?.stop();
    miningPartner = attachMiningPartner(bot, {
      isEnabled: () => featureFlags.miningPartner,
      isFollowing: () => guardMode || isFollowActive(bot),
      say: (msg) => safeChat(msg),
      getOwnerEntity: () => {
        const name = getOnlineOwnerName() || OWNER_USERNAME;
        if (!name || name === 'YourMainMCName') {
          return Object.values(bot.players ?? {}).find((p) => p?.username !== bot.username && p?.entity)?.entity || null;
        }
        return bot.players?.[name]?.entity || null;
      },
    });

    voiceChatClient?.stop();
    voiceChatClient = attachVoiceChatClient(bot, {
      ownerUsername: OWNER_USERNAME,
      isEnabled: () => featureFlags.voiceChat,
      getHearDistance: () => runtimeConfig.voiceHearDistance,
      getSpeakDistance: () => Number(process.env.VOICE_SPEAK_MAX_DISTANCE || 32),
      getOwnerName: () => getOnlineOwnerName() || OWNER_USERNAME,
      getMoodStyle: () => structuredMemory.getMood().ttsStyle,
      getTtsConfig: getLiveTtsConfig,
      getEpoch: () => cancelEpoch,
      isAcceptingInput: () => isSessionActive(),
      isWorking: () => Boolean(continuousWork?.targetStack),
      isPriorityTranscript: (text) => {
        const cmd = normalizeEchoText(text);
        return FAST_COMMANDS.stop_action.has(cmd) || FAST_COMMANDS.go_home.has(cmd);
      },
      onTranscript: async (ownerName, text, dist, meta = {}) => {
        await handleIncomingPlayerMessage(ownerName, text, {
          source: 'voice',
          dist,
          expectedEpoch: meta?.externalEpoch ?? null,
        });
      },
      onStateChange: () => {},
    });

    netherSurvival?.stop();
    netherSurvival = attachNetherSurvival(bot, {
      structuredMemory,
      say: safeChat,
      isOpKitEnabled: () => featureFlags.opSelfKit && isOpSelfKitEnabled(),
      isEnabled: () => featureFlags.netherSurvival,
      isBusy: () => isBusy || Boolean(elytraFlight?.getStatus?.()?.isFlying),
    });

    elytraFlight?.stop().catch(() => {});
    elytraFlight = createElytraFlightController(bot, {
      say: safeChat,
      isOpKitEnabled: () => featureFlags.opSelfKit && isOpSelfKitEnabled(),
    });

    bot._opKitContext = {
      baseState,
      isEnabled: () => featureFlags.opSelfKit && isOpSelfKitEnabled(),
    };
    bot._isProtectedBuildingBlock = (x, y, z) =>
      Boolean(millenaireBuilder?.isInsideExistingBuilding?.(x, y, z, 2, { includeActiveJob: true }));

    schedulePersonalKitSync(2500);

    // 启动 2.5 秒后按 .env 的 CPM_SKIN_VARIANT 自动通过服务端插件下发 3D 立体猫娘皮肤（零延迟生效）
    scheduleSessionTimeout(() => {
      if (shuttingDown || !bot.entity) return;
      const rawVar = String(process.env.CPM_SKIN_VARIANT || '').trim().toLowerCase();
      const variant = ['kimono', 'starry_dress', 'vanilla'].includes(rawVar)
        ? rawVar
        : isEnvFlagEnabled('CPM_3D_SKIN_ENABLED', false)
          ? 'kimono'
          : 'vanilla';
      if (variant === 'kimono' || variant === 'starry_dress') {
        try {
          bot.chat(`/geminicat_skin ${bot.username} ${variant}`);
          console.log(`[CPM] 上线自动下发 3D 猫娘皮肤: ${variant}`);
        } catch {
          // ignore if disconnected
        }
      }
    }, 2500);

    // 同步已建成/施工中村庄建筑到 Paper 插件防爆保护表，并检查断点续建
    scheduleSessionTimeout(() => {
      if (shuttingDown || !isSessionActive() || !bot.entity || !millenaireBuilder) return;
      if (!isOverworld(bot)) return;
      millenaireBuilder.retryChestCleanup();
      millenaireBuilder.syncCancelledMarvel();
      const specs = millenaireBuilder.getProtectedRegionSpecs?.() || [];
      for (const sp of specs) {
        registerProtectedRegionInPaper(sp, 'world');
      }
      const builtList = millenaireBuilder.getStatus?.()?.buildings || [];
      for (const b of builtList) {
        registerShopBuildingInPaper(b, 'world');
      }
      const resumable = millenaireBuilder.getResumableJob?.();
      if (
        resumable &&
        buildPauseReason !== 'manual_stop' &&
        resumable.pausedReason !== 'manual_stop' &&
        resumable.pausedReason !== 'manual' &&
        !pausedAtHome &&
        !millenaireBuilder.getStatus().building
      ) {
        if (featureFlags.autoNightHome && isSleepableNight(bot)) {
          buildPauseReason = 'night';
          millenaireBuilder.pauseBuild({ reason: 'night' });
          console.log(`[VillageResume] 检测到未完施工「${resumable.name}」，当前为夜晚，待入睡天亮后自动续建`);
        } else {
          buildPauseReason = null;
          console.log(`[VillageResume] 检测到未完施工「${resumable.name}」(${resumable.placed}/${resumable.total}, layer=${resumable.currentLayer})，自动断点续建！`);
          if (isOwnerOnline()) {
            safeChat(`我回来啦喵！继续从断点续建「${resumable.name}」（第 ${resumable.currentLayer ?? 0} 层，${resumable.placed}/${resumable.total}）~`);
          }
          runExclusiveTask('auto_resume_build', (signal) =>
            millenaireBuilder.resumeBuild({ signal })
          ).catch(() => {});
        }
      }
    }, 3500);

    if (isOwnerOnline()) {
      hasOwnerJoinedThisSession = true;
      ownerLeftAt = 0;
    }

    if (sessionEnded || !isBotConnected()) return;
    // 1) 每 2 秒覆写环境快照 + 夜间无人归巢检查 + 智能威胁响应（带重入锁）
    intervals.push(setInterval(async () => {
      if (!isSessionActive() || !bot.entity.position) return;
      const snap = buildWorldSnapshot(bot, {
        includeEnv: false,
        ownerUsername: OWNER_USERNAME,
        baseState,
        ownerOnline: isOwnerOnline(),
        millenaireBuilder,
      });
      ctx.updateSnapshot(snap);

      if (threatLoopBusy) return;
      threatLoopBusy = true;
      try {
        if (!isSessionActive()) return;
        if (
          restCycle.shouldTriggerRest({
            isFollowing: isFollowActive(bot),
            isGuardMode: guardMode,
            isFlying: Boolean(elytraFlight?.getStatus?.()?.isFlying),
          })
        ) {
          await triggerHumanlikeRestBreak();
          return;
        }
        await checkNightHomeState();
        if (!isSessionActive()) return;

        if ((bot.health ?? 0) <= 0 || bot.isSleeping) return;

        const hazard = detectImmediateHazard(bot);
        if (hazard) {
          await executeLocalIntent('flee_danger', '', { reason: hazard.reason });
          return;
        }

        if (guardMode && !isBusy && !nightHomeStandby) {
          const myEpoch = cancelEpoch;
          const myModeToken = modeToken;
          const myGuardWork = continuousWork;
          const guardAnchor = (guardOwner && bot.players[guardOwner]?.entity?.position) || bot.entity.position;
          const hasGuardThreat =
            (bot.health ?? 20) < 9 ||
            Object.values(bot.entities ?? {}).some(
              (e) =>
                e !== bot.entity &&
                e.position &&
                isEngageableHostile(e) &&
                isEntityReachableForCombat(bot, e, 9, guardAnchor)
            );
          if (hasGuardThreat) {
            const guardRes = await runExclusiveTask(
              'guard',
              (signal) => defendNearbyHostiles(bot, { maxRange: 9, protectPlayer: guardOwner, signal }),
              { preserveContinuous: true, source: 'player' }
            );
            if (
              !isSessionActive() ||
              !guardMode ||
              nightHomeStandby ||
              cancelEpoch !== myEpoch ||
              modeToken !== myModeToken ||
              (myGuardWork && continuousWork !== myGuardWork)
            ) {
              return;
            }
            if (!guardRes?.ok && guardOwner && !bot.pathfinder.isMoving() && !isFollowActive(bot)) {
              followMacro(bot, guardOwner, 3, {
                smoothEnabled: featureFlags.smoothFollow,
                isSmoothEnabled: () => featureFlags.smoothFollow,
              });
            }
          } else if (
            guardMode &&
            modeToken === myModeToken &&
            cancelEpoch === myEpoch &&
            guardOwner &&
            !bot.pathfinder.isMoving() &&
            !isFollowActive(bot)
          ) {
            followMacro(bot, guardOwner, 3, {
              smoothEnabled: featureFlags.smoothFollow,
              isSmoothEnabled: () => featureFlags.smoothFollow,
            });
          }
          return;
        }

        // 严格过滤真实近距离可达敌对生物（排除被动生物/掉落物/经验球/玩家/未激怒中立/隔墙与地下怪/白天远处阳光下自燃亡灵）
        const reachableHostiles = Object.values(bot.entities ?? {})
          .filter((e) => {
            if (e === bot.entity || !isHostileThreatEntity(e)) return false;
            const dist = e.position.distanceTo(bot.entity.position);
            if (dist > 12) return false;
            if (!isEntityReachableForCombat(bot, e, 12)) return false;
            if (isUndeadBurningInDaylight(bot, e, dist)) return false;
            return true;
          })
          .map((e) => ({
            entity: e,
            name: String(e.name || e.type || 'hostile'),
            dist: e.position.distanceTo(bot.entity.position),
            dy: Number((e.position.y - bot.entity.position.y).toFixed(1)),
          }))
          .sort((a, b) => a.dist - b.dist);

        const hp = Math.round(bot.health ?? 20);
        const recentlyHurt = Date.now() - lastHurtAt <= 8000;
        const realLowHp = hp <= 6 && (recentlyHurt || reachableHostiles.length > 0);

        if (reachableHostiles.length === 0 && !realLowHp) {
          // 危险解除后，自动恢复因避险/自卫而临时中断的施工任务
          const job = millenaireBuilder?.getStatus?.()?.activeJob;
          const canResumeDanger =
            job &&
            isOverworld(bot) &&
            buildPauseReason !== 'manual_stop' &&
            buildPauseReason !== 'night' &&
            buildPauseReason !== 'rest_break' &&
            job.pausedReason !== 'manual' &&
            job.pausedReason !== 'manual_stop' &&
            job.pausedReason !== 'night' &&
            job.pausedReason !== 'rest_break' &&
            job.pausedReason !== 'cancelled' &&
            dangerPausedEpoch === cancelEpoch &&
            (buildPauseReason === 'danger' || job.pausedReason === 'danger');
          if (
            canResumeDanger &&
            !isBusy &&
            !activePlan &&
            !guardMode &&
            !nightHomeStandby &&
            !pausedAtHome &&
            !millenaireBuilder?.getStatus?.()?.building &&
            hp >= 10 &&
            Date.now() >= interruptedBuildResumeAfter
          ) {
            interruptedBuildResumeAfter = Date.now() + 15000;
            buildPauseReason = null;
            console.log(`[VillageResume] 危险解除，自动续建此前被打断的「${job.name}」`);
            runExclusiveTask('resume_interrupted_build', (signal) =>
              millenaireBuilder.resumeBuild({ signal })
            ).catch(() => {});
          }
          return;
        }

        const nearest = reachableHostiles[0];
        const hasCloseCreeper = reachableHostiles.some((h) => h.name === 'creeper' && h.dist <= 3.8);
        const hasCloseThreat = Boolean(nearest && nearest.dist <= 5.5);
        const inOwnCombat = activeTaskLabel === 'self_defense' || activeTaskLabel === 'guard';

        // 优先处理贴脸苦力怕或血量危急等即时保命场景，绝不等待 Gatekeeper 阻塞生存响应
        if (hasCloseCreeper || realLowHp) {
          const reason = nearest
            ? `附近有 ${nearest.name} ${Math.max(1, Math.round(nearest.dist))}格`
            : `血量危急(${hp}/20)`;
          await executeLocalIntent('flee_danger', '', {
            reason,
            threatPos: nearest?.entity?.position || null,
          });
          return;
        }

        // 正在进行自卫/护卫战斗时，除非贴脸苦力怕或真残血，否则绝不把自身反击误判为“忙碌遇袭”而改逃跑
        if (inOwnCombat) {
          return;
        }

        const visibleNearby = reachableHostiles.slice(0, 8).map((h) => ({
          type: h.name,
          kind: h.entity.type,
          dist: Number(h.dist.toFixed(1)),
          dy: h.dy,
        }));
        const preThreatEpoch = cancelEpoch;
        const preThreatModeToken = modeToken;
        const threat = await callGatekeeper(
          '/score_threat',
          { snapshot: { ...snap, nearby: visibleNearby } },
          { timeoutMs: 2500 }
        );
        if (
          !isSessionActive() ||
          (bot.health ?? 0) <= 0 ||
          cancelEpoch !== preThreatEpoch ||
          modeToken !== preThreatModeToken
        ) {
          return;
        }

        const scoreHigh = Boolean(threat && threat.score >= 4.0);

        if (hasCloseCreeper || realLowHp || scoreHigh || (hasCloseThreat && (hp < 14 || isBusy))) {
          const hasWeapon = Object.keys(snap.inv).some((k) => k.endsWith('_sword') || k.endsWith('_axe'));
          const canEngage = nearest && isEngageableHostile(nearest.entity);

          if (!hasCloseCreeper && !realLowHp && hp >= 11 && hasWeapon && canEngage && !isBusy) {
            console.log(`[Threat] 附近有 ${nearest.name} (${Math.round(nearest.dist)}格)，血量健康且有武器，触发自卫反击`);
            await runExclusiveTask('self_defense', (signal) =>
              defendNearbyHostiles(bot, { maxRange: 6, signal })
            );
          } else {
            const reason = nearest
              ? `附近有 ${nearest.name} ${Math.max(1, Math.round(nearest.dist))}格`
              : `血量危急(${hp}/20)`;
            await executeLocalIntent('flee_danger', '', {
              reason,
              threatPos: nearest?.entity?.position || null,
            });
          }
        }
      } catch (err) {
        console.warn('[ThreatLoop] 巡检异常:', err.message);
      } finally {
        threatLoopBusy = false;
      }
    }, 2000));

    if (sessionEnded || !isBotConnected()) return;
    // 2) 每 15 秒轻量检测玩家新放的共享箱子与基地自动 /sethome
    intervals.push(setInterval(async () => {
      try {
        if (!isSessionActive()) return;
        if (!hasOwnerJoinedThisSession) return;
        if (isSharedChestsEnabled() || featureFlags.autoSethome) {
          await checkBaseAndSharedChests();
        }
      } catch (err) {
        console.warn('[BaseScan] 异常:', err.message);
      }
    }, 15000));

    if (sessionEnded || !isBotConnected()) return;
    // 2.5) 每 60 秒空闲静默刷新 1 个过期共享箱子库存摘要 + 检测千年美食暖心投喂
    intervals.push(setInterval(async () => {
      try {
        if (!isSessionActive() || isBusy || activePlan || nightHomeStandby || bot.isSleeping) return;
        if (isSharedChestsEnabled()) {
          await refreshOneNearbyStaleChest(bot, baseState);
        }
        if (!isSessionActive()) return;
        if (hasOwnerJoinedThisSession && isOwnerOnline() && !pausedAtHome) {
          await foodGifter?.maybeTriggerOccasionalGift?.();
        }
      } catch (err) {
        console.warn('[IdleRefresh] 异常:', err.message);
      }
    }, 60000));

    if (sessionEnded || !isBotConnected()) return;
    // 2.6) 每 30 秒空闲同步随身 OP 工具/护甲与铁套晋级检测
    intervals.push(setInterval(async () => {
      try {
        if (!isSessionActive() || nightHomeStandby) return;
        await syncPersonalKit(bot, {
          baseState,
          structuredMemory,
          say: safeChat,
          bodyLanguage,
          isEnabled: () => featureFlags.opSelfKit,
          isBusy: () => isBusy || Boolean(activePlan),
        });
      } catch (err) {
        console.warn('[OpKit] 同步异常:', err.message);
      }
    }, 30000));

    if (sessionEnded || !isBotConnected()) return;
    // 3 & 4) 启动可热重置的 2 分钟自主多步规划 + 15 分钟新版本小向导
    rescheduleProactiveTimers();
  });

  // 玩家上线自动 TP 到玩家身边 + 汇报离线期间干的杂活！
  bot.on('playerJoined', (player) => {
    if (!isSessionActive()) return;
    if (!player?.username || player.username === bot.username) return;
    if (!isOwner(player.username)) return;

    const wasReturning = hasOwnerJoinedThisSession;
    hasOwnerJoinedThisSession = true;
    ownerLeftAt = 0;
    offlineCapLogged = false;
    const ownerName = player.username;

    if (nightHomeStandby) {
      exitNightHomeStandby('主人已上线').catch(() => {});
    }

    console.log(`[Presence] 检测到主人 ${ownerName} 上线，2.5 秒后自动传送汇合...`);
    scheduleSessionTimeout(async () => {
      if (!isSessionActive() || !isOwnerOnline()) return;
      await exitNightHomeStandby('主人上线汇合');
      if (!isSessionActive() || !isOwnerOnline()) return;
      cancelActiveTask();

      const ownerEnt = bot.players[ownerName]?.entity;
      const dist = ownerEnt && bot.entity?.position
        ? ownerEnt.position.distanceTo(bot.entity.position)
        : 999;

      if (dist > 18 && featureFlags.autoTpOnJoin && !pausedAtHome) {
        bot.chat(`/tpa ${ownerName}`);
      }

      const canPeek = Array.isArray(baseState.state?.offlineAccomplishments);
      const pendingDone = canPeek ? [...baseState.state.offlineAccomplishments] : baseState.consumeOfflineAccomplishments();
      if (wasReturning && pendingDone.length > 0) {
        const summary = [...new Set(pendingDone)].slice(0, 3).join('、');
        const sent = safeChat(`欢迎回来喵！你刚不在的时候我在家帮忙做了：${summary}，物资都尽量帮你收好啦，我传到你身边咯~`);
        if (sent) {
          if (canPeek) baseState.consumeOfflineAccomplishments();
        } else if (!canPeek) {
          for (const item of pendingDone) baseState.addOfflineAccomplishment(item);
        }
      } else if (wasReturning) {
        safeChat('欢迎回来喵！我这就传到你身边继续一起冒险~');
      } else {
        safeChat('喵呜~ 欢迎上线！我这就嗖的一下传到你身边陪你玩啦！');
      }
    }, 2500);
  });

  // 玩家离开游戏后（曾进入过）自动回基地继续干杂活！
  bot.on('playerLeft', (player) => {
    if (!isSessionActive()) return;
    if (!player?.username || player.username === bot.username) return;
    if (!isOwner(player.username)) return;
    if (!hasOwnerJoinedThisSession) return;

    ownerLeftAt = Date.now();
    offlineCapLogged = false;
    exitGuardMode('owner_left');
    if (continuousWork && (continuousWork.mode === 'follow' || continuousWork.mode === 'guard')) {
      continuousWork = null;
    }
    if (isFollowActive(bot)) {
      stopFollowMacro(bot);
    }
    console.log(`[Presence] 主人 ${player.username} 暂时下线，猫猫切换为看家留守杂活模式（上限 ${runtimeConfig.offlineChoreMaxMinutes} 分钟）`);

    if (!activePlan && baseState.getHome() && !nightHomeStandby) {
      scheduleSessionTimeout(() => {
        if (!isOwnerOnline() && !activePlan && !nightHomeStandby) {
          goHomeMacro(bot, { baseState }).catch(() => {});
        }
      }, 2000);
    }
  });

  // 拾取玩家丢来的装备/工具时自动穿戴护甲与盾牌
  bot.on('playerCollect', async (collector) => {
    if (!isSessionActive()) return;
    if (collector !== bot.entity || !featureFlags.autoArmorEquip) return;
    scheduleSessionTimeout(async () => {
      if (!featureFlags.autoArmorEquip) return;
      try {
        const equipped = await equipBestArmor(bot, { preserveElytra: Boolean(elytraFlight?.getStatus?.()?.isFlying) });
        if (equipped && Date.now() - lastGiftThankAt > 15000 && isOwnerOnline()) {
          lastGiftThankAt = Date.now();
          bodyLanguage?.trigger('happy');
          safeChat('收到新装备啦，已经穿上咯喵~');
        }
      } catch {
        // ignore
      }
    }, 300);
  });

  bot.on('entityHurt', (entity) => {
    if (!isSessionActive()) return;
    if (entity === bot.entity) {
      const nowHurt = Date.now();
      const prevHurt = lastHurtAt;
      lastHurtAt = nowHurt;
      if ((bot.health ?? 20) <= 8) {
        bodyLanguage?.trigger('illness');
      } else if (nowHurt - prevHurt >= 4000) {
        bodyLanguage?.trigger('angry');
      }
    }
  });

  // 死亡智能恢复：白天且非岩浆死亡时自动 /back 回去捡装备；夜晚则安全回基地/等待 tpwo
  bot.on('death', () => {
    if (!isBotConnected() || restCycle.isRestingOffline()) return;
    bumpCancelEpoch();
    abortActivePlanners();
    const myDeathEpoch = ++deathEpoch;
    if (deathRecoveryTimerId) {
      clearTimeout(deathRecoveryTimerId);
      sessionTimeouts.delete(deathRecoveryTimerId);
      deathRecoveryTimerId = null;
    }
    if (resolveDeathRecovery) {
      resolveDeathRecovery();
      resolveDeathRecovery = null;
    }
    const pos = bot.entity?.position;
    const posText = pos ? `(${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)})` : '';
    const isDay = Boolean(bot.time?.isDay);
    console.log(`[MC] Bot 死亡于 ${posText} (isDay=${isDay}, lava=${lastDeathCauseWasLava})`);
    scheduleSessionTimeout(() => bodyLanguage?.trigger('cry'), 4500);
    nightHomeBusy = false;
    dangerPausedEpoch = -1;
    exitGuardMode('death');
    cancelActiveTask();
    ctx.pushOutcome(`[死亡] 在 ${posText} 阵亡`);

    const myPromise = new Promise((resolve) => {
      resolveDeathRecovery = resolve;
      deathRecoveryTimerId = scheduleSessionTimeout(async () => {
        if (deathEpoch !== myDeathEpoch) {
          resolve();
          return;
        }
        deathRecoveryTimerId = null;
        try {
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
        } catch {
          // ignore recovery error
        } finally {
          if (deathEpoch === myDeathEpoch) {
            lastDeathCauseWasLava = false;
          }
          if (resolveDeathRecovery === resolve) {
            resolveDeathRecovery = null;
          }
          resolve();
        }
      }, 3500);
    });
    deathRecoveryPromise = myPromise;
  });

  // 监听系统消息：自动 /tpaccept（3s 去抖）+ 玩家进度欢呼 + 玩家阵亡 /back 提醒 + 识别自身岩浆死因
  bot.on('messagestr', (message) => {
    if (!isSessionActive()) return;
    const text = message.trim();
    if (!text) return;

    if (text.startsWith(bot.username) && /(lava|burned|flames)/i.test(text)) {
      lastDeathCauseWasLava = true;
    }

    // 玩家进度欢呼 & 里程碑记录
    const ownerName = getOnlineOwnerName() || OWNER_USERNAME;
    if (
      featureFlags.advancementCheers &&
      ownerName &&
      text.startsWith(ownerName) &&
      /(has made the advancement|取得了进度|完成了挑战)/i.test(text)
    ) {
      for (const item of ADVANCEMENT_CHEERS) {
        if (item.match.test(text)) {
          if (item.memory) ctx.addMemory(item.memory);
          if (/Diamonds!|钻石！/i.test(text)) {
            bodyLanguage?.trigger('celebrate');
          }
          if (Date.now() - lastCheerAt > 45000) {
            lastCheerAt = Date.now();
            safeChat(item.say);
          }
          break;
        }
      }
      return;
    }

    // 玩家阵亡温馨提醒 /back（优先由 eventChatter 100% 播报并与 /back 提示去重）
    if (
      ownerName &&
      text.startsWith(ownerName) &&
      /(was slain|was shot|fell from|drowned|burned|blew up|hit the ground|tried to swim in lava|died)/i.test(text)
    ) {
      bodyLanguage?.trigger('cry');
      const spokeViaChatter = eventChatter?.notifyOwnerDeath?.() || false;
      if (spokeViaChatter) {
        lastOwnerDeathTipAt = Date.now();
      } else if (!featureFlags.eventChatter && Date.now() - lastOwnerDeathTipAt > 180000) {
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

  async function dispatchPlayerCommand({
    username = '',
    message = '',
    intent = null,
    meta = {},
    source = 'chat',
    dist = null,
    expectedEpoch = null,
  } = {}) {
    if (!isSessionActive()) {
      const reason = restCycle.getBlockReason() || 'bot_offline';
      return { ok: false, accepted: false, reason, error: getRestBlockMessage(reason) };
    }
    if (expectedEpoch !== null && expectedEpoch !== undefined && expectedEpoch !== cancelEpoch) {
      return { ok: false, accepted: false, stale: true, reason: 'stale_epoch' };
    }

    const actor = username || getOnlineOwnerName() || OWNER_USERNAME;
    if (!actor || actor === bot.username) {
      return { ok: false, accepted: false, reason: 'invalid_sender' };
    }

    if (isOwner(actor)) {
      hasOwnerJoinedThisSession = true;
      ownerLeftAt = 0;
    }
    lastPlayerChatAt = Date.now();
    proactiveConsecutiveFailures = 0;

    // 入口 A：直接指定本地意图（控制面板快捷按钮 / 暂停 / 恢复）
    if (intent) {
      const cleanIntent = String(intent).trim();
      if (!SUPPORTED_QUICK_INTENTS.has(cleanIntent)) {
        return {
          ok: false,
          accepted: false,
          reason: 'unknown_quick_cmd',
          error: `不支持的快捷指令: ${cleanIntent}`,
        };
      }
      const fp = normalizeCommandFingerprint({ intent: cleanIntent, actor });
      if (isDuplicateCommand(fp, source, cleanIntent)) {
        console.log(`[Command:${source}] 忽略短时间内重复指令: ${cleanIntent}`);
        return { ok: true, accepted: false, duplicate: true, reason: 'duplicate_command', intent: cleanIntent };
      }
      if (PREEMPTING_INTENTS.has(cleanIntent)) {
        abortActivePlanners({ onlyAutonomous: true });
      }
      const execRes = await executeLocalIntent(cleanIntent, actor, { ...meta, source });
      return {
        ok: execRes?.ok !== false,
        accepted: true,
        route: 'direct_intent',
        intent: cleanIntent,
        result: execRes || null,
        ...(execRes?.message ? { message: execRes.message } : {}),
        ...(execRes?.ok === false
          ? { reason: execRes.reason || 'intent_failed', error: execRes.error || execRes.reason || '指令执行失败' }
          : {}),
      };
    }

    const cleanMsg = String(message || '').trim();
    if (!cleanMsg) {
      return { ok: false, accepted: false, reason: 'empty_message', error: 'Empty message' };
    }
    const formattedChatMsg =
      source === 'voice' ? `[语音] ${cleanMsg}` : source === 'panel' ? `[面板] ${cleanMsg}` : cleanMsg;

    // 0. 0ms 快捷指令直通（最高优先级）
    const fastMatched = matchFastCommand(cleanMsg) || (source === 'voice' && matchFastCommand(normalizeEchoText(cleanMsg)));
    if (fastMatched) {
      if (!isOwner(actor)) {
        return { ok: false, accepted: false, reason: 'not_owner' };
      }
      const fp = normalizeCommandFingerprint({ intent: fastMatched.intent, actor });
      if (isDuplicateCommand(fp, source, fastMatched.intent)) {
        console.log(`[FastCmd:${source}] 忽略跨入口重复快捷指令: ${cleanMsg} -> ${fastMatched.intent}`);
        return { ok: true, accepted: false, duplicate: true, reason: 'duplicate_command', intent: fastMatched.intent };
      }
      ctx.pushChat(actor, formattedChatMsg);
      console.log(
        `[FastCmd:${source}] 0ms 命中快捷指令: ${cleanMsg} -> ${fastMatched.intent}${dist !== null ? ` (dist=${dist.toFixed(1)})` : ''}`
      );
      if (PREEMPTING_INTENTS.has(fastMatched.intent)) {
        abortActivePlanners({ onlyAutonomous: true });
      }
      const execRes = await executeLocalIntent(fastMatched.intent, actor, {
        ...fastMatched.meta,
        message: cleanMsg,
        source,
      });
      return {
        ok: execRes?.ok !== false,
        accepted: true,
        route: 'fast_command',
        intent: fastMatched.intent,
        result: execRes || null,
        ...(execRes?.message ? { message: execRes.message } : {}),
        ...(execRes?.ok === false
          ? { reason: execRes.reason || 'intent_failed', error: execRes.error || execRes.reason || '指令执行失败' }
          : {}),
      };
    }

    // 跨入口自由文本去重（聊天/语音/面板短时间重复触发）
    const msgFp = normalizeCommandFingerprint({ message: cleanMsg, actor });
    if (isDuplicateCommand(msgFp, source, 'free_text')) {
      console.log(`[Command:${source}] 忽略跨入口重复消息: ${cleanMsg}`);
      return { ok: true, accepted: false, duplicate: true, reason: 'duplicate_command' };
    }

    // 0.5 自然对话情绪自动联动 3D 表情（无需车万女仆 Mod，0ms 本地匹配、不阻塞对话）
    if (isOwner(actor)) {
      if (/(可爱|漂亮|好看|好萌|真萌|乖乖|摸摸头|贴贴|喜欢你)/.test(cleanMsg)) {
        bodyLanguage?.trigger('shy');
      } else if (/(谢谢|感谢|真棒|辛苦|干得好|太强|最棒|爱你|厉害|牛逼|好耶)/.test(cleanMsg)) {
        bodyLanguage?.trigger('happy');
      } else if (/[？?]$|(吗|呢)[？?]?$/.test(cleanMsg) && cleanMsg.length <= 36) {
        bodyLanguage?.trigger('question');
      }
    }

    const startEpoch = cancelEpoch;

    // 1. 毫秒级唤醒门控（Boolean；来自桌面面板的直聊消息必唤醒）
    if (source !== 'panel') {
      const gate = await callGatekeeper('/should_wake', {
        sender: actor,
        message: cleanMsg,
      });
      if (!isSessionActive() || cancelEpoch !== startEpoch) {
        return { ok: false, accepted: false, stale: true, reason: 'stale_epoch' };
      }

      if (gate && !gate.wake) {
        console.log(`[Gatekeeper:${source}] 忽略闲聊/低优先级消息 (p=${gate.probability?.toFixed(2)}, ${gate.latency_ms}ms): ${cleanMsg}`);
        return { ok: true, accepted: false, reason: 'gatekeeper_ignored' };
      }
    }

    // 仅在通过唤醒门控后才写入近期聊天上下文，避免被忽略的闲聊污染记忆缓冲
    ctx.pushChat(actor, formattedChatMsg);

    // 2. 毫秒级意图直通（Choice）
    const route = await callGatekeeper('/route_intent', {
      sender: actor,
      message: cleanMsg,
    });
    if (!isSessionActive() || cancelEpoch !== startEpoch) {
      return { ok: false, accepted: false, stale: true, reason: 'stale_epoch' };
    }

    if (route && route.intent && route.intent !== 'escalate_to_planner' && route.confidence >= 0.65) {
      console.log(`[Gatekeeper:${source}] 本地直通意图: ${route.intent} (${(route.confidence * 100).toFixed(1)}%, ${route.latency_ms}ms)`);
      if (PREEMPTING_INTENTS.has(route.intent)) {
        abortActivePlanners({ onlyAutonomous: true });
      }
      const execRes = await executeLocalIntent(route.intent, actor, { message: cleanMsg, source });
      return {
        ok: execRes?.ok !== false,
        accepted: true,
        route: 'gatekeeper_intent',
        intent: route.intent,
        result: execRes || null,
        ...(execRes?.message ? { message: execRes.message } : {}),
        ...(execRes?.ok === false
          ? { reason: execRes.reason || 'intent_failed', error: execRes.error || execRes.reason || '指令执行失败' }
          : {}),
      };
    }

    // 3. 复杂规划/多步合成/1.21科普与送道具/深度聊天 -> 唤醒慢规划层（玩家指令推进新 epoch 并抢占自主规划）
    const planEpoch = bumpCancelEpoch();
    abortActivePlanners({ onlyAutonomous: true });
    if (activeTaskSource === 'autonomous') {
      cancelActiveTask();
    }
    const planRes = await wakeSlowPlanner(
      { type: 'chat', sender: actor, message: cleanMsg, source },
      { expectedEpoch: planEpoch }
    );
    return {
      ok: Boolean(planRes?.ok),
      accepted: true,
      route: 'slow_planner',
      epoch: planEpoch,
      ...(planRes?.ok ? {} : { reason: planRes?.reason || 'planner_failed', error: planRes?.error || planRes?.feedback }),
    };
  }

  async function handleIncomingPlayerMessage(username, message, { source = 'chat', dist = null, expectedEpoch = null } = {}) {
    return await dispatchPlayerCommand({ username, message, source, dist, expectedEpoch });
  }

  bot.on('chat', async (username, message) => {
    try {
      await handleIncomingPlayerMessage(username, message, { source: 'chat' });
    } catch (err) {
      console.warn('[Chat] 处理玩家消息异常:', err?.message || err);
    }
  });

  bot.on('respawn', () => {
    if (!isBotConnected() || restCycle.isRestingOffline()) return;
    schedulePhysicsScaleFix('respawn');
    bot._opKitContext = {
      baseState,
      isEnabled: () => featureFlags.opSelfKit && isOpSelfKitEnabled(),
    };
    bot._isProtectedBuildingBlock = (x, y, z) =>
      Boolean(millenaireBuilder?.isInsideExistingBuilding?.(x, y, z, 2, { includeActiveJob: true }));

    schedulePersonalKitSync(2500);

    // 启动 2.5 秒后按 .env 的 CPM_SKIN_VARIANT 自动通过服务端插件下发 3D 立体猫娘皮肤（零延迟生效）
    scheduleSessionTimeout(() => {
      if (shuttingDown || !bot.entity) return;
      const rawVar = String(process.env.CPM_SKIN_VARIANT || '').trim().toLowerCase();
      const variant = ['kimono', 'starry_dress', 'vanilla'].includes(rawVar)
        ? rawVar
        : isEnvFlagEnabled('CPM_3D_SKIN_ENABLED', false)
          ? 'kimono'
          : 'vanilla';
      if (variant === 'kimono' || variant === 'starry_dress') {
        try {
          bot.chat(`/geminicat_skin ${bot.username} ${variant}`);
          console.log(`[CPM] 上线自动下发 3D 猫娘皮肤: ${variant}`);
        } catch {
          // ignore if disconnected
        }
      }
    }, 2500);

    // 同步已建成/施工中村庄建筑到 Paper 插件防爆保护表，并在死亡恢复完成后再检查断点续建
    scheduleSessionTimeout(async () => {
      const pendingRecovery = deathRecoveryPromise;
      if (pendingRecovery) {
        try {
          await pendingRecovery;
        } catch {
          // ignore
        }
        if (deathRecoveryPromise === pendingRecovery) {
          deathRecoveryPromise = null;
        }
      }
      if (shuttingDown || !isSessionActive() || !bot.entity || !millenaireBuilder) return;
      if (isOverworld(bot)) {
        millenaireBuilder.retryChestCleanup();
        millenaireBuilder.syncCancelledMarvel();
        const specs = millenaireBuilder.getProtectedRegionSpecs?.() || [];
        for (const sp of specs) {
          registerProtectedRegionInPaper(sp, 'world');
        }
        const builtList = millenaireBuilder.getStatus?.()?.buildings || [];
        for (const b of builtList) {
          registerShopBuildingInPaper(b, 'world');
        }
        const resumable = millenaireBuilder.getResumableJob?.();
        if (
          resumable &&
          buildPauseReason !== 'manual_stop' &&
          resumable.pausedReason !== 'manual_stop' &&
          resumable.pausedReason !== 'manual' &&
          !pausedAtHome &&
          !millenaireBuilder.getStatus().building
        ) {
          if (featureFlags.autoNightHome && isSleepableNight(bot)) {
            buildPauseReason = 'night';
            millenaireBuilder.pauseBuild({ reason: 'night' });
            console.log(`[VillageResume] 检测到未完施工「${resumable.name}」，当前为夜晚，待入睡天亮后自动续建`);
          } else {
            buildPauseReason = null;
            console.log(`[VillageResume] 检测到未完施工「${resumable.name}」(${resumable.placed}/${resumable.total}, layer=${resumable.currentLayer})，自动断点续建！`);
            if (isOwnerOnline()) {
              safeChat(`我回来啦喵！继续从断点续建「${resumable.name}」（第 ${resumable.currentLayer ?? 0} 层，${resumable.placed}/${resumable.total}）~`);
            }
            runExclusiveTask('auto_resume_build', (signal) =>
              millenaireBuilder.resumeBuild({ signal })
            ).catch(() => {});
          }
        }
      }
    }, 3500);
  });

  bot.once('kicked', (reason) => {
    cleanupSessionModules();
    console.log('[MC] 被踢出:', reason);
  });
  bot.on('error', (err) => {
    if (err?.code === 'ECONNREFUSED') {
      const host = err.address || process.env.MC_HOST || '127.0.0.1';
      const port = err.port || process.env.MC_PORT || 25565;
      console.warn(`[MC] 服务器未开启或拒绝连接 (ECONNREFUSED ${host}:${port})`);
      return;
    }
    console.error('[MC] 错误:', err?.message || err);
  });
  bot.once('end', (reason) => {
    const failedRestReconnect = restCycle.isReconnectingFromRest();
    if (failedRestReconnect) {
      restCycle.finishRest();
    } else if (restCycle.isTransitioningToRest() && !restCycle.isResting()) {
      restCycle.enterRest();
    }
    const isRestEnd = !failedRestReconnect && (reason === 'rest_break' || restCycle.isRestingOffline());
    cleanupSessionModules({ pauseBuildReason: isRestEnd ? 'rest_break' : 'disconnect' });
    if (currentBot === bot) currentBot = null;
    console.log('[MC] 连接断开:', reason);
    if (!shuttingDown) {
      if (isRestEnd && restCycle.isRestingOffline()) {
        if (!restCycle.isResting()) {
          restCycle.enterRest();
        }
        const remMs = restCycle.getRemainingRestMs();
        console.log(`[RestCycle] 已自动下线休息，将在 ${Math.ceil(remMs / 1000)} 秒后自动重新上线`);
        scheduleReconnect(remMs + 500, 'rest_break_complete');
      } else {
        const backoffMs = getNextReconnectBackoffMs();
        consecutiveReconnectFailures += 1;
        console.log(`[MC] ${Math.round(backoffMs / 1000)} 秒后尝试自动重连（第 ${consecutiveReconnectFailures} 次退避）...`);
        scheduleReconnect(backoffMs, 'disconnect_retry');
      }
    }
  });
}

const MAX_JSON_BODY_BYTES = 1024 * 1024;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        tooLarge = true;
        reject(new Error('Request body exceeds 1MB limit'));
        try {
          req.destroy();
        } catch {
          // ignore
        }
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (tooLarge) return;
      try {
        const body = Buffer.concat(chunks).toString('utf-8');
        resolve(JSON.parse(body || '{}'));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', (err) => {
      if (!tooLarge) reject(err);
    });
  });
}

// Publish only after listen succeeds. A stale process must never unregister its successor.
function updateBotPid(register) {
  const file = path.join(DATA_DIR, 'running_pids.json');
  let records = {};
  try {
    records = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (register) {
    records.bot = process.pid;
    records.botPort = BOT_CONTROL_PORT;
    records.botStarted = Date.now() - Math.round(process.uptime() * 1000);
  } else {
    if (records.bot !== process.pid) return;
    delete records.bot;
    delete records.botPort;
    delete records.botStarted;
  }
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(records, null, 2));
  fs.renameSync(temp, file);
}

function startBotControlServer() {
  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1:' + (process.env.PANEL_PORT || 8780));
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && urlPath === '/state') {
      const data = activeSessionApi
        ? { ...activeSessionApi.getState(), restCycle: restCycle.getStatus() }
        : { connected: false, restCycle: restCycle.getStatus() };
      res.writeHead(200);
      res.end(JSON.stringify(data));
      return;
    }

    if (req.method === 'GET' && urlPath === '/wand/catalog') {
      try {
        let blueprints = activeSessionApi ? activeSessionApi.getCatalog() : [];
        if (!blueprints.length) {
          const fallbackBuilder = createMillenaireBuilder({ baseState, structuredMemory, buildingsPath });
          blueprints = fallbackBuilder.getCatalogSummaries();
        }
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, blueprints }));
      } catch (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (req.method === 'GET' && urlPath === '/wand/preview') {
      try {
        const parsedUrl = new URL(req.url || '/wand/preview', 'http://127.0.0.1');
        const opts = {
          blueprintId: parsedUrl.searchParams.get('blueprintId') || '',
          buildingId: parsedUrl.searchParams.get('buildingId') || '',
          facing: parsedUrl.searchParams.get('facing') || 'north',
          level: Number(parsedUrl.searchParams.get('level') || 0),
          maxBlocks: Number(parsedUrl.searchParams.get('maxBlocks') || 650),
        };
        let preview = activeSessionApi ? await activeSessionApi.getPreviewBlocks(opts) : null;
        if (!preview) {
          const fallbackBuilder = createMillenaireBuilder({ baseState, structuredMemory, buildingsPath });
          preview = await fallbackBuilder.getPreviewBlocks(opts);
        }
        res.writeHead(preview?.ok ? 200 : 400);
        res.end(JSON.stringify(preview || { ok: false, error: 'preview_unavailable' }));
      } catch (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && urlPath === '/maid/interaction') {
      try {
        const payload = await readJsonBody(req);
        const kind = String(payload?.kind || '').trim().toLowerCase();
        const playerName = String(payload?.player || OWNER_USERNAME || '主人').replace(/[\r\n]+/g, ' ').trim();
        const itemName = String(payload?.itemName || '好吃的').replace(/[\r\n]+/g, ' ').trim();
        const alcoholic = Boolean(payload?.alcoholic);
        let claimed = false;

        if (activeSessionApi?.isSessionActive?.() && currentBot && currentBot.entity) {
          const targetPlayer = currentBot.players?.[playerName]?.entity;
          if (targetPlayer?.position) {
            currentBot.lookAt(targetPlayer.position.offset(0, (targetPlayer.height || 1.8) * 0.85, 0), true).catch(() => {});
          }
          if (kind === 'feed') {
            activeSessionApi?.triggerEmote?.(alcoholic ? 'shy' : 'fed_happy');
            const line = (
              alcoholic
                ? `哇呜~ 谢谢${playerName}喂我喝「${itemName}」，猫猫脸有点热乎乎微醺啦喵~`
                : `啊呜~ 谢谢${playerName}亲手喂的「${itemName}」，超级好吃元气满满喵！`
            ).replace(/[\r\n]+/g, ' ').trim().slice(0, 240);
            try {
              if (line) currentBot.chat(line);
            } catch {}
            structuredMemory?.addEpisode?.(`${playerName} 亲手右键喂了我「${itemName}」，超开心`, {
              title: '亲手投喂',
              mood: 'happy',
              persistToLongTerm: false,
            });
          } else if (kind === 'pet') {
            activeSessionApi?.triggerEmote?.('shy');
            const petLines = [
              `呼噜呼噜~ ${playerName}摸摸头好舒服喵 (=^･ω･^=)`,
              `呜咪~ 被${playerName}顺毛啦，尾巴都要摇成小风扇了喵~`,
              `嘿嘿，最喜欢${playerName}摸猫猫头了，能量+100%喵！`,
            ];
            const line = petLines[Math.floor(Math.random() * petLines.length)]
              .replace(/[\r\n]+/g, ' ')
              .trim()
              .slice(0, 240);
            try {
              if (line) currentBot.chat(line);
            } catch {}
          } else if (kind === 'claim_offer') {
            claimed = Boolean(claimActiveFoodOffer(playerName));
          }
        }
        res.writeHead(200);
        res.end(JSON.stringify(kind === 'claim_offer' ? { ok: true, claimed: Boolean(claimed) } : { ok: true }));
      } catch (err) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && urlPath === '/skin/mode') {
      try {
        const payload = await readJsonBody(req);
        let variant = String(payload?.variant || '').trim().toLowerCase();
        if (!['kimono', 'starry_dress', 'vanilla'].includes(variant)) {
          variant = payload?.enabled ? 'kimono' : 'vanilla';
        }
        const enabled = variant !== 'vanilla';
        process.env.CPM_3D_SKIN_ENABLED = enabled ? 'true' : 'false';
        process.env.CPM_SKIN_VARIANT = variant;
        const configSaved = true;
        let liveCommand = null;
        let appliedInGame = false;
        let reason = null;
        let error = null;

        const canApplyLive = Boolean(
          activeSessionApi?.isSessionActive?.() && currentBot && currentBot.entity && currentBot.username
        );
        if (canApplyLive) {
          liveCommand = `/geminicat_skin ${currentBot.username} ${variant}`;
          try {
            currentBot.chat(liveCommand);
            appliedInGame = true;
            if (enabled) {
              const emote = variant === 'starry_dress' ? 'starry' : 'happy';
              const botRef = currentBot;
              setTimeout(() => {
                if (activeSessionApi?.isSessionActive?.() && currentBot === botRef && botRef.username) {
                  try {
                    activeSessionApi.triggerEmote(emote, { force: true, durationTicks: 45 });
                  } catch {}
                }
              }, 450);
            }
          } catch (chatErr) {
            appliedInGame = false;
            reason = 'cpm_command_failed';
            error = chatErr?.message || 'CPM skin command failed';
            console.warn('[CPM] 皮肤热切换命令发送失败:', error);
          }
        } else {
          reason = restCycle.getBlockReason() || (!currentBot ? 'bot_offline' : 'bot_not_spawned');
          error = getRestBlockMessage(reason);
        }

        res.writeHead(200);
        res.end(
          JSON.stringify({
            ok: appliedInGame,
            configSaved,
            appliedInGame,
            appliedLive: appliedInGame,
            cpm3dSkinEnabled: enabled,
            cpmSkinVariant: variant,
            liveCommand,
            reason,
            ...(error ? { error } : {}),
          })
        );
      } catch (err) {
        const isTooLarge = /exceeds 1MB/i.test(err?.message || '');
        const isJsonErr = err instanceof SyntaxError;
        res.writeHead(isTooLarge ? 413 : isJsonErr ? 400 : 500);
        res.end(
          JSON.stringify({
            ok: false,
            configSaved: false,
            appliedInGame: false,
            appliedLive: false,
            reason: isTooLarge ? 'payload_too_large' : isJsonErr ? 'invalid_json' : 'skin_mode_error',
            error: err?.message || 'Skin mode request failed',
          })
        );
      }
      return;
    }

    if (req.method === 'POST' && urlPath === '/wand/action') {
      try {
        const payload = await readJsonBody(req);
        if (!activeSessionApi) {
          const reason = restCycle.getBlockReason() || 'bot_not_ready';
          res.writeHead(503);
          res.end(JSON.stringify({ ok: false, reason, error: restCycle.isRestingOffline() ? getRestBlockMessage(reason) : 'Bot session not ready' }));
          return;
        }
        const result = await activeSessionApi.handleWandAction(payload);
        const statusCode = result?.ok
          ? 200
          : ['bot_offline', 'resting', 'rest_transitioning', 'reconnecting'].includes(result?.reason)
            ? 503
            : 400;
        res.writeHead(statusCode);
        res.end(
          JSON.stringify({
            ...result,
            ok: Boolean(result?.ok),
            ...(result?.ok ? {} : { reason: result?.reason || 'wand_action_failed', error: result?.error || result?.message || '权杖操作失败' }),
          })
        );
      } catch (err) {
        const isTooLarge = /exceeds 1MB/i.test(err?.message || '');
        const isJsonErr = err instanceof SyntaxError;
        res.writeHead(isTooLarge ? 413 : isJsonErr ? 400 : 500);
        res.end(JSON.stringify({ ok: false, reason: isTooLarge ? 'payload_too_large' : isJsonErr ? 'invalid_json' : 'wand_action_error', error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && urlPath === '/voice/test') {
      try {
        const payload = await readJsonBody(req);
        if (!activeSessionApi) {
          res.writeHead(503);
          res.end(JSON.stringify({ ok: false, error: 'Bot session not ready' }));
          return;
        }
        const result = await activeSessionApi.testVoice(payload);
        res.writeHead(200);
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && urlPath === '/vision/capture') {
      try {
        const payload = await readJsonBody(req);
        if (!activeSessionApi) {
          res.writeHead(503);
          res.end(JSON.stringify({ ok: false, error: 'Bot session not ready' }));
          return;
        }
        const result = await activeSessionApi.captureVision(payload);
        res.writeHead(200);
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && urlPath === '/control') {
      const sendControlResult = (result) => {
        const isOk = Boolean(result?.ok);
        const reason = result?.reason || null;
        const statusCode = isOk
          ? 200
          : ['bot_offline', 'bot_not_spawned', 'resting', 'rest_transitioning', 'reconnecting'].includes(reason)
            ? 503
            : ['unknown_quick_cmd', 'empty_message', 'invalid_sender'].includes(reason)
              ? 400
              : 200;
        res.writeHead(statusCode);
        res.end(
          JSON.stringify({
            ...result,
            ok: isOk,
            ...(isOk ? {} : { reason: reason || 'action_failed', error: result?.error || result?.message || '操作未完成' }),
          })
        );
      };
      try {
        const payload = await readJsonBody(req);
        if (!activeSessionApi) {
          const reason = restCycle.getBlockReason() || 'bot_not_ready';
          res.writeHead(503);
          res.end(
            JSON.stringify({
              ok: false,
              reason,
              error: restCycle.isRestingOffline() ? getRestBlockMessage(reason) : 'Bot session not ready',
            })
          );
          return;
        }
        if (payload.action === 'pause_at_home') {
          const result = await activeSessionApi.pauseAtHome();
          sendControlResult(result);
        } else if (payload.action === 'resume') {
          const result = await activeSessionApi.resume();
          sendControlResult(result);
        } else if (payload.action === 'quick_cmd' && payload.command) {
          const result = await activeSessionApi.quickCmd(payload.command);
          sendControlResult(result);
        } else if (payload.action === 'panel_chat' && payload.message) {
          const result = await activeSessionApi.panelChat(payload.message);
          sendControlResult(result);
        } else if (payload.action === 'set_chest_category' && payload.pos) {
          const result = activeSessionApi.setChestCategory(payload.pos, payload.category);
          sendControlResult(result);
        } else if (payload.action === 'mill_gear') {
          const result = await activeSessionApi.giftMillGear({
            query: payload.query || 'random',
            forBot: Boolean(payload.forBot),
            count: Number(payload.count || 1),
          });
          sendControlResult(result);
        } else if (payload.action === 'update_settings') {
          const state = activeSessionApi.applySettings(payload.settings || {});
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, state }));
        } else if (payload.action === 'test_provider' && payload.provider) {
          const result = await testProviderConnection(payload.provider, payload.overrides);
          res.writeHead(200);
          res.end(JSON.stringify(result));
        } else {
          res.writeHead(400);
          res.end(JSON.stringify({ ok: false, reason: 'unknown_control_action', error: 'Unknown control action' }));
        }
      } catch (err) {
        const isTooLarge = /exceeds 1MB/i.test(err?.message || '');
        const isJsonErr = err instanceof SyntaxError;
        res.writeHead(isTooLarge ? 413 : isJsonErr ? 400 : 500);
        res.end(
          JSON.stringify({
            ok: false,
            reason: isTooLarge ? 'payload_too_large' : isJsonErr ? 'invalid_json' : 'control_action_error',
            error: err?.message || 'Control action failed',
          })
        );
      }
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  server.on('error', (err) => {
    console.error(`[BotControl] 端口 ${BOT_CONTROL_PORT} 监听失败:`, err.message);
    process.exit(1);
  });
  server.listen(BOT_CONTROL_PORT, '127.0.0.1', () => {
    if (shuttingDown) return;
    try {
      updateBotPid(true);
      process.once('exit', () => {
        try { updateBotPid(false); } catch (err) { console.warn('[BotControl] PID cleanup:', err.message); }
      });
      startBotSession();
    } catch (err) {
      console.error('[BotControl] Startup failed:', err);
      process.exit(1);
    }
    console.log(`[BotControl] 本地控制桥已就绪: http://127.0.0.1:${BOT_CONTROL_PORT}`);
  });
  return server;
}

const controlServer = startBotControlServer();

process.on('unhandledRejection', (reason) => {
  console.error('[Process] 捕获未处理的 Promise 拒绝（已兜底防崩）:', reason?.stack || reason?.message || reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Process] 捕获未捕获异常（已兜底防崩）:', err?.stack || err?.message || err);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (reconnectTimerId) {
      clearTimeout(reconnectTimerId);
      reconnectTimerId = null;
    }
    try {
      activeSessionApi?.shutdown?.();
      controlServer?.close();
      currentBot?.quit();
    } catch {
      // ignore
    }
    setTimeout(() => process.exit(0), 200);
    const forceExitTimer = setTimeout(() => process.exit(1), 2000);
    forceExitTimer.unref?.();
  });
}
