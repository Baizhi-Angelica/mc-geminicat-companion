/**
 * 千年村庄多文明专属武器、工具与 3D 盔甲快捷发放/换装模块
 * 桥接 Paper 插件 /millgear 指令，解锁全部 49 件文化装备与 7 套 3D 盔甲。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sleepWithAbort } from './macros.js';
import { isInNether } from './netherSurvival.js';
import { isEntityGliding } from './elytraFlight.js';
import { extractMillItemTag } from './millenaireItemTag.js';
import { ensureCommandFeedbackDisabled } from './opKitManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GEAR_REGISTRY_PATHS = [
  path.resolve(__dirname, '..', 'blueprints', 'millenaire_gear_registry.json'),
  path.resolve(__dirname, '..', '..', 'paper_plugin_wand', 'src', 'main', 'resources', 'millenaire_gear_registry.json'),
];

const ARMOR_SET_LABELS = Object.freeze({
  norman: '诺曼骑士锁甲套装',
  byzantine: '拜占庭重骑鳞甲套装',
  japanese_red: '和风朱红大铠套装',
  japanese_blue: '和风绀青大铠套装',
  japanese_guard: '和风守卫铠甲套装',
  fur: '因纽特极地毛皮套装',
  seljuk: '塞尔柱重装鳞甲套装',
});

const CULTURE_LABELS = Object.freeze({
  norman: '诺曼文明全套装备',
  byzantines: '拜占庭文明全套装备',
  japanese: '和风文明全套装备',
  mayan: '玛雅文明全套装备',
  inuit: '因纽特文明全套装备',
  seljuk: '塞尔柱文明全套装备',
});

// 兼容历史别名 -> 插件注册表精确 ID
const LEGACY_ID_ALIASES = Object.freeze({
  japanese_yumi: 'yumibow',
  inuit_bow: 'inuitbow',
  inuit_trident: 'inuittrident',
  japanese_red_helmet: 'japaneseredhelmet',
  japanese_red_plate: 'japaneseredplate',
  japanese_red_chestplate: 'japaneseredplate',
  japanese_red_legs: 'japaneseredlegs',
  japanese_red_leggings: 'japaneseredlegs',
  japanese_red_boots: 'japaneseredboots',
  japanese_blue_helmet: 'japanesebluehelmet',
  japanese_blue_plate: 'japaneseblueplate',
  japanese_blue_chestplate: 'japaneseblueplate',
  japanese_blue_legs: 'japanesebluelegs',
  japanese_blue_leggings: 'japanesebluelegs',
  japanese_blue_boots: 'japaneseblueboots',
  japanese_guard_helmet: 'japaneseguardhelmet',
  japanese_guard_plate: 'japaneseguardplate',
  japanese_guard_chestplate: 'japaneseguardplate',
  japanese_guard_legs: 'japaneseguardlegs',
  japanese_guard_leggings: 'japaneseguardlegs',
  japanese_guard_boots: 'japaneseguardboots',
  fur_helmet: 'furhelmet',
  fur_plate: 'furplate',
  fur_chestplate: 'furplate',
  fur_legs: 'furlegs',
  fur_leggings: 'furlegs',
  fur_boots: 'furboots',
});

const ARMOR_SLOT_WORDS_RE = /(头盔|铁盔|风帽|兜帽|阵笠|兜|胸甲|胸铠|胸胴|腹卷|大衣|胴|护腿|皮裤|佩楯|战靴|皮靴|雪地靴|足袋|靴|helmet|chestplate|plate|leggings|legs|boots)/i;
const EXPLICIT_FULL_SET_RE = /(全套|整套|系列|文明|套装|装备|套|all|full\s*set|culture)/i;

// 7 套 3D 盔甲套装规则（仅在未指定具体单件部位时命中）
const ARMOR_SET_RULES = [
  { pattern: /(诺曼|骑士).*(盔甲|锁甲|甲|套)|norman[\s_-]*(armor|set)/i, arg: 'norman' },
  { pattern: /(拜占庭|东罗马).*(盔甲|鳞甲|札甲|甲|套)|byzantine[\s_-]*(armor|set)/i, arg: 'byzantine' },
  { pattern: /(红|赤|朱).*(武士|大铠|铠甲|盔甲|甲)|武士红甲|朱红大铠|japanese[\s_-]*red/i, arg: 'japanese_red' },
  { pattern: /(蓝|青|苍|绀).*(武士|大铠|铠甲|盔甲|甲)|武士蓝甲|绀青大铠|japanese[\s_-]*blue/i, arg: 'japanese_blue' },
  { pattern: /(卫队|守卫|御林).*(武士|大铠|铠甲|盔甲|甲)|武士卫队甲|和风守卫甲|japanese[\s_-]*guard/i, arg: 'japanese_guard' },
  { pattern: /(因纽特|极地|毛皮|皮草|兽皮).*(盔甲|甲|套|衣)|fur[\s_-]*(armor|set)/i, arg: 'fur' },
  { pattern: /(塞尔柱|突厥|土耳其).*(盔甲|鳞甲|锁甲|甲|套)|seljuk[\s_-]*(armor|set)/i, arg: 'seljuk' },
];

// 明确指定文明全套的规则（如 "拜占庭全套"、"诺曼文明全套"、"一套玛雅全套"）
const CULTURE_SET_RULES = [
  { pattern: /^(?:一套|整套|全套)?\s*(诺曼|norman)(?:[\s_-]*(?:文明|全套|整套|系列|全系列|套装|装备))+$/i, culture: 'norman', requireSetWord: true },
  { pattern: /^(?:一套|整套|全套)?\s*(拜占庭|东罗马|byzantines?)(?:[\s_-]*(?:文明|全套|整套|系列|全系列|套装|装备))+$/i, culture: 'byzantines', requireSetWord: true },
  { pattern: /^(?:一套|整套|全套)?\s*(和风|日本|武士|japanese)(?:[\s_-]*(?:文明|全套|整套|系列|全系列|套装|装备))+$/i, culture: 'japanese', requireSetWord: true },
  { pattern: /^(?:一套|整套|全套)?\s*(玛雅|mayan)(?:[\s_-]*(?:文明|全套|整套|系列|全系列|套装|装备))+$/i, culture: 'mayan', requireSetWord: true },
  { pattern: /^(?:一套|整套|全套)?\s*(因纽特|极地|inuit)(?:[\s_-]*(?:文明|全套|整套|系列|全系列|套装|装备))+$/i, culture: 'inuit', requireSetWord: true },
  { pattern: /^(?:一套|整套|全套)?\s*(塞尔柱|突厥|土耳其|seljuk)(?:[\s_-]*(?:文明|全套|整套|系列|全系列|套装|装备))+$/i, culture: 'seljuk', requireSetWord: true },
];

// 明确无歧义的单件招牌武器/工具关键词规则（全部使用插件注册表精确 ID）
const SPECIFIC_ITEM_RULES = [
  { pattern: /(诺曼|骑士).*(阔剑|长剑|大剑|剑)|阔剑/i, id: 'norman_sword' },
  { pattern: /(太刀|武士刀|和风.*刀|tachi)/i, id: 'japanese_tachi' },
  { pattern: /(和风.*弓|长和弓|长弓|和弓|yumibow|yumi)/i, id: 'yumibow' },
  { pattern: /(因纽特.*弓|极地.*弓|骨角弓|inuit[\s_-]*bow)/i, id: 'inuitbow' },
  { pattern: /(塞尔柱.*弓|反曲.*弓|复合弓|seljuk[\s_-]*bow)/i, id: 'seljuk_bow' },
  { pattern: /(鱼叉|三叉戟|inuit[\s_-]*trident)/i, id: 'inuittrident' },
  { pattern: /(拜占庭|东罗马).*(战锤|钉头锤|锤)|钉头战锤|byzantine[\s_-]*mace/i, id: 'byzantine_mace' },
  { pattern: /(玛雅|黑曜石).*(战棍|战锤|锤)|战棍|mayan[\s_-]*mace/i, id: 'mayan_mace' },
  { pattern: /(弯刀|大马士革|塞尔柱.*刀|scimitar)/i, id: 'seljuk_scimitar' },
];

// 未指明具体套装的和风盔甲查询（存在红/青/守卫 3 套，属于歧义，禁止盲猜）
const AMBIGUOUS_JAPANESE_ARMOR_RE = /^(?:和风|日本|武士)(?:大铠|铠甲|盔甲|甲|套装|护甲)$|^samurai[\s_-]*(?:armor|set)$|^大铠$/i;

let cachedRegistry = null;

function loadGearRegistry() {
  if (cachedRegistry) return cachedRegistry;
  for (const regPath of GEAR_REGISTRY_PATHS) {
    try {
      if (fs.existsSync(regPath)) {
        const parsed = JSON.parse(fs.readFileSync(regPath, 'utf-8'));
        if (parsed && Array.isArray(parsed.items)) {
          const items = parsed.items;
          const equipmentSets = Array.isArray(parsed.equipmentSets) ? parsed.equipmentSets : [];
          const itemsById = new Map();
          const setsById = new Map();
          const culturesSet = new Set();
          for (const it of items) {
            if (it?.id) itemsById.set(String(it.id).toLowerCase(), it);
            if (it?.culture) culturesSet.add(String(it.culture).toLowerCase());
          }
          for (const s of equipmentSets) {
            if (s?.id) setsById.set(String(s.id).toLowerCase(), s);
          }
          cachedRegistry = {
            items,
            equipmentSets,
            itemsById,
            setsById,
            cultures: [...culturesSet],
          };
          return cachedRegistry;
        }
      }
    } catch (err) {
      console.warn('[MillenaireGear] 加载装备目录失败:', err.message);
    }
  }
  cachedRegistry = { items: [], equipmentSets: [], itemsById: new Map(), setsById: new Map(), cultures: [] };
  return cachedRegistry;
}

export function getGearCatalog() {
  return [...loadGearRegistry().items];
}

export function getArmorSetsCatalog() {
  return [...loadGearRegistry().equipmentSets];
}

function stripMcFormatting(text) {
  return String(text || '').replace(/§[0-9a-fk-or]/gi, '').trim();
}

function formatCandidate(entry) {
  if (entry.kind === 'armor_set') {
    return {
      arg: entry.id,
      label: ARMOR_SET_LABELS[entry.id] || `${entry.id} 盔甲套装`,
      isSet: true,
      matchKind: 'armor_set',
    };
  }
  if (entry.kind === 'culture_set') {
    return {
      arg: 'culture:' + entry.id,
      label: CULTURE_LABELS[entry.id] || `${entry.id} 文明全套装备`,
      isSet: true,
      matchKind: 'culture_set',
    };
  }
  return {
    arg: entry.id,
    label: entry.zhName || entry.id,
    culture: entry.culture || '',
    category: entry.category || '',
    isSet: false,
    matchKind: 'item',
  };
}

function buildAmbiguousResult(query, candidates) {
  const unique = [];
  const seen = new Set();
  for (const c of candidates) {
    const key = String(c.arg || c.id || '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(c.arg ? c : formatCandidate(c));
  }
  const preview = unique.slice(0, 5).map((c) => c.label).join(' / ');
  return {
    ok: false,
    status: 'ambiguous',
    ambiguous: true,
    arg: null,
    query,
    candidates: unique,
    message: `「${query}」匹配到多个装备或套装（${preview}${unique.length > 5 ? ' 等' : ''}），请指明具体名称、文明或套装喵~`,
  };
}

/**
 * 将中英文自然语言或 ID 解析为结构化结果（100% 对齐插件注册表）：
 * - { ok: true, status: 'matched', arg, label, isSet, matchKind, item?, set?, culture? }
 * - { ok: false, status: 'ambiguous', ambiguous: true, arg: null, query, candidates, message }
 * - { ok: false, status: 'not_found', arg: null, query, message }
 */
export function resolveGearQuery(query = '') {
  const { items, itemsById, setsById, cultures } = loadGearRegistry();
  const q = String(query || '').trim().replace(/(?:文明)?合集$/, '文明');
  const qLower = q.toLowerCase();
  const qCompact = qLower.replace(/[\s_-]+/g, '');

  if (!q || qLower === 'random' || qLower === '随机') {
    if (!items.length) {
      return {
        ok: true,
        status: 'matched',
        arg: 'random',
        label: '随机千年装备',
        isSet: false,
        matchKind: 'random',
      };
    }
    const picked = items[Math.floor(Math.random() * items.length)];
    return {
      ok: true,
      status: 'matched',
      arg: picked.id,
      label: picked.zhName || picked.id,
      isSet: false,
      matchKind: 'random',
      item: picked,
    };
  }

  // 1. 精确匹配单件装备 ID（含兼容别名）
  const canonicalAlias = LEGACY_ID_ALIASES[qLower] || null;
  const exactItem = itemsById.get(qLower) || (canonicalAlias ? itemsById.get(canonicalAlias) : null);
  if (exactItem) {
    return {
      ok: true,
      status: 'matched',
      arg: exactItem.id,
      label: exactItem.zhName || exactItem.id,
      isSet: false,
      matchKind: 'item',
      item: exactItem,
    };
  }

  // 2. 精确匹配单件装备中文名（忽略中点与空白）
  const qZhCompact = q.replace(/[·・\s]/g, '');
  const exactZhItem = items.find(
    (it) => it.zhName && (it.zhName === q || it.zhName.replace(/[·・\s]/g, '') === qZhCompact)
  );
  if (exactZhItem) {
    return {
      ok: true,
      status: 'matched',
      arg: exactZhItem.id,
      label: exactZhItem.zhName,
      isSet: false,
      matchKind: 'item',
      item: exactZhItem,
    };
  }

  // 3. 精确匹配 3D 盔甲套装 ID（如 norman / byzantine / japanese_red / fur / seljuk）
  const exactSet = setsById.get(qLower);
  if (exactSet) {
    return {
      ok: true,
      status: 'matched',
      arg: exactSet.id,
      label: ARMOR_SET_LABELS[exactSet.id] || `${exactSet.id} 盔甲套装`,
      isSet: true,
      matchKind: 'armor_set',
      set: exactSet,
    };
  }

  // 4. 精确匹配文明 ID（如 byzantines / japanese / mayan / inuit / norman / seljuk）
  const culture = qLower.replace(/^culture:/, '');
  if (cultures.includes(culture)) {
    return {
      ok: true, status: 'matched', arg: 'culture:' + culture,
      label: CULTURE_LABELS[culture] || `${culture} 文明全套装备`,
      isSet: true, matchKind: 'culture_set', culture,
    };
  }

  // 5. 未指明颜色/款式的和风盔甲查询 -> 显式返回歧义，避免盲猜 japanese_red
  if (AMBIGUOUS_JAPANESE_ARMOR_RE.test(q)) {
    const jpSets = ['japanese_red', 'japanese_blue', 'japanese_guard']
      .filter((id) => setsById.has(id))
      .map((id) => formatCandidate({ kind: 'armor_set', id }));
    if (jpSets.length > 1) {
      return buildAmbiguousResult(q, jpSets);
    }
  }

  // 6. 明确的文明全套中文查询（如 "拜占庭全套"、"和风文明"、"玛雅全套"）
  for (const rule of CULTURE_SET_RULES) {
    if (rule.pattern.test(q) && EXPLICIT_FULL_SET_RE.test(q) && cultures.includes(rule.culture)) {
      return {
        ok: true,
        status: 'matched',
        arg: 'culture:' + rule.culture,
        label: CULTURE_LABELS[rule.culture] || `${rule.culture} 文明全套装备`,
        isSet: true,
        matchKind: 'culture_set',
        culture: rule.culture,
      };
    }
  }

  // 7. 明确的 3D 盔甲套装中文查询（仅当未指定头盔/胸甲/护腿/战靴等单件部位时）
  if (!ARMOR_SLOT_WORDS_RE.test(q)) {
    for (const rule of ARMOR_SET_RULES) {
      if (rule.pattern.test(q) && setsById.has(rule.arg)) {
        const setObj = setsById.get(rule.arg);
        return {
          ok: true,
          status: 'matched',
          arg: setObj.id,
          label: ARMOR_SET_LABELS[setObj.id] || `${setObj.id} 盔甲套装`,
          isSet: true,
          matchKind: 'armor_set',
          set: setObj,
        };
      }
    }
  }

  // 8. 明确无歧义的单件武器/工具关键词匹配（强校验 ID 存在于注册表）
  for (const rule of SPECIFIC_ITEM_RULES) {
    if (rule.pattern.test(q)) {
      const targetItem = itemsById.get(rule.id);
      if (targetItem) {
        return {
          ok: true,
          status: 'matched',
          arg: targetItem.id,
          label: targetItem.zhName || targetItem.id,
          isSet: false,
          matchKind: 'item',
          item: targetItem,
        };
      }
    }
  }

  // 9. 全量候选检索（中文名 / ID 子串），严格区分唯一命中 vs 多候选歧义
  const matchedItems = items.filter((it) => {
    const idLower = String(it.id || '').toLowerCase();
    const idCompact = idLower.replace(/_/g, '');
    const zh = String(it.zhName || '');
    const zhCompact = zh.replace(/[·・\s]/g, '');
    if (zh && (zh.includes(q) || zhCompact.includes(qZhCompact))) return true;
    if (qLower.length >= 2 && (idLower.includes(qLower) || idCompact.includes(qCompact))) return true;
    return false;
  });

  if (matchedItems.length === 1) {
    const single = matchedItems[0];
    return {
      ok: true,
      status: 'matched',
      arg: single.id,
      label: single.zhName || single.id,
      isSet: false,
      matchKind: 'item',
      item: single,
    };
  }
  if (matchedItems.length > 1) {
    return buildAmbiguousResult(q, matchedItems.map((it) => formatCandidate(it)));
  }

  // 10. 通用武器/工具泛称歧义提示（如 "战锤" / "弓" / "剑" 未命中子串但命中多个文化）
  if (/^(?:战锤|锤|mace)$/i.test(q)) {
    const maces = ['byzantine_mace', 'mayan_mace']
      .map((id) => itemsById.get(id))
      .filter(Boolean)
      .map((it) => formatCandidate(it));
    if (maces.length > 1) return buildAmbiguousResult(q, maces);
  }

  return {
    ok: false,
    status: 'not_found',
    arg: null,
    query: q,
    message: `未在千年装备目录中找到「${q}」`,
  };
}

/**
 * 兼容旧入口：
 * - 唯一匹配时返回 { ok: true, status: 'matched', arg, label, isSet, ... }
 * - 存在歧义时返回结构化歧义对象 { ok: false, status: 'ambiguous', ambiguous: true, arg: null, candidates, message }
 * - 未知物品返回 null（避免劫持无关聊天指令）
 */
export function matchGearByQuery(query = '') {
  const res = resolveGearQuery(query);
  if (res.status === 'not_found') return null;
  return res;
}

/**
 * 解析 Paper 插件 /millgear 返回的服务端聊天反馈
 */
export function parseMillGearServerMessage(rawText, { recipient = '', gearArg = '' } = {}) {
  const text = stripMcFormatting(rawText);
  if (!text) return null;

  const recipientLower = String(recipient || '').trim().toLowerCase();

  const failure = text.match(/\[MillGear\]\s*FAILED:\s*([\w-]+)/i);
  if (failure) {
    return { ok: false, confirmed: false, reason: failure[1], serverMessage: text };
  }
  const receipt = text.match(/\[MillGear\]\s*(OK(?:_DROPPED)?):\s*.+?\s*->\s*([^\s(（。!！]+)/i);
  if (receipt) {
    const target = receipt[2];
    if (recipientLower && target.toLowerCase() !== recipientLower) return null;
    const dropped = receipt[1].toUpperCase() === 'OK_DROPPED';
    return {
      ok: true, confirmed: true, recipient: target, dropped,
      reason: dropped ? 'dropped' : 'confirmed', serverMessage: text,
    };
  }

  // 成功：§6[千年装备] §a已发放 §e<zhName> §7x<count> §a给 <targetName>。
  // 或：  §6[千年装备] §a已发放 §e<gearArg> §a系列共 §e<n> §a件装备给 <targetName>。
  const successMatch = text.match(/\[千年装备\]\s*已发放\s+.+?\s*给\s+([^\s。!！]+)/i);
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

  if (/没有权限使用\s*\/millgear|you do not have permission|unknown command|未知命令|incomplete command/i.test(text)) {
    return { ok: false, confirmed: false, reason: 'permission_denied', serverMessage: text };
  }
  if (/找不到在线玩家/i.test(text)) {
    return { ok: false, confirmed: false, reason: 'recipient_offline', serverMessage: text };
  }
  if (/未知千年装备/i.test(text)) {
    return { ok: false, confirmed: false, reason: 'unknown_gear_rejected', serverMessage: text };
  }
  if (/千年装备目录未加载/i.test(text)) {
    return { ok: false, confirmed: false, reason: 'catalog_not_loaded', serverMessage: text };
  }
  if (/数量必须是|用法:\s*\/millgear/i.test(text)) {
    return { ok: false, confirmed: false, reason: 'command_rejected', serverMessage: text };
  }

  // 若服务端返回其他明确与该 gearArg 相关的拒绝信息
  if (gearArg && text.includes(gearArg) && /(?:失败|错误|未知|无效|拒绝)/i.test(text)) {
    return { ok: false, confirmed: false, reason: 'command_rejected', serverMessage: text };
  }
  return null;
}

function isRecipientOnline(bot, recipient, forBot = false) {
  const clean = String(recipient || '').trim();
  if (!clean) return false;
  if (forBot && bot?.username && clean.toLowerCase() === bot.username.toLowerCase()) {
    return Boolean(bot.entity);
  }
  const players = bot?.players;
  if (!players || typeof players !== 'object') return false;
  return Object.values(players).some(
    (p) => p && typeof p.username === 'string' && p.username.toLowerCase() === clean.toLowerCase()
  );
}

/**
 * 执行 /millgear 并等待服务端确认或错误回执，严格区分“指令已提交”与“实际发放确认”
 */
export async function executeMillGearCommand(
  bot,
  { recipient, gearArg, count = 1, forBot = false, timeoutMs = 2500, signal } = {}
) {
  checkAborted(signal);
  const cleanRecipient = String(recipient || '').trim();
  if (!cleanRecipient) {
    return {
      ok: false,
      confirmed: false,
      commandSubmitted: false,
      status: 'failed',
      reason: 'missing_target',
      error: '缺少目标玩家名称',
    };
  }
  if (!isRecipientOnline(bot, cleanRecipient, forBot)) {
    return {
      ok: false,
      confirmed: false,
      commandSubmitted: false,
      status: 'failed',
      reason: 'recipient_offline',
      recipient: cleanRecipient,
      error: `目标玩家 ${cleanRecipient} 当前不在线`,
    };
  }

  const qty = Math.max(1, Math.min(16, Number(count || 1) || 1));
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
      const err = new Error('Gear gift aborted');
      err.name = 'AbortError';
      reject(err);
    };

    const handleRawText = (rawText) => {
      const parsed = parseMillGearServerMessage(rawText, { recipient: cleanRecipient, gearArg });
      if (!parsed) return;
      if (parsed.ok) {
        finish({
          ok: true,
          confirmed: true,
          commandSubmitted: true,
          status: parsed.dropped ? 'dropped' : 'delivered',
          dropped: Boolean(parsed.dropped),
          reason: parsed.reason,
          recipient: parsed.recipient || cleanRecipient,
          serverMessage: parsed.serverMessage,
        });
      } else {
        finish({
          ok: false,
          confirmed: false,
          commandSubmitted: true,
          status: 'rejected',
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
        status: 'unconfirmed_timeout',
        reason: 'delivery_timeout',
        recipient: cleanRecipient,
        error: `已提交 /millgear 指令，但 ${waitMs}ms 内未收到服务端发放确认`,
      });
    }, waitMs);

    try {
      ensureCommandFeedbackDisabled(bot);
      bot.chat(`/millgear ${cleanRecipient} ${gearArg} ${qty}`);
    } catch (err) {
      finish({
        ok: false,
        confirmed: false,
        commandSubmitted: false,
        status: 'failed',
        reason: 'chat_send_failed',
        recipient: cleanRecipient,
        error: err?.message || '发送 /millgear 指令失败',
      });
    }
  });
}

const ARMOR_DESTINATIONS = {
  HEAD: ['head', 5], CHEST: ['torso', 6], LEGS: ['legs', 7], FEET: ['feet', 8],
};

function gearId(item) {
  return extractMillItemTag(item, ['geminicat:mill_gear'])?.id;
}

export async function equipRequestedGear(bot, resolved, { signal, isFlying } = {}) {
  const pieces = resolved.matchKind === 'armor_set'
    ? getGearCatalog().filter(item => item.equipmentAsset === resolved.arg)
    : [resolved.item];
  const protectedSlots = [];
  const requested = [];
  for (const piece of pieces) {
    checkAborted(signal);
    const [dest, slot] = ARMOR_DESTINATIONS[piece.slot] || ['hand', null];
    const worn = () => slot == null ? bot.heldItem : bot.inventory.slots[slot];
    const matches = () => gearId(worn()) === piece.id;
    requested.push({ id: piece.id, matches });
    if (matches()) continue;
    if (slot && isInNether(bot) && worn()?.name?.startsWith('golden_')) {
      protectedSlots.push('下界金装');
      continue;
    }
    if (dest === 'torso' && worn()?.name === 'elytra' &&
        (isFlying?.() || isEntityGliding(bot) || bot.entity?.onGround === false)) {
      protectedSlots.push('飞行鞘翅');
      continue;
    }
    const candidate = bot.inventory.items().find(item => gearId(item) === piece.id);
    if (candidate) await bot.equip(candidate, dest).catch(() => {}); // 以最终槽位为准
  }
  const missing = requested.filter(req => !req.matches()).map(req => req.id);
  const total = resolved.matchKind === 'armor_set' ? 4 : 1;
  const equipped = requested.length - missing.length;
  return { complete: equipped === total, equipped, total, missing, protectedSlots: [...new Set(protectedSlots)] };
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
  {
    query = '',
    targetName = '',
    isFlying,
    forBot = false,
    count = 1,
    timeoutMs = 2500,
    say,
    bodyLanguage,
    structuredMemory,
    signal,
  } = {}
) {
  checkAborted(signal);
  if (!bot?.entity || !bot.username) {
    return {
      ok: false,
      confirmed: false,
      commandSubmitted: false,
      status: 'failed',
      reason: 'bot_not_spawned',
    };
  }

  const resolved = resolveGearQuery(query);
  if (resolved.status === 'ambiguous') {
    return {
      ok: false,
      confirmed: false,
      commandSubmitted: false,
      status: 'ambiguous',
      ambiguous: true,
      reason: 'ambiguous_gear',
      query,
      candidates: resolved.candidates,
      error: resolved.message,
    };
  }
  if (resolved.status !== 'matched' || !resolved.arg) {
    return {
      ok: false,
      confirmed: false,
      commandSubmitted: false,
      status: 'not_found',
      reason: 'unknown_gear',
      query,
      error: resolved.message,
    };
  }

  const recipient = forBot ? bot.username : String(targetName || '').trim();
  if (!recipient) {
    return {
      ok: false,
      confirmed: false,
      commandSubmitted: false,
      status: 'failed',
      reason: 'missing_target',
      error: '缺少目标玩家名称',
    };
  }

  const qty = Math.max(1, Math.min(4, Number(count || 1) || 1));
  const execRes = await executeMillGearCommand(bot, {
    recipient,
    gearArg: resolved.arg,
    count: qty,
    forBot: Boolean(forBot),
    timeoutMs,
    signal,
  });

  if (!execRes.ok || !execRes.confirmed) {
    return {
      ok: false,
      confirmed: false,
      commandSubmitted: Boolean(execRes.commandSubmitted),
      status: execRes.status || 'failed',
      reason: execRes.reason || 'delivery_failed',
      error: execRes.error || '装备发放未确认',
      serverMessage: execRes.serverMessage || null,
      recipient,
      forBot: Boolean(forBot),
      gearArg: resolved.arg,
      label: resolved.label,
      isSet: Boolean(resolved.isSet),
      count: qty,
    };
  }

  let outfit = null;
  let message = execRes.dropped
    ? '「' + resolved.label + '」发到 ' + recipient + ' 啦，背包放不下的装备掉在脚边了，记得捡起来喵~'
    : '「' + resolved.label + '」已放入 ' + recipient + ' 的背包';
  if (execRes.dropped) {
    bodyLanguage?.trigger?.('offer');
    say?.(message);
  } else if (forBot && resolved.matchKind !== 'culture_set') {
    await sleepWithAbort(300, signal);
    outfit = await equipRequestedGear(bot, resolved, { signal, isFlying });
    if (outfit.complete) {
      message = `噔噔~ 猫猫换上千年村庄「${resolved.label}」啦！`;
      bodyLanguage?.trigger?.('celebrate');
      structuredMemory?.addEpisode?.(`换上了千年村庄「${resolved.label}」`, {
        title: '千年换装', mood: 'happy', persistToLongTerm: false,
      });
    } else {
      const kept = outfit.protectedSlots.length ? '，保留了' + outfit.protectedSlots.join('和') : '';
      message = `「${resolved.label}」已收到，实际穿戴 ${outfit.equipped}/${outfit.total} 件${kept}，没能全部换上喵~`;
    }
    say?.(message);
  } else if (forBot) {
    say?.(message + '，想穿哪套可以再告诉我喵~');
  } else {
    bodyLanguage?.trigger?.('offer');
    say?.(`已从千年村庄军械库取出「${resolved.label}」发到 ${execRes.recipient || recipient} 背包里啦，快试穿看看喵~`);
    structuredMemory?.addEpisode?.(`给 ${execRes.recipient || recipient} 发放了千年村庄「${resolved.label}」`, {
      title: '装备赠礼',
      mood: 'happy',
      persistToLongTerm: false,
    });
  }

  return {
    ok: true,
    confirmed: true,
    commandSubmitted: true,
    status: outfit && !outfit.complete ? 'partial_equip' : execRes.status,
    outfit,
    dropped: execRes.dropped,
    message,
    recipient: execRes.recipient || recipient,
    forBot: Boolean(forBot),
    gearArg: resolved.arg,
    label: resolved.label,
    isSet: Boolean(resolved.isSet),
    count: qty,
    serverMessage: execRes.serverMessage || null,
  };
}
