import { setTimeout as delay } from 'node:timers/promises';
import { Vec3 } from 'vec3';
import { extractMillItemTag } from './millenaireItemTag.js';
import { combatPotion, hasBuildTag, isPersonalOpTagged, supplyCombatItems } from './opKitManager.js';
import { outsideOwnerFence, requestReunion, placeSurvivalBlock } from './companionSafety.js';
import { getBotDimension, hasFireResistanceEffect, isInNether, needsLavaEscape } from './netherSurvival.js';

const BLOCKS = ['netherrack', 'cobblestone', 'cobbled_deepslate', 'dirt', 'coarse_dirt',
  'planks', 'stone', 'deepslate', 'blackstone', 'basalt', 'andesite', 'diorite', 'granite',
  'tuff', 'polished_basalt', 'bricks'];
function blockRank(name) {
  if (!name || name.startsWith('infested_')) return -1;
  if (name.endsWith('_planks')) return BLOCKS.indexOf('planks');
  if (name.endsWith('_bricks')) return BLOCKS.indexOf('bricks');
  return BLOCKS.indexOf(name);
}

const RESISTANT = new Set(['cobblestone', 'cobbled_deepslate', 'deepslate', 'blackstone',
  'polished_blackstone_bricks', 'stone_bricks', 'basalt', 'polished_basalt', 'stone',
  'andesite', 'diorite', 'granite', 'bricks']);
export function tacticalBlock(items, antiBlast = false) {
  let best, rank = Infinity;
  for (const item of items) {
    let cost = blockRank(item?.name);
    if (cost >= 0 && antiBlast && !RESISTANT.has(item.name)) cost += BLOCKS.length;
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
const RANGED = new Set(['skeleton', 'bogged', 'stray', 'pillager', 'blaze', 'ghast', 'wither', 'ender_dragon']);
const AIR_RANGE = new Map([['ghast', 128], ['blaze', 64], ['wither', 64], ['ender_dragon', 128], ['end_crystal', 128]]);
export const combatRange = (name, range) => Math.max(range, AIR_RANGE.get(name) ?? 0);
const isRanged = entity => RANGED.has(entity.name) || (entity.name === 'piglin' &&
  Boolean(entity.metadata?.[18] || ['crossbow', 'bow'].includes(entity.heldItem?.name ?? entity.equipment?.[0]?.name)));
const isBoss = e => e.name === 'wither' || e.name === 'ender_dragon';
const alive = e => e.isValid !== false && (e.name === 'end_crystal' || e.metadata?.[9] !== 0);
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

function rayBlock(bot, from, to) {
  const delta = to.minus(from);
  const length = delta.norm();
  return length < 0.1 ? null : bot.world.raycast(from, delta.scaled(1 / length), length);
}

function clearRay(bot, from, to) {
  return !rayBlock(bot, from, to);
}

function aimAt(entity) {
  if (entity.name === 'ghast') return entity.position.offset(0, 2, 0);
  if (entity.name === 'wither') return entity.position.offset(0, 1.7, 0);
  if (entity.name === 'end_crystal') return entity.position.offset(0, 1.45, 0);
  if (entity.name === 'wither_skeleton') return entity.position.offset(0, 1, 0);
  if (entity.name === 'ender_dragon') return entity.position.offset(0, 1.5, 0);
  return entity.position.offset(0, (entity.height || 1.6) * 0.72, 0);
}

export function bossPhase(entity) {
  const meta = entity.metadata ?? {};
  if (entity.name === 'wither') {
    if ((meta[19] ?? entity.invul ?? 0) > 0) return 'charging';
    return (meta[9] ?? entity.health) <= 150 ? 'armored' : 'flying';
  }
  if (entity.name !== 'ender_dragon') return;
  if ([5, 6, 7].includes(meta[16])) return 'perched';
  if (meta[16] === 8) return 'diving';
  const { x, y, z } = entity.position;
  return Math.hypot(x, z) <= 8 && y <= 70 ? 'perched' : 'flying';
}

// The metadata indices are from minecraft-data 1.21.11. Never treat -1 (deflating) as truthy.
export function rankThreats(bot, isHostile, range, owner, previous = new Map()) {
  const pos = bot.entity.position;
  const eye = pos.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
  const threats = [];
  for (const entity of Object.values(bot.entities)) {
    if (!entity?.position || entity === bot.entity || !isHostile(entity) || !alive(entity)) continue;
    const d = entity.position.distanceTo(pos);
    const ownerDist = owner ? entity.position.distanceTo(owner) : Infinity;
    const limit = combatRange(entity.name, range);
    if (d > limit && (ownerDist > 8 || d > limit + 6)) continue;
    const spider = entity.name === 'spider' || entity.name === 'cave_spider';
    const brute = entity.name === 'piglin_brute';
    const ranged = isRanged(entity);
    const creeper = entity.name === 'creeper';
    const swelling = creeper && (entity.metadata?.[16] === 1 || Boolean(entity.metadata?.[18]));
    const closing = previous.get(entity.id) - d > 0.04;
    previous.set(entity.id, d);
    const below = pos.y - entity.position.y >= 3;
    const danger = creeper && ((swelling && d < 7.5) || (!below && (d <= 4.8 || (closing && d < 6))));
    // At steep angles the rim can obscure the torso while leaving the
    // upper part of the hitbox exposed. Keep the actual clear strike point.
    const strike = below && !ranged && d < 4.5 && meleeReach(bot, entity)
      ? entity.position.offset(0, (entity.height || 1.6) - 0.06, 0) : null;
    const front = rayBlock(bot, eye, strike ?? aimAt(entity));
    let blocked = Boolean(front);
    const leaf = d <= 12 && front?.position && naturalLeaf(bot, front) &&
      eye.distanceTo(front.intersect ?? front.position.offset(0.5, 0.5, 0.5)) <= 4.5 ? front : null;
    // 低顶修脚掩体（胸口 y+1 横梁遮住上身，但脚底 y 留 1 格缝隙）：若近距离脚部可视则允许直接修脚攻击
    if (blocked && d <= 4.2 && !isBoss(entity) && entity.name !== 'end_crystal' &&
        clearRay(bot, eye, entity.position.offset(0, 0.45, 0))) {
      blocked = false;
    }
    if (blocked && entity.name === 'end_crystal' && d <= 84) {
      blocked = !clearCrystalArc(bot, entity, d);
    }
    // Retain nearby targets behind a single screen. A reverse ray that
    // hits a different block is usually a separate room or cave.
    if (blocked && !leaf && !(danger && swelling) && entity.name !== 'end_crystal' && !isBoss(entity)) {
      if (d > 14 || Math.abs(pos.y - entity.position.y) > 4) continue;
      const to = aimAt(entity);
      const delta = to.minus(eye);
      const back = bot.world.raycast(to, delta.normalize().scaled(-1), delta.norm());
      if (front?.position && back?.position && front.position.distanceTo(back.position) > 1) continue;
    }
    const urgent = danger || brute ? 1000 : (entity.name === 'ghast' && d < 25) ? 920 :
      spider && d < 4.5 ? 850 : d < 3.1 ? 800 :
      creeper && (swelling || ownerDist < 4) ? 750 : d < 5 ? 650 :
      creeper ? 560 : ranged ? 520 : spider ? 450 : 300;
    const score = urgent + (swelling ? 25 : 0) + (ownerDist < 3 ? 20 : 0) - d;
    threats.push({ entity, d, brute, reachable: !blocked && meleeReach(bot, entity),
      belowPerch: pos.y - entity.position.y >= (brute ? 3 : 2),
      danger, swelling, creeper, spider, ranged, score, blocked, leaf, strike });
  }
  return threats.sort((a, b) => b.score - a.score);
}

export function decideTactics(threats, { health, canBuild, canShoot, canEat, elevated, canRecover,
  pillarHeight = 5, hazard, withered, canShield, retreatMs = 0, countered = false, kiting = false }) {
  if (hazard && hazard.action !== 'dodge') return { action: hazard.action, target: hazard };
  const first = threats[0];
  if (!first) return { action: 'clear' };
  const near = threats.filter(t => !t.ranged && !t.creeper && t.d < 5);
  const archers = threats.filter(t => t.ranged);
  const low = health <= 10;
  const crisis = low || threats.length >= 4;
  const spider = threats.find(t => t.spider && t.d < 4.5);
  const bomb = threats.find(t => t.creeper && t.d < 7);
  const explosive = threats.find(t => t.danger && (!t.blocked || t.swelling));
  const wither = threats.find(t => t.entity.name === 'wither');
  const dragon = threats.find(t => t.entity.name === 'ender_dragon');
  const airRaid = threats.some(t => t.entity.name === 'ghast');
  const ground = threats.filter(t => t.entity.name !== 'ghast');
  const rush = ground.filter(t => !t.ranged && !t.creeper);
  const close = ground.filter(t => !t.creeper && !t.blocked && t.d <= 4.2)
    .sort((a, b) => Number(b.reachable) - Number(a.reachable) || a.d - b.d)[0];
  const lowCeiling = !elevated && pillarHeight < 3;
  const emergencyMeal = canEat && (health <= (wither ? 14 : 13) || (withered && health <= 16));
  if (emergencyMeal && !threats.some(t => t.creeper && t.d <= 3.5) &&
      (wither || !lowCeiling || !close?.reachable || countered)) return { action: 'eat', target: wither ?? first };
  if (explosive) {
    if (canShield && explosive.swelling && explosive.d <= 4) return { action: 'shield', target: explosive };
    const shield = canBuild && explosive.d <= 3.6 &&
      (crisis || explosive.swelling || threats.filter(t => t.danger).length >= 2);
    return { action: shield ? 'blast_cover' : 'sprint', target: explosive };
  }
  if (elevated && !wither && !dragon) {
    const climber = threats.find(t => t.spider && t.d < 3.5 && !t.blocked && t.reachable);
    if (climber) return { action: 'melee', target: climber };
    const contact = rush.find(t => !t.blocked && t.reachable);
    if (contact) return { action: 'melee', target: contact };
    if (canShoot) {
      const ghast = threats.filter(t => t.entity.name === 'ghast' && !t.blocked).sort((a, b) => a.d - b.d)[0];
      const shooter = archers.find(t => !t.blocked && t.entity.name !== 'ghast');
      const priority = ghast?.d < 35 ? ghast : shooter ?? ghast;
      if (priority && (priority.d <= 45 || rush.length)) return { action: 'bow', target: priority };
      if (ghast) return { action: 'approach', target: ghast };
    }
  }
  if (airRaid && !wither && !dragon && !lowCeiling && !elevated && canBuild &&
      (rush.length >= 3 || rush.some(t => t.entity.name === 'zombified_piglin'))) {
    return { action: 'pillar', target: rush[0] };
  }
  if (dragon && bossPhase(dragon.entity) === 'perched') return { action: 'melee', target: dragon };
  if (close && close.entity.name === 'enderman' && close.reachable) return { action: 'melee', target: close };
  if (hazard && !elevated && !close?.reachable) return { action: hazard.action, target: hazard };
  if (dragon && bossPhase(dragon.entity) === 'diving' && dragon.d < 14) return { action: 'dodge', target: dragon };
  const crystal = threats.filter(t => t.entity.name === 'end_crystal' && !t.deferred)
    .sort((a, b) => Number(!!a.caged) - Number(!!b.caged) || Number(!!a.blocked) - Number(!!b.blocked) || a.d - b.d)[0];
  if (wither || dragon || crystal) {
    const target = wither ?? crystal ?? dragon;
    const phase = bossPhase(target.entity);
    if (phase === 'charging') return { action: target.d < 16 ? 'sprint' : 'hold', target };
    if (phase === 'perched' || phase === 'armored') return { action: 'melee', target };
    // 一阶段凋灵若低空贴身进入剑距，顺手用力量II+锋利IV剑爆发压血，比贴脸盲射快3倍
    if (wither && wither.reachable && wither.d <= 4.2) return { action: 'melee', target: wither };
    if (wither && wither.d > 22) return { action: 'approach', target };
    if (target === crystal) {
      if (target.caged) return { action: 'cage', target };
      if (target.d < 13) return { action: 'sprint', target };
    }
    if (!canShoot || target.blocked || target.d > 84) return { action: 'approach', target };
    return { action: 'bow', target };
  }
  const screened = threats.find(t => t.blocked && !t.creeper && t.entity.name !== 'end_crystal');
  if (screened && !elevated && !close && (screened.d <= 4.2 || threats.every(t => t.blocked))) {
    return { action: 'flank', target: screened };
  }
  if (lowCeiling || airRaid) {
    const tall = threats.find(t => t.entity.name === 'wither_skeleton' && !t.blocked);
    const visible = ground.filter(t => !t.blocked);
    const shooter = visible.find(t => t.entity.name === 'blaze') ?? visible.find(t => t.ranged);
    const pressure = visible.find(t => !t.ranged && t.d < 5);
    const heavyLowCover = lowCeiling && canBuild && !bomb && !elevated &&
      visible.some(t => t.brute) && (archers.length >= 2 || visible.filter(t => t.brute).length >= 2) &&
      (!close || close.d > 2.6);
    if (heavyLowCover) return { action: 'wall', target: shooter ?? visible.find(t => t.brute) ?? first };
    if (close && (!elevated || close.reachable)) return { action: 'melee', target: close };
    if (elevated && airRaid && shooter && canShoot) return { action: 'bow', target: shooter };
    if (elevated && airRaid && screened && !visible.length) return { action: 'peek', target: screened };
    if (retreatMs >= 1200 && rush.length && !elevated) return { action: 'melee', target: rush[0] };
    if (canEat && !pressure && !bomb) return { action: 'eat' };
    if (canBuild && !bomb && !elevated) {
      if (tall && pillarHeight < 3) return { action: 'lintel', target: tall };
      if (first.brute || ground.length >= 4 || (shooter && (low || shooter.entity.name === 'blaze'))) {
        return { action: 'wall', target: first.brute ? first : shooter ?? first };
      }
    }
    const target = bomb ?? pressure ?? shooter ?? visible[0] ?? first;
    if (target.entity.name === 'ghast' && target.d > 45) return { action: 'approach', target };
    if (target.blocked) return { action: 'flank', target };
    if (canShoot && (!pressure || target.creeper || target.ranged)) return { action: 'bow', target };
    return { action: target.creeper || target.entity.name === 'ghast' ? 'sprint' : 'melee', target };
  }
  if (first.blocked) return { action: elevated ? 'peek' : 'flank', target: first };
  if (canEat && withered && !near.length && !bomb) return { action: 'eat' };
  if (first.brute) {
    const above = elevated && first.belowPerch;
    if (!above && first.d < (canBuild ? 4 : 6)) return { action: 'sprint', target: first };
    if (!elevated && canBuild && (first.d < 7 || !canShoot)) return { action: 'pillar', target: first };
    if (canShoot) return { action: 'bow', target: first };
    return { action: above ? 'hold' : 'sprint', target: first };
  }
  if (spider && !elevated && !spider.blocked) return { action: 'melee', target: spider };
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
  const shot = elevated ? threats.find(t => !t.blocked && (t.ranged || t.creeper || t.spider)) ?? first : first;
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

function inBreath(p, cloud, margin = 1) {
  const delta = p.minus(cloud.position);
  return delta.norm() < 4.8 || (Math.abs(delta.y) < 2.5 &&
    Math.hypot(delta.x, delta.z) < (cloud.metadata?.[8] || 3) + margin);
}

export function combatLanding(bot, p) {
  return walkable(bot, p) && !Object.values(bot.entities).some(e =>
    e.name === 'area_effect_cloud' && e.position && inBreath(p, e));
}

export function combatHazard(bot, state = perBot.get(bot)) {
  const pos = bot.entity.position;
  let closest, cloud;
  for (const e of Object.values(bot.entities)) {
    if (!e?.position || e.isValid === false) continue;
    const d = e.position.distanceTo(pos);
    if (e.name === 'area_effect_cloud' && (inBreath(pos, e, 1.5) || (state?.escapingCloud && d < 6.5))) {
      if (!cloud || d < cloud.d) cloud = { action: 'sprint', entity: e, d, danger: true };
      continue;
    }
    if (!['fireball', 'small_fireball', 'wither_skull', 'dragon_fireball'].includes(e.name) || d > 10) continue;
    const offset = pos.offset(0, 1, 0).minus(e.position);
    const v = e.velocity;
    if (v && Math.hypot(v.x, v.y, v.z) > 0.001) {
      const dir = new Vec3(v.x, v.y, v.z).normalize();
      const along = dir.dot(offset);
      if (along <= 0 || offset.minus(dir.scaled(along)).norm() > 2.4) continue;
    } else if (d > 4) continue;
    const parry = e.name === 'fireball' && d <= 8 && v && Math.hypot(v.x, v.y, v.z) > 0.001;
    if (!closest || d < closest.d) closest = { action: parry ? 'parry' : 'dodge', entity: e, d };
  }
  if (state) state.escapingCloud = Boolean(cloud);
  return closest?.action === 'parry' ? closest : cloud ?? closest;
}

function safeAir(block) {
  return block?.boundingBox === 'empty' && !/lava|fire|water|cobweb|sweet_berry_bush|wither_rose|magma|cactus|powder_snow/.test(block.name);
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
  const clouds = Object.values(bot.entities ?? {}).filter(e => e.name === 'area_effect_cloud' && e.position);
  for (let step = 1; step <= 6; step++) {
    const p = bot.entity.position.plus(dir.scaled(step / 2));
    if (clouds.some(e => inBreath(p, e) && p.distanceTo(e.position) <= bot.entity.position.distanceTo(e.position))) return false;
    if (![p, p.plus(side), p.minus(side)].every(q => safeStepDown(bot, q.floored()))) return false;
  }
  return true;
}

const radiusFromAltar = p => Math.hypot(p.x, p.z);
const onMainIsland = bot => getBotDimension(bot) === 'the_end' && radiusFromAltar(bot.entity.position) <= 128;

// When overlapping clouds block every normal lane, relax only the cloud
// exclusion. Require solid ground under the whole route, including its edges.
function cloudEscape(bot, clouds) {
  const pos = bot.entity.position;
  let best, clearance = -Infinity;
  for (let i = 0; i < 16; i++) {
    const angle = i * Math.PI / 8;
    const dir = new Vec3(Math.cos(angle), 0, Math.sin(angle));
    const side = new Vec3(-dir.z, 0, dir.x).scaled(0.29);
    for (let step = 1; step <= 4; step++) {
      const p = pos.plus(dir.scaled(step / 2));
      if (![p, p.plus(side), p.minus(side)].every(q => walkable(bot, q.floored()))) break;
      if (step % 2) continue;
      const distance = Math.min(...clouds.map(c => p.distanceTo(c.position)));
      if (distance > clearance) {
        clearance = distance;
        best = p;
      }
    }
  }
  return best;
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
    const inward = onMainIsland(bot) && radiusFromAltar(p) > 38 ? (radiusFromAltar(p) - 38) * 4 : 0;
    const score = clearance + cover * 2 - inward;
    if (score > bestScore) { best = p; bestScore = score; }
  }
  if (!best) {
    const clouds = Object.values(bot.entities).filter(e =>
      e.name === 'area_effect_cloud' && e.position && e.isValid !== false);
    if (clouds.some(e => inBreath(pos, e, 2) || pos.distanceTo(e.position) <= 6.5)) {
      return cloudEscape(bot, clouds) ?? null;
    }
  }
  return best;
}

async function sprintAway(bot, threats, signal) {
  bot.clearControlStates();
  const cloud = threats[0]?.entity.name === 'area_effect_cloud';
  const lane = escapeLane(bot, cloud ? [threats[0]] : threats);
  if (!lane && cloud) return moveOutOfHazard(bot, threats[0], signal);
  if (!lane) return false;
  await bot.lookAt(lane.offset(0, 1.6, 0), true);
  signal.throwIfAborted();
  bot.setControlState('forward', true);
  bot.setControlState('sprint', true);
  return true;
}

// On uneven terrain a full three-block lane can be unavailable. Take a
// supported short step (including a one-block jump), then check again.
async function moveOutOfHazard(bot, threat, signal, diagonal = false) {
  const pos = bot.entity.position;
  const away = pos.minus(threat.entity.position);
  const angle = Math.atan2(away.z, away.x);
  const sign = Math.floor(Date.now() / 1100) % 2 ? 1 : -1;
  const offsets = diagonal ? [1, -1, 0, 2, -2, 3, -3] : [0, 1, -1, 2, -2, 3, -3];
  if (onMainIsland(bot) && radiusFromAltar(pos) > 38) {
    const radius = offset => {
      const yaw = angle + sign * offset * Math.PI / 6;
      return radiusFromAltar(pos.offset(Math.cos(yaw), 0, Math.sin(yaw)));
    };
    offsets.sort((a, b) => radius(a) - radius(b));
  }
  for (const length of [3, 1]) {
    for (const offset of offsets) {
      const yaw = angle + sign * offset * Math.PI / 6;
      const dir = new Vec3(Math.cos(yaw), 0, Math.sin(yaw));
      const cell = pos.plus(dir.scaled(length)).floored();
      const jump = length === 1 && walkable(bot, cell.plus(UP)) && free(bot, pos.floored().offset(0, 2, 0));
      if (length === 3 ? !safeCombatLane(bot, dir) : !jump && !safeStepDown(bot, cell)) continue;
      bot.clearControlStates();
      await bot.lookAt(pos.plus(dir.scaled(3)).offset(0, 1.62, 0), true);
      signal.throwIfAborted();
      bot.setControlState('forward', true);
      bot.setControlState('sprint', true);
      if (jump) bot.setControlState('jump', true);
      return true;
    }
  }
  return false;
}

function free(bot, p) {
  return safeAir(bot.blockAt(p));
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
      if (await placeCombatBlock(bot, base, UP, signal)) return;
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
  if (!bot.heldItem || bot.heldItem.slot !== item.slot || gear(bot.heldItem) !== gear(item)) await bot.equip(item, 'hand');
  signal.throwIfAborted();
  return gear(bot.heldItem) === gear(item) && (allowPersonal || ordinary(bot.heldItem));
}

const protectedAt = (bot, p) => Boolean(bot._isProtectedBuildingBlock?.(p.x, p.y, p.z));

function ownBlock(bot, block) {
  if (!block || protectedAt(bot, block.position)) return false;
  const key = block.position.toString();
  const state = perBot.get(bot);
  return state?.placedByBot.has(key) && state.material.get(key) === block.name;
}

async function placeCombatBlock(bot, base, face, signal) {
  const p = base.position.plus(face);
  const name = bot.heldItem?.name;
  if (blockRank(name) < 0 || protectedAt(bot, p) ||
      !await placeSurvivalBlock(bot, base, face, signal, 210)) return false;
  signal.throwIfAborted();
  if (bot.blockAt(p)?.name !== name) return false;
  const state = perBot.get(bot);
  state.placedByBot.add(p.toString());
  state.material.set(p.toString(), name);
  return true;
}

async function stackBlock(bot, p, signal) {
  const base = bot.blockAt(p.minus(UP));
  return free(bot, p) && base?.boundingBox === 'block' && placeCombatBlock(bot, base, UP, signal);
}

async function buildCover(bot, target, height, signal, antiBlast = false) {
  const pos = bot.entity.position;
  const delta = target.position.minus(pos);
  const horizontal = Math.hypot(delta.x, delta.z);
  if (horizontal < 1) return;
  const p = pos.plus(new Vec3(delta.x / horizontal, 0, delta.z / horizontal).scaled(1.35)).floored();
  const center = p.offset(0.5, 0, 0.5);
  if (Math.abs(center.x - pos.x) < 0.81 && Math.abs(center.z - pos.z) < 0.81) return;
  if (await stackBlock(bot, p, signal) && height === 2 && !needsLavaEscape(bot)) {
    if (await hold(bot, tacticalBlock(bot.inventory.items(), antiBlast), signal)) await stackBlock(bot, p.plus(UP), signal);
  }
}

async function buildLintel(bot, target, signal) {
  const feet = bot.entity.position.floored();
  const d = target.position.minus(bot.entity.position);
  const forward = Math.abs(d.x) > Math.abs(d.z) ? new Vec3(Math.sign(d.x), 0, 0) : new Vec3(0, 0, Math.sign(d.z));
  const side = new Vec3(-forward.z, 0, forward.x);
  // Hang the beam from a solid roof. The two air cells underneath remain open
  // for the player and for sword hits below a wither skeleton's shoulders.
  for (const offset of [forward, forward.plus(side), forward.minus(side), new Vec3(0, 0, 0)]) {
    const cell = feet.offset(0, 2, 0).plus(offset);
    const roof = bot.blockAt(cell.plus(UP));
    if (!free(bot, cell) || roof?.boundingBox !== 'block' || protectedAt(bot, roof.position)) continue;
    if (!await hold(bot, tacticalBlock(bot.inventory.items()), signal)) break;
    await placeCombatBlock(bot, roof, UP.scaled(-1), signal);
  }
}

// Two adjacent firing slits. Without a roof leave a low parapet on the
// open faces and build full-height cover on the other two sides.
async function buildLowBunker(bot, target, signal, antiBlast = false) {
  const feet = bot.entity.position.floored();
  const d = target.position.minus(bot.entity.position);
  const dirs = [...CARDINAL].sort((a, b) => b.dot(d) - a.dot(d));
  const equip = () => hold(bot, tacticalBlock(bot.inventory.items(), antiBlast), signal);
  for (const [i, dir] of dirs.entries()) {
    const p = feet.plus(dir);
    if (free(bot, p) && await equip()) await stackBlock(bot, p, signal);
    if (i < 2) {
      const top = p.offset(0, 2, 0);
      const roof = bot.blockAt(top.plus(UP));
      if (free(bot, top) && roof?.boundingBox === 'block' && !protectedAt(bot, roof.position) && await equip()) {
        await placeCombatBlock(bot, roof, UP.scaled(-1), signal);
      }
    } else if (free(bot, p.plus(UP)) && await equip()) {
      await stackBlock(bot, p.plus(UP), signal);
    }
  }
}

function wallPressure(bot, feet) {
  const center = feet.offset(0.5, 0, 0.5);
  const melee = perBot.get(bot).enemies().filter(e =>
    !isRanged(e) && e.name !== 'end_crystal' && e.position.distanceTo(center) <= 4.5);
  const brute = melee.find(e => e.name === 'piglin_brute');
  return brute ?? (melee.length > 1 ? melee[0] : null);
}

// Never open an exit while a brute or a crowd can rush around the corner.
// Place the lintel on the intact wall before mining its middle block.
async function openCover(bot, enemy, signal) {
  const feet = bot.entity.position.floored();
  const danger = wallPressure(bot, feet);
  const delta = (danger ?? enemy).position.minus(bot.entity.position);
  const dirs = [...CARDINAL].sort((a, b) => b.dot(delta) - a.dot(delta));
  for (const dir of dirs) {
    const p = feet.plus(dir);
    const low = bot.blockAt(p), high = bot.blockAt(p.plus(UP));
    if (danger) {
      if (dir.dot(delta) <= 0 || low?.boundingBox !== 'block' || !ownBlock(bot, high)) continue;
      const top = p.offset(0, 2, 0);
      if (free(bot, top) && await hold(bot, tacticalBlock(stock(bot)), signal)) {
        await stackBlock(bot, top, signal);
      }
      const sealed = () => [p, top].every(q => bot.blockAt(q)?.boundingBox === 'block');
      if (sealed() && await digCombatBlock(bot, high, signal, 'own', sealed)) return 'window';
    } else if (ownBlock(bot, low) && safeAir(high)) {
      const floor = bot.blockAt(p.minus(UP));
      if (floor?.boundingBox !== 'block' || /fire|lava|magma|cactus/.test(floor.name)) continue;
      if (await digCombatBlock(bot, low, signal, 'own', () => !wallPressure(bot, feet))) return 'exit';
    }
  }
  // A plain two-block screen may have no existing slit. Open one first.
  if (!danger) {
    for (const dir of dirs) {
      const high = bot.blockAt(feet.plus(dir).plus(UP));
      if (ownBlock(bot, high) && await digCombatBlock(bot, high, signal, 'own',
        () => !wallPressure(bot, feet))) return 'window';
    }
  }
}

function naturalLeaf(bot, b) {
  return b?.name?.endsWith('_leaves') && !protectedAt(bot, b.position) &&
    String(b.getProperties?.()?.persistent) !== 'true';
}

export function pillarHeight(bot, requested, feet = bot.entity.position.floored()) {
  let height = 0;
  while (height < requested) {
    const b = bot.blockAt(feet.offset(0, height + 2, 0));
    if (!safeAir(b) && !naturalLeaf(bot, b)) break;
    height++;
  }
  return height < 3 ? 0 : height;
}

// Count standing feet, not the block below them. Scan each column from
// below to avoid treating a solid roof over a cave as a nearby hillside.
export function pillarSite(bot, feet = bot.entity.position.floored()) {
  let localMaxY = feet.y, cliff = false;
  for (let x = -5; x <= 5; x++) for (let z = -5; z <= 5; z++) {
    const radius = Math.hypot(x, z);
    if (!radius || radius > 5) continue;
    for (let y = 0; y <= 8; y++) {
      const p = feet.offset(x, y, z);
      if (!walkable(bot, p)) continue;
      localMaxY = Math.max(localMaxY, p.y);
      if (radius < 2 && y >= 3) cliff = true;
      break;
    }
  }
  const heightLimit = pillarHeight(bot, 8, feet);
  const height = Math.min(heightLimit, 8, Math.max(4, localMaxY - feet.y + 3));
  return { localMaxY, cliff, height };
}

function nearestPerch(state, feet) {
  let nearest, best = Infinity;
  for (const p of state.perchCells) {
    const d = Math.hypot(p.x + 0.5 - feet.x, p.z + 0.5 - feet.z);
    if (d < best) {
      nearest = p;
      best = d;
    }
  }
  return nearest;
}

function perchOffset(feet, p) {
  return Math.max(Math.abs(feet.x - p.x - 0.5), Math.abs(feet.z - p.z - 0.5));
}

// During a draw, move relative to the bow aim. Only turn away from the
// target at the outer edge, where the shot must wait for stable footing.
async function centerPerch(bot, state, signal, aim) {
  const feet = bot.entity.position;
  const p = nearestPerch(state, feet);
  if (!p) return false;
  const offset = perchOffset(feet, p);
  state.returning = offset > (state.returning ? 0.16 : 0.32);
  if (!state.returning) return false;
  bot.setControlState('sneak', true);
  if (aim && offset <= 0.42) {
    const dx = p.x + 0.5 - feet.x, dz = p.z + 0.5 - feet.z;
    const x = aim.x - feet.x, z = aim.z - feet.z;
    const forward = dx * x + dz * z, left = dx * z - dz * x;
    const threshold = 0.38 * Math.hypot(forward, left);
    bot.setControlState('forward', forward > threshold);
    bot.setControlState('back', forward < -threshold);
    bot.setControlState('left', left > threshold);
    bot.setControlState('right', left < -threshold);
    return true;
  }
  await bot.lookAt(p.offset(0.5, 1.62, 0.5), true);
  signal.throwIfAborted();
  bot.setControlState('forward', true);
  return true;
}

function noCloseGhasts(enemies, feet) {
  const ghasts = enemies.filter(e => e.name === 'ghast');
  return !ghasts.length || (ghasts.length === 1 && ghasts[0].position.distanceTo(feet) > 45);
}

const horizontal = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function safeToDescend(bot, state) {
  const base = state.columnBase.offset(0.5, 0, 0.5);
  const enemies = state.enemies();
  if (bot.health < 13 || !noCloseGhasts(enemies, bot.entity.position) ||
      enemies.some(e => e.name === 'creeper' && horizontal(e.position, base) <= 3.5)) return false;
  const crowd = enemies.filter(e => !isRanged(e) && e.position.y < bot.entity.position.y &&
    horizontal(e.position, base) <= 12);
  return crowd.length < 10 || bot.entity.position.y - base.y > 3;
}

// Rescan between cuts. Never mine the side extension, a replacement block,
// or a support with an unverified landing immediately underneath.
async function lowerPerch(bot, state, signal) {
  const feet = bot.entity.position.floored();
  const base = state.columnBase;
  const center = new Vec3(base.x, feet.y, base.z);
  bot.setControlState('sneak', true);
  if (perchOffset(bot.entity.position, center) > 0.16) {
    await bot.lookAt(center.offset(0.5, 1.62, 0.5), true);
    signal.throwIfAborted();
    bot.setControlState('forward', true);
    return;
  }
  const support = bot.blockAt(feet.minus(UP));
  const below = bot.blockAt(feet.offset(0, -2, 0));
  if (feet.y <= base.y || !ownBlock(bot, support) || below?.boundingBox !== 'block' ||
      /magma|lava|fire|cactus|powder_snow/.test(below.name)) return;
  const safe = () => safeToDescend(bot, state) && bot.entity.position.floored().equals(feet) &&
    bot.blockAt(below.position)?.name === below.name;
  if (!await digCombatBlock(bot, support, signal, 'own', safe)) return;
  const next = feet.minus(UP);
  const landedBy = Date.now() + 650;
  while ((!bot.entity.onGround || bot.entity.position.y >= feet.y) && Date.now() < landedBy) {
    await delay(25, null, { signal });
  }
  const canWalkOff = next.y - base.y <= 2 && CARDINAL.some(dir => {
    const p = next.plus(dir);
    const landing = walkableSpace(bot, p) && groundBelow(bot, p, 2);
    return landing && combatLanding(bot, landing);
  });
  if (canWalkOff || next.y <= base.y) {
    state.perch = null;
    state.perchCells = [];
    state.descending = false;
    state.buildAfter = Date.now() + 8000;
    return true;
  }
  state.perch = next;
  state.perchCells = [next];
}

async function reinforcePerch(bot, perch, threats, signal) {
  const block = tacticalBlock(stock(bot), true);
  if (!RESISTANT.has(block?.name)) return;
  const base = bot.blockAt(perch.minus(UP));
  if (!ownBlock(bot, base)) return;
  const votes = new Map(CARDINAL.map(d => [d, 0]));
  for (const t of threats) {
    if (t.entity.name !== 'ghast') continue;
    const v = t.entity.position.minus(bot.entity.position);
    const dir = [...CARDINAL].sort((a, b) => b.dot(v) - a.dot(v))[0];
    votes.set(dir, votes.get(dir) + 1);
  }
  bot.setControlState('sneak', true);
  for (const [dir, n] of [...votes].sort((a, b) => b[1] - a[1])) {
    if (n && free(bot, base.position.plus(dir)) && await hold(bot, block, signal) &&
        await placeCombatBlock(bot, base, dir, signal)) {
      perBot.get(bot).perchCells.push(perch.plus(dir));
      return;
    }
  }
}

function occupied(bot, cell) {
  return perBot.get(bot).enemies().some(({ position: p }) =>
    Math.abs(p.y - cell.y) < 1.6 && Math.hypot(p.x - cell.x - 0.5, p.z - cell.z - 0.5) < 1.4);
}

async function jumpStack(bot, signal, interrupted, height, antiBlast = false) {
  const state = perBot.get(bot);
  if (Date.now() < state.stackRetryAt) return 0;
  let placed = 0;
  const start = bot.entity.position.floored();
  const unsafe = () => interrupted(placed) || occupied(bot, start.offset(0, placed, 0));
  for (let i = 0; i < height; i++) {
    const p = start.offset(0, i, 0);
    if (!bot.entity.onGround || unsafe() || !free(bot, p) || protectedAt(bot, p)) break;
    // Clear the first two canopy layers before switching to building blocks.
    for (const dy of i === 0 && height > 1 ? [2, 3] : [2]) {
      const overhead = bot.blockAt(p.offset(0, dy, 0));
      if (naturalLeaf(bot, overhead) && !unsafe()) await digCombatBlock(bot, overhead, signal, 'leaf');
    }
    if (unsafe() || !free(bot, p.offset(0, 2, 0))) break;
    const block = tacticalBlock(bot.inventory.items(), antiBlast);
    if (!await hold(bot, block, signal) || unsafe()) break;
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
    if (antiBlast) {
      const incoming = combatHazard(bot);
      if (incoming?.action === 'parry') {
        await bot.lookAt(incoming.entity.position, true);
        signal.throwIfAborted();
        bot.attack(incoming.entity);
      }
    }
  }
  if (!placed) {
    state.stackRetryAt = state.buildAfter = Date.now() + 2200;
    const sword = selectCombatSword(bot, stock(bot));
    if (sword) await hold(bot, sword, signal, true);
  }
  return placed;
}

// While drawing, move across the firing line. Keep the chosen shot open while
// scoring both sides by how many other archers lose sight of us.
function strafeForShot(bot, target, threats, now) {
  const pos = bot.entity.position;
  const delta = target.entity.position.minus(pos);
  const right = new Vec3(-delta.z, 0, delta.x).normalize();
  // Make sustained progress around the End island to load the far towers.
  const endFight = threats.some(t => t.entity.name === 'ender_dragon');
  const preferred = endFight ? (Math.floor(now / 6000) % 2 ? 1 : -1) : (Math.floor(now / 950) % 2 ? 1 : -1);
  let best = null, bestCover = -1;
  for (const sign of [preferred, -preferred]) {
    const end = pos.plus(right.scaled(1.35 * sign));
    if (endFight && radiusFromAltar(pos) <= 18 && radiusFromAltar(end) > 18) continue;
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
  return Boolean(best);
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

export function bowAim(bot, t) {
  // Solve the low arc of p(n) = p0 + v0*S(n) - 5*(n-S(n)) Y,
  // S(n) = sum(0.99^i). Full draw starts at 3 blocks/tick.
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
  const center = aimAt(t.entity).offset(0, 0.1, 0);
  const v = t.velocity ?? t.entity.velocity;
  const flying = AIR_RANGE.has(t.entity.name);
  const lead = new Vec3(v?.x || 0, flying ? v?.y || 0 : 0, v?.z || 0);
  const self = bot.entity.velocity;
  const witherClose = t.entity.name === 'wither' && eye.distanceTo(center) <= 14;
  const inherited = witherClose
    ? new Vec3(0, 0, 0)
    : new Vec3(self?.x || 0, bot.entity.onGround ? 0 : self?.y || 0, self?.z || 0);
  let ticks = eye.distanceTo(center) / 3, aim = center;
  for (let i = 0; i < 8; i++) {
    const travel = (1 - 0.99 ** ticks) * 100;
    const maxLead = t.entity.name === 'wither' ? 3 : t.entity.name === 'ender_dragon' ? 14 : flying ? 26 : 8;
    aim = center.plus(lead.scaled(Math.min(ticks, maxLead))).minus(inherited.scaled(travel))
      .offset(0, 5 * (ticks - travel), 0);
    ticks = Math.log(1 - Math.min(0.55, eye.distanceTo(aim) / 300)) / Math.log(0.99);
  }
  return aim;
}

// A direct eye ray often hits the obsidian rim below a tall crystal.
// Check the actual arc before walking around an otherwise shootable spire.
function clearCrystalArc(bot, entity, d) {
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
  let p = eye.offset(0, -0.1, 0);
  let velocity = bowAim(bot, { entity, d }).minus(eye).normalize().scaled(3);
  const end = aimAt(entity);
  for (let i = 0; i < 45; i++) {
    const remaining = p.distanceTo(end);
    const next = remaining <= velocity.norm() ? end : p.plus(velocity);
    if (!clearRay(bot, p, next)) return false;
    if (next === end) return true;
    p = next;
    velocity = velocity.scaled(0.99).offset(0, -0.05, 0);
  }
  return false;
}

function meleeReach(bot, entity) {
  if (entity.name === 'ender_dragon') return bot.entity.position.distanceTo(entity.position) <= 4.5;
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
  const delta = eye.minus(entity.position);
  const r = (entity.width || 0.6) / 2;
  return Math.hypot(Math.max(0, Math.abs(delta.x) - r), Math.max(0, Math.abs(delta.z) - r),
    Math.max(0, -delta.y, delta.y - (entity.height || 1.6))) <= 2.95;
}

export const SWORD_COOLDOWN_MS = 625;

function activeEffect(bot, name, fallback) {
  const id = bot.registry?.effectsByName?.[name]?.id ?? fallback;
  return Object.entries(bot.entity.effects ?? {}).find(([key, e]) => {
    if (!e || e.duration === 0) return false;
    const effect = String(e.name ?? key).replace(/^minecraft:/, '').toLowerCase();
    const value = Number(e.id ?? key);
    return effect === name.toLowerCase() || value === id || (name === 'Strength' && value === 5);
  })?.[1];
}
const hasEffect = (bot, name, fallback) => Boolean(activeEffect(bot, name, fallback));

export function combatConsumable(bot, threats, ledger, now = Date.now()) {
  if (!threats.length) return;
  const items = bot.inventory.items();
  const wither = threats.find(t => t.entity.name === 'wither');
  const boss = ledger.boss || threats.some(t => isBoss(t.entity));
  const apple = !ledger.apple && items.find(i => i.name === 'enchanted_golden_apple');
  const falling = bot.entity.velocity?.y < -0.7;
  if (apple && (wither ? bot.health <= 16 :
    bot.health <= 13 || (boss && (falling || bot.health <= 15 || hasEffect(bot, 'Wither', 19))))) return apple;
  if (threats.some(t => t.entity.name === 'blaze') && !hasFireResistanceEffect(bot) && !(now < ledger.fireUntil)) {
    const fire = items.find(i => ['long_fire_resistance', 'fire_resistance'].includes(combatPotion(i)));
    if (fire) return fire;
  }
  if (!hasEffect(bot, 'Strength', 4) && !(now < ledger.strengthUntil) && (ledger.drunk ?? 0) < (boss ? 3 : 1)) {
    const strength = items.find(i => combatPotion(i) === 'strong_strength') ??
      items.find(i => ['strength', 'long_strength'].includes(combatPotion(i)));
    if (strength) return strength;
  }
  if (wither && apple && bossPhase(wither.entity) !== 'charging') return apple;
}

// Mineflayer can finish its eatingTask on the equip acknowledgement alone.
// Keep exclusive ownership of the hand until the server confirms consumption.
export async function consumeCombatItem(bot, item, ledger, signal, move) {
  const potion = combatPotion(item);
  const apple = item.name === 'enchanted_golden_apple';
  const food = !potion && !apple;
  const fire = potion?.endsWith('fire_resistance');
  const effect = () => fire ? activeEffect(bot, 'FireResistance', 11) :
    potion ? activeEffect(bot, 'Strength', 4) : apple ? activeEffect(bot, 'Absorption', 21) : null;
  const matches = it => it?.name === item.name && (!potion || combatPotion(it) === potion);
  const count = () => bot.inventory.items().reduce((n, it) => n + (matches(it) ? it.count ?? 1 : 0), 0);
  if (!await hold(bot, item, signal, true)) return false;
  await delay(100, null, { signal });
  if (!matches(bot.heldItem) || bot.health <= 0 || (food && bot.food >= 20)) return false;
  const beforeCount = count(), beforeFood = bot.food, beforeEffect = effect();
  const duration = beforeEffect?.duration, amplifier = beforeEffect?.amplifier;
  const start = Date.now();
  try {
    if (bot.activateItem) bot.activateItem();
    else await bot.consume();
    while (!(bot.health <= 0)) {
      signal.throwIfAborted();
      const elapsed = Date.now() - start;
      const current = effect();
      const refreshed = current && (!beforeEffect || current.duration > duration || current.amplifier > amplifier);
      const eaten = food && elapsed >= 1550 && (bot.food > beforeFood || bot.food >= 20);
      if (count() < beforeCount || refreshed || eaten ||
          (elapsed >= 1550 && (!bot.heldItem || (potion && bot.heldItem.name === 'glass_bottle')))) {
        if (apple) ledger.apple = true;
        else if (fire) ledger.fireUntil = Date.now() + 1500;
        else if (potion) {
          ledger.drunk = (ledger.drunk ?? 0) + 1;
          if (potion === 'strong_strength') ledger.strongDrunk = (ledger.strongDrunk ?? 0) + 1;
          ledger.strengthUntil = Date.now() + 1500;
        }
        return true;
      }
      if (elapsed >= 2200) break;
      await move?.();
      await delay(Math.min(80, 2200 - elapsed), null, { signal });
    }
    return false;
  } finally {
    bot.deactivateItem?.();
  }
}

const CARDINAL = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
function cageBars(bot, center, side) {
  return [0, 1].map(y => bot.blockAt(center.plus(side.scaled(2)).offset(0, y, 0)))
    .filter(b => b?.name === 'iron_bars');
}

function groundBelow(bot, cell, depth = 48) {
  for (let i = 0; i <= depth; i++) {
    const p = cell.offset(0, -i, 0);
    if (walkable(bot, p)) return p;
    if (!safeAir(bot.blockAt(p))) break;
  }
}

// Pick a cardinal face so both the mining position and the eventual shot
// line up with the opening. Descend only through our own scaffolding.
export function cageRoute(bot, crystal, missed = false) {
  const center = crystal.position.floored();
  const sides = CARDINAL.filter(side => cageBars(bot, center, side).length);
  if (!sides.length && !missed) return;
  const pos = bot.entity.position;
  const options = [];
  for (const side of sides.length ? sides : CARDINAL) {
    for (const radius of [3, 4, 5, 6]) {
      const base = groundBelow(bot, center.plus(side.scaled(radius)));
      if (!base || base.y >= center.y || !free(bot, base.offset(0, 2, 0))) continue;
      options.push({ center, side, base, groundY: base.y, top: base.y, crystal, distance: pos.distanceTo(base) + (radius - 3) * 4 });
      break;
    }
  }
  return options.sort((a, b) => a.distance - b.distance)[0];
}

function bestPickaxe(bot, block) {
  const picks = bot.inventory.items().filter(it => it.name.endsWith('_pickaxe'));
  const tiers = ['netherite', 'diamond', 'iron', 'golden', 'stone', 'wooden'];
  const time = it => block.digTime?.(it.type, false, false, false, it.enchants ?? [], bot.entity.effects) ?? Infinity;
  const rank = it => tiers.findIndex(tier => it.name.startsWith(tier + '_'));
  return picks.sort((a, b) => time(a) - time(b) || rank(a) - rank(b))[0];
}

async function digCombatBlock(bot, block, signal, kind = 'own', safe) {
  if (!block || protectedAt(bot, block.position)) return false;
  const tool = kind === 'leaf' ? selectCombatSword(bot, stock(bot)) : bestPickaxe(bot, block);
  if (tool && !await hold(bot, tool, signal, true)) return false;
  if (safe && !safe()) return false;
  signal.throwIfAborted();
  const fresh = bot.blockAt(block.position);
  if (fresh?.name !== block.name || protectedAt(bot, block.position)) return false;
  if (kind === 'own' ? !ownBlock(bot, fresh) :
      kind === 'leaf' ? !naturalLeaf(bot, fresh) : fresh.name !== 'iron_bars') return false;
  const cancel = () => bot.stopDigging?.();
  const guard = safe && setInterval(() => {
    if (!safe() || protectedAt(bot, block.position)) cancel();
  }, 40);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await bot.dig(fresh, true);
    if (!free(bot, block.position)) return false;
    const state = perBot.get(bot);
    state.placedByBot.delete(block.position.toString());
    state.material.delete(block.position.toString());
    return true;
  } catch {
    signal.throwIfAborted();
    return false;
  } finally {
    clearInterval(guard);
    signal.removeEventListener('abort', cancel);
  }
}

function interruptCage(bot, route) {
  return !alive(route.crystal) || bot.health < 10 || Object.values(bot.entities).some(e =>
    e.position && alive(e) && (bossPhase(e) === 'perched' ||
      (e.name === 'area_effect_cloud' && bot.entity.position.distanceTo(e.position) < 4.5)));
}

async function workCage(bot, route, signal) {
  const { center, side, groundY } = route;
  const feet = bot.entity.position.floored();
  if (!bot.entity.onGround) return;
  route.lastProgressAt ??= Date.now();
  const workY = Math.max(groundY, center.y - 2);
  if (!route.down && feet.y < workY) {
    await jumpStack(bot, signal, () => interruptCage(bot, route), Math.min(3, workY - feet.y), true);
    const after = bot.entity.position.floored().y;
    if (after > route.top) {
      route.top = after;
      route.lastProgressAt = Date.now();
    }
    return;
  }
  bot.setControlState('sneak', true);
  if (!route.down) {
    for (const bar of cageBars(bot, center, side)) {
      if (interruptCage(bot, route) || !await digCombatBlock(bot, bar, signal, 'bars')) return;
      route.lastProgressAt = Date.now();
    }
    route.open = true;
    route.down = true;
  }
  if (feet.y <= groundY) {
    route.done = true;
    return;
  }
  const support = bot.blockAt(feet.minus(UP));
  if (ownBlock(bot, support)) {
    if (await digCombatBlock(bot, support, signal)) route.lastProgressAt = Date.now();
  } else if (feet.y <= groundY + 1 || !route.onColumn) {
    route.done = true;
  }
}

// Only step off a high ledge onto a verified End-stone landing. A clear
// vertical column, including headroom, is mandatory even with a bucket.
export function endDrop(bot, goal) {
  const feet = bot.entity.position.floored();
  const delta = goal.minus(bot.entity.position);
  const bucket = bot.inventory.items().some(i => i.name === 'water_bucket');
  for (const dir of [...CARDINAL].sort((a, b) => b.dot(delta) - a.dot(delta))) {
    const p = feet.plus(dir);
    if (!walkableSpace(bot, p)) continue;
    const ground = groundBelow(bot, p, bucket ? 8 : 5);
    if (!ground || feet.y - ground.y < 4 || bot.blockAt(ground.minus(UP))?.name !== 'end_stone') continue;
    if (combatLanding(bot, ground)) return ground;
  }
}

// Seek another sight line on the island instead of waiting at an already
// satisfied pathfinder goal underneath an airborne target.
function islandView(bot, target) {
  const pos = bot.entity.position;
  const angle = Math.atan2(pos.z, pos.x);
  const radii = target.name === 'ender_dragon' ? [17, 16] : [24, 32, 16];
  let fallback;
  for (const turn of [0.55, -0.55, 1.1, -1.1]) {
    for (const radius of radii) {
      const q = new Vec3(Math.cos(angle + turn) * radius, pos.y + 8, Math.sin(angle + turn) * radius);
      const p = groundBelow(bot, q.floored(), 24);
      if (!p || horizontal(pos, p) < 5 || !combatLanding(bot, p)) continue;
      fallback ??= p;
      if (clearRay(bot, p.offset(0.5, 1.62, 0.5), aimAt(target))) return p;
    }
  }
  return fallback;
}

function crystalGround(bot, point) {
  const ground = groundBelow(bot, point.floored(), 128);
  if (onMainIsland(bot) && (!ground || radiusFromAltar(point) > 42)) {
    const angle = Math.atan2(point.z, point.x);
    for (const radius of [37, 32, 26]) {
      for (const turn of [0, 0.3, -0.3, 0.6, -0.6]) {
        const q = new Vec3(Math.cos(angle + turn) * radius, point.y, Math.sin(angle + turn) * radius);
        const inner = groundBelow(bot, q.floored(), 128);
        if (inner && radiusFromAltar(inner) <= 38 && combatLanding(bot, inner)) return inner;
      }
    }
  }
  return ground && combatLanding(bot, ground) ? ground : undefined;
}

// Find a solid step in the direction of travel. The last block is a normal
// jump. At a four-block wall the remaining two-block step is checked again.
function cliffStep(bot, goal) {
  const feet = bot.entity.position.floored();
  const delta = goal.minus(bot.entity.position);
  if (!combatLanding(bot, feet) || protectedAt(bot, feet) || !tacticalBlock(stock(bot))) return;
  for (const dir of [...CARDINAL].sort((a, b) => b.dot(delta) - a.dot(delta))) {
    if (dir.dot(delta) <= 0) continue;
    const p = feet.plus(dir);
    let rise = 0;
    while (rise < 4) {
      const b = bot.blockAt(p.offset(0, rise, 0));
      if (b?.boundingBox !== 'block' || /fire|lava|magma|cactus|powder_snow/.test(b.name)) break;
      rise++;
    }
    const landing = p.offset(0, rise, 0);
    if (rise < 2 || !combatLanding(bot, landing)) continue;
    let clear = true;
    for (let y = 2; y <= rise + 1; y++) {
      const b = bot.blockAt(feet.offset(0, y, 0));
      if (!safeAir(b) && !naturalLeaf(bot, b)) clear = false;
    }
    if (clear) return { rise, landing };
  }
}

function dragonFlank(bot, dragon) {
  const yaw = dragon.yaw ?? 0;
  const dirs = [
    new Vec3(Math.cos(yaw), 0, -Math.sin(yaw)),
    new Vec3(-Math.cos(yaw), 0, Math.sin(yaw)),
    new Vec3(Math.sin(yaw), 0, Math.cos(yaw)),
    new Vec3(-Math.sin(yaw), 0, -Math.cos(yaw)),
    new Vec3(1, 0, 1).normalize(),
    new Vec3(-1, 0, 1).normalize(),
    new Vec3(1, 0, -1).normalize(),
    new Vec3(-1, 0, -1).normalize(),
  ];
  const goals = [];
  for (const radius of [3.2, 4.2, 5.2]) {
    for (const dir of dirs) {
      const p = groundBelow(bot, dragon.position.plus(dir.scaled(radius)).floored().offset(0, 4, 0), 10);
      if (p && !Object.values(bot.entities).some(e => e.name === 'area_effect_cloud' && inBreath(p, e))) {
        goals.push(p);
      }
    }
    if (goals.length) break;
  }
  return goals.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0];
}

async function cushionFall(bot, signal) {
  if (bot.entity.onGround || bot.entity.velocity?.y >= -0.6 || isInNether(bot)) return false;
  const bucket = bot.inventory.items().find(i => i.name === 'water_bucket');
  if (!bucket) return false;
  const landing = groundBelow(bot, bot.entity.position.floored(), 3);
  if (!landing || !await hold(bot, bucket, signal, true)) return false;
  await bot.lookAt(landing.offset(0.5, 0, 0.5), true);
  signal.throwIfAborted();
  bot.activateItem();
  return true;
}

// 水桶落地保命后立刻收回脚下水源，避免自己被水流冲卡在原地吃龙息
async function scoopPlacedWater(bot, signal) {
  if (isInNether(bot)) return false;
  const emptyBucket = bot.inventory.items().find(i => i.name === 'bucket');
  if (!emptyBucket) return false;
  const feet = bot.entity.position.floored();
  let source = null;
  for (const dx of [0, 1, -1]) {
    for (const dz of [0, 1, -1]) {
      for (const dy of [0, -1]) {
        const b = bot.blockAt(feet.offset(dx, dy, dz));
        if (b && b.name === 'water' && (b.metadata === 0 || b.getProperties?.()?.level === 0)) {
          source = b;
          break;
        }
      }
      if (source) break;
    }
    if (source) break;
  }
  if (!source) return false;
  if (!await hold(bot, emptyBucket, signal, true)) return false;
  await bot.lookAt(source.position.offset(0.5, 0.25, 0.5), true);
  signal.throwIfAborted();
  bot.activateItem();
  await delay(80, null, { signal });
  bot.deactivateItem?.();
  return true;
}

export async function runTacticalCombat(bot, { scan, chase, isHostile, plainBow = () => true, bowPower = () => 0,
  maxRange = 20, protectPlayer, signal, autoCombatSupplies = true, timeoutMs = 180000 }) {
  const state = perBot.get(bot) ?? { ready: 0, buildAfter: 0, blastAfter: 0 };
  if (state.active) return { ok: false, reason: 'combat_active' };
  perBot.set(bot, state);
  state.placedByBot = new Set();
  state.perchCells = [];
  state.perch = null;
  state.descending = false;
  state.returning = false;
  state.material = new Map();
  // Physical occupancy and pressure outside a wall are independent of sight lines.
  state.enemies = () => isHostile
    ? Object.values(bot.entities).filter(e => e?.position && e !== bot.entity && alive(e) && isHostile(e))
    : scan().map(t => t.entity);
  const invalidate = (oldBlock, newBlock) => {
    const key = oldBlock?.position?.toString();
    if (oldBlock?.name !== newBlock?.name) {
      state.placedByBot.delete(key);
      state.material.delete(key);
    }
  };
  const controller = new AbortController();
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const previous = new Map();
  const seen = new Map();
  const motion = new WeakMap();
  const crystals = new Map();
  let ledger, tower, chasingAt, lastMoveAt, lastMovePos, retreatSince, lastHitAt = 0;
  let kiting = false, closingGhast, volleyUntil = 0, leafRetryAt = 0;
  let rallyPendingCount, viewpoint, viewTarget, viewUntil = 0;
  let lastReductionAt = Date.now();
  let cell, stationarySince, lastShotAt = 0, relocateUntil = 0, exitUntil = 0, exitEnemy;
  let manualSteerUntil = 0, manualSteerGoal = null, stuckTicks = 0;
  const auto = bot.autoEat?.enabled;
  let using = null, chasing = null, lastSeen = 0, shots = 0, hits = 0;
  const release = (fire = false) => {
    // Releasing a drawn bow actually fires. Switch slots to cancel a shot.
    if (using?.action === 'bow' && !fire && bot.setQuickBarSlot) {
      const start = bot.inventory.hotbarStart ?? 36;
      const sword = selectCombatSword(bot, stock(bot));
      const slot = sword?.slot - start;
      const fallback = Array.from({ length: 9 }, (_, i) => i).find(i =>
        i !== bot.quickBarSlot && !bot.inventory.slots?.[start + i]?.name?.endsWith('arrow'));
      if (slot >= 0 && slot < 9) bot.setQuickBarSlot(slot);
      else if (fallback != null) bot.setQuickBarSlot(fallback);
    }
    if (using) bot.deactivateItem();
    using = null;
  };
  const stopChase = (clearManual = false) => {
    if (chasing != null) bot.pathfinder?.setGoal(null);
    chasing = null;
    lastMovePos = null;
    if (clearManual) {
      manualSteerUntil = 0;
      manualSteerGoal = null;
      stuckTicks = 0;
    }
  };
  const directSteer = async (targetPos) => {
    // Release a previous jump even if the next lane is obstructed.
    bot.setControlState('jump', false);
    const pos = bot.entity.position;
    if (stuckTicks >= 2 && bot.entity.onGround) {
      const step = cliffStep(bot, targetPos);
      if (step) {
        bot.clearControlStates();
        if (Date.now() < state.stackRetryAt) return;
        const interrupted = () => needsLavaEscape(bot) || !combatLanding(bot, step.landing) ||
          scan().some(t => t.danger || (!t.ranged && t.reachable));
        const placed = await jumpStack(bot, active, interrupted, Math.min(2, step.rise - 1), isInNether(bot));
        if (!placed) return;
        if (step.rise - placed > 1) {
          manualSteerUntil = Date.now() + 650;
          return;
        }
        if (!bot.entity.onGround || interrupted()) return;
        await bot.lookAt(step.landing.offset(0.5, 1, 0.5), true);
        active.throwIfAborted();
        bot.setControlState('forward', true);
        bot.setControlState('jump', Boolean(bot.entity.onGround));
        stuckTicks = 0;
        return;
      }
      const support = bot.blockAt(pos.floored().minus(UP));
      const below = bot.blockAt(pos.floored().offset(0, -2, 0));
      if (!state.perch && ownBlock(bot, support) && below?.boundingBox === 'block' &&
          !/lava|magma|cactus|fire/.test(below.name) && await digCombatBlock(bot, support, active)) {
        state.perch = null;
        return;
      }
      const landing = endDrop(bot, targetPos);
      if (landing) {
        bot.clearControlStates();
        await bot.lookAt(landing.offset(0.5, pos.y - landing.y + 1.62, 0.5), true);
        active.throwIfAborted();
        bot.setControlState('forward', true);
        return;
      }
    }
    const raw = targetPos.minus(pos);
    raw.y = 0;
    const dist = raw.norm();
    if (dist < 0.35) return;
    let dir = raw.scaled(1 / dist);
    if (stuckTicks === 1 || stuckTicks >= 3) {
      const angle = stuckTicks === 1 ? 33 : [55, -55, 95, -95][(stuckTicks - 3) % 4];
      const ang = angle * Math.PI / 180;
      const c = Math.cos(ang), s = Math.sin(ang);
      dir = new Vec3(dir.x * c - dir.z * s, 0, dir.x * s + dir.z * c);
    }
    const ahead = pos.plus(dir.scaled(1.0)).floored();
    const dropGround = groundBelow(bot, ahead.offset(0, 2, 0), 5);
    const cloud = dropGround && Object.values(bot.entities).find(e =>
      e.name === 'area_effect_cloud' && e.position && e.isValid !== false && inBreath(dropGround, e));
    if (cloud) {
      return sprintAway(bot, [{ entity: cloud, danger: true, d: pos.distanceTo(cloud.position) }], active);
    }
    if (!dropGround) return;
    await bot.lookAt(pos.plus(dir.scaled(3)).offset(0, 1.62, 0), true);
    active.throwIfAborted();
    bot.setControlState('sneak', false);
    bot.setControlState('forward', true);
    bot.setControlState('sprint', dist > 2.2);
    const stepBlock = bot.blockAt(ahead);
    const needJump = (stepBlock && stepBlock.boundingBox === 'block') ||
      Math.hypot(bot.entity.velocity?.x || 0, bot.entity.velocity?.z || 0) < 0.08;
    bot.setControlState('jump', Boolean(needJump && bot.entity.onGround));
  };
  const pursue = async (key, goal = key, tolerance = 1) => {
    if (!goal?.position) return;
    const now = Date.now(), pos = bot.entity.position;
    // Jumping in place against a wall is not horizontal progress.
    if (!lastMovePos || Math.hypot(pos.x - lastMovePos.x, pos.z - lastMovePos.z) >= 0.65) {
      if (lastMovePos) stuckTicks = 0;
      lastMovePos = pos.clone();
      lastMoveAt = now;
    }
    if (now < manualSteerUntil && manualSteerGoal) {
      await directSteer(goal.position);
      return;
    }
    const horizDist = Math.hypot(goal.position.x - pos.x, goal.position.z - pos.z);
    const stuck = (horizDist > (key === tower ? 0.35 : Math.max(1.5, tolerance)) ||
      Math.abs(pos.y - goal.position.y) >= 2) && (
      now - lastMoveAt >= 900 ||
      (chasing === key && now - chasingAt >= 300 && bot.pathfinder?.isMoving?.() === false)
    );
    if (!stuck && chasing === key) return;
    if (stuck) {
      stopChase(false);
      bot.clearControlStates();
      stuckTicks++;
      manualSteerUntil = now + 650;
      manualSteerGoal = goal.position.clone();
      await directSteer(goal.position);
      return;
    }
    chase(goal, Math.max(1, tolerance));
    chasing = key;
    chasingAt = now;
  };
  const reset = () => {
    release();
    stopChase(true);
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
  bot.on?.('blockUpdate', invalidate);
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
    while (bot.health > 0 && (Date.now() - start < timeoutMs || (tower && Date.now() - tower.lastProgressAt < 12000))) {
      if (tower && Date.now() - start >= timeoutMs) tower.down = true;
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
      const hazard = combatHazard(bot);
      const cloud = hazard?.entity.name === 'area_effect_cloud';
      const boss = threats.some(t => isBoss(t.entity));
      const perched = threats.find(t => bossPhase(t.entity) === 'perched');
      const wither = threats.find(t => t.entity.name === 'wither');
      const airRaid = threats.some(t => t.entity.name === 'ghast');
      const antiBlast = threats.some(t => ['ghast', 'wither'].includes(t.entity.name));
      if (tower && !tower.down) {
        const stalled = tower.lastProgressAt == null
          ? now - tower.approachAt > 20000
          : now - tower.lastProgressAt > 12000;
        if (stalled || interruptCage(bot, tower)) tower.down = true;
      }
      if (threats.length || cloud) {
        // A scheduler retry with the same live targets is still this encounter.
        if (!ledger) {
          const recent = state.ledger;
          if (recent && now - recent.last < 10000 && threats.some(t => recent.targets.has(t.entity))) {
            ledger = recent;
          } else {
            ledger = { targets: new WeakSet() };
            state.buildAfter = state.blastAfter = 0;
          }
          state.ledger = ledger;
        }
        ledger.last = now;
        ledger.boss ||= boss;
        for (const t of threats) {
          ledger.targets.add(t.entity);
          // Relative-move packets update position without necessarily
          // refreshing velocity. Sample across multiple network ticks.
          if (t.ranged && AIR_RANGE.has(t.entity.name)) {
            const sample = motion.get(t.entity);
            const elapsed = now - sample?.time;
            if (!sample || elapsed >= 150) {
              const velocity = elapsed <= 400 ? t.entity.position.minus(sample.pos).scaled(50 / elapsed) : null;
              motion.set(t.entity, { time: now, pos: t.entity.position.clone(), velocity });
            }
            t.velocity = motion.get(t.entity).velocity;
          }
          if (t.entity.name !== 'end_crystal') continue;
          let info = crystals.get(t.entity);
          if (!info) {
            info = { shots: 0 };
            crystals.set(t.entity, info);
          }
          t.deferred = now < info.deferredUntil;
          if (!t.deferred && !info.route && !(now < info.checkAfter)) {
            info.route = cageRoute(bot, t.entity);
            info.checkAfter = now + 750;
          }
          t.caged = Boolean(info.route && !info.route.done);
          // Give a screened crystal a bounded search, then let another
          // crystal (including a cage) or the dragon take priority.
          if (!t.caged && !t.deferred && (t.blocked || info.shots >= 3)) {
            info.searchAt ??= now;
            if (now - info.searchAt >= 6500) {
              info.deferredUntil = now + 9000;
              info.shots = 0;
              info.searchAt = null;
              t.deferred = true;
            } else if (info.shots >= 3 && now - info.searchAt < 2300) t.blocked = true;
          } else info.searchAt = null;
        }
        if (autoCombatSupplies && threats.length) supplyCombatItems(bot, ledger, ledger.boss);
      }
      const inventory = stock(bot);
      const sword = selectCombatSword(bot, inventory);
      const isNormanTrialKit = Boolean(sword && gear(sword) === 'norman_sword');
      const block = tacticalBlock(inventory, antiBlast);
      const food = inventory.find(it => it.name === 'cooked_beef') ?? inventory.find(it => FOOD.has(it.name));
      const bows = inventory.filter(it => it.name === 'bow');
      const elevatedHorde = state.perch && threats.some(t => t.ranged);
      const bow = (ledger?.boss || airRaid || elevatedHorde ? bows.sort((a, b) => bowPower(b) - bowPower(a))[0] : bows.find(plainBow)) ??
        (!isNormanTrialKit && bot.inventory.items().find(it => it.name === 'bow'));
      const canShoot = bow && (
        isNormanTrialKit
          ? (inventory.some(it => it.name === 'arrow') &&
             ![...bot.inventory.items(), bot.inventory.slots?.[45]].some(it =>
               it && (['spectral_arrow', 'tipped_arrow'].includes(it.name) || (it.name === 'arrow' && !ordinary(it)))))
          : bot.inventory.items().some(it => it?.name === 'arrow' || it?.name === 'spectral_arrow' || it?.name === 'tipped_arrow')
      );
      const withered = hasEffect(bot, 'Wither', 19);
      const canEat = food && bot.food < 20 && (bot.health < 16 || (withered && bot.health <= 16) || bot.food < 16);
      const archer = threats.find(t => t.ranged || t.entity.name === 'wither');
      // An arrow can briefly lift us off the column. Wait for landing before
      // forgetting the perch, or we may build another tower on top of it.
      const feet = bot.entity.position;
      if (state.perch && bot.entity.onGround) {
        state.perchCells = state.perchCells.filter(p => ownBlock(bot, bot.blockAt(p.minus(UP))));
        state.perch = nearestPerch(state, feet);
        if (!state.perch || feet.y !== state.perch.y || perchOffset(feet, state.perch) > 0.81) {
          state.perch = null;
          state.returning = false;
          state.buildAfter = 0;
          stopChase();
        }
      }
      const elevated = Boolean(state.perch) && !boss && !threats.some(t => t.brute && !t.belowPerch);
      // Sight-line churn and missed arrows are not progress. Count only
      // tracked enemies that actually died or left the loaded world.
      for (const [id, entity] of seen) {
        if (!alive(entity) || bot.entities[id] !== entity) {
          seen.delete(id);
          lastReductionAt = now;
        }
      }
      for (const t of threats) seen.set(t.entity.id, t.entity);
      if (threats.length) lastSeen = now;
      const hidden = [...seen.values()]
        .filter(e => alive(e) && bot.entities[e.id] === e && !threats.some(t => t.entity === e) &&
          e.position.distanceTo(feet) <= combatRange(e.name, maxRange) + 6)
        .sort((a, b) => feet.distanceTo(a.position) - feet.distanceTo(b.position))[0];
      if (!cloud && !tower && !(elevated && hidden) && (!lastSeen || now - lastSeen > (hidden ? 8000 : 2600))) break;
      const drawing = using?.action === 'bow';
      const offset = elevated && perchOffset(feet, state.perch);
      if (elevated && !state.descending && bot.entity.onGround && !cloud && hazard?.action !== 'parry' &&
          (drawing ? offset > 0.42 : offset > (state.returning ? 0.16 : 0.32))) {
        if (!drawing) release();
        stopChase(true);
        bot.clearControlStates();
        await centerPerch(bot, state, active);
        await delay(40, null, { signal: active });
        continue;
      }
      if (bot.entity.onGround && (!drawing || offset <= 0.16)) state.returning = false;
      if (!bot.entity.onGround && bot.entity.velocity?.y < -0.6) {
        reset();
        if (await cushionFall(bot, active)) {
          await delay(60, null, { signal: active });
          continue;
        }
      }
      if (bot.entity.onGround && bot.heldItem?.name === 'bucket' && await scoopPlacedWater(bot, active)) {
        const readyWeapon = sword ?? (canShoot ? bow : null);
        if (readyWeapon) await hold(bot, readyWeapon, active, true);
      }
      const urgent = cloud || hazard?.action === 'parry' ||
        threats.some(t => t.danger || (bossPhase(t.entity) === 'charging' && t.d < 16));
      // Allow a few ticks for Paper's inventory update before committing
      // to a multi-jump pillar. Keep scanning for immediate danger.
      if (!urgent && !perched && bot.health > 13 && now < ledger?.awaitStockUntil && threats.every(t => t.d > 4) &&
          !inventory.some(i => combatPotion(i) === 'strong_strength')) {
        await delay(40, null, { signal: active });
        continue;
      }
      if (!urgent && bot.health > 13 && !tower && !boss && !airRaid && bot.entity.onGround && now >= leafRetryAt &&
          !threats.some(t => t.reachable) && !(using?.action === 'bow' && threats.some(t => !t.blocked))) {
        const leaf = threats.find(t => t.leaf)?.leaf;
        if (leaf) {
          reset();
          if (elevated) bot.setControlState('sneak', true);
          if (await digCombatBlock(bot, leaf, active, 'leaf')) continue;
          leafRetryAt = Date.now() + 1000;
        }
      }
      // The apple is the one consumable we can start during a breath escape.
      // Keep the hand free for an imminent parry or a swelling creeper.
      const rescueApple = (cloud || threats.length) && bot.health <= 13 && !ledger?.apple && hazard?.action !== 'parry' &&
        !threats.some(t => t.danger || (t.creeper && t.d < 3.5)) &&
        bot.inventory.items().find(i => i.name === 'enchanted_golden_apple');
      const supply = rescueApple || (!urgent && !tower && !perched && combatConsumable(bot, threats, ledger, now));
      const useItem = async item => {
        reset();
        const move = async () => {
          const danger = combatHazard(bot);
          if (danger?.entity.name === 'area_effect_cloud') return sprintAway(bot, [danger], active);
          if (elevated) {
            bot.setControlState('sneak', true);
            if (!await centerPerch(bot, state, active)) bot.setControlState('forward', false);
            return;
          }
          if (tower || !bot.entity.onGround) return;
          const live = scan(previous);
          const melee = live.filter(t => !t.ranged && !t.blocked && t.d <= 10);
          if (wither && bot.entity.position.distanceTo(wither.entity.position) < 18) {
            await moveOutOfHazard(bot, wither, active, true);
          } else if (melee.length) {
            if (!await sprintAway(bot, melee, active)) await moveOutOfHazard(bot, melee[0], active, true);
          } else if (live.some(t => t.d < 10) || (item === food && live.length)) {
            await sprintAway(bot, live, active);
          } else bot.clearControlStates();
        };
        await move();
        await consumeCombatItem(bot, item, ledger, active, move);
        bot.clearControlStates();
        if (bot.heldItem?.name === 'glass_bottle' || bot.heldItem?.name === item.name) {
          const readyWeapon = elevated && canShoot && !threats.some(t => !t.ranged && t.reachable)
            ? bow : sword ?? (canShoot ? bow : null);
          if (readyWeapon) await hold(bot, readyWeapon, active, true);
        }
      };
      const canBuild = block && bot.entity.onGround && !(now < state.stackRetryAt) && now >= exitUntil && now >= (threats.some(t => t.danger) ? state.blastAfter : state.buildAfter);
      const heightLimit = pillarHeight(bot, airRaid ? 8 : 5);
      // Heavy crossfire calls for a bunker even when the potion was already drunk.
      if (!rescueApple && !tower && !urgent && heightLimit < 3 && !elevated && canBuild &&
          threats.some(t => t.brute) && !threats.some(t => t.reachable && !t.blocked) &&
          (threats.filter(t => t.ranged).length >= 2 || threats.filter(t => t.brute).length >= 2)) {
        reset();
        state.buildAfter = now + 8000;
        await buildLowBunker(bot, threats.find(t => t.brute).entity, active, antiBlast);
        if (!supply) continue;
      }
      if (supply) {
        await useItem(supply);
        await delay(60, null, { signal: active });
        continue;
      }
      const shield = bot.inventory.slots?.[45]?.name === 'shield' ? bot.inventory.slots[45] :
        bot.inventory.items().find(i => i.name === 'shield');
      if (!elevated || bot.health >= 14) recoveringUntil = 0;
      let { action, target } = decideTactics(threats, {
        health: bot.health, canBuild, canShoot, canEat, elevated, hazard,
        canShield: Boolean(shield), pillarHeight: heightLimit, withered, kiting,
        retreatMs: retreatSince ? now - retreatSince : 0, countered: now - lastHitAt < 1200,
        canRecover: bot.food >= 18 && (!recoveringUntil || now < recoveringUntil),
      });
      kiting = action === 'kite';
      // Stop the building cycle before switching hands. While the cell is
      // occupied, sweep the nearest visible attacker and run between swings.
      const crowded = !boss && !tower && !elevated && !urgent && sword &&
        (occupied(bot, feet.floored()) || now < state.stackRetryAt);
      const counter = crowded && threats.filter(t => !t.creeper && !t.blocked && t.reachable)
        .sort((a, b) => a.d - b.d)[0];
      if (counter) {
        action = 'melee';
        target = counter;
      } else if (crowded && action === 'pillar') {
        action = 'sprint';
      }
      const dragon = threats.find(t => t.entity.name === 'ender_dragon');
      if (dragon && !perched && !tower && !hazard && ['approach', 'bow', 'cage'].includes(action)) {
        const pending = threats.filter(t => t.entity.name === 'end_crystal' && !t.deferred);
        const lateFight = pending.length * 2 <= crystals.size ||
          (!pending.some(t => t.caged) && [...crystals.values()].some(c => c.route?.open || now < c.deferredUntil));
        // Return between tower runs, with a short volley before resuming
        // crystal work. Never pull an active builder away from its scaffold.
        if (lateFight && radiusFromAltar(feet) > 18 && (!pending.length || pending.length !== rallyPendingCount)) {
          action = 'rally';
        } else if (lateFight) {
          if (pending.length !== rallyPendingCount) {
            rallyPendingCount = pending.length;
            volleyUntil = now + 3200;
          }
          if (canShoot && !dragon.blocked && dragon.d <= 84 && (now < volleyUntil || !pending.length)) {
            action = 'bow';
            target = dragon;
          }
        }
      }
      if (!hazard && !threats.length && canEat && bot.entity.onGround) action = 'eat';
      if (!tower && action === 'cage') {
        tower = crystals.get(target.entity).route;
        tower.approachAt = now;
        if (interruptCage(bot, tower)) tower.down = true;
      }
      if (tower && (!cloud || (tower.onColumn && feet.y > tower.groundY))) {
        action = 'cage';
        const here = feet.floored();
        const dx = here.x - tower.base.x, dz = here.z - tower.base.z;
        tower.onColumn = !dx && !dz;
        if (!tower.onColumn && !bot.entity.onGround && !tower.down && tower.top === tower.groundY) {
          action = 'align';
        } else if (!tower.onColumn && bot.entity.onGround) {
          if (tower.top > tower.groundY || tower.down) {
            tower.down = true;
          } else if (feet.distanceTo(tower.base.offset(0.5, 0, 0.5)) <= 1.25 &&
                     Math.hypot(here.x - tower.center.x, here.z - tower.center.z) <= 4.6 &&
                     free(bot, here.offset(0, 2, 0))) {
            tower.base = here;
            tower.onColumn = true;
          } else action = 'align';
        } else if (!tower.down && feet.y === tower.base.y &&
                   feet.distanceTo(tower.base.offset(0.5, 0, 0.5)) > 0.35) action = 'align';
      }
      if (dragon && !hazard && !perched && !state.perch) {
        const stalled = now - stationarySince > 1800;
        const screened = action === 'approach' && target.blocked;
        const stuckApproach = stalled && (action === 'approach' || action === 'rally' ||
          (action === 'align' && tower.top === tower.groundY));
        if (screened || stuckApproach) {
          const focus = action === 'align' ? tower.crystal : action === 'rally' ? dragon.entity : target.entity;
          if (focus !== viewTarget || now >= viewUntil || !viewpoint ||
              horizontal(feet, viewpoint) < 2.5 || !combatLanding(bot, viewpoint)) {
            viewpoint = islandView(bot, focus);
            viewTarget = focus;
            viewUntil = now + 3000;
          }
          if (viewpoint) action = 'orbit';
        }
      }
      if (action === 'approach' && target.entity.name === 'ghast') closingGhast = target.entity;
      if (action === 'bow' && target.entity === closingGhast) {
        if (target.d > 39 && Math.hypot(feet.x - closingGhast.position.x, feet.z - closingGhast.position.z) > 6) action = 'approach';
        else closingGhast = null;
      }
      if (action === 'approach' && target.entity.name === 'ghast' && canShoot &&
          Math.hypot(feet.x - target.entity.position.x, feet.z - target.entity.position.z) <= 6) action = 'bow';
      // A pillar can occlude the whole group at its foot. Crouch to peek
      // over the edge, then let the next scan confirm line of sight.
      if (action === 'clear' && hidden && now - lastSeen > 200) {
        if (elevated) action = 'hold';
        else if (hidden.name !== 'creeper' && bot.health > (elevated ? 14 : 10) &&
                 (!protectPlayer || hidden.position.distanceTo(bot.players[protectPlayer].entity.position) <= combatRange(hidden.name, maxRange))) {
          action = 'reacquire';
        }
      }
      if (action === 'melee' && elevated && canShoot && !target.blocked && !meleeReach(bot, target.entity)) action = 'bow';
      if (elevated && !tower && !urgent && (threats.length || hidden) &&
          noCloseGhasts(state.enemies(), feet)) {
        const ground = [...seen.values()].filter(e => e.name !== 'ghast' &&
          e.position.distanceTo(feet) <= maxRange + 6);
        const steep = ground.length && ground.every(e =>
          horizontal(e.position, feet) < 3.5 && feet.y - e.position.y >= 3);
        const finish = steep || now - lastReductionAt >= 12000 || (airRaid && !ground.length);
        const blind = threats.length ? threats.every(t => t.blocked) : now - lastSeen > 3500;
        const idle = now - Math.max(start, lastHitAt, lastShotAt) > 7000;
        const unreachable = threats.length && threats.every(t =>
          !t.reachable && (t.blocked || (!canShoot && (t.belowPerch || t.d > 20))));
        const attack = threats.find(t => !t.blocked && (t.reachable ||
          (canShoot && !playerInShot(bot, bowAim(bot, t)))));
        const contact = threats.find(t => t.reachable && !t.creeper && t.entity.name !== 'ghast');
        if (contact && action !== 'eat') {
          state.descending = false;
          action = 'melee';
          target = contact;
        } else if (finish && action !== 'eat' && safeToDescend(bot, state)) {
          state.descending = true;
          action = 'descend';
        } else if (attack && (state.descending || (idle && action !== 'eat'))) {
          state.descending = false;
          target = attack;
          action = attack.reachable ? 'melee' : 'bow';
        } else if ((state.descending || blind || idle || unreachable) &&
                   action !== 'eat' && !threats.some(t => t.reachable) && safeToDescend(bot, state)) {
          state.descending = true;
          action = 'descend';
        } else {
          state.descending = false;
        }
      } else state.descending = false;
      const here = feet.floored();
      if (!cell?.equals(here)) {
        cell = here;
        stationarySince = now;
      }
      const screened = hidden ?? threats.find(t => t.blocked)?.entity;
      const stalled = now - stationarySince > 4000 && threats.find(t => t.d > 4)?.entity;
      const trapped = hidden || threats.every(t => t.blocked) || stalled;
      if (!tower && !boss && !elevated && !urgent && bot.entity.onGround && state.placedByBot.size &&
          action !== 'eat' && now >= exitUntil && now - Math.max(start, lastHitAt, lastShotAt) > 3500 &&
          trapped && (screened || stalled)) {
        const enemy = screened || stalled;
        reset();
        const opening = await openCover(bot, enemy, active);
        if (sword) await hold(bot, sword, active, true);
        if (opening) {
          exitUntil = Date.now() + 3500;
          exitEnemy = opening === 'exit' ? enemy : null;
          if (exitEnemy) await pursue(enemy);
          continue;
        }
      }
      if (now < exitUntil && !urgent && !boss && exitEnemy && alive(exitEnemy) &&
          bot.entities[exitEnemy.id] === exitEnemy && !threats.some(t => t.reachable && !t.blocked) &&
          !['eat', 'bow'].includes(action)) {
        action = 'reacquire';
      }
      if (action === 'recover' && !recoveringUntil) recoveringUntil = now + 3500;
      if (action === 'bow' && (target.blocked || playerInShot(bot, bowAim(bot, target)))) action = elevated ? 'hold' : 'sprint';
      if (!['melee', 'reacquire', 'align', 'approach', 'flank', 'rally', 'orbit'].includes(action)) stopChase(true);
      // Resolve a blocked retreat before releasing a drawn bow. Reuse the
      // normal attack checks and cooldown, never chase a brute into a corner.
      const retreat = hazard ? [hazard, ...threats] : threats;
      const cornered = action === 'sprint' && !await sprintAway(bot, retreat, active);
      if (action === 'sprint') retreatSince ??= now;
      else retreatSince = null;
      if (cornered && !hazard && !isBoss(target.entity) && target.entity.name !== 'end_crystal') {
        const close = sword && threats.find(t => !t.creeper && !t.blocked && meleeReach(bot, t.entity));
        if (close) {
          target = close;
          action = 'melee';
        } else if (canShoot && target.d >= 4 && !playerInShot(bot, bowAim(bot, target))) {
          action = 'bow';
        } else if (sword) {
          release();
          await hold(bot, sword, active, true);
        }
      }
      // Swing the held bow at incoming fireballs without resetting draw time.
      const keepDraw = using?.action === 'bow' && (action === 'dodge' || action === 'parry');
      if (action !== using?.action && !keepDraw) {
        const cancelBow = using?.action === 'bow';
        release();
        if (cancelBow && sword && !cloud && !elevated && action !== 'parry') await hold(bot, sword, active, true);
      }
      if (!chasing && now >= manualSteerUntil && action !== 'sprint') bot.clearControlStates();
      if (action === 'orbit') {
        await pursue(viewpoint, { position: viewpoint }, 1);
      } else if (action === 'rally') {
        const altar = new Vec3(Math.sign(feet.x) * 4, 80, Math.sign(feet.z) * 4);
        await pursue('altar', { position: groundBelow(bot, altar) ?? altar.offset(0, -16, 0) }, 2);
      } else if (action === 'kite') {
        if (!await moveOutOfHazard(bot, target, active, true)) {
          await bot.lookAt(aimAt(target.entity), true);
          strafeForShot(bot, target, threats, now);
        }
      } else if (action === 'parry') {
        if (elevated) bot.setControlState('sneak', true);
        await bot.lookAt(target.entity.position, true);
        active.throwIfAborted();
        bot.attack(target.entity);
      } else if (action === 'dodge') {
        await bot.lookAt(target.entity.position, true);
        active.throwIfAborted();
        if (elevated) {
          bot.setControlState('sneak', true);
          // Reassess incoming projectiles next tick before risking a parry.
        } else if (!strafeForShot(bot, target, threats, now)) {
          await sprintAway(bot, [target, ...threats], active);
        }
      } else if (action === 'shield') {
        await bot.lookAt(aimAt(target.entity), true);
        const offhand = shield === bot.inventory.slots?.[45];
        if (!using && (offhand || await hold(bot, shield, active, true))) {
          active.throwIfAborted();
          bot.activateItem(offhand);
          using = { action };
        }
      } else if (action === 'align') {
        const center = tower.base.offset(0.5, 0, 0.5);
        if (feet.distanceTo(center) <= 1.85 && clearRay(bot, feet.offset(0, 1, 0), center.offset(0, 1, 0))) {
          stopChase();
          bot.clearControlStates();
          await bot.lookAt(center.offset(0, 1.62, 0), true);
          active.throwIfAborted();
          bot.setControlState('sneak', true);
          bot.setControlState('forward', true);
        } else await pursue(tower, { position: tower.base });
      } else if (action === 'cage') {
        await workCage(bot, tower, active);
        if (tower.done) {
          const info = crystals.get(tower.crystal);
          if (!tower.open && alive(tower.crystal)) {
            info.deferredUntil = now + 30000;
            info.route = null;
          }
          tower = null;
          const weapon = sword ?? (canShoot ? bow : null);
          if (weapon) await hold(bot, weapon, active, true);
        }
      } else if (action === 'approach') {
        const e = target.entity;
        const route = crystals.get(e)?.route;
        if (e.name === 'end_crystal' && target.blocked && target.d < 70) {
          // Get farther out along the open face until we can see over the rim.
          const radial = route?.side ?? new Vec3(feet.x - e.position.x, 0, feet.z - e.position.z).normalize();
          const distance = Math.max(15, Math.hypot(feet.x - e.position.x, feet.z - e.position.z) + 6);
          const goal = e.position.plus(radial.scaled(distance));
          let ground = crystalGround(bot, goal);
          if ((!ground || horizontal(feet, ground) <= 2) && onMainIsland(bot)) ground = islandView(bot, e);
          if (ground) await pursue(ground.toString(), { position: ground });
          else {
            stopChase();
            await sprintAway(bot, [target], active);
          }
        } else {
          // Pathfinder goals for aerial targets must be on reachable ground.
          const landing = e.name === 'end_crystal' ? crystalGround(bot, e.position) : groundBelow(bot, e.position.floored(), 128);
          const tolerance = e.name === 'ghast' ? 12 : e.name === 'wither' ? 16 : 6;
          if (landing) await pursue(e, { position: landing }, tolerance);
          else await pursue(e, e, tolerance);
        }
      } else if (action === 'flank') {
        if (sword) await hold(bot, sword, active, true);
        const e = target.entity;
        const delta = e.position.minus(feet);
        const side = new Vec3(-delta.z, 0, delta.x).normalize();
        const corner = [1, -1].map(sign => feet.plus(side.scaled(2 * sign)).floored())
          .find(p => combatLanding(bot, p) && clearRay(bot, p.offset(0.5, 1.62, 0.5), aimAt(e)));
        if (corner) await pursue(corner.toString(), { position: corner });
        else await pursue(e);
      } else if (action === 'peek') {
        await bot.lookAt(aimAt(target?.entity ?? hidden), true);
        active.throwIfAborted();
        bot.setControlState('sneak', true);
        bot.setControlState('forward', true);
      } else if (action === 'descend') {
        if (bot.entity.onGround && await lowerPerch(bot, state, active)) {
          const enemy = hidden ?? threats[0]?.entity;
          if (sword) await hold(bot, sword, active, true);
          bot.setControlState('sneak', false);
          lastSeen = Date.now();
          if (enemy && enemy.name !== 'creeper') await pursue(enemy);
        }
      } else if (action === 'reacquire') {
        // Follow only a previously visible enemy via the non-digging pathfinder.
        // Attacks still require a fresh line-of-sight check on a later scan.
        const enemy = now < exitUntil && exitEnemy ? exitEnemy : hidden;
        await pursue(enemy);
      } else if (action === 'lintel') {
        state.buildAfter = now + 5500;
        await buildLintel(bot, target.entity, active);
      } else if (action === 'blast_cover' || action === 'wall') {
        const blast = action === 'blast_cover';
        if (blast) state.blastAfter = now + 2200;
        else state.buildAfter = now + 6500;
        if (await hold(bot, block, active)) await buildCover(bot, target.entity, blast ? 1 : 2, active, antiBlast);
        if (blast) await sprintAway(bot, threats, active);
        else if (sword) await hold(bot, sword, active, true);
      } else if (action === 'pillar') {
        // 脚边有近战怪贴脸拥挤时，先挥一剑击退腾出空间再跳搭，避免连切方块被撞偏失败
        const hugger = airRaid && sword && now >= state.ready && threats.find(t => !t.ranged && !t.creeper && !t.blocked && t.d <= 2.3);
        if (hugger && await hold(bot, sword, active, true)) {
          await bot.lookAt(aimAt(hugger.entity), true);
          active.throwIfAborted();
          bot.attack(hugger.entity);
          hits++;
          lastHitAt = Date.now();
          state.ready = lastHitAt + SWORD_COOLDOWN_MS;
          await delay(90, null, { signal: active });
        }
        const high = !airRaid && canShoot && threats.length >= 6 && threats.every(t => t.d >= 7);
        const site = airRaid && pillarSite(bot);
        if (site.cliff && now >= relocateUntil) {
          const open = CARDINAL.map(dir => here.plus(dir)).filter(p => combatLanding(bot, p) &&
            !protectedAt(bot, p) && pillarHeight(bot, 8, p) >= 4).find(p => !pillarSite(bot, p).cliff);
          if (open) {
            relocateUntil = now + 3000;
            await bot.lookAt(open.offset(0.5, 1.62, 0.5), true);
            active.throwIfAborted();
            bot.setControlState('forward', true);
            const until = Date.now() + 380;
            while (!bot.entity.position.floored().equals(open) && Date.now() < until) {
              await delay(30, null, { signal: active });
            }
            bot.clearControlStates();
            continue;
          }
        }
        const pillarTarget = airRaid ? site.height : high ? heightLimit : 3;
        const placed = await jumpStack(bot, active, () => needsLavaEscape(bot) ||
          scan().some(t => t.danger || isBoss(t.entity) ||
            (t.spider && t.reachable && t.d < 3.5) || (t.brute && t.d < 2.8 && !t.belowPerch)),
        pillarTarget, antiBlast);
        state.perch = placed >= 3 && bot.entity.onGround ? bot.entity.position.floored() : null;
        if (placed) state.buildAfter = Date.now() + (state.perch ? (airRaid ? 750 : 6000) : 250);
        else if (bot.entity.onGround && !needsLavaEscape(bot)) await sprintAway(bot, threats, active);
        state.columnBase = here;
        lastReductionAt = Date.now();
        state.perchCells = state.perch ? [state.perch] : [];
        state.returning = false;
        if (state.perch && airRaid && !needsLavaEscape(bot)) {
          await reinforcePerch(bot, state.perch, threats, active);
        }
        if (!needsLavaEscape(bot)) {
          const weapon = canShoot && ((state.perch && !scan().some(t => !t.ranged && t.reachable)) || !sword) ? bow : sword;
          if (weapon) await hold(bot, weapon, active, true);
        }
      } else if (action === 'eat') {
        await useItem(food);
      } else if (action === 'bow') {
        if (elevated) bot.setControlState('sneak', true);
        if (await hold(bot, bow, active, !isNormanTrialKit)) {
          const aim = bowAim(bot, target);
          await bot.lookAt(aim, true);
          active.throwIfAborted();
          if (elevated && bot.entity.onGround) await centerPerch(bot, state, active, aim);
          const steadyRelease = using && target.entity.name === 'wither' && now - using.since >= 820;
          if (steadyRelease) {
            bot.clearControlStates();
          } else if (archer && !elevated && bot.entity.onGround) {
            strafeForShot(bot, target, threats, now);
          }
          if (!using) {
            bot.activateItem();
            using = { action, since: Date.now() };
          } else if (now - using.since >= 1000) {
            release(true);
            shots++;
            lastShotAt = Date.now();
            const info = crystals.get(target.entity);
            if (info) info.shots++;
          }
        }
      } else if (action === 'melee') {
        const dragon = target.entity.name === 'ender_dragon';
        const enemy = target.entity;
        if (!sword) {
          stopChase();
          if (!elevated) await sprintAway(bot, threats, active);
        } else {
          const holdingSword = Boolean(bot.heldItem && (bot.heldItem.slot === sword.slot || gear(bot.heldItem) === gear(sword)));
          if (!holdingSword) {
            if (await hold(bot, sword, active, true) && !cornered && !counter) state.ready = Date.now() + SWORD_COOLDOWN_MS;
          }
          const close = !target.blocked && meleeReach(bot, enemy);
          const crowd = threats.filter(t => !t.creeper && t.d <= 4.5).length >= 2;
          if (close || elevated) {
            stopChase();
            bot.clearControlStates();
            if (elevated) bot.setControlState('sneak', true);
            if (boss && close && bot.entity.onGround && state.ready - now > 300 && heightLimit >= 3) {
              bot.setControlState('jump', true);
            } else if (counter && state.ready - now > 160) {
              if (!await sprintAway(bot, threats, active)) await moveOutOfHazard(bot, target, active, true);
            } else if (!counter && !boss && !cornered && !elevated && state.ready - now > 140 && target.d < 2.8) {
              await bot.lookAt(aimAt(enemy), true);
              if (safeCombatLane(bot, feet.minus(enemy.position))) bot.setControlState('back', true);
              else strafeForShot(bot, target, threats, now);
            } else if (close && bot.heldItem && (bot.heldItem.slot === sword.slot || gear(bot.heldItem) === gear(sword)) && now >= state.ready) {
              await bot.lookAt(target.strike ?? aimAt(enemy), true);
              active.throwIfAborted();
              // A sprint hit knocks back one pursuer. Sweeps require ground contact and low speed.
              const v = bot.entity.velocity;
              const settled = bot.entity.onGround && Math.hypot(v?.x || 0, v?.z || 0) <= 0.1;
              const allyNear = Object.values(bot.players ?? {}).some(p =>
                p.entity && p.entity !== bot.entity && p.entity.position?.distanceTo(enemy.position) < 1.8);
              const sweeping = crowd && ((elevated && target.spider) || counter);
              if (!needsLavaEscape(bot) && (!sweeping || settled) &&
                  (boss || cornered || !crowd || settled || now - state.ready > 180) &&
                  alive(target.entity) && meleeReach(bot, enemy)) {
                if (!counter && !boss && !cornered && (!crowd || allyNear) && !elevated && safeCombatLane(bot, enemy.position.minus(bot.entity.position))) {
                  bot.setControlState('forward', true);
                  bot.setControlState('sprint', true);
                }
                bot.attack(enemy);
                hits++;
                lastHitAt = Date.now();
                state.ready = lastHitAt + SWORD_COOLDOWN_MS;
              }
            }
          } else if (dragon) {
            const flank = dragonFlank(bot, target.entity);
            if (flank) await pursue(flank.toString(), { position: flank });
            else await pursue(target.entity);
            bot.setControlState('sprint', true);
          } else {
            await pursue(enemy);
          }
        }
      }
      if (elevated && state.perch && !['descend', 'peek', 'approach', 'reacquire'].includes(action)) {
        bot.setControlState('sneak', true);
        if (!bot.entity.onGround) await centerPerch(bot, state, active);
      }
      await delay(60, null, { signal: active });
    }
    return { ok: Boolean(lastSeen), reason: lastSeen ? undefined : 'no_hostiles', shots, hits };
  } finally {
    state.active = false;
    bot.removeListener?.('blockUpdate', invalidate);
    if (bot.health <= 0) state.ledger = null;
    clearInterval(fence);
    active.removeEventListener('abort', reset);
    if (!active.aborted) reset();
    if (auto) bot.autoEat.enableAuto();
  }
}
