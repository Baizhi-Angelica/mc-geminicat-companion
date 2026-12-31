/**
 * 常用生存宏动作模块（全面增强版）：
 * mine（砍树/挖矿，防岩浆/防卡死）、craft（任意木种+自动工作台）、smelt（烧矿/烤肉）、
 * deposit（自动存箱子留工具食物）、placeTorch（自动插火把）、sleep（找床睡觉）、
 * give（定向或批量递交资源）、goto、follow、flee、equipBestArmor、defendNearbyHostiles
 */
import { isDeepStrictEqual } from 'node:util';
import { isSpawner, protectSpawners, requestReunion, safeReunionTarget } from './companionSafety.js';
import { combatDigLocked, combatLanding, combatRange, inTacticalCombat, pursuitRange, rankThreats, runTacticalCombat } from './tacticalCombat.js';
import { extractMillItemTag } from './millenaireItemTag.js';
import { isEntityGliding } from './gliding.js';
import { hasFireResistanceEffect } from './netherSurvival.js';
import { resolvePlayerTarget } from './playerTarget.js';
import pathfinderPkg from 'mineflayer-pathfinder';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import {
  isProtectedPersonalGear,
  isBuildingWand,
  hasBuildTag,
  isPersonalOpTagged,
  ensurePersonalToolForSuffix,
} from './opKitManager.js';
import { recursiveCraft } from './recursiveCraft.js';
import { safeCraft, findCraftableRecipe } from './safeCraft.js';
import { classifyItemCategory, sharedContainers, extractChestBlockOpts, normalizeChestPair, posKey, chestSyncTime, CHEST_CONTENT_STALE_MS, sharedContainerIds } from './baseState.js';

const { Movements, goals } = pathfinderPkg;
const { GoalBlock, GoalCompositeAny, GoalFollow, GoalGetToBlock, GoalNear, GoalXZ } = goals;

function resolveEnchantName(rawIdOrName, registry = null) {
  if (rawIdOrName === null || rawIdOrName === undefined) return '';
  if (typeof rawIdOrName === 'number' && Number.isFinite(rawIdOrName)) {
    const fromReg = registry?.enchantments?.[rawIdOrName]?.name;
    return fromReg ? String(fromReg).replace(/^minecraft:/, '') : String(rawIdOrName);
  }
  const str = String(rawIdOrName).trim();
  if (!str) return '';
  if (/^\d+$/.test(str)) {
    const fromReg = registry?.enchantments?.[Number(str)]?.name;
    if (fromReg) return String(fromReg).replace(/^minecraft:/, '');
  }
  return str.replace(/^minecraft:/, '');
}

function collectEnchantsFromSource(source, registry, out) {
  if (!source) return;
  if (Array.isArray(source)) {
    for (const entry of source) {
      if (!entry || typeof entry !== 'object') continue;
      const rawName = entry.name ?? entry.id ?? entry.enchantment;
      const name = resolveEnchantName(rawName, registry);
      const lvl = Number(entry.lvl ?? entry.level ?? 1);
      if (name && Number.isFinite(lvl) && lvl > 0) {
        out.push({ name, lvl });
      }
    }
    return;
  }
  if (source instanceof Map) {
    for (const [k, v] of source.entries()) {
      const name = resolveEnchantName(k, registry);
      const lvl = Number(typeof v === 'object' && v !== null ? (v.lvl ?? v.level) : v);
      if (name && Number.isFinite(lvl) && lvl > 0) {
        out.push({ name, lvl });
      }
    }
    return;
  }
  if (typeof source === 'object') {
    let handledStructured = false;
    if (Array.isArray(source.enchantments)) {
      collectEnchantsFromSource(source.enchantments, registry, out);
      handledStructured = true;
    }
    if (source.levels && typeof source.levels === 'object') {
      collectEnchantsFromSource(source.levels, registry, out);
      handledStructured = true;
    }
    if (handledStructured) return;

    for (const [k, v] of Object.entries(source)) {
      if (k === 'showTooltip' || k === 'show_in_tooltip') continue;
      if (typeof v === 'boolean' || v === null || v === undefined) continue;
      const lvl = Number(typeof v === 'object' ? (v.lvl ?? v.level) : v);
      if (!Number.isFinite(lvl) || lvl <= 0) continue;
      const name = resolveEnchantName(k, registry);
      if (name) {
        out.push({ name, lvl });
      }
    }
  }
}

/** 兼容 MC 1.21.11 Data Component 附魔结构，始终返回标准可迭代数组 [{ name, lvl }] */
export function normalizeItemEnchants(item, registry = null) {
  if (!item || typeof item !== 'object') return [];
  const out = [];

  let rawEnchants = null;
  try {
    rawEnchants = item.enchants;
  } catch {
    rawEnchants = null;
  }
  if (rawEnchants) {
    collectEnchantsFromSource(rawEnchants, registry, out);
  }

  if (out.length === 0) {
    try {
      const compData = item.componentMap?.get?.('enchantments')?.data;
      if (compData) collectEnchantsFromSource(compData, registry, out);
    } catch {
      // ignore
    }
  }

  if (out.length === 0 && Array.isArray(item.components)) {
    for (const comp of item.components) {
      const type = comp?.type;
      if (type === 'enchantments' || type === 'stored_enchantments') {
        collectEnchantsFromSource(comp?.data, registry, out);
      }
    }
  }

  return out;
}

/** 幂等修补 mineflayer bot.digTime，防止 MC 1.21.11 非数组 enchantments 导致 TypeError 与监听器泄漏 */
export function patchBotDigTimeFor121(bot) {
  if (!bot || (bot._digTimePatched121 && bot.digTime?._isPatched121)) {
    return bot;
  }
  const origDigTime = typeof bot.digTime === 'function' ? bot.digTime.bind(bot) : null;

  function patchedDigTime121(block) {
    if (!block || typeof block.digTime !== 'function') {
      return origDigTime ? origDigTime(block) : 0;
    }

    const heldItem = bot.heldItem || null;
    const type = heldItem ? heldItem.type : null;
    let enchantments = normalizeItemEnchants(heldItem, bot.registry);

    const headSlot = typeof bot.getEquipmentDestSlot === 'function' ? bot.getEquipmentDestSlot('head') : 5;
    const helmet = bot.inventory?.slots?.[headSlot ?? 5] || null;
    if (helmet) {
      enchantments = enchantments.concat(normalizeItemEnchants(helmet, bot.registry));
    }

    const creative = bot.game?.gameMode === 'creative';
    const eyeBlockName = typeof bot._getBlockAtEyeLevel === 'function' ? bot._getBlockAtEyeLevel()?.name : null;
    const inWater = eyeBlockName
      ? eyeBlockName === 'water' || eyeBlockName === 'flowing_water'
      : Boolean(bot.entity?.isInWater);
    const notOnGround = !bot.entity?.onGround;
    const effects = bot.entity?.effects || {};

    try {
      return block.digTime(type, creative, inWater, notOnGround, enchantments, effects);
    } catch {
      try {
        if (origDigTime) return origDigTime(block);
      } catch {
        // fallback to empty enchantments
      }
      return block.digTime(type, creative, inWater, notOnGround, [], effects);
    }
  }

  patchedDigTime121._isPatched121 = true;
  bot.digTime = patchedDigTime121;
  bot._digTimePatched121 = true;
  return bot;
}

const EXPOSED_AIR_BLOCKS = new Set([
  'air', 'cave_air', 'void_air', 'water', 'flowing_water',
  'short_grass', 'tall_grass', 'fern', 'large_fern', 'snow',
  'vine', 'torch', 'wall_torch', 'soul_torch', 'soul_wall_torch',
  'leaf_litter', 'bush', 'dead_bush', 'wildflowers', 'pink_petals',
  'dandelion', 'poppy', 'oxeye_daisy', 'cornflower', 'lily_of_the_valley',
]);

/** 检查某个方块是否至少有一面暴露在空气/可通行空间中（防止挖矿穿墙锁定埋在地下石头里的矿脉） */
export function isExposedToAir(bot, pos) {
  const dirs = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
  ];
  for (const [dx, dy, dz] of dirs) {
    const nb = bot.blockAt(pos.offset(dx, dy, dz));
    if (!nb) continue;
    if (EXPOSED_AIR_BLOCKS.has(nb.name) || nb.boundingBox === 'empty') {
      return true;
    }
  }
  return false;
}

/** 轻量视线检测：从 Bot 眼睛向目标点采样，遇到任意 1 层实心不透明墙/地板即判定为阻隔 */
export function hasLineOfSight(bot, targetPos) {
  if (!bot.entity?.position || !targetPos) return false;
  const from = bot.entity.position.offset(0, 1.5, 0);
  const to = targetPos.offset(0, 1.0, 0);
  const dist = from.distanceTo(to);
  if (dist <= 1.5) return true;

  const steps = Math.min(28, Math.ceil(dist * 2));
  for (let i = 1; i < steps; i++) {
    const k = i / steps;
    const sample = new Vec3(
      Math.floor(from.x + (to.x - from.x) * k),
      Math.floor(from.y + (to.y - from.y) * k),
      Math.floor(from.z + (to.z - from.z) * k)
    );
    const blk = bot.blockAt(sample);
    if (!blk || blk.boundingBox === 'empty' || EXPOSED_AIR_BLOCKS.has(blk.name)) continue;
    if (blk.name.endsWith('_leaves') || blk.name.includes('glass') || blk.name.includes('fence') || blk.name.includes('door') || blk.name.includes('gate')) {
      continue;
    }
    return false;
  }
  return true;
}

/** 明确的主动敌对生物集合（兼容 1.21.11 entity.type 可能为 'mob'/'hostile'/'animal'，排除被动生物与未激怒中立生物） */
const HOSTILE_THREAT_MOBS = new Set([
  'creeper',
  'zombie',
  'zombie_villager',
  'husk',
  'drowned',
  'skeleton',
  'stray',
  'bogged',
  'wither_skeleton',
  'spider',
  'cave_spider',
  'witch',
  'phantom',
  'slime',
  'magma_cube',
  'silverfish',
  'endermite',
  'pillager',
  'vindicator',
  'evoker', 'illusioner', 'parched',
  'ravager',
  'vex',
  'breeze',
  'creaking',
  'warden',
  'blaze',
  'ghast',
  'hoglin',
  'zoglin',
  'piglin_brute',
  'guardian',
  'elder_guardian',
  'giant',
  'wither',
  'ender_dragon',
  'end_crystal',
]);

/** 可由中立转为敌对的生物集合（仅在激怒/主动攻击时才视为敌对，避免误伤和平铁傀儡或宠物狼） */
export const PROVOCABLE_NEUTRAL_MOBS = new Set([
  'iron_golem',
  'wolf',
  'polar_bear',
  'bee',
  'llama',
  'trader_llama',
  'panda',
  'goat',
  'dolphin',
]);

const provokedNeutralUntil = new WeakMap();

export function markNeutralMobProvoked(entity, ttlMs = 30000) {
  if (!entity || typeof entity !== 'object') return false;
  const name = String(entity.name || '').toLowerCase();
  if (!PROVOCABLE_NEUTRAL_MOBS.has(name) && name !== 'piglin' && name !== 'zombified_piglin' && name !== 'enderman') {
    return false;
  }
  // 绝不把驯服宠物狼标成敌对
  if (name === 'wolf' && (((entity.metadata?.[17] ?? 0) & 4) !== 0 || Boolean(entity.metadata?.[18]))) {
    return false;
  }
  provokedNeutralUntil.set(entity, Date.now() + Math.max(1000, Number(ttlMs) || 30000));
  return true;
}

export function isNeutralMobProvoked(entity) {
  if (!entity || typeof entity !== 'object') return false;
  const until = provokedNeutralUntil.get(entity);
  if (!until) return false;
  if (Date.now() > until) {
    provokedNeutralUntil.delete(entity);
    return false;
  }
  return true;
}

const UNDEAD_SUN_BURNERS = new Set([
  'zombie',
  'zombie_villager',
  'skeleton',
  'stray',
  'bogged',
  'phantom',
]);

/** 判断实体是否为真实可造成敌意威胁的敌对生物（过滤玩家、掉落物、经验球、被动动物、中立未激怒实体） */
export function isHostileThreatEntity(entity) {
  if (!entity || !entity.position || entity.isValid === false) return false;
  if (entity.type === 'player' || entity.username) return false;
  const name = String(entity.name || '').toLowerCase();
  if (!name || name === 'item' || name === 'experience_orb' || name === 'xp_orb') return false;
  const mobAggressive = Boolean((entity.metadata?.[15] & 4) || entity.isAggressive || entity.isAngry || isNeutralMobProvoked(entity));
  // 1.21.11 Mob.DATA_MOB_FLAGS_ID bit 2 means aggressive. A held
  // crossbow alone is not evidence of hostility toward a gold-clad player.
  if (['camel_husk', 'zombie_nautilus', 'zombie_horse'].includes(name)) {
    return Boolean(mobAggressive ||
      entity.passengers?.some(rider => HOSTILE_THREAT_MOBS.has(rider?.name)));
  }
  if (name === 'piglin' || name === 'zombified_piglin') {
    return Boolean(mobAggressive || (name === 'piglin' && entity.metadata?.[18]));
  }
  if (name === 'enderman') {
    // 1.21.11 slot 16 is the carried block. Only creepy/stared_at/aggressive flags indicate hostility.
    return Boolean(entity.metadata?.[17] || entity.metadata?.[18] || mobAggressive);
  }
  if (name === 'wolf') {
    // 驯服的宠物狼绝不视为敌对
    if (((entity.metadata?.[17] ?? 0) & 4) !== 0 || Boolean(entity.metadata?.[18])) return false;
    return Boolean(mobAggressive || Number(entity.metadata?.[21] ?? 0) > 0);
  }
  if (name === 'bee') {
    return Boolean(mobAggressive || Number(entity.metadata?.[18] ?? 0) > 0);
  }
  if (name === 'polar_bear') {
    return Boolean(mobAggressive || Boolean(entity.metadata?.[17]));
  }
  if (PROVOCABLE_NEUTRAL_MOBS.has(name)) {
    // 敌对铁傀儡 / 羊驼 / 熊猫 / 山羊 / 海豚：仅当显式进入攻击态或刚攻击过己方时才视为敌对
    return mobAggressive;
  }
  return HOSTILE_THREAT_MOBS.has(name);
}

/** 判断是否属于白天站在露天阳光下正在燃烧的亡灵（避免远处自燃亡灵在白天误触发撤离） */
export function isUndeadBurningInDaylight(bot, entity, dist) {
  if (!bot.time?.isDay || !entity?.position) return false;
  const name = String(entity.name || '').toLowerCase();
  if (!UNDEAD_SUN_BURNERS.has(name)) return false;
  if (dist <= 7.0) return false;

  const base = entity.position.floored();
  const feetBlk = bot.blockAt(base);
  if (feetBlk && (feetBlk.name === 'water' || feetBlk.name === 'flowing_water')) return false;
  for (let dy = 1; dy <= 12; dy++) {
    const overhead = bot.blockAt(base.offset(0, dy, 0));
    if (overhead && overhead.boundingBox === 'block' && !overhead.name.endsWith('_leaves')) {
      return false;
    }
  }
  return true;
}

/** 检测当前即时环境危险：脚下/贴身岩浆或真实高空坠落（不在树叶、树干或平地误报） */
export function detectImmediateHazard(bot) {
  const pos = bot.entity?.position;
  if (!pos || (bot.health ?? 0) <= 0) return null;
  const feet = pos.floored();
  const fireResistant = hasFireResistanceEffect(bot);
  const fighting = inTacticalCombat(bot);

  if (!fireResistant && (!fighting || bot.entity.isInLava)) {
    const lavaOffsets = [
      [0, 0, 0], [0, 1, 0], [0, -1, 0],
      [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
      [1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1],
    ];
    for (const [dx, dy, dz] of lavaOffsets) {
      const blk = bot.blockAt(feet.offset(dx, dy, dz));
      if (blk && (blk.name === 'lava' || blk.name === 'flowing_lava')) {
        return { kind: 'lava', reason: '脚下/附近有岩浆' };
      }
    }
  }

  if (!fighting && !bot.entity.onGround && (bot.entity.velocity?.y ?? 0) < -0.55 && !isEntityGliding(bot)) {
    let airDrop = 0;
    for (let dy = 1; dy <= 7; dy++) {
      const below = bot.blockAt(feet.offset(0, -dy, 0));
      if (!below || below.boundingBox === 'empty' || EXPOSED_AIR_BLOCKS.has(below.name)) {
        airDrop += 1;
      } else {
        break;
      }
    }
    if (airDrop >= 6) {
      return { kind: 'fall', reason: '存在高空坠落风险' };
    }
  }

  return null;
}

/** 判断敌对实体是否在同一高度附近且无实心墙阻隔（避免隔着地板/矿洞墙触发打怪发呆或误逃跑） */
export function isEntityReachableForCombat(bot, entity, maxRange = 10, anchorPos = null) {
  if (!entity?.position || !bot.entity?.position) return false;
  const anchor = anchorPos || bot.entity.position;
  const search = pursuitRange(bot, maxRange);
  if (entity.position.distanceTo(anchor) > combatRange(entity.name, search)) return false;
  if (search > maxRange && combatTarget(entity)) {
    return nearbyThreats(bot, maxRange, anchorPos).some(t => t.entity === entity);
  }
  if (combatRange(entity.name, 0) === 0 && Math.abs(entity.position.y - bot.entity.position.y) > 3.5) return false;
  return hasLineOfSight(bot, entity.position);
}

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
  制箭台: 'fletching_table',
  制箭师工作台: 'fletching_table',
  制图台: 'cartography_table',
  砂轮: 'grindstone',
  锻造台: 'smithing_table',
  切石机: 'stonecutter',
  堆肥桶: 'composter',
  讲台: 'lectern',
  织布机: 'loom',
  木桶: 'barrel',
  炼药台: 'brewing_stand',
  炼药锅: 'cauldron',
  灯笼: 'lantern',
  木炭: 'charcoal',
  燧石: 'flint',
  平滑石头: 'smooth_stone',
  弩: 'crossbow',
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
  crimson_stem: 'crimson_planks',
  warped_stem: 'warped_planks',
};

const LOG_TO_SAPLING = {
  oak_log: 'oak_sapling',
  birch_log: 'birch_sapling',
  spruce_log: 'spruce_sapling',
  jungle_log: 'jungle_sapling',
  acacia_log: 'acacia_sapling',
  dark_oak_log: 'dark_oak_sapling',
  cherry_log: 'cherry_sapling',
  pale_oak_log: 'pale_oak_sapling',
  mangrove_log: 'mangrove_propagule',
};

const SAPLING_SOIL_BLOCKS = new Set([
  'dirt',
  'grass_block',
  'podzol',
  'coarse_dirt',
  'rooted_dirt',
  'moss_block',
]);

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

const FUEL_PRIORITY = [
  'coal', 'charcoal', 'coal_block', 'blaze_rod',
  'oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks',
  'acacia_planks', 'dark_oak_planks', 'mangrove_planks', 'cherry_planks',
  'pale_oak_planks', 'bamboo_planks', 'stick',
];

// 整理背包、批量送物时的随身预留。农作物另有留种规则，不用这张表限制进食。
const RESERVED_FOOD = new Set([
  'bread', 'cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton',
  'cooked_cod', 'cooked_salmon', 'baked_potato', 'apple', 'golden_apple',
  'golden_carrot', 'carrot', 'sweet_berries', 'melon_slice', 'pumpkin_pie', 'cookie',
]);

const COMBAT_HOSTILES = new Set([...HOSTILE_THREAT_MOBS, ...PROVOCABLE_NEUTRAL_MOBS, 'piglin', 'zombified_piglin', 'enderman',
  'camel_husk', 'zombie_nautilus', 'zombie_horse']);

export const NON_ENGAGEABLE_HOSTILES = new Set(['creeper']);

/** 护卫和主动防御共用，近战或远程由战术层决定。 */
export function isEngageableHostile(entity) {
  if (!isHostileThreatEntity(entity)) return false;
  const name = String(entity.name || '').toLowerCase();
  if (NON_ENGAGEABLE_HOSTILES.has(name)) return false;
  return COMBAT_HOSTILES.has(name);
}

const ARMOR_TIERS = ['netherite', 'diamond', 'iron', 'chainmail', 'copper', 'golden', 'leather'];

function isEnvFlagEnabled(name, defaultEnabled = true) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return defaultEnabled;
  return !['0', 'false', 'no', 'off'].includes(String(raw).trim().toLowerCase());
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function sleepWithAbort(ms, signal) {
  checkAborted(signal);
  const delay = Math.max(0, Number(ms) || 0);
  if (delay === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer = null;
    const onAbort = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      const err = new Error('Macro aborted');
      err.name = 'AbortError';
      reject(err);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delay);
  });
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
  if (key === 'chop' || key === 'woodcut') return MINE_ALIASES.log;
  if (MINE_ALIASES[key]) return MINE_ALIASES[key];
  return [key];
}

export function isTreeMineTarget(rawTarget) {
  return resolveMineTargets(rawTarget).some((n) => n.endsWith('_log'));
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
    itemName === 'trident' ||
    itemName === 'mace' ||
    itemName === 'arrow' ||
    itemName === 'spectral_arrow' ||
    itemName === 'tipped_arrow' ||
    itemName === 'elytra' ||
    itemName === 'totem_of_undying' ||
    itemName === 'enchanted_golden_apple' ||
    itemName === 'potion' ||
    itemName === 'splash_potion' ||
    itemName === 'torch' ||
    itemName === 'shears' ||
    itemName === 'bucket' ||
    itemName === 'water_bucket' ||
    itemName === 'bundle' ||
    itemName === 'crafting_table' ||
    RESERVED_FOOD.has(itemName)
  );
}

const movementsCache = new WeakMap();

const HAZARD_AVOID_BLOCKS = [
  'sweet_berry_bush',
  'powder_snow',
  'campfire',
  'soul_campfire',
  'cobweb',
  'cactus',
  'magma_block',
  'wither_rose',
  'fire',
  'soul_fire',
];

const NETHER_FIREPROOF_SCAFFOLD_BLOCKS = [
  'cobblestone',
  'netherrack',
  'blackstone',
  'cobbled_deepslate',
];

function getBotDimensionNormalized(bot) {
  const raw = String(bot?.game?.dimension || 'overworld').toLowerCase().replace(/^minecraft:/, '');
  if (raw === 'the_nether' || raw === 'nether' || raw.includes('nether')) return 'the_nether';
  if (raw === 'the_end' || raw === 'end' || raw.includes('the_end')) return 'the_end';
  return 'overworld';
}

const woodenDoor = name => name?.endsWith('_door') && name !== 'iron_door' && !name.includes('copper');
const openDoor = b => woodenDoor(b?.name) && String(b.getProperties?.()?.open) === 'true';

function createSafeMovements(
  bot,
  { allowClearFoliage = false, canOpenDoors = true, allowParkour = true, netherMode = false, cautious = false, avoidFarmland = true, farmlandStepCost = 18 } = {}
) {
  const movements = new Movements(bot);
  for (const name of ['spawner', 'trial_spawner']) {
    const id = bot.registry.blocksByName[name]?.id;
    if (id != null) movements.blocksCantBreak.add(id);
  }
  movements.allow1by1towers = false;
  movements.scafoldingBlocks = [];
  movements.allowParkour = Boolean(allowParkour);
  movements.allowSprinting = true;
  movements.canOpenDoors = canOpenDoors;
  // Pathfinder only handles gates. Both halves of an open door retain a collision shape.
  const getBlock = movements.getBlock.bind(movements);
  movements.getBlock = (...args) => {
    const block = getBlock(...args);
    if (openDoor(block)) {
      block.safe = true;
      block.physical = false;
      block.openable = false;
      block.height = block.position ? block.position.y : (args[0]?.y ?? 0) + (args[2] ?? 0);
    }
    return block;
  };
  if (avoidFarmland && !netherMode) {
    if (Array.isArray(movements.exclusionAreasStep) && farmlandStepCost > 0) {
      movements.exclusionAreasStep.push((b) => {
        const p = b?.position ?? b;
        return p && bot.blockAt?.(p.offset(0, -1, 0))?.name === 'farmland' ? farmlandStepCost : 0;
      });
    }
    const rawGetNeighbors = movements.getNeighbors.bind(movements);
    movements.getNeighbors = (node) => rawGetNeighbors(node).filter((next) => {
      const floor = bot.blockAt?.(next.offset(0, -1, 0));
      const curFloor = bot.blockAt?.(node.offset(0, -1, 0));
      if (floor?.name === 'farmland') {
        if (next.y !== node.y) return false;
        if (next.parkourForward || Math.hypot(next.x - node.x, next.z - node.z) > 1.5) return false;
      }
      if (next.y > node.y && curFloor?.name === 'farmland') return false;
      return true;
    });
  }
  movements.liquidCost = netherMode ? 16 : 8;
  if (netherMode) {
    movements.maxDropDown = 2;
  }

  const blocksByName = bot?.registry?.blocksByName;
  if (blocksByName && movements.blocksToAvoid && typeof movements.blocksToAvoid.add === 'function') {
    const avoidList = netherMode ? [...HAZARD_AVOID_BLOCKS, 'lava', 'flowing_lava'] : HAZARD_AVOID_BLOCKS;
    for (const name of avoidList) {
      const def = blocksByName[name];
      if (def && typeof def.id === 'number') {
        movements.blocksToAvoid.add(def.id);
      }
    }
  }

  const itemsByName = bot?.registry?.itemsByName;
  if (netherMode && itemsByName) {
    const fireproofIds = [];
    for (const name of NETHER_FIREPROOF_SCAFFOLD_BLOCKS) {
      const def = itemsByName[name];
      if (def && typeof def.id === 'number') fireproofIds.push(def.id);
    }
    movements.scafoldingBlocks = fireproofIds;
  }

  if (cautious) {
    movements.allowParkour = movements.allowSprinting = false;
    movements.scafoldingBlocks = [];
    movements.maxDropDown = 3;
    movements.infiniteLiquidDropdownDistance = false;
    // blocksToAvoid alone doesn't prevent stepping ON magma or cutting a corner over a gap.
    const neighbors = movements.getNeighbors.bind(movements);
    movements.getNeighbors = node => neighbors(node).filter(next => {
      if (node.y - next.y >= 4 || !safeStep(bot, next, 1)) return false;
      if (node.x === next.x || node.z === next.z) return true;
      return safeStep(bot, node.offset(next.x - node.x, 0, 0), 2) &&
        safeStep(bot, node.offset(0, 0, next.z - node.z), 2);
    });
  }

  if (!allowClearFoliage) {
    movements.canDig = false;
    return movements;
  }

  movements.canDig = true;
  movements.exclusionAreasBreak.push(b => {
    const p = b.position ?? b;
    return bot._isProtectedBuildingBlock?.(p.x, p.y, p.z) ||
      (b.name?.endsWith('_leaves') && String(b.getProperties?.()?.persistent) === 'true') ? 100 : 0;
  });
  movements.digCost = 3;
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
        b.name === 'vine' ||
        b.name === 'leaf_litter' ||
        b.name === 'bush' ||
        b.name === 'dead_bush';
      if (!isFoliage) {
        movements.blocksCantBreak.add(b.id);
      }
    }
  }
  return movements;
}

/**
 * 构建安全寻路参数（按 bot 实例 WeakMap 缓存 safeNoDig / clearFoliage 变体，避免每次移动全量遍历方块）：
 * - 不乱搭方块 (allow1by1towers=false, scafoldingBlocks=[])
 * - 默认允许开门 (canOpenDoors=true)，防止在室内箱子/床/熔炉门前罚站
 * - allowClearFoliage=true 时仅允许清理挡路树叶/杂草/雪，保护玩家建筑
 */
export function buildSafeMovements(
  bot,
  { allowClearFoliage = false, canOpenDoors = true, allowParkour = true, netherMode, cautious = false } = {}
) {
  const clear = Boolean(allowClearFoliage);
  const doors = Boolean(canOpenDoors);
  const parkour = Boolean(allowParkour);
  const isNether = netherMode !== undefined ? Boolean(netherMode) : getBotDimensionNormalized(bot) === 'the_nether';
  const variantKey = `${cautious ? 'cautious' : 'normal'}:${clear ? 'clearFoliage' : 'safeNoDig'}:${doors ? 'doors' : 'nodoors'}:${parkour ? 'parkour' : 'noparkour'}:${isNether ? 'nether' : 'normal'}`;
  const registryReady = Boolean(bot?.registry?.blocksArray?.length);

  if (!bot || !registryReady) {
    return createSafeMovements(bot, {
      allowClearFoliage: clear,
      canOpenDoors: doors,
      allowParkour: parkour,
      netherMode: isNether, cautious,
    });
  }

  let cache = movementsCache.get(bot);
  if (!cache || cache.registry !== bot.registry) {
    cache = { registry: bot.registry, variants: new Map() };
    movementsCache.set(bot, cache);
  }
  if (!cache.variants.has(variantKey)) {
    cache.variants.set(
      variantKey,
      createSafeMovements(bot, {
        allowClearFoliage: clear,
        canOpenDoors: doors,
        allowParkour: parkour,
        netherMode: isNether, cautious,
      })
    );
  }
  return cache.variants.get(variantKey);
}

/**
 * 带快速失败与原地卡死监测的寻路封装：
 * - 限制 thinkTimeout 与 searchRadius，防止 A* 在不可达目标上把全图搜爆
 * - 遇到 noPath / timeout / 连续极短 partial 立即放弃
 * - 若超过 stuckTimeoutMs 未发生位移（且不在挖挡路树叶），立即中断换下一个目标
 */
export async function gotoWithAbort(
  bot,
  goal,
  {
    allowClearFoliage = false,
    canOpenDoors = true,
    allowParkour = true,
    timeoutMs = 10000,
    thinkTimeout = 1500,
    searchRadius = 48,
    stuckTimeoutMs = 2800,
    careful = false,
    signal,
  } = {}
) {
  checkAborted(signal);
  const movements = careful ? createSafeMovements(bot, { canOpenDoors, allowParkour: false, farmlandStepCost: 4 }) :
    buildSafeMovements(bot, { allowClearFoliage, canOpenDoors, allowParkour });
  if (careful) {
    // Parkour and ordinary one-block jumps are separate pathfinder moves.
    movements.allowSprinting = false;
    movements.infiniteLiquidDropdownDistance = false;
    const neighbors = movements.getNeighbors.bind(movements);
    movements.getNeighbors = node => neighbors(node).filter(next => {
      const floor = bot.blockAt(next.offset(0, -1, 0));
      if (!isSafeInteractFloor(floor) || floor.getProperties?.()?.waterlogged === true) return false;
      if (next.y !== node.y) {
        if (Math.abs(next.y - node.y) > 1) return false;
        if (floor.name === 'farmland') return false;
        if (next.y > node.y && bot.blockAt(node.offset(0, -1, 0))?.name === 'farmland') return false;
      }
      return !/water|lava|fire|powder_snow/.test(bot.blockAt(next)?.name);
    });
  }
  bot.pathfinder.thinkTimeout = thinkTimeout;
  bot.pathfinder.searchRadius = searchRadius;
  bot.pathfinder.setMovements(movements);

  let failReason = null;
  let shortPartialHits = 0;
  let lastPos = bot.entity?.position?.clone() ?? null;
  let lastProgressAt = Date.now();

  const forceCancel = (reason) => {
    if (!failReason) failReason = reason;
    bot.pathfinder.setGoal(null);
  };

  const timer = setTimeout(() => {
    forceCancel(`Pathfinding timed out after ${timeoutMs}ms`);
  }, timeoutMs);

  const onPathUpdate = (results) => {
    if (!results) return;
    if (results.status === 'noPath') {
      forceCancel('No path to target');
      return;
    }
    if (results.status === 'timeout') {
      forceCancel('Pathfinder think timeout');
      return;
    }
    if (results.status === 'partial') {
      if ((results.path?.length ?? 0) <= 2) {
        shortPartialHits += 1;
        if (shortPartialHits >= 2) {
          forceCancel('Partial path stuck at dead-end');
        }
      } else {
        shortPartialHits = 0;
      }
    } else {
      shortPartialHits = 0;
    }
  };

  const stuckTimer = setInterval(() => {
    const cur = bot.entity?.position;
    if (!cur) return;
    if (bot.targetDigBlock) {
      // 正在清理挡路树叶/杂草时不算卡死
      lastProgressAt = Date.now();
      lastPos = cur.clone();
      return;
    }
    if (!lastPos || cur.distanceTo(lastPos) >= 0.35) {
      lastPos = cur.clone();
      lastProgressAt = Date.now();
    } else if (Date.now() - lastProgressAt >= stuckTimeoutMs) {
      forceCancel(`Pathfinding stuck for ${stuckTimeoutMs}ms`);
    }
  }, 600);

  // 服务器拉回（forcedMove）防抖检测：2.5s 内连续拉回 3 次立即放弃，避免在门框/栅栏处死等
  const forcedMoveTimestamps = [];
  const onForcedMove = () => {
    const now = Date.now();
    forcedMoveTimestamps.push(now);
    while (forcedMoveTimestamps.length > 0 && now - forcedMoveTimestamps[0] > 2500) {
      forcedMoveTimestamps.shift();
    }
    if (forcedMoveTimestamps.length >= 3) {
      forceCancel('Pathfinding setback loop detected (forcedMove)');
    }
  };

  const onAbort = () => bot.pathfinder.setGoal(null);
  bot.on('path_update', onPathUpdate);
  bot.on('forcedMove', onForcedMove);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await bot.pathfinder.goto(goal);
    if (failReason) {
      throw new Error(failReason);
    }
  } catch (err) {
    if (signal?.aborted) {
      checkAborted(signal);
      throw err;
    }
    if (failReason) {
      throw new Error(failReason);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    clearInterval(stuckTimer);
    bot.removeListener('path_update', onPathUpdate);
    bot.removeListener('forcedMove', onForcedMove);
    signal?.removeEventListener('abort', onAbort);
  }
}

const stowingShield = new WeakSet();

export async function stowShield(bot) {
  const slots = bot.inventory?.slots;
  if (slots?.[45]?.name !== 'shield' || bot.currentWindow || bot.inventory.selectedItem ||
      stowingShield.has(bot) || inTacticalCombat(bot) || bot._client?.ended || bot.health <= 0) return false;
  // Only move to a free backpack/hotbar slot. Never drop a shield to free the hand.
  let slot = 9;
  while (slot <= 44 && slots[slot]) slot++;
  if (slot > 44) return false;
  stowingShield.add(bot);
  try {
    if (bot.moveSlotItem) await bot.moveSlotItem(45, slot);
    else await bot.unequip('off-hand');
    return slots[45]?.name !== 'shield';
  } catch {
    return false; // Retry after the next inventory update.
  } finally {
    stowingShield.delete(bot);
  }
}

/** 日常穿甲收盾，只有战斗整理才装备副手防具。 */
export async function equipBestArmor(bot, { preserveElytra = false, requireGoldInNether = true, signal, combat = false } = {}) {
  if (combatDigLocked(bot) || (!combat && inTacticalCombat(bot))) return false;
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

  const scoreArmorItem = (item) => {
    if (!item?.name) return -Infinity;
    const norman = extractMillItemTag(item, ['geminicat:mill_gear'])?.id?.startsWith('norman_') ||
      item.name.startsWith('norman_');
    const rank = norman ? Math.min(1, tierRank(item.name)) : tierRank(item.name);
    if (rank >= 99) return -Infinity;
    let score = (10 - rank) * 100;
    for (const e of normalizeItemEnchants(item, bot.registry)) {
      const en = String(e.name || '').toLowerCase();
      const lvl = Number(e.lvl || 1);
      if (en === 'protection') score += lvl * 28;
      else if (en === 'fire_protection' || en === 'blast_protection' || en === 'projectile_protection') score += lvl * 14;
      else if (en === 'thorns') score += lvl * 12;
      else if (en === 'feather_falling' || en === 'frost_walker') score += lvl * 10;
      else if (en === 'unbreaking') score += lvl * 6;
      else if (en === 'mending') score += 18;
    }
    return score;
  };

  const inNether = requireGoldInNether && getBotDimensionNormalized(bot) === 'the_nether';
  const countWornGoldPieces = () =>
    [5, 6, 7, 8].filter((idx) => String(bot.inventory?.slots?.[idx]?.name || '').startsWith('golden_')).length;

  const keepElytra = Boolean(preserveElytra || bot?.entity?.elytraFlying);
  let equippedAny = false;
  for (const s of slots) {
    signal?.throwIfAborted();
    const worn = bot.inventory?.slots?.[s.slotIdx];
    if (keepElytra && s.dest === 'torso' && worn?.name === 'elytra') {
      continue;
    }
    // 下界保护：如果该槽位是身上唯一一件金质防具，禁止被铁/钻甲顶掉以免激怒猪灵
    if (inNether && String(worn?.name || '').startsWith('golden_') && (s.dest === 'feet' || countWornGoldPieces() <= 1)) {
      continue;
    }

    const currentScore = scoreArmorItem(worn);
    const candidates = items
      .filter((i) => i.name.endsWith(s.suffix) || (s.dest === 'head' && i.name === 'turtle_helmet'))
      .sort((a, b) => scoreArmorItem(b) - scoreArmorItem(a));

    // 下界中如果当前全身没有任何金甲且脚部有金靴，优先穿金靴保命
    let chosen = candidates[0] || null;
    if (inNether && s.dest === 'feet' && countWornGoldPieces() === 0) {
      const goldBoots = candidates.find((i) => i.name === 'golden_boots');
      if (goldBoots) {
        try {
          await bot.equip(goldBoots, s.dest);
          equippedAny = true;
          console.log(`[Equip] 下界防猪灵优先穿戴: ${goldBoots.name} -> ${s.dest}`);
        } catch {
          // ignore equip race
        }
        continue;
      }
    }

    if (chosen && scoreArmorItem(chosen) > currentScore) {
      try {
        await bot.equip(chosen, s.dest);
        equippedAny = true;
        console.log(`[Equip] 自动穿戴防具: ${chosen.name} -> ${s.dest}`);
      } catch {
        // ignore equip race
      }
    }
  }

  signal?.throwIfAborted();
  if (!combat) {
    await stowShield(bot);
    return equippedAny;
  }
  const offhand = bot.inventory?.slots?.[45];
  if (offhand && offhand.name !== 'shield') return equippedAny;
  const defense = items.find(i => i.name === 'totem_of_undying') ??
    (!offhand && items.find(i => i.name === 'shield'));
  if (defense && offhand?.name !== 'totem_of_undying') {
    try {
      await bot.equip(defense, 'off-hand');
      equippedAny = true;
    } catch { /* retry on the next inventory scan */ }
  }
  return equippedAny;
}

/** 计算近战武器综合评分（材质等级 + 武器类型 + 附魔加成，支持千年阔剑/太刀/弯刀/因纽特鱼叉） */
export function scoreMeleeWeapon(item, registry = null) {
  if (!item?.name) return -Infinity;
  const name = String(item.name).toLowerCase();
  let base = -Infinity;
  if (name === 'mace') {
    base = 450;
  } else if (name === 'trident') {
    base = 460;
  } else if (name.endsWith('_sword') || name.endsWith('_axe')) {
    const isSword = name.endsWith('_sword');
    const tier = name.slice(0, isSword ? -6 : -4);
    const tierScore = tier === 'copper' ? 350 : TOOL_TIER_SCORE[tier] || 0;
    if (tierScore > 0) {
      base = tierScore + (isSword ? 40 : 10);
    }
  }
  if (!Number.isFinite(base)) return -Infinity;

  let score = extractMillItemTag(item, ['geminicat:mill_gear'])?.id === 'norman_sword'
    ? Math.max(540, base) : base;
  for (const e of normalizeItemEnchants(item, registry)) {
    const en = String(e.name || '').toLowerCase();
    const lvl = Number(e.lvl || 1);
    if (en === 'sharpness' || en === 'density' || en === 'breach') score += lvl * 35;
    else if (en === 'smite' || en === 'bane_of_arthropods' || en === 'impaling') score += lvl * 20;
    else if (en === 'fire_aspect') score += lvl * 28;
    else if (en === 'sweeping_edge') score += lvl * 20;
    else if (en === 'knockback' || en === 'loyalty') score += lvl * 12;
    else if (en === 'unbreaking') score += lvl * 5;
    else if (en === 'mending') score += 15;
  }
  return score;
}

/** 优选背包中附魔最佳的弓 */
export function selectBestBow(items, registry = null, includeCrossbow = false) {
  if (!Array.isArray(items) || !items.length) return null;
  let best = null;
  let bestScore = -Infinity;
  for (const item of items) {
    if (!item || (item.name !== 'bow' && !(includeCrossbow && item.name === 'crossbow'))) continue;
    let score = item.name === 'crossbow' ? 95 : 100;
    for (const e of normalizeItemEnchants(item, registry)) {
      const en = String(e.name || '').toLowerCase();
      const lvl = Number(e.lvl || 1);
      if (en === 'power') score += lvl * 35;
      else if (en === 'multishot') score += 45;
      else if (en === 'quick_charge' || en === 'piercing') score += lvl * 20;
      else if (en === 'flame') score += 28;
      else if (en === 'punch') score += lvl * 15;
      else if (en === 'infinity') score += 25;
      else if (en === 'unbreaking') score += lvl * 6;
      else if (en === 'mending') score += 15;
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

/** 装备背包中最佳近战武器（综合比较材质与附魔，支持剑/斧/三叉戟） */
export async function equipBestWeapon(bot) {
  if (inTacticalCombat(bot) || combatDigLocked(bot)) return false;
  const items = bot.inventory?.items() ?? [];
  let best = null;
  let bestScore = -Infinity;
  for (const item of items) {
    const sc = scoreMeleeWeapon(item, bot.registry);
    if (sc > bestScore) {
      bestScore = sc;
      best = item;
    }
  }
  if (best) {
    try {
      await bot.equip(best, 'hand');
    } catch {
      // ignore
    }
  }
  return best;
}

const TOOL_TIER_SCORE = {
  netherite: 600,
  diamond: 500,
  iron: 400,
  copper: 350,
  stone: 300,
  golden: 200,
  wooden: 100,
};

const NON_TOOL_INSTANT_BLOCKS = new Set([
  'short_grass',
  'tall_grass',
  'seagrass',
  'tall_seagrass',
  'fern',
  'large_fern',
  'dead_bush',
  'leaf_litter',
  'bush',
  'wheat',
  'carrots',
  'potatoes',
  'beetroots',
]);

function resolveToolRequirementForBlock(blockName, registry = null) {
  const bName = String(blockName || '').toLowerCase().replace(/^minecraft:/, '');
  if (!bName || NON_TOOL_INSTANT_BLOCKS.has(bName)) {
    return { suffix: null, exactName: null, harvestTools: null };
  }

  const blockDef = registry?.blocksByName?.[bName] || null;
  const harvestTools = blockDef?.harvestTools && typeof blockDef.harvestTools === 'object' ? blockDef.harvestTools : null;

  // 1. 优先读取 minecraft-data 1.21.11 官方 material 与 harvestTools（覆盖全部 1.21 方块）
  const mat = String(blockDef?.material || '').toLowerCase();
  if (mat.includes('mineable/pickaxe')) {
    return { suffix: '_pickaxe', exactName: null, harvestTools };
  }
  if (mat.includes('mineable/axe')) {
    return { suffix: '_axe', exactName: null, harvestTools };
  }
  if (mat.includes('mineable/shovel')) {
    return { suffix: '_shovel', exactName: null, harvestTools };
  }
  if (mat.includes('mineable/hoe')) {
    return { suffix: '_hoe', exactName: null, harvestTools };
  }
  if (mat === 'coweb' || mat === 'sword_instantly_mines') {
    return { suffix: '_sword', exactName: null, harvestTools };
  }
  if (mat === 'wool') {
    return { suffix: null, exactName: 'shears', harvestTools };
  }

  // 针对 incorrect_for_wooden_tool（如深板岩铁矿、钻石矿、远古残骸、黑曜石等），直接从 harvestTools 反推所需工具后缀
  if (harvestTools && registry?.items) {
    for (const idKey of Object.keys(harvestTools)) {
      const itemDef = registry.items[Number(idKey)] || registry.items[idKey];
      const itemName = String(itemDef?.name || '');
      for (const sfx of ['_pickaxe', '_axe', '_shovel', '_hoe', '_sword']) {
        if (itemName.endsWith(sfx)) {
          return { suffix: sfx, exactName: null, harvestTools };
        }
      }
      if (itemName === 'shears') {
        return { suffix: null, exactName: 'shears', harvestTools };
      }
    }
  }

  // 2. 离线/无 registry 时的完整名称规则兜底
  if (
    bName.includes('log') ||
    bName.includes('plank') ||
    bName.includes('wood') ||
    bName.includes('stem') ||
    bName.includes('hyphae') ||
    bName.includes('bamboo') ||
    bName === 'chest' ||
    bName === 'trapped_chest' ||
    bName === 'barrel' ||
    bName === 'crafting_table' ||
    bName === 'bookshelf' ||
    bName === 'ladder' ||
    bName === 'pumpkin' ||
    bName === 'carved_pumpkin' ||
    bName === 'jack_o_lantern' ||
    bName === 'melon' ||
    bName.includes('campfire') ||
    bName === 'note_block' ||
    bName === 'jukebox' ||
    bName.includes('fence') ||
    bName.includes('sign')
  ) {
    return { suffix: '_axe', exactName: null, harvestTools };
  }

  if (
    bName.includes('concrete_powder') ||
    bName.includes('dirt') ||
    bName === 'grass_block' ||
    bName === 'podzol' ||
    bName === 'mycelium' ||
    bName === 'farmland' ||
    (bName.includes('sand') && !bName.includes('sandstone')) ||
    bName.includes('gravel') ||
    bName === 'clay' ||
    (bName === 'mud' || bName === 'muddy_mangrove_roots') ||
    bName === 'soul_sand' ||
    bName === 'soul_soil' ||
    bName.includes('snow')
  ) {
    return { suffix: '_shovel', exactName: null, harvestTools };
  }

  if (
    bName.includes('ore') ||
    bName.includes('stone') ||
    bName.includes('deepslate') ||
    bName.includes('andesite') ||
    bName.includes('diorite') ||
    bName.includes('granite') ||
    bName.includes('tuff') ||
    bName.includes('calcite') ||
    bName.includes('terracotta') ||
    bName.includes('brick') ||
    bName.includes('netherrack') ||
    bName.includes('basalt') ||
    bName.includes('obsidian') ||
    bName === 'ancient_debris' ||
    bName.includes('amethyst') ||
    bName.includes('copper') ||
    bName.includes('quartz') ||
    bName.includes('prismarine') ||
    bName.includes('concrete') ||
    bName.includes('ice') ||
    bName.includes('dripstone') ||
    bName === 'magma_block' ||
    bName.includes('furnace') ||
    bName === 'smoker' ||
    bName === 'anvil' ||
    bName === 'cauldron' ||
    bName.includes('lantern') ||
    bName === 'chain' ||
    bName === 'iron_bars' ||
    bName === 'iron_door' ||
    bName === 'iron_trapdoor' ||
    bName.includes('rail') ||
    /_block$/.test(bName) && /(iron|gold|diamond|emerald|coal|lapis|redstone|netherite|raw_)/.test(bName)
  ) {
    return { suffix: '_pickaxe', exactName: null, harvestTools };
  }

  if (
    bName.includes('leaves') ||
    bName.includes('moss') ||
    bName === 'hay_block' ||
    bName.includes('wart_block') ||
    bName === 'shroomlight' ||
    bName.includes('sculk') ||
    bName.includes('sponge') ||
    bName === 'dried_kelp_block' ||
    bName === 'target'
  ) {
    return { suffix: '_hoe', exactName: null, harvestTools };
  }

  return { suffix: null, exactName: null, harvestTools };
}

/** 按官方方块材质 + 最低采集等级(harvestTools) + 材质等级 + 效率/时运附魔 + 耐久保护挑选最佳采集工具（导出供建筑/平地/离线测试复用） */
export function selectBestToolForBlock(items, blockName, registry = null) {
  if (!Array.isArray(items) || !items.length || !blockName) return null;
  const bName = String(blockName).toLowerCase().replace(/^minecraft:/, '');
  const { suffix, exactName, harvestTools } = resolveToolRequirementForBlock(bName, registry);
  if (!suffix && !exactName) return null;

  const isOre = bName.includes('ore') || bName === 'ancient_debris';
  let bestTool = null;
  let bestScore = -Infinity;

  for (const item of items) {
    if (!item?.name) continue;
    let baseScore = 0;
    if (exactName) {
      if (item.name !== exactName) continue;
      baseScore = 300;
    } else {
      if (!item.name.endsWith(suffix)) continue;
      const tier = item.name.slice(0, -suffix.length);
      baseScore = TOOL_TIER_SCORE[tier] || 0;
      if (!baseScore) continue;
    }

    let score = baseScore;
    // 严格优先满足方块最低采集等级（harvestTools）的工具，避免用石镐挖钻石矿或用铁镐挖黑曜石/远古残骸
    if (harvestTools) {
      const itemTypeId =
        typeof item.type === 'number'
          ? item.type
          : registry?.itemsByName?.[item.name]?.id;
      if (itemTypeId != null && (harvestTools[itemTypeId] || harvestTools[String(itemTypeId)])) {
        score += 2000;
      }
    }

    const enchants = normalizeItemEnchants(item, registry);
    for (const e of enchants) {
      const eName = String(e.name || '').toLowerCase();
      const lvl = Number(e.lvl || 1);
      if (eName === 'efficiency') score += lvl * 18;
      else if (eName === 'fortune' && isOre) score += lvl * 45;
      else if (eName === 'unbreaking') score += lvl * 5;
    }

    // 低耐久保护：剩余耐久 < 10 时大幅降权，优先使用其他健康工具防爆附魔神镐
    const maxDur = Number(item.maxDurability || 0);
    const usedDur = Number(item.durabilityUsed);
    if (maxDur > 0 && Number.isFinite(usedDur) && maxDur - usedDur < 10) {
      score -= 1000;
    }

    if (score > bestScore) {
      bestScore = score;
      bestTool = item;
    }
  }
  return bestTool;
}

const DURABILITY_TOOL_SUFFIXES = ['_pickaxe', '_axe', '_shovel', '_hoe', '_sword'];

function isMismatchedDurabilityTool(heldItem, requiredSuffix, exactName) {
  const name = String(heldItem?.name || '').toLowerCase();
  if (!name) return false;
  if (exactName) {
    if (name === exactName) return false;
    return DURABILITY_TOOL_SUFFIXES.some((s) => name.endsWith(s)) || name === 'shears';
  }
  const heldSuffix = DURABILITY_TOOL_SUFFIXES.find((s) => name.endsWith(s));
  if (!heldSuffix) return false;
  return heldSuffix !== requiredSuffix;
}

/** 统一挖掘切手助手（供 macros / chores / millenaireBuilder 复用：自动按需补发耗尽的 OP 随身工具，且绝不用错工具如石镐敲土块） */
export async function equipBestToolForBlock(bot, block, { baseState = null, allowAutoRefill = true } = {}) {
  if (inTacticalCombat(bot) || combatDigLocked(bot)) return;
  if (!bot || !block) return null;
  const bName = String(block?.name || '').toLowerCase().replace(/^minecraft:/, '');
  const { suffix, exactName } = resolveToolRequirementForBlock(bName, bot.registry);

  let items = bot.inventory?.items?.() ?? [];
  let tool = selectBestToolForBlock(items, block?.name, bot.registry);

  // 施工/挖矿期间工具耐久耗尽或缺失铲子/镐子/斧子时，按需即时补发个人工具并立刻切换
  if (!tool && allowAutoRefill && suffix) {
    try {
      await ensurePersonalToolForSuffix(bot, suffix, { baseState });
      items = bot.inventory?.items?.() ?? [];
      tool = selectBestToolForBlock(items, block?.name, bot.registry);
    } catch {
      // ignore refill race
    }
  }

  if (!tool) {
    // 若当前手里拿着不匹配的耐久工具（例如用石镐敲土块/草方块），主动收起改用空手，避免白白消耗耐久
    if (isMismatchedDurabilityTool(bot.heldItem, suffix, exactName) && typeof bot.unequip === 'function') {
      try {
        await bot.unequip('hand');
      } catch {
        // ignore unequip error
      }
    }
    return null;
  }

  if (bot.heldItem && bot.heldItem.slot === tool.slot && bot.heldItem.name === tool.name) {
    return tool;
  }
  try {
    await bot.equip(tool, 'hand');
    return tool;
  } catch {
    return null;
  }
}

function isManMadeBuildingNeighbor(blockName) {
  const n = String(blockName || '').toLowerCase().replace(/^minecraft:/, '');
  if (!n || n === 'air' || n === 'cave_air' || n === 'void_air') return false;
  if (
    n.endsWith('_planks') ||
    n.endsWith('_stairs') ||
    n.endsWith('_slab') ||
    n.endsWith('_door') ||
    n.endsWith('_trapdoor') ||
    n.endsWith('_fence') ||
    n.endsWith('_fence_gate') ||
    n.endsWith('_bed') ||
    n.endsWith('_bricks') ||
    n.endsWith('_wall') ||
    n.endsWith('_carpet') ||
    n.endsWith('_wool') ||
    n.endsWith('_terracotta') ||
    n.endsWith('_concrete') ||
    n.includes('glass') ||
    n.startsWith('stripped_') ||
    n.includes('torch') ||
    n.includes('lantern') ||
    n.includes('chest') ||
    n.includes('furnace') ||
    n === 'barrel' ||
    n === 'crafting_table' ||
    n === 'note_block' ||
    n === 'cobblestone' ||
    n === 'ladder' ||
    n === 'bookshelf' ||
    n === 'anvil' ||
    n === 'smoker' ||
    n === 'cauldron'
  ) {
    return true;
  }
  return false;
}

/**
 * 判断某根原木是否属于人类/千年村庄建筑结构柱（严禁当成野生树木砍掉）：
 * 1. 落入已建成或施工中建筑保护区（bot._isProtectedBuildingBlock）
 * 2. 原木横置（axis=x/z，属于房梁而非直立树干）
 * 3. 同列原木上下及紧邻 1 格内存在木板/楼梯/火把/音符盒/石砖/围栏/箱子/门/玻璃等人造建材
 */
export function isLikelyBuildingStructureLog(bot, pos) {
  if (!bot || !pos) return false;
  if (typeof bot._isProtectedBuildingBlock === 'function' && bot._isProtectedBuildingBlock(pos.x, pos.y, pos.z)) {
    return true;
  }
  const baseBlk = bot.blockAt?.(pos);
  if (baseBlk && typeof baseBlk.getProperties === 'function') {
    const axis = String(baseBlk.getProperties()?.axis || '').toLowerCase();
    if (axis === 'x' || axis === 'z') return true;
  }
  const dirs = [
    [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    [0, 1, 0], [0, -1, 0],
  ];
  for (let dy = -1; dy <= 6; dy++) {
    const colPos = pos.offset(0, dy, 0);
    const colBlk = bot.blockAt?.(colPos);
    if (dy !== 0 && (!colBlk || !String(colBlk.name || '').endsWith('_log'))) {
      if (colBlk && isManMadeBuildingNeighbor(colBlk.name)) return true;
      if (dy > 0) break;
      continue;
    }
    if (typeof bot._isProtectedBuildingBlock === 'function' && bot._isProtectedBuildingBlock(colPos.x, colPos.y, colPos.z)) {
      return true;
    }
    for (const [dx, ddy, dz] of dirs) {
      const nb = bot.blockAt?.(colPos.offset(dx, ddy, dz));
      if (nb && isManMadeBuildingNeighbor(nb.name)) {
        return true;
      }
    }
  }
  return false;
}

const FALLING_HAZARD_BLOCKS = new Set(['sand', 'red_sand', 'gravel']);

export function hasAdjacentHazard(bot, pos, { checkCollapseAndWater = true } = {}) {
  const dirs = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
  ];
  for (const [dx, dy, dz] of dirs) {
    const b = bot.blockAt(pos.offset(dx, dy, dz));
    if (!b) continue;
    if (b.name === 'lava' || b.name === 'flowing_lava') return true;
    if (checkCollapseAndWater && (b.name === 'water' || b.name === 'flowing_water')) {
      // 仅当水流位于挖掘点上方或同高度侧面时拦截，避免挖穿地下暗河冲走人
      if (dy >= 0) return true;
    }
  }
  if (checkCollapseAndWater) {
    // 防头顶 1~2 格落沙/碎石塌方窒息
    for (const dy of [1, 2]) {
      const above = bot.blockAt(pos.offset(0, dy, 0));
      if (above && FALLING_HAZARD_BLOCKS.has(above.name)) return true;
    }
  }
  return false;
}

function isDroppedItemEntity(e) {
  if (!e || !e.position) return false;
  return e.name === 'item' || e.displayName === 'Item';
}

async function walkDirectlyToDrop(bot, drop, { maxMs = 950, signal } = {}) {
  if (!bot.entity?.position || !drop?.position) return;
  const start = Date.now();
  try {
    bot.setControlState('sprint', false);
    while (!signal?.aborted && Date.now() - start < maxMs) {
      const live = bot.entities?.[drop.id];
      if (!live || !live.position) break;
      if (live.position.distanceTo(bot.entity.position) <= 1.05) break;
      await bot.lookAt(live.position.offset(0, 0.2, 0), true);
      bot.setControlState('forward', true);
      await sleep(120);
    }
  } finally {
    bot.clearControlStates();
  }
}

/**
 * 轻量可靠拾取周边掉落物：
 * 1. 先等待高处原木/矿石落地（550ms）；
 * 2. 跳过挂在树冠高处（|dy|>2.5）不可达的掉落物；
 * 3. <=3.5 格直接朝向直走拾取（不走 A*），更远关闭 allowClearFoliage 且单物超时压到 2000ms。
 */
export async function collectNearbyDrops(bot, originPos, signal, { radius = 8, maxDrops = 6, careful = false, waitMs = 550, accept } = {}) {
  await sleepWithAbort(waitMs, signal);
  if (signal?.aborted || !bot.entity?.position) return;

  const anchor = originPos || bot.entity.position;
  const findDrops = () => {
    const botPos = bot.entity.position;
    return Object.values(bot.entities ?? {})
      .filter((e) => {
        if (!isDroppedItemEntity(e)) return false;
        if (accept && !accept(e)) return false;
        if (Math.abs(e.position.y - botPos.y) > 2.5) return false;
        return e.position.distanceTo(anchor) <= radius || e.position.distanceTo(botPos) <= radius - 1;
      })
      .sort((a, b) => a.position.distanceTo(botPos) - b.position.distanceTo(botPos));
  };

  let pickedAttempts = 0;
  const triedIds = new Set();

  while (pickedAttempts < maxDrops && !signal?.aborted) {
    const drops = findDrops().filter((d) => !triedIds.has(d.id));
    if (!drops.length) break;

    const drop = drops[0];
    triedIds.add(drop.id);
    pickedAttempts += 1;

    const curDist = drop.position.distanceTo(bot.entity.position);
    if (curDist <= (careful ? 0.85 : 1.25)) {
      await sleep(160);
      continue;
    }

    if (!careful && curDist <= 3.5 && Math.abs(drop.position.y - bot.entity.position.y) <= 1.8) {
      await walkDirectlyToDrop(bot, drop, { maxMs: 950, signal });
      await sleep(120);
      continue;
    }

    try {
      await gotoWithAbort(
        bot,
        new GoalNear(drop.position.x, drop.position.y, drop.position.z, 1),
        {
          allowClearFoliage: false,
          careful,
          timeoutMs: 2000,
          thinkTimeout: 700,
          searchRadius: 16,
          stuckTimeoutMs: 1200,
          signal,
        }
      );
    } catch {
      // ignore unreachable drop without long fallback
    }

    // 抵近后若掉落物仍在 3.5 格内，直走靠拢触发 MC 吸物碰撞箱
    const live = bot.entities?.[drop.id];
    if (careful && live && live.position.distanceTo(bot.entity.position) <= 1.5) await sleepWithAbort(180, signal);
    if (
      live && !careful &&
      !signal?.aborted &&
      live.position.distanceTo(bot.entity.position) <= 3.5 &&
      Math.abs(live.position.y - bot.entity.position.y) <= 1.6
    ) {
      await walkDirectlyToDrop(bot, live, { maxMs: 550, signal });
      await sleep(120);
    }
  }
}

export function choreThreat(bot) {
  return inTacticalCombat(bot) || Object.values(bot.entities ?? {}).some(e =>
    e !== bot.entity && isHostileThreatEntity(e) && e.metadata?.[9] !== 0 &&
    e.position.distanceTo(bot.entity.position) <= 7 && isEntityReachableForCombat(bot, e, 7));
}

export async function guardChore(bot, signal) {
  checkAborted(signal);
  if (!choreThreat(bot)) return;
  const tool = bot.heldItem;
  if (!inTacticalCombat(bot)) {
    await defendNearbyHostiles(bot, { signal, maxRange: 8, timeoutMs: 25000 });
  }
  while (inTacticalCombat(bot)) await sleepWithAbort(100, signal);
  checkAborted(signal);
  if (bot.health <= 0 || bot._client?.ended || choreThreat(bot)) throw new Error('worksite_unsafe');
  await stowShield(bot);
  const restored = tool && (bot.inventory.items().find(i => i === tool) ?? bot.inventory.items().find(i => i.name === tool.name));
  if (restored && restored !== bot.heldItem) await bot.equip(restored, 'hand');
}

// Continuous work samples inventory between macro calls. End a productive batch
// before unloading, then let the caller sample the lower baseline separately.
export function choreStorage(bot, chore, signal, baseState, sampled = false) {
  const state = baseState ?? bot._opKitContext?.baseState;
  const counted = name => chore === 'tree' ? name.endsWith('_log') :
    chore === 'fish' && ['cod', 'salmon', 'tropical_fish', 'pufferfish'].includes(name);
  let triedAt = Infinity;
  const storage = { deposited: 0, yieldBatch: false, async ready(progress) {
    checkAborted(signal);
    const free = bot.inventory.emptySlotCount?.() ?? 36;
    if (free > 2 || free >= triedAt || !isSharedChestsEnabled(state, bot)) return free > 0;
    const separate = signal && sampled && !baseState && state && bot.inventory.items().some(i => counted(i.name));
    if (separate && progress) return false;
    const back = bot.entity.position.floored();
    const result = await depositMacro(bot, { signal, baseState: state, chore });
    storage.deposited += result.deposited ?? 0;
    checkAborted(signal);
    if (bot.entity.position.distanceTo(back) > 2) {
      const distance = bot.entity.position.distanceTo(back);
      try {
        await gotoWithAbort(bot, new GoalNear(back.x, back.y, back.z, 1), {
          careful: true, signal, searchRadius: Math.ceil(distance) + 24, timeoutMs: Math.max(9000, distance * 600),
        });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        console.log('[Chore:storage] 存箱后返回原位失败，就地继续:', err?.message || err);
      }
    }
    await stowShield(bot);
    const after = bot.inventory.emptySlotCount();
    triedAt = after > 2 ? Infinity : after;
    storage.yieldBatch = Boolean(separate && result.ok);
    return !storage.yieldBatch && after > 0;
  } };
  return storage;
}

/** 砍树后在原树根处自动补种树苗（受 REPLANT_SAPLINGS 开关控制，默认开启；失败静默跳过） */
async function tryReplantSapling(bot, rootPos, logName, signal) {
  if (!isEnvFlagEnabled('REPLANT_SAPLINGS', true)) return false;
  if (!rootPos || signal?.aborted || !bot.entity?.position) return false;

  try {
    const items = bot.inventory?.items() ?? [];
    const preferredName = LOG_TO_SAPLING[logName];
    const sapling = items.find(i => i.name === preferredName);
    if (!sapling) return false;

    const soil = bot.blockAt(rootPos.offset(0, -1, 0));
    const space = bot.blockAt(rootPos);
    if (!soil || !SAPLING_SOIL_BLOCKS.has(soil.name) || isLikelyBuildingStructureLog(bot, rootPos) ||
        bot._isProtectedBuildingBlock?.(soil.position.x, soil.position.y, soil.position.z)) return false;
    if (!space || (space.name !== 'air' && space.name !== 'cave_air' && space.name !== 'void_air')) {
      return false;
    }
    if (bot.entity.position.distanceTo(rootPos.offset(0.5, 0.5, 0.5)) > 4.6) {
      try {
        await gotoWithAbort(bot, new GoalNear(rootPos.x, rootPos.y, rootPos.z, 2), {
          careful: true,
          timeoutMs: 3000,
          stuckTimeoutMs: 1400,
          signal,
        });
      } catch {
        checkAborted(signal);
      }
    }
    if (bot.entity.position.distanceTo(rootPos.offset(0.5, 0.5, 0.5)) > 4.6) return false;
    const freshSapling = (bot.inventory?.items() ?? []).find(i => i.name === preferredName);
    if (!freshSapling) return false;

    await bot.equip(freshSapling, 'hand');
    await bot.lookAt(soil.position.offset(0.5, 1.0, 0.5), true);
    if (signal?.aborted || bot.heldItem?.name !== preferredName || isLikelyBuildingStructureLog(bot, rootPos)) return false;
    await bot.placeBlock(soil, new Vec3(0, 1, 0));
    console.log(`[Macro:mine] 已自动补种树苗 ${sapling.name} @ (${rootPos.x},${rootPos.y},${rootPos.z})`);
    return true;
  } catch {
    return false;
  }
}

// Resolve the full vertical columns before the first cut. Removing a lower
// log must never hide the evidence of a protected post higher up the trunk.
function treeColumns(bot, pos, name) {
  let root = pos;
  while (root.y > pos.y - 32 && bot.blockAt(root.offset(0, -1, 0))?.name === name) root = root.offset(0, -1, 0);
  const candidates = [root];
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    const others = [root.offset(x, 0, 0), root.offset(x, 0, z), root.offset(0, 0, z)];
    if (candidates.length === 1 && others.every(p => bot.blockAt(p)?.name === name &&
        bot.blockAt(p.offset(0, 1, 0))?.name === name)) candidates.push(...others);
  }
  const columns = [];
  for (const base of candidates) {
    const soil = bot.blockAt(base.offset(0, -1, 0));
    if (!SAPLING_SOIL_BLOCKS.has(soil?.name) && !['mud', 'muddy_mangrove_roots', 'mangrove_roots', 'mycelium', 'snow_block'].includes(soil?.name)) return [];
    const logs = [];
    for (let y = 0; y <= 32; y++) {
      const p = base.offset(0, y, 0);
      if (bot.blockAt(p)?.name !== name) break;
      if (y === 32 || isLikelyBuildingStructureLog(bot, p)) return [];
      logs.push(p);
    }
    columns.push(logs);
  }
  return columns;
}

async function fellTree(bot, columns, name, signal, onLog) {
  let leaves = columns.length === 4 ? 16 : 8;
  const cut = async p => {
    await guardChore(bot, signal);
    const center = p.offset(0.5, 0.5, 0.5);
    const eye = () => bot.entity.position.offset(0, 1.62, 0);
    if (eye().distanceTo(center) > 4.5) {
      const feet = bot.entity.position.floored();
      if (p.y - feet.y > 5) return false;
      try {
        await gotoWithAbort(bot, new GoalNear(p.x, feet.y, p.z, 1), {
          signal, allowParkour: false, timeoutMs: 2400, stuckTimeoutMs: 1200,
        });
      } catch { checkAborted(signal); }
    }
    if (eye().distanceTo(center) > 4.5) return false;
    while (bot.world?.raycast) {
      const delta = center.minus(eye());
      const hit = bot.world.raycast(eye(), delta.normalize(), delta.norm());
      if (!hit || hit.position.equals(p)) break;
      if (leaves <= 0 || !hit.name.endsWith('_leaves') || String(hit.getProperties?.()?.persistent) === 'true' ||
          isLikelyBuildingStructureLog(bot, hit.position) || !bot.canDigBlock(hit)) return false;
      leaves--;
      await equipBestToolForBlock(bot, hit, { allowAutoRefill: false });
      checkAborted(signal);
      const fresh = bot.blockAt(hit.position);
      if (fresh?.name !== hit.name || isLikelyBuildingStructureLog(bot, hit.position) ||
          String(fresh.getProperties?.()?.persistent) === 'true') return false;
      await bot.dig(fresh, true);
    }
    const log = bot.blockAt(p);
    if (log?.name !== name || !bot.canDigBlock(log) || isLikelyBuildingStructureLog(bot, p)) return false;
    await equipBestToolForBlock(bot, log);
    await bot.lookAt(center, true);
    checkAborted(signal);
    if (bot.entity.position.floored().offset(0, -1, 0).equals(p) ||
        bot.blockAt(p)?.name !== name || isLikelyBuildingStructureLog(bot, p) ||
        hasAdjacentHazard(bot, p, { checkCollapseAndWater: false })) return false;
    await bot.dig(log, true);
    onLog();
    return true;
  };
  const roots = columns.map(c => c[0]);
  const height = Math.max(...columns.map(c => c.length));
  // Leave natural steps for tall trees. Ascend a 2x2 trunk in a spiral,
  // then walk down the same staircase before removing each support.
  const steps = [];
  const levels = Math.min(columns.length === 4 ? 24 : 1, height - 6);
  const removed = new Set();
  const chop = async p => {
    if (!p || removed.has(p)) return true;
    if (!await cut(p)) return false;
    removed.add(p);
    return true;
  };
  for (let y = 0; y < levels; y++) {
    const col = columns[y % columns.length];
    if (!col[y] || !await chop(col[y + 1]) || !await chop(col[y + 2])) break;
    const stand = col[y].offset(0, 1, 0);
    try {
      await gotoWithAbort(bot, new GoalBlock(stand.x, stand.y, stand.z), { signal, allowParkour: false, timeoutMs: 2300 });
    } catch { checkAborted(signal); break; }
    if (!bot.entity.position.floored().equals(stand)) break;
    steps.push(col[y]);
  }
  const first = Math.max(0, steps.length - 1);
  for (let y = first; y < height; y++) {
    const row = columns.map(c => c[y]).filter(p => p && !steps.includes(p));
    row.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
    for (const p of row) await chop(p);
  }
  while (steps.length) {
    const support = steps.pop();
    const lower = steps.at(-1)?.offset(0, 1, 0);
    const goal = lower ? new GoalBlock(lower.x, lower.y, lower.z) : new GoalCompositeAny(
      [0, -1, 1].flatMap((dy) =>
        [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => new GoalBlock(support.x + x, support.y + dy, support.z + z))
      ));
    try {
      await gotoWithAbort(bot, goal, { signal, allowParkour: false, timeoutMs: 2500 });
    } catch { checkAborted(signal); break; }
    await chop(support);
    if (lower) {
      for (const col of columns) {
        const p = col[support.y - roots[0].y - 1];
        if (p !== steps.at(-1)) await chop(p);
      }
    }
  }
  if (!removed.size) return;
  await collectNearbyDrops(bot, roots[0], signal, { careful: true, radius: 6, maxDrops: 10 });
  for (const root of roots) {
    if (removed.has(root)) await tryReplantSapling(bot, root, name, signal);
  }
}

const RARE_ORE_BLOCKS = new Set([
  'diamond_ore',
  'deepslate_diamond_ore',
  'emerald_ore',
  'deepslate_emerald_ore',
  'ancient_debris',
]);

/** 采集/砍树/挖矿宏（砍树支持 24->64->128 异步分级扫描与分段长途导航；挖矿保持<=48格露天过滤；防岩浆/防卡死/自动捡物/补种树苗） */
export async function mineMacro(bot, { target = 'log', count = 4, maxDistance, onRareMine, onProgress, signal, baseState } = {}) {
  checkAborted(signal);
  patchBotDigTimeFor121(bot);
  protectSpawners(bot);
  const targetNames = new Set(resolveMineTargets(target));
  if ([...targetNames].some(isSpawner)) return { ok: false, reason: 'protected_spawner', mined: 0 };
  const isTreeTarget = [...targetNames].some((n) => n.endsWith('_log'));
  const desired = Math.max(1, Math.min(64, Number(count) || 4));
  const defaultWoodRadius = Math.max(24, Math.min(256, Number(process.env.WOOD_SEARCH_RADIUS || 128) || 128));
  const maxScanRadius = isTreeTarget
    ? Math.max(12, Math.min(256, Number(maxDistance) || defaultWoodRadius))
    : Math.max(12, Math.min(48, Number(maxDistance) || 48));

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
  const failedColumns = new Set();
  const failedOreClusters = [];
  let mined = 0;
  let queuedTargets = [];
  const storage = choreStorage(bot, 'tree', signal, baseState, Boolean(onRareMine));

  const isCandidateEligible = (p, botPos, feet) => {
    if (failedKeys.has(`${p.x},${p.y},${p.z}`)) return false;
    if (isTreeTarget && failedColumns.has(`${p.x},${p.z}`)) return false;
    if (!isTreeTarget && failedOreClusters.some((fp) => fp.distanceTo(p) <= 3.8)) return false;
    // 严禁直挖自己脚底下，且严禁破坏任何已建成/施工中建筑保护区
    if (p.x === feet.x && p.z === feet.z && p.y === feet.y - 1) return false;
    if (typeof bot._isProtectedBuildingBlock === 'function' && bot._isProtectedBuildingBlock(p.x, p.y, p.z)) {
      return false;
    }
    if (hasAdjacentHazard(bot, p, { checkCollapseAndWater: !isTreeTarget })) return false;
    if (!isTreeTarget) {
      // 挖矿/采石必须至少有一面暴露在空气中且垂直落差合理，彻底杜绝穿墙锁地下死矿
      if (Math.abs(p.y - botPos.y) > 10) return false;
      if (!isExposedToAir(bot, p)) return false;
    } else {
      // 砍树严格过滤建筑木柱/房梁（人造建材邻接、横置原木、建筑保护区），绝不拆房子
      if (isLikelyBuildingStructureLog(bot, p)) return false;
      // 砍树近处过滤地下/高空悬空木块；远距离适当放宽山地地形高差
      const horizDist = Math.hypot(p.x - botPos.x, p.z - botPos.z);
      const minY = horizDist > 24 ? feet.y - 14 : feet.y - 4;
      const maxY = horizDist > 24 ? feet.y + 18 : feet.y + 10;
      if (p.y < minY || p.y > maxY) return false;
    }
    return true;
  };

  const scanTieredTargets = async () => {
    const botPos = bot.entity.position;
    const feet = botPos.floored();
    const radii = [];
    if (isTreeTarget) {
      for (const r of [24, 64, 128]) {
        if (r < maxScanRadius) radii.push(r);
      }
      if (!radii.includes(maxScanRadius)) radii.push(maxScanRadius);
    } else {
      if (maxScanRadius > 24) radii.push(24);
      radii.push(maxScanRadius);
    }

    for (let idx = 0; idx < radii.length; idx++) {
      checkAborted(signal);
      if (idx > 0) {
        // 扩大半径前让出事件循环，避免同步大范围 findBlocks 阻塞心跳
        await new Promise((resolve) => setImmediate(resolve));
        checkAborted(signal);
      }
      const radius = radii[idx];
      const scanCount = radius <= 24 ? 32 : radius <= 64 ? 48 : 64;
      const candidates = bot.findBlocks({
        matching: blockIds,
        maxDistance: radius,
        count: scanCount,
      });

      let usable = candidates.filter((p) => isCandidateEligible(p, botPos, feet));

      // 砍树按 (x, z) 归并，每棵树只取最底端贴地且未埋在地下的树干作为切入点
      if (isTreeTarget && usable.length > 0) {
        const byCol = new Map();
        for (const p of usable) {
          const ck = `${p.x},${p.z}`;
          const prev = byCol.get(ck);
          if (!prev || p.y < prev.y) {
            byCol.set(ck, p);
          }
        }
        usable = [...byCol.values()];
      }

      if (usable.length > 0) {
        return usable;
      }
    }
    return [];
  };

  let insufficientToolHits = 0;

  for (let attempt = 0; attempt < desired * 3 && mined < desired; attempt++) {
    checkAborted(signal);
    await guardChore(bot, signal);
    if (isTreeTarget) {
      if (!await storage.ready(mined)) break;
    } else if ((bot.inventory.emptySlotCount?.() ?? 36) === 0) {
      if (!await storage.ready(mined)) break;
    }
    const botPos = bot.entity.position;
    const feet = botPos.floored();

    queuedTargets = queuedTargets.filter((p) => {
      if (!isCandidateEligible(p, botPos, feet)) return false;
      const blk = bot.blockAt(p);
      return Boolean(blk && targetNames.has(blk.name));
    });

    if (!queuedTargets.length) {
      queuedTargets = await scanTieredTargets();
    }

    if (!queuedTargets.length) {
      console.log(`[Macro:mine] 附近 ${maxScanRadius} 格内没有更多可达/露天的 ${target} (已采 ${mined}/${desired})`);
      break;
    }

    queuedTargets.sort((a, b) => {
      const dyA = Math.abs(a.y - botPos.y);
      const dyB = Math.abs(b.y - botPos.y);
      const scoreA = a.distanceTo(botPos) + (isTreeTarget ? dyA * 2.6 : dyA * 1.6);
      const scoreB = b.distanceTo(botPos) + (isTreeTarget ? dyB * 2.6 : dyB * 1.6);
      return scoreA - scoreB;
    });

    const pos = queuedTargets.shift();
    const key = `${pos.x},${pos.y},${pos.z}`;
    const colKey = `${pos.x},${pos.z}`;
    const dist = botPos.distanceTo(pos);
    console.log(`[Macro:mine] 锁定目标 (${pos.x},${pos.y},${pos.z}) 距离=${dist.toFixed(1)} 格`);

    let inDigPhase = false;
    try {
      if (isTreeTarget && dist > 38) {
        // 远距离树干先按 34 格分段用 GoalXZ 逐步走近，保留停滞看门狗避免一次性大范围 A* 超时
        for (let seg = 0; seg < 5; seg++) {
          checkAborted(signal);
          const cur = bot.entity.position;
          const remHoriz = Math.hypot(pos.x - cur.x, pos.z - cur.z);
          if (remHoriz <= 36) break;
          const stepDist = Math.min(34, remHoriz - 12);
          if (stepDist < 10) break;
          const wpX = Math.round(cur.x + ((pos.x - cur.x) / remHoriz) * stepDist);
          const wpZ = Math.round(cur.z + ((pos.z - cur.z) / remHoriz) * stepDist);
          const beforeDist = cur.distanceTo(pos);
          await gotoWithAbort(bot, new GoalXZ(wpX, wpZ), {
            allowClearFoliage: true,
            timeoutMs: 18000,
            thinkTimeout: 1800,
            searchRadius: 56,
            stuckTimeoutMs: 3000,
            signal,
          });
          const afterDist = bot.entity.position.distanceTo(pos);
          if (afterDist > 38 && beforeDist - afterDist < 6) {
            throw new Error('Long-range wood approach made insufficient progress');
          }
        }
      }

      const curDist = bot.entity.position.distanceTo(pos);
      if (curDist > 3.6) {
        const adaptiveTimeoutMs = isTreeTarget
          ? Math.min(32000, Math.max(10000, Math.round(curDist * 850 + 5000)))
          : Math.min(20000, Math.max(9000, Math.round(curDist * 800 + 5000)));
        const navRadius = isTreeTarget
          ? Math.min(72, Math.max(48, Math.ceil(curDist) + 20))
          : Math.min(48, Math.ceil(curDist) + 16);
        try {
          await gotoWithAbort(bot, new GoalNear(pos.x, pos.y, pos.z, 2), {
            allowClearFoliage: true,
            timeoutMs: adaptiveTimeoutMs,
            thinkTimeout: isTreeTarget && curDist > 32 ? 1800 : 1500,
            searchRadius: navRadius,
            stuckTimeoutMs: 2800,
            signal,
          });
        } catch (pathErr) {
          if (signal?.aborted) throw pathErr;
          if (bot.entity.position.distanceTo(pos) > 4.4) {
            throw pathErr;
          }
        }
      }

      // 寻路结束后彻底停稳并清空残留移动控制状态，防止移动惯性或 pathfinder 残留打断 bot.dig()
      bot.pathfinder.setGoal(null);
      bot.clearControlStates();
      await sleep(120);

      const fresh = bot.blockAt(pos);
      if (
        !fresh ||
        !targetNames.has(fresh.name) ||
        hasAdjacentHazard(bot, pos, { checkCollapseAndWater: !isTreeTarget }) ||
        (typeof bot._isProtectedBuildingBlock === 'function' && bot._isProtectedBuildingBlock(pos.x, pos.y, pos.z)) ||
        (isTreeTarget && isLikelyBuildingStructureLog(bot, pos))
      ) {
        failedKeys.add(key);
        if (isTreeTarget) failedColumns.add(colKey);
        continue;
      }

      if (isTreeTarget) {
        const columns = treeColumns(bot, pos, fresh.name);
        failedColumns.add(colKey);
        for (const [root] of columns) failedColumns.add(root.x + ',' + root.z);
        if (columns.length) await fellTree(bot, columns, fresh.name, signal, () => { mined++; onProgress?.(mined, desired); });
        continue;
      }
      if (
        bot.entity.position.distanceTo(pos) > 4.6 ||
        !bot.canDigBlock(fresh) ||
        (bot.world?.raycast && !canDirectlySeeBlock(bot, fresh))
      ) {
        failedKeys.add(key);
        failedOreClusters.push(pos);
        continue;
      }

      inDigPhase = true;
      await equipBestToolForBlock(bot, fresh);
      checkAborted(signal);
      if (fresh.harvestTools && typeof fresh.canHarvest === 'function' && !fresh.canHarvest(bot.heldItem?.type ?? null)) {
        insufficientToolHits += 1;
        failedKeys.add(key);
        failedOreClusters.push(pos);
        console.log(`[Macro:mine] 跳过 ${fresh.name}：当前工具 (${bot.heldItem?.name || '空手'}) 等级不足，避免白挖销毁矿石`);
        continue;
      }
      await bot.lookAt(pos.offset(0.5, 0.5, 0.5), true);
      checkAborted(signal);
      await sleepWithAbort(80, signal);
      checkAborted(signal);
      const minedLogName = fresh.name;
      await bot.dig(fresh, true);
      mined += 1;
      onProgress?.(mined, desired);
      console.log(`[Macro:mine] 已挖掘 ${minedLogName} (${mined}/${desired})`);
      if (RARE_ORE_BLOCKS.has(minedLogName) && typeof onRareMine === 'function') {
        Promise.resolve(onRareMine({ block: minedLogName, pos })).catch(() => {});
      }

      // 矿石 3x3x3 矿脉 BFS 连锁挖掘：一口气采完当前伸手可达的同矿簇再统一拾取掉落物
      if (!isTreeTarget && minedLogName.includes('ore') && mined < desired) {
        const veinVisited = new Set([key]);
        const veinQueue = [pos];
        while (veinQueue.length > 0 && mined < desired) {
          checkAborted(signal);
          await guardChore(bot, signal);
          if ((bot.inventory.emptySlotCount?.() ?? 36) === 0) break;
          const curNode = veinQueue.shift();
          for (let ox = -1; ox <= 1 && mined < desired; ox++) {
            for (let oy = -1; oy <= 1 && mined < desired; oy++) {
              for (let oz = -1; oz <= 1 && mined < desired; oz++) {
                if (ox === 0 && oy === 0 && oz === 0) continue;
                const np = curNode.offset(ox, oy, oz);
                const nk = `${np.x},${np.y},${np.z}`;
                if (veinVisited.has(nk) || failedKeys.has(nk)) continue;
                veinVisited.add(nk);

                const curFeet = bot.entity.position.floored();
                if (np.x === curFeet.x && np.z === curFeet.z && np.y === curFeet.y - 1) continue;
                if (typeof bot._isProtectedBuildingBlock === 'function' && bot._isProtectedBuildingBlock(np.x, np.y, np.z)) continue;
                if (hasAdjacentHazard(bot, np)) continue;

                const nb = bot.blockAt(np);
                if (!nb || !targetNames.has(nb.name)) continue;
                if (
                  bot.entity.position.offset(0, 1.6, 0).distanceTo(np.offset(0.5, 0.5, 0.5)) > 4.5 ||
                  !bot.canDigBlock(nb) ||
                  (bot.world?.raycast && !canDirectlySeeBlock(bot, nb))
                ) {
                  continue;
                }

                await equipBestToolForBlock(bot, nb);
                checkAborted(signal);
                if (nb.harvestTools && typeof nb.canHarvest === 'function' && !nb.canHarvest(bot.heldItem?.type ?? null)) {
                  insufficientToolHits += 1;
                  failedKeys.add(nk);
                  continue;
                }
                await bot.lookAt(np.offset(0.5, 0.5, 0.5), true);
                checkAborted(signal);
                await bot.dig(nb, true);
                mined += 1;
                onProgress?.(mined, desired);
                veinQueue.push(np);
                console.log(`[Macro:mine] 矿脉连锁挖掘 ${nb.name} (${mined}/${desired})`);
                if (RARE_ORE_BLOCKS.has(nb.name) && typeof onRareMine === 'function') {
                  Promise.resolve(onRareMine({ block: nb.name, pos: np })).catch(() => {});
                }
              }
            }
          }
        }
      }

      inDigPhase = false;
      await collectNearbyDrops(bot, pos, signal);
    } catch (err) {
      if (err.name === 'AbortError' || signal?.aborted) throw err;
      failedKeys.add(key);
      if (isTreeTarget) failedColumns.add(colKey);
      else failedOreClusters.push(pos);
      if (inDigPhase) {
        console.warn(`[Macro:mine] 挖掘目标失败 (${pos.x},${pos.y},${pos.z}):`, err.message);
      } else {
        console.log(`[Macro:mine] 跳过不可达目标 (${pos.x},${pos.y},${pos.z}):`, err.message);
      }
    }
  }

  if (storage.yieldBatch) return { ok: true, target, mined, deposited: storage.deposited };
  if (isTreeTarget && mined >= desired) await storage.ready(mined);
  const normalizedMineKey = isTreeTarget ? 'log' : String(target || '').trim().toLowerCase();
  if (!bot._unreachableMineTargets) {
    bot._unreachableMineTargets = new Map();
  }
  if (mined > 0) {
    bot._unreachableMineTargets.delete(normalizedMineKey);
  } else if (normalizedMineKey) {
    bot._unreachableMineTargets.set(normalizedMineKey, {
      ts: Date.now(),
      pos: bot.entity?.position ? bot.entity.position.clone() : null,
      dim: bot.game?.dimension || null,
    });
  }

  console.log(`[Macro:mine] 完成挖掘 ${target}: ${mined}/${desired}`);
  return {
    ok: mined > 0,
    target,
    mined,
    deposited: storage.deposited,
    reason: mined > 0 ? 'ok' : (insufficientToolHits > 0 ? 'insufficient_tool_tier' : 'none_reachable'),
  };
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
      await safeCraft(bot, recipes[0], neededBatches, null);
      console.log(`[Macro:craft] 自动将 ${logName} 合成 ${planksName} x${neededBatches * 4}`);
      for (let w = 0; w < 6; w++) {
        current = countInventoryItems(bot, (i) => i.name.endsWith('_planks'));
        if (current >= minCount) return true;
        await sleep(40);
      }
    }
  }
  return current >= minCount;
}

/** 自动确保拥有至少 minCount 根木棍 */
async function ensureSticks(bot, mcData, minCount) {
  let current = countInventoryItems(bot, (i) => i.name === 'stick');
  if (current >= minCount) return true;

  const batches = Math.ceil((minCount - current) / 4);
  await ensurePlanks(bot, mcData, Math.max(2, batches * 2));
  const stickDef = mcData.itemsByName.stick;
  if (!stickDef) return false;
  const pick = findCraftableRecipe(bot, mcData, stickDef.id, batches * 4, null);
  if (!pick?.recipe) {
    const onePick = findCraftableRecipe(bot, mcData, stickDef.id, 1, null);
    if (!onePick?.recipe) return false;
    await safeCraft(bot, onePick.recipe, 1, null);
    console.log('[Macro:craft] 自动合成木棍 x4');
    for (let w = 0; w < 6; w++) {
      if (countInventoryItems(bot, (i) => i.name === 'stick') >= minCount) return true;
      await sleep(40);
    }
    return countInventoryItems(bot, (i) => i.name === 'stick') >= minCount;
  }

  const runBatches = pick.isMixed ? 1 : batches;
  await safeCraft(bot, pick.recipe, runBatches, null);
  console.log(`[Macro:craft] 自动合成木棍 x${runBatches * 4}`);
  if (pick.isMixed && batches > 1) {
    for (let b = 1; b < batches; b++) {
      const nextPick = findCraftableRecipe(bot, mcData, stickDef.id, 1, null);
      if (!nextPick?.recipe) break;
      await safeCraft(bot, nextPick.recipe, 1, null);
    }
  }
  for (let w = 0; w < 6; w++) {
    if (countInventoryItems(bot, (i) => i.name === 'stick') >= minCount) return true;
    await sleep(40);
  }
  return countInventoryItems(bot, (i) => i.name === 'stick') >= minCount;
}

const MILLENAIRE_CUSTOM_INSTRUMENTS = new Set(['banjo', 'didgeridoo', 'cow_bell', 'iron_xylophone']);

export function isMillenaireCustomNoteBlock(block) {
  if (!block || String(block.name || '') !== 'note_block') return false;
  const props = typeof block.getProperties === 'function' ? block.getProperties() : block._properties;
  return (
    String(props?.powered) === 'true' &&
    MILLENAIRE_CUSTOM_INSTRUMENTS.has(String(props?.instrument || '').toLowerCase())
  );
}

const INTERACTABLE_PLACE_BASE_RE = /(?:^|_)(?:chest|barrel|furnace|smoker|crafting_table|bed|door|trapdoor|gate|anvil|hopper|shulker_box|button|lever|lectern|enchanting_table|grindstone|loom|smithing_table|stonecutter|cartography_table|crafter|composter|cauldron|bell|dropper|dispenser|brewing_stand|jukebox|note_block|beacon)$/;

function isValidUtilitySupportBlock(below, itemName) {
  if (!below || below.boundingBox !== 'block') return false;
  const name = String(below.name || '');
  if (INTERACTABLE_PLACE_BASE_RE.test(name) && !isMillenaireCustomNoteBlock(below)) return false;
  if (itemName === 'torch' || itemName === 'soul_torch') {
    if (/(?:_leaves|_fence|_wall|_stairs)$/.test(name) || name === 'farmland' || name === 'dirt_path') return false;
    if (name.endsWith('_slab') && below.getProperties?.()?.type === 'bottom') return false;
  }
  return true;
}

/** 安全放置一个方块（工作台/熔炉/火把等）在 Bot 脚边 1~2 格的平坦地面上 */
export async function placeUtilityBlockNearBot(bot, itemName, signal) {
  const item = bot.inventory.items().find((i) => i.name === itemName);
  if (!item) return null;

  const feet = bot.entity.position.floored();
  const baseOffsets = [
    [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    [1, 0, 1], [1, 0, -1], [-1, 0, 1], [-1, 0, -1],
    [2, 0, 0], [-2, 0, 0], [0, 0, 2], [0, 0, -2],
    [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1],
    ...(itemName === 'torch' || itemName === 'soul_torch' ? [[0, 0, 0]] : []),
  ];
  const adjacentToChestOrDoor = (pos) => {
    for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nb = bot.blockAt(pos.offset(ax, 0, az));
      if (!nb) continue;
      if (sharedContainers.has(nb.name) || nb.name?.endsWith('_door')) return true;
    }
    return false;
  };
  // 优先选不紧贴箱子/门的空地，避免工作台正好堵在箱子正前方
  const offsets = itemName === 'torch' || itemName === 'soul_torch'
    ? baseOffsets
    : [...baseOffsets].sort((a, b) => {
        const pa = feet.offset(a[0], a[1], a[2]);
        const pb = feet.offset(b[0], b[1], b[2]);
        return Number(adjacentToChestOrDoor(pa)) - Number(adjacentToChestOrDoor(pb));
      });

  for (const [dx, dy, dz] of offsets) {
    checkAborted(signal);
    const placePos = feet.offset(dx, dy, dz);
    const space = bot.blockAt(placePos);
    const below = bot.blockAt(placePos.offset(0, -1, 0));
    if (!space || (space.name !== 'air' && space.name !== 'cave_air' && space.name !== 'short_grass')) continue;
    if (!isValidUtilitySupportBlock(below, itemName)) continue;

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
      if (bot.currentWindow && typeof bot.currentWindow.close === 'function') {
        try { bot.currentWindow.close(); } catch { /* ignore */ }
      }
    }
  }
  return null;
}

function isPassableInteractSpace(block) {
  if (!block) return false;
  if (block.name === 'lava' || block.name === 'flowing_lava') return false;
  return block.boundingBox === 'empty' || openDoor(block) || EXPOSED_AIR_BLOCKS.has(block.name);
}

function isSafeInteractFloor(block) {
  if (!block || block.boundingBox !== 'block' || block.name?.endsWith('_door')) return false;
  return (
    block.name !== 'lava' &&
    block.name !== 'flowing_lava' &&
    block.name !== 'cactus' &&
    block.name !== 'magma_block' &&
    block.name !== 'campfire' &&
    block.name !== 'soul_campfire' &&
    block.name !== 'fire' &&
    block.name !== 'soul_fire'
  );
}

export function canDirectlySeeBlock(bot, targetBlock) {
  if (!bot || !targetBlock?.position) return false;
  if (typeof bot.canSeeBlock === 'function') {
    try {
      return Boolean(bot.canSeeBlock(targetBlock));
    } catch {
      // fallback to lightweight LOS
    }
  }
  return hasLineOfSight(bot, targetBlock.position);
}

/**
 * 导航至可交互方块（箱子/熔炉/工作台）的开阔同侧可站立格：
 * - 先检查是否已在 3.8 格内且 bot.canSeeBlock(targetBlock) 为真，满足则直接就绪
 * - 否则筛选目标方块水平 1 格（及必要时同房间 2 格）无墙阻隔的站位，用 GoalCompositeAny(GoalBlock) 引导走门进入室内，避免停在墙外对着墙发呆
 * - 到达后二次校验 bot.canSeeBlock(targetBlock)，仍被墙阻挡则返回 { ok: false, reason: 'block_obstructed' }
 */
export async function navigateToInteractableBlock(
  bot,
  targetBlock,
  { maxReach = 3.8, allowClearFoliage = true, canOpenDoors = true, timeoutMs = 10000, searchRadius = 48, stuckTimeoutMs = 2800, signal, careful } = {}
) {
  checkAborted(signal);
  if (!bot?.entity?.position || !targetBlock?.position) {
    return { ok: false, reason: 'invalid_target_block' };
  }

  const freshInitial = bot.blockAt(targetBlock.position) || targetBlock;
  if (
    bot.entity.position.distanceTo(freshInitial.position) <= maxReach &&
    canDirectlySeeBlock(bot, freshInitial)
  ) {
    return { ok: true, block: freshInitial, alreadyInRange: true };
  }

  const tp = freshInitial.position;
  const origin = bot.entity.position;
  const isStandTileValid = (sx, sy, sz) => {
    const sp = new Vec3(sx, sy, sz);
    const floor = bot.blockAt(sp.offset(0, -1, 0));
    const feet = bot.blockAt(sp);
    const head = bot.blockAt(sp.offset(0, 1, 0));
    if (!isSafeInteractFloor(floor)) return false;
    if (!isPassableInteractSpace(feet) || !isPassableInteractSpace(head)) return false;
    // 若站位比目标高 1 格，需确保目标正上方未封顶（避免站在屋顶隔板上方）
    if (sy > tp.y) {
      const aboveTarget = bot.blockAt(tp.offset(0, 1, 0));
      if (aboveTarget && !isPassableInteractSpace(aboveTarget)) return false;
    }
    return true;
  };

  // Pass 1: 4 个水平紧邻格（同侧无墙阻隔）
  const adjOffsets = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const nearTiles = [];
  for (const [dx, dz] of adjOffsets) {
    for (const dy of [0, -1, 1]) {
      const sx = tp.x + dx;
      const sy = tp.y + dy;
      const sz = tp.z + dz;
      if (isStandTileValid(sx, sy, sz)) {
        nearTiles.push(new Vec3(sx, sy, sz));
      }
    }
  }

  // Pass 2: 若紧邻格全被占用（如箱子前有地毯/矮障碍），扩展至同房间 2 格内且中间无实心墙阻隔的站位
  let candidateTiles = nearTiles;
  if (!candidateTiles.length) {
    const roomTiles = [];
    const ring2Offsets = [
      [2, 0],
      [-2, 0],
      [0, 2],
      [0, -2],
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ];
    for (const [dx, dz] of ring2Offsets) {
      for (const dy of [0, -1, 1]) {
        const sx = tp.x + dx;
        const sy = tp.y + dy;
        const sz = tp.z + dz;
        if (!isStandTileValid(sx, sy, sz)) continue;
        if (Math.abs(dx) === 2 || Math.abs(dz) === 2) {
          const mx = tp.x + dx / 2;
          const mz = tp.z + dz / 2;
          const midLow = bot.blockAt(new Vec3(mx, tp.y, mz));
          const midEye = bot.blockAt(new Vec3(mx, sy + 1, mz));
          if (!isPassableInteractSpace(midLow) || !isPassableInteractSpace(midEye)) continue;
        } else {
          const cornerA = bot.blockAt(new Vec3(tp.x + dx, tp.y, tp.z));
          const cornerB = bot.blockAt(new Vec3(tp.x, tp.y, tp.z + dz));
          if (!isPassableInteractSpace(cornerA) && !isPassableInteractSpace(cornerB)) continue;
        }
        roomTiles.push(new Vec3(sx, sy, sz));
      }
    }
    candidateTiles = roomTiles;
  }

  candidateTiles.sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin));

  let goal = null;
  if (candidateTiles.length > 1 && typeof GoalCompositeAny === 'function' && typeof GoalBlock === 'function') {
    goal = new GoalCompositeAny(candidateTiles.slice(0, 8).map((p) => new GoalBlock(p.x, p.y, p.z)));
  } else if (candidateTiles.length >= 1 && typeof GoalBlock === 'function') {
    const best = candidateTiles[0];
    goal = new GoalBlock(best.x, best.y, best.z);
  } else if (typeof GoalGetToBlock === 'function') {
    goal = new GoalGetToBlock(tp.x, tp.y, tp.z);
  } else {
    goal = new GoalNear(tp.x, tp.y, tp.z, 1);
  }

  try {
    await gotoWithAbort(bot, goal, {
      careful,
      allowClearFoliage,
      canOpenDoors,
      searchRadius,
      timeoutMs,
      stuckTimeoutMs,
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    const afterErrBlock = bot.blockAt(tp) || freshInitial;
    if (
      bot.entity.position.distanceTo(tp) <= maxReach &&
      canDirectlySeeBlock(bot, afterErrBlock)
    ) {
      return { ok: true, block: afterErrBlock };
    }
    return { ok: false, reason: 'path_failed', error: err };
  }

  const freshFinal = bot.blockAt(tp) || freshInitial;
  if (bot.entity.position.distanceTo(tp) > 4.5 || !canDirectlySeeBlock(bot, freshFinal)) {
    return { ok: false, reason: 'block_obstructed', block: freshFinal };
  }
  return { ok: true, block: freshFinal };
}

/** 寻找附近工作台；若没有则自动合成并安全放置在脚边平地上 */
export async function ensureCraftingTable(bot, mcData, signal) {
  const tableId = bot.registry?.blocksByName?.crafting_table?.id;
  const tableBlock = tableId ? bot.findBlock({ matching: tableId, maxDistance: 24 }) : null;

  if (tableBlock) {
    const nav = await navigateToInteractableBlock(bot, tableBlock, { allowClearFoliage: true, signal });
    if (nav.ok) {
      return nav.block || bot.blockAt(tableBlock.position);
    }
    console.log(`[Macro:craft] 无法走到附近工作台开阔侧 (${nav.reason})，改在脚边放置`);
  }

  let tableItem = bot.inventory.items().find((i) => i.name === 'crafting_table');
  if (!tableItem) {
    const okPlanks = await ensurePlanks(bot, mcData, 4);
    if (!okPlanks) return null;
    const tableDef = mcData.itemsByName.crafting_table;
    const pick = tableDef ? findCraftableRecipe(bot, mcData, tableDef.id, 1, null) : null;
    if (!pick?.recipe) return null;
    await safeCraft(bot, pick.recipe, 1, null);
    console.log('[Macro:craft] 附近无工作台，已自动手搓 1 个工作台');
  }

  return await placeUtilityBlockNearBot(bot, 'crafting_table', signal);
}

/** 常见 1.21 道具与基础工具配方材料清单（用于自动从共享箱子借取缺失材料） */
const SHARED_CHEST_RECIPE_NEEDS = {
  bundle: { leather: 1, string: 1 },
  shield: { iron_ingot: 1, planks: 6 },
  barrel: { planks: 9 },
  composter: { planks: 6 },
  chiseled_bookshelf: { planks: 9 },
  fletching_table: { planks: 4, flint: 2 },
  campfire: { stick: 3, coal: 1, log: 3 },
  lantern: { iron_ingot: 1, coal: 1, stick: 1 },
  stonecutter: { iron_ingot: 1, stone: 3 },
  smoker: { furnace: 1, log: 4 },
  smithing_table: { planks: 4, iron_ingot: 2 },
  grindstone: { planks: 2, stick: 2, stone: 3 },
  blast_furnace: { iron_ingot: 5, smooth_stone: 3, furnace: 1 },
  cartography_table: { planks: 4, paper: 2 },
  lectern: { planks: 4, bookshelf: 1 },
  loom: { planks: 2, string: 2 },
  lightning_rod: { copper_ingot: 3 },
  brush: { feather: 1, copper_ingot: 1, stick: 1 },
  spyglass: { amethyst_shard: 1, copper_ingot: 2 },
  crafter: { iron_ingot: 5, crafting_table: 1, redstone: 2, dropper: 1 },
  fishing_rod: { stick: 3, string: 2 },
  bucket: { iron_ingot: 3 },
  shears: { iron_ingot: 2 },
  bow: { stick: 3, string: 3 },
  arrow: { flint: 1, stick: 1, feather: 1 },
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

// 两半映射到同一份库存。读箱顺序不继承存箱的建筑优先级。
function chestStockIndex(baseState) {
  const index = new Map();
  for (const record of baseState?.getSharedChests?.() || []) {
    index.set(posKey(record), record);
    if (record.secondary) index.set(posKey(record.secondary), record);
  }
  return index;
}

function hasStock(record, matches) {
  return Object.entries(record?.items || {}).some(([name, count]) => count > 0 && matches(name));
}

function localWarehouses(bot, baseState) {
  return (baseState?.getWarehouses?.() || []).filter(w =>
    w.dimension === getBotDimensionNormalized(bot) && w.world === (bot.game?.worldName || 'world'));
}

function sharedChestGroups(bot, baseState, radius) {
  const chestIds = sharedContainerIds(bot);
  const origin = bot.entity.position;
  const warehouses = localWarehouses(bot, baseState);
  const primary = [], fallback = [], seen = new Set();
  const add = (p, known = false) => {
    const key = p.toString();
    if (seen.has(key) || bot.isTempChestPos?.(p)) return;
    const inside = warehouses.length && baseState.isWarehouseChest(p, warehouses);
    if (known && !inside && (!warehouses.length || baseState.isWarehouseChest(p))) return;
    const block = bot.blockAt(p);
    if (block ? !sharedContainers.has(block.name) : !known) return;
    const pair = block ? normalizeChestPair(p, extractChestBlockOpts(block)) : null;
    const pairId = pair?.pairKey ? `pair:${pair.pairKey}` : null;
    if (pairId && seen.has(pairId)) return;
    if (pair?.secondary && [pair.primary, pair.secondary].some(q => bot.isTempChestPos?.(new Vec3(q.x, q.y, q.z)))) return;
    seen.add(key);
    if (pairId) seen.add(pairId);
    (inside ? primary : fallback).push(block || { position: p });
  };
  const find = options => chestIds.length ? bot.findBlocks?.({ matching: chestIds, ...options }) || [] : [];
  // Also discover player-added containers outside the bot's local search radius.
  for (const w of warehouses) {
    const point = new Vec3((w.minX+w.maxX)/2, (w.minY+w.maxY)/2, (w.minZ+w.maxZ)/2).floored();
    const maxDistance = Math.ceil(point.distanceTo(new Vec3(w.maxX, w.maxY, w.maxZ))) + 1;
    const count = (w.maxX-w.minX+1)*(w.maxY-w.minY+1)*(w.maxZ-w.minZ+1);
    for (const p of find({ point, maxDistance, count })) {
      if (baseState.isWarehouseChest(p, [w])) add(p);
    }
  }
  for (const p of find({ maxDistance: radius, count: 10 })) add(p);
  if (warehouses.length) {
    for (const c of baseState.getSharedChests()) add(new Vec3(c.x, c.y, c.z), true);
    for (const blk of primary) baseState.registerSharedChest(blk.position, extractChestBlockOpts(blk, bot.game?.dimension));
  }
  const nearest = (a, b) => a.position.distanceTo(origin) - b.position.distanceTo(origin);
  return [primary.sort(nearest), fallback.sort(nearest)].filter(group => group.length);
}

async function stepThroughOpenDoor(bot, doorPos, chestPos, warehouse, signal) {
  if (typeof bot.lookAt !== 'function' || typeof bot.setControlState !== 'function') return false;
  const { minX, maxX, minZ, maxZ } = warehouse;
  const center = new Vec3((minX + maxX) / 2, doorPos.y, (minZ + maxZ) / 2);
  const candidates = [
    new Vec3(1, 0, 0),
    new Vec3(-1, 0, 0),
    new Vec3(0, 0, 1),
    new Vec3(0, 0, -1),
  ]
    .map(d => ({ dir: d, pos: doorPos.plus(d) }))
    .filter(({ pos: n }) => {
      if (n.x < minX || n.x > maxX || n.z < minZ || n.z > maxZ) return false;
      const low = bot.blockAt(n);
      const high = bot.blockAt(n.offset(0, 1, 0));
      const floor = bot.blockAt(n.offset(0, -1, 0));
      return isPassableInteractSpace(low) && isPassableInteractSpace(high) && isSafeInteractFloor(floor);
    })
    .sort((a, b) => (a.pos.distanceTo(chestPos) + a.pos.distanceTo(center)) - (b.pos.distanceTo(chestPos) + b.pos.distanceTo(center)));
  const pick = candidates[0];
  if (!pick) return false;
  const { dir, pos: inside } = pick;
  // Offset away from the open door leaf (0.1875 thick) along the perpendicular axis.
  let offX = 0.5;
  let offZ = 0.5;
  const shape = bot.blockAt(doorPos)?.shapes?.[0];
  if (Array.isArray(shape) && shape.length >= 6) {
    if (dir.z !== 0) {
      if (shape[0] >= 0.5) offX = 0.35;
      else if (shape[3] <= 0.5) offX = 0.65;
    } else if (dir.x !== 0) {
      if (shape[2] >= 0.5) offZ = 0.35;
      else if (shape[5] <= 0.5) offZ = 0.65;
    }
  }
  const outsideEntry = doorPos.minus(dir).offset(offX, 0, offZ);
  const insideTarget = inside.offset(offX, 0, offZ);
  if (bot.entity.position.distanceTo(insideTarget) <= 0.7) return true;
  const walkTo = async (pt, maxMs, tol) => {
    await bot.lookAt(pt.offset(0, 1.62, 0), true);
    checkAborted(signal);
    bot.setControlState('sprint', false);
    bot.setControlState('forward', true);
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
      checkAborted(signal);
      if (Math.hypot(bot.entity.position.x - pt.x, bot.entity.position.z - pt.z) <= tol) break;
      await bot.lookAt(pt.offset(0, 1.62, 0), true);
      await sleep(50);
    }
    bot.setControlState('forward', false);
  };
  try {
    bot.pathfinder?.setGoal?.(null);
    // Align in front of the clear doorway gap first so side fences/door leaf never snag the hitbox.
    if (bot.entity.position.distanceTo(outsideEntry) <= 2.2) {
      await walkTo(outsideEntry, 800, 0.25);
    }
    await walkTo(insideTarget, 1400, 0.5);
  } finally {
    bot.setControlState('forward', false);
  }
  return Math.hypot(bot.entity.position.x - insideTarget.x, bot.entity.position.z - insideTarget.z) <= 1.0;
}

async function openWarehouseDoor(bot, chest, warehouse, options) {
  if (!bot.activateBlock || !bot.findBlocks) return false;
  const matching = bot.registry.blocksArray.filter(b => woodenDoor(b.name)).map(b => b.id);
  const { minX, minY, minZ, maxX, maxY, maxZ } = warehouse;
  const point = new Vec3(minX, minY, minZ).plus(new Vec3(maxX, maxY, maxZ)).scaled(0.5).floored();
  const maxDistance = Math.ceil(point.distanceTo(new Vec3(maxX, maxY, maxZ))) + 1;
  const origin = bot.entity.position;
  const cost = p => origin.distanceTo(p) + p.distanceTo(chest.position);
  const doors = bot.findBlocks({ point, matching, maxDistance, count: 64 })
    .filter(p => p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY && p.z >= minZ && p.z <= maxZ)
    .sort((a,b) => cost(a) - cost(b));
  for (const p of doors) {
    checkAborted(options.signal);
    const door = bot.blockAt(p);
    if (!woodenDoor(door?.name) || door.getProperties()?.half !== 'lower') continue;
    try {
      if (bot.entity.position.distanceTo(p) > 2.5 || !canDirectlySeeBlock(bot, door)) {
        await gotoWithAbort(bot, new GoalGetToBlock(p.x, p.y, p.z), options);
      }
      const fresh = bot.blockAt(p);
      if (fresh?.name !== door.name || bot.entity.position.distanceTo(p) > 2.5) continue;
      if (!openDoor(fresh)) {
        if (!canDirectlySeeBlock(bot, fresh)) continue;
        checkAborted(options.signal);
        await bot.activateBlock(fresh);
        for (let tick = 0; tick < 20; tick++) {
          await sleep(50);
          checkAborted(options.signal);
          if (openDoor(bot.blockAt(p))) break;
        }
      }
      if (openDoor(bot.blockAt(p))) {
        await stepThroughOpenDoor(bot, p, chest.position, warehouse, options.signal);
        return true;
      }
    } catch (err) {
      if (err?.name === 'AbortError' || options.signal?.aborted) throw err;
    }
  }
  return false;
}

/**
 * 通用木门脱困与穿门助手（进屋/出门/屋内跨房找门/卡在门框内均适用）：
 * - 先在脚下与 3.2 格内找木门；若未找到则在 12 格内查找最近木门并先走到门前；
 * - 若门关闭则右键推开，再按门扇碰撞箱 shapes[0] 偏移避开 0.1875 厚的门板，直线平稳迈出到门对面可站立格。
 */
export async function tryPassBlockingDoor(bot, targetPos = null, signal = null) {
  if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return { ok: false, reason: 'no_bot' };
  checkAborted(signal);
  let pos = bot.entity.position;
  const feet = pos.floored();

  // 1) 先查脚下与 3.2 格内贴身木门；2) 若在较大房间内（门距自己 3~12 格），经 findBlocks 查找最近木门
  const doors = [];
  const seenDoors = new Set();
  const pushDoorCandidate = (p) => {
    const k = `${p.x},${p.y},${p.z}`;
    if (seenDoors.has(k)) return;
    const blk = bot.blockAt(p);
    if (!woodenDoor(blk?.name)) return;
    const half = blk.getProperties?.()?.half;
    if (half === 'upper') return;
    seenDoors.add(k);
    const distMe = pos.distanceTo(p.offset(0.5, 0.5, 0.5));
    const distTarget = targetPos ? p.distanceTo(targetPos) : 0;
    doors.push({ pos: p.clone(), blk, distMe, distTarget });
  };

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        pushDoorCandidate(feet.offset(dx, dy, dz));
      }
    }
  }
  if (!doors.length && typeof bot.findBlocks === 'function' && bot.registry?.blocksArray) {
    const doorIds = bot.registry.blocksArray.filter((b) => woodenDoor(b.name)).map((b) => b.id);
    if (doorIds.length) {
      const hits = bot.findBlocks({ matching: doorIds, maxDistance: 12, count: 24 }) || [];
      for (const hp of hits) {
        if (Math.abs(hp.y - feet.y) <= 2) pushDoorCandidate(hp);
      }
    }
  }
  if (!doors.length) return { ok: false, reason: 'no_nearby_door' };
  doors.sort(
    (a, b) =>
      (a.distMe < 0.9 ? -1 : 0) - (b.distMe < 0.9 ? -1 : 0) ||
      (a.distMe + a.distTarget * 0.35) - (b.distMe + b.distTarget * 0.35)
  );

  for (const picked of doors.slice(0, 3)) {
    checkAborted(signal);
    const doorPos = picked.pos;
    // 若门距离 > 2.4 格，先走近到门前再推门
    pos = bot.entity.position;
    if (pos.distanceTo(doorPos.offset(0.5, 0.5, 0.5)) > 2.4 && bot.pathfinder && typeof GoalGetToBlock === 'function') {
      try {
        await gotoWithAbort(bot, new GoalGetToBlock(doorPos.x, doorPos.y, doorPos.z), {
          careful: false,
          canOpenDoors: true,
          timeoutMs: 6000,
          stuckTimeoutMs: 2200,
          signal,
        });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
      }
      pos = bot.entity.position;
      if (pos.distanceTo(doorPos.offset(0.5, 0.5, 0.5)) > 3.2) continue;
    }

    let door = bot.blockAt(doorPos) || picked.blk;
    // 若门关闭则先推开
    if (!openDoor(door) && typeof bot.activateBlock === 'function') {
      try {
        await bot.lookAt?.(doorPos.offset(0.5, 0.8, 0.5), true);
        checkAborted(signal);
        await bot.activateBlock(door);
        for (let tick = 0; tick < 16; tick++) {
          await sleep(50);
          checkAborted(signal);
          const fresh = bot.blockAt(doorPos);
          if (fresh && openDoor(fresh)) {
            door = fresh;
            break;
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
      }
    }
    door = bot.blockAt(doorPos) || door;
    if (!openDoor(door)) continue;

    // 选择穿过门的目标侧：优先朝向 targetPos 且与当前站位异侧的空旷可站立格
    pos = bot.entity.position;
    const cardinal = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
    const passableTile = (p) => {
      const floor = bot.blockAt(p.offset(0, -1, 0));
      const low = bot.blockAt(p);
      const high = bot.blockAt(p.offset(0, 1, 0));
      return isSafeInteractFloor(floor) && isPassableInteractSpace(low) && isPassableInteractSpace(high);
    };
    const sideChoices = [];
    for (const dir of cardinal) {
      const exitTile = doorPos.plus(dir);
      if (!passableTile(exitTile)) continue;
      const fromBotVec = exitTile.offset(0.5, 0, 0.5).minus(pos);
      const curToDoor = doorPos.offset(0.5, 0, 0.5).minus(pos);
      const crossDot = curToDoor.x * dir.x + curToDoor.z * dir.z;
      const targetDist = targetPos ? exitTile.offset(0.5, 0, 0.5).distanceTo(targetPos) : 0;
      const openSky = (() => {
        for (let sy = 2; sy <= 6; sy++) {
          const b = bot.blockAt(exitTile.offset(0, sy, 0));
          if (b && b.boundingBox === 'block') return 0;
        }
        return 1;
      })();
      const score =
        (crossDot > 0.15 ? 40 : 0) +
        (targetPos ? -targetDist * 3 : openSky * 15) +
        (fromBotVec.norm() > 0.8 ? 5 : 0);
      sideChoices.push({ dir, exitTile, score });
    }
    sideChoices.sort((a, b) => b.score - a.score);
    const chosen = sideChoices[0];
    if (!chosen) return { ok: true, openedOnly: true, doorPos };

    if (typeof bot.lookAt !== 'function' || typeof bot.setControlState !== 'function') {
      return { ok: true, openedOnly: true, doorPos, exitPos: chosen.exitTile };
    }

    let offX = 0.5;
    let offZ = 0.5;
    const shape = door?.shapes?.[0];
    if (Array.isArray(shape) && shape.length >= 6) {
      if (chosen.dir.z !== 0) {
        if (shape[0] >= 0.5) offX = 0.32;
        else if (shape[3] <= 0.5) offX = 0.68;
      } else if (chosen.dir.x !== 0) {
        if (shape[2] >= 0.5) offZ = 0.32;
        else if (shape[5] <= 0.5) offZ = 0.68;
      }
    }

    const entryTile = doorPos.minus(chosen.dir).offset(offX, 0, offZ);
    const exitPt = chosen.exitTile.offset(offX, 0, offZ);
    const walkStep = async (pt, maxMs, tol) => {
      await bot.lookAt(pt.offset(0, 1.5, 0), true);
      checkAborted(signal);
      bot.setControlState('sprint', false);
      bot.setControlState('forward', true);
      const deadline = Date.now() + maxMs;
      while (Date.now() < deadline) {
        checkAborted(signal);
        if (Math.hypot(bot.entity.position.x - pt.x, bot.entity.position.z - pt.z) <= tol) break;
        await bot.lookAt(pt.offset(0, 1.5, 0), true);
        await sleep(50);
      }
      bot.setControlState('forward', false);
    };

    try {
      bot.pathfinder?.setGoal?.(null);
      if (pos.distanceTo(doorPos.offset(0.5, 0, 0.5)) > 0.7 && pos.distanceTo(entryTile) <= 2.2) {
        await walkStep(entryTile, 750, 0.28);
      }
      await walkStep(exitPt, 1500, 0.48);
    } finally {
      bot.setControlState('forward', false);
    }
    const crossed = Math.hypot(bot.entity.position.x - exitPt.x, bot.entity.position.z - exitPt.z) <= 1.1;
    return { ok: true, crossed, doorPos, exitPos: chosen.exitTile };
  }
  return { ok: false, reason: 'door_not_passed' };
}

async function approachSharedChest(bot, chest, signal, baseState, careful = false) {
  const distance = bot.entity.position.distanceTo(chest.position);
  const warehouse = localWarehouses(bot, baseState).find(w => baseState.isWarehouseChest(chest.position, [w]));
  const options = {
    careful,
    signal,
    searchRadius: Math.max(48, Math.ceil(distance) + 16),
    timeoutMs: Math.max(10000, Math.ceil(distance * 500)),
    stuckTimeoutMs: warehouse ? 5500 : 2800,
  };
  let nav = await navigateToInteractableBlock(bot, chest, options);
  if (!nav.ok && warehouse) {
    if (await openWarehouseDoor(bot, chest, warehouse, { ...options, careful: false })) {
      await sleep(150);
    }
    nav = await navigateToInteractableBlock(bot, chest, { ...options, careful: false, stuckTimeoutMs: 6000 });
  }
  if (!nav.ok) return nav;
  const block = bot.blockAt(chest.position);
  return sharedContainers.has(block?.name) && !bot.isTempChestPos?.(chest.position)
    ? { ok: true, block } : { ok: false, reason: 'missing_chest' };
}

const openContainerSeq = new WeakMap();

const NON_BLOCKING_LID_RE = /(?:chest|glass|slab|stairs|fence|wall|pane|bars|leaves|bed|carpet|banner|sign|lantern|hopper|anvil|cauldron|enchanting_table|lectern|bell|piston|shulker_box|ice|glowstone|sea_lantern|beacon|composter|grindstone|stonecutter|daylight_detector|trapdoor|door|gate)/;

function isSingleChestLidBlocked(bot, pos) {
  if (!pos || typeof bot?.blockAt !== 'function') return false;
  const above = bot.blockAt(pos.offset(0, 1, 0));
  if (!above || above.boundingBox !== 'block' || above.transparent === true) return false;
  return !NON_BLOCKING_LID_RE.test(String(above.name || ''));
}

function isChestLidBlocked(bot, block) {
  if (!block?.position) return false;
  if (block.name !== 'chest' && block.name !== 'trapped_chest') return false;
  const pair = normalizeChestPair(block.position, extractChestBlockOpts(block));
  return [pair?.primary, pair?.secondary].some(p => p && isSingleChestLidBlocked(bot, new Vec3(p.x, p.y, p.z)));
}

function slotCapacity(slot, item) {
  if (!slot) return item.stackSize || 64;
  if (slot.type !== item.type || slot.metadata !== item.metadata ||
      !isDeepStrictEqual(slot.nbt, item.nbt) || !isDeepStrictEqual(slot.components, item.components)) return 0;
  return Math.max(0, (slot.stackSize || 64) - slot.count);
}

function rangeCapacity(container, item, start, end) {
  if (!Array.isArray(container?.slots) || !Number.isFinite(start) || !Number.isFinite(end)) {
    return item?.count || 0;
  }
  let room = 0;
  for (let i = start; i < end && room < item.count; i++) {
    room += slotCapacity(container.slots[i], item);
  }
  return room;
}

async function cleanupContainerCursor(bot, container) {
  if (!container?.selectedItem || !Array.isArray(container?.slots)) return;
  try {
    // putSelectedItemRange 在空间不足时会把余量丢到 -999。只点可接收的槽，熔炉不作通用储物箱。
    const ranges = [[container.inventoryStart, container.inventoryEnd]];
    if (!container.outputItem) ranges.push([0, container.inventoryStart]);
    for (const [start, end] of ranges) {
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      for (let i = start; i < end && container.selectedItem; i++) {
        if (slotCapacity(container.slots[i], container.selectedItem) > 0) await bot.clickWindow(i, 0, 0);
      }
    }
  } catch {
    // best-effort cursor return
  }
}

/** 带超时保护的容器打开封装，防止 mineflayer 默认 20s windowOpen 卡死并抛出未捕获异常 */
export async function openContainerWithTimeout(
  bot,
  block,
  { timeoutMs = 7000, opener = 'openContainer', signal } = {}
) {
  checkAborted(signal);
  let settled = false;
  let timer = null;
  let onAbort = null;

  if (bot.isTempChestPos?.(block?.position)) {
    return { container: null, timedOut: false, error: new Error('施工箱不参与仓储') };
  }
  const openFn = typeof bot?.[opener] === 'function' ? bot[opener].bind(bot) : null;
  if (!openFn) {
    return { container: null, timedOut: false, error: new Error(`Missing bot.${opener}`) };
  }

  // 主手的营造权杖会被 Paper 插件优先处理右键，导致开箱超时甚至误触预览。
  // 只切快捷栏，不用 unequip（背包满时 Mineflayer 可能把手持物丢出去）。
  if (isBuildingWand(bot.heldItem)) {
    const first = bot.QUICK_BAR_START ?? 36;
    const bar = bot.inventory.slots.slice(first, first + 9);
    const empty = bar.findIndex(item => !item);
    const slot = empty >= 0 ? empty : bar.findIndex(item => !isBuildingWand(item));
    if (slot < 0) return { container: null, timedOut: false, error: new Error('没有可切换的普通快捷栏') };
    bot.setQuickBarSlot(slot);
  }

  const mySeq = (openContainerSeq.get(bot) || 0) + 1;
  openContainerSeq.set(bot, mySeq);
  if (bot.currentWindow && typeof bot.currentWindow.close === 'function') {
    try {
      bot.currentWindow.close();
    } catch {
      // ignore stale window close error
    }
  }

  const rawPromise = Promise.resolve().then(() => openFn(block));
  rawPromise.then(
    (win) => {
      if (
        settled &&
        win &&
        typeof win.close === 'function' &&
        openContainerSeq.get(bot) === mySeq &&
        (!bot.currentWindow || bot.currentWindow === win)
      ) {
        try {
          win.close();
        } catch {
          // ignore late close error
        }
      }
    },
    () => {}
  );

  try {
    const container = await Promise.race([
      rawPromise,
      new Promise((_, reject) => {
        if (signal) {
          onAbort = () => {
            const err = new Error('Macro aborted');
            err.name = 'AbortError';
            reject(err);
          };
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener('abort', onAbort, { once: true });
        }
        timer = setTimeout(() => {
          const err = new Error(`windowOpen timed out after ${timeoutMs}ms`);
          err.code = 'CHEST_OPEN_TIMEOUT';
          reject(err);
        }, timeoutMs);
      }),
    ]);
    settled = true;
    return { container, timedOut: false, error: null };
  } catch (err) {
    settled = true;
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    const msg = String(err?.message || '').toLowerCase();
    const timedOut = err?.code === 'CHEST_OPEN_TIMEOUT' || msg.includes('windowopen') || msg.includes('timeout');
    return { container: null, timedOut, error: err };
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort && signal) signal.removeEventListener('abort', onAbort);
  }
}

/** 合成后轮询等待背包物品栏同步（最多 800ms），避免紧接着 give/equip 找不到刚合成的物品 */
async function waitForCraftedItemSync(bot, itemName, prevCount, signal, { timeoutMs = 800, pollMs = 80 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const curCount = countInventoryItems(bot, (i) => i.name === itemName);
    if (curCount > prevCount) return true;
    const remain = deadline - Date.now();
    if (remain <= 0) break;
    await sleepWithAbort(Math.min(pollMs, remain), signal);
  }
  return countInventoryItems(bot, (i) => i.name === itemName) > prevCount;
}

// ChestSort 1.3 把 500ms 内点两次空槽视为整理。默认 withdraw 拿起整组、
// 往背包空格放一份、再点空的原槽，会在放回前重排木桶，甚至把旁边物品带走。
// 拆分时右键取半，在原槽始终留一份。余量只放回原槽，不等定时器也不改插件。
async function withdrawStack(bot, container, item, count) {
  if (count >= item.count || !Number.isInteger(item.slot) || !container.slots) {
    return container.withdraw(item.type, null, count);
  }
  const { slots, inventoryStart, inventoryEnd } = container;
  const from = item.slot;
  let dest = -1;
  for (let i = inventoryStart; i < inventoryEnd; i++) {
    if (!slots[i]) {
      if (dest < 0) dest = i;
    } else if (slotCapacity(slots[i], item) >= count) {
      dest = i;
      break;
    }
  }
  if (dest < 0) throw new Error('背包没有足够空间');
  while (count > 0) {
    if (container.selectedItem || slots[from]?.type !== item.type || slots[from].count <= count) {
      throw new Error('取物时箱内物品已变化');
    }
    await bot.clickWindow(from, 1, 0);
    const half = container.selectedItem?.count;
    if (!half) throw new Error('未能拆分箱内物品');
    if (half <= count) {
      await bot.clickWindow(dest, 0, 0);
      count -= half;
    } else {
      for (let i = 0; i < count; i++) await bot.clickWindow(dest, 1, 0);
      await bot.clickWindow(from, 0, 0);
      return;
    }
  }
}

const OP_CHEST_SCAN_PREFIX = '[GC_CHEST_SCAN]';
const opChestScanCooldown = new WeakMap();
let opChestScanSeq = 0;

function canAttemptOpChestScan(bot) {
  if (!bot || typeof bot.chat !== 'function' || typeof bot.on !== 'function' || typeof bot.off !== 'function') {
    return false;
  }
  // 离线 Mock 单测若未显式声明支持 OP 扫描且无真实协议客户端，直接走原有逻辑避免 900ms 等待
  if (!bot._client && bot._supportsOpChestScan !== true) return false;
  const blockedUntil = opChestScanCooldown.get(bot) || 0;
  return Date.now() >= blockedUntil;
}

function runSingleOpChestScanCmd(bot, cmd, reqId, timeoutMs = 900) {
  return new Promise((resolve) => {
    const chunks = new Map();
    let expectedTotal = null;
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      bot.off('messagestr', onMsg);
      resolve(res);
    };
    const header = `${OP_CHEST_SCAN_PREFIX}${reqId}:`;
    const onMsg = (message, position) => {
      if (position === 'chat' || typeof message !== 'string' || !message.startsWith(header)) return;
      const rest = message.slice(header.length);
      const colonIdx = rest.indexOf(':');
      if (colonIdx <= 0) return;
      const frac = rest.slice(0, colonIdx).split('/');
      const idx = Number(frac[0]);
      const total = Number(frac[1]);
      if (!Number.isInteger(idx) || !Number.isInteger(total) || idx < 1 || total < 1) return;
      try {
        const parsed = JSON.parse(rest.slice(colonIdx + 1));
        chunks.set(idx, Array.isArray(parsed?.c) ? parsed.c : []);
        expectedTotal = total;
        if (chunks.size >= expectedTotal) {
          const all = [];
          for (let k = 1; k <= expectedTotal; k++) {
            all.push(...(chunks.get(k) || []));
          }
          finish({ ok: true, entries: all });
        }
      } catch {
        // ignore malformed chunk
      }
    };
    const timer = setTimeout(() => finish({ ok: false, timeout: true, entries: [] }), timeoutMs);
    bot.on('messagestr', onMsg);
    try {
      bot.chat(cmd);
    } catch {
      finish({ ok: false, error: true, entries: [] });
    }
  });
}

/**
 * 经 Paper 插件 OP 命令 `/geminicat_scan_chests` 无感瞬时读取仓库或指定箱子库存：
 * - 零走动、零开箱动画、不触发 ChestSort、不向其他玩家刷屏；
 * - 优先一次性 `box` 扫描整座共享大仓库全部箱子/木桶；若服务未装插件则静默退回原有方案。
 */
export async function scanChestsViaOp(
  bot,
  { baseState, warehousesOnly = false, positions = null, timeoutMs = 900, signal = null } = {}
) {
  checkAborted(signal);
  if (!baseState || !isSharedChestsEnabled(baseState, bot)) {
    return { ok: false, supported: false, scannedCount: 0, scannedKeys: new Set() };
  }
  if (!canAttemptOpChestScan(bot)) {
    return { ok: false, supported: false, scannedCount: 0, scannedKeys: new Set() };
  }

  const warehouses = localWarehouses(bot, baseState);
  const commands = [];
  for (const w of warehouses) {
    const reqId = `w${(++opChestScanSeq).toString(36)}`;
    commands.push({
      reqId,
      cmd: `/geminicat_scan_chests ${reqId} box ${Math.floor(w.minX)} ${Math.floor(w.minY)} ${Math.floor(w.minZ)} ${Math.floor(w.maxX)} ${Math.floor(w.maxY)} ${Math.floor(w.maxZ)}`,
    });
  }

  if (!warehousesOnly && Array.isArray(positions) && positions.length > 0) {
    // 剔除已在大仓库包围盒内的坐标（避免与 box 扫描重复），按 220 字符分批打包发送
    const looseTokens = [];
    const seenTok = new Set();
    for (const p of positions) {
      if (!p) continue;
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
      const v = new Vec3(x, y, z);
      if (bot.isTempChestPos?.(v)) continue;
      if (warehouses.length && baseState.isWarehouseChest(v, warehouses)) continue;
      const tok = `${x},${y},${z}`;
      if (seenTok.has(tok)) continue;
      seenTok.add(tok);
      looseTokens.push(tok);
    }
    let batch = [];
    let batchLen = 0;
    const flushBatch = () => {
      if (!batch.length) return;
      const reqId = `p${(++opChestScanSeq).toString(36)}`;
      commands.push({ reqId, cmd: `/geminicat_scan_chests ${reqId} pts ${batch.join(';')}` });
      batch = [];
      batchLen = 0;
    };
    for (const tok of looseTokens.slice(0, 36)) {
      if (batch.length >= 12 || batchLen + tok.length + 1 > 180) flushBatch();
      batch.push(tok);
      batchLen += tok.length + 1;
    }
    flushBatch();
  }

  if (!commands.length) {
    return { ok: true, supported: true, scannedCount: 0, scannedKeys: new Set() };
  }

  const dim = bot.game?.dimension;
  let anyResponded = false;
  let scannedCount = 0;
  const scannedKeys = new Set();

  for (const { reqId, cmd } of commands) {
    checkAborted(signal);
    const res = await runSingleOpChestScanCmd(bot, cmd, reqId, timeoutMs);
    if (!res.ok) {
      if (!anyResponded && res.timeout) {
        // 服务端不支持该命令时暂避 120s，平滑退回物理开箱
        opChestScanCooldown.set(bot, Date.now() + 120000);
        return { ok: false, supported: false, scannedCount: 0, scannedKeys };
      }
      continue;
    }
    anyResponded = true;
    for (const e of res.entries) {
      if (!e || !Number.isFinite(e.x) || !Number.isFinite(e.y) || !Number.isFinite(e.z)) continue;
      const pos = new Vec3(Math.floor(e.x), Math.floor(e.y), Math.floor(e.z));
      if (bot.isTempChestPos?.(pos)) continue;
      if (e.m) {
        baseState.removeSharedChest?.(pos);
        continue;
      }
      const opts = {
        dimension: dim,
        kind: e.k || 'chest',
        ...(e.f ? { facing: e.f } : {}),
        ...(e.d && Number.isFinite(e.sx) && Number.isFinite(e.sy) && Number.isFinite(e.sz)
          ? { isDouble: true, secondPos: { x: Math.floor(e.sx), y: Math.floor(e.sy), z: Math.floor(e.sz) } }
          : {}),
      };
      baseState.upsertSharedChest(pos, e.i && typeof e.i === 'object' ? e.i : {}, opts);
      scannedCount += 1;
      scannedKeys.add(posKey(pos));
      if (opts.secondPos) scannedKeys.add(posKey(opts.secondPos));
    }
  }

  return { ok: anyResponded, supported: anyResponded, scannedCount, scannedKeys };
}

/** 从共享箱子取出指定材料或物品（支持 'log' / 'planks' / 'coal' 等通配名） */
export async function withdrawMacro(bot, { item, count = 1, maxCap = 512, radius = 28, baseState, say, signal, skipChests = null } = {}) {
  checkAborted(signal);
  const key = resolveItemName(item);
  if (!isSharedChestsEnabled(baseState, bot)) {
    const message = '共享箱功能当前已关闭，无法从共享箱取物。';
    console.log('[Macro:withdraw] 共享箱功能已关闭，跳过取物');
    say?.(message);
    return { ok: false, reason: 'shared_chests_disabled', message, item: key, withdrawn: 0 };
  }
  const cap = Math.max(1, Number(maxCap) || 512);
  const desired = Math.max(1, Math.floor(Math.min(cap, Number(count) || 1)));
  const groups = sharedChestGroups(bot, baseState, radius);
  const chests = groups.flat();
  if (!chests.length) {
    return { ok: false, reason: 'no_chest', item: key, withdrawn: 0 };
  }

  const matcher = (name) => {
    if (key === 'log') return name.endsWith('_log') || name.endsWith('_stem');
    if (key === 'planks') return name.endsWith('_planks');
    if (key === 'coal') return name === 'coal' || name === 'charcoal';
    return name === key;
  };

  const warehouses = localWarehouses(bot, baseState);
  const isWhChest = (c) => Boolean(warehouses.length && baseState?.isWarehouseChest?.(c.position, warehouses));

  // 有 OP 瞬时扫箱能力时：先无感扫一遍过期箱子（优先共享大仓库），直接精确命中含目标物品的箱子，彻底跳过空箱/诺曼食物箱！
  let scannedKeys = new Set();
  if (baseState && canAttemptOpChestScan(bot)) {
    const now = Date.now();
    const curStock = chestStockIndex(baseState);
    const needWhScan = warehouses.length > 0 && chests.some((c) => {
      if (!isWhChest(c)) return false;
      const ms = chestSyncTime(curStock.get(posKey(c.position)));
      return !ms || now - ms > CHEST_CONTENT_STALE_MS;
    });
    if (needWhScan) {
      const whScan = await scanChestsViaOp(bot, { baseState, warehousesOnly: true, signal });
      if (whScan.supported) scannedKeys = whScan.scannedKeys;
    }
    const postWhStock = chestStockIndex(baseState);
    const whHasMatch = warehouses.length > 0 && chests.some((c) => isWhChest(c) && hasStock(postWhStock.get(posKey(c.position)), matcher));
    // 仅当共享大仓库里没有目标物品时，才顺手 OP 扫描散落箱子（零走动）
    if (!whHasMatch) {
      const staleLoose = chests
        .filter((c) => !isWhChest(c))
        .filter((c) => {
          const ms = chestSyncTime(postWhStock.get(posKey(c.position)));
          return !ms || now - ms > CHEST_CONTENT_STALE_MS;
        })
        .map((c) => c.position);
      if (staleLoose.length > 0) {
        const looseScan = await scanChestsViaOp(bot, { baseState, warehousesOnly: false, positions: staleLoose, signal });
        if (looseScan.supported) {
          for (const k of looseScan.scannedKeys) scannedKeys.add(k);
        }
      }
    }
  }

  // 缓存仅作线索；有共享大仓库时严格将大仓库箱子置顶（最高优先级），其余箱子作为低优先级回退
  const stock = chestStockIndex(baseState);
  const nowAfterScan = Date.now();
  const stocked = new Set(chests.filter(c => hasStock(stock.get(posKey(c.position)), matcher)));
  const origin = bot.entity.position;
  // 优先级：1.有货的大仓库箱 > 2.有货的散落箱（仅当仓库已知无货时） > 3.未知库存的大仓库箱 > 4.未知库存的散落箱
  const withdrawTier = (c) => (isWhChest(c) ? (stocked.has(c) ? 3 : 1) : (stocked.has(c) ? 2 : 0));
  chests.sort((a, b) =>
    withdrawTier(b) - withdrawTier(a) ||
    a.position.distanceTo(origin) - b.position.distanceTo(origin));

  let withdrawn = 0;
  let openTimeouts = 0;
  for (const chestBlock of chests) {
    checkAborted(signal);
    if (withdrawn >= desired || !isSharedChestsEnabled(baseState, bot)) break;
    const cKey = posKey(chestBlock.position);
    if (skipChests?.has(cKey)) continue;
    // OP 刚实测扫描确认该箱不含目标物品（或在 10s 内刚扫过且不含），直接跳过不再白跑开箱！
    const rec = stock.get(cKey);
    const freshlyConfirmedEmptyForItem =
      !stocked.has(chestBlock) &&
      (scannedKeys.has(cKey) || (canAttemptOpChestScan(bot) && rec && chestSyncTime(rec) > 0 && nowAfterScan - chestSyncTime(rec) <= CHEST_CONTENT_STALE_MS));
    if (freshlyConfirmedEmptyForItem) continue;
    if (isChestLidBlocked(bot, chestBlock)) {
      skipChests?.add(cKey);
      console.log('[Macro:withdraw] 箱子上方被实心方块压住无法打开，跳过该箱子');
      continue;
    }

    const nav = await approachSharedChest(bot, chestBlock, signal, baseState);
    if (!nav.ok) {
      skipChests?.add(cKey);
      console.log(`[Macro:withdraw] 无法到达箱子可视开阔侧 (${nav.reason})，跳过该箱子`);
      continue;
    }
    if (!isSharedChestsEnabled(baseState, bot)) break;
    const targetChest = nav.block || chestBlock;
    if (isChestLidBlocked(bot, targetChest) || !canDirectlySeeBlock(bot, targetChest)) {
      skipChests?.add(cKey);
      console.log('[Macro:withdraw] 箱子不可见或顶部受阻，跳过该箱子');
      continue;
    }

    const { container, timedOut, error: openErr } = await openContainerWithTimeout(bot, targetChest, {
      timeoutMs: 7000,
      opener: 'openContainer',
      signal,
    });
    if (!container) {
      if (timedOut) openTimeouts += 1;
      console.log(`[Macro:withdraw] 打开箱子超时/失败，跳过该箱子:`, openErr?.message || 'chest_open_timeout');
      continue;
    }
    try {
      const candidates = container.containerItems().filter((i) => matcher(i.name));
      for (const c of candidates) {
        checkAborted(signal);
        if (withdrawn >= desired || !isSharedChestsEnabled(baseState, bot)) break;
        const take = Math.min(c.count, desired - withdrawn);
        if (take > 0) {
          await withdrawStack(bot, container, c, take);
          withdrawn += take;
          console.log(`[Macro:withdraw] 从共享箱子借取 ${c.name} x${take}`);
        }
      }
      if (isSharedChestsEnabled(baseState, bot)) {
        baseState?.upsertSharedChest(chestBlock.position, summarizeContainer(container), extractChestBlockOpts(targetChest, bot.game?.dimension));
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
      console.log('[Macro:withdraw] 取物跳过:', err.message);
    } finally {
      try {
        await cleanupContainerCursor(bot, container);
        await sleep(180);
        container.close();
        await sleep(180);
      } catch {
        // ignore
      }
    }
  }

  if (withdrawn > 0) {
    return { ok: true, item: key, withdrawn };
  }
  return {
    ok: false,
    ...(openTimeouts > 0 ? { reason: 'chest_open_timeout' } : {}),
    item: key,
    withdrawn: 0,
  };
}

export function isSharedChestsEnabled(baseState, bot = null) {
  if (typeof bot?._isSharedChestsEnabled === 'function') {
    if (bot._isSharedChestsEnabled() === false) return false;
  }
  if (typeof baseState?.isSharedChestsEnabled === 'function') {
    if (baseState.isSharedChestsEnabled() === false) return false;
  }
  const envVal = String(process.env.SHARED_CHESTS_ENABLED ?? '').trim().toLowerCase();
  if (envVal === 'false' || envVal === '0' || envVal === 'off' || envVal === 'no') {
    return false;
  }
  return true;
}

// 日常进食与共享箱共用禁用项，避免背包里只有生鱼时被误判成有饭吃。
// 1.21.11 的 foodsByName 还包括几种装鱼的桶。金苹果留给原有战斗策略。
export const RATION_EXCLUSIONS = Object.freeze([
  'beef', 'porkchop', 'mutton', 'chicken', 'rabbit', 'cod', 'salmon', 'tropical_fish', 'pufferfish',
  'cod_bucket', 'salmon_bucket', 'tropical_fish_bucket', 'pufferfish_bucket',
  'rotten_flesh', 'spider_eye', 'poisonous_potato', 'suspicious_stew', 'chorus_fruit',
  'golden_apple', 'enchanted_golden_apple',
]);

// 背包已能进食时不动共享库存，拿到一份后仍交给 auto-eat 自己吃。
function needsRation(bot) {
  const eat = bot.autoEat;
  if (!eat?.enabled || eat.isEating || !(bot.food < eat.opts.minHunger) || !bot.inventory.emptySlotCount()) return false;
  return !eat.findBestChoices(bot.util.inv.getAllItems(), eat.opts.priority).length;
}

function isRation(bot, name) {
  return Boolean(bot.registry.foodsByName[name]) && !bot.autoEat.opts.bannedFood.includes(name);
}

/** 复用基地扫描已经发现的箱子。有共享大仓库时严格以仓库为最高优先级，普通巡检绝不乱翻诺曼建筑散箱。 */
export function pickNearbySupply(bot, baseState, { forFood = false, canWalk = false, skip } = {}) {
  if (!isSharedChestsEnabled(baseState, bot) || (forFood && !needsRation(bot))) return null;
  const now = Date.now(), origin = bot.entity.position;
  const choices = [];
  const warehouses = localWarehouses(bot, baseState);
  for (const record of baseState.getSharedChests()) {
    const inLocalWarehouse = warehouses.length > 0 && baseState.isWarehouseChest(record, warehouses);
    if (baseState.isWarehouseChest(record) && !inLocalWarehouse) continue;
    // 已有共享大仓库时，日常非觅食巡检仅巡仓库箱子，绝不再挨个去翻其他建筑里的箱子
    if (warehouses.length > 0 && !forFood && !inLocalWarehouse) continue;
    const stocked = forFood && hasStock(record, name => isRation(bot, name));
    const synced = chestSyncTime(record);
    if (!stocked && synced && now - synced <= CHEST_CONTENT_STALE_MS) continue;
    const halves = [record, record.secondary].filter(Boolean).map(p => new Vec3(p.x, p.y, p.z));
    if (halves.some(p => bot.isTempChestPos?.(p))) continue;
    for (const p of halves) {
      const distance = origin.distanceTo(p.offset(0.5, 0.5, 0.5));
      if (distance > (canWalk && stocked ? (inLocalWarehouse ? 32 : 18) : 4.5) || skip?.(p)) continue;
      const block = bot.blockAt(p);
      if (!sharedContainers.has(block?.name) || isChestLidBlocked(bot, block)) continue;
      const walk = distance > 4.5 || !canDirectlySeeBlock(bot, block);
      if (walk && !(canWalk && stocked)) continue;
      choices.push({ block, walk, stocked, synced, distance, inWarehouse: inLocalWarehouse });
    }
  }
  // 共享大仓库最高优先级；同等条件下就近吃饭，普通巡检让最久没看的箱子先轮到。
  choices.sort((a, b) =>
    Number(b.inWarehouse) - Number(a.inWarehouse) ||
    Number(b.stocked) - Number(a.stocked) ||
    Number(a.walk) - Number(b.walk) || (!forFood && a.synced - b.synced) || a.distance - b.distance);
  return choices[0] || null;
}

export async function inspectNearbySupply(bot, baseState, choice, { forFood = false, signal, allowed = () => true } = {}) {
  const ready = () => allowed() && isSharedChestsEnabled(baseState, bot) && (!forFood || needsRation(bot));
  checkAborted(signal);
  if (!ready() || bot.currentWindow) return false;
  let target = choice.block;
  if (choice.walk) {
    const nav = await approachSharedChest(bot, target, signal, baseState, true);
    if (!nav.ok) return false;
    target = nav.block;
  }
  checkAborted(signal);
  if (!target || !ready() || bot.currentWindow || isChestLidBlocked(bot, target) || !canDirectlySeeBlock(bot, target)) return false;
  const { container } = await openContainerWithTimeout(bot, target, { timeoutMs: 5000, signal });
  if (!container) return false;
  const stillOpen = () => bot.currentWindow === container || bot.currentWindow === undefined;
  try {
    checkAborted(signal);
    if (!ready() || !stillOpen()) return false;
    let taken = false;
    if (forFood) {
      // 千年美食有自定义名称和食物组件，插件以熟牛肉为载体，和普通口粮一样能吃。
      // 优先拿更顶饿的一份，避免一边有熟肉一边连续取海带。
      const food = container.containerItems()
        .filter(i => isRation(bot, i.name) && !hasBuildTag(i) && !isPersonalOpTagged(i))
        .sort((a, b) => bot.registry.foodsByName[b.name].foodPoints - bot.registry.foodsByName[a.name].foodPoints)[0];
      if (food) {
        await withdrawStack(bot, container, food, 1);
        taken = true;
        console.log(`[AutoEat] 从附近共享箱取了 1 份 ${food.name}`);
      }
    }
    baseState.upsertSharedChest(target.position, summarizeContainer(container), extractChestBlockOpts(target, bot.game?.dimension));
    return !forFood || taken;
  } finally {
    if (stillOpen()) {
      await cleanupContainerCursor(bot, container);
      if (stillOpen()) container.close();
    }
  }
}

/** 轻量巡检并同步附近未读或过期的共享箱子库存（优先经 OP 命令瞬时读取大仓库，零走动不打扰；无插件时回退物理开箱且优先大仓库） */
export async function syncStaleSharedChestsMacro(
  bot,
  { baseState, maxChests = 2, radius = 16, staleThresholdMs = CHEST_CONTENT_STALE_MS, signal, includeLoose = false } = {}
) {
  checkAborted(signal);
  if (!baseState || !isSharedChestsEnabled(baseState, bot)) {
    return { ok: false, reason: 'shared_chests_disabled', syncedCount: 0 };
  }
  const warehouses = localWarehouses(bot, baseState);
  const groups = sharedChestGroups(bot, baseState, radius);
  const warehouseChests = warehouses.length > 0
    ? groups.flat().filter((c) => baseState.isWarehouseChest(c.position, warehouses))
    : [];
  const targetPool = warehouseChests.length > 0 && !includeLoose ? warehouseChests : groups.flat();

  // 1. 优先走 Paper OP 瞬时扫箱（零走动、零开箱动画、覆盖大仓库全部 36 处容器）
  if (canAttemptOpChestScan(bot) && (warehouses.length > 0 || targetPool.length > 0)) {
    const known = chestStockIndex(baseState);
    const now = Date.now();
    const stalePos = targetPool
      .filter((c) => {
        const ms = chestSyncTime(known.get(posKey(c.position)));
        return !ms || now - ms > staleThresholdMs;
      })
      .map((c) => c.position);
    const anyWhStale = warehouses.length > 0 && (warehouseChests.length === 0 || stalePos.length > 0);
    if (!anyWhStale && stalePos.length === 0) {
      return { ok: true, syncedCount: 0, alreadyFresh: true, via: 'op_scan' };
    }
    const opRes = await scanChestsViaOp(bot, {
      baseState,
      warehousesOnly: warehouses.length > 0 && !includeLoose,
      positions: stalePos,
      signal,
    });
    if (opRes.supported) {
      return { ok: opRes.scannedCount > 0, syncedCount: opRes.scannedCount, via: 'op_scan' };
    }
  }

  if (typeof bot?.openContainer !== 'function') {
    return { ok: false, reason: 'no_container_api', syncedCount: 0 };
  }
  const chests = targetPool;
  if (!chests.length) {
    return { ok: false, reason: 'no_chest', syncedCount: 0 };
  }

  const known = chestStockIndex(baseState);
  const now = Date.now();
  const staleTargets = chests.filter(c => {
    const ms = chestSyncTime(known.get(posKey(c.position)));
    return !ms || now - ms > staleThresholdMs;
  });

  if (!staleTargets.length) {
    return { ok: true, syncedCount: 0, alreadyFresh: true };
  }

  const limit = Math.max(1, Math.min(8, Number(maxChests) || 2));
  let syncedCount = 0;
  for (const chestBlock of staleTargets) {
    checkAborted(signal);
    if (syncedCount >= limit) break;
    if (isChestLidBlocked(bot, chestBlock)) continue;

    const nav = await approachSharedChest(bot, chestBlock, signal, baseState);
    if (!nav.ok) continue;
    const targetChest = nav.block || chestBlock;
    if (isChestLidBlocked(bot, targetChest) || !canDirectlySeeBlock(bot, targetChest)) continue;

    const { container } = await openContainerWithTimeout(bot, targetChest, {
      timeoutMs: 6000,
      opener: 'openContainer',
      signal,
    });
    if (!container) continue;
    try {
      const summary = summarizeContainer(container);
      baseState.upsertSharedChest(targetChest.position, summary, extractChestBlockOpts(targetChest, bot.game?.dimension));
      syncedCount += 1;
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
    } finally {
      try {
        await cleanupContainerCursor(bot, container);
        await sleep(120);
        container.close();
        await sleep(120);
      } catch {
        // ignore
      }
    }
  }
  return { ok: syncedCount > 0, syncedCount };
}

/** 若背包缺少合成材料，自动去附近共享箱子借取缺失的原料 */
async function pullMissingIngredientsFromChests(bot, itemName, qty, baseState, signal, skipChests = null) {
  if (!isSharedChestsEnabled(baseState, bot)) return;
  const recipeNeeds = SHARED_CHEST_RECIPE_NEEDS[itemName];
  if (!recipeNeeds) return;

  const agg = baseState?.getAggregatedChestItems?.() || {};
  const knownHasPlanks = Object.entries(agg).some(([k, v]) => k.endsWith('_planks') && Number(v) > 0);
  const knownHasLogs = Object.entries(agg).some(([k, v]) => (k.endsWith('_log') || k.endsWith('_stem')) && Number(v) > 0);

  for (const [ing, perUnit] of Object.entries(recipeNeeds)) {
    const neededTotal = perUnit * qty;
    let have = 0;
    if (ing === 'planks') {
      have =
        countInventoryItems(bot, (i) => i.name.endsWith('_planks')) +
        countInventoryItems(bot, (i) => i.name.endsWith('_log') || i.name.endsWith('_stem')) * 4;
    } else if (ing === 'log') {
      have = countInventoryItems(bot, (i) => i.name.endsWith('_log') || i.name.endsWith('_stem'));
    } else if (ing === 'coal') {
      have = countInventoryItems(bot, (i) => i.name === 'coal' || i.name === 'charcoal');
    } else {
      have = countInventoryItems(bot, (i) => i.name === ing);
    }

    if (have < neededTotal) {
      const shortage = neededTotal - have;
      // 已知箱子全存原木、没有现成木板时直接借原木，省去一轮白跑所有箱子
      if (ing === 'planks' && !knownHasPlanks && knownHasLogs) {
        await withdrawMacro(bot, {
          item: 'log',
          count: Math.ceil(shortage / 4),
          radius: 24,
          baseState,
          signal,
          skipChests,
        });
      } else {
        await withdrawMacro(bot, { item: ing, count: shortage, radius: 24, baseState, signal, skipChests });
      }
      // 如果缺木板而箱子里只有原木，再尝试借原木
      if (ing === 'planks') {
        const afterHave =
          countInventoryItems(bot, (i) => i.name.endsWith('_planks')) +
          countInventoryItems(bot, (i) => i.name.endsWith('_log') || i.name.endsWith('_stem')) * 4;
        if (afterHave < neededTotal) {
          await withdrawMacro(bot, {
            item: 'log',
            count: Math.ceil((neededTotal - afterHave) / 4),
            radius: 24,
            baseState,
            signal,
            skipChests,
          });
        }
      }
    }
  }
}

const OAK_WOOD_SUBSTITUTABLE_SUFFIXES = [
  '_planks', '_slab', '_stairs', '_door', '_trapdoor',
  '_fence', '_fence_gate', '_sign', '_boat', '_chest_boat',
  '_button', '_pressure_plate',
];

function getOakWoodSuffix(itemName) {
  if (!itemName?.startsWith('oak_')) return null;
  for (const suffix of OAK_WOOD_SUBSTITUTABLE_SUFFIXES) {
    if (itemName === `oak${suffix}`) return suffix;
  }
  return null;
}

/** 当主脑/别名请求默认橡木制品（oak_planks/oak_boat/oak_door/oak_sign 等）但背包与箱子全无橡木时，自动改用现存最多的木种 */
function substituteGenericOakItem(bot, itemName, mcData, baseState) {
  const suffix = getOakWoodSuffix(itemName);
  if (!suffix) return itemName;

  const agg = isSharedChestsEnabled(baseState, bot) ? (baseState?.getAggregatedChestItems?.() || {}) : {};
  const countWood = (prefix) => {
    const logName = (prefix === 'crimson' || prefix === 'warped') ? `${prefix}_stem` : `${prefix}_log`;
    const planksName = `${prefix}_planks`;
    const invPlanks = countInventoryItems(bot, (i) => i.name === planksName);
    const invLogs = countInventoryItems(bot, (i) => i.name === logName);
    const chestPlanks = Number(agg[planksName] || 0);
    const chestLogs = Number(agg[logName] || 0);
    return {
      bagScore: invPlanks + invLogs * 4,
      totalScore: invPlanks + invLogs * 4 + chestPlanks + chestLogs * 4,
    };
  };

  // 背包或箱子已有橡木时保持原样
  if (countWood('oak').totalScore > 0) return itemName;

  let bestName = null;
  let bestBag = -1;
  let bestTotal = 0;
  for (const logName of Object.keys(LOG_TO_PLANKS)) {
    const prefix = logName.replace(/_(?:log|stem)$/, '');
    if (prefix === 'oak') continue;
    const candidate = `${prefix}${suffix}`;
    if (!mcData.itemsByName[candidate]) continue;
    const { bagScore, totalScore } = countWood(prefix);
    if (totalScore <= 0) continue;
    if (bagScore > bestBag || (bagScore === bestBag && totalScore > bestTotal)) {
      bestBag = bagScore;
      bestTotal = totalScore;
      bestName = candidate;
    }
  }
  return bestName || itemName;
}

/** 合成宏：支持自动从共享箱子借原料、任意/混合木种转木板、自动补木棍/木板、自动寻找或合成放置工作台 */
export async function craftMacro(bot, { item, count = 1, baseState, signal } = {}) {
  checkAborted(signal);
  const mcData = minecraftData(bot.version);
  let itemName = resolveItemName(item);

  itemName = substituteGenericOakItem(bot, itemName, mcData, baseState);

  const itemDef = mcData.itemsByName[itemName];
  if (!itemDef) {
    console.log(`[Macro:craft] 未知物品名称: ${itemName}`);
    return { ok: false, reason: 'unknown_item', item: itemName };
  }

  const qty = Math.max(1, Math.min(32, Number(count) || 1));
  const skipChests = new Set();

  // 先检查是否需要从共享箱子借取缺失原料（如皮革/线/铁锭/铜锭/圆石）
  if (isSharedChestsEnabled(baseState, bot)) {
    try {
      await pullMissingIngredientsFromChests(bot, itemName, qty, baseState, signal, skipChests);
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw err;
      console.log(`[Macro:craft] 从共享箱子借原料跳过:`, err.message);
    }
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

  let directPick = findCraftableRecipe(bot, mcData, itemDef.id, qty, null);
  let craftingTable = null;

  if (!directPick?.recipe) {
    craftingTable = await ensureCraftingTable(bot, mcData, signal);
    if (craftingTable) {
      directPick = findCraftableRecipe(bot, mcData, itemDef.id, qty, craftingTable);
    }
  }

  const prevCraftCount = countInventoryItems(bot, (i) => i.name === itemName);

  // 多批混合变体（maxBatches < batches）交由 recursiveCraft 逐批规划，单批或原生配方直接执行
  const directOutPerBatch = Math.max(1, directPick?.recipe?.result?.count || 1);
  const directBatches = Math.ceil(qty / directOutPerBatch);
  const canRunDirect = Boolean(
    directPick?.recipe && (!directPick.isMixed || (directPick.maxBatches || 1) >= directBatches)
  );

  if (!canRunDirect) {
    const recRes = await recursiveCraft(bot, {
      item: itemName,
      count: qty,
      baseState,
      signal,
      skipChests,
    });
    if (recRes.ok) {
      await waitForCraftedItemSync(bot, itemName, prevCraftCount, signal);
      console.log(`[Macro:craft] 通过递归合成成功合成 ${itemName} x${qty}`);
      await equipBestArmor(bot);
      return { ok: true, item: itemName, count: qty, via: 'recursiveCraft', steps: recRes.steps };
    }
    console.log(`[Macro:craft] 材料不足或缺少工作台，无法合成: ${itemName}`);
    return { ok: false, reason: recRes.reason || 'missing_materials_or_table', item: itemName };
  }

  try {
    await safeCraft(bot, directPick.recipe, directBatches, craftingTable);
    await waitForCraftedItemSync(bot, itemName, prevCraftCount, signal);
    console.log(`[Macro:craft] 成功合成 ${itemName} x${qty} (${directBatches} 批${directPick.isMixed ? '，混合变体' : ''})`);
    await equipBestArmor(bot);
    return { ok: true, item: itemName, count: qty };
  } catch (err) {
    console.log(`[Macro:craft] 合成失败 (${itemName}):`, err.message);
    return { ok: false, reason: err.message, item: itemName };
  }
}

const SMELT_OUTPUT_TO_INPUT = {
  iron_ingot: 'raw_iron',
  copper_ingot: 'raw_copper',
  gold_ingot: 'raw_gold',
  netherite_scrap: 'ancient_debris',
  cooked_beef: 'beef',
  cooked_porkchop: 'porkchop',
  cooked_mutton: 'mutton',
  cooked_chicken: 'chicken',
  cooked_rabbit: 'rabbit',
  cooked_cod: 'cod',
  cooked_salmon: 'salmon',
  baked_potato: 'potato',
  dried_kelp: 'kelp',
  glass: 'sand',
  stone: 'cobblestone',
  smooth_stone: 'stone',
  brick: 'clay_ball',
  terracotta: 'clay',
  green_dye: 'cactus',
};

const SMELTABLE_INPUTS = new Set([
  ...SMELTABLE_PRIORITY,
  ...Object.values(SMELT_OUTPUT_TO_INPUT),
  'rabbit',
  'kelp',
  'ancient_debris',
  'clay_ball',
  'clay',
  'cactus',
  'wet_sponge',
  'netherrack',
  'red_sand',
  'cobbled_deepslate',
  'stone',
]);

function isSmeltableName(name) {
  if (!name) return false;
  return SMELTABLE_INPUTS.has(name) || name.startsWith('raw_') || name.endsWith('_ore') || name.endsWith('_log');
}

export function getFuelItemsPerUnit(fuelName) {
  if (!fuelName) return 1;
  if (fuelName === 'coal_block') return 80;
  if (fuelName === 'blaze_rod') return 12;
  if (fuelName === 'coal' || fuelName === 'charcoal') return 8;
  if (fuelName.endsWith('_planks') || fuelName.endsWith('_log')) return 1.5;
  if (fuelName === 'stick') return 0.5;
  return 1;
}

/** 熔炼/烤肉/烧木炭宏：自动寻找或合成并放置熔炉，可按需从共享箱借粗矿/原木与燃料并取回成品 */
export async function smeltMacro(bot, { item, count = 4, baseState, signal } = {}) {
  checkAborted(signal);
  const sharedOk = Boolean(baseState && isSharedChestsEnabled(baseState, bot));
  const desiredQty = Math.max(1, Math.min(8, Number(count) || 4));
  let targetName = item ? resolveItemName(item) : null;
  const wantCharcoal = targetName === 'charcoal';

  if (targetName && !wantCharcoal && SMELT_OUTPUT_TO_INPUT[targetName]) {
    const mapped = SMELT_OUTPUT_TO_INPUT[targetName];
    if (!bot.inventory.items().some((i) => i.name === targetName) || !isSmeltableName(targetName)) {
      targetName = mapped;
    }
  }
  if (targetName && !wantCharcoal && !isSmeltableName(targetName)) {
    console.log(`[Macro:smelt] ${targetName} 不可熔炼`);
    return { ok: false, reason: 'not_smeltable', item: targetName };
  }

  const findLogInBag = () =>
    bot.inventory.items().find((i) => i.name.endsWith('_log') && !i.name.startsWith('stripped_'))
    || bot.inventory.items().find((i) => i.name.endsWith('_log'))
    || null;

  const borrowFromChests = async (itemName, qtyToTake) => {
    if (!sharedOk || !itemName || qtyToTake <= 0) return false;
    const chestItems = baseState.getAggregatedChestItems?.() || {};
    if ((chestItems[itemName] || 0) <= 0) return false;
    const w = await withdrawMacro(bot, {
      item: itemName,
      count: Math.min(qtyToTake, chestItems[itemName]),
      radius: 24,
      baseState,
      signal,
    }).catch(() => null);
    return Boolean(w?.ok);
  };

  let inputItem = null;
  if (wantCharcoal) {
    inputItem = findLogInBag();
    if (!inputItem && sharedOk) {
      const chestItems = baseState.getAggregatedChestItems?.() || {};
      const logKey = Object.keys(chestItems).find((k) => k.endsWith('_log') && !k.startsWith('stripped_') && chestItems[k] > 0)
        || Object.keys(chestItems).find((k) => k.endsWith('_log') && chestItems[k] > 0);
      if (logKey && await borrowFromChests(logKey, desiredQty)) {
        inputItem = bot.inventory.items().find((i) => i.name === logKey) || findLogInBag();
      }
    }
    if (inputItem) targetName = inputItem.name;
  } else if (targetName) {
    inputItem = bot.inventory.items().find((i) => i.name === targetName) || null;
    if (!inputItem && sharedOk) {
      if (await borrowFromChests(targetName, desiredQty)) {
        inputItem = bot.inventory.items().find((i) => i.name === targetName) || null;
      }
    }
  } else {
    for (const candidate of SMELTABLE_PRIORITY) {
      const found = bot.inventory.items().find((i) => i.name === candidate);
      if (found) {
        inputItem = found;
        targetName = found.name;
        break;
      }
    }
    if (!inputItem && sharedOk) {
      const chestItems = baseState.getAggregatedChestItems?.() || {};
      for (const ore of ['raw_iron', 'raw_copper', 'raw_gold']) {
        if ((chestItems[ore] || 0) > 0 && await borrowFromChests(ore, desiredQty)) {
          inputItem = bot.inventory.items().find((i) => i.name === ore) || null;
          if (inputItem) {
            targetName = inputItem.name;
            break;
          }
        }
      }
    }
    // 背包与共享箱都缺煤/木炭（<8）且有足够原木时，自动烧一批木炭补燃料
    if (!inputItem) {
      const chestItems = sharedOk ? (baseState.getAggregatedChestItems?.() || {}) : {};
      const totalCoal =
        countInventoryItems(bot, (i) => i.name === 'coal' || i.name === 'charcoal') +
        (chestItems.coal || 0) + (chestItems.charcoal || 0);
      if (totalCoal < 8) {
        const bagLog = findLogInBag();
        if (bagLog && bagLog.count >= 4) {
          inputItem = bagLog;
          targetName = bagLog.name;
        } else if (sharedOk) {
          const logKey = Object.keys(chestItems).find((k) => k.endsWith('_log') && !k.startsWith('stripped_') && chestItems[k] >= 4);
          if (logKey && await borrowFromChests(logKey, desiredQty)) {
            inputItem = bot.inventory.items().find((i) => i.name === logKey) || findLogInBag();
            if (inputItem) targetName = inputItem.name;
          }
        }
      }
    }
  }
  if (!inputItem) {
    console.log('[Macro:smelt] 背包和共享箱里都没有可烧炼的矿石、原木或生食');
    return { ok: false, reason: 'nothing_to_smelt' };
  }

  let fuelItem = FUEL_PRIORITY
    .map((name) => bot.inventory.items().find((i) => i.name === name))
    .find(Boolean);
  if (!fuelItem && sharedOk) {
    const chestItems = baseState.getAggregatedChestItems?.() || {};
    for (const fuelName of FUEL_PRIORITY) {
      if ((chestItems[fuelName] || 0) > 0) {
        const needUnits = Math.max(1, Math.min(8, Math.ceil(desiredQty / getFuelItemsPerUnit(fuelName))));
        if (await borrowFromChests(fuelName, needUnits)) {
          fuelItem = bot.inventory.items().find((i) => i.name === fuelName) || null;
          if (fuelItem) break;
        }
      }
    }
  }
  // 烧木炭且没有现成煤/木板时，允许直接用多余原木作引火燃料（至少留 1 块作输入）
  if (!fuelItem && inputItem.name.endsWith('_log')) {
    const otherLog = bot.inventory.items().find((i) => i.name.endsWith('_log') && i.name !== inputItem.name);
    if (otherLog) {
      fuelItem = otherLog;
    } else if (inputItem.count >= 2) {
      fuelItem = inputItem;
    }
  }

  const SMOKER_FOODS = new Set([
    'beef',
    'porkchop',
    'mutton',
    'chicken',
    'rabbit',
    'cod',
    'salmon',
    'potato',
    'kelp',
  ]);
  const isBlastable =
    inputItem.name.startsWith('raw_') ||
    inputItem.name.endsWith('_ore') ||
    inputItem.name === 'ancient_debris';
  const isSmokable = SMOKER_FOODS.has(inputItem.name);
  const furnaceNames = new Set(['furnace']);
  if (isBlastable) furnaceNames.add('blast_furnace');
  if (isSmokable) furnaceNames.add('smoker');
  const furnaceIds = [...furnaceNames]
    .map((n) => bot.registry?.blocksByName?.[n]?.id)
    .filter((id) => id !== undefined);
  const candidatePositions = furnaceIds.length
    ? (bot.findBlocks?.({ matching: furnaceIds, maxDistance: 24, count: 8 }) ??
        (bot.findBlock?.({ matching: furnaceIds, maxDistance: 24 }) ? [bot.findBlock({ matching: furnaceIds, maxDistance: 24 }).position] : []))
    : [];
  const origin = bot.entity?.position;
  const furnaceCandidates = candidatePositions
    .map((p) => bot.blockAt?.(p))
    .filter(Boolean)
    .sort((a, b) => {
      const prefA = (isBlastable && a.name === 'blast_furnace') || (isSmokable && a.name === 'smoker') ? 0 : 1;
      const prefB = (isBlastable && b.name === 'blast_furnace') || (isSmokable && b.name === 'smoker') ? 0 : 1;
      if (prefA !== prefB) return prefA - prefB;
      return origin ? a.position.distanceTo(origin) - b.position.distanceTo(origin) : 0;
    });

  const sameLogFuel = Boolean(fuelItem && fuelItem.name === inputItem.name);
  const maxSmeltCount = sameLogFuel ? Math.max(1, inputItem.count - Math.max(1, Math.ceil(inputItem.count / 3))) : inputItem.count;
  const qty = Math.min(maxSmeltCount, desiredQty);
  let skipped = null;
  for (const cand of furnaceCandidates) {
    const nav = await navigateToInteractableBlock(bot, cand, { allowClearFoliage: true, signal });
    if (!nav.ok) continue;
    const result = await smeltAtFurnace(bot, nav.block || cand, inputItem, fuelItem, qty, signal);
    if (!['furnace_busy', 'furnace_open_failed', 'chest_open_timeout', 'no_fuel'].includes(result.reason)) return result;
    if (!skipped || skipped.reason === 'furnace_busy') skipped = result;
  }
  if (skipped) return skipped;
  if (!fuelItem) return { ok: false, reason: 'no_fuel' };

  if (!bot.inventory.items().some((i) => i.name === 'furnace')) {
    const crafted = await craftMacro(bot, { item: 'furnace', count: 1, baseState, signal });
    if (!crafted.ok) return { ok: false, reason: furnaceCandidates.length > 0 ? 'furnace_obstructed' : 'no_furnace' };
  }
  const furnaceBlock = await placeUtilityBlockNearBot(bot, 'furnace', signal);
  if (!furnaceBlock) return { ok: false, reason: 'cannot_place_furnace' };
  return smeltAtFurnace(bot, furnaceBlock, inputItem, fuelItem, qty, signal);
}

async function smeltAtFurnace(bot, furnaceBlock, inputItem, fuelItem, qty, signal) {
  const { container: furnace, timedOut: furnaceTimedOut, error: furnaceOpenErr } = await openContainerWithTimeout(
    bot,
    furnaceBlock,
    { timeoutMs: 7000, opener: 'openFurnace', signal }
  );
  if (!furnace) {
    console.log('[Macro:smelt] 打开熔炉超时/失败:', furnaceOpenErr?.message || 'chest_open_timeout');
    return { ok: false, reason: furnaceTimedOut ? 'chest_open_timeout' : 'furnace_open_failed' };
  }
  try {
    const isWindowOpen = () => bot.currentWindow === furnace || bot.currentWindow === undefined;
    const existingInput = furnace.inputItem?.();
    if (slotCapacity(existingInput, inputItem) < qty) {
      return { ok: false, reason: 'furnace_busy', input: inputItem.name };
    }
    const canCollect = item => rangeCapacity(furnace, item, furnace.inventoryStart, furnace.inventoryEnd) >= item.count;
    const preOut = furnace.outputItem?.();
    if (preOut && !canCollect(preOut)) return { ok: false, reason: 'inventory_full', count: 0 };

    const fastFurnace = furnaceBlock.name === 'blast_furnace' || furnaceBlock.name === 'smoker';
    const existingFuel = furnace.fuelItem?.();
    const stored = existingFuel ? existingFuel.count * getFuelItemsPerUnit(existingFuel.name) : 0;
    const burning = (furnace.fuelSeconds || 0) / (fastFurnace ? 5 : 10);
    const deficit = qty - stored - burning;
    if (!fuelItem && deficit > 0) return { ok: false, reason: 'no_fuel', count: 0 };
    if (preOut) await furnace.takeOutput();

    // 异种残余燃料先烧，最后一份点燃腾出槽位后再补足差额。
    let pending = deficit > 0 ? Math.min(fuelItem.count, Math.ceil(deficit / getFuelItemsPerUnit(fuelItem.name))) : 0;
    const refill = async () => {
      if (!pending) return;
      const fuel = furnace.fuelItem?.();
      if (fuel && fuel.type !== fuelItem.type) return;
      await furnace.putFuel(fuelItem.type, null, pending);
      pending = 0;
    };
    await refill();
    await furnace.putInput(inputItem.type, null, qty);

    const maxWaitMs = Math.min(95000, qty * (fastFurnace ? 6000 : 11000) + 5000);
    const start = Date.now();
    let lastOutCount = furnace.outputItem?.()?.count || 0;
    let lastInCount = furnace.inputItem?.()?.count ?? qty;
    let noFuelSince = null;
    while (Date.now() - start < maxWaitMs) {
      checkAborted(signal);
      if (!isWindowOpen()) break;
      await sleepWithAbort(1000, signal);
      if (!isWindowOpen()) break;
      const out = furnace.outputItem?.();
      const inNow = furnace.inputItem?.();
      const outCount = out?.count || 0;
      const inCount = inNow?.count || 0;
      if (outCount >= qty) break;
      if (!inNow) break;
      await refill();
      if (outCount > lastOutCount || inCount < lastInCount) {
        lastOutCount = outCount;
        lastInCount = inCount;
        noFuelSince = null;
      } else if (!furnace.fuelItem?.() && furnace.fuel === 0) {
        if (noFuelSince == null) noFuelSince = Date.now();
        else if (Date.now() - noFuelSince > 2500) break;
      } else {
        noFuelSince = null;
      }
    }

    const outItem = furnace.outputItem?.();
    if (!outItem || !isWindowOpen()) return { ok: false, reason: 'smelt_incomplete', count: 0 };
    if (!canCollect(outItem)) return { ok: false, reason: 'inventory_full', count: 0 };
    const taken = outItem.count;
    await furnace.takeOutput();
    return {
      ok: taken >= qty, input: inputItem.name, output: outItem.name, count: taken,
      ...(taken < qty ? { reason: 'smelt_incomplete' } : {}),
    };
  } finally {
    try {
      await cleanupContainerCursor(bot, furnace);
      await sleep(180);
      furnace.close();
      await sleep(180);
    } catch {
      // ignore
    }
  }
}

/** 存箱子宏：优先按多箱分类标签（矿石/木材/作物/装备附魔/建筑/杂项）分门别类入库，未分类或箱满时回退通用箱 */
export async function depositMacro(bot, { radius = 24, baseState, say, signal, chore } = {}) {
  checkAborted(signal);
  if (!isSharedChestsEnabled(baseState, bot)) {
    const message = '共享箱功能当前已关闭，已跳过存箱操作。';
    console.log('[Macro:store] 共享箱功能已关闭，跳过存箱');
    say?.(message);
    return { ok: false, reason: 'shared_chests_disabled', message, depositedTypes: 0, deposited: 0, byCategory: {} };
  }
  const chests = sharedChestGroups(bot, baseState, radius);

  if (!chests.length) {
    console.log(`[Macro:store] 附近 ${radius} 格没有找到共享箱子或木桶`);
    return { ok: false, reason: 'no_chest', deposited: 0, message: `附近 ${radius} 格没找到共享箱子或木桶呀~` };
  }

  const ironKitUnlocked = Boolean(baseState?.isIronKitUnlocked?.());
  const protectedItem = item => isProtectedPersonalGear(item, { ironKitUnlocked }) || hasBuildTag(item) ||
    (isEssentialBotItem(item.name) && !(chore === 'farm' && item.name === 'carrot'));
  // Keep a single planting reserve per species across all stacks and both routing passes.
  const remaining = new Map();
  const keepSaplings = chore === 'tree' || (bot.inventory.emptySlotCount?.() ?? 36) > 4;
  for (const item of bot.inventory.items()) {
    if (protectedItem(item)) continue;
    const reserve = chore === 'farm' && ['wheat_seeds', 'carrot', 'potato', 'beetroot_seeds', 'nether_wart'].includes(item.name)
      ? 8 : keepSaplings && /(_sapling|mangrove_propagule)$/.test(item.name) ? 4 : 0;
    remaining.set(item.name, (remaining.get(item.name) ?? -reserve) + item.count);
  }
  const amount = item => protectedItem(item) ? 0 : Math.min(item.count, remaining.get(item.name) ?? 0);
  const record = (item, itemCat, moved) => {
    remaining.set(item.name, remaining.get(item.name) - moved);
    depositedTypes++;
    depositedTotal += moved;
    depositedByCategory[itemCat] = (depositedByCategory[itemCat] || 0) + moved;
  };

  let depositedTypes = 0;
  let depositedTotal = 0;
  let openTimeouts = 0;
  const depositedByCategory = {};
  const dirt = bot.inventory.items().find(i => i.name === 'dirt' && !protectedItem(i));
  if (dirt) remaining.set('dirt', remaining.get('dirt') - dirt.count);

  const depositIntoChest = async (chestBlock, filterCat = null) => {
    checkAborted(signal);
    const itemsNow = bot.inventory.items();
    const candidates = itemsNow.filter((item) => {
      if (!(amount(item) > 0)) return false;
      if (filterCat) {
        const itemCat = classifyItemCategory(item.name, normalizeItemEnchants(item, bot.registry));
        if (itemCat !== filterCat) return false;
      }
      return true;
    });
    if (!candidates.length) return {};
    if (isChestLidBlocked(bot, chestBlock)) {
      console.log('[Macro:store] 箱子上方被实心方块压住无法打开，跳过该箱子');
      return { obstructed: true };
    }

    const nav = await approachSharedChest(bot, chestBlock, signal, baseState, Boolean(chore));
    if (!nav.ok) {
      console.log(`[Macro:store] 无法到达箱子可视开阔侧 (${nav.reason})，跳过该箱子`);
      return { obstructed: true };
    }
    const targetChest = nav.block || chestBlock;
    if (isChestLidBlocked(bot, targetChest) || !canDirectlySeeBlock(bot, targetChest)) {
      console.log('[Macro:store] 箱子不可见或顶部受阻，跳过该箱子');
      return { obstructed: true };
    }

    const { container, timedOut, error: openErr } = await openContainerWithTimeout(bot, targetChest, {
      timeoutMs: 7000,
      opener: 'openContainer',
      signal,
    });
    if (!container) {
      if (timedOut) openTimeouts += 1;
      console.log('[Macro:store] 打开箱子超时/失败，跳过该箱子:', openErr?.message || 'chest_open_timeout');
      return { timedOut };
    }
    try {
      const allInv = bot.inventory.items();
      for (const item of allInv) {
        checkAborted(signal);
        const qty = amount(item);
        if (!(qty > 0)) continue;
        const itemCat = classifyItemCategory(item.name, normalizeItemEnchants(item, bot.registry));
        if (filterCat && itemCat !== filterCat) continue;
        const movable = Math.min(qty, rangeCapacity(container, item, 0, container.inventoryStart));
        if (!movable) continue;
        const hasEarlierProtected = (bot.inventory?.items?.() ?? []).some(
          (other) =>
            other.type === item.type &&
            other.slot < item.slot &&
            protectedItem(other)
        );
        try {
          if (hasEarlierProtected) {
            const winSlot =
              typeof item.slot === 'number' && item.slot >= 9 && item.slot <= 44
                ? Number(container.inventoryStart || 27) + (item.slot - 9)
                : -1;
            if (qty === item.count && winSlot >= 0 && typeof bot.clickWindow === 'function') {
              const beforeCount = container.slots?.[winSlot]?.count ?? item.count;
              await bot.clickWindow(winSlot, 0, 1);
              const afterCount = container.slots?.[winSlot]?.count ?? 0;
              const moved = Math.max(0, beforeCount - afterCount);
              if (moved <= 0) continue;
              record(item, itemCat, moved);
            }
            continue;
          }
          await container.deposit(item.type, null, movable);
          record(item, itemCat, movable);
        } catch {
          await cleanupContainerCursor(bot, container);
          if (container.selectedItem) break;
        }
      }
      if (isSharedChestsEnabled(baseState)) {
        baseState?.upsertSharedChest?.(chestBlock.position, summarizeContainer(container), extractChestBlockOpts(targetChest, bot.game?.dimension));
      }
      // 某类物品塞不下时，其他种类仍可能在第二轮合并到未满的堆叠。
      const chestSlots = Array.isArray(container.slots) && Number.isFinite(container.inventoryStart)
        ? container.slots.slice(0, container.inventoryStart)
        : null;
      const chestFull = Boolean(
        chestSlots && chestSlots.length > 0 && chestSlots.every(slot => slot && slot.count >= (slot.stackSize || 64))
      );
      return { chestFull };
    } finally {
      try {
        await cleanupContainerCursor(bot, container);
        await sleep(180);
        container.close();
        await sleep(180);
      } catch {
        // ignore
      }
    }
  };

  // 大仓库内先分类、再溢出，最后才轮到仓外箱子（包括带分类标签的旧箱）。
  for (const group of chests) {
    const chestEntries = group.map(block => ({
      block, category: baseState?.getChestEffectiveCategory?.(block.position) || 'misc',
    }));
    const skipPass2 = new Set();
    // Pass 1：先将匹配分类的物品分别送入对应分类箱
    for (const entry of chestEntries) {
      if (!entry.category || entry.category === 'misc') continue;
      const res = await depositIntoChest(entry.block, entry.category);
      if (res.obstructed || res.timedOut || res.chestFull) {
        skipPass2.add(entry.block);
      }
    }
    // Pass 2：剩余未匹配或溢出的物品存入通用箱（misc 优先，其次其他未满箱）
    const fallbackChests = [
      ...chestEntries.filter((e) => !e.category || e.category === 'misc'),
      ...chestEntries.filter((e) => e.category && e.category !== 'misc'),
    ];
    for (const entry of fallbackChests) {
      if (skipPass2.has(entry.block)) continue;
      await depositIntoChest(entry.block, null);
    }
  }

  console.log(`[Macro:store] 已存入共享箱子 ${depositedTypes} 类共 ${depositedTotal} 件物品`);
  return {
    ok: depositedTotal > 0,
    ...(depositedTotal > 0 ? {} : {
      // 保持原有多步计划的跳过语义，但不能把开箱失败、已满误报成背包空。
      reason: openTimeouts > 0 ? 'chest_open_timeout' : 'nothing_to_store',
      message: openTimeouts > 0 ? '箱子没打开，东西还在我包里喵~' :
        bot.inventory.items().some(i => amount(i) > 0) ? '没找到能放下的箱子，东西还在我包里喵~' :
          '背包里没有多余东西需要存进箱子~',
    }),
    depositedTypes,
    deposited: depositedTotal,
    byCategory: depositedByCategory,
  };
}

/** 自主设置家 (/sethome) 并持久化记录基地坐标 */
export async function sethomeMacro(bot, { baseState } = {}) {
  if (!bot.entity?.position) return { ok: false, reason: 'no_pos' };
  bot.chat('/sethome');
  baseState?.setHome(bot.entity.position, bot.game?.dimension && getBotDimensionNormalized(bot));
  const p = bot.entity.position.floored();
  console.log(`[Macro:sethome] 已在 (${p.x},${p.y},${p.z}) 设置 /sethome`);
  return { ok: true, pos: [p.x, p.y, p.z] };
}

/** 自主传送回家 (/home) 并校验位置/维度变化，避免未传送成功时误报 ok:true */
export async function goHomeMacro(bot, { baseState, signal, timeoutMs = 4500 } = {}) {
  checkAborted(signal);
  const home = baseState?.getHome?.() || null;
  if (!home) {
    console.log('[Macro:home] 尚未设置 /sethome');
    return { ok: false, moved: false, reason: 'no_home_set' };
  }

  const beforePos = bot.entity?.position?.clone?.() || null;
  const dimension = () => bot.game?.dimension ? getBotDimensionNormalized(bot) : null;
  const beforeDim = dimension();
  // 旧存档可能没有维度。新设家时才记录，避免用当前维度补写旧家的位置。
  const nearHome = (pos, dim) => Boolean(pos && (!home.dimension || home.dimension === dim) &&
    Math.hypot(pos.x - home.x, pos.z - home.z) <= 8 && Math.abs(pos.y - home.y) <= 6);
  const startedNearHome = nearHome(beforePos, beforeDim);
  const waitLimitMs = Math.max(1200, Math.min(10000, Number(timeoutMs) || 4500));

  let rejectedReason = null;
  let movedByEvent = false;
  const onMessage = (jsonMsg) => {
    const text = String(jsonMsg?.toString?.() ?? jsonMsg ?? '').trim();
    if (!text) return;
    if (/(?:do not have a home|no home|haven't set|home not found|未设置家|没有设置家|尚未设置|传送失败|冷却中|cooldown)/i.test(text)) {
      rejectedReason = text.slice(0, 120);
    }
  };
  const onMovedEvent = () => {
    movedByEvent = true;
  };

  bot.on?.('messagestr', onMessage);
  bot.on?.('forcedMove', onMovedEvent);
  bot.on?.('respawn', onMovedEvent);

  try {
    bot.chat('/home');
    const deadline = Date.now() + waitLimitMs;
    // 受击、走动和换维度都可能造成位移。等目标维度与实体坐标同步后才确认到家。
    while (true) {
      checkAborted(signal);
      if (rejectedReason) return { ok: false, moved: false, reason: 'home_rejected', detail: rejectedReason, home };
      const pos = bot.entity?.position;
      const dim = dimension();
      const dimChanged = Boolean(beforeDim && dim && beforeDim !== dim);
      const moved = dimChanged || Boolean(beforePos && pos && beforePos.distanceTo(pos) >= 2);
      if (nearHome(pos, dim)) {
        if (moved || movedByEvent || !startedNearHome) {
          const reason = dimChanged ? 'dimension_changed' : movedByEvent ? 'forced_move_near_home' : 'teleported';
          return { ok: true, moved: true, reason, home };
        }
        if (Date.now() >= deadline) return { ok: true, moved: false, reason: 'already_at_home', home };
      }
      if (Date.now() >= deadline) {
        const reason = home.dimension && dim && dim !== home.dimension ? 'wrong_dimension'
          : moved || movedByEvent ? 'off_target' : 'no_position_change';
        return { ok: false, moved, reason, home };
      }
      await sleepWithAbort(150, signal);
    }
  } finally {
    bot.removeListener?.('messagestr', onMessage);
    bot.removeListener?.('forcedMove', onMovedEvent);
    bot.removeListener?.('respawn', onMovedEvent);
  }
}

/** 自主返回上一个位置 (/back) */
export async function goBackMacro(bot, { waitMs = 1200, signal } = {}) {
  checkAborted(signal);
  const from = bot.entity?.position?.clone?.();
  const dimension = bot.game?.dimension;
  let teleported = false;
  // /back 没有可用历史时可能没有任何系统提示。记录服务端实际修正的位置，
  // 不把玩家推挤、后续走动或初次同步同一位置当成成功。只发一次，重发可能又传回去。
  const onMove = () => {
    const pos = bot.entity?.position;
    if (from && pos && from.distanceTo(pos) > 0.1) teleported = true;
  };
  bot.on?.('forcedMove', onMove);
  try {
    bot.chat('/back');
    await sleepWithAbort(waitMs, signal);
    const changedDimension = dimension && bot.game?.dimension && dimension !== bot.game.dimension;
    return teleported || changedDimension ? { ok: true } : { ok: false, reason: 'back_unconfirmed' };
  } finally {
    bot.removeListener?.('forcedMove', onMove);
  }
}

export async function backMacro(bot, opts = {}) {
  return await goBackMacro(bot, opts);
}

/** 插火把照明宏：背包没火把时会先尝试用煤+木棍现搓 */
export async function placeTorchMacro(bot, { baseState, signal } = {}) {
  checkAborted(signal);
  if (!bot.inventory.items().some((i) => i.name === 'torch')) {
    await craftMacro(bot, { item: 'torch', count: 1, baseState, signal });
  }
  const placed = await placeUtilityBlockNearBot(bot, 'torch', signal);
  if (!placed) {
    console.log('[Macro:torch] 背包无火把或脚边找不到合适位置');
    return { ok: false, reason: 'no_torch_or_spot' };
  }
  return { ok: true };
}

/** 兼容 Paper 1.21.11 的安全起床：Mineflayer 4.39.0 bot.wake() 发送 actionId=2 (stop_sprinting)，1.21.6+ 正确 leave_bed 为 actionId=0 */
export async function wakeBotSafe(bot) {
  if (!bot || !bot.isSleeping) return false;
  let wokeViaPacket = false;
  try {
    if (typeof bot._client?.write === 'function' && bot.entity?.id !== undefined) {
      bot._client.write('entity_action', {
        entityId: bot.entity.id,
        actionId: 0,
        jumpBoost: 0,
      });
      wokeViaPacket = true;
      await sleep(180);
    }
  } catch {
    // ignore and try native wake
  }
  if (bot.isSleeping && typeof bot.wake === 'function') {
    try {
      await bot.wake();
    } catch {
      // server may already have woken the bot
    }
  }
  return wokeViaPacket || !bot.isSleeping;
}

/** 找附近空床睡觉宏（严格禁止在下界/末地躺床，防止炸床暴毙；自动跳过已占用床） */
export async function sleepMacro(bot, { radius = 20, signal } = {}) {
  checkAborted(signal);
  const dim = getBotDimensionNormalized(bot);
  if (dim !== 'overworld') {
    console.warn(`[Macro:sleep] 当前处于非主世界维度 (${dim})，已拦截睡觉防止炸床！`);
    return { ok: false, reason: 'unsafe_dimension_bed_explosion', dimension: dim };
  }
  const reg = bot.registry?.blocksByName;
  const bedIds = reg
    ? Object.values(reg)
        .filter((b) => b && typeof b.name === 'string' && b.name.endsWith('_bed') && Number.isInteger(b.id))
        .map((b) => b.id)
    : [];
  const matcher = bedIds.length ? bedIds : (b) => b?.name?.endsWith?.('_bed');
  const isBedOccupied = (blk) => {
    const props = typeof blk?.getProperties === 'function' ? blk.getProperties() : blk?._properties;
    return props?.occupied === true || String(props?.occupied) === 'true';
  };

  let candidates = [];
  if (typeof bot.findBlocks === 'function') {
    const positions = bot.findBlocks({ matching: matcher, maxDistance: radius, count: 16 }) || [];
    const seen = new Set();
    for (const p of positions) {
      const blk = bot.blockAt?.(p);
      if (!blk || !blk.name?.endsWith?.('_bed')) continue;
      const key = `${blk.position.x},${blk.position.y},${blk.position.z}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (isBedOccupied(blk)) continue;
      candidates.push(blk);
    }
  }
  if (!candidates.length && typeof bot.findBlock === 'function') {
    const fallbackBed = bot.findBlock({ matching: matcher, maxDistance: radius });
    if (fallbackBed && !isBedOccupied(fallbackBed)) candidates.push(fallbackBed);
  }
  if (!candidates.length) {
    console.log(`[Macro:sleep] 附近 ${radius} 格没有找到空床`);
    return { ok: false, reason: 'no_bed' };
  }

  let lastReason = 'cannot_sleep';
  for (const bedBlock of candidates) {
    checkAborted(signal);
    if (bot.entity?.position && bot.entity.position.distanceTo(bedBlock.position) > 3.0) {
      try {
        if (typeof navigateToInteractableBlock === 'function') {
          const nav = await navigateToInteractableBlock(bot, bedBlock, { signal, timeoutMs: 8000 });
          if (!nav?.ok) {
            await gotoWithAbort(
              bot,
              new GoalNear(bedBlock.position.x, bedBlock.position.y, bedBlock.position.z, 2),
              { allowClearFoliage: true, signal }
            );
          }
        } else {
          await gotoWithAbort(
            bot,
            new GoalNear(bedBlock.position.x, bedBlock.position.y, bedBlock.position.z, 2),
            { allowClearFoliage: true, signal }
          );
        }
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        lastReason = err?.message || 'bed_unreachable';
        continue;
      }
    }
    try {
      await bot.sleep(bedBlock);
      console.log('[Macro:sleep] 已躺上床准备睡觉');
      return { ok: true };
    } catch (err) {
      lastReason = err?.message || 'cannot_sleep';
      if (/occupied/i.test(lastReason)) continue;
      console.log('[Macro:sleep] 当前无法睡觉:', lastReason);
      return { ok: false, reason: lastReason };
    }
  }
  console.log('[Macro:sleep] 当前无法睡觉:', lastReason);
  return { ok: false, reason: lastReason };
}

function combatTarget(entity) {
  return isEngageableHostile(entity) || (entity.name === 'creeper' && isHostileThreatEntity(entity));
}

export function nearbyThreats(bot, range, owner, previous) {
  return rankThreats(bot, combatTarget, range, owner, previous);
}

/** One controller owns movement, the hand and attack timing throughout an encounter. */
export async function defendNearbyHostiles(bot, { maxRange = 20, protectPlayer, signal, autoCombatSupplies, timeoutMs } = {}) {
  checkAborted(signal);
  if (inTacticalCombat(bot)) return { ok: false, reason: 'combat_active' };
  const follow = smoothFollowSessions.get(bot);
  stopFollowMacro(bot);
  if (follow) pausedFollow.set(bot, follow);
  try {
    return await runTacticalCombat(bot, {
    maxRange, protectPlayer, signal, autoCombatSupplies, timeoutMs,
    isHostile: combatTarget,
    scan: previous => nearbyThreats(bot, maxRange, protectPlayer ? resolvePlayerTarget(bot, protectPlayer).entity?.position : undefined, previous),
    chase(entity, tolerance = 1) {
      // Filter each landing, including diagonal steps and drops (which bypass
      // exclusionAreasStep). Keep the cached follow movements untouched.
      const movements = createSafeMovements(bot, { allowParkour: false });
      movements.maxDropDown = 4; // Pathfinder counts the supporting block.
      movements.infiniteLiquidDropdownDistance = false;
      const neighbors = movements.getNeighbors.bind(movements);
      movements.getNeighbors = node => neighbors(node).filter(next =>
        node.y - next.y < 4 && combatLanding(bot, next, node));
      bot.pathfinder.setMovements(movements);
      // Two blocks of tolerance can stop a chase on the wrong ledge.
      bot.pathfinder.setGoal(new GoalFollow(entity, Math.max(1, tolerance)), true);
    },
    });
  } finally {
    if (follow && pausedFollow.get(bot) === follow) {
      pausedFollow.delete(bot);
      if (!signal?.aborted && bot.health > 0 && !bot._client?.ended && !isFollowActive(bot)) {
        followMacro(bot, follow.username, follow.range, follow.opts);
      }
    }
  }
}

function findPlayerRecord(bot, targetName) {
  const players = bot?.players ?? {};
  if (targetName && players[targetName]) {
    return players[targetName];
  }
  if (targetName) {
    const lower = String(targetName).toLowerCase();
    const matched = Object.values(players).find(
      (p) => p?.username && p.username.toLowerCase() === lower
    );
    if (matched) return matched;
  }
  return null;
}

/**
 * 赠送物品前靠近目标玩家：若距离 > nearDistance 或实体未加载，先 /tpa（轮询 tpaWaitMs），
 * 仍未到位则降级 /minecraft:tp（轮询 tpFallbackWaitMs），由 Essentials 自动记录 /back 坐标。
 */
export async function teleportNearPlayerForGift(
  bot,
  targetName,
  { nearDistance = 6, tpaWaitMs = 1500, tpFallbackWaitMs = 1500, signal } = {}
) {
  checkAborted(signal);
  const targetRecord = resolvePlayerTarget(bot, targetName);
  if (!targetName || !targetRecord.online) {
    return { ok: false, teleported: false, reason: 'player_offline', dist: Infinity };
  }
  const resolvedName = targetRecord.name;

  const getDist = () => {
    const ent = resolvePlayerTarget(bot, resolvedName).entity;
    if (ent?.position && bot.entity?.position) {
      return bot.entity.position.distanceTo(ent.position);
    }
    return Infinity;
  };

  const initialDist = getDist();
  if (initialDist <= nearDistance) {
    return { ok: true, teleported: false, dist: initialDist };
  }

  const startPos = bot.entity?.position?.clone?.() ?? null;
  if (startPos) {
    // 保留起始位置快照以便日志排查；Essentials 会自动在 /tpa 与 /minecraft:tp 时登记 /back
    console.log(
      `[Macro:give] 玩家 ${resolvedName} 距离过远/未加载 (${Number.isFinite(initialDist) ? initialDist.toFixed(1) : '∞'} 格)，尝试 /tpa 传送`
    );
  }

  bot.chat(`/tpa ${resolvedName}`);
  const tpaDeadline = Date.now() + Math.max(0, tpaWaitMs);
  while (Date.now() < tpaDeadline) {
    checkAborted(signal);
    const curDist = getDist();
    if (curDist <= nearDistance) {
      return { ok: true, teleported: true, dist: curDist };
    }
    const stepMs = Math.min(100, Math.max(10, tpaDeadline - Date.now()));
    await sleepWithAbort(stepMs, signal);
  }

  let postTpaDist = getDist();
  if (postTpaDist > nearDistance) {
    bot.chat(`/minecraft:tp ${bot.username} ${resolvedName}`);
    const fbDeadline = Date.now() + Math.max(0, tpFallbackWaitMs);
    while (Date.now() < fbDeadline) {
      checkAborted(signal);
      const curDist = getDist();
      if (curDist <= nearDistance) {
        return { ok: true, teleported: true, dist: curDist };
      }
      const stepMs = Math.min(100, Math.max(10, fbDeadline - Date.now()));
      await sleepWithAbort(stepMs, signal);
    }
    postTpaDist = getDist();
  }

  const moved = Boolean(
    startPos && bot.entity?.position && bot.entity.position.distanceTo(startPos) > 6
  );
  return {
    ok: postTpaDist <= nearDistance,
    teleported: postTpaDist <= nearDistance || moved,
    dist: postTpaDist,
  };
}

/** 递交物品宏：支持单品名或 "all"/"材料" 批量把多余资源丢给玩家（超距时自动 /tpa -> 丢物 -> 等待 -> /back） */
export async function giveMacro(bot, { item, count = 1, player, baseState, waitAfterGiftMs = 5000, signal } = {}) {
  checkAborted(signal);
  const raw = String(item || '').trim().toLowerCase();
  const isGiveAll = raw === 'all' || raw === 'all_resources' || raw === '材料' || raw === '资源' || raw === '东西';
  const ironKitUnlocked = Boolean(baseState?.isIronKitUnlocked?.());

  const requestedPlayer = String(player || '').trim();
  const hasExplicitPlayer = Boolean(requestedPlayer && requestedPlayer !== 'YourMainMCName');
  let targetPlayerObj = hasExplicitPlayer ? findPlayerRecord(bot, requestedPlayer) : null;
  if (targetPlayerObj && targetPlayerObj.username === bot.username) {
    targetPlayerObj = null;
  }
  if (!targetPlayerObj && !hasExplicitPlayer) {
    targetPlayerObj =
      Object.values(bot.players ?? {}).find(
        (p) => p?.username && p.username !== bot.username
      ) ?? null;
  }

  if (!targetPlayerObj) {
    console.log('[Macro:give] 目标玩家不在线');
    return { ok: false, reason: 'player_offline', item: raw };
  }

  // 传送前先校验并锁定要赠送的物品，避免空手白跑一趟
  let itemsToGiveAll = [];
  let invItem = null;
  let invMatchingItems = [];
  let giveCount = 0;

  if (isGiveAll) {
    itemsToGiveAll = (bot.inventory?.items?.() ?? []).filter(
      (i) =>
        !isEssentialBotItem(i.name) &&
        !isProtectedPersonalGear(i, { ironKitUnlocked }) &&
        !hasBuildTag(i)
    );
    if (!itemsToGiveAll.length) {
      console.log('[Macro:give] 背包里没有可批量递交的多余资源');
      return { ok: false, reason: 'no_items_to_give', item: 'resources', count: 0 };
    }
  } else {
    const itemName = resolveItemName(item);
    const findMatchingItems = () => {
      const all = bot.inventory?.items?.() ?? [];
      const exact = all.filter((i) => i.name === itemName);
      if (exact.length) return exact;
      const oakSuffix = getOakWoodSuffix(itemName);
      if (oakSuffix) {
        const woodFamily = all.filter((i) => i.name.endsWith(oakSuffix));
        if (woodFamily.length) return woodFamily;
      }
      return all.filter((i) => i.name.includes(itemName));
    };
    let matching = findMatchingItems();
    if (!matching.length) {
      await sleepWithAbort(350, signal);
      matching = findMatchingItems();
    }
    if (!matching.length) {
      console.log(`[Macro:give] 背包里没有 ${itemName}`);
      return { ok: false, reason: 'item_not_in_inventory', item: itemName };
    }

    // 优先递交非随身 OP / 非建造材料的普通物品；若只有随身个人装备则拒绝交出
    let eligible = matching.filter(
      (i) => !isProtectedPersonalGear(i, { ironKitUnlocked }) && !hasBuildTag(i)
    );
    if (!eligible.length && matching.length > 1) {
      eligible = matching.filter((i) => !isPersonalOpTagged(i) && !hasBuildTag(i));
    }
    if (!eligible.length) {
      const blockedItem = matching.find((i) => isProtectedPersonalGear(i, { ironKitUnlocked })) || matching[0];
      console.log(`[Macro:give] 拒绝交出随身自用装备: ${blockedItem.name}`);
      return { ok: false, reason: 'personal_op_gear', item: blockedItem.name };
    }
    invItem = eligible[0];
    invMatchingItems = eligible.filter((i) => i.name === invItem.name);
    const totalAvail = invMatchingItems.reduce((sum, i) => sum + Number(i.count || 0), 0);
    giveCount = Math.min(totalAvail, Math.max(1, Number(count) || 1));
  }

  const getTargetEntity = () =>
    findPlayerRecord(bot, targetPlayerObj.username)?.entity ?? targetPlayerObj.entity ?? null;
  const getTargetDist = () => {
    const ent = getTargetEntity();
    if (!ent?.position || !bot.entity?.position) return Infinity;
    return bot.entity.position.distanceTo(ent.position);
  };

  const safeTossItem = async (targetItem, qtyToToss) => {
    const qty = Math.min(targetItem.count, Math.max(1, qtyToToss));
    if (qty >= targetItem.count && typeof bot.tossStack === 'function') {
      await bot.tossStack(targetItem);
      return qty;
    }
    const hasEarlierProtected = (bot.inventory?.items?.() ?? []).some(
      (other) =>
        other.type === targetItem.type &&
        other.slot < targetItem.slot &&
        (isProtectedPersonalGear(other, { ironKitUnlocked }) || hasBuildTag(other))
    );
    if (!hasEarlierProtected) {
      await bot.toss(targetItem.type, null, qty);
      return qty;
    }
    if (typeof bot.clickWindow === 'function' && typeof targetItem.slot === 'number') {
      await bot.clickWindow(targetItem.slot, 0, 0);
      for (let i = 0; i < qty; i++) {
        await bot.clickWindow(-999, 1, 0);
      }
      if (targetItem.count > qty) {
        await bot.clickWindow(targetItem.slot, 0, 0);
      }
      return qty;
    }
    if (typeof bot.tossStack === 'function') {
      await bot.tossStack(targetItem);
      return targetItem.count;
    }
    return 0;
  };

  let teleported = false;
  // 已发出与已抵达分开记录。即使没有确认位移，finally 也不能再发第二次 /back。
  let backSent = false;
  let returnedBack = false;
  try {
    if (getTargetDist() > 6) {
      const tpRes = await teleportNearPlayerForGift(bot, targetPlayerObj.username, {
        nearDistance: 6,
        signal,
      });
      teleported = Boolean(tpRes?.teleported);
      if (!tpRes?.ok) {
        console.log(`[Macro:give] 传送后仍无法接近玩家 ${targetPlayerObj.username}，取消丢出以免掉在空地`);
        return { ok: false, reason: 'player_not_reachable', item: isGiveAll ? 'resources' : invItem.name };
      }
    }

    if (getTargetDist() > 3.2) {
      const ent = getTargetEntity();
      if (ent?.position) {
        try {
          await gotoWithAbort(
            bot,
            new GoalNear(ent.position.x, ent.position.y, ent.position.z, 2),
            {
              allowClearFoliage: true,
              timeoutMs: 4500,
              stuckTimeoutMs: 1800,
              signal,
            }
          );
        } catch (err) {
          if (err?.name === 'AbortError' || signal?.aborted) throw err;
        }
      }
    }

    // 丢出前再次确认最终距离 <= 6 格，绝不往空地乱丢
    if (getTargetDist() > 6) {
      console.log(`[Macro:give] 玩家 ${targetPlayerObj.username} 已离开 6 格范围，取消丢出`);
      return { ok: false, reason: 'player_not_reachable', item: isGiveAll ? 'resources' : invItem.name };
    }

    const finalEntity = getTargetEntity();
    if (finalEntity?.position) {
      await bot.lookAt(finalEntity.position.offset(0, 1.4, 0), true);
    }

    let tossedTotal = 0;
    if (isGiveAll) {
      for (const extraItem of itemsToGiveAll) {
        checkAborted(signal);
        const dropped = await safeTossItem(extraItem, extraItem.count);
        tossedTotal += dropped;
        await sleepWithAbort(120, signal);
      }
      console.log(`[Macro:give] 已批量递交多余资源共 ${tossedTotal} 个`);
    } else {
      let remaining = giveCount;
      for (const stack of invMatchingItems) {
        if (remaining <= 0) break;
        checkAborted(signal);
        const take = Math.min(stack.count, remaining);
        const dropped = await safeTossItem(stack, take);
        tossedTotal += dropped;
        remaining -= dropped;
        if (remaining > 0) await sleepWithAbort(100, signal);
      }
      console.log(`[Macro:give] 已递交 ${invItem.name} x${tossedTotal}`);
    }

    if (teleported) {
      console.log(
        `[Macro:give] 已传送赠送完毕，等待 ${Math.round(waitAfterGiftMs / 1000)} 秒后 /back 返回原位...`
      );
      await sleepWithAbort(waitAfterGiftMs, signal);
      backSent = true;
      returnedBack = (await backMacro(bot, { signal })).ok;
    }

    if (isGiveAll) {
      return {
        ok: tossedTotal > 0,
        item: 'resources',
        count: tossedTotal,
        teleported,
        returnedBack,
      };
    }

    return {
      ok: true,
      item: invItem.name,
      count: tossedTotal,
      teleported,
      returnedBack,
    };
  } finally {
    if (teleported && !backSent && !signal?.aborted) {
      await backMacro(bot, { signal }).catch(() => {});
    }
  }
}

/** 寻路宏：前往坐标或指定玩家 */
export async function gotoMacro(bot, { x, y, z, player, range = 2, signal } = {}) {
  checkAborted(signal);
  let targetPos = null;
  if (player) {
    const resolvedEnt = resolvePlayerTarget(bot, player).entity;
    if (resolvedEnt?.position) targetPos = resolvedEnt.position;
  }
  if (!targetPos && Number.isFinite(Number(x)) && Number.isFinite(Number(z))) {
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

const smoothFollowSessions = new WeakMap();
const pausedFollow = new WeakMap();

function resolveFollowTarget(bot, username) {
  return username ? resolvePlayerTarget(bot, username).entity : null;
}

function clearFollowControls(bot) {
  if (!bot || typeof bot.setControlState !== 'function') return;
  try {
    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
    bot.setControlState('jump', false);
  } catch {
    // ignore if bot disconnected
  }
}

function isFarmlandUnderPos(bot, pos) {
  if (!bot?.blockAt || !pos) return false;
  const nearBelow = bot.blockAt(pos.offset(0, -0.2, 0));
  if (nearBelow?.name === 'farmland') return true;
  const fullBelow = bot.blockAt(pos.offset(0, -1, 0));
  return fullBelow?.name === 'farmland';
}

function isFarmlandAhead(bot, yaw) {
  const pos = bot?.entity?.position;
  if (!bot?.blockAt || !pos) return false;
  const dx = -Math.sin(yaw);
  const dz = -Math.cos(yaw);
  const baseY = Math.floor(pos.y + 0.15);
  for (const dist of [0.65, 1.2]) {
    const ax = Math.floor(pos.x + dx * dist);
    const az = Math.floor(pos.z + dz * dist);
    const atFloor = bot.blockAt(new Vec3(ax, baseY - 1, az));
    const atFeet = bot.blockAt(new Vec3(ax, baseY, az));
    if (atFloor?.name === 'farmland' || atFeet?.name === 'farmland') return true;
  }
  return false;
}

const hotStep = new Set(['lava', 'flowing_lava', 'fire', 'soul_fire', 'magma_block', 'campfire', 'soul_campfire']);

function safeStep(bot, feet, depth) {
  for (let i = -1; i <= depth; i++) {
    const block = bot.blockAt(feet.offset(0, -i, 0));
    if (!block || hotStep.has(block.name)) return false;
    if (i >= 0 && block.boundingBox === 'block') return true;
  }
  return false;
}

// Check both shoulders as well as the line of travel before steering or jumping.
function unsafeFollowLane(bot, yaw, dimension) {
  if (dimension === 'overworld') return false;
  const pos = bot.entity.position;
  const dx = -Math.sin(yaw), dz = -Math.cos(yaw);
  for (const d of [0.55, 1.1, 1.6, 2]) {
    for (const side of [0, -0.75, 0.75]) {
      const p = pos.offset(dx * d + dz * side, 0.15, dz * d - dx * side).floored();
      if (!safeStep(bot, p, 4)) return true;
    }
  }
  return false;
}

export function shouldJumpAhead(bot, yaw, laneChecked = false) {
  if (!bot?.entity?.position) return false;
  if (!laneChecked && unsafeFollowLane(bot, yaw, getBotDimensionNormalized(bot))) return false;
  if (bot.entity.isInWater || bot.entity.isInLava) return true;
  if (!bot.entity.onGround) return false;
  if (isFarmlandUnderPos(bot, bot.entity.position) || isFarmlandAhead(bot, yaw)) return false;
  if (bot.entity.isCollidedHorizontally) return true;

  const dx = -Math.sin(yaw);
  const dz = -Math.cos(yaw);
  const pos = bot.entity.position;
  // 耕地/土径/灵魂沙顶面高度为 0.9375/0.875，需 +0.15 再取整，避免把同层平地误判成前方 1 格障碍而反复原地跳踩田
  const baseY = Math.floor(pos.y + 0.15);
  for (const dist of [0.75, 1.15]) {
    const ahead = new Vec3(Math.floor(pos.x + dx * dist), baseY, Math.floor(pos.z + dz * dist));
    const footBlk = bot.blockAt(ahead);
    if (footBlk && footBlk.boundingBox === 'block' && footBlk.name !== 'farmland' && footBlk.name !== 'dirt_path') {
      const above1 = bot.blockAt(ahead.offset(0, 1, 0));
      const above2 = bot.blockAt(ahead.offset(0, 2, 0));
      const clear1 = !above1 || above1.boundingBox !== 'block';
      const clear2 = !above2 || above2.boundingBox !== 'block';
      if (clear1 && clear2) return true;
    }
  }
  return false;
}

export function isFollowActive(bot) {
  return Boolean(bot && smoothFollowSessions.get(bot));
}

export function stopFollowMacro(bot) {
  if (!bot) return;
  pausedFollow.delete(bot);
  const session = smoothFollowSessions.get(bot);
  if (session) {
    smoothFollowSessions.delete(bot);
    session.stop();
  }
  bot.pathfinder?.setGoal(null);
  clearFollowControls(bot);
}

/** 跟随玩家宏：近距离（<=16 格、地形简单）优先用 mineflayer-movement 平滑跟随，远距/高差/卡住自动回退 pathfinder */
export function followMacro(bot, username, range = 2, opts = {}) {
  const target = resolveFollowTarget(bot, username);
  if (!target) return false;

  stopFollowMacro(bot);

  const smoothEnabled =
    opts.smoothEnabled !== undefined
      ? Boolean(opts.smoothEnabled)
      : isEnvFlagEnabled('SMOOTH_FOLLOW', true);

  // 两种跟随方式都要实时看手持物。仅依赖 GoalFollow 无法识别原地换剑。
  let initialized = false;
  let stopped = false;
  let mode = 'smooth';
  let fallbackUntil = 0;
  let lastSteerAt = 0;
  let lastIdleLookAt = 0;
  let lastMovePos = bot.entity?.position?.clone() ?? null;
  let lastProgressAt = Date.now();
  const stopDist = Math.max(2.5, Number(range) + 0.6);
  let holdingForSword = false;
  let pathTarget = null;
  let dimension = getBotDimensionNormalized(bot);
  let stalledSince = 0, stallOrigin = null;

  function releasePath() {
    if (mode === 'pathfinder') bot.pathfinder?.setGoal(null);
    mode = 'smooth';
    pathTarget = null;
  }

  const switchToPathfinder = (liveTarget) => {
    if (mode !== 'pathfinder' || liveTarget !== pathTarget) {
      pathTarget = liveTarget;
      mode = 'pathfinder';
      clearFollowControls(bot);
      const movements = buildSafeMovements(bot, { allowClearFoliage: true, cautious: dimension !== 'overworld' });
      bot.pathfinder.setMovements(movements);
      bot.pathfinder.setGoal(new GoalFollow(liveTarget, range), true);
    }
    lastProgressAt = Date.now();
  };

  const onPhysicsTick = () => {
    if (stopped) return;
    const curPos = bot.entity?.position;
    if (!curPos || bot.health <= 0 || bot.isSleeping) {
      stopFollowMacro(bot);
      return;
    }

    if (opts.isRescuing?.()) {
      // The rescue already cancelled the goal. Don't reset its drift/swim controls.
      mode = 'smooth';
      pathTarget = stallOrigin = null;
      lastProgressAt = Date.now();
      return;
    }
    const currentDimension = getBotDimensionNormalized(bot);
    if (currentDimension !== dimension) {
      releasePath();
      dimension = currentDimension;
      stallOrigin = null;
      fallbackUntil = 0;
    }
    const liveEnabled = bot.movement &&
      (typeof opts.isSmoothEnabled === 'function' ? opts.isSmoothEnabled() : smoothEnabled);
    const liveTarget = resolveFollowTarget(bot, username);
    if (!liveTarget?.position) {
      const stillOnline =
        username &&
        (Boolean(bot.players?.[username]) ||
          Object.values(bot.players ?? {}).some(
            (p) => p?.username && p.username.toLowerCase() === String(username).toLowerCase()
          ));
      if (stillOnline) {
        if (dimension !== 'overworld') requestReunion(bot, username);
        releasePath();
        clearFollowControls(bot);
        return;
      }
      stopFollowMacro(bot);
      return;
    }

    if (bot.targetDigBlock || bot.pvp?.target) {
      clearFollowControls(bot);
      lastProgressAt = Date.now();
      return;
    }

    const now = Date.now();
    const dist = curPos.distanceTo(liveTarget.position);
    const dy = Math.abs(liveTarget.position.y - curPos.y);

    // 剑在被跟随者主手时才提前收步，给冲刺惯性留余量。这里只松开
    // 移动键、取消追赶，不设置后退目标。玩家贴过来或原地拔剑都可以。
    // 分层时照常寻路上楼，护卫及战斗追敌也保留原来的接近距离。
    const sword = !opts.guard && dy <= 3.5 && liveTarget.heldItem?.name?.endsWith('_sword');
    holdingForSword = Boolean(sword && dist <= (holdingForSword ? 6 : 5.5));
    // Keep a separate progress window across smooth/pathfinder retries.
    if (dimension !== 'overworld' && !holdingForSword && dist > stopDist) {
      if (!stallOrigin || curPos.distanceTo(stallOrigin) > 1.5) {
        stallOrigin = curPos.clone();
        stalledSince = now;
      }
      if (dist > 48 || now - stalledSince >= 4500) {
        const safe = safeReunionTarget(bot, liveTarget);
        if (safe) requestReunion(bot, username, now);
        if (dist > 48 && safe) {
          releasePath();
          clearFollowControls(bot);
          return;
        }
      }
    } else stallOrigin = null;

    if (!holdingForSword && (!liveEnabled || dist > 16 || dy > 3.5 || now < fallbackUntil)) {
      switchToPathfinder(liveTarget);
      return;
    }

    if (mode === 'pathfinder') {
      releasePath();
      lastMovePos = curPos.clone();
      lastProgressAt = now;
    }

    if (holdingForSword || dist <= stopDist) {
      clearFollowControls(bot);
      lastMovePos = curPos.clone();
      lastProgressAt = now;
      if (now - lastIdleLookAt >= 450) {
        lastIdleLookAt = now;
        const eyeY = Number.isFinite(liveTarget.eyeHeight) ? liveTarget.eyeHeight : 1.62;
        bot.lookAt(liveTarget.position.offset(0, eyeY, 0), false).catch(() => {});
      }
      return;
    }

    if (!lastMovePos || curPos.distanceTo(lastMovePos) >= 0.3) {
      lastMovePos = curPos.clone();
      lastProgressAt = now;
    } else if (now - lastProgressAt >= 1500) {
      console.log(`[Follow] 平滑跟随连续 1.5s 未前进 (dist=${dist.toFixed(1)})，自动回退 pathfinder`);
      fallbackUntil = now + 4000;
      switchToPathfinder(liveTarget);
      return;
    }

    if (now - lastSteerAt >= 100) {
      lastSteerAt = now;
      try {
        if (!initialized) {
          if (!Object.keys(bot.movement.heuristic?.active ?? {}).length && bot.movement.goals?.Default) {
            bot.movement.setGoal(bot.movement.goals.Default);
          }
          initialized = true;
        }
        bot.movement.heuristic.get('proximity')?.target(liveTarget.position);
        const yaw = bot.movement.getYaw(240, 15, 1);
        bot.look(yaw, 0, true).catch(() => {});
      } catch {
        // 回退 pathfinder 以防 raycast 边缘异常
        fallbackUntil = now + 4000;
        switchToPathfinder(liveTarget);
        return;
      }
    }

    const curYaw = bot.entity.yaw ?? 0;
    const onFarmland = isFarmlandUnderPos(bot, curPos);
    const farmlandAhead = isFarmlandAhead(bot, curYaw);
    if (unsafeFollowLane(bot, curYaw, dimension) || (!onFarmland && farmlandAhead)) {
      // 农田绕行、末地细桥或下界陡崖都交给逐格检查落脚点的寻路器。
      fallbackUntil = now + 2500;
      switchToPathfinder(liveTarget);
      return;
    }

    bot.setControlState('forward', true);
    bot.setControlState('sprint', !onFarmland && !farmlandAhead && dist > (sword ? 7.5 : 5.5));
    bot.setControlState('jump', !onFarmland && !farmlandAhead && shouldJumpAhead(bot, curYaw, true));
  };

  const session = {
    username, range, opts,
    stop() {
      if (stopped) return;
      stopped = true;
      bot.removeListener?.('physicsTick', onPhysicsTick);
      bot.pathfinder?.setGoal(null);
      clearFollowControls(bot);
    },
  };

  smoothFollowSessions.set(bot, session);
  bot.on?.('physicsTick', onPhysicsTick);
  if (!smoothEnabled || !bot.movement) onPhysicsTick();
  return true;
}

/** 遇险脱离宏：背离最近可达敌对生物撤离（若无特定生物目标则向当前朝向反方向退避） */
export function fleeMacro(bot, distance = 12, { threatPos = null } = {}) {
  const pos = bot.entity?.position;
  if (!pos) return;

  let dangerPos = threatPos;
  if (!dangerPos) {
    const hostiles = Object.values(bot.entities ?? {})
      .filter((e) => e !== bot.entity && isHostileThreatEntity(e) && isEntityReachableForCombat(bot, e, 16))
      .sort((a, b) => a.position.distanceTo(pos) - b.position.distanceTo(pos));
    if (hostiles.length > 0) {
      dangerPos = hostiles[0].position;
    }
  }

  let dx = 0;
  let dz = 0;
  if (dangerPos) {
    const vx = pos.x - dangerPos.x;
    const vz = pos.z - dangerPos.z;
    const len = Math.hypot(vx, vz) || 1;
    dx = (vx / len) * distance;
    dz = (vz / len) * distance;
  } else {
    const yaw = bot.entity.yaw ?? 0;
    dx = Math.sin(yaw) * distance;
    dz = Math.cos(yaw) * distance;
  }

  const movements = buildSafeMovements(bot, { allowClearFoliage: true });
  bot.pathfinder.setMovements(movements);
  bot.pathfinder.setGoal(new GoalNear(pos.x + dx, pos.y, pos.z + dz, 2));
}
