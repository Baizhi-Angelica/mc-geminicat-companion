/**
 * 常用生存宏动作模块（全面增强版）：
 * mine（砍树/挖矿，防岩浆/防卡死）、craft（任意木种+自动工作台）、smelt（烧矿/烤肉）、
 * deposit（自动存箱子留工具食物）、placeTorch（自动插火把）、sleep（找床睡觉）、
 * give（定向或批量递交资源）、goto、follow、flee、equipBestArmor、defendNearbyHostiles
 */
import pathfinderPkg from 'mineflayer-pathfinder';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';

const { Movements, goals } = pathfinderPkg;
const { GoalFollow, GoalNear, GoalLookAtBlock } = goals;

const MINE_ALIASES = {
  wood: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'cherry_log', 'mangrove_log', 'pale_oak_log'],
  log: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'cherry_log', 'mangrove_log', 'pale_oak_log'],
  tree: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'cherry_log', 'mangrove_log', 'pale_oak_log'],
  木头: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'cherry_log', 'mangrove_log', 'pale_oak_log'],
  原木: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'cherry_log', 'mangrove_log', 'pale_oak_log'],
  砍树: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'cherry_log', 'mangrove_log', 'pale_oak_log'],
  coal: ['coal_ore', 'deepslate_coal_ore'],
  煤: ['coal_ore', 'deepslate_coal_ore'],
  煤炭: ['coal_ore', 'deepslate_coal_ore'],
  iron: ['iron_ore', 'deepslate_iron_ore'],
  铁: ['iron_ore', 'deepslate_iron_ore'],
  铁矿: ['iron_ore', 'deepslate_iron_ore'],
  copper: ['copper_ore', 'deepslate_copper_ore'],
  铜: ['copper_ore', 'deepslate_copper_ore'],
  铜矿: ['copper_ore', 'deepslate_copper_ore'],
  gold: ['gold_ore', 'deepslate_gold_ore'],
  金: ['gold_ore', 'deepslate_gold_ore'],
  diamond: ['diamond_ore', 'deepslate_diamond_ore'],
  钻石: ['diamond_ore', 'deepslate_diamond_ore'],
  stone: ['stone', 'cobblestone', 'deepslate'],
  cobblestone: ['stone', 'cobblestone'],
  石头: ['stone', 'cobblestone'],
  圆石: ['stone', 'cobblestone'],
  sand: ['sand', 'red_sand'],
  沙子: ['sand', 'red_sand'],
  dirt: ['dirt', 'grass_block'],
  泥土: ['dirt', 'grass_block'],
};

const ITEM_ALIASES = {
  木板: 'oak_planks',
  planks: 'oak_planks',
  木棍: 'stick',
  sticks: 'stick',
  工作台: 'crafting_table',
  火把: 'torch',
  torches: 'torch',
  熔炉: 'furnace',
  箱子: 'chest',
  木镐: 'wooden_pickaxe',
  石镐: 'stone_pickaxe',
  铁镐: 'iron_pickaxe',
  木斧: 'wooden_axe',
  石斧: 'stone_axe',
  铁斧: 'iron_axe',
  木铲: 'wooden_shovel',
  石铲: 'stone_shovel',
  铁铲: 'iron_shovel',
  木剑: 'wooden_sword',
  石剑: 'stone_sword',
  铁剑: 'iron_sword',
  钓竿: 'fishing_rod',
  钓鱼竿: 'fishing_rod',
  收纳袋: 'bundle',
  袋子: 'bundle',
  面包: 'bread',
  盾牌: 'shield',
  桶: 'bucket',
  刷子: 'brush',
  考古刷: 'brush',
  望远镜: 'spyglass',
  避雷针: 'lightning_rod',
  合成器: 'crafter',
  自动合成器: 'crafter',
  铜灯: 'copper_bulb',
  营火: 'campfire',
  篝火: 'campfire',
  烟熏炉: 'smoker',
  高炉: 'blast_furnace',
  狼铠: 'wolf_armor',
  皮革: 'leather',
  线: 'string',
  铁锭: 'iron_ingot',
  铜锭: 'copper_ingot',
  金锭: 'gold_ingot',
  煤炭: 'coal',
  红石: 'redstone',
  羽毛: 'feather',
  紫水晶: 'amethyst_shard',
  铁: 'raw_iron',
  粗铁: 'raw_iron',
  铜: 'raw_copper',
  粗铜: 'raw_copper',
  金: 'raw_gold',
  粗金: 'raw_gold',
  生牛肉: 'beef',
  牛肉: 'beef',
  生猪肉: 'porkchop',
  猪肉: 'porkchop',
  生鸡肉: 'chicken',
  鸡肉: 'chicken',
  生羊肉: 'mutton',
  羊肉: 'mutton',
  鳕鱼: 'cod',
  鲑鱼: 'salmon',
  土豆: 'potato',
};

const LOG_TO_PLANKS = {
  oak_log: 'oak_planks',
  birch_log: 'birch_planks',
  spruce_log: 'spruce_planks',
  jungle_log: 'jungle_planks',
  acacia_log: 'acacia_planks',
  dark_oak_log: 'dark_oak_planks',
  cherry_log: 'cherry_planks',
  mangrove_log: 'mangrove_planks',
  pale_oak_log: 'pale_oak_planks',
};

const SMELTABLE_PRIORITY = [
  'raw_iron',
  'raw_copper',
  'raw_gold',
  'beef',
  'porkchop',
  'mutton',
  'chicken',
  'cod',
  'salmon',
  'potato',
  'sand',
  'cobblestone',
];

const FUEL_PRIORITY = ['coal', 'charcoal', 'oak_planks', 'birch_planks', 'spruce_planks', 'stick'];

const FOOD_ITEMS = new Set([
  'bread', 'cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton',
  'cooked_cod', 'cooked_salmon', 'baked_potato', 'apple', 'golden_apple',
  'golden_carrot', 'carrot', 'sweet_berries', 'melon_slice', 'pumpkin_pie', 'cookie',
]);

const MELEE_HOSTILES = new Set([
  'zombie', 'husk', 'drowned', 'zombie_villager',
  'skeleton', 'stray', 'bogged',
  'spider', 'cave_spider',
  'witch', 'pillager', 'vindicator',
  'phantom', 'slime', 'silverfish', 'endermite', 'breeze',
]);

const ARMOR_TIERS = ['netherite', 'diamond', 'iron', 'chainmail', 'golden', 'leather'];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function checkAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('Macro aborted');
    err.name = 'AbortError';
    throw err;
  }
}

export function resolveMineTargets(rawTarget) {
  const key = String(rawTarget || 'log').trim().toLowerCase();
  if (MINE_ALIASES[key]) return MINE_ALIASES[key];
  return [key];
}

export function resolveItemName(rawName) {
  const key = String(rawName || '').trim().toLowerCase();
  return ITEM_ALIASES[key] || key;
}

function countInventoryItems(bot, predicate) {
  let total = 0;
  for (const i of bot.inventory.items()) {
    if (predicate(i)) total += i.count;
  }
  return total;
}

/** 是否属于 Bot 随身必须保留的工具/武器/护甲/关键生存物品 */
export function isEssentialBotItem(itemName) {
  if (!itemName) return true;
  if (
    itemName.endsWith('_pickaxe') ||
    itemName.endsWith('_axe') ||
    itemName.endsWith('_shovel') ||
    itemName.endsWith('_hoe') ||
    itemName.endsWith('_sword') ||
    itemName.endsWith('_helmet') ||
    itemName.endsWith('_chestplate') ||
    itemName.endsWith('_leggings') ||
    itemName.endsWith('_boots')
  ) {
    return true;
  }
  return (
    itemName === 'shield' ||
    itemName === 'fishing_rod' ||
    itemName === 'bow' ||
    itemName === 'crossbow' ||
    itemName === 'arrow' ||
    itemName === 'torch' ||
    itemName === 'shears' ||
    itemName === 'bucket' ||
    itemName === 'water_bucket' ||
    itemName === 'bundle' ||
    itemName === 'crafting_table' ||
    FOOD_ITEMS.has(itemName)
  );
}

/**
 * 构建安全寻路参数：
 * - 不乱搭方块 (allow1by1towers=false, scafoldingBlocks=[])
 * - allowClearFoliage=true 时仅允许清理挡路树叶/杂草/雪，保护玩家建筑
 */
export function buildSafeMovements(bot, { allowClearFoliage = false } = {}) {
  const movements = new Movements(bot);
  movements.allow1by1towers = false;
  movements.scafoldingBlocks = [];
  movements.allowParkour = true;
  movements.allowSprinting = true;

  if (!allowClearFoliage) {
    movements.canDig = false;
    return movements;
  }

  movements.canDig = true;
  movements.digCost = 4;
  const registry = bot.registry;
  if (registry?.blocksArray) {
    for (const b of registry.blocksArray) {
      const isFoliage =
        b.name.endsWith('_leaves') ||
        b.name === 'short_grass' ||
        b.name === 'tall_grass' ||
        b.name === 'fern' ||
        b.name === 'large_fern' ||
        b.name === 'snow' ||
        b.name === 'vine';
      if (!isFoliage) {
        movements.blocksCantBreak.add(b.id);
      }
    }
  }
  return movements;
}

async function gotoWithAbort(bot, goal, { allowClearFoliage = false, timeoutMs = 20000, signal } = {}) {
  checkAborted(signal);
  const movements = buildSafeMovements(bot, { allowClearFoliage });
  bot.pathfinder.setMovements(movements);

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    bot.pathfinder.setGoal(null);
  }, timeoutMs);

  const onAbort = () => bot.pathfinder.setGoal(null);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await bot.pathfinder.goto(goal);
  } catch (err) {
    if (timedOut) {
      throw new Error(`Pathfinding timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** 自动穿戴背包里最高等级的防具与副手盾牌 */
export async function equipBestArmor(bot) {
  const items = bot.inventory?.items() ?? [];
  const slots = [
    { suffix: '_helmet', dest: 'head', slotIdx: 5 },
    { suffix: '_chestplate', dest: 'torso', slotIdx: 6 },
    { suffix: '_leggings', dest: 'legs', slotIdx: 7 },
    { suffix: '_boots', dest: 'feet', slotIdx: 8 },
  ];

  const tierRank = (name) => {
    if (!name) return 99;
    if (name === 'turtle_helmet') return 3;
    const idx = ARMOR_TIERS.findIndex((t) => name.startsWith(`${t}_`));
    return idx === -1 ? 99 : idx;
  };

  let equippedAny = false;
  for (const s of slots) {
    const worn = bot.inventory.slots[s.slotIdx];
    const currentRank = tierRank(worn?.name);
    const candidates = items
      .filter((i) => i.name.endsWith(s.suffix) || (s.dest === 'head' && i.name === 'turtle_helmet'))
      .sort((a, b) => tierRank(a.name) - tierRank(b.name));

    if (candidates.length && tierRank(candidates[0].name) < currentRank) {
      try {
        await bot.equip(candidates[0], s.dest);
        equippedAny = true;
        console.log(`[Equip] 自动穿戴防具: ${candidates[0].name} -> ${s.dest}`);
      } catch {
        // ignore equip race
      }
    }
  }

  // 副手盾牌
  const offhand = bot.inventory.slots[45];
  if (!offhand || offhand.name !== 'shield') {
    const shield = items.find((i) => i.name === 'shield');
    if (shield) {
      try {
        await bot.equip(shield, 'off-hand');
        equippedAny = true;
        console.log('[Equip] 自动装备副手盾牌');
      } catch {
        // ignore
      }
    }
  }
  return equippedAny;
}

/** 装备背包中最佳近战武器（优先剑，其次斧） */
export async function equipBestWeapon(bot) {
  const items = bot.inventory?.items() ?? [];
  for (const suffix of ['_sword', '_axe']) {
    for (const tier of ARMOR_TIERS) {
      const weapon = items.find((i) => i.name === `${tier}${suffix}`);
      if (weapon) {
        try {
          await bot.equip(weapon, 'hand');
        } catch {
          // ignore
        }
        return weapon;
      }
    }
  }
  return null;
}

async function equipBestToolForBlock(bot, block) {
  const items = bot.inventory.items();
  const tiers = ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'];
  let suffix = null;
  if (block.name.includes('log') || block.name.includes('plank') || block.name.includes('wood')) {
    suffix = '_axe';
  } else if (block.name.includes('ore') || block.name.includes('stone') || block.name.includes('deepslate')) {
    suffix = '_pickaxe';
  } else if (block.name.includes('dirt') || block.name.includes('grass') || block.name.includes('sand') || block.name.includes('gravel')) {
    suffix = '_shovel';
  }
  if (!suffix) return;

  for (const tier of tiers) {
    const tool = items.find((i) => i.name === `${tier}${suffix}`);
    if (tool) {
      try {
        await bot.equip(tool, 'hand');
      } catch {
        // ignore
      }
      return;
    }
  }
}

function hasAdjacentHazard(bot, pos) {
  const dirs = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
  ];
  for (const [dx, dy, dz] of dirs) {
    const b = bot.blockAt(pos.offset(dx, dy, dz));
    if (b && (b.name === 'lava' || b.name === 'flowing_lava')) return true;
  }
  return false;
}

async function collectNearbyDrops(bot, originPos, signal) {
  await sleep(350);
  const drops = Object.values(bot.entities ?? {})
    .filter((e) => e.name === 'item' && e.position && e.position.distanceTo(originPos) <= 5)
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));

  for (const drop of drops.slice(0, 3)) {
    if (signal?.aborted) break;
    if (!bot.entities[drop.id]) continue;
    try {
      await gotoWithAbort(bot, new GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.8), {
        allowClearFoliage: true,
        timeoutMs: 5000,
        signal,
      });
    } catch {
      // ignore pickup path issues
    }
  }
}

/** 采集/砍树/挖矿宏（优先地面树干、防岩浆、自动避开不可达目标、顺手撸整根树干） */
export async function mineMacro(bot, { target = 'log', count = 4, maxDistance = 64, signal } = {}) {
  checkAborted(signal);
  const targetNames = new Set(resolveMineTargets(target));
  const isTreeTarget = [...targetNames].some((n) => n.endsWith('_log'));
  const desired = Math.max(1, Math.min(16, Number(count) || 4));
  const searchRadius = Math.max(32, Math.min(80, Number(maxDistance) || 64));

  const blockIds = [];
  for (const name of targetNames) {
    const def = bot.registry?.blocksByName?.[name];
    if (def) blockIds.push(def.id);
  }
  if (!blockIds.length) {
    console.log(`[Macro:mine] 未知目标方块: ${target}`);
    return { ok: false, reason: 'unknown_target', target, mined: 0 };
  }

  const failedKeys = new Set();
  let mined = 0;

  for (let attempt = 0; attempt < desired * 3 && mined < desired; attempt++) {
    checkAborted(signal);
    const botPos = bot.entity.position;
    const feet = botPos.floored();

    const candidates = bot.findBlocks({
      matching: blockIds,
      maxDistance: searchRadius,
      count: 48,
    });

    const usable = candidates.filter((p) => {
      if (failedKeys.has(`${p.x},${p.y},${p.z}`)) return false;
      // 严禁直挖自己脚底下
      if (p.x === feet.x && p.z === feet.z && p.y === feet.y - 1) return false;
      if (hasAdjacentHazard(bot, p)) return false;
      return true;
    });

    if (!usable.length) {
      console.log(`[Macro:mine] 附近 ${searchRadius} 格内没有更多可达的 ${target} (已采 ${mined}/${desired})`);
      break;
    }

    usable.sort((a, b) => {
      const dyA = Math.abs(a.y - botPos.y);
      const dyB = Math.abs(b.y - botPos.y);
      const scoreA = a.distanceTo(botPos) + (isTreeTarget ? dyA * 3.0 : dyA * 1.2);
      const scoreB = b.distanceTo(botPos) + (isTreeTarget ? dyB * 3.0 : dyB * 1.2);
      return scoreA - scoreB;
    });

    const pos = usable[0];
    const key = `${pos.x},${pos.y},${pos.z}`;
    const dist = botPos.distanceTo(pos);
    console.log(`[Macro:mine] 锁定目标 (${pos.x},${pos.y},${pos.z}) 距离=${dist.toFixed(1)} 格`);

    try {
      if (bot.entity.position.distanceTo(pos) > 3.8) {
        try {
          await gotoWithAbort(bot, new GoalNear(pos.x, pos.y, pos.z, 2), {
            allowClearFoliage: true,
            timeoutMs: 18000,
            signal,
          });
        } catch (pathErr) {
          if (signal?.aborted) throw pathErr;
          await gotoWithAbort(bot, new GoalLookAtBlock(pos, bot.world, { reach: 4 }), {
            allowClearFoliage: true,
            timeoutMs: 12000,
            signal,
          });
        }
      }

      const fresh = bot.blockAt(pos);
      if (!fresh || !targetNames.has(fresh.name) || hasAdjacentHazard(bot, pos)) {
        failedKeys.add(key);
        continue;
      }

      if (bot.entity.position.distanceTo(pos) > 4.6) {
        failedKeys.add(key);
        continue;
      }

      await equipBestToolForBlock(bot, fresh);
      await bot.lookAt(pos.offset(0.5, 0.5, 0.5), true);
      await bot.dig(fresh);
      mined += 1;
      console.log(`[Macro:mine] 已挖掘 ${fresh.name} (${mined}/${desired})`);

      if (isTreeTarget && mined < desired) {
        for (let dy = 1; dy <= 4 && mined < desired; dy++) {
          checkAborted(signal);
          const upPos = pos.offset(0, dy, 0);
          const upBlock = bot.blockAt(upPos);
          if (!upBlock || !targetNames.has(upBlock.name)) break;
          if (bot.entity.position.offset(0, 1.6, 0).distanceTo(upPos.offset(0.5, 0.5, 0.5)) > 4.5) break;
          await equipBestToolForBlock(bot, upBlock);
          await bot.lookAt(upPos.offset(0.5, 0.5, 0.5), true);
          await bot.dig(upBlock);
          mined += 1;
          console.log(`[Macro:mine] 顺手砍树干 ${upBlock.name} (${mined}/${desired})`);
        }
      }

      await collectNearbyDrops(bot, pos, signal);
    } catch (err) {
      if (err.name === 'AbortError' || signal?.aborted) throw err;
      failedKeys.add(key);
      console.log(`[Macro:mine] 跳过不可达目标 (${pos.x},${pos.y},${pos.z}):`, err.message);
    }
  }

  console.log(`[Macro:mine] 完成挖掘 ${target}: ${mined}/${desired}`);
  return { ok: mined > 0, target, mined, reason: mined > 0 ? 'ok' : 'none_reachable' };
}

/** 自动将背包里的任意种类原木手搓成木板 */
async function ensurePlanks(bot, mcData, minCount) {
  let current = countInventoryItems(bot, (i) => i.name.endsWith('_planks'));
  if (current >= minCount) return true;

  for (const [logName, planksName] of Object.entries(LOG_TO_PLANKS)) {
    const logCount = countInventoryItems(bot, (i) => i.name === logName);
    if (logCount <= 0) continue;
    const planksDef = mcData.itemsByName[planksName];
    if (!planksDef) continue;
    const recipes = bot.recipesFor(planksDef.id, null, 1, null);
    if (!recipes.length) continue;

    const neededBatches = Math.min(logCount, Math.ceil((minCount - current) / 4));
    if (neededBatches > 0) {
      await bot.craft(recipes[0], neededBatches, null);
      console.log(`[Macro:craft] 自动将 ${logName} 合成 ${planksName} x${neededBatches * 4}`);
      current = countInventoryItems(bot, (i) => i.name.endsWith('_planks'));
      if (current >= minCount) return true;
    }
  }
  return current >= minCount;
}

/** 自动确保拥有至少 minCount 根木棍 */
async function ensureSticks(bot, mcData, minCount) {
  let current = countInventoryItems(bot, (i) => i.name === 'stick');
  if (current >= minCount) return true;

  await ensurePlanks(bot, mcData, 2);
  const stickDef = mcData.itemsByName.stick;
  if (!stickDef) return false;
  const recipes = bot.recipesFor(stickDef.id, null, 1, null);
  if (!recipes.length) return false;

  const batches = Math.ceil((minCount - current) / 4);
  await bot.craft(recipes[0], batches, null);
  console.log(`[Macro:craft] 自动合成木棍 x${batches * 4}`);
  return countInventoryItems(bot, (i) => i.name === 'stick') >= minCount;
}

/** 安全放置一个方块（工作台/熔炉/火把等）在 Bot 脚边 1~2 格的平坦地面上 */
async function placeUtilityBlockNearBot(bot, itemName, signal) {
  const item = bot.inventory.items().find((i) => i.name === itemName);
  if (!item) return null;

  const feet = bot.entity.position.floored();
  const offsets = [
    [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    [1, 0, 1], [1, 0, -1], [-1, 0, 1], [-1, 0, -1],
    [2, 0, 0], [-2, 0, 0], [0, 0, 2], [0, 0, -2],
    [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1],
  ];

  for (const [dx, dy, dz] of offsets) {
    checkAborted(signal);
    const placePos = feet.offset(dx, dy, dz);
    const space = bot.blockAt(placePos);
    const below = bot.blockAt(placePos.offset(0, -1, 0));
    if (!space || (space.name !== 'air' && space.name !== 'cave_air' && space.name !== 'short_grass')) continue;
    if (!below || below.boundingBox !== 'block') continue;

    try {
      await bot.equip(item, 'hand');
      await bot.lookAt(below.position.offset(0.5, 1.0, 0.5), true);
      await bot.placeBlock(below, new Vec3(0, 1, 0));
      await sleep(250);
      const placed = bot.blockAt(placePos);
      if (placed && placed.name === itemName) {
        console.log(`[Macro:place] 已放置 ${itemName} 于 (${placePos.x},${placePos.y},${placePos.z})`);
        return placed;
      }
    } catch {
      // try next offset
    }
  }
  return null;
}

/** 寻找附近工作台；若没有则自动合成并安全放置在脚边平地上 */
async function ensureCraftingTable(bot, mcData, signal) {
  const tableId = bot.registry?.blocksByName?.crafting_table?.id;
  const tableBlock = tableId ? bot.findBlock({ matching: tableId, maxDistance: 24 }) : null;

  if (tableBlock) {
    if (bot.entity.position.distanceTo(tableBlock.position) > 3.5) {
      await gotoWithAbort(
        bot,
        new GoalNear(tableBlock.position.x, tableBlock.position.y, tableBlock.position.z, 2),
        { allowClearFoliage: true, signal }
      );
    }
    return bot.blockAt(tableBlock.position);
  }

  let tableItem = bot.inventory.items().find((i) => i.name === 'crafting_table');
  if (!tableItem) {
    const okPlanks = await ensurePlanks(bot, mcData, 4);
    if (!okPlanks) return null;
    const tableDef = mcData.itemsByName.crafting_table;
    const recipes = tableDef ? bot.recipesFor(tableDef.id, null, 1, null) : [];
    if (!recipes.length) return null;
    await bot.craft(recipes[0], 1, null);
    console.log('[Macro:craft] 附近无工作台，已自动手搓 1 个工作台');
  }

  return await placeUtilityBlockNearBot(bot, 'crafting_table', signal);
}

/** 常见 1.21 道具与基础工具配方材料清单（用于自动从共享箱子借取缺失材料） */
const SHARED_CHEST_RECIPE_NEEDS = {
  bundle: { leather: 1, string: 1 },
  shield: { iron_ingot: 1, planks: 6 },
  campfire: { stick: 3, coal: 1, log: 3 },
  smoker: { furnace: 1, log: 4 },
  lightning_rod: { copper_ingot: 3 },
  brush: { feather: 1, copper_ingot: 1, stick: 1 },
  spyglass: { amethyst_shard: 1, copper_ingot: 2 },
  crafter: { iron_ingot: 5, crafting_table: 1, redstone: 2, dropper: 1 },
  fishing_rod: { stick: 3, string: 2 },
  wooden_pickaxe: { planks: 3, stick: 2 },
  stone_pickaxe: { cobblestone: 3, stick: 2 },
  iron_pickaxe: { iron_ingot: 3, stick: 2 },
  stone_axe: { cobblestone: 3, stick: 2 },
  iron_axe: { iron_ingot: 3, stick: 2 },
  stone_sword: { cobblestone: 2, stick: 1 },
  iron_sword: { iron_ingot: 2, stick: 1 },
  furnace: { cobblestone: 8 },
  torch: { coal: 1, stick: 1 },
};

function summarizeContainer(container) {
  const summary = {};
  try {
    for (const item of container.containerItems()) {
      summary[item.name] = (summary[item.name] || 0) + item.count;
    }
  } catch {
    // ignore
  }
  return summary;
}

function findNearbyChestBlocks(bot, radius = 24) {
  const chestIds = ['chest', 'barrel']
    .map((n) => bot.registry?.blocksByName?.[n]?.id)
    .filter((id) => id !== undefined);
  if (!chestIds.length) return [];
  const positions = bot.findBlocks({ matching: chestIds, maxDistance: radius, count: 10 });
  const origin = bot.entity.position;
  positions.sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin));
  return positions.map((p) => bot.blockAt(p)).filter(Boolean);
}

/** 从共享箱子取出指定材料或物品（支持 'log' / 'planks' / 'coal' 等通配名） */
export async function withdrawMacro(bot, { item, count = 1, radius = 28, baseState, signal } = {}) {
  checkAborted(signal);
  const key = resolveItemName(item);
  const desired = Math.max(1, Math.min(64, Number(count) || 1));
  const chests = findNearbyChestBlocks(bot, radius);
  if (!chests.length) {
    return { ok: false, reason: 'no_chest', item: key, withdrawn: 0 };
  }

  const matcher = (name) => {
    if (key === 'log') return name.endsWith('_log');
    if (key === 'planks') return name.endsWith('_planks');
    if (key === 'coal') return name === 'coal' || name === 'charcoal';
    return name === key;
  };

  let withdrawn = 0;
  for (const chestBlock of chests) {
    checkAborted(signal);
    if (withdrawn >= desired) break;

    if (bot.entity.position.distanceTo(chestBlock.position) > 3.5) {
      try {
        await gotoWithAbort(
          bot,
          new GoalNear(chestBlock.position.x, chestBlock.position.y, chestBlock.position.z, 2),
          { allowClearFoliage: true, signal }
        );
      } catch {
        continue;
      }
    }

    const container = await bot.openContainer(chestBlock);
    try {
      const candidates = container.containerItems().filter((i) => matcher(i.name));
      for (const c of candidates) {
        if (withdrawn >= desired) break;
        const take = Math.min(c.count, desired - withdrawn);
        if (take > 0) {
          await container.withdraw(c.type, null, take);
          withdrawn += take;
          console.log(`[Macro:withdraw] 从共享箱子借取 ${c.name} x${take}`);
        }
      }
      baseState?.upsertSharedChest(chestBlock.position, summarizeContainer(container));
    } catch (err) {
      console.log('[Macro:withdraw] 取物跳过:', err.message);
    } finally {
      try {
        container.close();
      } catch {
        // ignore
      }
    }
  }

  return { ok: withdrawn > 0, item: key, withdrawn };
}

/** 若背包缺少合成材料，自动去附近共享箱子借取缺失的原料 */
async function pullMissingIngredientsFromChests(bot, itemName, qty, baseState, signal) {
  const recipeNeeds = SHARED_CHEST_RECIPE_NEEDS[itemName];
  if (!recipeNeeds) return;

  for (const [ing, perUnit] of Object.entries(recipeNeeds)) {
    const neededTotal = perUnit * qty;
    let have = 0;
    if (ing === 'planks') {
      have =
        countInventoryItems(bot, (i) => i.name.endsWith('_planks')) +
        countInventoryItems(bot, (i) => i.name.endsWith('_log')) * 4;
    } else if (ing === 'log') {
      have = countInventoryItems(bot, (i) => i.name.endsWith('_log'));
    } else if (ing === 'coal') {
      have = countInventoryItems(bot, (i) => i.name === 'coal' || i.name === 'charcoal');
    } else {
      have = countInventoryItems(bot, (i) => i.name === ing);
    }

    if (have < neededTotal) {
      const shortage = neededTotal - have;
      await withdrawMacro(bot, { item: ing, count: shortage, radius: 24, baseState, signal });
      // 如果缺木板而箱子里只有原木，再尝试借原木
      if (ing === 'planks') {
        const afterHave =
          countInventoryItems(bot, (i) => i.name.endsWith('_planks')) +
          countInventoryItems(bot, (i) => i.name.endsWith('_log')) * 4;
        if (afterHave < neededTotal) {
          await withdrawMacro(bot, {
            item: 'log',
            count: Math.ceil((neededTotal - afterHave) / 4),
            radius: 24,
            baseState,
            signal,
          });
        }
      }
    }
  }
}

/** 合成宏：支持自动从共享箱子借原料、任意木种转木板、自动补木棍/木板、自动寻找或合成放置工作台 */
export async function craftMacro(bot, { item, count = 1, baseState, signal } = {}) {
  checkAborted(signal);
  const mcData = minecraftData(bot.version);
  let itemName = resolveItemName(item);

  if (itemName === 'oak_planks' && countInventoryItems(bot, (i) => i.name === 'oak_log') === 0) {
    for (const [logName, planksName] of Object.entries(LOG_TO_PLANKS)) {
      if (countInventoryItems(bot, (i) => i.name === logName) > 0) {
        itemName = planksName;
        break;
      }
    }
  }

  const itemDef = mcData.itemsByName[itemName];
  if (!itemDef) {
    console.log(`[Macro:craft] 未知物品名称: ${itemName}`);
    return { ok: false, reason: 'unknown_item', item: itemName };
  }

  const qty = Math.max(1, Math.min(32, Number(count) || 1));

  // 先检查是否需要从共享箱子借取缺失原料（如皮革/线/铁锭/铜锭/圆石）
  try {
    await pullMissingIngredientsFromChests(bot, itemName, qty, baseState, signal);
  } catch (err) {
    console.log(`[Macro:craft] 从共享箱子借原料跳过:`, err.message);
  }

  try {
    if (itemName === 'stick') {
      await ensurePlanks(bot, mcData, Math.ceil(qty / 2));
    } else if (itemName === 'crafting_table') {
      await ensurePlanks(bot, mcData, 4 * qty);
    } else if (itemName === 'chest') {
      await ensurePlanks(bot, mcData, 8 * qty);
    } else if (itemName === 'shield') {
      await ensurePlanks(bot, mcData, 6 * qty);
    } else if (itemName === 'campfire') {
      await ensureSticks(bot, mcData, 3 * qty);
    } else if (itemName === 'brush') {
      await ensureSticks(bot, mcData, qty);
    } else if (itemName === 'torch') {
      await ensureSticks(bot, mcData, qty);
    } else if (
      itemName.endsWith('_pickaxe') ||
      itemName.endsWith('_axe') ||
      itemName.endsWith('_shovel') ||
      itemName.endsWith('_hoe') ||
      itemName.endsWith('_sword')
    ) {
      const needSticks = itemName.endsWith('_sword') ? qty : 2 * qty;
      await ensureSticks(bot, mcData, needSticks);
      if (itemName.startsWith('wooden_')) {
        await ensurePlanks(bot, mcData, 3 * qty);
      }
    } else if (itemName === 'fishing_rod') {
      await ensureSticks(bot, mcData, 3 * qty);
    }
  } catch (prepErr) {
    console.log(`[Macro:craft] 自动准备前置材料跳过 (${itemName}):`, prepErr.message);
  }

  let recipes = bot.recipesFor(itemDef.id, null, 1, null);
  let craftingTable = null;

  if (!recipes.length) {
    craftingTable = await ensureCraftingTable(bot, mcData, signal);
    if (craftingTable) {
      recipes = bot.recipesFor(itemDef.id, null, 1, craftingTable);
    }
  }

  if (!recipes.length) {
    console.log(`[Macro:craft] 材料不足或缺少工作台，无法合成: ${itemName}`);
    return { ok: false, reason: 'missing_materials_or_table', item: itemName };
  }

  try {
    await bot.craft(recipes[0], qty, craftingTable);
    console.log(`[Macro:craft] 成功合成 ${itemName} x${qty}`);
    await equipBestArmor(bot);
    return { ok: true, item: itemName, count: qty };
  } catch (err) {
    console.log(`[Macro:craft] 合成失败 (${itemName}):`, err.message);
    return { ok: false, reason: err.message, item: itemName };
  }
}

/** 熔炼/烤肉宏：自动寻找或合成并放置熔炉，放入燃料与矿石/生肉并取回成品 */
export async function smeltMacro(bot, { item, count = 4, signal } = {}) {
  checkAborted(signal);
  let targetName = item ? resolveItemName(item) : null;
  let inputItem = targetName
    ? bot.inventory.items().find((i) => i.name === targetName)
    : null;

  if (!inputItem) {
    for (const candidate of SMELTABLE_PRIORITY) {
      const found = bot.inventory.items().find((i) => i.name === candidate);
      if (found) {
        inputItem = found;
        targetName = found.name;
        break;
      }
    }
  }
  if (!inputItem) {
    console.log('[Macro:smelt] 背包里没有可烧炼的矿石或生食');
    return { ok: false, reason: 'nothing_to_smelt' };
  }

  const fuelItem = FUEL_PRIORITY
    .map((name) => bot.inventory.items().find((i) => i.name === name))
    .find(Boolean);
  if (!fuelItem) {
    console.log('[Macro:smelt] 背包里缺少煤炭/木炭/木板等燃料');
    return { ok: false, reason: 'no_fuel' };
  }

  const furnaceNames = new Set(['furnace', 'blast_furnace', 'smoker']);
  const furnaceIds = [...furnaceNames]
    .map((n) => bot.registry?.blocksByName?.[n]?.id)
    .filter((id) => id !== undefined);
  let furnaceBlock = furnaceIds.length
    ? bot.findBlock({ matching: furnaceIds, maxDistance: 24 })
    : null;

  if (!furnaceBlock) {
    if (!bot.inventory.items().some((i) => i.name === 'furnace')) {
      const crafted = await craftMacro(bot, { item: 'furnace', count: 1, signal });
      if (!crafted.ok) return { ok: false, reason: 'no_furnace' };
    }
    furnaceBlock = await placeUtilityBlockNearBot(bot, 'furnace', signal);
    if (!furnaceBlock) return { ok: false, reason: 'cannot_place_furnace' };
  } else if (bot.entity.position.distanceTo(furnaceBlock.position) > 3.5) {
    await gotoWithAbort(
      bot,
      new GoalNear(furnaceBlock.position.x, furnaceBlock.position.y, furnaceBlock.position.z, 2),
      { allowClearFoliage: true, signal }
    );
  }

  const qty = Math.min(inputItem.count, Math.max(1, Math.min(8, Number(count) || 4)));
  const fuelNeeded = Math.min(fuelItem.count, Math.max(1, Math.ceil(qty / 4)));

  const furnace = await bot.openFurnace(furnaceBlock);
  try {
    await furnace.putFuel(fuelItem.type, null, fuelNeeded);
    await furnace.putInput(inputItem.type, null, qty);
    console.log(`[Macro:smelt] 已放入熔炉: ${inputItem.name} x${qty}，燃料 ${fuelItem.name} x${fuelNeeded}`);

    const maxWaitMs = Math.min(45000, qty * 11000);
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      checkAborted(signal);
      await sleep(1500);
      const out = furnace.outputItem();
      if (out && out.count >= qty) break;
      if (!furnace.inputItem()) break;
    }

    const outItem = furnace.outputItem();
    let taken = 0;
    if (outItem) {
      taken = outItem.count;
      await furnace.takeOutput();
      console.log(`[Macro:smelt] 取出成品: ${outItem.name} x${taken}`);
    }
    return { ok: true, input: inputItem.name, output: outItem?.name || 'smelting', count: taken || qty };
  } finally {
    try {
      furnace.close();
    } catch {
      // ignore
    }
  }
}

/** 存箱子宏：将采集到的多余矿石/原木/作物/鱼获存入附近共享箱子或木桶，并刷新共享箱子库存记录 */
export async function depositMacro(bot, { radius = 24, baseState, signal } = {}) {
  checkAborted(signal);
  const chests = findNearbyChestBlocks(bot, radius);

  if (!chests.length) {
    console.log(`[Macro:store] 附近 ${radius} 格没有找到共享箱子或木桶`);
    return { ok: false, reason: 'no_chest', deposited: 0 };
  }

  let depositedTypes = 0;
  let depositedTotal = 0;

  for (const chestBlock of chests.slice(0, 3)) {
    checkAborted(signal);
    if (bot.entity.position.distanceTo(chestBlock.position) > 3.5) {
      try {
        await gotoWithAbort(
          bot,
          new GoalNear(chestBlock.position.x, chestBlock.position.y, chestBlock.position.z, 2),
          { allowClearFoliage: true, signal }
        );
      } catch {
        continue;
      }
    }

    const container = await bot.openContainer(chestBlock);
    let keptDirt = false;
    let chestFull = false;
    try {
      for (const item of bot.inventory.items()) {
        checkAborted(signal);
        if (isEssentialBotItem(item.name)) continue;
        if (item.name === 'dirt' && !keptDirt) {
          keptDirt = true;
          continue;
        }
        try {
          await container.deposit(item.type, null, item.count);
          depositedTypes += 1;
          depositedTotal += item.count;
        } catch {
          chestFull = true;
          break;
        }
      }
      baseState?.upsertSharedChest(chestBlock.position, summarizeContainer(container));
    } finally {
      try {
        container.close();
      } catch {
        // ignore
      }
    }
    if (!chestFull) break;
  }

  console.log(`[Macro:store] 已存入共享箱子 ${depositedTypes} 类共 ${depositedTotal} 件物品`);
  return { ok: depositedTotal > 0, depositedTypes, deposited: depositedTotal };
}

/** 自主设置家 (/sethome) 并持久化记录基地坐标 */
export async function sethomeMacro(bot, { baseState } = {}) {
  if (!bot.entity?.position) return { ok: false, reason: 'no_pos' };
  bot.chat('/sethome');
  baseState?.setHome(bot.entity.position);
  const p = bot.entity.position.floored();
  console.log(`[Macro:sethome] 已在 (${p.x},${p.y},${p.z}) 设置 /sethome`);
  return { ok: true, pos: [p.x, p.y, p.z] };
}

/** 自主传送回家 (/home) */
export async function goHomeMacro(bot, { baseState } = {}) {
  if (!baseState?.getHome()) {
    console.log('[Macro:home] 尚未设置 /sethome');
    return { ok: false, reason: 'no_home_set' };
  }
  bot.chat('/home');
  await sleep(1200);
  console.log('[Macro:home] 已执行 /home 返回基地');
  return { ok: true, home: baseState.getHome() };
}

/** 自主返回上一个位置 (/back) */
export async function goBackMacro(bot) {
  bot.chat('/back');
  await sleep(1200);
  console.log('[Macro:back] 已执行 /back 返回上一处位置');
  return { ok: true };
}

/** 插火把照明宏：背包没火把时会先尝试用煤+木棍现搓 */
export async function placeTorchMacro(bot, { signal } = {}) {
  checkAborted(signal);
  if (!bot.inventory.items().some((i) => i.name === 'torch')) {
    await craftMacro(bot, { item: 'torch', count: 1, signal });
  }
  const placed = await placeUtilityBlockNearBot(bot, 'torch', signal);
  if (!placed) {
    console.log('[Macro:torch] 背包无火把或脚边找不到合适位置');
    return { ok: false, reason: 'no_torch_or_spot' };
  }
  return { ok: true };
}

/** 找附近空床睡觉宏 */
export async function sleepMacro(bot, { radius = 20, signal } = {}) {
  checkAborted(signal);
  const bedBlock = bot.findBlock({
    matching: (b) => b.name.endsWith('_bed'),
    maxDistance: radius,
  });
  if (!bedBlock) {
    console.log(`[Macro:sleep] 附近 ${radius} 格没有找到床`);
    return { ok: false, reason: 'no_bed' };
  }

  if (bot.entity.position.distanceTo(bedBlock.position) > 3.0) {
    await gotoWithAbort(
      bot,
      new GoalNear(bedBlock.position.x, bedBlock.position.y, bedBlock.position.z, 2),
      { allowClearFoliage: true, signal }
    );
  }
  try {
    await bot.sleep(bedBlock);
    console.log('[Macro:sleep] 已躺上床准备睡觉');
    return { ok: true };
  } catch (err) {
    console.log('[Macro:sleep] 当前无法睡觉:', err.message);
    return { ok: false, reason: err.message };
  }
}

/** 主动防御/护卫打怪宏（严禁近战贴脸苦力怕；低血量自动停止撤退） */
export async function defendNearbyHostiles(bot, { maxRange = 10, protectPlayer, signal } = {}) {
  checkAborted(signal);
  if ((bot.health ?? 20) < 9) {
    fleeMacro(bot, 12);
    return { ok: false, reason: 'low_health' };
  }

  const anchor = (protectPlayer && bot.players[protectPlayer]?.entity?.position) || bot.entity.position;
  const hostiles = Object.values(bot.entities ?? {})
    .filter((e) => e !== bot.entity && e.position && MELEE_HOSTILES.has(e.name) && e.position.distanceTo(anchor) <= maxRange)
    .sort((a, b) => a.position.distanceTo(anchor) - b.position.distanceTo(anchor));

  if (!hostiles.length) {
    return { ok: false, reason: 'no_hostiles' };
  }

  await equipBestArmor(bot);
  await equipBestWeapon(bot);

  const target = hostiles[0];
  console.log(`[Macro:combat] 主动迎击 ${target.name} (距离=${target.position.distanceTo(bot.entity.position).toFixed(1)} 格)`);

  if (!bot.pvp) {
    return { ok: false, reason: 'pvp_plugin_not_loaded' };
  }

  const onAbort = () => {
    try {
      bot.pvp.stop();
    } catch {
      // ignore
    }
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    bot.pvp.attack(target);
    const start = Date.now();
    while (Date.now() - start < 15000) {
      checkAborted(signal);
      if (!bot.entities[target.id]) break;
      if ((bot.health ?? 20) < 8) {
        bot.pvp.stop();
        fleeMacro(bot, 12);
        return { ok: false, reason: 'retreated_low_hp' };
      }
      // 突然有苦力怕靠近 5 格内立刻停战撤退
      const closeCreeper = Object.values(bot.entities ?? {}).find(
        (e) => e.name === 'creeper' && e.position && e.position.distanceTo(bot.entity.position) <= 5.5
      );
      if (closeCreeper) {
        bot.pvp.stop();
        fleeMacro(bot, 14);
        return { ok: false, reason: 'retreated_creeper' };
      }
      await sleep(300);
    }
    return { ok: true, target: target.name };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      bot.pvp.stop();
    } catch {
      // ignore
    }
  }
}

/** 递交物品宏：支持单品名或 "all"/"材料" 批量把多余资源丢给玩家 */
export async function giveMacro(bot, { item, count = 1, player, signal } = {}) {
  checkAborted(signal);
  const raw = String(item || '').trim().toLowerCase();
  const isGiveAll = raw === 'all' || raw === 'all_resources' || raw === '材料' || raw === '资源' || raw === '东西';

  let targetEntity = player ? bot.players[player]?.entity : null;
  if (!targetEntity) {
    const anyPlayer = Object.values(bot.players).find(
      (p) => p.username !== bot.username && p.entity
    );
    targetEntity = anyPlayer?.entity ?? null;
  }

  if (!targetEntity) {
    console.log('[Macro:give] 附近看不到目标玩家');
    return { ok: false, reason: 'player_not_visible', item: raw };
  }

  if (bot.entity.position.distanceTo(targetEntity.position) > 3.5) {
    await gotoWithAbort(
      bot,
      new GoalNear(targetEntity.position.x, targetEntity.position.y, targetEntity.position.z, 2),
      { allowClearFoliage: true, signal }
    );
  }
  await bot.lookAt(targetEntity.position.offset(0, 1.4, 0), true);

  if (isGiveAll) {
    let tossed = 0;
    for (const invItem of bot.inventory.items()) {
      checkAborted(signal);
      if (isEssentialBotItem(invItem.name)) continue;
      await bot.toss(invItem.type, null, invItem.count);
      tossed += invItem.count;
      await sleep(120);
    }
    console.log(`[Macro:give] 已批量递交多余资源共 ${tossed} 个`);
    return { ok: tossed > 0, item: 'resources', count: tossed };
  }

  const itemName = resolveItemName(item);
  const invItem = bot.inventory.items().find(
    (i) => i.name === itemName || i.name.includes(itemName)
  );
  if (!invItem) {
    console.log(`[Macro:give] 背包里没有 ${itemName}`);
    return { ok: false, reason: 'item_not_in_inventory', item: itemName };
  }

  const giveCount = Math.min(invItem.count, Math.max(1, Number(count) || 1));
  await bot.toss(invItem.type, null, giveCount);
  console.log(`[Macro:give] 已递交 ${invItem.name} x${giveCount}`);
  return { ok: true, item: invItem.name, count: giveCount };
}

/** 寻路宏：前往坐标或指定玩家 */
export async function gotoMacro(bot, { x, y, z, player, range = 2, signal } = {}) {
  checkAborted(signal);
  let targetPos = null;
  if (player && bot.players[player]?.entity) {
    targetPos = bot.players[player].entity.position;
  } else if (Number.isFinite(Number(x)) && Number.isFinite(Number(z))) {
    const ny = Number.isFinite(Number(y)) ? Number(y) : bot.entity.position.y;
    targetPos = new Vec3(Number(x), ny, Number(z));
  }

  if (!targetPos) {
    return { ok: false, reason: 'invalid_target' };
  }

  await gotoWithAbort(bot, new GoalNear(targetPos.x, targetPos.y, targetPos.z, range), {
    allowClearFoliage: true,
    signal,
  });
  return { ok: true, pos: [Math.round(targetPos.x), Math.round(targetPos.y), Math.round(targetPos.z)] };
}

/** 跟随玩家宏 */
export function followMacro(bot, username, range = 2) {
  const target = bot.players[username]?.entity;
  if (!target) return false;
  const movements = buildSafeMovements(bot, { allowClearFoliage: true });
  bot.pathfinder.setMovements(movements);
  bot.pathfinder.setGoal(new GoalFollow(target, range), true);
  return true;
}

/** 遇险脱离宏：背离最近敌对生物撤离 */
export function fleeMacro(bot, distance = 12) {
  const pos = bot.entity.position;
  const hostiles = Object.values(bot.entities ?? {})
    .filter((e) => e !== bot.entity && e.position && (e.type === 'hostile' || e.name === 'creeper'))
    .sort((a, b) => a.position.distanceTo(pos) - b.position.distanceTo(pos));

  let dx = distance;
  let dz = distance;
  if (hostiles.length > 0) {
    const h = hostiles[0].position;
    const vx = pos.x - h.x;
    const vz = pos.z - h.z;
    const len = Math.hypot(vx, vz) || 1;
    dx = (vx / len) * distance;
    dz = (vz / len) * distance;
  }

  const movements = buildSafeMovements(bot, { allowClearFoliage: false });
  bot.pathfinder.setMovements(movements);
  bot.pathfinder.setGoal(new GoalNear(pos.x + dx, pos.y, pos.z + dz, 2));
}
