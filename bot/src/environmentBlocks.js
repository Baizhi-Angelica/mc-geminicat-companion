import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';

let OctahedronIterator = null;
try {
  ({ OctahedronIterator } = createRequire(import.meta.url)('prismarine-world').iterators);
} catch {
  // 可选加速不可用时走 Mineflayer 自带查询。
}

// 快照与自由游玩共用的整型 ID 查询。保持 Mineflayer 的八面体顺序、同层收尾、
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

export function nearestEnvironmentBlock(bot, options) {
  if (!bot.world?.getColumn || !bot.registry?.blocksByStateId) return bot.findBlock(options);
  const [position] = findEnvironmentBlocks(bot, options);
  return position ? bot.blockAt(position) : null;
}
