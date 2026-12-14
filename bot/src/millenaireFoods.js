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
let foodOfferSeq = 0;

/**
 * 查询当前活跃的双手奉食窗口状态（供调试与回归测试使用）
 */
export function getActiveFoodOffer() {
  const pending = activeFoodOffer;
  if (!pending || pending.settled) return null;
  const remainingMs = Math.max(0, pending.expiresAt - Date.now());
  return {
    offerId: pending.offerId,
    intendedRecipient: pending.intendedRecipient,
    foodId: pending.foodId,
    foodName: pending.foodName,
    count: pending.count,
    startedAt: pending.startedAt,
    expiresAt: pending.expiresAt,
    remainingMs,
  };
}

/**
 * 玩家右键猫猫领取当前正在双手奉上的食物（严格校验预期收件人与有效领取窗口）
 */
export function claimActiveFoodOffer(claimerName = '', { allowAnyClaimer = false } = {}) {
  const pending = activeFoodOffer;
  if (!pending || pending.settled) return false;

  const now = Date.now();
  if (Number.isFinite(pending.expiresAt) && now > pending.expiresAt) {
    pending.settled = true;
    activeFoodOffer = null;
    pending.resolve({
      claimed: false,
      reason: 'offer_expired',
      claimerName: '',
    });
    return false;
  }

  const cleanClaimer = String(claimerName || '').trim();
  const intended = String(pending.intendedRecipient || '').trim();
  if (intended && !allowAnyClaimer) {
    if (!cleanClaimer || cleanClaimer.toLowerCase() !== intended.toLowerCase()) {
      // 非目标收件人右键不结算也不抢走当前投喂窗口，留给真正的收件人领取
      return false;
    }
  }

  pending.settled = true;
  activeFoodOffer = null;
  pending.resolve({
    claimed: true,
    reason: 'claimed',
    claimerName: cleanClaimer || intended,
    intendedRecipient: intended,
    offerId: pending.offerId,
  });
  return true;
}

function stripMcFormatting(text) {
  return String(text || '').replace(/§[0-9a-fk-or]/gi, '').trim();
}

/**
 * 解析 Paper 插件 /millfood 返回的服务端聊天确认或错误消息
 */
export function parseMillFoodServerMessage(rawText, { recipient = '', food = null } = {}) {
  const text = stripMcFormatting(rawText);
  if (!text) return null;

  const recipientLower = String(recipient || '').trim().toLowerCase();

  // 成功：§6[千年美食] §a已发放 §e<zhName> §7x<count> §a给 <targetName>。
  const successMatch = text.match(/\[千年美食\]\s*已发放\s+.+?\s+给\s+([^\s。!！]+)/i);
  if (successMatch) {
    const confirmedRecipient = String(successMatch[1] || '').trim();
    if (!recipientLower || confirmedRecipient.toLowerCase() === recipientLower) {
      return {
        ok: true,
        confirmed: true,
        reason: 'confirmed',
        recipient: confirmedRecipient,
        serverMessage: text,
      };
    }
    return null;
  }

  if (/没有权限使用\s*\/millfood|you do not have permission|unknown command|未知命令|incomplete command/i.test(text)) {
    return { ok: false, confirmed: false, reason: 'permission_denied', serverMessage: text };
  }
  if (/找不到在线玩家/i.test(text)) {
    return { ok: false, confirmed: false, reason: 'recipient_offline', serverMessage: text };
  }
  if (/未知千年美食|千年美食目录未加载|数量必须是|用法:\s*\/millfood/i.test(text)) {
    return { ok: false, confirmed: false, reason: 'plugin_rejected', serverMessage: text };
  }
  if (food?.id && text.includes(food.id) && /(?:失败|错误|未知|无效|拒绝)/i.test(text)) {
    return { ok: false, confirmed: false, reason: 'plugin_rejected', serverMessage: text };
  }
  return null;
}

function isPlayerOnlineOnServer(bot, username) {
  const clean = String(username || '').trim();
  if (!clean) return false;
  if (bot?.username && clean.toLowerCase() === bot.username.toLowerCase()) {
    return Boolean(bot.entity);
  }
  const players = bot?.players;
  if (!players || typeof players !== 'object') return false;
  return Object.values(players).some(
    (p) => p && typeof p.username === 'string' && p.username.toLowerCase() === clean.toLowerCase()
  );
}

/**
 * 执行 /millfood 并等待服务端确认或拒绝回执（绝不在未确认时谎报成功）
 */
export async function executeMillFoodCommand(
  bot,
  { recipient, food, count = 1, timeoutMs = 2500, signal } = {}
) {
  checkAborted(signal);
  const cleanRecipient = String(recipient || '').trim();
  if (!cleanRecipient) {
    return {
      ok: false,
      confirmed: false,
      commandSubmitted: false,
      reason: 'missing_recipient',
      error: '缺少收件人名称',
    };
  }
  if (!isPlayerOnlineOnServer(bot, cleanRecipient)) {
    return {
      ok: false,
      confirmed: false,
      commandSubmitted: false,
      reason: 'recipient_offline',
      recipient: cleanRecipient,
      error: `收件人 ${cleanRecipient} 当前不在线`,
    };
  }

  const foodId = String(food?.id || food || '').trim();
  if (!foodId) {
    return {
      ok: false,
      confirmed: false,
      commandSubmitted: false,
      reason: 'invalid_food',
      recipient: cleanRecipient,
      error: '无效的千年美食 ID',
    };
  }

  const qty = Math.max(1, Math.min(64, Number(count || 1) || 1));
  const waitMs = Math.max(300, Math.min(10000, Number(timeoutMs) || 2500));

  return await new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      bot.removeListener?.('messagestr', onMessageStr);
      bot.removeListener?.('message', onMessage);
      signal?.removeEventListener?.('abort', onAbort);
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const err = new Error('Food gift aborted');
      err.name = 'AbortError';
      reject(err);
    };

    const handleRawText = (rawText) => {
      const parsed = parseMillFoodServerMessage(rawText, { recipient: cleanRecipient, food });
      if (!parsed) return;
      if (parsed.ok) {
        finish({
          ok: true,
          confirmed: true,
          commandSubmitted: true,
          reason: 'confirmed',
          recipient: parsed.recipient || cleanRecipient,
          serverMessage: parsed.serverMessage,
        });
      } else {
        finish({
          ok: false,
          confirmed: false,
          commandSubmitted: true,
          reason: parsed.reason,
          recipient: cleanRecipient,
          error: parsed.serverMessage,
          serverMessage: parsed.serverMessage,
        });
      }
    };

    const onMessageStr = (msg) => handleRawText(msg);
    const onMessage = (jsonMsg) => handleRawText(jsonMsg?.toString?.() ?? jsonMsg);

    if (signal?.aborted) {
      onAbort();
      return;
    }

    bot.on?.('messagestr', onMessageStr);
    bot.on?.('message', onMessage);
    signal?.addEventListener?.('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      finish({
        ok: false,
        confirmed: false,
        commandSubmitted: true,
        reason: 'delivery_timeout',
        recipient: cleanRecipient,
        error: `已提交 /millfood 指令，但 ${waitMs}ms 内未收到服务端发放确认`,
      });
    }, waitMs);

    try {
      ensureCommandFeedbackDisabled(bot);
      bot.chat(`/millfood ${cleanRecipient} ${foodId} ${qty}`);
    } catch (err) {
      finish({
        ok: false,
        confirmed: false,
        commandSubmitted: false,
        reason: 'chat_send_failed',
        recipient: cleanRecipient,
        error: err?.message || '发送 /millfood 指令失败',
      });
    }
  });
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
  if (obj.type === 'compound' && obj.value && typeof obj.value === 'object') {
    return extractNbtStringField(obj.value, keys, depth + 1);
  }
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      const value = typeof obj[key] === 'string' ? obj[key] : obj[key]?.value;
      if (typeof value === 'string' && value.trim()) return { key, id: value.trim() };
    }
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'PublicBukkitValues' || k === 'data' || k === 'value' || k === 'custom_data' || k === 'minecraft:custom_data' || k === 'tag') {
      const nested = extractNbtStringField(v, keys, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function extractMillFoodTag(item) {
  if (!item || typeof item !== 'object') return null;
  const keys = ['geminicat:mill_food', 'mill_food_id', 'millFoodId'];
  if (item.componentMap instanceof Map) {
    const custom = item.componentMap.get('custom_data') ?? item.componentMap.get('minecraft:custom_data');
    const found = extractNbtStringField(custom, keys);
    if (found) return found;
  }
  if (Array.isArray(item.components)) {
    for (const comp of item.components) {
      if (comp?.type === 'custom_data' || comp?.type === 'minecraft:custom_data') {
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

function extractMillFoodId(item) {
  return extractMillFoodTag(item)?.id ?? null;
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
  const cleanOwner = String(ownerName || '').trim();
  const candidates = Object.values(bot.players ?? {}).filter(
    (p) => p && p.username && p.username !== bot.username
  );
  if (cleanOwner && cleanOwner !== 'YourMainMCName') {
    const matched = candidates.find((p) => p.username.toLowerCase() === cleanOwner.toLowerCase());
    if (matched) {
      return { name: matched.username, entity: matched.entity || null, online: true };
    }
    return { name: cleanOwner, entity: null, online: false };
  }
  if (!candidates.length) return { name: '', entity: null, online: false };
  const withEntity = candidates.find((p) => p.entity);
  const chosen = withEntity || candidates[0];
  return { name: chosen.username, entity: chosen.entity || null, online: true };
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
  {
    query = '',
    culture = '',
    reason = 'cozy',
    buildingName = '',
    ownerName = '',
    say,
    bodyLanguage,
    structuredMemory,
    waitAfterGiftMs = 5000,
    offerDurationMs = 10000,
    deliveryTimeoutMs = 2500,
    signal,
  } = {}
) {
  checkAborted(signal);
  if (!bot?.entity || !bot.username) {
    return { ok: false, confirmed: false, reason: 'bot_not_spawned' };
  }

  const food = matchFoodByQuery(query, culture);
  if (!food) {
    return { ok: false, confirmed: false, reason: 'no_food_catalog' };
  }

  const owner = resolveOwnerTarget(bot, ownerName);
  if (!owner.name || !owner.online) {
    return {
      ok: false,
      confirmed: false,
      commandSubmitted: false,
      reason: 'recipient_offline',
      recipient: owner.name || String(ownerName || '').trim(),
      error: owner.name ? `收件人 ${owner.name} 当前不在线` : '没有在线的收件人',
      food,
    };
  }

  const count = food.id === 'inuitmeatystew' || food.id === 'tripes' ? 2 : 1;
  ensureCommandFeedbackDisabled(bot);

  const recordFoodMemory = (msg) => {
    // 投喂记录归类为短期 40 条共同经历（episodes），绝不写入永久长期记忆 memory.json
    if (reason === 'housewarming' || reason === 'low_hp' || reason === 'owner_request') {
      structuredMemory?.addEpisode?.(msg, { title: '美食投喂', mood: 'happy', persistToLongTerm: false });
    }
  };

  const deliverDirectWithConfirmation = async (targetRecipient, deliveredMode, quantity = count) => {
    const res = await executeMillFoodCommand(bot, {
      recipient: targetRecipient,
      food,
      count: quantity,
      timeoutMs: deliveryTimeoutMs,
      signal,
    });
    if (!res.ok || !res.confirmed) {
      return {
        ok: false,
        confirmed: false,
        commandSubmitted: Boolean(res.commandSubmitted),
        reason: res.reason || 'delivery_failed',
        error: res.error || res.serverMessage || '美食发放未确认',
        serverMessage: res.serverMessage || null,
        recipient: targetRecipient,
        food,
        count: quantity,
      };
    }
    return {
      ok: true,
      confirmed: true,
      commandSubmitted: true,
      deliveredMode,
      recipient: res.recipient || targetRecipient,
      serverMessage: res.serverMessage || null,
      food,
      count: quantity,
    };
  };

  // 预留展示用的槽位，避免 /millfood 把放不下的样品直接掉在脚边后又重复发放。
  const directFallback = async () => {
    const result = await deliverDirectWithConfirmation(owner.name, 'fallback_direct');
    if (result.ok) {
      say?.(buildWarmGiftLine(food, { reason, buildingName }));
      recordFoodMemory('给 ' + result.recipient + ' 送了千年村庄特色料理「' + food.zhName + '」(' + reason + ')');
    }
    return result;
  };
  if (bot.inventory?.emptySlotCount?.() < (food.maxUses > 1 ? count : 1)) return directFallback();
  const preInventory = snapshotInventory(bot);
  let selfRejection = null;
  const onSelfMsg = (raw) => {
    const parsed = parseMillFoodServerMessage(raw?.toString?.() ?? raw, { recipient: bot.username, food });
    if (parsed && !parsed.ok) {
      selfRejection = parsed;
    }
  };
  bot.on?.('messagestr', onSelfMsg);
  bot.on?.('message', onSelfMsg);

  let addedSlots = [];
  try {
    bot.chat(`/millfood ${bot.username} ${food.id} ${count}`);

    const deadline = Date.now() + 1300;
    while (Date.now() < deadline) {
      checkAborted(signal);
      if (selfRejection) break;
      const items = bot.inventory?.items?.() ?? [];
      addedSlots = computeAddedFoodSlots(items, food, preInventory);
      const totalReceived = addedSlots.reduce((sum, entry) => sum + entry.addedCount, 0);
      if (totalReceived >= count) break;
      if (addedSlots.length > 0 && Date.now() > deadline - 450) break;
      await sleepWithAbort(60, signal);
    }
  } finally {
    bot.removeListener?.('messagestr', onSelfMsg);
    bot.removeListener?.('message', onSelfMsg);
  }

  if (selfRejection) {
    return {
      ok: false,
      confirmed: false,
      commandSubmitted: true,
      reason: selfRejection.reason,
      error: selfRejection.serverMessage,
      serverMessage: selfRejection.serverMessage,
      recipient: owner.name,
      food,
      count,
    };
  }

  const foodItem = addedSlots[0]?.item || null;

  if (!foodItem) return directFallback();

  const getOwnerTargetFresh = () => resolveOwnerTarget(bot, owner.name);
  const getOwnerEntityFresh = () => getOwnerTargetFresh().entity;
  const getOwnerDist = () => {
    const ent = getOwnerEntityFresh();
    if (!ent?.position || !bot.entity?.position) return Infinity;
    return bot.entity.position.distanceTo(ent.position);
  };

  // equip 可能移动整叠物品，保留原有份数，按签名和实际槽位重新定位本次增量。
  const received = Math.min(count, addedSlots.reduce((n, entry) => n + entry.addedCount, 0));
  let tossedCount = 0;
  const liveGift = () => {
    const items = bot.inventory.items();
    const entries = [];
    let remaining = received - tossedCount;
    for (const entry of addedSlots) {
      const live = items.find(it => it.slot === entry.slot && computeItemSignature(it) === entry.signature);
      if (!live || remaining <= 0) continue;
      const amount = Math.min(entry.addedCount, live.count - entry.prevCount, remaining);
      if (amount <= 0) continue;
      entries.push({ live, amount });
      remaining -= amount;
    }
    return entries;
  };

  const clearDuplicateBotFood = () => {
    // 先清独立槽位，再按插件标记扣除混合堆叠的新增份数。
    const stacked = new Map();
    for (const { live, amount } of liveGift()) {
      if (live.count === amount && live.slot >= 9 && live.slot <= 44) {
        const slot = live.slot >= 36 ? 'hotbar.' + (live.slot - 36) : 'inventory.' + (live.slot - 9);
        bot.chat('/minecraft:item replace entity ' + bot.username + ' ' + slot + ' with minecraft:air');
      } else {
        const tag = extractMillFoodTag(live);
        if (tag?.id === food.id) stacked.set(tag.key, (stacked.get(tag.key) || 0) + amount);
      }
    }
    for (const [key, amount] of stacked) {
      const predicate = key === 'geminicat:mill_food'
        ? 'PublicBukkitValues:{"geminicat:mill_food":"' + food.id + '"}'
        : key + ':"' + food.id + '"';
      bot.chat('/minecraft:clear ' + bot.username + ' minecraft:cooked_beef[minecraft:custom_data~{' + predicate + '}] ' + amount);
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
        const remoteRes = await deliverDirectWithConfirmation(owner.name, 'remote_fallback', received);
        if (!remoteRes.ok) {
          return remoteRes;
        }
        say?.(buildWarmGiftLine(food, { reason, buildingName }));
        recordFoodMemory(`给 ${remoteRes.recipient} 送了千年村庄特色料理「${food.zhName}」(${reason})`);
        return remoteRes;
      }
    }

    try {
      await bot.equip(foodItem, 'hand');
    } catch {
      // 即使 equip 中途失败，也以背包同步后的槽位为准。
    }
    const first = addedSlots[0];
    const items = bot.inventory.items();
    const heldSlot = bot.heldItem?.slot ?? (36 + bot.quickBarSlot);
    const matches = items.filter(it => computeItemSignature(it) === first.signature);
    const moved = matches.find(it => it.slot === first.slot && it.count > first.prevCount)
      ?? matches.find(it => it.slot === heldSlot)
      ?? matches.find(it => preInventory.get(it.slot)?.signature !== first.signature && !addedSlots.some(e => e.slot === it.slot));
    if (moved) first.slot = moved.slot;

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
      const remoteRes = await deliverDirectWithConfirmation(owner.name, 'remote_fallback', received);
      if (!remoteRes.ok) {
        return remoteRes;
      }
      say?.(buildWarmGiftLine(food, { reason, buildingName }));
      recordFoodMemory(`给 ${remoteRes.recipient} 送了千年村庄特色料理「${food.zhName}」(${reason})`);
      return remoteRes;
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

    // 车万女仆式 10 秒双手捧食互动窗口：记录预期收件人与截止时间，等待目标玩家右键领取，超时则温柔抛丢到地上
    const safeOfferMs = Math.max(200, Number(offerDurationMs) || 10000);
    const offerTicks = Math.max(20, Math.round(safeOfferMs / 50));
    let claimResult = { claimed: false, claimerName: '', reason: 'timeout' };
    let pendingOffer = null;
    try {
      const offerStartedAt = Date.now();
      const offerDeadline = offerStartedAt + safeOfferMs;
      const claimPromise = new Promise((resolve) => {
        pendingOffer = {
          offerId: ++foodOfferSeq,
          intendedRecipient: owner.name,
          foodId: food.id,
          foodName: food.zhName,
          count: received,
          startedAt: offerStartedAt,
          expiresAt: offerDeadline,
          settled: false,
          resolve,
        };
        if (activeFoodOffer && !activeFoodOffer.settled) {
          activeFoodOffer.settled = true;
          activeFoodOffer.resolve({ claimed: false, reason: 'superseded', claimerName: '' });
        }
        activeFoodOffer = pendingOffer;
      });

      bodyLanguage?.trigger?.('offer_food', { force: true, durationTicks: offerTicks, recipient: owner.name });
      say?.(`${buildWarmGiftLine(food, { reason, buildingName })}（右键猫猫就能直接接走哦~）`);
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

        if (pendingOffer.settled) break;

        const stepMs = Math.min(400, remainingMs);
        let timer = null;
        let onAbort = null;
        await Promise.race([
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
      }
      if (pendingOffer.settled) claimResult = await claimPromise;
    } finally {
      if (!activeFoodOffer || activeFoodOffer === pendingOffer) bodyLanguage?.closeFoodOffer?.();
      if (pendingOffer) {
        if (!pendingOffer.settled) {
          pendingOffer.settled = true;
          pendingOffer.resolve({
            claimed: false,
            reason: signal?.aborted ? 'aborted' : 'timeout',
            claimerName: '',
          });
        }
        if (activeFoodOffer === pendingOffer) {
          activeFoodOffer = null;
        }
      }
    }

    checkAborted(signal);
    if (claimResult.reason === 'superseded') return { ok: false, reason: 'superseded' };
    if (claimResult.claimed) {
      const claimer = claimResult.claimerName || owner.name;
      const claimDelivery = await deliverDirectWithConfirmation(
        claimer,
        teleported ? 'tp_claimed_back' : 'claimed_by_right_click',
        received
      );

      if (!claimDelivery.ok) {
        bodyLanguage?.trigger?.('shake', { force: true });
        return {
          ...claimDelivery,
          teleported,
          returnedBack,
        };
      }
      bodyLanguage?.trigger?.('happy', { force: true });
      say?.(`嘿嘿，被${claimDelivery.recipient}亲手接走啦~ 趁热享用「${food.zhName}」喵 ♡`);
      recordFoodMemory(`亲手双手奉上「${food.zhName}」×${received}，被 ${claimDelivery.recipient} 右键领走`);

      if (teleported) {
        const claimedWaitMs = Math.min(waitAfterGiftMs, 2500);
        console.log(
          `[MillenaireFoods] 「${food.zhName}」已被 ${claimDelivery.recipient} 右键领取，等待 ${Math.round(claimedWaitMs / 1000)} 秒后 /back 返回原位...`
        );
        await sleepWithAbort(claimedWaitMs, signal);
        await backMacro(bot);
        returnedBack = true;
      }

      return {
        ...claimDelivery,
        teleported,
        returnedBack: teleported,
      };
    }

    // 10秒内未右键领取 -> 先确认收件人仍在线且在附近，避免向离线/已远离玩家的空地抛丢并谎报成功
    const freshTarget = getOwnerTargetFresh();
    if (!freshTarget.online) {
      return {
        ok: false,
        confirmed: false,
        commandSubmitted: false,
        reason: 'recipient_offline',
        recipient: owner.name,
        error: `收件人 ${owner.name} 在投喂窗口结束前已离线`,
        food,
        count,
        teleported,
        returnedBack,
      };
    }
    if (getOwnerDist() > 6) {
      const remoteRes = await deliverDirectWithConfirmation(owner.name, 'remote_fallback', received);
      if (!remoteRes.ok) {
        return { ...remoteRes, teleported, returnedBack };
      }
      recordFoodMemory(`给 ${remoteRes.recipient} 送了千年村庄特色料理「${food.zhName}」(${reason})`);
      return { ...remoteRes, teleported, returnedBack };
    }

    // 仅丢出本次新增的精确槽位与数量（绝不误丢背包里原有的其它食物）
    try {
      for (const { live, amount } of liveGift()) {
        checkAborted(signal);
        if (amount === live.count) {
          await bot.tossStack(live);
          tossedCount += amount;
        } else {
          // Mineflayer 的 toss(type) 可能选中普通牛排。使用指定槽位的单件丢弃操作。
          for (let i = 0; i < amount; i++) {
            await bot.clickWindow(live.slot, 0, 4);
            tossedCount++;
          }
        }
      }
    } catch (err) {
      checkAborted(signal);
      return { ok: false, confirmed: false, reason: 'toss_failed', error: err.message, count: tossedCount, food, recipient: owner.name };
    }
    if (tossedCount !== received) {
      return { ok: false, confirmed: false, reason: 'food_missing', count: tossedCount, food, recipient: owner.name };
    }
    bodyLanguage?.trigger?.('offer', { force: true });

    recordFoodMemory(`亲手向 ${owner.name} 投喂了「${food.zhName}」×${tossedCount}`);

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
      confirmed: true,
      recipient: owner.name,
      food,
      count: tossedCount,
      deliveredMode: teleported ? 'tp_tossed_back' : 'tossed',
      teleported,
      returnedBack: teleported,
    };
  } finally {
    if (tossedCount < received && !bot._client?.ended) clearDuplicateBotFood();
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
