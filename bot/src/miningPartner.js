import { resolvePlayerTarget } from './playerTarget.js';
import minecraftData from 'minecraft-data';
import { safeCraft } from './safeCraft.js';
import { Vec3 } from 'vec3';
import pathfinder from 'mineflayer-pathfinder';
import { isSpawner, protectSpawners, outsideOwnerFence, requestReunion, placeSurvivalBlock } from './companionSafety.js';
import {
  isFollowActive, stopFollowMacro, nearbyThreats, defendNearbyHostiles, gotoWithAbort,
  selectBestToolForBlock, isExposedToAir, hasAdjacentHazard, sleepWithAbort,
  isMillenaireCustomNoteBlock,
} from './macros.js';

const { goals } = pathfinder;

const TORCH_BLOCK_NAMES = new Set([
  'torch',
  'wall_torch',
  'soul_torch',
  'soul_wall_torch',
  'redstone_torch',
  'redstone_wall_torch',
]);

const AIR_LIKE = new Set(['air', 'cave_air', 'void_air', 'short_grass', 'tall_grass', 'fern']);

function isInteractiveSupportBlock(blockOrName) {
  if (blockOrName && typeof blockOrName === 'object' && isMillenaireCustomNoteBlock(blockOrName)) {
    return false;
  }
  const n = String(typeof blockOrName === 'object' ? blockOrName?.name : blockOrName || '').toLowerCase();
  if (!n) return true;
  if (
    n.includes('chest') ||
    n.includes('furnace') ||
    n.includes('shulker_box') ||
    n.endsWith('_door') ||
    n.endsWith('_trapdoor') ||
    n.endsWith('_gate') ||
    n.endsWith('_button') ||
    n.endsWith('_bed') ||
    n.includes('anvil') ||
    n.includes('sign')
  ) {
    return true;
  }
  return (
    n === 'barrel' ||
    n === 'crafting_table' ||
    n === 'smoker' ||
    n === 'hopper' ||
    n === 'dropper' ||
    n === 'dispenser' ||
    n === 'brewing_stand' ||
    n === 'enchanting_table' ||
    n === 'grindstone' ||
    n === 'stonecutter' ||
    n === 'loom' ||
    n === 'cartography_table' ||
    n === 'smithing_table' ||
    n === 'lever' ||
    n === 'note_block' ||
    n === 'jukebox' ||
    n === 'bell' ||
    n === 'campfire' ||
    n === 'soul_campfire'
  );
}

function getLightLevels(bot, pos) {
  const blk = bot.blockAt(pos);
  const skyLight =
    typeof blk?.skyLight === 'number'
      ? blk.skyLight
      : (bot.world?.getSkyLight?.(pos) ?? 15);
  const blockLight =
    typeof blk?.light === 'number'
      ? blk.light
      : (bot.world?.getBlockLight?.(pos) ?? 15);
  return { skyLight, blockLight };
}

function findTorchPlacementSpot(bot, feet) {
  const floorOffsets = [
    [0, 0, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
    [0, 0, -1],
    [1, 0, 1],
    [-1, 0, -1],
  ];
  for (const [dx, dy, dz] of floorOffsets) {
    const pos = feet.offset(dx, dy, dz);
    const space = bot.blockAt(pos);
    const below = bot.blockAt(pos.offset(0, -1, 0));
    if (
      space &&
      AIR_LIKE.has(space.name) &&
      below &&
      below.boundingBox === 'block' &&
      !TORCH_BLOCK_NAMES.has(below.name) &&
      !isInteractiveSupportBlock(below)
    ) {
      return { support: below, face: new Vec3(0, 1, 0) };
    }
  }

  // 退路：尝试墙插火把（在头顶高度侧墙）
  const wallDirs = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  for (const [dx, dy, dz] of wallDirs) {
    const space = bot.blockAt(feet.offset(0, 1, 0));
    const wall = bot.blockAt(feet.offset(dx, 1 + dy, dz));
    if (space && AIR_LIKE.has(space.name) && wall && wall.boundingBox === 'block' && !isInteractiveSupportBlock(wall)) {
      return { support: wall, face: new Vec3(-dx, 0, -dz) };
    }
  }
  return null;
}

async function ensureTorchItemInInventory(bot) {
  const existing = bot.inventory?.items?.().find((i) => i.name === 'torch');
  if (existing) return existing;

  // 若背包里正好有煤炭/木炭和木棍，直接手搓（不寻路离开主人）
  try {
    const mcData = minecraftData(bot.version);
    const torchDef = mcData.itemsByName.torch;
    if (torchDef && typeof bot.recipesFor === 'function') {
      const recipes = bot.recipesFor(torchDef.id, null, 1, null);
      if (recipes.length > 0) {
        await safeCraft(bot, recipes[0], 1, null);
        const crafted = bot.inventory?.items?.().find((i) => i.name === 'torch');
        if (crafted) return crafted;
      }
    }
  } catch {
    // ignore quick craft failure
  }

  return null;
}

function scanOwnerAheadDanger(bot, ownerEnt) {
  if (!ownerEnt?.position) return null;
  const ownerFeet = ownerEnt.position.floored();
  const vx = Number(ownerEnt.velocity?.x || 0);
  const vz = Number(ownerEnt.velocity?.z || 0);
  const speedSq = vx * vx + vz * vz;

  let dirX = 0;
  let dirZ = -1;
  if (speedSq > 0.0025) {
    const len = Math.hypot(vx, vz);
    dirX = vx / len;
    dirZ = vz / len;
  } else {
    const yaw = Number(ownerEnt.yaw || 0);
    dirX = -Math.sin(yaw);
    dirZ = -Math.cos(yaw);
  }

  const visitedCols = new Set();
  for (let dist = 1; dist <= 4; dist++) {
    const cx = Math.floor(ownerEnt.position.x + dirX * dist);
    const cz = Math.floor(ownerEnt.position.z + dirZ * dist);
    const colKey = `${cx},${cz}`;
    if (visitedCols.has(colKey)) continue;
    visitedCols.add(colKey);

    // 1. 扫描前向 4 格内是否有暴露岩浆
    for (let dy = -2; dy <= 1; dy++) {
      const checkPos = new Vec3(cx, ownerFeet.y + dy, cz);
      const blk = bot.blockAt(checkPos);
      if (blk && (blk.name === 'lava' || blk.name === 'flowing_lava')) {
        const above = bot.blockAt(checkPos.offset(0, 1, 0));
        if (!above || above.boundingBox === 'empty' || AIR_LIKE.has(above.name)) {
          return { kind: 'lava', pos: checkPos };
        }
      }
    }

    // 2. 扫描前向 4 格内是否有 >= 6 格的突然断崖深坑
    const headClear = bot.blockAt(new Vec3(cx, ownerFeet.y, cz));
    if (!headClear || headClear.boundingBox === 'empty' || AIR_LIKE.has(headClear.name)) {
      let airDrop = 0;
      for (let drop = 1; drop <= 8; drop++) {
        const below = bot.blockAt(new Vec3(cx, ownerFeet.y - drop, cz));
        if (!below || below.boundingBox === 'empty' || AIR_LIKE.has(below.name)) {
          airDrop += 1;
        } else {
          break;
        }
      }
      if (airDrop >= 6) {
        return { kind: 'pit', depth: airDrop, pos: new Vec3(cx, ownerFeet.y, cz) };
      }
    }
  }

  return null;
}

// 重生或重连会重新挂载定时器。同一断崖附近几格共用冷却，换维度独立判断。
export function createHazardCooldown() {
  let recent = [];
  return (danger, dimension, now) => {
    recent = recent.filter(entry => now - entry.time < 90000);
    if (recent.some(entry => entry.dimension === dimension && entry.kind === danger.kind &&
      (now - entry.time < 25000 || (danger.kind === 'pit' && entry.pos.distanceTo(danger.pos) <= 6)))) {
      return false;
    }
    recent.push({ kind: danger.kind, pos: danger.pos, dimension, time: now });
    return true;
  };
}

const ORES = new Set(['coal', 'iron', 'copper', 'gold', 'redstone', 'lapis', 'diamond', 'emerald']
  .flatMap(name => [name + '_ore', 'deepslate_' + name + '_ore']));
const UP = new Vec3(0, 1, 0);
const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];

function nearby(bot, names, radius, count) {
  const matching = [...names].map(n => bot.registry.blocksByName[n]?.id).filter(Number.isInteger);
  return matching.length ? bot.findBlocks({ matching, maxDistance: radius, count }) : [];
}

function safeOreTool(bot, block, owner) {
  if (!ORES.has(block?.name) || isSpawner(block) || !owner?.position) return null;
  const p = block.position;
  const feet = bot.entity.position.floored();
  const center = p.offset(0.5, 0.5, 0.5);
  const ahead = owner.position.offset(-Math.sin(owner.yaw || 0) * 1.6, 0, -Math.cos(owner.yaw || 0) * 1.6);
  if ((p.x === feet.x && p.z === feet.z && p.y < feet.y) ||
      center.distanceTo(owner.position) < 1.9 || center.distanceTo(ahead) < 1.55 ||
      bot._isProtectedBuildingBlock?.(p.x, p.y, p.z) || hasAdjacentHazard(bot, p) ||
      !isExposedToAir(bot, p) || !bot.canSeeBlock(block)) return null;
  const tool = selectBestToolForBlock(bot.inventory.items(), block.name, bot.registry);
  return tool && block.canHarvest(tool.type) ? tool : null;
}

async function approach(bot, block, signal) {
  const eye = bot.entity.position.offset(0, 1.62, 0);
  if (eye.distanceTo(block.position.offset(0.5, 0.5, 0.5)) <= 4 && bot.canSeeBlock(block)) return;
  const goal = new goals.GoalLookAtBlock(block.position, bot.world, { reach: 4 });
  await gotoWithAbort(bot, goal, { signal, allowParkour: false, timeoutMs: 4000, searchRadius: 16 });
}

async function mineVisibleOre(bot, p, name, signal) {
  const original = bot.blockAt(p);
  if (!ORES.has(original?.name)) return;
  await approach(bot, original, signal);
  signal.throwIfAborted();
  const tool = safeOreTool(bot, bot.blockAt(p), resolvePlayerTarget(bot, name).entity);
  if (!tool) return;
  await bot.equip(tool, 'hand');
  signal.throwIfAborted();
  await bot.lookAt(p.offset(0.5, 0.5, 0.5), true);
  signal.throwIfAborted();
  const fresh = bot.blockAt(p);
  if (fresh?.name !== original.name || !safeOreTool(bot, fresh, resolvePlayerTarget(bot, name).entity) ||
      !bot.canDigBlock(fresh) || !fresh.canHarvest(bot.heldItem?.type)) return;
  const cancel = () => bot.stopDigging();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await bot.dig(fresh, 'ignore');
  } finally {
    signal.removeEventListener('abort', cancel);
  }
  // Pick up the fresh drop using a non-digging path, never blind-walk over a ledge.
  await sleepWithAbort(250, signal);
  const drop = Object.values(bot.entities).find(e => e.name === 'item' && e.position?.distanceTo(p) <= 2);
  if (drop && drop.position.distanceTo(bot.entity.position) > 1.1) {
    const { x, y, z } = drop.position.floored();
    await gotoWithAbort(bot, new goals.GoalNear(x, y, z, 1), { signal, timeoutMs: 1800, allowParkour: false });
  }
}

function torchFaces(p) {
  return [
    { base: p, face: UP },
    ...SIDES.map(face => ({ base: p, face })),
    ...SIDES.map(side => ({ base: p.plus(side), face: UP })),
  ];
}

function lit(bot, p) {
  return torchFaces(p).some(({ base, face }) => ['torch', 'wall_torch'].includes(bot.blockAt(base.plus(face))?.name));
}

async function lightSpawner(bot, p, signal) {
  const cage = bot.blockAt(p);
  if (!isSpawner(cage)) return false;
  if (lit(bot, p)) return true;
  const torch = await ensureTorchItemInInventory(bot);
  signal.throwIfAborted();
  if (!torch) return false;
  await approach(bot, cage, signal);
  signal.throwIfAborted();
  await bot.equip(torch, 'hand');
  for (const { base, face } of torchFaces(p)) {
    signal.throwIfAborted();
    if (!isSpawner(bot.blockAt(p)) || bot.heldItem?.name !== 'torch') return false;
    if (lit(bot, p)) return true;
    const support = bot.blockAt(base);
    if (support?.boundingBox !== 'block' || !AIR_LIKE.has(bot.blockAt(base.plus(face))?.name)) continue;
    await placeSurvivalBlock(bot, support, face, signal);
    if (lit(bot, p)) return true;
  }
  return false;
}

// Fast watchdog stays live while the exclusive task awaits navigation, digging or combat.
// Work identity prevents a delayed completion from reviving a cancelled follow.
export function attachMiningPartner(bot, {
  getWork, isAvailable, runTask, resumeFollow, say, isEnabled = () => true,
  allowHazardWarning = createHazardCooldown(),
}) {
  protectSpawners(bot);
  let stopped = false, current = null, nextScan = 0, lastTorchAt = 0;
  const retry = new Map(), invited = new Map();
  const key = p => bot.game.dimension + ':' + p.toString();

  function caveJob(work, owner, now) {
    const feet = bot.entity.position.floored();
    const { blockLight } = getLightLevels(bot, feet);
    const danger = scanOwnerAheadDanger(bot, owner);
    if (danger && allowHazardWarning(danger, bot.game.dimension, now)) {
      say(danger.kind === 'lava' ? '主人小心！前面几步有岩浆，别往前冲喵~' :
        `主人小心脚下！前面有 ${danger.depth} 格多深的矿洞断崖喵~`);
    }
    for (const map of [retry, invited]) {
      for (const [k, until] of map) if (now >= until) map.delete(k);
    }
    for (const p of nearby(bot, ['spawner'], 12, 6)) {
      const id = key(p);
      if (retry.has(id) || (invited.has(id) && lit(bot, p))) continue;
      retry.set(id, now + 10000);
      return async signal => {
        if (!await lightSpawner(bot, p, signal)) return;
        signal.throwIfAborted();
        if (id !== key(p) || !isSpawner(bot.blockAt(p)) || invited.has(id)) return;
        if (say(`${work.actor}，发现刷怪笼，火把已点好！快来 ${bot.game.dimension} (${p.x}, ${p.y}, ${p.z}) 看看喵~`) !== false) {
          invited.set(id, Date.now() + 300000);
        }
      };
    }
    if (blockLight < 7 && now - lastTorchAt >= 12000 && !nearby(bot, TORCH_BLOCK_NAMES, 6, 1).length) {
      lastTorchAt = now;
      const spot = findTorchPlacementSpot(bot, feet);
      if (spot) return async signal => {
        const torch = await ensureTorchItemInInventory(bot);
        signal.throwIfAborted();
        if (!torch) return;
        await bot.equip(torch, 'hand');
        if (bot.heldItem?.name === 'torch') await placeSurvivalBlock(bot, spot.support, spot.face, signal);
      };
    }
    if (bot.inventory.emptySlotCount() < 1 || bot.health < 12 || !bot.entity.onGround) return;
    for (const p of nearby(bot, ORES, 7, 40)) {
      const id = key(p);
      if (retry.has(id) || !safeOreTool(bot, bot.blockAt(p), owner)) continue;
      retry.set(id, now + 8000);
      return signal => mineVisibleOre(bot, p, work.actor, signal);
    }
  }

  function tick(now = Date.now()) {
    const work = getWork();
    if (stopped || !work || !bot.entity?.position || bot.health <= 0 || bot.isSleeping ||
        (current && (current.work !== work || current.dimension !== bot.game.dimension))) {
      current?.controller.abort();
      return;
    }
    if (!current && !isAvailable()) return;
    const name = work.actor;
    const owner = resolvePlayerTarget(bot, name).entity;
    if (outsideOwnerFence(bot, name, owner)) {
      current?.controller.abort();
      if (isFollowActive(bot)) stopFollowMacro(bot);
      requestReunion(bot, name);
      return;
    }
    if (current?.combat) return;
    const pos = bot.entity.position;
    const cave = isEnabled() && (pos.y < 58 || getLightLevels(bot, pos.floored()).skyLight < 4);
    const range = work.mode === 'guard' || cave ? 20 : 16;
    const combat = nearbyThreats(bot, range, owner.position).length > 0;
    if (current) {
      if (combat || !isEnabled() || owner.position.distanceTo(bot.entity.position) > 12) current.controller.abort();
      return;
    }
    let job;
    if (combat) {
      job = signal => defendNearbyHostiles(bot, { maxRange: range, protectPlayer: name, signal });
    } else if (cave && now >= nextScan && !bot.targetDigBlock && !bot.autoEat?.isEating &&
               owner.position.distanceTo(bot.entity.position) <= 8) {
      nextScan = now + 1500;
      job = caveJob(work, owner, now);
    }
    if (!job) {
      if (!isFollowActive(bot)) resumeFollow(work);
      return;
    }
    const controller = new AbortController();
    current = { controller, combat, work, dimension: bot.game.dimension };
    void runTask(combat ? 'guard' : 'cave', async signal => {
      const active = AbortSignal.any([controller.signal, signal]);
      try {
        await job(active);
      } catch (err) {
        if (combat && !active.aborted) throw err;
        // Navigation and placement can fail as chunks or blocks change. Retry on the next scan.
      }
    }).finally(() => {
      current = null;
    });
  }

  const timer = setInterval(() => {
    try { tick(); } catch (err) { console.warn('[MiningPartner]', err.message); }
  }, 100);
  return { tick, stop() {
    stopped = true;
    clearInterval(timer);
    current?.controller.abort();
  } };
}
