/**
 * 地狱（下界）安全与生存模块：
 * - 维度标准化识别（overworld / the_nether / the_end）
 * - 猪灵防仇恨金甲保护：进入下界自动穿戴金靴，背包无金甲且开启 OP_SELF_KIT 时自动补发带消失诅咒的个人金靴
 * - 掉岩浆 / 着火急救：检测到岩浆或火焰危险且无抗火效果时，先通过 OP 赋予短暂抗火安全垫防止喝药期间暴毙，
 *   再检查背包或 OP 补发延长版抗火药水并自动切手饮用
 * - 下界巡检：自动去重记录下界传送门、下界要塞、猪灵堡垒地标（带 dimension='the_nether'），并对附近恶魂预警
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { ensureCommandFeedbackDisabled, combatPotion } from './opKitManager.js';

// Entity effect ids are registry-dependent (zero-based in 1.21.11).
const FIRE_RESISTANCE_EFFECT_ID = 11;

/** 将 Mineflayer 的 bot.game.dimension 标准化为 overworld / the_nether / the_end */
export function getBotDimension(bot) {
  const raw = String(bot?.game?.dimension || 'overworld').toLowerCase().replace(/^minecraft:/, '');
  if (raw === 'the_nether' || raw === 'nether' || raw.includes('nether')) return 'the_nether';
  if (raw === 'the_end' || raw === 'end' || raw.includes('the_end')) return 'the_end';
  return 'overworld';
}

export function isInNether(bot) {
  return getBotDimension(bot) === 'the_nether';
}

export function isNonOverworldDimension(bot) {
  return getBotDimension(bot) !== 'overworld';
}

/** 检查 Bot 当前是否已经穿戴任意一件金质防具（防止猪灵主动攻击） */
export function hasGoldArmorEquipped(bot) {
  const slots = bot?.inventory?.slots;
  if (!slots || typeof slots !== 'object') return false;
  for (const idx of [5, 6, 7, 8]) {
    const item = slots[idx];
    if (item?.name && String(item.name).startsWith('golden_')) {
      return true;
    }
  }
  return false;
}

export function hasFireResistanceEffect(bot) {
  const effects = bot?.entity?.effects;
  if (!effects) return false;
  const fireId = bot.registry?.effectsByName?.FireResistance?.id ?? FIRE_RESISTANCE_EFFECT_ID;
  const list = Array.isArray(effects) ? effects : Object.values(effects);
  for (const eff of list) {
    if (!eff) continue;
    const id = Number(eff.id);
    const name = String(eff.name || '').toLowerCase();
    const isFireRes = id === fireId || name.replaceAll('_', '').includes('fireresistance');
    if (isFireRes && (eff.duration === undefined || eff.duration === -1 || Number(eff.duration) > 0)) {
      return true;
    }
  }
  return false;
}

function inspectObjectForString(val, needle, depth = 0) {
  if (val == null || depth > 6) return false;
  if (typeof val === 'string') return val.toLowerCase().includes(needle);
  if (Array.isArray(val)) return val.some((entry) => inspectObjectForString(entry, needle, depth + 1));
  if (val instanceof Map) {
    for (const [k, v] of val.entries()) {
      if (String(k).toLowerCase().includes(needle) || inspectObjectForString(v, needle, depth + 1)) {
        return true;
      }
    }
    return false;
  }
  if (typeof val === 'object') {
    for (const [k, v] of Object.entries(val)) {
      if (String(k).toLowerCase().includes(needle) || inspectObjectForString(v, needle, depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

/** 判断背包中的物品是否为抗火药水（兼容 1.21.11 数字 potionId 11/12 与字符串/NBT 格式） */
export function isFireResistancePotionItem(item) {
  if (!item) return false;
  const name = String(item.name || '').toLowerCase();
  if (name !== 'potion' && name !== 'splash_potion' && name !== 'lingering_potion') {
    return false;
  }
  const potionName = combatPotion(item);
  if (potionName === 'fire_resistance' || potionName === 'long_fire_resistance') {
    return true;
  }
  if (item.componentMap instanceof Map) {
    const contents = item.componentMap.get('potion_contents');
    const data = contents?.data ?? contents;
    if (data?.potionId === 11 || data?.potionId === 12) return true;
    if (contents && inspectObjectForString(contents, 'fire_resistance')) return true;
  }
  if (Array.isArray(item.components)) {
    for (const comp of item.components) {
      if (comp?.type === 'potion_contents') {
        const data = comp?.data ?? comp;
        if (data?.potionId === 11 || data?.potionId === 12) return true;
        if (inspectObjectForString(comp, 'fire_resistance')) return true;
      }
    }
  }
  if (item.potionContents) {
    if (item.potionContents.potionId === 11 || item.potionContents.potionId === 12) return true;
    if (inspectObjectForString(item.potionContents, 'fire_resistance')) return true;
  }
  if (item.nbt && inspectObjectForString(item.nbt, 'fire_resistance')) {
    return true;
  }
  return false;
}

export function isEntityBurning(entity) {
  if (!entity) return false;
  if (entity.onFire) return true;
  const flags = entity.metadata?.[0];
  return typeof flags === 'number' && (flags & 0x01) !== 0;
}

export function needsLavaEscape(bot) {
  const entity = bot.entity;
  if (!entity?.position || hasFireResistanceEffect(bot)) return false;
  if (entity.isInLava) return true;
  const feet = entity.position.floored();
  // 站在实心桥边/台阶边缘时脚底格中心可能悬在岩浆正上方 (y=-1 为岩浆但 onGround=true)，
  // 此时绝不解除潜行起跳，以免自己跳进岩浆；仅在脚/身浸入岩浆或已离地落向岩浆时触发游出。
  if (['lava', 'flowing_lava'].includes(bot.blockAt(feet)?.name) ||
      ['lava', 'flowing_lava'].includes(bot.blockAt(feet.offset(0, 1, 0))?.name)) {
    return true;
  }
  if (!entity.onGround && ['lava', 'flowing_lava'].includes(bot.blockAt(feet.offset(0, -1, 0))?.name)) {
    return true;
  }
  return false;
}

/** 检测 Bot 是否身处岩浆、着火或正踩在火焰方块上 */
export function isInLavaOrFireHazard(bot) {
  const entity = bot?.entity;
  if (!entity?.position) return { inHazard: false, reason: null };

  if (entity.isInLava) {
    return { inHazard: true, reason: 'in_lava' };
  }
  if (isEntityBurning(entity)) {
    return { inHazard: true, reason: 'on_fire' };
  }

  if (typeof bot.blockAt === 'function') {
    const pos = entity.position;
    const feetBlock = bot.blockAt(pos.floored ? pos.floored() : pos);
    const bodyBlock = pos.offset ? bot.blockAt(pos.offset(0, 1, 0).floored()) : null;
    for (const blk of [feetBlock, bodyBlock]) {
      const bname = String(blk?.name || '');
      if (bname === 'lava' || bname === 'flowing_lava') {
        return { inHazard: true, reason: 'in_lava_block' };
      }
      if (bname === 'fire' || bname === 'soul_fire') {
        return { inHazard: true, reason: 'in_fire_block' };
      }
    }
  }

  return { inHazard: false, reason: null };
}

const GOLD_PIECE_PREFERENCE = [
  { name: 'golden_boots', dest: 'feet' },
  { name: 'golden_helmet', dest: 'head' },
  { name: 'golden_leggings', dest: 'legs' },
  { name: 'golden_chestplate', dest: 'torso' },
];

/**
 * 确保 Bot 在下界至少穿戴一件金质防具（优先金靴，最大化保留护甲值）：
 * - 若已穿金甲直接返回
 * - 否则从背包寻找金防具穿戴
 * - 若背包也没有且允许 OP 自给，自动发放带 vanishing_curse + geminicat_personal 的金靴并穿戴
 */
export async function ensureNetherGoldArmor(bot, { isOpKitEnabled, say } = {}) {
  if (!bot?.inventory) return { ok: false, reason: 'inventory_unavailable' };
  if (hasGoldArmorEquipped(bot)) {
    return { ok: true, alreadyEquipped: true };
  }

  const findAndEquipFromInv = async () => {
    const items = bot.inventory.items?.() ?? [];
    for (const pref of GOLD_PIECE_PREFERENCE) {
      const found = items.find((i) => i.name === pref.name);
      if (found) {
        try {
          await bot.equip(found, pref.dest);
          console.log(`[Nether] 自动穿戴防猪灵金甲: ${found.name} -> ${pref.dest}`);
          return { ok: true, equipped: found.name, dest: pref.dest, suppliedByOp: false };
        } catch {
          // try next gold piece
        }
      }
    }
    return null;
  };

  const direct = await findAndEquipFromInv();
  if (direct) return direct;

  const opEnabled = typeof isOpKitEnabled === 'function' ? Boolean(isOpKitEnabled()) : Boolean(isOpKitEnabled);
  if (opEnabled && bot.username && typeof bot.chat === 'function') {
    ensureCommandFeedbackDisabled(bot);
    bot.chat(
      `/minecraft:give ${bot.username} minecraft:golden_boots[minecraft:enchantments={"minecraft:vanishing_curse":1},minecraft:custom_data={geminicat_personal:1b}] 1`
    );
    await sleep(450);
    const afterOp = await findAndEquipFromInv();
    if (afterOp) {
      afterOp.suppliedByOp = true;
      say?.('进入下界啦，猫猫先把防猪灵小金靴穿上喵~');
      return afterOp;
    }
    return { ok: true, suppliedByOp: true, pendingEquip: true };
  }

  return { ok: false, reason: 'no_gold_armor' };
}

// Mineflayer 的 consume() 不接收 signal，取消时主动松手并停止等待回执。
async function consumeFirePotion(bot, signal) {
  if (!signal) return bot.consume();
  signal.throwIfAborted();
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    await Promise.race([bot.consume(), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (signal.aborted) bot.deactivateItem?.();
  }
}

/**
 * 掉岩浆 / 着火抗火药水急救：
 * 1. 私服 OP 安全垫：先给予 20 秒抗火效果，确保 1.6s 喝药动画期间不会烧死
 * 2. 背包有抗火药水则直接喝；没有且开启 OP_SELF_KIT 时自动发放一瓶 8 分钟延长版抗火药水并喝下
 */
export async function ensureFireResistance(
  bot,
  { isOpKitEnabled, say, force = false, reason = 'lava_hazard', signal } = {}
) {
  signal?.throwIfAborted();
  if (!bot?.entity || !bot.inventory) {
    return { ok: false, reason: 'bot_not_ready' };
  }
  if (!force && hasFireResistanceEffect(bot)) {
    return { ok: true, alreadyActive: true };
  }

  const opEnabled = typeof isOpKitEnabled === 'function' ? Boolean(isOpKitEnabled()) : Boolean(isOpKitEnabled);
  let opSafetyApplied = false;
  let suppliedByOp = false;

  if (opEnabled && bot.username && typeof bot.chat === 'function') {
    ensureCommandFeedbackDisabled(bot);
    // 立即垫一层 20 秒抗火缓冲，避免喝药 1.6 秒内被岩浆秒掉
    bot.chat(`/minecraft:effect give ${bot.username} minecraft:fire_resistance 20 0 true`);
    opSafetyApplied = true;
  }

  let potion = (bot.inventory.items?.() ?? []).find((i) => isFireResistancePotionItem(i));
  if (!potion && opEnabled && bot.username && typeof bot.chat === 'function') {
    bot.chat(
      `/minecraft:give ${bot.username} minecraft:potion[minecraft:potion_contents={potion:"minecraft:long_fire_resistance"},minecraft:custom_data={geminicat_personal:1b}] 1`
    );
    suppliedByOp = true;
    await sleep(450, null, { signal });
    potion = (bot.inventory.items?.() ?? []).find((i) => isFireResistancePotionItem(i));
  }

  if (potion) {
    try {
      await bot.equip(potion, 'hand');
      signal?.throwIfAborted();
      const potionName = String(potion.name || '').toLowerCase();
      if (potionName === 'splash_potion' || potionName === 'lingering_potion') {
        const yaw = Number.isFinite(bot.entity?.yaw) ? bot.entity.yaw : 0;
        await bot.look?.(yaw, -Math.PI / 2, true);
        signal?.throwIfAborted();
        bot.activateItem?.();
        try {
          await sleep(120, null, { signal });
        } finally {
          bot.deactivateItem?.();
        }
        console.log(`[Nether] 已投掷抗火喷溅/滞留药水脱险 (reason=${reason}, opSupplied=${suppliedByOp})`);
        say?.('哇烫烫烫！猫猫赶紧朝脚下砸了一瓶抗火药水，没事啦喵~');
        return { ok: true, method: 'threw_potion', suppliedByOp, opSafetyApplied };
      }
      if (typeof bot.activateItem === 'function' && bot._client) {
        const beforeCount = (bot.inventory?.items?.() ?? []).filter((i) => isFireResistancePotionItem(i)).length;
        const beforeBottles = (bot.inventory?.items?.() ?? []).filter((i) => i.name === 'glass_bottle').length;
        await sleep(100, null, { signal });
        bot.activateItem();
        let confirmed = false;
        try {
          const deadline = Date.now() + 2200;
          while (Date.now() < deadline) {
            await sleep(100, null, { signal });
            const afterCount = (bot.inventory?.items?.() ?? []).filter((i) => isFireResistancePotionItem(i)).length;
            const afterBottles = (bot.inventory?.items?.() ?? []).filter((i) => i.name === 'glass_bottle').length;
            if (afterCount < beforeCount || afterBottles > beforeBottles) {
              confirmed = true;
              break;
            }
          }
        } finally {
          try { bot.deactivateItem?.(); } catch { /* ignore */ }
        }
        if (!confirmed && typeof bot.consume === 'function') {
          await consumeFirePotion(bot, signal);
        }
      } else if (typeof bot.consume === 'function') {
        await consumeFirePotion(bot, signal);
      }
      console.log(`[Nether] 已饮用抗火药水脱险 (reason=${reason}, opSupplied=${suppliedByOp})`);
      say?.('哇烫烫烫！猫猫赶紧咕咚喝了一瓶抗火药水，没事啦喵~');
      return { ok: true, method: 'drank_potion', suppliedByOp, opSafetyApplied };
    } catch (err) {
      signal?.throwIfAborted();
      console.warn('[Nether] 饮用抗火药水异常，已由 OP 抗火兜底:', err?.message || err);
      if (opSafetyApplied) {
        return { ok: true, method: 'op_effect_fallback', suppliedByOp, opSafetyApplied };
      }
      return { ok: false, reason: err?.message || 'consume_failed' };
    }
  }

  if (opSafetyApplied) {
    say?.('好烫喵！已经紧急开启抗火保护啦~');
    return { ok: true, method: 'op_effect_only', suppliedByOp, opSafetyApplied };
  }
  return { ok: false, reason: 'no_fire_resistance_potion' };
}

const NETHER_LANDMARK_SCAN_RULES = [
  { blockName: 'nether_portal', label: '下界传送门', category: 'portal', dedupRadius: 32 },
  { blockName: 'nether_bricks', label: '下界要塞', category: 'fortress', dedupRadius: 80 },
  { blockName: 'gilded_blackstone', label: '猪灵堡垒', category: 'bastion', dedupRadius: 80 },
];

/**
 * 挂载地狱安全生存监控：
 * - 任意维度掉岩浆 / 着火自动触发抗火急救（带冷却防重入）
 * - 进入下界自动穿金靴防猪灵
 * - 下界自动预警恶魂 & 去重记录传送门/要塞/堡垒地标
 */
export function attachNetherSurvival(
  bot,
  { structuredMemory, say, isOpKitEnabled, isEnabled, isBusy, getOwner, findShore } = {}
) {
  let stopped = false;
  let rescueInFlight = false;
  let lastRescueAt = 0;
  let lastGoldCheckAt = 0;
  let lastGhastWarnAt = 0;
  let lastLandmarkScanAt = 0;
  let lastDimension;
  let goldPending = false, escaping = false, shore, nextShoreScan = 0;

  const checkEnabled = () => (typeof isEnabled === 'function' ? Boolean(isEnabled()) : isEnabled !== false);

  const tryEmergencyFireRescue = async (reason) => {
    if (stopped || !checkEnabled() || rescueInFlight) return;
    const now = Date.now();
    if (now - lastRescueAt < 6000) return;
    if (hasFireResistanceEffect(bot)) return;

    rescueInFlight = true;
    lastRescueAt = now;
    const autoEat = bot.autoEat?.enabled;
    try {
      if (autoEat) bot.autoEat.disableAuto();
      if (bot.autoEat?.isEating) bot.autoEat.cancelEat();
      await ensureFireResistance(bot, { isOpKitEnabled, say, reason });
    } catch {
      // ignore
    } finally {
      rescueInFlight = false;
      if (autoEat && !stopped) bot.autoEat.enableAuto();
    }
  };

  // Mineflayer emits game as soon as it has applied the respawn dimension.
  // Check again on the regular patrol if inventory/flight delayed equipping.
  const checkGold = () => {
    const dim = getBotDimension(bot);
    if (lastDimension !== dim) lastGoldCheckAt = -Infinity;
    lastDimension = dim;
    if (dim !== 'the_nether' || stopped || !checkEnabled() || !bot.inventory ||
        goldPending || rescueInFlight || (!getOwner?.() && isBusy?.())) return;
    const now = Date.now();
    if (now - lastGoldCheckAt < 30000) return;
    lastGoldCheckAt = now;
    if (hasGoldArmorEquipped(bot)) return;
    goldPending = true;
    ensureNetherGoldArmor(bot, { isOpKitEnabled, say }).then(result => {
      if (!result.ok || result.pendingEquip) lastGoldCheckAt = now - 27000;
    }).catch(() => {}).finally(() => { goldPending = false; });
  };

  function releaseEscape() {
    if (!escaping) return;
    escaping = false;
    shore = null;
    nextShoreScan = 0;
    bot.setControlState('forward', false);
    bot.setControlState('jump', false);
  }

  function escapeTick() {
    if (!getOwner?.() || !checkEnabled() || !bot.entity?.position || bot.health <= 0) return releaseEscape();
    const hazard = isInLavaOrFireHazard(bot);
    const feet = bot.entity.position.floored();
    const atFeet = hazard.inHazard && bot.blockAt(feet)?.name;
    const lava = bot.entity.isInLava || /lava/.test(atFeet);
    const fire = /^(soul_)?fire$/.test(atFeet);
    if (hazard.inHazard && !hasFireResistanceEffect(bot)) void tryEmergencyFireRescue(hazard.reason);
    // Keep swimming after the potion takes effect. Burning on dry ground needs
    // only the hand, never an unsteered jump near the edge of a bridge.
    if (!lava && !fire && !rescueInFlight) return releaseEscape();
    if (!escaping) {
      escaping = true;
      bot.pathfinder?.setGoal(null);
      bot.clearControlStates?.();
    }
    if ((lava || fire) && Date.now() >= nextShoreScan) {
      nextShoreScan = Date.now() + 400;
      shore = findShore?.(bot);
      if (shore) bot.lookAt(shore.offset(0, 1.62, 0), true).catch(() => {});
    }
    bot.setControlState('jump', Boolean(lava));
    bot.setControlState('forward', Boolean(lava || (fire && shore)));
    bot.setControlState('sprint', false);
  }

  const scanNetherLandmarks = () => {
    if (!structuredMemory || typeof structuredMemory.addLandmark !== 'function') return;
    if (typeof bot.findBlock !== 'function') return;

    const existing = structuredMemory.getLandmarks?.() || [];
    const blocksByName = bot.registry?.blocksByName;
    for (const rule of NETHER_LANDMARK_SCAN_RULES) {
      const blockId = blocksByName?.[rule.blockName]?.id;
      const blk = bot.findBlock({
        matching: Number.isInteger(blockId) ? blockId : (b) => b && b.name === rule.blockName,
        maxDistance: 32,
      });
      if (!blk?.position) continue;
      const pos = blk.position;
      const alreadyNear = existing.some((lm) => {
        if ((lm.dimension || 'overworld') !== 'the_nether') return false;
        if (lm.category !== rule.category) return false;
        const dx = Number(lm.x) - pos.x;
        const dz = Number(lm.z) - pos.z;
        return Math.hypot(dx, dz) <= rule.dedupRadius;
      });
      if (!alreadyNear) {
        const name = `${rule.label}(${Math.round(pos.x)},${Math.round(pos.z)})`;
        structuredMemory.addLandmark(name, pos, rule.category, 'the_nether');
        console.log(`[Nether] 自动记录下界地标: ${name}`);
      }
    }
  };

  const timer = setInterval(async () => {
    if (stopped || !checkEnabled() || !bot?.entity?.position) return;
    if ((bot.health ?? 0) <= 0) return;

    const now = Date.now();
    const dim = getBotDimension(bot);

    // 1. 岩浆 / 火焰急救（主世界地下岩浆湖与下界同样生效）
    const hazard = isInLavaOrFireHazard(bot);
    if (hazard.inHazard && !hasFireResistanceEffect(bot)) {
      await tryEmergencyFireRescue(hazard.reason);
    }

    checkGold();
    if (dim !== 'the_nether') return;

    // 4. 恶魂预警
    if (now - lastGhastWarnAt > 25000) {
      const ghast = Object.values(bot.entities ?? {}).find(
        (e) =>
          e &&
          e !== bot.entity &&
          String(e.name || '').toLowerCase() === 'ghast' &&
          e.position &&
          e.position.distanceTo(bot.entity.position) <= 36
      );
      if (ghast) {
        lastGhastWarnAt = now;
        const dist = Math.round(ghast.position.distanceTo(bot.entity.position));
        say?.(`小心头顶喵！${dist} 格附近有恶魂在飘，注意躲火球~`);
      }
    }

    // 5. 自动扫描并记录下界传送门 / 要塞 / 堡垒地标
    if (now - lastLandmarkScanAt > 15000) {
      lastLandmarkScanAt = now;
      scanNetherLandmarks();
    }
  }, 1200);

  const onHealth = () => {
    if (stopped || !checkEnabled()) return;
    const hazard = isInLavaOrFireHazard(bot);
    if (hazard.inHazard && !hasFireResistanceEffect(bot)) {
      tryEmergencyFireRescue(`damage_${hazard.reason}`).catch(() => {});
    }
  };
  bot.on?.('health', onHealth);
  bot.on?.('game', checkGold);
  bot.on?.('physicsTick', escapeTick);
  checkGold();

  return {
    isRescuing: () => escaping || rescueInFlight,
    stop() {
      stopped = true;
      clearInterval(timer);
      bot.removeListener?.('health', onHealth);
      bot.removeListener?.('game', checkGold);
      bot.removeListener?.('physicsTick', escapeTick);
      releaseEscape();
    },
    ensureGoldArmor: () => ensureNetherGoldArmor(bot, { isOpKitEnabled, say }),
    ensureFireResistance: (opts = {}) => ensureFireResistance(bot, { isOpKitEnabled, say, ...opts }),
    getStatus() {
      return {
        dimension: getBotDimension(bot),
        inNether: isInNether(bot),
        hasGoldArmor: hasGoldArmorEquipped(bot),
        hasFireResistance: hasFireResistanceEffect(bot),
      };
    },
  };
}
