import { selectRelevant121Suggestions } from './guide121.js';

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

function scanEnvironment(bot, force = false, baseState = null) {
  const now = Date.now();
  if (!force && now - lastEnvScanAt < 10000) return cachedEnv;
  lastEnvScanAt = now;

  try {
    const reg = bot.registry?.blocksByName;
    if (!reg) return cachedEnv;

    const logIds = LOG_NAMES.map((n) => reg[n]?.id).filter((id) => id !== undefined);
    const chestIds = ['chest', 'barrel'].map((n) => reg[n]?.id).filter((id) => id !== undefined);
    const furnaceIds = ['furnace', 'blast_furnace', 'smoker'].map((n) => reg[n]?.id).filter((id) => id !== undefined);

    const nearestLog = logIds.length ? bot.findBlock({ matching: logIds, maxDistance: 56 }) : null;
    const nearestWater = reg.water ? bot.findBlock({ matching: reg.water.id, maxDistance: 28 }) : null;
    const nearestFurnace = furnaceIds.length ? bot.findBlock({ matching: furnaceIds, maxDistance: 24 }) : null;
    const nearestTable = reg.crafting_table ? bot.findBlock({ matching: reg.crafting_table.id, maxDistance: 24 }) : null;
    const nearestBed = bot.findBlock({ matching: (b) => b.name.endsWith('_bed'), maxDistance: 20 });

    const chestPositions = chestIds.length
      ? bot.findBlocks({ matching: chestIds, maxDistance: 24, count: 8 })
      : [];
    if (baseState && chestPositions.length) {
      for (const cp of chestPositions) {
        baseState.upsertSharedChest(cp);
      }
    }

    const foundOres = [];
    for (const ore of ORE_NAMES) {
      const id = reg[ore]?.id;
      if (id !== undefined && bot.findBlock({ matching: id, maxDistance: 24 })) {
        foundOres.push(ore);
      }
    }

    cachedEnv = {
      hasLogs: Boolean(nearestLog),
      nearestLogDist: nearestLog && bot.entity?.position
        ? Math.round(nearestLog.position.distanceTo(bot.entity.position))
        : null,
      hasWater: Boolean(nearestWater),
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

export function buildWorldSnapshot(
  bot,
  { includeEnv = false, ownerUsername = '', baseState = null, ownerOnline = true } = {}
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
      type: e.name || e.username || e.type,
      kind: e.type,
      dist: Number(e.position.distanceTo(pos).toFixed(1)),
    }))
    .sort((a, b) => a.dist - b.dist)
    .slice(0, 8);

  let ownerDist = null;
  if (pos && ownerOnline) {
    const ownerPlayer = ownerUsername
      ? bot.players?.[ownerUsername]
      : Object.values(bot.players ?? {}).find((p) => p.username !== bot.username);
    if (ownerPlayer?.entity?.position) {
      ownerDist = Number(ownerPlayer.entity.position.distanceTo(pos).toFixed(1));
    }
  }

  // 判定陪伴状态：在玩家身边 / 玩家去远方挖矿探险我在家看家干活 / 玩家离线我在家留守
  let companionMode = 'by_player';
  if (!ownerOnline) {
    companionMode = 'owner_offline_chore';
  } else if (ownerDist === null || ownerDist > 48) {
    companionMode = 'home_keeping';
  }

  const snap = {
    pos: pos ? [Math.round(pos.x), Math.round(pos.y), Math.round(pos.z)] : null,
    hp: Math.round(bot.health ?? 0),
    food: Math.round(bot.food ?? 0),
    time: bot.time?.isDay ? 'day' : 'night',
    held: bot.heldItem?.name ?? 'empty',
    freeSlots,
    ownerOnline,
    ownerDist,
    companionMode,
    inv: invSummary,
    nearby: nearbyEntities,
  };

  if (includeEnv) {
    snap.env = scanEnvironment(bot, true, baseState);
    if (baseState) {
      const home = baseState.getHome();
      const nearHome = Boolean(
        home && pos && Math.hypot(pos.x - home.x, pos.z - home.z) <= 40
      );
      const chestItems = baseState.getAggregatedChestItems();
      // 只给模型最关键的前 12 类共享箱子库存，保持上下文精简
      const topChestItems = Object.fromEntries(
        Object.entries(chestItems).sort((a, b) => b[1] - a[1]).slice(0, 12)
      );
      snap.base = {
        home: home ? [home.x, home.y, home.z] : null,
        nearHome,
        sharedChests: baseState.getSharedChests().length,
        sharedChestItems: topChestItems,
      };
      snap.guide121 = selectRelevant121Suggestions({
        botInv: invSummary,
        chestInv: chestItems,
        introducedIds: baseState.getIntroducedTips(),
      });
    }
  }

  return snap;
}
