/**
 * 千年村庄特色美食与饮品投喂模块（bot/src/millenaireFoods.js）
 * - 加载 bot/blueprints/millenaire_foods_registry.json（20 道各文化传统料理与饮品）
 * - 支持关键词/文化匹配与招牌菜加权随机挑选
 * - 通过 /millfood 发给 Bot 后亲手装备、走到主人身边、对视丢出并附带温馨猫娘台词与记忆记录
 * - 支持定时暖心投喂（低血量/黄昏雨天晚餐/日常惊喜）与新建筑落成庆贺（乔迁菜）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pathfinderPkg from 'mineflayer-pathfinder';
import { gotoWithAbort, teleportNearPlayerForGift, backMacro, sleepWithAbort } from './macros.js';
import { ensureCommandFeedbackDisabled, hasCustomDataFlag } from './opKitManager.js';

const { goals } = pathfinderPkg;
const { GoalNear } = goals;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BOT_ROOT = path.resolve(__dirname, '..');
const FOODS_REGISTRY_PATH = path.join(BOT_ROOT, 'blueprints', 'millenaire_foods_registry.json');

const GIFT_COOLDOWN_MS = 12 * 60 * 1000; // 12 minutes
const SIGNATURE_DISH_IDS = new Set([
  'tripes',
  'inuitmeatystew',
  'inuitbearstew',
  'chickencurry',
  'udon',
  'souvlaki',
  'pide',
  'cider',
]);

const KEYWORD_MATCHERS = [
  { pattern: /牛肚|tripes/i, id: 'tripes' },
  { pattern: /炖熊肉|熊肉|bear/i, id: 'inuitbearstew' },
  { pattern: /炖土豆|马铃薯|土豆|potato/i, id: 'inuitpotatostew' },
  { pattern: /炖肉|meatystew/i, id: 'inuitmeatystew' },
  { pattern: /血肠|boudin/i, id: 'boudin' },
  { pattern: /咖喱鸡|chickencurry/i, id: 'chickencurry' },
  { pattern: /素咖喱|蔬菜咖喱|vegcurry/i, id: 'vegcurry' },
  { pattern: /咖喱|curry/i, ids: ['chickencurry', 'vegcurry'] },
  { pattern: /乌冬|面|udon/i, id: 'udon' },
  { pattern: /鱿鱼|ikayaki/i, id: 'ikayaki' },
  { pattern: /烤肉|souvlaki/i, id: 'souvlaki' },
  { pattern: /奶酪|feta/i, id: 'feta' },
  { pattern: /皮德|肉饼|饼|pide/i, id: 'pide' },
  { pattern: /汤圆|甜点|rasgulla/i, id: 'rasgulla' },
  { pattern: /软糖|lokum/i, id: 'lokum' },
  { pattern: /玉米|wah/i, id: 'wah' },
  { pattern: /苹果酒|cider/i, id: 'cider' },
  { pattern: /白兰地|calva/i, id: 'calva' },
  { pattern: /清酒|sake/i, id: 'sake' },
  { pattern: /葡萄酒|红酒|wine/i, id: 'winefancy' },
  { pattern: /可可|热可可|cacauhaa/i, id: 'cacauhaa' },
];

let cachedFoods = null;
let activeFoodOffer = null;

/**
 * 玩家右键猫猫领取当前正在双手奉上的食物
 */
export function claimActiveFoodOffer(claimerName = '') {
  const pending = activeFoodOffer;
  if (!pending || pending.settled) return false;
  pending.settled = true;
  activeFoodOffer = null;
  pending.resolve({
    claimed: true,
    claimerName: String(claimerName || '').trim(),
  });
  return true;
}

function loadFoodsRegistry() {
  if (cachedFoods) return cachedFoods;
  try {
    if (fs.existsSync(FOODS_REGISTRY_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(FOODS_REGISTRY_PATH, 'utf-8'));
      if (Array.isArray(parsed)) {
        cachedFoods = parsed;
        return cachedFoods;
      }
    }
  } catch (err) {
    console.warn('[MillenaireFoods] 加载美食目录失败:', err.message);
  }
  cachedFoods = [];
  return cachedFoods;
}

function checkAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('Food gift aborted');
    err.name = 'AbortError';
    throw err;
  }
}

function pickWeightedRandomFood(pool) {
  if (!pool.length) return null;
  const weighted = [];
  for (const dish of pool) {
    const weight = SIGNATURE_DISH_IDS.has(dish.id) ? 3 : 1;
    for (let i = 0; i < weight; i++) {
      weighted.push(dish);
    }
  }
  return weighted[Math.floor(Math.random() * weighted.length)] || pool[0];
}

/** 返回全部 20 道千年村庄特色美食目录 */
export function getFoodsCatalog() {
  return [...loadFoodsRegistry()];
}

/** 按中文/英文关键词或文化匹配特色料理（默认加权偏爱代表性名菜） */
export function matchFoodByQuery(query = '', culture = '') {
  const catalog = loadFoodsRegistry();
  if (!catalog.length) return null;

  const q = String(query || '').trim();
  const qLower = q.toLowerCase();

  if (q && qLower !== 'random' && qLower !== '随机') {
    const exactId = catalog.find((f) => f.id.toLowerCase() === qLower);
    if (exactId) return exactId;

    for (const rule of KEYWORD_MATCHERS) {
      if (rule.pattern.test(q)) {
        if (rule.id) {
          const hit = catalog.find((f) => f.id === rule.id);
          if (hit) return hit;
        } else if (Array.isArray(rule.ids) && rule.ids.length) {
          const candidates = catalog.filter((f) => rule.ids.includes(f.id));
          if (candidates.length) {
            return candidates[Math.floor(Math.random() * candidates.length)];
          }
        }
      }
    }

    const zhHit = catalog.find(
      (f) => f.zhName.includes(q) || q.includes(f.zhName) || f.id.toLowerCase().includes(qLower)
    );
    if (zhHit) return zhHit;
  }

  const c = String(culture || '').trim().toLowerCase();
  if (c) {
    const cultureMatches = catalog.filter((f) => String(f.culture || '').toLowerCase() === c);
    if (cultureMatches.length) {
      return pickWeightedRandomFood(cultureMatches);
    }
  }

  return pickWeightedRandomFood(catalog);
}

function extractNbtStringField(obj, keys, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 6) return null;
  if (obj.type === 'string' && typeof obj.value === 'string') return obj.value;
  if (obj.type === 'compound' && obj.value && typeof obj.value === 'object') {
    return extractNbtStringField(obj.value, keys, depth + 1);
  }
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      const val = obj[key];
      if (typeof val === 'string' && val.trim()) return val.trim();
      if (val && typeof val === 'object' && typeof val.value === 'string' && val.value.trim()) {
        return val.value.trim();
      }
    }
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'data' || k === 'value' || k === 'custom_data' || k === 'minecraft:custom_data' || k === 'tag') {
      const nested = extractNbtStringField(v, keys, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function extractMillFoodId(item) {
  if (!item || typeof item !== 'object') return null;
  const keys = ['mill_food_id', 'millFoodId'];
  if (item.componentMap instanceof Map) {
    const custom = item.componentMap.get('custom_data');
    const found = extractNbtStringField(custom, keys);
    if (found) return found;
  }
  if (Array.isArray(item.components)) {
    for (const comp of item.components) {
      if (comp?.type === 'custom_data') {
        const found = extractNbtStringField(comp.data ?? comp, keys);
        if (found) return found;
      }
    }
  }
  if (item.custom_data) {
    const found = extractNbtStringField(item.custom_data, keys);
    if (found) return found;
  }
  if (item.nbt) {
    const found = extractNbtStringField(item.nbt, keys);
    if (found) return found;
  }
  return null;
}

function extractItemDisplayText(item) {
  const parts = [];
  if (item?.customName) parts.push(String(item.customName));
  if (item?.displayName) parts.push(String(item.displayName));
  if (item?.componentMap instanceof Map) {
    const customName = item.componentMap.get('custom_name');
    if (customName) {
      try {
        parts.push(typeof customName === 'string' ? customName : JSON.stringify(customName));
      } catch {
        // ignore serialization error
      }
    }
  }
  if (Array.isArray(item?.components)) {
    for (const comp of item.components) {
      if (comp?.type === 'custom_name') {
        try {
          parts.push(JSON.stringify(comp.data ?? comp));
        } catch {
          // ignore
        }
      }
    }
  }
  return parts.join(' ');
}

function computeItemSignature(item) {
  if (!item) return '';
  const foodId = extractMillFoodId(item) || '';
  const disp = extractItemDisplayText(item);
  return `${item.type ?? ''}|${item.name ?? ''}|${foodId}|${disp}`;
}

function snapshotInventory(bot) {
  const snap = new Map();
  for (const it of bot?.inventory?.items?.() ?? []) {
    if (typeof it?.slot !== 'number') continue;
    snap.set(it.slot, {
      type: it.type,
      count: it.count,
      name: it.name,
      signature: computeItemSignature(it),
    });
  }
  return snap;
}

export function isMillenaireFoodItem(item, food) {
  if (!item || !food || item.name !== 'cooked_beef') return false;
  const targetId = String(food.id || '').trim().toLowerCase();
  if (!targetId) return false;

  const itemFoodId = extractMillFoodId(item);
  if (itemFoodId) {
    return itemFoodId.toLowerCase() === targetId;
  }

  if (hasCustomDataFlag(item, targetId)) {
    return true;
  }

  const disp = extractItemDisplayText(item);
  const zhName = String(food.zhName || '').trim();
  const enName = String(food.enName || '').trim();
  if (zhName && disp.includes(zhName)) {
    return true;
  }
  if (enName && disp.toLowerCase().includes(enName.toLowerCase())) {
    return true;
  }
  return false;
}

function computeAddedFoodSlots(items, food, preInventory) {
  const added = [];
  for (const it of items ?? []) {
    if (typeof it?.slot !== 'number') continue;
    if (!isMillenaireFoodItem(it, food)) continue;
    const sig = computeItemSignature(it);
    const prev = preInventory instanceof Map ? preInventory.get(it.slot) : null;
    let addedCount = 0;
    let prevCount = 0;
    if (!prev) {
      addedCount = it.count;
      prevCount = 0;
    } else if (prev.name === it.name && prev.signature === sig) {
      prevCount = prev.count;
      addedCount = Math.max(0, it.count - prev.count);
    } else {
      // Slot contents were replaced by this specific food
      addedCount = it.count;
      prevCount = 0;
    }
    if (addedCount > 0) {
      added.push({
        slot: it.slot,
        item: it,
        addedCount,
        prevCount,
        signature: sig,
      });
    }
  }
  return added;
}

function resolveOwnerTarget(bot, ownerName) {
  const candidates = Object.values(bot.players ?? {}).filter(
    (p) => p && p.username && p.username !== bot.username
  );
  if (!candidates.length) return { name: ownerName || '', entity: null };
  if (ownerName && ownerName !== 'YourMainMCName') {
    const matched = candidates.find((p) => p.username.toLowerCase() === ownerName.toLowerCase());
    if (matched) return { name: matched.username, entity: matched.entity || null };
  }
  const withEntity = candidates.find((p) => p.entity);
  const chosen = withEntity || candidates[0];
  return { name: chosen.username, entity: chosen.entity || null };
}

function buildWarmGiftLine(food, { reason, buildingName } = {}) {
  const isDrink = food.kind === 'drink';
  const dishTitle = `「${food.zhName}」`;
  if (reason === 'housewarming') {
    return `新建筑${buildingName ? `「${buildingName}」` : ''}落成庆贺喵！我端来了一道 ${dishTitle}，快趁热${isDrink ? '尝一口' : '吃一口'}庆贺吧~`;
  }
  if (reason === 'low_hp') {
    return `看你血量掉得有点多好心疼喵！快接好这份 ${dishTitle}，吃完就能恢复元气啦~`;
  }
  if (reason === 'dinner_time') {
    return `天色渐暗/雨声沙沙的，正是开饭好时候呀！猫猫给你热了一碗 ${dishTitle}，暖暖胃再继续冒险喵~`;
  }
  return `噔噔~ 我刚从千年村庄灶台端出了一份 ${dishTitle}！${isDrink ? '喝一口提神又顺口' : '香喷喷超顶饱'}，送给你喵~`;
}

/**
 * 给玩家亲手递上一份千年村庄特色美食/饮品（超距或未加载时自动 /tpa -> 丢出 -> 等待 -> /back）
 */
export async function giftMillenaireFood(
  bot,
  { query = '', culture = '', reason = 'cozy', buildingName = '', ownerName = '', say, bodyLanguage, structuredMemory, waitAfterGiftMs = 5000, offerDurationMs = 10000, signal } = {}
) {
  checkAborted(signal);
  if (!bot?.entity || !bot.username) {
    return { ok: false, reason: 'bot_not_spawned' };
  }

  const food = matchFoodByQuery(query, culture);
  if (!food) {
    return { ok: false, reason: 'no_food_catalog' };
  }

  const owner = resolveOwnerTarget(bot, ownerName);
  if (!owner.name) {
    return { ok: false, reason: 'owner_offline', food };
  }

  const count = food.id === 'inuitmeatystew' || food.id === 'tripes' ? 2 : 1;
  ensureCommandFeedbackDisabled(bot);

  const recordFoodMemory = (msg) => {
    // 投喂记录归类为短期 40 条共同经历（episodes），绝不写入永久长期记忆 memory.json
    if (reason === 'housewarming' || reason === 'low_hp' || reason === 'owner_request') {
      structuredMemory?.addEpisode?.(msg, { title: '美食投喂', mood: 'happy', persistToLongTerm: false });
    }
  };

  const preInventory = snapshotInventory(bot);

  bot.chat(`/millfood ${bot.username} ${food.id} ${count}`);

  let addedSlots = [];
  const deadline = Date.now() + 1300;
  while (Date.now() < deadline) {
    checkAborted(signal);
    const items = bot.inventory?.items?.() ?? [];
    addedSlots = computeAddedFoodSlots(items, food, preInventory);
    const totalReceived = addedSlots.reduce((sum, entry) => sum + entry.addedCount, 0);
    if (totalReceived >= count) break;
    if (addedSlots.length > 0 && Date.now() > deadline - 450) break;
    await sleepWithAbort(60, signal);
  }
  const foodItem = addedSlots[0]?.item || null;

  if (!foodItem) {
    // 若背包已满未能收到，直接发到主人背包作为兜底
    bot.chat(`/millfood ${owner.name} ${food.id} ${count}`);
    say?.(buildWarmGiftLine(food, { reason, buildingName }));
    recordFoodMemory(`给 ${owner.name} 送了千年村庄特色料理「${food.zhName}」(${reason})`);
    return { ok: true, food, count, deliveredMode: 'fallback_direct' };
  }

  const getOwnerEntityFresh = () => resolveOwnerTarget(bot, owner.name).entity;
  const getOwnerDist = () => {
    const ent = getOwnerEntityFresh();
    if (!ent?.position || !bot.entity?.position) return Infinity;
    return bot.entity.position.distanceTo(ent.position);
  };

  const clearDuplicateBotFood = () => {
    try {
      const liveItems = bot.inventory?.items?.() ?? [];
      const liveBySlot = new Map(liveItems.map((it) => [it.slot, it]));
      let remaining = count;

      for (const entry of addedSlots) {
        if (remaining <= 0) break;
        const live = liveBySlot.get(entry.slot);
        if (!live || !isMillenaireFoodItem(live, food)) continue;
        const toRemove = Math.min(entry.addedCount, live.count, remaining);
        if (toRemove <= 0) continue;

        if (entry.prevCount === 0 && live.count === toRemove) {
          if (live.slot >= 36 && live.slot <= 44) {
            bot.chat(`/minecraft:item replace entity ${bot.username} hotbar.${live.slot - 36} with minecraft:air`);
            remaining -= toRemove;
          } else if (live.slot >= 9 && live.slot <= 35) {
            bot.chat(`/minecraft:item replace entity ${bot.username} inventory.${live.slot - 9} with minecraft:air`);
            remaining -= toRemove;
          }
        } else if (live.count > toRemove) {
          // Stacked onto pre-existing identical food: only clear exact addedCount for THIS specific mill_food_id
          const liveFoodId = extractMillFoodId(live);
          if (liveFoodId && liveFoodId.toLowerCase() === String(food.id).toLowerCase()) {
            bot.chat(
              `/minecraft:clear ${bot.username} minecraft:cooked_beef[minecraft:custom_data~{mill_food_id:"${food.id}"}] ${toRemove}`
            );
            remaining -= toRemove;
          }
        }
      }
    } catch {
      // ignore cleanup error
    }
  };

  let teleported = false;
  let returnedBack = false;
  try {
    if (getOwnerDist() > 6) {
      const tpRes = await teleportNearPlayerForGift(bot, owner.name, {
        nearDistance: 6,
        signal,
      });
      teleported = Boolean(tpRes?.teleported);
      if (!tpRes?.ok) {
        clearDuplicateBotFood();
        bot.chat(`/millfood ${owner.name} ${food.id} ${count}`);
        say?.(buildWarmGiftLine(food, { reason, buildingName }));
        recordFoodMemory(`给 ${owner.name} 送了千年村庄特色料理「${food.zhName}」(${reason})`);
        return { ok: true, food, count, deliveredMode: 'remote_fallback' };
      }
    }

    try {
      await bot.equip(foodItem, 'hand');
    } catch {
      // ignore equip race
    }

    const ownerEntity = getOwnerEntityFresh();
    if (ownerEntity?.position) {
      const dist = bot.entity.position.distanceTo(ownerEntity.position);
      if (dist > 2.8) {
        try {
          await gotoWithAbort(
            bot,
            new GoalNear(ownerEntity.position.x, ownerEntity.position.y, ownerEntity.position.z, 2),
            {
              allowClearFoliage: true,
              timeoutMs: 4500,
              thinkTimeout: 1200,
              stuckTimeoutMs: 1800,
              signal,
            }
          );
        } catch (err) {
          if (err?.name === 'AbortError' || signal?.aborted) throw err;
        }
      }
    }

    // 抛丢前再次确认主人在 6 格内，绝不往空地抛丢
    if (getOwnerDist() > 6) {
      clearDuplicateBotFood();
      bot.chat(`/millfood ${owner.name} ${food.id} ${count}`);
      say?.(buildWarmGiftLine(food, { reason, buildingName }));
      recordFoodMemory(`给 ${owner.name} 送了千年村庄特色料理「${food.zhName}」(${reason})`);
      return { ok: true, food, count, deliveredMode: 'remote_fallback' };
    }

    const latestOwner = getOwnerEntityFresh();
    if (latestOwner?.position) {
      const eyeTarget = latestOwner.position.offset(0, (latestOwner.height || 1.8) * 0.85, 0);
      try {
        await bot.lookAt(eyeTarget, true);
      } catch {
        // ignore lookAt race
      }
    }

    // 车万女仆式 10 秒双手捧食互动窗口：在主人面前举起食物等待右键领取，超时则温柔抛丢到地上
    const safeOfferMs = Math.max(1500, Number(offerDurationMs) || 10000);
    const offerTicks = Math.max(20, Math.round(safeOfferMs / 50));
    bodyLanguage?.trigger?.('offer_food', { force: true, durationTicks: offerTicks });
    say?.(`${buildWarmGiftLine(food, { reason, buildingName })}（右键猫猫就能直接接走哦~）`);

    let claimResult = { claimed: false, claimerName: '' };
    let pendingOffer = null;
    try {
      const claimPromise = new Promise((resolve) => {
        pendingOffer = { settled: false, resolve };
        if (activeFoodOffer && !activeFoodOffer.settled) {
          activeFoodOffer.settled = true;
          activeFoodOffer.resolve({ claimed: false, claimerName: '' });
        }
        activeFoodOffer = pendingOffer;
      });

      const offerDeadline = Date.now() + safeOfferMs;
      while (!pendingOffer.settled) {
        checkAborted(signal);
        const remainingMs = offerDeadline - Date.now();
        if (remainingMs <= 0) break;

        // 持续轻轻面向主人，保证双手捧食正面朝向玩家
        const curOwner = getOwnerEntityFresh();
        if (curOwner?.position) {
          const curEyeTarget = curOwner.position.offset(0, (curOwner.height || 1.8) * 0.85, 0);
          try {
            await bot.lookAt(curEyeTarget, true);
          } catch {
            // ignore lookAt race
          }
        }

        if (pendingOffer.settled) {
          claimResult = await claimPromise;
          break;
        }

        const stepMs = Math.min(400, remainingMs);
        let timer = null;
        let onAbort = null;
        const stepResult = await Promise.race([
          claimPromise,
          new Promise((resolve, reject) => {
            if (signal?.aborted) {
              const err = new Error('Food gift aborted');
              err.name = 'AbortError';
              reject(err);
              return;
            }
            onAbort = () => {
              if (timer) clearTimeout(timer);
              const err = new Error('Food gift aborted');
              err.name = 'AbortError';
              reject(err);
            };
            signal?.addEventListener?.('abort', onAbort, { once: true });
            timer = setTimeout(() => {
              signal?.removeEventListener?.('abort', onAbort);
              resolve(null);
            }, stepMs);
          }),
        ]);
        if (timer) clearTimeout(timer);
        if (onAbort) signal?.removeEventListener?.('abort', onAbort);

        if (stepResult?.claimed) {
          claimResult = stepResult;
          break;
        }
      }
    } finally {
      if (pendingOffer) {
        pendingOffer.settled = true;
        if (activeFoodOffer === pendingOffer) {
          activeFoodOffer = null;
        }
      }
    }

    if (claimResult.claimed) {
      const claimer = claimResult.claimerName || owner.name;
      clearDuplicateBotFood();
      bot.chat(`/millfood ${claimer} ${food.id} ${count}`);
      bodyLanguage?.trigger?.('happy', { force: true });
      say?.(`嘿嘿，被${claimer}亲手接走啦~ 趁热享用「${food.zhName}」喵 ♡`);
      recordFoodMemory(`亲手双手奉上「${food.zhName}」×${count}，被 ${claimer} 右键领走`);

      if (teleported) {
        const claimedWaitMs = Math.min(waitAfterGiftMs, 2500);
        console.log(
          `[MillenaireFoods] 「${food.zhName}」已被 ${claimer} 右键领取，等待 ${Math.round(claimedWaitMs / 1000)} 秒后 /back 返回原位...`
        );
        await sleepWithAbort(claimedWaitMs, signal);
        await backMacro(bot);
        returnedBack = true;
      }

      return {
        ok: true,
        food,
        count,
        deliveredMode: teleported ? 'tp_claimed_back' : 'claimed_by_right_click',
        teleported,
        returnedBack: teleported,
      };
    }

    // 10秒内未右键领取 -> 仅丢出本次新增的精确槽位与数量（绝不误丢背包里原有的其它食物）
    const liveItems = bot.inventory?.items?.() ?? [];
    const liveBySlot = new Map(liveItems.map((it) => [it.slot, it]));
    let remainingToToss = count;
    const tossEntries = [];
    for (const entry of addedSlots) {
      if (remainingToToss <= 0) break;
      const live = liveBySlot.get(entry.slot);
      if (!live || !isMillenaireFoodItem(live, food)) continue;
      const toTossCount = Math.min(entry.addedCount, live.count, remainingToToss);
      if (toTossCount <= 0) continue;
      tossEntries.push({ live, toTossCount });
      remainingToToss -= toTossCount;
    }

    for (const { live, toTossCount } of tossEntries) {
      try {
        if (toTossCount === live.count && typeof bot.tossStack === 'function') {
          await bot.tossStack(live);
        } else if (typeof bot.toss === 'function') {
          await bot.toss(live.type, live.metadata ?? null, toTossCount);
        } else if (toTossCount === live.count && typeof bot.tossStack === 'function') {
          await bot.tossStack(live);
        }
        if (tossEntries.length > 1) {
          await sleepWithAbort(160, signal);
        }
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        // ignore transient toss race
      }
    }

    recordFoodMemory(`亲手向 ${owner.name} 投喂了「${food.zhName}」×${count}`);

    if (teleported) {
      console.log(
        `[MillenaireFoods] 已传送投喂「${food.zhName}」，等待 ${Math.round(waitAfterGiftMs / 1000)} 秒后 /back 返回原位...`
      );
      await sleepWithAbort(waitAfterGiftMs, signal);
      await backMacro(bot);
      returnedBack = true;
    }

    return {
      ok: true,
      food,
      count,
      deliveredMode: teleported ? 'tp_tossed_back' : 'tossed',
      teleported,
      returnedBack: teleported,
    };
  } finally {
    if (teleported && !returnedBack && bot?._client && !bot._client.ended) {
      await backMacro(bot).catch(() => {});
    }
  }
}

/**
 * 挂载定时 & 场景触发千年美食投喂器
 */
export function attachFoodGifter(
  bot,
  { isEnabled, isBusy, getOwnerEntity, getOwnerName, say, bodyLanguage, structuredMemory } = {}
) {
  let lastGiftAt = 0;
  let giftingInProgress = false;
  let stopped = false;
  let activeController = null;

  const isBotOnline = () => !stopped && Boolean(bot?.entity && bot?._client && !bot._client.ended);

  function stop() {
    stopped = true;
    if (activeController) {
      try {
        activeController.abort();
      } catch {
        // ignore
      }
      activeController = null;
    }
    if (activeFoodOffer && !activeFoodOffer.settled) {
      activeFoodOffer.settled = true;
      const pending = activeFoodOffer;
      activeFoodOffer = null;
      pending.resolve({ claimed: false, claimerName: '' });
    }
  }

  async function giftNow({ query = '', culture = '', reason = 'manual', buildingName = '', signal } = {}) {
    if (!isBotOnline()) {
      return { ok: false, reason: 'stopped' };
    }
    if (giftingInProgress) {
      return { ok: false, reason: 'already_gifting' };
    }
    giftingInProgress = true;
    const controller = new AbortController();
    activeController = controller;
    const onExternalAbort = () => controller.abort();
    if (signal?.aborted) {
      controller.abort();
    } else {
      signal?.addEventListener?.('abort', onExternalAbort, { once: true });
    }
    try {
      const ownerName = getOwnerName?.() || '';
      const res = await giftMillenaireFood(bot, {
        query,
        culture,
        reason,
        buildingName,
        ownerName,
        say,
        bodyLanguage,
        structuredMemory,
        signal: controller.signal,
      });
      if (res?.ok) {
        lastGiftAt = Date.now();
      }
      return res;
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        return { ok: false, reason: 'aborted' };
      }
      throw err;
    } finally {
      signal?.removeEventListener?.('abort', onExternalAbort);
      if (activeController === controller) {
        activeController = null;
      }
      giftingInProgress = false;
    }
  }

  async function triggerHousewarmingGift(culture = '', buildingName = '') {
    if (!isBotOnline()) return { ok: false, reason: 'stopped' };
    if (isEnabled && !isEnabled()) return { ok: false, reason: 'disabled' };
    const ownerName = getOwnerName?.() || '';
    if (!ownerName) return { ok: false, reason: 'owner_offline' };
    return await giftNow({ culture, reason: 'housewarming', buildingName });
  }

  async function maybeTriggerOccasionalGift() {
    if (!isBotOnline()) return { ok: false, reason: 'stopped' };
    if (isEnabled && !isEnabled()) return { ok: false, reason: 'disabled' };
    if (isBusy && isBusy()) return { ok: false, reason: 'busy' };
    if (giftingInProgress) return { ok: false, reason: 'already_gifting' };
    if (Date.now() - lastGiftAt < GIFT_COOLDOWN_MS) return { ok: false, reason: 'cooldown' };

    const ownerEnt = getOwnerEntity?.();
    if (!ownerEnt || !ownerEnt.position || !bot.entity?.position) {
      return { ok: false, reason: 'owner_not_nearby' };
    }
    const dist = bot.entity.position.distanceTo(ownerEnt.position);
    if (dist > 16) {
      return { ok: false, reason: 'owner_too_far' };
    }

    const ownerName = ownerEnt.username || getOwnerName?.() || '';
    const playerRecord = ownerName ? bot.players?.[ownerName] : null;
    const metaKeys = bot.registry?.entitiesByName?.player?.metadataKeys;
    const healthMetaKey = Array.isArray(metaKeys) && metaKeys.indexOf('health') >= 0 ? metaKeys.indexOf('health') : 9;
    const metaHp = ownerEnt.metadata?.[healthMetaKey];
    const ownerHp = Number(
      (typeof metaHp === 'number' && Number.isFinite(metaHp) ? metaHp : null) ??
      ownerEnt.health ??
      playerRecord?.health ??
      20
    );
    const tod = Number(bot.time?.timeOfDay ?? 6000);
    const isDinnerOrRain = (tod >= 11800 && tod <= 13800) || Boolean(bot.isRaining);

    if (ownerHp <= 13 && Math.random() < 0.7) {
      return await giftNow({ reason: 'low_hp' });
    }
    if (isDinnerOrRain && Math.random() < 0.35) {
      return await giftNow({ reason: 'dinner_time' });
    }
    if (Math.random() < 0.2) {
      return await giftNow({ reason: 'cozy' });
    }
    return { ok: false, reason: 'skipped_roll' };
  }

  return {
    giftNow,
    triggerHousewarmingGift,
    maybeTriggerOccasionalGift,
    stop,
  };
}
