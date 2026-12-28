import { requestReunion, safeReunionTarget } from './companionSafety.js';
import { getBotDimension } from './netherSurvival.js';
import { resolvePlayerTarget } from './playerTarget.js';
import { findUsableElytra, resolveStartFallFlyingActionId } from './elytraFlight.js';
import { isEntityGliding } from './gliding.js';
import { activeEffect, combatPotion } from './opKitManager.js';
import { combatFood, walkable } from './tacticalCombat.js';

const landmarks = [
  ['end_city', '末地城', 96, ['purpur_block', 'purpur_pillar', 'end_stone_bricks']],
  ['end_gateway', '末地折跃门', 24, ['end_gateway']],
];

function discover(bot, memory) {
  const found = [];
  for (const [kind, label, radius, blocks] of landmarks) {
    const matching = blocks.map(name => bot.registry.blocksByName[name]?.id).filter(Number.isInteger);
    if (!matching.length) continue;
    const p = bot.findBlock({ matching, maxDistance: 32 })?.position;
    if (!p || memory.getLandmarks().some(m => m.dimension === 'the_end' && m.category === kind &&
      Math.hypot(m.x - p.x, m.z - p.z) <= radius)) continue;
    memory.addLandmark(`${label}(${p.x},${p.z})`, p, kind, 'the_end');
    found.push(label);
  }
  return found;
}

function levitating(bot) {
  const id = bot.registry?.effectsByName?.Levitation?.id ?? 24;
  return Object.entries(bot.entity.effects ?? {}).some(([key, e]) => e && e.duration !== 0 &&
    (Number(e.id ?? key) === id || /levitation/i.test(e.name ?? key)));
}

// Return the air cell above the first surface. Never treat unloaded chunks as confirmed void.
function below(bot, cell, minY) {
  for (let y = cell.y; y >= minY; y--) {
    const p = cell.offset(0, y - cell.y, 0);
    const b = bot.blockAt(p);
    if (!b) return;
    if (b.boundingBox === 'block') return p.offset(0, 1, 0);
    if (/water|lava/.test(b.name)) return p;
  }
  return null;
}

// During levitation favour the interior of a platform over an isolated ledge.
// Reuse the same short search to choose a reachable shore before opening wings.
function platform(bot, owner, glide) {
  const pos = bot.entity.position;
  const cell = pos.floored();
  let best, score = -Infinity;
  for (let x = -3; x <= 3; x++) {
    for (let z = -3; z <= 3; z++) {
      const p = below(bot, cell.offset(x, 0, z), Math.max(bot.game.minY ?? 0, cell.y - 24));
      if (!p || !walkable(bot, p) || p.y > pos.y || (glide && pos.y - p.y < 2)) continue;
      const dx = p.x + 0.5 - pos.x, dz = p.z + 0.5 - pos.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 0.5 && bot.world?.raycast(pos.offset(0, 0.8, 0),
        pos.offset(dx, 0, dz).minus(pos).normalize(), distance)) continue;
      const material = bot.blockAt(p.offset(0, -1, 0)).name;
      let value = -distance - (pos.y - p.y) * 0.25 + (/^purpur_|^end_stone/.test(material) ? 2 : 0);
      if (owner) value -= Math.min(6, p.distanceTo(owner.position) * 0.2);
      for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (walkable(bot, p.offset(sx, 0, sz))) value += 1.5;
      }
      if (value > score) {
        score = value;
        best = p.offset(0.5, 0, 0.5);
      }
    }
  }
  return best;
}

function steer(bot, target, glide = false) {
  const pos = bot.entity.position;
  // Account for horizontal inertia so we brake before sailing past a narrow ledge.
  const velocity = bot.entity.velocity;
  const dx = target ? target.x - pos.x - (glide ? 0 : 5 * (velocity?.x ?? 0)) : 0;
  const dz = target ? target.z - pos.z - (glide ? 0 : 5 * (velocity?.z ?? 0)) : 0;
  const move = Math.hypot(dx, dz) > 0.45;
  if (move || glide) bot.look(move ? Math.atan2(-dx, -dz) : bot.entity.yaw, glide ? 0.18 : 0, true).catch(() => {});
  bot.setControlState('forward', move && !glide);
  bot.setControlState('jump', false);
  bot.setControlState('sprint', false);
}

function slowPotion(item) {
  if (!['potion', 'splash_potion'].includes(item.name)) return false;
  const c = item.componentMap?.get?.('potion_contents') ??
    item.components?.find(v => v.type === 'potion_contents') ?? item.potionContents;
  return ['slow_falling', 'long_slow_falling'].includes(combatPotion(item)) ||
    [40, 41].includes((c?.data ?? c)?.potionId);
}

function waterSite(bot, p) {
  if (getBotDimension(bot) === 'the_nether' || !/^(air|cave_air|void_air)$/.test(bot.blockAt(p)?.name)) return false;
  const floor = bot.blockAt(p.offset(0, -1, 0));
  if (floor?.boundingBox !== 'block' || !/^(?:purpur_block|purpur_pillar|end_stone|end_stone_bricks|stone|dirt|grass_block|cobblestone|deepslate|sand|gravel|obsidian|granite|andesite|diorite|netherrack|blackstone|.*_planks)$/.test(floor.name)) return false;
  for (let x = -1; x <= 1; x++) {
    for (let z = -1; z <= 1; z++) {
      const q = p.offset(x, 0, z);
      if (bot._isProtectedBuildingBlock?.(q.x, q.y, q.z) ||
          bot.blockAt(q.offset(0, -1, 0))?.name === 'farmland' ||
          /redstone|torch|rail|chest|hopper|shulker_box|button|lever|repeater|comparator/.test(bot.blockAt(q)?.name)) return false;
    }
  }
  return true;
}

// One physics listener owns movement only from takeoff/fall through landing.
// Equipment and item acknowledgements must never block the next void check.
export function attachEndExploration(bot, { getOwner, isBusy, structuredMemory, say } = {}) {
  let fall, nextScan = 0, nextHint = 0, nextDiscovery = 0;
  let peak, recovery;
  const items = () => bot.inventory.items();
  const current = state => state === fall && bot.health > 0 && getBotDimension(bot) === state.dimension;

  function action(state, fn) {
    if (state.pending) return;
    state.pending = true;
    fn().catch(() => {}).finally(() => { state.pending = false; });
  }

  function reset() {
    if (fall?.autoEat) bot.autoEat.enableAuto();
    if (fall) bot.setControlState('forward', false);
    fall = peak = recovery = undefined;
  }

  function land(state, now) {
    const p = state.water;
    state.landedAt ??= now;
    if (p && now - state.landedAt < 900 && bot.entity.position.distanceTo(p) < 2.5) {
      const source = bot.blockAt(p);
      const bucket = items().find(i => i.name === 'bucket');
      if (bucket && source?.name === 'water' && Number(source.getProperties?.()?.level ?? source.metadata) === 0) {
        action(state, async () => {
          if (bot.heldItem?.name !== 'bucket') await bot.equip(bucket, 'hand');
          await bot.lookAt(p.offset(0.5, 0.25, 0.5), true);
          if (!current(state) || bot.heldItem?.name !== 'bucket' || bot.blockAt(p)?.name !== 'water') return;
          bot.activateItem();
          state.water = null;
        });
      }
      return;
    }
    reset();
    recovery = { health: state.health, until: now + 1200 };
  }

  function openWings(state, wings, target, now) {
    state.glideAt = now;
    state.target = target;
    action(state, async () => {
      if (bot.inventory.slots[6] !== wings) await bot.equip(wings, 'torso');
      if (!current(state) || bot.entity.onGround || levitating(bot) || bot.inventory.slots[6]?.name !== 'elytra') return;
      steer(bot, target, true);
      // The 1.21.11 command id changed from 8 to 6.
      if (bot._client?.write) bot._client.write('entity_action', {
        entityId: bot.entity.id, actionId: resolveStartFallFlyingActionId(bot), jumpBoost: 0,
      });
      else await bot.elytraFly();
    });
  }

  function useOnce(state, item, now) {
    state.used = item.name;
    state.useAt = now;
    action(state, async () => {
      await bot.equip(item, 'hand');
      if (!current(state) || bot.entity.onGround || bot.heldItem?.name !== item.name) return;
      state.using = true;
      if (item.name === 'splash_potion') await bot.look(bot.entity.yaw, -Math.PI / 2, true);
      // Mineflayer's consume() refuses chorus fruit at full hunger.
      if (current(state) && !bot.entity.onGround) bot.activateItem();
    });
  }

  function tick() {
    const e = bot.entity;
    if (!e?.position || bot.health <= 0 || isBusy?.()) return reset();
    const now = Date.now(), dimension = getBotDimension(bot);
    if (fall && dimension !== fall.dimension) reset();
    const name = getOwner?.();
    const up = levitating(bot);
    if (!up && (e.onGround || e.isInWater)) {
      if (fall) land(fall, now);
      peak = e.position.y;
      if (recovery && now <= recovery.until && bot.health < recovery.health && !bot.autoEat?.isEating) {
        const food = combatFood(bot);
        recovery = null;
        if (food && bot.autoEat?.eat) bot.autoEat.eat({ food }).catch(() => {});
        else if (food) bot.equip(food, 'hand').then(() => {
          if (!fall && !isBusy?.() && bot.heldItem?.name === food.name) return bot.consume();
        }).catch(() => {});
      }
      if (!fall && name && dimension === 'the_end' && structuredMemory && now >= nextScan) {
        nextScan = now + 10000;
        const found = discover(bot, structuredMemory);
        if (found.length && now >= nextDiscovery) {
          nextDiscovery = now + 30000;
          say?.(`主人，发现${found.join('和')}啦，位置记好啦喵~`);
        }
      }
      return;
    }

    const pos = e.position;
    peak = Math.max(peak ?? pos.y, pos.y);
    if (!fall && !up && (!(e.velocity?.y < -0.35) || isEntityGliding(bot))) return;
    const minY = bot.game.minY ?? (dimension === 'overworld' ? -64 : 0);
    const landing = up ? undefined : below(bot, pos.floored(), minY);
    const critical = dimension === 'the_end' && pos.y < 12 && e.velocity?.y < -0.35;
    if (!fall && !up && !critical && (landing === undefined || (landing && peak - landing.y < 4))) return;
    if (!fall) {
      fall = { dimension, health: bot.health, autoEat: bot.autoEat?.enabled };
      if (fall.autoEat) bot.autoEat.disableAuto();
      if (bot.autoEat?.isEating) bot.autoEat.cancelEat();
      bot.pathfinder?.setGoal(null);
      bot.clearControlStates?.();
    }
    const state = fall;
    const owner = name && resolvePlayerTarget(bot, name).entity;
    if (up) {
      if (now >= nextHint) {
        nextHint = now + 30000;
        say?.('呀，被潜影贝打得飘起来啦喵~');
      }
      if (!state.nextDrift || now >= state.nextDrift) {
        state.nextDrift = now + 250;
        state.target = platform(bot, owner, false);
      }
      steer(bot, state.target);
      return;
    }

    steer(bot, state.target, isEntityGliding(bot));
    if (!(e.velocity?.y < 0)) return;
    const abyss = critical || landing === null;
    if (!abyss && (!landing || peak - landing.y < 4 || activeEffect(bot, 'SlowFalling', 27))) return;

    if (abyss) {
      // Only rely on wings if there's a reachable platform and the server confirms flight.
      if (!critical && !state.glideAt && !state.pending) {
        const wings = findUsableElytra(bot, 1);
        const target = wings && platform(bot, owner, true);
        if (target) openWings(state, wings, target, now);
      }
      if (!critical && state.glideAt && (now - state.glideAt < 250 ||
          (isEntityGliding(bot) && now - state.glideAt < 1500))) return;
      const fruit = items().find(i => i.name === 'chorus_fruit');
      if (fruit && !state.used && !state.pending) useOnce(state, fruit, now);
      if (!critical && state.used === 'chorus_fruit' && (state.using || state.pending) && now - state.useAt < 1750 &&
          pos.y - minY > 40) return;
      if (owner && safeReunionTarget(bot, owner)) requestReunion(bot, name, now, true);
      return;
    }

    if (state.pending || state.water || isEntityGliding(bot) || /water/.test(bot.blockAt(landing)?.name)) return;
    const bucket = dimension !== 'the_nether' && items().find(i => i.name === 'water_bucket');
    if (bucket && waterSite(bot, landing)) {
      if (pos.y - landing.y > 3 && bot.heldItem?.name === 'water_bucket') return;
      action(state, async () => {
        if (bot.heldItem?.name !== 'water_bucket') await bot.equip(bucket, 'hand');
        if (!current(state) || bot.entity.position.y - landing.y > 3) return;
        await bot.look(bot.entity.yaw, -Math.PI / 2, true);
        const here = bot.entity.position;
        if (!current(state) || bot.entity.onGround || levitating(bot) || here.y < landing.y || here.y - landing.y > 3 ||
            bot.heldItem?.name !== 'water_bucket' ||
            Math.floor(here.x) !== landing.x || Math.floor(here.z) !== landing.z || !waterSite(bot, landing)) return;
        bot.activateItem();
        state.water = landing;
      });
      return;
    }
    if (!state.used) {
      const item = items().find(slowPotion) ?? items().find(i => i.name === 'chorus_fruit');
      if (item) return useOnce(state, item, now);
    }
    if (!state.glideAt && (!state.used || now - state.useAt > 1750)) {
      const wings = findUsableElytra(bot, 1);
      if (wings) openWings(state, wings, landing.offset(0.5, 0, 0.5), now);
    }
  }

  bot.on('physicsTick', tick);
  bot.on('respawn', reset);
  return {
    isRescuing: () => Boolean(fall),
    stop() {
      bot.removeListener('physicsTick', tick);
      bot.removeListener('respawn', reset);
      reset();
    },
  };
}
