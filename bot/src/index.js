import { SKIN_VARIANTS, matchSkinChange } from './cpmSkins.js';
import fs from 'node:fs';
import { MAX_PLAN_STEPS, reviewWeight, canReplace, switchNotice } from './planReview.js';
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
import { resolvePlayerTarget, groundPlayerReply } from './playerTarget.js';
import { SandwichContextManager, SHARED_CHEST_DISCOVERY_FACT, isSharedChestDiscoveryMemory } from './contextManager.js';
import { BaseStateManager, CHEST_CONTENT_STALE_MS, CHEST_CATEGORIES, normalizeChestCategory, extractChestBlockOpts, chestSyncTime, sharedContainerIds } from './baseState.js';
import { selectRelevant121Suggestions } from './guide121.js';
import { runFishingChore, runFarmingChore, runFlattenChore, breedAnimalsMacro, extractItemEnchants } from './chores.js';
import { attachBodyLanguage } from './bodyLanguage.js';
import { attachEventChatter } from './eventChatter.js';
import { createMillenaireBuilder } from './millenaireBuilder.js';
import { attachFoodGifter, giftMillenaireFood, claimActiveFoodOffer, getActiveFoodOffer } from './millenaireFoods.js';
import { giftMillenaireGear, matchGearByQuery } from './millenaireGear.js';
import {
  syncPersonalKit,
  isProtectedPersonalGear,
  isOpSelfKitEnabled,
  computeWarehouseIronCount,
  getIronUpgradeThreshold,
} from './opKitManager.js';
import { outsideOwnerFence, protectSpawners } from './companionSafety.js';
import { attachEndExploration } from './endExploration.js';
import { attachWaterSafety } from './waterSafety.js';
import { equipNormanArmor, inTacticalCombat, nearestShore } from './tacticalCombat.js';
import { attachMiningPartner, createHazardCooldown } from './miningPartner.js';
import { attachNetherSurvival, isNonOverworldDimension } from './netherSurvival.js';
import { createElytraFlightController } from './elytraFlight.js';
import {
  createRestCycleManager,
  DEFAULT_REST_REMINDER_MESSAGE,
} from './restScheduler.js';
import { scoreThreat } from './threatScore.js';
import { attachVoiceChatClient, normalizeEchoText } from './voiceChatClient.js';
import { getTtsConfig, getPublicTtsStatus, getTtsPreviewConfig, synthesizeTtsPcm48k } from './ttsProvider.js';
import { StructuredMemoryManager } from './structuredMemory.js';
import { describeSceneWithVlm, renderFirstPersonPng } from './visionVlm.js';
import {
  buildSafeMovements,
  isEntityReachableForCombat,
  isHostileThreatEntity,
  isEngageableHostile,
  markNeutralMobProvoked,
  isUndeadBurningInDaylight,
  detectImmediateHazard,
  isTreeMineTarget,
  patchBotDigTimeFor121,
  mineMacro,
  craftMacro,
  smeltMacro,
  depositMacro,
  withdrawMacro,
  scanChestsViaOp,
  syncStaleSharedChestsMacro,
  RATION_EXCLUSIONS,
  pickNearbySupply,
  inspectNearbySupply,
  sethomeMacro,
  goHomeMacro,
  goBackMacro,
  placeTorchMacro,
  sleepMacro,
  wakeBotSafe,
  collectNearbyDrops,
  defendNearbyHostiles,
  equipBestArmor,
  stowShield,
  giveMacro,
  gotoMacro,
  followMacro,
  stopFollowMacro,
  isFollowActive,
  fleeMacro,
} from './macros.js';
import { requestSlowPlan, requestFreePlayTurn, getPlannerTelemetry, testProviderConnection, isPlannerAbortError } from './plannerBridge.js';
import { getFreePlayConfig, loadFreePlayNote, saveFreePlayNote, recordFreePlaySession, runFreePlaySession } from './freePlay.js';
import { ensurePerWindowStateId } from './safeCraft.js';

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
const initialFreePlayConfig = getFreePlayConfig();
const runtimeConfig = {
  plannerCooldownMs: Number(process.env.PLANNER_COOLDOWN_MS || 4000),
  proactiveIntervalMs: Number(process.env.PROACTIVE_IDLE_INTERVAL_MS || process.env.PROACTIVE_TASK_INTERVAL_MS || 240000),
  progressCheckinIntervalMs: Number(process.env.PROGRESS_CHECKIN_INTERVAL_MS || 900000),
  offlineChoreMaxMinutes: Number(process.env.OFFLINE_CHORE_MAX_MINUTES ?? 60),
  voiceHearDistance: Number(process.env.VOICE_HEAR_MAX_DISTANCE || 20),
  buildStepDelayMs: Number(process.env.BUILD_STEP_DELAY_MS || 140),
  freePlayDurationMs: initialFreePlayConfig.durationMs,
  freePlayMaxTurns: initialFreePlayConfig.maxTurns,
  freePlayCooldownMinutes: initialFreePlayConfig.cooldownMinutes,
  freePlayMaxPerHour: initialFreePlayConfig.maxPerHour,
  freePlayMinTurnGapMs: initialFreePlayConfig.minTurnGapMs,
  freePlayLeashRadius: initialFreePlayConfig.leashRadius,
  freePlayEffort: initialFreePlayConfig.effort || 'medium',
  tts: initialTtsConfig,
};

// 控制面板可实时查看与调整的功能开关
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
  ttsOutput: initialTtsConfig.enabled,
  opSelfKit: isEnvFlagEnabled('OP_SELF_KIT', true),
  miningPartner: isEnvFlagEnabled('MINING_PARTNER', true),
  millenaireFoodGift: isEnvFlagEnabled('MILLENAIRE_FOOD_GIFT', true),
  netherSurvival: isEnvFlagEnabled('NETHER_SURVIVAL', true),
  elytraFlight: isEnvFlagEnabled('ELYTRA_FLIGHT', true),
  autoRestBreak: isEnvFlagEnabled('AUTO_REST_BREAK', true),
  freePlay: initialFreePlayConfig.enabled,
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
  stop_action: new Set(['stop', '停', '停下', '停一下', '先停一下', '先停一下吧', '先停一停', '你先停一停', '别动停下', '先原地等我一下', '快停', '快停下', '别动', '原地待命']),
  flee_danger: new Set(['救命', '快跑', '快撤', '撤退', '赶紧跑', '快逃', '逃命', '快躲开']),
  tpa_to_player: new Set(['tpwo', 'tp我', '传送我', '拉我', '来我这', 'tpa']),
  pause_proactive: new Set(['安静', 'quiet', '别自己动', '暂停巡检']),
  resume_proactive: new Set(['继续', 'resume', '自由活动', '恢复巡检']),
  start_fishing: new Set(['钓鱼', 'fish']),
  report_status: new Set(['在忙什么', '你在干嘛', '你在做什么', '背包', '状态', 'bag', 'status', '包']),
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
  gift_food: new Set(['捧食', '点餐', '送吃的', '给牛肚', '给炖肉', '做好吃的', '投喂']),
  look_scene: new Set(['看看', '看看这个', '好看吗', '风景怎么样', '看看我盖的']),
  emote_request_hug: new Set(['抱抱', '求抱抱']),
  emote_request_pet: new Set(['摸摸', '摸摸头', '求摸摸']),
  emote_peek: new Set(['探头', '探头看看']),
  emote_complain: new Set(['哼唧', '抱怨']),
  emote_happy: new Set(['笑一笑', '开心笑']),
  emote_fed_happy: new Set(['吃饱啦', '吃饱了']),
  emote_offer: new Set(['递东西']),
  emote_clean_ears: new Set(['洗耳朵', '清理耳朵']),
  emote_illness: new Set(['晕乎乎']),
  emote_sleepy: new Set(['打瞌睡', '犯困']),
  emote_beg: new Set(['卖萌', '撒娇', '卖个萌', '贴贴']),
  emote_shy: new Set(['害羞', '脸红', '好可爱', '真可爱']),
  emote_starry: new Set(['星星眼']),
  emote_sing: new Set(['哼歌', '唱歌']),
  emote_question: new Set(['歪头', '问号']),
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

function matchFastCommand(rawMessage, voice = false) {
  // 转写常在汉字间插空格。保留问号等语义标点，不能把“钓鱼？”清洗成“钓鱼”。
  const raw = String(rawMessage || '').trim();
  const trimmed = voice ? raw.replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '') : raw;
  const cmd = trimmed.toLowerCase();
  const cmdStripped = cmd.replace(/[！!。.~～]+$/u, '').trim();
  const urgent = cmdStripped.replace(/^猫猫[，,！! ]*/u, '');
  if (FAST_COMMANDS.stop_action.has(urgent)) return { intent: 'stop_action', meta: {} };
  if (FAST_COMMANDS.flee_danger.has(urgent)) return { intent: 'flee_danger', meta: {} };
  for (const [intent, aliases] of Object.entries(FAST_COMMANDS)) {
    if (aliases.has(cmd) || (cmdStripped && aliases.has(cmdStripped))) return { intent, meta: {} };
  }
  // 只直通完整呼救，避免回忆、假设或否定里提到怪物就消耗一次撤退恢复。
  if (/^(?:(?:有)?(?:苦力怕|岩浆|僵尸)(?:要炸了|来了)?[，,！! ]*(?:快跑|快撤|赶紧跑|救命)|(?:快跑|快撤|救命)[，,！! ]*(?:有)?(?:苦力怕|岩浆|僵尸)(?:要炸了|来了)?)$/u.test(urgent)) {
    return { intent: 'flee_danger', meta: {} };
  }
  // 地标和装备的参数是自由文本，不能把其后的第二个动作当成名字。
  if (/[?？吗呢，,；;]|然后|接着|顺便|之后|再去|不要|不想|能不能|可不可以|刚才|昨天/.test(trimmed)) return null;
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
  if (/(?:\d+|[两二三四五六七八九十百]+)(?:套|件|把|个|组)|再给|再帮|再回|和我/.test(trimmed)) return null;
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
  'gift_food',
  ...Object.keys(FAST_COMMANDS).filter(key => key.startsWith('emote_')),
]);

function normalizeCommandFingerprint({ intent = '', message = '', actor = '' } = {}) {
  const cleanActor = String(actor || '').trim().toLowerCase() || 'owner';
  const cleanIntent = String(intent || '').trim().toLowerCase();
  if (cleanIntent) {
    return `intent:${cleanIntent}:${cleanActor}`;
  }
  const normMsg = normalizeEchoText(message) + (/[?？]/.test(message) ? '?' : '');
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

let shuttingDown = false;
let currentBot = null;
const allowHazardWarning = createHazardCooldown();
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

const proactiveTpaHistory = [];
const freePlayTracker = { freePlayHistory: [], lastFreePlayEndedAt: null };
const PLAYER_STATE_PREFIX = '[GC_PLAYER_STATE]';
const LIGHT_ACTIONS = new Set(['mine', 'farm', 'fish', 'defend']);

function queryOwnerActivityFromServer(bot, ownerName) {
  if (!ownerName) return Promise.resolve(null);
  return new Promise(resolve => {
    const finish = state => {
      clearTimeout(timer);
      bot.off('messagestr', onMessage);
      resolve(state);
    };
    const onMessage = (message, position) => {
      if (position === 'chat' || !message.startsWith(PLAYER_STATE_PREFIX)) return;
      try {
        const state = JSON.parse(message.slice(PLAYER_STATE_PREFIX.length));
        if (state.name.toLowerCase() !== ownerName.toLowerCase()) return;
        finish(typeof state.online === 'boolean' ? state : null);
      } catch {
        finish(null);
      }
    };
    const timer = setTimeout(() => finish(null), 800);
    bot.on('messagestr', onMessage);
    try {
      bot.chat('/geminicat_player_state ' + ownerName);
    } catch {
      finish(null);
    }
  });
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
  let messageSequence = 0;
  let latestPlayerAction = 0;
  let latestChatReply = 0;
  const tracker = {
    proactiveTpaHistory,
    freePlayHistory: freePlayTracker.freePlayHistory,
    get lastFreePlayEndedAt() {
      return freePlayTracker.lastFreePlayEndedAt;
    },
    set lastFreePlayEndedAt(val) {
      freePlayTracker.lastFreePlayEndedAt = val;
    },
  };
  let activeFreePlay = null;
  let lastProactiveTickAt = 0;
  let taskRevision = 0;
  let skipReview = null; // 只属于当前会话与当前任务，不在每分钟轮询时反复续期。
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
  let interruptedWork = null;
  let sampleCurrentHarvest = null;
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
  let waterSafety = null;
  let exploration = null;
  const isRescuing = () => exploration?.isRescuing() || netherSurvival?.isRescuing?.() || waterSafety?.isRescuing();
  let elytraFlight = null;
  let kitSyncTimerId = null;
  let sessionEnded = false;
  let cancelEpoch = 0;
  let deathEpoch = 0;
  let deathRecoveryTimerId = null;
  let buildPauseReason = null; // 'night' | 'danger' | 'manual_stop' | 'rest_break' | null
  let nightBuildOverrideKey = null; // 玩家夜间主动发「继续建造」后，本夜不再强制再暂停回家
  let resolveDeathRecovery = null;
  const sessionTimeouts = new Set();
  const activePlannerControllers = new Map(); // AbortController -> { kind, epoch, startedAt }
  const COMMAND_DEDUP_WINDOW_MS = Math.max(500, Number(process.env.COMMAND_DEDUP_WINDOW_MS || 1500));
  const recentCommands = new Map(); // fingerprint -> { ts, source, intent }

  function bumpCancelEpoch() {
    interruptedWork = null;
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
    const rawPos = bot.entity?.position;
    unreachableTargets.set(cleanKey, {
      until: Date.now() + UNREACHABLE_TARGET_TTL_MS,
      reason: String(reason || 'unreachable'),
      dim: bot.game?.dimension || null,
      pos: rawPos ? (typeof rawPos.clone === 'function' ? rawPos.clone() : { x: rawPos.x, y: rawPos.y, z: rawPos.z }) : null,
    });
  }

  function isUnreachableRecordStale(rec, now = Date.now()) {
    if (!rec || now >= rec.until) return true;
    const curDim = bot.game?.dimension || null;
    if (rec.dim && curDim && rec.dim !== curDim) return true;
    const curPos = bot.entity?.position;
    if (curPos && rec.pos) {
      const dist = Math.hypot(curPos.x - rec.pos.x, curPos.y - rec.pos.y, curPos.z - rec.pos.z);
      if (dist > 48) return true;
    }
    return false;
  }

  function isTargetUnreachable(key) {
    const cleanKey = String(key || '').trim().toLowerCase();
    if (!cleanKey) return false;
    const rec = unreachableTargets.get(cleanKey);
    if (!rec) return false;
    if (isUnreachableRecordStale(rec)) {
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
      if (isUnreachableRecordStale(rec, now)) {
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

  function abortActivePlanners({ kind = null } = {}) {
    let abortedCount = 0;
    for (const [ctrl, meta] of [...activePlannerControllers.entries()]) {
      if (kind && meta?.kind !== kind) {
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
    exploration?.stop();
    exploration = null;
    netherSurvival?.stop();
    netherSurvival = null;
    waterSafety?.stop();
    waterSafety = null;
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
  ensurePerWindowStateId(bot);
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
    const owner = resolvePlayerTarget(bot, OWNER_USERNAME);
    return owner.online ? owner.name : null;
  }

  function isOwnerOnline() {
    return Boolean(getOnlineOwnerName());
  }

  function hasAnyOnlinePlayer() {
    const selfName = String(bot.username || '').toLowerCase();
    return Object.values(bot.players ?? {}).some(
      (p) => p?.username && p.username.toLowerCase() !== selfName
    );
  }

  function worldSnapshot(includeEnv = false, serverActivity = null, viewerUsername = '') {
    const ownerName = getOnlineOwnerName();
    return buildWorldSnapshot(bot, {
      includeEnv, ownerUsername: ownerName || OWNER_USERNAME, viewerUsername, ownerOnline: Boolean(ownerName),
      baseState, millenaireBuilder, serverActivity, tracker, proactiveEnabled,
      freePlayEnabled: featureFlags.freePlay,
      freePlayActive: Boolean(activeFreePlay),
      freePlayConfig: {
        cooldownMinutes: runtimeConfig.freePlayCooldownMinutes,
        maxPerHour: runtimeConfig.freePlayMaxPerHour,
      },
    });
  }

  function cancelActiveTask({ preserveBuild = true, preserveContinuous = false, preserveRetreat = false, pauseBuildReason = null } = {}) {
    taskRevision++;
    skipReview = null;
    if (!preserveRetreat) interruptedWork = null;
    if (!preserveContinuous) {
      sampleCurrentHarvest = null;
      if (continuousWork?.targetStack) {
        ctx.pushOutcome('[中断] ' + describeWork(continuousWork));
      }
      continuousWork = null;
      if (guardMode) {
        exitGuardMode('cancel_active_task');
      }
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
    activeTaskSource = null;
    isBusy = false;
  }

  function currentActivity({ includePlanning = true, includeCheckpoint = true } = {}) {
    const build = millenaireBuilder?.getStatus?.();
    const job = build?.activeJob;
    if (includeCheckpoint && job && !build.paused) return `盖「${job.name}」（${job.placed}/${job.total}）`;
    if (build?.building) return '收拾工地';
    if (continuousWork?.targetStack) return describeWork(continuousWork);
    if (continuousWork?.mode === 'follow') return '跟着 ' + continuousWork.actor;
    if (guardMode) return '保护 ' + guardOwner;
    if (foodGifter?.isGifting?.()) return '送餐';
    if (elytraFlight?.getStatus?.()?.isFlying) return '飞行';
    if (activeFreePlay) return `自由游玩「${activeFreePlay.goal}」(${activeFreePlay.turn}/${activeFreePlay.maxTurns})`;
    if (activePlan) return `执行「${activePlan.goal}」第 ${activePlan.currentIndex + 1} 步`;
    if (isBusy) return ({ store: '存箱子', sleep: '找床睡觉', torch: '插火把' })[activeTaskLabel] || '处理上一件差事';
    if (includePlanning && activePlanningCount > 0) return '想下一步怎么做';
    return '';
  }

  function canPreemptFollowByPlayer(actor) {
    if (continuousWork?.mode !== 'follow' || !actor) return false;
    const sender = String(actor).toLowerCase();
    const followTarget = String(continuousWork.actor || '').toLowerCase();
    const owner = OWNER_USERNAME && OWNER_USERNAME !== 'YourMainMCName' && isOwner(actor);
    return Boolean(owner || (followTarget && sender === followTarget));
  }

  const lastBusyReply = new Map();
  function explainBusy(activity, actor, requestedFollow = null) {
    const sender = actor.toLowerCase();
    const followTarget = continuousWork?.mode === 'follow' && String(continuousWork.actor).toLowerCase();
    const guardTarget = (continuousWork?.mode === 'guard' || guardMode) && String(continuousWork?.actor || guardOwner || '').toLowerCase();
    const openEndedTarget = followTarget || guardTarget;
    if (followTarget && sender === followTarget && String(requestedFollow || '').toLowerCase() === followTarget) {
      return { ok: true, mode: 'follow', alreadyFollowing: true };
    }
    // 明确告知当前在做什么，避免让玩家困惑“要停下什么”
    const owner = OWNER_USERNAME && OWNER_USERNAME !== 'YourMainMCName' && isOwner(actor);
    const message = openEndedTarget && (sender === openEndedTarget || owner)
      ? `我正在${activity}，想换任务的话先叫我「停下」喵~`
      : `我正在${activity}，等我忙完再叫我一起去吧喵~`;
    const now = Date.now();
    if (now - (lastBusyReply.get(sender) ?? -Infinity) >= 15000) {
      lastBusyReply.set(sender, now);
      safeChat(message);
    }
    return { ok: false, reason: 'busy', message, error: message };
  }

  function orderFood(recipient, query, culture) {
    const order = { recipient, query, culture, reason: 'owner_request' };
    if (currentActivity({ includePlanning: false })) return foodGifter.giftNow({ ...order, direct: true });
    return runExclusiveTask('gift_food', signal => foodGifter.giftNow({ ...order, signal }));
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
      }
    } catch {
      return false;
    }
    if (featureFlags.ttsOutput && !opts.silentVoice && !clean.startsWith('/')) {
      if (!voiceChatClient) {
        console.warn('[VoiceChat] 未播报：游戏语音客户端尚未初始化');
      } else {
        void voiceChatClient.speakText(clean, {
          urgent: Boolean(opts.urgent),
          moodStyle: opts.moodStyle || structuredMemory.getMood().ttsStyle,
        }).catch(() => console.warn('[VoiceChat] 播报发生意外错误'));
      }
    }
    return true;
  }

  function followWork() {
    return ['guard', 'follow'].includes(continuousWork?.mode) ? continuousWork : null;
  }

  // 从协助、战斗或撤退归队时沿用同一策略和玩家明确指定的距离。
  function followCompanion(actor, work) {
    const guard = work?.mode === 'guard';
    return followMacro(bot, actor, guard ? 3 : work?.range ?? 2, {
      guard, isRescuing, smoothEnabled: featureFlags.smoothFollow,
      isSmoothEnabled: () => featureFlags.smoothFollow,
    });
  }

  function followOrGuardActor() {
    return followWork()?.actor || (guardMode ? guardOwner : '');
  }

  function interruptAssistForTpa(actor) {
    if (activeTaskSource !== 'autonomous') return;
    cancelActiveTask({ preserveContinuous: true });
    // 中断协助也会停止跟随宏，且原计划的 finally 不再负责归队。
    followCompanion(actor, followWork());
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
        isEnabled: () => featureFlags.opSelfKit && !followWork(),
        isBusy: () => isBusy || Boolean(activePlan),
      }).catch(() => {});
    }, delayMs);
  }

  function formatStatusReport() {
    const snap = worldSnapshot(false);
    const posStr = snap.pos ? `(${snap.pos.join(',')})` : '(未知)';
    const home = baseState.getHome();
    const homeStr = home ? `家(${home.x},${home.y},${home.z})` : '未设家';
    const planStr = currentActivity() || '空闲';
    const topItems = Object.entries(snap.inv)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([k, v]) => `${k}×${v}`)
      .join(', ');
    return `HP ${snap.hp}/20 饱食 ${snap.food}/20 | ${posStr} | ${homeStr} | 共享箱${baseState.getSharedChests().length}个 | ${planStr} | 背包(${36 - snap.freeSlots}/36): ${topItems || '空'}`;
  }

  async function runExclusiveTask(label, fn, { preserveContinuous = false, source = null } = {}) {
    if (!isSessionActive()) return null;
    if (source === 'player') pendingJoin = null;
    cancelActiveTask({ preserveContinuous, preserveRetreat: label === 'self_defense' });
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
    'diamond_ore', 'deepslate_diamond_ore', 'emerald_ore', 'deepslate_emerald_ore',
    'redstone_ore', 'deepslate_redstone_ore', 'lapis_ore', 'deepslate_lapis_ore',
    'nether_quartz_ore', 'nether_gold_ore', 'ancient_debris', 'gold_nugget',
  ]);
  const STONE_ITEMS = new Set(['stone', 'cobblestone', 'deepslate', 'cobbled_deepslate']);
  const FISH_YIELD_ITEMS = new Set([
    'cod',
    'salmon',
    'tropical_fish',
    'pufferfish',
  ]);
  const SOFT_SKIPPABLE_STEP_REASONS = new Set([
    'no_mature_crops',
    'no_water',
    'no_hostiles',
    'no_breedable_animals_or_food',
    'no_reachable_animals',
    'nothing_to_store',
    'nothing_to_flatten',
    'already_bright',
  ]);

  function describeWork(work) {
    const detail = work.mode === 'mine' ? `（矿物 ${work.oreCount}，石材 ${work.stoneCount}）` : '';
    return `${work.name} ${work.currentCount}/${work.targetStack}${detail}`;
  }

  function trackHarvest(work) {
    const snapshot = () => {
      const counts = new Map();
      for (const { name, count } of bot.inventory.items()) {
        counts.set(name, (counts.get(name) || 0) + count);
      }
      return counts;
    };
    let previous = snapshot();
    return (afterDeposit = false) => {
      const next = snapshot();
      if (!afterDeposit) {
        for (const [name, count] of next) {
          const added = Math.max(0, count - (previous.get(name) || 0));
          if (work.mode === 'tree' && /_(log|stem)$/.test(name)) work.currentCount += added;
          if (work.mode === 'fish' && FISH_YIELD_ITEMS.has(name)) work.currentCount += added;
          if (work.mode === 'mine') {
            if (MINE_YIELD_ITEMS.has(name)) work.oreCount += added;
            if (STONE_ITEMS.has(name)) work.stoneCount += added;
            work.currentCount = work.oreCount + work.stoneCount;
          }
        }
      }
      previous = next;
    };
  }

  function homeFailure(reason) {
    return ({
      no_home_set: '我还没设过家呢，在基地附近发一句「设家」我就记住位置啦~',
      home_rejected: '服务器拒绝了回家传送喵，看看有没有冷却提示~',
      wrong_dimension: '我还没到家所在的维度喵~',
      off_target: '位置变了，但还没到家附近喵~',
      no_position_change: '没等到回家传送，位置还没变喵~',
    })[reason] || '这次没能确认到家喵~';
  }

  async function storeHarvest(signal) {
    if (signal.aborted) return '已中断';
    const home = await goHomeMacro(bot, { baseState, signal }).catch(() => null);
    if (!home?.ok || signal.aborted) return homeFailure(home?.reason).replace(/喵~$/, '');
    await new Promise(resolve => setTimeout(resolve, 700));
    if (signal.aborted || !isSessionActive()) return '已中断';
    const stored = await depositMacro(bot, { radius: 24, baseState, signal }).catch(() => null);
    const count = stored?.storedCount ?? stored?.deposited ?? 0;
    return stored?.ok && count > 0 ? `回家入箱 ${count} 件` : '已回家，没找到能存放物资的箱子';
  }

  function dropRetreat(reason) {
    const { work } = interruptedWork;
    interruptedWork = null;
    const progress = work.targetStack ? describeWork(work) : (work.mode === 'guard' ? '护卫' : '跟随') + work.actor;
    ctx.pushOutcome('[避险后未续做] ' + progress + '，' + reason);
    if (isOwnerOnline()) safeChat(reason + '，这轮先停在' + progress + '喵~');
  }

  // 仅在原威胁巡检确认周围安全后调用。断点不占任务槽，新指令可随时接管。
  function resumeAfterRetreat(now = Date.now()) {
    const pending = interruptedWork;
    if (!pending || now < pending.after || nightHomeStandby || pausedAtHome || bot.isSleeping ||
        bot.health < 10 || currentActivity({ includePlanning: false })) return;
    const { work, dimension, position } = pending;
    if (now >= pending.expires) return dropRetreat('避险后等了一分钟还没法继续');
    if (dimension !== bot.game.dimension || position.distanceTo(bot.entity.position) > 32) {
      return dropRetreat('离原来的位置太远了');
    }
    // 玩家列表与实体可能短暂同时缺失，真正下线由 playerLeft 清除断点。
    const target = resolvePlayerTarget(bot, work.actor);
    if (!target.online) return;
    if (work.targetStack) {
      interruptedWork = null;
      startContinuousWorkMode(work.mode, work.actor, { silentStart: true, resume: work });
      return;
    }
    // 区块同步期间继续等待。跟随真正启动后才能恢复护卫标志，避免假忙。
    if (!target.entity || outsideOwnerFence(bot, work.actor, target.entity)) return;
    const guard = work.mode === 'guard';
    if (!followCompanion(work.actor, work)) return;
    interruptedWork = null;
    guardMode = guard;
    if (guard) guardOwner = work.actor;
    continuousWork = { ...work, modeToken: bumpModeToken(work.mode) };
  }

  function startContinuousWorkMode(mode, actor, { silentStart = false, resume = null } = {}) {
    if (!isSessionActive()) return { ok: false, reason: 'session_inactive' };
    const name = { tree: '砍树', mine: '挖矿', fish: '钓鱼' }[mode];
    if (!name) return { ok: false, reason: 'unknown_continuous_mode' };
    if (!resume) pendingJoin = null;
    nightHomeStandby = false;
    exitGuardMode(`continuous:${mode}`);
    const workToken = bumpModeToken('work');
    const label = `continuous:${mode}`;
    const rawActor = actor || getOnlineOwnerName() || OWNER_USERNAME;
    const canonicalActor = (rawActor && resolvePlayerTarget(bot, rawActor).name) || rawActor;
    const modeInfo = resume ? { ...resume, resumed: true } : {
      mode,
      name,
      currentCount: 0,
      ...(mode === 'mine' ? { oreCount: 0, stoneCount: 0 } : {}),
      actor: canonicalActor,
      targetStack: CONTINUOUS_STACK_TARGET,
      startedAt: Date.now(),
    };

    // 同步占用任务槽并注册中断信号，语音和面板只等启动回执。
    void runExclusiveTask(label, async (signal) => {
      continuousWork = modeInfo;
      const revision = taskRevision;
      try {
        if (bot.isSleeping) await wakeBotSafe(bot);
        const sample = trackHarvest(modeInfo);
        sampleCurrentHarvest = sample;
        const targets = mode === 'tree' ? ['log'] : ['coal', 'iron', 'copper', 'gold', 'diamond', 'stone'];
        const radius = mode === 'tree' ? getWoodSearchRadius() : 48;
        const hasAudience = () => bot.players?.[modeInfo.actor] || isOwnerOnline();
        if (!silentStart && hasAudience()) {
          const unit = { tree: '个原木', mine: '个矿物和石材（合计）', fish: '条鱼' }[mode];
          safeChat(`收到！我去${name}，这轮收集到 64 ${unit}就回家存箱。随时叫我停下或回家喵~`);
        }
        let emptyBatches = 0;
        while (!signal.aborted && isSessionActive()) {
          sample();
          const remaining = CONTINUOUS_STACK_TARGET - modeInfo.currentCount;
          if (remaining <= 0) {
            modeInfo.returning = true;
            bodyLanguage?.trigger('celebrate');
            const stored = await storeHarvest(signal);
            if (signal.aborted || !isSessionActive()) return;
            const summary = describeWork(modeInfo) + '，' + stored;
            ctx.pushOutcome('[完成] ' + summary);
            if (hasAudience()) safeChat('这轮完成啦！' + summary + '喵~');
            return { revision, next: modeInfo.next };
          }
          if (bot.inventory.emptySlotCount?.() === 0) {
            if (hasAudience()) safeChat(`背包满啦，这轮${describeWork(modeInfo)}，先去存箱喵~`);
            await storeHarvest(signal);
            if (signal.aborted || !isSessionActive()) return;
            sample(true);
            if (bot.inventory.emptySlotCount() > 0) continue;
            if (hasAudience()) safeChat('背包还没腾出位置，我先停下喵~');
            break;
          }

          let result;
          if (mode === 'fish') {
            result = await runFishingChore(bot, {
              maxCasts: Math.min(8, remaining), signal,
              onRareLoot: async loot => {
                if (!isSessionActive() || signal.aborted) return;
                bodyLanguage?.trigger('celebrate');
                await wakeSlowPlanner({ type: 'rare_fishing_loot', loot });
              },
            });
          } else {
            for (const target of targets) {
              if (signal.aborted || !isSessionActive()) return;
              result = await mineMacro(bot, {
                target, count: Math.min(16, remaining), maxDistance: radius,
                onRareMine: () => bodyLanguage?.trigger('celebrate'), signal,
              });
              if (result?.mined > 0) break;
            }
          }
          if (signal.aborted || !isSessionActive()) return;
          sample();
          if (modeInfo.currentCount >= CONTINUOUS_STACK_TARGET) continue;
          const missing = { no_fishing_rod: '背包里没有钓竿', no_water: '附近没看到露天水域' }[result?.reason];
          const productive = mode === 'fish'
            ? result?.ok
            : (result?.mined > 0 || (mode === 'tree' && (result?.deposited ?? 0) > 0));
          emptyBatches = productive ? 0 : emptyBatches + 1;
          if (missing || emptyBatches >= (mode === 'mine' ? 1 : 2)) {
            const reason = missing || (mode === 'fish' ? '暂时钓不到鱼' : `附近 ${radius} 格暂时没找到更多资源`);
            if (hasAudience()) safeChat(`${reason}，这轮${describeWork(modeInfo)}，我先停下喵~`);
            bodyLanguage?.trigger('shake');
            break;
          }
        }
      } catch (err) {
        if (!signal.aborted) modeInfo.error = err.message || '任务异常';
        throw err;
      } finally {
        if (continuousWork === modeInfo) {
          sampleCurrentHarvest = null;
          if (modeInfo.error) ctx.pushOutcome('[失败] ' + name + '：' + modeInfo.error);
          else if (!modeInfo.returning) ctx.pushOutcome('[结束] ' + describeWork(modeInfo));
          continuousWork = null;
        }
        if (modeToken === workToken) companionActionMode = 'idle';
      }
    }, { source: 'player' }).then(result => {
      // 只有真实完成 64 件并结束收尾后才交接，失败、停止、换任务都不补跑。
      if (result?.next && result.revision === taskRevision && !continuousWork && !isBusy) {
        return dispatchPlannerDecision(result.next, { type: 'proactive_idle_tick' });
      }
    }).catch(err => console.warn('[Plan] 追加任务失败', err.message));
    return { ok: true, started: true, mode, message: '已开始' + name };
  }

  function ownerDistance(name) {
    return resolvePlayerTarget(bot, name).entity?.position.distanceTo(bot.entity.position) ?? Infinity;
  }

  async function visitOwner(name, triggerEvent, signal) {
    // 模型思考期间主人可能换维度或离开安全落脚点。
    const activity = await queryOwnerActivityFromServer(bot, name);
    if (signal.aborted || !isSessionActive() || name !== getOnlineOwnerName()) return { ok: false, reason: 'owner_left' };
    const state = activity ?? triggerEvent.ownerActivity;
    const quota = worldSnapshot(false, state).proactiveState.proactiveTpaQuota;
    if (!quota.allowed) return { ok: false, reason: quota.blockedReason };
    if (state?.dimension === 'the_nether') {
      const prep = await executeSingleStep({ action: 'nether_prepare' }, name, triggerEvent, signal);
      if (!prep?.ok) return { ok: false, reason: prep?.reason || 'nether_not_ready' };
      if (signal.aborted || !isSessionActive() || !proactiveEnabled || name !== getOnlineOwnerName()) {
        return { ok: false, reason: 'visit_cancelled' };
      }
    }
    bot.chat('/tpa ' + name);
    // tpauto 后 Mineflayer 需等目标区块及玩家实体到达，跨维度时尤其如此。
    for (let attempt = 0; attempt < 50; attempt++) {
      if (signal.aborted || !isSessionActive()) break;
      if (ownerDistance(name) <= 32) {
        proactiveTpaHistory.push(Date.now());
        tracker.awaySince = null;
        return { ok: true };
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return { ok: false, reason: 'tpa_not_arrived' };
  }

  // 采集宏会从新位置反复搜索，单靠搜索半径不能保证始终在主人附近。
  async function assistNearby(step, actor, triggerEvent, signal) {
    const controller = new AbortController();
    const checkDistance = entity => {
      if (entity?.position && entity !== resolvePlayerTarget(bot, actor).entity && entity !== bot.entity) return;
      if (ownerDistance(actor) > 32) controller.abort();
    };
    const args = { ...step.args };
    if (step.action === 'mine') {
      args.count = clampIntArg(args.count, 8, 1, 16);
      args.maxDistance = clampIntArg(args.maxDistance, 24, 1, 28);
    } else if (step.action === 'farm') {
      args.radius = clampIntArg(args.radius, 24, 4, 24);
      args.maxCrops = clampIntArg(args.maxCrops, 16, 1, 16);
    } else if (step.action === 'fish') {
      args.maxCasts = clampIntArg(args.maxCasts, 3, 1, 5);
    }
    checkDistance();
    bot.on('move', checkDistance);
    bot.on('entityMoved', checkDistance);
    try {
      return await executeSingleStep({ ...step, args }, actor, triggerEvent, AbortSignal.any([signal, controller.signal]));
    } finally {
      bot.off('move', checkDistance);
      bot.off('entityMoved', checkDistance);
    }
  }

  async function executeSingleStep(step, defaultSender, triggerEvent, signal) {
    if (!isSessionActive() || signal?.aborted) {
      return { ok: false, reason: 'session_inactive' };
    }
    const action = step.action;
    const args = { ...step.args };
    const plan = activePlan;
    const onProgress = (completed, target) => {
      if (plan && plan === activePlan && !signal?.aborted) plan.progress = { completed, target };
    };
    if (['goto', 'fly_to'].includes(action) && args.landmark) {
      const lm = structuredMemory.findLandmark(args.landmark, bot.game?.dimension);
      if (!lm) {
        safeChat(`还没记住「${args.landmark}」在哪里喵~`);
        return { ok: false, reason: 'landmark_not_found' };
      }
      if (lm.crossDimension) {
        const dim = { overworld: '主世界', the_nether: '下界', the_end: '末地' }[lm.dimension] || lm.dimension;
        safeChat(`「${lm.name}」在${dim}，先一起过去再出发吧喵~`);
        return { ok: false, reason: 'landmark_other_dimension', dimension: lm.dimension };
      }
      Object.assign(args, { x: lm.x, y: lm.y, z: lm.z, player: undefined });
    }

    switch (action) {
      case 'chat':
      case 'memory':
      case 'idle':
        return { ok: true };

      case 'stop':
        bumpCancelEpoch();
        abortActivePlanners();
        exitGuardMode('stop_action');
        cancelActiveTask({ pauseBuildReason: 'manual_stop' });
        return { ok: true };

      case 'follow': {
        const range = clampIntArg(args.range, 2, 1, 16);
        const targetUser = args.player || defaultSender;
        nightHomeStandby = false;
        if (bot.isSleeping) await wakeBotSafe(bot);
        if (targetUser && followCompanion(targetUser, { range })) {
          const followSource =
            Boolean(step?.autonomous) || ['proactive_idle_tick', 'progress_checkin_15m'].includes(triggerEvent?.type)
              ? 'autonomous'
              : 'player';
          continuousWork = {
            mode: 'follow',
            actor: resolvePlayerTarget(bot, targetUser).name || targetUser,
            range,
            source: followSource,
            startedAt: Date.now(),
          };
          return { ok: true };
        }
        if (triggerEvent?.type === 'chat') {
          safeChat('还没跟上，稍后再叫我跟随，或发 tpwo 让我传过去吧~');
          bodyLanguage?.trigger('shake');
        }
        return { ok: false, reason: 'player_not_visible' };
      }

      case 'tpa': {
        if (triggerEvent?.type === 'proactive_idle_tick') return visitOwner(defaultSender, triggerEvent, signal);
        const targetUser = args.player || defaultSender;
        if (targetUser) {
          bot.chat(`/tpa ${targetUser}`);
          return { ok: true };
        }
        return { ok: false };
      }

      case 'sethome':
        return await sethomeMacro(bot, { baseState });

      case 'home': {
        // 计划中的 home 是普通步骤，不能取消本计划后续的 store/back。
        const result = await goHomeMacro(bot, { baseState, signal });
        if (!result.ok && triggerEvent?.type === 'chat') safeChat(homeFailure(result.reason));
        return result;
      }

      case 'back':
        return await goBackMacro(bot, { signal });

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
          maxDistance: mineMaxDist, onProgress,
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
          safeChat(res.message || '这次没存进去喵~');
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
        if (signal?.aborted || !isSessionActive()) return { ok: false, reason: 'aborted' };
        const fireRes = await netherSurvival.ensureFireResistance({ force: Boolean(args.drinkNow), reason: 'manual_prepare' });
        if (signal?.aborted || !isSessionActive()) return { ok: false, reason: 'aborted' };
        const missing = [];
        if (!goldRes?.ok || goldRes.pendingEquip) missing.push('金甲');
        if (!fireRes?.ok) missing.push('抗火');
        if (triggerEvent?.type === 'chat') {
          safeChat(missing.length ? missing.join('和') + '还没准备好喵~' : '金甲和抗火都准备好啦喵~');
        }
        return { ok: !missing.length, reason: missing.length ? 'nether_not_ready' : undefined, goldRes, fireRes };
      }

      case 'fly_to': {
        if (!featureFlags.elytraFlight) return { ok: false, reason: 'elytra_disabled' };
        if (!elytraFlight) return { ok: false, reason: 'elytra_not_ready' };
        let tx = clampCoordArg(args.x);
        let ty = clampCoordArg(args.y, -64, 320);
        let tz = clampCoordArg(args.z);
        if ((!Number.isFinite(tx) || !Number.isFinite(tz)) && args.player) {
          const pEnt = resolvePlayerTarget(bot, args.player).entity;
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

      case 'free_play': {
        if (!featureFlags.freePlay) {
          if (triggerEvent?.type === 'chat') {
            safeChat('「猫猫可以自己玩一会」当前已关闭，可在控制面板重新开启喵~');
          }
          return { ok: false, reason: 'free_play_disabled' };
        }
        const durationMs = Math.max(60000, Number(runtimeConfig.freePlayDurationMs) || 480000);
        const maxTurns = Math.max(0, Math.floor(Number(runtimeConfig.freePlayMaxTurns) || 0));
        const isAutonomousFreePlay =
          Boolean(step?.autonomous) || ['proactive_idle_tick', 'progress_checkin_15m'].includes(triggerEvent?.type);
        const fpGoal = args.goal || activePlan?.goal || '在附近自由探索和玩耍';
        const fpOwner = defaultSender || getOnlineOwnerName() || OWNER_USERNAME;
        const findFreePlayThreats = () => {
          const me = bot.entity?.position;
          if (!me) return [];
          return Object.values(bot.entities ?? {}).filter((e) => {
            if (!e || e === bot.entity || !e.position || !isHostileThreatEntity(e)) return false;
            const dist = e.position.distanceTo(me);
            if (dist > 12) return false;
            if (!isEntityReachableForCombat(bot, e, 12)) return false;
            if (isUndeadBurningInDaylight(bot, e, dist)) return false;
            return true;
          });
        };
        let waterPause = false;
        const isFreePlayInDanger = () => {
          if (waterSafety?.isRescuing()) {
            waterPause = true;
            return true;
          }
          if (!isSessionActive() || (bot.health ?? 0) <= 0) return true;
          if (inTacticalCombat(bot) || Boolean(bot.pvp?.target)) return true;
          if (detectImmediateHazard(bot)) return true;
          const recentlyHurt = Date.now() - lastHurtAt <= 6000;
          if ((bot.health ?? 20) <= 8 && recentlyHurt) return true;
          return findFreePlayThreats().length > 0;
        };
        const fpNotePath = path.join(DATA_DIR, 'freeplay_note.json');
        const curDimNorm = String(bot.game?.dimension || 'overworld').replace(/^minecraft:/, '');
        const fpLandmarks = (structuredMemory.getLandmarks?.() || [])
          .filter((l) => String(l.dimension || 'overworld').replace(/^minecraft:/, '') === curDimNorm)
          .slice(-4);
        const fpSessionContext = {
          memories: ctx.memories.slice(-4).map((m) => m.fact),
          landmarks: fpLandmarks,
          prevNote: loadFreePlayNote(fpNotePath),
        };
        let fpRes = null;
        try {
          fpRes = await runFreePlaySession(bot, {
            goal: fpGoal,
            durationMs,
            maxTurns,
            minTurnGapMs: runtimeConfig.freePlayMinTurnGapMs,
            leashRadius: runtimeConfig.freePlayLeashRadius,
            requestTurn: requestFreePlayTurn,
            signal,
            requestEpoch: cancelEpoch,
            getCurrentEpoch: () => cancelEpoch,
            baseState,
            millenaireBuilder,
            bodyLanguage,
            sessionContext: fpSessionContext,
            ownerUsername: fpOwner,
            isOwnerOnline,
            isInDanger: isFreePlayInDanger,
            onDangerDefend: async ({ signal: defSignal }) => {
              // Keep the current free-play session paused while the water guard owns movement.
              const water = waterPause || Boolean(waterSafety?.isRescuing());
              waterPause = false;
              while (waterSafety?.isRescuing() && isSessionActive() && !defSignal?.aborted && bot.health > 0) {
                await new Promise(resolve => setTimeout(resolve, 100));
              }
              if (!isSessionActive() || defSignal?.aborted) return { ok: false, note: 'aborted' };
              const hazard = detectImmediateHazard(bot);
              if (hazard) {
                if (hazard.kind === 'lava' && featureFlags.netherSurvival && netherSurvival) {
                  await netherSurvival.ensureFireResistance?.({ force: true, reason: 'free_play_hazard' }).catch(() => {});
                }
                fleeMacro(bot, 10, { threatPos: hazard.pos || null });
                await new Promise((r) => setTimeout(r, 1400));
              }
              if (defSignal?.aborted || !isSessionActive()) return { ok: false, note: 'aborted' };
              const threats = findFreePlayThreats();
              const defended = threats.length > 0 || inTacticalCombat(bot) || Boolean(bot.pvp?.target);
              if (defended) {
                await defendNearbyHostiles(bot, {
                  maxRange: 20,
                  protectPlayer: fpOwner,
                  signal: defSignal,
                });
              }
              if (!inTacticalCombat(bot) && bot.inventory?.slots?.[45]?.name === 'shield') {
                await stowShield(bot).catch(() => {});
              }
              return { ok: true, water, hazard: hazard?.kind, defended };
            },
            say: (text) => safeChat(text),
            onStateChange: (st) => {
              activeFreePlay = st;
            },
          });
        } finally {
          activeFreePlay = null;
          // 主人主动触发不计入自主每小时 3 次配额与 15 分钟冷却；仅自主触发计入配额
          if (isAutonomousFreePlay && fpRes && fpRes.turns > 0 && fpRes.reason !== 'planner_unavailable') {
            recordFreePlaySession(freePlayTracker, Date.now());
          }
        }
        if (fpRes?.memory) {
          ctx.addMemory(fpRes.memory);
          console.log(`[FreePlay:Memory] 已记录: ${fpRes.memory}`);
        }
        if (fpRes?.landmark?.name) {
          structuredMemory.addLandmark(
            fpRes.landmark.name,
            fpRes.landmark.position || bot.entity?.position,
            fpRes.landmark.category || 'landmark',
            fpRes.landmark.dimension || bot.game?.dimension
          );
        }
        if (fpRes?.nextNote) {
          saveFreePlayNote(fpNotePath, fpRes.nextNote);
        }
        if (fpRes?.summary) {
          ctx.pushOutcome(`[自由游玩] ${fpRes.summary}`);
        }
        return { ok: Boolean(fpRes?.ok), reason: fpRes?.reason || 'done', summary: fpRes?.summary || '' };
      }

      case 'defend':
        return await defendNearbyHostiles(bot, {
          maxRange: clampIntArg(args.maxRange, 20, 2, 24),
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
          maxCasts: clampIntArg(args.maxCasts, 5, 1, 32), onProgress,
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
          maxCrops: clampIntArg(args.maxCrops, 16, 1, 64), onProgress,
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
        const recipient = triggerEvent?.sender || args.player || defaultSender || getOnlineOwnerName() || OWNER_USERNAME;
        const order = {
          query, culture: args.culture || '', reason: args.reason || 'owner_request', signal,
          direct: Boolean(millenaireBuilder?.getStatus?.()?.building),
        };
        if (foodGifter) return foodGifter.giftNow({ ...order, recipient });
        return giftMillenaireFood(bot, { ...order, recipient, say: safeChat, bodyLanguage, structuredMemory });
      }

      case 'breed':
        return await breedAnimalsMacro(bot, {
          radius: clampIntArg(args.radius, 20, 4, 48),
          signal,
        });

      case 'look_at_scene': {
        const snapshot = worldSnapshot(false, null, defaultSender);
        const ownerPos = resolvePlayerTarget(bot, defaultSender).entity?.position.offset(0, 1.2, 0);
        const targetPos = args.targetPos || snapshot.playerLookingAt?.pos || ownerPos;
        const vis = await describeSceneWithVlm(bot, {
          question: args.question || triggerEvent?.message || '看看周围',
          targetPos,
          outPath: path.join(DATA_DIR, 'last_vision.png'),
          snapshot,
          viewerName: defaultSender,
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
        const ownerPos = defaultSender ? resolvePlayerTarget(bot, defaultSender).entity?.position || null : null;
        const lmPos = args.pos || ownerPos || bot.entity?.position;
        const lm = structuredMemory.addLandmark(
          args.name || '纪念地标',
          lmPos,
          args.category || 'landmark', bot.game?.dimension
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

  // 复盘只读当前任务。身份和步骤留在本地，只有可序列化进度交给模型。
  function reviewTask() {
    const work = continuousWork;
    const step = activePlan?.steps[activePlan.currentIndex];
    const action = work?.mode || step?.action || activeTaskLabel;
    const task = work || activePlan || (activeTaskSource !== 'system' ? activeTaskController : null);
    if (!task) return null;
    const source = work ? (work.source || 'player') : step?.autonomous ? 'autonomous' : activeTaskSource;
    const startedAt = task.startedAt;
    return {
      task, index: activePlan?.currentIndex,
      info: {
        action, source, weight: reviewWeight(action, source),
        elapsedSeconds: startedAt ? Math.floor((Date.now() - startedAt) / 1000) : undefined,
        progress: work?.targetStack ? { completed: work.currentCount, target: work.targetStack } : activePlan?.progress,
        remaining: activePlan?.steps.slice(activePlan.currentIndex + 1) ?? work?.next?.steps ?? [],
      },
    };
  }

  function rememberSkip(decision) {
    if (decision.skipNextPlanning === true && !decision.fallback) {
      skipReview = { task: reviewTask()?.task, revision: taskRevision };
    }
  }

  function isAutonomousExecutionBlocked(triggerEvent) {
    if (waterSafety?.isRescuing()) return true;
    const reviewing = triggerEvent?.type === 'proactive_idle_tick' && reviewTask();
    const checkinFollow = triggerEvent?.type === 'progress_checkin_15m' && continuousWork?.mode === 'follow' &&
      !guardMode && !activePlan && !isBusy;
    return (
      !isSessionActive() || !proactiveEnabled || nightHomeStandby || pausedAtHome ||
      Boolean(bot.isSleeping) || inTacticalCombat(bot) || Boolean(bot.pvp?.target) ||
      Boolean(activeFreePlay) ||
      Boolean(foodGifter?.isGifting?.() || elytraFlight?.getStatus?.()?.isFlying) ||
      Boolean(interruptedWork || deathRecoveryPromise || millenaireBuilder?.getStatus?.()?.building) ||
      (isBusy && activeTaskSource === 'system') || activeTaskLabel === 'guard_equip' ||
      (!reviewing && !checkinFollow && Boolean(guardMode || continuousWork || activePlan || isBusy || bot.pathfinder?.isMoving?.()))
    );
  }

  const isActionStep = step => step.action && !['chat', 'memory', 'idle'].includes(step.action);
  function plannerSteps(decision) {
    return Array.isArray(decision.steps) && decision.steps.length
      ? decision.steps
      : [{ action: decision.action, args: decision.args || {} }];
  }

  async function dispatchPlannerDecision(decision, triggerEvent, { expectedEpoch = cancelEpoch } = {}) {
    if (!decision || !isSessionActive() || cancelEpoch !== expectedEpoch) return;
    const isIdleTick = triggerEvent?.type === 'proactive_idle_tick';
    const isAutonomousTick = isIdleTick || triggerEvent?.type === 'progress_checkin_15m';
    if (isAutonomousTick && isAutonomousExecutionBlocked(triggerEvent)) return;

    const review = isIdleTick && reviewTask();
    const following = isAutonomousTick && continuousWork?.mode === 'follow' ? continuousWork : null;
    const rawPreviewSteps = plannerSteps(decision);
    // 旧格式和本地兜底没有替换授权。被替换权重仅计当前任务（主人跟随/护卫 0.8，自主跟随/普通玩家任务 0.6，自主普通任务 0），新任务 priority 均由模型动态评定。
    if (isIdleTick && (decision.planMode === 'continue' || decision.planMode === 'idle')) {
      rememberSkip(decision);
      return;
    }
    if (review && decision.fallback) return;
    if (review && following) {
      if (decision.planMode === 'replace') {
        if (!canReplace(decision, review.info.weight)) return;
      } else if (decision.planMode || activePlan || isBusy) {
        return;
      }
    } else if (review && decision.planMode !== 'append' && !canReplace(decision, review.info.weight)) {
      return;
    }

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
        decision.landmark.category || 'landmark', bot.game?.dimension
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

    const defaultSender = triggerEvent?.sender || getOnlineOwnerName() || OWNER_USERNAME || '';
    // 稀有钓获只允许报喜和记忆，模型误返回的动作不能接管钓鱼任务。
    if (triggerEvent?.type === 'rare_fishing_loot') {
      if (decision.say && isOwnerOnline()) safeChat(decision.say);
      return;
    }
    const rawSteps = rawPreviewSteps;
    let actionable = rawSteps.filter(isActionStep);
    if (isAutonomousTick) {
      actionable = actionable.filter(s => !['build', 'upgrade_building', 'stop'].includes(s.action));
    }
    const switching = Boolean(
      review && decision.planMode === 'replace' && canReplace(decision, review.info.weight)
    );
    const freePlayStep = actionable.find(s => s.action === 'free_play');
    if (freePlayStep) {
      if (!featureFlags.freePlay) {
        if (triggerEvent?.type === 'chat') {
          safeChat('「猫猫可以自己玩一会」当前已关闭，可在控制面板重新开启喵~');
        }
        actionable = actionable.filter(s => s.action !== 'free_play');
      } else if (isAutonomousTick) {
        const fpQuota = worldSnapshot(false, triggerEvent.ownerActivity).proactiveState.freePlayQuota;
        if (!fpQuota?.allowed || guardMode) {
          actionable = actionable.filter(s => s.action !== 'free_play');
        } else {
          actionable = [freePlayStep];
        }
      }
    }
    const visiting = isAutonomousTick && actionable.some(s => s.action === 'tpa');
    const actor = following?.actor || defaultSender;
    const nearby = isAutonomousTick && ownerDistance(actor) <= 32;
    const helpStep = isIdleTick && nearby && !visiting && !switching && actionable.find(s => LIGHT_ACTIONS.has(s.action));
    const companionGift = Boolean(
      following && nearby && !visiting && !switching && !helpStep && actionable.length > 0 &&
      actionable.every(s => ['withdraw', 'craft', 'give', 'smelt', 'torch', 'follow'].includes(s.action)) &&
      actionable.some(s => ['craft', 'give', 'smelt'].includes(s.action))
    );
    if (visiting) {
      const onlineOwner = getOnlineOwnerName();
      const companion = followWork();
      if (companion && onlineOwner && String(companion.actor || '').toLowerCase() !== onlineOwner.toLowerCase()) return;
      if (!isIdleTick || !onlineOwner ||
          !worldSnapshot(false, triggerEvent.ownerActivity).proactiveState.proactiveTpaQuota.allowed) return;
      // 只执行一次探班。装备准备由 visitOwner 按实际维度处理，避免重复喝药。
      actionable = [{ action: 'tpa' }];
      if (following || rawSteps.some(s => s.action === 'follow')) actionable.push({ action: 'follow' });
    } else if (helpStep) {
      // 每轮只做一小批，但保留合成和递送等配套步骤。
      actionable = following ? [helpStep] : actionable.filter(s =>
        s === helpStep || ['follow', 'craft', 'give', 'torch'].includes(s.action));
    } else if (companionGift) {
      // 跟随途中允许就近顺手合成/烧炼并送给主人，结束后自动恢复跟随
      actionable = actionable.filter(s => s.action !== 'follow').slice(0, 3);
    } else if (following && !switching) {
      actionable = []; // 跟随途中不接远行或回家杂活（除非高优先级 replace）。
    }
    if (review && (!following || switching)) {
      // 先经过探班配额、就近协助与冷却判断，避免为了一个不能下发的计划中断旧工作。
      const first = actionable[0];
      if (!first || isTargetUnreachable(getStepCooldownKey(first))) return;
      if (first.action === 'goto' || first.action === 'fly_to') {
        const args = first.args ?? {};
        const landmark = args.landmark && structuredMemory.findLandmark(args.landmark, bot.game?.dimension);
        if (args.landmark && (!landmark || landmark.crossDimension)) return;
        if (!landmark && !(args.player && resolvePlayerTarget(bot, args.player).entity) &&
            !(Number.isFinite(clampCoordArg(args.x)) && Number.isFinite(clampCoordArg(args.z)))) return;
        if (first.action === 'fly_to' && (!featureFlags.elytraFlight || !elytraFlight)) return;
      }
      if (first.action === 'follow' && !resolvePlayerTarget(bot, first.args?.player || defaultSender).entity) return;
      if (['craft', 'withdraw', 'give'].includes(first.action) && !(first.args?.item || first.args?.name)) return;
      if (decision.planMode === 'append') {
        // 追加不能绕过探班/跟随/自由游玩约束，整组放不下就保留原队列，不截掉收尾步骤。
        if (visiting || actionable.some(s => s.action === 'follow' || s.action === 'free_play')) return;
        if (activePlan && !activePlan.steps.some(s => s.action === 'follow')) {
          if (activePlan.steps.length + actionable.length > MAX_PLAN_STEPS) return;
          activePlan.steps.push(...actionable.map(step => ({ ...step, autonomous: true })));
        } else if (continuousWork?.targetStack && !continuousWork.returning) {
          const steps = [...(continuousWork.next?.steps ?? []), ...actionable];
          if (steps.length > MAX_PLAN_STEPS) return;
          continuousWork.next = { steps };
        } else return;
        rememberSkip(decision);
        return;
      }
      if (guardMode) exitGuardMode('planner_replace');
      cancelActiveTask();
      bumpModeToken('idle');
      const notice = switchNotice(review.info.action, decision, first);
      ctx.pushOutcome('[自主换任务] ' + notice);
      if (isOwnerOnline()) {
        safeChat(notice);
        lastProactiveSayAt = Date.now();
      }
    } else if (isIdleTick && !following && decision.planMode === 'append') return;
    // 收到实际工作指令后抢占自主杂活；处于 follow 且为主人/被跟随对象发来新指令时直接切换，不再要求先喊「停下」。
    const tpaCompanion = actionable.length === 1 && actionable[0].action === 'tpa' && followOrGuardActor();
    const isFollowOrGuardTpa = tpaCompanion &&
      String(actionable[0].args?.player || defaultSender).toLowerCase() === tpaCompanion.toLowerCase();
    const isDuplicateFollow = actionable.length === 1 && actionable[0].action === 'follow' &&
      continuousWork?.mode === 'follow' &&
      String(actionable[0].args?.player || defaultSender).toLowerCase() === String(continuousWork.actor || '').toLowerCase();
    if (triggerEvent?.sender && isDuplicateFollow) {
      return { ok: true, mode: 'follow', alreadyFollowing: true };
    }
    const wantsRealWork = actionable.some(step => !['gift_food', 'mark_landmark'].includes(step.action));
    if (triggerEvent?.sender && wantsRealWork && !tpaCompanion) {
      if (activeTaskSource === 'autonomous' || canPreemptFollowByPlayer(defaultSender)) {
        cancelActiveTask();
      }
    }
    const activity = triggerEvent?.sender && actionable.length && currentActivity({ includePlanning: false });
    if (activity && !isFollowOrGuardTpa) {
      if (actionable.length === 1 && actionable[0].action === 'gift_food') {
        const args = actionable[0].args || {};
        return orderFood(triggerEvent.sender, args.dish || args.food || args.query || args.item, args.culture);
      }
      if (actionable.length === 1 && actionable[0].action === 'mark_landmark') {
        return executeSingleStep(actionable[0], defaultSender, triggerEvent);
      }
      if (actionable.some(s => !['stop', 'home', 'flee'].includes(s.action))) {
        const follow = actionable.length === 1 && actionable[0].action === 'follow';
        return explainBusy(activity, defaultSender, follow ? actionable[0].args?.player || defaultSender : null);
      }
    }
    // 玩家离线时不往空公屏刷话；在线时日常巡检做 4 分钟防刷屏节流
    if (!switching && decision.say && (isOwnerOnline() || triggerEvent?.sender)) {
      const isGiftOrTip = Boolean(decision.tipId) || (decision.steps || []).some((s) => s.action === 'give');
      if (!isIdleTick || isGiftOrTip || Date.now() - lastProactiveSayAt >= 240000) {
        safeChat(groundPlayerReply(bot, defaultSender, decision.say));
        if (isIdleTick) lastProactiveSayAt = Date.now();
      }
    }

    if (!actionable.length) {
      if (triggerEvent?.type === 'chat' && decision.emote) bodyLanguage?.trigger(decision.emote);
      return;
    }

    if (!visiting && actionable.length === 1 && ['stop', 'follow', 'tpa', 'flee', 'sethome', 'home', 'back'].includes(actionable[0].action)) {
      if (!isSessionActive() || cancelEpoch !== expectedEpoch) return;
      if (actionable[0].action === 'home' && triggerEvent?.type === 'chat') {
        return executeLocalIntent('go_home', defaultSender);
      }
      if (actionable[0].action === 'tpa' && isFollowOrGuardTpa) {
        interruptAssistForTpa(tpaCompanion);
        nightHomeStandby = false;
        if (bot.isSleeping) await wakeBotSafe(bot);
        await executeSingleStep(actionable[0], defaultSender, triggerEvent, null);
        return;
      }
      cancelActiveTask(actionable[0].action === 'stop' ? { pauseBuildReason: 'manual_stop' } : {});
      const res = await executeSingleStep(actionable[0], defaultSender, triggerEvent, null);
      if (actionable[0].action === 'follow' && res?.ok && isSessionActive() && cancelEpoch === expectedEpoch) {
        rememberSkip(decision);
      }
      return;
    }

    // 玩家在聊天里单独要求砍树时，自动走持续砍满一组（64个）流程，避免只砍 4 节就停
    if (
      triggerEvent?.type === 'chat' &&
      actionable.length === 1 &&
      actionable[0].action === 'mine' &&
      (actionable[0].args?.count == null || actionable[0].args.count === 64) &&
      isTreeMineTarget(actionable[0].args?.target || actionable[0].args?.block || 'log')
    ) {
      if (!isSessionActive() || cancelEpoch !== expectedEpoch) return;
      startContinuousWorkMode('tree', defaultSender, { silentStart: Boolean(decision.say) });
      rememberSkip(decision);
      return;
    }

    const planGoal = decision.goal || actionable.map((s) => s.action).join(' -> ');

    let retryRevision;
    await runExclusiveTask(`plan:${planGoal}`, async (signal) => {
      if (!isSessionActive() || signal.aborted || cancelEpoch !== expectedEpoch) return;
      if (triggerEvent?.sender && !actionable.every((s) => s.action === 'sleep')) {
        nightHomeStandby = false;
        if (bot.isSleeping) await wakeBotSafe(bot);
      }
      const myPlan = {
        goal: planGoal,
        steps: actionable,
        currentIndex: 0,
        startedAt: Date.now(),
      };
      activePlan = myPlan;
      if (isIdleTick || triggerEvent?.type === 'chat') rememberSkip(decision);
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
          myPlan.progress = undefined;
          const step = actionable[i];
          const cooldownKey = getStepCooldownKey(step);
          if ((isAutonomousTick || step.autonomous) && cooldownKey && isTargetUnreachable(cooldownKey)) {
            skipReview = null;
            stepLogs.push(`${step.action}:冷却跳过(${cooldownKey})`);
            console.log(`[Plan] 步骤 ${i + 1} (${step.action}) 目标 ${cooldownKey} 仍在不可达冷却期内，跳过`);
            if (i === actionable.length - 1) allOk = false;
            continue;
          }
          console.log(`[Plan] 执行步骤 ${i + 1}/${actionable.length}: ${step.action} ${JSON.stringify(step.args || {})}`);
          let res;
          try {
            res = step === helpStep
              ? await assistNearby(step, actor, triggerEvent, signal)
              : await executeSingleStep(step, defaultSender, step.autonomous ? { type: 'proactive_idle_tick' } : triggerEvent, signal);
          } catch (err) {
            // 寻路等宏可能抛出异常而非返回失败。真正的中断始终优先，不能触发补跑。
            if (signal.aborted || err?.name === 'AbortError' || !step.onFailure) throw err;
            res = { ok: false, reason: err?.message || 'step_error' };
          }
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
                res.reason === 'no_reachable_animals' ||
                res.reason === 'no_chest' ||
                res.reason === 'no_mature_crops' ||
                step.action === 'breed' ||
                step.action === 'fish')
            ) {
              markTargetUnreachable(cooldownKey, res.reason || 'failed');
            }
            skipReview = null;
            const skipFailure = step.onFailure ? step.onFailure === 'continue' : SOFT_SKIPPABLE_STEP_REASONS.has(res.reason);
            if (skipFailure && i < actionable.length - 1) {
              stepLogs.push(`${step.action}:跳过(${res.reason})`);
              console.log(`[Plan] 步骤 ${i + 1} (${step.action}) 无可执行目标 (${res.reason})，跳过并继续下一步`);
              continue;
            }
            if (step.onFailure === 'replan' && !triggerEvent?.retry && !following) retryRevision = taskRevision;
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
          if ((helpStep || visiting || companionGift) && isSessionActive() && !signal.aborted && cancelEpoch === expectedEpoch) {
            if (following && continuousWork === following) {
              followCompanion(actor, following);
            } else if (helpStep && !following && !continuousWork && ownerDistance(actor) > 4 && ownerDistance(actor) <= 48) {
              await gotoMacro(bot, { player: actor, range: 3, signal });
            }
          }
        }
      }
      if (allOk && triggerEvent?.type === 'chat' && isSessionActive() && cancelEpoch === expectedEpoch) {
        bodyLanguage?.trigger('nod');
      }
    }, { preserveContinuous: Boolean(following && !switching && (helpStep || visiting || companionGift)), source: isAutonomousTick ? 'autonomous' : 'player' });
    if (retryRevision === taskRevision && cancelEpoch === expectedEpoch && !reviewTask()) {
      const retry = { type: 'proactive_idle_tick', retry: true, note: '刚才的计划失败，请结合近期结果换个做法。' };
      if (!isAutonomousExecutionBlocked(retry)) await wakeSlowPlanner(retry, { expectedEpoch });
    }
  }

  async function wakeSlowPlanner(triggerEvent, { expectedEpoch = cancelEpoch, messageId = 0 } = {}) {
    if (!isSessionActive()) {
      return { ok: false, reason: restCycle.getBlockReason() || 'bot_offline' };
    }
    const myEpoch = expectedEpoch;
    // 采集批次可能很长，复盘前用已有的增量计数器采样一次，不额外轮询。
    if (triggerEvent.type === 'proactive_idle_tick' && continuousWork?.targetStack && !continuousWork.returning) {
      sampleCurrentHarvest?.();
    }
    const review = triggerEvent.type === 'proactive_idle_tick' ? reviewTask() : null;
    const revision = taskRevision;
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
      if (!triggerEvent.retry && now - lastAutonomousPlannerWakeAt < runtimeConfig.plannerCooldownMs) {
        console.log('[Planner] 自主规划冷却中，跳过本次唤醒');
        return { ok: false, reason: 'autonomous_cooldown' };
      }
      lastAutonomousPlannerWakeAt = now;
    }

    const plannerController = new AbortController();
    activePlannerControllers.set(plannerController, {
      kind: plannerKind,
      epoch: myEpoch,
      startedAt: now,
    });
    activePlanningCount = activePlannerControllers.size;

    let decision = null;
    let serverActivity;
    try {
      serverActivity = await queryOwnerActivityFromServer(bot, getOnlineOwnerName());
      if (!isSessionActive() || plannerController.signal.aborted || cancelEpoch !== myEpoch) {
        return { ok: false, stale: true, reason: 'stale_epoch' };
      }
      const snap = worldSnapshot(true, serverActivity);
      if (review) snap.taskReview = review.info;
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
      const prompt = ctx.buildPlannerPayload(enrichedTrigger);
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
      // 旧步骤刚完成也会改变决策依据，即使 cancelEpoch 和任务名都没变。
      if (triggerEvent.type === 'proactive_idle_tick') {
        const current = reviewTask();
        if (revision !== taskRevision || current?.task !== review?.task || current?.index !== review?.index) {
          return { ok: false, stale: true, reason: 'work_changed' };
        }
      }
      if (isAutonomousTick && isAutonomousExecutionBlocked(triggerEvent)) {
        console.log(`[Planner] Bot 当前已忙碌/离开空闲态，丢弃过期自主规划 (${triggerEvent.type})`);
        return { ok: false, stale: true, reason: 'autonomous_blocked' };
      }
      // 纯聊天只替代更旧的聊天，不能吞掉更早提出、此刻才返回的动作。
      if (messageId) {
        const action = plannerSteps(decision).some(isActionStep);
        if (messageId < (action ? latestPlayerAction : latestChatReply)) {
          return { ok: false, stale: true, reason: 'superseded' };
        }
        if (action) {
          latestPlayerAction = messageId;
          abortActivePlanners({ kind: 'autonomous' });
        } else latestChatReply = messageId;
      }
      const executionEvent = triggerEvent.type === 'proactive_idle_tick' ? { ...triggerEvent, ownerActivity: serverActivity } : triggerEvent;
      dispatchPlannerDecision(decision, executionEvent, { expectedEpoch: myEpoch }).catch((err) => {
        console.error('[Plan] 计划调度异常:', err.message);
      });
      return { ok: true, decision, epoch: myEpoch };
    }
    return { ok: false, reason: 'empty_decision' };
  }

  function checkManualResume() {
    const status = millenaireBuilder.getStatus();
    if (!status.activeJob) return { ok: false, reason: 'no_paused_job', message: '目前没有已暂停的建造任务呀~' };
    if (activeTaskSource === 'autonomous') {
      cancelActiveTask();
    }
    const activity = currentActivity({ includePlanning: false });
    if (activity) return { ok: false, reason: 'busy', message: '我正在' + activity + '，先叫我停下再继续施工喵~' };
    return millenaireBuilder.checkResumeSite();
  }

  async function executeLocalIntent(intent, username, meta = {}) {
    if (!isSessionActive()) {
      const reason = restCycle.getBlockReason() || 'bot_offline';
      return { ok: false, reason, error: getRestBlockMessage(reason) };
    }
    const actor = username || getOnlineOwnerName() || OWNER_USERNAME;

    const cooperativeTask = ['follow_player', 'toggle_guard', 'tpa_to_player', 'mine_wood', 'mine_ore',
      'start_fishing', 'deposit_chest', 'place_torch', 'go_sleep', 'go_back'].includes(intent);
    const tpaCompanion = intent === 'tpa_to_player' && followOrGuardActor();
    const tpaDuringFollowOrGuard = tpaCompanion && String(actor).toLowerCase() === tpaCompanion.toLowerCase();
    const isDuplicateLocalFollow = intent === 'follow_player' && continuousWork?.mode === 'follow' &&
      String(actor || '').toLowerCase() === String(continuousWork.actor || '').toLowerCase();
    if (isDuplicateLocalFollow) {
      return { ok: true, mode: 'follow', alreadyFollowing: true };
    }
    if (cooperativeTask && !tpaCompanion && (activeTaskSource === 'autonomous' || canPreemptFollowByPlayer(actor))) {
      // 玩家显式快捷指令/面板按钮始终优先抢占后台自主巡检杂活，并允许主人/被跟随对象直接从 follow 切任务
      cancelActiveTask();
    }
    const activity = cooperativeTask && !tpaDuringFollowOrGuard && currentActivity({ includePlanning: false });
    const sameGuardActor = Boolean(guardMode && guardOwner && actor && String(guardOwner).toLowerCase() === String(actor).toLowerCase());
    if (activity && !(intent === 'toggle_guard' && sameGuardActor)) {
      recentCommands.delete(normalizeCommandFingerprint({ intent, actor }));
      return explainBusy(activity, actor, intent === 'follow_player' ? actor : null);
    }

    if (intent === 'follow_player') {
      bumpCancelEpoch();
      abortActivePlanners();
      nightHomeStandby = false;
      exitGuardMode('follow_player');
      const myModeToken = bumpModeToken('follow');
      dangerPausedEpoch = -1;
      cancelActiveTask();
      if (bot.isSleeping) await wakeBotSafe(bot);
      const canonicalActor = (actor && resolvePlayerTarget(bot, actor).name) || actor;
      if (followCompanion(canonicalActor)) {
        continuousWork = { mode: 'follow', actor: canonicalActor, modeToken: myModeToken, source: 'player', startedAt: Date.now() };
        safeChat('来啦，我会一直跟着你！（发 stop 或 home 结束跟随）');
        return { ok: true, mode: 'follow', modeToken: myModeToken };
      } else {
        companionActionMode = 'idle';
        safeChat('还没跟上，稍后再叫我跟随，或发 tpwo 让我传过去吧~');
        bodyLanguage?.trigger('shake');
        return { ok: false, reason: 'target_out_of_range', modeToken: myModeToken };
      }
    } else if (intent === 'stop_action') {
      bumpCancelEpoch();
      abortActivePlanners();
      recentCommands.clear();
      voiceChatClient?.invalidatePendingTranscripts?.('stop_action');
      nightHomeStandby = false;
      exitGuardMode('stop_action');
      const myModeToken = bumpModeToken('idle');
      dangerPausedEpoch = -1;
      cancelActiveTask({ pauseBuildReason: 'manual_stop' });
      safeChat('好哒，先原地停下~');
      bodyLanguage?.trigger('nod');
      return { ok: true, mode: 'idle', modeToken: myModeToken };
    } else if (intent === 'tpa_to_player') {
      if (!actor) return { ok: false, reason: 'missing_actor', error: '未找到目标玩家' };
      if (tpaDuringFollowOrGuard) interruptAssistForTpa(tpaCompanion);
      nightHomeStandby = false;
      if (bot.isSleeping) await wakeBotSafe(bot);
      if (tpaDuringFollowOrGuard) {
        // 跟随/护卫期间响应拉人传送：保持原有跟随/护卫模式，避免发 tpwo 被拒或误退护卫
        bot.chat(`/tpa ${actor}`);
        safeChat('嗖的一下传送到你身边啦~');
        return { ok: true, preservedMode: guardMode ? 'guard' : 'follow' };
      }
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
      nightHomeStandby = false;
      exitGuardMode('go_home');
      bumpModeToken('idle');
      dangerPausedEpoch = -1;
      cancelActiveTask({ pauseBuildReason: 'manual_stop' });
      const res = await goHomeMacro(bot, { baseState });
      if (res.ok) {
        safeChat('嗖~回到咱们的小家啦，我先帮着打理基地！');
        return { ok: true };
      } else {
        safeChat(homeFailure(res.reason));
        bodyLanguage?.trigger('shake');
        return { ok: false, reason: res?.reason || 'no_home' };
      }
    } else if (intent === 'go_back') {
      bumpCancelEpoch();
      abortActivePlanners();
      nightHomeStandby = false;
      dangerPausedEpoch = -1;
      cancelActiveTask();
      const revision = taskRevision;
      const result = await goBackMacro(bot);
      if (!isSessionActive() || revision !== taskRevision) return { ok: false, reason: 'interrupted' };
      safeChat(result.ok ? '已经 /back 回到上一个位置啦~' : '发了 /back，可我还没确认传过去喵。可能还没有上一个位置。');
      return result;
    } else if (intent === 'pause_proactive') {
      bumpCancelEpoch();
      abortActivePlanners();
      voiceChatClient?.invalidatePendingTranscripts?.('pause_proactive');
      proactiveEnabled = false;
      pausedAtHome = true;
      nightHomeStandby = false;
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
      nightHomeStandby = false;
      const res = await runExclusiveTask('store', async (signal) => {
        if (bot.isSleeping) await wakeBotSafe(bot);
        return depositMacro(bot, { radius: 24, baseState, signal });
      }, { source: 'player' });
      if (!res) return { ok: false, reason: 'interrupted' };
      if (res?.ok) {
        safeChat(`已把 ${res.deposited} 件多余物资存进共享箱子啦（工具和食物留着呢）~`);
        bodyLanguage?.trigger('nod');
        return { ok: true, deposited: res.deposited };
      } else {
        const msg = res.message || '这次没存进去喵~';
        safeChat(msg);
        bodyLanguage?.trigger('shake');
        return { ok: false, reason: res?.reason || 'nothing_to_deposit', message: msg };
      }
    } else if (intent === 'place_torch') {
      nightHomeStandby = false;
      const res = await runExclusiveTask('torch', async (signal) => {
        if (bot.isSleeping) await wakeBotSafe(bot);
        return placeTorchMacro(bot, { baseState, signal });
      }, { source: 'player' });
      if (!res) return { ok: false, reason: 'interrupted' };
      if (res?.ok) {
        safeChat('插好火把啦，亮堂多了~');
        bodyLanguage?.trigger('nod');
        return { ok: true };
      } else {
        const msg = '我身上没火把也没煤和木棍呀~';
        safeChat(msg);
        bodyLanguage?.trigger('shake');
        return { ok: false, reason: res?.reason || 'no_torch_or_spot', message: msg };
      }
    } else if (intent === 'toggle_guard') {
      const rawGuardCmd = normalizeEchoText(meta?.message);
      const explicitEngage = rawGuardCmd === 'fight' || rawGuardCmd === '打怪' || rawGuardCmd === '保护我';
      if (explicitEngage && sameGuardActor) {
        safeChat('正在护卫你呢，放心交给我喵~');
        return { ok: true, mode: 'guard', guardMode: true, alreadyActive: true, modeToken };
      }
      const nextGuard = explicitEngage ? true : !guardMode;
      const myEpoch = bumpCancelEpoch();
      abortActivePlanners();
      nightHomeStandby = false;
      dangerPausedEpoch = -1;
      const canonicalGuardActor = (actor && resolvePlayerTarget(bot, actor).name) || actor;
      guardOwner = canonicalGuardActor;
      if (nextGuard) {
        const myModeToken = bumpModeToken('guard');
        cancelActiveTask();
        if (bot.isSleeping) await wakeBotSafe(bot);
        guardMode = true;
        const guardWork = { mode: 'guard', actor: guardOwner, modeToken: myModeToken, source: 'player', startedAt: Date.now() };
        continuousWork = guardWork;
        if (!elytraFlight?.getStatus?.()?.isFlying) {
          await runExclusiveTask('guard_equip', signal => equipNormanArmor(bot, signal),
            { preserveContinuous: true, source: 'player' });
        }
        if (
          !isSessionActive() ||
          !guardMode ||
          modeToken !== myModeToken ||
          cancelEpoch !== myEpoch ||
          continuousWork !== guardWork
        ) {
          return { ok: false, reason: 'superseded', modeToken };
        }
        followCompanion(guardOwner, guardWork);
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
      const res = await runExclusiveTask('sleep', (signal) => sleepMacro(bot, { radius: 20, signal }), { source: 'player' });
      if (!res) return { ok: false, reason: 'interrupted' };
      if (res?.ok) {
        safeChat('晚安喵~');
        return { ok: true };
      } else if (res?.reason === 'unsafe_dimension_bed_explosion') {
        const msg = '下界和末地不能放床睡觉哦，会直接炸床的喵！';
        safeChat(msg);
        bodyLanguage?.trigger('shake');
        return { ok: false, reason: res.reason, message: msg };
      } else {
        const msg = '附近没找到空床，或者现在还不能睡呢（你直接躺床就能跳过夜晚啦）~';
        safeChat(msg);
        bodyLanguage?.trigger('shake');
        return { ok: false, reason: res?.reason || 'cannot_sleep', message: msg };
      }
    } else if (intent === 'start_fishing') {
      return startContinuousWorkMode('fish', actor);
    } else if (intent === 'mine_wood') {
      return startContinuousWorkMode('tree', actor);
    } else if (intent === 'mine_ore') {
      return startContinuousWorkMode('mine', actor);
    } else if (intent === 'give_wand') {
      if (!actor) {
        const msg = '我看不到你的玩家名呀，你在游戏里打 /wand 也能直接领营造权杖哦~';
        safeChat(msg);
        return { ok: false, reason: 'missing_actor', message: msg };
      }
      bot.chat(`/execute as ${actor} run wand`);
      safeChat('给你递上 ✦ 千年村庄·营造权杖 ✦ 啦！右键地面预览，12秒内再右键确认开工，潜行右键打开蓝图菜单喵~');
      bodyLanguage?.trigger('nod');
      return { ok: true };
    } else if (intent === 'upgrade_building') {
      safeChat('请持营造权杖右键要升级的建筑，预览后12秒内再次右键确认。');
    } else if (intent === 'pause_build') {
      const res = millenaireBuilder?.pauseBuild({ reason: 'manual' });
      if (res?.ok) {
        buildPauseReason = 'manual_stop';
        safeChat('好哒，先把建造进度保存暂停啦，喊「继续建造」就能断点续建喵~');
        bodyLanguage?.trigger('nod');
        return { ok: true };
      } else {
        const msg = '目前没有正在施工的建筑哦~';
        safeChat(msg);
        return { ok: false, reason: res?.reason || 'no_active_build', message: msg };
      }
    } else if (intent === 'resume_build') {
      if (!millenaireBuilder) return { ok: false, reason: 'builder_not_ready' };
      const check = checkManualResume();
      if (!check.ok) {
        safeChat(check.message);
        return check;
      }
      nightHomeStandby = false;
      if (isSleepableNight(bot)) {
        nightBuildOverrideKey = getNightCycleKey(bot);
      }
      if (bot.isSleeping) await wakeBotSafe(bot);
      buildPauseReason = null;
      safeChat('收到，继续刚才的断点施工喵！');
      const res = await runExclusiveTask('resume_build', (signal) =>
        millenaireBuilder.resumeBuild({ signal })
      );
      if (res && !res.ok && res.reason === 'no_paused_job') {
        safeChat('目前没有已暂停的建造任务呀~');
      }
      return res || { ok: false, reason: 'interrupted' };
    } else if (intent === 'cancel_build') {
      const res = await millenaireBuilder?.cancelBuild();
      safeChat(res?.message || '当前没有施工任务。');
      return res || { ok: false, reason: 'no_active_build' };
    } else if (intent === 'gift_food') {
      if (!foodGifter) {
        safeChat('我还在准备村庄小厨房，稍等一下下喵~');
        return { ok: false, reason: 'food_gifter_not_ready' };
      }
      // 捧食窗口本身长达 10 秒，语音队列和面板无需等待领取。
      orderFood(actor, meta?.query || meta?.message || '', meta?.culture || '').then(res => {
        if (res?.ok === false && res.reason !== 'aborted') safeChat(res.error || '这份餐没能送到，再叫我一次吧喵~');
      }).catch(err => console.warn('[Food]', err.message));
      return { ok: true, started: true, message: '已接单，正在为 ' + actor + ' 准备美食' };
    } else if (intent.startsWith('emote_') && SUPPORTED_QUICK_INTENTS.has(intent)) {
      const id = intent.slice(6);
      bodyLanguage?.trigger(id, { force: true });
      const line = {
        beg: '喵呜~ 摸摸头嘛 (=^･ω･^=)',
        shy: '呜哇突然夸人家会害羞的啦喵 ⁄(⁄ ⁄•⁄ω⁄•⁄ ⁄)⁄',
        starry: '哇啊啊星星眼模式启动 ★ω★',
        sing: '啦啦啦~ 今天也是元气满满的一天喵 ♪',
        question: '嗯？怎么啦喵？',
        cry: '呜呜呜人家好委屈喵 T_T',
        angry: '哼！猫猫气鼓鼓啦，哄不好那种喵！',
      }[id];
      if (line) safeChat(line);
    } else if (intent === 'look_scene') {
      const snapshot = worldSnapshot(false, null, actor);
      const ownerPos = resolvePlayerTarget(bot, actor).entity?.position.offset(0, 1.2, 0);
      const targetPos = snapshot.playerLookingAt?.pos || ownerPos;
      const vis = await describeSceneWithVlm(bot, {
        question: meta?.message || '看看周围',
        targetPos,
        outPath: path.join(DATA_DIR, 'last_vision.png'),
        snapshot,
        viewerName: actor,
      });
      if (vis.ok) {
          lastVisionAt = new Date().toISOString();
          if (vis.description) lastVisionDesc = vis.description;
        }
      safeChat(vis.description);
    } else if (intent === 'mark_landmark') {
      const lmPos =
        (actor && resolvePlayerTarget(bot, actor).entity?.position) ||
        bot.entity?.position;
      const lm = structuredMemory.addLandmark(meta?.name, lmPos, 'landmark', bot.game?.dimension);
      if (lm) {
        safeChat(`记住啦！永久地标「${lm.name}」已登记在 (${lm.x},${lm.y},${lm.z}) 喵~`);
        bodyLanguage?.trigger('nod');
        return { ok: true, landmark: lm };
      } else {
        const msg = '告诉我这个地标想叫什么名字呀~';
        safeChat(msg);
        return { ok: false, reason: 'invalid_landmark_name', message: msg };
      }
    } else if (intent === 'tag_chest') {
      const chestIds = sharedContainerIds(bot);
      const nearestChest = chestIds.length ? bot.findBlock({ matching: chestIds, maxDistance: 12 }) : null;
      if (!nearestChest?.position) {
        const msg = '附近 12 格内没找到箱子或木桶呀，站到箱子旁边再叫我标记喵~';
        safeChat(msg);
        bodyLanguage?.trigger('shake');
        return { ok: false, reason: 'no_chest_nearby', message: msg };
      } else {
        const normalized = normalizeChestCategory(meta?.category);
        const rec = baseState.setChestCategory(nearestChest.position, normalized);
        const label = normalized ? (CHEST_CATEGORIES[normalized] || normalized) : '自动识别';
        safeChat(`记好啦！箱子 (${rec.x},${rec.y},${rec.z}) 已设为「${label}」分类箱，以后存东西优先按类放进去喵~`);
        bodyLanguage?.trigger('nod');
        return { ok: true, chest: rec };
      }
    } else if (intent === 'gift_gear') {
      const targetPlayer = actor && actor !== bot.username ? actor : OWNER_USERNAME;
      const res = await giftMillenaireGear(bot, {
        isFlying: () => Boolean(elytraFlight?.getStatus?.()?.isFlying),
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
      // 克隆计数，避免旧宏退出时改写断点。一轮采集只自动续做一次，防止反复撞回险地。
      if (followWork() || (continuousWork?.targetStack && !continuousWork.returning && !continuousWork.resumed)) {
        sampleCurrentHarvest?.();
        interruptedWork = { work: { ...continuousWork }, dimension: bot.game.dimension,
          position: bot.entity.position.clone(), after: now + 8000, expires: now + 60000 };
      } else if (interruptedWork) {
        interruptedWork.after = now + 8000;
      } else if (continuousWork?.resumed && !continuousWork.returning) {
        sampleCurrentHarvest?.();
        if (isOwnerOnline()) safeChat('附近反复遇险，这轮先停在' + describeWork(continuousWork) + '喵~');
      }
      exitGuardMode('flee_danger');
      cancelActiveTask({ preserveRetreat: true, pauseBuildReason: wasBuilding && !preserveManualStop ? 'danger' : null });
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
        await wakeBotSafe(bot);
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
      const wakeEpoch = cancelEpoch;
      scheduleSessionTimeout(() => {
        const job = millenaireBuilder?.getStatus?.()?.activeJob;
        if (
          !isSessionActive() ||
          !job || job.jobId !== pausedJob.jobId || (job.pausedReason !== 'night' && buildPauseReason !== 'night') ||
          cancelEpoch !== wakeEpoch || currentActivity({ includePlanning: false }) || bot.isSleeping || bot.health <= 0 ||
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
    const anyPlayerOnline = hasAnyOnlinePlayer();
    const sleepable = isSleepableNight(bot);
    const buildStatus = millenaireBuilder?.getStatus?.();
    const isBuildingNow = Boolean(buildStatus?.building);
    const hasNightPausedBuild = buildStatus?.activeJob?.pausedReason === 'night';
    const cycleKey = sleepable ? getNightCycleKey(bot) : null;
    if (!sleepable && nightBuildOverrideKey) {
      nightBuildOverrideKey = null;
    }
    const manualNightBuildOverride = Boolean(cycleKey && nightBuildOverrideKey === cycleKey);
    const playerFollowOrGuardActive = Boolean(followWork() || guardMode);
    const shouldSleepNow =
      featureFlags.autoNightHome &&
      sleepable &&
      !pausedAtHome &&
      !manualNightBuildOverride &&
      !playerFollowOrGuardActive &&
      (!anyPlayerOnline || isBuildingNow || hasNightPausedBuild);

    if (!shouldSleepNow) {
      if (nightHomeStandby) {
        const reason = !sleepable
          ? '天亮啦'
          : !featureFlags.autoNightHome
            ? '已关闭夜间自动回家开关'
            : pausedAtHome
              ? '已切换到手动暂停'
              : playerFollowOrGuardActive
                ? '正在陪伴或护卫玩家'
                : manualNightBuildOverride
                  ? '玩家要求夜间继续施工'
                  : '主人已上线';
        await exitNightHomeStandby(reason);
      }
      return;
    }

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
          if (ownerNowOnline || anyPlayerOnline) {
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
          (hasAnyOnlinePlayer() && !millenaireBuilder?.getStatus?.()?.activeJob)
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

    if (!bot.isSleeping && !isBusy && !followWork() && !guardMode && Date.now() >= nightSleepRetryAt) {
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

  // 15 秒基地发现和 60 秒库存巡检共用一把锁。非觅食库存刷新优先走 OP 瞬时扫箱（零走动、不挨个翻诺曼建筑箱子），
  // 仅取食或无 OP 扫箱能力时才物理开箱；跟随时只许原地伸手，真正离开取食时玩家指令可抢占。
  let inspectingSupply = false;
  const retrySupplyAfter = new Map();
  async function tendNearbySupply(forFood = false) {
    const epoch = cancelEpoch;
    const safe = () => isSessionActive() && cancelEpoch === epoch && isOwnerOnline() &&
      proactiveEnabled && !pausedAtHome && !nightHomeStandby && !bot.isSleeping && bot.health > 0 &&
      !interruptedWork && !deathRecoveryPromise && !inTacticalCombat(bot) && !bot.pvp?.target &&
      !foodGifter?.isGifting?.() && !bot.autoEat?.isEating && isSharedChestsEnabled();
    const stationary = () => !isBusy && !activePlan && !bot.getControlState('forward') && !bot.pathfinder?.isMoving?.();
    if (inspectingSupply || !safe() || bot.currentWindow) return;

    // 非取食纯库存同步：优先走 OP 瞬时扫描（有共享大仓库时只扫大仓库），无需停步也不挨个跑去开箱
    if (!forFood) {
      const hasWarehouses = (baseState.getWarehouses?.() || []).length > 0;
      const staleChests = baseState.getSharedChests().filter((c) => {
        if (hasWarehouses && !baseState.isWarehouseChest(c)) return false;
        const ms = chestSyncTime(c);
        return !ms || Date.now() - ms > CHEST_CONTENT_STALE_MS;
      });
      if (hasWarehouses || staleChests.length > 0) {
        const opRes = await scanChestsViaOp(bot, {
          baseState,
          warehousesOnly: hasWarehouses,
          positions: hasWarehouses ? null : staleChests.map((c) => ({ x: c.x, y: c.y, z: c.z })),
        }).catch(() => ({ supported: false }));
        if (opRes?.supported) return;
      }
    }

    if (!stationary()) return;
    const idle = !currentActivity({ includePlanning: false });
    if (!idle && !(continuousWork?.mode === 'follow' && isFollowActive(bot))) return;
    const now = Date.now();
    for (const [key, until] of retrySupplyAfter) if (until <= now) retrySupplyAfter.delete(key);
    const choice = pickNearbySupply(bot, baseState, {
      forFood, canWalk: idle && !activePlanningCount, skip: p => retrySupplyAfter.has(p.toString()),
    });
    if (!choice) return;
    inspectingSupply = true;
    try {
      const inspect = signal => inspectNearbySupply(bot, baseState, choice, {
        forFood, signal, allowed: () => safe() && (choice.walk || stationary()),
      });
      const ok = choice.walk ? await runExclusiveTask('local_chore:food', inspect) : await inspect();
      // 等关箱、归还移动控制权后再讨饭。只在确实拿到口粮时触发，巡检和玩家点单不发。
      if (ok && forFood && isSessionActive() && epoch === cancelEpoch && isOwnerOnline() && !inTacticalCombat(bot)) {
        bodyLanguage?.requestRations(safeChat);
      }
      if (ok === false && safe()) retrySupplyAfter.set(choice.block.position.toString(), now + CHEST_CONTENT_STALE_MS);
    } finally {
      inspectingSupply = false;
    }
  }

  function isChestInsideIgnoredVillageBuilding(cp) {
    if (!cp || !millenaireBuilder?.getStatus) return false;
    const status = millenaireBuilder.getStatus();
    const buildings = Array.isArray(status?.buildings) ? status.buildings : [];
    const hasWarehouse = (baseState.getWarehouses?.() || []).length > 0;
    const curDim = String(bot.game?.dimension || 'overworld').replace(/^minecraft:/, '').toLowerCase();
    const px = Math.floor(cp.x), py = Math.floor(cp.y), pz = Math.floor(cp.z);
    for (const b of buildings) {
      if (!b?.anchor || b.blueprintId === 'geminicat_warehouse' || b.status === 'demolishing') continue;
      const bDim = String(b.dimension || 'overworld').replace(/^minecraft:/, '').toLowerCase();
      if (bDim !== curDim) continue;
      // 诺曼商铺/工坊自带补货箱一律不纳入共享仓库；已有共享大仓库后，其余非仓库村庄建筑内的箱子也不再自动纳入
      const isShopBuilding = Boolean(b.shop || b.shopSummary || b.category === 'shop');
      if (!isShopBuilding && !hasWarehouse) continue;
      const ax = Math.floor(Number(b.anchor.x));
      const ay = Math.floor(Number(b.anchor.y));
      const az = Math.floor(Number(b.anchor.z));
      const span = Math.max(Number(b.width || 10), Number(b.depth || 10));
      const h = Math.max(4, Number(b.height || 8));
      if (px >= ax - 1 && px <= ax + span + 1 && pz >= az - 1 && pz <= az + span + 1 && py >= ay - 2 && py <= ay + h + 1) {
        return true;
      }
    }
    return false;
  }

  /** 轻量巡检周围基地设施：自动发现玩家放置的共享箱子 + 首次建家自动 /sethome */
  async function checkBaseAndSharedChests() {
    if (!isSessionActive()) return;
    try {
      const reg = bot.registry?.blocksByName;
      if (!reg) return;
      const needAutoSethome = Boolean(featureFlags.autoSethome && !baseState.getHome());
      const sharedChestsActive = isSharedChestsEnabled();
      const chestIds = (sharedChestsActive || needAutoSethome) ? sharedContainerIds(bot) : [];
      const chests = chestIds.length
        ? bot.findBlocks({ matching: chestIds, maxDistance: 18, count: 6 })
        : [];

      if (sharedChestsActive) {
        baseState.reconcileNearbyChests(bot);
        const hasWarehouse = (baseState.getWarehouses?.() || []).length > 0;
        if (!hasWarehouse) {
          const hadChestsBefore = baseState.getSharedChests().length > 0;
          let foundBrandNewChest = false;
          for (const cp of chests) {
            if (millenaireBuilder?.isTempChestPos?.(cp)) continue;
            if (isChestInsideIgnoredVillageBuilding(cp)) continue;
            const chestOpts = extractChestBlockOpts(bot.blockAt?.(cp), bot.game?.dimension);
            const isNew = baseState.touchSharedChestDiscovery(cp, chestOpts);
            if (isNew) {
              foundBrandNewChest = true;
            }
          }

          const hasChestMemory = ctx.memories.some((m) => isSharedChestDiscoveryMemory(m?.fact));
          const alreadyAnnounced =
            Boolean(baseState.isSharedChestAnnounced?.()) || hadChestsBefore || hasChestMemory;

          if (foundBrandNewChest && !alreadyAnnounced && isOwnerOnline() && Date.now() - lastChestNoticeAt > 120000) {
            lastChestNoticeAt = Date.now();
            baseState.markSharedChestAnnounced?.();
            ctx.addMemory(SHARED_CHEST_DISCOVERY_FACT);
            safeChat('看到你放箱子啦！以后咱俩共享用，我采到的物资都会收进去，缺合成材料也自己从里面拿喵~');
          } else if (foundBrandNewChest && alreadyAnnounced && !baseState.isSharedChestAnnounced?.()) {
            baseState.markSharedChestAnnounced?.();
          }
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

    const taskMs = Math.max(60000, Number(runtimeConfig.proactiveIntervalMs) || 240000);
    const checkinMs = Math.max(60000, Number(runtimeConfig.progressCheckinIntervalMs) || 900000);
    const scheduledAt = Date.now();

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

        const tickAt = Date.now();
        // 慢规划 LLM 冷却与失败退避：在线默认 4 分钟（面板最低 1 分钟），离线留守至少 10 分钟，每次连续空/失败计划 +4 分钟（上限 20 分钟）
        const baseLlmCooldownMs = ownerNowOnline
          ? Math.max(60000, taskMs)
          : Math.max(600000, taskMs);
        // 之前空闲寻活的失败退避不应延长新工作里的四分钟复盘周期。
        const backoffMs = reviewTask() ? baseLlmCooldownMs :
          Math.min(1200000, baseLlmCooldownMs + proactiveConsecutiveFailures * 240000);
        if (tickAt - (lastProactiveTickAt || scheduledAt) < backoffMs) {
          return;
        }

        // 每分钟只是检查到期；只有真正到期才消费一次。即便同轮恰遇聊天或战斗也不顺延。
        const ticket = skipReview;
        skipReview = null;
        if (ticket && ticket.revision === taskRevision && ticket.task === reviewTask()?.task) {
          lastProactiveTickAt = tickAt;
          console.log('[Proactive] 按主脑决定跳过本轮，下一轮恢复');
          return;
        }
        if (activePlanningCount > 0 || isAutonomousExecutionBlocked({ type: 'proactive_idle_tick' })) return;
        if (ownerNowOnline && Date.now() - lastPlayerChatAt < 30000) return;
        lastProactiveTickAt = tickAt;
        // 0ms 本地快捷巡检：在 home_keeping / owner_offline_chore 场景下，若有成熟农田或背包>=60%满，直接本地执行，不消耗慢规划 LLM 额度
        const quickSnap = worldSnapshot(true);
        const isRoutineChoreMode =
          quickSnap.companionMode === 'home_keeping' || quickSnap.companionMode === 'owner_offline_chore';
        if (isRoutineChoreMode && !reviewTask() && !quickSnap.proactiveState.proactiveTpaQuota.allowed) {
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

          // 若家附近有从未同步或已过期的共享箱子，先轻量看一眼刷新库存摘要，再判断烧矿/自维护合成
          if (quickSnap.base?.nearHome && hasSharedChests && isSharedChestsEnabled()) {
            const staleChest = baseState.pickStaleSharedChest?.({
              botPos: bot.entity?.position || null,
              maxDistance: 16,
            });
            if (staleChest) {
              await runExclusiveTask('local_chore:sync_shared_chests', async (signal) => {
                if (!isSessionActive() || signal.aborted) return;
                await syncStaleSharedChestsMacro(bot, { baseState, maxChests: 2, radius: 16, signal });
              }).catch(() => {});
            }
          }

          // 0ms 本地主动烧矿/烧木炭：在家且有粗矿（背包或共享箱>=4）或燃料不足（煤+木炭<8 且原木>=8）时自动开炉并入箱
          if (quickSnap.base?.nearHome && !isTargetUnreachable('smelt')) {
            const chestItems = isSharedChestsEnabled() ? baseState.getAggregatedChestItems() : {};
            const pool = { ...(quickSnap.inv || {}) };
            for (const [k, v] of Object.entries(chestItems)) pool[k] = (pool[k] || 0) + v;
            const totalFuel = (pool.coal || 0) + (pool.charcoal || 0);
            const totalLogs = Object.entries(pool).reduce((s, [k, v]) => s + (k.endsWith('_log') ? v : 0), 0);
            const totalPlanks = Object.entries(pool).reduce((s, [k, v]) => s + (k.endsWith('_planks') ? v : 0), 0);
            const oreTarget = ['raw_iron', 'raw_copper', 'raw_gold'].find((ore) => (pool[ore] || 0) >= 4);
            const smeltItem = oreTarget && (totalFuel >= 1 || totalPlanks >= 4)
              ? oreTarget
              : (totalFuel < 8 && totalLogs >= 8 ? 'charcoal' : null);
            if (smeltItem) {
              console.log(`[Proactive:Local] 在家检测到可烧炼任务 (${smeltItem})，0ms 本地执行烧炼+入箱`);
              await runExclusiveTask(`local_chore:smelt_${smeltItem}`, async (signal) => {
                if (!isSessionActive() || signal.aborted) return;
                const smeltRes = await smeltMacro(bot, { item: smeltItem, count: 8, baseState, signal });
                if (!isSessionActive() || signal.aborted) return;
                if (!smeltRes?.ok) {
                  markTargetUnreachable('smelt', smeltRes?.reason || 'failed');
                  return;
                }
                proactiveConsecutiveFailures = 0;
                if (hasSharedChests && isSharedChestsEnabled() && !isTargetUnreachable('store')) {
                  await depositMacro(bot, { radius: 24, baseState, signal }).catch(() => null);
                }
                if (!ownerNowOnline && isSessionActive()) {
                  baseState.addOfflineAccomplishment(smeltItem === 'charcoal' ? '在家烧制木炭补充燃料' : `在家熔炼 ${smeltRes.output || smeltItem}`);
                }
              });
              return;
            }
          }

          // 0ms 本地自维护合成：在家若缺少基础随身工具或火把偏少且共享箱+背包原料充裕（绝不消耗钻石/下界合金），自动借料补齐
          if (quickSnap.base?.nearHome && !isTargetUnreachable('craft')) {
            const chestItems = isSharedChestsEnabled() ? baseState.getAggregatedChestItems() : {};
            const invObj = quickSnap.inv || {};
            const pool = { ...invObj };
            for (const [k, v] of Object.entries(chestItems)) pool[k] = (pool[k] || 0) + v;
            const totalLogs = Object.entries(pool).reduce((s, [k, v]) => s + (k.endsWith('_log') ? v : 0), 0);
            const totalPlanks = Object.entries(pool).reduce((s, [k, v]) => s + (k.endsWith('_planks') ? v : 0), 0) + totalLogs * 4;
            const totalSticks = (pool.stick || 0) + Math.floor(totalPlanks / 2) * 4;
            const totalIron = pool.iron_ingot || 0;
            const totalCobble = (pool.cobblestone || 0) + (pool.cobbled_deepslate || 0);
            const totalFuel = (pool.coal || 0) + (pool.charcoal || 0);
            const hasPick = Object.keys(invObj).some((k) => k.endsWith('_pickaxe'));
            const hasSword = Object.keys(invObj).some((k) => k.endsWith('_sword'));
            const hasAxe = Object.keys(invObj).some((k) => k.endsWith('_axe'));
            const botTorches = invObj.torch || 0;

            let autoCraft = null;
            if (!hasPick && totalSticks >= 2) {
              if (totalIron >= 12) autoCraft = { item: 'iron_pickaxe', count: 1 };
              else if (totalCobble >= 6) autoCraft = { item: 'stone_pickaxe', count: 1 };
            } else if (!hasSword && totalSticks >= 1) {
              if (totalIron >= 12) autoCraft = { item: 'iron_sword', count: 1 };
              else if (totalCobble >= 4) autoCraft = { item: 'stone_sword', count: 1 };
            } else if (!hasAxe && totalSticks >= 2) {
              if (totalIron >= 12) autoCraft = { item: 'iron_axe', count: 1 };
              else if (totalCobble >= 6) autoCraft = { item: 'stone_axe', count: 1 };
            } else if (botTorches < 8 && totalFuel >= 4 && totalSticks >= 2) {
              autoCraft = { item: 'torch', count: 8 };
            }

            if (autoCraft) {
              console.log(`[Proactive:Local] 在家自维护补齐 ${autoCraft.item} x${autoCraft.count}（可借共享箱原料）`);
              await runExclusiveTask(`local_chore:craft_${autoCraft.item}`, async (signal) => {
                if (!isSessionActive() || signal.aborted) return;
                const cRes = await craftMacro(bot, { ...autoCraft, baseState, signal });
                if (!isSessionActive() || signal.aborted) return;
                if (!cRes?.ok) {
                  markTargetUnreachable('craft', cRes?.reason || 'failed');
                  return;
                }
                proactiveConsecutiveFailures = 0;
                if (!ownerNowOnline && isSessionActive()) {
                  baseState.addOfflineAccomplishment(`从共享箱取料补充 ${autoCraft.item} x${autoCraft.count}`);
                }
              });
              return;
            }
          }
        }

        await wakeSlowPlanner({
          type: 'proactive_idle_tick',
          note: ownerNowOnline
            ? '优先看主人活动，适合时探班或就近搭把手，跟随时不要离队。'
            : 'Owner logged off temporarily; quietly tend the base (mine wood/farm/fish/smelt/store into shared chests) with say="".',
        });
      } catch (err) {
        console.warn('[Proactive] 巡检定时器异常:', err.message);
      }
    }, 60000);

    progressTimerId = setInterval(async () => {
      try {
        if (!isSessionActive()) return;
        if (!proactiveEnabled || !featureFlags.guide121Enabled) return;
        if (nightHomeStandby || pausedAtHome || bot.isSleeping) return;
        if (!isOwnerOnline()) return;
        if (guardMode || (continuousWork && continuousWork.mode !== 'follow')) return;
        if (
          activePlan ||
          isBusy ||
          activePlanningCount > 0 ||
          inTacticalCombat(bot) ||
          Boolean(bot.pvp?.target) ||
          millenaireBuilder?.getStatus?.()?.building ||
          (!continuousWork && bot.pathfinder?.isMoving?.())
        ) {
          return;
        }
        await wakeSlowPlanner({
          type: 'progress_checkin_15m',
          note: 'Share 1 fresh 1.7.10+ new-version tip from guide121 (set tipId). If canCraftNow=true and owner is within 32 blocks, directly craft+give it!',
        });
      } catch (err) {
        console.warn('[Proactive] 进度科普定时器异常:', err.message);
      }
    }, checkinMs);
  }

  function buildPanelState() {
    const snap = worldSnapshot(false);
    const invItems = (bot.inventory?.items() ?? []).map((it) => ({
      name: it.name,
      displayName: it.displayName || it.name,
      count: it.count,
      slot: it.slot,
      enchants: extractItemEnchants(it),
    }));
    const slotName = (idx) => bot.inventory?.slots?.[idx]?.name || null;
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
      proactiveState: snap.proactiveState,
      freePlay: activeFreePlay ? { ...activeFreePlay } : null,
      ownerActivity: snap.ownerActivity,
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
      base: buildPanelBase(snap.inv),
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
        if (!millenaireBuilder?.getCatalogSummaries().some(bp => bp.id === id) || !/^[\w.\-\u4e00-\u9fa5]+$/.test(id)) {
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
        return executeLocalIntent('gift_food', player, { query, culture });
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
          const check = checkManualResume();
          if (!check.ok) return check;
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
    testVoice: async (payload = {}) => {
      const configOverride = getTtsPreviewConfig(payload, getLiveTtsConfig());
      const text = String(payload.text || '你好呀，今天一起去探险吧喵！').trim();
      const moodStyle = payload.moodStyle || structuredMemory.getMood().ttsStyle;
      if (payload.speak === false) {
        const result = await synthesizeTtsPcm48k(text, { moodStyle, configOverride });
        return { ok: result.ok, provider: result.provider, pcmSamples: result.pcm?.length || 0,
          error: result.ok ? null : 'TTS 合成失败，请检查音量和提供方配置' };
      }
      const speakResult = await voiceChatClient?.speakText(text, { moodStyle, configOverride })
        ?? { ok: false, reason: 'not_connected' };
      return {
        ok: speakResult.ok, provider: configOverride.provider, pcmSamples: speakResult.samples || 0,
        speakResult, voiceStatus: voiceChatClient?.getStatus() ?? null,
        reason: speakResult.reason, error: speakResult.ok ? null : speakResult.error || '游戏语音尚未连接',
      };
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
        snapshot: worldSnapshot(),
      });
      if (vis.ok && isSessionActive()) {
        lastVisionAt = new Date().toISOString();
        if (vis.description) lastVisionDesc = vis.description;
      }
      return vis;
    },
    pauseAtHome: async () => {
      const res = await dispatchPlayerCommand({
        username: getOnlineOwnerName() || (OWNER_USERNAME && OWNER_USERNAME !== 'YourMainMCName' ? OWNER_USERNAME : '主人'),
        intent: 'pause_proactive',
        source: 'panel',
      });
      return { ...res, state: buildPanelState() };
    },
    resume: async () => {
      const res = await dispatchPlayerCommand({
        username: getOnlineOwnerName() || (OWNER_USERNAME && OWNER_USERNAME !== 'YourMainMCName' ? OWNER_USERNAME : '主人'),
        intent: 'resume_proactive',
        source: 'panel',
      });
      return { ...res, state: buildPanelState() };
    },
    quickCmd: async (intent) => {
      const needsPlayer = ['tpa_to_player', 'follow_player', 'toggle_guard'].includes(intent);
      const fallbackOwner = OWNER_USERNAME && OWNER_USERNAME !== 'YourMainMCName' ? OWNER_USERNAME : '';
      const sender = getOnlineOwnerName() || fallbackOwner || (needsPlayer ? '' : '主人');
      const res = await dispatchPlayerCommand({
        username: sender,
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
        getOnlineOwnerName() ||
        (OWNER_USERNAME && OWNER_USERNAME !== 'YourMainMCName' ? OWNER_USERNAME : '主人');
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
        isFlying: () => Boolean(elytraFlight?.getStatus?.()?.isFlying),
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
          featureFlags.ttsOutput = isEnvFlagEnabled('TTS_ENABLED', true);
        }
        if (Object.keys(patch.envPatch).some(key => key.startsWith('TTS_'))) {
          runtimeConfig.tts = getTtsConfig();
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
        if ('FREE_PLAY_ENABLED' in patch.envPatch && !(patch.features && 'freePlay' in patch.features)) {
          featureFlags.freePlay = isEnvFlagEnabled('FREE_PLAY_ENABLED', true);
        }
        if (Object.keys(patch.envPatch).some((key) => key.startsWith('FREE_PLAY_'))) {
          const fpCfg = getFreePlayConfig();
          runtimeConfig.freePlayDurationMs = fpCfg.durationMs;
          runtimeConfig.freePlayMaxTurns = fpCfg.maxTurns;
          runtimeConfig.freePlayCooldownMinutes = fpCfg.cooldownMinutes;
          runtimeConfig.freePlayMaxPerHour = fpCfg.maxPerHour;
          runtimeConfig.freePlayMinTurnGapMs = fpCfg.minTurnGapMs;
          runtimeConfig.freePlayLeashRadius = fpCfg.leashRadius;
          runtimeConfig.freePlayEffort = fpCfg.effort || 'medium';
        }
      }
      const ttsPatch = patch.ttsConfig || patch.tts;
      if (ttsPatch && typeof ttsPatch === 'object') {
        const clearKey = ttsPatch.clearApiKey || ttsPatch.clear_ttsApiKey;
        runtimeConfig.tts = getTtsConfig({
          ...getLiveTtsConfig(),
          ...ttsPatch,
          apiKey: clearKey ? '' : ttsPatch.apiKey?.trim() || runtimeConfig.tts.apiKey,
        });
        featureFlags.ttsOutput = runtimeConfig.tts.enabled;
      }
      if (ttsPatch || patch.features?.ttsOutput !== undefined || patch.features?.voiceChat !== undefined ||
          Object.keys(patch.envPatch || {}).some(key => key.startsWith('TTS_') || key === 'VOICE_ENABLED')) {
        voiceChatClient?.interruptSpeech('settings_changed');
        const { provider, enabled } = getLiveTtsConfig();
        console.log(`[VoiceChat] 已热更新 provider=${provider} TTS=${enabled} VOICE=${featureFlags.voiceChat}`);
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
    protectSpawners(bot);
    patchBotDigTimeFor121(bot);
    console.log(`[MC] Bot ${bot.username} 已上线（version=${bot.version}, auth=${process.env.MC_AUTH || 'offline'}）！`);
    try {
      bot.autoEat.setOpts({
        priority: 'foodPoints',
        minHunger: 16,
        minHealth: bot.food >= 20 ? 0 : 15,
        bannedFood: [...new Set([...(bot.autoEat.opts?.bannedFood ?? []), ...RATION_EXCLUSIONS])],
      });
      // auto-eat 把低血量和饥饿作“或”判断。满饱食时普通食物吃不下，
      // 会反复抢走手中工具直到超时。复用生命/饱食更新，能吃时立即恢复低血量补食。
      bot.on('health', () => {
        const minHealth = bot.food >= 20 ? 0 : 15;
        if (bot.autoEat.opts?.minHealth !== minHealth) bot.autoEat.setOpts({ minHealth });
      });
      bot.autoEat.enableAuto();
    } catch (err) {
      console.warn('[AutoEat] 初始化提示:', err.message);
    }

    // 进服就发起语音握手，避免等待换装、寻路等初始化任务。
    voiceChatClient?.stop();
    voiceChatClient = attachVoiceChatClient(bot, {
      isEnabled: () => featureFlags.voiceChat,
      getHearDistance: () => runtimeConfig.voiceHearDistance,
      getSpeakDistance: () => Number(process.env.VOICE_SPEAK_MAX_DISTANCE || 32),
      getMoodStyle: () => structuredMemory.getMood().ttsStyle,
      getTtsConfig: getLiveTtsConfig,
      getEpoch: () => cancelEpoch,
      isAcceptingInput: () => isSessionActive(),
      isPriorityTranscript: (text) => {
        return ['stop_action', 'go_home', 'flee_danger'].includes(matchFastCommand(text, true)?.intent);
      },
      onTranscript: async (speaker, text, dist, meta = {}) => {
        await handleIncomingPlayerMessage(speaker, text, {
          source: 'voice',
          dist,
          expectedEpoch: meta?.externalEpoch ?? null,
        });
      },
      onStateChange: () => {},
    });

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
        isBusy || Boolean(continuousWork) || guardMode ||
        Boolean(activePlan) ||
        nightHomeStandby ||
        Boolean(millenaireBuilder?.getStatus?.()?.building),
      getOwnerEntity: () => resolvePlayerTarget(bot, OWNER_USERNAME).entity,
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
      onBuildComplete: ({ blueprint, building, initiator }) => {
        if (!isSessionActive()) return;
        if (building) {
          registerShopBuildingInPaper(building, 'world');
        }
        if (!featureFlags.millenaireFoodGift || !foodGifter) return;
        scheduleSessionTimeout(() => {
          if (!isSessionActive()) return;
          foodGifter?.triggerHousewarmingGift(blueprint?.culture || '', blueprint?.name || '', initiator)?.catch?.(() => {});
        }, 1200);
      },
    });
    if (sessionEnded || !isBotConnected()) return;
    bot.isTempChestPos = millenaireBuilder.isTempChestPos;
    ctx.setMillenaireBuilder(millenaireBuilder);

    miningPartner?.stop();
    miningPartner = attachMiningPartner(bot, {
      allowHazardWarning,
      isEnabled: () => featureFlags.miningPartner,
      getWork: followWork,
      isAvailable: () => isSessionActive() && !isBusy && !isRescuing() && !nightHomeStandby && !elytraFlight?.getStatus?.()?.isFlying,
      runTask: (label, fn) => runExclusiveTask(label, fn, { preserveContinuous: true, source: 'player' }),
      resumeFollow: work => followCompanion(work.actor, work),
      say: msg => safeChat(msg),
    });

    netherSurvival?.stop();
    waterSafety?.stop();
    waterSafety = attachWaterSafety(bot, {
      getOwner: () => followOrGuardActor() || getOnlineOwnerName(),
      baseState, findShore: nearestShore, say: safeChat,
      onEscapeCommand: () => {
        // Follow pauses in its physics tick and reacquires the live player on release.
        // Cancel stale work only on emergency teleport, never on a normal ascent.
        if (activeFreePlay || inTacticalCombat(bot) || bot.pvp?.target) return;
        const work = followWork();
        if (!activeTaskController && !activePlan && !continuousWork?.targetStack) return;
        cancelActiveTask({ preserveContinuous: Boolean(work), pauseBuildReason: 'danger' });
        if (work) followCompanion(work.actor, work);
      },
    });
    netherSurvival = attachNetherSurvival(bot, {
      getOwner: followOrGuardActor,
      findShore: nearestShore,
      structuredMemory,
      say: safeChat,
      isOpKitEnabled: () => featureFlags.opSelfKit && isOpSelfKitEnabled(),
      isEnabled: () => featureFlags.netherSurvival && !inTacticalCombat(bot),
      isBusy: () => isBusy || Boolean(elytraFlight?.getStatus?.()?.isFlying),
    });

    elytraFlight?.stop().catch(() => {});
    exploration?.stop();
    exploration = attachEndExploration(bot, {
      structuredMemory, say: safeChat, getOwner: followOrGuardActor,
      isBusy: () => inTacticalCombat(bot) || netherSurvival?.isRescuing?.() || waterSafety?.isRescuing() || elytraFlight?.getStatus?.()?.isFlying,
    });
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
      const variant = SKIN_VARIANTS.includes(rawVar)
        ? rawVar
        : isEnvFlagEnabled('CPM_3D_SKIN_ENABLED', false)
          ? 'kimono'
          : 'vanilla';
      if (variant !== 'vanilla' || rawVar === 'vanilla') {
        try {
          bot.chat(`/geminicat_skin ${bot.username} ${variant}`);
          console.log(`[CPM] 上线自动下发皮肤状态: ${variant}`);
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
        resumable && !currentActivity({ includeCheckpoint: false, includePlanning: false }) && !bot.isSleeping && bot.health > 0 &&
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
      const snap = worldSnapshot(false);
      ctx.updateSnapshot(snap);

      if (threatLoopBusy) return;
      threatLoopBusy = true;
      try {
        if (!isSessionActive()) return;
        if (
          !activeFreePlay &&
          restCycle.shouldTriggerRest({
            isFollowing: Boolean(followWork()) || isFollowActive(bot),
            isGuardMode: guardMode,
            isFlying: Boolean(elytraFlight?.getStatus?.()?.isFlying),
            isPaused: pausedAtHome || !hasOwnerJoinedThisSession,
          })
        ) {
          await triggerHumanlikeRestBreak();
          return;
        }
        await checkNightHomeState();
        if (!isSessionActive()) return;

        if ((bot.health ?? 0) <= 0 || bot.isSleeping) return;

        if (interruptedWork && Date.now() >= interruptedWork.expires) {
          dropRetreat('避险后等了一分钟还没法继续');
        }
        if (isRescuing()) return;
        // 自由游玩频道内部自带 400ms 险情监听与自动 defend+暂停续时，外层巡检不得强行 cancelActiveTask 打断
        if (activeFreePlay) return;
        const hazard = detectImmediateHazard(bot);
        // Adjacent lava is normal on a narrow Nether bridge. The follow lane
        // check and fire monitor handle it without cancelling the player's mode.
        if (hazard && !(hazard.kind === 'lava' && followWork() && featureFlags.netherSurvival)) {
          await executeLocalIntent('flee_danger', '', { reason: hazard.reason });
          return;
        }

        if (!inTacticalCombat(bot) && bot.inventory?.slots?.[45]?.name === 'shield' && !getActiveFoodOffer()) {
          await stowShield(bot);
        }
        // The 100 ms companion loop owns both kinds of follow, including combat and recovery.
        if (followWork() || inTacticalCombat(bot)) return;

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
          if (interruptedWork) {
            if (!recentlyHurt) resumeAfterRetreat();
            return;
          }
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
        if (!isBusy && (hasCloseCreeper || reachableHostiles.length >= 4)) {
          await runExclusiveTask('self_defense', signal => defendNearbyHostiles(bot, { maxRange: 20, signal }));
          return;
        }

        // 优先处理贴脸苦力怕或血量危急等即时保命场景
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

        const visibleNearby = reachableHostiles.slice(0, 8).map((h) => ({
          type: h.name,
          kind: h.entity.type,
          dist: Number(h.dist.toFixed(1)),
          dy: h.dy,
        }));
        // 评分同步完成，无异步窗口。仍沿用同一批最多 8 个可达目标。
        if (!isSessionActive() || (bot.health ?? 0) <= 0) return;
        const scoreHigh = scoreThreat({ hp: snap.hp, nearby: visibleNearby }).score >= 4;

        if (hasCloseCreeper || realLowHp || scoreHigh || (hasCloseThreat && (hp < 14 || isBusy))) {
          const hasWeapon = Object.keys(snap.inv).some((k) => k.endsWith('_sword') || k.endsWith('_axe'));
          const canEngage = nearest && isEngageableHostile(nearest.entity);

          if (!hasCloseCreeper && !realLowHp && hp >= 11 && hasWeapon && canEngage && !isBusy) {
            console.log(`[Threat] 附近有 ${nearest.name} (${Math.round(nearest.dist)}格)，血量健康且有武器，触发自卫反击`);
            await runExclusiveTask('self_defense', (signal) =>
              defendNearbyHostiles(bot, { maxRange: 12, signal })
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
          if (isSharedChestsEnabled()) await tendNearbySupply(true);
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
          await tendNearbySupply();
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
          isEnabled: () => featureFlags.opSelfKit && !followWork(),
          isBusy: () => isBusy || Boolean(activePlan),
        });
      } catch (err) {
        console.warn('[OpKit] 同步异常:', err.message);
      }
    }, 30000));

    if (sessionEnded || !isBotConnected()) return;
    // 3 & 4) 启动可热重置的 4 分钟自主多步规划 + 15 分钟新版本小向导
    rescheduleProactiveTimers();
  });

  // 只在空闲且仍需汇合时发起请求。期间收到新的明确指令就取消这次自动汇合。
  let pendingJoin = null;
  function tryJoinOwner(join) {
    if (pendingJoin !== join || !isSessionActive() || !featureFlags.autoTpOnJoin ||
        pausedAtHome || !bot.players?.[join.name] || cancelEpoch !== join.epoch) {
      if (pendingJoin === join) pendingJoin = null;
      return false;
    }
    const pos = resolvePlayerTarget(bot, join.name).entity?.position;
    if (pos && bot.entity?.position && pos.distanceTo(bot.entity.position) <= 18) {
      pendingJoin = null;
      return false;
    }
    if (currentActivity({ includePlanning: false }) || bot.isSleeping || bot.pathfinder?.isMoving?.()) {
      scheduleSessionTimeout(() => tryJoinOwner(join), 5000);
      return false;
    }
    pendingJoin = null;
    bot.chat(`/tpa ${join.name}`);
    return true;
  }

  bot.on('playerJoined', (player) => {
    if (!isSessionActive()) return;
    if (!player?.username || player.username === bot.username) return;
    if (!isOwner(player.username)) return;

    const wasReturning = hasOwnerJoinedThisSession;
    hasOwnerJoinedThisSession = true;
    ownerLeftAt = 0;
    offlineCapLogged = false;
    const ownerName = player.username;

    const join = { name: ownerName, epoch: cancelEpoch };
    pendingJoin = join;
    scheduleSessionTimeout(async () => {
      if (pendingJoin !== join || !isSessionActive() || !bot.players?.[ownerName]) return;
      await exitNightHomeStandby('主人上线汇合');
      if (pendingJoin !== join || !isSessionActive() || !bot.players?.[ownerName]) return;
      const activity = currentActivity({ includePlanning: false });
      const requested = tryJoinOwner(join);
      const welcome = wasReturning ? '欢迎回来喵！' : '欢迎上线喵！';
      const update = activity ? `我正在${activity}喵~` : requested ? '我发了汇合请求喵~' : '今天一起玩吧~';
      const canPeek = Array.isArray(baseState.state?.offlineAccomplishments);
      const pendingDone = canPeek ? [...baseState.state.offlineAccomplishments] : baseState.consumeOfflineAccomplishments();
      if (wasReturning && pendingDone.length > 0) {
        const summary = [...new Set(pendingDone)].slice(0, 3).join('、');
        const sent = safeChat(`${welcome}你不在时我做了${summary}。${update}`);
        if (sent) {
          if (canPeek) baseState.consumeOfflineAccomplishments();
        } else if (!canPeek) {
          for (const item of pendingDone) baseState.addOfflineAccomplishment(item);
        }
      } else {
        safeChat(welcome + update);
      }
    }, 2500);
  });

  // 玩家离开游戏后（曾进入过）自动回基地继续干杂活！
  bot.on('playerLeft', (player) => {
    if (!isSessionActive()) return;
    if (!player?.username || player.username === bot.username) return;
    const leftLower = player.username.toLowerCase();
    if (String(interruptedWork?.work.actor || '').toLowerCase() === leftLower) interruptedWork = null;
    const leftFollowOrGuard =
      (String(continuousWork?.actor || '').toLowerCase() === leftLower && ['follow', 'guard'].includes(continuousWork?.mode)) ||
      (guardMode && String(guardOwner || '').toLowerCase() === leftLower);
    if (leftFollowOrGuard) {
      exitGuardMode('player_left');
      if (String(continuousWork?.actor || '').toLowerCase() === leftLower && ['follow', 'guard'].includes(continuousWork?.mode)) {
        continuousWork = null;
      }
      stopFollowMacro(bot);
    }
    if (!isOwner(player.username) || !hasOwnerJoinedThisSession) return;
    taskRevision++;
    skipReview = null;
    pendingJoin = null;
    tracker.awaySince = null;
    ownerLeftAt = Date.now();
    offlineCapLogged = false;
    console.log(`[Presence] 主人 ${player.username} 暂时下线，猫猫切换为看家留守杂活模式（上限 ${runtimeConfig.offlineChoreMaxMinutes} 分钟）`);

    if (!activePlan && baseState.getHome() && !nightHomeStandby) {
      scheduleSessionTimeout(() => {
        if (!hasAnyOnlinePlayer() && !currentActivity({ includePlanning: false }) && !nightHomeStandby) {
          goHomeMacro(bot, { baseState }).catch(() => {});
        }
      }, 2000);
    }
  });

  // 拾取玩家丢来的装备/工具时自动穿戴护甲
  bot.on('playerCollect', async (collector) => {
    if (!isSessionActive()) return;
    if (collector !== bot.entity || !featureFlags.autoArmorEquip) return;
    scheduleSessionTimeout(async () => {
      if (!featureFlags.autoArmorEquip || followWork() || inTacticalCombat(bot)) return;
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

  bot.on('entityHurt', (entity, source) => {
    if (!isSessionActive() || !entity) return;
    // Mineflayer 在 1.21.11 会把 damage_event 的实际致伤者作为第二个参数。
    // 顺劈、摔伤或来源未知时不凭距离猜，避免把附近帮忙的铁傀儡当成敌人。
    if (source && (entity === bot.entity || entity === resolvePlayerTarget(bot, OWNER_USERNAME).entity)) {
      markNeutralMobProvoked(source);
    }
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
    const recoveryEpoch = cancelEpoch;
    if (deathRecoveryTimerId) {
      clearTimeout(deathRecoveryTimerId);
      sessionTimeouts.delete(deathRecoveryTimerId);
      deathRecoveryTimerId = null;
    }
    if (resolveDeathRecovery) {
      resolveDeathRecovery();
      resolveDeathRecovery = null;
    }
    const rawPos = bot.entity?.position;
    const pos = rawPos ? (typeof rawPos.clone === 'function' ? rawPos.clone() : { ...rawPos }) : null;
    const posText = pos ? `(${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)})` : '';
    const isDay = Boolean(bot.time?.isDay);
    const diedInNonOverworld = isNonOverworldDimension(bot);
    console.log(`[MC] Bot 死亡于 ${posText} (isDay=${isDay}, lava=${lastDeathCauseWasLava}, nonOverworld=${diedInNonOverworld})`);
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
          // 必须在 try 内退出，确保 finally 唤醒等待回捡结束的续建检查。
          if (cancelEpoch !== recoveryEpoch || !isSessionActive() || currentActivity({ includePlanning: false }) || bot.health <= 0) return;
          if (isDay && !lastDeathCauseWasLava && !diedInNonOverworld && featureFlags.autoBackOnDayDeath) {
            if (isOwnerOnline()) {
              safeChat(`呜呜刚才在 ${posText} 大意倒下了，趁白天我先自己 /back 回去捡装备喵~`);
            }
            await goBackMacro(bot);
            if (cancelEpoch === recoveryEpoch && isSessionActive() && !currentActivity({ includePlanning: false }) && bot.health > 0) {
              const pickupAc = new AbortController();
              await collectNearbyDrops(bot, pos || bot.entity?.position, pickupAc.signal, { radius: 8, maxDrops: 12, waitMs: 650 }).catch(() => {});
              await equipBestArmor(bot, { signal: pickupAc.signal }).catch(() => {});
            }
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
          if (deathRecoveryPromise === myPromise) {
            deathRecoveryPromise = null;
          }
          resolve();
        }
      }, 3500);
    });
    deathRecoveryPromise = myPromise;
  });

  // 监听系统消息：自动 /tpaccept（3s 去抖）+ 玩家进度欢呼 + 玩家阵亡 /back 提醒 + 识别自身岩浆死因
  bot.on('messagestr', (message, position) => {
    if (!isSessionActive()) return;
    const text = message.trim();
    if (!text || text.startsWith(PLAYER_STATE_PREFIX)) return;

    if (text.startsWith(bot.username) && /(lava|burned|flames)/i.test(text)) {
      lastDeathCauseWasLava = true;
    }

    // 玩家进度欢呼 & 里程碑记录
    const ownerName = getOnlineOwnerName() || OWNER_USERNAME;
    if (
      featureFlags.advancementCheers &&
      ownerName &&
      text.startsWith(ownerName) &&
      /(has made the advancement|has reached the goal|has completed the challenge|取得了进度|达成了目标|完成了挑战)/i.test(text)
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
      /(was slain|was shot|was blown up|went up in flames|suffocated in a wall|was fireballed by|was killed\b|was squashed|was impaled|fell from|fell out of|drowned|burned|blew up|hit the ground|tried to swim in lava|withered away|starved to death|froze to death|experienced kinetic energy|discovered the floor was lava|died)/i.test(text)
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

    // 普通玩家聊天（如“怎么要我打 /tpaccept”）绝不触发自动 /tpaccept
    if (position === 'chat' || /^<[^>]+>\s/.test(text)) return;

    const isTpaPrompt =
      /has requested (to teleport to you|that you teleport to them)/i.test(text) ||
      /请求传送到你|请求你传送到|\/tpaccept/i.test(text);

    if (!isTpaPrompt) return;
    if (Date.now() - lastTpAcceptAt < 3000) return;

    lastTpAcceptAt = Date.now();
    console.log(`[TPA] 检测到玩家传送请求，自动执行 /tpaccept: ${text}`);
    // 对方传来无需抢占本地任务。只有明确要求 Bot 移动时才停止旧路径。
    if (/teleport to them|请求你传送到|邀请你传送到/i.test(text)) {
      exitGuardMode('teleport_away');
      cancelActiveTask();
    }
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

    // 面板可用离线名字或“主人”代发指令，不能据此判定玩家上线。
    if (isOwner(actor) && (source !== 'panel' || isOwnerOnline())) {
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
        latestPlayerAction = ++messageSequence;
        abortActivePlanners({ kind: 'autonomous' });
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

    // 聊天换装只影响当前会话，面板负责保存下次启动的默认皮肤。
    const skin = matchSkinChange(cleanMsg);
    if (skin) {
      ctx.pushChat(actor, formattedChatMsg);
      bot.chat(`/geminicat_skin ${bot.username} ${skin}`);
      process.env.CPM_SKIN_VARIANT = skin;
      process.env.CPM_3D_SKIN_ENABLED = String(skin !== 'vanilla');
      const skinLabels = {
        kimono: '3D 星空和服',
        starry_dress: '3D 设定星空裙',
        winter_cloak: '3D 冬日雪绒红斗篷',
        vanilla: '原版 2D 皮肤',
      };
      safeChat(`好哒，这就换上「${skinLabels[skin] || skin}」喵~`);
      bodyLanguage?.trigger('happy');
      return { ok: true, accepted: true, route: 'skin_change', variant: skin };
    }

    // 0. 0ms 快捷指令直通（最高优先级）
    const fastMatched = matchFastCommand(cleanMsg, source === 'voice');
    if (fastMatched) {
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
        latestPlayerAction = ++messageSequence;
        abortActivePlanners({ kind: 'autonomous' });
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
    if (/(可爱|漂亮|好看|好萌|真萌|乖乖|摸摸头|贴贴|喜欢你)/.test(cleanMsg)) {
      bodyLanguage?.trigger('shy');
    } else if (/(谢谢|感谢|真棒|辛苦|干得好|太强|最棒|爱你|厉害|牛逼|好耶)/.test(cleanMsg)) {
      bodyLanguage?.trigger('happy');
    } else if (/[？?]$|(吗|呢)[？?]?$/.test(cleanMsg) && cleanMsg.length <= 36) {
      bodyLanguage?.trigger('question');
    }

    // 三个主动输入入口共用同一份对话历史。只有主脑确认有动作后才能抢占工作。
    const messageId = ++messageSequence;
    ctx.pushChat(actor, formattedChatMsg);
    const planEpoch = cancelEpoch;
    const planRes = await wakeSlowPlanner(
      { type: 'chat', sender: actor, message: cleanMsg, source },
      { expectedEpoch: planEpoch, messageId }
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

  // Mineflayer 的旧聊天正则也匹配 [Alice: 命令回执]。message 先于正则派发，
  // 只排除同一个系统消息对象，进度、死亡等 messagestr 监听器仍然接收它。
  const systemMessages = new WeakSet();
  bot.on('message', (original, position) => {
    if (original && typeof original === 'object' && ['system', 'game_info'].includes(position)) {
      systemMessages.add(original);
    }
  });
  bot.on('chat', async (username, message, _translate, original) => {
    if (systemMessages.has(original)) return;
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
      const variant = SKIN_VARIANTS.includes(rawVar)
        ? rawVar
        : isEnvFlagEnabled('CPM_3D_SKIN_ENABLED', false)
          ? 'kimono'
          : 'vanilla';
      if (variant !== 'vanilla' || rawVar === 'vanilla') {
        try {
          bot.chat(`/geminicat_skin ${bot.username} ${variant}`);
          console.log(`[CPM] 上线自动下发皮肤状态: ${variant}`);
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
          resumable && !currentActivity({ includeCheckpoint: false, includePlanning: false }) && !bot.isSleeping && bot.health > 0 &&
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

function buildPanelBase(botInv = {}) {
  const chestInv = baseState.getAggregatedChestItems();
  const introducedIds = baseState.getIntroducedTips();
  return {
    home: baseState.getHome(),
    sharedChests: baseState.getSharedChests(),
    aggregatedChestItems: chestInv,
    introducedTips: introducedIds,
    next121Tips: selectRelevant121Suggestions({ botInv, chestInv, introducedIds }),
  };
}

function buildOfflinePanelState() {
  const publicTts = getPublicTtsStatus(getLiveTtsConfig());
  let offlineVillage = { buildings: [], activeJob: null };
  try {
    if (fs.existsSync(buildingsPath)) {
      offlineVillage = JSON.parse(fs.readFileSync(buildingsPath, 'utf-8')) || offlineVillage;
    }
  } catch {}
  return {
    connected: false,
    username: process.env.MC_USERNAME || 'GeminiCat',
    version: process.env.MC_VERSION || '1.21.11',
    ownerUsername: OWNER_USERNAME && OWNER_USERNAME !== 'YourMainMCName' ? OWNER_USERNAME : '',
    ownerOnline: false,
    hasOwnerJoinedThisSession: false,
    companionMode: 'offline',
    proactiveEnabled: true,
    freePlay: null,
    pausedAtHome: false,
    guardMode: false,
    isBusy: false,
    isPlanning: false,
    vitals: { hp: 20, food: 20, pos: null, time: 'day', held: 'empty', freeSlots: 36, ownerDist: null },
    equipment: { head: null, torso: null, legs: null, feet: null, offhand: null, hand: null },
    inventory: [],
    activePlan: null,
    recentOutcomes: ctx.recentOutcomes,
    memories: ctx.memories.slice(-12),
    recentChat: ctx.recentChat,
    base: buildPanelBase(),
    planner: getPlannerTelemetry(),
    voice: {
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
      enabled: featureFlags.opSelfKit && isOpSelfKitEnabled(),
      ironKitUnlocked: baseState.isIronKitUnlocked(),
      warehouseIron: computeWarehouseIronCount(baseState),
      threshold: getIronUpgradeThreshold(),
      protectedItems: 0,
    },
    structuredMemory: structuredMemory.getStateForPanel(),
    lastVisionAt: null,
    runtimeConfig: {
      ...runtimeConfig,
      tts: publicTts,
    },
    featureFlags: { ...featureFlags },
  };
}

function applyGlobalSettings(patch = {}) {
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
    const envToFlag = [
      ['AUTO_NIGHT_HOME', 'autoNightHome'],
      ['BODY_LANGUAGE', 'bodyLanguage'],
      ['EVENT_CHATTER', 'eventChatter'],
      ['SMOOTH_FOLLOW', 'smoothFollow'],
      ['VOICE_ENABLED', 'voiceChat'],
      ['TTS_ENABLED', 'ttsOutput'],
      ['OP_SELF_KIT', 'opSelfKit'],
      ['MINING_PARTNER', 'miningPartner'],
      ['MILLENAIRE_FOOD_GIFT', 'millenaireFoodGift'],
      ['SHARED_CHESTS_ENABLED', 'sharedChestEnabled'],
      ['NETHER_SURVIVAL', 'netherSurvival'],
      ['ELYTRA_FLIGHT', 'elytraFlight'],
      ['AUTO_REST_BREAK', 'autoRestBreak'],
      ['FREE_PLAY_ENABLED', 'freePlay'],
    ];
    for (const [envKey, flagKey] of envToFlag) {
      if (envKey in patch.envPatch && !(patch.features && flagKey in patch.features)) {
        featureFlags[flagKey] = isEnvFlagEnabled(envKey, true);
      }
    }
    if (Object.keys(patch.envPatch).some((key) => key.startsWith('FREE_PLAY_'))) {
      const fpCfg = getFreePlayConfig();
      runtimeConfig.freePlayDurationMs = fpCfg.durationMs;
      runtimeConfig.freePlayMaxTurns = fpCfg.maxTurns;
      runtimeConfig.freePlayCooldownMinutes = fpCfg.cooldownMinutes;
      runtimeConfig.freePlayMaxPerHour = fpCfg.maxPerHour;
      runtimeConfig.freePlayMinTurnGapMs = fpCfg.minTurnGapMs;
      runtimeConfig.freePlayLeashRadius = fpCfg.leashRadius;
      runtimeConfig.freePlayEffort = fpCfg.effort || 'medium';
    }
    if (Object.keys(patch.envPatch).some((key) => key.startsWith('TTS_'))) {
      runtimeConfig.tts = getTtsConfig();
    }
  }
  const ttsPatch = patch.ttsConfig || patch.tts;
  if (ttsPatch && typeof ttsPatch === 'object') {
    const clearKey = ttsPatch.clearApiKey || ttsPatch.clear_ttsApiKey;
    runtimeConfig.tts = getTtsConfig({
      ...getLiveTtsConfig(),
      ...ttsPatch,
      apiKey: clearKey ? '' : ttsPatch.apiKey?.trim() || runtimeConfig.tts.apiKey,
    });
    featureFlags.ttsOutput = runtimeConfig.tts.enabled;
  }
  return { timerChanged };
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
      try {
        const state = activeSessionApi ? activeSessionApi.getState() : buildOfflinePanelState();
        res.end(JSON.stringify({ ...state, restCycle: restCycle.getStatus() }));
      } catch (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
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
        const playerName = String(payload?.player || (kind === 'claim_offer' ? '' : OWNER_USERNAME || '主人')).replace(/[\r\n]+/g, ' ').trim();
        const itemName = String(payload?.itemName || '好吃的').replace(/[\r\n]+/g, ' ').trim();
        const alcoholic = Boolean(payload?.alcoholic);
        let claimed = false;

        if (activeSessionApi?.isSessionActive?.() && currentBot && currentBot.entity) {
          const targetPlayer = resolvePlayerTarget(currentBot, playerName).entity;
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
            const offer = getActiveFoodOffer();
            claimed = claimActiveFoodOffer(playerName);
            if (!claimed && offer?.intendedRecipient && offer.intendedRecipient.toLowerCase() !== playerName.toLowerCase()) {
              res.writeHead(200);
              res.end(JSON.stringify({ ok: true, claimed, reason: 'wrong_recipient', intendedRecipient: offer.intendedRecipient }));
              return;
            }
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
        if (!SKIN_VARIANTS.includes(variant)) {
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
        if (payload.action === 'update_settings') {
          const patch = payload.settings || {};
          const state = activeSessionApi
            ? activeSessionApi.applySettings(patch)
            : (() => {
                applyGlobalSettings(patch);
                return { ...buildOfflinePanelState(), restCycle: restCycle.getStatus() };
              })();
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, state }));
          return;
        }
        if (payload.action === 'set_chest_category' && payload.pos) {
          if (activeSessionApi) {
            const result = activeSessionApi.setChestCategory(payload.pos, payload.category);
            sendControlResult(result);
          } else {
            const pos = payload.pos;
            const valid = pos && Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y)) && Number.isFinite(Number(pos.z));
            if (!valid) {
              sendControlResult({ ok: false, error: 'Invalid chest coordinates' });
            } else {
              const rec = baseState.setChestCategory({ x: Number(pos.x), y: Number(pos.y), z: Number(pos.z) }, payload.category);
              sendControlResult({ ok: Boolean(rec), chest: rec, state: { ...buildOfflinePanelState(), restCycle: restCycle.getStatus() } });
            }
          }
          return;
        }
        if (payload.action === 'test_provider' && payload.provider) {
          const result = await testProviderConnection(payload.provider, payload.overrides);
          res.writeHead(200);
          res.end(JSON.stringify(result));
          return;
        }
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
        } else if (payload.action === 'mill_gear') {
          const result = await activeSessionApi.giftMillGear({
            query: payload.query || 'random',
            forBot: Boolean(payload.forBot),
            count: Number(payload.count || 1),
          });
          sendControlResult(result);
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
