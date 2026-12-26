import { resolvePlayerTarget } from './playerTarget.js';

// Shared by the follow scheduler and standalone defend actions.
const lastRequests = new WeakMap();

const dimensionId = value => String(value).replace(/^minecraft:/, '');

export function outsideOwnerFence(bot, name, owner = name && resolvePlayerTarget(bot, name).entity) {
  if (!name || !bot.entity?.position) return false;
  return !owner?.position || owner.isValid === false ||
    (owner.dimension != null && bot.game?.dimension != null && dimensionId(owner.dimension) !== dimensionId(bot.game.dimension)) ||
    bot.entity.position.distanceTo(owner.position) > 128;
}

export function requestReunion(bot, name, now = Date.now()) {
  if (!name) return false;
  const hasPlayersMap = Boolean(bot.players && Object.keys(bot.players).length > 0);
  const resolved = resolvePlayerTarget(bot, name);
  if (hasPlayersMap && !resolved.online) return false;
  const canonical = resolved.name || name;
  const key = canonical.toLowerCase();
  const last = lastRequests.get(bot);
  if (last?.key === key && now - last.time < 15000) return false;
  lastRequests.set(bot, { name: canonical, key, time: now });
  bot.chat(`/tpa ${canonical}`);
  return true;
}

export function isSpawner(block) {
  return /^(?:minecraft:)?(?:trial_)?spawner$/.test(block?.name ?? block);
}

// Cover pathfinder and every direct dig, including stale blocks after an equip/turn.
const guarded = new WeakSet();
export function protectSpawners(bot) {
  if (!bot.dig || guarded.has(bot)) return;
  guarded.add(bot);
  const dig = bot.dig.bind(bot);
  bot.dig = async (block, ...args) => {
    if (isSpawner(block) || (block?.position && isSpawner(bot.blockAt(block.position)))) {
      throw new Error('protected_spawner');
    }
    return dig(block, ...args);
  };
  bot.on?.('blockUpdate', (_, block) => {
    if (isSpawner(block) && bot.targetDigBlock?.position.equals(block.position)) bot.stopDigging();
  });
}

// Mineflayer can wait five seconds for a denied placement. Never hold up a retreat
// for an acknowledgement. The caller checks the actual block before continuing.
export async function placeSurvivalBlock(bot, support, face, signal, timeout = 650) {
  signal?.throwIfAborted();
  const dest = support.position.plus(face);
  if (isSpawner(bot.blockAt(dest)) || bot._isProtectedBuildingBlock?.(dest.x, dest.y, dest.z)) return false;
  let timer, cancel;
  try {
    const interrupted = new Promise(resolve => {
      cancel = () => resolve(false);
      timer = setTimeout(cancel, timeout);
      signal?.addEventListener('abort', cancel, { once: true });
    });
    const placing = bot._placeBlockWithOptions
      ? bot._placeBlockWithOptions(support, face, { forceLook: true, swingArm: 'right' })
      : bot.placeBlock(support, face);
    return await Promise.race([placing.then(() => true, () => false), interrupted]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
