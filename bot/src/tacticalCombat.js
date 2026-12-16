import { setTimeout as delay } from 'node:timers/promises';
import { Vec3 } from 'vec3';
import { extractMillItemTag } from './millenaireItemTag.js';
import { hasBuildTag, isPersonalOpTagged } from './opKitManager.js';
import { outsideOwnerFence, requestReunion, placeSurvivalBlock } from './companionSafety.js';
import { isInNether, needsLavaEscape } from './netherSurvival.js';

const BLOCKS = ['netherrack', 'cobblestone', 'cobbled_deepslate', 'dirt', 'coarse_dirt',
  'planks', 'stone', 'deepslate', 'blackstone', 'basalt', 'andesite', 'diorite', 'granite',
  'tuff', 'polished_basalt', 'bricks'];
function blockRank(name) {
  if (!name || name.startsWith('infested_')) return -1;
  if (name.endsWith('_planks')) return BLOCKS.indexOf('planks');
  if (name.endsWith('_bricks')) return BLOCKS.indexOf('bricks');
  return BLOCKS.indexOf(name);
}

export function tacticalBlock(items) {
  let best, rank = Infinity;
  for (const item of items) {
    const cost = blockRank(item?.name);
    if (cost >= 0 && cost < rank && ordinary(item)) {
      best = item;
      rank = cost;
    }
  }
  return best;
}

const FOOD = new Set(['cooked_beef', 'cooked_porkchop', 'bread', 'baked_potato', 'cooked_chicken',
  'cooked_mutton', 'cooked_cod', 'cooked_salmon', 'cooked_rabbit', 'pumpkin_pie', 'golden_carrot', 'apple', 'carrot']);
const MELEE_RANK = [
  'netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'golden_sword', 'wooden_sword',
  'trident', 'netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'golden_axe', 'wooden_axe',
];
function selectCombatSword(bot, inventory) {
  const norman = inventory.find(it => gear(it) === 'norman_sword');
  if (norman) return norman;
  const pickBest = (list) => {
    let best = null;
    let bestRank = Infinity;
    for (const it of list) {
      if (!it?.name) continue;
      const idx = MELEE_RANK.indexOf(it.name);
      const rank = idx >= 0 ? idx : (it.name.endsWith('_sword') ? 100 : it.name.endsWith('_axe') ? 200 : -1);
      if (rank >= 0 && rank < bestRank) {
        best = it;
        bestRank = rank;
      }
    }
    return best;
  };
  return pickBest(inventory) || pickBest(bot.inventory.items());
}
const RANGED = new Set(['skeleton', 'bogged', 'stray', 'pillager', 'blaze', 'ghast']);
const UP = new Vec3(0, 1, 0);
const perBot = new WeakMap();
export const inTacticalCombat = bot => Boolean(perBot.get(bot)?.active);
const gear = item => extractMillItemTag(item, ['geminicat:mill_gear'])?.id ?? item?.name;
const ordinary = item => item && !isPersonalOpTagged(item) && !hasBuildTag(item);
const stock = bot => bot.inventory.items().filter(ordinary);

export async function equipNormanArmor(bot, signal, combat = false) {
  const pieces = [['helmet', 'head'], ['chestplate', 'torso'], ['leggings', 'legs'], ['boots', 'feet']];
  for (const [i, [part, dest]] of pieces.entries()) {
    signal?.throwIfAborted();
    const wanted = 'norman_' + part;
    const worn = bot.inventory.slots?.[5 + i];
    if (gear(worn) === wanted || (isInNether(bot) && worn?.name === 'golden_' + part)) continue;
    const item = stock(bot).find(it => gear(it) === wanted);
    if (item) await bot.equip(item, dest);
  }
}

function clearRay(bot, from, to) {
  const delta = to.minus(from);
  const length = delta.norm();
  return length < 0.1 || !bot.world.raycast(from, delta.scaled(1 / length), length);
}

function aimAt(entity) {
  return entity.position.offset(0, (entity.height || 1.6) * 0.72, 0);
}

// The metadata indices are from minecraft-data 1.21.11. Never treat -1 (deflating) as truthy.
export function rankThreats(bot, isHostile, range, owner, previous = new Map()) {
  const pos = bot.entity.position;
  const eye = pos.offset(0, 1.62, 0);
  const threats = [];
  for (const entity of Object.values(bot.entities)) {
    if (!entity?.position || entity === bot.entity || !isHostile(entity) || entity.metadata?.[9] === 0) continue;
    const d = entity.position.distanceTo(pos);
    const ownerDist = owner ? entity.position.distanceTo(owner) : Infinity;
    if (d > range && (ownerDist > 8 || d > range + 6)) continue;
    const spider = entity.name === 'spider' || entity.name === 'cave_spider';
    const brute = entity.name === 'piglin_brute';
    const ranged = RANGED.has(entity.name) || (entity.name === 'piglin' &&
      (entity.metadata?.[18] || entity.heldItem?.name === 'crossbow' || entity.equipment?.[0]?.name === 'crossbow'));
    const creeper = entity.name === 'creeper';
    const swelling = creeper && (entity.metadata?.[16] === 1 || Boolean(entity.metadata?.[18]));
    const closing = previous.get(entity.id) - d > 0.04;
    previous.set(entity.id, d);
    const below = pos.y - entity.position.y >= 3;
    const danger = creeper && ((swelling && d < 7.5) || (!below && (d <= 4.8 || (closing && d < 6))));
    if (!clearRay(bot, eye, aimAt(entity)) && !(danger && swelling)) continue;
    const urgent = danger || brute ? 1000 : spider && d < 4.5 ? 850 : d < 3.1 ? 800 :
      creeper && (swelling || ownerDist < 4) ? 750 : d < 5 ? 650 :
      creeper ? 560 : ranged ? 520 : spider ? 450 : 300;
    const score = urgent + (swelling ? 25 : 0) + (ownerDist < 3 ? 20 : 0) - d;
    threats.push({ entity, d, brute, belowPerch: pos.y - entity.position.y >= 2, danger, swelling, creeper, spider, ranged, score });
  }
  return threats.sort((a, b) => b.score - a.score);
}

export function decideTactics(threats, { health, canBuild, canShoot, canEat, elevated, canRecover }) {
  const first = threats[0];
  if (!first) return { action: 'clear' };
  const near = threats.filter(t => !t.ranged && !t.creeper && t.d < 5);
  const archers = threats.filter(t => t.ranged);
  const low = health <= 10;
  const crisis = low || threats.length >= 4;
  const spider = threats.find(t => t.spider && t.d < 4.5);
  const bomb = threats.find(t => t.creeper && t.d < 7);
  const explosive = threats.find(t => t.danger);
  if (explosive) {
    const shield = canBuild && explosive.d <= 3.6 &&
      (crisis || explosive.swelling || threats.filter(t => t.danger).length >= 2);
    return { action: shield ? 'blast_cover' : 'sprint', target: explosive };
  }
  if (first.brute) {
    const above = elevated && first.belowPerch;
    if (!above && first.d < (canBuild ? 4 : 6)) return { action: 'sprint', target: first };
    if (!elevated && canBuild && (first.d < 7 || !canShoot)) return { action: 'pillar', target: first };
    if (canShoot) return { action: 'bow', target: first };
    return { action: above ? 'hold' : 'sprint', target: first };
  }
  if (spider) return { action: 'melee', target: spider };
  const horde = canShoot && threats.filter(t => !t.ranged && !t.creeper && t.d <= 20).length >= 6;
  if (canBuild && !elevated && !bomb && (horde || near.length >= 4 || (low && near.length))) {
    return { action: 'pillar', target: first };
  }
  if (canBuild && crisis && archers.length && !elevated && !bomb &&
      (low || archers.length >= 2) && !near.some(t => t.d < 3)) {
    return { action: 'wall', target: archers[0] };
  }
  const safe = !archers.length && !bomb && threats.every(t =>
    t.d >= 7 || (elevated && !t.spider && !t.creeper && t.d > 1.9));
  if (canEat && safe) return { action: 'eat' };
  if (low && !elevated && near.length >= 2 && first.d > 3) return { action: 'sprint', target: first };
  // Wait for natural regeneration only while out of reach. Keep watching for climbers.
  if (safe && elevated && canRecover && health < 14) return { action: 'recover' };
  const shot = elevated ? archers[0] ?? threats.find(t => t.creeper || t.spider) ?? first : first;
  if (canShoot && shot && (shot.entity?.name === 'ghast' || shot.creeper || shot.d >= 5 || (elevated && (shot.ranged || shot.d > 3.5)))) {
    return { action: 'bow', target: shot };
  }
  const melee = threats.find(t => !t.creeper && t.entity?.name !== 'ghast');
  return melee ? { action: 'melee', target: melee } : { action: 'sprint', target: first };
}

export function walkable(bot, p) {
  const floor = bot.blockAt(p.offset(0, -1, 0));
  if (floor?.boundingBox !== 'block' || /magma|fire|lava|cactus|powder_snow|wither_rose/.test(floor.name)) return false;
  return walkableSpace(bot, p);
}

function safeAir(block) {
  return block?.boundingBox === 'empty' && !/lava|fire|water|cobweb|berry|wither_rose/.test(block.name);
}

function walkableSpace(bot, p) {
  return safeAir(bot.blockAt(p)) && safeAir(bot.blockAt(p.plus(UP)));
}

// Check the entire fall column. Never look through lava, fire or an
// obstruction for a seemingly safe floor farther down.
function safeStepDown(bot, p) {
  for (let drop = 0; drop <= 3; drop++) {
    const floor = bot.blockAt(p.minus(UP));
    if (floor?.boundingBox === 'block') return walkable(bot, p);
    if (!safeAir(floor) || !walkableSpace(bot, p)) return false;
    p = p.minus(UP);
  }
  return false;
}

export function safeCombatLane(bot, direction) {
  const dir = new Vec3(direction.x, 0, direction.z).normalize();
  if (!dir.norm()) return false;
  const side = new Vec3(-dir.z, 0, dir.x).scaled(0.29);
  for (let step = 1; step <= 6; step++) {
    const p = bot.entity.position.plus(dir.scaled(step / 2));
    if (![p, p.plus(side), p.minus(side)].every(q => safeStepDown(bot, q.floored()))) return false;
  }
  return true;
}

// Evaluate a short, supported escape lane. Prefer a corner that actually cuts
// skeleton sightlines and maximize the minimum distance from both creepers.
export function escapeLane(bot, threats) {
  const pos = bot.entity.position;
  const archers = threats.filter(t => t.ranged);
  let best = null, bestScore = -Infinity;
  for (let i = 0; i < 12; i++) {
    const angle = i * Math.PI / 6;
    const dir = new Vec3(Math.cos(angle), 0, Math.sin(angle));
    if (threats.some(t => (t.brute || t.danger) && t.d < 5 &&
        dir.dot(t.entity.position.minus(pos)) > 0.01)) continue;
    if (!safeCombatLane(bot, dir)) continue;
    const p = pos.plus(dir.scaled(3));
    const clearance = Math.min(...threats.map(t => p.distanceTo(t.entity.position) - (t.creeper || t.brute ? 4 : 0)));
    const cover = archers.filter(t => !clearRay(bot, p.offset(0, 1.6, 0), aimAt(t.entity))).length;
    const score = clearance + cover * 2 + p.distanceTo(pos) * 0.4;
    if (score > bestScore) { best = p; bestScore = score; }
  }
  return best;
}

async function sprintAway(bot, threats, signal) {
  bot.clearControlStates();
  const lane = escapeLane(bot, threats);
  if (!lane) return false;
  await bot.lookAt(lane.offset(0, 1.6, 0), true);
  signal.throwIfAborted();
  bot.setControlState('forward', true);
  bot.setControlState('sprint', true);
  return true;
}

function free(bot, p) {
  return ['air', 'cave_air', 'void_air'].includes(bot.blockAt(p)?.name);
}

// Search outward from the swimmer, rejecting shores behind solid walls.
function nearestShore(bot) {
  const pos = bot.entity.position;
  const feet = pos.floored();
  let best, distance = Infinity;
  for (let radius = 1; radius <= 10 && radius - 1 < distance; radius++) {
    for (let x = -radius; x <= radius; x++) {
      for (let z = -radius; z <= radius; z++) {
        if (Math.max(Math.abs(x), Math.abs(z)) !== radius) continue;
        for (const y of [0, 1, -1]) {
          const p = feet.offset(x, y, z);
          const center = p.offset(0.5, 0, 0.5);
          const d = pos.distanceTo(center);
          if (d >= distance || !walkable(bot, p)) continue;
          if (!clearRay(bot, pos.offset(0, 1.2, 0), center.offset(0, 1.2, 0))) continue;
          distance = d;
          best = center;
        }
      }
    }
  }
  return best;
}

async function swimToSafety(bot, signal, state) {
  bot.setControlState('jump', true);
  const pos = bot.entity.position;
  const feet = pos.floored();
  if (!state.swimFrom?.equals(feet)) {
    state.swimFrom = feet;
    state.shore = nearestShore(bot);
  }
  if (!state.shore) {
    // No bank in sight. Replace shallow lava below the feet from a
    // solid anchor, using the same protected survival placement as cover.
    const base = bot.blockAt(feet.offset(0, -2, 0));
    const block = tacticalBlock(bot.inventory.items().filter(it => !it.name.endsWith('_planks')));
    if (base?.boundingBox === 'block' && /lava/.test(bot.blockAt(feet.minus(UP))?.name) &&
        await hold(bot, block, signal)) {
      if (await placeSurvivalBlock(bot, base, UP, signal, 210)) return;
    }
  }
  // Keep swimming toward the surface even in a lake wider than the scan.
  const goal = state.shore ?? pos.offset(-Math.sin(bot.entity.yaw || 0), 0, -Math.cos(bot.entity.yaw || 0));
  await bot.lookAt(goal.offset(0, 1.62, 0), true);
  signal.throwIfAborted();
  bot.setControlState('forward', true);
}

async function hold(bot, item, signal, allowPersonal = false) {
  signal.throwIfAborted();
  if (!item) return false;
  if (bot.heldItem?.slot !== item.slot || !bot.heldItem) await bot.equip(item, 'hand');
  signal.throwIfAborted();
  return gear(bot.heldItem) === gear(item) && (allowPersonal || ordinary(bot.heldItem));
}

async function stackBlock(bot, p, signal) {
  const base = bot.blockAt(p.minus(UP));
  if (!free(bot, p) || base?.boundingBox !== 'block' || blockRank(bot.heldItem?.name) < 0) return false;
  await placeSurvivalBlock(bot, base, UP, signal, 210);
  signal.throwIfAborted();
  return blockRank(bot.blockAt(p)?.name) >= 0;
}

async function buildCover(bot, target, height, signal) {
  const pos = bot.entity.position;
  const delta = target.position.minus(pos);
  const horizontal = Math.hypot(delta.x, delta.z);
  if (horizontal < 1) return;
  const p = pos.plus(new Vec3(delta.x / horizontal, 0, delta.z / horizontal).scaled(1.35)).floored();
  const center = p.offset(0.5, 0, 0.5);
  if (Math.abs(center.x - pos.x) < 0.81 && Math.abs(center.z - pos.z) < 0.81) return;
  if (await stackBlock(bot, p, signal) && height === 2 && !needsLavaEscape(bot)) {
    if (await hold(bot, tacticalBlock(bot.inventory.items()), signal)) await stackBlock(bot, p.plus(UP), signal);
  }
}

export function pillarHeight(bot, requested) {
  const feet = bot.entity.position.floored();
  let height = 0;
  // Reserve two cells for the player. A jump can clear one block even
  // when the ceiling clips the last fraction of its normal arc.
  while (height < requested && free(bot, feet.offset(0, height + 2, 0))) height++;
  if (height < 2) return 0;
  return height < 5 ? Math.min(3, height) : height;
}

async function jumpStack(bot, signal, interrupted, height) {
  let placed = 0;
  const unsafe = () => interrupted(placed);
  const start = bot.entity.position.floored();
  for (let i = 0; i < height; i++) {
    const p = start.offset(0, i, 0);
    if (!bot.entity.onGround || !free(bot, p.offset(0, 2, 0)) || unsafe()) break;
    const block = tacticalBlock(bot.inventory.items());
    if (!await hold(bot, block, signal)) break;
    bot.setControlState('jump', true);
    try {
      // Place only after the player's bounding box has cleared the cell.
      // An arrow can interrupt the ascent before the feet clear the cell.
      // Allow one more jump cycle only for the early, long-range stack.
      const deadline = Date.now() + (height > 2 ? 950 : 550);
      while (bot.entity.position.y < p.y + 1.01 && Date.now() < deadline && !unsafe()) {
        if (Math.floor(bot.entity.position.x) !== p.x || Math.floor(bot.entity.position.z) !== p.z) break;
        await delay(25, null, { signal });
      }
      const feet = bot.entity.position;
      if (unsafe() || feet.y < p.y + 1.01 || Math.floor(feet.x) !== p.x || Math.floor(feet.z) !== p.z) break;
      if (!await stackBlock(bot, p, signal)) break;
      placed++;
    } finally {
      bot.setControlState('jump', false);
    }
    const land = Date.now() + 450;
    while (!bot.entity.onGround && Date.now() < land && !unsafe()) await delay(25, null, { signal });
    if (bot.entity.position.y < p.y + 1 || unsafe()) break;
  }
  return bot.entity.onGround && bot.entity.position.y >= start.y + 2 ? bot.entity.position.floored() : null;
}

// While drawing, move across the firing line. Keep the chosen shot open while
// scoring both sides by how many other archers lose sight of us.
function strafeForShot(bot, target, threats, now) {
  const pos = bot.entity.position;
  const delta = target.entity.position.minus(pos);
  const right = new Vec3(-delta.z, 0, delta.x).normalize();
  const preferred = Math.floor(now / 950) % 2 ? 1 : -1;
  let best = null, bestCover = -1;
  for (const sign of [preferred, -preferred]) {
    const end = pos.plus(right.scaled(1.35 * sign));
    if (!safeCombatLane(bot, right.scaled(sign))) continue;
    const eye = end.offset(0, 1.62, 0);
    if (!clearRay(bot, eye, aimAt(target.entity))) continue;
    if (threats.some(t => t.creeper && end.distanceTo(t.entity.position) < 5)) continue;
    const cover = threats.filter(t => t.ranged && !clearRay(bot, eye, aimAt(t.entity))).length;
    if (cover > bestCover) {
      bestCover = cover;
      best = sign === 1 ? 'right' : 'left';
    }
  }
  if (best) bot.setControlState(best, true);
}

function playerInShot(bot, aim) {
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const ray = aim.minus(eye);
  for (const player of Object.values(bot.players ?? {})) {
    const entity = player.entity;
    if (!entity?.position || entity === bot.entity) continue;
    const offset = entity.position.offset(0, 1, 0).minus(eye);
    const fraction = offset.dot(ray) / ray.dot(ray);
    if (fraction > 0 && fraction <= 1 && offset.distanceTo(ray.scaled(fraction)) < 1) return true;
  }
  return false;
}

function bowAim(t) {
  const ticks = t.d / 3;
  const v = t.entity.velocity;
  return aimAt(t.entity).offset((v?.x || 0) * ticks, 0.025 * ticks * ticks, (v?.z || 0) * ticks);
}

function meleeReach(bot, entity) {
  const eye = bot.entity.position.offset(0, 1.62, 0);
  const delta = eye.minus(entity.position);
  const r = (entity.width || 0.6) / 2;
  return Math.hypot(Math.max(0, Math.abs(delta.x) - r), Math.max(0, Math.abs(delta.z) - r),
    Math.max(0, -delta.y, delta.y - (entity.height || 1.6))) <= 2.95;
}

export const SWORD_COOLDOWN_MS = 625;

export async function runTacticalCombat(bot, { scan, chase, plainBow, maxRange = 20, protectPlayer, signal }) {
  const state = perBot.get(bot) ?? { ready: 0, buildAfter: 0, blastAfter: 0 };
  perBot.set(bot, state);
  const controller = new AbortController();
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const previous = new Map();
  const seen = new Map();
  const auto = bot.autoEat?.enabled;
  let using = null, chasing = null, lastSeen = 0, shots = 0, hits = 0;
  const release = (fire = false) => {
    // Releasing a drawn bow actually fires. Switch slots to cancel a shot.
    if (using?.action === 'bow' && !fire && bot.setQuickBarSlot) {
      bot.setQuickBarSlot((bot.quickBarSlot + 1) % 9);
    }
    if (using) bot.deactivateItem();
    using = null;
  };
  const stopChase = () => {
    if (chasing) bot.pathfinder.setGoal(null);
    chasing = null;
  };
  const reset = () => {
    release();
    stopChase();
    bot.clearControlStates();
  };
  function checkFence() {
    if (!active.aborted && outsideOwnerFence(bot, protectPlayer)) {
      controller.abort();
      requestReunion(bot, protectPlayer);
    }
  }
  active.throwIfAborted();
  state.active = true;
  active.addEventListener('abort', reset, { once: true });
  const fence = setInterval(checkFence, 80);
  const start = Date.now();
  try {
    if (auto) bot.autoEat.disableAuto();
    if (bot.autoEat?.isEating) bot.autoEat.cancelEat();
    checkFence();
    active.throwIfAborted();
    let armored = false;
    const rescue = {};
    let recoveringUntil = 0;
    while (bot.health > 0 && Date.now() - start < 90000) {
      checkFence();
      active.throwIfAborted();
      if (needsLavaEscape(bot)) {
        reset();
        state.perch = null;
        await swimToSafety(bot, active, rescue);
        await delay(60, null, { signal: active });
        continue;
      }
      if (rescue.swimFrom) {
        bot.clearControlStates();
        rescue.swimFrom = null;
      }
      if (!armored) {
        await equipNormanArmor(bot, active, true);
        armored = true;
        continue;
      }
      const now = Date.now();
      const threats = scan(previous);
      const inventory = stock(bot);
      const sword = selectCombatSword(bot, inventory);
      const isNormanTrialKit = Boolean(sword && gear(sword) === 'norman_sword');
      const block = tacticalBlock(inventory);
      const food = inventory.find(it => FOOD.has(it.name));
      const bow = inventory.find(it => it.name === 'bow' && plainBow(it)) ||
        (!isNormanTrialKit ? bot.inventory.items().find(it => it?.name === 'bow') : null);
      const canShoot = bow && (
        isNormanTrialKit
          ? (inventory.some(it => it.name === 'arrow') &&
             ![...bot.inventory.items(), bot.inventory.slots?.[45]].some(it =>
               it && (['spectral_arrow', 'tipped_arrow'].includes(it.name) || (it.name === 'arrow' && !ordinary(it)))))
          : bot.inventory.items().some(it => it?.name === 'arrow' || it?.name === 'spectral_arrow' || it?.name === 'tipped_arrow')
      );
      const canEat = food && bot.food < 20 && (bot.health < 16 || bot.food < 16);
      const archer = threats.find(t => t.ranged);
      // An arrow can briefly lift us off the column. Wait for landing before
      // forgetting the perch, or we may build another tower on top of it.
      const feet = bot.entity.position;
      if (bot.entity.onGround && state.perch &&
          (feet.y !== state.perch.y || Math.abs(feet.x - state.perch.x - 0.5) > 0.8 ||
           Math.abs(feet.z - state.perch.z - 0.5) > 0.8)) {
        state.perch = null;
        stopChase();
      }
      const elevated = Boolean(state.perch);
      for (const t of threats) seen.set(t.entity.id, t.entity);
      if (threats.length) lastSeen = now;
      const hidden = !threats.length && [...seen.values()]
        .filter(e => e.isValid !== false && bot.entities[e.id] === e && e.metadata?.[9] !== 0 &&
          e.position.distanceTo(feet) <= maxRange + 6)
        .sort((a, b) => feet.distanceTo(a.position) - feet.distanceTo(b.position))[0];
      if (!lastSeen || now - lastSeen > (hidden ? 8000 : 2600)) break;
      const canBuild = block && bot.entity.onGround && now >= (threats.some(t => t.danger) ? state.blastAfter : state.buildAfter);
      if (!elevated || bot.health >= 14) recoveringUntil = 0;
      let { action, target } = decideTactics(threats, {
        health: bot.health, canBuild, canShoot, canEat, elevated,
        canRecover: bot.food >= 18 && (!recoveringUntil || now < recoveringUntil),
      });
      if (!threats.length && canEat && bot.entity.onGround) action = 'eat';
      // A pillar can occlude the whole group at its foot. Crouch to peek
      // over the edge, then let the next scan confirm line of sight.
      if (action === 'clear' && hidden && now - lastSeen > 200) {
        if (elevated && hidden.position.y < feet.y && now - lastSeen < 1800) action = 'peek';
        else if (!['creeper', 'piglin_brute', 'ghast', 'piglin', 'zombified_piglin'].includes(hidden.name) && bot.health > (elevated ? 14 : 10) &&
                 (!protectPlayer || hidden.position.distanceTo(bot.players[protectPlayer].entity.position) <= maxRange)) {
          action = 'reacquire';
        }
      }
      if (action === 'melee' && elevated && canShoot && !meleeReach(bot, target.entity)) action = 'bow';
      if (action === 'melee' && elevated && !canShoot && sword && bot.health > 14 &&
          !meleeReach(bot, target.entity) && !threats.some(t => t.creeper)) {
        action = 'descend';
      }
      if (action === 'recover' && !recoveringUntil) recoveringUntil = now + 3500;
      if (action === 'bow' && playerInShot(bot, bowAim(target))) action = elevated ? 'hold' : 'sprint';
      if (action !== 'melee' && action !== 'reacquire' && action !== 'descend') stopChase();
      // Resolve a blocked retreat before releasing a drawn bow. Reuse the
      // normal attack checks and cooldown, never chase a brute into a corner.
      const cornered = action === 'sprint' && !await sprintAway(bot, threats, active);
      if (cornered) {
        const close = sword && threats.find(t => !t.creeper && meleeReach(bot, t.entity));
        if (close) {
          target = close;
          action = 'melee';
        } else if (canShoot && target.d >= 4 && !playerInShot(bot, bowAim(target))) {
          action = 'bow';
        } else if (sword) {
          release();
          await hold(bot, sword, active, true);
        }
      }
      if (action !== using?.action) release();
      if (!chasing && action !== 'sprint') bot.clearControlStates();

      if (action === 'peek') {
        await bot.lookAt(aimAt(hidden), true);
        active.throwIfAborted();
        bot.setControlState('sneak', true);
        bot.setControlState('forward', true);
      } else if (action === 'reacquire' || action === 'descend') {
        // Follow only a previously visible enemy via the non-digging pathfinder.
        // Attacks still require a fresh line-of-sight check on a later scan.
        const enemy = action === 'descend' ? target.entity : hidden;
        if (chasing !== enemy) {
          chase(enemy);
          chasing = enemy;
        }
      } else if (action === 'blast_cover' || action === 'wall') {
        const blast = action === 'blast_cover';
        if (blast) state.blastAfter = now + 2200;
        else state.buildAfter = now + 6500;
        if (await hold(bot, block, active)) await buildCover(bot, target.entity, blast ? 1 : 2, active);
        if (blast) await sprintAway(bot, threats, active);
      } else if (action === 'pillar') {
        state.buildAfter = now + 6000;
        // Leave clearance for an uphill approach. A short stack keeps the
        // sword in reach when there is no time or ammunition to fight above.
        const high = canShoot && threats.length >= 6 && threats.every(t => t.d >= 7);
        const height = pillarHeight(bot, high ? 5 : target.brute && canShoot ? 3 : 2);
        if (!height) {
          if (await hold(bot, block, active)) await buildCover(bot, target.entity, 2, active);
          await sprintAway(bot, threats, active);
        } else {
          state.perch = await jumpStack(bot, active, placed => {
            if (needsLavaEscape(bot)) return true;
            const finishPair = target.brute && height === 2 && placed >= 1;
            return scan().some(t => finishPair ? t.danger && t.swelling :
              t.danger || (t.spider && t.d < 4.5) || (t.brute && t.d < 2.8 && !t.belowPerch));
          }, height);
        }
        if (!needsLavaEscape(bot)) {
          const weapon = canShoot && (state.perch || !sword) ? bow : sword;
          if (weapon) await hold(bot, weapon, active, true);
        }
      } else if (action === 'eat') {
        if (!using && bot.entity.onGround && await hold(bot, food, active)) {
          bot.activateItem();
          using = { action, since: Date.now(), hunger: bot.food };
        } else if (using && (bot.food > using.hunger || now - using.since > 1850)) release();
      } else if (action === 'bow') {
        if (await hold(bot, bow, active, !isNormanTrialKit)) {
          await bot.lookAt(bowAim(target), true);
          active.throwIfAborted();
          if (archer && !elevated && bot.entity.onGround) strafeForShot(bot, target, threats, now);
          if (!using) {
            bot.activateItem();
            using = { action, since: Date.now() };
          } else if (now - using.since >= 1000) {
            release(true);
            shots++;
          }
        }
      } else if (action === 'melee') {
        const enemy = target.entity;
        if (!sword) {
          stopChase();
          if (!elevated) await sprintAway(bot, threats, active);
        } else {
          const holdingSword = Boolean(bot.heldItem && (bot.heldItem.slot === sword.slot || gear(bot.heldItem) === gear(sword)));
          if (!holdingSword) {
            if (await hold(bot, sword, active, true) && !cornered) state.ready = Date.now() + SWORD_COOLDOWN_MS;
          }
          const close = meleeReach(bot, enemy);
          const crowd = threats.filter(t => !t.creeper && t.d <= 4.5).length >= 2;
          if (close || elevated) {
            stopChase();
            bot.clearControlStates();
            if (!cornered && !elevated && state.ready - now > 140 && target.d < 2.8) {
              await sprintAway(bot, threats, active);
            } else if (close && bot.heldItem && (bot.heldItem.slot === sword.slot || gear(bot.heldItem) === gear(sword)) && now >= state.ready) {
              await bot.lookAt(aimAt(enemy), true);
              active.throwIfAborted();
              // A sprint hit knocks back one pursuer. Sweeps require ground contact and low speed.
              const v = bot.entity.velocity;
              const settled = bot.entity.onGround && Math.hypot(v?.x || 0, v?.z || 0) <= 0.1;
              const allyNear = Object.values(bot.players ?? {}).some(p =>
                p.entity && p.entity !== bot.entity && p.entity.position?.distanceTo(enemy.position) < 1.8);
              if (!needsLavaEscape(bot) && (cornered || !crowd || settled) && enemy.isValid !== false && meleeReach(bot, enemy)) {
                if (!cornered && (!crowd || allyNear) && !elevated && safeCombatLane(bot, enemy.position.minus(bot.entity.position))) {
                  bot.setControlState('forward', true);
                  bot.setControlState('sprint', true);
                }
                bot.attack(enemy);
                hits++;
                state.ready = Date.now() + SWORD_COOLDOWN_MS;
              }
            }
          } else if (chasing !== enemy) {
            chase(enemy);
            chasing = enemy;
          }
        }
      }
      await delay(60, null, { signal: active });
    }
    return { ok: Boolean(lastSeen), reason: lastSeen ? undefined : 'no_hostiles', shots, hits };
  } finally {
    state.active = false;
    clearInterval(fence);
    active.removeEventListener('abort', reset);
    if (!active.aborted) reset();
    if (auto) bot.autoEat.enableAuto();
  }
}
