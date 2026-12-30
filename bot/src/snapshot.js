import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { resolvePlayerTarget } from './playerTarget.js';
import { selectRelevant121Suggestions } from './guide121.js';
import { isExposedToAir, isHostileThreatEntity } from './macros.js';
import { CROP_CONFIG, getCropAge } from './chores.js';
import { extractChestBlockOpts, sharedContainerIds } from './baseState.js';
import { computeFreePlayQuota } from './freePlay.js';

const require = createRequire(import.meta.url);
let RaycastIterator = null, OctahedronIterator = null;
try {
  ({ RaycastIterator, OctahedronIterator } = require('prismarine-world').iterators);
} catch {
  RaycastIterator = null;
}

const LOG_NAMES = [
  'oak_log',
  'birch_log',
  'spruce_log',
  'jungle_log',
  'acacia_log',
  'dark_oak_log',
  'cherry_log',
  'mangrove_log',
  'pale_oak_log',
];

const ORE_NAMES = ['coal_ore', 'iron_ore', 'copper_ore', 'deepslate_coal_ore', 'deepslate_iron_ore'];

let lastEnvScanAt = 0;
let lastEnvBot = null;
let lastEnvDim = null;
let lastEnvPos = null;
let lastWideLogScanAt = 0;
let lastWideLogScanPos = null;
let cachedWideLogPos = null;
let cachedEnv = {
  hasLogs: false,
  nearestLogDist: null,
  hasWater: false,
  hasChest: false,
  hasFurnace: false,
  hasTable: false,
  hasBed: false,
  hasOres: [],
};

let cachedBedIds = null;
let cachedOreIds = null;
let cachedOreIdToName = null;

function getBedBlockIds(reg) {
  if (cachedBedIds) return cachedBedIds;
  cachedBedIds = Object.values(reg)
    .filter((b) => b && typeof b.name === 'string' && b.name.endsWith('_bed') && Number.isInteger(b.id))
    .map((b) => b.id);
  return cachedBedIds;
}

function getOreLookup(reg) {
  if (cachedOreIds && cachedOreIdToName) return { ids: cachedOreIds, idToName: cachedOreIdToName };
  cachedOreIds = [];
  cachedOreIdToName = new Map();
  for (const ore of ORE_NAMES) {
    const id = reg[ore]?.id;
    if (Number.isInteger(id)) {
      cachedOreIds.push(id);
      cachedOreIdToName.set(id, ore);
    }
  }
  return { ids: cachedOreIds, idToName: cachedOreIdToName };
}

// 只优化快照中的整型 ID 查询。保持 Mineflayer 的八面体顺序、同层收尾、
// 方块遍历顺序及距离排序，否则 count 截断时可能改变最后一块矿或最近原木。
// 绝不写入共享区段的 palette。动态谓词和未知数据布局交还原生查询。
export function findEnvironmentBlocks(bot, options) {
  const { matching, maxDistance, count = 1 } = options;
  const states = bot.registry?.blocksByStateId;
  const ids = Array.isArray(matching) ? matching : [matching];
  const native = () => bot.findBlocks(options);
  if (!OctahedronIterator || !states || !bot.world?.getColumn || !bot.game?.height ||
      options.useExtraInfo || !ids.every(Number.isInteger)) return native();

  const point = bot.entity.position.floored();
  const start = new Vec3(point.x >> 4, point.y >> 4, point.z >> 4);
  const iterator = new OctahedronIterator(start, Math.ceil((maxDistance + 8) / 16));
  const matches = state => ids.includes(states[state]?.id);
  const seen = new Set();
  const result = [];
  let layer = 0;
  for (let pos = start; pos; pos = iterator.next()) {
    const key = pos.toString();
    const index = pos.y - (bot.game.minY >> 4);
    if (!seen.has(key) && index >= 0 && index < (bot.game.height >> 4)) {
      seen.add(key);
      const column = bot.world.getColumn(pos.x, pos.z);
      if (column && !column.sections) return native();
      const section = column?.sections[index];
      if (section) {
        const single = section.data?.value;
        // 单值区段没有 palette，尤其是整段空气。唯一状态不匹配就省掉 4096 次读取。
        const uniform = Number.isInteger(single);
        if (uniform && !states[single]) return native();
        if (uniform ? matches(single) : !section.palette || section.palette.some(matches)) {
          if (!uniform && typeof section.get !== 'function') return native();
          const local = new Vec3(0, 0, 0);
          const origin = pos.scaled(16);
          for (local.x = 0; local.x < 16; local.x++) {
            for (local.y = 0; local.y < 16; local.y++) {
              for (local.z = 0; local.z < 16; local.z++) {
                if (!uniform && !matches(section.get(local))) continue;
                const block = origin.plus(local);
                if (block.distanceTo(point) <= maxDistance) result.push(block);
              }
            }
          }
        }
      }
    }
    if (layer !== iterator.apothem && result.length >= count) break;
    layer = iterator.apothem;
  }
  result.sort((a, b) => a.distanceTo(point) - b.distanceTo(point));
  return result.slice(0, count);
}

function nearestEnvironmentBlock(bot, options) {
  if (!bot.world?.getColumn || !bot.registry?.blocksByStateId) return bot.findBlock(options);
  const [position] = findEnvironmentBlocks(bot, options);
  return position ? bot.blockAt(position) : null;
}

function scanEnvironment(bot, force = false, baseState = null, millenaireBuilder = null) {
  const now = Date.now();
  const curPos = bot.entity?.position || null;
  const curDim = bot.game?.dimension || null;
  const botChanged = bot !== lastEnvBot;
  const dimChanged = curDim !== lastEnvDim;
  const jumpedFar = Boolean(curPos && lastEnvPos && curPos.distanceTo(lastEnvPos) > 16);
  if (botChanged || dimChanged || jumpedFar) {
    force = true;
    lastEnvScanAt = 0;
    lastWideLogScanAt = 0;
    lastWideLogScanPos = null;
    cachedWideLogPos = null;
    if (botChanged) {
      cachedBedIds = null;
      cachedOreIds = null;
      cachedOreIdToName = null;
    }
  }
  if (!force && now - lastEnvScanAt < 10000) return cachedEnv;
  lastEnvScanAt = now;
  lastEnvBot = bot;
  lastEnvDim = curDim;
  lastEnvPos = curPos ? curPos.clone() : null;

  try {
    const reg = bot.registry?.blocksByName;
    if (!reg) return cachedEnv;

    const logIds = LOG_NAMES.map((n) => reg[n]?.id).filter((id) => id !== undefined);
    const chestIds = sharedContainerIds(bot);
    const furnaceIds = ['furnace', 'blast_furnace', 'smoker'].map((n) => reg[n]?.id).filter((id) => id !== undefined);

    const woodRadius = Math.max(24, Math.min(256, Number(process.env.WOOD_SEARCH_RADIUS || 128) || 128));
    const closeRadius = Math.min(48, woodRadius);
    const botPos = bot.entity?.position;
    let nearestLogPos = null;
    if (logIds.length) {
      const closeLog = nearestEnvironmentBlock(bot, { matching: logIds, maxDistance: closeRadius });
      if (closeLog) {
        nearestLogPos = closeLog.position;
        cachedWideLogPos = closeLog.position;
      } else if (woodRadius > closeRadius) {
        const movedFar = Boolean(
          botPos && (!lastWideLogScanPos || botPos.distanceTo(lastWideLogScanPos) > 20)
        );
        if (now - lastWideLogScanAt >= 25000 || movedFar) {
          lastWideLogScanAt = now;
          lastWideLogScanPos = botPos ? botPos.clone() : null;
          const wideMatches = findEnvironmentBlocks(bot, { matching: logIds, maxDistance: woodRadius, count: 1 });
          cachedWideLogPos = wideMatches.length ? wideMatches[0] : null;
        }
        if (cachedWideLogPos && (!botPos || cachedWideLogPos.distanceTo(botPos) <= woodRadius)) {
          const cachedBlk = bot.blockAt?.(cachedWideLogPos);
          if (cachedBlk && LOG_NAMES.includes(cachedBlk.name)) {
            nearestLogPos = cachedWideLogPos;
          } else {
            cachedWideLogPos = null;
          }
        }
      }
    }

    // 仅检测顶部为空气的露天水域，避免地下/室内积水或深水底层截断误导规划器
    let hasOpenWater = false;
    if (reg.water) {
      const waterPositions = findEnvironmentBlocks(bot, { matching: reg.water.id, maxDistance: 28, count: 256 });
      hasOpenWater = waterPositions.some((wp) => {
        const above = bot.blockAt(wp.offset(0, 1, 0));
        return Boolean(above && (above.name === 'air' || above.name === 'cave_air'));
      });
      if (!hasOpenWater && waterPositions.length >= 256) {
        const surfaceWater = bot.findBlocks({
          matching: (b) => b?.type === reg.water.id &&
            ['air', 'cave_air'].includes(bot.blockAt(b.position.offset(0, 1, 0))?.name),
          useExtraInfo: true,
          maxDistance: 28,
          count: 8,
        });
        hasOpenWater = surfaceWater.length > 0;
      }
    }

    // 统计 24 格内成熟农作物数量（与 runFarmingChore 判定一致），避免无成熟作物时反复规划 farm
    let matureCropCount = 0;
    let totalCropCount = 0;
    // 逐类保留原有 32 株上限，种类与成熟阶段由收获逻辑统一维护（含地狱疣）。
    for (const [name, rule] of Object.entries(CROP_CONFIG)) {
      const cid = reg[name]?.id;
      if (cid === undefined) continue;
      const cropPositions = findEnvironmentBlocks(bot, { matching: cid, maxDistance: 24, count: 32 });
      totalCropCount += cropPositions.length;
      for (const cp of cropPositions) {
        const blk = bot.blockAt(cp);
        if (getCropAge(blk) >= rule.maxAge) matureCropCount += 1;
      }
    }

    const nearestFurnace = furnaceIds.length ? nearestEnvironmentBlock(bot, { matching: furnaceIds, maxDistance: 24 }) : null;
    const nearestTable = reg.crafting_table ? nearestEnvironmentBlock(bot, { matching: reg.crafting_table.id, maxDistance: 24 }) : null;
    const bedIds = getBedBlockIds(reg);
    const nearestBed = bedIds.length ? nearestEnvironmentBlock(bot, { matching: bedIds, maxDistance: 20 }) : null;

    const sharedChestsEnabled = isSharedChestsEnabled(baseState);
    const chestPositions = chestIds.length
      ? findEnvironmentBlocks(bot, { matching: chestIds, maxDistance: 24, count: 8 })
      : [];
    if (baseState && chestPositions.length && sharedChestsEnabled) {
      for (const cp of chestPositions) {
        if (millenaireBuilder?.isTempChestPos?.(cp)) continue;
        baseState.upsertSharedChest(cp, null, extractChestBlockOpts(bot.blockAt?.(cp), curDim));
      }
    }

    // 合并所有目标矿石为单次整型 ID 扫描（替代 5 次独立 findBlocks），仅上报露天/洞壁暴露矿石
    const foundOresSet = new Set();
    const { ids: oreIds, idToName: oreIdToName } = getOreLookup(reg);
    if (oreIds.length) {
      const positions = findEnvironmentBlocks(bot, { matching: oreIds, maxDistance: 24, count: 48 });
      for (const p of positions) {
        if (botPos && Math.abs(p.y - botPos.y) > 10) continue;
        const blk = bot.blockAt(p);
        const oreName = blk ? (oreIdToName.get(blk.type) || blk.name) : null;
        if (!oreName || foundOresSet.has(oreName)) continue;
        if (isExposedToAir(bot, p)) {
          foundOresSet.add(oreName);
          if (foundOresSet.size >= oreIds.length) break;
        }
      }
    }
    const foundOres = [...foundOresSet];

    cachedEnv = {
      hasLogs: Boolean(nearestLogPos),
      nearestLogDist: nearestLogPos && botPos
        ? Math.round(nearestLogPos.distanceTo(botPos))
        : null,
      hasWater: hasOpenWater,
      hasOpenWater,
      matureCropCount,
      totalCropCount,
      hasMatureCrops: matureCropCount > 0,
      hasChest: chestPositions.length > 0,
      hasFurnace: Boolean(nearestFurnace),
      hasTable: Boolean(nearestTable),
      hasBed: Boolean(nearestBed),
      hasOres: foundOres,
    };
  } catch {
    // ignore scan edge errors
  }
  return cachedEnv;
}

/**
 * 基于主人眼睛位置与 yaw/pitch 做最远 32 格射线探测（yaw=0 朝 -Z）。
 * 直接使用 bot.world.raycast + RaycastIterator 规避 mineflayer blockAtEntityCursor 对 0 弧度的判空缺陷。
 */
function computePlayerLookingAt(bot, ownerEnt, maxRange = 32) {
  if (!ownerEnt?.position || !bot?.world?.raycast) return null;

  try {
    const eyeHeight = Number.isFinite(ownerEnt.eyeHeight)
      ? ownerEnt.eyeHeight
      : (ownerEnt.crouching ? 1.27 : 1.62);
    const eyePos = ownerEnt.position.offset(0, eyeHeight, 0);
    const yaw = Number(ownerEnt.yaw) || 0;
    const pitch = Number(ownerEnt.pitch) || 0;
    const dir = new Vec3(
      -Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      -Math.cos(yaw) * Math.cos(pitch)
    ).normalize();

    const hitBlock = bot.world.raycast(eyePos, dir, maxRange);
    const blockDist = hitBlock?.intersect
      ? eyePos.distanceTo(hitBlock.intersect)
      : (hitBlock?.position ? eyePos.distanceTo(hitBlock.position.offset(0.5, 0.5, 0.5)) : maxRange);

    const entityLimit = hitBlock ? Math.min(maxRange, blockDist + 0.1) : maxRange;
    let hitEntity = null;
    let hitEntityDist = entityLimit;

    if (RaycastIterator) {
      const iter = new RaycastIterator(eyePos, dir, entityLimit);
      for (const e of Object.values(bot.entities ?? {})) {
        if (!e || e === ownerEnt || !e.position) continue;
        const rawName = String(e.name || e.username || e.displayName || '').toLowerCase();
        if (!rawName || rawName === 'item' || rawName === 'experience_orb' || rawName === 'xp_orb') continue;
        if (e.position.distanceTo(eyePos) > entityLimit + 2) continue;

        const halfW = (Number.isFinite(e.width) && e.width > 0 ? e.width : 0.6) / 2;
        const h = Number.isFinite(e.height) && e.height > 0 ? e.height : 1.8;
        const hit = iter.intersect([[-halfW, 0, -halfW, halfW, h, halfW]], e.position);
        if (hit) {
          const toEnt = e.position.offset(0, h * 0.5, 0).minus(eyePos);
          if (toEnt.dot(dir) > 0) {
            const d = eyePos.distanceTo(hit.pos);
            if (d < hitEntityDist) {
              hitEntityDist = d;
              hitEntity = e;
            }
          }
        }
      }
    }

    if (!hitBlock && !hitEntity) return null;

    const entityLabel = hitEntity
      ? String(hitEntity.username || hitEntity.name || hitEntity.displayName || hitEntity.type || 'entity')
      : null;

    const entityCloser = Boolean(hitEntity && (!hitBlock || hitEntityDist <= blockDist));
    const pos = entityCloser
      ? [Math.round(hitEntity.position.x), Math.round(hitEntity.position.y), Math.round(hitEntity.position.z)]
      : [hitBlock.position.x, hitBlock.position.y, hitBlock.position.z];

    const dist = entityCloser ? hitEntityDist : blockDist;

    return {
      block: hitBlock ? hitBlock.name : null,
      pos,
      entity: entityLabel,
      distance: Number(dist.toFixed(1)),
    };
  } catch {
    return null;
  }
}

function isSharedChestsEnabled(baseState) {
  if (typeof baseState?.isSharedChestsEnabled === 'function') {
    if (baseState.isSharedChestsEnabled() === false) return false;
  }
  const envVal = String(process.env.SHARED_CHESTS_ENABLED ?? '').trim().toLowerCase();
  if (envVal === 'false' || envVal === '0' || envVal === 'off' || envVal === 'no') {
    return false;
  }
  return true;
}

export function formatUnreachableTarget(item) {
  if (typeof item === 'string') {
    return item.trim().toLowerCase();
  }
  if (item && typeof item === 'object') {
    const rawTarget = String(item.target ?? item.name ?? item.key ?? '').trim().toLowerCase();
    if (!rawTarget) return '';
    const remSec = Number(item.remainingSec);
    if (Number.isFinite(remSec) && remSec > 0) {
      const dur = remSec >= 60 ? `${Math.round(remSec / 60)}m` : `${Math.round(remSec)}s`;
      return `${rawTarget}(${dur})`;
    }
    return rawTarget;
  }
  return '';
}

const lastOwnerPositions = new WeakMap();

function localOwnerActivity(bot, owner, look, dimension) {
  const held = owner.heldItem?.name || owner.equipment?.[0]?.name || 'air';
  const block = look?.block || '';
  const previous = lastOwnerPositions.get(owner);
  const moved = previous?.pos.distanceTo(owner.position) > 0.2 || owner.velocity?.norm?.() > 0.1;
  const movedAt = moved ? Date.now() : previous?.movedAt;
  lastOwnerPositions.set(owner, { pos: owner.position.clone(), movedAt });
  let activity = 'idle';
  if (held.endsWith('_axe') && /(_log|_stem|_hyphae|^bamboo)$/.test(block)) {
    activity = 'chopping_wood';
  } else if (held.endsWith('_pickaxe') && /(_ore|^ancient_debris|^raw_.+_block)$/.test(block)) {
    activity = 'mining_ore';
  } else if (held.endsWith('_pickaxe') && /^(stone|deepslate|netherrack|cobblestone|tuff|blackstone)$/.test(block)) {
    activity = 'digging_stone';
  } else if (held === 'fishing_rod') {
    activity = 'fishing';
  } else if (/(?:_sword|^bow|^crossbow)$/.test(held) && Object.values(bot.entities ?? {}).some(
    e => isHostileThreatEntity(e) && e.position.distanceTo(owner.position) <= 16
  )) {
    activity = 'fighting';
  } else if (Date.now() - movedAt < 3000) {
    activity = 'exploring';
  }
  return {
    online: true, name: owner.username, dimension, pos: owner.position.floored().toArray(),
    held, activity, recentBlock: block, activityAgeSec: 0,
  };
}

// 同一在线主人连续远离才累计时间。额度跨 Bot 重连保留，按实际探班时间滑动。
export function updateProactiveState(
  tracker,
  {
    ownerOnline,
    ownerDist,
    ownerActivity,
    ownerName,
    proactiveEnabled,
    freePlayEnabled = true,
    freePlayActive = false,
    freePlayConfig = {},
    dimension = 'overworld',
    time = 'day',
    nearHome = false,
  },
  now = Date.now()
) {
  const history = tracker.proactiveTpaHistory;
  while (history.length && now - history[0] >= 3600000) history.shift();
  if (tracker.ownerName !== ownerName) {
    tracker.ownerName = ownerName;
    tracker.awaySince = null;
  }
  if (!ownerOnline || (ownerDist !== null && ownerDist <= 48)) tracker.awaySince = null;
  else tracker.awaySince ??= now;
  const awayMs = now - (tracker.awaySince ?? now);
  const blockedReason = !proactiveEnabled ? 'quiet' : !ownerOnline ? 'offline'
    : history.length ? 'hourly_limit' : awayMs < 300000 ? 'not_away_5m'
    : ownerActivity?.safeGround === false ? 'unsafe_ground' : '';
  return {
    ownerAwayMinutes: Math.floor(awayMs / 6000) / 10,
    proactiveTpaQuota: {
      allowed: !blockedReason, usedLastHour: history.length, maxPerHour: 1,
      cooldownRemainingMin: history.length ? Math.ceil((history[0] + 3600000 - now) / 6000) / 10 : 0,
      blockedReason,
    },
    freePlayQuota: computeFreePlayQuota(
      tracker,
      {
        enabled: freePlayEnabled,
        proactiveEnabled,
        ownerOnline,
        dimension,
        time,
        nearHome,
        ownerDist,
        active: freePlayActive,
        cooldownMinutes: freePlayConfig?.cooldownMinutes,
        maxPerHour: freePlayConfig?.maxPerHour,
      },
      now
    ),
  };
}

export function buildWorldSnapshot(
  bot,
  {
    includeEnv = false, ownerUsername = '', viewerUsername = '', baseState = null, ownerOnline = true, millenaireBuilder = null,
    serverActivity = null, tracker = { proactiveTpaHistory: [] }, proactiveEnabled = true,
    freePlayEnabled = true, freePlayActive = false, freePlayConfig = {},
  } = {}
) {
  const pos = bot.entity?.position;
  const invItems = bot.inventory?.items() ?? [];
  const invSummary = {};
  for (const item of invItems) {
    invSummary[item.name] = (invSummary[item.name] || 0) + item.count;
  }

  const freeSlots = typeof bot.inventory?.emptySlotCount === 'function'
    ? bot.inventory.emptySlotCount()
    : Math.max(0, 36 - invItems.length);

  const nearbyEntities = Object.values(bot.entities ?? {})
    .filter((e) => e !== bot.entity && e.position && pos && e.position.distanceTo(pos) <= 16)
    .map((e) => ({
      type: e.username || e.name || e.type,
      kind: e.type,
      dist: Number(e.position.distanceTo(pos).toFixed(1)),
      dy: Number((e.position.y - pos.y).toFixed(1)),
    }))
    .sort((a, b) => a.dist - b.dist)
    .slice(0, 8);

  const dimension = String(bot.game?.dimension || 'overworld').replace(/^minecraft:/, '');
  const owner = resolvePlayerTarget(bot, ownerUsername);
  const sameDimension = !serverActivity?.dimension || serverActivity.dimension.replace(/^minecraft:/, '') === dimension;
  const ownerEntity = sameDimension && pos ? owner.entity : null;
  let ownerDist = ownerEntity ? Number(ownerEntity.position.distanceTo(pos).toFixed(1)) : null;
  if (ownerEntity && serverActivity?.online === false) serverActivity = null;
  ownerOnline = serverActivity?.online ?? (ownerOnline || Boolean(ownerEntity));
  if (sameDimension && ownerOnline && pos && !ownerEntity && Array.isArray(serverActivity?.pos)) {
    ownerDist = Number(pos.distanceTo(new Vec3(...serverActivity.pos)).toFixed(1));
  }
  const viewerEntity = viewerUsername && String(viewerUsername).toLowerCase() !== String(owner.name || ownerUsername || '').toLowerCase()
    ? resolvePlayerTarget(bot, viewerUsername).entity
    : ownerEntity;
  const playerLookingAt = (viewerEntity || ownerEntity) ? computePlayerLookingAt(bot, viewerEntity || ownerEntity, 32) : null;
  const ownerActivity = serverActivity ?? (ownerEntity && ownerDist <= 64
    ? localOwnerActivity(bot, ownerEntity, viewerEntity === ownerEntity ? playerLookingAt : computePlayerLookingAt(bot, ownerEntity, 32), dimension) : null);
  const homeForQuota = baseState?.getHome?.() || null;
  const homeDimMatches = !homeForQuota?.dimension || String(homeForQuota.dimension).replace(/^minecraft:/, '') === dimension;
  const nearHomeForQuota = Boolean(
    homeForQuota && pos && homeDimMatches && Math.hypot(pos.x - homeForQuota.x, pos.z - homeForQuota.z) <= 40
  );
  const proactiveState = updateProactiveState(tracker, {
    ownerOnline, ownerDist, ownerActivity, ownerName: ownerUsername, proactiveEnabled,
    freePlayEnabled, freePlayActive, freePlayConfig,
    dimension, time: bot.time?.isDay ? 'day' : 'night', nearHome: nearHomeForQuota,
  });

  // 判定陪伴状态：在玩家身边 / 玩家去远方挖矿探险我在家看家干活 / 玩家离线我在家留守
  let companionMode = 'by_player';
  if (!ownerOnline) {
    companionMode = 'owner_offline_chore';
  } else if (ownerDist === null || ownerDist > 48) {
    companionMode = 'home_keeping';
  }

  const snap = {
    pos: pos ? [Math.round(pos.x), Math.round(pos.y), Math.round(pos.z)] : null,
    dimension: bot.game?.dimension || 'overworld',
    hp: Math.round(bot.health ?? 0),
    food: Math.round(bot.food ?? 0),
    time: bot.time?.isDay ? 'day' : 'night',
    held: bot.heldItem?.name ?? 'empty',
    freeSlots,
    ownerOnline,
    ownerName: owner.name,
    ownerDist,
    ownerActivity,
    proactiveState,
    playerLookingAt,
    companionMode,
    inv: invSummary,
    nearby: nearbyEntities,
  };

  const unreachableSet = new Set();
  const unreachableMap = bot?._unreachableMineTargets;
  if (unreachableMap instanceof Map && unreachableMap.size > 0) {
    const now = Date.now();
    const curDim = bot.game?.dimension || null;
    for (const [targetKey, info] of unreachableMap.entries()) {
      const expired = !info || now - (info.ts || 0) > 15 * 60 * 1000;
      const dimChanged = Boolean(info?.dim && curDim && info.dim !== curDim);
      const movedFar = Boolean(pos && info?.pos && pos.distanceTo(info.pos) > 48);
      if (expired || dimChanged || movedFar) {
        unreachableMap.delete(targetKey);
      } else {
        const remainingSec = Math.max(0, Math.round((15 * 60 * 1000 - (now - (info.ts || 0))) / 1000));
        const formatted = formatUnreachableTarget(
          typeof targetKey === 'object' ? targetKey : { target: targetKey, remainingSec }
        );
        if (formatted) unreachableSet.add(formatted);
      }
    }
  }

  if (includeEnv) {
    snap.env = scanEnvironment(bot, false, baseState, millenaireBuilder);
    if (snap.env?.hasLogs === false) {
      unreachableSet.add('log');
    }
    if (baseState) {
      const sharedChestsEnabled = isSharedChestsEnabled(baseState);
      const home = baseState.getHome();
      const homeDimOk = !home?.dimension || String(home.dimension).replace(/^minecraft:/, '') === dimension;
      const nearHome = Boolean(
        home && pos && homeDimOk && Math.hypot(pos.x - home.x, pos.z - home.z) <= 40
      );
      const chestItems = sharedChestsEnabled ? baseState.getAggregatedChestItems() : {};
      // 优先保留核心合成/烧炼原料（防止圆石/泥土把铁锭、皮革、燧石、铜锭挤出快照），最多给主脑 24 类
      const chestCraftPriority = (name) => {
        if (/^(?:diamond|netherite_ingot|iron_ingot|gold_ingot|copper_ingot|raw_iron|raw_gold|raw_copper|coal|charcoal|redstone|lapis_lazuli|emerald|amethyst_shard)$/.test(name)) return 3;
        if (/^(?:leather|string|flint|feather|paper|bookshelf|smooth_stone|stone|cobblestone|stick|glass|clay_ball|wheat|sugar_cane)$/.test(name) || name.endsWith('_log') || name.endsWith('_planks')) return 2;
        return 1;
      };
      const topChestItems = Object.fromEntries(
        Object.entries(chestItems)
          .sort((a, b) => (chestCraftPriority(b[0]) - chestCraftPriority(a[0])) || (b[1] - a[1]))
          .slice(0, 24)
      );
      snap.base = {
        home: home ? [home.x, home.y, home.z] : null,
        nearHome,
        sharedChests: sharedChestsEnabled ? baseState.getSharedChests().length : 0,
        sharedChestItems: topChestItems,
        ...(sharedChestsEnabled ? {} : { sharedChestsEnabled: false }),
      };
      snap.guide121 = selectRelevant121Suggestions({
        botInv: invSummary,
        chestInv: chestItems,
        introducedIds: baseState.getIntroducedTips(),
      });
    }
  }

  if (unreachableSet.size > 0) {
    snap.unreachableTargets = [...unreachableSet];
  }

  return snap;
}
