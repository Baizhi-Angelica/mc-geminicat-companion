import { resolvePlayerTarget } from './playerTarget.js';
import { setTimeout as delay } from 'node:timers/promises';
import { Vec3 } from 'vec3';
import { extractMillItemTag } from './millenaireItemTag.js';
import minecraftData from 'minecraft-data';
import { equipBestArmor, scoreMeleeWeapon, selectBestBow, normalizeItemEnchants, stowShield } from './macros.js';
import { activeEffect, combatPotion, ensurePersonalToolForSuffix, hasBuildTag, isPersonalOpTagged, supplyCombatItems } from './opKitManager.js';
import { outsideOwnerFence, requestReunion, placeSurvivalBlock } from './companionSafety.js';
import { ensureFireResistance, getBotDimension, hasFireResistanceEffect, isInNether, needsLavaEscape } from './netherSurvival.js';
import { getThreatTier } from './threatScore.js';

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

const riskyFood = new Set(['rotten_flesh', 'chicken', 'suspicious_stew']);
const unsafeFood = new Set(['spider_eye', 'poisonous_potato', 'pufferfish', 'chorus_fruit']);
const component = (item, key) => {
  const c = item.componentMap?.get?.(key) ?? item.components?.find?.(c => c.type === key);
  return c?.data ?? c;
};

export function combatFood(bot, items = stock(bot)) {
  if (!(bot.food < 20)) return;
  const foods = bot.registry?.foodsByName ?? bot.mcData?.foodsByName ?? minecraftData(bot.version ?? '1.21.11').foodsByName;
  let best, score = -Infinity;
  for (const item of items) {
    if (item.name.endsWith('golden_apple') || item.name === 'cake' || item.name.endsWith('_bucket')) continue;
    const food = component(item, 'food') ?? foods?.[item.name] ?? bot.mcData?.foodsByName?.[item.name];
    if (!food && !extractMillItemTag(item, ['geminicat:mill_food'])) continue;
    if (item.count === 0 || unsafeFood.has(item.name)) continue;
    const risky = riskyFood.has(item.name);
    if (risky && bot.food > 3) continue;
    const points = Number(food?.foodPoints ?? food?.nutrition ?? 1);
    // Some minecraft-data tables multiply absolute saturation by 2*foodPoints
    // a second time. Item components already contain the absolute amount.
    const scale = foods?.cooked_beef?.saturation > 20 && food === foods[item.name] ? 2 * points : 1;
    const value = Number(food?.saturation ?? 0) / (scale || 1) + points - (risky ? 100 : 0);
    if (value > score) { best = item; score = value; }
  }
  return best;
}

function selectCombatSword(bot, swordOnly = false) {
  let best, score = -Infinity;
  for (const item of bot.inventory.items()) {
    if (hasBuildTag(item) || (swordOnly && !item.name?.endsWith('_sword'))) continue;
    const value = scoreMeleeWeapon(item, bot.registry);
    if (value > score || (value === score && item === bot.heldItem && best)) {
      best = item;
      score = value;
    }
  }
  return best;
}

function loadedCrossbow(item) {
  const payload = item && component(item, 'charged_projectiles');
  return item?.name === 'crossbow' && (payload?.projectiles ?? payload?.items ?? payload)?.length > 0;
}

const RANGED = new Set(['skeleton', 'bogged', 'stray', 'parched', 'pillager', 'evoker', 'illusioner', 'witch', 'breeze', 'blaze', 'ghast', 'wither', 'ender_dragon', 'shulker', 'guardian', 'elder_guardian', 'llama', 'trader_llama']);
const AIR_RANGE = new Map([['ghast', 128], ['blaze', 64], ['phantom', 64], ['wither', 64], ['ender_dragon', 128], ['end_crystal', 128]]);
const ARROW_IMMUNE = new Set(['breeze', 'enderman']);
const MELEE_PREFERRED = new Set(['witch']);
const canArrow = t => Boolean(t?.entity && !ARROW_IMMUNE.has(t.entity.name));
const preferMeleeTarget = (t, elevated = false) => Boolean(t?.entity && MELEE_PREFERRED.has(t.entity.name) && !elevated);
export const combatRange = (name, range) => Math.max(range, AIR_RANGE.get(name) ?? 0);
const isRanged = entity => RANGED.has(entity.name) || (entity.name === 'piglin' &&
  Boolean(entity.metadata?.[18] || ['crossbow', 'bow'].includes(entity.heldItem?.name ?? entity.equipment?.[0]?.name)));
const isBoss = e => e.name === 'warden' || e.name === 'wither' || e.name === 'ender_dragon';
const alive = e => e.isValid !== false && (e.name === 'end_crystal' || e.metadata?.[9] !== 0);
const UP = new Vec3(0, 1, 0);
const perBot = new WeakMap();
export const combatDigLocked = bot => Boolean(perBot.get(bot)?.digging);
export const inTacticalCombat = bot => Boolean(perBot.get(bot)?.active);
const gear = item => extractMillItemTag(item, ['geminicat:mill_gear'])?.id ?? item?.name;
const ordinary = item => item && !isPersonalOpTagged(item) && !hasBuildTag(item);
const stock = bot => bot.inventory.items().filter(ordinary);

export async function equipNormanArmor(bot, signal, combat = false) {
  return equipBestArmor(bot, { signal, combat, preserveElytra: !combat });
}

const PURSUIT_RANGE = 56;

export function pursuitRange(bot, range) {
  const state = perBot.get(bot);
  const pursuing = state?.active && state.sniping ||
    (Date.now() < state?.pursueUntil && state.dimension === getBotDimension(bot));
  return pursuing ? Math.max(range, PURSUIT_RANGE) : range;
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
  if (entity.name === 'ender_dragon') return entity.position.offset(0, bossPhase(entity) === 'perched' ? 0.45 : 1.5, 0);
  return entity.position.offset(0, (entity.height || 1.6) * 0.72, 0);
}

export function bossPhase(entity) {
  const meta = entity.metadata ?? {};
  if (entity.name === 'wither') {
    if ((meta[19] ?? entity.invul ?? 0) > 0) return 'charging';
    return (meta[9] ?? entity.health) <= 150 ? 'armored' : 'flying';
  }
  if (entity.name !== 'ender_dragon') return;
  if ([3, 4, 5, 6, 7].includes(meta[16])) return 'perched';
  if (meta[16] === 8) return 'diving';
  const { x, y, z } = entity.position;
  return Math.hypot(x, z) <= 8 && y <= 68 ? 'perched' : 'flying';
}

// The metadata indices are from minecraft-data 1.21.11. Never treat -1 (deflating) as truthy.
export function rankThreats(bot, isHostile, range, owner, previous = new Map()) {
  const pos = bot.entity.position;
  const eye = pos.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
  const threats = [];
  const state = perBot.get(bot);
  const search = pursuitRange(bot, range);
  const netherRaid = isInNether(bot) && Object.values(bot.entities).some(e =>
    e?.name === 'ghast' && alive(e) && e.position?.distanceTo(pos) <= 128);
  const surface = b => /_(?:log|wood|leaves)$|^(?:grass_block|dirt|coarse_dirt|rooted_dirt|podzol|mud|sand|gravel)$/.test(b?.name);
  for (const entity of Object.values(bot.entities)) {
    if (!entity?.position || entity === bot.entity || !isHostile(entity) || !alive(entity) || entity.name === 'creaking') continue;
    const d = entity.position.distanceTo(pos);
    const ownerDist = owner ? entity.position.distanceTo(owner) : Infinity;
    const limit = combatRange(entity.name, netherRaid ? Math.max(36, search) : search);
    if (d > limit && (ownerDist > 8 || d > limit + 6)) continue;
    const spider = entity.name === 'spider' || entity.name === 'cave_spider';
    const brute = entity.name === 'piglin_brute' || entity.name === 'iron_golem';
    const ranged = isRanged(entity);
    const creeper = entity.name === 'creeper';
    const swelling = creeper && (entity.metadata?.[16] === 1 || Boolean(entity.metadata?.[18]));
    const closing = previous.get(entity.id) - d > 0.04;
    previous.set(entity.id, d);
    const below = pos.y - entity.position.y >= 3;
    const danger = creeper && ((swelling && d < 7.5) || (!below && (d <= 4.8 || (closing && d < 6))));
    // At steep angles the rim can obscure the torso while leaving the
    // upper part of the hitbox exposed. Keep the actual clear strike point.
    let strike = below && !ranged && d < 4.5 && meleeReach(bot, entity)
      ? entity.position.offset(0, (entity.height || 1.6) - 0.06, 0) : null;
    const front = rayBlock(bot, eye, strike ?? aimAt(entity));
    let blocked = Boolean(front);
    if (blocked && entity.name === 'ender_dragon' && bossPhase(entity) === 'perched' && meleeReach(bot, entity)) {
      // The bedrock fountain can obscure the centre while the near belly is exposed.
      const near = aimAt(entity).plus(pos.minus(entity.position).scaled(0.35));
      near.y = entity.position.y + 0.35;
      if (clearRay(bot, eye, near)) { strike = near; blocked = false; }
    }
    const leaf = (d <= 12 || search > range) && front?.position && naturalLeaf(bot, front) &&
      eye.distanceTo(front.intersect ?? front.position.offset(0.5, 0.5, 0.5)) <= 4.5 ? front : null;
    // 低顶修脚掩体（胸口 y+1 横梁遮住上身，但脚底 y 留 1 格缝隙）：若近距离脚部可视则允许直接修脚攻击
    if (blocked && d <= 4.2 && !isBoss(entity) && entity.name !== 'end_crystal' &&
        clearRay(bot, eye, entity.position.offset(0, 0.45, 0))) {
      strike = entity.position.offset(0, 0.45, 0);
      blocked = false;
    }
    if (blocked && entity.name === 'end_crystal' && d <= 84) {
      blocked = !clearCrystalArc(bot, entity, d);
    }
    // Retain nearby targets behind a single screen. A reverse ray that
    // hits a different block is usually a separate room or cave.
    const trackedGhast = netherRaid && entity.name === 'ghast' && state?.active && state.ledger?.targets.has(entity);
    if (blocked && !trackedGhast && !leaf && !(danger && swelling) && entity.name !== 'end_crystal' && !isBoss(entity)) {
      const pursuing = search >= PURSUIT_RANGE && d <= PURSUIT_RANGE;
      const dy = Math.abs(pos.y - entity.position.y);
      if (!pursuing && (d > 14 || dy > 4)) continue;
      const back = rayBlock(bot, aimAt(entity), eye);
      const span = front.position && back?.position ? front.position.distanceTo(back.position) : 0;
      const highView = state?.active && state.sniping;
      const nearSurface = surface(front) && (!back || surface(back));
      // A low ridge or several tree trunks can screen either end of a ray.
      // Keep the target blocked until a later scan actually has a clear shot.
      const thin = span <= 2.5 && (dy <= 12 || highView || state?.ledger?.targets.has(entity));
      if (pursuing ? !(nearSurface || thin || ownBlock(bot, front)) : span > 1) continue;
    }
    const { tier, label: tierLabel } = getThreatTier(entity.name, { swelling, danger });
    const heavyMelee = entity.name === 'ravager' || entity.name === 'vindicator' || entity.name === 'iron_golem' || entity.name === 'hoglin' || entity.name === 'zoglin';
    const urgent = entity.name === 'vex' && d < 4 ? 1400 : entity.name === 'evoker' ? 1200 :
      tier >= 5 ? 1150 : danger || brute ? 1000 : (entity.name === 'ghast' && d < 25) ? 920 :
      heavyMelee && d < 6 ? 880 : spider && d < 4.5 ? 850 : d < 3.1 ? 800 :
      creeper && (swelling || ownerDist < 4) ? 750 : entity.name === 'witch' && d < 16 ? 720 :
      tier >= 3 && d < 8 ? 680 : d < 5 ? 650 :
      creeper ? 560 : ranged ? 520 : spider ? 450 : tier >= 3 ? 420 : tier === 1 ? 220 : 300;
    const score = (blocked ? 0 : urgent) + (swelling ? 25 : 0) + (ownerDist < 3 ? 20 : 0) - d;
    threats.push({ entity, d, horizontal: horizontal(pos, entity.position), dy: pos.y - entity.position.y, brute, tier, tierLabel, reachable: !blocked && meleeReach(bot, entity),
      belowPerch: pos.y - entity.position.y >= (brute || entity.name === 'ravager' || entity.name === 'warden' ? 3 : 2),
      danger, swelling, creeper, spider, ranged, score, blocked, leaf, strike });
  }
  return threats.sort((a, b) => b.score - a.score);
}

const isSkeletonArcher = t => ['skeleton', 'stray', 'bogged', 'parched'].includes(t.entity.name);

function heavyAirRaid(threats, nether) {
  const ghasts = threats.filter(t => t.entity.name === 'ghast');
  if (!ghasts.length) return false;
  if (nether) return ghasts.length >= 2 || threats.length >= 5;
  return ghasts.filter(t => t.d <= 45).length >= 2 || threats.filter(t => t.d <= 36).length >= 5;
}

function unsafeToStack(threats, health) {
  return health <= 11 || threats.filter(t => !t.ranged && !t.creeper && t.entity.name !== 'phantom' && !t.blocked &&
    !t.belowPerch && t.d <= 3.2).length >= 2;
}

export function decideTactics(threats, { health, canBuild, canShoot, canEat, elevated, canRecover,
  pillarHeight = 5, nether = false, hazard, withered, canShield, retreatMs = 0, countered = false, kiting = false }) {
  if (hazard && hazard.action !== 'dodge') return { action: hazard.action, target: hazard };
  const first = threats[0];
  if (!first) return { action: 'clear' };
  const near = threats.filter(t => !t.ranged && !t.creeper && t.entity.name !== 'phantom' && t.d < 5);
  const archers = threats.filter(t => t.ranged);
  const low = health <= 10;
  const crisis = low || threats.length >= 4;
  const spider = threats.find(t => t.spider && t.d < 4.5);
  const bomb = threats.find(t => t.creeper && t.d < 7);
  const explosive = threats.find(t => t.danger && (!t.blocked || t.swelling));
  const wither = threats.find(t => t.entity.name === 'wither');
  const dragon = threats.find(t => t.entity.name === 'ender_dragon');
  const airRaid = threats.some(t => t.entity.name === 'ghast');
  const ground = threats.filter(t => t.entity.name !== 'ghast' && t.entity.name !== 'phantom');
  const rush = ground.filter(t => !t.ranged && !t.creeper);
  const close = ground.filter(t => !t.creeper && !t.blocked && t.d <= 4.2)
    .sort((a, b) => Number(b.reachable) - Number(a.reachable) || a.d - b.d)[0];
  const lowCeiling = !elevated && pillarHeight < 3;
  const exposed = unsafeToStack(threats, health);
  const emergencyMeal = canEat && (health <= (airRaid && elevated ? 15 : wither ? 14 : 13) || (withered && health <= 16));
  if (emergencyMeal && !threats.some(t => t.creeper && t.d <= 3.5) &&
      (wither || !lowCeiling || !close?.reachable || countered)) return { action: 'eat', target: wither ?? first };
  if (explosive) {
    if (canShield && explosive.swelling && explosive.d <= 4) return { action: 'shield', target: explosive };
    const shield = canBuild && explosive.d <= 3.6 &&
      (crisis || explosive.swelling || threats.filter(t => t.danger).length >= 2);
    return { action: shield ? 'blast_cover' : 'sprint', target: explosive };
  }
  if (exposed) canBuild = false;
  if (dragon && bossPhase(dragon.entity) === 'perched') return { action: 'melee', target: dragon };
  if (exposed && close?.reachable) return { action: 'melee', target: close };
  const vex = threats.find(t => t.entity.name === 'vex' && t.reachable);
  if (vex) return { action: 'melee', target: vex };
  const warden = threats.find(t => t.entity.name === 'warden');
  const evoker = threats.find(t => t.entity.name === 'evoker' && !t.blocked);
  if (warden) {
    if (!elevated && warden.dy <= 20 && canShoot && canBuild && pillarHeight >= 21 && warden.horizontal > 3) return { action: 'pillar', target: warden };
    if (!elevated && warden.dy <= 20 && warden.horizontal < (kiting ? 22 : 18) && canShoot) {
      return { action: 'kite', target: warden };
    }
    const climber = threats.find(t => t !== warden && t.reachable && !t.creeper && !t.blocked);
    if (climber) return { action: 'melee', target: climber };
    if (canEat && elevated && health < 16) return { action: 'eat' };
    const shot = evoker ?? archers.find(t => !t.blocked && canArrow(t)) ??
      threats.find(t => !t.blocked && t !== warden && canArrow(t)) ?? warden;
    if (shot.reachable && shot !== warden) return { action: 'melee', target: shot };
    if (!canShoot) return { action: elevated ? 'descend' : 'melee', target: shot };
    if (shot.blocked) return { action: elevated ? 'peek' : 'flank', target: shot };
    return { action: 'bow', target: shot };
  }
  if (nether && !wither && !dragon && !lowCeiling && !elevated && canBuild && heavyAirRaid(threats, true)) {
    return { action: 'pillar', target: rush[0] ?? first };
  }
  if (evoker && !close?.reachable) return { action: canShoot ? 'bow' : 'melee', target: evoker };
  if (elevated && !wither && !dragon) {
    const climber = threats.find(t => t.spider && t.d < 3.5 && !t.blocked && t.reachable);
    if (climber) return { action: 'melee', target: climber };
    const contact = rush.find(t => !t.blocked && t.reachable);
    if (contact) return { action: 'melee', target: contact };
    if (canShoot) {
      const ghast = threats.filter(t => t.entity.name === 'ghast' && !t.blocked).sort((a, b) => a.d - b.d)[0];
      const phantom = threats.filter(t => t.entity.name === 'phantom' && !t.blocked).sort((a, b) => a.d - b.d)[0];
      const shooter = archers.find(t => !t.blocked && t.entity.name !== 'ghast' && canArrow(t));
      const priority = ghast?.d < 35 ? ghast : shooter ?? ghast ?? phantom;
      if (priority && (priority.d <= 45 || rush.length)) return { action: 'bow', target: priority };
      if (ghast) return { action: 'approach', target: ghast };
    }
  }
  const heavyRaid = heavyAirRaid(threats, nether);
  const advancing = rush.filter(t => t.d < 28);
  if (airRaid && !wither && !dragon && !lowCeiling && !elevated && canBuild &&
      (heavyRaid || advancing.length >= 3 || advancing.some(t => t.entity.name === 'zombified_piglin'))) {
    return { action: 'pillar', target: advancing[0] ?? first };
  }
  if (close?.reachable && !canArrow(close)) return { action: 'melee', target: close };
  if (hazard && !elevated && !close?.reachable) return { action: hazard.action, target: hazard };
  if (dragon && bossPhase(dragon.entity) === 'diving' && dragon.d < 14) return { action: 'dodge', target: dragon };
  const crystals = threats.filter(t => t.entity.name === 'end_crystal');
  if (dragon && crystals.length <= 2 && radiusFromAltar(dragon.entity.position) <= 12 &&
      dragon.entity.position.y <= 76 && (dragon.entity.velocity?.y < -0.05 || dragon.entity.metadata?.[16] === 3)) {
    return { action: 'melee', target: dragon };
  }
  const priority = t => t.caged ? 1 : (t.blocked || t.d > 84) ? 2 : 0;
  const crystal = crystals.filter(t => !t.deferred)
    .sort((a, b) => priority(a) - priority(b) || a.d - b.d)[0];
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
      (!close || close.d > 3.2);
    if (heavyLowCover) return { action: 'wall', target: shooter ?? visible.find(t => t.brute) ?? first };
    if (close && (!elevated || close.reachable)) return { action: 'melee', target: close };
    if (elevated && airRaid && shooter && canShoot && canArrow(shooter)) return { action: 'bow', target: shooter };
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
    if (canShoot && canArrow(target) && !preferMeleeTarget(target, elevated) && (!pressure || target.creeper || target.ranged)) return { action: 'bow', target };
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
  const horde = canShoot && rush.filter(t => t.d <= 20).length >= 6;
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
  // 女巫具备治疗药水与高魔抗，地面战优先冲脸剑砍压死，避免远距离弓箭对射消耗
  const groundWitch = !elevated && !first.creeper && !first.brute && !bomb && !low &&
    threats.find(t => t.entity.name === 'witch' && !t.blocked && t.d <= 16);
  if (groundWitch && !near.some(t => t.d <= 3.5)) {
    return { action: 'melee', target: groundWitch };
  }
  const canBowTarget = t => canArrow(t) && !preferMeleeTarget(t, elevated);
  const shot = elevated
    ? threats.find(t => !t.blocked && canArrow(t) && (t.ranged || t.creeper || t.spider || t.entity.name === 'phantom')) ?? threats.find(t => !t.blocked && canArrow(t))
    : (canBowTarget(first) ? first : threats.find(t => !t.blocked && canBowTarget(t) && t.d >= 6));
  if (canShoot && shot && canBowTarget(shot) && (shot.entity?.name === 'ghast' || shot.entity?.name === 'phantom' || shot.creeper || shot.d >= 5 || (elevated && (shot.ranged || shot.d > 3.5)))) {
    return { action: 'bow', target: shot };
  }
  const melee = threats.find(t => !t.creeper && t.entity?.name !== 'ghast' && !(t.entity?.name === 'phantom' && t.dy < -3));
  return melee ? { action: 'melee', target: melee } : { action: 'sprint', target: first };
}

// Fractional surfaces (soul sand, mud, paths) occupy the floored cell.
// Keep the real position for physics and use the free cell for block work.
function feetCell(bot) {
  const pos = bot.entity.position;
  const cell = pos.floored();
  const fraction = pos.y - cell.y;
  if (!fraction) return cell;
  const block = bot.blockAt(cell);
  if (block?.boundingBox !== 'block') return cell;
  if (fraction >= 0.75) return cell.plus(UP);
  // Lower slabs and snow layers can also be the supporting block.
  return bot.entity.onGround && block.shapes?.some(shape => Math.abs(shape[4] - fraction) < 0.001)
    ? cell.plus(UP) : cell;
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

// A destination must be clear. An intermediate path node may still be in
// breath if each step increases clearance from the nearest cloud.
export function combatLanding(bot, p, from) {
  if (!walkable(bot, p)) return false;
  const clouds = Object.values(bot.entities).filter(e =>
    e.name === 'area_effect_cloud' && e.position && e.isValid !== false);
  if (!clouds.length) return true;
  const next = from ? p.offset(0.5, 0, 0.5) : p;
  if (!clouds.some(e => inBreath(next, e))) return true;
  if (!from || p.y - from.y > 1 || from.y - p.y > 2) return false;
  const pos = bot.entity.position;
  const start = feetCell(bot).equals(from) ? pos : from.offset(0.5, 0, 0.5);
  const clearance = point => Math.min(...clouds.map(e => horizontal(point, e.position)));
  return clouds.some(e => inBreath(pos, e) && inBreath(start, e)) &&
    clearance(next) > clearance(start) + 0.2;
}

export function combatHazard(bot, state = perBot.get(bot)) {
  const pos = bot.entity.position;
  let closest, cloud;
  for (const e of Object.values(bot.entities)) {
    if (!e?.position || e.isValid === false) continue;
    const d = e.position.distanceTo(pos);
    if (e.name === 'area_effect_cloud' && !(bot.entity.onGround && pos.y >= e.position.y + 1) &&
        (inBreath(pos, e, 1.5) || (state?.escapingCloud && d < 6.5))) {
      if (!cloud || d < cloud.d) cloud = { action: 'sprint', entity: e, d, danger: true };
      continue;
    }
    if (!['fireball', 'large_fireball', 'small_fireball', 'wither_skull', 'dragon_fireball', 'breeze_wind_charge', 'wind_charge'].includes(e.name) || d > 10) continue;
    const offset = pos.offset(0, 1, 0).minus(e.position);
    const v = e.velocity;
    if (v && Math.hypot(v.x, v.y, v.z) > 0.001) {
      const dir = new Vec3(v.x, v.y, v.z).normalize();
      const along = dir.dot(offset);
      if (along <= 0 || offset.minus(dir.scaled(along)).norm() > 2.4) continue;
    } else if (d > 4) continue;
    const parry = ['fireball', 'large_fireball', 'breeze_wind_charge', 'wind_charge'].includes(e.name) && d <= 8 && v && Math.hypot(v.x, v.y, v.z) > 0.001;
    if (!closest || (parry && closest.action !== 'parry') ||
        (Boolean(parry) === (closest.action === 'parry') && d < closest.d)) {
      closest = { action: parry ? 'parry' : 'dodge', entity: e, d };
    }
  }
  if (state) state.escapingCloud = Boolean(cloud);
  return cloud ?? closest;
}

function safeAir(block) {
  return block?.boundingBox === 'empty' && !/lava|fire|water|cobweb|sweet_berry_bush|wither_rose|magma|cactus|powder_snow/.test(block.name);
}

function walkableSpace(bot, p) {
  return safeAir(bot.blockAt(p)) && safeAir(bot.blockAt(p.plus(UP)));
}

// Leave room for lateral drift and one more tick of forward momentum.
// A wall beside the lane is fine, an unknown floor or a hot block is not.
function safeMargin(bot, p, dir) {
  for (const side of CARDINAL) {
    if (side.dot(dir) < -0.01) continue;
    const q = p.plus(side);
    const block = bot.blockAt(q);
    if (block?.boundingBox === 'block' && !/lava|fire|magma|cactus|powder_snow/.test(block.name)) continue;
    if (!safeStepDown(bot, q)) return false;
  }
  return true;
}

// Check the entire fall column, including the landing surface.
function safeStepDown(bot, p, maxDrop = 3) {
  for (let drop = 0; drop <= maxDrop; drop++) {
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
  const height = feetCell(bot).y;
  const clouds = Object.values(bot.entities ?? {}).filter(e => e.name === 'area_effect_cloud' && e.position);
  for (let step = 1; step <= 6; step++) {
    const p = bot.entity.position.plus(dir.scaled(step / 2));
    if (clouds.some(e => inBreath(p, e) && p.distanceTo(e.position) <= bot.entity.position.distanceTo(e.position))) return false;
    const cell = new Vec3(p.x, height, p.z);
    if (![cell, cell.plus(side), cell.minus(side)].every(q => safeStepDown(bot, q.floored()))) return false;
    if (step >= 2 && !safeMargin(bot, cell.floored(), dir)) return false;
  }
  return true;
}

const radiusFromAltar = p => Math.hypot(p.x, p.z);
const onMainIsland = bot => getBotDimension(bot) === 'the_end' && radiusFromAltar(bot.entity.position) <= 128;

// Check both shoulders at half-block intervals. Keep the takeoff height
// fixed so a sequence of ledges cannot disguise a cliff or a two-high wall.
function escapeStride(bot, dir, clouds, fleeingBreath, maxDistance = 3) {
  const pos = bot.entity.position;
  const feet = feetCell(bot);
  const headroom = free(bot, feet.offset(0, 2, 0));
  const side = new Vec3(-dir.z, 0, dir.x).scaled(0.29);
  let jump = false, best;
  for (let step = 1; step <= maxDistance * 2; step++) {
    const p = pos.plus(dir.scaled(step / 2));
    const cell = new Vec3(Math.floor(p.x), feet.y, Math.floor(p.z));
    if (!fleeingBreath && clouds.some(e => inBreath(p, e) && p.distanceTo(e.position) <= pos.distanceTo(e.position))) break;
    const valid = [p, p.plus(side), p.minus(side)].every(q => {
      const at = new Vec3(Math.floor(q.x), feet.y, Math.floor(q.z));
      if (safeStepDown(bot, at, 2)) return !jump || free(bot, at.offset(0, 2, 0));
      if (!headroom || !walkable(bot, at.plus(UP))) return false;
      if (step <= 3) jump = true;
      return true;
    });
    if (!valid || (step >= 2 && !fleeingBreath && !safeMargin(bot, cell, dir))) break;
    if (step % 2 === 0) best = { point: jump ? p.plus(UP) : p, step };
  }
  return best;
}

// Prefer long supported lanes through gaps in the crowd. A short stride is
// still useful in breath or between trees when no full lane is available.
export function escapeLane(bot, threats) {
  const pos = bot.entity.position;
  const breath = threats[0]?.entity.name === 'area_effect_cloud';
  const clouds = Object.values(bot.entities).filter(e =>
    e.name === 'area_effect_cloud' && e.position && e.isValid !== false);
  if (breath && !clouds.length) clouds.push(threats[0].entity);
  const archers = threats.filter(t => t.ranged);
  const blockers = threats.filter(t => !t.ranged && !t.blocked && t.d <= 2.6 && t.entity.name !== 'area_effect_cloud')
    .map(t => t.entity.position.minus(pos));
  let best = null, bestScore = -Infinity;
  let fallback = null, fallbackScore = -Infinity;
  for (let i = 0; i < 16; i++) {
    const angle = i * Math.PI / 8;
    const dir = new Vec3(Math.cos(angle), 0, Math.sin(angle));
    if (!breath && threats.some(t => (t.brute || t.danger) && t.d < 5 &&
        dir.dot(t.entity.position.minus(pos)) > 0.01)) continue;
    if (breath && clouds.length === 1 && dir.dot(pos.minus(clouds[0].position)) < 0) continue;
    const stride = escapeStride(bot, dir, clouds, breath);
    if (!stride) continue;
    const { point: p, step } = stride;
    const clearance = breath ? Math.min(...clouds.map(c => horizontal(p, c.position))) :
      Math.min(...threats.map(t => p.distanceTo(t.entity.position) - (t.creeper || t.brute ? 4 : 0)));
    const cover = archers.filter(t => !clearRay(bot, p.offset(0, 1.6, 0), aimAt(t.entity))).length;
    const inward = !breath && onMainIsland(bot) && radiusFromAltar(p) > 38 ? (radiusFromAltar(p) - 38) * 4 : 0;
    const blocked = blockers.filter(v => dir.dot(v) > 0 && Math.abs(dir.x * v.z - dir.z * v.x) < 0.8).length;
    const score = clearance + step * 0.2 + cover * 2 - inward - blocked * 3;
    if (!breath && step < 6 && (isInNether(bot) || !blockers.length)) {
      if (isInNether(bot) && step >= 2 && score > fallbackScore) { fallback = p; fallbackScore = score; }
      continue;
    }
    if (score > bestScore) { best = p; bestScore = score; }
  }
  if (!best && fallback) best = fallback;
  if (!best && !breath) {
    const cloud = clouds.find(e => inBreath(pos, e, 2) || pos.distanceTo(e.position) <= 6.5);
    if (cloud) return escapeLane(bot, [{ entity: cloud }]);
  }
  return best;
}

const JUMP_HOLD_MS = 540;

async function sprintAway(bot, threats, signal, surround = false) {
  const cloud = threats[0]?.entity.name === 'area_effect_cloud';
  const state = perBot.get(bot);
  const last = state.escapeStep;
  const pos = bot.entity.position;
  if (!surround && last?.cloud === cloud && Date.now() < last.until) return true;
  const lane = escapeLane(bot, threats);
  if (!lane) {
    if (!bot.entity.onGround && last) return true;
    state.escapeStep = null;
    bot.setControlState('forward', false);
    bot.setControlState('sprint', false);
    bot.setControlState('jump', false);
    return false;
  }
  const stuck = last?.pos && last.cloud === cloud && horizontal(pos, last.pos) < 0.12;
  const jump = bot.entity.onGround && (lane.y > pos.y || ((surround || stuck) && free(bot, feetCell(bot).offset(0, 2, 0))));
  await bot.lookAt(new Vec3(lane.x, pos.y + 1.6, lane.z), true);
  signal.throwIfAborted();
  for (const key of ['sneak', 'back', 'left', 'right']) bot.setControlState(key, false);
  bot.setControlState('forward', true);
  bot.setControlState('sprint', true);
  bot.setControlState('jump', Boolean(jump));
  state.escapeStep = { cloud, jump, surround, pos: pos.clone(), direction: lane.minus(pos),
    until: Date.now() + (surround ? 950 : jump ? JUMP_HOLD_MS : 180) };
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
      const feet = feetCell(bot);
      const cell = new Vec3(pos.x, feet.y, pos.z).plus(dir.scaled(length)).floored();
      if (threat.entity.name === 'area_effect_cloud' &&
          horizontal(cell.offset(0.5, 0, 0.5), threat.entity.position) <= horizontal(pos, threat.entity.position) + 0.2) continue;
      const jump = length === 1 && walkable(bot, cell.plus(UP)) && free(bot, feet.offset(0, 2, 0));
      if (length === 3 ? !safeCombatLane(bot, dir) : !jump && !safeStepDown(bot, cell)) continue;
      if (length === 1 && isInNether(bot) && !safeMargin(bot, cell, dir)) continue;
      bot.clearControlStates();
      await bot.lookAt(pos.plus(dir.scaled(3)).offset(0, 1.62, 0), true);
      signal.throwIfAborted();
      bot.setControlState('forward', true);
      bot.setControlState('sprint', true);
      if (jump) {
        bot.setControlState('jump', true);
        perBot.get(bot).escapeStep = { cloud: threat.entity.name === 'area_effect_cloud', jump, until: Date.now() + JUMP_HOLD_MS };
      }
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
  if (!item || combatDigLocked(bot)) return false;
  if (!bot.heldItem || bot.heldItem.slot !== item.slot || gear(bot.heldItem) !== gear(item)) await bot.equip(item, 'hand');
  signal.throwIfAborted();
  return gear(bot.heldItem) === gear(item) && (allowPersonal || ordinary(bot.heldItem));
}

const protectedAt = (bot, p) => Boolean(bot._isProtectedBuildingBlock?.(p.x, p.y, p.z));

function ownBlock(bot, block) {
  if (!block?.position || protectedAt(bot, block.position)) return false;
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
  const p = new Vec3(pos.x, feetCell(bot).y, pos.z)
    .plus(new Vec3(delta.x / horizontal, 0, delta.z / horizontal).scaled(1.35)).floored();
  const center = p.offset(0.5, 0, 0.5);
  if (Math.abs(center.x - pos.x) < 0.81 && Math.abs(center.z - pos.z) < 0.81) return;
  if (await stackBlock(bot, p, signal) && height === 2 && !needsLavaEscape(bot)) {
    if (await hold(bot, tacticalBlock(bot.inventory.items(), antiBlast), signal)) await stackBlock(bot, p.plus(UP), signal);
  }
}

async function buildLintel(bot, target, signal) {
  const feet = feetCell(bot);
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
  const feet = feetCell(bot);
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
  const brute = melee.find(e => e.name === 'piglin_brute' || e.name === 'iron_golem');
  return brute ?? (melee.length > 1 ? melee[0] : null);
}

// Never open an exit while a brute or a crowd can rush around the corner.
// Place the lintel on the intact wall before mining its middle block.
async function openCover(bot, enemy, signal) {
  const feet = feetCell(bot);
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

export function pillarHeight(bot, requested, feet = feetCell(bot)) {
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
export function pillarSite(bot, feet = feetCell(bot)) {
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
  if (state.peek && offset <= 0.77) return false;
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
  const ghasts = enemies.filter(e => e.name === 'ghast' && e.position.distanceTo(feet) <= 64);
  return !ghasts.length || (ghasts.length === 1 && ghasts[0].position.distanceTo(feet) > 45);
}

const horizontal = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function columnGuard(bot, state) {
  const base = state.columnBase;
  const height = base && feetCell(bot).y - base.y;
  if (!base || !state.perch || !isInNether(bot) || height < 1 || height > 3) {
    state.clearingBase = false;
    return [];
  }
  const center = base.offset(0.5, 0, 0.5);
  const group = state.enemies().filter(e => !isRanged(e) && e.name !== 'creeper' &&
    Math.abs(e.position.y - base.y) <= 3 && horizontal(e.position, center) <= 5.5);
  // Once surrounded, finish the last attacker too, including one hidden by the rim.
  state.clearingBase = group.length >= (bot.health < 16 || state.clearingBase ? 1 : 2);
  return state.clearingBase ? group : [];
}

// Estimate ordinary fall damage without assuming armor reduces it.
function canDrop(bot, drop) {
  if (drop <= 3) return true;
  const remaining = bot.health - Math.ceil(drop - 3);
  return drop <= 20 && (remaining >= 6 || (bot.health >= 20 && remaining > 0));
}

async function stepOffPerch(bot, state, feet, signal, cage = null) {
  const bucket = !isInNether(bot) && bot.inventory.items().find(i => i.name === 'water_bucket');
  const options = [];
  const depthLimit = bucket ? Math.max(20, feet.y - (cage?.groundY ?? state.columnBase.y)) : 20;
  const groundHostiles = (state.enemies?.() ?? []).filter(e =>
    alive(e) && e.position && e.name !== 'ghast' && e.name !== 'ender_dragon' && e.name !== 'wither');
  for (const dir of NEIGHBORS) {
    const edge = feet.plus(dir);
    if (dir.x && dir.z && (!walkableSpace(bot, feet.offset(dir.x, 0, 0)) ||
        !walkableSpace(bot, feet.offset(0, 0, dir.z)))) continue;
    const ground = groundBelow(bot, edge, depthLimit);
    if (!ground || !combatLanding(bot, ground) || !walkableSpace(bot, edge)) continue;
    const drop = feet.y - ground.y;
    const clutch = Boolean(bucket && drop >= 4 && !occupied(bot, ground) && !protectedAt(bot, ground));
    if (drop < 1 || (!clutch && !canDrop(bot, drop))) continue;
    const landingCenter = ground.offset(0.5, 0, 0.5);
    let crowd = 0;
    let minMobDist = 99;
    for (const m of groundHostiles) {
      if (Math.abs(m.position.y - ground.y) > 2.5) continue;
      const d = horizontal(m.position, landingCenter);
      if (d < 4.5) crowd++;
      if (d < minMobDist) minMobDist = d;
    }
    options.push({ next: ground, dir, depth: drop, clutch, crowd, minMobDist });
  }
  const step = options.sort((a, b) =>
    Number(b.clutch) - Number(a.clutch) || a.crowd - b.crowd || b.minMobDist - a.minMobDist || a.depth - b.depth)[0];
  if (!step || combatHazard(bot)) return false;
  const { next, dir, depth, clutch } = step;
  const low = depth <= 3;
  if (clutch && !await hold(bot, bucket, signal, true)) return false;
  if (!combatLanding(bot, next)) return false;
  await bot.lookAt(next.offset(0.5, depth + 1.62, 0.5), true);
  signal.throwIfAborted();
  const center = next.offset(0.5, 0, 0.5);
  const started = Date.now();
  const until = started + 2200;
  let checkAt = started + 600;
  let previousDistance = horizontal(bot.entity.position, center);
  let usedWater = false;
  bot.setControlState('sneak', false);
  bot.setControlState('sprint', low);
  bot.setControlState('forward', true);
  try {
    while (Date.now() < until) {
      const pos = bot.entity.position;
      // 三格以内通常 600ms 就能离台。蛛网减速时若仍在靠近落点，允许继续迈步，
      // 避免被回中逻辑拉回原处。原地不动、已离台或落点失效都不延长。
      if (low && Date.now() >= checkAt) {
        const distance = horizontal(pos, center);
        if (!bot.entity.onGround || pos.y < feet.y || previousDistance - distance < 0.1) break;
        previousDistance = distance;
        checkAt += 600;
      }
      if (!low && !bot.entity.onGround) {
        // Brake the initial walking momentum before it carries us past the
        // verified column. Face the landing only when it is in bucket reach.
        const speed = bot.entity.velocity?.dot?.(dir) ?? 0;
        const remaining = center.minus(pos).dot(dir);
        bot.setControlState('back', !usedWater && speed > 0.025 && speed * 5 > remaining);
        bot.setControlState('forward', false);
        // 点水时从眼睛到地面算距离。脚底还差 3 格时可能超出交互范围，服务端会拒绝。
        if (clutch && pos.y - next.y <= 2.5 && !usedWater && combatLanding(bot, next) &&
            Math.abs(pos.x - next.x - 0.5) <= 0.5 && Math.abs(pos.z - next.z - 0.5) <= 0.5) {
          bot.setControlState('back', false);
          await bot.lookAt(next.offset(0.5, 0, 0.5), true);
          signal.throwIfAborted();
          if (bot.heldItem?.name !== 'water_bucket' || protectedAt(bot, next) || occupied(bot, next)) break;
          state.water = next;
          bot.activateItem();
          usedWater = true;
        }
        if (usedWater && pos.y - next.y < 0.9 && bot.blockAt(next)?.name === 'water') {
          await scoopPlacedWater(bot, signal);
          break;
        }
      }
      if ((!usedWater && !combatLanding(bot, next)) || (bot.entity.onGround && combatHazard(bot))) break;
      if (horizontal(pos, center) < 0.2) bot.setControlState('forward', false);
      if (bot.entity.onGround && feetCell(bot).equals(next)) break;
      await delay(20, null, { signal });
    }
  } finally {
    bot.setControlState('forward', false);
    if (low) bot.setControlState('sprint', false);
    if (!low) bot.setControlState('back', false);
    if (!signal.aborted) bot.setControlState('sneak', true);
  }
  if (usedWater && bot.heldItem?.name === 'bucket' && feetCell(bot).equals(next)) {
    await scoopPlacedWater(bot, signal);
  }
  if (cage) {
    cage.done = bot.entity.onGround && feetCell(bot).equals(next);
    return true;
  }
  const droppedToGround = bot.entity.position.y <= (state.columnBase?.y ?? next.y) + 2.2 ||
    (state.perch && bot.entity.position.y < state.perch.y - 1.5 && Math.abs(bot.entity.position.y - next.y) <= 1.8);
  if ((!bot.entity.onGround || !feetCell(bot).equals(next)) && !droppedToGround) return true;
  state.perch = null;
  state.perchCells = [];
  state.sniping = state.descending = false;
  state.buildAfter = Date.now() + (droppedToGround && !bot.entity.onGround ? 1500 : 8000);
  return true;
}

// Rescan between cuts. Never mine the side extension, a replacement block,
// or a support with an unverified landing immediately underneath.
async function lowerPerch(bot, state, signal) {
  const feet = feetCell(bot);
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
  const height = feet.y - base.y;
  if (height <= 0 || !ownBlock(bot, support) || combatHazard(bot)) return false;
  if (await stepOffPerch(bot, state, feet, signal)) return !state.perch;
  if (below?.boundingBox !== 'block' ||
      /magma|lava|fire|cactus|powder_snow/.test(below.name)) return false;
  const safe = () => !combatHazard(bot) && feetCell(bot).equals(feet) &&
    bot.blockAt(below.position)?.name === below.name;
  if (!await digCombatBlock(bot, support, signal, 'own', safe)) return false;
  const next = feet.minus(UP);
  const landedBy = Date.now() + 650;
  while ((!bot.entity.onGround || bot.entity.position.y >= feet.y) && Date.now() < landedBy) {
    await delay(25, null, { signal });
  }
  if (next.y <= base.y) {
    state.perch = null;
    state.perchCells = [];
    state.sniping = state.descending = false;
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
      const ghasts = threats.filter(t => t.entity.name === 'ghast');
      if (ghasts.length < 2) return;
      // Keep both standing cells clear. Extend the footing one block beyond
      // them and raise the outer lip, leaving a firing lane to at least one ghast.
      let support = bot.blockAt(base.position.plus(dir));
      for (const face of [dir, UP, UP]) {
        const incoming = combatHazard(bot);
        if (incoming?.action === 'parry') {
          await bot.lookAt(incoming.entity.position, true);
          signal.throwIfAborted();
          bot.attack(incoming.entity);
        }
        const p = support.position.plus(face);
        if (p.y === perch.y + 1 && !ghasts.some(t => {
          const delta = aimAt(t.entity).minus(bot.entity.position);
          const forward = delta.dot(dir);
          return forward <= 0 || Math.abs(delta.z * dir.x - delta.x * dir.z) > forward / 2 ||
            delta.y - 1.3 > forward * 0.5;
        })) break;
        const next = tacticalBlock(stock(bot), true);
        if (!free(bot, p) || !RESISTANT.has(next?.name) || !await hold(bot, next, signal) ||
            !await placeCombatBlock(bot, support, face, signal)) break;
        support = bot.blockAt(p);
      }
      return;
    }
  }
}

function occupied(bot, cell) {
  return perBot.get(bot).enemies().some(({ position: p }) =>
    Math.abs(p.y - cell.y) < 1.6 && Math.hypot(p.x - cell.x - 0.5, p.z - cell.z - 0.5) < 1.4);
}

async function jumpStack(bot, signal, interrupted, height, antiBlast = false, clearance = 3.2) {
  const state = perBot.get(bot);
  if (Date.now() < state.stackRetryAt) return 0;
  let placed = 0;
  const start = feetCell(bot);
  const unsafe = () => (bot.health <= 11 && !state.escapingCloud) || interrupted(placed) || occupied(bot, start.offset(0, placed, 0)) ||
    state.enemies().filter(e => !isRanged(e) && e.name !== 'creeper' &&
      e.position.distanceTo(bot.entity.position) < clearance && meleeReach(bot, e)).length >= 2;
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
    const retry = [2500, 5500, 9000];
    state.stackFailures = Math.min((state.stackFailures ?? 0) + 1, retry.length);
    state.stackRetryAt = state.buildAfter = Date.now() + retry[state.stackFailures - 1];
    const sword = selectCombatSword(bot);
    if (sword) await hold(bot, sword, signal, true);
  } else state.stackFailures = 0;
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
    if (!safeCombatLane(bot, right.scaled(sign)) ||
        !safeMargin(bot, end.floored(), right.scaled(sign))) continue;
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
  const flying = AIR_RANGE.has(t.entity.name) || t.entity.name === 'vex';
  const lead = new Vec3(v?.x || 0, flying ? v?.y || 0 : 0, v?.z || 0);
  const self = bot.entity.velocity;
  const witherClose = t.entity.name === 'wither' && eye.distanceTo(center) <= 14;
  const inherited = witherClose
    ? new Vec3(0, 0, 0)
    : new Vec3(self?.x || 0, bot.entity.onGround ? 0 : self?.y || 0, self?.z || 0);
  const speed = bot.heldItem?.name === 'crossbow' ? 3.15 : 3;
  let ticks = eye.distanceTo(center) / speed, aim = center;
  for (let i = 0; i < 8; i++) {
    const travel = (1 - 0.99 ** ticks) * 100;
    const maxLead = t.entity.name === 'wither' ? 3 : t.entity.name === 'ender_dragon' ? 14 : flying ? 26 : 8;
    aim = center.plus(lead.scaled(Math.min(ticks, maxLead))).minus(inherited.scaled(travel))
      .offset(0, 5 * (ticks - travel), 0);
    ticks = Math.log(1 - Math.min(0.55, eye.distanceTo(aim) / (100 * speed))) / Math.log(0.99);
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
  if (entity.name === 'ender_dragon') return bot.entity.position.distanceTo(entity.position) <= 5.8;
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
  const delta = eye.minus(entity.position);
  const r = (entity.width || 0.6) / 2;
  return Math.hypot(Math.max(0, Math.abs(delta.x) - r), Math.max(0, Math.abs(delta.z) - r),
    Math.max(0, -delta.y, delta.y - (entity.height || 1.6))) <= 2.95;
}

export const SWORD_COOLDOWN_MS = 625;

const hasEffect = (bot, name, fallback) => Boolean(activeEffect(bot, name, fallback));

export function combatConsumable(bot, threats, ledger, now = Date.now()) {
  if (!threats.length) return;
  const items = bot.inventory.items().filter(i => i.count !== 0 && !hasBuildTag(i));
  const wither = threats.find(t => t.entity.name === 'wither');
  const boss = ledger.boss || threats.some(t => isBoss(t.entity));
  const warden = threats.some(t => t.entity.name === 'warden');
  const apple = !ledger.apple && items.find(i => i.name === 'enchanted_golden_apple');
  const ordinaryApple = items.find(i => i.name === 'golden_apple');
  const falling = bot.entity.velocity?.y < -0.7;
  const pot = (...types) => types.map(type => items.find(i => combatPotion(i) === type)).find(Boolean);
  const need = (name, id) => !hasEffect(bot, name, id) && !(now < ledger[name]);
  const heal = pot('strong_healing', 'healing');
  if (heal && bot.health <= 12 && need('Healing') && (bot.health <= 8 || heal.name === 'splash_potion')) return heal;
  if (apple && (wither ? bot.health <= 16 :
    bot.health <= (ordinaryApple && !boss ? 8 : 13) || (boss && (falling || bot.health <= 15 || hasEffect(bot, 'Wither', 19))))) return apple;
  if (bot.health <= 12) {
    const gold = need('Absorption', 21) && ordinaryApple;
    if (gold) return gold;
    if (heal && need('Healing')) return heal;
  }
  if (!warden && threats.some(t => ['blaze', 'ghast', 'magma_cube'].includes(t.entity.name)) &&
      !hasFireResistanceEffect(bot) && need('FireResistance', 11)) {
    const fire = pot('long_fire_resistance', 'fire_resistance');
    if (fire) return fire;
  }
  if (need('Strength', 4) && (ledger.drunk ?? 0) < (boss ? 3 : 1)) {
    const strength = pot('strong_strength', 'strength', 'long_strength');
    if (strength) return strength;
  }
  if (apple && (warden || (wither && bossPhase(wither.entity) !== 'charging'))) return apple;
  const hard = boss || threats.length >= 4 || threats.some(t => t.brute || (t.tier ?? 0) >= 4 || ['evoker', 'ravager'].includes(t.entity.name));
  if (bot.health <= 15 && need('Regeneration', 9)) {
    const regen = pot('strong_regeneration', 'long_regeneration', 'regeneration');
    if (regen) return regen;
  }
  if (hard && need('Resistance', 10)) {
    const resist = pot('strong_resistance', 'long_resistance', 'resistance');
    if (resist) return resist;
    // Turtle Master also slows us. Never drink it while trying to outrun a warden.
    if (!warden && (bot.health <= 10 || threats.some(t => t.belowPerch && t.d < 6))) {
      const turtle = pot('strong_turtle_master', 'long_turtle_master', 'turtle_master');
      if (turtle) return turtle;
    }
  }
  if (hard && !threats.some(t => t.reachable) && need('Speed', 0)) {
    return pot('strong_swiftness', 'long_swiftness', 'swiftness');
  }
}

const potionEffects = {
  strength: ['Strength', 4], fire_resistance: ['FireResistance', 11], healing: ['Healing'],
  regeneration: ['Regeneration', 9], swiftness: ['Speed', 0], turtle_master: ['Resistance', 10],
  resistance: ['Resistance', 10],
};

// Mineflayer can finish its eatingTask on the equip acknowledgement alone.
// Keep exclusive ownership of the hand until the server confirms consumption.
export async function consumeCombatItem(bot, item, ledger, signal, move) {
  const potion = combatPotion(item);
  const apple = item.name.endsWith('golden_apple');
  const food = !potion && !apple;
  const splash = item.name === 'splash_potion';
  const [name, id] = apple ? ['Absorption', 21] : potionEffects[potion?.replace(/^(strong|long)_/, '')] ?? [];
  const effect = () => name && activeEffect(bot, name, id);
  const matches = it => it?.name === item.name && (!potion || combatPotion(it) === potion);
  const count = () => bot.inventory.items().reduce((n, it) => n + (matches(it) ? it.count ?? 1 : 0), 0);
  if (!await hold(bot, item, signal, true)) return false;
  await delay(100, null, { signal });
  if (!matches(bot.heldItem) || bot.health <= 0 || (food && bot.food >= 20)) return false;
  const beforeCount = count(), beforeFood = bot.food, beforeEffect = effect();
  const duration = beforeEffect?.duration, amplifier = beforeEffect?.amplifier;
  const start = Date.now();
  try {
    if (splash) {
      await bot.lookAt(bot.entity.position, true);
      signal.throwIfAborted();
    }
    if (bot.activateItem) bot.activateItem();
    else await bot.consume();
    while (!(bot.health <= 0)) {
      signal.throwIfAborted();
      const elapsed = Date.now() - start;
      const current = effect();
      const refreshed = current && (!beforeEffect || current.duration > duration || current.amplifier > amplifier);
      const eaten = food && elapsed >= 1550 && (bot.food > beforeFood || bot.food >= 20);
      if (count() < beforeCount || refreshed || eaten ||
          (elapsed >= 1550 && potion && bot.heldItem?.name === 'glass_bottle')) {
        if (item.name === 'enchanted_golden_apple') ledger.apple = true;
        if (name) ledger[name] = Date.now() + (apple ? 20000 : 2000);
        if (name === 'Strength') {
          ledger.drunk = (ledger.drunk ?? 0) + 1;
        }
        return true;
      }
      if (elapsed >= 2200 || (bot.heldItem && !matches(bot.heldItem) && bot.heldItem.name !== 'glass_bottle')) break;
      if (!splash) await move?.();
      await delay(Math.min(80, 2200 - elapsed), null, { signal });
    }
    return false;
  } finally {
    bot.deactivateItem?.();
  }
}

const CARDINAL = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
const NEIGHBORS = [...CARDINAL, ...CARDINAL.slice(0, 2).flatMap(x => CARDINAL.slice(2).map(z => x.plus(z)))];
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
      const base = groundBelow(bot, center.plus(side.scaled(radius)), 64);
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
  const time = it => block.digTime?.(it.type, false, false, false, normalizeItemEnchants(it, bot.registry), bot.entity.effects) ?? Infinity;
  const rank = it => tiers.findIndex(tier => it.name.startsWith(tier + '_'));
  return picks.sort((a, b) => time(a) - time(b) || rank(a) - rank(b))[0];
}

// Mineflayer 的物理层已经判断了减速。只有实际碰网时才检查玩家碰撞箱覆盖的格子，
// 包括脚、头和跨方块边缘的部分，不清理旁边的装饰网或受保护建筑内的网。
function entanglingWeb(bot) {
  const { position, width, height } = bot.entity;
  const radius = (width || 0.6) / 2 - 0.001;
  for (let y = Math.floor(position.y + 0.001); y <= Math.floor(position.y + (height || 1.8) - 0.001); y++) {
    for (let x = Math.floor(position.x - radius); x <= Math.floor(position.x + radius); x++) {
      for (let z = Math.floor(position.z - radius); z <= Math.floor(position.z + radius); z++) {
        const block = bot.blockAt(new Vec3(x, y, z));
        if (block?.name === 'cobweb' && !protectedAt(bot, block.position)) return block;
      }
    }
  }
}

async function digCombatBlock(bot, block, signal, kind = 'own', safe) {
  if (!block || protectedAt(bot, block.position)) return false;
  const tool = kind === 'web' || kind === 'leaf' ? selectCombatSword(bot, kind === 'web') : bestPickaxe(bot, block);
  if (kind === 'web' && !tool) return false;
  if (tool && !await hold(bot, tool, signal, true)) return false;
  if (safe && !safe()) return false;
  signal.throwIfAborted();
  const fresh = bot.blockAt(block.position);
  if (fresh?.name !== block.name || protectedAt(bot, block.position)) return false;
  if (kind === 'own' ? !ownBlock(bot, fresh) :
      kind === 'leaf' ? !naturalLeaf(bot, fresh) :
      kind === 'web' ? fresh.name !== 'cobweb' : fresh.name !== 'iron_bars') return false;
  const state = perBot.get(bot);
  if (state.digging) return false;
  state.digging = true;
  const cancel = () => bot.stopDigging?.();
  const guard = setInterval(() => {
    if ((safe && !safe()) || protectedAt(bot, block.position) ||
        (kind !== 'own' && combatHazard(bot)?.entity.name === 'area_effect_cloud')) cancel();
  }, 40);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await bot.dig(fresh, true);
    if (!free(bot, block.position)) return false;
    state.placedByBot.delete(block.position.toString());
    state.material.delete(block.position.toString());
    return true;
  } catch {
    signal.throwIfAborted();
    return false;
  } finally {
    state.digging = false;
    clearInterval(guard);
    signal.removeEventListener('abort', cancel);
  }
}

function interruptCage(bot, route) {
  return !alive(route.crystal) || bot.health < 10 || Object.values(bot.entities).some(e =>
    e.position && alive(e) && (bossPhase(e) === 'perched' ||
      (e.name === 'area_effect_cloud' && inBreath(bot.entity.position, e, 1.5))));
}

async function workCage(bot, route, signal) {
  const { center, side, groundY } = route;
  const feet = feetCell(bot);
  if (!bot.entity.onGround) return;
  route.lastProgressAt ??= Date.now();
  const workY = Math.max(groundY, center.y - 2);
  if (!route.down && feet.y < workY) {
    await jumpStack(bot, signal, () => interruptCage(bot, route), Math.min(3, workY - feet.y), true);
    const after = feetCell(bot).y;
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
    // Clear the blast radius before taking the shot through the opened bars.
    if (await stepOffPerch(bot, perBot.get(bot), feet, signal, route)) return;
    if (await digCombatBlock(bot, support, signal)) route.lastProgressAt = Date.now();
  } else {
    // Knockback or a replaced support leaves no owned scaffold to descend.
    route.done = true;
  }
}

// Only step off a high ledge onto a verified End-stone landing. A clear
// vertical column, including headroom, is mandatory even with a bucket.
export function endDrop(bot, goal) {
  const feet = feetCell(bot);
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

// Find a solid step in the direction of travel (8 directions, up to 5 blocks
// high). The last block is a normal jump. Multi-block walls re-check on landing.
function cliffStep(bot, goal) {
  const feet = feetCell(bot);
  const delta = goal.minus(bot.entity.position);
  if (!combatLanding(bot, feet) || protectedAt(bot, feet) || !tacticalBlock(stock(bot))) return;
  const dirs = [...NEIGHBORS]
    .map(dir => ({ dir, score: dir.dot(delta) / (dir.norm() || 1) }))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score);
  for (const { dir } of dirs) {
    const p = feet.plus(dir);
    let rise = 0;
    while (rise < 5) {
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
    if (clear && dir.x && dir.z) {
      // Diagonal step requires at least one open shoulder at the crest so we don't snag on a corner.
      const s1 = walkableSpace(bot, feet.offset(dir.x, rise, 0));
      const s2 = walkableSpace(bot, feet.offset(0, rise, dir.z));
      if (!s1 && !s2) clear = false;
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
  const landing = [3, 4].includes(dragon.metadata?.[16]);
  const center = landing || radiusFromAltar(dragon.position) > 8 ? new Vec3(0, 76, 0) : dragon.position;
  for (const radius of [2.5, 3.2, 4.2, 5.2]) {
    for (const dir of dirs) {
      const p = groundBelow(bot, center.plus(dir.scaled(radius)).floored().offset(0, 4, 0), 32);
      if (p && combatLanding(bot, p) && horizontal(bot.entity.position, p.offset(0.5, 0, 0.5)) > 1) {
        goals.push(p);
      }
    }
    if (goals.length) break;
  }
  return goals.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0];
}

async function cushionFall(bot, signal) {
  if (bot.entity.onGround || !(bot.entity.velocity?.y < -0.6) || isInNether(bot) || bot.entity.isInWater) return false;
  const state = perBot.get(bot);
  const bucket = bot.inventory.items().find(i => i.name === 'water_bucket');
  if (!bucket) return false;
  const landing = groundBelow(bot, feetCell(bot), 3);
  if (!landing || protectedAt(bot, landing) || occupied(bot, landing) || !await hold(bot, bucket, signal, true)) return false;
  await bot.lookAt(landing.offset(0.5, 0, 0.5), true);
  signal.throwIfAborted();
  if (bot.entity.onGround || horizontal(feetCell(bot), landing) !== 0 ||
      !combatLanding(bot, landing) || bot.heldItem?.name !== 'water_bucket') return false;
  state.water = landing;
  bot.activateItem();
  return true;
}

// 水桶落地保命后立刻收回脚下水源，避免自己被水流冲卡在原地吃龙息
async function scoopPlacedWater(bot, signal) {
  if (isInNether(bot)) return false;
  const emptyBucket = bot.inventory.items().find(i => i.name === 'bucket');
  if (!emptyBucket) return false;
  const state = perBot.get(bot);
  const p = state.water;
  if (!p || protectedAt(bot, p) || feetCell(bot).distanceTo(p) > 1.8) return false;
  const source = bot.blockAt(p);
  if (source?.name !== 'water' || Number(source.getProperties?.()?.level ?? source.metadata) !== 0) return false;
  if (!await hold(bot, emptyBucket, signal, true)) return false;
  await bot.lookAt(source.position.offset(0.5, 0.25, 0.5), true);
  signal.throwIfAborted();
  if (bot.heldItem?.name !== 'bucket' || bot.blockAt(p)?.name !== 'water') return false;
  state.water = null;
  bot.activateItem();
  await delay(80, null, { signal });
  bot.deactivateItem?.();
  return true;
}

export async function runTacticalCombat(bot, { scan, chase, isHostile,
  maxRange = 20, protectPlayer, signal, autoCombatSupplies = true, timeoutMs }) {
  const prior = perBot.get(bot);
  if (prior?.active) return { ok: false, reason: 'combat_active' };
  const dimension = getBotDimension(bot);
  const resume = prior?.dimension === dimension && prior.self === bot.entity;
  const state = { self: bot.entity, dimension, ready: resume ? prior.ready : 0,
    ledger: resume ? prior.ledger : null, pursueUntil: resume ? prior.pursueUntil : 0,
    buildAfter: 0, blastAfter: 0 };
  perBot.set(bot, state);
  state.escapeStep = null;
  state.peek = state.sniping = false;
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
  const encountered = new Set();
  const motion = new WeakMap();
  const crystals = new Map();
  let ledger, tower, chasingAt, lastMoveAt, lastMovePos, retreatSince, lastHitAt = 0;
  let kiting = false, closingGhast, leafRetryAt = 0;
  let rallyUntil, viewpoint, viewTarget, viewUntil = 0;
  let blockedRun, detour, sideSign = 1, detourTargetId = null, detourAttempts = 0;
  let blockedOnlySince = 0;
  const detourBlacklist = [];
  let retryUseAt = 0;
  let lastReductionAt = Date.now(), lastClearGhastAt, relocateRaid = false;
  let cell, stationarySince, lastShotAt = 0, relocateUntil = 0, exitUntil = 0, exitEnemy;
  let manualSteerUntil = 0, manualSteerGoal = null, stuckTicks = 0, pendingCrest;
  const auto = bot.autoEat?.enabled;
  let using = null, chasing = null, lastSeen = 0, shots = 0, hits = 0;
  const release = (fire = false) => {
    // Releasing a drawn bow actually fires. Switch slots to cancel a shot.
    if (using?.action === 'bow' && !fire && bot.setQuickBarSlot) {
      const start = bot.inventory.hotbarStart ?? 36;
      const sword = selectCombatSword(bot);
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
      pendingCrest = null;
      stuckTicks = 0;
    }
  };
  const finishClimb = async () => {
    if (!bot.entity.onGround) return;
    const { landing, takeoff, interrupted } = pendingCrest;
    pendingCrest = null;
    if (!feetCell(bot).equals(takeoff) || interrupted()) return;
    await bot.lookAt(landing.offset(0.5, 1, 0.5), true);
    active.throwIfAborted();
    bot.setControlState('forward', true);
    bot.setControlState('jump', Boolean(bot.entity.onGround));
    stuckTicks = 0;
  };
  const directSteer = async (targetPos) => {
    // Only release jump when back on the ground and not holding an active step-up jump.
    if (bot.entity.onGround && Date.now() >= (state.escapeStep?.until ?? 0)) {
      bot.setControlState('jump', false);
    }
    const pos = bot.entity.position;
    // A delayed landing after the last placement leaves only a one-block
    // jump. cliffStep no longer sees a wall, so finish before digging down.
    if (pendingCrest) return finishClimb();
    const climbingCliff = targetPos.y > pos.y + 2 && stuckTicks >= 1;
    if ((stuckTicks >= 2 || climbingCliff) && !bot.entity.onGround && (bot.entity.velocity?.y ?? 0) <= 0.45) {
      if (cliffStep(bot, targetPos)) {
        bot.setControlState('jump', false);
        bot.setControlState('forward', false);
        return;
      }
    }
    if ((stuckTicks >= 2 || climbingCliff) && bot.entity.onGround) {
      const step = cliffStep(bot, targetPos);
      if (step) {
        bot.clearControlStates();
        if (Date.now() < state.stackRetryAt) return;
        const interrupted = () => needsLavaEscape(bot) || !combatLanding(bot, step.landing) ||
          scan().some(t => t.danger || (!t.ranged && t.reachable));
        const maxPlace = step.rise <= 4 && !scan().some(t => !t.ranged && t.d < 6) ? Math.min(3, step.rise - 1) : Math.min(2, step.rise - 1);
        const base = feetCell(bot);
        const placed = await jumpStack(bot, active, interrupted, maxPlace, isInNether(bot));
        if (!placed) return;
        manualSteerUntil = Date.now() + 650;
        if (step.rise - placed === 1) {
          pendingCrest = { landing: step.landing, takeoff: base.offset(0, placed, 0), interrupted };
          return finishClimb();
        }
        return;
      }
      const support = bot.blockAt(feetCell(bot).minus(UP));
      const below = bot.blockAt(feetCell(bot).offset(0, -2, 0));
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
    const probeGround = cell => {
      // With room to walk under an overhang, only the floor below us counts.
      if (walkableSpace(bot, cell)) return groundBelow(bot, cell, 3);
      let g = groundBelow(bot, cell.offset(0, 2, 0), 5);
      if (g) return g;
      // Avoid mistaking a >=3-block uphill wall for a void drop.
      if (!safeAir(bot.blockAt(cell.offset(0, 2, 0)))) {
        for (const extra of [3, 4, 5]) {
          g = groundBelow(bot, cell.offset(0, extra, 0), extra + 2);
          if (g) return g;
        }
      }
      return undefined;
    };
    let ahead = new Vec3(pos.x, feetCell(bot).y, pos.z).plus(dir).floored();
    let dropGround = probeGround(ahead);
    if (!dropGround) {
      for (const deg of [45, -45, 90, -90, 135, -135]) {
        const rad = deg * Math.PI / 180;
        const c = Math.cos(rad), s = Math.sin(rad);
        const altDir = new Vec3(dir.x * c - dir.z * s, 0, dir.x * s + dir.z * c);
        const altAhead = new Vec3(pos.x, feetCell(bot).y, pos.z).plus(altDir).floored();
        const altGround = probeGround(altAhead);
        if (altGround) {
          dir = altDir;
          ahead = altAhead;
          dropGround = altGround;
          break;
        }
      }
    }
    const cloud = dropGround && Object.values(bot.entities).find(e =>
      e.name === 'area_effect_cloud' && e.position && e.isValid !== false && inBreath(dropGround, e));
    if (cloud && !combatLanding(bot, dropGround, feetCell(bot))) {
      return sprintAway(bot, [{ entity: cloud, danger: true, d: pos.distanceTo(cloud.position) }], active);
    }
    if (!dropGround) {
      bot.setControlState('forward', false);
      return;
    }
    await bot.lookAt(pos.plus(dir.scaled(3)).offset(0, 1.62, 0), true);
    active.throwIfAborted();
    bot.setControlState('sneak', false);
    bot.setControlState('forward', true);
    bot.setControlState('sprint', dist > 2.2);
    const stepBlock = bot.blockAt(ahead);
    const needJump = (stepBlock && stepBlock.boundingBox === 'block') ||
      Math.hypot(bot.entity.velocity?.x || 0, bot.entity.velocity?.z || 0) < 0.08;
    bot.setControlState('jump', Boolean(needJump && bot.entity.onGround));
    if (cloud && needJump && bot.entity.onGround) {
      state.escapeStep = { jump: true, cloud: true, until: Date.now() + JUMP_HOLD_MS };
    }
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
    pendingCrest = null;
    const horizDist = Math.hypot(goal.position.x - pos.x, goal.position.z - pos.z);
    if (key === 'perched-altar' && chasing === key && now - chasingAt < 2500 &&
        bot.pathfinder?.isMoving?.() !== false) return;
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
    state.escapeStep = null;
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
    let gearCheck = 0, webRetryAt = 0;
    let budget = timeoutMs ?? 180000;
    const rescue = {};
    let recoveringUntil = 0, escapingBreath = false, breathStall, breathGoal;
    while (bot.health > 0 && (Date.now() - start < budget || (tower && Date.now() - tower.lastProgressAt < 12000))) {
      if (tower && Date.now() - start >= budget) tower.down = true;
      checkFence();
      active.throwIfAborted();
      if (needsLavaEscape(bot)) {
        reset();
        state.perch = null;
        if (!hasFireResistanceEffect(bot)) {
          const firePot = bot.inventory.items().find(i =>
            ['fire_resistance', 'long_fire_resistance'].includes(combatPotion(i)));
          if (firePot) {
            state.ledger = ledger ??= { targets: new WeakSet() };
            await consumeCombatItem(bot, firePot, ledger, active);
            if (hasFireResistanceEffect(bot)) {
              await delay(60, null, { signal: active });
              continue;
            }
          } else if (autoCombatSupplies && bot._opKitContext?.isEnabled?.()) {
            const opRes = await ensureFireResistance(bot, { isOpKitEnabled: true, reason: 'combat_lava', signal: active });
            if (opRes?.ok && hasFireResistanceEffect(bot)) {
              await delay(60, null, { signal: active });
              continue;
            }
          }
        }
        await swimToSafety(bot, active, rescue);
        await delay(60, null, { signal: active });
        continue;
      }
      if (rescue.swimFrom) {
        bot.clearControlStates();
        rescue.swimFrom = null;
      }
      // Breath preempts every ground action, including alignment, equipment
      // updates and cooldowns. Never sprint off an elevated scaffold blindly.
      const danger = combatHazard(bot);
      const breath = danger?.entity.name === 'area_effect_cloud';
      // Keep the takeoff direction through the physics ticks of a jump,
      // even if we cross the cloud boundary before landing.
      const step = state.escapeStep;
      if ((step?.jump || step?.surround) && Date.now() < step.until && (step.cloud || !breath) && danger?.action !== 'parry') {
        // Keep facing the gap. Only swing at an attacker already in front.
        if (step.surround && Date.now() >= state.ready && bot.heldItem && bot.heldItem === selectCombatSword(bot)) {
          const front = scan().find(t => t.reachable && !t.creeper &&
            step.direction.normalize().dot(t.entity.position.minus(bot.entity.position)) > t.d * 0.75);
          if (front) {
            bot.attack(front.entity);
            hits++;
            lastHitAt = Date.now();
            state.ready = lastHitAt + SWORD_COOLDOWN_MS;
          }
        }
        await delay(Math.max(1, Math.min(50, step.until - Date.now())), null, { signal: active });
        continue;
      }
      if (breath) {
        if (!escapingBreath && !step?.cloud) reset();
        escapingBreath = true;
        if (tower) tower.down = true;
        const pos = bot.entity.position;
        if (!breathStall || horizontal(pos, breathStall.pos) > 0.6) {
          breathStall = { pos: pos.clone(), at: Date.now() };
        }
        const escape = async () => await sprintAway(bot, [danger], active) || moveOutOfHazard(bot, danger, active);
        if (breathGoal && (Date.now() - breathGoal.started >= 1500 ||
            Date.now() - breathStall.at >= 600)) {
          stopChase(true);
          breathGoal = null;
          breathStall = { pos: pos.clone(), at: Date.now() };
        }
        if (breathGoal) {
          await pursue(breathGoal, breathGoal);
        } else if (bot.entity.onGround && Date.now() - breathStall.at >= 800) {
          reset();
          const raised = tacticalBlock(stock(bot), true) && await jumpStack(bot, active, () => needsLavaEscape(bot), 2, true);
          if (!raised) {
            for (let i = 0; i < 16 && !breathGoal; i++) {
              const angle = i * Math.PI / 8;
              const cell = feetCell(bot).offset(10 * Math.cos(angle), 4, 10 * Math.sin(angle)).floored();
              const ground = groundBelow(bot, cell, 8);
              if (ground && bot.blockAt(ground.minus(UP))?.name === 'end_stone' && combatLanding(bot, ground)) {
                breathGoal = { position: ground, started: Date.now() };
                await pursue(breathGoal, breathGoal);
              }
            }
          }
          breathStall = null;
        } else if (!await escape()) {
          bot.setControlState('sneak', true);
        } else if (bot.health <= 13 && !ledger?.apple) {
          const apple = bot.inventory.items().find(i => i.name === 'enchanted_golden_apple');
          if (apple) {
            state.ledger = ledger ??= { targets: new WeakSet() };
            await consumeCombatItem(bot, apple, ledger, active, escape);
          }
        }
        await delay(200, null, { signal: active });
        continue;
      }
      if (escapingBreath || step?.cloud) {
        escapingBreath = false;
        if (breathGoal) stopChase(true);
        breathGoal = breathStall = null;
        state.escapeStep = null;
        bot.clearControlStates();
      }
      if (bot.entity.isInWeb && !danger && !bot.targetDigBlock && Date.now() >= webRetryAt) {
        const web = entanglingWeb(bot);
        if (web) {
          // 镐、斧或三叉戟不能代替剑快速解网。补给关闭、背包满或破坏被拒时继续战斗。
          let blade = selectCombatSword(bot, true);
          if (!blade && autoCombatSupplies) {
            await ensurePersonalToolForSuffix(bot, '_sword');
            active.throwIfAborted();
            blade = selectCombatSword(bot, true);
          }
          const stillCaught = () => bot.entity.isInWeb && entanglingWeb(bot)?.position.equals(web.position) &&
            !needsLavaEscape(bot) && !combatHazard(bot);
          if (blade && stillCaught()) {
            reset();
            // 刚受击时可能只浮空一帧，等一次物理更新，避免误用 5 倍空中挖掘耗时。
            if (!bot.entity.onGround) await delay(60, null, { signal: active });
            if (await digCombatBlock(bot, web, active, 'web', stillCaught)) continue;
          }
          webRetryAt = Date.now() + 1500;
        }
      }
      const threats = scan(previous);
      if (threats.length && !using && !bot.targetDigBlock && Date.now() >= gearCheck) {
        await equipNormanArmor(bot, active, true);
        gearCheck = Date.now() + 1500;
      }
      const now = Date.now();
      const hazard = combatHazard(bot);
      const cloud = hazard?.entity.name === 'area_effect_cloud';
      const warden = threats.find(t => t.entity.name === 'warden');
      if (warden && timeoutMs == null) budget = 240000;
      const boss = threats.some(t => isBoss(t.entity));
      for (const t of threats) encountered.add(t.entity.id);
      if (boss || ledger?.boss || state.sniping || encountered.size >= 4 ||
          threats.some(t => ['evoker', 'ravager'].includes(t.entity.name))) {
        state.pursueUntil = Math.max(state.pursueUntil || 0, now + 35000);
        state.dimension = getBotDimension(bot);
      }
      const perched = threats.find(t => bossPhase(t.entity) === 'perched');
      const wither = threats.find(t => t.entity.name === 'wither');
      const airRaid = threats.some(t => t.entity.name === 'ghast' && (!isInNether(bot) || t.d <= 64));
      const antiBlast = threats.some(t => ['ghast', 'wither'].includes(t.entity.name));
      if (tower && bot.entity.onGround && (cloud || perched) &&
          (bot.entity.position.y <= tower.groundY || !ownBlock(bot, bot.blockAt(feetCell(bot).minus(UP))))) {
        const info = crystals.get(tower.crystal);
        if (info) {
          info.route = null;
          info.deferredUntil = now + 3000;
          info.missed = true;
        }
        tower = null;
        stopChase(true);
      }
      if (tower && !tower.down) {
        // Arrival at the scaffold ends the approach timer even on a delayed
        // position update. From here only a lack of construction progress counts.
        if (tower.lastProgressAt == null && feetCell(bot).equals(tower.base)) {
          tower.lastProgressAt = now;
        }
        // A long run to the next obsidian pillar can exceed six seconds.
        // Only time out if we actually stop closing the distance.
        const distance = horizontal(bot.entity.position, tower.base);
        if (tower.lastProgressAt == null && (tower.bestDistance == null || distance < tower.bestDistance - 0.6)) {
          tower.bestDistance = distance;
          tower.approachAt = now;
        }
        const stalled = tower.lastProgressAt == null
          ? now - tower.approachAt > 6000
          : now - tower.lastProgressAt > 12000;
        if (stalled || interruptCage(bot, tower)) tower.down = true;
      }
      if (threats.length || cloud) {
        // A scheduler retry with the same live targets is still this encounter.
        if (!ledger) {
          const recent = state.ledger;
          if (recent && now - recent.last < 10000 && !(now - recent.checkedAt >= 90000) && threats.some(t => recent.targets.has(t.entity))) {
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
          if (AIR_RANGE.has(t.entity.name) || t.entity.name === 'vex' || (t.ranged && state.sniping)) {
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
          t.deferred = now < info.deferredUntil && (t.blocked || info.missed);
          if (!t.deferred && !info.route && !(now < info.checkAfter)) {
            info.route = cageRoute(bot, t.entity);
            info.checkAfter = now + 750;
          }
          t.caged = Boolean(info.route && !info.route.done);
          // Only charge search time to the crystal actually being pursued.
          if (!t.caged && !t.deferred && (info.shots >= 3 ||
              (t.blocked && now - info.searchAt >= 5000))) {
            info.deferredUntil = now + 9000;
            info.missed = info.shots >= 3;
            info.shots = 0;
            info.searchAt = undefined;
            t.deferred = true;
          } else if (!t.blocked && !t.deferred) info.searchAt = undefined;
        }
        if (autoCombatSupplies && threats.length) supplyCombatItems(bot, ledger, ledger.boss);
      }
      const inventory = stock(bot);
      const sword = selectCombatSword(bot);
      const block = tacticalBlock(inventory, antiBlast);
      const food = combatFood(bot, inventory);
      const weapons = bot.inventory.items();
      const ammo = [...weapons, bot.inventory.slots?.[45]].some(i =>
        ['arrow', 'spectral_arrow', 'tipped_arrow'].includes(i?.name));
      const bow = selectBestBow(ammo ? weapons : weapons.filter(loadedCrossbow), bot.registry, true);
      const canShoot = Boolean(bow);
      const withered = hasEffect(bot, 'Wither', 19);
      const canEat = now >= retryUseAt && food && bot.food < 20 && (bot.health < 16 || (withered && bot.health <= 16) || bot.food < 16);
      const archer = threats.find(t => t.ranged || t.entity.name === 'wither');
      // An arrow can briefly lift us off the column. Wait for landing before
      // forgetting the perch, or we may build another tower on top of it.
      const feet = bot.entity.position;
      if (state.perch && (bot.entity.onGround || (state.descending && feet.y < state.perch.y - 1.5))) {
        state.perchCells = state.perchCells.filter(p => ownBlock(bot, bot.blockAt(p.minus(UP))));
        state.perch = nearestPerch(state, feet);
        if (!state.perch || feetCell(bot).y !== state.perch.y || perchOffset(feet, state.perch) > 0.81) {
          state.perch = null;
          state.sniping = false;
          state.descending = false;
          state.returning = false;
          state.buildAfter = 0;
          stopChase();
        }
      }
      const elevated = Boolean(state.perch) && (!boss || Boolean(warden)) && !threats.some(t => t.brute && !t.belowPerch);
      const ghasts = threats.filter(t => t.entity.name === 'ghast');
      const clearGhast = canShoot && ghasts.some(t => t.d <= 60 && !t.blocked && !playerInShot(bot, bowAim(bot, t)));
      if (clearGhast || !ghasts.length) {
        lastClearGhastAt = now;
        relocateRaid = false;
      } else if (elevated && isInNether(bot)) {
        lastClearGhastAt ??= now;
        if (now - lastClearGhastAt >= 10000) relocateRaid = true;
      }
      const archersLeft = !boss && !tower && sword && threats.some(isSkeletonArcher) &&
        threats.filter(t => !t.ranged && t.entity.name !== 'phantom' && t.horizontal <= 12).length <= 2 &&
        threats.every(t => isSkeletonArcher(t) || (!t.creeper && !t.brute && !t.ranged && t.entity.name !== 'phantom'));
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
          e.position.distanceTo(feet) <= combatRange(e.name, pursuitRange(bot, maxRange)) + 6)
        .sort((a, b) => feet.distanceTo(a.position) - feet.distanceTo(b.position))[0];
      const returningDown = elevated && !threats.length && !hidden;
      if (!returningDown && !cloud && !tower && !(elevated && hidden) && (!lastSeen || now - lastSeen > (hidden ? 8000 : 2600))) break;
      const allWallBlocked = !boss && !tower && !elevated && threats.length > 0 &&
        threats.every(t => t.blocked && !t.leaf && !t.swelling && !t.danger) &&
        !threats.some(t => {
          const hit = rayBlock(bot, bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0), aimAt(t.entity));
          return Boolean(hit && ownBlock(bot, hit));
        });
      if (allWallBlocked) {
        blockedOnlySince ||= now;
        if (now - Math.max(start, lastHitAt, lastShotAt) > 9000 && now - blockedOnlySince > 8000) break;
      } else {
        blockedOnlySince = 0;
      }
      const drawing = using?.action === 'bow';
      const offset = elevated && perchOffset(feet, state.perch);
      // A steep downward shot can require a crouched step toward the rim.
      // Keep that footing through release, then return to the column centre.
      if (!elevated || !(state.sniping || state.clearingBase) || now >= state.peekUntil || threats.some(t => t.reachable)) state.peek = false;
      if (elevated && !state.peek && !state.descending && bot.entity.onGround && !cloud && hazard?.action !== 'parry' &&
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
      if (state.water && (bot.entity.onGround || bot.entity.isInWater) && await scoopPlacedWater(bot, active)) {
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
      const forestShot = canShoot && !elevated && !boss && !tower && !airRaid &&
        !threats.some(t => !t.blocked && t.d < 4.5) &&
        (threats.find(t => (isSkeletonArcher(t) || t.spider) && !t.blocked && t.d >= 7 && !playerInShot(bot, bowAim(bot, t))) ||
          (detourAttempts >= 1 && threats.find(t => !t.blocked && canArrow(t) && t.d >= 5 && t.d <= 36 && !t.creeper && !playerInShot(bot, bowAim(bot, t)))));
      if (!urgent && !forestShot && !(archersLeft && elevated) && bot.health > 13 && !tower && !boss && !airRaid && bot.entity.onGround && now >= leafRetryAt &&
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
      const rescueApple = (cloud || tower || perched) && bot.health <= 13 && !ledger?.apple && hazard?.action !== 'parry' &&
        !threats.some(t => t.danger || (t.creeper && t.d < 3.5)) &&
        bot.inventory.items().find(i => i.name === 'enchanted_golden_apple');
      const closeVex = threats.some(t => t.entity.name === 'vex' && t.reachable);
      const openingRaid = !relocateRaid && !boss && !tower && !elevated && isInNether(bot) && heavyAirRaid(threats, true) &&
        block && !unsafeToStack(threats, bot.health) && !(now < state.stackRetryAt) && pillarHeight(bot, 3) >= 3;
      // Delay optional buffs until the platform is up. Avoid drawing a bow
      // while a hit has briefly lifted the bot off the starting cell.
      const openingStrength = openingRaid && !ledger.drunk && !hasEffect(bot, 'Strength', 4) &&
        inventory.find(i => combatPotion(i) === 'strong_strength');
      const supply = rescueApple || (!urgent && !tower && !closeVex && (!perched || bot.health <= 12) &&
        (openingRaid ? openingStrength : combatConsumable(bot, threats, ledger, now)));
      const useItem = async item => {
        if (state.escapeStep) release();
        else reset();
        const move = async () => {
          const danger = combatHazard(bot);
          if (danger?.entity.name === 'area_effect_cloud') return sprintAway(bot, [danger], active);
          if (danger?.action === 'parry') {
            await bot.lookAt(danger.entity.position, true);
            active.throwIfAborted();
            bot.attack(danger.entity);
            return;
          }
          if (openingRaid && !threats.some(t => !t.ranged && !t.creeper && !t.blocked && t.d <= 4.5)) return;
          if (elevated) {
            bot.setControlState('sneak', true);
            if (!await centerPerch(bot, state, active)) bot.setControlState('forward', false);
            return;
          }
          if (tower || !bot.entity.onGround) return;
          const live = scan(previous);
          const melee = live.filter(t => !t.ranged && !t.blocked && t.d <= 10);
          if (warden && horizontal(bot.entity.position, warden.entity.position) < 20) {
            await moveOutOfHazard(bot, warden, active);
          } else if (wither && bot.entity.position.distanceTo(wither.entity.position) < 18) {
            await moveOutOfHazard(bot, wither, active, true);
          } else if (melee.length) {
            if (!await sprintAway(bot, melee, active)) await moveOutOfHazard(bot, melee[0], active, true);
          } else if (live.some(t => t.d < 10) || (item === food && live.length)) {
            await sprintAway(bot, live, active);
          } else bot.clearControlStates();
        };
        await move();
        if (!await consumeCombatItem(bot, item, ledger, active, move)) retryUseAt = Date.now() + 3500;
        if (!state.escapeStep?.jump) {
          state.escapeStep = null;
          bot.clearControlStates();
        }
        if (!openingRaid && (bot.heldItem?.name === 'glass_bottle' || bot.heldItem?.name === item.name)) {
          const readyWeapon = elevated && canShoot && !threats.some(t => !t.ranged && t.reachable)
            ? bow : sword ?? (canShoot ? bow : null);
          if (readyWeapon) await hold(bot, readyWeapon, active, true);
        }
      };
      const piglinSwarm = !elevated && !boss && !tower && isInNether(bot) &&
        threats.filter(t => t.entity.name === 'zombified_piglin' && !t.blocked && t.horizontal <= 6.5).length >= 4;
      const swarmSafeBuild = piglinSwarm && bot.health > 12 &&
        threats.filter(t => !t.ranged && !t.creeper && !t.blocked && t.d <= 2.4).length <= 3;
      const canBuild = (!relocateRaid || swarmSafeBuild) && !archersLeft && block &&
        (!unsafeToStack(threats, bot.health) || swarmSafeBuild) && bot.entity.onGround &&
        !(now < state.stackRetryAt) && (openingRaid || swarmSafeBuild || (now >= exitUntil &&
          now >= (threats.some(t => t.danger) ? state.blastAfter : state.buildAfter)));
      const needed = warden ? Math.max(0, 22 - Math.floor(warden.dy)) : 0;
      const enough = warden && inventory.reduce((n, i) => n + (blockRank(i.name) >= 0 ? i.count ?? 1 : 0), 0) >= needed + 4;
      const heightLimit = pillarHeight(bot, enough ? Math.max(3, needed) : airRaid ? 8 : 5);
      const safeTower = enough && heightLimit + warden.dy >= 21;
      // Heavy crossfire calls for a bunker even when the potion was already drunk.
      if (!warden && !rescueApple && !tower && !urgent && heightLimit < 3 && !elevated && canBuild &&
          threats.some(t => t.brute) && !threats.some(t => t.reachable && !t.blocked) &&
          (threats.filter(t => t.ranged).length >= 2 || threats.filter(t => t.brute).length >= 2)) {
        reset();
        state.buildAfter = now + 8000;
        await buildLowBunker(bot, threats.find(t => t.brute).entity, active, antiBlast);
        if (!supply) continue;
      }
      if (supply && now >= retryUseAt) {
        await useItem(supply);
        if (!openingRaid) await delay(60, null, { signal: active });
        continue;
      }
      const shield = bot.inventory.slots?.[45]?.name === 'shield' ? bot.inventory.slots[45] :
        bot.inventory.items().find(i => i.name === 'shield');
      if (!elevated || bot.health >= 14) recoveringUntil = 0;
      let { action, target } = decideTactics(threats, {
        health: bot.health, canBuild, canShoot, canEat, elevated, hazard, nether: isInNether(bot),
        canShield: Boolean(shield), pillarHeight: warden ? (safeTower ? 21 : 0) : heightLimit, withered, kiting,
        retreatMs: retreatSince ? now - retreatSince : 0, countered: now - lastHitAt < 1200,
        canRecover: bot.food >= 18 && (!recoveringUntil || now < recoveringUntil),
      });
      if (openingRaid && !urgent && !bot.entity.onGround &&
          !threats.some(t => !t.ranged && !t.creeper && !t.blocked && t.d <= 3.8)) action = 'hold';
      kiting = action === 'kite';
      if (warden && elevated && warden.dy <= 20 && enough && heightLimit >= needed && canShoot && canBuild &&
          !urgent && !threats.some(t => t.reachable)) action = 'pillar';
      // Stop the building cycle before switching hands. While the cell is
      // occupied, sweep the nearest visible attacker and run between swings.
      const crowded = !boss && !tower && !elevated && !urgent && sword &&
        (occupied(bot, feetCell(bot)) || now < state.stackRetryAt);
      const counter = crowded && threats.filter(t => !t.creeper && !t.blocked && t.reachable)
        .sort((a, b) => a.d - b.d)[0];
      if (counter) {
        action = 'melee';
        target = counter;
      } else if (crowded && action === 'pillar') {
        action = 'sprint';
      }
      if (step?.surround && !urgent && !boss && !elevated && !airRaid && heightLimit >= 3 &&
          bot.entity.onGround && block && bot.health > 11 && !(now < state.stackRetryAt) &&
          threats.length && threats.every(t => t.d >= 2.5 && !t.creeper)) action = 'pillar';
      const dragon = threats.find(t => t.entity.name === 'ender_dragon');
      if (tower && !tower.down && tower.top === tower.groundY && tower.lastProgressAt == null &&
          action === 'bow' && target.entity.name === 'end_crystal' && !playerInShot(bot, bowAim(bot, target))) {
        // No scaffold to descend yet. Take a newly exposed shot on the way.
        tower.bestDistance = undefined;
        tower = null;
      }
      if (dragon && !perched && !tower && !hazard && ['approach', 'bow', 'cage'].includes(action)) {
        // Give the initial crossing time, but never divert an active cage approach.
        const outer = radiusFromAltar(feet) > 18;
        const cage = action === 'cage' && crystals.get(target.entity).route;
        if (!outer || action === 'bow' || (cage && horizontal(feet, cage.base) <= 12)) rallyUntil = 0;
        rallyUntil ??= now + 5500;
        if (outer && now < rallyUntil && target.d > 13) action = 'rally';
      }
      if (!hazard && !threats.length && canEat && bot.entity.onGround) action = 'eat';
      else if (returningDown && !hazard) action = 'descend';
      if (!tower && action === 'cage') {
        tower = crystals.get(target.entity).route;
        tower.approachAt = now;
        if (interruptCage(bot, tower)) tower.down = true;
      }
      if (tower && !cloud) {
        action = 'cage';
        const here = feetCell(bot);
        const dx = here.x - tower.base.x, dz = here.z - tower.base.z;
        tower.onColumn = !dx && !dz && here.y >= tower.groundY;
        if (tower.onColumn && here.y > tower.groundY && !ownBlock(bot, bot.blockAt(here.minus(UP))) &&
            bot.entity.onGround) tower.down = true;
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
      if (action === 'approach' && target.entity.name === 'end_crystal' && target.blocked) {
        crystals.get(target.entity).searchAt ??= now;
      }
      if (dragon && !hazard && !perched && !state.perch) {
        const stalled = now - stationarySince > 1400;
        const screened = action === 'approach' && target.blocked;
        const stuckApproach = stalled && (action === 'align' || action === 'approach');
        if (screened || stuckApproach) {
          const focus = action === 'align' ? tower.crystal : target.entity;
          if (focus !== viewTarget || now >= viewUntil || !viewpoint ||
              horizontal(feet, viewpoint) < 2.5 || !combatLanding(bot, viewpoint)) viewpoint = null;
          // Retry the pillar itself between flanks, even if the last viewpoint stalled.
          if (!viewpoint && (focus !== viewTarget || now >= viewUntil + 2500)) {
            viewpoint = islandView(bot, focus);
            viewTarget = focus;
            viewUntil = now + 3000;
          }
          if (viewpoint) action = 'orbit';
          else if (action === 'align' && chasing !== tower && now >= viewUntil && now >= manualSteerUntil) {
            lastMovePos = null;
          }
        }
      }
      if (perched && !tower && !cloud && !hazard && action !== 'eat') {
        action = 'melee';
        target = perched;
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
        const ownerPos = protectPlayer && resolvePlayerTarget(bot, protectPlayer).entity?.position;
        if (elevated) action = 'hold';
        else if (hidden.name !== 'creeper' && bot.health > (elevated ? 14 : 10) &&
                 (!protectPlayer || (ownerPos &&
                   hidden.position.distanceTo(ownerPos) <= combatRange(hidden.name, pursuitRange(bot, maxRange))))) {
          action = 'reacquire';
        }
      }
      if (action === 'melee' && elevated && canShoot && canArrow(target) && !target.blocked && !meleeReach(bot, target.entity)) action = 'bow';
      if (elevated && !tower && !urgent && !(warden && canShoot) &&
          !(state.sniping && canShoot && threats.some(t => !t.blocked && canArrow(t))) &&
          (threats.length || hidden) &&
          (relocateRaid || noCloseGhasts(state.enemies(), feet))) {
        const ground = [...seen.values()].filter(e => e.name !== 'ghast' &&
          e.position.distanceTo(feet) <= pursuitRange(bot, maxRange) + 6);
        const steep = ground.length && ground.every(e =>
          horizontal(e.position, feet) < 3.5 && feet.y - e.position.y >= 3);
        const finish = relocateRaid || archersLeft || state.descending || steep || now - lastReductionAt >= 12000 || (airRaid && !ground.length);
        const blind = threats.length ? threats.every(t => t.blocked) : now - lastSeen > 3500;
        const idle = now - Math.max(start, lastHitAt, lastShotAt) > 7000;
        const unreachable = threats.length && threats.every(t =>
          !t.reachable && (t.blocked || !canArrow(t) || (!canShoot && (t.belowPerch || t.d > 20))));
        const attack = threats.find(t => !t.blocked && (t.reachable ||
          (canShoot && canArrow(t) && !playerInShot(bot, bowAim(bot, t)))));
        const contact = threats.find(t => t.reachable && !t.creeper && t.entity.name !== 'ghast');
        if (contact && action !== 'eat') {
          state.descending = false;
          action = 'melee';
          target = contact;
        } else if (finish && action !== 'eat') {
          state.descending = true;
          action = 'descend';
        } else if (attack && (state.descending || (idle && action !== 'eat'))) {
          state.descending = false;
          target = attack;
          action = attack.reachable ? 'melee' : 'bow';
        } else if ((state.descending || blind || idle || unreachable) &&
                   action !== 'eat' && !threats.some(t => t.reachable)) {
          state.descending = true;
          action = 'descend';
        } else {
          state.descending = false;
        }
      } else state.descending = false;
      // A jumping mob below the lip can enter sword range without threatening the archer.
      if (elevated && state.perch.y - state.columnBase.y >= 4 && !tower && !urgent && !hazard &&
          canShoot && ghasts.length && !['eat', 'descend'].includes(action)) {
        const contact = threats.find(t => t.reachable && !t.creeper && Math.abs(t.dy) <= 1);
        const shot = ghasts.filter(t => !t.blocked && t.d <= 60 && !playerInShot(bot, bowAim(bot, t)))
          .sort((a,b) => a.d - b.d)[0];
        if (contact && sword) {
          action = 'melee';
          target = contact;
        } else if (shot) {
          action = 'bow';
          target = shot;
        } else if (action === 'melee' && target.entity.name === 'zombified_piglin') {
          action = 'hold';
        }
      }
      if (elevated && !urgent && !tower && !airRaid && action !== 'eat' && action !== 'descend') {
        const group = columnGuard(bot, state);
        if (group.length) {
          const visible = threats.filter(t => group.includes(t.entity) && !t.blocked);
          target = visible.find(t => t.reachable) ?? visible[0] ?? { entity: group[0] };
          state.descending = false;
          action = target.reachable ? 'melee' : visible.length && canShoot && canArrow(target) ? 'bow' : 'peek';
        }
      }
      // Keep moving after leaving cover. Rebuild immediately if swarmed by piglins on the ground.
      if (!elevated && !urgent && !hazard && !boss && !tower && action !== 'eat' && piglinSwarm && swarmSafeBuild && canBuild && heightLimit >= 3) {
        action = 'pillar';
        relocateRaid = false;
      } else if (!elevated && !urgent && !hazard && !boss && !tower && action !== 'eat' && (relocateRaid || archersLeft)) {
        const ground = threats.filter(t => t.entity.name !== 'ghast' && !t.creeper)
          .sort((a, b) => Number(b.reachable) - Number(a.reachable) || a.d - b.d)[0];
        if (forestShot && !relocateRaid) {
          action = 'bow';
          target = forestShot;
        } else if (ground && sword) {
          action = 'melee';
          target = ground;
        } else if (!ground && ghasts.length) {
          target = ghasts.reduce((a, b) => a.d < b.d ? a : b);
          action = target.blocked && target.horizontal <= 12 ? 'flank' : 'approach';
        }
      }
      const here = feetCell(bot);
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
      // Track displacement independently of pathfinder cancellations and vertical jumps.
      const screenedChase = !boss && !elevated && !tower && !urgent && !hazard &&
        (action === 'reacquire' || (target?.blocked && ['flank', 'approach', 'melee'].includes(action)));
      if (!screenedChase) {
        blockedRun = detour = null;
        if (action !== 'bow') detourAttempts = 0;
      } else {
        const enemy = action === 'reacquire' ? exitEnemy ?? hidden : target.entity;
        if (enemy?.id !== detourTargetId) {
          detourTargetId = enemy?.id ?? null;
          detourAttempts = 0;
          detour = blockedRun = null;
        }
        // Prune expired blacklist entries.
        for (let i = detourBlacklist.length - 1; i >= 0; i--) {
          if (now >= detourBlacklist[i].until) detourBlacklist.splice(i, 1);
        }
        if (!blockedRun || horizontal(feet, blockedRun.pos) >= 1.6) blockedRun = { pos: feet.clone(), at: now };
        if (detour && (now >= detour.until || horizontal(feet, detour.goal) < 0.8)) detour = null;
        if (!detour && enemy?.position && now - blockedRun.at >= 2200 && bot.entity.onGround) {
          blockedRun.at = now;
          const delta = enemy.position.minus(feet);
          const side = new Vec3(-delta.z, 0, delta.x).normalize();
          const front = rayBlock(bot, feet.offset(0, 1.62, 0), aimAt(enemy));
          if (front?.position && naturalLeaf(bot, front) && feet.distanceTo(front.position) <= 4.5) {
            reset();
            if (await digCombatBlock(bot, front, active, 'leaf')) continue;
          }
          const fwd = new Vec3(delta.x, 0, delta.z).normalize();
          const cellKey = `${Math.floor(feet.x / 3)},${Math.floor(feet.y / 2)},${Math.floor(feet.z / 3)}:${enemy.id ?? ''}`;
          const isBlacklisted = dir => detourBlacklist.some(entry =>
            entry.cellKey === cellKey && entry.dir.dot(dir) > 0.72);
          const rawDirs = [
            side.scaled(sideSign),
            fwd.plus(side.scaled(sideSign)).normalize(),
            side.scaled(-sideSign),
            fwd.plus(side.scaled(-sideSign)).normalize(),
            side.scaled(sideSign).minus(fwd).normalize(),
            side.scaled(-sideSign).minus(fwd).normalize(),
          ];
          const detourDirs = [...rawDirs.filter(d => d.norm() && !isBlacklisted(d)), ...rawDirs.filter(d => d.norm() && isBlacklisted(d))];
          for (const dir of detourDirs) {
            const stride = escapeStride(bot, dir, [], false, 6);
            if (!stride) continue;
            const goal = stride.point;
            if (!combatLanding(bot, goal.floored())) continue;
            if (!isBlacklisted(dir)) {
              detourBlacklist.push({ cellKey, dir: dir.clone(), until: now + 8000 });
              if (detourBlacklist.length > 24) detourBlacklist.shift();
            } else {
              sideSign = -sideSign;
            }
            detourAttempts++;
            detour = { goal, until: now + 1500 };
            break;
          }
        }
        if (detour) {
          const dir = detour.goal.minus(feet);
          dir.y = 0;
          const stride = escapeStride(bot, dir.normalize(), [], false);
          if (stride) {
            reset();
            await bot.lookAt(detour.goal.offset(0, 1.62, 0), true);
            active.throwIfAborted();
            bot.setControlState('forward', true);
            bot.setControlState('sprint', true);
            bot.setControlState('jump', bot.entity.onGround && free(bot, here.offset(0, 2, 0)));
            await delay(60, null, { signal: active });
            continue;
          }
          detour = null;
        }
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
        } else if (canShoot && canArrow(target) && !target.blocked && target.d >= 4 && !playerInShot(bot, bowAim(bot, target))) {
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
      const breakout = action === 'melee' && !boss && !elevated && target.reachable &&
        (bot.health <= 13 || threats.filter(t => !t.ranged && !t.creeper && !t.blocked && t.d <= 3.8).length >= 3);
      const chargingDragon = action === 'melee' && target.entity.name === 'ender_dragon' && !target.reachable;
      if (action !== 'sprint' && !breakout) {
        state.escapeStep = null;
        if (!chasing && now >= manualSteerUntil && !chargingDragon) bot.clearControlStates();
      }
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
            info.missed = true;
            info.deferredUntil = now + 9000;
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
          if ((!ground || horizontal(feet, ground) <= 2) && onMainIsland(bot)) ground = crystalGround(bot, e.position);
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
        if (state.sniping || state.clearingBase) {
          state.peek = true;
          state.peekUntil = now + 1800;
        }
        await bot.lookAt(aimAt(target?.entity ?? hidden), true);
        active.throwIfAborted();
        bot.setControlState('sneak', true);
        bot.setControlState('forward', true);
      } else if (action === 'descend') {
        const beforeY = feetCell(bot).y;
        const lowered = bot.entity.onGround ? await lowerPerch(bot, state, active) : undefined;
        if (lowered === false && bot.entity.onGround && state.perch) {
          if (returningDown) {
            if (!state.descentStuckSince || feetCell(bot).y < beforeY) {
              state.descentStuckSince = Date.now();
            } else if (Date.now() - state.descentStuckSince > 2500) {
              state.perch = null;
              state.perchCells = [];
              state.sniping = state.descending = false;
              state.descentStuckSince = 0;
            }
          } else {
            // 已尝试迈步但仍在台上（碰撞或服务器纠偏）。重置无进展计时，让下一轮重新选射击目标。
            // 正在回中、逐层拆柱或尚未落地时不能打断下降。
            state.descending = false;
            state.descentStuckSince = 0;
            lastReductionAt = Date.now();
          }
        } else if (lowered) {
          state.descentStuckSince = 0;
          const enemy = hidden ?? threats[0]?.entity;
          if (sword) await hold(bot, sword, active, true);
          bot.setControlState('sneak', false);
          lastSeen = Date.now();
          if (enemy && enemy.name !== 'creeper') await pursue(enemy);
        } else if (feetCell(bot).y < beforeY) {
          state.descentStuckSince = 0;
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
        const hugger = (airRaid || piglinSwarm) && sword && now >= state.ready && threats.find(t => !t.ranged && !t.creeper && !t.blocked && t.d <= 2.5);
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
        const site = airRaid && !warden && pillarSite(bot);
        if (site.cliff && !openingRaid && now >= relocateUntil) {
          const open = CARDINAL.map(dir => here.plus(dir)).filter(p => combatLanding(bot, p) &&
            !protectedAt(bot, p) && pillarHeight(bot, 8, p) >= 4).find(p => !pillarSite(bot, p).cliff);
          if (open) {
            relocateUntil = now + 3000;
            await bot.lookAt(open.offset(0.5, 1.62, 0.5), true);
            active.throwIfAborted();
            bot.setControlState('forward', true);
            const until = Date.now() + 380;
            while (!feetCell(bot).equals(open) && Date.now() < until) {
              await delay(30, null, { signal: active });
            }
            bot.clearControlStates();
            continue;
          }
        }
        const groundOnly = isInNether(bot) && !airRaid;
        const pillarTarget = warden ? heightLimit : groundOnly || piglinSwarm || step?.surround ? 3 : airRaid ? site.height : high ? heightLimit : 3;
        const base = state.sniping && state.perch ? state.columnBase : here;
        if (warden) state.sniping = true;
        const placed = await jumpStack(bot, active, () => needsLavaEscape(bot) ||
          scan().some(t => t.danger || (isBoss(t.entity) && t.entity.name !== 'warden') ||
            (t.entity.name === 'vex' && t.reachable) ||
            (t.spider && t.reachable && t.d < 3.5) || (t.brute && t.d < 2.8 && !t.belowPerch)),
        pillarTarget, antiBlast || step?.surround, step?.surround ? 2.5 : 3.2);
        const top = feetCell(bot);
        state.perch = top.y - base.y >= 1 && ownBlock(bot, bot.blockAt(top.minus(UP))) ? top : null;
        if (placed) state.buildAfter = Date.now() + (warden ? 0 : state.perch ? (airRaid ? 750 : 6000) : 250);
        else if (!state.perch && bot.entity.onGround && !needsLavaEscape(bot)) await sprintAway(bot, threats, active);
        state.sniping = Boolean(warden && state.perch);
        state.columnBase = base;
        lastReductionAt = Date.now();
        state.perchCells = state.perch ? [state.perch] : [];
        state.returning = false;
        if (state.perch && airRaid && !warden && !needsLavaEscape(bot)) {
          lastClearGhastAt = Date.now();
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
        if (await hold(bot, bow, active, true)) {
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
          const crossbow = bow.name === 'crossbow';
          const quick = crossbow && normalizeItemEnchants(bow, bot.registry).find(e => e.name === 'quick_charge')?.lvl;
          const drawMs = crossbow ? Math.max(250, 1250 - 250 * (quick || 0)) + 50 : 1000;
          if (crossbow && loadedCrossbow(bot.heldItem)) {
            if (using) release(true);
            bot.activateItem();
            bot.deactivateItem();
            shots++;
            lastShotAt = now;
            const info = crystals.get(target.entity);
            if (info) info.shots++;
          } else if (!using) {
            bot.activateItem();
            using = { action, since: Date.now() };
          } else if (now - using.since >= drawMs) {
            release(true);
            if (crossbow) {
              // Loading and firing are two separate uses in Java Edition.
              await delay(80, null, { signal: active });
              continue;
            }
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
          const holdingSword = bot.heldItem === sword ||
            (sword.slot != null && bot.heldItem?.slot === sword.slot && gear(bot.heldItem) === gear(sword));
          if (!holdingSword) {
            if (await hold(bot, sword, active, true) && !cornered && !counter) state.ready = Date.now() + SWORD_COOLDOWN_MS;
          }
          const close = !target.blocked && meleeReach(bot, enemy);
          const crowd = threats.filter(t => !t.creeper && t.d <= 4.5).length >= 2;
          if (close || elevated) {
            stopChase();
            if (!breakout) bot.clearControlStates();
            if (elevated) bot.setControlState('sneak', true);
            if (!elevated && boss && !dragon && close && bot.entity.onGround && state.ready - now > 300 && heightLimit >= 3) {
              bot.setControlState('jump', true);
            } else if (!breakout && counter && state.ready - now > 160) {
              if (!await sprintAway(bot, threats, active)) await moveOutOfHazard(bot, target, active, true);
            } else if (!breakout && !counter && !boss && !cornered && !elevated && state.ready - now > 140 && target.d < 2.8) {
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
              const sweeping = !breakout && crowd && ((elevated && target.spider) || counter);
              if (!needsLavaEscape(bot) && (!sweeping || settled) &&
                  (breakout || boss || cornered || !crowd || settled || now - state.ready > 180) &&
                  alive(target.entity) && meleeReach(bot, enemy)) {
                if (!breakout && !counter && !boss && !cornered && (!crowd || allyNear) && !elevated && safeCombatLane(bot, enemy.position.minus(bot.entity.position))) {
                  bot.setControlState('forward', true);
                  bot.setControlState('sprint', true);
                }
                bot.attack(enemy);
                hits++;
                lastHitAt = Date.now();
                state.ready = lastHitAt + (sword.name === 'mace' ? 1670 :
                  sword.name === 'trident' || sword.name.endsWith('_axe') ? 1000 : SWORD_COOLDOWN_MS);
              }
            }
            // Restore the running direction immediately after looking at the
            // sword target. A sprint hit does not require a stationary sweep.
            if (breakout) {
              const surround = threats.filter(t => !t.ranged && !t.creeper && !t.blocked && t.d <= 3.5).length >= 3;
              if (!await sprintAway(bot, threats, active, surround)) await moveOutOfHazard(bot, target, active, true);
            }
          } else if (dragon) {
            const outer = radiusFromAltar(feet) > 8;
            const flank = outer ? null : dragonFlank(bot, enemy);
            const altarGround = outer ? groundBelow(bot, new Vec3(0, 82, 0), 32) : null;
            const altarY = altarGround ? altarGround.y : Math.max(feet.y + 1, Math.floor((enemy?.position?.y ?? feet.y + 4) - 3));
            const goal = flank?.offset(0.5, 0, 0.5) ?? new Vec3(0.5, altarY, 0.5);
            const dir = new Vec3(goal.x - feet.x, 0, goal.z - feet.z).normalize();
            const clouds = Object.values(bot.entities).filter(e => e.name === 'area_effect_cloud' && e.position && e.isValid !== false);
            const stride = escapeStride(bot, dir, clouds, false);
            // A second rise can hide the altar and shorten the sampled
            // lane. Commit to the first safe step, then rescan on landing.
            const uphill = Boolean(stride && stride.point.y > feet.y && stride.step >= 2);
            if (now >= manualSteerUntil && (uphill || stride?.step === 6)) {
              stopChase(true);
              await bot.lookAt(new Vec3(goal.x, feet.y + 1.62, goal.z), true);
              active.throwIfAborted();
              for (const key of ['back', 'left', 'right', 'sneak']) bot.setControlState(key, false);
              bot.setControlState('forward', true);
              const jump = bot.entity.onGround && stride.point.y > feet.y;
              bot.setControlState('jump', jump);
              if (jump) state.escapeStep = { jump, until: Date.now() + JUMP_HOLD_MS };
            } else await pursue(outer ? 'perched-altar' : goal.toString(), { position: goal });
            bot.setControlState('sprint', true);
          } else {
            await pursue(enemy);
            active.throwIfAborted();
            if (archersLeft || relocateRaid) bot.setControlState('sprint', true);
          }
        }
      }
      if (elevated && state.perch && !['descend', 'peek', 'approach', 'reacquire'].includes(action)) {
        bot.setControlState('sneak', true);
        if (!bot.entity.onGround) await centerPerch(bot, state, active);
      }
      await delay(60, null, { signal: active });
    }
    if (!active.aborted && bot.health > 0 && state.placedByBot.size > 0 && bot.entity?.onGround && !state.perch) {
      const exitFeet = feetCell(bot);
      const dirs = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
      if (dirs.every(dir => !walkable(bot, exitFeet.plus(dir)))) {
        for (const dir of dirs) {
          const out = exitFeet.plus(dir);
          const floor = bot.blockAt(out.minus(UP));
          if (floor?.boundingBox !== 'block' || /magma|fire|lava|cactus|powder_snow|wither_rose/.test(floor.name)) continue;
          const lowBlk = bot.blockAt(out);
          const highBlk = bot.blockAt(out.plus(UP));
          const lowOwn = ownBlock(bot, lowBlk);
          const highOwn = ownBlock(bot, highBlk);
          if (!lowOwn && !highOwn) continue;
          if (!lowOwn && lowBlk?.boundingBox === 'block') continue;
          if (!highOwn && highBlk?.boundingBox === 'block') continue;
          if (lowOwn) await digCombatBlock(bot, lowBlk, active, 'own');
          if (highOwn) await digCombatBlock(bot, highBlk, active, 'own');
          if (walkable(bot, out)) break;
        }
      }
    }
    return { ok: Boolean(lastSeen), reason: lastSeen ? undefined : 'no_hostiles', shots, hits };
  } finally {
    state.active = false;
    bot.removeListener?.('blockUpdate', invalidate);
    if (bot.health <= 0) perBot.delete(bot);
    clearInterval(fence);
    active.removeEventListener('abort', reset);
    if (!active.aborted) reset();
    await stowShield(bot);
    if (auto) bot.autoEat.enableAuto();
  }
}
