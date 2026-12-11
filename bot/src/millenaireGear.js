/**
 * 千年村庄多文明专属武器、工具与 3D 盔甲快捷发放/换装模块
 * 桥接 Paper 插件 /millgear 指令，解锁全部 49 件文化装备与 7 套 3D 盔甲。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { equipBestArmor, equipBestWeapon, sleepWithAbort } from './macros.js';
import { ensureCommandFeedbackDisabled } from './opKitManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GEAR_REGISTRY_PATH = path.resolve(__dirname, '..', 'blueprints', 'millenaire_gear_registry.json');

let cachedRegistry = null;

function loadGearRegistry() {
  if (cachedRegistry) return cachedRegistry;
  try {
    if (fs.existsSync(GEAR_REGISTRY_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(GEAR_REGISTRY_PATH, 'utf-8'));
      if (parsed && Array.isArray(parsed.items)) {
        cachedRegistry = {
          items: parsed.items,
          equipmentSets: Array.isArray(parsed.equipmentSets) ? parsed.equipmentSets : [],
        };
        return cachedRegistry;
      }
    }
  } catch (err) {
    console.warn('[MillenaireGear] 加载装备目录失败:', err.message);
  }
  cachedRegistry = { items: [], equipmentSets: [] };
  return cachedRegistry;
}

export function getGearCatalog() {
  return [...loadGearRegistry().items];
}

export function getArmorSetsCatalog() {
  return [...loadGearRegistry().equipmentSets];
}

const GEAR_KEYWORD_MATCHERS = [
  // 7 套 3D 盔甲套装优先匹配
  { pattern: /(诺曼|骑士).*(甲|盔甲|套|装备)|norman.*(armor|set)/i, arg: 'norman', label: '诺曼骑士锁甲套装', isSet: true },
  { pattern: /(拜占庭|东罗马).*(甲|盔甲|套|装备)|byzantine.*(armor|set)/i, arg: 'byzantine', label: '拜占庭重骑鳞甲套装', isSet: true },
  { pattern: /(红|赤|朱).*(武士|大铠|铠甲|盔甲|甲)|武士红甲|japanese_red/i, arg: 'japanese_red', label: '和风红大铠套装', isSet: true },
  { pattern: /(蓝|青|苍).*(武士|大铠|铠甲|盔甲|甲)|武士蓝甲|japanese_blue/i, arg: 'japanese_blue', label: '和风青大铠套装', isSet: true },
  { pattern: /(卫队|守卫|御林).*(武士|大铠|甲|盔甲)|武士卫队甲|japanese_guard/i, arg: 'japanese_guard', label: '和风卫队铠甲套装', isSet: true },
  { pattern: /(和风|日本|武士).*(甲|盔甲|大铠|套)|samurai.*armor/i, arg: 'japanese_red', label: '和风红大铠套装', isSet: true },
  { pattern: /(因纽特|极地|毛皮|皮草).*(甲|盔甲|套|衣)|fur.*(armor|set)/i, arg: 'fur', label: '因纽特极地毛皮套装', isSet: true },
  { pattern: /(塞尔柱|突厥|土耳其).*(甲|盔甲|套|装备)|seljuk.*(armor|set)/i, arg: 'seljuk', label: '塞尔柱重装鳞甲套装', isSet: true },
  // 招牌武器与工具
  { pattern: /(诺曼|骑士).*(阔剑|长剑|大剑|剑)|norman_sword/i, arg: 'norman_sword', label: '诺曼骑士阔剑', isSet: false },
  { pattern: /(太刀|武士刀|和风.*刀|tachi)/i, arg: 'japanese_tachi', label: '和风太刀', isSet: false },
  { pattern: /(和风.*弓|长弓|和弓|yumi)/i, arg: 'japanese_yumi', label: '和风大弓', isSet: false },
  { pattern: /(因纽特.*弓|极地.*弓|inuit_bow)/i, arg: 'inuit_bow', label: '因纽特猎弓', isSet: false },
  { pattern: /(塞尔柱.*弓|复合弓|seljuk_bow)/i, arg: 'seljuk_bow', label: '塞尔柱复合弓', isSet: false },
  { pattern: /(鱼叉|三叉戟|inuit_trident)/i, arg: 'inuit_trident', label: '因纽特极地鱼叉', isSet: false },
  { pattern: /(拜占庭.*锤|战锤|权杖|byzantine_mace)/i, arg: 'byzantine_mace', label: '拜占庭重战锤', isSet: false },
  { pattern: /(玛雅.*锤|黑曜石.*锤|mayan_mace)/i, arg: 'mayan_mace', label: '玛雅黑曜石战锤', isSet: false },
  { pattern: /(弯刀|塞尔柱.*刀|scimitar)/i, arg: 'seljuk_scimitar', label: '塞尔柱弯刀', isSet: false },
];

/** 将中英文自然语言或 ID 解析为 /millgear 可用的参数与中文展示名 */
export function matchGearByQuery(query = '') {
  const { items, equipmentSets } = loadGearRegistry();
  const q = String(query || '').trim();
  const qLower = q.toLowerCase();

  if (!q || qLower === 'random' || qLower === '随机') {
    if (!items.length) return { arg: 'random', label: '随机千年装备', isSet: false };
    const picked = items[Math.floor(Math.random() * items.length)];
    return { arg: picked.id, label: picked.zhName || picked.id, isSet: false, item: picked };
  }

  // 1. 精确匹配单件装备 ID
  const exactItem = items.find((it) => it.id.toLowerCase() === qLower);
  if (exactItem) {
    return { arg: exactItem.id, label: exactItem.zhName || exactItem.id, isSet: false, item: exactItem };
  }

  // 2. 精确匹配 3D 盔甲套装 ID
  const exactSet = equipmentSets.find((s) => s.id.toLowerCase() === qLower);
  if (exactSet) {
    return { arg: exactSet.id, label: exactSet.zhName || `${exactSet.id} 盔甲套装`, isSet: true, set: exactSet };
  }

  // 3. 关键词规则匹配
  for (const rule of GEAR_KEYWORD_MATCHERS) {
    if (rule.pattern.test(q)) {
      return { arg: rule.arg, label: rule.label, isSet: rule.isSet };
    }
  }

  // 4. 模糊匹配装备中文名或套装中文名
  const zhSet = equipmentSets.find((s) => s.zhName && (s.zhName.includes(q) || q.includes(s.zhName)));
  if (zhSet) {
    return { arg: zhSet.id, label: zhSet.zhName, isSet: true, set: zhSet };
  }
  const zhItem = items.find(
    (it) => (it.zhName && (it.zhName.includes(q) || q.includes(it.zhName))) || it.id.toLowerCase().includes(qLower)
  );
  if (zhItem) {
    return { arg: zhItem.id, label: zhItem.zhName || zhItem.id, isSet: false, item: zhItem };
  }

  // 5. 文明整套匹配
  const cultureMatch = items.find((it) => String(it.culture || '').toLowerCase() === qLower);
  if (cultureMatch) {
    return { arg: cultureMatch.culture, label: `${cultureMatch.culture} 文明系列装备`, isSet: true };
  }

  return null;
}

function checkAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('Gear gift aborted');
    err.name = 'AbortError';
    throw err;
  }
}

/**
 * 发放千年村庄专属装备/3D 盔甲给主人或猫猫自己（给猫猫自己时自动穿戴并切武器）
 */
export async function giftMillenaireGear(
  bot,
  { query = '', targetName = '', forBot = false, count = 1, say, bodyLanguage, structuredMemory, signal } = {}
) {
  checkAborted(signal);
  if (!bot?.entity || !bot.username) {
    return { ok: false, reason: 'bot_not_spawned' };
  }

  const matched = matchGearByQuery(query);
  if (!matched) {
    return { ok: false, reason: 'unknown_gear', query };
  }

  const recipient = forBot ? bot.username : String(targetName || '').trim();
  if (!recipient) {
    return { ok: false, reason: 'missing_target' };
  }

  const qty = Math.max(1, Math.min(4, Number(count || 1) || 1));
  ensureCommandFeedbackDisabled(bot);
  bot.chat(`/millgear ${recipient} ${matched.arg} ${qty}`);

  if (forBot) {
    await sleepWithAbort(550, signal);
    checkAborted(signal);
    await equipBestArmor(bot).catch(() => {});
    await equipBestWeapon(bot).catch(() => {});
    bodyLanguage?.trigger?.('celebrate');
    say?.(`噔噔~ 猫猫换上千年村庄「${matched.label}」啦！战斗力和颜值双双拉满喵~`);
    structuredMemory?.addEpisode?.(`换上了千年村庄「${matched.label}」`, {
      title: '千年换装',
      mood: 'happy',
      persistToLongTerm: false,
    });
  } else {
    bodyLanguage?.trigger?.('offer');
    say?.(`已从千年村庄军械库取出「${matched.label}」发到 ${recipient} 背包里啦，快试穿看看喵~`);
    structuredMemory?.addEpisode?.(`给 ${recipient} 发放了千年村庄「${matched.label}」`, {
      title: '装备赠礼',
      mood: 'happy',
      persistToLongTerm: false,
    });
  }

  return {
    ok: true,
    recipient,
    forBot: Boolean(forBot),
    gearArg: matched.arg,
    label: matched.label,
    isSet: Boolean(matched.isSet),
    count: qty,
  };
}
