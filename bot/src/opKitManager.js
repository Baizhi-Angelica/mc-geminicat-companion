/**
 * 随身 OP 自备装备与仓库铁量晋级管理模块：
 * - 控制开关：OP_SELF_KIT（默认 true）、IRON_UPGRADE_THRESHOLD（默认 64）
 * - 铁储量 < 64 时维护石质三件套 + 弓/箭/钓竿
 * - 铁储量 >= 64 后永久解锁铁套（ironKitUnlocked），清理旧石质工具，补充铁套 + 盾牌 + 铁铲并自动穿戴
 * - 所有 OP 自给个人装备均带 vanishing_curse 与 custom_data={geminicat_personal:1b}，防止死亡掉落或误交玩家/存箱
 */
import nbt from 'prismarine-nbt';
import { Vec3 } from 'vec3';
import { equipBestArmor } from './macros.js';
import { extractChestBlockOpts } from './baseState.js';

const feedbackSilencedBots = new WeakSet();
let lastChestRefreshAt = 0;
let refreshingChest = false;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isOpSelfKitEnabled() {
  const raw = process.env.OP_SELF_KIT;
  if (raw === undefined || raw === null || String(raw).trim() === '') return true;
  return !['0', 'false', 'no', 'off'].includes(String(raw).trim().toLowerCase());
}

// Java 1.21.11 SlotComponent uses a zero-based potion registry id. Also accept
// named components from inventory adapters and saved items.
const combatPotions = new Map([[11, 'fire_resistance'], [12, 'long_fire_resistance'],
  [13, 'swiftness'], [14, 'long_swiftness'], [15, 'strong_swiftness'],
  [19, 'turtle_master'], [20, 'long_turtle_master'], [21, 'strong_turtle_master'],
  [24, 'healing'], [25, 'strong_healing'],
  [31, 'regeneration'], [32, 'long_regeneration'], [33, 'strong_regeneration'],
  [34, 'strength'], [35, 'long_strength'], [36, 'strong_strength']]);

export function combatPotion(item) {
  if (!['potion', 'splash_potion'].includes(item?.name)) return;
  const component = item.componentMap?.get?.('potion_contents') ??
    item.components?.find?.(c => c.type === 'potion_contents') ?? item.potionContents;
  const contents = component?.data ?? component;
  const key = contents?.potionId ?? contents?.potion ?? item.nbt?.value?.Potion?.value;
  return typeof key === 'number' ? combatPotions.get(key) : key?.replace?.(/^minecraft:/, '');
}

const recentSupply = new WeakMap();
const supplyLives = new WeakMap();

function supplyLife(bot) {
  let life = supplyLives.get(bot);
  if (!life) {
    life = { id: bot.entity?.id, generation: 0 };
    supplyLives.set(bot, life);
    const reset = () => {
      recentSupply.delete(bot);
      toolRefillCooldowns.get(bot)?.delete('_pickaxe');
      life.id = bot.entity?.id;
      life.generation++;
    };
    bot.on?.('death', reset);
    bot.on?.('spawn', reset);
    // A full clear between rounds removes equipment too. Drinking the last
    // bottle (or waiting for a give acknowledgement) is not a new life.
    bot.inventory.on?.('updateSlot', (_slot, oldItem, newItem) => {
      if (newItem || !oldItem || !recentSupply.has(bot) ||
          !/(?:_sword|_axe|_pickaxe|bow|_helmet|_chestplate|_leggings|_boots)$/.test(oldItem.name)) return;
      queueMicrotask(() => {
        if (recentSupply.has(bot) && !bot.inventory.selectedItem && !bot.inventory.items().length &&
            ![5, 6, 7, 8, 45].some(i => bot.inventory.slots?.[i]) && !activeEffect(bot, 'Strength', 4)) reset();
      });
    });
  }
  if (life.id !== bot.entity?.id) {
    recentSupply.delete(bot);
    toolRefillCooldowns.get(bot)?.delete('_pickaxe');
    life.id = bot.entity?.id;
    life.generation++;
  }
  return life;
}

export function activeEffect(bot, name, fallback) {
  const id = bot.registry?.effectsByName?.[name]?.id ?? fallback;
  return Object.entries(bot.entity?.effects ?? {}).find(([key, e]) => {
    if (!e || e.duration === 0) return false;
    const effect = String(e.name ?? key).replace(/^minecraft:/, '').replaceAll('_', '').toLowerCase();
    const value = Number(e.id ?? key);
    return effect === name.toLowerCase() || (!e.name && (value === id || (name === 'Strength' && value === 5)));
  })?.[1];
}

function supplyCombatPickaxe(bot, ledger, space, now) {
  const held = getAllBotHeldItems(bot);
  if ([...held, bot.heldItem, bot.inventory.selectedItem].some(i => i?.name?.endsWith('_pickaxe'))) {
    ledger.pickRequested = false;
    return;
  }
  if (space <= 0 || (ledger.pickRequested && (ledger.pickRetries >= 2 || now - ledger.pickAt < 5000))) return;
  // Share the acknowledgement window with the on-demand tool supplier.
  const cooldowns = toolRefillCooldowns.get(bot) ?? new Map();
  if (now - cooldowns.get('_pickaxe') < 1500) return;
  const base = bot._opKitContext?.baseState;
  const iron = base?.isIronKitUnlocked?.() || computeWarehouseIronCount(base, bot) >= getIronUpgradeThreshold() ||
    [5, 6, 7, 8].some(slot => /^(iron|norman|diamond|netherite)_/.test(bot.inventory.slots?.[slot]?.name));
  ledger.pickRetries = ledger.pickRequested ? ledger.pickRetries + 1 : 0;
  ledger.pickRequested = true;
  ledger.pickAt = now;
  cooldowns.set('_pickaxe', now);
  toolRefillCooldowns.set(bot, cooldowns);
  bot.chat(`/minecraft:give ${bot.username} minecraft:${iron ? 'iron' : 'stone'}_pickaxe 1`);
}

// A fresh controller may see neither the preceding give packet nor its effect yet.
export function supplyCombatItems(bot, ledger, boss) {
  const quota = boss ? 3 : 1;
  if (!bot.username || !bot.chat) return;
  const ctxEnabled = typeof bot._opKitContext?.isEnabled === 'function' ? bot._opKitContext.isEnabled() : true;
  if (!ctxEnabled || !isOpSelfKitEnabled()) return;
  if (typeof bot._opKitContext?.isEnabled === 'function') ensureCommandFeedbackDisabled(bot);
  const life = supplyLife(bot);
  if (!(bot.health > 0)) {
    recentSupply.delete(bot);
    life.generation++;
    return;
  }
  if (ledger.generation != null && ledger.generation !== life.generation) {
    for (const key of ['quota', 'drunk', 'Strength', 'Regeneration', 'Healing', 'Absorption',
      'FireResistance', 'Speed', 'Resistance', 'awaitStockUntil', 'checkedAt']) delete ledger[key];
    ledger.apple = ledger.pickRequested = false;
  }
  ledger.generation = life.generation;
  const now = Date.now();
  const last = recentSupply.get(bot);
  if (last && now - last.at >= 90000) recentSupply.delete(bot);
  const recent = recentSupply.get(bot);
  // The ledger caps one encounter. Only the separate re-entry guard expires.
  let space = bot.inventory.emptySlotCount?.() ?? Infinity;
  if (ledger.quota >= quota) {
    if (!(now < ledger.awaitStockUntil)) supplyCombatPickaxe(bot, ledger, space, now);
    return;
  }
  const items = bot.inventory.items();
  const count = predicate => items.reduce((n, it) => n + (predicate(it) ? it.count ?? 1 : 0), 0);
  const stock = count(it => combatPotion(it) === 'strong_strength');
  const upgrading = boss && (recent?.quota === 1 || ledger.quota === 1);
  const covered = Math.max(stock, recent?.quota ?? 0, ledger.quota ?? 0);
  const missing = !upgrading && activeEffect(bot, 'Strength', 4) ? 0 : Math.max(0, quota - covered);
  const apple = boss && !recent?.apple && !ledger.apple && !count(it => it.name === 'enchanted_golden_apple');
  const bottles = Math.min(missing, Math.max(0, space - (apple && space > 1 ? 1 : 0)));
  // A full inventory is not an acknowledgement. Only reserve what fits.
  ledger.quota = quota - missing + bottles;
  ledger.checkedAt ??= now;
  if (bottles || (apple && space > 0) || (!recent && stock >= quota)) {
    recentSupply.set(bot, { at: now, quota: covered + bottles,
      apple: boss && (!apple || space > bottles) });
  }
  if (bottles > 0) {
    ledger.awaitStockUntil = now + 300;
    bot.chat(`/minecraft:give ${bot.username} minecraft:potion[minecraft:potion_contents={potion:"minecraft:strong_strength"}] ${bottles}`);
    space -= bottles;
  }
  if (apple && space > 0) {
    bot.chat(`/minecraft:give ${bot.username} minecraft:enchanted_golden_apple 1`);
    space--;
  }
  supplyCombatPickaxe(bot, ledger, space, now);
}

export function getIronUpgradeThreshold() {
  const parsed = Number(process.env.IRON_UPGRADE_THRESHOLD);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 64;
}

export function ensureCommandFeedbackDisabled(bot) {
  if (!bot || typeof bot.chat !== 'function') return;
  if (feedbackSilencedBots.has(bot)) return;
  feedbackSilencedBots.add(bot);
  try {
    bot.chat('/minecraft:gamerule minecraft:send_command_feedback false');
  } catch {
    // ignore
  }
}

function inspectValueForKey(val, targetKey, depth = 0) {
  if (val == null || depth > 6) return false;
  if (typeof val === 'string') {
    return val.includes(targetKey);
  }
  if (Array.isArray(val)) {
    return val.some((entry) => inspectValueForKey(entry, targetKey, depth + 1));
  }
  if (val instanceof Map) {
    for (const [k, v] of val.entries()) {
      if (String(k).includes(targetKey) || inspectValueForKey(v, targetKey, depth + 1)) {
        return true;
      }
    }
    return false;
  }
  if (typeof val === 'object') {
    for (const [k, v] of Object.entries(val)) {
      if (k.includes(targetKey) || inspectValueForKey(v, targetKey, depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

function simplifyNbtSafe(rawNbt) {
  if (!rawNbt) return null;
  try {
    if (rawNbt.type && rawNbt.value !== undefined) {
      return nbt.simplify(rawNbt);
    }
  } catch {
    // ignore malformed nbt
  }
  return rawNbt;
}

export function hasCustomDataFlag(item, flagKey) {
  if (!item || !flagKey) return false;

  // 1.20.5+ / 1.21.11 prismarine-item componentMap
  if (item.componentMap instanceof Map) {
    const custom = item.componentMap.get('custom_data');
    if (custom) {
      const simplified = simplifyNbtSafe(custom.data ?? custom);
      if (inspectValueForKey(simplified, flagKey) || inspectValueForKey(custom, flagKey)) {
        return true;
      }
    }
  }

  // components array fallback
  if (Array.isArray(item.components)) {
    for (const comp of item.components) {
      if (comp?.type === 'custom_data') {
        const simplified = simplifyNbtSafe(comp.data ?? comp);
        if (inspectValueForKey(simplified, flagKey) || inspectValueForKey(comp, flagKey)) {
          return true;
        }
      }
    }
  }

  // direct custom_data / nbt fallback
  if (item.custom_data && inspectValueForKey(item.custom_data, flagKey)) {
    return true;
  }
  if (item.nbt) {
    const simplified = simplifyNbtSafe(item.nbt);
    if (inspectValueForKey(simplified, flagKey) || inspectValueForKey(item.nbt, flagKey)) {
      return true;
    }
  }
  return false;
}

export function hasVanishingCurse(item, registry = null) {
  if (!item) return false;
  const vanishingId = registry?.enchantmentsByName?.vanishing_curse?.id ?? 41;
  const hasVanishingEntry = (list) => {
    if (!Array.isArray(list)) return false;
    for (const e of list) {
      if (!e) continue;
      const name = String(e.name ?? e.id ?? '').toLowerCase();
      if (name.includes('vanishing_curse')) return true;
      if (Number(e.id) === vanishingId) return true;
    }
    return false;
  };
  if (Array.isArray(item.enchants)) {
    if (hasVanishingEntry(item.enchants)) return true;
  } else if (item.enchants && typeof item.enchants === 'object') {
    if (hasVanishingEntry(item.enchants.enchantments)) return true;
  }
  if (item.componentMap instanceof Map) {
    const ench = item.componentMap.get('enchantments');
    const data = ench?.data ?? ench;
    if (hasVanishingEntry(data?.enchantments ?? data)) return true;
    if (ench && inspectValueForKey(data, 'vanishing_curse')) {
      return true;
    }
  }
  if (Array.isArray(item.components)) {
    for (const comp of item.components) {
      if (comp?.type === 'enchantments' || comp?.type === 'stored_enchantments') {
        const data = comp.data ?? comp;
        if (hasVanishingEntry(data?.enchantments ?? data)) return true;
        if (inspectValueForKey(data, 'vanishing_curse')) {
          return true;
        }
      }
    }
  }
  if (item.nbt) {
    const simplified = simplifyNbtSafe(item.nbt);
    if (inspectValueForKey(simplified, 'vanishing_curse')) {
      return true;
    }
  }
  return false;
}

export function hasBuildTag(item) {
  return hasCustomDataFlag(item, 'geminicat_build');
}

export function isPersonalOpTagged(item) {
  if (!item) return false;
  return hasCustomDataFlag(item, 'geminicat_personal') || hasVanishingCurse(item);
}

const PRE_IRON_KIT_NAMES = new Set([
  'stone_sword',
  'stone_axe',
  'stone_pickaxe',
  'stone_shovel',
  'bow',
  'fishing_rod',
  'arrow',
]);

const POST_IRON_KIT_NAMES = new Set([
  'iron_sword',
  'iron_axe',
  'iron_pickaxe',
  'iron_shovel',
  'shield',
  'iron_helmet',
  'iron_chestplate',
  'iron_leggings',
  'iron_boots',
  'bow',
  'fishing_rod',
  'arrow',
]);

const HIGHER_TIER_KIT_NAMES = new Set([
  'diamond_sword', 'netherite_sword',
  'diamond_axe', 'netherite_axe',
  'diamond_pickaxe', 'netherite_pickaxe',
  'diamond_shovel', 'netherite_shovel',
  'diamond_helmet', 'netherite_helmet',
  'diamond_chestplate', 'netherite_chestplate',
  'diamond_leggings', 'netherite_leggings',
  'diamond_boots', 'netherite_boots',
]);

/**
 * 判断物品是否为 Bot 受保护的随身个人装备：
 * 1. 带有 geminicat_personal custom_data 或 vanishing_curse 附魔
 * 2. 或属于当前阶段正在使用的个人工具/武器/防具/弓/箭/钓竿/盾牌
 */
export function isProtectedPersonalGear(item, { ironKitUnlocked = false } = {}) {
  if (!item) return false;
  if (isPersonalOpTagged(item)) return true;
  const name = String(item.name || '').toLowerCase();
  if (!name) return false;
  if (HIGHER_TIER_KIT_NAMES.has(name)) return true;
  if (ironKitUnlocked) {
    return POST_IRON_KIT_NAMES.has(name);
  }
  return PRE_IRON_KIT_NAMES.has(name);
}

function getAllBotHeldItems(bot) {
  const list = [...(bot?.inventory?.items?.() ?? [])];
  const slots = bot?.inventory?.slots;
  if (Array.isArray(slots)) {
    for (const idx of [5, 6, 7, 8, 45]) {
      const s = slots[idx];
      if (s && !list.includes(s)) {
        list.push(s);
      }
    }
  }
  return list;
}

function countIronUnits(mapLike) {
  if (!mapLike) return 0;
  return (
    Number(mapLike.iron_ingot || 0) +
    Number(mapLike.iron_block || 0) * 9 +
    Number(mapLike.raw_iron || 0) +
    Number(mapLike.raw_iron_block || 0) * 9
  );
}

/** 汇总所有已知共享箱子 + Bot 自身背包中的铁资源总量（铁锭/粗铁按1，铁块/粗铁块按9） */
export function computeWarehouseIronCount(baseState, bot) {
  const agg = baseState?.getAggregatedChestItems?.() || {};
  let total = countIronUnits(agg);

  if (bot) {
    const invCounts = {};
    for (const item of getAllBotHeldItems(bot)) {
      if (!item?.name) continue;
      invCounts[item.name] = (invCounts[item.name] || 0) + Number(item.count || 0);
    }
    total += countIronUnits(invCounts);
  }

  return total;
}

function summarizeContainerItems(container) {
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

/**
 * 空闲时静默刷新身边 4.5 格内 1 个过期（>90s 未看）的共享箱子/木桶
 * - 仅刷新已过期箱子，避免空箱子每 10 秒死循环反复开关
 * - 增加 5s 超时保护并过滤临时施工箱/已关闭共享箱开关
 */
export async function refreshOneNearbyStaleChest(bot, baseState) {
  if (!bot?.entity?.position || !baseState) return false;
  if (typeof baseState.isSharedChestsEnabled === 'function' && !baseState.isSharedChestsEnabled()) return false;
  if (refreshingChest) return false;
  const now = Date.now();
  if (now - lastChestRefreshAt < 10000) return false;

  const chests = baseState.getSharedChests?.() || [];
  if (!chests.length) return false;

  const staleThresholdMs = 90000;
  const botPos = bot.entity.position;
  let candidate = null;

  for (const c of chests) {
    const pos = new Vec3(c.x, c.y, c.z);
    if (bot.isTempChestPos?.(pos)) continue;
    if (botPos.distanceTo(pos) > 4.5) continue;
    const seenMs = c.lastSeenAt ? Date.parse(c.lastSeenAt) : 0;
    const isStale = !Number.isFinite(seenMs) || seenMs <= 0 || now - seenMs > staleThresholdMs;
    if (isStale) {
      const blk = bot.blockAt(pos);
      if (blk && (blk.name === 'chest' || blk.name === 'trapped_chest' || blk.name === 'barrel')) {
        candidate = blk;
        break;
      }
    }
  }

  if (!candidate) return false;

  refreshingChest = true;
  lastChestRefreshAt = now;
  let container = null;
  let timer = null;
  try {
    const openPromise = Promise.resolve(bot.openContainer(candidate));
    openPromise.catch(() => {});
    container = await Promise.race([
      openPromise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('chest_refresh_timeout')), 5000);
      }),
    ]);
    await sleep(180);
    const summary = summarizeContainerItems(container);
    baseState.upsertSharedChest(candidate.position, summary, extractChestBlockOpts(candidate));
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
    if (container) {
      try {
        await sleep(180);
        container.close();
        await sleep(180);
      } catch {
        // ignore
      }
    }
    refreshingChest = false;
  }
}

function hasAnyItem(heldItems, names) {
  return heldItems.some((i) => names.includes(i.name));
}

function countItemByName(heldItems, name) {
  let total = 0;
  for (const i of heldItems) {
    if (i.name === name) total += Number(i.count || 0);
  }
  return total;
}

function givePersonalItem(bot, itemName, qty = 1) {
  if (!bot?.username || qty <= 0) return;
  const cleanName = String(itemName).replace(/^minecraft:/, '');
  bot.chat(
    `/minecraft:give ${bot.username} minecraft:${cleanName}[minecraft:enchantments={"minecraft:vanishing_curse":1},minecraft:custom_data={geminicat_personal:1b}] ${qty}`
  );
}

function logUnlockMemory(structuredMemory, text) {
  if (!structuredMemory) return;
  try {
    if (typeof structuredMemory.addEpisode === 'function') {
      structuredMemory.addEpisode(text);
    } else if (typeof structuredMemory.addMemory === 'function') {
      structuredMemory.addMemory(text);
    }
  } catch {
    // ignore memory hook error
  }
}

const ON_DEMAND_TOOL_SUFFIXES = new Set(['_pickaxe', '_axe', '_shovel', '_sword']);
const toolRefillCooldowns = new WeakMap();

/**
 * 施工、采集和战斗解网期间按需补发随身工具（石/铁镐、斧、铲、剑）
 * - 遵守 OP_SELF_KIT 与控制面板热开关（bot._opKitContext.isEnabled）
 * - 带每个工具后缀 1.5s 防抖冷却，避免重复刷 /minecraft:give
 * - 补发后轮询等待物品落入背包（最多 480ms），确保调用方立刻能切手使用新工具
 */
export async function ensurePersonalToolForSuffix(
  bot,
  suffix,
  { baseState = null, ironKitUnlocked = null, isEnabled = null, maxWaitMs = 480 } = {}
) {
  if (!bot?.username || typeof bot.chat !== 'function') return null;
  if (!ON_DEMAND_TOOL_SUFFIXES.has(suffix)) return null;

  const ctx = bot._opKitContext || null;
  const enabled =
    typeof isEnabled === 'function'
      ? Boolean(isEnabled())
      : typeof ctx?.isEnabled === 'function'
        ? Boolean(ctx.isEnabled())
        : isOpSelfKitEnabled();
  if (!enabled) return null;
  const existing = getAllBotHeldItems(bot).find(i => i.name?.endsWith(suffix));
  if (existing) return existing;
  if (bot.inventory?.emptySlotCount?.() === 0 || bot.inventory?.selectedItem?.name?.endsWith(suffix)) return null;

  const now = Date.now();
  let botCooldowns = toolRefillCooldowns.get(bot);
  if (!botCooldowns) {
    botCooldowns = new Map();
    toolRefillCooldowns.set(bot, botCooldowns);
  }
  const lastAt = botCooldowns.get(suffix) || 0;
  if (now - lastAt < 1500) {
    return null;
  }
  botCooldowns.set(suffix, now);

  const effectiveBaseState = baseState || ctx?.baseState || null;
  const held = getAllBotHeldItems(bot);
  const unlocked =
    ironKitUnlocked !== null && ironKitUnlocked !== undefined
      ? Boolean(ironKitUnlocked)
      : Boolean(effectiveBaseState?.isIronKitUnlocked?.()) ||
        held.some((i) => i?.name && (i.name.startsWith('iron_') || HIGHER_TIER_KIT_NAMES.has(i.name)));

  const tier = unlocked ? 'iron' : 'stone';
  const itemName = `${tier}${suffix}`;

  ensureCommandFeedbackDisabled(bot);
  givePersonalItem(bot, itemName, 1);

  const deadline = Date.now() + Math.max(0, Number(maxWaitMs) || 0);
  while (Date.now() <= deadline) {
    const items = bot.inventory?.items?.() ?? [];
    const found = items.find((i) => i?.name && i.name.endsWith(suffix));
    if (found) return found;
    await sleep(45);
  }
  return (bot.inventory?.items?.() ?? []).find((i) => i?.name && i.name.endsWith(suffix)) || null;
}

/**
 * 同步 Bot 的随身自给工具与装备：
 * - < 64 铁：stone_sword / stone_axe / stone_pickaxe / stone_shovel + bow + fishing_rod + arrow(>=8补至32)
 * - >= 64 铁：解锁 ironKitUnlocked，清理旧石质工具，补充铁四件套 + 盾牌 + 铁全套防具 + bow + fishing_rod + arrow 并自动穿戴
 */
export async function syncPersonalKit(
  bot,
  { baseState, structuredMemory, say, bodyLanguage, isEnabled, isBusy } = {}
) {
  const enabled = () => typeof isEnabled === 'function' ? Boolean(isEnabled()) : isEnabled !== false;
  if (!enabled() || !isOpSelfKitEnabled()) {
    return { ok: false, skipped: 'disabled' };
  }
  if (!bot?.entity?.position || !bot.username || (bot.health ?? 0) <= 0) {
    return { ok: false, skipped: 'not_ready' };
  }
  // A follow or combat task can take over between two inventory updates.
  const busy = () => !enabled() || (typeof isBusy === 'function' ? Boolean(isBusy()) : Boolean(isBusy));
  if (busy()) {
    return { ok: false, skipped: 'busy' };
  }

  ensureCommandFeedbackDisabled(bot);

  const threshold = getIronUpgradeThreshold();
  const ironCount = computeWarehouseIronCount(baseState, bot);
  let unlocked = Boolean(baseState?.isIronKitUnlocked?.());

  if (!unlocked && ironCount >= threshold) {
    baseState?.setIronKitUnlocked?.(true);
    unlocked = true;
    logUnlockMemory(
      structuredMemory,
      `仓库与随身铁储量达到 ${ironCount}（>=${threshold}），猫咪伙伴解锁全套铁器与铁甲装备`
    );
    bodyLanguage?.trigger?.('celebrate');
    say?.('喵呜！看到咱们仓库攒够 64 个铁啦，我也给自己换上一整套铁装备咯~');
  }

  const held = getAllBotHeldItems(bot);
  const granted = [];

  if (!unlocked) {
    const preIronSpecs = [
      { item: 'stone_sword', accept: ['stone_sword', 'iron_sword', 'diamond_sword', 'netherite_sword'] },
      { item: 'stone_axe', accept: ['stone_axe', 'iron_axe', 'diamond_axe', 'netherite_axe'] },
      { item: 'stone_pickaxe', accept: ['stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe'] },
      { item: 'stone_shovel', accept: ['stone_shovel', 'iron_shovel', 'diamond_shovel', 'netherite_shovel'] },
      { item: 'bow', accept: ['bow'] },
      { item: 'fishing_rod', accept: ['fishing_rod'] },
    ];
    for (const spec of preIronSpecs) {
      if (busy()) return { ok: false, skipped: 'busy' };
      if (!hasAnyItem(held, spec.accept)) {
        givePersonalItem(bot, spec.item, 1);
        granted.push(spec.item);
        await sleep(100);
      }
    }
  } else {
    // 清理过时的石质工具
    for (const oldTool of ['stone_sword', 'stone_axe', 'stone_pickaxe', 'stone_shovel']) {
      if (busy()) return { ok: false, skipped: 'busy' };
      if (hasAnyItem(held, [oldTool])) {
        bot.chat(`/minecraft:clear ${bot.username} minecraft:${oldTool}`);
        await sleep(100);
      }
    }

    const postIronSpecs = [
      { item: 'iron_sword', accept: ['iron_sword', 'diamond_sword', 'netherite_sword'] },
      { item: 'iron_axe', accept: ['iron_axe', 'diamond_axe', 'netherite_axe'] },
      { item: 'iron_pickaxe', accept: ['iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe'] },
      { item: 'iron_shovel', accept: ['iron_shovel', 'diamond_shovel', 'netherite_shovel'] },
      { item: 'shield', accept: ['shield'] },
      { item: 'iron_helmet', accept: ['iron_helmet', 'diamond_helmet', 'netherite_helmet'] },
      { item: 'iron_chestplate', accept: ['iron_chestplate', 'diamond_chestplate', 'netherite_chestplate'] },
      { item: 'iron_leggings', accept: ['iron_leggings', 'diamond_leggings', 'netherite_leggings'] },
      { item: 'iron_boots', accept: ['iron_boots', 'diamond_boots', 'netherite_boots'] },
      { item: 'bow', accept: ['bow'] },
      { item: 'fishing_rod', accept: ['fishing_rod'] },
    ];
    for (const spec of postIronSpecs) {
      if (busy()) return { ok: false, skipped: 'busy' };
      if (!hasAnyItem(held, spec.accept)) {
        givePersonalItem(bot, spec.item, 1);
        granted.push(spec.item);
        await sleep(100);
      }
    }
  }

  if (busy()) return { ok: false, skipped: 'busy' };
  const arrowCount = countItemByName(held, 'arrow');
  if (arrowCount < 8) {
    const needArrows = 32 - arrowCount;
    givePersonalItem(bot, 'arrow', needArrows);
    granted.push(`arrowx${needArrows}`);
    await sleep(120);
  }

  if (granted.length > 0) {
    await sleep(250);
  }

  if (unlocked && !busy()) {
    try {
      await equipBestArmor(bot);
    } catch {
      // ignore equip race
    }
  }

  return { ok: true, ironKitUnlocked: unlocked, ironCount, granted };
}
