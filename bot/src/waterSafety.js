import { requestReunion, safeReunionTarget, waterBlock } from './companionSafety.js';
import { resolvePlayerTarget } from './playerTarget.js';

const dimension = value => String(value ?? 'overworld').replace(/^minecraft:/, '');
const passable = block => block && block.boundingBox !== 'block' && !/lava|fire|magma|cactus|powder_snow/.test(block.name);

// Mineflayer 4.39 的 oxygenLevel 会被任意实体的 air_supply 包覆盖。
// 只看自己。1.21.11 未下发过这个字段时为满气 300 tick，溺水时会短暂为负。
export function selfOxygenLevel(bot) {
  const index = bot?.registry?.entitiesByName?.player?.metadataKeys?.indexOf('air_supply') ?? -1;
  const metadata = bot?.entity?.metadata;
  if (index < 0 || !metadata) return bot?.oxygenLevel;
  const air = metadata[index] ?? 300;
  return Math.max(0, Math.min(20, Math.round(air / 15)));
}

export function hasWaterBreathing(bot) {
  return Object.entries(bot.entity.effects ?? {}).some(([key, effect]) => {
    const id = effect?.id ?? key;
    const name = bot.registry?.effects?.[id]?.name ?? effect?.name ?? id;
    return /^(waterbreathing|conduitpower)$/i.test(String(name).replace(/^minecraft:|_/g, ''));
  });
}

function openColumn(bot, eye) {
  // Only scan loaded water. Even deep oceans have a bounded search cost.
  for (let dy = 0; dy <= 64; dy++) {
    const block = bot.blockAt(eye.offset(0, dy, 0));
    if (!passable(block)) return false;
    if (!waterBlock(block)) return true;
  }
  return false;
}

// Search reachable columns in walking distance order so a gap behind a wall
// doesn't send us straight into the wall. Steer to the first turn only.
export function waterEscape(bot, eye, findShore) {
  if (openColumn(bot, eye)) return { target: findShore?.(bot), vertical: true };
  const queue = [{ pos: eye, distance: 0 }];
  const seen = new Set([eye.toString()]);
  for (const { pos, distance, first } of queue) {
    if (distance >= 4) continue;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const next = pos.offset(dx, 0, dz);
      if (seen.has(next.toString())) continue;
      seen.add(next.toString());
      if (!passable(bot.blockAt(next))) continue;
      const target = first ?? next.offset(0.5, 0, 0.5);
      const floor = bot.blockAt(next.offset(0, -1, 0));
      if (!passable(floor)) {
        if (floor?.boundingBox === 'block' && !/magma|cactus/.test(floor.name) &&
            openColumn(bot, next) && passable(bot.blockAt(next.offset(0, 1, 0)))) return { target };
        continue;
      }
      if (openColumn(bot, next)) return { target };
      queue.push({ pos: next, distance: distance + 1, first: target });
    }
  }
  return null;
}

export function attachWaterSafety(bot, { getOwner, baseState, findShore, say, onEscapeCommand, now = Date.now } = {}) {
  let rescue = null;
  let lastCommand = -Infinity;
  let lastNotice = -Infinity;

  function release() {
    if (!rescue) return;
    rescue = null;
    bot.setControlState('jump', false);
    bot.setControlState('forward', false);
  }

  function emergency(time) {
    if (time - lastCommand < 5000) return;
    const name = getOwner?.();
    const owner = name && resolvePlayerTarget(bot, name).entity;
    const reunion = safeReunionTarget(bot, owner);
    if (reunion) {
      if (!requestReunion(bot, name, time, true)) return;
    } else {
      const home = baseState?.getHome();
      if (!home || dimension(home.dimension) !== dimension(bot.game?.dimension)) return;
      bot.chat('/home');
    }
    lastCommand = time;
    onEscapeCommand?.();
    if (time - lastNotice >= 30000) {
      lastNotice = time;
      say?.(reunion ? '水下快没气了，来你身边换口气喵。' : '水下快没气了，先回家换口气喵。');
    }
  }

  function tick() {
    const oxygen = selfOxygenLevel(bot);
    const entity = bot.entity;
    if (!entity?.position || !(bot.health > 0) || !Number.isFinite(oxygen) || oxygen < 0 ||
        oxygen >= 16 || (!rescue && oxygen > 10) || hasWaterBreathing(bot)) return release();
    const eye = entity.position.offset(0, entity.eyeHeight ?? 1.62, 0).floored();
    const head = bot.blockAt(eye);
    const submerged = waterBlock(head) || (!head && entity.isInWater);
    if (!submerged && (!rescue || !entity.isInWater)) return release();

    const time = now();
    if (!rescue) {
      rescue = { start: time, scanAt: time };
      bot.pathfinder?.setGoal?.(null);
      bot.clearControlStates?.();
    } else if (bot.pathfinder?.goal) {
      bot.pathfinder.setGoal(null);
    }
    // At the surface keep floating until the air supply has refilled.
    if (!submerged) {
      rescue.start = time;
      rescue.scanAt = time;
      bot.setControlState('forward', false);
      bot.setControlState('jump', true);
      return;
    }
    if (time >= rescue.scanAt || !eye.equals(rescue.eye)) {
      rescue.eye = eye;
      rescue.scanAt = time + 400;
      rescue.route = waterEscape(bot, eye, findShore);
    }
    const route = rescue.route;
    if ((!route && oxygen <= 8) || (oxygen <= 4 && time - rescue.start >= 2000) || oxygen <= 2) emergency(time);
    const target = route?.target;
    const forward = Boolean(target && (!route.vertical || (time - rescue.start) % 500 < 150));
    if (forward) {
      const delta = target.minus(entity.position);
      bot.look?.(Math.atan2(-delta.x, -delta.z), 0, true)?.catch(() => {});
    }
    bot.setControlState('forward', forward);
    bot.setControlState('jump', true);
  }

  bot.on('physicsTick', tick);
  bot.on('respawn', release);
  bot.on('death', release);
  return {
    isRescuing: () => Boolean(rescue),
    stop() {
      bot.removeListener('physicsTick', tick);
      bot.removeListener('respawn', release);
      bot.removeListener('death', release);
      release();
    },
  };
}
