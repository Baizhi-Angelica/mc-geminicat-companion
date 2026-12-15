/**
 * 休闲杂活技能模块：钓鱼（含 1.21.11 稀有附魔书/工具检测）、种田（成熟收割+自动补种）、安全整地（严禁误拆玩家建筑）
 */
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { gotoWithAbort, collectNearbyDrops, equipBestToolForBlock } from './macros.js';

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
const CROP_CONFIG = {
  wheat: { maxAge: 7, seed: 'wheat_seeds' },
  carrots: { maxAge: 7, seed: 'carrot' },
  potatoes: { maxAge: 7, seed: 'potato' },
  beetroots: { maxAge: 3, seed: 'beetroot_seeds' },
};

// 严格可种植种子白名单，避免副手/错槽位的 bundle 等非种子物品误右键耕地
const PLANTABLE_SEEDS = new Set([
  'wheat_seeds',
  'carrot',
  'potato',
  'beetroot_seeds',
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
export function extractItemEnchants(item) {
  if (!item) return [];
  const results = [];

  if (Array.isArray(item.enchants) && item.enchants.length > 0) {
    for (const e of item.enchants) {
      results.push({ name: e.name ?? String(e.id ?? 'unknown'), lvl: e.lvl ?? 1 });
    }
  }

  // 1.20.5+ / 1.21.11 prismarine-item components fallback (stored_enchantments / enchantments)
  if (results.length === 0 && Array.isArray(item.components)) {
    for (const comp of item.components) {
      const compType = comp?.type;
      if (compType === 'stored_enchantments' || compType === 'enchantments') {
        const list = comp?.data?.enchantments ?? comp?.data ?? [];
        if (Array.isArray(list)) {
          for (const entry of list) {
            results.push({
              name: entry?.name ?? entry?.id ?? String(entry),
              lvl: entry?.level ?? entry?.lvl ?? 1,
            });
          }
        }
      }
    }
  }
  return results;
}

/** 判断一件物品是否属于值得向玩家报喜的“好货”（附魔书 / 带附魔的弓或钓竿 / 稀有宝藏） */
export function isRareFishingCatch(item) {
  if (!item) return false;
  if (RARE_FISHING_ITEMS.has(item.name)) return true;
  const enchants = extractItemEnchants(item);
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
    const enchants = extractItemEnchants(item);
    const key = `${item.name}|${JSON.stringify(enchants)}`;
    map.set(key, (map.get(key) || 0) + item.count);
  }
  return map;
}

function findNewRareCatches(bot, beforeMap) {
  const afterMap = new Map();
  for (const item of bot.inventory.items()) {
    const enchants = extractItemEnchants(item);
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
    if (entry.count > prev && isRareFishingCatch(entry.item)) {
      rares.push({
        name: entry.item.name,
        enchants: entry.enchants,
      });
    }
  }
  return rares;
}

async function moveNear(bot, pos, range = 2, signal, { allowParkour = true, canOpenDoors = true } = {}) {
  await gotoWithAbort(bot, new GoalNear(pos.x, pos.y, pos.z, range), {
    allowClearFoliage: false,
    canOpenDoors,
    allowParkour,
    timeoutMs: 8000,
    thinkTimeout: 1500,
    searchRadius: 36,
    stuckTimeoutMs: 2600,
    signal,
  });
}

/** 优选背包中附魔最佳的钓竿（海之眷顾 > 饵钓 > 经验修补 > 耐久，兼顾低耐久保护） */
export function selectBestFishingRod(items) {
  if (!Array.isArray(items) || !items.length) return null;
  let best = null;
  let bestScore = -Infinity;
  for (const item of items) {
    if (!item || item.name !== 'fishing_rod') continue;
    let score = 100;
    const enchants = extractItemEnchants(item);
    for (const e of enchants) {
      const eName = String(e.name || '').toLowerCase();
      const lvl = Number(e.lvl || 1);
      if (eName.includes('luck_of_the_sea')) score += lvl * 35;
      else if (eName.includes('lure')) score += lvl * 22;
      else if (eName.includes('mending')) score += 15;
      else if (eName.includes('unbreaking')) score += lvl * 6;
    }
    const maxDur = Number(item.maxDurability || 0);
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
  return (isTreasureGrade ? 50 : 0) + waterNeighbors3x3 * 3 + waterNeighbors5x5 + deepCenter * 10;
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
  return (
    !b ||
    b.name === 'air' ||
    b.name === 'cave_air' ||
    b.name === 'void_air' ||
    (b.boundingBox === 'empty' && b.name !== 'water' && b.name !== 'lava')
  );
}

function isDryStandablePos(bot, pos) {
  if (!bot || !pos) return false;
  const floor = bot.blockAt(pos.offset(0, -1, 0));
  const feet = bot.blockAt(pos);
  const head = bot.blockAt(pos.offset(0, 1, 0));
  if (!floor || floor.boundingBox !== 'block') return false;
  if (BAD_SHORE_FLOOR.has(floor.name)) return false;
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
    for (let dx = -5; dx <= 5; dx++) {
      for (let dz = -5; dz <= 5; dz++) {
        const horizDist = Math.hypot(dx, dz);
        if (horizDist < 1.5 || horizDist > 5.5) continue;
        for (let dy = 0; dy <= 2; dy++) {
          const standPos = wPos.offset(dx, dy, dz);
          if (!isDryStandablePos(bot, standPos)) continue;
          // 确保水面与站位之间不会被高墙挡住拋竿
          const mid = standPos.offset(-dx * 0.5, 1, -dz * 0.5).floored();
          const midBlk = bot.blockAt(mid);
          if (midBlk && midBlk.boundingBox === 'block') continue;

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

export async function runFishingChore(bot, { maxCasts = 5, onRareLoot, signal } = {}) {
  checkAborted(signal, bot);
  const safeMaxCasts = clampInt(maxCasts, 5, 1, 50);
  const rod = selectBestFishingRod(bot.inventory.items());
  if (!rod) {
    console.log('[Chore:fish] 背包里没有钓竿，跳过钓鱼');
    return { ok: false, reason: 'no_fishing_rod', casts: 0, rares: [] };
  }

  // 寻找上方为空气的露天水域，优先挑选符合 1.16+ 宝藏开阔水域（5x4x5 深水中心）的点位
  const waterId = bot.registry?.blocksByName?.water?.id;
  const waterPositions = bot.findBlocks({
    matching: typeof waterId === 'number' ? waterId : (b) => Boolean(b && b.position && b.name === 'water'),
    maxDistance: 28,
    count: 96,
  });
  const openWaterPositions = (waterPositions || []).filter((pos) => {
    if (!pos) return false;
    const above = bot.blockAt(pos.offset(0, 1, 0));
    return Boolean(above && (above.name === 'air' || above.name === 'cave_air'));
  });
  // 预计算每个水面的开阔度评分，避免 O(N log N) 排序与岸边搜索重复调用数万次 blockAt
  const waterScoreMap = new Map();
  for (const pos of openWaterPositions) {
    waterScoreMap.set(pos, scoreOpenWaterSpot(bot, pos));
  }
  if (bot.entity?.position && openWaterPositions.length > 1) {
    const origin = bot.entity.position;
    openWaterPositions.sort((a, b) => {
      const scoreA = (waterScoreMap.get(a) ?? 0) - a.distanceTo(origin) * 1.8;
      const scoreB = (waterScoreMap.get(b) ?? 0) - b.distanceTo(origin) * 1.8;
      return scoreB - scoreA;
    });
  }
  const shorePlan = findDryShoreSpot(bot, openWaterPositions, waterScoreMap);
  const waterBlock = shorePlan
    ? bot.blockAt(shorePlan.waterPos)
    : (openWaterPositions.length > 0 ? bot.blockAt(openWaterPositions[0]) : null);

  if (!waterBlock || !waterBlock.position) {
    console.log('[Chore:fish] 附近 28 格没有露天水域，跳过钓鱼');
    return { ok: false, reason: 'no_water', casts: 0, rares: [] };
  }

  const moveToShore = async () => {
    if (shorePlan?.shorePos) {
      const sp = shorePlan.shorePos;
      if (bot.entity.position.distanceTo(sp) > 1.2 || isBotStandingInWater(bot)) {
        await gotoWithAbort(bot, new GoalBlock(sp.x, sp.y, sp.z), {
          allowClearFoliage: false,
          canOpenDoors: true,
          allowParkour: true,
          timeoutMs: 8000,
          thinkTimeout: 1500,
          searchRadius: 36,
          stuckTimeoutMs: 2600,
          signal,
        });
      }
    } else if (bot.entity.position.distanceTo(waterBlock.position) > 5.0) {
      await moveNear(bot, waterBlock.position, 4, signal);
    }
  };

  // 站在干燥岸边方块上钓鱼（绝不走入深水中心）
  if (isBotStandingInWater(bot) || (shorePlan?.shorePos && bot.entity.position.distanceTo(shorePlan.shorePos) > 1.6) || (!shorePlan && bot.entity.position.distanceTo(waterBlock.position) > 5.0)) {
    try {
      await moveToShore();
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      console.log('[Chore:fish] 前往干燥岸边寻路失败:', err.message);
      return { ok: false, reason: 'path_failed', casts: 0, rares: [] };
    }
  }

  const foundRares = [];
  let completedCasts = 0;

  for (let i = 0; i < safeMaxCasts; i++) {
    checkAborted(signal);
    const activeRod = selectBestFishingRod(bot.inventory.items());
    if (!activeRod) {
      console.log('[Chore:fish] 钓竿已耗尽，结束钓鱼');
      break;
    }

    if (isBotStandingInWater(bot) && shorePlan?.shorePos) {
      await moveToShore().catch(() => {});
    }
    checkAborted(signal);
    await bot.equip(activeRod, 'hand');
    checkAborted(signal);
    await bot.lookAt(waterBlock.position.offset(0.5, 0.35, 0.5), true);
    checkAborted(signal);

    const before = snapshotItemCounts(bot);
    let retracted = false;
    const retractRodOnce = () => {
      if (retracted) return;
      retracted = true;
      try {
        bot.activateItem(); // 收杆
      } catch {
        // ignore
      }
    };

    let castTimer = null;
    let bobberCheckTimer = null;
    let removeAbortReject = null;
    try {
      // 单杆 38 秒超时保护 + 2.8 秒浮漂落水校验（若卡在岸边/荷叶上立刻提前收杆避免干等）
      const fishPromise = bot.fish();
      fishPromise.catch(() => {});
      await Promise.race([
        fishPromise,
        new Promise((_, reject) => {
          const onSignalAbort = () => {
            retractRodOnce();
            const err = new Error('Chore aborted');
            err.name = 'AbortError';
            reject(err);
          };
          if (signal?.aborted) {
            onSignalAbort();
            return;
          }
          if (signal) {
            signal.addEventListener('abort', onSignalAbort, { once: true });
            removeAbortReject = () => signal.removeEventListener('abort', onSignalAbort);
          }
          castTimer = setTimeout(() => {
            retractRodOnce();
            reject(new Error('Fishing cast timed out after 38s'));
          }, 38000);
          bobberCheckTimer = setTimeout(() => {
            const bobber = Object.values(bot.entities ?? {}).find(
              (e) =>
                e &&
                e.position &&
                (e.name === 'fishing_bobber' || e.displayName === 'Fishing Bobber') &&
                e.position.distanceTo(bot.entity.position) <= 16
            );
            if (bobber) {
              const bAt = bot.blockAt(bobber.position.floored());
              const bBelow = bot.blockAt(bobber.position.floored().offset(0, -1, 0));
              const inWater = bAt?.name === 'water' || bBelow?.name === 'water';
              if (!inWater) {
                retractRodOnce();
                reject(new Error('Bobber landed outside water; reeling in early'));
              }
            }
          }, 2800);
        }),
      ]);
      completedCasts += 1;
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') break;
      console.log('[Chore:fish] 钓鱼中断:', err.message);
      if (String(err.message || '').includes('Bobber landed outside water')) {
        await sleep(300);
        continue;
      }
      break;
    } finally {
      if (castTimer) clearTimeout(castTimer);
      if (bobberCheckTimer) clearTimeout(bobberCheckTimer);
      removeAbortReject?.();
    }

    // 轮询最多 1200ms 等待水花掉落物被吸进背包
    let rares = [];
    for (let waitStep = 0; waitStep < 4; waitStep++) {
      await sleep(300);
      rares = findNewRareCatches(bot, before);
      if (rares.length > 0) break;
    }

    if (rares.length > 0) {
      foundRares.push(...rares);
      if (typeof onRareLoot === 'function') {
        await onRareLoot(rares[0]);
      }
    }
  }

  return { ok: completedCasts > 0, casts: completedCasts, rares: foundRares };
}

function getCropAge(block) {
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
export async function runFarmingChore(bot, { radius = 24, maxCrops = 16, signal } = {}) {
  checkAborted(signal, bot);
  const safeRadius = clampInt(radius, 24, 4, 64);
  const safeMaxCrops = clampInt(maxCrops, 16, 1, 128);
  const maturePositions = bot.findBlocks({
    matching: (b) => {
      if (!b || !b.name) return false;
      const cfg = CROP_CONFIG[b.name];
      if (!cfg) return false;
      return getCropAge(b) >= cfg.maxAge;
    },
    maxDistance: safeRadius,
    count: safeMaxCrops,
  });

  if (!maturePositions.length) {
    console.log('[Chore:farm] 附近暂未发现成熟农作物');
    return { ok: false, reason: 'no_mature_crops', harvested: 0, replanted: 0 };
  }

  // 动态最近邻遍历 + 禁跳防踩耕地 + 有种秒补种
  const origin = bot.entity.position.clone();
  const remaining = [...maturePositions];

  let harvested = 0;
  let replanted = 0;

  while (remaining.length > 0) {
    checkAborted(signal);
    const curPos = bot.entity.position;
    let bestIdx = 0;
    let bestDist = remaining[0].distanceTo(curPos);
    for (let i = 1; i < remaining.length; i++) {
      const d = remaining[i].distanceTo(curPos);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const pos = remaining.splice(bestIdx, 1)[0];

    const cropBlock = bot.blockAt(pos);
    if (!cropBlock) continue;
    const cfg = CROP_CONFIG[cropBlock.name];
    if (!cfg || getCropAge(cropBlock) < cfg.maxAge) continue;

    try {
      if (bot.entity.position.distanceTo(pos) > 3.4) {
        // 农田内禁用跑酷跳跃且保持 2.5 格伸手距离，避免高处走落踩坏耕地
        await moveNear(bot, pos, 2.5, signal, { allowParkour: false });
      }
      await bot.dig(cropBlock);
      harvested += 1;

      // 背包已有对应种子则直接秒补种，仅缺种时短等 280ms 吸附掉落物（严格校验可种植白名单）
      const findPlantableSeed = () =>
        bot.inventory.items().find((i) => i.name === cfg.seed && PLANTABLE_SEEDS.has(i.name));
      let seedItem = findPlantableSeed();
      if (!seedItem) {
        await sleep(280);
        seedItem = findPlantableSeed();
      }

      // 检查下方耕地是否完好，补种前二次确认主手确为种子（严禁拿 bundle 等杂物右键耕地）
      const soil = bot.blockAt(pos.offset(0, -1, 0));
      const space = bot.blockAt(pos);
      if (soil && soil.name === 'farmland' && space && (space.name === 'air' || space.name === 'cave_air') && seedItem) {
        await bot.equip(seedItem, 'hand');
        if (!bot.heldItem || !PLANTABLE_SEEDS.has(bot.heldItem.name)) {
          await sleep(80);
          const refreshedSeed = findPlantableSeed();
          if (refreshedSeed) {
            await bot.equip(refreshedSeed, 'hand');
          }
        }
        if (bot.heldItem && PLANTABLE_SEEDS.has(bot.heldItem.name)) {
          await bot.placeBlock(soil, new Vec3(0, 1, 0));
          replanted += 1;
        }
      }
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      console.log(`[Chore:farm] 处理农田 (${pos.x},${pos.y},${pos.z}) 跳过:`, err.message);
    }
  }

  if (harvested > 0) {
    await collectNearbyDrops(bot, origin, signal, { radius: 6, maxDrops: 4 });
  }

  console.log(`[Chore:farm] 完成：收割 ${harvested} 株，补种 ${replanted} 株`);
  return { ok: harvested > 0, harvested, replanted };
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
