/**
 * 休闲杂活技能模块：钓鱼（含 1.21.11 稀有附魔书/工具检测）、种田（成熟收割+自动补种）、安全整地（严禁误拆玩家建筑）
 */
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { gotoWithAbort, collectNearbyDrops, equipBestToolForBlock, normalizeItemEnchants,
  choreStorage, guardChore, choreThreat, sleepWithAbort, canDirectlySeeBlock } from './macros.js';

const { goals } = pathfinderPkg;
const { GoalNear, GoalBlock } = goals;

const RARE_FISHING_ITEMS = new Set([
  'enchanted_book',
  'name_tag',
  'nautilus_shell',
  'saddle',
]);

// 严格白名单：安全整地仅允许清理纯自然地表方块，绝不触碰原木/木板/圆石/砖/箱子/工作台等任何疑似玩家建筑方块
const SAFE_FLATTEN_TERRAIN = new Set([
  'dirt',
  'grass_block',
  'coarse_dirt',
  'rooted_dirt',
  'podzol',
  'stone',
  'andesite',
  'diorite',
  'granite',
  'gravel',
  'sand',
  'short_grass',
  'tall_grass',
  'fern',
  'large_fern',
  'snow',
  'dandelion',
  'poppy',
]);

const NATURAL_ADJACENT_SAFE = new Set([
  'air',
  'cave_air',
  'void_air',
  'water',
  'bedrock',
  'deepslate',
  'tuff',
  'clay',
  'coal_ore',
  'iron_ore',
  'copper_ore',
  ...SAFE_FLATTEN_TERRAIN,
]);

// 农作物成熟阶段与对应种子映射
export const CROP_CONFIG = {
  wheat: { maxAge: 7, seed: 'wheat_seeds' },
  carrots: { maxAge: 7, seed: 'carrot' },
  potatoes: { maxAge: 7, seed: 'potato' },
  beetroots: { maxAge: 3, seed: 'beetroot_seeds' },
  nether_wart: { maxAge: 3, seed: 'nether_wart', soil: 'soul_sand' },
};

// 严格可种植种子白名单，避免副手/错槽位的 bundle 等非种子物品误右键耕地
const PLANTABLE_SEEDS = new Set([
  'wheat_seeds',
  'carrot',
  'potato',
  'beetroot_seeds',
  'nether_wart',
  'torchflower_seeds',
  'pitcher_pod',
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function checkAborted(signal, bot = null) {
  if (signal?.aborted || bot?._client?.ended) {
    const err = new Error('Chore aborted');
    err.name = 'AbortError';
    throw err;
  }
}

/** 兼容 1.21.11 Data Components 与旧版 NBT，提取物品附魔列表 */
export function extractItemEnchants(item, registry = null) {
  return normalizeItemEnchants(item, registry);
}

/** 判断一件物品是否属于值得向玩家报喜的“好货”（附魔书 / 带附魔的弓或钓竿 / 稀有宝藏） */
export function isRareFishingCatch(item, registry = null) {
  if (!item) return false;
  if (RARE_FISHING_ITEMS.has(item.name)) return true;
  const enchants = extractItemEnchants(item, registry);
  if (
    enchants.length > 0 &&
    (item.name === 'bow' || item.name === 'fishing_rod' || item.name.includes('book'))
  ) {
    return true;
  }
  return false;
}

function snapshotItemCounts(bot) {
  const map = new Map();
  for (const item of bot.inventory.items()) {
    const enchants = extractItemEnchants(item, bot.registry);
    const key = `${item.name}|${JSON.stringify(enchants)}`;
    map.set(key, (map.get(key) || 0) + item.count);
  }
  return map;
}

function findNewRareCatches(bot, beforeMap) {
  const afterMap = new Map();
  for (const item of bot.inventory.items()) {
    const enchants = extractItemEnchants(item, bot.registry);
    const key = `${item.name}|${JSON.stringify(enchants)}`;
    const entry = afterMap.get(key);
    if (entry) {
      entry.count += item.count;
    } else {
      afterMap.set(key, { count: item.count, item, enchants });
    }
  }
  const rares = [];
  for (const [key, entry] of afterMap.entries()) {
    const prev = beforeMap.get(key) || 0;
    if (entry.count > prev && isRareFishingCatch(entry.item, bot.registry)) {
      rares.push({
        name: entry.item.name,
        enchants: entry.enchants,
      });
    }
  }
  return rares;
}

async function moveNear(bot, pos, range = 2, signal, { allowParkour = true, canOpenDoors = true, careful } = {}) {
  await gotoWithAbort(bot, new GoalNear(pos.x, pos.y, pos.z, range), {
    allowClearFoliage: false,
    canOpenDoors,
    allowParkour,
    careful,
    timeoutMs: 8000,
    thinkTimeout: 1500,
    searchRadius: 36,
    stuckTimeoutMs: 2600,
    signal,
  });
}

/** 优选背包中附魔最佳的钓竿（海之眷顾 > 饵钓 > 经验修补 > 耐久，兼顾低耐久保护） */
export function selectBestFishingRod(items, registry) {
  if (!Array.isArray(items) || !items.length) return null;
  let best = null;
  let bestScore = -Infinity;
  for (const item of items) {
    if (!item || item.name !== 'fishing_rod') continue;
    let score = 100;
    const enchants = normalizeItemEnchants(item, registry);
    for (const e of enchants) {
      const eName = String(e.name || '').toLowerCase();
      const lvl = Number(e.lvl || 1);
      if (eName.includes('luck_of_the_sea')) score += lvl * 35;
      else if (eName.includes('lure')) score += lvl * 22;
      else if (eName.includes('mending')) score += 15;
      else if (eName.includes('unbreaking')) score += lvl * 6;
    }
    const maxDur = Number(item.maxDurability || registry?.itemsByName?.fishing_rod?.maxDurability || 64);
    const usedDur = Number(item.durabilityUsed);
    if (maxDur > 0 && Number.isFinite(usedDur) && maxDur - usedDur < 5) {
      score -= 500;
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

/** 评估水域是否符合 1.16+ 宝藏开阔水域条件（周围 5x5 水面开阔且水深 >= 2） */
export function scoreOpenWaterSpot(bot, pos) {
  if (!bot || !pos) return 0;
  const open = (x, z) => bot.blockAt(pos.offset(x, 0, z))?.name === 'water' &&
    ['air', 'cave_air'].includes(bot.blockAt(pos.offset(x, 1, z))?.name);
  if (!open(0, 0) || ![-1, 1].some(x => [-1, 1].some(z => open(x, 0) && open(0, z) && open(x, z)))) return 0;
  let waterNeighbors3x3 = 0;
  let waterNeighbors5x5 = 0;
  let airAbove3x3 = 0;
  let deepCenter = 0;

  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      const b = bot.blockAt(pos.offset(dx, 0, dz));
      const isWater = Boolean(b && b.name === 'water');
      if (isWater) waterNeighbors5x5 += 1;
      if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1) {
        if (isWater) waterNeighbors3x3 += 1;
        const above = bot.blockAt(pos.offset(dx, 1, dz));
        if (above && (above.name === 'air' || above.name === 'cave_air')) {
          airAbove3x3 += 1;
        }
      }
    }
  }
  const below = bot.blockAt(pos.offset(0, -1, 0));
  if (below && below.name === 'water') deepCenter = 1;

  // 满分宝藏开阔水域大幅加权，避免 Bot 瞄准 1 格浅水岸边永远钓不到宝藏
  const isTreasureGrade = waterNeighbors5x5 >= 21 && airAbove3x3 === 9 && deepCenter === 1;
  let sky = 24;
  for (let y = 2; y <= 24; y++) {
    if (!['air', 'cave_air'].includes(bot.blockAt(pos.offset(0, y, 0))?.name)) { sky = 0; break; }
  }
  return sky + (isTreasureGrade ? 50 : 0) + waterNeighbors3x3 * 3 + waterNeighbors5x5 + deepCenter * 10;
}


const BAD_SHORE_FLOOR = new Set([
  'water',
  'lava',
  'cactus',
  'magma_block',
  'campfire',
  'soul_campfire',
  'sweet_berry_bush',
  'powder_snow',
]);

function isOkShoreAir(b) {
  return b && !BAD_SHORE_FLOOR.has(b.name) && !/fire|lava|water|cobweb|wither_rose/.test(b.name) &&
    (b.name === 'air' || b.name === 'cave_air' || b.boundingBox === 'empty');
}

function isDryStandablePos(bot, pos) {
  if (!bot || !pos) return false;
  const floor = bot.blockAt(pos.offset(0, -1, 0));
  const feet = bot.blockAt(pos);
  const head = bot.blockAt(pos.offset(0, 1, 0));
  if (!floor || floor.boundingBox !== 'block') return false;
  if (BAD_SHORE_FLOOR.has(floor.name) || floor.getProperties?.()?.waterlogged === true) return false;
  return isOkShoreAir(feet) && isOkShoreAir(head);
}

function isBotStandingInWater(bot) {
  if (!bot?.entity?.position) return false;
  if (bot.entity.isInWater) return true;
  const feet = bot.blockAt(bot.entity.position.floored());
  const below = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
  return feet?.name === 'water' || below?.name === 'water';
}

/** 从候选开阔水面附近寻找干燥、非水下、视线可抛竿的岸边站立格 */
export function findDryShoreSpot(bot, openWaterPositions, precomputedScores = null) {
  if (!bot || !Array.isArray(openWaterPositions) || !openWaterPositions.length) return null;
  const origin = bot.entity?.position || openWaterPositions[0];
  let best = null;
  let bestScore = -Infinity;

  // 检查排名靠前的水面点位附近 1..5 格内的干燥岸边
  const candidates = openWaterPositions.slice(0, 20);
  for (const wPos of candidates) {
    const wScore = precomputedScores?.has(wPos) ? precomputedScores.get(wPos) : scoreOpenWaterSpot(bot, wPos);
    if (!wScore) continue;
    for (let dx = -5; dx <= 5; dx++) {
      for (let dz = -5; dz <= 5; dz++) {
        const horizDist = Math.hypot(dx, dz);
        if (horizDist < 1.5 || horizDist > 5.5) continue;
        for (let dy = 0; dy <= 2; dy++) {
          const standPos = wPos.offset(dx, dy, dz);
          if (!isDryStandablePos(bot, standPos)) continue;
          if (!clearCast(bot, standPos.offset(0.5, 0, 0.5), wPos)) continue;

          const walkDist = standPos.distanceTo(origin);
          const totalScore = wScore - walkDist * 1.4 - Math.abs(horizDist - 3.0) * 2.5 - dy * 1.5;
          if (totalScore > bestScore) {
            bestScore = totalScore;
            best = { shorePos: standPos, waterPos: wPos };
          }
        }
      }
    }
  }
  return best;
}

/**
 * 执行一轮自动钓鱼（默认钓 maxCasts 杆），自动走到水边岸上、甩杆、等待吸取掉落物。
 * 若钓到附魔书、附魔弓/钓竿、命名牌、鹦鹉螺壳或鞍，立即触发 onRareLoot 回调唤醒模型报喜！
 */
function clampInt(value, defaultVal, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return defaultVal;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function clearCast(bot, feet, target) {
  const eye = feet.offset(0, 1.62, 0);
  const delta = target.offset(0.5, 0.95, 0.5).minus(eye);
  for (let i = 1; i < 16; i++) {
    const p = eye.plus(delta.scaled(i / 16)).floored();
    if (p.equals(target)) break;
    const b = bot.blockAt(p);
    if (!isOkShoreAir(b) || b.name === 'lily_pad') return false;
  }
  return true;
}

const isBobber = e => e?.position && e.isValid !== false &&
  (e.name === 'fishing_bobber' || e.name === 'fishing_hook' || e.displayName === 'Fishing Bobber');

async function fishOnce(bot, signal, { castTimeoutMs = 45000 } = {}) {
  const existing = new Set(Object.values(bot.entities ?? {}).filter(isBobber));
  let hook, timer, abort, myBobberId = null;
  const onSpawnEntity = (packet) => {
    if (!packet || myBobberId != null) return;
    if (Number(packet.objectData) > 0 && Number(packet.objectData) === bot.entity?.id && packet.entityId != null) {
      myBobberId = packet.entityId;
    }
  };
  bot._client?.on?.('spawn_entity', onSpawnEntity);
  const started = Date.now();
  const watch = new Promise((_, reject) => {
    abort = () => reject(Object.assign(new Error('Chore aborted'), { name: 'AbortError' }));
    signal?.addEventListener('abort', abort, { once: true });
    timer = setInterval(() => {
      try {
        const elapsed = Date.now() - started;
        const hooks = Object.values(bot.entities ?? {}).filter(isBobber);
        if (!hook && myBobberId != null) {
          const owned = bot.entities?.[myBobberId];
          if (isBobber(owned)) hook = owned;
        }
        hook ??= hooks.find(e => {
          const owner = e.ownerId ?? e.owner?.id ?? e.objectData?.intField ?? e.objectData;
          return !existing.has(e) && e.position.distanceTo(bot.entity.position) < 16 &&
            (!(Number(owner) > 0) || Number(owner) === bot.entity.id);
        });
        if (bot._client?.ended || bot.health <= 0 || bot.heldItem?.name !== 'fishing_rod' ||
            isBotStandingInWater(bot) || choreThreat(bot)) throw new Error('cast_interrupted');
        if (elapsed > castTimeoutMs) throw new Error('cast_timeout');
        if (elapsed < 2800) return;
        if (!hook || !hooks.includes(hook)) throw new Error('missing_bobber');
        const p = hook.position.floored();
        const at = bot.blockAt(p);
        if (Number(hook.metadata?.[8]) > 0 || at?.name === 'lily_pad' ||
            (at?.name !== 'water' && !(isOkShoreAir(at) && bot.blockAt(p.offset(0, -1, 0))?.name === 'water'))) {
          throw new Error('snagged_bobber');
        }
      } catch (err) { reject(err); }
    }, 250);
  });
  try {
    const fishPromise = Promise.resolve(bot.fish());
    fishPromise.catch(() => {});
    await Promise.race([fishPromise, watch]);
  } catch (err) {
    // Right-clicking without a hook casts a second line. Switch away from
    // the rod to cancel an unacknowledged cast without using a combat item.
    if (!bot._client?.ended && bot.heldItem?.name === 'fishing_rod') {
      if (hook && Object.values(bot.entities ?? {}).includes(hook)) {
        bot.activateItem();
        for (let i = 0; i < 6 && Object.values(bot.entities ?? {}).includes(hook); i++) {
          await sleep(100);
        }
      } else if (bot.setQuickBarSlot && Number.isInteger(bot.quickBarSlot)) {
        const slot = bot.quickBarSlot;
        const other = Array.from({ length: 9 }, (_, i) => i).find(i =>
          i !== slot && bot.inventory.slots?.[36 + i]?.name !== 'fishing_rod');
        if (other != null) {
          bot.setQuickBarSlot(other);
          await sleep(100);
          bot.setQuickBarSlot(slot);
        }
      }
    }
    throw err;
  } finally {
    clearInterval(timer);
    signal?.removeEventListener('abort', abort);
    bot._client?.removeListener?.('spawn_entity', onSpawnEntity);
  }
}

export async function runFishingChore(bot, { maxCasts = 5, onRareLoot, onProgress, signal, baseState } = {}) {
  checkAborted(signal, bot);
  const limit = clampInt(maxCasts, 5, 1, 50);
  const result = { ok: false, casts: 0, rares: [], caught: 0 };
  const rod = () => selectBestFishingRod(bot.inventory.items(), bot.registry);
  if (!rod()) return { ...result, reason: 'no_fishing_rod' };
  const waterId = bot.registry?.blocksByName?.water?.id;
  let positions = bot.findBlocks({
    matching: typeof waterId === 'number' ? waterId : b => b?.name === 'water',
    maxDistance: 28, count: 512,
  }) ?? [];
  const scores = new Map();
  const origin = bot.entity.position.clone();
  for (const p of positions) {
    const score = scoreOpenWaterSpot(bot, p);
    if (score) scores.set(p, score);
  }
  if (scores.size === 0 && positions.length >= 512) {
    const surface = bot.findBlocks({
      matching: b => b?.name === 'water' && ['air', 'cave_air'].includes(bot.blockAt(b.position.offset(0, 1, 0))?.name),
      useExtraInfo: true,
      maxDistance: 28,
      count: 192,
    }) ?? [];
    for (const p of surface) {
      const score = scoreOpenWaterSpot(bot, p);
      if (score) scores.set(p, score);
    }
  }
  const rank = p => scores.get(p) - p.distanceTo(origin) * 1.8;
  const candidates = [...scores.keys()].sort((a, b) => rank(b) - rank(a));
  let plan = findDryShoreSpot(bot, candidates, scores);
  if (!plan) return { ...result, reason: 'no_water' };
  const storage = choreStorage(bot, 'fish', signal, baseState, Boolean(onRareLoot));
  let failures = 0;
  while (result.casts < limit && failures < 3) {
    checkAborted(signal, bot);
    await guardChore(bot, signal);
    if (!await storage.ready(result.casts)) break;
    const { shorePos, waterPos } = plan;
    try {
      if (!bot.entity.position.floored().equals(shorePos) || isBotStandingInWater(bot)) {
        await gotoWithAbort(bot, new GoalBlock(shorePos.x, shorePos.y, shorePos.z), {
          careful: true, signal, timeoutMs: 8000, searchRadius: 36, stuckTimeoutMs: 2600,
        });
      }
      checkAborted(signal, bot);
      const feet = bot.entity.position;
      if (isBotStandingInWater(bot) || !feet.floored().equals(shorePos) || !isDryStandablePos(bot, shorePos) ||
          !clearCast(bot, feet, waterPos) || !scoreOpenWaterSpot(bot, waterPos)) throw new Error('unsafe_shore');
      const activeRod = rod();
      if (!activeRod) { result.reason = 'no_fishing_rod'; break; }
      await bot.equip(activeRod, 'hand');
      await bot.lookAt(waterPos.offset(0.5, 0.95, 0.5), true);
      checkAborted(signal, bot);
      if (bot.heldItem?.name !== 'fishing_rod' || choreThreat(bot)) throw new Error('cast_interrupted');
      const before = snapshotItemCounts(bot);
      let skyOpen = true;
      for (let dy = 1; dy <= 16; dy++) {
        const up = bot.blockAt(waterPos.offset(0, dy, 0));
        if (up && up.boundingBox === 'block') { skyOpen = false; break; }
      }
      await fishOnce(bot, signal, { castTimeoutMs: skyOpen ? 45000 : 72000 });
      result.casts++;
      onProgress?.(result.casts, limit);
      failures = 0;
      await collectNearbyDrops(bot, shorePos, signal, { careful: true, radius: 3, maxDrops: 3, waitMs: 550 });
      for (let i = 0; i < 4; i++) {
        if ([...snapshotItemCounts(bot)].some(([k, n]) => n > (before.get(k) ?? 0))) break;
        await sleepWithAbort(160, signal);
      }
      for (const [key, count] of snapshotItemCounts(bot)) {
        if (/^(cod|salmon|tropical_fish|pufferfish)\|/.test(key)) result.caught += Math.max(0, count - (before.get(key) ?? 0));
      }
      const rares = findNewRareCatches(bot, before);
      result.rares.push(...rares);
      if (rares.length) await onRareLoot?.(rares[0]);
    } catch (err) {
      checkAborted(signal, bot);
      if (err.name === 'AbortError') throw err;
      if (choreThreat(bot)) { await guardChore(bot, signal); continue; }
      failures++;
      if (failures >= 3) { result.reason = err.message; break; }
      const alternatives = candidates.filter(p => p !== waterPos);
      plan = findDryShoreSpot(bot, alternatives, scores) ?? plan;
      await sleepWithAbort(300, signal);
    }
  }
  if (result.casts >= limit) await storage.ready(result.casts);
  return { ...result, ok: result.casts > 0 || storage.yieldBatch, deposited: storage.deposited };
}

export function getCropAge(block) {
  if (!block) return -1;
  if (typeof block.getProperties === 'function') {
    const props = block.getProperties();
    if (props && props.age !== undefined) {
      return Number(props.age);
    }
  }
  if (typeof block.metadata === 'number') {
    return block.metadata;
  }
  return -1;
}

/**
 * 种田杂活：收割附近成熟小麦/胡萝卜/土豆/甜菜，并自动用对应种子在原耕地补种
 */
export async function runFarmingChore(bot, { radius = 24, maxCrops = 16, onProgress, signal, baseState } = {}) {
  checkAborted(signal, bot);
  const mature = b => Boolean(b?.name && CROP_CONFIG[b.name] && getCropAge(b) >= CROP_CONFIG[b.name].maxAge);
  const remaining = bot.findBlocks({ matching: mature, maxDistance: clampInt(radius, 24, 4, 64),
    count: clampInt(maxCrops, 16, 1, 128) });
  if (!remaining.length) return { ok: false, reason: 'no_mature_crops', harvested: 0, replanted: 0 };

  const storage = choreStorage(bot, 'farm', signal, baseState);
  let harvested = 0, replanted = 0;
  const pending = [];
  const approach = async pos => {
    if (bot.entity.position.distanceTo(pos) > 3.4) await moveNear(bot, pos, 2, signal, { careful: true });
  };
  async function plant({ pos, name }) {
    const cfg = CROP_CONFIG[name];
    const seed = bot.inventory.items().find(i => i.name === cfg.seed && PLANTABLE_SEEDS.has(i.name));
    if (!seed) return false;
    await approach(pos);
    const soil = bot.blockAt(pos.offset(0, -1, 0));
    if (soil?.name !== (cfg.soil ?? 'farmland') || !['air', 'cave_air'].includes(bot.blockAt(pos)?.name)) return false;
    await bot.equip(seed, 'hand');
    checkAborted(signal, bot);
    if (bot.heldItem?.name !== cfg.seed) return false;
    try {
      await bot.placeBlock(soil, new Vec3(0, 1, 0));
    } catch (err) {
      checkAborted(signal, bot);
      if (err.name === 'AbortError') throw err;
    }
    for (let i = 0; i < 4 && bot.blockAt(pos)?.name !== name; i++) await sleepWithAbort(60, signal);
    return bot.blockAt(pos)?.name === name;
  }

  while (remaining.length) {
    await guardChore(bot, signal);
    if (!await storage.ready(harvested)) break;
    const here = bot.entity.position;
    remaining.sort((a, b) => a.distanceTo(here) - b.distanceTo(here));
    const pos = remaining.shift();
    try {
      await approach(pos);
      const crop = bot.blockAt(pos);
      if (!mature(crop)) continue;
      const name = crop.name;
      if (bot.blockAt(pos.offset(0, -1, 0))?.name !== (CROP_CONFIG[name].soil ?? 'farmland')) continue;
      if (typeof bot.canDigBlock === 'function' && !bot.canDigBlock(crop)) continue;
      if (bot.world?.raycast && !canDirectlySeeBlock(bot, crop)) continue;
      checkAborted(signal, bot);
      await bot.dig(crop);
      harvested++;
      onProgress?.(harvested, maxCrops);
      const task = { pos, name };
      pending.push(task);
      // Plant from stock first. Without stock, walk to this drop and wait
      // through the pickup delay before looking for the exact seed again.
      const planted = await plant(task);
      if (planted) { replanted++; pending.pop(); }
      await collectNearbyDrops(bot, pos, signal, { careful: true, radius: 3, maxDrops: 4, waitMs: planted ? 240 : 550 });
      if (!planted) {
        await sleepWithAbort(120, signal);
        if (await plant(task)) { replanted++; pending.pop(); }
      }
    } catch (err) {
      checkAborted(signal, bot);
      if (err.name === 'AbortError') throw err;
      console.log('[Chore:farm] 跳过', pos, err.message);
    }
  }
  // Later plants can supply a seed missing from the first harvest.
  for (const task of pending) {
    await guardChore(bot, signal);
    try {
      if (await plant(task)) replanted++;
    } catch (err) {
      checkAborted(signal, bot);
      if (err.name === 'AbortError') throw err;
    }
  }
  if (harvested) await storage.ready(harvested);
  return { ok: harvested > 0, harvested, replanted, deposited: storage.deposited };
}

/** 检查目标位置附近 1 格内是否存在非自然方块（保护玩家房屋/箱子/装饰不被误拆） */
export function hasNearbyPlayerStructure(bot, pos) {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const neighbor = bot.blockAt(pos.offset(dx, dy, dz));
        if (!neighbor) return true; // 未加载区块保守跳过
        if (!NATURAL_ADJACENT_SAFE.has(neighbor.name)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * 安全整地杂活：
 * 1. 仅清理目标半径内高出地面的纯自然泥土/草方块/石头/杂草（严格白名单 + 建筑邻接检测，严禁误拆玩家建筑）
 * 2. 用背包里的泥土填平半径内 1 格深的小土坑
 */
export async function runFlattenChore(bot, { radius = 4, maxOps = 24, signal } = {}) {
  checkAborted(signal, bot);
  const clampedRadius = Math.max(2, Math.min(8, Number(radius) || 4));
  const anchor = bot.entity.position.floored();
  const groundY = anchor.y;

  let dug = 0;
  let filled = 0;

  // 第一阶段：自顶向下蛇形清理凸起自然方块 (groundY + 2 -> groundY)，减少整行折返跑
  for (let y = groundY + 2; y >= groundY; y--) {
    let rowIdx = 0;
    for (let dx = -clampedRadius; dx <= clampedRadius; dx++) {
      const reverseZ = rowIdx % 2 === 1;
      rowIdx += 1;
      for (let stepZ = 0; stepZ <= clampedRadius * 2; stepZ++) {
        const dz = reverseZ ? clampedRadius - stepZ : -clampedRadius + stepZ;
        checkAborted(signal);
        if (dug >= maxOps) break;
        if (dx === 0 && dz === 0 && y === groundY) continue; // 不挖脚下站位

        const pos = new Vec3(anchor.x + dx, y, anchor.z + dz);
        if (typeof bot._isProtectedBuildingBlock === 'function' && bot._isProtectedBuildingBlock(pos.x, pos.y, pos.z)) {
          continue;
        }
        const block = bot.blockAt(pos);
        if (!block || !SAFE_FLATTEN_TERRAIN.has(block.name)) continue;
        if (hasNearbyPlayerStructure(bot, pos)) continue;

        try {
          if (bot.entity.position.distanceTo(pos) > 4.2) {
            await moveNear(bot, pos, 2, signal);
          }
          await equipBestToolForBlock(bot, block);
          await bot.dig(block);
          dug += 1;
        } catch (err) {
          if (err.name === 'AbortError') throw err;
          console.log(`[Chore:flatten] 跳过挖掘 (${pos.x},${pos.y},${pos.z}):`, err.message);
        }
      }
      if (dug >= maxOps) break;
    }
    if (dug >= maxOps) break;
  }

  // 顺手回收第一阶段挖出的泥土/石头掉落物，正好供给第二阶段填坑
  if (dug > 0) {
    await collectNearbyDrops(bot, anchor, signal, { radius: clampedRadius + 2, maxDrops: 12 });
  }

  // 第二阶段：蛇形填平半径内 1~3 格深的凹坑（自底向上回填，顶层铺泥土）
  const maxFillOps = Math.floor(maxOps / 2);
  let outOfDirt = false;
  let fillRowIdx = 0;
  for (let dx = -clampedRadius; dx <= clampedRadius; dx++) {
    const reverseZ = fillRowIdx % 2 === 1;
    fillRowIdx += 1;
    for (let stepZ = 0; stepZ <= clampedRadius * 2; stepZ++) {
      const dz = reverseZ ? clampedRadius - stepZ : -clampedRadius + stepZ;
      checkAborted(signal);
      if (filled >= maxFillOps) break;

      const topHolePos = new Vec3(anchor.x + dx, groundY - 1, anchor.z + dz);
      const topHoleBlock = bot.blockAt(topHolePos);
      if (!topHoleBlock || (topHoleBlock.name !== 'air' && topHoleBlock.name !== 'cave_air')) continue;
      if (hasNearbyPlayerStructure(bot, topHolePos)) continue;

      // 向下最多探测 3 格寻找实体支撑底面
      let holeDepth = 0;
      let solidBase = null;
      for (let depth = 1; depth <= 3; depth++) {
        const probe = bot.blockAt(new Vec3(anchor.x + dx, groundY - 1 - depth, anchor.z + dz));
        if (!probe) break;
        if (probe.boundingBox === 'block') {
          holeDepth = depth;
          solidBase = probe;
          break;
        }
        if (probe.name !== 'air' && probe.name !== 'cave_air') break;
      }
      if (!solidBase || holeDepth <= 0) continue;

      // 确保 Bot 自己没有站在坑里挡住放置
      const botFeet = bot.entity.position.floored();
      if (botFeet.x === topHolePos.x && botFeet.z === topHolePos.z) continue;

      for (let d = holeDepth; d >= 1 && filled < maxFillOps; d--) {
        const fillPos = new Vec3(anchor.x + dx, groundY - d, anchor.z + dz);
        const supportBlock = bot.blockAt(fillPos.offset(0, -1, 0));
        if (!supportBlock || supportBlock.boundingBox !== 'block') break;

        const fillItem =
          d === 1
            ? bot.inventory.items().find((i) => i.name === 'dirt')
            : bot.inventory.items().find((i) => i.name === 'dirt' || i.name === 'cobblestone');
        if (!fillItem) {
          outOfDirt = true;
          break;
        }

        try {
          if (bot.entity.position.distanceTo(fillPos) > 4.2) {
            await moveNear(bot, fillPos, 2, signal);
          }
          const curFeet = bot.entity.position.floored();
          if (curFeet.x === fillPos.x && curFeet.z === fillPos.z && Math.abs(curFeet.y - fillPos.y) <= 1) {
            break;
          }
          await bot.equip(fillItem, 'hand');
          await bot.placeBlock(supportBlock, new Vec3(0, 1, 0));
          filled += 1;
        } catch (err) {
          if (err.name === 'AbortError') throw err;
          console.log(`[Chore:flatten] 跳过填坑 (${fillPos.x},${fillPos.y},${fillPos.z}):`, err.message);
          break;
        }
      }
      if (outOfDirt || filled >= maxFillOps) break;
    }
    if (outOfDirt || filled >= maxFillOps) break;
  }

  const ok = dug > 0 || filled > 0;
  console.log(`[Chore:flatten] 完成：清理 ${dug} 格，填平 ${filled} 处小坑`);
  return { ok, dug, filled, ...(ok ? {} : { reason: 'nothing_to_flatten' }) };
}

const ANIMAL_BREED_FOODS = {
  cow: ['wheat'],
  mooshroom: ['wheat'],
  sheep: ['wheat'],
  pig: ['carrot', 'potato', 'beetroot'],
  chicken: ['wheat_seeds', 'melon_seeds', 'pumpkin_seeds', 'beetroot_seeds'],
};

/**
 * 动物繁殖杂活：用背包里的对应食物喂食附近牛/羊(wheat)、猪(carrot/potato/beetroot)、鸡(wheat_seeds)
 */
export async function breedAnimalsMacro(bot, { radius = 20, signal } = {}) {
  checkAborted(signal, bot);
  const pos = bot.entity?.position;
  if (!pos) {
    return { ok: false, reason: 'no_position', fed: 0 };
  }

  const maxDist = Math.max(4, Math.min(40, Number(radius) || 20));
  const findFeedItem = (foods) => {
    const items = bot.inventory?.items?.() ?? [];
    for (const foodName of foods) {
      const found = items.find((i) => i.name === foodName && i.count > 0);
      if (found) return found;
    }
    return null;
  };

  const candidates = Object.values(bot.entities ?? {})
    .filter((e) => {
      if (!e || e === bot.entity || !e.position || e.isValid === false) return false;
      const foods = ANIMAL_BREED_FOODS[String(e.name || '').toLowerCase()];
      if (!foods) return false;
      if (e.position.distanceTo(pos) > maxDist) return false;
      return Boolean(findFeedItem(foods));
    })
    .sort((a, b) => a.position.distanceTo(pos) - b.position.distanceTo(pos));

  if (!candidates.length) {
    return { ok: false, reason: 'no_breedable_animals_or_food', fed: 0 };
  }

  let fed = 0;
  let consecutiveUnreachable = 0;
  let hadUnreachable = false;
  const fedIds = new Set();
  const fedSpecies = {};

  const OUTSIDE_FEED_REACH = 4.2;

  for (const animal of candidates.slice(0, 12)) {
    checkAborted(signal);
    const live = bot.entities?.[animal.id] ?? animal;
    if (!live?.position || live.isValid === false || fedIds.has(live.id)) continue;

    const species = String(live.name || '').toLowerCase();
    const foods = ANIMAL_BREED_FOODS[species];
    if (!foods) continue;
    const foodItem = findFeedItem(foods);
    if (!foodItem) continue;

    try {
      // 先手持对应食物再靠近护栏外，可吸引圈内牛羊主动凑近栅栏；严禁开门/翻越进入畜栏防卡死
      await bot.equip(foodItem, 'hand');

      if (bot.entity.position.distanceTo(live.position) > 3.5) {
        try {
          await moveNear(bot, live.position, 3, signal, {
            allowParkour: false,
            canOpenDoors: false,
          });
        } catch (moveErr) {
          if (moveErr.name === 'AbortError') throw moveErr;
          // 即使无法走到 3 格内，若当前站在护栏外已进入 4.2 格交互距离，仍尝试隔栏喂食
          const curAfterMove = bot.entities?.[live.id] ?? live;
          if (
            !curAfterMove?.position ||
            bot.entity.position.distanceTo(curAfterMove.position) > OUTSIDE_FEED_REACH
          ) {
            throw moveErr;
          }
        }
      }

      const liveNow = bot.entities?.[live.id] ?? live;
      if (!liveNow?.position || liveNow.isValid === false) continue;
      if (bot.entity.position.distanceTo(liveNow.position) > OUTSIDE_FEED_REACH) {
        consecutiveUnreachable += 1;
        hadUnreachable = true;
        console.log(`[Chore:breed] ${species} 在护栏内较远处无法隔栏够到，跳过`);
        if (consecutiveUnreachable >= 3) {
          console.log('[Chore:breed] 护栏外已无可够到的动物，结束本次喂食');
          if (fed === 0) {
            return { ok: false, reason: 'no_reachable_animals', fed: 0, animals: fedSpecies };
          }
          break;
        }
        continue;
      }

      const refreshedFood = findFeedItem(foods);
      if (!refreshedFood) continue;

      await bot.equip(refreshedFood, 'hand');
      const eyeOffset = Number.isFinite(liveNow.height) ? liveNow.height * 0.7 : 0.7;
      await bot.lookAt(liveNow.position.offset(0, eyeOffset, 0), true);
      await bot.activateEntity(liveNow);
      fedIds.add(liveNow.id);
      fed += 1;
      consecutiveUnreachable = 0;
      fedSpecies[species] = (fedSpecies[species] || 0) + 1;
      await sleep(250);
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      console.log(`[Chore:breed] 喂食 ${species} 跳过:`, err.message);
      const msg = String(err?.message || '').toLowerCase();
      if (msg.includes('no path') || msg.includes('timed out') || msg.includes('timeout') || msg.includes('stuck')) {
        consecutiveUnreachable += 1;
        hadUnreachable = true;
        if (consecutiveUnreachable >= 3) {
          console.log('[Chore:breed] 连续 3 只动物在护栏外不可达，结束本次喂食');
          if (fed === 0) {
            return { ok: false, reason: 'no_reachable_animals', fed: 0, animals: fedSpecies };
          }
          break;
        }
      } else {
        consecutiveUnreachable = 0;
      }
    }
  }

  console.log(`[Chore:breed] 完成动物繁殖喂食：共 ${fed} 只`);
  if (fed === 0 && hadUnreachable) {
    return { ok: false, reason: 'no_reachable_animals', fed: 0, animals: fedSpecies };
  }
  return { ok: fed > 0, fed, animals: fedSpecies };
}
