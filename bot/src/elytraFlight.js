/**
 * 鞘翅飞行控制器（FSM 状态机 + 胸甲/鞘翅热切换）：
 * - 绕过 Mineflayer/prismarine-physics#7 缺失的鞘翅物理，通过协议层 start_fall_flying (entity_action=6，旧版为 8)
 *   + 烟花火箭推进 + 航向/俯仰控制实现稳定起飞、爬升、巡航与降落
 * - 状态机：IDLE -> AUDIT -> TAKEOFF -> CLIMB -> CRUISE -> LAND -> IDLE (含 ABORTED / FAILED)
 * - 胸甲 <-> 鞘翅热切换：起飞前记录原胸甲并换上鞘翅；降落/中断/异常退出时自动恢复胸甲
 * - 配合 Paper 端 GeminiVillageWandPlugin 的 Bot 零摔落/撞墙伤害保护，彻底杜绝鞘翅坠机暴毙
 */
import { isEntityGliding } from './gliding.js';
import { Vec3 } from 'vec3';
import { equipBestArmor } from './macros.js';
import { ensureCommandFeedbackDisabled } from './opKitManager.js';

export { isEntityGliding };

export const ELYTRA_PHASES = Object.freeze({
  IDLE: 'IDLE',
  AUDIT: 'AUDIT',
  TAKEOFF: 'TAKEOFF',
  CLIMB: 'CLIMB',
  CRUISE: 'CRUISE',
  LAND: 'LAND',
  ABORTED: 'ABORTED',
  FAILED: 'FAILED',
});

const ELYTRA_MAX_DURABILITY = 432;
// Minecraft 1.21.6+ (含 1.21.11, protocol >= 771) 移除了 entity_action 里的 START/STOP_SNEAKING，
// ServerboundPlayerCommandPacket.Action.START_FALL_FLYING 枚举序号由 8 前移为 6
export const ENTITY_ACTION_START_FALL_FLYING_1_21_6 = 6;
export const ENTITY_ACTION_START_FALL_FLYING_LEGACY = 8;
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseMcVersionTuple(versionStr) {
  const m = String(versionStr || '').trim().match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
}

/**
 * 解析当前服务端协议版本对应的 entity_action(player_command) START_FALL_FLYING actionId：
 * - 优先从 registry protocol schema 读取
 * - 1.21.6 ~ 1.21.11 (protocol >= 771) 返回 6
 * - <= 1.21.5 返回 8
 */
export function resolveStartFallFlyingActionId(bot) {
  try {
    const pktFields = bot?.registry?.protocol?.play?.toServer?.types?.packet_entity_action?.[1];
    if (Array.isArray(pktFields)) {
      const actionField = pktFields.find((f) => f && f.name === 'actionId');
      const mappings = actionField?.type?.[1]?.mappings;
      if (mappings && typeof mappings === 'object') {
        for (const [k, v] of Object.entries(mappings)) {
          const val = String(v || '').toLowerCase();
          if (val.includes('elytra') || val.includes('fall_flying') || val === 'start_flying') {
            const num = Number(k);
            if (Number.isInteger(num)) return num;
          }
        }
      }
    }
  } catch {
    // ignore schema introspection error
  }

  const protoVer = Number(bot?.protocolVersion ?? bot?._client?.protocolVersion ?? 0);
  if (Number.isFinite(protoVer) && protoVer > 0) {
    return protoVer >= 771 ? ENTITY_ACTION_START_FALL_FLYING_1_21_6 : ENTITY_ACTION_START_FALL_FLYING_LEGACY;
  }

  const tuple = parseMcVersionTuple(bot?.version || bot?._client?.version || '');
  if (tuple) {
    const [maj, min, patch] = tuple;
    if (maj > 1 || (maj === 1 && min > 21) || (maj === 1 && min === 21 && patch >= 6)) {
      return ENTITY_ACTION_START_FALL_FLYING_1_21_6;
    }
    return ENTITY_ACTION_START_FALL_FLYING_LEGACY;
  }

  // 本仓库目标服务端为 Paper 1.21.11，默认采用 1.21.6+ 的 6
  return ENTITY_ACTION_START_FALL_FLYING_1_21_6;
}

/**
 * 等待服务端通过实体元数据确认进入滑翔态（超时未确认则返回 false，避免空烧烟花）
 */
export async function waitForGlidingConfirmation(
  bot,
  { timeoutMs = 1500, pollMs = 50, isAborted = null, onRetry = null } = {}
) {
  const deadline = Date.now() + Math.max(100, Number(timeoutMs) || 1500);
  const step = Math.max(20, Math.min(100, Number(pollMs) || 50));
  const retryAt = Date.now() + Math.min(260, Math.max(80, Math.floor((Number(timeoutMs) || 1500) / 3)));
  let retried = false;

  while (Date.now() < deadline) {
    if (isAborted?.()) return false;
    if (isEntityGliding(bot)) return true;
    if (!retried && typeof onRetry === 'function' && Date.now() >= retryAt && !bot?.entity?.onGround) {
      retried = true;
      try {
        onRetry();
      } catch {
        // ignore
      }
    }
    const remain = deadline - Date.now();
    if (remain <= 0) break;
    await sleep(Math.min(step, remain));
  }
  return !isAborted?.() && isEntityGliding(bot);
}

function getAllItemsIncludingArmor(bot) {
  const list = [...(bot?.inventory?.items?.() ?? [])];
  const slots = bot?.inventory?.slots;
  if (slots && typeof slots === 'object') {
    for (const idx of [5, 6, 7, 8, 45]) {
      if (slots[idx] && !list.includes(slots[idx])) {
        list.push(slots[idx]);
      }
    }
  }
  return list;
}

/** 计算物品剩余耐久（兼容 Mineflayer 1.21 Item 字段） */
export function getItemRemainingDurability(item) {
  if (!item) return 0;
  const maxDur =
    Number(item.maxDurability) > 0
      ? Number(item.maxDurability)
      : item.name === 'elytra'
        ? ELYTRA_MAX_DURABILITY
        : 0;
  if (maxDur <= 0) return Infinity;
  const used = Number(item.durabilityUsed ?? item.nbt?.value?.Damage?.value ?? 0);
  return Math.max(0, maxDur - (Number.isFinite(used) ? used : 0));
}

/** 查找可用鞘翅（剩余耐久 > minDurability） */
export function findUsableElytra(bot, minDurability = 15) {
  const all = getAllItemsIncludingArmor(bot);
  const candidates = all
    .filter((i) => i?.name === 'elytra' && getItemRemainingDurability(i) > minDurability)
    .sort((a, b) => getItemRemainingDurability(b) - getItemRemainingDurability(a));
  return candidates[0] || null;
}

/** 统计背包与副手中的烟花火箭总数 */
export function countFireworkRockets(bot) {
  let total = 0;
  for (const item of getAllItemsIncludingArmor(bot)) {
    if (item?.name === 'firework_rocket') {
      total += Number(item.count || 0);
    }
  }
  return total;
}

/** 起飞前自检：检查鞘翅耐久与烟花火箭数量 */
export function preflightElytraAudit(bot, { minDurability = 15, minRockets = 2 } = {}) {
  const elytra = findUsableElytra(bot, minDurability);
  const rocketCount = countFireworkRockets(bot);
  const missing = [];
  if (!elytra) missing.push('elytra');
  if (rocketCount < minRockets) missing.push('firework_rocket');

  return {
    ok: missing.length === 0,
    hasElytra: Boolean(elytra),
    elytraDurability: elytra ? getItemRemainingDurability(elytra) : 0,
    rocketCount,
    missing,
  };
}

function computeYawToTarget(fromPos, targetPos) {
  const dx = targetPos.x - fromPos.x;
  const dz = targetPos.z - fromPos.z;
  return Math.atan2(-dx, -dz);
}

function hasForwardObstacle(bot, yaw, checkDistance = 6) {
  if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return false;
  const base = bot.entity.position;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  for (let d = 2; d <= checkDistance; d += 2) {
    for (const dy of [0, 1, 2]) {
      const p = new Vec3(
        Math.floor(base.x + fx * d),
        Math.floor(base.y + dy),
        Math.floor(base.z + fz * d)
      );
      const blk = bot.blockAt(p);
      if (blk && blk.name !== 'air' && blk.name !== 'cave_air' && blk.name !== 'void_air') {
        return true;
      }
    }
  }
  return false;
}

export function createElytraFlightController(bot, { say, isOpKitEnabled, onPhaseChange } = {}) {
  let phase = ELYTRA_PHASES.IDLE;
  let active = false;
  let activeTarget = null;
  let savedChestplateName = null;
  let internalAbort = null;
  let activeFlightPromise = null;

  const setPhase = (nextPhase) => {
    if (phase === nextPhase) return;
    phase = nextPhase;
    try {
      onPhaseChange?.(phase);
    } catch {
      // ignore
    }
  };

  const isOpEnabled = () =>
    typeof isOpKitEnabled === 'function' ? Boolean(isOpKitEnabled()) : Boolean(isOpKitEnabled);

  const sendStartFallFlying = () => {
    try {
      if (bot?._client && typeof bot._client.write === 'function' && bot.entity?.id != null) {
        const actionId = resolveStartFallFlyingActionId(bot);
        bot._client.write('entity_action', {
          entityId: bot.entity.id,
          actionId,
          jumpBoost: 0,
        });
        return actionId;
      }
    } catch {
      // ignore
    }
    return null;
  };

  const triggerFireworkBoost = async (isAborted) => {
    if (isAborted()) return false;
    const offhand = bot.inventory?.slots?.[45];
    if (offhand?.name === 'firework_rocket') {
      try {
        bot.activateItem?.(true);
        await sleep(80);
        bot.deactivateItem?.();
        return true;
      } catch {
        return false;
      }
    }
    const rocket = (bot.inventory?.items?.() ?? []).find((i) => i.name === 'firework_rocket');
    if (!rocket) return false;
    try {
      if (bot.heldItem?.name !== 'firework_rocket') {
        await bot.equip(rocket, 'hand');
      }
      if (isAborted()) return false;
      bot.activateItem?.();
      await sleep(80);
      bot.deactivateItem?.();
      return true;
    } catch {
      return false;
    }
  };

  const ensureFlightKitIfOp = async () => {
    if (!isOpEnabled() || !bot?.username || typeof bot.chat !== 'function') return false;
    let changed = false;
    ensureCommandFeedbackDisabled(bot);

    if (!findUsableElytra(bot, 15)) {
      bot.chat(
        `/minecraft:give ${bot.username} minecraft:elytra[minecraft:enchantments={"minecraft:unbreaking":3,"minecraft:mending":1,"minecraft:vanishing_curse":1},minecraft:custom_data={geminicat_personal:1b}] 1`
      );
      changed = true;
    }
    if (countFireworkRockets(bot) < 4) {
      bot.chat(
        `/minecraft:give ${bot.username} minecraft:firework_rocket[minecraft:custom_data={geminicat_personal:1b}] 16`
      );
      changed = true;
    }
    if (changed) {
      await sleep(500);
    }
    return changed;
  };

  /** 起飞前胸甲 -> 鞘翅热切换 */
  const equipElytraForFlight = async () => {
    const worn = bot.inventory?.slots?.[6] || null;
    if (worn?.name === 'elytra' && getItemRemainingDurability(worn) > 15) {
      return { ok: true, alreadyEquipped: true, savedChestplateName };
    }
    if (worn?.name && worn.name.endsWith('_chestplate')) {
      savedChestplateName = worn.name;
    }
    const elytra = findUsableElytra(bot, 15);
    if (!elytra) {
      return { ok: false, reason: 'no_usable_elytra' };
    }
    try {
      await bot.equip(elytra, 'torso');
      console.log(`[Elytra] 胸甲热切换为鞘翅 (原胸甲=${savedChestplateName || '无'})`);
      return { ok: true, swapped: true, savedChestplateName };
    } catch (err) {
      return { ok: false, reason: err?.message || 'equip_elytra_failed' };
    }
  };

  // 取消或超时应立即释放控制权，胸甲恢复独立等到落地或落水/安全超时。
  let waitingForGround = false;
  let waitingSince = 0;
  function stopWaitingForGround() {
    waitingForGround = false;
    waitingSince = 0;
    bot.removeListener?.('physicsTick', onLanding);
    bot.removeListener?.('end', stopWaitingForGround);
    bot.removeListener?.('death', stopWaitingForGround);
    bot.removeListener?.('respawn', stopWaitingForGround);
  }
  function onLanding() {
    const settledInWater = Boolean(bot.entity?.isInWater);
    const timedOut = waitingSince > 0 && Date.now() - waitingSince > 15000;
    if (bot.entity?.onGround !== true && !settledInWater && !timedOut) return;
    stopWaitingForGround();
    void restoreChestplateAfterLanding({ force: settledInWater || timedOut });
  }

  const restoreChestplateAfterLanding = async ({ force = false } = {}) => {
    if (bot.inventory?.slots?.[6]?.name !== 'elytra') return { ok: true, restored: null };
    if (!force && bot.entity?.onGround !== true && !bot.entity?.isInWater) {
      if (!waitingForGround && bot.entity && !bot._client?.ended) {
        waitingForGround = true;
        waitingSince = Date.now();
        bot.on?.('physicsTick', onLanding);
        bot.once?.('end', stopWaitingForGround);
        bot.once?.('death', stopWaitingForGround);
        bot.once?.('respawn', stopWaitingForGround);
      }
      return { ok: false, reason: 'awaiting_landing' };
    }
    stopWaitingForGround();
    try {
      const items = bot.inventory?.items?.() ?? [];
      if (savedChestplateName) {
        const exact = items.find((i) => i.name === savedChestplateName);
        if (exact) {
          await bot.equip(exact, 'torso');
          console.log(`[Elytra] 降落恢复原胸甲: ${exact.name}`);
          savedChestplateName = null;
          return { ok: true, restored: exact.name };
        }
      }
      await equipBestArmor(bot, { preserveElytra: false });
      savedChestplateName = null;
      return { ok: true, restored: 'best_armor' };
    } catch (err) {
      return { ok: false, reason: err?.message || 'restore_chestplate_failed' };
    }
  };

  const clearFlightControls = () => {
    try {
      bot.setControlState?.('jump', false);
      bot.setControlState?.('forward', false);
      bot.setControlState?.('sprint', false);
    } catch {
      // ignore
    }
  };

  const stop = async ({ clearPendingRestore = false } = {}) => {
    const prevAbort = internalAbort;
    const prevPromise = activeFlightPromise;
    if (prevAbort) {
      try {
        prevAbort.abort();
      } catch {
        // ignore
      }
    }
    clearFlightControls();
    if (prevPromise) {
      await prevPromise.catch(() => {});
    }
    if (clearPendingRestore || bot._client?.ended || bot.entity?.onGround === true || bot.entity?.isInWater) {
      stopWaitingForGround();
    }
    if (prevAbort && internalAbort === prevAbort) {
      internalAbort = null;
      activeFlightPromise = null;
      active = false;
      activeTarget = null;
      if (phase !== ELYTRA_PHASES.IDLE) {
        setPhase(ELYTRA_PHASES.ABORTED);
      }
      await restoreChestplateAfterLanding();
      setPhase(ELYTRA_PHASES.IDLE);
    } else if (bot.inventory?.slots?.[6]?.name === 'elytra' && (bot.entity?.onGround === true || bot.entity?.isInWater)) {
      await restoreChestplateAfterLanding({ force: true });
    }
    return { ok: true };
  };

  /**
   * 鞘翅飞往指定坐标
   */
  const flyTo = async ({
    x,
    y,
    z,
    cruiseAltitude,
    arrivalRadius = 8,
    timeoutMs = 45000,
    glidingConfirmTimeoutMs = 1500,
    glideLostTimeoutMs = 1500,
    signal,
  } = {}) => {
    if (!bot?.entity?.position) {
      return { ok: false, reason: 'bot_not_ready' };
    }
    if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(z))) {
      return { ok: false, reason: 'invalid_target' };
    }
    if (active || activeFlightPromise) {
      await stop({ clearPendingRestore: true });
    }

    if (waitingForGround) return { ok: false, reason: 'awaiting_landing' };

    const hasExplicitY = y !== undefined && y !== null && Number.isFinite(Number(y));
    const targetPos = new Vec3(
      Number(x),
      hasExplicitY ? Number(y) : bot.entity.position.y,
      Number(z)
    );
    const startPos = bot.entity.position.clone();
    const startDimension = String(bot.game?.dimension || '');
    const targetCruiseY = Number.isFinite(Number(cruiseAltitude))
      ? Number(cruiseAltitude)
      : Math.max(startPos.y + 22, targetPos.y + 18, 96);

    const localAbort = new AbortController();
    internalAbort = localAbort;
    const isAborted = () => Boolean(signal?.aborted || localAbort.signal.aborted);

    active = true;
    activeTarget = { x: targetPos.x, y: targetPos.y, z: targetPos.z };
    const startedAt = Date.now();

    const flightPromise = (async () => {
      try {
        // 1. AUDIT
        setPhase(ELYTRA_PHASES.AUDIT);
        let audit = preflightElytraAudit(bot, { minDurability: 15, minRockets: 2 });
        if (!audit.ok && isOpEnabled()) {
          await ensureFlightKitIfOp();
          audit = preflightElytraAudit(bot, { minDurability: 15, minRockets: 2 });
        }
        if (!audit.ok) {
          setPhase(ELYTRA_PHASES.FAILED);
          return { ok: false, reason: 'preflight_failed', audit };
        }

        if (isAborted()) return { ok: false, reason: 'aborted', boostsUsed: 0 };
        const swapRes = await equipElytraForFlight();
        if (isAborted()) return { ok: false, reason: 'aborted', boostsUsed: 0 };
        if (!swapRes.ok) {
          setPhase(ELYTRA_PHASES.FAILED);
          return { ok: false, reason: swapRes.reason };
        }

        // 2. TAKEOFF：起跳 -> 发送 1.21.11 正确的 START_FALL_FLYING -> 等待服务端元数据确认滑翔态后再点火
        setPhase(ELYTRA_PHASES.TAKEOFF);
        const initialYaw = computeYawToTarget(bot.entity.position, targetPos);
        await bot.look?.(initialYaw, 0.55, true);
        if (isAborted()) return { ok: false, reason: 'aborted', boostsUsed: 0 };
        bot.setControlState?.('jump', true);
        await sleep(160);
        bot.setControlState?.('jump', false);
        await sleep(120);
        if (isAborted()) return { ok: false, reason: 'aborted', boostsUsed: 0 };
        const sentActionId = sendStartFallFlying();

        const confirmedGliding = await waitForGlidingConfirmation(bot, {
          timeoutMs: glidingConfirmTimeoutMs,
          pollMs: 50,
          isAborted,
          onRetry: sendStartFallFlying,
        });

        if (isAborted()) {
          setPhase(ELYTRA_PHASES.ABORTED);
          return { ok: false, reason: 'aborted', boostsUsed: 0, actionId: sentActionId };
        }
        if (!confirmedGliding) {
          setPhase(ELYTRA_PHASES.FAILED);
          return {
            ok: false,
            reason: 'gliding_not_confirmed',
            boostsUsed: 0,
            actionId: sentActionId,
          };
        }

        let boostsUsed = 0;
        let lastBoostAt = Date.now();
        if (await triggerFireworkBoost(isAborted)) {
          boostsUsed += 1;
          lastBoostAt = Date.now();
        }

        // 3. CLIMB -> CRUISE -> LAND
        setPhase(ELYTRA_PHASES.CLIMB);
        let glideLostSince = 0;

        while (!isAborted()) {
          if (Date.now() - startedAt > timeoutMs) {
            setPhase(ELYTRA_PHASES.FAILED);
            return { ok: false, reason: 'flight_timeout', boostsUsed };
          }
          if (bot._client?.ended || (typeof bot.health === 'number' && bot.health <= 0)) {
            setPhase(ELYTRA_PHASES.FAILED);
            return { ok: false, reason: 'bot_unavailable', boostsUsed };
          }
          if (startDimension && String(bot.game?.dimension || '') !== startDimension) {
            setPhase(ELYTRA_PHASES.ABORTED);
            return { ok: false, reason: 'dimension_changed', boostsUsed };
          }
          const cur = bot.entity?.position;
          if (!cur) {
            setPhase(ELYTRA_PHASES.FAILED);
            return { ok: false, reason: 'entity_lost', boostsUsed };
          }

          const horizDist = Math.hypot(targetPos.x - cur.x, targetPos.z - cur.z);
          const yaw = computeYawToTarget(cur, targetPos);
          const glidingNow = isEntityGliding(bot);

          const nearTarget = horizDist <= arrivalRadius && (!hasExplicitY || Math.abs(cur.y - targetPos.y) <= 3.5);
          if (bot.entity.onGround === true || bot.entity.isInWater === true) {
            if (nearTarget) return { ok: true, arrived: true, boostsUsed, pos: { x: cur.x, y: cur.y, z: cur.z } };
            setPhase(ELYTRA_PHASES.FAILED);
            return { ok: false, reason: 'landed_off_target', boostsUsed };
          }
          if (horizDist <= arrivalRadius) {
            setPhase(ELYTRA_PHASES.LAND);
            await bot.look?.(yaw, -0.35, true);
          } else if (!glidingNow) {
            // 服务端未处于滑翔态时立刻停止点火，尝试一次重新滑翔；若落地或超时则安全中止并恢复胸甲
            if (!glideLostSince) {
              glideLostSince = Date.now();
              sendStartFallFlying();
            } else if (Date.now() - glideLostSince >= glideLostTimeoutMs) {
              setPhase(ELYTRA_PHASES.FAILED);
              return { ok: false, reason: 'gliding_lost', boostsUsed };
            }
          } else if (horizDist <= 28) {
            glideLostSince = 0;
            setPhase(ELYTRA_PHASES.LAND);
            // 柔和减速俯冲降落（Paper 服务端已取消 Bot 摔伤与撞墙伤害）
            const pitch = cur.y > targetPos.y + 8 ? -0.32 : -0.12;
            await bot.look?.(yaw, pitch, true);
          } else if (phase === ELYTRA_PHASES.CLIMB) {
            glideLostSince = 0;
            await bot.look?.(yaw, 0.45, true);
            if (Date.now() - lastBoostAt >= 1800) {
              if (await triggerFireworkBoost(isAborted)) {
                lastBoostAt = Date.now();
                boostsUsed += 1;
              }
            }
            if (cur.y >= targetCruiseY - 4) {
              setPhase(ELYTRA_PHASES.CRUISE);
            }
          } else {
            // CRUISE
            glideLostSince = 0;
            const obstacleAhead = hasForwardObstacle(bot, yaw, 6);
            const needLift = obstacleAhead || cur.y < targetCruiseY - 6;
            const pitch = needLift ? 0.35 : 0.04;
            await bot.look?.(yaw, pitch, true);

            const vel = bot.entity.velocity;
            const speed = vel ? Math.hypot(vel.x, vel.z) : 0;
            if ((needLift || speed < 0.45) && Date.now() - lastBoostAt >= 2000) {
              if (await triggerFireworkBoost(isAborted)) {
                lastBoostAt = Date.now();
                boostsUsed += 1;
              }
            }
          }

          await sleep(150);
        }

        setPhase(ELYTRA_PHASES.ABORTED);
        return { ok: false, reason: 'aborted', boostsUsed };
      } finally {
        if (internalAbort === localAbort) {
          clearFlightControls();
          active = false;
          activeTarget = null;
          internalAbort = null;
          activeFlightPromise = null;
          await restoreChestplateAfterLanding();
          setPhase(ELYTRA_PHASES.IDLE);
        }
      }
    })();

    activeFlightPromise = flightPromise;
    return await flightPromise;
  };

  /** 当主人距离过远时，直接用鞘翅起飞追随主人 */
  const flyFollowPlayer = async (username, { minDistance = 35, signal } = {}) => {
    const target = bot.players?.[username]?.entity;
    if (!target?.position || !bot.entity?.position) {
      return { ok: false, reason: 'player_not_visible' };
    }
    const dist = bot.entity.position.distanceTo(target.position);
    if (dist < minDistance) {
      return { ok: false, reason: 'too_close_for_elytra', dist };
    }
    say?.(`主人离得好远（${Math.round(dist)} 格），猫猫展开鞘翅飞过来找你啦喵~`);
    return await flyTo({
      x: target.position.x,
      y: target.position.y,
      z: target.position.z,
      arrivalRadius: 6,
      signal,
    });
  };

  return {
    preflightAudit: (opts) => preflightElytraAudit(bot, opts),
    equipElytraForFlight,
    restoreChestplateAfterLanding,
    flyTo,
    flyFollowPlayer,
    stop,
    getStatus() {
      return {
        phase,
        active,
        isFlying: active || waitingForGround,
        waitingForGround,
        isGliding: isEntityGliding(bot),
        target: activeTarget,
        savedChestplateName,
      };
    },
  };
}
