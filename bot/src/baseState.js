/**
 * 持久化基地与共享箱子状态管理（data/base_state.json）
 * 记录：基地 /sethome 坐标、已发现的玩家共享箱子及库存摘要（支持多箱分类标签）、已科普过的 1.21.11 玩法、玩家离线期间完成的杂活汇报
 */
import fs from 'node:fs';
import path from 'node:path';

export const CHEST_CATEGORIES = Object.freeze({
  ores: '矿石金属',
  wood: '木材林产',
  crops: '作物美食',
  books_gear: '装备附魔',
  blocks: '石材建筑',
  misc: '综合杂项',
});

export const CHEST_CATEGORY_IDS = Object.freeze(Object.keys(CHEST_CATEGORIES));

const CATEGORY_ZH_ALIASES = new Map([
  ['矿', 'ores'], ['矿石', 'ores'], ['金属', 'ores'], ['矿物', 'ores'], ['ores', 'ores'],
  ['木', 'wood'], ['木头', 'wood'], ['木材', 'wood'], ['原木', 'wood'], ['wood', 'wood'],
  ['农', 'crops'], ['农作物', 'crops'], ['作物', 'crops'], ['食物', 'crops'], ['美食', 'crops'], ['种子', 'crops'], ['crops', 'crops'],
  ['书', 'books_gear'], ['附魔', 'books_gear'], ['附魔书', 'books_gear'], ['装备', 'books_gear'], ['工具', 'books_gear'], ['武器', 'books_gear'], ['books_gear', 'books_gear'],
  ['石', 'blocks'], ['石头', 'blocks'], ['建材', 'blocks'], ['建筑', 'blocks'], ['方块', 'blocks'], ['blocks', 'blocks'],
  ['杂', 'misc'], ['杂项', 'misc'], ['通用', 'misc'], ['默认', 'misc'], ['misc', 'misc'],
]);

export function normalizeChestCategory(raw) {
  if (raw == null) return null;
  const key = String(raw).trim().toLowerCase();
  if (!key || key === 'auto' || key === '自动' || key === '清除') return null;
  if (CHEST_CATEGORIES[key]) return key;
  return CATEGORY_ZH_ALIASES.get(key) || null;
}

/** 将物品名（及可选附魔列表）归类到多箱分类仓库标签 */
export function classifyItemCategory(itemName, enchants = null) {
  const n = String(itemName || '').trim().toLowerCase().replace(/^minecraft:/, '');
  if (!n) return 'misc';

  if (
    (Array.isArray(enchants) && enchants.length > 0) ||
    n === 'enchanted_book' ||
    n === 'book' ||
    n === 'bookshelf' ||
    n === 'experience_bottle' ||
    n === 'bow' ||
    n === 'crossbow' ||
    n === 'trident' ||
    n === 'shield' ||
    n === 'elytra' ||
    n === 'totem_of_undying' ||
    n === 'saddle' ||
    n === 'name_tag' ||
    n === 'fishing_rod' ||
    n.endsWith('_sword') ||
    n.endsWith('_axe') ||
    n.endsWith('_pickaxe') ||
    n.endsWith('_shovel') ||
    n.endsWith('_hoe') ||
    n.endsWith('_helmet') ||
    n.endsWith('_chestplate') ||
    n.endsWith('_leggings') ||
    n.endsWith('_boots')
  ) {
    return 'books_gear';
  }

  if (
    n.endsWith('_ore') ||
    n.endsWith('_ingot') ||
    n.endsWith('_nugget') ||
    n.startsWith('raw_') ||
    n.includes('diamond') ||
    n.includes('emerald') ||
    n.includes('lapis') ||
    n.includes('redstone') ||
    n.includes('quartz') ||
    n.includes('amethyst') ||
    n.includes('netherite') ||
    n === 'ancient_debris' ||
    n === 'coal' ||
    n === 'charcoal' ||
    n === 'coal_block' ||
    n === 'iron_block' ||
    n === 'gold_block' ||
    n === 'copper_block' ||
    n === 'flint' ||
    n === 'glowstone_dust' ||
    n === 'blaze_rod' ||
    n === 'blaze_powder' ||
    n === 'ender_pearl' ||
    n === 'ghast_tear' ||
    n === 'nether_star' ||
    n.includes('prismarine')
  ) {
    return 'ores';
  }

  if (
    n.endsWith('_log') ||
    n.endsWith('_wood') ||
    n.endsWith('_planks') ||
    n.endsWith('_sapling') ||
    n.endsWith('_stem') ||
    n.endsWith('_hyphae') ||
    n.endsWith('_leaves') ||
    n.endsWith('_fence') ||
    n.endsWith('_fence_gate') ||
    n.endsWith('_door') ||
    n.endsWith('_trapdoor') ||
    n === 'bamboo' ||
    n === 'stick'
  ) {
    return 'wood';
  }

  if (
    n.includes('wheat') ||
    n.includes('seed') ||
    n.includes('carrot') ||
    n.includes('potato') ||
    n.includes('beetroot') ||
    n.includes('melon') ||
    n.includes('pumpkin') ||
    n.includes('berry') ||
    n.includes('apple') ||
    n.includes('beef') ||
    n.includes('porkchop') ||
    n.includes('chicken') ||
    n.includes('mutton') ||
    n.includes('rabbit') ||
    n.includes('cod') ||
    n.includes('salmon') ||
    n.includes('fish') ||
    n.includes('stew') ||
    n.includes('soup') ||
    n.includes('honey') ||
    n === 'sugar_cane' ||
    n === 'cocoa_beans' ||
    n === 'bread' ||
    n === 'kelp' ||
    n === 'dried_kelp' ||
    n === 'egg' ||
    n === 'cake' ||
    n === 'cookie' ||
    n === 'bone_meal' ||
    n === 'leather' ||
    n === 'feather' ||
    n === 'string' ||
    n === 'slime_ball' ||
    n === 'ink_sac' ||
    n === 'nautilus_shell' ||
    n.endsWith('_wool')
  ) {
    return 'crops';
  }

  if (
    n.includes('stone') ||
    n.includes('deepslate') ||
    n.includes('granite') ||
    n.includes('diorite') ||
    n.includes('andesite') ||
    n.includes('tuff') ||
    n.includes('brick') ||
    n.includes('terracotta') ||
    n.includes('concrete') ||
    n.includes('glass') ||
    n.includes('sand') ||
    n.includes('gravel') ||
    n.includes('clay') ||
    n.includes('dirt') ||
    n === 'grass_block' ||
    n === 'obsidian' ||
    n === 'netherrack' ||
    n === 'basalt' ||
    n === 'snow_block' ||
    n === 'ice' ||
    n === 'packed_ice' ||
    n === 'blue_ice' ||
    n === 'mud' ||
    n === 'moss_block'
  ) {
    return 'blocks';
  }

  return 'misc';
}

/** 根据箱内现有物品自动推断主分类标签 */
export function inferChestCategory(itemsSummary) {
  if (!itemsSummary || typeof itemsSummary !== 'object') return null;
  const totals = new Map();
  let nonMiscSum = 0;
  for (const [name, rawCount] of Object.entries(itemsSummary)) {
    const cnt = Number(rawCount || 0);
    if (cnt <= 0) continue;
    const cat = classifyItemCategory(name);
    if (cat === 'misc') continue;
    totals.set(cat, (totals.get(cat) || 0) + cnt);
    nonMiscSum += cnt;
  }
  if (nonMiscSum < 4) return null;
  let bestCat = null;
  let bestCount = 0;
  for (const [cat, cnt] of totals.entries()) {
    if (cnt > bestCount) {
      bestCount = cnt;
      bestCat = cat;
    }
  }
  return bestCat && bestCount / nonMiscSum >= 0.55 ? bestCat : null;
}

function shallowEqualCounts(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (Number(a[k]) !== Number(b[k])) return false;
  }
  return true;
}

const DEFAULT_STATE = {
  home: null, // { x, y, z, setAt }
  sharedChests: [], // [{ x, y, z, lastSeenAt, category?, autoCategory?, items: { oak_log: 32, ... } }]
  introducedTips: [], // ['bundle', 'shield', ...]
  offlineAccomplishments: [], // ['砍树并存箱子', ...]
  ironKitUnlocked: false,
  ironKitUnlockedAt: null,
};

export class BaseStateManager {
  constructor(filePath) {
    this.filePath = filePath;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.state = this._load();
  }

  _load() {
    if (!fs.existsSync(this.filePath)) {
      return structuredClone(DEFAULT_STATE);
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      return {
        ...structuredClone(DEFAULT_STATE),
        ...parsed,
        sharedChests: Array.isArray(parsed.sharedChests) ? parsed.sharedChests : [],
        introducedTips: Array.isArray(parsed.introducedTips) ? parsed.introducedTips : [],
        offlineAccomplishments: Array.isArray(parsed.offlineAccomplishments) ? parsed.offlineAccomplishments : [],
        ironKitUnlocked: Boolean(parsed.ironKitUnlocked),
        ironKitUnlockedAt: parsed.ironKitUnlockedAt ?? null,
      };
    } catch {
      return structuredClone(DEFAULT_STATE);
    }
  }

  _save() {
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf-8');
    } catch (err) {
      console.warn('[BaseState] 保存失败:', err.message);
    }
  }

  getHome() {
    return this.state.home;
  }

  setHome(pos) {
    if (!pos) return;
    this.state.home = {
      x: Math.round(pos.x),
      y: Math.round(pos.y),
      z: Math.round(pos.z),
      setAt: new Date().toISOString(),
    };
    this._save();
  }

  _findChestRecord(pos, { isDouble = false, kind = null } = {}) {
    if (!pos) return null;
    const x = Math.round(pos.x);
    const y = Math.round(pos.y);
    const z = Math.round(pos.z);
    const exact = this.state.sharedChests.find((c) => c.x === x && c.y === y && c.z === z);
    if (exact) return exact;
    const allowAdjacent = Boolean(isDouble || kind === 'double_chest');
    return (
      this.state.sharedChests.find(
        (c) =>
          c.y === y &&
          Math.abs(c.x - x) + Math.abs(c.z - z) === 1 &&
          (allowAdjacent || c.isDouble || c.kind === 'double_chest')
      ) || null
    );
  }

  /** 注册或更新一个玩家放置的共享箱子/木桶坐标与内容摘要（内容无变化时跳过磁盘写入避免 15s 同步 I/O 风暴） */
  upsertSharedChest(pos, itemsSummary = null, opts = {}) {
    if (!pos) return false;
    const x = Math.round(pos.x);
    const y = Math.round(pos.y);
    const z = Math.round(pos.z);
    const isDouble = Boolean(opts?.isDouble || opts?.kind === 'double_chest');
    const kind = opts?.kind || (isDouble ? 'double_chest' : null);

    const existing = this._findChestRecord({ x, y, z }, { isDouble, kind });

    if (existing) {
      existing.lastSeenAt = new Date().toISOString();
      let metaChanged = false;
      if (isDouble && !existing.isDouble) {
        existing.isDouble = true;
        metaChanged = true;
      }
      if (kind && existing.kind !== kind) {
        existing.kind = kind;
        metaChanged = true;
      }
      if (itemsSummary && typeof itemsSummary === 'object') {
        const nextAuto = inferChestCategory(itemsSummary);
        const changed = metaChanged || !shallowEqualCounts(existing.items, itemsSummary) || existing.autoCategory !== nextAuto;
        existing.items = itemsSummary;
        existing.autoCategory = nextAuto;
        if (changed) {
          this._save();
        }
      } else if (metaChanged) {
        this._save();
      }
      return false; // not brand new
    }

    const initialItems = itemsSummary && typeof itemsSummary === 'object' ? itemsSummary : {};
    this.state.sharedChests.push({
      x,
      y,
      z,
      ...(kind ? { kind } : {}),
      ...(isDouble ? { isDouble: true } : {}),
      lastSeenAt: new Date().toISOString(),
      category: null,
      autoCategory: inferChestCategory(initialItems),
      items: initialItems,
    });
    if (this.state.sharedChests.length > 20) {
      this.state.sharedChests = this.state.sharedChests.slice(-20);
    }
    this._save();
    return true; // newly discovered shared chest
  }

  /** 手动设置/清除某个共享箱子的分类标签（如 ores / wood / crops / books_gear / blocks / misc） */
  setChestCategory(pos, rawCategory) {
    if (!pos) return null;
    let rec = this._findChestRecord(pos);
    if (!rec) {
      this.upsertSharedChest(pos);
      rec = this._findChestRecord(pos);
    }
    if (!rec) return null;
    const normalized = normalizeChestCategory(rawCategory);
    rec.category = normalized;
    rec.lastSeenAt = new Date().toISOString();
    this._save();
    return rec;
  }

  /** 获取共享箱子的有效分类（优先手动标签，其次自动推断，默认 misc） */
  getChestEffectiveCategory(pos) {
    const rec = this._findChestRecord(pos);
    if (!rec) return 'misc';
    return rec.category || rec.autoCategory || 'misc';
  }

  removeSharedChest(pos, opts = {}) {
    if (!pos) return;
    const rec = this._findChestRecord(pos, opts);
    if (!rec) return;
    this.state.sharedChests = this.state.sharedChests.filter((c) => c !== rec);
    this._save();
  }

  getSharedChests() {
    return this.state.sharedChests;
  }

  /** 汇总所有已知共享箱子的库存（供慢规划层与新道具合成判断） */
  getAggregatedChestItems() {
    const agg = {};
    for (const chest of this.state.sharedChests) {
      for (const [name, count] of Object.entries(chest.items || {})) {
        agg[name] = (agg[name] || 0) + Number(count || 0);
      }
    }
    return agg;
  }

  markTipIntroduced(tipId) {
    if (!tipId) return;
    if (!this.state.introducedTips.includes(tipId)) {
      this.state.introducedTips.push(tipId);
      this._save();
    }
  }

  getIntroducedTips() {
    return this.state.introducedTips;
  }

  addOfflineAccomplishment(text) {
    const clean = String(text || '').trim();
    if (!clean) return;
    this.state.offlineAccomplishments.push(clean);
    if (this.state.offlineAccomplishments.length > 8) {
      this.state.offlineAccomplishments = this.state.offlineAccomplishments.slice(-8);
    }
    this._save();
  }

  consumeOfflineAccomplishments() {
    const list = [...this.state.offlineAccomplishments];
    if (list.length) {
      this.state.offlineAccomplishments = [];
      this._save();
    }
    return list;
  }

  isIronKitUnlocked() {
    return Boolean(this.state.ironKitUnlocked);
  }

  setIronKitUnlocked(val = true) {
    const next = Boolean(val);
    this.state.ironKitUnlocked = next;
    this.state.ironKitUnlockedAt = next ? (this.state.ironKitUnlockedAt || new Date().toISOString()) : null;
    this._save();
    return next;
  }
}
