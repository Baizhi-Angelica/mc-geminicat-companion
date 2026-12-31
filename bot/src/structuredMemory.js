/**
 * 三分仓结构化记忆与情绪状态管理（bot/src/structuredMemory.js）
 * 1. landmarks（永久地标册）：永不淘汰，按地名或同类别 4 格内自动更新去重
 * 2. episodes（短期共同经历事件）：保留最近 40 条（含美食投喂等日常互动），不污染永久长期记忆 memory.json
 * 3. emotion（当前情绪状态）：控制 Mia TTS <style> 语气，15 分钟后温柔自然衰减回元气/悠闲基线
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MOOD_PRESETS = {
  energetic: {
    mood: 'energetic',
    label: '元气满满',
    ttsStyle: '甜美俏皮、元气满满的二次元猫娘少女',
    valence: 0.8,
  },
  happy: {
    mood: 'happy',
    label: '开心雀跃',
    ttsStyle: '开心雀跃、轻快撒娇的二次元猫娘少女',
    valence: 0.95,
  },
  cozy: {
    mood: 'cozy',
    label: '温柔悠闲',
    ttsStyle: '温柔软萌、放松悠闲的二次元猫娘少女',
    valence: 0.7,
  },
  focused: {
    mood: 'focused',
    label: '认真专注',
    ttsStyle: '认真专注、清脆干练的二次元猫娘少女',
    valence: 0.55,
  },
  shaken: {
    mood: 'shaken',
    label: '紧张慌乱',
    ttsStyle: '语速略快、紧张慌张又带点委屈的二次元猫娘少女',
    valence: -0.4,
  },
};

const MOOD_DECAY_MS = 15 * 60 * 1000;

function toFiniteCoord(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num) : fallback;
}

function normalizePos(pos) {
  if (!pos) return { x: 0, y: 64, z: 0 };
  if (Array.isArray(pos)) {
    return {
      x: toFiniteCoord(pos[0], 0),
      y: toFiniteCoord(pos[1], 64),
      z: toFiniteCoord(pos[2], 0),
    };
  }
  return {
    x: toFiniteCoord(pos.x, 0),
    y: toFiniteCoord(pos.y, 64),
    z: toFiniteCoord(pos.z, 0),
  };
}

function parseOptionalPos(pos) {
  if (!pos) return null;
  if (Array.isArray(pos)) {
    const x = Number(pos[0]);
    const y = pos.length > 1 && pos[1] !== null && pos[1] !== undefined && pos[1] !== '' ? Number(pos[1]) : null;
    const z = Number(pos[2]);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    return {
      x: Math.round(x),
      y: Number.isFinite(y) ? Math.round(y) : null,
      z: Math.round(z),
    };
  }
  if (typeof pos === 'object') {
    const x = Number(pos.x);
    const y = pos.y !== null && pos.y !== undefined && pos.y !== '' ? Number(pos.y) : null;
    const z = Number(pos.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    return {
      x: Math.round(x),
      y: Number.isFinite(y) ? Math.round(y) : null,
      z: Math.round(z),
    };
  }
  return null;
}

function parseOptionalBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return null;
  const minX = Number(bounds.minX);
  const maxX = Number(bounds.maxX);
  const minZ = Number(bounds.minZ);
  const maxZ = Number(bounds.maxZ);
  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minZ) || !Number.isFinite(maxZ)) {
    return null;
  }
  const hasY = Number.isFinite(Number(bounds.minY)) && Number.isFinite(Number(bounds.maxY));
  return {
    minX: Math.min(minX, maxX),
    maxX: Math.max(minX, maxX),
    minY: hasY ? Math.min(Number(bounds.minY), Number(bounds.maxY)) : null,
    maxY: hasY ? Math.max(Number(bounds.minY), Number(bounds.maxY)) : null,
    minZ: Math.min(minZ, maxZ),
    maxZ: Math.max(minZ, maxZ),
  };
}

function isLandmarkInBounds(lm, b, padXZ = 2, padY = 4) {
  if (!lm || !b) return false;
  const lx = Number(lm.x);
  const ly = Number(lm.y);
  const lz = Number(lm.z);
  if (!Number.isFinite(lx) || !Number.isFinite(lz)) return false;
  if (lx < b.minX - padXZ || lx > b.maxX + padXZ) return false;
  if (lz < b.minZ - padXZ || lz > b.maxZ + padXZ) return false;
  if (b.minY !== null && b.maxY !== null && Number.isFinite(ly)) {
    if (ly < b.minY - padY || ly > b.maxY + padY) return false;
  }
  return true;
}

function isLandmarkNearPos(lm, p, radius = 0) {
  if (!lm || !p) return false;
  const lx = Number(lm.x);
  const ly = Number(lm.y);
  const lz = Number(lm.z);
  if (!Number.isFinite(lx) || !Number.isFinite(lz)) return false;
  const r = Number.isFinite(Number(radius)) && Number(radius) >= 0 ? Number(radius) : 0;
  const dx = lx - p.x;
  const dz = lz - p.z;
  const hasY = p.y !== null && Number.isFinite(ly);
  const dy = hasY ? ly - p.y : 0;
  if (r === 0) {
    return dx === 0 && dz === 0 && (!hasY || dy === 0);
  }
  if (hasY) {
    return Math.hypot(dx, dy, dz) <= r;
  }
  return Math.hypot(dx, dz) <= r;
}

function buildDefaultMood(moodKey = 'energetic', reason = '') {
  const preset = MOOD_PRESETS[moodKey] || MOOD_PRESETS.energetic;
  return {
    ...preset,
    reason: String(reason || '').trim(),
    updatedAt: new Date().toISOString(),
  };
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

function normalizeDim(dim, fallback = 'overworld') {
  const raw = String(dim || '').trim().toLowerCase().replace(/^minecraft:/, '');
  if (!raw) return fallback;
  if (raw === 'nether' || raw === 'the_nether') return 'the_nether';
  if (raw === 'end' || raw === 'the_end') return 'the_end';
  if (raw === 'overworld') return 'overworld';
  return raw;
}

const SHARED_CHEST_DISCOVERY_SUMMARY = '已发现玩家放置的共享箱子';
const SHARED_CHEST_DISCOVERY_EPISODE_RE = /^已发现玩家放置的共享箱子/;

function compactChestDiscoveryEpisodes(episodes) {
  if (!Array.isArray(episodes)) return { episodes: [], changed: false };
  const out = [];
  let keptOne = false;
  let changed = false;
  for (const ep of episodes) {
    if (!ep || typeof ep !== 'object') {
      changed = true;
      continue;
    }
    if (SHARED_CHEST_DISCOVERY_EPISODE_RE.test(String(ep.summary || '').trim())) {
      if (keptOne) {
        changed = true;
        continue;
      }
      keptOne = true;
      if (ep.summary !== SHARED_CHEST_DISCOVERY_SUMMARY) {
        out.push({ ...ep, summary: SHARED_CHEST_DISCOVERY_SUMMARY });
        changed = true;
      } else {
        out.push(ep);
      }
      continue;
    }
    out.push(ep);
  }
  return { episodes: out, changed };
}

export class StructuredMemoryManager {
  constructor(
    structuredPath = './data/structured_memory.json',
    legacyPath = './data/memory.json'
  ) {
    this.structuredPath = structuredPath;
    this.legacyPath = legacyPath;
    this.storeCorrupt = false;
    fs.mkdirSync(path.dirname(this.structuredPath), { recursive: true });
    if (this.legacyPath) {
      fs.mkdirSync(path.dirname(this.legacyPath), { recursive: true });
    }
    this.data = this._load();
    if (this._needsCompactionSave && !this.storeCorrupt) {
      this._needsCompactionSave = false;
      this._save();
    }
  }

  _readLegacyEntries() {
    if (!this.legacyPath || !fs.existsSync(this.legacyPath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.legacyPath, 'utf-8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  _appendLegacyMemory(fact) {
    if (!this.legacyPath) return;
    const clean = String(fact || '').replace(/[\r\n]+/g, ' ').trim();
    if (!clean) return;
    try {
      const existing = this._readLegacyEntries();
      const last = existing[existing.length - 1];
      if (last && last.fact === clean) return;
      existing.push({ ts: new Date().toISOString(), fact: clean.slice(0, 240) });
      const trimmed = existing.slice(-30);
      writeFileAtomicSync(this.legacyPath, JSON.stringify(trimmed, null, 2));
    } catch (err) {
      console.error('[StructuredMemory] 保存 legacy memory.json 失败:', err.message);
    }
  }

  _save() {
    if (this.storeCorrupt) {
      console.error('[StructuredMemory] 拒绝覆盖已损坏的 structured_memory.json（只读保护模式）');
      return false;
    }
    try {
      writeFileAtomicSync(this.structuredPath, JSON.stringify(this.data, null, 2));
      return true;
    } catch (err) {
      console.error('[StructuredMemory] 保存 structured_memory.json 失败:', err.message);
      return false;
    }
  }

  _load() {
    if (fs.existsSync(this.structuredPath)) {
      try {
        const raw = fs.readFileSync(this.structuredPath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('structured_memory.json root is not a JSON object');
        }
        this.storeCorrupt = false;
        const rawEpisodes = Array.isArray(parsed.episodes) ? parsed.episodes.slice(-40) : [];
        const { episodes, changed } = compactChestDiscoveryEpisodes(rawEpisodes);
        if (changed) this._needsCompactionSave = true;
        return {
          landmarks: Array.isArray(parsed.landmarks) ? parsed.landmarks : [],
          episodes,
          emotion: parsed.emotion?.mood
            ? { ...buildDefaultMood(parsed.emotion.mood), ...parsed.emotion }
            : buildDefaultMood('energetic'),
        };
      } catch (err) {
        this.storeCorrupt = true;
        console.error(
          '[StructuredMemory] structured_memory.json 损坏或截断，已进入只读保护模式（跳过迁移且不覆盖原文件）:',
          err.message
        );
        return {
          landmarks: [],
          episodes: [],
          emotion: buildDefaultMood('energetic', '只读保护'),
        };
      }
    }

    // 首次启动（文件不存在）：从 legacy memory.json 迁移到 episodes
    this.storeCorrupt = false;
    const legacy = this._readLegacyEntries();
    const migratedEpisodes = legacy
      .filter((item) => item && typeof item.fact === 'string' && item.fact.trim())
      .slice(-40)
      .map((item) => ({
        ts: item.ts || new Date().toISOString(),
        title: '历史记忆',
        mood: 'cozy',
        summary: item.fact.trim(),
      }));

    const initial = {
      landmarks: [],
      episodes: migratedEpisodes,
      emotion: buildDefaultMood('energetic', '初遇醒来'),
    };
    this.data = initial;
    this._save();
    return initial;
  }

  /**
   * 永久记录或更新地标（兼容 addLandmark(name, pos, category, dimension) 与 addLandmark({ name, pos, category, dimension, buildingId })）
   */
  addLandmark(nameOrObj, posArg = null, categoryArg = 'landmark', dimensionArg = null) {
    let name = '';
    let pos = posArg;
    let category = categoryArg;
    let dimension = normalizeDim(dimensionArg, 'overworld');
    let buildingId = null;

    if (nameOrObj && typeof nameOrObj === 'object' && !Array.isArray(nameOrObj)) {
      name = String(nameOrObj.name || '').trim();
      pos = nameOrObj.pos || nameOrObj.anchor || posArg;
      category = String(nameOrObj.category || (nameOrObj.level !== undefined || nameOrObj.buildingId ? 'village_building' : categoryArg)).trim();
      if (nameOrObj.dimension) dimension = normalizeDim(nameOrObj.dimension, 'overworld');
      if (nameOrObj.buildingId) buildingId = String(nameOrObj.buildingId).trim() || null;
    } else {
      name = String(nameOrObj || '').trim();
    }

    if (!name) return null;
    const coords = normalizePos(pos);
    const cleanCat = String(category || 'landmark').trim() || 'landmark';
    const lowerName = name.toLowerCase();
    const isVillageBuilding = cleanCat === 'village_building';

    let existing = null;
    if (buildingId) {
      existing =
        this.data.landmarks.find(
          (lm) => lm && lm.buildingId === buildingId && normalizeDim(lm.dimension, 'overworld') === dimension
        ) || null;
      if (!existing) {
        // Legacy village_building landmark without buildingId: only upgrade on exact/tight coordinate + name + dimension match
        existing =
          this.data.landmarks.find((lm) => {
            if (!lm || lm.buildingId) return false;
            if (normalizeDim(lm.dimension, 'overworld') !== dimension) return false;
            if (String(lm.category || '').trim() !== 'village_building') return false;
            const dist = Math.hypot((lm.x || 0) - coords.x, (lm.y || 0) - coords.y, (lm.z || 0) - coords.z);
            return dist <= 2 && String(lm.name || '').toLowerCase() === lowerName;
          }) || null;
      }
    } else {
      existing =
        this.data.landmarks.find((lm) => {
          if (!lm) return false;
          const lmDim = normalizeDim(lm.dimension, 'overworld');
          if (lmDim !== dimension) return false;
          const lmCat = String(lm.category || '').trim();
          const dist = Math.hypot((lm.x || 0) - coords.x, (lm.y || 0) - coords.y, (lm.z || 0) - coords.z);
          if (isVillageBuilding || lmCat === 'village_building') {
            // Never overwrite a tracked buildingId landmark from an un-ID'd call, and never merge separate buildings
            if (lm.buildingId) return false;
            return lmCat === cleanCat && String(lm.name || '').toLowerCase() === lowerName && dist <= 2;
          }
          if (String(lm.name || '').toLowerCase() === lowerName) return true;
          if (lmCat === cleanCat && dist <= 4) return true;
          return false;
        }) || null;
    }

    const nowIso = new Date().toISOString();
    if (existing) {
      existing.name = name;
      existing.x = coords.x;
      existing.y = coords.y;
      existing.z = coords.z;
      existing.dimension = dimension;
      existing.category = cleanCat;
      if (buildingId) existing.buildingId = buildingId;
      existing.updatedAt = nowIso;
      this._save();
      return existing;
    }

    const entry = {
      id: `lm_${crypto.randomBytes(4).toString('hex')}`,
      name,
      x: coords.x,
      y: coords.y,
      z: coords.z,
      dimension,
      category: cleanCat,
      ...(buildingId ? { buildingId } : {}),
      createdAt: nowIso,
    };
    this.data.landmarks.push(entry);
    this._save();
    return entry;
  }

  findLandmark(query, dimension) {
    const name = String(query || '').trim().toLowerCase();
    if (!name) return null;
    const current = normalizeDim(dimension);
    const matches = this.getLandmarks().filter(lm => lm.name?.toLowerCase().includes(name));
    const local = matches.filter(lm => normalizeDim(lm.dimension) === current);
    const candidates = local.length ? local : matches;
    const landmark = candidates.find(lm => lm.name.toLowerCase() === name) || candidates[0];
    if (!landmark) return null;
    return { ...landmark, dimension: normalizeDim(landmark.dimension), crossDimension: !local.length };
  }

  getLandmarks() {
    return [...this.data.landmarks];
  }

  /**
   * 严格移除匹配的地标：仅按已确认的 buildingId 或精确坐标/边界 + 维度匹配，
   * 绝不模糊误删同名、邻近或跨维度地标，也不在未确认拆除时修改地标册。
   */
  removeLandmark({
    buildingId = '',
    name = '',
    names = [],
    pos = null,
    bounds = null,
    category = null,
    radius = 0,
    dimension = null,
    confirmed = true,
  } = {}) {
    if (confirmed === false) {
      return { removedCount: 0, removed: [], skipped: 'unconfirmed' };
    }

    const cleanBuildingId = String(buildingId || '').trim() || null;
    const nameSet = new Set(
      [name, ...(Array.isArray(names) ? names : [])]
        .map((n) => String(n || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const parsedPos = parseOptionalPos(pos);
    const parsedBounds = parseOptionalBounds(bounds);
    const cleanCat = category ? String(category).trim() : null;
    const explicitDim = dimension !== null && dimension !== undefined && String(dimension).trim() !== ''
      ? normalizeDim(dimension, '')
      : null;
    // 未显式指定维度时，涉及坐标/边界/村庄建筑的删除默认仅作用于 overworld，避免跨维度误删
    const effectiveDim = explicitDim || (parsedPos || parsedBounds || cleanCat === 'village_building' ? 'overworld' : null);
    const hasValidRadius =
      radius !== null && radius !== undefined && radius !== '' && Number.isFinite(Number(radius)) && Number(radius) >= 0;
    const r = hasValidRadius ? Number(radius) : 0;

    if (!cleanBuildingId && !nameSet.size && !parsedPos && !parsedBounds) {
      return { removedCount: 0, removed: [] };
    }

    const isEligible = (lm) => {
      if (!lm) return false;
      const lmDim = normalizeDim(lm.dimension, 'overworld');
      if (effectiveDim && lmDim !== effectiveDim) {
        return false;
      }
      if (cleanCat && String(lm.category || '').trim() !== cleanCat) {
        return false;
      }
      return true;
    };

    const eligible = this.data.landmarks.filter(isEligible);
    const hasSpatialHint = Boolean(parsedPos || parsedBounds);
    const nameCounts = new Map();

    if (nameSet.size) {
      for (const lm of eligible) {
        const lower = String(lm.name || '').trim().toLowerCase();
        if (!nameSet.has(lower)) continue;
        nameCounts.set(lower, (nameCounts.get(lower) || 0) + 1);
      }
    }

    const matchesStrictSpatial = (lm) => {
      if (parsedPos && isLandmarkNearPos(lm, parsedPos, r)) return true;
      if (parsedBounds && isLandmarkInBounds(lm, parsedBounds, 0, 0)) return true;
      return false;
    };

    const removed = [];
    const kept = [];

    for (const lm of this.data.landmarks) {
      if (!isEligible(lm)) {
        kept.push(lm);
        continue;
      }

      const lower = String(lm.name || '').trim().toLowerCase();
      const nameMatched = nameSet.size > 0 && nameSet.has(lower);
      const isVillageLm = String(lm.category || '').trim() === 'village_building';

      // 1. 已提供 buildingId 时：严格按 buildingId + dimension 匹配；绝不误删其它 buildingId
      if (cleanBuildingId) {
        if (lm.buildingId) {
          if (lm.buildingId === cleanBuildingId) {
            removed.push(lm);
          } else {
            kept.push(lm);
          }
          continue;
        }
        // 历史遗留无 buildingId 地标：必须同时满足空间精确匹配（且若提供名称则名称也必须一致）
        const legacyNameOk = nameSet.size === 0 || nameMatched;
        if (hasSpatialHint && legacyNameOk && matchesStrictSpatial(lm)) {
          removed.push(lm);
        } else {
          kept.push(lm);
        }
        continue;
      }

      // 2. 未提供 buildingId 时：绝不通过模糊匹配误删带 buildingId 的建筑或邻近/同名建筑
      if (lm.buildingId) {
        // 仅当提供了精确坐标（且若提供了名称则名称一致）时才允许移除带 buildingId 的地标
        const exactPosMatch = Boolean(parsedPos && isLandmarkNearPos(lm, parsedPos, 0));
        const nameOk = nameSet.size === 0 || nameMatched;
        if (exactPosMatch && nameOk) {
          removed.push(lm);
        } else {
          kept.push(lm);
        }
        continue;
      }

      if (hasSpatialHint) {
        // 同时提供了名称与空间信息时必须 AND 匹配，禁止 OR 误删邻近不同名建筑
        const spatialOk = matchesStrictSpatial(lm);
        const nameOk = nameSet.size === 0 || nameMatched;
        if (spatialOk && nameOk) {
          removed.push(lm);
        } else {
          kept.push(lm);
        }
        continue;
      }

      // 3. 仅提供名称、无 buildingId 且无坐标：
      // 村庄建筑拒绝仅靠名称模糊删除；普通地标仅在当前维度下名称唯一匹配时才删除
      if (!isVillageLm && nameMatched && (nameCounts.get(lower) || 0) === 1 && explicitDim) {
        removed.push(lm);
      } else if (!isVillageLm && nameMatched && (nameCounts.get(lower) || 0) === 1 && !explicitDim) {
        // 普通地标未传 dimension 时，仅在全表该名称唯一时允许删除
        const globalSameNameCount = this.data.landmarks.filter(
          (item) => item && String(item.name || '').trim().toLowerCase() === lower
        ).length;
        if (globalSameNameCount === 1) {
          removed.push(lm);
        } else {
          kept.push(lm);
        }
      } else {
        kept.push(lm);
      }
    }

    if (removed.length > 0) {
      this.data.landmarks = kept;
      this._save();
    }

    return { removedCount: removed.length, removed };
  }

  /**
   * 仅对 category === 'village_building' 的地标进行村庄名册对账，清理历史上已被拆除的残留建筑地标。
   * 严格按 buildingId + dimension 或精确锚点/零外扩边界 + dimension 匹配，不因邻近同名建筑误判存活。
   */
  reconcileVillageBuildingLandmarks(activeBuildings = [], { confirmedEmpty = false, confirmed = true } = {}) {
    if (this.storeCorrupt || !Array.isArray(activeBuildings)) {
      return { removedCount: 0, removed: [] };
    }
    if (confirmed === false) {
      return { removedCount: 0, removed: [], skipped: 'unconfirmed' };
    }
    const existingVillageCount = this.data.landmarks.filter(
      (lm) => lm && String(lm.category || '').trim() === 'village_building'
    ).length;
    if (activeBuildings.length === 0 && existingVillageCount > 0 && !confirmedEmpty) {
      return { removedCount: 0, removed: [] };
    }

    const removed = [];
    const kept = [];
    let mutated = false;

    for (const lm of this.data.landmarks) {
      if (!lm || String(lm.category || '').trim() !== 'village_building') {
        kept.push(lm);
        continue;
      }

      const lmDim = normalizeDim(lm.dimension, 'overworld');
      const lmName = String(lm.name || '').trim().toLowerCase();

      let matchedBuilding = null;
      if (lm.buildingId) {
        matchedBuilding =
          activeBuildings.find(
            (b) =>
              b &&
              typeof b === 'object' &&
              b.id === lm.buildingId &&
              normalizeDim(b.dimension, 'overworld') === lmDim
          ) || null;
      } else {
        matchedBuilding =
          activeBuildings.find((b) => {
            if (!b || typeof b !== 'object') return false;
            if (normalizeDim(b.dimension, 'overworld') !== lmDim) return false;
            const a = parseOptionalPos(b.anchor);
            if (!a) return false;
            const w = Math.max(1, Number(b.width || 1));
            const h = Math.max(1, Number(b.height || 1));
            const d = Math.max(1, Number(b.depth || 1));
            const bNames = [b.name, b.blueprintName]
              .map((n) => String(n || '').trim().toLowerCase())
              .filter(Boolean);
            const nameMatches = !bNames.length || !lmName || bNames.includes(lmName);

            // 精确锚点匹配
            if (isLandmarkNearPos(lm, a, 0) && nameMatches) {
              return true;
            }
            // 零外扩建筑边界内且名称一致
            const bBounds = {
              minX: a.x,
              maxX: a.x + w - 1,
              minY: a.y !== null ? a.y : null,
              maxY: a.y !== null ? a.y + h - 1 : null,
              minZ: a.z,
              maxZ: a.z + d - 1,
            };
            if (nameMatches && isLandmarkInBounds(lm, bBounds, 0, 0)) {
              return true;
            }
            return false;
          }) || null;

        if (matchedBuilding?.id && !lm.buildingId) {
          lm.buildingId = String(matchedBuilding.id);
          mutated = true;
        }
      }

      if (matchedBuilding) {
        kept.push(lm);
      } else {
        removed.push(lm);
      }
    }

    if (removed.length > 0 || mutated) {
      this.data.landmarks = kept;
      this._save();
    }

    return { removedCount: removed.length, removed };
  }

  /** 记录短期共同经历事件（保留最近 40 条，默认仅写入 structured_memory.json，不写入长期 memory.json） */
  addEpisode(summary, { title = '', mood = '', persistToLongTerm = false } = {}) {
    let clean = String(summary || '').replace(/[\r\n]+/g, ' ').trim();
    if (!clean) return null;

    if (SHARED_CHEST_DISCOVERY_EPISODE_RE.test(clean)) {
      clean = SHARED_CHEST_DISCOVERY_SUMMARY;
      const existingChestEp = this.data.episodes.find((ep) =>
        SHARED_CHEST_DISCOVERY_EPISODE_RE.test(String(ep?.summary || '').trim())
      );
      if (existingChestEp) return existingChestEp;
    }

    const last = this.data.episodes[this.data.episodes.length - 1];
    if (last && last.summary === clean) {
      return last;
    }

    const activeMood = mood && MOOD_PRESETS[mood] ? mood : this.getMood().mood;
    const ep = {
      ts: new Date().toISOString(),
      title: String(title || '').trim() || '冒险纪事',
      mood: activeMood,
      summary: clean.slice(0, 240),
    };
    this.data.episodes.push(ep);
    if (this.data.episodes.length > 40) {
      this.data.episodes = this.data.episodes.slice(-40);
    }
    this._save();
    if (persistToLongTerm) {
      this._appendLegacyMemory(ep.summary);
    }
    return ep;
  }

  /** 显式写入永久长期记忆（memory.json）并同步一条近期纪事 */
  addMemory(fact) {
    return this.addEpisode(fact, { title: '长期记忆', persistToLongTerm: true });
  }

  getEpisodes(limit = 15) {
    const n = Math.max(1, Number(limit) || 15);
    return this.data.episodes.slice(-n);
  }

  /** 更新猫娘情绪状态 */
  setMood(mood, reason = '') {
    const key = String(mood || '').trim().toLowerCase();
    const preset = MOOD_PRESETS[key];
    if (!preset) return this.getMood();

    this.data.emotion = {
      ...preset,
      reason: String(reason || '').trim(),
      updatedAt: new Date().toISOString(),
    };
    this._save();
    return { ...this.data.emotion };
  }

  /** 获取当前情绪（超过 15 分钟温柔自然回落到 energetic / cozy） */
  getMood() {
    const cur = this.data.emotion || buildDefaultMood('energetic');
    const updatedMs = cur.updatedAt ? Date.parse(cur.updatedAt) : 0;
    const elapsed = Number.isFinite(updatedMs) ? Date.now() - updatedMs : 0;

    if (elapsed > MOOD_DECAY_MS && cur.mood !== 'energetic' && cur.mood !== 'cozy') {
      const decayedKey = cur.mood === 'shaken' || cur.mood === 'focused' ? 'cozy' : 'energetic';
      this.data.emotion = buildDefaultMood(decayedKey, '时间推移心情平复');
      this._save();
      return { ...this.data.emotion };
    }

    const preset = MOOD_PRESETS[cur.mood] || MOOD_PRESETS.energetic;
    return {
      ...preset,
      reason: cur.reason || '',
      updatedAt: cur.updatedAt || new Date().toISOString(),
    };
  }

  getStateForPanel() {
    return {
      landmarks: this.getLandmarks(),
      episodes: this.getEpisodes(20),
      emotion: this.getMood(),
    };
  }
}
