/**
 * 持久化基地与共享箱子状态管理（data/base_state.json）
 * 记录：基地 /sethome 坐标、已发现的玩家共享箱子及库存摘要（支持多箱分类标签）、已科普过的 1.21.11 玩法、玩家离线期间完成的杂活汇报
 */
import fs from 'node:fs';
import path from 'node:path';
import { Vec3 } from 'vec3';

export const sharedContainers = new Set(['chest', 'barrel', 'trapped_chest']);

// 探索、标记、存取、合成都查同一份名单。各入口仍按自己的距离和数量上限找方块。
export function sharedContainerIds(bot) {
  const reg = bot.registry?.blocksByName;
  return [...sharedContainers].map(name => reg?.[name]?.id).filter(id => id !== undefined);
}

export const CHEST_CATEGORIES = Object.freeze({
  ores: '矿石金属',
  wood: '木材林产',
  crops: '作物美食',
  books_gear: '装备附魔',
  blocks: '石材建筑',
  misc: '综合杂项',
});

export const CHEST_CATEGORY_IDS = Object.freeze(Object.keys(CHEST_CATEGORIES));
export const CHEST_CONTENT_STALE_MS = 90_000;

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

function writeFileAtomicSync(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`
  );
  try {
    fs.writeFileSync(tmpPath, content, 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup error
    }
    throw err;
  }
}

function roundPos(pos) {
  if (!pos || typeof pos !== 'object') return null;
  const x = Number(pos.x);
  const y = Number(pos.y);
  const z = Number(pos.z);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return { x: Math.round(x), y: Math.round(y), z: Math.round(z) };
}

function samePos(a, b) {
  return Boolean(a && b && a.x === b.x && a.y === b.y && a.z === b.z);
}

function comparePos(a, b) {
  if (a.x !== b.x) return a.x - b.x;
  if (a.z !== b.z) return a.z - b.z;
  return a.y - b.y;
}

export function posKey(p) {
  return `${p.x},${p.y},${p.z}`;
}

function computePartnerFromFacingType(pos, facing, chestType) {
  const f = String(facing || '').trim().toLowerCase();
  const t = String(chestType || '').trim().toLowerCase();
  if (t !== 'left' && t !== 'right') return null;
  if (f === 'north') return { x: pos.x + (t === 'left' ? 1 : -1), y: pos.y, z: pos.z };
  if (f === 'south') return { x: pos.x + (t === 'left' ? -1 : 1), y: pos.y, z: pos.z };
  if (f === 'west') return { x: pos.x, y: pos.y, z: pos.z + (t === 'right' ? 1 : -1) };
  if (f === 'east') return { x: pos.x, y: pos.y, z: pos.z + (t === 'right' ? -1 : 1) };
  return null;
}

export function normalizeChestPair(pos, opts = {}) {
  const base = roundPos(pos);
  if (!base) return null;
  const facing = opts?.facing ? String(opts.facing).trim().toLowerCase() : null;
  const chestType = String(opts?.type || opts?.chestType || '').trim().toLowerCase() || null;
  const explicitPartner = roundPos(opts?.secondPos || opts?.otherPos || opts?.pairPos || null);
  const derivedPartner = !explicitPartner && facing && (chestType === 'left' || chestType === 'right')
    ? computePartnerFromFacingType(base, facing, chestType)
    : null;
  const partner = explicitPartner || derivedPartner;
  const isDouble = Boolean(
    partner ||
    opts?.isDouble ||
    opts?.kind === 'double_chest' ||
    chestType === 'left' ||
    chestType === 'right'
  );
  const kind = opts?.kind || (isDouble ? 'double_chest' : null);

  if (partner && !samePos(base, partner)) {
    const [primary, secondary] = comparePos(base, partner) <= 0 ? [base, partner] : [partner, base];
    return {
      primary,
      secondary,
      isDouble: true,
      kind: kind || 'double_chest',
      facing,
      chestType,
      pairKey: `${posKey(primary)}|${posKey(secondary)}`,
    };
  }

  return {
    primary: base,
    secondary: null,
    isDouble,
    kind,
    facing,
    chestType,
    pairKey: posKey(base),
  };
}

/** 从 Mineflayer 方块对象提取共享箱/木桶的朝向与双箱半边元数据，防止双箱被当 2 个箱子重复统计或二次开箱 */
export function extractChestBlockOpts(block, dimension) {
  if (!block || typeof block !== 'object') return {};
  const name = String(block.name || '').toLowerCase();
  const props = typeof block.getProperties === 'function' ? block.getProperties() : block._properties || {};
  const facing = props?.facing ? String(props.facing).toLowerCase() : null;
  const type = props?.type ? String(props.type).toLowerCase() : null;
  const location = dimension && sharedContainers.has(name)
    ? { dimension: String(dimension).replace(/^minecraft:/, '') } : {};
  if (name === 'barrel') {
    return { ...location, kind: 'barrel', ...(facing ? { facing } : {}) };
  }
  const isDouble = type === 'left' || type === 'right';
  return {
    ...location,
    ...(facing ? { facing } : {}),
    ...(type ? { type } : {}),
    ...(isDouble ? { isDouble: true, kind: 'double_chest' } : {}),
  };
}

function parseTimestampMs(ts) {
  if (!ts) return 0;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : 0;
}

export function chestSyncTime(chest) {
  const value = chest?.contentSyncedAt || chest?.lastSyncedAt || chest?.lastSeenAt;
  return typeof value === 'number' ? value : parseTimestampMs(value);
}

function isProtectedFromEviction(chest) {
  return Boolean(chest && (chest.category != null || (chest.label && String(chest.label).trim()) || (chest.name && String(chest.name).trim())));
}

const DEFAULT_STATE = {
  home: null, // { x, y, z, dimension?, setAt }
  sharedChestsEnabled: true,
  sharedChestAnnounced: false,
  warehouses: [],
  sharedChests: [], // [{ x, y, z, secondary?, pairKey?, isDouble?, facing?, discoveredAt, lastDiscoveredAt, contentSyncedAt, lastSyncedAt, lastSeenAt, category?, autoCategory?, items: { oak_log: 32, ... } }]
  introducedTips: [], // ['bundle', 'shield', ...]
  offlineAccomplishments: [], // ['砍树并存箱子', ...]
  ironKitUnlocked: false,
  ironKitUnlockedAt: null,
};

export class BaseStateManager {
  constructor(filePath) {
    this.filePath = filePath;
    this.storeCorrupt = false;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.state = this._load();
  }

  _load() {
    if (!fs.existsSync(this.filePath)) {
      this.storeCorrupt = false;
      return structuredClone(DEFAULT_STATE);
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('base_state.json root is not a JSON object');
      }
      this.storeCorrupt = false;
      const loadedChests = Array.isArray(parsed.sharedChests) ? parsed.sharedChests : [];
      const loadedWarehouses = Array.isArray(parsed.warehouses) ? parsed.warehouses : [];
      return {
        ...structuredClone(DEFAULT_STATE),
        ...parsed,
        sharedChestsEnabled: parsed.sharedChestsEnabled !== undefined ? Boolean(parsed.sharedChestsEnabled) : true,
        sharedChestAnnounced: parsed.sharedChestAnnounced !== undefined
          ? Boolean(parsed.sharedChestAnnounced)
          : Boolean(loadedChests.length > 0 || loadedWarehouses.length > 0),
        sharedChests: loadedChests,
        warehouses: loadedWarehouses,
        introducedTips: Array.isArray(parsed.introducedTips) ? parsed.introducedTips : [],
        offlineAccomplishments: Array.isArray(parsed.offlineAccomplishments) ? parsed.offlineAccomplishments : [],
        ironKitUnlocked: Boolean(parsed.ironKitUnlocked),
        ironKitUnlockedAt: parsed.ironKitUnlockedAt ?? null,
      };
    } catch (err) {
      this.storeCorrupt = true;
      console.error('[BaseState] base_state.json 损坏，已进入只读保护模式（不覆盖原文件）:', err.message);
      return structuredClone(DEFAULT_STATE);
    }
  }

  _save() {
    if (this.storeCorrupt) {
      console.error('[BaseState] 拒绝覆盖已损坏的 base_state.json（只读保护模式）');
      return false;
    }
    try {
      writeFileAtomicSync(this.filePath, JSON.stringify(this.state, null, 2));
      return true;
    } catch (err) {
      console.error('[BaseState] 保存 base_state.json 失败:', err.message);
      return false;
    }
  }

  getHome() {
    return this.state.home;
  }

  setHome(pos, dimension) {
    if (!pos) return;
    this.state.home = {
      ...(dimension ? { dimension } : {}),
      x: Math.round(pos.x),
      y: Math.round(pos.y),
      z: Math.round(pos.z),
      setAt: new Date().toISOString(),
    };
    this._save();
  }

  _chestMatchesPos(chest, pos) {
    if (!chest || !pos) return false;
    if (chest.x === pos.x && chest.y === pos.y && chest.z === pos.z) return true;
    if (chest.secondary && chest.secondary.x === pos.x && chest.secondary.y === pos.y && chest.secondary.z === pos.z) {
      return true;
    }
    return false;
  }

  _findChestRecord(pos, opts = {}) {
    const norm = normalizeChestPair(pos, opts);
    if (!norm) return null;

    // 1. Exact match on primary or secondary coordinate (or pairKey)
    const exact = this.state.sharedChests.find(
      (c) =>
        (norm.pairKey && c.pairKey && c.pairKey === norm.pairKey) ||
        this._chestMatchesPos(c, norm.primary) ||
        (norm.secondary && this._chestMatchesPos(c, norm.secondary))
    );
    if (exact) return exact;

    // 已知另一半时只认这两格。普通坐标查询也不能误认紧挨着的另一组双箱。
    if (norm.secondary || !norm.isDouble || norm.kind === 'barrel' || norm.chestType === 'single') return null;
    return (
      this.state.sharedChests.find((c) => {
        if (!c || c.kind === 'barrel') return false;
        if (norm.facing && c.facing && norm.facing !== c.facing) return false;
        const adjacent =
          c.y === norm.primary.y &&
          Math.abs(c.x - norm.primary.x) + Math.abs(c.z - norm.primary.z) === 1;
        return adjacent && !c.secondary;
      }) || null
    );
  }

  _mergeDuplicateChestHalves(target, norm) {
    if (!target || !norm?.secondary) return false;
    const beforeLen = this.state.sharedChests.length;
    const kept = [];
    for (const c of this.state.sharedChests) {
      if (c === target) {
        kept.push(c);
        continue;
      }
      const isDuplicateHalf =
        this._chestMatchesPos(c, norm.primary) || this._chestMatchesPos(c, norm.secondary);
      if (isDuplicateHalf) {
        // Preserve manual category/label and fresher sync metadata from the merged duplicate half
        if (!target.category && c.category) target.category = c.category;
        if (!target.label && c.label) target.label = c.label;
        if (!target.name && c.name) target.name = c.name;
        const cSync = parseTimestampMs(c.contentSyncedAt || c.lastSyncedAt);
        const tSync = parseTimestampMs(target.contentSyncedAt || target.lastSyncedAt);
        if (cSync > tSync && c.items && typeof c.items === 'object') {
          target.items = c.items;
          target.autoCategory = c.autoCategory ?? inferChestCategory(c.items);
          target.contentSyncedAt = c.contentSyncedAt || c.lastSyncedAt;
          target.lastSyncedAt = target.contentSyncedAt;
          target.lastSeenAt = target.contentSyncedAt;
        }
        continue;
      }
      kept.push(c);
    }
    if (kept.length !== beforeLen) {
      this.state.sharedChests = kept;
      return true;
    }
    return false;
  }

  _enforceChestCap(maxChests = 20) {
    // The discovery cap applies only to loose chests, never to the warehouse itself.
    maxChests += this.state.sharedChests.filter(c => this.isWarehouseChest(c)).length;
    while (this.state.sharedChests.length > maxChests) {
      // Prefer evicting oldest auto-discovered (non-tagged, non-named) chests first
      let evictIdx = -1;
      let oldestTs = Infinity;
      for (let i = 0; i < this.state.sharedChests.length; i++) {
        const c = this.state.sharedChests[i];
        if (this.isWarehouseChest(c) || isProtectedFromEviction(c)) continue;
        const ts = parseTimestampMs(c.lastDiscoveredAt || c.discoveredAt || c.contentSyncedAt || c.lastSeenAt);
        if (ts < oldestTs) {
          oldestTs = ts;
          evictIdx = i;
        }
      }
      if (evictIdx < 0) {
        // All chests are manually tagged/named; evict the oldest among them
        for (let i = 0; i < this.state.sharedChests.length; i++) {
          const c = this.state.sharedChests[i];
          if (this.isWarehouseChest(c)) continue;
          const ts = parseTimestampMs(c.lastDiscoveredAt || c.discoveredAt || c.contentSyncedAt || c.lastSeenAt);
          if (ts < oldestTs) {
            oldestTs = ts;
            evictIdx = i;
          }
        }
      }
      this.state.sharedChests.splice(evictIdx >= 0 ? evictIdx : 0, 1);
    }
  }

  /** 仅登记/刷新共享箱子坐标发现时间（绝不重置 90s 内容同步过期时钟） */
  registerSharedChest(pos, opts = {}) {
    return this.upsertSharedChest(pos, null, opts);
  }

  // 复用基地巡检，只核对附近已登记的坐标。findBlocks 有数量上限，没入选不等于被拆。
  // 旧存档首次重新见到容器才补维度。未加载的区块、施工箱、异维度都不能作为删除依据。
  reconcileNearbyChests(bot, radius = 18) {
    const origin = bot.entity?.position;
    const dim = String(bot.game?.dimension || '').replace(/^minecraft:/, '');
    if (!origin || !dim || !this.isSharedChestsEnabled()) return;
    let changed = false;
    this.state.sharedChests = this.state.sharedChests.filter(rec => {
      if (rec.dimension !== dim) return true;
      const points = [rec, rec.secondary].filter(Boolean).map(p => new Vec3(p.x, p.y, p.z));
      if (points.every(p => origin.distanceTo(p) > radius) || points.some(p => bot.isTempChestPos?.(p))) return true;
      const blocks = points.map(p => bot.blockAt(p, false));
      if (blocks.some(b => !b?.name)) return true;
      const remaining = blocks.find(b => sharedContainers.has(b.name));
      if (!remaining) {
        changed = true;
        return false;
      }
      if (!rec.secondary || blocks.every(b => sharedContainers.has(b.name))) return true;
      // 双箱只剩半边。两半库存原本合计，不能猜还剩哪些物品，保留手动分类并让下次开箱重读。
      const pos = points[blocks.indexOf(remaining)];
      Object.assign(rec, {
        x: pos.x, y: pos.y, z: pos.z, pairKey: posKey(pos), isDouble: false, kind: remaining.name,
        items: {}, autoCategory: null, contentSyncedAt: null, lastSyncedAt: null, lastSeenAt: null,
      });
      delete rec.secondary;
      changed = true;
      return true;
    });
    if (changed) this._save();
  }

  /** 15s 坐标扫描轻量刷新（不重置内容同步时间） */
  touchSharedChestDiscovery(pos, opts = {}) {
    return this.upsertSharedChest(pos, null, opts);
  }

  /** 注册或更新一个玩家放置的共享箱子/木桶坐标与内容摘要（内容无变化时跳过磁盘写入避免 15s 同步 I/O 风暴） */
  upsertSharedChest(pos, itemsSummary = null, opts = {}) {
    const norm = normalizeChestPair(pos, opts);
    if (!norm) return false;
    const nowIso = new Date().toISOString();
    const hasContentSync = Boolean(itemsSummary && typeof itemsSummary === 'object');

    const existing = this._findChestRecord(pos, opts);

    if (existing) {
      existing.lastDiscoveredAt = nowIso;
      if (!existing.discoveredAt) existing.discoveredAt = nowIso;

      let metaChanged = false;
      if (opts.dimension && !existing.dimension) {
        existing.dimension = opts.dimension;
        metaChanged = true;
      }
      if (norm.isDouble && !existing.isDouble) {
        existing.isDouble = true;
        metaChanged = true;
      }
      if (norm.kind && existing.kind !== norm.kind) {
        existing.kind = norm.kind;
        metaChanged = true;
      }
      if (norm.facing && existing.facing !== norm.facing) {
        existing.facing = norm.facing;
        metaChanged = true;
      }
      if (opts?.label && existing.label !== opts.label) {
        existing.label = String(opts.label).trim();
        metaChanged = true;
      }

      // Canonicalize double-chest primary/secondary coordinates and merge duplicate half if present
      let pairedNorm = norm;
      if (!pairedNorm.secondary && (norm.isDouble || existing.isDouble)) {
        const curPrimary = { x: existing.x, y: existing.y, z: existing.z };
        if (!samePos(curPrimary, norm.primary) && Math.abs(curPrimary.x - norm.primary.x) + Math.abs(curPrimary.z - norm.primary.z) === 1 && curPrimary.y === norm.primary.y) {
          pairedNorm = normalizeChestPair(curPrimary, { ...opts, secondPos: norm.primary, isDouble: true });
        }
      }
      if (pairedNorm?.secondary) {
        if (
          existing.x !== pairedNorm.primary.x ||
          existing.y !== pairedNorm.primary.y ||
          existing.z !== pairedNorm.primary.z ||
          !samePos(existing.secondary, pairedNorm.secondary) ||
          existing.pairKey !== pairedNorm.pairKey
        ) {
          existing.x = pairedNorm.primary.x;
          existing.y = pairedNorm.primary.y;
          existing.z = pairedNorm.primary.z;
          existing.secondary = { ...pairedNorm.secondary };
          existing.pairKey = pairedNorm.pairKey;
          existing.isDouble = true;
          existing.kind = existing.kind || 'double_chest';
          metaChanged = true;
        }
        if (this._mergeDuplicateChestHalves(existing, pairedNorm)) {
          metaChanged = true;
        }
      }

      if (hasContentSync) {
        const nextAuto = inferChestCategory(itemsSummary);
        const changed =
          metaChanged ||
          !shallowEqualCounts(existing.items, itemsSummary) ||
          existing.autoCategory !== nextAuto ||
          !existing.contentSyncedAt;
        existing.items = itemsSummary;
        existing.autoCategory = nextAuto;
        existing.contentSyncedAt = nowIso;
        existing.lastSyncedAt = nowIso;
        existing.lastSeenAt = nowIso;
        if (changed) {
          this._save();
        }
      } else if (metaChanged) {
        this._save();
      }
      return false; // not brand new
    }

    const initialItems = hasContentSync ? itemsSummary : {};
    this.state.sharedChests.push({
      x: norm.primary.x,
      y: norm.primary.y,
      z: norm.primary.z,
      ...(norm.secondary ? { secondary: { ...norm.secondary } } : {}),
      pairKey: norm.pairKey,
      ...(opts.dimension ? { dimension: opts.dimension } : {}),
      ...(norm.kind ? { kind: norm.kind } : {}),
      ...(norm.isDouble ? { isDouble: true } : {}),
      ...(norm.facing ? { facing: norm.facing } : {}),
      ...(opts?.label ? { label: String(opts.label).trim() } : {}),
      discoveredAt: nowIso,
      lastDiscoveredAt: nowIso,
      contentSyncedAt: hasContentSync ? nowIso : null,
      lastSyncedAt: hasContentSync ? nowIso : null,
      lastSeenAt: hasContentSync ? nowIso : null,
      category: null,
      autoCategory: inferChestCategory(initialItems),
      items: initialItems,
    });
    this._enforceChestCap(20);
    this._save();
    return true; // newly discovered shared chest
  }

  /**
   * 公平挑选一个最久未同步内容的共享箱子（按 contentSyncedAt / lastSyncedAt 排序，空箱同步后也会正常轮转等待 90s）
   */
  pickStaleSharedChest({ botPos = null, maxDistance = 5.0, staleThresholdMs = CHEST_CONTENT_STALE_MS, now = Date.now() } = {}) {
    if (!this.isSharedChestsEnabled()) return null;
    let best = null;
    let bestSyncMs = Infinity;

    for (const c of this.getSharedChests()) {
      if (!c) continue;
      if (best && this.isWarehouseChest(best) && !this.isWarehouseChest(c)) break;
      if (botPos) {
        const d1 = Math.hypot((c.x - botPos.x), (c.y - botPos.y), (c.z - botPos.z));
        const d2 = c.secondary
          ? Math.hypot((c.secondary.x - botPos.x), (c.secondary.y - botPos.y), (c.secondary.z - botPos.z))
          : Infinity;
        if (Math.min(d1, d2) > maxDistance) continue;
      }
      const syncMs = chestSyncTime(c);
      const isStale = syncMs === 0 || now - syncMs > staleThresholdMs;
      if (!isStale) continue;
      if (syncMs < bestSyncMs) {
        bestSyncMs = syncMs;
        best = c;
      }
    }
    return best;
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
    rec.lastDiscoveredAt = new Date().toISOString();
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

  isSharedChestsEnabled() {
    if (this.state.sharedChestsEnabled === false) return false;
    const envVal = String(process.env.SHARED_CHESTS_ENABLED ?? '').trim().toLowerCase();
    if (envVal === 'false' || envVal === '0' || envVal === 'off' || envVal === 'no') {
      return false;
    }
    return true;
  }

  setSharedChestsEnabled(val = true) {
    const next = Boolean(val);
    this.state.sharedChestsEnabled = next;
    this._save();
    return next;
  }

  setWarehouses(warehouses) {
    const nextList = Array.isArray(warehouses) ? warehouses : [];
    const announcedChange = nextList.length > 0 && !this.state.sharedChestAnnounced;
    if (JSON.stringify(this.state.warehouses) === JSON.stringify(nextList) && !announcedChange) return;
    this.state.warehouses = nextList;
    if (nextList.length > 0) this.state.sharedChestAnnounced = true;
    this._save();
  }

  isSharedChestAnnounced() {
    return Boolean(this.state.sharedChestAnnounced);
  }

  markSharedChestAnnounced() {
    if (this.state.sharedChestAnnounced) return false;
    this.state.sharedChestAnnounced = true;
    this._save();
    return true;
  }

  getWarehouses() {
    return this.state.warehouses;
  }

  isWarehouseChest(pos, warehouses = this.state.warehouses) {
    return warehouses.some(w => [pos, pos?.secondary].some(p => p &&
      p.x >= w.minX && p.x <= w.maxX && p.y >= w.minY && p.y <= w.maxY &&
      p.z >= w.minZ && p.z <= w.maxZ));
  }

  getSharedChests() {
    return [...this.state.sharedChests].sort((a, b) =>
      Number(this.isWarehouseChest(b)) - Number(this.isWarehouseChest(a)));
  }

  /** 汇总所有已知共享箱子的库存（按规范化 pairKey 去重，绝不将双箱两半重复计数） */
  getAggregatedChestItems() {
    const agg = {};
    const seenKeys = new Set();
    for (const chest of this.state.sharedChests) {
      if (!chest) continue;
      const key =
        chest.pairKey ||
        (chest.secondary
          ? normalizeChestPair(chest, { secondPos: chest.secondary, isDouble: true })?.pairKey
          : posKey(chest));
      if (key && seenKeys.has(key)) continue;
      if (key) seenKeys.add(key);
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
