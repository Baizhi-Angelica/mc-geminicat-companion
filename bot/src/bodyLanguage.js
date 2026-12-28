/**
 * 0ms 本地肢体语言模块（不调 LLM）：
 * 眼神追踪、闲置张望、蹲起礼仪、点头/摇头、出货蹦跳。
 * 严格遵循安全约束：仅在 Bot 完全空闲（未寻路、未挖掘、未战斗、未睡觉、未执行宏）时操作控制状态，
 * 并在动作结束或中断时立即复位 sneak / jump。
 */

import { resolvePlayerTarget } from './playerTarget.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randRange(min, max) {
  return min + Math.random() * (max - min);
}

/**
 * 18 组移植自酒狐素材与原案的情景表情动作定义：
 * - 自动联动 Paper /geminicat_emote（头顶 TextDisplay 气泡 + 粒子）与 CPM 3D 骨骼动画
 * - 同时在 Mineflayer 端执行对应头部关键帧与身体节奏
 */
export const EMOTE_PRESETS = Object.freeze({
  happy: { durationTicks: 64, kind: 'nod_happy', source: 'foxdream:daily/laugh_adult' },
  fed_happy: { durationTicks: 45, kind: 'fed_happy', source: 'foxdream:feed/喂食反馈-成年' },
  starry: { durationTicks: 55, kind: 'celebrate_jump', source: 'original_concept:starry' },
  shy: { durationTicks: 55, kind: 'shy_lookdown', source: 'jiuhu:daliy_action:see_nothing_beginning' },
  sing: { durationTicks: 65, kind: 'sway_sing', source: 'original_concept:sing' },
  question: { durationTicks: 55, kind: 'tilt_question', source: 'jiuhu:qusetion:啊_问号' },
  beg: { durationTicks: 50, kind: 'beg_hop', source: 'foxdream:daily/beg_adult' },
  offer: { durationTicks: 50, kind: 'offer_swing', source: 'jiuhu:交易:这个呢' },
  offer_food: { durationTicks: 200, kind: 'offer_food_hold', source: 'foxdream:daily/vault_gift_adult:beg3' },
  clean_ears: { durationTicks: 55, kind: 'clean_ears', source: 'foxdream:daily/clean_ear_adult' },
  cry: { durationTicks: 65, kind: 'crouch_cry', source: 'foxdream:daily/sad_adult' },
  angry: { durationTicks: 50, kind: 'angry_shake', source: 'jiuhu:daliy_action:angry' },
  illness: { durationTicks: 60, kind: 'dizzy_illness', source: 'jiuhu:illness:illness' },
  sleepy: { durationTicks: 70, kind: 'sleepy_nod', source: 'foxdream:nap_adult_standing_nod' },
  request_pet: { durationTicks: 55, kind: 'request_pet', source: 'foxdream:interaction/request_pet' },
  request_hug: { durationTicks: 55, kind: 'request_hug', source: 'foxdream:interaction/request_hug' },
  complain: { durationTicks: 50, kind: 'complain_pout', source: 'jiuhu:daliy_action:complaining_arms' },
  peek: { durationTicks: 55, kind: 'peek_playful', source: 'jiuhu:daliy_action:see_nothing' },
});

const SUPPORTED_EVENTS = new Set([
  'nod',
  'shake',
  'celebrate',
  'sneak_greet',
  ...Object.keys(EMOTE_PRESETS),
]);

const RATION_REQUESTS = [
  '主人，猫猫的小饭袋空啦！刚从箱子里拿了一份，能再帮我装满嘛？',
  '喵呜，随身的口粮吃光光了……主人再投喂几口好不好呀？',
  '主人，伸爪爪讨饭啦～包里最后一口也吃完了，再分我一点嘛！',
  '猫猫把口袋翻了个底朝天，只剩面包屑啦。主人给我添点饭好不好喵？',
  '咕噜噜……主人听见了吗？猫猫的饭吃完啦，想要一大份加餐喵！',
];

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
  let offeringFood = false;
  let deferredEmote = null;
  let replayAfter = 0;
  let controlsDirty = false;

  let lastEyeTrackAt = 0;
  let nextGlanceAt = Date.now() + randRange(4000, 9000);
  const SNEAK_GREET_COOLDOWN_MS = Math.max(600000, Number(process.env.SNEAK_GREET_COOLDOWN_MS || 720000) || 720000);
  let lastSneakGreetAt = 0;
  let lastCrouchReplyAt = 0;
  let lastEmoteCmdAt = 0;
  let lastAutoBegAt = 0;
  let askedForRations = false;
  let previousRequest = '';
  let remainingRequests = [];

  function requestRations(say) {
    if (stopped || askedForRations) return false;
    // 每五句随机不放回，换轮也不连说同一句。身体动作关闭时仍然能用文字讨饭。
    if (!remainingRequests.length) remainingRequests = [...RATION_REQUESTS];
    const choices = remainingRequests.filter(line => line !== previousRequest);
    const line = choices[Math.floor(Math.random() * choices.length)];
    if (!say(line)) return false;
    remainingRequests.splice(remainingRequests.indexOf(line), 1);
    previousRequest = line;
    askedForRations = true;
    lastAutoBegAt = Date.now();
    trigger('beg', { force: true });
    return true;
  }
  let lastNightSleepyAt = 0;
  let nextIdleCuteAt = Date.now() + randRange(35000, 70000);
  let lastJoinAt = 0;
  let wasOwnerFar = true;

  let lastOwnerCrouching = false;
  let crouchPressTimestamps = [];

  function setBodyControl(control, state) {
    if (!bot || typeof bot.setControlState !== 'function') return;
    if (state) controlsDirty = true;
    bot.setControlState(control, state);
  }

  function resetControls() {
    if (!controlsDirty) return;
    controlsDirty = false;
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
    return resolvePlayerTarget(bot, resolveOwnerName()).entity;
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
        setBodyControl('sneak', true);
        await sleep(160);
        setBodyControl('sneak', false);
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

  function isStandingOnFarmland() {
    const pos = bot?.entity?.position;
    if (!pos || typeof bot?.blockAt !== 'function') return false;
    return bot.blockAt(pos.offset(0, -0.2, 0))?.name === 'farmland'
      || bot.blockAt(pos.offset(0, -1, 0))?.name === 'farmland';
  }

  async function performCelebrate() {
    if (isStandingOnFarmland()) return await performNod();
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
        if (!canContinue() || isStandingOnFarmland()) break;
        setBodyControl('jump', true);
        await sleep(170);
        setBodyControl('jump', false);
        if (i === 0) {
          await sleep(430);
        }
      }
    });
  }

  function dispatchServerEmote(emoteId, durationTicks = 55, { force = false, recipient = '', foodId = '' } = {}) {
    if (!bot?.username || typeof bot.chat !== 'function') return;
    const now = Date.now();
    if (!force && now - lastEmoteCmdAt < 1000) return;
    lastEmoteCmdAt = now;
    const closing = emoteId === 'offer_food' && durationTicks === 0;
    const safeTicks = closing ? 0 : Math.max(20, Math.round(Number(durationTicks) || 55));
    const safeRecipient = String(recipient || '').trim().replace(/[^a-zA-Z0-9_]/g, '');
    const dish = /^[a-z0-9_]+$/.test(foodId) ? ' ' + foodId : '';
    const suffix = safeRecipient ? ` ${safeRecipient}${dish}` : '';
    try {
      bot.chat(`/geminicat_emote ${bot.username} ${emoteId} ${safeTicks}${suffix}`);
    } catch {
      // ignore if disconnected
    }
  }

  async function performEmotePreset(emoteId, { skipServerEmote = false, force = false, durationTicks } = {}) {
    const preset = EMOTE_PRESETS[emoteId];
    if (!preset) return false;
    if (!skipServerEmote) {
      dispatchServerEmote(emoteId, durationTicks ?? preset.durationTicks, { force });
    }

    return await runGesture(async (canContinue) => {
      const baseYaw = bot.entity.yaw ?? 0;
      const basePitch = Math.max(-0.5, Math.min(0.5, bot.entity.pitch ?? 0));

      const lookSeq = async (steps, delayMs = 150) => {
        for (const [dy, dp] of steps) {
          if (!canContinue()) break;
          const nextPitch = Math.max(-1.35, Math.min(1.35, basePitch + dp));
          try {
            await bot.look(baseYaw + dy, nextPitch, true);
          } catch {
            break;
          }
          await sleep(delayMs);
        }
      };

      switch (preset.kind) {
        case 'nod_happy':
          await lookSeq([[0, -0.22], [0.08, 0.14], [-0.08, -0.2], [0, 0]], 115);
          break;
        case 'celebrate_jump':
          if (isStandingOnFarmland()) {
            await lookSeq([[0, -0.22], [0.08, 0.14], [-0.08, -0.2], [0, 0]], 115);
          } else {
            for (let i = 0; i < 2; i++) {
              if (!canContinue() || isStandingOnFarmland()) break;
              setBodyControl('jump', true);
              await sleep(160);
              setBodyControl('jump', false);
              await sleep(360);
            }
          }
          break;
        case 'shy_lookdown':
          await lookSeq([[0.18, 0.35], [-0.18, 0.42], [0.12, 0.35], [0, 0.1]], 180);
          break;
        case 'sway_sing':
          await lookSeq([[0.28, -0.08], [-0.28, -0.08], [0.24, -0.12], [-0.24, -0.06], [0, 0]], 220);
          break;
        case 'tilt_question':
          await lookSeq([[0.32, -0.14], [0.35, -0.16], [0, 0]], 380);
          break;
        case 'beg_hop':
          if (!isStandingOnFarmland()) {
            setBodyControl('jump', true);
            await sleep(140);
            setBodyControl('jump', false);
          }
          await lookSeq([[0.18, -0.18], [-0.18, -0.18], [0, 0]], 160);
          break;
        case 'offer_swing':
          try { bot.swingArm?.('right'); } catch {}
          await lookSeq([[0, -0.12], [0, 0.08], [0, 0]], 150);
          break;
        case 'offer_food_hold':
          // 保持双手捧食 CPM 骨骼姿势，不调用 bot.swingArm('right') 以免破坏双手合拢造型
          await lookSeq([[0, -0.08], [0.06, -0.02], [-0.06, -0.02], [0, 0]], 260);
          break;
        case 'fed_happy':
          await lookSeq([[0, -0.2], [0.1, -0.12], [-0.1, -0.12], [0, 0]], 120);
          break;
        case 'request_pet':
          await lookSeq([[0.12, -0.22], [-0.12, -0.22], [0, -0.15], [0, 0]], 190);
          break;
        case 'request_hug':
          await lookSeq([[0.08, -0.1], [-0.08, -0.1], [0, 0]], 210);
          break;
        case 'complain_pout':
          await lookSeq([[0.28, 0.06], [-0.28, 0.06], [0.18, 0.04], [0, 0]], 125);
          break;
        case 'peek_playful':
          await lookSeq([[0.24, -0.05], [-0.24, -0.05], [0.16, -0.08], [0, 0]], 200);
          break;
        case 'clean_ears':
          try { bot.swingArm?.('right'); } catch {}
          await lookSeq([[-0.26, 0.18], [-0.32, 0.24], [-0.22, 0.16], [0, 0]], 210);
          break;
        case 'crouch_cry':
          setBodyControl('sneak', true);
          await lookSeq([[0.12, 0.55], [-0.12, 0.58], [0.08, 0.52], [0, 0.2]], 260);
          setBodyControl('sneak', false);
          break;
        case 'angry_shake':
          await lookSeq([[0.42, -0.05], [-0.42, -0.05], [0.34, -0.05], [-0.34, -0.05], [0, 0]], 85);
          break;
        case 'dizzy_illness':
          await lookSeq([[0.25, 0.32], [-0.25, 0.38], [0.15, 0.35], [0, 0.12]], 260);
          break;
        case 'sleepy_nod':
          await lookSeq([[0, 0.48], [0, 0.18], [0, 0.55], [0, 0.2]], 340);
          break;
        default:
          break;
      }
    });
  }

  async function executeEvent(eventName, { skipServerEmote = false } = {}) {
    if (EMOTE_PRESETS[eventName]) {
      return await performEmotePreset(eventName, { skipServerEmote });
    }
    switch (eventName) {
      case 'nod':
        return await performNod();
      case 'shake':
        return await performShake();
      case 'celebrate':
        if (!skipServerEmote) dispatchServerEmote('starry', 55);
        return await performCelebrate();
      case 'sneak_greet':
        if (!skipServerEmote) dispatchServerEmote('happy', 45);
        return await performSneakGreet();
      default:
        return false;
    }
  }

  function closeFoodOffer() {
    if (!offeringFood) return;
    offeringFood = false;
    gestureEpoch++;
    if (pendingTrigger?.eventName === 'offer_food') pendingTrigger = null;
    dispatchServerEmote('offer_food', 0, { force: true });
    // 优先显示交付反馈，之后只补播最后一次互动。
    replayAfter = Date.now() + 3500;
  }

  function trigger(eventName, { force = false, durationTicks, recipient = '', foodId = '' } = {}) {
    if (stopped) return false;
    if (!SUPPORTED_EVENTS.has(eventName)) return false;
    const isOfferFood = eventName === 'offer_food';
    const enabled = isEnabled();
    // offer_food 负责驱动 Paper 端 10 秒右键领取美食窗口，不受日常卖萌肢体语言开关禁用影响
    if (!enabled && !isOfferFood) return false;
    if (offeringFood && !isOfferFood) {
      deferredEmote = { eventName, durationTicks };
      return true;
    }
    if (isOfferFood) {
      offeringFood = true;
      gestureEpoch++;
      pendingTrigger = null;
    }

    const customDurationTicks = Number.isFinite(Number(durationTicks))
      ? Math.max(20, Math.round(Number(durationTicks)))
      : null;

    // Paper 头顶表情气泡 + CPM 3D 骨骼表情动画绝不抢占行走/战斗/挖掘控制，因此无论是否空闲都立刻触发！
    if (EMOTE_PRESETS[eventName]) {
      dispatchServerEmote(
        eventName,
        customDurationTicks ?? EMOTE_PRESETS[eventName].durationTicks,
        { force: Boolean(force || isOfferFood), recipient: isOfferFood ? recipient : '', foodId }
      );
    } else if (eventName === 'celebrate') {
      dispatchServerEmote('starry', customDurationTicks ?? 55, { force: Boolean(force) });
    } else if (eventName === 'sneak_greet') {
      dispatchServerEmote('happy', customDurationTicks ?? 45, { force: Boolean(force) });
    }

    if (!enabled) return true;

    if (isStrictlyIdle() && !performingGesture) {
      pendingTrigger = null;
      executeEvent(eventName, { skipServerEmote: true }).catch(() => {});
      return true;
    }

    // 若当前正在收尾挖掘/钓鱼等短动作，缓存短暂延迟动作待空闲后补齐肢体动作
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
    // 海带等小份口粮可能要连吃几次，恢复饱食后才允许下一轮提醒。
    if (bot.food >= (bot.autoEat?.opts?.minHunger ?? 16)) askedForRations = false;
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
        executeEvent(eventName, { skipServerEmote: true }).catch(() => {});
        return;
      }
    }

    if (offeringFood || now < replayAfter) return;
    if (deferredEmote) {
      const { eventName, durationTicks } = deferredEmote;
      deferredEmote = null;
      trigger(eventName, { force: true, durationTicks });
      return;
    }
    if (performingGesture || !isStrictlyIdle()) return;

    const botPos = bot.entity.position;
    const ownerEnt = findOwnerEntity();

    if (ownerEnt?.position) {
      const dist = ownerEnt.position.distanceTo(botPos);
      if (dist > 14) {
        wasOwnerFar = true;
      } else if (dist <= 8) {
        const shouldGreet = wasOwnerFar || now - lastJoinAt <= 12000;
        wasOwnerFar = false;
        if (shouldGreet && now - lastSneakGreetAt >= SNEAK_GREET_COOLDOWN_MS) {
          lastSneakGreetAt = now;
          executeEvent('sneak_greet').catch(() => {});
          return;
        }
      }

      // 近距离看到主人拿着美食/鱼/蛋糕/钻石，或猫猫肚子饿了 -> 卖萌讨食 (beg)
      if (now - lastAutoBegAt >= 65000) {
        const heldName = String(ownerEnt.heldItem?.name || '').toLowerCase();
        const temptingItem = /(cake|cookie|cod|salmon|cooked_|beef|porkchop|chicken|mutton|apple|berry|bread|pie|diamond|emerald|nether_star)/.test(heldName);
        const hungryNearOwner = dist <= 6 && (bot.food ?? 20) <= 12;
        if ((dist <= 4.5 && temptingItem) || hungryNearOwner) {
          lastAutoBegAt = now;
          executeEvent('beg').catch(() => {});
          return;
        }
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

    // 深夜空闲犯困打盹 (sleepy)
    const tod = bot.time?.timeOfDay ?? 0;
    if (tod >= 13000 && tod <= 22800 && now - lastNightSleepyAt >= 90000 && now - lastEyeTrackAt >= 4000) {
      lastNightSleepyAt = now;
      executeEvent('sleepy').catch(() => {});
      return;
    }

    // 平时闲置自主萌态：理耳朵 / 哼歌(晴天偏高) / 好奇歪头
    if (now >= nextIdleCuteAt && now - lastEyeTrackAt >= 3000) {
      nextIdleCuteAt = now + randRange(45000, 95000);
      const isSunnyDay = Boolean(bot.time?.isDay) && !bot.isRaining;
      const idlePool = isSunnyDay
        ? ['clean_ears', 'sing', 'sing', 'question', 'peek']
        : ['clean_ears', 'sing', 'question', 'peek', 'complain'];
      const pickedEmote = idlePool[Math.floor(Math.random() * idlePool.length)];
      executeEvent(pickedEmote).catch(() => {});
      return;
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
    closeFoodOffer();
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
    requestRations,
    closeFoodOffer,
  };
}
