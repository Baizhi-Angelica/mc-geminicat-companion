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

function buildDefaultMood(moodKey = 'energetic', reason = '') {
  const preset = MOOD_PRESETS[moodKey] || MOOD_PRESETS.energetic;
  return {
    ...preset,
    reason: String(reason || '').trim(),
    updatedAt: new Date().toISOString(),
  };
}

export class StructuredMemoryManager {
  constructor(
    structuredPath = './data/structured_memory.json',
    legacyPath = './data/memory.json'
  ) {
    this.structuredPath = structuredPath;
    this.legacyPath = legacyPath;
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
      fs.writeFileSync(this.legacyPath, JSON.stringify(trimmed, null, 2), 'utf-8');
    } catch {
      // ignore legacy sync error
    }
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.structuredPath), { recursive: true });
      fs.writeFileSync(this.structuredPath, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch (err) {
      console.warn('[StructuredMemory] 保存失败:', err.message);
    }
  }

  _load() {
    if (fs.existsSync(this.structuredPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.structuredPath, 'utf-8'));
        return {
          landmarks: Array.isArray(parsed?.landmarks) ? parsed.landmarks : [],
          episodes: Array.isArray(parsed?.episodes) ? parsed.episodes.slice(-40) : [],
          emotion: parsed?.emotion?.mood ? { ...buildDefaultMood(parsed.emotion.mood), ...parsed.emotion } : buildDefaultMood('energetic'),
        };
      } catch {
        // fallback to migration below
      }
    }

    // 首次启动：从 legacy memory.json 迁移到 episodes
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
   * 永久记录或更新地标（兼容 addLandmark(name, pos, category, dimension) 与 addLandmark({ name, pos, category, dimension })）
   */
  addLandmark(nameOrObj, posArg = null, categoryArg = 'landmark', dimensionArg = null) {
    let name = '';
    let pos = posArg;
    let category = categoryArg;
    let dimension = dimensionArg ? String(dimensionArg).trim() : 'overworld';

    if (nameOrObj && typeof nameOrObj === 'object' && !Array.isArray(nameOrObj)) {
      name = String(nameOrObj.name || '').trim();
      pos = nameOrObj.pos || nameOrObj.anchor || posArg;
      category = String(nameOrObj.category || (nameOrObj.level !== undefined ? 'village_building' : categoryArg)).trim();
      if (nameOrObj.dimension) dimension = String(nameOrObj.dimension).trim();
    } else {
      name = String(nameOrObj || '').trim();
    }

    if (!name) return null;
    const coords = normalizePos(pos);
    const cleanCat = String(category || 'landmark').trim() || 'landmark';
    const lowerName = name.toLowerCase();

    const existing = this.data.landmarks.find((lm) => {
      if (String(lm.name || '').toLowerCase() === lowerName) return true;
      if (lm.category === cleanCat && (lm.dimension || 'overworld') === dimension) {
        const dist = Math.hypot((lm.x || 0) - coords.x, (lm.y || 0) - coords.y, (lm.z || 0) - coords.z);
        return dist <= 4;
      }
      return false;
    });

    const nowIso = new Date().toISOString();
    if (existing) {
      existing.name = name;
      existing.x = coords.x;
      existing.y = coords.y;
      existing.z = coords.z;
      existing.dimension = dimension;
      existing.category = cleanCat;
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
      createdAt: nowIso,
    };
    this.data.landmarks.push(entry);
    this._save();
    return entry;
  }

  getLandmarks() {
    return [...this.data.landmarks];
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
