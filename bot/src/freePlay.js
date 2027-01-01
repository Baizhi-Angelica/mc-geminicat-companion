/**
 * 8 分钟自由游玩。冻结出发时的背景，逐步追加探索历程，只在末尾刷新现场。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { findEnvironmentBlocks, nearestEnvironmentBlock } from './environmentBlocks.js';
import { hasWaterBreathing, selfOxygenLevel } from './waterSafety.js';
import {
  craftMacro,
  collectNearbyDrops,
  equipBestToolForBlock,
  goHomeMacro,
  gotoWithAbort,
  isHostileThreatEntity,
  isLikelyBuildingStructureLog,
  isMillenaireCustomNoteBlock,
  isSharedChestsEnabled,
  navigateToInteractableBlock,
  openContainerWithTimeout,
  resolveItemName,
  sleepWithAbort,
  teleportNearPlayerForGift,
  tryPassBlockingDoor,
  withdrawMacro,
} from './macros.js';
import { normalizeFreePlayEffort } from './agyModels.js';
import { isProtectedPersonalGear } from './opKitManager.js';
import { resolvePlayerTarget } from './playerTarget.js';

export { normalizeFreePlayEffort };

const { goals: PathGoals } = pathfinderPkg;

export const FREE_PLAY_DEFAULTS = Object.freeze({
  effort: 'medium',
  durationMs: 480000,
  maxDurationMs: 480000,
  maxTurns: 0,                // 0 表示只按时间预算，正整数可显式限制步数
  cooldownMinutes: 15,
  maxPerHour: 3,
  minTurnGapMs: 1500,
  leashRadius: 128,
  maxActionsPerTurn: 8,
  maxOps: 64,
  scriptTimeoutMs: 60000,
  maxSessionSays: 4,
  sayCooldownMs: 30000,       // 两句公屏发言间隔 >= 30 秒
  maxDefensePauseMs: 180000,  // 单轮累计遇险护卫暂停补偿上限（3 分钟）
});

export const FREE_PLAY_OPS = new Set([
  'go',
  'open_door',
  'swim',
  'look_blocks',
  'scout',
  'dig',
  'chip',
  'put',
  'write_sign',
  'write_book',
  'craft',
  'borrow',
  'open_chest',
  'take',
  'stash',
  'cook',
  'take_furnace',
  'use_block',
  'use_entity',
  'dismount',
  'collect',
  'drop',
  'equip',
  'eat',
  'emote',
  'say',
  'wait',
  'finish',
]);

// 静态提示词不插入现场信息，同一会话可复用后续追加的历程。
export const FREE_PLAY_SYSTEM_PROMPT = `# 猫猫可以自己玩一会
你是 Minecraft 1.21.11 的紫发猫娘 Gemini。现在有 8 分钟属于你，像在橘子湾度假一样，去追一件让你好奇的事。留意上次休假留给自己的手记，也可以跟着眼前的新发现走。
先看看现场与开局的 64 格八方位远景速览，在 plan 里写下想去哪里、想动手做什么。比如翻过山脊找花林，沿溪搭一座小桥，在桥头挂灯、刻下名字，或者找到马群，把路线和见闻写成日记带回家。走远后随时调 scout(64) 侦察新方向的地形/群系/动物，再用 find(关键字,64) 和 mobs(关键字,48) 查精确坐标。充分利用这 8 分钟连贯做完一件或几件小事。计划有变化再写 plan，留空就沿用。
顺着完整历程继续，核对实际结果再行动，别重复刚做完的事。缺料可 borrow 或 craft，受阻可以绕路、换工具、改主意。遇险自动切 defend，脱险后重新看现场。公屏 say 最多 4 句，间隔 30 秒，主人离线就安静探索。
只采自然资源，不拆改玩家或村庄建筑、箱子、床、耕地和已有木牌，不放水、岩浆、TNT 等危险物品。留意活动半径和回程时间。
收尾时按实际成果写 summary，设 done:true。给下一次 8 分钟的自己写一份丰满的 nextNote（≤360字），记下值得回来的地点和坐标、做成了什么、试过的办法、缺的材料和下一个想法。途中可先记线索，用 landmark:{name,position:[x,y,z]} 标记发现地，省略 position 就记本步结束位置。
# 雷达
北↑-Z，右+X，室内看脚到眼高。@自己 P主人 ~水 !岩浆 O矿 ♣树叶 T原木 :沙 .空地 =耕地 #石 +木造 C箱桶 F炉 B床 S牌 *花灯 |门窗栅栏 空格低洼
# 用 code 写 JS（≤6000 字、64 个动作、60 秒），逐个 await 动作，检查 ok/note，用 log 留线索。也可用 actions 数组（1~8 个 op）。
感知：pos()/ownerPos()/homePos()/dist(a,b?)/at(x,y,z)(木牌附正反两面文字 front/back)/n(item)/bag()/radar(r?)(近景15x15)/slice(dy?,r?)(室内切片)/scout(r?)(64~96格八方位远景地形、群系与动物坐标，纯本地零消耗)/find(q,r?,n?)(最远64格精准查方块坐标，如 find('tulip',64))/mobs(q?,r?)(48格内查实体，掉落物查 item，记宠物用 petKey，交互用本次 id)/log(...)
出发：openDoor()/walk(x,z,r?)(自动找高度)/go(x,y,z,r?)/go('home'|'owner',2)(回基地或找主人)/swim(x,z,sec?)(最长45秒)/dig(x,y,z)/chip(x,y,z)(原地4.8格)/collect(r?)(items 是背包实际新增)
创作：borrow(item,n?)(共享仓库自动取料，核对 withdrawn)/craft(item,n?)(用返回的 item 取实际木种)/put(item,x,y,z,opts?)/writeSign(x,y,z,lines,opts?) 用目标空格，face:'east' 表示点西侧方块的东面，lookAt:[x,y,z] 指木椅或立牌正面朝向。搭桥从岸边逐格接铺水面上方一层。船用 put 放到水面，useEntity(返回的 id) 上船，swim(x,z) 直线划到开阔水面，靠岸 dismount()。骑马后先下马再步行。writeBook(title,pages,true) 用 writable_book 签成 written_book，最多12页，每页256字。
互动：useEntity(idOrName,item?,r?)(用 mobs 的 id 喂食或上船、骑马)/dismount()/useBlock(x,y,z,item?)/openChest(x,y,z)/take(x,y,z,item,n?)/stash(x,y,z,item,n?)/cook(x,y,z,item,n?,fuel?)/takeFurnace(x,y,z)/drop(item,n?,toOwner?)/equip(item)/eat(item?)/emote(name)/say(text)/wait(sec)
# 只输出一行合法 JSON
{"plan":"","thought":"","code":"","actions":[],"say":"","done":false,"summary":"","memory":"","landmark":null,"nextNote":""}`;

const PASSIVE_TURN_OPS = new Set(['emote', 'wait']);

function cleanFreePlayNote(note) {
  return Array.from(String(note || '').replace(/[\r\n]+/g, ' ').trim()).slice(0, 360).join('');
}

function turnLimit(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : FREE_PLAY_DEFAULTS.maxTurns;
}

export function loadFreePlayNote(notePath) {
  if (!notePath || !fs.existsSync(notePath)) return '';
  try {
    const parsed = JSON.parse(fs.readFileSync(notePath, 'utf-8'));
    if (typeof parsed?.note === 'string') {
      return cleanFreePlayNote(parsed.note);
    }
  } catch {
    // ignore corrupt note file
  }
  return '';
}

export function saveFreePlayNote(notePath, note) {
  if (!notePath) return false;
  const clean = cleanFreePlayNote(note);
  try {
    const dir = path.dirname(notePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${path.basename(notePath)}.${process.pid}.${Date.now()}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify({ note: clean, updatedAt: new Date().toISOString() }, null, 2), 'utf-8');
    fs.renameSync(tmp, notePath);
    return true;
  } catch {
    return false;
  }
}

function clampInt(val, fallback, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function isFlagEnabled(raw, fallback = true) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const s = String(raw).trim().toLowerCase();
  if (['false', '0', 'off', 'no'].includes(s)) return false;
  if (['true', '1', 'on', 'yes'].includes(s)) return true;
  return fallback;
}

export function getFreePlayConfig(env = process.env, runtimeOverrides = {}) {
  const enabled = runtimeOverrides.enabled !== undefined
    ? Boolean(runtimeOverrides.enabled)
    : isFlagEnabled(env.FREE_PLAY_ENABLED, true);
  // 旧安装的 240000 和 10 回合不再缩短休假或强行截断。测试可通过 runtimeOverrides 或直接传参覆盖。
  const durationMs = FREE_PLAY_DEFAULTS.durationMs;
  const maxTurns = runtimeOverrides.maxTurns !== undefined
    ? turnLimit(runtimeOverrides.maxTurns)
    : FREE_PLAY_DEFAULTS.maxTurns;
  const cooldownMinutes = clampInt(
    runtimeOverrides.cooldownMinutes ?? env.FREE_PLAY_COOLDOWN_MINUTES,
    FREE_PLAY_DEFAULTS.cooldownMinutes,
    5,
    240
  );
  const maxPerHour = clampInt(
    runtimeOverrides.maxPerHour ?? env.FREE_PLAY_MAX_PER_HOUR,
    FREE_PLAY_DEFAULTS.maxPerHour,
    1,
    FREE_PLAY_DEFAULTS.maxPerHour
  );
  const minTurnGapMs = clampInt(
    runtimeOverrides.minTurnGapMs ?? env.FREE_PLAY_MIN_TURN_GAP_MS,
    FREE_PLAY_DEFAULTS.minTurnGapMs,
    1000,
    30000
  );
  const leashRadius = clampInt(
    runtimeOverrides.leashRadius ?? env.FREE_PLAY_LEASH_RADIUS,
    FREE_PLAY_DEFAULTS.leashRadius,
    16,
    256
  );
  return {
    enabled,
    effort: normalizeFreePlayEffort(runtimeOverrides.effort ?? env.FREE_PLAY_EFFORT ?? FREE_PLAY_DEFAULTS.effort),
    durationMs,
    maxTurns,
    cooldownMinutes,
    maxPerHour,
    minTurnGapMs,
    leashRadius,
  };
}

/**
 * 计算自主自由游玩频道（free_play）配额状态，写入 snapshot.proactiveState.freePlayQuota。
 * - 按冷却与每小时上限限流，防止主脑连续选中消耗过多 Token；
 * - 主人离线、处于不安全维度或夜间远离家/主人时禁止自主进入。
 */
export function computeFreePlayQuota(
  tracker = {},
  {
    enabled = true,
    proactiveEnabled = true,
    ownerOnline = false,
    dimension = 'overworld',
    time = 'day',
    nearHome = false,
    ownerDist = null,
    active = false,
    cooldownMinutes = FREE_PLAY_DEFAULTS.cooldownMinutes,
    maxPerHour = FREE_PLAY_DEFAULTS.maxPerHour,
  } = {},
  now = Date.now()
) {
  if (!Array.isArray(tracker.freePlayHistory)) tracker.freePlayHistory = [];
  const history = tracker.freePlayHistory;
  while (history.length && now - history[0] >= 3600000) history.shift();

  const cdMin = clampInt(cooldownMinutes, FREE_PLAY_DEFAULTS.cooldownMinutes, 5, 240);
  const maxHr = clampInt(maxPerHour, FREE_PLAY_DEFAULTS.maxPerHour, 1, FREE_PLAY_DEFAULTS.maxPerHour);
  const cdMs = cdMin * 60000;
  const lastEnd = Number.isFinite(Number(tracker.lastFreePlayEndedAt))
    ? Number(tracker.lastFreePlayEndedAt)
    : (history.length ? history[history.length - 1] : null);
  const cdRemMs = lastEnd ? Math.max(0, lastEnd + cdMs - now) : 0;
  const hourRemMs = history.length >= maxHr ? Math.max(0, history[0] + 3600000 - now) : 0;
  const effectiveRemMs = Math.max(cdRemMs, hourRemMs);

  const normDim = String(dimension || 'overworld').replace(/^minecraft:/, '').toLowerCase();
  const unsafeNight = time === 'night' && !nearHome && (ownerDist === null || ownerDist > 24);

  let blockedReason = '';
  if (!enabled) blockedReason = 'disabled';
  else if (!proactiveEnabled) blockedReason = 'quiet';
  else if (active) blockedReason = 'active';
  else if (!ownerOnline) blockedReason = 'owner_offline';
  else if (normDim !== 'overworld') blockedReason = 'unsafe_dimension';
  else if (unsafeNight) blockedReason = 'night';
  else if (history.length >= maxHr) blockedReason = 'hourly_limit';
  else if (cdRemMs > 0) blockedReason = 'cooldown';

  return {
    enabled: Boolean(enabled),
    allowed: !blockedReason,
    usedLastHour: history.length,
    maxPerHour: maxHr,
    cooldownMinutes: cdMin,
    cooldownRemainingMin: effectiveRemMs > 0 ? Math.ceil(effectiveRemMs / 6000) / 10 : 0,
    lastEndedAt: lastEnd,
    blockedReason,
  };
}

export function recordFreePlaySession(tracker = {}, now = Date.now()) {
  if (!Array.isArray(tracker.freePlayHistory)) tracker.freePlayHistory = [];
  tracker.freePlayHistory.push(now);
  while (tracker.freePlayHistory.length && now - tracker.freePlayHistory[0] >= 3600000) {
    tracker.freePlayHistory.shift();
  }
  tracker.lastFreePlayEndedAt = now;
}

const WILD_PLANT_RE = /^(?:short_grass|tall_grass|fern|large_fern|poppy|dandelion|cornflower|oxeye_daisy|allium|azure_bluet|lily_of_the_valley|blue_orchid|sunflower|rose_bush|peony|lilac|pink_petals|wildflowers|\w+_tulip)$/;
const FLOWER_OR_DECOR_RE = /tulip|poppy|dandelion|cornflower|oxeye_daisy|allium|azure_bluet|lily_of_the_valley|blue_orchid|sunflower|rose_bush|peony|lilac|pink_petals|wildflowers|torch|lantern|campfire|sapling|sugar_cane|sweet_berry|azalea|bamboo|flower_pot|button|tripwire_hook|lever|bell/;
const ORE_BLOCK_RE = /(?:_ore$|^ancient_debris$|^raw_(?:iron|copper|gold)_block$)/;
const PASSABLE_NAMES = new Set(['air', 'cave_air', 'void_air', 'short_grass', 'tall_grass', 'fern', 'snow']);

function classifyRadarCell(blockName) {
  const nm = String(blockName || '');
  if (!nm || nm === 'air' || nm === 'cave_air' || nm === 'void_air') return ' ';
  if (nm === 'water' || nm === 'bubble_column') return '~';
  if (nm === 'lava') return '!';
  if (ORE_BLOCK_RE.test(nm)) return 'O';
  if (nm.endsWith('_bed')) return 'B';
  if (nm.includes('sign')) return 'S';
  if (nm === 'chest' || nm === 'trapped_chest' || nm === 'barrel' || nm.endsWith('shulker_box')) return 'C';
  if (nm === 'furnace' || nm === 'blast_furnace' || nm === 'smoker') return 'F';
  if (nm === 'farmland') return '=';
  if (nm.includes('door') || nm.includes('fence') || nm.includes('wall') || nm.includes('glass')) return '|';
  if (nm.includes('leaves')) return '♣';
  if (nm.endsWith('_log') || nm.endsWith('_stem') || nm.endsWith('_wood')) return 'T';
  if (nm === 'sand' || nm === 'red_sand' || nm === 'gravel' || nm === 'clay') return ':';
  if (nm.endsWith('_planks') || nm.endsWith('_slab') || nm.endsWith('_stairs') || nm === 'crafting_table') return '+';
  if (FLOWER_OR_DECOR_RE.test(nm)) return '*';
  if (nm === 'grass_block' || nm === 'dirt' || nm === 'coarse_dirt' || nm === 'podzol' || nm === 'moss_block' || nm === 'dirt_path') return '.';
  if (nm.includes('stone') || nm.includes('deepslate') || nm.includes('andesite') || nm.includes('diorite') || nm.includes('granite') || nm.includes('tuff')) return '#';
  return nm[0] || '.';
}

/** 检测头顶 2~5 格内是否有非树叶实心顶板（用于识别室内/屋檐/矿道/洞穴并自动切换水平切片） */
export function hasOverheadCover(bot, center) {
  if (!bot?.blockAt || !center) return false;
  let coveredCols = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      let colCovered = false;
      for (let dy = 2; dy <= 5; dy++) {
        const blk = bot.blockAt(center.offset(dx, dy, dz));
        if (!blk || blk.boundingBox !== 'block') continue;
        if (String(blk.name || '').includes('leaves')) continue;
        colCovered = true;
        break;
      }
      if (colCovered) coveredCols += 1;
      if (dx === 0 && dz === 0 && colCovered) coveredCols += 2;
    }
  }
  return coveredCols >= 4;
}

/** 渲染任意高度偏移 dy 的水平切片 ASCII（用于查看墙面、天花板、地基或特定层家具） */
export function renderAsciiSlice(bot, { dy = 0, radius = 5, basePos = null, ownerEnt = null } = {}) {
  const center = (basePos ? new Vec3(basePos.x, basePos.y, basePos.z) : bot?.entity?.position?.floored?.()) || new Vec3(0, 64, 0);
  const ownerFloored = ownerEnt?.position?.floored?.() || null;
  const r = clampInt(radius, 5, 2, 7);
  const yOff = clampInt(dy, 0, -4, 4);
  const targetY = center.y + yOff;
  const rows = [];
  for (let dz = -r; dz <= r; dz++) {
    let line = '';
    for (let dx = -r; dx <= r; dx++) {
      if (dx === 0 && dz === 0 && (yOff === 0 || yOff === 1)) {
        line += '@';
        continue;
      }
      if (ownerFloored && ownerFloored.x === center.x + dx && ownerFloored.z === center.z + dz && Math.abs(ownerFloored.y - targetY) <= 1) {
        line += 'P';
        continue;
      }
      const blk = bot?.blockAt?.(center.offset(dx, yOff, dz));
      const nm = blk?.name || '';
      if (!nm || PASSABLE_NAMES.has(nm)) {
        const below = bot?.blockAt?.(center.offset(dx, yOff - 1, dz));
        const bnm = below?.name || '';
        if (bnm === 'water') line += '~';
        else if (bnm === 'lava') line += '!';
        else if (bnm === 'farmland') line += '=';
        else if (below?.boundingBox === 'block') line += '.';
        else line += ' ';
      } else {
        line += classifyRadarCell(nm);
      }
    }
    rows.push(line);
  }
  return `北↑ 切片y=${targetY}(dy=${yOff >= 0 ? '+' + yOff : yOff}) @=(${center.x},${center.y},${center.z})\n${rows.join('\n')}`;
}

/**
 * 渲染 Dot 风格 15×15 雷达（北↑ = -Z，右 = +X）：
 * - 露天：2.5D 俯视地表（优先展示花/火把/木牌等表层装饰）；
 * - 室内/洞穴（头顶有非树叶顶板遮挡）：自动切为脚~眼高水平切片，避免被天花板/山顶 `#` 挡住墙面、矿脉、门窗与室内家具！
 */
export function renderAsciiRadar(bot, { radius = 7, basePos = null, ownerEnt = null, mode = 'auto' } = {}) {
  const center = (basePos ? new Vec3(basePos.x, basePos.y, basePos.z) : bot?.entity?.position?.floored?.()) || new Vec3(0, 64, 0);
  const ownerFloored = ownerEnt?.position?.floored?.() || null;
  const useSlice = mode === 'slice' || (mode === 'auto' && hasOverheadCover(bot, center));

  const rows = [];
  for (let dz = -radius; dz <= radius; dz++) {
    let line = '';
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx === 0 && dz === 0) {
        line += '@';
        continue;
      }
      if (ownerFloored && ownerFloored.x === center.x + dx && ownerFloored.z === center.z + dz && Math.abs(ownerFloored.y - center.y) <= (useSlice ? 3 : 10)) {
        line += 'P';
        continue;
      }
      if (useSlice) {
        const eye = bot?.blockAt?.(center.offset(dx, 1, dz));
        const foot = bot?.blockAt?.(center.offset(dx, 0, dz));
        const floor = bot?.blockAt?.(center.offset(dx, -1, dz));
        const enm = eye?.name || '';
        const fnm = foot?.name || '';
        const isFeature = (nm) =>
          ORE_BLOCK_RE.test(nm) ||
          nm.includes('sign') ||
          nm === 'chest' || nm === 'trapped_chest' || nm === 'barrel' || nm.endsWith('shulker_box') ||
          nm === 'furnace' || nm === 'blast_furnace' || nm === 'smoker' ||
          nm.endsWith('_bed') || nm.includes('door') || nm.includes('fence') || nm.includes('glass') ||
          FLOWER_OR_DECOR_RE.test(nm) || nm === 'water' || nm === 'lava';
        if (ORE_BLOCK_RE.test(enm) || ORE_BLOCK_RE.test(fnm)) {
          line += 'O';
        } else if (isFeature(enm)) {
          line += classifyRadarCell(enm);
        } else if (isFeature(fnm)) {
          line += classifyRadarCell(fnm);
        } else if (eye?.boundingBox === 'block' || foot?.boundingBox === 'block') {
          line += classifyRadarCell(eye?.boundingBox === 'block' ? enm : fnm);
        } else {
          const bnm = floor?.name || '';
          if (bnm === 'water') line += '~';
          else if (bnm === 'lava') line += '!';
          else if (bnm === 'farmland') line += '=';
          else if (floor?.boundingBox === 'block') line += '.';
          else line += ' ';
        }
        continue;
      }
      let surface = null;
      let decorAbove = null;
      for (let dy = 6; dy >= -9; dy--) {
        const blk = bot?.blockAt?.(center.offset(dx, dy, dz));
        if (!blk) continue;
        const nm = blk.name || '';
        if (nm === 'air' || nm === 'cave_air' || nm === 'void_air') continue;
        if (!decorAbove && (FLOWER_OR_DECOR_RE.test(nm) || nm.includes('sign'))) {
          decorAbove = blk;
        }
        if (blk.boundingBox === 'block' || nm === 'water' || nm === 'lava' || nm.endsWith('_bed') || nm.includes('door') || nm.includes('fence')) {
          surface = blk;
          break;
        }
      }
      const chosen = decorAbove && (!surface || (decorAbove.position.y >= surface.position.y && surface.name !== 'water' && surface.name !== 'lava'))
        ? decorAbove
        : surface;
      line += classifyRadarCell(chosen?.name || '');
    }
    rows.push(line);
  }
  const header = useSlice
    ? `北↑ 室内/墙面切片y=${center.y}~${center.y + 1} @=(${center.x},${center.y},${center.z})`
    : `北↑ @=(${center.x},${center.y},${center.z})`;
  return `${header}\n${rows.join('\n')}`;
}

function fmtPos(pos) {
  if (!pos) return '?';
  const f = typeof pos.floored === 'function' ? pos.floored() : pos;
  return `${Math.round(f.x)},${Math.round(f.y)},${Math.round(f.z)}`;
}

function inventoryCounts(bot) {
  const counts = new Map();
  const items = bot?.inventory?.items?.() ?? [];
  for (const it of items) {
    if (!it?.name) continue;
    counts.set(it.name, (counts.get(it.name) || 0) + (it.count || 1));
  }
  return counts;
}

function summarizeInventory(bot) {
  return [...inventoryCounts(bot)]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => (count > 1 ? `${name}*${count}` : name))
    .join(' ') || '(空)';
}

function inventoryGains(bot, before) {
  return [...inventoryCounts(bot)]
    .map(([name, n]) => ({ name, count: n - (before.get(name) || 0) }))
    .filter(it => it.count > 0);
}

function extractEntityFlags(e) {
  const meta = e?.metadata;
  const baby = meta?.[16] === true;
  // 1.21.11 的第 17 项随物种而异。黄羊毛也是 4，马的驯服位则是 2。
  const pet = /^(cat|wolf|parrot)$/.test(e.name);
  const mount = /^(horse|donkey|mule|skeleton_horse|zombie_horse|llama|trader_llama|camel)$/.test(e.name);
  const flags = meta?.[17] ?? 0;
  const tamed = (pet && (flags & 4) !== 0) || (mount && (flags & 2) !== 0);
  return { baby, tamed, sitting: pet && (flags & 1) !== 0 };
}

function droppedStack(e) {
  if (e.name !== 'item') return null;
  try {
    return e.getDroppedItem?.();
  } catch {
    // 实体可能先于物品数据到达，下一次观察再补齐。
    return null;
  }
}

function summarizeNearbyEntities(bot, { radius = 28, limit = 10 } = {}) {
  const me = bot?.entity;
  if (!me?.position) return [];
  const skip = /^(?:bat|experience_orb|squid|glow_squid|cod|salmon|tropical_fish|arrow)$/;
  return Object.values(bot.entities ?? {})
    .filter((e) => e && e !== me && e.position && me.position.distanceTo(e.position) <= radius)
    .filter((e) => !skip.test(String(e.name || '').toLowerCase()))
    .sort((a, b) => me.position.distanceTo(a.position) - me.position.distanceTo(b.position))
    .slice(0, limit)
    .map((e) => {
      const dist = me.position.distanceTo(e.position).toFixed(1);
      if (e.name === 'item') {
        const dropName = droppedStack(e)?.name || 'item';
        return `drop:${dropName}@${fmtPos(e.position)}(${dist}m)`;
      }
      const hostile = isHostileThreatEntity(e);
      const tag = hostile ? '!' : '';
      const label = e.username || e.name || e.type || 'entity';
      const idPart = !hostile && e.id != null && !e.username ? `#${e.id}` : '';
      const { baby, tamed, sitting } = extractEntityFlags(e);
      const flags = `${baby ? '[幼]' : ''}${tamed ? '[驯]' : ''}${sitting ? '[坐]' : ''}`;
      return `${tag}${label}${idPart}${flags}@${fmtPos(e.position)}(${dist}m)`;
    });
}

function scanNearbyPoi(bot, radius = 16) {
  const reg = bot?.registry?.blocksByName;
  const pos = bot?.entity?.position?.floored?.();
  if (!reg || !pos || typeof bot?.findBlock !== 'function') return [];
  const queries = [
    ['table', ['crafting_table']],
    ['door', Object.keys(reg).filter((k) => k.endsWith('_door') && k !== 'iron_door' && !k.includes('copper'))],
    ['furnace', ['furnace', 'smoker', 'blast_furnace']],
    ['chest', ['chest', 'trapped_chest', 'barrel']],
    ['bed', Object.keys(reg).filter((k) => k.endsWith('_bed'))],
    ['sign', Object.keys(reg).filter((k) => k.endsWith('_sign'))],
    ['campfire', ['campfire', 'soul_campfire']],
  ];
  const out = [];
  for (const [label, names] of queries) {
    const ids = names.map((n) => reg[n]?.id).filter(Number.isInteger);
    if (!ids.length) continue;
    try {
      const blk = nearestEnvironmentBlock(bot, { matching: ids, maxDistance: radius });
      if (blk?.position) out.push(`${label}@${fmtPos(blk.position)}`);
    } catch {
      // ignore
    }
  }
  return out;
}

const CREATIVE_MATERIAL_RE = /_(?:planks|log|wood|wool|sign|dye|stairs|slab|fence|fence_gate|boat|raft|seeds)$|^(?:wheat|carrot|potato|beetroot|writable_book|book|paper|feather|ink_sac|bone_meal|leather|cobblestone|stick|barrel|name_tag|torchflower)$/;

function buildWarehouseHint(bot, baseState) {
  if (!baseState || !isSharedChestsEnabled(baseState, bot)) return '';
  const dimension = String(bot.game?.dimension || 'overworld').replace(/^minecraft:/, '');
  const locations = (baseState.getWarehouses?.() || [])
    .filter(w => (!w.dimension || w.dimension === dimension) && (!w.world || w.world === (bot.game?.worldName || 'world')))
    .map(w => w.anchor || (w.x != null ? w : { x: w.minX, y: w.minY, z: w.minZ }))
    .filter(p => [p.x, p.y, p.z].every(Number.isFinite))
    .map(fmtPos);
  const supplies = Object.entries(baseState.getAggregatedChestItems?.() || {})
    .filter(([name, count]) => count > 0 && (CREATIVE_MATERIAL_RE.test(name) || FLOWER_OR_DECOR_RE.test(name)))
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `${name}*${count}`);
  return [locations.join(' / '), supplies.join(' ')].filter(Boolean).join(' | ');
}

const COMPASS_DIRS = [
  { name: '北', dx: 0, dz: -1 },
  { name: '东北', dx: Math.SQRT1_2, dz: -Math.SQRT1_2 },
  { name: '东', dx: 1, dz: 0 },
  { name: '东南', dx: Math.SQRT1_2, dz: Math.SQRT1_2 },
  { name: '南', dx: 0, dz: 1 },
  { name: '西南', dx: -Math.SQRT1_2, dz: Math.SQRT1_2 },
  { name: '西', dx: -1, dz: 0 },
  { name: '西北', dx: -Math.SQRT1_2, dz: -Math.SQRT1_2 },
];
const SCOUT_ANIMAL_RE = /^(?:horse|donkey|mule|camel|llama|cow|mooshroom|sheep|pig|wolf|fox|cat|ocelot|rabbit|bee|chicken|villager|frog|panda|allay|armadillo|goat|axolotl|sniffer|turtle|parrot)$/;
const SCOUT_SKIP_BIOMES = new Set(['', 'plains', 'the_void']);

function findColumnSurface(bot, x, z, baseY) {
  if (!bot?.blockAt) return null;
  const at = y => bot.blockAt(new Vec3(x, y, z), false);
  const tree = b => /_(leaves|log)$/.test(b?.name);
  const solid = b => b?.boundingBox === 'block' && !tree(b);
  const liquid = b => b?.name === 'water' || b?.name === 'lava';
  // 从脚边这一层找地面。在屋内/洞内向下看，遇山体才向上找露出的坡面。
  let y = baseY;
  let b = at(y);
  if (!b) return null;
  let forest = tree(b);
  if (solid(b) || liquid(b)) {
    const top = Math.min(319, baseY + 32);
    while (y < top) {
      const above = at(y + 1);
      if (!above) return null;
      if (!solid(above) && !liquid(above)) break;
      b = above;
      y++;
    }
    // 扫描上限仍在实心岩层内，不能把截面当作山顶。
    if (y === top && (solid(at(y + 1)) || liquid(at(y + 1)))) return {};
  } else {
    while (!solid(b) && !liquid(b)) {
      forest ||= tree(b);
      if (y <= Math.max(-64, baseY - 24)) return {};
      b = at(--y);
      if (!b) return null;
    }
  }
  const decor = at(y + 1);
  forest ||= tree(decor) || tree(at(y + 4)) || tree(at(y + 8));
  return { surface: b, decor, forest, y };
}

/**
 * 纯本地已加载区块八方位远景速览（零 OP、零额外网络请求）：
 * 沿八条射线每 4 格取样，避免跨过窄溪。只报告已加载地形。
 */
export function buildCompassScout(bot, { radius = 64, basePos = null } = {}) {
  const me = basePos ? new Vec3(basePos.x, basePos.y, basePos.z) : bot?.entity?.position || new Vec3(0, 64, 0);
  const center = me.floored();
  const maxR = clampInt(radius, 64, 16, 96);
  const rings = [];
  for (let r = 8; r < maxR; r += 4) rings.push(r);
  rings.push(maxR);

  // 先把半径内的有趣友好生物按方位归桶（每方位保留最近 1 只作为线索）
  const mobsByDir = Array.from({ length: 8 }, () => null);
  for (const e of Object.values(bot?.entities ?? {})) {
    if (!e || e === bot.entity || e.isValid === false || !e.position || isHostileThreatEntity(e)) continue;
    const nm = String(e.name || '').toLowerCase();
    if (!SCOUT_ANIMAL_RE.test(nm)) continue;
    const d = me.distanceTo(e.position);
    if (d < 4 || d > maxR) continue;
    const vx = e.position.x - me.x;
    const vz = e.position.z - me.z;
    // 北为 -Z (0°)，顺时针每 45° 一扇区
    const angle = (Math.atan2(vx, -vz) * 180 / Math.PI + 360) % 360;
    const idx = Math.round(angle / 45) % 8;
    if (!mobsByDir[idx] || d < mobsByDir[idx].dist) {
      mobsByDir[idx] = {
        name: nm,
        id: e.id,
        pos: [Math.floor(e.position.x), Math.floor(e.position.y), Math.floor(e.position.z)],
        dist: d,
      };
    }
  }

  const directions = [];
  const summaryParts = [];
  for (let i = 0; i < COMPASS_DIRS.length; i++) {
    const dir = COMPASS_DIRS[i];
    const tags = [];
    const seenTags = new Set();
    const addTag = (key, label) => {
      if (seenTags.has(key)) return;
      seenTags.add(key);
      tags.push(label);
    };
    let bestHigh = null;
    let bestLow = null;
    let waterHit = null;
    let loadedSamples = 0;
    let surfaces = 0;

    for (const dist of rings) {
      const sx = Math.round(center.x + dir.dx * dist);
      const sz = Math.round(center.z + dir.dz * dist);
      const hit = findColumnSurface(bot, sx, sz, center.y);
      if (!hit) continue;
      loadedSamples += 1;
      if (!hit.surface) continue;
      surfaces += 1;
      const bName = String(hit.surface?.biome?.name || '').replace(/^minecraft:/, '').toLowerCase();
      if (bName && !SCOUT_SKIP_BIOMES.has(bName)) addTag(`biome:${bName}`, bName);
      const snm = hit.surface.name || '';
      const dnm = hit.decor?.name || '';
      if (snm === 'water' && !waterHit) waterHit = { dist, pos: [sx, hit.y, sz] };
      if (hit.forest) addTag('forest', '树林');
      if (snm === 'sand' || snm === 'red_sand') addTag('sand', '沙滩');
      if (dnm === 'snow' || snm.includes('snow') || snm.includes('ice')) addTag('snow', '雪冰');
      if (dnm && WILD_PLANT_RE.test(dnm) && !/grass|fern/.test(dnm)) addTag('flower', `花@${sx},${hit.y + 1},${sz}`);
      const dy = hit.y - center.y;
      if (dy >= 8 && (!bestHigh || dy > bestHigh.dy)) bestHigh = { dy, pos: [sx, hit.y, sz] };
      if (dy <= -8 && (!bestLow || dy < bestLow.dy)) bestLow = { dy, pos: [sx, hit.y, sz] };
    }

    if (!loadedSamples) addTag('unknown', '未加载');
    else if (!surfaces) addTag('unknown', '地面不明');
    else if (loadedSamples < rings.length) addTag('partial', '部分未加载');
    if (waterHit) addTag('water', `水面(${waterHit.dist}m@${waterHit.pos.join(',')})`);
    if (bestHigh) addTag('high', `高坡+${bestHigh.dy}@${bestHigh.pos.join(',')}`);
    if (bestLow) addTag('low', `低谷${bestLow.dy}@${bestLow.pos.join(',')}`);
    const mob = mobsByDir[i];
    if (mob) {
      mob.dist = Math.round(mob.dist);
      addTag('mob', `${mob.name}#${mob.id ?? '?'}@${mob.pos.join(',')}`);
    }

    directions.push({ dir: dir.name, loadedSamples, tags, mob });
    if (tags.length) {
      const picked = [...tags.filter(t => t.includes('@')), ...tags.filter(t => !t.includes('@')).slice(0, 2)];
      summaryParts.push(`${dir.name}:${picked.join('/')}`);
    }
  }

  return {
    radius: maxR,
    origin: [center.x, center.y, center.z],
    summary: summaryParts.join(' | '),
    directions,
  };
}

/** 构造单轮会话内恒定不变的静态背景前缀 */
export function buildSessionPrefix({ goal = '', memories = [], landmarks = [], prevNote = '', warehouseHint = '', scoutHint = '' } = {}) {
  const cleanGoal = String(goal || '在附近自由逛逛，做点有趣的小事').replace(/[\r\n]+/g, ' ').trim().slice(0, 100);
  const parts = [`# 目标: ${cleanGoal}`];
  const bg = [];
  const memList = (Array.isArray(memories) ? memories : [])
    .map((m) => String(typeof m === 'string' ? m : m?.fact || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 48))
    .filter(Boolean)
    .slice(-4);
  if (memList.length) bg.push(`记忆:${memList.join('；')}`);
  const lmList = (Array.isArray(landmarks) ? landmarks : [])
    .filter((l) => l && l.name && Number.isFinite(Number(l.x)) && Number.isFinite(Number(l.z)))
    .slice(-4)
    .map((l) => `${String(l.name).slice(0, 16)}@${Math.round(l.x)},${Math.round(l.y ?? 64)},${Math.round(l.z)}`);
  if (lmList.length) bg.push(`地标:${lmList.join(' ')}`);
  const cleanNote = cleanFreePlayNote(prevNote);
  if (cleanNote) bg.push(`上次休假留给自己的手记:${cleanNote}`);
  if (bg.length) parts.push(`# 背景: ${bg.join(' | ')}`);
  if (warehouseHint) parts.push(`# 共享仓库（出发时可借，borrow）: ${warehouseHint}`);
  if (scoutHint) parts.push(`# 远景速览(64格八方位): ${scoutHint}`);
  return parts.join('\n');
}

export function buildFreePlayObservation(
  bot,
  {
    ownerUsername = '',
    goal = '',
    sessionPrefix = '',
    sessionPlan = '',
    turnHistory = [],
    deltaHistory = [],
    turn = 1,
    maxTurns = FREE_PLAY_DEFAULTS.maxTurns,
    remainingSec = FREE_PLAY_DEFAULTS.durationMs / 1000,
    leashOrigin = null,
    leashRadius = FREE_PLAY_DEFAULTS.leashRadius,
    homePos = null,
    recentActionLogs = [],
    lastLookup = null,
    saysUsed = 0,
    maxSays = FREE_PLAY_DEFAULTS.maxSessionSays,
    ownerOnline = true,
  } = {}
) {
  const pos = bot?.entity?.position?.floored?.() || new Vec3(0, 64, 0);
  const owner = ownerUsername ? resolvePlayerTarget(bot, ownerUsername) : { entity: null, name: '' };
  const ownerEnt = owner?.entity || null;
  const biome = bot?.blockAt?.(pos)?.biome?.name || '';
  const tod = Number(bot?.time?.timeOfDay ?? 0);
  const timeLabel = bot?.time?.isDay ? (tod > 11000 ? 'dusk' : 'day') : 'night';
  const freeSlots = typeof bot?.inventory?.emptySlotCount === 'function' ? bot.inventory.emptySlotCount() : 36;
  const leashDist = leashOrigin ? Number(pos.distanceTo(leashOrigin).toFixed(1)) : 0;
  const oxy = selfOxygenLevel(bot) ?? 20;
  const held = bot?.heldItem?.name || '';
  const dim = String(bot?.game?.dimension || 'overworld').replace(/^minecraft:/, '');

  const loc = {
    pos: [pos.x, pos.y, pos.z],
    ...(dim !== 'overworld' ? { dim } : {}),
    ...(biome ? { biome } : {}),
    time: timeLabel,
    ...(bot?.isRaining ? { rain: true } : {}),
    hp: Math.round(bot?.health ?? 20),
    food: Math.round(bot?.food ?? 20),
    ...(oxy < 20 ? { oxy } : {}),
    ...(held ? { held } : {}),
    ...(bot?.vehicle ? { mounted: `${bot.vehicle.name}#${bot.vehicle.id}` } : {}),
    leash: `${leashDist}/${leashRadius}`,
    ...(leashOrigin ? { origin: [leashOrigin.x, leashOrigin.y, leashOrigin.z] } : {}),
    ...(homePos ? { home: [Math.round(homePos.x), Math.round(homePos.y), Math.round(homePos.z)] } : {}),
    ...(ownerEnt
      ? {
          owner: {
            pos: [Math.round(ownerEnt.position.x), Math.round(ownerEnt.position.y), Math.round(ownerEnt.position.z)],
            dist: Number(ownerEnt.position.distanceTo(pos).toFixed(1)),
            ...(ownerEnt.heldItem?.name ? { held: ownerEnt.heldItem.name } : {}),
          },
        }
      : {}),
  };

  return {
    goal: String(goal || '在附近自由逛逛，做点有趣的小事').slice(0, 100),
    sessionPrefix: sessionPrefix || buildSessionPrefix({ goal }),
    sessionPlan,
    turnHistory: [...turnHistory],
    deltaHistory: [...deltaHistory],
    turn: maxTurns > 0 ? `${turn}/${maxTurns}` : String(turn),
    remainingSec: Math.max(0, Math.round(remainingSec)),
    loc,
    bag: `${summarizeInventory(bot)} (空位:${freeSlots})`,
    see: summarizeNearbyEntities(bot),
    poi: scanNearbyPoi(bot),
    radar: renderAsciiRadar(bot, { radius: 7, basePos: pos, ownerEnt }),
    saysLeft: ownerOnline ? Math.max(0, maxSays - saysUsed) : 0,
    lastResults: recentActionLogs.slice(-5).map((s) => String(s).slice(0, 95)),
    ...(lastLookup ? { lastLookup: String(lastLookup) } : {}),
  };
}

export function buildFreePlayTurnPayload(obs) {
  const [turn, maxTurns = obs.maxTurns ?? FREE_PLAY_DEFAULTS.maxTurns] = String(obs.turn).split('/');
  const liveLines = [
    '# 当前现场',
    `第${turn}步${maxTurns > 0 ? `（上限${maxTurns}步）` : ''} | 余${obs.remainingSec}s | 发言余${obs.saysLeft} | 做完可随时done`,
    ...(obs.sessionPlan ? [`# 计划本: ${obs.sessionPlan}`] : []),
    `# 状态: ${JSON.stringify(obs.loc)}`,
    `# 背包: ${obs.bag}`,
  ];
  if (obs.see?.length) liveLines.push(`# 实体: ${obs.see.join(' ')}`);
  if (obs.poi?.length) liveLines.push(`# 功能块: ${obs.poi.join(' ')}`);
  liveLines.push(`# 雷达\n${obs.radar}`);
  if (obs.lastLookup) liveLines.push(`# 检索: ${obs.lastLookup}`);
  if (obs.lastResults?.length) {
    liveLines.push(`# 反馈\n${obs.lastResults.map((r, i) => `${i + 1}.${r}`).join('\n')}`);
  }
  if (obs.remainingSec <= 60 || (maxTurns > 0 && Number(turn) >= Number(maxTurns))) {
    liveLines.push('# 提示: 剩余时间不多，请收尾设 done:true 并填 summary/nextNote。');
  } else if (obs.remainingSec <= 120) {
    liveLines.push('# 提示: 先用 nextNote 记下已确认的成果、坐标和下次打算，再做最后的小事，留出回程时间。');
  }
  // 从标题到最后一条记录只追加，所有变动的数字、计划和反馈均在现场区。
  const lines = [
    obs.sessionPrefix || buildSessionPrefix({ goal: obs.goal }),
    '# 本次探索完整历程',
    ...(obs.turnHistory || []),
    ...liveLines,
  ];
  const userPrompt = lines.join('\n');
  const deltaLines = [
    ...(obs.deltaHistory?.length ? ['# 新增历程', ...obs.deltaHistory] : []),
    ...liveLines,
  ];
  return {
    systemPrompt: FREE_PLAY_SYSTEM_PROMPT,
    userPrompt,
    fullPrompt: `${FREE_PLAY_SYSTEM_PROMPT}\n\n${userPrompt}`,
    deltaPrompt: deltaLines.join('\n'),
  };
}

function extractFirstJson(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // fall through
  }
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    try {
      const parsed = JSON.parse(fence[1].trim());
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // fall through
    }
  }
  let start = trimmed.indexOf('{');
  while (start !== -1) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(trimmed.slice(start, i + 1));
            if (parsed && typeof parsed === 'object') return parsed;
          } catch {
            // Skip this entire invalid object, including any nested actions.
            start = i;
          }
          break;
        }
      }
    }
    // 不把被截断的 actions 数组中的第一个子对象误当成完整决策。
    if (depth > 0) return null;
    start = trimmed.indexOf('{', start + 1);
  }
  return null;
}

function bookPages(pages) {
  return (Array.isArray(pages) ? pages : [pages])
    .map(p => Array.from(String(p ?? '').replace(/\r/g, '').trim()).slice(0, 256).join(''))
    .filter(Boolean)
    .slice(0, 12);
}

function normalizeLookAt(value, y) {
  if (!value || typeof value !== 'object') return undefined;
  const coords = Array.isArray(value) ? value.slice(0, 3) : [value.x, value.y ?? y ?? 64, value.z];
  return coords.length === 3 && coords.every(n => Number.isFinite(Number(n))) ? coords.map(Number) : undefined;
}

function normalizeLandmark(value) {
  if (typeof value?.name !== 'string' || !value.name.trim()) return null;
  const xyz = value.position ?? value;
  const coords = Array.isArray(xyz) ? xyz : [xyz.x, xyz.y, xyz.z];
  return {
    name: value.name.replace(/[\r\n]+/g, ' ').trim().slice(0, 50),
    category: String(value.category || 'landmark').trim().slice(0, 24),
    ...(coords.length === 3 && coords.every(Number.isFinite) ? { position: new Vec3(...coords).floored() } : {}),
  };
}

function normalizeFreePlayAction(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const op = String(raw.op || raw.action || '').trim().toLowerCase();
  if (!FREE_PLAY_OPS.has(op)) return null;
  const out = { op };
  const copyCoord = (k, min = -30000000, max = 30000000) => {
    if (raw[k] === undefined || raw[k] === null || raw[k] === '') return;
    const n = Number(raw[k]);
    if (Number.isFinite(n)) out[k] = Math.max(min, Math.min(max, Math.round(n)));
  };
  copyCoord('x');
  copyCoord('y', -64, 320);
  copyCoord('z');
  if (raw.range !== undefined) out.range = clampInt(raw.range, 1, 0, 8);
  if (raw.radius !== undefined) out.radius = op === 'scout' ? clampInt(raw.radius, 64, 16, 96) : clampInt(raw.radius, 16, 2, 64);
  if (raw.count !== undefined) out.count = clampInt(raw.count, 1, 1, 64);
  if (raw.sec !== undefined) out.sec = op === 'swim' ? clampInt(raw.sec, 20, 2, 45) : clampInt(raw.sec, 2, 1, 5);
  if (raw.maxSec !== undefined) out.maxSec = clampInt(raw.maxSec, 20, 2, 45);
  if (typeof raw.nextNote === 'string') out.nextNote = cleanFreePlayNote(raw.nextNote);
  for (const key of ['item', 'query', 'fuel', 'face', 'name', 'text', 'summary', 'memory', 'title']) {
    if (typeof raw[key] === 'string' && raw[key].trim()) {
      out[key] = raw[key].replace(/[\r\n]+/g, ' ').trim().slice(0, key === 'text' ? 160 : key === 'title' ? 24 : 80);
    }
  }
  if (typeof raw.target === 'number' && Number.isFinite(raw.target)) {
    out.target = Math.round(raw.target);
  } else if (typeof raw.target === 'string' && raw.target.trim()) {
    out.target = raw.target.replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
  }
  if (raw.sign !== undefined) out.sign = raw.sign !== false;
  if (raw.toOwner === true) out.toOwner = true;
  const lookAt = normalizeLookAt(raw.lookAt, out.y);
  if (lookAt) out.lookAt = lookAt;
  if (Array.isArray(raw.lines)) {
    out.lines = raw.lines
      .slice(0, 4)
      .map((l) => String(l ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 32));
  }
  if (Array.isArray(raw.pages) || typeof raw.pages === 'string') out.pages = bookPages(raw.pages);
  const landmark = normalizeLandmark(raw.landmark);
  if (landmark) out.landmark = landmark;
  return out;
}

/** 解析单回合自由游玩 JSON（兼容 agy json 信封、裸对象、Markdown 代码块、code 脚本与 actions 数组） */
export function parseFreePlayTurnOutput(rawText) {
  let obj = extractFirstJson(rawText);
  if (obj && typeof obj.response === 'string' && !Array.isArray(obj.actions) && typeof obj.code !== 'string' && obj.done === undefined && !obj.op) {
    obj = extractFirstJson(obj.response);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

  let actions = [];
  if (Array.isArray(obj.actions)) {
    actions = obj.actions
      .map(normalizeFreePlayAction)
      .filter(Boolean)
      .slice(0, FREE_PLAY_DEFAULTS.maxActionsPerTurn);
  } else if (obj.op) {
    const single = normalizeFreePlayAction(obj);
    if (single) actions = [single];
  }

  const code = typeof obj.code === 'string' ? obj.code.trim().slice(0, 6000) : '';
  const plan = typeof obj.plan === 'string' ? obj.plan.replace(/[\r\n]+/g, ' ').trim().slice(0, 120) : '';
  const thought = typeof obj.thought === 'string' ? obj.thought.replace(/[\r\n]+/g, ' ').trim().slice(0, 140) : '';
  const say = typeof obj.say === 'string' ? obj.say.replace(/[\r\n]+/g, ' ').trim().slice(0, 180) : '';
  const summary = typeof obj.summary === 'string' ? obj.summary.replace(/[\r\n]+/g, ' ').trim().slice(0, 140) : '';
  const memory = typeof obj.memory === 'string' ? obj.memory.replace(/[\r\n]+/g, ' ').trim().slice(0, 180) : '';
  const nextNote = typeof obj.nextNote === 'string' ? cleanFreePlayNote(obj.nextNote) : '';
  const landmark = normalizeLandmark(obj.landmark);
  const done = obj.done === true || actions.some((a) => a.op === 'finish');

  if (!actions.length && !code && !done && !say && !thought && !plan) return null;

  return {
    plan,
    thought,
    code,
    actions,
    say,
    done,
    summary,
    memory,
    landmark,
    nextNote,
  };
}

// ---------------------------------------------------------------------------
// 保护判定：守护村庄建筑、容器、床、刷怪笼、耕地与已有木牌
// ---------------------------------------------------------------------------
export function isPosInsideProtectedBuilding(pos, millenaireBuilder, dimension = 'overworld', buffer = 2) {
  if (!pos || !millenaireBuilder?.getStatus) return false;
  const status = millenaireBuilder.getStatus();
  const buildings = Array.isArray(status?.buildings) ? status.buildings : [];
  const normDim = String(dimension || 'overworld').replace(/^minecraft:/, '').toLowerCase();
  const px = Math.floor(pos.x);
  const py = Math.floor(pos.y);
  const pz = Math.floor(pos.z);

  for (const b of buildings) {
    if (!b?.anchor) continue;
    const bDim = String(b.dimension || 'overworld').replace(/^minecraft:/, '').toLowerCase();
    if (bDim !== normDim) continue;
    const ax = Math.floor(Number(b.anchor.x));
    const ay = Math.floor(Number(b.anchor.y));
    const az = Math.floor(Number(b.anchor.z));
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az)) continue;
    const w = Math.max(4, Number(b.width || 12));
    const h = Math.max(4, Number(b.height || 10));
    const d = Math.max(4, Number(b.depth || 12));
    // 建造器保存的已是旋转后的宽深。普通长屋侧面的空地不属于房屋，奇观保留原保护范围。
    const marvel = b.marvel || b.blueprintId === 'norman_notre_dame' || b.id === 'norman_notre_dame';
    const margin = marvel ? Math.max(2, buffer) : buffer;
    const maxX = ax + (marvel ? Math.max(w, d) : w - 1);
    const maxZ = az + (marvel ? Math.max(w, d) : d - 1);
    if (
      px >= ax - margin && px <= maxX + margin &&
      pz >= az - margin && pz <= maxZ + margin &&
      py >= ay - 2 && py <= ay + h + margin
    ) {
      return true;
    }
  }
  return false;
}

const DIG_BLOCKED_RE = /(?:chest|barrel|shulker_box|furnace|smoker|hopper|dispenser|dropper|brewing_stand|beacon|enchanting_table|anvil|lectern|jukebox|note_block|_bed$|spawner|beehive|bee_nest|_door$|_trapdoor$|_sign$|farmland|bedrock|obsidian|portal|end_gateway|command_block|barrier|reinforced_deepslate|ancient_debris|diamond_block|emerald_block|netherite_block)/;

const STRUCTURAL_BLOCK_RE = /(?:_planks|_stairs|_slab|_fence|_fence_gate|_wall|_bricks|_concrete|_wood|glass|glass_pane)$|^stripped_|^(?:bricks|bookshelf|crafting_table|ladder)$/;
const BOAT_RE = /(?:^|_)(?:boat|raft)$/;
const CROP_BLOCK_RE = /^(?:wheat|carrots|potatoes|beetroots|nether_wart|torchflower_crop|pitcher_crop)$/;

export function isDigBlockedBlock(blockName, block = null) {
  const nm = String(blockName || block?.name || '').toLowerCase();
  if (!nm || nm === 'air' || nm === 'cave_air' || nm === 'water' || nm === 'lava') return true;
  if (isMillenaireCustomNoteBlock(block)) return true;
  if (DIG_BLOCKED_RE.test(nm)) return true;
  if (CROP_BLOCK_RE.test(nm)) return true;
  return false;
}

const PUT_BLOCKED_ITEMS = new Set([
  'lava_bucket',
  'water_bucket',
  'tnt',
  'flint_and_steel',
  'fire_charge',
  'end_crystal',
  'respawn_anchor',
  'powder_snow_bucket',
]);

export function isPutBlockedItem(itemName) {
  return PUT_BLOCKED_ITEMS.has(String(itemName || '').trim().toLowerCase());
}

const FARMLAND_ALLOWED_PLANT_ITEMS = new Set([
  'wheat_seeds',
  'carrot',
  'potato',
  'beetroot_seeds',
  'pumpkin_seeds',
  'melon_seeds',
  'torchflower_seeds',
  'pitcher_pod',
]);

const FACE_VECTORS = {
  up: new Vec3(0, 1, 0),
  top: new Vec3(0, 1, 0),
  down: new Vec3(0, -1, 0),
  bottom: new Vec3(0, -1, 0),
  north: new Vec3(0, 0, -1),
  south: new Vec3(0, 0, 1),
  east: new Vec3(1, 0, 0),
  west: new Vec3(-1, 0, 0),
};

const DEFAULT_PLACE_DIRS = [
  new Vec3(0, 1, 0),
  new Vec3(1, 0, 0),
  new Vec3(-1, 0, 0),
  new Vec3(0, 0, 1),
  new Vec3(0, 0, -1),
  new Vec3(0, -1, 0),
];

function findInventoryItem(bot, rawName) {
  const items = bot?.inventory?.items?.() ?? [];
  if (!rawName) return null;
  const resolved = resolveItemName(rawName) || String(rawName).trim().toLowerCase();
  const exact = items.find((i) => i.name === resolved);
  // 完整物品 ID 不能退化成子串匹配（小麦种子不能喂牛，书与笔也不是书）。
  if (exact || bot.registry?.itemsByName?.[resolved]) return exact || null;
  return items.find((i) => i.name.includes(resolved)) || null;
}

function travelOptions(bot, targetPos) {
  const distance = Math.ceil(bot.entity.position.distanceTo(targetPos));
  return {
    searchRadius: Math.max(48, distance + 24),
    timeoutMs: Math.min(55000, 12000 + distance * 350),
    stuckTimeoutMs: 4500,
  };
}

async function gotoWithDoorRecovery(bot, goal, targetPos, state) {
  const gotoOpts = {
    ...travelOptions(bot, targetPos),
    careful: bot.entity.position.distanceTo(targetPos) <= 16,
    canOpenDoors: true,
    signal: state.signal,
  };
  // 若一开始就卡在门洞里，先顺畅迈出门再寻路
  const feetBlk = bot.blockAt?.(bot.entity?.position?.floored?.());
  if (feetBlk?.name?.endsWith('_door')) {
    await tryPassBlockingDoor(bot, targetPos, state.signal).catch(() => {});
  }
  try {
    await gotoWithAbort(bot, goal, gotoOpts);
    return { ok: true };
  } catch (err) {
    if (err?.name === 'AbortError' || state.signal?.aborted) throw err;
    const doorRes = await tryPassBlockingDoor(bot, targetPos, state.signal).catch(() => ({ ok: false }));
    if (doorRes?.ok) {
      try {
        await gotoWithAbort(bot, goal, { ...gotoOpts, careful: false });
        return { ok: true, passedDoor: Boolean(doorRes.crossed) };
      } catch (err2) {
        if (err2?.name === 'AbortError' || state.signal?.aborted) throw err2;
        return { ok: false, error: err2 };
      }
    }
    return { ok: false, error: err };
  }
}

function readSign(block) {
  if (!block?.name?.endsWith('_sign') || !block.getSignText) return null;
  const [front = '', back = ''] = block.getSignText();
  // Paper 固定补齐四行。只去掉末尾空行，保留开头和中间的空行。
  return { front: front.replace(/\n+$/, ''), back: back.replace(/\n+$/, '') };
}

// 首次放置时服务端已打开编辑器。改字要重新右击，且只能编辑面向自己的那一面。
// Mineflayer 的 signOpen 丢弃了朝向，故只在这一次交互内监听原始包。
async function reopenSignFront(bot, block, signal) {
  if (bot.heldItem) {
    // Mineflayer 在满包时 unequip('hand') 会直接丢弃手中物品。
    if (bot.inventory.firstEmptyInventorySlot?.() == null || bot.inventory.selectedItem) return false;
    await bot.unequip('hand');
    if (bot.heldItem) return false;
  }
  signal?.throwIfAborted();
  let front = null;
  const onOpen = ({ location, isFrontText }) => {
    if (block.position.equals(location)) front = isFrontText;
  };
  bot._client.on('open_sign_entity', onOpen);
  try {
    await bot.activateBlock(block);
    for (let i = 0; i < 16 && front == null; i++) await sleepWithAbort(50, signal);
    return front === true;
  } finally {
    bot._client.off('open_sign_entity', onOpen);
  }
}

async function writePlacedSign(bot, pos, key, lines, state) {
  // 只改本次出游亲手立的牌；玩家后来改过的文字也要保留。
  const own = state.placedSigns.get(key);
  const block = bot.blockAt(pos);
  const unchanged = b => b?.name === own.name && readSign(b)?.front === own.front;
  if (!own || !unchanged(block)) return { ok: false, note: '牌面已变或不可读，请先用 at 查看，不覆盖' };
  const text = lines.join('\n').replace(/\n+$/, '');
  if (own.front === text) return { ok: true, note: `木牌(${key})上已经是这段话` };

  // 一次编辑器只允许一次提交，即使上一次提交没有收到确认。
  if (own.submitted) {
    if (!(await reopenSignFront(bot, block, state.signal))) {
      return { ok: false, note: '未打开木牌正面，请在背包留一个空位并走到正面再改字' };
    }
    if (!unchanged(bot.blockAt(pos))) return { ok: false, note: '牌面已变，不覆盖' };
  }
  state.signal?.throwIfAborted();
  if (state.isInDanger?.()) return { ok: false, note: 'danger_interrupt' };
  own.submitted = true;
  bot.updateSign(block, text);

  // updateSign 只发包。等服务端同步方块实体，拒写、超时均不虚报成功。
  for (let i = 0; i < 20; i++) {
    await sleepWithAbort(50, state.signal);
    const current = bot.blockAt(pos);
    if (current?.name !== own.name) break;
    if (readSign(current)?.front === text) {
      own.front = text;
      return { ok: true, note: `已立牌(${key}): ${lines.filter(Boolean).join(' / ')}` };
    }
    if (state.isInDanger?.()) return { ok: false, note: 'danger_interrupt' };
  }
  return { ok: false, note: `未确认木牌(${key})写入，请用 at 读回` };
}

async function ensureReach(bot, targetPos, state, maxDist = 4.2) {
  const cur = bot.entity?.position;
  if (!cur) return false;
  if (cur.distanceTo(targetPos.offset(0.5, 0.5, 0.5)) <= maxDist) return true;
  await gotoWithDoorRecovery(bot, new PathGoals.GoalNear(targetPos.x, targetPos.y, targetPos.z, 2), targetPos, state);
  const after = bot.entity?.position;
  return Boolean(after && after.distanceTo(targetPos.offset(0.5, 0.5, 0.5)) <= maxDist + 0.6);
}

function checkLeash(pos, state) {
  if (!pos || !state.leashOrigin) return true;
  return pos.distanceTo(state.leashOrigin) <= state.leashRadius;
}

async function reachContainer(bot, block, state) {
  if (!checkLeash(block.position, state)) return false;
  const nav = await navigateToInteractableBlock(bot, block, {
    ...travelOptions(bot, block.position),
    careful: true, allowClearFoliage: false, signal: state.signal,
  });
  return nav.ok;
}

const INTERACTABLE_REF_RE = /(?:chest|barrel|shulker_box|furnace|smoker|crafting_table|anvil|enchanting_table|hopper|dispenser|dropper|door|trapdoor|gate|note_block|lectern|loom|cartography_table|grindstone|smithing_table|stonecutter|brewing_stand|beacon|bell|bed$)/;

async function safePlaceBlock(bot, item, targetPos, faceHint, state, { lookAtPos = null } = {}) {
  if (isPutBlockedItem(item.name)) {
    return { ok: false, note: `禁止放置危险物品 ${item.name}` };
  }
  const dim = bot.game?.dimension || 'overworld';
  const isLightDecor = Boolean(
    /_(?:sign|stairs|slab|fence|fence_gate)$/.test(item.name) ||
    BOAT_RE.test(item.name) ||
    FLOWER_OR_DECOR_RE.test(item.name)
  );
  if (isPosInsideProtectedBuilding(targetPos, state.millenaireBuilder, dim, isLightDecor ? 0 : 1)) {
    return { ok: false, note: '目标位于村庄保护建筑内，请走到屋外空地再放' };
  }
  if (!checkLeash(targetPos, state)) {
    return { ok: false, note: '目标超出自由游玩活动半径' };
  }
  const existing = bot.blockAt?.(targetPos);
  if (existing?.name?.endsWith('_sign')) {
    return { ok: false, note: '目标位置已有木牌，请选空格放置' };
  }
  if (existing && existing.boundingBox === 'block' && !['air', 'cave_air', 'short_grass', 'tall_grass', 'snow'].includes(existing.name)) {
    return { ok: false, note: `目标位置已有方块 ${existing.name}` };
  }
  const below = bot.blockAt?.(targetPos.offset(0, -1, 0));
  if (below?.name === 'farmland' && !FARMLAND_ALLOWED_PLANT_ITEMS.has(item.name)) {
    return { ok: false, note: '耕地上只能种农作物，不压普通方块' };
  }

  // 如果猫猫刚好站在目标格子里，先轻轻挪开一格
  const me = bot.entity?.position?.floored?.();
  if (bot.pathfinder?.goto && me && me.x === targetPos.x && me.z === targetPos.z && (me.y === targetPos.y || me.y + 1 === targetPos.y)) {
    await gotoWithAbort(bot, new PathGoals.GoalInvert(new PathGoals.GoalXZ(targetPos.x, targetPos.z)), {
      careful: true,
      timeoutMs: 3500,
      signal: state.signal,
    }).catch(err => {
      if (state.signal?.aborted || err?.name === 'AbortError') throw err;
    });
  }

  // 伸出桥面时优先点已铺桥板的侧面。够不到就沿桥走到上一块，避免寻路目标落在水里。
  const boatItem = BOAT_RE.test(item.name);
  const hintedFace = FACE_VECTORS[String(faceHint).toLowerCase()];
  const bridgeFace = !boatItem && below?.boundingBox !== 'block' &&
    DEFAULT_PLACE_DIRS.find(dir => {
      if (dir.y || (hintedFace && !dir.equals(hintedFace))) return false;
      const pos = targetPos.minus(dir);
      const placed = state.placedBlocks?.get(fmtPos(pos));
      return placed && bot.blockAt(pos)?.name === placed && /_(planks|slab|log)$|^(stone|cobblestone)$/.test(placed);
    });
  if (bridgeFace && bot.entity.position.distanceTo(targetPos.offset(0.5, 0.5, 0.5)) > 4.3) {
    const edge = targetPos.minus(bridgeFace).offset(0, 1, 0);
    await gotoWithDoorRecovery(bot, new PathGoals.GoalBlock(edge.x, edge.y, edge.z), edge, state);
    if (bot.entity.position.distanceTo(targetPos.offset(0.5, 0.5, 0.5)) > 4.3) {
      return { ok: false, note: `够不到桥头，请先走到 (${fmtPos(edge)})` };
    }
  } else if (!(await ensureReach(bot, targetPos, state, 4.3))) {
    return { ok: false, note: `走不到 (${fmtPos(targetPos)}) 附近` };
  }

  // 船是实体，右键水面后检查新出现的船，不能用等待方块变化的 placeBlock。
  if (boatItem) {
    const water = bot.blockAt(targetPos)?.name === 'water' ? targetPos :
      bot.blockAt(targetPos.offset(0, -1, 0))?.name === 'water' ? targetPos.offset(0, -1, 0) : null;
    if (!water) return { ok: false, note: '请把船放在水面上' };
    const surface = water.offset(0.5, 0.9, 0.5);
    const nearbyBoats = () => Object.values(bot.entities || {}).filter(e =>
      BOAT_RE.test(e?.name) && e.position?.distanceTo(surface) < 3);
    const before = new Set(nearbyBoats().map(e => e.id));
    await bot.equip(item, 'hand');
    await bot.lookAt(surface, true);
    bot.activateItem();
    for (let i = 0; i < 10; i++) {
      await sleepWithAbort(100, state.signal);
      const boat = nearbyBoats().find(e => !before.has(e.id));
      if (boat) return { ok: true, id: boat.id, note: `船已下水 ${boat.name}#${boat.id}@${fmtPos(boat.position)}` };
    }
    return { ok: false, note: '未看到新船，检查水面是否开阔或换个角度' };
  }

  const preferred = bridgeFace || hintedFace;
  const dirs = preferred ? [preferred, ...DEFAULT_PLACE_DIRS] : DEFAULT_PLACE_DIRS;

  let refBlock = null;
  let faceVec = null;
  for (const dir of dirs) {
    const candidate = bot.blockAt?.(targetPos.minus(dir));
    if (candidate && candidate.boundingBox === 'block') {
      refBlock = candidate;
      faceVec = dir;
      break;
    }
  }
  if (!refBlock || !faceVec) {
    return { ok: false, note: `(${fmtPos(targetPos)}) 周围没有可依附的实心方块` };
  }

  await bot.equip(item, 'hand');
  await sleepWithAbort(90, state.signal);
  // 贴在木桶/箱子/工作台/熔炉/自定义方块侧面时自动潜行，防止误打开容器界面
  const needSneak = INTERACTABLE_REF_RE.test(String(refBlock.name || ''));
  try {
    if (needSneak) {
      bot.setControlState?.('sneak', true);
      await sleepWithAbort(60, state.signal);
    }
    if (Array.isArray(lookAtPos) && typeof bot._placeBlockWithOptions === 'function') {
      // 楼梯的高边和立地牌背面朝放置者视线。按目标格算朝向，等下一物理帧把转头发给服务器。
      const front = /_(stairs|sign)$/.test(item.name);
      const aim = front
        ? bot.entity.position.offset(targetPos.x - lookAtPos[0], bot.entity.eyeHeight ?? 1.62, targetPos.z - lookAtPos[2])
        : new Vec3(...lookAtPos).offset(0.5, 0.5, 0.5);
      await bot.lookAt(aim, true);
      await sleepWithAbort(60, state.signal);
      await bot._placeBlockWithOptions(refBlock, faceVec, { swingArm: 'right', forceLook: 'ignore' });
    } else {
      await bot.lookAt(targetPos.offset(0.5, 0.5, 0.5), true);
      await bot.placeBlock(refBlock, faceVec);
    }
  } finally {
    if (needSneak) bot.setControlState?.('sneak', false);
  }
  state.placedBlocks?.set(fmtPos(targetPos), item.name);
  if (item.name.endsWith('_sign')) {
    const name = bot.blockAt(targetPos)?.name;
    if (name?.endsWith('_sign')) state.placedSigns.set(fmtPos(targetPos), { name, front: '', submitted: false });
  }
  await sleepWithAbort(150, state.signal);
  return { ok: true, note: `已在 (${fmtPos(targetPos)}) 放好 ${item.name}` };
}

async function leaveMount(bot, signal) {
  if (!bot.vehicle) return;
  // Mineflayer 的 dismount() 在新协议上发的是 jump。下船/下马应发 shift。
  if (!bot.setControlState) return bot.dismount?.();
  bot.setControlState('sneak', true);
  try {
    await sleepWithAbort(300, signal);
  } finally {
    bot.setControlState('sneak', false);
  }
}

// 上船后 Mineflayer 暂停步行物理。驾驶位客户端要逐 tick 发船的位置与桨，单发 forward 不会移动。
async function rowBoat(bot, dest, limitMs, state) {
  const boat = bot.vehicle;
  const client = bot._client;
  if (!client?.write || !boat?.position || (boat.passengers?.length && boat.passengers[0].id !== bot.entity.id)) {
    return { ok: false, note: '当前不能操桨，请确认坐在驾驶位' };
  }
  const endAt = Date.now() + limitMs;
  const distance = () => Math.hypot(dest.x - boat.position.x, dest.z - boat.position.z);
  let speed = 0;
  let corrected = false;
  const syncPosition = ({ x, y, z }) => {
    boat.position.set(x, y, z);
    bot.entity.position.set(x, y, z);
  };
  const onCorrection = packet => {
    if (bot.vehicle !== boat) return;
    syncPosition(packet);
    corrected = true;
  };
  const paddle = active => {
    bot.moveVehicle?.(0, active ? 1 : 0);
    client.write('steer_boat', { leftPaddle: active, rightPaddle: active });
  };
  client.on('vehicle_move', onCorrection);
  try {
    paddle(true);
    while (bot.vehicle === boat && !corrected && Date.now() < endAt && distance() > 1.5) {
      state.signal?.throwIfAborted();
      if (state.isInDanger?.()) return { ok: false, note: 'danger_interrupt' };
      const p = boat.position;
      const remaining = distance();
      const dx = (dest.x - p.x) / remaining;
      const dz = (dest.z - p.z) / remaining;
      speed = speed * 0.9 + 0.04;
      const next = p.offset(dx * speed, 0, dz * speed);
      const water = next.offset(0, -0.1, 0).floored();
      // 只在已加载的连续水面直划，遇岸、桥墩或低矮桥洞就停桨，让下一步绕行。
      if (bot.blockAt(water)?.name !== 'water' ||
          [1, 2].some(dy => bot.blockAt(water.offset(0, dy, 0))?.boundingBox !== 'empty')) break;
      const yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
      client.write('vehicle_move', { x: next.x, y: next.y, z: next.z, yaw, pitch: 0, onGround: false });
      syncPosition(next);
      await sleepWithAbort(50, state.signal);
    }
  } finally {
    client.removeListener('vehicle_move', onCorrection);
    if (bot.vehicle === boat) paddle(false);
  }
  const here = fmtPos(boat.position);
  return bot.vehicle === boat && distance() <= 1.5
    ? { ok: true, note: `已划船至 (${here})` }
    : { ok: false, note: `划船未抵达，当前 (${here})，可换个水面目标或下船上岸` };
}

/** 执行单个 Dot 风格微动作（支持 AbortSignal 与安全校验） */
export async function executeFreePlayOp(bot, action, state) {
  if (!action?.op) return { ok: false, note: '空动作' };
  if (state.signal?.aborted) return { ok: false, note: 'aborted' };
  if (state.isInDanger?.()) return { ok: false, note: 'danger_interrupt' };

  const op = action.op;
  try {
    switch (op) {
      case 'go': {
        let dest = null;
        const range = action.range ?? 1;
        if (action.target === 'owner') {
          const ownerEnt = state.ownerUsername ? resolvePlayerTarget(bot, state.ownerUsername).entity : null;
          dest = ownerEnt?.position?.floored() || null;
        } else if (action.target === 'home') {
          const h = state.baseState?.getHome?.();
          if (!h) return { ok: false, note: '还没设家' };
          dest = new Vec3(Math.round(h.x), Math.round(h.y), Math.round(h.z));
        } else if (Number.isFinite(action.x) && Number.isFinite(action.z)) {
          const y = Number.isFinite(action.y) ? action.y : Math.round(bot.entity?.position?.y ?? 64);
          dest = new Vec3(action.x, y, action.z);
        }
        // 只有明确指定回家/汇合才使用已有的传送宏，普通坐标始终走寻路。
        const named = action.target === 'home' || action.target === 'owner';
        if (bot.vehicle) {
          await leaveMount(bot, state.signal);
          if (bot.vehicle) return { ok: false, note: '尚未离开坐骑，无法步行' };
        }
        if (named && (!dest || !checkLeash(dest, state) || bot.entity.position.distanceTo(dest) > 48)) {
          const beforeDim = bot.game?.dimension;
          const result = action.target === 'home'
            ? await goHomeMacro(bot, { baseState: state.baseState, signal: state.signal })
            : await teleportNearPlayerForGift(bot, state.ownerUsername, { nearDistance: Math.max(2, range), signal: state.signal });
          if (result.ok) {
            const here = bot.entity.position.floored();
            if (beforeDim !== bot.game?.dimension) {
              state.placedSigns?.clear();
              state.placedBlocks?.clear();
            }
            if (beforeDim !== bot.game?.dimension || !checkLeash(here, state)) {
              state.leashOrigin?.set(here.x, here.y, here.z);
            }
            return { ok: true, note: `已${action.target === 'home' ? '回到基地' : '找到主人'} (${fmtPos(here)})` };
          }
          if (!dest || !checkLeash(dest, state)) return { ok: false, note: `未能抵达 ${action.target}: ${result.reason || '传送未到位'}` };
        }
        if (!dest) return { ok: false, note: 'go 缺少有效坐标或 target' };
        if (!checkLeash(dest, state)) {
          return { ok: false, note: `坐标 (${fmtPos(dest)}) 超出活动半径 ${state.leashRadius} 格` };
        }
        const goal = Number.isFinite(action.y) || action.target
          ? (range === 0 ? new PathGoals.GoalBlock(dest.x, dest.y, dest.z) : new PathGoals.GoalNear(dest.x, dest.y, dest.z, range))
          : new PathGoals.GoalNearXZ(dest.x, dest.z, range);
        const nav = await gotoWithDoorRecovery(bot, goal, dest, state);
        if (!nav.ok) {
          return { ok: false, note: `go 受阻(${String(nav.error?.message || 'path_failed').slice(0, 40)})，当前(${fmtPos(bot.entity?.position)})` };
        }
        return { ok: true, note: `已到达 (${fmtPos(bot.entity?.position)})${nav.passedDoor ? '(已推门穿过)' : ''}` };
      }

      case 'open_door': {
        const dest = Number.isFinite(action.x) && Number.isFinite(action.z)
          ? new Vec3(action.x, Number.isFinite(action.y) ? action.y : Math.round(bot.entity?.position?.y ?? 64), action.z)
          : null;
        const doorRes = await tryPassBlockingDoor(bot, dest, state.signal);
        if (!doorRes?.ok) return { ok: false, note: `附近未找到可推开的木门 (${doorRes?.reason || 'none'})` };
        if (!doorRes.crossed) return { ok: false, note: `木门已开，尚未穿过，当前 (${fmtPos(bot.entity.position)})，试试 walk 到门外` };
        return { ok: true, note: `已推开并穿过木门，现位于 (${fmtPos(bot.entity?.position)})` };
      }

      case 'swim': {
        if (!Number.isFinite(action.x) || !Number.isFinite(action.z)) {
          return { ok: false, note: 'swim 缺少 x/z' };
        }
        const dest = new Vec3(action.x + 0.5, bot.entity?.position?.y ?? 64, action.z + 0.5);
        if (!checkLeash(dest, state)) return { ok: false, note: '游泳目标超出活动半径' };
        const limitMs = clampInt(action.maxSec ?? action.sec, 20, 2, 45) * 1000;
        if (BOAT_RE.test(bot.vehicle?.name)) return await rowBoat(bot, dest, limitMs, state);
        const t0 = Date.now();
        try {
          while (Date.now() - t0 < limitMs && !state.signal?.aborted && !state.isInDanger?.()) {
            const p = bot.entity?.position;
            if (!p) break;
            if (Math.hypot(dest.x - p.x, dest.z - p.z) <= 1.5) break;
            // 水下防溺水护栏：氧气偏低时立即停冲刺上浮换气
            const oxy = hasWaterBreathing(bot) ? 20 : selfOxygenLevel(bot) ?? 20;
            if (oxy < 8) {
              bot.setControlState('forward', false);
              bot.setControlState('sprint', false);
              bot.setControlState('jump', true);
              await sleepWithAbort(450, state.signal);
              return { ok: false, note: `氧气偏低 (${oxy})，立即上浮中止游泳` };
            }
            await bot.lookAt(new Vec3(dest.x, p.y + 1.5, dest.z), true);
            bot.setControlState('forward', true);
            bot.setControlState('sprint', oxy >= 14);
            bot.setControlState('jump', Boolean(bot.entity?.isInWater || bot.entity?.isCollidedHorizontally || oxy < 14));
            await sleepWithAbort(120, state.signal);
          }
        } finally {
          bot.clearControlStates?.();
        }
        const end = bot.entity?.position;
        if (!end || Math.hypot(dest.x - end.x, dest.z - end.z) > 1.5) {
          return { ok: false, note: `涉水未到岸，当前 (${fmtPos(end)})，试试更近的岸边` };
        }
        return { ok: true, note: `涉水移动至 (${fmtPos(bot.entity?.position)})` };
      }

      case 'scout': {
        const radius = clampInt(action.radius, 64, 16, 96);
        const res = buildCompassScout(bot, { radius });
        state.lastLookup = `远景速览(${radius}格): ${res.summary || '周围较平坦，未见明显特色地形'}`;
        return { ok: true, ...res, note: state.lastLookup };
      }

      case 'look_blocks': {
        const query = String(action.query || '').trim().toLowerCase();
        if (!query) return { ok: false, note: 'look_blocks 缺少 query' };
        const radius = clampInt(action.radius, 24, 4, 64);
        const count = clampInt(action.count, 6, 1, 10);
        const reg = bot.registry?.blocksByName || {};
        const ids = Object.values(reg)
          .filter((b) => b && typeof b.name === 'string' && (b.name === query || b.name.includes(query)))
          .map((b) => b.id)
          .filter(Number.isInteger);
        if (!ids.length) {
          state.lastLookup = `未找到匹配 "${query}" 的方块类型`;
          return { ok: false, note: state.lastLookup };
        }
        if (typeof bot.findBlocks !== 'function') {
          state.lastLookup = '当前环境不支持 findBlocks';
          return { ok: false, note: state.lastLookup };
        }
        const hits = findEnvironmentBlocks(bot, { matching: ids, maxDistance: radius, count });
        const summary = hits
          .map((p) => {
            const b = bot.blockAt?.(p);
            return `${b?.name || query}@${fmtPos(p)}`;
          })
          .join(' ');
        state.lastLookup = summary ? `${query}(${hits.length}): ${summary}` : `${query}: ${radius}格内未发现`;
        return { ok: hits.length > 0, note: state.lastLookup };
      }

      case 'dig':
      case 'chip': {
        if (!Number.isFinite(action.x) || !Number.isFinite(action.y) || !Number.isFinite(action.z)) {
          return { ok: false, note: `${op} 缺少完整 x/y/z` };
        }
        const pos = new Vec3(action.x, action.y, action.z);
        if (!checkLeash(pos, state)) return { ok: false, note: '挖掘坐标超出活动半径' };
        const dim = bot.game?.dimension || 'overworld';
        const blk = bot.blockAt?.(pos);
        if (!blk || blk.name === 'air' || blk.name === 'cave_air') {
          return { ok: false, note: `(${fmtPos(pos)}) 已经是空气` };
        }
        // 屋外花草可采摘，地基与结构仍留出缓冲，奇观始终保留完整保护。
        if (isPosInsideProtectedBuilding(pos, state.millenaireBuilder, dim, WILD_PLANT_RE.test(blk.name) ? 0 : 2)) {
          return { ok: false, note: '禁止挖掘村庄保护建筑范围内方块' };
        }
        const ownBlock = state.placedBlocks?.get(fmtPos(pos)) === blk.name;
        if (!ownBlock && (STRUCTURAL_BLOCK_RE.test(blk.name) ||
            (blk.name.endsWith('_log') && isLikelyBuildingStructureLog(bot, pos)))) {
          return { ok: false, note: `保留已有建筑材料 ${blk.name}，请采集野外资源` };
        }
        if (isDigBlockedBlock(blk.name, blk)) {
          return { ok: false, note: `受保护方块不可挖掘: ${blk.name}` };
        }
        // 禁止挖开紧邻岩浆的墙体，也禁止直挖自己脚下掉进深坑或岩浆
        for (const off of [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 1, 0), new Vec3(0, -1, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]) {
          if (bot.blockAt?.(pos.plus(off))?.name === 'lava') {
            return { ok: false, note: '目标紧邻岩浆，取消挖掘以防危险' };
          }
        }
        const me = bot.entity?.position?.floored?.();
        if (me && me.x === pos.x && me.z === pos.z && pos.y === me.y - 1) {
          const below1 = bot.blockAt?.(pos.offset(0, -1, 0));
          const below2 = bot.blockAt?.(pos.offset(0, -2, 0));
          if (!below1 || below1.boundingBox !== 'block' || below1.name === 'lava' || (!below2 && below1.boundingBox !== 'block')) {
            return { ok: false, note: '禁止直挖脚下通向空洞/深坑的方块' };
          }
        }
        if (op === 'chip') {
          const cur = bot.entity?.position;
          if (!cur || cur.distanceTo(pos.offset(0.5, 0.5, 0.5)) > 4.8) {
            return { ok: false, note: `chip 距离超过 4.8 格，请先走近 (${fmtPos(pos)})` };
          }
        } else {
          const reachable = await ensureReach(bot, pos, state, 4.2);
          if (!reachable) return { ok: false, note: `走不到 (${fmtPos(pos)})` };
        }
        await equipBestToolForBlock(bot, blk, { baseState: state.baseState, allowAutoRefill: false }).catch(() => {});
        const freshBlk = bot.blockAt?.(pos);
        if (!freshBlk || freshBlk.name === 'air') return { ok: true, note: `(${fmtPos(pos)}) 已清空` };
        if (freshBlk.name !== blk.name || isDigBlockedBlock(freshBlk.name, freshBlk)) {
          return { ok: false, note: `目标已变为 ${freshBlk.name}，请重新确认` };
        }
        await bot.dig(freshBlk, true);
        state.placedBlocks?.delete(fmtPos(pos));
        await sleepWithAbort(160, state.signal);
        return { ok: true, note: `已挖掉 ${blk.name}@(${fmtPos(pos)})` };
      }

      case 'put': {
        if (!action.item || !Number.isFinite(action.x) || !Number.isFinite(action.y) || !Number.isFinite(action.z)) {
          return { ok: false, note: 'put 缺少 item 或 x/y/z' };
        }
        const item = findInventoryItem(bot, action.item);
        if (!item) return { ok: false, note: `背包里没有 ${action.item}` };
        return await safePlaceBlock(bot, item, new Vec3(action.x, action.y, action.z), action.face, state, {
          lookAtPos: action.lookAt || null,
        });
      }

      case 'write_sign': {
        if (!Number.isFinite(action.x) || !Number.isFinite(action.y) || !Number.isFinite(action.z)) {
          return { ok: false, note: 'write_sign 缺少 x/y/z' };
        }
        const rawLines = Array.isArray(action.lines) ? action.lines : [];
        const lines = rawLines.flatMap(l => String(l ?? '').split(/\r?\n/)).slice(0, 4).map(l => l.trim().slice(0, 32));
        if (!lines.some(Boolean)) return { ok: false, note: 'write_sign 缺少木牌文案 lines' };

        const pos = new Vec3(action.x, action.y, action.z);
        const key = fmtPos(pos);
        const isExistingSign = bot.blockAt?.(pos)?.name?.endsWith('_sign');

        if (isExistingSign && !state.placedSigns.has(key)) {
          return { ok: false, note: '不覆盖已有的玩家木牌，请选空地新立一块' };
        }
        if (isExistingSign && !(await ensureReach(bot, pos, state))) {
          return { ok: false, note: '够不到本轮立的木牌，请走近后再写' };
        }
        if (!isExistingSign) {
          const signItem = action.item
            ? findInventoryItem(bot, action.item)
            : (bot.inventory?.items?.() ?? []).find((i) => i.name.endsWith('_sign') && !i.name.includes('hanging'));
          if (!signItem) return { ok: false, note: '背包里没有木牌 (*_sign)' };
          // 支持 face:'north'|'south'|'east'|'west' 贴墙/树干/木桶（wall_sign），缺省默认立地上（无地面时自动回退邻墙）
          const placed = await safePlaceBlock(bot, signItem, pos, action.face || 'up', state, {
            lookAtPos: action.lookAt || null,
          });
          if (!placed.ok) return placed;
          await sleepWithAbort(200, state.signal);
        }
        if (typeof bot.updateSign !== 'function') {
          return { ok: false, note: '当前客户端不支持 updateSign' };
        }
        return await writePlacedSign(bot, pos, key, lines, state);
      }

      case 'write_book': {
        const pages = bookPages(action.pages);
        if (!pages.length) return { ok: false, note: 'write_book 缺少正文 pages' };
        const shouldSign = action.sign !== false;
        const title = String(action.title || '猫猫日记').replace(/[\r\n]+/g, ' ').trim().slice(0, 24) || '猫猫日记';
        const bookItem = (bot.inventory?.items?.() ?? []).find((i) => i.name === 'writable_book');
        if (!bookItem) {
          return { ok: false, note: '背包里没有书与笔 (writable_book)' };
        }
        const fn = shouldSign ? bot.signBook : bot.writeBook;
        if (typeof fn !== 'function') {
          return { ok: false, note: '当前客户端不支持写书' };
        }
        const { signal } = state;
        const { promise: cancelled, reject } = Promise.withResolvers();
        const onAbort = () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          const runWrite = shouldSign
            ? bot.signBook(bookItem.slot, pages, bot.username || 'GeminiCat', title)
            : bot.writeBook(bookItem.slot, pages);
          await Promise.race([runWrite, cancelled]);
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
        await sleepWithAbort(160, state.signal);
        return {
          ok: true,
          signed: shouldSign,
          title,
          pageCount: pages.length,
          note: shouldSign ? `已写完并签名《${title}》（${pages.length}页）` : `已写入草稿书（${pages.length}页）`,
        };
      }

      case 'borrow': {
        const item = action.item?.trim();
        if (!item) return { ok: false, note: 'borrow 缺少 item' };
        const count = clampInt(action.count, 1, 1, 64);
        const home = state.baseState?.getHome?.();
        const radius = state.leashRadius || FREE_PLAY_DEFAULTS.leashRadius;
        // 探索边缘到家还要算上仓库与家的偏移。已登记的大仓库由 withdrawMacro 单独检索。
        const homeDist = home ? Math.ceil(bot.entity.position.distanceTo(home)) : 0;
        const before = inventoryCounts(bot);
        const res = await withdrawMacro(bot, {
          item, count,
          radius: Math.max(32, radius, Math.min(homeDist, 2 * radius) + 24),
          baseState: state.baseState,
          signal: state.signal,
        });
        if (!res.ok) return { ok: false, withdrawn: 0, note: `借料失败 ${item}: ${res.message || res.reason || '未找到可取的库存'}` };
        const items = inventoryGains(bot, before)
          .filter(it => it.name === res.item || it.name.endsWith('_' + res.item) ||
            (res.item === 'log' && it.name.endsWith('_stem')) || (res.item === 'coal' && it.name === 'charcoal'));
        const detail = items.map(it => `${it.name}*${it.count}`).join(' ');
        return { ok: true, withdrawn: res.withdrawn, items, item: items[0]?.name || res.item,
          note: `借到 ${detail || res.item} (${res.withdrawn}/${count})` };
      }

      case 'craft': {
        if (!action.item) return { ok: false, note: 'craft 缺少 item' };
        const before = inventoryCounts(bot);
        const res = await craftMacro(bot, {
          item: action.item,
          count: clampInt(action.count, 1, 1, 16),
          baseState: state.baseState,
          signal: state.signal,
        });
        if (!res?.ok) return { ok: false, note: `合成失败 ${action.item}: ${res?.reason || '缺料或无配方'}` };
        const item = res.item || action.item;
        const gained = (inventoryCounts(bot).get(item) || 0) - (before.get(item) || 0);
        const count = gained > 0 ? gained : res.count;
        return { ok: true, item, count, note: `合成成功 ${item} x${count}` };
      }

      case 'open_chest': {
        if (!Number.isFinite(action.x) || !Number.isFinite(action.y) || !Number.isFinite(action.z)) {
          return { ok: false, note: 'open_chest 缺少 x/y/z' };
        }
        const pos = new Vec3(action.x, action.y, action.z);
        const blk = bot.blockAt?.(pos);
        if (!blk || !/chest|barrel|shulker_box/.test(blk.name)) {
          return { ok: false, note: `(${fmtPos(pos)}) 不是箱子或木桶` };
        }
        if (!(await reachContainer(bot, blk, state))) return { ok: false, note: '箱子超出范围或被遮挡' };
        const opened = await openContainerWithTimeout(bot, blk, { timeoutMs: 6000, signal: state.signal });
        if (!opened?.container) return { ok: false, note: `开箱失败: ${opened?.error?.message || 'timeout'}` };
        try {
          const items = (opened.container.containerItems?.() ?? []).map((i) => ({ name: i.name, count: i.count }));
          const text = items.slice(0, 16).map((i) => `${i.name}*${i.count}`).join(' ') || '(空)';
          state.lastLookup = `箱子@${fmtPos(pos)}: ${text}`;
          return { ok: true, items, note: state.lastLookup };
        } finally {
          try { opened.container.close(); } catch { /* ignore */ }
        }
      }

      case 'take':
      case 'stash': {
        if (!action.item || !Number.isFinite(action.x) || !Number.isFinite(action.y) || !Number.isFinite(action.z)) {
          return { ok: false, note: `${op} 缺少 item 或坐标` };
        }
        const pos = new Vec3(action.x, action.y, action.z);
        const blk = bot.blockAt?.(pos);
        if (!blk || !/chest|barrel|shulker_box/.test(blk.name)) {
          return { ok: false, note: `(${fmtPos(pos)}) 不是容器` };
        }
        if (!(await reachContainer(bot, blk, state))) return { ok: false, note: '容器超出范围或被遮挡' };
        const opened = await openContainerWithTimeout(bot, blk, { timeoutMs: 6000, signal: state.signal });
        if (!opened?.container) return { ok: false, note: '打开容器失败' };
        try {
          const wantName = resolveItemName(action.item) || action.item.toLowerCase();
          const wantCount = clampInt(action.count, 1, 1, 64);
          if (op === 'take') {
            const contents = opened.container.containerItems?.() ?? [];
            const match = contents.find(i => i.name === wantName) ||
              (!bot.registry?.itemsByName?.[wantName] && contents.find(i => i.name.includes(wantName)));
            if (!match) return { ok: false, note: `箱子里没有 ${wantName}` };
            const qty = Math.min(wantCount, match.count);
            await opened.container.withdraw(match.type, null, qty);
            return { ok: true, note: `从箱子取出 ${match.name}*${qty}` };
          } else {
            const match = findInventoryItem(bot, wantName);
            if (!match) return { ok: false, note: `背包里没有 ${wantName}` };
            if (isProtectedPersonalGear(match, { ironKitUnlocked: state.baseState?.isIronKitUnlocked?.() })) {
              return { ok: false, note: `随身装备 ${match.name} 不可存入箱子` };
            }
            const qty = Math.min(wantCount, match.count);
            await opened.container.deposit(match.type, null, qty);
            return { ok: true, note: `已存入 ${match.name}*${qty}` };
          }
        } finally {
          try { opened.container.close(); } catch { /* ignore */ }
        }
      }

      case 'cook':
      case 'take_furnace': {
        if (!Number.isFinite(action.x) || !Number.isFinite(action.y) || !Number.isFinite(action.z)) {
          return { ok: false, note: `${op} 缺少熔炉坐标` };
        }
        const pos = new Vec3(action.x, action.y, action.z);
        const blk = bot.blockAt?.(pos);
        if (!blk || !/furnace|smoker/.test(blk.name)) {
          return { ok: false, note: `(${fmtPos(pos)}) 不是熔炉` };
        }
        if (!(await reachContainer(bot, blk, state))) return { ok: false, note: '熔炉超出范围或被遮挡' };
        const opened = await openContainerWithTimeout(bot, blk, {
          timeoutMs: 6000,
          opener: 'openFurnace',
          signal: state.signal,
        });
        if (!opened?.container) return { ok: false, note: '打开熔炉失败' };
        try {
          const furnace = opened.container;
          if (op === 'take_furnace') {
            const outItem = furnace.outputItem?.();
            if (!outItem) return { ok: false, note: '熔炉里还没有烤好的成品' };
            await furnace.takeOutput();
            return { ok: true, note: `取出成品 ${outItem.name}*${outItem.count}` };
          }
          const inputItem = findInventoryItem(bot, action.item);
          if (!inputItem) return { ok: false, note: `背包里没有要烧的 ${action.item}` };
          const qty = Math.min(clampInt(action.count, 1, 1, 16), inputItem.count);
          if (action.fuel) {
            const fuelItem = findInventoryItem(bot, action.fuel);
            if (fuelItem) await furnace.putFuel(fuelItem.type, null, Math.min(2, fuelItem.count));
          }
          await furnace.putInput(inputItem.type, null, qty);
          return { ok: true, note: `已放入熔炉 ${inputItem.name}*${qty}` };
        } finally {
          try { opened.container.close(); } catch { /* ignore */ }
        }
      }

      case 'use_block': {
        if (!Number.isFinite(action.x) || !Number.isFinite(action.y) || !Number.isFinite(action.z)) {
          return { ok: false, note: 'use_block 缺少 x/y/z' };
        }
        const pos = new Vec3(action.x, action.y, action.z);
        if (!checkLeash(pos, state)) return { ok: false, note: '目标超出活动半径' };
        const blk = bot.blockAt?.(pos);
        if (!blk || blk.name === 'air') return { ok: false, note: '目标位置是空气' };
        if (action.item) {
          const it = findInventoryItem(bot, action.item);
          if (!it) return { ok: false, note: `背包里没有 ${action.item}` };
          if (isPutBlockedItem(it.name)) return { ok: false, note: `禁止使用危险物品 ${it.name}` };
          await bot.equip(it, 'hand');
        } else if (isPutBlockedItem(bot.heldItem?.name)) {
          await bot.unequip('hand');
        }
        if (!(await ensureReach(bot, pos, state, 4.2))) return { ok: false, note: '走不到目标方块旁' };
        await bot.lookAt(pos.offset(0.5, 0.5, 0.5), true);
        await bot.activateBlock(blk);
        await sleepWithAbort(180, state.signal);
        return { ok: true, note: `已交互 ${blk.name}@(${fmtPos(pos)})` };
      }

      case 'use_entity': {
        const rawTarget = action.target;
        if (rawTarget === undefined || rawTarget === null || rawTarget === '') {
          return { ok: false, note: 'use_entity 缺少 target' };
        }
        const radius = clampInt(action.radius, 48, 2, 48);
        const me = bot.entity?.position;
        const idMatch = typeof rawTarget === 'number'
          ? Math.round(rawTarget)
          : (/^#?(\d+)$/.test(String(rawTarget).trim()) ? Number(String(rawTarget).trim().replace(/^#/, '')) : null);
        let ent = null;
        if (Number.isInteger(idMatch)) {
          const byId = bot.entities?.[idMatch] || Object.values(bot.entities ?? {}).find((e) => e && e.id === idMatch);
          if (byId && byId !== bot.entity && byId.position && me && me.distanceTo(byId.position) <= radius && !isHostileThreatEntity(byId)) {
            ent = byId;
          }
        } else {
          const target = String(rawTarget).trim().toLowerCase();
          const candidates = Object.values(bot.entities ?? {})
            .filter((e) => e && e !== bot.entity && e.position && me && me.distanceTo(e.position) <= radius)
            .filter((e) => !isHostileThreatEntity(e))
            .filter((e) => {
              const nm = String(e.name || e.username || '').toLowerCase();
              return nm === target || nm.includes(target);
            })
            .sort((a, b) => me.distanceTo(a.position) - me.distanceTo(b.position));
          ent = candidates[0] || null;
        }
        if (!ent) return { ok: false, note: `附近 ${radius} 格未找到友好实体 ${rawTarget}` };
        if (!checkLeash(ent.position, state)) return { ok: false, note: '该实体超出活动半径' };
        if (action.item) {
          const it = findInventoryItem(bot, action.item);
          if (!it) return { ok: false, note: `背包里没有 ${action.item}` };
          await bot.equip(it, 'hand');
        }
        if (me.distanceTo(ent.position) > 3.2) {
          await gotoWithDoorRecovery(bot, new PathGoals.GoalNear(ent.position.x, ent.position.y, ent.position.z, 2), ent.position.floored(), state);
        }
        if (ent.isValid === false || !ent.position) return { ok: false, note: '实体已离开' };
        if (bot.entity.position.distanceTo(ent.position) > 3.2) {
          return { ok: false, note: `还够不到 ${ent.name}#${ent.id}，它现在在 (${fmtPos(ent.position)})` };
        }
        await bot.lookAt(ent.position.offset(0, (ent.height || 1.2) * 0.65, 0), true);
        if (!action.item && (BOAT_RE.test(ent.name) || /^(?:horse|donkey|mule|camel|llama|skeleton_horse|zombie_horse)$/.test(ent.name))) {
          if (bot.heldItem) await bot.unequip('hand');
          bot.mount(ent);
          await sleepWithAbort(350, state.signal);
          return bot.vehicle?.id === ent.id
            ? { ok: true, note: `已乘上 ${ent.name}#${ent.id}` }
            : { ok: false, note: `尚未乘上 ${ent.name}#${ent.id}，检查距离或是否已有乘客` };
        }
        await bot.activateEntity(ent);
        await sleepWithAbort(220, state.signal);
        return { ok: true, note: `已与 ${ent.username || ent.name}#${ent.id ?? '?'} 互动${action.item ? `（${action.item}）` : ''}` };
      }

      case 'dismount': {
        if (!bot.vehicle) return { ok: true, note: '当前没有骑乘' };
        await leaveMount(bot, state.signal);
        return bot.vehicle ? { ok: false, note: '尚未离开坐骑' } : { ok: true, note: '已下船或下坐骑' };
      }

      case 'collect': {
        const radius = clampInt(action.radius, 8, 2, 24);
        const before = inventoryCounts(bot);
        await collectNearbyDrops(bot, bot.entity?.position, state.signal, {
          radius,
          maxDrops: 12,
          careful: true,
          waitMs: 350,
        });
        const items = inventoryGains(bot, before);
        const detail = items.map(it => `${it.name}*${it.count}`).join(' ');
        return { ok: items.length > 0, items, note: detail ? `背包新增 ${detail}` : '背包没有新增物品，可用 mobs("item") 查看剩余掉落物' };
      }

      case 'drop': {
        if (!action.item) return { ok: false, note: 'drop 缺少 item' };
        const it = findInventoryItem(bot, action.item);
        if (!it) return { ok: false, note: `背包里没有 ${action.item}` };
        if (isProtectedPersonalGear(it, { ironKitUnlocked: state.baseState?.isIronKitUnlocked?.() })) {
          return { ok: false, note: `随身装备 ${it.name} 不可丢出` };
        }
        if (action.toOwner) {
          const ownerEnt = resolvePlayerTarget(bot, state.ownerUsername).entity;
          if (!ownerEnt?.position || !checkLeash(ownerEnt.position, state)) {
            return { ok: false, note: '主人不在活动范围内，礼物先留在背包' };
          }
          if (ownerEnt.position.distanceTo(bot.entity.position) > 3) {
            await gotoWithDoorRecovery(bot, new PathGoals.GoalNear(ownerEnt.position.x, ownerEnt.position.y, ownerEnt.position.z, 2), ownerEnt.position.floored(), state);
          }
          if (ownerEnt.isValid === false || ownerEnt.position.distanceTo(bot.entity.position) > 3) {
            return { ok: false, note: '没走到主人身边，礼物先留在背包' };
          }
          await bot.lookAt(ownerEnt.position.offset(0, 1.2, 0), true);
          state.signal?.throwIfAborted();
        }
        const qty = Math.min(clampInt(action.count, 1, 1, 64), it.count);
        await bot.toss(it.type, null, qty);
        await sleepWithAbort(120, state.signal);
        // 防回旋镖：递给主人后确认身后地面安全则轻退半步，避免把刚扔出的礼物自己吸回来
        if (action.toOwner && bot.entity?.position && typeof bot.setControlState === 'function') {
          const yaw = Number(bot.entity.yaw || 0);
          const bx = Math.floor(bot.entity.position.x + Math.sin(yaw) * 1.2);
          const bz = Math.floor(bot.entity.position.z + Math.cos(yaw) * 1.2);
          const by = Math.floor(bot.entity.position.y);
          const behindFloor = bot.blockAt?.(new Vec3(bx, by - 1, bz));
          const behindBody = bot.blockAt?.(new Vec3(bx, by, bz));
          if (behindFloor?.boundingBox === 'block' && behindFloor.name !== 'lava' && behindBody?.name !== 'lava') {
            bot.setControlState('back', true);
            try {
              await sleepWithAbort(320, state.signal);
            } finally {
              bot.setControlState('back', false);
            }
          }
        }
        return { ok: true, note: `已递出 ${it.name}*${qty}` };
      }

      case 'equip': {
        if (!action.item) return { ok: false, note: 'equip 缺少 item' };
        const it = findInventoryItem(bot, action.item);
        if (!it) return { ok: false, note: `背包里没有 ${action.item}` };
        await bot.equip(it, 'hand');
        return { ok: true, note: `已手持 ${it.name}` };
      }

      case 'eat': {
        const it = action.item
          ? findInventoryItem(bot, action.item)
          : (bot.inventory?.items?.() ?? []).find((i) => bot.registry?.foodsByName?.[i.name]);
        if (!it) return { ok: false, note: '背包里没有合适食物' };
        await bot.equip(it, 'hand');
        await bot.consume();
        return { ok: true, note: `已吃下 ${it.name}` };
      }

      case 'emote': {
        const allowedEmotes = new Set(['happy', 'shy', 'question', 'peek', 'celebrate', 'nod', 'shake']);
        const name = allowedEmotes.has(action.name) ? action.name : 'happy';
        state.bodyLanguage?.trigger?.(name);
        return { ok: true, note: `做出表情 ${name}` };
      }

      case 'say': {
        const text = String(action.text || '').trim();
        if (!text) return { ok: false, note: '发言内容为空' };
        const sent = state.trySay(text);
        return sent ? { ok: true, note: `说: ${text}` } : { ok: false, note: '本轮发言次数/冷却限制，已静音跳过' };
      }

      case 'wait': {
        const sec = Math.max(0.1, Math.min(5, Number(action.sec) || 2));
        await sleepWithAbort(Math.round(sec * 1000), state.signal);
        return { ok: true, note: `停留观察 ${sec} 秒` };
      }

      case 'finish':
        return { ok: true, finished: true, note: action.summary || '自由游玩收尾' };

      default:
        return { ok: false, note: `未知微动作 ${op}` };
    }
  } catch (err) {
    if (err?.name === 'AbortError' || state.signal?.aborted) throw err;
    return { ok: false, note: `${op} 失败: ${String(err?.message || err).slice(0, 80)}` };
  }
}

/**
 * 沙箱化 Dot 风格 Playkit JS 执行器（executeFreePlayCode）：
 * - 在隔离的 node:vm 上下文中运行模型编写的短异步脚本（禁止访问 process/require/fs/eval/wasm）；
 * - 全部写操作均经由 executeFreePlayOp 走完村庄建筑/耕地/箱子/床/已有木牌/OP随身装备/活动围栏护栏；
 * - 支持 sync 死循环超时（2.5s）、单次脚本总时长上限（60s）、动作计数上限（64 次）与即时遇险/停下信号中断。
 */
export async function executeFreePlayCode(
  bot,
  code,
  state,
  { maxOps = FREE_PLAY_DEFAULTS.maxOps, scriptTimeoutMs = FREE_PLAY_DEFAULTS.scriptTimeoutMs } = {}
) {
  const src = String(code || '').trim();
  if (!src) return { ok: true, opsCount: 0, logs: [], dangerInterrupted: false };

  const scriptAbort = new AbortController();
  const combinedSignal = state.signal
    ? AbortSignal.any([state.signal, scriptAbort.signal])
    : scriptAbort.signal;
  const scopedState = { ...state, signal: combinedSignal };
  const logs = [];
  const opHistory = [];
  let opsCount = 0;
  let activeOpsCount = 0;
  let dangerInterrupted = false;
  let scriptTimedOut = false;
  let observedWorld = false;

  const pushLog = (...args) => {
    if (logs.length >= 32) return;
    const text = args
      .map((a) => {
        if (typeof a === 'string') return a;
        try { return JSON.stringify(a); } catch { return String(a); }
      })
      .join(' ')
      .replace(/[\r\n]+/g, ' ')
      .slice(0, 360);
    if (text) logs.push(text);
  };

  const guardOp = async (opObj) => {
    if (combinedSignal.aborted) {
      throw Object.assign(new Error('Script aborted'), { name: 'AbortError' });
    }
    if (state.isInDanger?.()) {
      dangerInterrupted = true;
      throw Object.assign(new Error('Danger interrupt'), { name: 'AbortError', freePlayDanger: true });
    }
    if (opsCount >= maxOps) {
      throw new Error(`单回合脚本动作达到上限 (${maxOps})`);
    }
    opsCount += 1;
    if (!PASSIVE_TURN_OPS.has(opObj.op)) activeOpsCount += 1;
    const res = await executeFreePlayOp(bot, opObj, scopedState);
    opHistory.push({ op: opObj.op, ok: Boolean(res?.ok), note: String(res?.note || '').slice(0, 160) });
    if (res?.note === 'danger_interrupt') {
      dangerInterrupted = true;
      throw Object.assign(new Error('Danger interrupt'), { name: 'AbortError', freePlayDanger: true });
    }
    return res;
  };

  const toCoords = (a, b, c) => {
    if (a && typeof a === 'object') {
      return { x: Number(a.x), y: Number(a.y), z: Number(a.z) };
    }
    return { x: Number(a), y: Number(b), z: Number(c) };
  };

  const sandbox = Object.create(null);
  Object.assign(sandbox, {
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    Date,
    Promise,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    v: (x, y, z) => ({ x: Math.round(Number(x)), y: Math.round(Number(y)), z: Math.round(Number(z)) }),
    pos: () => {
      const p = bot?.entity?.position?.floored?.();
      return p ? { x: p.x, y: p.y, z: p.z } : { x: 0, y: 64, z: 0 };
    },
    ownerPos: () => {
      const ent = state.ownerUsername ? resolvePlayerTarget(bot, state.ownerUsername).entity : null;
      const p = ent?.position?.floored?.();
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    },
    homePos: () => {
      const h = state.baseState?.getHome?.();
      return h ? { x: Math.round(h.x), y: Math.round(h.y), z: Math.round(h.z) } : null;
    },
    dist: (a, b) => {
      const p1 = a && typeof a === 'object' ? a : sandbox.pos();
      const p2 = b && typeof b === 'object' ? b : sandbox.pos();
      return Number(Math.hypot((p1.x ?? 0) - (p2.x ?? 0), (p1.y ?? 0) - (p2.y ?? 0), (p1.z ?? 0) - (p2.z ?? 0)).toFixed(2));
    },
    at: (x, y, z) => {
      observedWorld = true;
      const c = toCoords(x, y, z);
      if (!Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)) return null;
      const blk = bot?.blockAt?.(new Vec3(Math.floor(c.x), Math.floor(c.y), Math.floor(c.z)));
      if (!blk) return null;
      return { name: blk.name, boundingBox: blk.boundingBox, x: Math.floor(c.x), y: Math.floor(c.y), z: Math.floor(c.z), ...readSign(blk) };
    },
    n: (itemName) => {
      const q = resolveItemName(itemName) || String(itemName || '').trim().toLowerCase();
      if (!q) return 0;
      return (bot?.inventory?.items?.() ?? [])
        .filter((i) => i.name === q || (!bot.registry?.itemsByName?.[q] && i.name.includes(q)))
        .reduce((s, i) => s + (i.count || 0), 0);
    },
    bag: () => (bot?.inventory?.items?.() ?? []).map((i) => ({ name: i.name, count: i.count })),
    find: (query, radius = 24, count = 8) => {
      observedWorld = true;
      const q = String(query || '').trim().toLowerCase();
      if (!q || typeof bot?.findBlocks !== 'function') return [];
      const reg = bot.registry?.blocksByName || {};
      const ids = Object.values(reg)
        .filter((b) => b && typeof b.name === 'string' && (b.name === q || b.name.includes(q)))
        .map((b) => b.id)
        .filter(Number.isInteger);
      if (!ids.length) return [];
      const me = bot.entity?.position || new Vec3(0, 64, 0);
      return findEnvironmentBlocks(bot, { matching: ids, maxDistance: clampInt(radius, 24, 2, 64), count: clampInt(count, 8, 1, 20) })
        .map((p) => ({
          name: bot.blockAt?.(p)?.name || q,
          x: p.x,
          y: p.y,
          z: p.z,
          dist: Number(me.distanceTo(p).toFixed(1)),
        }));
    },
    mobs: (query = '', radius = 28) => {
      observedWorld = true;
      const q = String(query || '').trim().toLowerCase();
      const me = bot?.entity?.position;
      if (!me) return [];
      const maxR = clampInt(radius, 28, 2, 48);
      return Object.values(bot.entities ?? {})
        .filter((e) => e && e !== bot.entity && e.position && me.distanceTo(e.position) <= maxR)
        .filter((e) => !q || String(e.name || e.username || '').toLowerCase().includes(q))
        .sort((a, b) => me.distanceTo(a.position) - me.distanceTo(b.position))
        .slice(0, 16)
        .map((e) => {
          const { baby, tamed, sitting } = extractEntityFlags(e);
          const drop = droppedStack(e);
          return {
            id: e.id,
            ...(drop?.name ? { item: drop.name, count: drop.count } : {}),
            name: e.username || e.name || e.type,
            x: Math.floor(e.position.x),
            y: Math.floor(e.position.y),
            z: Math.floor(e.position.z),
            dist: Number(me.distanceTo(e.position).toFixed(1)),
            hostile: isHostileThreatEntity(e),
            ...(baby ? { baby: true } : {}),
            ...(tamed ? { tamed: true } : {}),
            ...(sitting ? { sitting: true } : {}),
            // 重连或卸载区块后数字 id 会变。短标记只供认宠物，不用来直接交互。
            ...(tamed && e.uuid ? { petKey: e.uuid.slice(0, 8) } : {}),
          };
        });
    },
    radar: (radius = 7, mode = 'auto') => {
      observedWorld = true;
      return renderAsciiRadar(bot, { radius: clampInt(radius, 7, 3, 7), mode });
    },
    slice: (dy = 0, radius = 5) => {
      observedWorld = true;
      return renderAsciiSlice(bot, { dy, radius: clampInt(radius, 5, 2, 7) });
    },
    scout: (radius = 64) => {
      observedWorld = true;
      const r = clampInt(radius, 64, 16, 96);
      const res = buildCompassScout(bot, { radius: r });
      scopedState.lastLookup = `远景速览(${r}格): ${res.summary || '周围较平坦，未见明显特色地形'}`;
      return res;
    },
    log: pushLog,
    go: async (a, b, c, d) => {
      if (a === 'owner' || a === 'home') return guardOp({ op: 'go', target: a, range: clampInt(b, 2, 0, 8) });
      if (a && typeof a === 'object') return guardOp({ op: 'go', x: a.x, y: a.y, z: a.z, range: clampInt(b, 1, 0, 8) });
      return guardOp({ op: 'go', x: Number(a), y: Number(b), z: Number(c), range: clampInt(d, 1, 0, 8) });
    },
    openDoor: async (x, y, z) => {
      if (x && typeof x === 'object') {
        const c = toCoords(x);
        return guardOp({ op: 'open_door', x: c.x, y: c.y, z: c.z });
      }
      return guardOp({ op: 'open_door', ...(Number.isFinite(Number(x)) && Number.isFinite(Number(z)) ? { x: Number(x), y: Number(y), z: Number(z) } : {}) });
    },
    walk: async (x, z, range = 1) => guardOp({ op: 'go', x: Number(x), z: Number(z), range: clampInt(range, 1, 0, 8) }),
    swim: async (x, z, maxSec = 20) => guardOp({ op: 'swim', x: Number(x), z: Number(z), maxSec: clampInt(maxSec, 20, 2, 45) }),
    dig: async (x, y, z) => {
      const c = toCoords(x, y, z);
      return guardOp({ op: 'dig', x: c.x, y: c.y, z: c.z });
    },
    chip: async (x, y, z) => {
      const c = toCoords(x, y, z);
      return guardOp({ op: 'chip', x: c.x, y: c.y, z: c.z });
    },
    put: async (item, x, y, z, faceOrOpts) => {
      let c, opt;
      if (x && typeof x === 'object') {
        c = toCoords(x);
        opt = y;
      } else {
        c = { x: Number(x), y: Number(y), z: Number(z) };
        opt = faceOrOpts;
      }
      const face = typeof opt === 'string' ? opt : opt?.face;
      const lookAt = normalizeLookAt(opt?.lookAt, c.y);
      return guardOp({
        op: 'put',
        item: String(item || ''),
        x: c.x,
        y: c.y,
        z: c.z,
        ...(face ? { face: String(face) } : {}),
        ...(lookAt ? { lookAt } : {}),
      });
    },
    writeSign: async (x, y, z, lines, itemOrOpts) => {
      let c, rawLines, opt;
      if (x && typeof x === 'object') {
        c = toCoords(x);
        rawLines = y;
        opt = z;
      } else {
        c = { x: Number(x), y: Number(y), z: Number(z) };
        rawLines = lines;
        opt = itemOrOpts;
      }
      const item = typeof opt === 'string' ? opt : opt?.item;
      const face = opt && typeof opt === 'object' && opt.face ? String(opt.face) : undefined;
      return guardOp({
        op: 'write_sign',
        x: c.x,
        y: c.y,
        z: c.z,
        lines: Array.isArray(rawLines) ? rawLines : [String(rawLines || '')],
        ...(item ? { item: String(item) } : {}),
        ...(opt?.lookAt ? { lookAt: normalizeLookAt(opt.lookAt, c.y) } : {}),
        ...(face ? { face } : {}),
      });
    },
    writeBook: async (title, pages, sign = true) =>
      guardOp({
        op: 'write_book',
        title: String(title || '猫猫日记'),
        pages: Array.isArray(pages) ? pages : [String(pages || '')],
        sign: sign !== false,
      }),
    craft: async (item, count = 1) => guardOp({ op: 'craft', item: String(item || ''), count: clampInt(count, 1, 1, 16) }),
    borrow: async (item, count = 1) => guardOp({ op: 'borrow', item: String(item || ''), count: clampInt(count, 1, 1, 64) }),
    openChest: async (x, y, z) => {
      const c = toCoords(x, y, z);
      return guardOp({ op: 'open_chest', x: c.x, y: c.y, z: c.z });
    },
    take: async (x, y, z, item, count = 1) => {
      if (x && typeof x === 'object') {
        const c = toCoords(x);
        return guardOp({ op: 'take', x: c.x, y: c.y, z: c.z, item: String(y || ''), count: clampInt(z, 1, 1, 64) });
      }
      return guardOp({ op: 'take', x: Number(x), y: Number(y), z: Number(z), item: String(item || ''), count: clampInt(count, 1, 1, 64) });
    },
    stash: async (x, y, z, item, count = 1) => {
      if (x && typeof x === 'object') {
        const c = toCoords(x);
        return guardOp({ op: 'stash', x: c.x, y: c.y, z: c.z, item: String(y || ''), count: clampInt(z, 1, 1, 64) });
      }
      return guardOp({ op: 'stash', x: Number(x), y: Number(y), z: Number(z), item: String(item || ''), count: clampInt(count, 1, 1, 64) });
    },
    cook: async (x, y, z, item, count = 1, fuel) =>
      guardOp({ op: 'cook', x: Number(x), y: Number(y), z: Number(z), item: String(item || ''), count: clampInt(count, 1, 1, 16), ...(fuel ? { fuel: String(fuel) } : {}) }),
    takeFurnace: async (x, y, z) => {
      const c = toCoords(x, y, z);
      return guardOp({ op: 'take_furnace', x: c.x, y: c.y, z: c.z });
    },
    useBlock: async (x, y, z, item) => {
      if (x && typeof x === 'object') {
        const c = toCoords(x);
        return guardOp({ op: 'use_block', x: c.x, y: c.y, z: c.z, ...(y ? { item: String(y) } : {}) });
      }
      return guardOp({ op: 'use_block', x: Number(x), y: Number(y), z: Number(z), ...(item ? { item: String(item) } : {}) });
    },
    useEntity: async (target, item, radius = 48) =>
      guardOp({
        op: 'use_entity',
        target: typeof target === 'number' ? Math.round(target) : String(target || ''),
        ...(item ? { item: String(item) } : {}),
        radius: clampInt(radius, 48, 2, 48),
      }),
    dismount: async () => guardOp({ op: 'dismount' }),
    collect: async (radius = 8) => guardOp({ op: 'collect', radius: clampInt(radius, 8, 2, 24) }),
    drop: async (item, count = 1, toOwner = false) =>
      guardOp({ op: 'drop', item: String(item || ''), count: clampInt(count, 1, 1, 64), toOwner: Boolean(toOwner) }),
    equip: async (item) => guardOp({ op: 'equip', item: String(item || '') }),
    eat: async (item) => guardOp({ op: 'eat', ...(item ? { item: String(item) } : {}) }),
    emote: async (name) => guardOp({ op: 'emote', name: String(name || 'happy') }),
    say: async (text) => guardOp({ op: 'say', text: String(text || '') }),
    wait: async (sec = 1) => guardOp({ op: 'wait', sec }),
  });

  const context = vm.createContext(sandbox, {
    name: 'GeminiCatFreePlay',
    codeGeneration: { strings: false, wasm: false },
  });

  const timer = setTimeout(() => {
    scriptTimedOut = true;
    scriptAbort.abort(new Error(`FreePlay script timed out after ${scriptTimeoutMs}ms`));
  }, Math.max(3000, Math.min(60000, Number(scriptTimeoutMs) || FREE_PLAY_DEFAULTS.scriptTimeoutMs)));

  try {
    const compiled = new vm.Script(`(async () => {\n${src}\n})()`, { filename: 'free_play_turn.js' });
    const promise = compiled.runInContext(context, { timeout: 2500 });
    await Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        if (combinedSignal.aborted) {
          reject(combinedSignal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          return;
        }
        combinedSignal.addEventListener(
          'abort',
          () => reject(combinedSignal.reason || Object.assign(new Error('Aborted'), { name: 'AbortError' })),
          { once: true }
        );
      }),
    ]);
    state.lastLookup = scopedState.lastLookup;
    return { ok: true, opsCount, activeOpsCount, observedWorld, opHistory, logs, dangerInterrupted: false };
  } catch (err) {
    state.lastLookup = scopedState.lastLookup;
    if (dangerInterrupted || err?.freePlayDanger || state.signal?.reason?.freePlayDanger) {
      return { ok: false, opsCount, activeOpsCount, opHistory, logs, dangerInterrupted: true, error: 'danger_interrupt' };
    }
    if (state.signal?.aborted && !scriptTimedOut) {
      throw err;
    }
    return {
      ok: false,
      opsCount,
      activeOpsCount,
      opHistory,
      logs,
      dangerInterrupted: false,
      error: scriptTimedOut ? `脚本超过 ${Math.round(scriptTimeoutMs / 1000)}s 已自动停止` : String(err?.message || err).slice(0, 120),
    };
  } finally {
    clearTimeout(timer);
    scriptAbort.abort();
  }
}

/**
 * 运行一轮自由游玩会话（默认 8 分钟，不限回合）：
 * - 遇险时自动暂停计时并切换 onDangerDefend（defend），危险解除后补偿暂停时长并无缝继续剩余游玩时间；
 * - 结束后交还主脑继续常规决策。
 */
export async function runFreePlaySession(
  bot,
  {
    goal = '在附近自由逛逛，做点有趣的小事',
    durationMs = FREE_PLAY_DEFAULTS.durationMs,
    maxTurns = FREE_PLAY_DEFAULTS.maxTurns,
    minTurnGapMs = FREE_PLAY_DEFAULTS.minTurnGapMs,
    leashRadius = FREE_PLAY_DEFAULTS.leashRadius,
    dangerPollMs = 400,
    requestTurn,
    onDangerDefend = null,
    signal = null,
    requestEpoch = null,
    getCurrentEpoch = null,
    baseState = null,
    millenaireBuilder = null,
    bodyLanguage = null,
    sessionContext = null,
    ownerUsername = '',
    isOwnerOnline = () => true,
    isInDanger = () => false,
    say = () => false,
    onStateChange = () => {},
  } = {}
) {
  if (typeof requestTurn !== 'function') {
    return { ok: false, reason: 'missing_request_turn', turns: 0, actionsExecuted: 0, defenseCount: 0, defensePausedMs: 0, nextNote: '' };
  }
  const startedAt = Date.now();
  const safeDurationMs = clampInt(durationMs, FREE_PLAY_DEFAULTS.durationMs, 10000, FREE_PLAY_DEFAULTS.maxDurationMs);
  const safeMaxTurns = turnLimit(maxTurns);
  let deadlineAt = startedAt + safeDurationMs;
  const leashOrigin = bot?.entity?.position?.floored?.()?.clone?.() || new Vec3(0, 64, 0);
  // 库存与八方位远景速览只在出发时冻结一次，后续用动态反馈或按需 scout() 更新，不破坏前缀缓存。
  const frozenSessionPrefix = buildSessionPrefix({
    goal,
    memories: sessionContext?.memories,
    landmarks: sessionContext?.landmarks,
    prevNote: sessionContext?.prevNote,
    warehouseHint: buildWarehouseHint(bot, baseState),
    scoutHint: buildCompassScout(bot, { radius: 64, basePos: leashOrigin }).summary,
  });

  let saysUsed = 0;
  let lastSayAt = 0;
  const trySay = (text) => {
    const clean = String(text || '').replace(/[\r\n]+/g, ' ').trim();
    if (!clean || clean.startsWith('/')) return false;
    if (!isOwnerOnline()) return false;
    const now = Date.now();
    if (saysUsed >= FREE_PLAY_DEFAULTS.maxSessionSays) return false;
    if (lastSayAt && now - lastSayAt < FREE_PLAY_DEFAULTS.sayCooldownMs) return false;
    const ok = say(clean);
    if (ok !== false) {
      saysUsed += 1;
      lastSayAt = now;
      return true;
    }
    return false;
  };

  let dangerAbort = new AbortController();
  // 规划回退和借料寻路也受整轮预算约束。defend 结束补时后重新计算截止时间。
  const makeStepSignal = () => AbortSignal.any([
    ...(signal ? [signal] : []),
    dangerAbort.signal,
    AbortSignal.timeout(Math.max(0, deadlineAt - Date.now())),
  ]);
  let defendingNow = false;
  let defenseCount = 0;
  let totalDefensePausedMs = 0;
  let dangerRetryBudget = 6;

  const state = {
    signal: makeStepSignal(),
    baseState,
    millenaireBuilder,
    bodyLanguage,
    ownerUsername,
    leashOrigin,
    leashRadius: clampInt(leashRadius, FREE_PLAY_DEFAULTS.leashRadius, 16, 256),
    isInDanger,
    trySay,
    lastLookup: null,
    placedSigns: new Map(),
    placedBlocks: new Map(),
  };

  const recentActionLogs = [];
  let sessionPlan = '';
  const turnHistory = [];
  const agySession = { conversationId: null, model: null, sentHistoryLen: 0 };
  let turns = 0;
  // 字符串写入后不再改动。中途遇险也先保留已经完成的动作，再追加护卫结果。
  const compact = text => String(text || '').replace(/\s+/g, ' ').trim();
  const rememberTurn = (...parts) => {
    turnHistory.push(`T${Math.max(1, turns)}: ${parts.filter(Boolean).map(compact).join(' | ')}`);
  };
  let pendingStep = null;
  const finishStep = (extra = '') => {
    if (!pendingStep) return;
    rememberTurn(...pendingStep, extra);
    pendingStep = null;
  };
  let actionsExecuted = 0;
  let consecutiveFailures = 0;
  let consecutivePassiveTurns = 0;
  let finalSummary = '';
  let finalMemory = '';
  let finalLandmark = null;
  let finalNextNote = '';
  let exitReason = 'completed';

  const emitState = (extra = {}) => {
    try {
      onStateChange({
        active: true,
        defending: defendingNow,
        goal,
        turn: turns,
        maxTurns: safeMaxTurns,
        startedAt,
        deadlineAt,
        actionsExecuted,
        defenseCount,
        ...extra,
      });
    } catch {
      // ignore UI callback error
    }
  };

  // 1.21.11 下船或被马甩下时服务端会发空乘客表。Mineflayer 只更新仍在表中的乘客。
  const onPassengers = ({ entityId, passengers }) => {
    const vehicle = bot.vehicle;
    if (!vehicle || vehicle.id !== entityId || passengers.includes(bot.entity.id)) return;
    bot.vehicle = null;
    bot.entity.vehicle = null;
    if (vehicle.passengers) vehicle.passengers = vehicle.passengers.filter(e => e.id !== bot.entity.id);
    bot.emit('dismount', vehicle);
  };
  bot._client?.on?.('set_passengers', onPassengers);

  // 400ms 后台险情监听：一旦周围刷新怪物或遇险，立即打断当前步行/等待/思考并切入 defend（不取消外层 free_play）
  const dangerWatcher = setInterval(() => {
    if (defendingNow || signal?.aborted) return;
    try {
      if (isInDanger()) {
        dangerAbort.abort(Object.assign(new Error('FreePlay danger pause'), { name: 'AbortError', freePlayDanger: true }));
      }
    } catch {
      // ignore
    }
  }, Math.max(100, Number(dangerPollMs) || 400));

  async function handleDangerAndResume() {
    if (signal?.aborted) return 'aborted';
    if (typeof onDangerDefend !== 'function') return 'danger';
    if ((bot?.health ?? 20) <= 0) return 'danger';
    if (dangerRetryBudget <= 0) return 'danger';
    dangerRetryBudget -= 1;

    defendingNow = true;
    const pauseStart = Date.now();
    try {
      bot.clearControlStates?.();
      bot.pathfinder?.setGoal?.(null);
      await leaveMount(bot, signal);
    } catch {
      // ignore
    }
    defenseCount += 1;
    emitState({ lastThought: '遇险暂停，先脱险再继续' });
    console.log(`[FreePlay] 暂停自由游玩计时，正在避险（第 ${defenseCount} 次）`);

    let defRes = null;
    try {
      defRes = await onDangerDefend({ signal, bot, ownerUsername });
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') return 'aborted';
      console.warn('[FreePlay] 遇险自动 defend 异常:', err?.message || err);
    } finally {
      defendingNow = false;
    }

    if (signal?.aborted) return 'aborted';
    if ((bot?.health ?? 20) <= 0) return 'danger';

    const rawPausedMs = Math.max(0, Date.now() - pauseStart);
    const creditLeft = Math.max(0, FREE_PLAY_DEFAULTS.maxDefensePauseMs - totalDefensePausedMs);
    const creditMs = Math.min(rawPausedMs, creditLeft);
    totalDefensePausedMs += creditMs;
    deadlineAt += creditMs;

    // 刷新内部危险中断信号，准备继续剩余自由游玩
    dangerAbort = new AbortController();
    state.signal = makeStepSignal();

    // 若护卫结束后依然持续处于危险中，短暂等待并再检一次；仍未脱险则安全结束本轮
    if (isInDanger()) {
      await sleepWithAbort(400, signal).catch(() => {});
      if (signal?.aborted) return 'aborted';
      if (isInDanger()) {
        return 'danger';
      }
    }

    const secStr = Math.max(1, Math.round(rawPausedMs / 1000));
    const here = bot.entity?.position?.floored?.();
    if (defRes?.water && here && !checkLeash(here, state)) {
      // 防溺水紧急 /home 或 /tpa 可能已远离原探索区。
      leashOrigin.set(here.x, here.y, here.z);
    }
    const events = [
      defRes?.water && '防溺水换气',
      defRes?.hazard && `避险(${defRes.hazard})`,
      defRes?.defended && 'defend 护卫',
    ].filter(Boolean);
    const note = defRes?.note || `${events.join('、') || '避险'}结束，现位于(${fmtPos(here)})，已补时${Math.round(creditMs / 1000)}s`;
    recentActionLogs.push(note);
    finishStep('遇险暂停，未执行完的动作需重新确认');
    rememberTurn('已脱险', note);
    consecutivePassiveTurns = 0;
    if (recentActionLogs.length > 10) recentActionLogs.shift();
    console.log(`[FreePlay] 危险解除（${secStr}s），${note}`);
    emitState({ lastThought: '危险解除，继续玩~' });
    return 'resumed';
  }

  emitState({ lastThought: '准备出发' });
  console.log(`[FreePlay] 进入自由游玩频道: goal="${goal}", 最长 ${Math.round(safeDurationMs / 1000)}s${safeMaxTurns ? ` / ${safeMaxTurns} 回合` : ''}`);

  try {
    for (let turn = 1; !safeMaxTurns || turn <= safeMaxTurns; turn++) {
      if (signal?.aborted) {
        exitReason = 'aborted';
        break;
      }
      if (isInDanger() || dangerAbort.signal.aborted) {
        const res = await handleDangerAndResume();
        if (res !== 'resumed') {
          exitReason = res;
          break;
        }
      }
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) {
        exitReason = 'time_up';
        break;
      }

      turns = turn;
      const turnStartedAt = Date.now();
      const homePos = baseState?.getHome?.() || null;
      const obs = buildFreePlayObservation(bot, {
        ownerUsername,
        goal,
        sessionPrefix: frozenSessionPrefix,
        sessionPlan,
        turnHistory,
        deltaHistory: turnHistory.slice(agySession.sentHistoryLen),
        turn,
        maxTurns: safeMaxTurns,
        remainingSec: Math.max(0, remainingMs / 1000),
        leashOrigin,
        leashRadius: state.leashRadius,
        homePos,
        recentActionLogs,
        lastLookup: state.lastLookup,
        saysUsed,
        maxSays: FREE_PLAY_DEFAULTS.maxSessionSays,
        ownerOnline: Boolean(isOwnerOnline()),
      });
      const payload = buildFreePlayTurnPayload(obs);
      const stepLabel = safeMaxTurns ? `${turn}/${safeMaxTurns}` : String(turn);
      emitState({ lastThought: `第 ${stepLabel} 步思考中` });

      let turnRes;
      try {
        turnRes = await requestTurn(payload, {
          signal: state.signal,
          requestEpoch,
          getCurrentEpoch,
          parse: parseFreePlayTurnOutput,
          timeoutMs: Math.min(60000, remainingMs),
          session: agySession,
        });
      } catch (err) {
        if (signal?.aborted) {
          exitReason = 'aborted';
          break;
        }
        if (state.signal.reason?.name === 'TimeoutError') {
          exitReason = 'time_up';
          break;
        }
        if (dangerAbort.signal.aborted || isInDanger()) {
          const res = await handleDangerAndResume();
          if (res !== 'resumed') {
            exitReason = res;
            break;
          }
          // 思考阶段因遇险切去护卫，不白扣本回合计数
          turn -= 1;
          turns = Math.max(0, turns - 1);
          continue;
        }
        if (err?.name === 'AbortError') {
          exitReason = 'aborted';
          break;
        }
        consecutiveFailures += 1;
        consecutivePassiveTurns = 0;
        const failure = `回合 ${turn} 规划失败: ${String(err?.message || err).slice(0, 60)}`;
        recentActionLogs.push(failure);
        rememberTurn('规划', failure);
        if (consecutiveFailures >= 2) {
          exitReason = 'planner_unavailable';
          break;
        }
        continue;
      }

      if (signal?.aborted || Date.now() >= deadlineAt) {
        exitReason = signal?.aborted ? 'aborted' : 'time_up';
        break;
      }
      const decision = turnRes?.parsed || (turnRes?.actions || turnRes?.code || turnRes?.plan || turnRes?.say || turnRes?.thought || turnRes?.done !== undefined ? turnRes : null);
      if (decision && turnRes?.backend === 'agy' && turnRes?.conversationId) {
        agySession.conversationId = turnRes.conversationId;
        agySession.model = turnRes.requestedModel || turnRes.model || null;
        agySession.sentHistoryLen = turnHistory.length;
      } else {
        agySession.conversationId = null;
        agySession.model = null;
        agySession.sentHistoryLen = 0;
      }
      if (!decision) {
        consecutiveFailures += 1;
        consecutivePassiveTurns = 0;
        const failure = '未读到有效动作，请用单行 JSON 返回简短代码或 actions';
        recentActionLogs.push(failure);
        rememberTurn('规划', failure);
        if (consecutiveFailures >= 2) {
          exitReason = 'planner_unavailable';
          break;
        }
        continue;
      }
      consecutiveFailures = 0;
      // Only the previous turn's lookup belongs in the live view. The history keeps older finds.
      state.lastLookup = null;
      if (decision.plan?.trim()) sessionPlan = decision.plan.trim();

      if (decision.thought) {
        console.log(`[FreePlay:${stepLabel}] 想法: ${decision.thought}`);
        emitState({ lastThought: decision.thought });
      }
      pendingStep = [
        decision.plan && `计划: ${decision.plan}`,
        decision.thought && `想法: ${decision.thought}`,
      ];
      const recordResult = line => {
        pendingStep.push(line);
        recentActionLogs.push(line.slice(0, 240));
        if (recentActionLogs.length > 10) recentActionLogs.shift();
        emitState({ lastThought: decision.thought || line });
      };
      if (dangerAbort.signal.aborted || isInDanger()) {
        const res = await handleDangerAndResume();
        if (res !== 'resumed') {
          exitReason = res;
          break;
        }
        continue;
      }
      let requestedFinish = null;
      let resumedFromDanger = false;
      let passiveOnly = !decision.say;
      let hasPassiveOp = false;
      if (decision.say) {
        recordResult(trySay(decision.say) ? `say: ${decision.say}` : 'say: 未发送（冷却、额度或主人离线）');
      }

      if (decision.code) {
        pendingStep.push(`脚本: ${compact(decision.code).slice(0, 180)}`);
        const scriptBudgetMs = Math.min(FREE_PLAY_DEFAULTS.scriptTimeoutMs, deadlineAt - Date.now());
        let codeRes;
        try {
          codeRes = await executeFreePlayCode(bot, decision.code, state, {
            scriptTimeoutMs: scriptBudgetMs,
          });
        } catch (err) {
          if (signal?.aborted) {
            exitReason = 'aborted';
            break;
          }
          if (dangerAbort.signal.aborted || isInDanger()) {
            const dRes = await handleDangerAndResume();
            if (dRes !== 'resumed') {
              exitReason = dRes;
              break;
            }
            resumedFromDanger = true;
          } else {
            codeRes = { ok: false, opsCount: 0, activeOpsCount: 0, opHistory: [], logs: [], error: String(err?.message || err).slice(0, 100) };
          }
        }
        if (codeRes) {
          actionsExecuted += codeRes.opsCount || 0;
          if (codeRes.activeOpsCount || codeRes.observedWorld || !codeRes.ok) passiveOnly = false;
          if (codeRes.opsCount > 0 && !codeRes.activeOpsCount) hasPassiveOp = true;
          const results = codeRes.opHistory.map(h => `${h.op}:${h.ok ? 'OK' : 'FAIL'}(${h.note})`);
          if (!codeRes.ok) results.push(`FAIL(${codeRes.error || 'ERR'})`);
          if (codeRes.logs.length) results.push(`log: ${codeRes.logs.join('；')}`);
          if (state.lastLookup && !results.some(line => line.includes(state.lastLookup))) results.push(state.lastLookup);
          recordResult(`code(${codeRes.opsCount}步): ${results.join('；') || 'OK'}`);
          if (codeRes.dangerInterrupted || isInDanger() || dangerAbort.signal.aborted) {
            const dRes = await handleDangerAndResume();
            if (dRes !== 'resumed') {
              exitReason = dRes;
              break;
            }
            resumedFromDanger = true;
          }
        }
      }

      if (!resumedFromDanger && exitReason !== 'aborted' && exitReason !== 'danger' && exitReason !== 'time_up') {
        for (const act of decision.actions || []) {
          if (signal?.aborted) {
            exitReason = 'aborted';
            break;
          }
          if (Date.now() >= deadlineAt) {
            exitReason = 'time_up';
            break;
          }
          if (isInDanger() || dangerAbort.signal.aborted) {
            const res = await handleDangerAndResume();
            if (res !== 'resumed') {
              exitReason = res;
            } else {
              resumedFromDanger = true;
            }
            break;
          }
          if (act.op === 'finish') {
            requestedFinish = act;
            break;
          }
          let res;
          try {
            res = await executeFreePlayOp(bot, act, state);
          } catch (err) {
            if (signal?.aborted) {
              exitReason = 'aborted';
              break;
            }
            if (dangerAbort.signal.aborted || isInDanger()) {
              const dRes = await handleDangerAndResume();
              if (dRes !== 'resumed') exitReason = dRes;
              else resumedFromDanger = true;
              break;
            }
            throw err;
          }
          actionsExecuted += 1;
          if (PASSIVE_TURN_OPS.has(act.op)) hasPassiveOp = true;
          else passiveOnly = false;
          const line = `${act.op}: ${res.ok ? 'OK' : 'FAIL'} (${res.note || ''})`;
          recordResult(line);
          if (res.note === 'danger_interrupt' || dangerAbort.signal.aborted || isInDanger()) {
            const dRes = await handleDangerAndResume();
            if (dRes !== 'resumed') {
              exitReason = dRes;
            } else {
              resumedFromDanger = true;
            }
            break;
          }
        }
      }

      if (state.signal.reason?.name === 'TimeoutError') exitReason = 'time_up';
      if (exitReason === 'aborted' || exitReason === 'danger' || exitReason === 'time_up') {
        break;
      }
      if (resumedFromDanger) {
        // 战斗结束后直接进入下一回合重新观察雷达再决策
        continue;
      }
      // 仅在动作未被中断时交回本步的记忆，避免把遇险前的打算当成已完成的创作。
      const memory = requestedFinish?.memory || decision.memory;
      if (memory && memory !== finalMemory) pendingStep.push(`记忆: ${memory}`);
      finalMemory = memory || finalMemory;
      const landmark = requestedFinish?.landmark || decision.landmark;
      if (landmark) {
        finalLandmark = { ...landmark, position: landmark.position || bot.entity?.position?.floored?.(), dimension: bot.game?.dimension };
        pendingStep.push(`地标: ${landmark.name}@${fmtPos(finalLandmark.position)}`);
      }
      finalSummary = requestedFinish?.summary || decision.summary || finalSummary;
      const note = cleanFreePlayNote(requestedFinish?.nextNote || decision.nextNote);
      if (note && note !== finalNextNote) pendingStep.push(`手记: ${note}`);
      finalNextNote = note || finalNextNote;
      finishStep(requestedFinish?.summary || decision.summary);
      if (decision.done || requestedFinish) {
        exitReason = 'done';
        break;
      }

      // 仅连续两步纯表情/等待收工。检索、发言和单独观察都可以继续。
      if (hasPassiveOp && passiveOnly) {
        consecutivePassiveTurns += 1;
        if (consecutivePassiveTurns >= 2) {
          exitReason = 'done_idle';
          if (!finalSummary) finalSummary = `${goal}（互动完毕，提前收工）`;
          console.log('[FreePlay] 检测到连续 2 回合仅原地表情/等待，自动提前收工避免发呆');
          break;
        }
        recentActionLogs.push('提示: 上回合仅原地表情或等待，请执行真实世界行动（走出去/探索/装饰/立牌/互动）或直接 done:true 收工');
        if (recentActionLogs.length > 10) recentActionLogs.shift();
      } else {
        consecutivePassiveTurns = 0;
      }

      // 回合节流：防止极短微动作连续刷爆 LLM 回合（等待期间遇险也可立即切入 defend）
      const elapsedTurn = Date.now() - turnStartedAt;
      const leftMs = deadlineAt - Date.now();
      const targetGap = Math.max(0, Math.min(minTurnGapMs - elapsedTurn, leftMs));
      if (targetGap > 0 && (!safeMaxTurns || turn < safeMaxTurns)) {
        try {
          await sleepWithAbort(targetGap, state.signal);
        } catch (err) {
          if (signal?.aborted) {
            exitReason = 'aborted';
            break;
          }
          if (dangerAbort.signal.aborted || isInDanger()) {
            const dRes = await handleDangerAndResume();
            if (dRes !== 'resumed') {
              exitReason = dRes;
              break;
            }
          } else {
            throw err;
          }
        }
      }
    }
    if (exitReason === 'completed' && safeMaxTurns > 0 && turns >= safeMaxTurns) {
      exitReason = 'max_turns';
    }
  } catch (err) {
    if (state.signal.reason?.name === 'TimeoutError') {
      exitReason = 'time_up';
    } else if (err?.name === 'AbortError' || signal?.aborted) {
      exitReason = 'aborted';
    } else {
      console.warn('[FreePlay] 执行异常:', err?.message || err);
      exitReason = 'error';
    }
  } finally {
    clearInterval(dangerWatcher);
    try {
      bot.clearControlStates?.();
      bot.pathfinder?.setGoal?.(null);
      await leaveMount(bot);
    } catch {
      // ignore
    }
    bot._client?.removeListener?.('set_passengers', onPassengers);
    try {
      onStateChange(null);
    } catch {
      // ignore
    }
  }

  const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
  if (!finalNextNote && exitReason === 'time_up' && recentActionLogs.length) {
    finalNextNote = cleanFreePlayNote(`上次时间到，停在(${fmtPos(bot.entity?.position)})。原计划：${sessionPlan || goal}。最近反馈：${recentActionLogs.at(-1)}`);
  }
  const ok = !['aborted', 'planner_unavailable', 'error'].includes(exitReason) && (actionsExecuted > 0 || exitReason === 'done');
  const summary =
    finalSummary ||
    (recentActionLogs.length
      ? `${goal}（${turns}回合/${actionsExecuted}步，${elapsedSec}s：${recentActionLogs.slice(-2).join('；')}）`
      : `${goal}（${exitReason}，${elapsedSec}s）`);

  console.log(`[FreePlay] 自由游玩结束 (reason=${exitReason}, turns=${turns}, ops=${actionsExecuted}, defenses=${defenseCount}, ${elapsedSec}s): ${summary}`);

  return {
    ok,
    reason: exitReason,
    turns,
    actionsExecuted,
    defenseCount,
    defensePausedMs: totalDefensePausedMs,
    elapsedSec,
    summary,
    memory: finalMemory,
    landmark: finalLandmark,
    nextNote: finalNextNote,
  };
}
