/**
 * 休闲杂活技能模块：钓鱼（含 1.21.11 稀有附魔书/工具检测）、种田（成熟收割+自动补种）、安全整地（严禁误拆玩家建筑）
 */
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { gotoWithAbort, collectNearbyDrops } from './macros.js';

const { goals } = pathfinderPkg;
const { GoalNear } = goals;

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function checkAborted(signal) {
  if (signal?.aborted) {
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
  const rares = [];
  for (const item of bot.inventory.items()) {
    const enchants = extractItemEnchants(item);
    const key = `${item.name}|${JSON.stringify(enchants)}`;
    const prev = beforeMap.get(key) || 0;
    if (item.count > prev && isRareFishingCatch(item)) {
      rares.push({
        name: item.name,
        enchants,
      });
    }
  }
  return rares;
}

async function moveNear(bot, pos, range = 2, signal) {
  await gotoWithAbort(bot, new GoalNear(pos.x, pos.y, pos.z, range), {
    allowClearFoliage: false,
    canOpenDoors: true,
    timeoutMs: 8000,
    thinkTimeout: 1500,
    searchRadius: 36,
    stuckTimeoutMs: 2600,
    signal,
  });
}

async function equipBestToolFor(bot, block) {
  const items = bot.inventory.items();
  let preferred = null;
  if (block.name.includes('dirt') || block.name.includes('grass') || block.name.includes('sand') || block.name.includes('gravel')) {
    preferred = items.find((i) => i.name.endsWith('_shovel'));
  } else if (block.name.includes('stone') || block.name.includes('andesite') || block.name.includes('diorite') || block.name.includes('granite') || block.name.includes('ore')) {
    preferred = items.find((i) => i.name.endsWith('_pickaxe'));
  } else if (block.name.includes('log') || block.name.includes('wood')) {
    preferred = items.find((i) => i.name.endsWith('_axe'));
  }
  if (preferred) {
    try {
      await bot.equip(preferred, 'hand');
    } catch {
      // ignore equip race
    }
  }
}

/**
 * 执行一轮自动钓鱼（默认钓 maxCasts 杆），自动走到水边岸上、甩杆、等待吸取掉落物。
 * 若钓到附魔书、附魔弓/钓竿、命名牌、鹦鹉螺壳或鞍，立即触发 onRareLoot 回调唤醒模型报喜！
 */
export async function runFishingChore(bot, { maxCasts = 5, onRareLoot, signal } = {}) {
  checkAborted(signal);
  const rod = bot.inventory.items().find((i) => i.name === 'fishing_rod');
  if (!rod) {
    console.log('[Chore:fish] 背包里没有钓竿，跳过钓鱼');
    return { ok: false, reason: 'no_fishing_rod', casts: 0, rares: [] };
  }

  // 寻找上方为空气的露天水域，避免瞄准地下封闭水源（使用 numeric waterId 避免 Mineflayer findBlock 回调传入 position===null 方块）
  const waterId = bot.registry?.blocksByName?.water?.id;
  const waterPositions = bot.findBlocks({
    matching: typeof waterId === 'number' ? waterId : (b) => Boolean(b && b.position && b.name === 'water'),
    maxDistance: 28,
    count: 64,
  });
  const openWaterPositions = (waterPositions || []).filter((pos) => {
    if (!pos) return false;
    const above = bot.blockAt(pos.offset(0, 1, 0));
    return Boolean(above && (above.name === 'air' || above.name === 'cave_air'));
  });
  if (bot.entity?.position && openWaterPositions.length > 1) {
    const origin = bot.entity.position;
    openWaterPositions.sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin));
  }
  const waterBlock = openWaterPositions.length > 0 ? bot.blockAt(openWaterPositions[0]) : null;

  if (!waterBlock || !waterBlock.position) {
    console.log('[Chore:fish] 附近 28 格没有露天水域，跳过钓鱼');
    return { ok: false, reason: 'no_water', casts: 0, rares: [] };
  }

  // 如果距离水域超过 4 格，先走到水边岸上
  if (bot.entity.position.distanceTo(waterBlock.position) > 4.5) {
    try {
      await moveNear(bot, waterBlock.position, 3, signal);
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      console.log('[Chore:fish] 前往水边寻路失败:', err.message);
      return { ok: false, reason: 'path_failed', casts: 0, rares: [] };
    }
  }

  const foundRares = [];
  let completedCasts = 0;

  for (let i = 0; i < maxCasts; i++) {
    checkAborted(signal);
    const activeRod = bot.inventory.items().find((item) => item.name === 'fishing_rod');
    if (!activeRod) {
      console.log('[Chore:fish] 钓竿已耗尽，结束钓鱼');
      break;
    }

    await bot.equip(activeRod, 'hand');
    await bot.lookAt(waterBlock.position.offset(0.5, 0.35, 0.5), true);

    const before = snapshotItemCounts(bot);
    const onAbort = () => {
      try {
        bot.activateItem(); // 收杆
      } catch {
        // ignore
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    let castTimer = null;
    try {
      // 单杆 38 秒超时保护，防止浮漂甩到岸边/荷叶上永久挂死
      await Promise.race([
        bot.fish(),
        new Promise((_, reject) => {
          castTimer = setTimeout(() => {
            onAbort();
            reject(new Error('Fishing cast timed out after 38s'));
          }, 38000);
        }),
      ]);
      completedCasts += 1;
    } catch (err) {
      if (signal?.aborted) break;
      console.log('[Chore:fish] 钓鱼中断:', err.message);
      break;
    } finally {
      if (castTimer) clearTimeout(castTimer);
      signal?.removeEventListener('abort', onAbort);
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
  checkAborted(signal);
  const maturePositions = bot.findBlocks({
    matching: (b) => {
      if (!b || !b.name) return false;
      const cfg = CROP_CONFIG[b.name];
      if (!cfg) return false;
      return getCropAge(b) >= cfg.maxAge;
    },
    maxDistance: radius,
    count: maxCrops,
  });

  if (!maturePositions.length) {
    console.log('[Chore:farm] 附近暂未发现成熟农作物');
    return { ok: false, reason: 'no_mature_crops', harvested: 0, replanted: 0 };
  }

  // 按距离从近到远排序，减少来回折返
  const origin = bot.entity.position;
  maturePositions.sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin));

  let harvested = 0;
  let replanted = 0;

  for (const pos of maturePositions) {
    checkAborted(signal);
    const cropBlock = bot.blockAt(pos);
    if (!cropBlock) continue;
    const cfg = CROP_CONFIG[cropBlock.name];
    if (!cfg || getCropAge(cropBlock) < cfg.maxAge) continue;

    try {
      if (bot.entity.position.distanceTo(pos) > 3.2) {
        await moveNear(bot, pos, 2, signal);
      }
      await bot.dig(cropBlock);
      harvested += 1;

      // 稍微等待掉落物吸入背包（确保拿到种子）
      await sleep(350);

      // 检查下方耕地是否完好，补种
      const soil = bot.blockAt(pos.offset(0, -1, 0));
      const space = bot.blockAt(pos);
      if (soil && soil.name === 'farmland' && space && (space.name === 'air' || space.name === 'cave_air')) {
        const seedItem = bot.inventory.items().find((i) => i.name === cfg.seed);
        if (seedItem) {
          await bot.equip(seedItem, 'hand');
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
  checkAborted(signal);
  const clampedRadius = Math.max(2, Math.min(8, Number(radius) || 4));
  const anchor = bot.entity.position.floored();
  const groundY = anchor.y;

  let dug = 0;
  let filled = 0;

  // 第一阶段：自顶向下清理凸起自然方块 (groundY + 2 -> groundY)
  for (let y = groundY + 2; y >= groundY; y--) {
    for (let dx = -clampedRadius; dx <= clampedRadius; dx++) {
      for (let dz = -clampedRadius; dz <= clampedRadius; dz++) {
        checkAborted(signal);
        if (dug >= maxOps) break;
        if (dx === 0 && dz === 0 && y === groundY) continue; // 不挖脚下站位

        const pos = new Vec3(anchor.x + dx, y, anchor.z + dz);
        const block = bot.blockAt(pos);
        if (!block || !SAFE_FLATTEN_TERRAIN.has(block.name)) continue;
        if (hasNearbyPlayerStructure(bot, pos)) continue;

        try {
          if (bot.entity.position.distanceTo(pos) > 3.5) {
            await moveNear(bot, pos, 2, signal);
          }
          await equipBestToolFor(bot, block);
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

  // 第二阶段：填平半径内 1 格深的浅坑 (y = groundY - 1 为空气，且 y = groundY - 2 为实体方块)
  let outOfDirt = false;
  for (let dx = -clampedRadius; dx <= clampedRadius; dx++) {
    for (let dz = -clampedRadius; dz <= clampedRadius; dz++) {
      checkAborted(signal);
      if (filled >= Math.floor(maxOps / 2)) break;

      const dirtItem = bot.inventory.items().find((i) => i.name === 'dirt');
      if (!dirtItem) {
        outOfDirt = true;
        break;
      }

      const holePos = new Vec3(anchor.x + dx, groundY - 1, anchor.z + dz);
      const holeBlock = bot.blockAt(holePos);
      const baseBlock = bot.blockAt(holePos.offset(0, -1, 0));
      if (!holeBlock || (holeBlock.name !== 'air' && holeBlock.name !== 'cave_air')) continue;
      if (!baseBlock || baseBlock.boundingBox !== 'block') continue;
      if (hasNearbyPlayerStructure(bot, holePos)) continue;

      // 确保 Bot 自己没有站在坑里挡住放置
      const botFeet = bot.entity.position.floored();
      if (botFeet.x === holePos.x && botFeet.z === holePos.z) continue;

      try {
        if (bot.entity.position.distanceTo(holePos) > 3.5) {
          await moveNear(bot, holePos, 2, signal);
        }
        await bot.equip(dirtItem, 'hand');
        await bot.placeBlock(baseBlock, new Vec3(0, 1, 0));
        filled += 1;
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        console.log(`[Chore:flatten] 跳过填坑 (${holePos.x},${holePos.y},${holePos.z}):`, err.message);
      }
    }
    if (outOfDirt || filled >= Math.floor(maxOps / 2)) break;
  }

  console.log(`[Chore:flatten] 完成：清理 ${dug} 格，填平 ${filled} 处小坑`);
  return { ok: dug > 0 || filled > 0, dug, filled };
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
  checkAborted(signal);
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
  const fedIds = new Set();
  const fedSpecies = {};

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
      if (bot.entity.position.distanceTo(live.position) > 2.8) {
        await moveNear(bot, live.position, 2, signal);
      }
      const refreshedFood = findFeedItem(foods);
      if (!refreshedFood) continue;

      await bot.equip(refreshedFood, 'hand');
      const eyeOffset = Number.isFinite(live.height) ? live.height * 0.7 : 0.7;
      await bot.lookAt(live.position.offset(0, eyeOffset, 0), true);
      await bot.activateEntity(live);
      fedIds.add(live.id);
      fed += 1;
      fedSpecies[species] = (fedSpecies[species] || 0) + 1;
      await sleep(250);
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      console.log(`[Chore:breed] 喂食 ${species} 跳过:`, err.message);
    }
  }

  console.log(`[Chore:breed] 完成动物繁殖喂食：共 ${fed} 只`);
  return { ok: fed > 0, fed, animals: fedSpecies };
}
