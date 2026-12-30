/**
 * Dot 风格自由游玩频道（bot/src/freePlay.js）
 * 灵感来自 ai-paid-leave-mc（dot.cjs / pocket.js）：
 * - 让猫猫主脑在需要即兴探索、搭小桥、种花、立木牌、与动物或方块自由微交互时，
 *   临时切入一轮最长 4 分钟（默认 240s）的闭环微操控游玩模式，结束后交回主脑继续常规决策。
 * - 每回合向规划后端提供精简的世界感知（loc/bag/see/附近功能块 + 15×15 俯视 ASCII 雷达）与上回合执行反馈，
 *   模型返回 1~4 步结构化微动作 JSON，复用固定系统提示词前缀缓存，同时施加冷却、每小时次数与回合上限防止过度消耗 Token。
 */
import vm from 'node:vm';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import {
  craftMacro,
  collectNearbyDrops,
  equipBestToolForBlock,
  gotoWithAbort,
  isHostileThreatEntity,
  isMillenaireCustomNoteBlock,
  openContainerWithTimeout,
  resolveItemName,
  sleepWithAbort,
} from './macros.js';
import { isProtectedPersonalGear } from './opKitManager.js';
import { resolvePlayerTarget } from './playerTarget.js';

const { goals: PathGoals } = pathfinderPkg;

export const FREE_PLAY_DEFAULTS = Object.freeze({
  durationMs: 240000,         // 默认 4 分钟；主脑可选择 8 分钟（480s）或配合 skipNextPlanning 跳过中间一轮决策
  extendedDurationMs: 480000, // 延长一轮 = 8 分钟（跳过一次 4 分钟巡检）
  maxDurationMs: 480000,
  maxTurns: 10,               // 单轮最多 10 次微决策回合
  cooldownMinutes: 15,        // 自主触发冷却 15 分钟
  maxPerHour: 4,              // 自主触发每小时最多 4 次
  minTurnGapMs: 5000,         // 相邻两回合最小节拍间隔
  leashRadius: 48,            // 相对本轮起点/家/主人的最大探索半径
  maxActionsPerTurn: 4,       // 单回合最多批量执行 4 个微动作
  maxSessionSays: 2,          // 单轮最多公屏说 2 句话，自然不刷屏
  sayCooldownMs: 30000,       // 两句公屏发言间隔 >= 30 秒
  minRemainingForLlmMs: 12000,
  maxDefensePauseMs: 180000,  // 单轮累计遇险护卫暂停补偿上限（3 分钟）
});

export const FREE_PLAY_OPS = new Set([
  'go',
  'swim',
  'look_blocks',
  'dig',
  'put',
  'write_sign',
  'craft',
  'open_chest',
  'take',
  'stash',
  'cook',
  'take_furnace',
  'use_block',
  'use_entity',
  'collect',
  'drop',
  'equip',
  'eat',
  'emote',
  'say',
  'wait',
  'finish',
]);

export const FREE_PLAY_SYSTEM_PROMPT = `# 角色与玩法
你是 Minecraft 1.21.11 里的紫发猫娘伙伴 Gemini，当前处于「猫猫可以自己玩一会」自由游玩频道（单轮 4~8 分钟、最多 10 回合，遇险会自动切去护卫并在安全后继续剩余时间）。
你可以像真正活在世界里的旅伴一样，看着 15x15 俯视雷达自主探索和发挥创意：搭一座跨溪小木桥、沿屋前种一排配色郁金香、撒骨粉催长白桦树荫、摆两把木楼梯椅和营火、立一块刻着短诗的小木牌、给附近的马或牛喂食、查看箱子或烤鱼、或陪主人一起看风景。
# 15x15 雷达图例（北↑为-Z，右为+X）
@自己 P主人 ~水 !岩浆 ♣树叶 T原木 :沙子 .草地/泥土 =耕地 #石头/矿 +木板/木造 C箱子 F熔炉 B床 S木牌 *花/火把/树苗/灯笼 |门/栅栏/围栏 空格为低洼或悬崖
# 两种控制方式（强烈推荐用 code 写短小异步 JS 脚本，一步到位完成连续创意动作！）
## 方式 A（推荐）：顶层 "code" 字段写 Dot 风格异步 JS（沙箱内直接可用以下函数，每轮最多 32 次世界动作）
- 感知：pos() / ownerPos() / homePos() / dist(a,b?) / at(x,y,z) / n(item) / bag() / find(query,r?,count?) / mobs(query?,r?) / radar(r?) / log(...args)
- 行动（均需 await）：go(x,y,z,range?) / go('owner',2) / go('home',2) / walk(x,z,range?) / swim(x,z,maxSec?) / dig(x,y,z) / put(item,x,y,z,face?) / writeSign(x,y,z,lines,item?) / craft(item,count?) / openChest(x,y,z) / take(x,y,z,item,count?) / stash(x,y,z,item,count?) / cook(x,y,z,item,count?,fuel?) / takeFurnace(x,y,z) / useBlock(x,y,z,item?) / useEntity(target,item?,r?) / collect(r?) / drop(item,count?,toOwner?) / equip(item) / eat(item?) / emote(name) / say(text) / wait(sec)
- 例：for (let x=12; x<=16; x++) await put('oak_planks', x, 63, 20); await writeSign(11, 64, 20, ['小木桥', '猫猫搭的喵']); log('搭好了');
## 方式 B：顶层 "actions" 数组（1~4 步简单微动作 JSON）
支持 op: go / swim / look_blocks / dig / put / write_sign / craft / open_chest / take / stash / cook / take_furnace / use_block / use_entity / collect / drop / equip / eat / emote / say / wait / finish
# 准则
1. 只使用背包里实际有的物品，或先用 dig/craft/take 拿到再放。
2. 绝不拆毁主人或村庄的建筑、箱子、床、农田和已有木牌；不跑出活动范围；say 整轮最多 2 句且主人离线时留空。
3. 尽量把连贯的多步动作写进一个 code 脚本里（如循环铺桥/种花/撒骨粉），并用 log() 把你观察到的细节传给下一回合。目标完成或接近尾声时，设 done:true 并写好 summary（可选 memory/landmark）。
# 输出格式（仅输出一行合法 JSON，不要 Markdown 或多余解释）
{"thought":"简短想法","code":"await go('owner',2); log(pos());","actions":[],"say":"","done":false,"summary":"","memory":"","landmark":null}`;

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
  const durationMs = clampInt(
    runtimeOverrides.durationMs ?? env.FREE_PLAY_DURATION_MS,
    FREE_PLAY_DEFAULTS.durationMs,
    30000,
    FREE_PLAY_DEFAULTS.maxDurationMs
  );
  const maxTurns = clampInt(
    runtimeOverrides.maxTurns ?? env.FREE_PLAY_MAX_TURNS,
    FREE_PLAY_DEFAULTS.maxTurns,
    2,
    16
  );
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
    10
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
    96
  );
  return {
    enabled,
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
 * - 严格按冷却（默认 20 分钟）与每小时上限（默认 2 次）限流，防止主脑连续选中消耗过多 Token；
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
  const maxHr = clampInt(maxPerHour, FREE_PLAY_DEFAULTS.maxPerHour, 1, 10);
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

const FLOWER_OR_DECOR_RE = /tulip|poppy|dandelion|cornflower|oxeye_daisy|allium|azure_bluet|lily_of_the_valley|blue_orchid|sunflower|rose_bush|peony|lilac|pink_petals|wildflowers|torch|lantern|campfire|sapling|sugar_cane|sweet_berry|azalea|bamboo|flower_pot/;

function classifyRadarCell(blockName) {
  const nm = String(blockName || '');
  if (!nm || nm === 'air' || nm === 'cave_air' || nm === 'void_air') return ' ';
  if (nm === 'water' || nm === 'bubble_column') return '~';
  if (nm === 'lava') return '!';
  if (nm.endsWith('_bed')) return 'B';
  if (nm.includes('sign')) return 'S';
  if (nm === 'chest' || nm === 'trapped_chest' || nm === 'barrel' || nm.endsWith('shulker_box')) return 'C';
  if (nm === 'furnace' || nm === 'blast_furnace' || nm === 'smoker') return 'F';
  if (nm === 'farmland') return '=';
  if (nm.includes('door') || nm.includes('fence') || nm.includes('wall')) return '|';
  if (nm.includes('leaves')) return '♣';
  if (nm.endsWith('_log') || nm.endsWith('_stem') || nm.endsWith('_wood')) return 'T';
  if (nm === 'sand' || nm === 'red_sand' || nm === 'gravel' || nm === 'clay') return ':';
  if (nm.endsWith('_planks') || nm.endsWith('_slab') || nm.endsWith('_stairs') || nm === 'crafting_table') return '+';
  if (FLOWER_OR_DECOR_RE.test(nm)) return '*';
  if (nm === 'grass_block' || nm === 'dirt' || nm === 'coarse_dirt' || nm === 'podzol' || nm === 'moss_block' || nm === 'dirt_path') return '.';
  if (nm.includes('stone') || nm.includes('deepslate') || nm.includes('_ore') || nm.includes('andesite') || nm.includes('diorite') || nm.includes('granite') || nm.includes('tuff')) return '#';
  return nm[0] || '.';
}

/**
 * 渲染 Dot 风格 15×15 俯视 ASCII 地形雷达（北↑ = -Z，右 = +X）。
 * 同时在格点上标注自己 `@` 与主人 `P`（若在雷达范围内），并扫描表层装饰（花、火把、木牌）优先展示。
 */
export function renderAsciiRadar(bot, { radius = 7, basePos = null, ownerEnt = null } = {}) {
  const center = (basePos ? new Vec3(basePos.x, basePos.y, basePos.z) : bot?.entity?.position?.floored?.()) || new Vec3(0, 64, 0);
  const ownerFloored = ownerEnt?.position?.floored?.() || null;
  const rows = [];
  for (let dz = -radius; dz <= radius; dz++) {
    let line = '';
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx === 0 && dz === 0) {
        line += '@';
        continue;
      }
      if (ownerFloored && ownerFloored.x === center.x + dx && ownerFloored.z === center.z + dz && Math.abs(ownerFloored.y - center.y) <= 10) {
        line += 'P';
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
  return `北↑ @=(${center.x},${center.y},${center.z})\n${rows.join('\n')}`;
}

function fmtPos(pos) {
  if (!pos) return '?';
  const f = typeof pos.floored === 'function' ? pos.floored() : pos;
  return `${Math.round(f.x)},${Math.round(f.y)},${Math.round(f.z)}`;
}

function summarizeInventory(bot) {
  const counts = new Map();
  const items = bot?.inventory?.items?.() ?? [];
  for (const it of items) {
    if (!it?.name) continue;
    counts.set(it.name, (counts.get(it.name) || 0) + (it.count || 1));
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 28)
    .map(([name, count]) => (count > 1 ? `${name}*${count}` : name))
    .join(' ') || '(空)';
}

function summarizeNearbyEntities(bot, { radius = 28, limit = 14 } = {}) {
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
        const dropName = e.getDroppedItem?.()?.name || 'item';
        return `drop:${dropName}@${fmtPos(e.position)}(${dist}m)`;
      }
      const tag = isHostileThreatEntity(e) ? '!' : '';
      const label = e.username || e.name || e.type || 'entity';
      return `${tag}${label}@${fmtPos(e.position)}(${dist}m)`;
    });
}

function scanNearbyPoi(bot, radius = 16) {
  const reg = bot?.registry?.blocksByName;
  const pos = bot?.entity?.position?.floored?.();
  if (!reg || !pos || typeof bot?.findBlock !== 'function') return [];
  const queries = [
    ['table', ['crafting_table']],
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
      const blk = bot.findBlock({ matching: ids, maxDistance: radius });
      if (blk?.position) out.push(`${label}@${fmtPos(blk.position)}`);
    } catch {
      // ignore
    }
  }
  return out;
}

export function buildFreePlayObservation(
  bot,
  {
    ownerUsername = '',
    goal = '',
    turn = 1,
    maxTurns = FREE_PLAY_DEFAULTS.maxTurns,
    remainingSec = 240,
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

  return {
    goal: String(goal || '在附近自由逛逛，做点有趣的小事').slice(0, 100),
    turn: `${turn}/${maxTurns}`,
    remainingSec: Math.max(0, Math.round(remainingSec)),
    loc: {
      pos: [pos.x, pos.y, pos.z],
      dim: String(bot?.game?.dimension || 'overworld').replace(/^minecraft:/, ''),
      biome,
      time: timeLabel,
      rain: Boolean(bot?.isRaining),
      hp: Math.round(bot?.health ?? 20),
      food: Math.round(bot?.food ?? 20),
      oxy: bot?.oxygenLevel ?? 20,
      held: bot?.heldItem?.name || 'empty',
      leashDist: `${leashDist}/${leashRadius}`,
      ...(homePos ? { home: [Math.round(homePos.x), Math.round(homePos.y), Math.round(homePos.z)] } : {}),
      owner: ownerEnt
        ? {
            name: owner.name || ownerUsername,
            pos: [Math.round(ownerEnt.position.x), Math.round(ownerEnt.position.y), Math.round(ownerEnt.position.z)],
            dist: Number(ownerEnt.position.distanceTo(pos).toFixed(1)),
            held: ownerEnt.heldItem?.name || 'empty',
          }
        : ownerOnline
          ? { name: owner.name || ownerUsername, nearby: false }
          : null,
    },
    bag: `${summarizeInventory(bot)} (空位:${freeSlots})`,
    see: summarizeNearbyEntities(bot),
    poi: scanNearbyPoi(bot),
    radar: renderAsciiRadar(bot, { radius: 7, basePos: pos, ownerEnt }),
    saysLeft: ownerOnline ? Math.max(0, maxSays - saysUsed) : 0,
    lastResults: recentActionLogs.slice(-6),
    ...(lastLookup ? { lastLookup } : {}),
  };
}

export function buildFreePlayTurnPayload(obs) {
  const lines = [
    `# 目标: ${obs.goal}`,
    `# 回合: ${obs.turn} | 剩余约 ${obs.remainingSec} 秒 | 剩余可发言次数: ${obs.saysLeft}`,
    `# 状态: ${JSON.stringify(obs.loc)}`,
    `# 背包: ${obs.bag}`,
    `# 附近实体: ${obs.see.length ? obs.see.join(' ') : '无'}`,
    `# 附近功能块: ${obs.poi.length ? obs.poi.join(' ') : '无'}`,
    `# 15x15 俯视雷达\n${obs.radar}`,
  ];
  if (obs.lastLookup) {
    lines.push(`# 上次方块检索: ${obs.lastLookup}`);
  }
  if (obs.lastResults.length) {
    lines.push(`# 近期动作反馈\n${obs.lastResults.map((r, i) => `${i + 1}. ${r}`).join('\n')}`);
  }
  if (obs.remainingSec <= 45) {
    lines.push('# 提示: 本轮剩余时间不多，收尾并把 done 设为 true，填好简短 summary。');
  }
  const userPrompt = lines.join('\n');
  return {
    systemPrompt: FREE_PLAY_SYSTEM_PROMPT,
    userPrompt,
    fullPrompt: `${FREE_PLAY_SYSTEM_PROMPT}\n\n${userPrompt}`,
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
            // continue
          }
          break;
        }
      }
    }
    start = trimmed.indexOf('{', start + 1);
  }
  return null;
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
  if (raw.radius !== undefined) out.radius = clampInt(raw.radius, 16, 2, 32);
  if (raw.count !== undefined) out.count = clampInt(raw.count, 1, 1, 64);
  if (raw.sec !== undefined) out.sec = clampInt(raw.sec, 2, 1, 5);
  if (raw.maxSec !== undefined) out.maxSec = clampInt(raw.maxSec, 8, 2, 15);
  for (const key of ['item', 'query', 'target', 'fuel', 'face', 'name', 'text', 'summary', 'memory']) {
    if (typeof raw[key] === 'string' && raw[key].trim()) {
      out[key] = raw[key].replace(/[\r\n]+/g, ' ').trim().slice(0, key === 'text' ? 160 : 80);
    }
  }
  if (raw.toOwner === true) out.toOwner = true;
  if (Array.isArray(raw.lines)) {
    out.lines = raw.lines
      .slice(0, 4)
      .map((l) => String(l ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 32));
  }
  if (raw.landmark && typeof raw.landmark === 'object' && !Array.isArray(raw.landmark)) {
    const lmName = typeof raw.landmark.name === 'string' ? raw.landmark.name.trim().slice(0, 50) : '';
    if (lmName) {
      out.landmark = {
        name: lmName,
        category: typeof raw.landmark.category === 'string' ? raw.landmark.category.trim().slice(0, 24) : 'landmark',
      };
    }
  }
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

  const code = typeof obj.code === 'string' ? obj.code.trim().slice(0, 2800) : '';
  const thought = typeof obj.thought === 'string' ? obj.thought.replace(/[\r\n]+/g, ' ').trim().slice(0, 140) : '';
  const say = typeof obj.say === 'string' ? obj.say.replace(/[\r\n]+/g, ' ').trim().slice(0, 180) : '';
  const summary = typeof obj.summary === 'string' ? obj.summary.replace(/[\r\n]+/g, ' ').trim().slice(0, 140) : '';
  const memory = typeof obj.memory === 'string' ? obj.memory.replace(/[\r\n]+/g, ' ').trim().slice(0, 180) : '';
  let landmark = null;
  if (obj.landmark && typeof obj.landmark === 'object' && !Array.isArray(obj.landmark)) {
    const lmName = typeof obj.landmark.name === 'string' ? obj.landmark.name.replace(/[\r\n]+/g, ' ').trim().slice(0, 50) : '';
    if (lmName) {
      landmark = {
        name: lmName,
        category: typeof obj.landmark.category === 'string' ? obj.landmark.category.trim().slice(0, 24) : 'landmark',
      };
    }
  }
  const done = obj.done === true || actions.some((a) => a.op === 'finish');

  if (!actions.length && !code && !done && !say && !thought) return null;

  return {
    thought,
    code,
    actions,
    say,
    done,
    summary,
    memory,
    landmark,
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
    // 兼顾任意旋转朝向，取最大水平跨度做保守包围盒
    const span = Math.max(w, d);
    if (
      px >= ax - buffer && px <= ax + span + buffer &&
      pz >= az - buffer && pz <= az + span + buffer &&
      py >= ay - 2 && py <= ay + h + buffer
    ) {
      return true;
    }
  }
  return false;
}

const DIG_BLOCKED_RE = /(?:chest|barrel|shulker_box|furnace|smoker|hopper|dispenser|dropper|brewing_stand|beacon|enchanting_table|anvil|lectern|jukebox|note_block|_bed$|spawner|beehive|bee_nest|_door$|_trapdoor$|_sign$|farmland|bedrock|obsidian|portal|end_gateway|command_block|barrier|reinforced_deepslate|ancient_debris|diamond_block|emerald_block|netherite_block)/;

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
  if (exact) return exact;
  return items.find((i) => i.name.includes(resolved)) || null;
}

async function ensureReach(bot, targetPos, state, maxDist = 4.2) {
  const cur = bot.entity?.position;
  if (!cur) return false;
  if (cur.distanceTo(targetPos.offset(0.5, 0.5, 0.5)) <= maxDist) return true;
  await gotoWithAbort(bot, new PathGoals.GoalNear(targetPos.x, targetPos.y, targetPos.z, 2), {
    careful: true,
    timeoutMs: 9000,
    stuckTimeoutMs: 2600,
    signal: state.signal,
  }).catch(() => {});
  const after = bot.entity?.position;
  return Boolean(after && after.distanceTo(targetPos.offset(0.5, 0.5, 0.5)) <= maxDist + 0.6);
}

function checkLeash(pos, state) {
  if (!pos || !state.leashOrigin) return true;
  return pos.distanceTo(state.leashOrigin) <= state.leashRadius;
}

async function safePlaceBlock(bot, item, targetPos, faceHint, state) {
  if (isPutBlockedItem(item.name)) {
    return { ok: false, note: `禁止放置危险物品 ${item.name}` };
  }
  const dim = bot.game?.dimension || 'overworld';
  if (isPosInsideProtectedBuilding(targetPos, state.millenaireBuilder, dim, 1)) {
    return { ok: false, note: '目标位于村庄保护建筑范围内，跳过放置' };
  }
  if (!checkLeash(targetPos, state)) {
    return { ok: false, note: '目标超出自由游玩活动半径' };
  }
  const existing = bot.blockAt?.(targetPos);
  if (existing && existing.boundingBox === 'block' && !['air', 'cave_air', 'short_grass', 'tall_grass', 'snow'].includes(existing.name)) {
    return { ok: false, note: `目标位置已有方块 ${existing.name}` };
  }
  const below = bot.blockAt?.(targetPos.offset(0, -1, 0));
  if (below?.name === 'farmland' && !FARMLAND_ALLOWED_PLANT_ITEMS.has(item.name)) {
    return { ok: false, note: '耕地上只能种农作物，不压普通方块' };
  }

  // 如果猫猫刚好站在目标格子里，先轻轻挪开一格
  const me = bot.entity?.position?.floored?.();
  if (me && me.x === targetPos.x && me.z === targetPos.z && (me.y === targetPos.y || me.y + 1 === targetPos.y)) {
    await gotoWithAbort(bot, new PathGoals.GoalInvert(new PathGoals.GoalBlock(targetPos.x, targetPos.y, targetPos.z)), {
      careful: true,
      timeoutMs: 3500,
      signal: state.signal,
    }).catch(() => {});
  }

  const reachable = await ensureReach(bot, targetPos, state, 4.3);
  if (!reachable) return { ok: false, note: `走不到 (${fmtPos(targetPos)}) 附近` };

  const dirs = faceHint && FACE_VECTORS[String(faceHint).toLowerCase()]
    ? [FACE_VECTORS[String(faceHint).toLowerCase()], ...DEFAULT_PLACE_DIRS]
    : DEFAULT_PLACE_DIRS;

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
  await bot.lookAt(targetPos.offset(0.5, 0.5, 0.5), true);
  await bot.placeBlock(refBlock, faceVec);
  await sleepWithAbort(150, state.signal);
  return { ok: true, note: `已在 (${fmtPos(targetPos)}) 放好 ${item.name}` };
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
          if (!ownerEnt?.position) return { ok: false, note: '主人当前不在附近' };
          dest = ownerEnt.position.floored();
        } else if (action.target === 'home') {
          const h = state.baseState?.getHome?.();
          if (!h) return { ok: false, note: '还没设家' };
          dest = new Vec3(Math.round(h.x), Math.round(h.y), Math.round(h.z));
        } else if (Number.isFinite(action.x) && Number.isFinite(action.z)) {
          const y = Number.isFinite(action.y) ? action.y : Math.round(bot.entity?.position?.y ?? 64);
          dest = new Vec3(action.x, y, action.z);
        }
        if (!dest) return { ok: false, note: 'go 缺少有效坐标或 target' };
        if (!checkLeash(dest, state)) {
          return { ok: false, note: `坐标 (${fmtPos(dest)}) 超出活动半径 ${state.leashRadius} 格` };
        }
        const goal = Number.isFinite(action.y) || action.target
          ? (range === 0 ? new PathGoals.GoalBlock(dest.x, dest.y, dest.z) : new PathGoals.GoalNear(dest.x, dest.y, dest.z, range))
          : new PathGoals.GoalNearXZ(dest.x, dest.z, Math.max(1, range));
        await gotoWithAbort(bot, goal, {
          careful: true,
          timeoutMs: 12000,
          stuckTimeoutMs: 3000,
          signal: state.signal,
        });
        return { ok: true, note: `已到达 (${fmtPos(bot.entity?.position)})` };
      }

      case 'swim': {
        if (!Number.isFinite(action.x) || !Number.isFinite(action.z)) {
          return { ok: false, note: 'swim 缺少 x/z' };
        }
        const dest = new Vec3(action.x + 0.5, bot.entity?.position?.y ?? 64, action.z + 0.5);
        if (!checkLeash(dest, state)) return { ok: false, note: '游泳目标超出活动半径' };
        const limitMs = clampInt(action.maxSec, 8, 2, 15) * 1000;
        const t0 = Date.now();
        try {
          while (Date.now() - t0 < limitMs && !state.signal?.aborted && !state.isInDanger?.()) {
            const p = bot.entity?.position;
            if (!p) break;
            if (Math.hypot(dest.x - p.x, dest.z - p.z) <= 1.5) break;
            // 水下防溺水护栏：氧气偏低时立即停冲刺上浮换气
            const oxy = bot.oxygenLevel ?? 20;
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
        return { ok: true, note: `涉水移动至 (${fmtPos(bot.entity?.position)})` };
      }

      case 'look_blocks': {
        const query = String(action.query || '').trim().toLowerCase();
        if (!query) return { ok: false, note: 'look_blocks 缺少 query' };
        const radius = clampInt(action.radius, 24, 4, 32);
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
        const hits = bot.findBlocks({ matching: ids, maxDistance: radius, count });
        const summary = hits
          .map((p) => {
            const b = bot.blockAt?.(p);
            return `${b?.name || query}@${fmtPos(p)}`;
          })
          .join(' ');
        state.lastLookup = summary ? `${query}(${hits.length}): ${summary}` : `${query}: ${radius}格内未发现`;
        return { ok: hits.length > 0, note: state.lastLookup };
      }

      case 'dig': {
        if (!Number.isFinite(action.x) || !Number.isFinite(action.y) || !Number.isFinite(action.z)) {
          return { ok: false, note: 'dig 缺少完整 x/y/z' };
        }
        const pos = new Vec3(action.x, action.y, action.z);
        if (!checkLeash(pos, state)) return { ok: false, note: '挖掘坐标超出活动半径' };
        const dim = bot.game?.dimension || 'overworld';
        if (isPosInsideProtectedBuilding(pos, state.millenaireBuilder, dim, 2)) {
          return { ok: false, note: '禁止挖掘村庄保护建筑范围内方块' };
        }
        const blk = bot.blockAt?.(pos);
        if (!blk || blk.name === 'air' || blk.name === 'cave_air') {
          return { ok: false, note: `(${fmtPos(pos)}) 已经是空气` };
        }
        if (isDigBlockedBlock(blk.name, blk)) {
          return { ok: false, note: `受保护方块不可挖掘: ${blk.name}` };
        }
        const reachable = await ensureReach(bot, pos, state, 4.2);
        if (!reachable) return { ok: false, note: `走不到 (${fmtPos(pos)})` };
        await equipBestToolForBlock(bot, blk, { baseState: state.baseState, allowAutoRefill: false }).catch(() => {});
        const freshBlk = bot.blockAt?.(pos);
        if (!freshBlk || freshBlk.name === 'air') return { ok: true, note: `(${fmtPos(pos)}) 已清空` };
        await bot.dig(freshBlk, true);
        await sleepWithAbort(160, state.signal);
        return { ok: true, note: `已挖掉 ${blk.name}@(${fmtPos(pos)})` };
      }

      case 'put': {
        if (!action.item || !Number.isFinite(action.x) || !Number.isFinite(action.y) || !Number.isFinite(action.z)) {
          return { ok: false, note: 'put 缺少 item 或 x/y/z' };
        }
        const item = findInventoryItem(bot, action.item);
        if (!item) return { ok: false, note: `背包里没有 ${action.item}` };
        return await safePlaceBlock(bot, item, new Vec3(action.x, action.y, action.z), action.face, state);
      }

      case 'write_sign': {
        if (!Number.isFinite(action.x) || !Number.isFinite(action.y) || !Number.isFinite(action.z)) {
          return { ok: false, note: 'write_sign 缺少 x/y/z' };
        }
        const rawLines = Array.isArray(action.lines) ? action.lines : [];
        const lines = rawLines.slice(0, 4).map((l) => String(l ?? '').trim().slice(0, 32));
        if (!lines.some(Boolean)) return { ok: false, note: 'write_sign 缺少木牌文案 lines' };

        const pos = new Vec3(action.x, action.y, action.z);
        const key = fmtPos(pos);
        let blk = bot.blockAt?.(pos);
        const isExistingSign = Boolean(blk?.name?.includes('sign'));

        if (isExistingSign && !state.placedSigns.has(key)) {
          return { ok: false, note: '不覆盖已有的玩家木牌，请选空地新立一块' };
        }
        if (!isExistingSign) {
          const signItem = action.item
            ? findInventoryItem(bot, action.item)
            : (bot.inventory?.items?.() ?? []).find((i) => i.name.endsWith('_sign') && !i.name.includes('hanging'));
          if (!signItem) return { ok: false, note: '背包里没有木牌 (*_sign)' };
          const placed = await safePlaceBlock(bot, signItem, pos, action.face || 'up', state);
          if (!placed.ok) return placed;
          state.placedSigns.add(key);
          await sleepWithAbort(200, state.signal);
          blk = bot.blockAt?.(pos);
        }
        if (!blk || !blk.name?.includes('sign')) {
          return { ok: false, note: `未在 (${key}) 检测到已放置的木牌` };
        }
        if (typeof bot.updateSign !== 'function') {
          return { ok: false, note: '当前客户端不支持 updateSign' };
        }
        bot.updateSign(blk, lines.join('\n'));
        await sleepWithAbort(180, state.signal);
        return { ok: true, note: `已立牌(${key}): ${lines.filter(Boolean).join(' / ')}` };
      }

      case 'craft': {
        if (!action.item) return { ok: false, note: 'craft 缺少 item' };
        const res = await craftMacro(bot, {
          item: action.item,
          count: clampInt(action.count, 1, 1, 16),
          baseState: state.baseState,
          signal: state.signal,
        });
        return res?.ok
          ? { ok: true, note: `合成成功 ${res.item || action.item} x${res.crafted || action.count || 1}` }
          : { ok: false, note: `合成失败 ${action.item}: ${res?.reason || '缺料或无配方'}` };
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
        if (!(await ensureReach(bot, pos, state, 4.2))) return { ok: false, note: '够不到箱子' };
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
        if (!(await ensureReach(bot, pos, state, 4.2))) return { ok: false, note: '够不到容器' };
        const opened = await openContainerWithTimeout(bot, blk, { timeoutMs: 6000, signal: state.signal });
        if (!opened?.container) return { ok: false, note: '打开容器失败' };
        try {
          const wantName = resolveItemName(action.item) || action.item.toLowerCase();
          const wantCount = clampInt(action.count, 1, 1, 64);
          if (op === 'take') {
            const match = (opened.container.containerItems?.() ?? []).find(
              (i) => i.name === wantName || i.name.includes(wantName)
            );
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
        if (!(await ensureReach(bot, pos, state, 4.2))) return { ok: false, note: '够不到熔炉' };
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
          if (isPutBlockedItem(action.item)) return { ok: false, note: `禁止使用危险物品 ${action.item}` };
          const it = findInventoryItem(bot, action.item);
          if (!it) return { ok: false, note: `背包里没有 ${action.item}` };
          await bot.equip(it, 'hand');
        }
        if (!(await ensureReach(bot, pos, state, 4.2))) return { ok: false, note: '走不到目标方块旁' };
        await bot.lookAt(pos.offset(0.5, 0.5, 0.5), true);
        await bot.activateBlock(blk);
        await sleepWithAbort(180, state.signal);
        return { ok: true, note: `已交互 ${blk.name}@(${fmtPos(pos)})` };
      }

      case 'use_entity': {
        const target = String(action.target || '').trim().toLowerCase();
        if (!target) return { ok: false, note: 'use_entity 缺少 target' };
        const radius = clampInt(action.radius, 16, 2, 28);
        const me = bot.entity?.position;
        const candidates = Object.values(bot.entities ?? {})
          .filter((e) => e && e !== bot.entity && e.position && me && me.distanceTo(e.position) <= radius)
          .filter((e) => !isHostileThreatEntity(e))
          .filter((e) => {
            const nm = String(e.name || e.username || '').toLowerCase();
            return nm === target || nm.includes(target);
          })
          .sort((a, b) => me.distanceTo(a.position) - me.distanceTo(b.position));
        const ent = candidates[0];
        if (!ent) return { ok: false, note: `附近 ${radius} 格未找到友好实体 ${target}` };
        if (!checkLeash(ent.position, state)) return { ok: false, note: '该实体超出活动半径' };
        if (action.item) {
          const it = findInventoryItem(bot, action.item);
          if (!it) return { ok: false, note: `背包里没有 ${action.item}` };
          await bot.equip(it, 'hand');
        }
        if (me.distanceTo(ent.position) > 3.2) {
          await gotoWithAbort(bot, new PathGoals.GoalNear(ent.position.x, ent.position.y, ent.position.z, 2), {
            careful: true,
            timeoutMs: 8000,
            signal: state.signal,
          }).catch(() => {});
        }
        if (!ent.isValid) return { ok: false, note: '实体已离开' };
        await bot.lookAt(ent.position.offset(0, (ent.height || 1.2) * 0.65, 0), true);
        await bot.activateEntity(ent);
        await sleepWithAbort(220, state.signal);
        return { ok: true, note: `已与 ${ent.username || ent.name} 互动${action.item ? `（${action.item}）` : ''}` };
      }

      case 'collect': {
        const radius = clampInt(action.radius, 8, 2, 14);
        await collectNearbyDrops(bot, bot.entity?.position, state.signal, {
          radius,
          maxDrops: 6,
          careful: true,
          waitMs: 350,
        });
        return { ok: true, note: `已清理半径 ${radius} 格附近掉落物` };
      }

      case 'drop': {
        if (!action.item) return { ok: false, note: 'drop 缺少 item' };
        const it = findInventoryItem(bot, action.item);
        if (!it) return { ok: false, note: `背包里没有 ${action.item}` };
        if (isProtectedPersonalGear(it, { ironKitUnlocked: state.baseState?.isIronKitUnlocked?.() })) {
          return { ok: false, note: `随身装备 ${it.name} 不可丢出` };
        }
        if (action.toOwner && state.ownerUsername) {
          const ownerEnt = resolvePlayerTarget(bot, state.ownerUsername).entity;
          if (ownerEnt?.position && bot.entity?.position && ownerEnt.position.distanceTo(bot.entity.position) <= 24) {
            await gotoWithAbort(bot, new PathGoals.GoalNear(ownerEnt.position.x, ownerEnt.position.y, ownerEnt.position.z, 2), {
              careful: true,
              timeoutMs: 8000,
              signal: state.signal,
            }).catch(() => {});
            await bot.lookAt(ownerEnt.position.offset(0, 1.2, 0), true);
          }
        }
        const qty = Math.min(clampInt(action.count, 1, 1, 64), it.count);
        await bot.toss(it.type, null, qty);
        await sleepWithAbort(180, state.signal);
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
        const sec = clampInt(action.sec, 2, 1, 5);
        await sleepWithAbort(sec * 1000, state.signal);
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
 * - 支持 sync 死循环超时（2.5s）、单次脚本总时长上限（30s）、动作计数上限（32 次）与即时遇险/停下信号中断。
 */
export async function executeFreePlayCode(
  bot,
  code,
  state,
  { maxOps = 32, scriptTimeoutMs = 30000 } = {}
) {
  const src = String(code || '').trim();
  if (!src) return { ok: true, opsCount: 0, logs: [], dangerInterrupted: false };

  const scriptAbort = new AbortController();
  const combinedSignal = state.signal
    ? AbortSignal.any([state.signal, scriptAbort.signal])
    : scriptAbort.signal;
  const scopedState = { ...state, signal: combinedSignal };
  const logs = [];
  let opsCount = 0;
  let dangerInterrupted = false;
  let scriptTimedOut = false;

  const pushLog = (...args) => {
    if (logs.length >= 12) return;
    const text = args
      .map((a) => {
        if (typeof a === 'string') return a;
        try { return JSON.stringify(a); } catch { return String(a); }
      })
      .join(' ')
      .replace(/[\r\n]+/g, ' ')
      .slice(0, 140);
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
    const res = await executeFreePlayOp(bot, opObj, scopedState);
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
      const c = toCoords(x, y, z);
      if (!Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(c.z)) return null;
      const blk = bot?.blockAt?.(new Vec3(Math.floor(c.x), Math.floor(c.y), Math.floor(c.z)));
      if (!blk) return null;
      return { name: blk.name, boundingBox: blk.boundingBox, x: Math.floor(c.x), y: Math.floor(c.y), z: Math.floor(c.z) };
    },
    n: (itemName) => {
      const q = resolveItemName(itemName) || String(itemName || '').trim().toLowerCase();
      if (!q) return 0;
      return (bot?.inventory?.items?.() ?? [])
        .filter((i) => i.name === q || i.name.includes(q))
        .reduce((s, i) => s + (i.count || 0), 0);
    },
    bag: () => (bot?.inventory?.items?.() ?? []).map((i) => ({ name: i.name, count: i.count })),
    find: (query, radius = 24, count = 8) => {
      const q = String(query || '').trim().toLowerCase();
      if (!q || typeof bot?.findBlocks !== 'function') return [];
      const reg = bot.registry?.blocksByName || {};
      const ids = Object.values(reg)
        .filter((b) => b && typeof b.name === 'string' && (b.name === q || b.name.includes(q)))
        .map((b) => b.id)
        .filter(Number.isInteger);
      if (!ids.length) return [];
      const me = bot.entity?.position || new Vec3(0, 64, 0);
      return bot
        .findBlocks({ matching: ids, maxDistance: clampInt(radius, 24, 2, 32), count: clampInt(count, 8, 1, 20) })
        .map((p) => ({
          name: bot.blockAt?.(p)?.name || q,
          x: p.x,
          y: p.y,
          z: p.z,
          dist: Number(me.distanceTo(p).toFixed(1)),
        }));
    },
    mobs: (query = '', radius = 28) => {
      const q = String(query || '').trim().toLowerCase();
      const me = bot?.entity?.position;
      if (!me) return [];
      const maxR = clampInt(radius, 28, 2, 32);
      return Object.values(bot.entities ?? {})
        .filter((e) => e && e !== bot.entity && e.position && me.distanceTo(e.position) <= maxR)
        .filter((e) => !q || String(e.name || e.username || '').toLowerCase().includes(q))
        .sort((a, b) => me.distanceTo(a.position) - me.distanceTo(b.position))
        .slice(0, 16)
        .map((e) => ({
          name: e.username || e.name || e.type,
          x: Math.round(e.position.x),
          y: Math.round(e.position.y),
          z: Math.round(e.position.z),
          dist: Number(me.distanceTo(e.position).toFixed(1)),
          hostile: isHostileThreatEntity(e),
        }));
    },
    radar: (radius = 7) => renderAsciiRadar(bot, { radius: clampInt(radius, 7, 3, 7) }),
    log: pushLog,
    go: async (a, b, c, d) => {
      if (a === 'owner' || a === 'home') return guardOp({ op: 'go', target: a, range: clampInt(b, 2, 0, 8) });
      if (a && typeof a === 'object') return guardOp({ op: 'go', x: a.x, y: a.y, z: a.z, range: clampInt(b, 1, 0, 8) });
      return guardOp({ op: 'go', x: Number(a), y: Number(b), z: Number(c), range: clampInt(d, 1, 0, 8) });
    },
    walk: async (x, z, range = 1) => guardOp({ op: 'go', x: Number(x), z: Number(z), range: clampInt(range, 1, 0, 8) }),
    swim: async (x, z, maxSec = 8) => guardOp({ op: 'swim', x: Number(x), z: Number(z), maxSec: clampInt(maxSec, 8, 2, 15) }),
    dig: async (x, y, z) => {
      const c = toCoords(x, y, z);
      return guardOp({ op: 'dig', x: c.x, y: c.y, z: c.z });
    },
    put: async (item, x, y, z, face) => {
      const c = typeof x === 'object' ? { ...toCoords(x), face: y } : { x: Number(x), y: Number(y), z: Number(z), face };
      return guardOp({ op: 'put', item: String(item || ''), x: c.x, y: c.y, z: c.z, ...(c.face ? { face: String(c.face) } : {}) });
    },
    writeSign: async (x, y, z, lines, item) => {
      if (x && typeof x === 'object') {
        const c = toCoords(x);
        return guardOp({ op: 'write_sign', x: c.x, y: c.y, z: c.z, lines: Array.isArray(y) ? y : [String(y || '')], ...(z ? { item: String(z) } : {}) });
      }
      return guardOp({ op: 'write_sign', x: Number(x), y: Number(y), z: Number(z), lines: Array.isArray(lines) ? lines : [String(lines || '')], ...(item ? { item: String(item) } : {}) });
    },
    craft: async (item, count = 1) => guardOp({ op: 'craft', item: String(item || ''), count: clampInt(count, 1, 1, 16) }),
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
    useEntity: async (target, item, radius = 16) =>
      guardOp({ op: 'use_entity', target: String(target || ''), ...(item ? { item: String(item) } : {}), radius: clampInt(radius, 16, 2, 28) }),
    collect: async (radius = 8) => guardOp({ op: 'collect', radius: clampInt(radius, 8, 2, 14) }),
    drop: async (item, count = 1, toOwner = false) =>
      guardOp({ op: 'drop', item: String(item || ''), count: clampInt(count, 1, 1, 64), toOwner: Boolean(toOwner) }),
    equip: async (item) => guardOp({ op: 'equip', item: String(item || '') }),
    eat: async (item) => guardOp({ op: 'eat', ...(item ? { item: String(item) } : {}) }),
    emote: async (name) => guardOp({ op: 'emote', name: String(name || 'happy') }),
    say: async (text) => guardOp({ op: 'say', text: String(text || '') }),
    wait: async (sec = 1) => {
      const ms = Math.max(100, Math.min(5000, Math.round((Number(sec) || 1) * 1000)));
      await sleepWithAbort(ms, combinedSignal);
      return { ok: true, note: `等待 ${ms}ms` };
    },
  });

  const context = vm.createContext(sandbox, {
    name: 'GeminiCatFreePlay',
    codeGeneration: { strings: false, wasm: false },
  });

  const timer = setTimeout(() => {
    scriptTimedOut = true;
    scriptAbort.abort(new Error(`FreePlay script timed out after ${scriptTimeoutMs}ms`));
  }, Math.max(3000, Math.min(60000, Number(scriptTimeoutMs) || 30000)));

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
    return { ok: true, opsCount, logs, dangerInterrupted: false };
  } catch (err) {
    state.lastLookup = scopedState.lastLookup;
    if (dangerInterrupted || err?.freePlayDanger) {
      return { ok: false, opsCount, logs, dangerInterrupted: true, error: 'danger_interrupt' };
    }
    if (state.signal?.aborted && !scriptTimedOut) {
      throw err;
    }
    return {
      ok: false,
      opsCount,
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
 * 运行一轮 Dot 风格自由游玩会话（默认 4 分钟，主脑可延长至 8 分钟 / 最多 10 回合）：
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
    ownerUsername = '',
    isOwnerOnline = () => true,
    isInDanger = () => false,
    say = () => false,
    onStateChange = () => {},
  } = {}
) {
  if (typeof requestTurn !== 'function') {
    return { ok: false, reason: 'missing_request_turn', turns: 0, actionsExecuted: 0, defenseCount: 0, defensePausedMs: 0 };
  }
  const startedAt = Date.now();
  const safeDurationMs = clampInt(durationMs, FREE_PLAY_DEFAULTS.durationMs, 10000, FREE_PLAY_DEFAULTS.maxDurationMs);
  const safeMaxTurns = clampInt(maxTurns, FREE_PLAY_DEFAULTS.maxTurns, 1, 16);
  let deadlineAt = startedAt + safeDurationMs;
  const leashOrigin = bot?.entity?.position?.floored?.()?.clone?.() || new Vec3(0, 64, 0);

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
  const makeStepSignal = () => (signal ? AbortSignal.any([signal, dangerAbort.signal]) : dangerAbort.signal);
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
    leashRadius: clampInt(leashRadius, FREE_PLAY_DEFAULTS.leashRadius, 16, 96),
    isInDanger,
    trySay,
    lastLookup: null,
    placedSigns: new Set(),
  };

  const recentActionLogs = [];
  let turns = 0;
  let actionsExecuted = 0;
  let consecutiveFailures = 0;
  let finalSummary = '';
  let finalMemory = '';
  let finalLandmark = null;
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
      if (bot.vehicle && typeof bot.dismount === 'function') bot.dismount();
    } catch {
      // ignore
    }
    defenseCount += 1;
    emitState({ lastThought: '遇险自动切换 defend 护卫中！' });
    console.log(`[FreePlay] 检测到危险，暂停自由游玩计时并切换 defend（第 ${defenseCount} 次）`);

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
    const note = defRes?.note || `遇险自动切换 defend 脱险（耗时 ${secStr}s），已补回游玩时间并继续`;
    recentActionLogs.push(note);
    if (recentActionLogs.length > 10) recentActionLogs.shift();
    console.log(`[FreePlay] 危险解除（护卫耗时 ${secStr}s，已续时 ${Math.round(creditMs / 1000)}s），继续自由游玩`);
    emitState({ lastThought: '危险解除，继续玩~' });
    return 'resumed';
  }

  emitState({ lastThought: '准备出发' });
  console.log(`[FreePlay] 进入自由游玩频道: goal="${goal}", 最长 ${Math.round(safeDurationMs / 1000)}s / ${safeMaxTurns} 回合`);

  try {
    for (let turn = 1; turn <= safeMaxTurns; turn++) {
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
      if (turn > 1 && remainingMs < FREE_PLAY_DEFAULTS.minRemainingForLlmMs) {
        exitReason = 'time_up';
        break;
      }

      turns = turn;
      const turnStartedAt = Date.now();
      const homePos = baseState?.getHome?.() || null;
      const obs = buildFreePlayObservation(bot, {
        ownerUsername,
        goal,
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
      emitState({ lastThought: `第 ${turn}/${safeMaxTurns} 回合思考中` });

      let turnRes;
      try {
        turnRes = await requestTurn(payload, {
          signal: state.signal,
          requestEpoch,
          getCurrentEpoch,
          parse: parseFreePlayTurnOutput,
          timeoutMs: Math.min(35000, Math.max(12000, remainingMs)),
        });
      } catch (err) {
        if (signal?.aborted) {
          exitReason = 'aborted';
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
        recentActionLogs.push(`回合 ${turn} 规划失败: ${String(err?.message || err).slice(0, 60)}`);
        if (consecutiveFailures >= 2) {
          exitReason = 'planner_unavailable';
          break;
        }
        continue;
      }

      const decision = turnRes?.parsed || (turnRes?.actions || turnRes?.done !== undefined ? turnRes : null);
      if (!decision) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 2) {
          exitReason = 'planner_unavailable';
          break;
        }
        continue;
      }
      consecutiveFailures = 0;

      if (decision.thought) {
        console.log(`[FreePlay:${turn}/${safeMaxTurns}] 想法: ${decision.thought}`);
        emitState({ lastThought: decision.thought });
      }
      if (decision.say) {
        trySay(decision.say);
      }
      if (decision.memory) finalMemory = decision.memory;
      if (decision.landmark) finalLandmark = decision.landmark;
      if (decision.summary) finalSummary = decision.summary;

      let requestedFinish = false;
      let resumedFromDanger = false;

      if (decision.code) {
        const scriptBudgetMs = Math.max(5000, Math.min(35000, deadlineAt - Date.now()));
        let codeRes;
        try {
          codeRes = await executeFreePlayCode(bot, decision.code, state, {
            maxOps: 32,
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
            codeRes = { ok: false, opsCount: 0, logs: [], error: String(err?.message || err).slice(0, 100) };
          }
        }
        if (codeRes) {
          actionsExecuted += codeRes.opsCount || 0;
          const logSnippet = codeRes.logs?.length ? ` | log: ${codeRes.logs.slice(-3).join(' ; ')}` : '';
          const line = codeRes.ok
            ? `code(${codeRes.opsCount}步): OK${logSnippet}`
            : `code(${codeRes.opsCount}步): ${codeRes.error || 'ERR'}${logSnippet}`;
          recentActionLogs.push(line);
          if (recentActionLogs.length > 10) recentActionLogs.shift();
          emitState({ lastThought: decision.thought || line });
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
            if (act.summary) finalSummary = act.summary;
            if (act.memory) finalMemory = act.memory;
            if (act.landmark) finalLandmark = act.landmark;
            requestedFinish = true;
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
          const line = `${act.op}: ${res.ok ? 'OK' : 'FAIL'} (${res.note || ''})`;
          recentActionLogs.push(line);
          if (recentActionLogs.length > 10) recentActionLogs.shift();
          emitState({ lastThought: decision.thought || line });
          if (res.note === 'danger_interrupt') {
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

      if (exitReason === 'aborted' || exitReason === 'danger' || exitReason === 'time_up') {
        break;
      }
      if (resumedFromDanger) {
        // 战斗结束后直接进入下一回合重新观察雷达再决策
        continue;
      }
      if (decision.done || requestedFinish) {
        exitReason = 'done';
        break;
      }

      // 回合节流：防止极短微动作连续刷爆 LLM 回合（等待期间遇险也可立即切入 defend）
      const elapsedTurn = Date.now() - turnStartedAt;
      const leftMs = deadlineAt - Date.now();
      const targetGap = Math.max(0, Math.min(minTurnGapMs - elapsedTurn, leftMs - 1000));
      if (targetGap > 300 && turn < safeMaxTurns) {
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
    if (exitReason === 'completed' && turns >= safeMaxTurns) {
      exitReason = 'max_turns';
    }
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) {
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
      if (bot.vehicle && typeof bot.dismount === 'function') {
        bot.dismount();
      }
    } catch {
      // ignore
    }
    try {
      onStateChange(null);
    } catch {
      // ignore
    }
  }

  const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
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
  };
}
