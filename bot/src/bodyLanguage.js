/**
 * 0ms 本地肢体语言模块（不调 LLM）：
 * 眼神追踪、闲置张望、蹲起礼仪、点头/摇头、出货蹦跳。
 * 严格遵循安全约束：仅在 Bot 完全空闲（未寻路、未挖掘、未战斗、未睡觉、未执行宏）时操作控制状态，
 * 并在动作结束或中断时立即复位 sneak / jump。
 */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randRange(min, max) {
  return min + Math.random() * (max - min);
}

export function attachBodyLanguage(bot, opts = {}) {
  const {
    ownerUsername = '',
    isEnabled = () => true,
    isBusy = () => false,
    getLastPlayerChatAt = () => 0,
    getOwnerName = () => ownerUsername,
  } = opts;

  let stopped = false;
  let performingGesture = false;
  let gestureEpoch = 0;
  let pendingTrigger = null;

  let lastEyeTrackAt = 0;
  let nextGlanceAt = Date.now() + randRange(4000, 9000);
  let lastSneakGreetAt = 0;
  let lastCrouchReplyAt = 0;
  let lastJoinAt = 0;
  let wasOwnerFar = true;

  let lastOwnerCrouching = false;
  let crouchPressTimestamps = [];

  function resetControls() {
    if (!bot || typeof bot.setControlState !== 'function') return;
    try {
      bot.setControlState('sneak', false);
      bot.setControlState('jump', false);
    } catch {
      // ignore if bot already disconnected
    }
  }

  function resolveOwnerName() {
    const dynamicName = typeof getOwnerName === 'function' ? getOwnerName() : '';
    return (dynamicName || ownerUsername || '').trim();
  }

  function isOwnerEntity(entity) {
    if (!entity || entity === bot.entity) return false;
    if (entity.type !== 'player' && !entity.username) return false;
    const uname = String(entity.username || '');
    if (!uname || uname === bot.username) return false;
    const targetName = resolveOwnerName();
    if (!targetName || targetName === 'YourMainMCName') return true;
    return uname.toLowerCase() === targetName.toLowerCase();
  }

  function findOwnerEntity() {
    const targetName = resolveOwnerName();
    if (targetName && targetName !== 'YourMainMCName') {
      const exact = bot.players?.[targetName];
      if (exact?.entity) return exact.entity;
      const lower = targetName.toLowerCase();
      for (const p of Object.values(bot.players ?? {})) {
        if (p?.username && p.username.toLowerCase() === lower && p.entity) {
          return p.entity;
        }
      }
      return null;
    }
    const anyPlayer = Object.values(bot.players ?? {}).find(
      (p) => p?.username && p.username !== bot.username && p.entity
    );
    return anyPlayer?.entity || null;
  }

  function isStrictlyIdle() {
    if (stopped) return false;
    if (!isEnabled()) return false;
    if (!bot?.entity?.position) return false;
    if ((bot.health ?? 0) <= 0) return false;
    if (bot.isSleeping) return false;
    if (bot.targetDigBlock) return false;
    if (bot.pvp?.target) return false;
    if (bot.pathfinder?.isMoving?.()) return false;
    if (isBusy()) return false;
    return true;
  }

  async function runGesture(fn) {
    if (performingGesture || !isStrictlyIdle()) return false;
    performingGesture = true;
    const myEpoch = ++gestureEpoch;
    try {
      await fn(() => !stopped && myEpoch === gestureEpoch && isStrictlyIdle());
      return true;
    } catch {
      return false;
    } finally {
      performingGesture = false;
      resetControls();
    }
  }

  async function performSneakGreet(count = 2 + Math.floor(Math.random() * 2)) {
    return await runGesture(async (canContinue) => {
      const ownerEnt = findOwnerEntity();
      if (ownerEnt?.position && canContinue()) {
        const eyeY = Number.isFinite(ownerEnt.eyeHeight) ? ownerEnt.eyeHeight : 1.62;
        try {
          await bot.lookAt(ownerEnt.position.offset(0, eyeY, 0), true);
        } catch {
          // ignore
        }
      }
      for (let i = 0; i < count; i++) {
        if (!canContinue()) break;
        bot.setControlState('sneak', true);
        await sleep(160);
        bot.setControlState('sneak', false);
        if (i < count - 1) {
          await sleep(140);
        }
      }
    });
  }

  async function performNod() {
    return await runGesture(async (canContinue) => {
      const baseYaw = bot.entity.yaw ?? 0;
      const basePitch = Math.max(-0.6, Math.min(0.6, bot.entity.pitch ?? 0));
      const offsets = [-0.24, 0.16, -0.22, 0.0];
      for (const dp of offsets) {
        if (!canContinue()) break;
        const nextPitch = Math.max(-1.4, Math.min(1.4, basePitch + dp));
        try {
          await bot.look(baseYaw, nextPitch, true);
        } catch {
          break;
        }
        await sleep(95);
      }
    });
  }

  async function performShake() {
    return await runGesture(async (canContinue) => {
      const baseYaw = bot.entity.yaw ?? 0;
      const basePitch = bot.entity.pitch ?? 0;
      const offsets = [0.34, -0.34, 0.26, -0.26, 0.0];
      for (const dy of offsets) {
        if (!canContinue()) break;
        try {
          await bot.look(baseYaw + dy, basePitch, true);
        } catch {
          break;
        }
        await sleep(95);
      }
    });
  }

  async function performCelebrate() {
    return await runGesture(async (canContinue) => {
      const ownerEnt = findOwnerEntity();
      if (ownerEnt?.position && canContinue()) {
        const eyeY = Number.isFinite(ownerEnt.eyeHeight) ? ownerEnt.eyeHeight : 1.62;
        try {
          await bot.lookAt(ownerEnt.position.offset(0, eyeY, 0), true);
        } catch {
          // ignore
        }
      }
      for (let i = 0; i < 2; i++) {
        if (!canContinue()) break;
        bot.setControlState('jump', true);
        await sleep(170);
        bot.setControlState('jump', false);
        if (i === 0) {
          await sleep(430);
        }
      }
    });
  }

  async function executeEvent(eventName) {
    switch (eventName) {
      case 'nod':
        return await performNod();
      case 'shake':
        return await performShake();
      case 'celebrate':
        return await performCelebrate();
      case 'sneak_greet':
        return await performSneakGreet();
      default:
        return false;
    }
  }

  function trigger(eventName) {
    if (stopped || !isEnabled()) return false;
    if (!['nod', 'shake', 'celebrate', 'sneak_greet'].includes(eventName)) return false;

    if (isStrictlyIdle() && !performingGesture) {
      pendingTrigger = null;
      executeEvent(eventName).catch(() => {});
      return true;
    }

    // 若当前正在收尾挖掘/钓鱼等短动作，缓存短暂延迟动作待空闲后立刻补跳/点头
    const ttlMs = eventName === 'celebrate' ? 8000 : 2500;
    pendingTrigger = { eventName, expiresAt: Date.now() + ttlMs };
    return true;
  }

  function recordCrouchToggle(entity, isNowCrouching) {
    if (stopped || !isEnabled()) return;
    if (!isOwnerEntity(entity)) return;
    const now = Date.now();
    if (isNowCrouching === lastOwnerCrouching) return;
    lastOwnerCrouching = isNowCrouching;
    if (!isNowCrouching) return;

    const botPos = bot.entity?.position;
    if (!botPos || !entity.position || entity.position.distanceTo(botPos) > 14) return;

    crouchPressTimestamps = crouchPressTimestamps.filter((t) => now - t <= 2000);
    crouchPressTimestamps.push(now);
    if (crouchPressTimestamps.length >= 2 && now - lastCrouchReplyAt >= 6000) {
      crouchPressTimestamps = [];
      lastCrouchReplyAt = now;
      lastSneakGreetAt = now;
      trigger('sneak_greet');
    }
  }

  function onEntityCrouch(entity) {
    recordCrouchToggle(entity, true);
  }

  function onEntityUncrouch(entity) {
    recordCrouchToggle(entity, false);
  }

  function onEntityUpdate(entity) {
    if (!isOwnerEntity(entity)) return;
    const flags = entity.metadata?.[0];
    if (typeof flags === 'number') {
      recordCrouchToggle(entity, (flags & 0x02) !== 0);
    }
  }

  function onPlayerJoined(player) {
    if (!player?.username || player.username === bot.username) return;
    const targetName = resolveOwnerName();
    if (targetName && targetName !== 'YourMainMCName' && player.username.toLowerCase() !== targetName.toLowerCase()) {
      return;
    }
    lastJoinAt = Date.now();
    wasOwnerFar = true;
  }

  bot.on('entityCrouch', onEntityCrouch);
  bot.on('entityUncrouch', onEntityUncrouch);
  bot.on('entityUpdate', onEntityUpdate);
  bot.on('playerJoined', onPlayerJoined);

  const tickTimer = setInterval(() => {
    if (stopped) return;
    if (!isEnabled()) {
      pendingTrigger = null;
      resetControls();
      return;
    }

    const now = Date.now();

    if (pendingTrigger) {
      if (now > pendingTrigger.expiresAt) {
        pendingTrigger = null;
      } else if (isStrictlyIdle() && !performingGesture) {
        const { eventName } = pendingTrigger;
        pendingTrigger = null;
        executeEvent(eventName).catch(() => {});
        return;
      }
    }

    if (performingGesture || !isStrictlyIdle()) return;

    const botPos = bot.entity.position;
    const ownerEnt = findOwnerEntity();

    if (ownerEnt?.position) {
      const dist = ownerEnt.position.distanceTo(botPos);
      if (dist > 14) {
        wasOwnerFar = true;
      } else if (dist <= 8 && (wasOwnerFar || now - lastJoinAt <= 12000) && now - lastSneakGreetAt >= 45000) {
        wasOwnerFar = false;
        lastSneakGreetAt = now;
        executeEvent('sneak_greet').catch(() => {});
        return;
      }

      const recentChat = now - Number(getLastPlayerChatAt?.() || 0) <= 6000;
      if (dist <= 6 || (recentChat && dist <= 18)) {
        if (now - lastEyeTrackAt >= 450) {
          lastEyeTrackAt = now;
          const eyeY = Number.isFinite(ownerEnt.eyeHeight) ? ownerEnt.eyeHeight : 1.62;
          bot.lookAt(ownerEnt.position.offset(0, eyeY, 0), false).catch(() => {});
        }
        return;
      }
    } else {
      wasOwnerFar = true;
    }

    if (now >= nextGlanceAt && now - lastEyeTrackAt >= 2500) {
      nextGlanceAt = now + randRange(4000, 9000);
      const roll = Math.random();
      if (roll < 0.4) {
        const candidates = Object.values(bot.entities ?? {}).filter((e) => {
          if (!e || e === bot.entity || !e.position) return false;
          const n = String(e.name || '').toLowerCase();
          if (n === 'item' || n === 'experience_orb' || n === 'xp_orb' || n === 'arrow') return false;
          return e.position.distanceTo(botPos) <= 12;
        });
        if (candidates.length > 0) {
          const picked = candidates[Math.floor(Math.random() * candidates.length)];
          const eyeY = Number.isFinite(picked.eyeHeight)
            ? picked.eyeHeight
            : (Number.isFinite(picked.height) ? picked.height * 0.8 : 0.9);
          bot.lookAt(picked.position.offset(0, eyeY, 0), false).catch(() => {});
          return;
        }
      }
      const curYaw = bot.entity.yaw ?? 0;
      if (roll < 0.65) {
        bot.look(curYaw + randRange(-1.1, 1.1), randRange(0.25, 0.55), false).catch(() => {});
      } else {
        bot.look(curYaw + randRange(-1.4, 1.4), randRange(-0.22, 0.25), false).catch(() => {});
      }
    }
  }, 350);

  function stop() {
    if (stopped) return;
    stopped = true;
    gestureEpoch += 1;
    pendingTrigger = null;
    clearInterval(tickTimer);
    bot.removeListener('entityCrouch', onEntityCrouch);
    bot.removeListener('entityUncrouch', onEntityUncrouch);
    bot.removeListener('entityUpdate', onEntityUpdate);
    bot.removeListener('playerJoined', onPlayerJoined);
    resetControls();
  }

  return {
    stop,
    trigger,
  };
}
