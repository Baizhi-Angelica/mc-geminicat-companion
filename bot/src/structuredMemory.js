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

function isLandmarkNearPos(lm, p, radius = 6) {
  if (!lm || !p) return false;
  const lx = Number(lm.x);
  const ly = Number(lm.y);
  const lz = Number(lm.z);
  if (!Number.isFinite(lx) || !Number.isFinite(lz)) return false;
  const dx = lx - p.x;
  const dz = lz - p.z;
  const dy = p.y !== null && Number.isFinite(ly) ? ly - p.y : 0;
  if (Math.hypot(dx, dy, dz) <= radius) return true;
  if (Math.hypot(dx, dz) <= radius && (p.y === null || !Number.isFinite(ly) || Math.abs(dy) <= 8)) {
    return true;
  }
  return false;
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
        return {
          landmarks: Array.isArray(parsed.landmarks) ? parsed.landmarks : [],
          episodes: Array.isArray(parsed.episodes) ? parsed.episodes.slice(-40) : [],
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
      existing = this.data.landmarks.find((lm) => lm && lm.buildingId === buildingId) || null;
      if (!existing) {
        // Legacy village_building landmark without buildingId: only upgrade if same dimension and within 16 blocks
        existing =
          this.data.landmarks.find((lm) => {
            if (!lm || lm.buildingId) return false;
            if (normalizeDim(lm.dimension, 'overworld') !== dimension) return false;
            if (String(lm.category || '').trim() !== 'village_building') return false;
            const dist = Math.hypot((lm.x || 0) - coords.x, (lm.y || 0) - coords.y, (lm.z || 0) - coords.z);
            return dist <= 16 && (String(lm.name || '').toLowerCase() === lowerName || dist <= 4);
          }) || null;
      }
    } else {
      existing =
        this.data.landmarks.find((lm) => {
          if (!lm) return false;
          const lmDim = normalizeDim(lm.dimension, 'overworld');
          const lmCat = String(lm.category || '').trim();
          const dist = Math.hypot((lm.x || 0) - coords.x, (lm.y || 0) - coords.y, (lm.z || 0) - coords.z);
          if (isVillageBuilding || lmCat === 'village_building') {
            if (lmDim !== dimension) return false;
            // Same-name buildings > 16 blocks apart remain separate landmarks
            if (String(lm.name || '').toLowerCase() === lowerName && dist <= 16) return true;
            if (lmCat === cleanCat && dist <= 4) return true;
            return false;
          }
          if (String(lm.name || '').toLowerCase() === lowerName && lmDim === dimension) return true;
          if (lmCat === cleanCat && lmDim === dimension && dist <= 4) return true;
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

  getLandmarks() {
    return [...this.data.landmarks];
  }

  /**
   * 移除匹配的地标（支持按 buildingId、名称、坐标范围 bounds、邻近坐标 pos、类别 category 与维度 dimension 过滤）
   */
  removeLandmark({
    buildingId = '',
    name = '',
    names = [],
    pos = null,
    bounds = null,
    category = null,
    radius = 6,
    dimension = null,
  } = {}) {
    const cleanBuildingId = String(buildingId || '').trim() || null;
    const nameSet = new Set(
      [name, ...(Array.isArray(names) ? names : [])]
        .map((n) => String(n || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const parsedPos = parseOptionalPos(pos);
    const parsedBounds = parseOptionalBounds(bounds);
    const cleanCat = category ? String(category).trim() : null;
    const cleanDim = dimension ? normalizeDim(dimension, '') : null;
    const r = Number.isFinite(Number(radius)) && Number(radius) > 0 ? Number(radius) : 6;

    if (!cleanBuildingId && !nameSet.size && !parsedPos && !parsedBounds) {
      return { removedCount: 0, removed: [] };
    }

    const isEligible = (lm) => {
      if (!lm) return false;
      if (cleanDim && normalizeDim(lm.dimension, 'overworld') !== cleanDim) {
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
    const nameHasSpatialMatch = new Map();

    if (nameSet.size) {
      for (const lm of eligible) {
        const lower = String(lm.name || '').trim().toLowerCase();
        if (!nameSet.has(lower)) continue;
        nameCounts.set(lower, (nameCounts.get(lower) || 0) + 1);
        if (hasSpatialHint) {
          const nearHint =
            (parsedBounds && isLandmarkInBounds(lm, parsedBounds, 2, 4)) ||
            (parsedPos && isLandmarkNearPos(lm, parsedPos, r * 2));
          if (nearHint) {
            nameHasSpatialMatch.set(lower, true);
          }
        }
      }
    }

    const removed = [];
    const kept = [];

    for (const lm of this.data.landmarks) {
      if (!isEligible(lm)) {
        kept.push(lm);
        continue;
      }

      // 1. Exact buildingId match takes precedence; never delete a landmark with a DIFFERENT buildingId
      if (cleanBuildingId) {
        if (lm.buildingId) {
          if (lm.buildingId === cleanBuildingId) {
            removed.push(lm);
          } else {
            kept.push(lm);
          }
          continue;
        }
        // Legacy landmark without buildingId: only remove if spatially verified (preserve on ambiguity)
        const matchesSpatialLegacy = nameSet.has(String(lm.name || '').trim().toLowerCase()) &&
          (parsedBounds ? isLandmarkInBounds(lm, parsedBounds, 0, 0) : parsedPos && isLandmarkNearPos(lm, parsedPos, r));
        if (matchesSpatialLegacy) {
          removed.push(lm);
        } else {
          kept.push(lm);
        }
        continue;
      }

      const lower = String(lm.name || '').trim().toLowerCase();
      const isVillageLm = String(lm.category || '').trim() === 'village_building';
      let matchesName = nameSet.size > 0 && nameSet.has(lower);
      if (matchesName && hasSpatialHint) {
        if (isVillageLm || (nameCounts.get(lower) || 0) > 1) {
          if (nameHasSpatialMatch.get(lower)) {
            matchesName =
              Boolean(parsedBounds && isLandmarkInBounds(lm, parsedBounds, 2, 4)) ||
              Boolean(parsedPos && isLandmarkNearPos(lm, parsedPos, r * 2));
          } else {
            // Preserve on spatial mismatch / ambiguity instead of wiping distant same-name buildings
            matchesName = false;
          }
        }
      } else if (matchesName && !hasSpatialHint && isVillageLm && (nameCounts.get(lower) || 0) > 1) {
        // Ambiguous same-name village buildings with no buildingId or coordinates: preserve all
        matchesName = false;
      }

      const matchesBounds = Boolean(parsedBounds && isLandmarkInBounds(lm, parsedBounds, 2, 4));
      const matchesPos = Boolean(parsedPos && isLandmarkNearPos(lm, parsedPos, r));

      if (matchesName || matchesBounds || matchesPos) {
        removed.push(lm);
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
   * 仅对 category === 'village_building' 的地标进行村庄名册对账，清理历史上已被拆除的残留建筑地标
   */
  reconcileVillageBuildingLandmarks(activeBuildings = [], { confirmedEmpty = false } = {}) {
    if (this.storeCorrupt || !Array.isArray(activeBuildings)) {
      return { removedCount: 0, removed: [] };
    }
    const existingVillageCount = this.data.landmarks.filter(
      (lm) => lm && String(lm.category || '').trim() === 'village_building'
    ).length;
    if (activeBuildings.length === 0 && existingVillageCount > 0 && !confirmedEmpty) {
      return { removedCount: 0, removed: [] };
    }

    const removed = [];
    const kept = [];

    for (const lm of this.data.landmarks) {
      if (!lm || String(lm.category || '').trim() !== 'village_building') {
        kept.push(lm);
        continue;
      }

      const lmDim = normalizeDim(lm.dimension, 'overworld');
      const lmName = String(lm.name || '').trim().toLowerCase();
      const lmX = Number(lm.x);
      const lmY = Number(lm.y);
      const lmZ = Number(lm.z);

      let matched = false;
      if (lm.buildingId) {
        matched = activeBuildings.some(
          (b) =>
            b &&
            typeof b === 'object' &&
            b.id === lm.buildingId &&
            normalizeDim(b.dimension, 'overworld') === lmDim
        );
      } else {
        matched = activeBuildings.some((b) => {
          if (!b || typeof b !== 'object') return false;
          if (normalizeDim(b.dimension, 'overworld') !== lmDim) return false;
          const a = parseOptionalPos(b.anchor);
          const w = Math.max(1, Number(b.width || 10));
          const h = Math.max(1, Number(b.height || 8));
          const d = Math.max(1, Number(b.depth || 10));
          const bNames = [b.name, b.blueprintName]
            .map((n) => String(n || '').trim().toLowerCase())
            .filter(Boolean);

          const nameMatches = Boolean(lmName && bNames.includes(lmName));
          if (nameMatches) {
            if (!a || !Number.isFinite(lmX) || !Number.isFinite(lmZ)) return true;
            const horizDist = Math.hypot(lmX - a.x, lmZ - a.z);
            if (horizDist <= Math.max(24, w + d)) return true;
          }

          if (a) {
            if (isLandmarkNearPos(lm, a, 6)) return true;
            const bBounds = {
              minX: a.x,
              maxX: a.x + w,
              minY: a.y !== null ? a.y : null,
              maxY: a.y !== null ? a.y + h : null,
              minZ: a.z,
              maxZ: a.z + d,
            };
            if (isLandmarkInBounds(lm, bBounds, 2, 4)) return true;
          }

          return false;
        });
      }

      if (matched) {
        kept.push(lm);
      } else {
        removed.push(lm);
      }
    }

    if (removed.length > 0) {
      this.data.landmarks = kept;
      this._save();
    }

    return { removedCount: removed.length, removed };
  }

  /** 记录短期共同经历事件（保留最近 40 条，默认仅写入 structured_memory.json，不写入长期 memory.json） */
  addEpisode(summary, { title = '', mood = '', persistToLongTerm = false } = {}) {
    const clean = String(summary || '').replace(/[\r\n]+/g, ' ').trim();
    if (!clean) return null;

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
