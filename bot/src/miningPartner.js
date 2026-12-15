/**
 * 地下矿洞陪伴搭档模块：
 * - 每 2.5 秒巡检一次：仅在开启、处于跟随/护卫中、且位于地下（y < 58 或 skyLight < 4）时生效
 * - 自动插火把：脚下光照 < 7 且周围 6 格无火把、冷却 > 12s 时快速就地插火把（不打断跟随）
 * - 危险预警：前方 4 格内的露天岩浆或 >= 6 格深坑断崖，同类 25 秒、同处断崖 90 秒冷却
 */
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { isOpSelfKitEnabled, ensureCommandFeedbackDisabled } from './opKitManager.js';

const TORCH_BLOCK_NAMES = new Set([
  'torch',
  'wall_torch',
  'soul_torch',
  'soul_wall_torch',
  'redstone_torch',
  'redstone_wall_torch',
]);

const AIR_LIKE = new Set(['air', 'cave_air', 'void_air', 'short_grass', 'tall_grass', 'fern']);

function isInteractiveSupportBlock(name) {
  const n = String(name || '').toLowerCase();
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
      !isInteractiveSupportBlock(below.name)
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
    if (space && AIR_LIKE.has(space.name) && wall && wall.boundingBox === 'block' && !isInteractiveSupportBlock(wall.name)) {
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
        await bot.craft(recipes[0], 1, null);
        const crafted = bot.inventory?.items?.().find((i) => i.name === 'torch');
        if (crafted) return crafted;
      }
    }
  } catch {
    // ignore quick craft failure
  }

  // 若开启 OP_SELF_KIT，静默补充自用火把
  if (isOpSelfKitEnabled() && bot.username) {
    ensureCommandFeedbackDisabled(bot);
    bot.chat(
      `/minecraft:give ${bot.username} minecraft:torch[minecraft:enchantments={"minecraft:vanishing_curse":1},minecraft:custom_data={geminicat_personal:1b}] 16`
    );
    await sleep(220);
    return bot.inventory?.items?.().find((i) => i.name === 'torch') || null;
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

export function attachMiningPartner(
  bot,
  {
    isEnabled = () => true,
    isFollowing = () => false,
    allowHazardWarning = createHazardCooldown(),
    say = () => {},
    getOwnerEntity = () => null,
  } = {}
) {
  let stopped = false;
  let busy = false;
  let lastTorchAt = 0;

  const timer = setInterval(async () => {
    if (stopped || busy) return;
    if (!isEnabled?.() || !isFollowing?.()) return;
    const pos = bot?.entity?.position;
    if (!pos || (bot.health ?? 0) <= 0 || bot.isSleeping) return;
    if (bot.targetDigBlock || bot.pvp?.target) return;

    const feet = pos.floored();
    const { skyLight, blockLight } = getLightLevels(bot, feet);
    const isUnderground = pos.y < 58 || skyLight < 4;
    if (!isUnderground) return;

    const now = Date.now();
    busy = true;
    try {
      // 1. 岩浆和深坑分开计时，防止刚提醒过深坑就漏报岩浆。
      const danger = scanOwnerAheadDanger(bot, getOwnerEntity?.());
      if (danger && allowHazardWarning(danger, bot.game?.dimension, now)) {
        if (danger.kind === 'lava') {
          say?.('主人小心！前面几步有岩浆，别往前冲喵~');
        } else if (danger.kind === 'pit') {
          say?.(`主人小心脚下！前面有 ${danger.depth} 格多深的矿洞断崖喵~`);
        }
      }

      // 2. 黑暗区域自动补火把（光照 < 7，6 格内无火把，12s 冷却）
      if (blockLight < 7 && now - lastTorchAt >= 12000) {
        const reg = bot.registry?.blocksByName;
        const torchIds = reg
          ? [...TORCH_BLOCK_NAMES].map((n) => reg[n]?.id).filter((id) => Number.isInteger(id))
          : [];
        const nearbyTorch = bot.findBlock({
          matching: torchIds.length ? torchIds : (b) => TORCH_BLOCK_NAMES.has(b.name),
          maxDistance: 6,
        });
        if (!nearbyTorch) {
          const spot = findTorchPlacementSpot(bot, feet);
          if (spot) {
            const torchItem = await ensureTorchItemInInventory(bot);
            if (torchItem) {
              try {
                await bot.equip(torchItem, 'hand');
                await bot.placeBlock(spot.support, spot.face);
                lastTorchAt = Date.now();
              } catch {
                // 不打断跟随，放置失败静默跳过
              }
            }
          }
        }
      }
    } catch {
      // ignore transient mining partner scan error
    } finally {
      busy = false;
    }
  }, 2500);

  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  }

  return { stop };
}
