/**
 * 持久化基地与共享箱子状态管理（data/base_state.json）
 * 记录：基地 /sethome 坐标、已发现的玩家共享箱子及库存摘要、已科普过的 1.21.11 玩法、玩家离线期间完成的杂活汇报
 */
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_STATE = {
  home: null, // { x, y, z, setAt }
  sharedChests: [], // [{ x, y, z, lastSeenAt, items: { oak_log: 32, ... } }]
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

  /** 注册或更新一个玩家放置的共享箱子/木桶坐标与内容摘要 */
  upsertSharedChest(pos, itemsSummary = null) {
    if (!pos) return false;
    const x = Math.round(pos.x);
    const y = Math.round(pos.y);
    const z = Math.round(pos.z);

    // 合并双箱（相邻 1 格且同高度）或相同坐标
    const existing = this.state.sharedChests.find(
      (c) => Math.abs(c.x - x) <= 1 && c.y === y && Math.abs(c.z - z) <= 1 && (Math.abs(c.x - x) + Math.abs(c.z - z) <= 1)
    );

    if (existing) {
      existing.lastSeenAt = new Date().toISOString();
      if (itemsSummary && typeof itemsSummary === 'object') {
        existing.items = itemsSummary;
      }
      this._save();
      return false; // not brand new
    }

    this.state.sharedChests.push({
      x,
      y,
      z,
      lastSeenAt: new Date().toISOString(),
      items: itemsSummary || {},
    });
    if (this.state.sharedChests.length > 20) {
      this.state.sharedChests = this.state.sharedChests.slice(-20);
    }
    this._save();
    return true; // newly discovered shared chest
  }

  removeSharedChest(pos) {
    if (!pos) return;
    const x = Math.round(pos.x);
    const y = Math.round(pos.y);
    const z = Math.round(pos.z);
    this.state.sharedChests = this.state.sharedChests.filter(
      (c) => !(c.x === x && c.y === y && c.z === z)
    );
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
