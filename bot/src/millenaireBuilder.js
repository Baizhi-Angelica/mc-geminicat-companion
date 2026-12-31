/**
 * Millénaire 多文化多阶段村庄建筑施工管理器：
 * - 加载 bot/blueprints/millenaire_catalog.json 并扫描 data/blueprints/*.{nbt,schem,json}（prismarine-nbt 解析 .nbt 与 Sponge .schem）
 * - 持久化已建建筑与断点续建任务至 data/village_buildings.json（{ buildings: [...], activeJob: null }）
 * - 支持建筑朝向与方块属性（facing/axis/shape/hinge/east/west/north/south/rotation）精确旋转
 * - Stage A（清场与地基修补）-> Stage B（Pass 1 主体结构蛇形逐格施工）-> Stage C（Pass 2 门/床/火把/容器并注册共享箱子）
 * - 静默 OP 补料（带 vanishing_curse + geminicat_build:1b）并在完工/取消后彻底清理残留建材
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import nbt from 'prismarine-nbt';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { equipBestToolForBlock, gotoWithAbort } from './macros.js';
import { ensureCommandFeedbackDisabled, hasBuildTag } from './opKitManager.js';

const { goals } = pathfinderPkg;
const { GoalNear, GoalNearXZ } = goals;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BOT_ROOT = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(BOT_ROOT, '..');

const DEFAULT_CATALOG_PATH = path.join(BOT_ROOT, 'blueprints', 'millenaire_catalog.json');
const DEFAULT_MARVEL_BLUEPRINT_PATH = path.join(BOT_ROOT, 'blueprints', 'norman_notre_dame.json');
const DEFAULT_BUILDINGS_PATH = path.join(PROJECT_ROOT, 'data', 'village_buildings.json');

const CARDINAL_TO_INDEX = { north: 0, east: 1, south: 2, west: 3 };
const INDEX_TO_CARDINAL = ['north', 'east', 'south', 'west'];

const AIR_NAMES = new Set([
  'air',
  'cave_air',
  'void_air',
  'structure_void',
]);

const CLEAR_REPLACEABLE_UNDERFOOT = new Set([
  'air',
  'cave_air',
  'void_air',
  'water',
  'flowing_water',
  'short_grass',
  'tall_grass',
  'fern',
  'large_fern',
  'snow',
  'vine',
  'leaf_litter',
  'bush',
  'dead_bush',
  'dandelion',
  'poppy',
]);

const TALL_PLANTS = new Set([
  'sunflower', 'lilac', 'rose_bush', 'peony', 'tall_grass', 'large_fern',
  'tall_seagrass', 'pitcher_plant', 'small_dripleaf',
]);
const PASS2_EXACT = new Set([
  'note_block',
  ...TALL_PLANTS,
  'torch',
  'wall_torch',
  'soul_torch',
  'soul_wall_torch',
  'redstone_torch',
  'redstone_wall_torch',
  'lantern',
  'soul_lantern',
  'ladder',
  'chest',
  'trapped_chest',
  'barrel',
  'furnace',
  'blast_furnace',
  'smoker',
  'crafting_table',
  'anvil',
  'chipped_anvil',
  'damaged_anvil',
  'grindstone',
  'smithing_table',
  'lectern',
  'cauldron',
  'water_cauldron',
  'bell',
  'water',
  'lava',
  'lever',
  'tripwire_hook',
  'flower_pot',
  'rail',
  'powered_rail',
  'detector_rail',
  'activator_rail',
  'vine',
  'wheat',
  'carrots',
  'potatoes',
  'beetroots',
]);

const COMPLEX_STATE_KEYWORDS = [
  '_stairs',
  '_slab',
  '_door',
  '_trapdoor',
  '_bed',
  '_fence',
  '_gate',
  '_wall',
  '_pane',
  'bars',
  '_log',
  '_wood',
  'chest',
  'barrel',
  'furnace',
  'smoker',
  'lantern',
  'torch',
  'ladder',
  '_sign',
  '_banner',
  'anvil',
  'bell',
  'rail',
];

const NATURAL_TERRAIN_BLENDING = new Set([
  'dirt',
  'grass_block',
  'coarse_dirt',
  'podzol',
  'mycelium',
  'sand',
  'red_sand',
  'gravel',
  'stone',
  'andesite',
  'diorite',
  'granite',
  'deepslate',
  'tuff',
  'clay',
  'mud',
  'snow_block',
  'snow',
  'short_grass',
  'tall_grass',
  'fern',
  'large_fern',
  'bush',
  'dead_bush',
  'leaf_litter',
  'dandelion',
  'poppy',
  'oak_leaves',
  'birch_leaves',
  'spruce_leaves',
]);

const SINGLE_STACK_ITEM_SUFFIXES = ['_bed', '_bucket', '_boat', '_raft', '_minecart'];
const SIXTEEN_STACK_ITEM_SUFFIXES = ['_sign', '_hanging_sign', '_banner'];

function getItemMaxStack(itemName) {
  const short = stripNamespace(itemName);
  if (SINGLE_STACK_ITEM_SUFFIXES.some((s) => short.endsWith(s))) return 1;
  if (SIXTEEN_STACK_ITEM_SUFFIXES.some((s) => short.endsWith(s))) return 16;
  return 64;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function checkAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('Build aborted');
    err.name = 'AbortError';
    throw err;
  }
}

function stripNamespace(name) {
  return String(name || '')
    .trim()
    .split('[')[0]
    .replace(/^minecraft:/, '');
}

function ensureNamespace(name) {
  const short = stripNamespace(name);
  return short ? `minecraft:${short}` : 'minecraft:air';
}

export function normalizeFacing(facing) {
  const f = String(facing || 'north').trim().toLowerCase();
  if (f in CARDINAL_TO_INDEX) return f;
  if (f === '0') return 'north';
  if (f === '1') return 'east';
  if (f === '2') return 'south';
  if (f === '3') return 'west';
  return 'north';
}

export function oppositeFacing(facing) {
  const f = normalizeFacing(facing);
  if (f === 'north') return 'south';
  if (f === 'south') return 'north';
  if (f === 'east') return 'west';
  if (f === 'west') return 'east';
  return 'south';
}

export function computeGroundYOffset(groundLevel = -1) {
  const gl = Number.isFinite(Number(groundLevel)) ? Number(groundLevel) : -1;
  return Math.min(0, gl);
}

/** 计算从蓝图默认朝向 (0..3) 顺时针旋转到目标朝向的 90° 步数 (0..3) */
export function computeRotationSteps(buildingOrientation = 0, targetFacing = 'north') {
  const srcOri = ((Number(buildingOrientation) || 0) % 4 + 4) % 4;
  const dstOri = CARDINAL_TO_INDEX[normalizeFacing(targetFacing)] ?? 0;
  return ((dstOri - srcOri) % 4 + 4) % 4;
}

/** 将蓝图局部坐标 (lx, ly, lz) 按顺时针 90° * steps 旋转到相对锚点偏移 (dx, dy, dz) */
export function transformLocalCoords(lx, ly, lz, width, depth, steps) {
  const s = ((Number(steps) || 0) % 4 + 4) % 4;
  if (s === 1) {
    return { dx: depth - 1 - lz, dy: ly, dz: lx, rotWidth: depth, rotDepth: width };
  }
  if (s === 2) {
    return { dx: width - 1 - lx, dy: ly, dz: depth - 1 - lz, rotWidth: width, rotDepth: depth };
  }
  if (s === 3) {
    return { dx: lz, dy: ly, dz: width - 1 - lx, rotWidth: depth, rotDepth: width };
  }
  return { dx: lx, dy: ly, dz: lz, rotWidth: width, rotDepth: depth };
}

function rotateCardinal(dir, steps) {
  const idx = CARDINAL_TO_INDEX[String(dir).toLowerCase()];
  if (idx === undefined) return dir;
  return INDEX_TO_CARDINAL[(idx + steps) % 4];
}

function rotateRailShape(shape, steps) {
  const str = String(shape);
  if (str === 'north_south' || str === 'east_west') {
    return steps % 2 === 1 ? (str === 'north_south' ? 'east_west' : 'north_south') : str;
  }
  if (str.startsWith('ascending_')) {
    const dir = str.slice('ascending_'.length);
    return `ascending_${rotateCardinal(dir, steps)}`;
  }
  const corners = ['south_east', 'south_west', 'north_west', 'north_east'];
  const cIdx = corners.indexOf(str);
  if (cIdx !== -1) {
    return corners[(cIdx + steps) % 4];
  }
  return str;
}

/** 旋转方块状态属性（facing / axis / shape / hinge / east / west / north / south / rotation） */
export function rotateBlockStateProps(rawProps, steps) {
  const s = ((Number(steps) || 0) % 4 + 4) % 4;
  const src = rawProps && typeof rawProps === 'object' ? { ...rawProps } : {};
  if (s === 0) return src;

  const out = { ...src };

  if (out.facing !== undefined) {
    out.facing = rotateCardinal(out.facing, s);
  }
  if (out.axis !== undefined && s % 2 === 1) {
    if (out.axis === 'x') out.axis = 'z';
    else if (out.axis === 'z') out.axis = 'x';
  }
  if (out.shape !== undefined) {
    // 楼梯 shape（straight/inner_left/outer_right 等）随 facing 刚体旋转保持相对不变；铁轨 shape 需要方向旋转
    out.shape = rotateRailShape(out.shape, s);
  }
  // hinge（left/right）相对门自身朝向保持不变
  if (out.rotation !== undefined && Number.isFinite(Number(out.rotation))) {
    out.rotation = String(((Number(out.rotation) + s * 4) % 16 + 16) % 16);
  }

  // 围栏/玻璃板/红石粉/墙面的东西南北连接属性顺时针重映射
  const hasDirProps = ['north', 'east', 'south', 'west'].some((k) => src[k] !== undefined);
  if (hasDirProps) {
    for (const dir of ['north', 'east', 'south', 'west']) {
      delete out[dir];
    }
    for (const dir of ['north', 'east', 'south', 'west']) {
      if (src[dir] !== undefined) {
        const rotatedDir = rotateCardinal(dir, s);
        out[rotatedDir] = src[dir];
      }
    }
  }

  return out;
}

/** 将方块名映射为合法的 Minecraft 物品名（自动剔除状态字符串并转换墙插/农田/双格方块） */
export function mapBlockToItemName(rawBlockName) {
  let short = stripNamespace(rawBlockName);
  if (!short || AIR_NAMES.has(short)) return null;

  if (short === 'wall_torch') return 'torch';
  if (short === 'soul_wall_torch') return 'soul_torch';
  if (short === 'redstone_wall_torch') return 'redstone_torch';
  if (short === 'dirt_path' || short === 'farmland') return 'dirt';
  if (short === 'water' || short === 'flowing_water') return 'water_bucket';
  if (short === 'lava' || short === 'flowing_lava') return 'lava_bucket';
  if (short.endsWith('_wall_banner')) return short.replace('_wall_banner', '_banner');
  if (short.endsWith('_wall_sign')) return short.replace('_wall_sign', '_sign');
  if (short.endsWith('_wall_hanging_sign')) return short.replace('_wall_hanging_sign', '_hanging_sign');
  if (short.startsWith('potted_')) return 'flower_pot';
  if (short === 'carrots') return 'carrot';
  if (short === 'potatoes') return 'potato';
  if (short === 'beetroots') return 'beetroot_seeds';
  if (short === 'water_cauldron' || short === 'lava_cauldron' || short === 'powder_snow_cauldron') {
    return 'cauldron';
  }
  return short;
}

const MILLENAIRE_INSTRUMENTS = new Set(['banjo', 'didgeridoo', 'cow_bell', 'iron_xylophone']);

function isMillenaireCustomNoteBlock(blk) {
  if (!blk || stripNamespace(blk.name) !== 'note_block') return false;
  const props = typeof blk.getProperties === 'function' ? blk.getProperties() : {};
  return (
    String(props?.powered) === 'true' &&
    MILLENAIRE_INSTRUMENTS.has(String(props?.instrument || '').toLowerCase())
  );
}

function isProtectedClearingBlock(blockName) {
  const short = stripNamespace(blockName);
  if (!short) return false;
  return (
    isContainerBlockName(short) || ['decorated_pot', 'lectern', 'jukebox', 'beehive', 'bee_nest', 'campfire', 'soul_campfire'].includes(short) ||
    short.endsWith('_bed') ||
    short.includes('spawner') ||
    short === 'crafting_table'
  );
}

function isPass2Block(blockName) {
  const short = stripNamespace(blockName);
  if (!short) return false;
  if (PASS2_EXACT.has(short)) return true;
  if (
    short.endsWith('_bed') ||
    short.endsWith('_door') ||
    short.endsWith('_sign') ||
    short.endsWith('_hanging_sign') ||
    short.endsWith('_banner') ||
    short.endsWith('_carpet') ||
    short.endsWith('_pressure_plate') ||
    short.endsWith('_button') ||
    short.endsWith('_sapling') ||
    short.startsWith('potted_')
  ) {
    return true;
  }
  return false;
}

function isPlainStateFreeCube(blockName, props) {
  if (props && Object.keys(props).length > 0) return false;
  const short = stripNamespace(blockName);
  if (!short || isPass2Block(short)) return false;
  return !COMPLEX_STATE_KEYWORDS.some((kw) => short.includes(kw));
}

function isVerticalAxisLogOrWood(blockName, props) {
  const short = stripNamespace(blockName);
  if (!short || (!short.endsWith('_log') && !short.endsWith('_wood'))) return false;
  const entries = Object.entries(props || {});
  if (entries.length === 0) return true;
  return entries.length === 1 && props.axis === 'y';
}

function formatSetblockTarget(fullName, props) {
  const cleanName = ensureNamespace(fullName);
  const entries = Object.entries(props || {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (!entries.length) return cleanName;
  const propsStr = entries.map(([k, v]) => `${k}=${v}`).join(',');
  return `${cleanName}[${propsStr}]`;
}

function parsePaletteKey(rawKey) {
  const str = String(rawKey || '').trim();
  const bracketIdx = str.indexOf('[');
  if (bracketIdx === -1) {
    return { name: ensureNamespace(str), props: {} };
  }
  const name = ensureNamespace(str.slice(0, bracketIdx));
  const inner = str.slice(bracketIdx + 1, str.endsWith(']') ? -1 : undefined);
  const props = {};
  for (const part of inner.split(',')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      const k = part.slice(0, eq).trim();
      const v = part.slice(eq + 1).trim();
      if (k) props[k] = v;
    }
  }
  return { name, props };
}

function decodeVarintBlockData(blockData, totalCells) {
  const indices = [];
  let i = 0;
  const len = blockData.length;
  while (i < len && indices.length < totalCells) {
    let value = 0;
    let shift = 0;
    while (i < len) {
      const b = blockData[i++] & 0xff;
      value |= (b & 0x7f) << shift;
      shift += 7;
      if ((b & 0x80) === 0) break;
    }
    indices.push(value);
  }
  return indices;
}

/** 解析 .nbt（原版结构方块）或 Sponge .schem（v2/v3）缓冲区为统一蓝图对象 */
export async function parseSchematicBuffer(buffer, { id, name, fileName = '' } = {}) {
  const { parsed } = await nbt.parse(buffer);
  const root = nbt.simplify(parsed);
  const data = root?.Schematic && typeof root.Schematic === 'object' ? root.Schematic : root;

  const baseTitle = name || path.basename(fileName || id || 'custom_blueprint', path.extname(fileName || ''));
  const cleanId =
    id ||
    `custom_${baseTitle
      .toLowerCase()
      .replace(/[^a-z0-9_\u4e00-\u9fa5]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'bp'}`;

  // 1. 原版 Structure .nbt（含 size / palette / blocks）
  if (Array.isArray(data?.size) && Array.isArray(data?.palette) && Array.isArray(data?.blocks)) {
    const width = Number(data.size[0]) || 1;
    const height = Number(data.size[1]) || 1;
    const depth = Number(data.size[2]) || 1;
    const palette = data.palette.map((entry) => ({
      name: ensureNamespace(entry?.Name || 'minecraft:air'),
      props: entry?.Properties && typeof entry.Properties === 'object'
        ? Object.fromEntries(Object.entries(entry.Properties).map(([k, v]) => [k, String(v)]))
        : {},
    }));

    const blocks = [];
    for (const blk of data.blocks) {
      const pal = palette[blk?.state];
      if (!pal || AIR_NAMES.has(stripNamespace(pal.name))) continue;
      const [x, y, z] = blk.pos || [0, 0, 0];
      blocks.push({
        x: Number(x),
        y: Number(y),
        z: Number(z),
        name: pal.name,
        props: pal.props,
      });
    }

    return {
      id: cleanId,
      name: baseTitle,
      culture: 'custom',
      icon: 'BRICKS',
      category: 'custom',
      building_orientation: 0,
      ground_level: -1,
      width,
      height,
      depth,
      levels: [{ level: 0, footprint: { width, height, depth }, blocks }],
    };
  }

  // 2. Sponge Schematic .schem（v2 / v3）
  const width = Number(data?.Width || 0);
  const height = Number(data?.Height || 0);
  const length = Number(data?.Length || 0);
  const paletteObj = data?.Blocks?.Palette || data?.Palette;
  const rawBlockData = data?.Blocks?.Data || data?.BlockData;

  if (width > 0 && height > 0 && length > 0 && paletteObj && rawBlockData) {
    const revPalette = new Map();
    for (const [key, idx] of Object.entries(paletteObj)) {
      revPalette.set(Number(idx), parsePaletteKey(key));
    }

    const total = width * height * length;
    const indices = decodeVarintBlockData(rawBlockData, total);
    const blocks = [];

    for (let idx = 0; idx < indices.length; idx++) {
      const pal = revPalette.get(indices[idx]);
      if (!pal || AIR_NAMES.has(stripNamespace(pal.name))) continue;
      const y = Math.floor(idx / (length * width));
      const rem = idx % (length * width);
      const z = Math.floor(rem / width);
      const x = rem % width;
      blocks.push({
        x,
        y,
        z,
        name: pal.name,
        props: pal.props,
      });
    }

    return {
      id: cleanId,
      name: baseTitle,
      culture: 'custom',
      icon: 'BRICKS',
      category: 'custom',
      building_orientation: 0,
      ground_level: -1,
      width,
      height,
      depth: length,
      levels: [{ level: 0, footprint: { width, height, depth: length }, blocks }],
    };
  }

  throw new Error(`Unsupported schematic/NBT layout in ${fileName || cleanId}`);
}

function normalizeJsonBlueprint(raw, fallbackName = 'custom_json') {
  if (!raw || typeof raw !== 'object') return null;
  const levelsRaw = Array.isArray(raw.levels)
    ? raw.levels
    : Array.isArray(raw.blocks)
      ? [{ level: 0, blocks: raw.blocks }]
      : null;
  if (!levelsRaw || !levelsRaw.length) return null;

  let maxW = Number(raw.width) || 0;
  let maxH = Number(raw.height) || 0;
  let maxD = Number(raw.depth) || 0;

  const levels = levelsRaw.map((lv, idx) => {
    const blocks = [];
    const airBlocks = [...(lv.airBlocks || [])];
    for (const b of Array.isArray(lv.blocks) ? lv.blocks : []) {
      if (!b) continue;
      const x = Number(b.x || 0);
      const y = Number(b.y || 0);
      const z = Number(b.z || 0);
      maxW = Math.max(maxW, x + 1);
      maxH = Math.max(maxH, y + 1);
      maxD = Math.max(maxD, z + 1);
      if (AIR_NAMES.has(stripNamespace(b.name))) {
        airBlocks.push({ x, y, z });
      } else {
        blocks.push({
          x,
          y,
          z,
          name: ensureNamespace(b.name),
          props: b.props && typeof b.props === 'object' ? { ...b.props } : {},
        });
      }
    }
    return {
      level: Number.isFinite(Number(lv.level)) ? Number(lv.level) : idx,
      footprint: lv.footprint || { width: maxW || 1, height: maxH || 1, depth: maxD || 1 },
      blocks,
      airBlocks,
    };
  });

  return {
    id: String(raw.id || fallbackName),
    name: String(raw.name || raw.id || fallbackName),
    culture: String(raw.culture || 'custom'),
    icon: String(raw.icon || 'BRICKS'),
    category: String(raw.category || 'custom'),
    building_orientation: Number(raw.building_orientation || 0),
    ground_level: Number.isFinite(Number(raw.ground_level)) ? Number(raw.ground_level) : -1,
    hidden: Boolean(raw.hidden),
    marvel: Boolean(raw.marvel),
    oneTimeExclusive: Boolean(raw.oneTimeExclusive),
    shop: raw.shop ? String(raw.shop) : '',
    shopSummary: raw.shopSummary ? String(raw.shopSummary) : '',
    width: maxW || 1,
    height: maxH || 1,
    depth: maxD || 1,
    levels,
  };
}

const directionXZ = { north: [0,-1], south: [0,1], east: [1,0], west: [-1,0] };
const gridKey = t => `${t.dx},${t.dy},${t.dz}`;
const secondHalf = t => t.props?.part === 'head' || t.props?.half === 'upper';

function partnerTask(t) {
  const name = stripNamespace(t.name);
  const bed = name.endsWith('_bed');
  if (!bed && !name.endsWith('_door') && !TALL_PLANTS.has(name)) return null;
  const sign = secondHalf(t) ? -1 : 1;
  const [x, z] = bed ? directionXZ[t.props.facing] || directionXZ.north : [0, 0];
  const y = bed ? 0 : sign;
  const props = bed ? { ...t.props, part: sign === 1 ? 'head' : 'foot' }
    : { ...t.props, half: sign === 1 ? 'upper' : 'lower' };
  return { ...t, props, dx: t.dx+x*sign, dy: t.dy+y, dz: t.dz+z*sign,
    wx: t.wx+x*sign, wy: t.wy+y, wz: t.wz+z*sign };
}

function supportKey(t) {
  const name = stripNamespace(t.name);
  const wall = name.includes('wall_') || name === 'ladder' || t.props.face === 'wall';
  const [x, z] = wall ? directionXZ[t.props.facing] || [0,0] : [0,0];
  const above = String(t.props.hanging) === 'true' || t.props.face === 'ceiling' || name.endsWith('_hanging_sign');
  return `${t.dx-x},${t.dy+(wall ? 0 : above ? 1 : -1)},${t.dz-z}`;
}

/** 根据蓝图与目标位置/朝向生成已旋转的逐层施工计划（导出供离线单元测试复用） */
export function buildTransformedPlan(bp, { anchor, facing, targetLevel, isUpgrade }) {
  const steps = computeRotationSteps(bp.building_orientation, facing);
  const previous = new Map();
  let grid = new Map();
  const groundLevel = Number.isFinite(Number(bp.ground_level)) ? Number(bp.ground_level) : -1;
  const groundYOffset = computeGroundYOffset(groundLevel);
  const hasBasement = !isUpgrade && groundLevel < -1;
  const basementHeight = hasBasement ? Math.abs(groundLevel) : 0;

  const selectedLevels = bp.levels
        .filter((l) => Number(l.level) <= Number(targetLevel))
        .sort((a, b) => Number(a.level) - Number(b.level));

  let rotWidth = steps % 2 === 1 ? bp.depth : bp.width;
  let rotDepth = steps % 2 === 1 ? bp.width : bp.depth;

  for (const lv of selectedLevels) {
    grid = new Map();
    const fpW = lv.footprint?.width || bp.width;
    const fpD = lv.footprint?.depth || bp.depth;
    for (const blk of [...(lv.blocks || []), ...(lv.airBlocks || []).map(p => ({ ...p, name: 'air' }))]) {
      const { dx, dy, dz, rotWidth: rw, rotDepth: rd } = transformLocalCoords(
        blk.x, blk.y, blk.z, fpW, fpD, steps
      );
      rotWidth = Math.max(rotWidth, rw);
      rotDepth = Math.max(rotDepth, rd);
      const air = AIR_NAMES.has(stripNamespace(blk.name));
      const props = air ? {} : rotateBlockStateProps(blk.props, steps);
      if (blk.name.endsWith('_bed')) {
        props.part ??= 'foot';
        props.facing ??= 'north';
      } else if (blk.name.endsWith('_door') || TALL_PLANTS.has(stripNamespace(blk.name))) {
        props.half ??= 'lower';
      }
      grid.set(`${dx},${dy},${dz}`, {
        dx, dy, dz, wx: anchor.x + dx, wy: anchor.y + dy, wz: anchor.z + dz,
        name: air ? 'minecraft:air' : ensureNamespace(blk.name), props, isAirCarve: air,
      });
    }

    // Expand each delta before merging it. A changed head/upper is just as
    // authoritative as a changed foot/lower, even when its mate was omitted.
    for (const t of [...grid.values()]) {
      const mate = partnerTask(t);
      if (!mate) continue;
      const key = gridKey(mate);
      const explicit = grid.get(key);
      if (!explicit || explicit.isAirCarve) grid.set(key, mate);
      else if (explicit.name === mate.name && secondHalf(explicit) === secondHalf(mate) && !secondHalf(t)) {
        explicit.props = { ...explicit.props, ...mate.props };
      }
    }
    for (const [key] of grid) {
      const old = previous.get(key);
      const mate = old && partnerTask(old);
      if (mate && !grid.has(gridKey(mate))) {
        grid.set(gridKey(mate), { ...mate, name: 'minecraft:air', props: {}, isAirCarve: true });
      }
    }
    if (isUpgrade && Number(lv.level) === Number(targetLevel)) {
      // Replacing a support may detach a previously unchanged torch, door or plant.
      for (const [key, t] of previous) {
        if (grid.has(key) || !isPass2Block(t.name) || !grid.has(supportKey(t))) continue;
        if (!partnerTask(t) && !/torch|ladder|lantern|sign|banner|button|lever|carpet|pressure_plate/.test(t.name)) continue;
        grid.set(key, t);
        const mate = partnerTask(t);
        if (mate && !grid.has(gridKey(mate))) grid.set(gridKey(mate), previous.get(gridKey(mate)) || mate);
      }
      break;
    }
    for (const [key, t] of grid) {
      if (t.isAirCarve && !(hasBasement && t.dy < basementHeight)) previous.delete(key);
      else previous.set(key, t);
    }
    grid = new Map();
  }
  if (!isUpgrade) grid = previous;

  const allBlocks = [...grid.values()];
  const pass1 = [];
  const pass2 = [];

  for (const b of allBlocks) {
    if (!b.isAirCarve && isPass2Block(b.name)) pass2.push(b);
    else pass1.push(b);
  }

  // Stage B (Pass 1): 严格按 dy 自底向上 + 同层 4x4 局部区块蛇形 + 区块内按材质聚类（减少折返跑与切手频率）
  pass1.sort((a, b) => {
    if (a.dy !== b.dy) return a.dy - b.dy;
    if (Boolean(a.isAirCarve) !== Boolean(b.isAirCarve)) return a.isAirCarve ? -1 : 1;
    const czA = Math.floor(a.dz / 4);
    const czB = Math.floor(b.dz / 4);
    if (czA !== czB) return czA - czB;
    const cxA = Math.floor(a.dx / 4);
    const cxB = Math.floor(b.dx / 4);
    if (cxA !== cxB) return czA % 2 === 0 ? cxA - cxB : cxB - cxA;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    if (a.dz !== b.dz) return a.dz - b.dz;
    return a.dz % 2 === 0 ? a.dx - b.dx : b.dx - a.dx;
  });

  // Stage C (Pass 2): 功能方块/容器 -> 门/床（下/脚先于上/头） -> 梯子/火把/灯笼/告示牌 -> 水/植物
  const pass2Priority = (item) => {
    const short = stripNamespace(item.name);
    if (short === 'chest' || short === 'trapped_chest' || short === 'barrel' || short.includes('furnace') || short === 'crafting_table') return 1;
    if (short.endsWith('_bed')) return item.props?.part === 'foot' ? 2 : 3;
    if (short.endsWith('_door')) return item.props?.half === 'lower' ? 4 : 5;
    if (short === 'ladder' || short.includes('torch') || short.includes('lantern')) return 6;
    if (short === 'water' || short === 'lava') return 8;
    if (short === 'note_block') return 9; // Finish after ordinary neighbour updates.
    return 7;
  };
  pass2.sort((a, b) => {
    const pa = pass2Priority(a);
    const pb = pass2Priority(b);
    if (pa !== pb) return pa - pb;
    if (a.dy !== b.dy) return a.dy - b.dy;
    if (a.dz !== b.dz) return a.dz - b.dz;
    return a.dx - b.dx;
  });

  return {
    rotWidth,
    rotDepth,
    height: bp.height,
    groundYOffset,
    allGrid: grid,
    pass1,
    pass2,
    total: pass1.length + pass2.length,
  };
}

/** 解析蓝图全量与按楼层(dy)分组的材料清单 */
export function computeMaterialManifest(plan, includeFoundation = true) {
  const total = new Map();
  const byLayer = new Map();

  const addEntry = (layer, itemName, qty = 1) => {
    total.set(itemName, (total.get(itemName) || 0) + qty);
    if (!byLayer.has(layer)) byLayer.set(layer, new Map());
    const lm = byLayer.get(layer);
    lm.set(itemName, (lm.get(itemName) || 0) + qty);
  };

  for (const t of [...(plan?.pass1 || []), ...(plan?.pass2 || [])]) {
    if (t.isAirCarve) continue;
    if (secondHalf(t) && partnerTask(t)) continue;
    const itemName = mapBlockToItemName(t.name);
    if (!itemName) continue;
    addEntry(Number(t.dy || 0), itemName, 1);
  }

  if (includeFoundation) {
    addEntry(-1, 'cobblestone', 32);
    addEntry(-1, 'dirt', 32);
  }

  return { total, byLayer };
}

function isBlockMatchingTarget(bot, worldPos, fullName, props) {
  const blk = bot.blockAt(worldPos);
  if (!blk) return false;
  if (blk.name !== stripNamespace(fullName)) return false;
  const entries = Object.entries(props || {});
  if (!entries.length) return true;
  const curProps = typeof blk.getProperties === 'function' ? blk.getProperties() : {};
  for (const [k, v] of entries) {
    if (String(curProps?.[k]) !== String(v)) {
      return false;
    }
  }
  return true;
}

function findAdjacentSolidNeighbor(bot, worldPos) {
  const dirs = [
    [0, -1, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
    [0, 0, -1],
    [0, 1, 0],
  ];
  for (const [dx, dy, dz] of dirs) {
    const nb = bot.blockAt(worldPos.offset(dx, dy, dz));
    if (nb && nb.boundingBox === 'block') {
      return { neighbor: nb, face: new Vec3(-dx, -dy, -dz) };
    }
  }
  return null;
}

function findVerticalSolidNeighbor(bot, worldPos) {
  for (const [dx, dy, dz] of [[0, -1, 0], [0, 1, 0]]) {
    const nb = bot.blockAt(worldPos.offset(dx, dy, dz));
    if (nb && nb.boundingBox === 'block') {
      return { neighbor: nb, face: new Vec3(-dx, -dy, -dz) };
    }
  }
  return null;
}

/** 生成 4 方向临时施工双箱候选点（primary 固定为 type=right 对应容器槽 0..26，secondary 固定为 type=left 对应槽 27..53） */
export function buildTempChestCandidates(rotWidth, rotDepth, anchor) {
  return [
    { x: anchor.x - 2, z: anchor.z, x2: anchor.x - 2, z2: anchor.z + 1, facing: 'west', type1: 'right', type2: 'left' },
    { x: anchor.x + rotWidth + 1, z: anchor.z + 1, x2: anchor.x + rotWidth + 1, z2: anchor.z, facing: 'east', type1: 'right', type2: 'left' },
    { x: anchor.x, z: anchor.z - 2, x2: anchor.x + 1, z2: anchor.z - 2, facing: 'north', type1: 'right', type2: 'left' },
    { x: anchor.x + 1, z: anchor.z + rotDepth + 1, x2: anchor.x, z2: anchor.z + rotDepth + 1, facing: 'south', type1: 'right', type2: 'left' },
  ];
}

function isInsideVoxel(botPos, wx, wy, wz) {
  if (!botPos) return false;
  // 站在格边时中心已退出，但身体可能仍与新墙重叠。
  return Math.abs(botPos.x - wx - 0.5) < 0.8 && Math.abs(botPos.z - wz - 0.5) < 0.8 &&
    botPos.y < wy + 1 && botPos.y + 1.8 > wy;
}

function buriedDuringBuild(bot) {
  const p = bot.entity.position;
  const feet = p.floored();
  for (let dy = 0; dy <= 1; dy++) {
    const cell = feet.offset(0, dy, 0);
    const block = bot.blockAt(cell);
    if (block?.boundingBox !== 'block') continue;
    // 台阶、床、开门等仅在实际碰撞箱侵入身体时才算埋块。
    if (!block.shapes || block.shapes.some(([x,y,z,X,Y,Z]) =>
      p.x >= cell.x + x && p.x < cell.x + X && p.z >= cell.z + z && p.z < cell.z + Z &&
      p.y + 0.001 < cell.y + Y && p.y + 1.8 > cell.y + y)) return true;
  }
  return false;
}

function clearStandingSpace(bot, pos) {
  return AIR_NAMES.has(bot.blockAt(pos)?.name) && AIR_NAMES.has(bot.blockAt(pos.offset(0, 1, 0))?.name);
}

function* escapeSpots(bot, target, buried = false) {
  const feet = bot.entity.position.floored();
  const offsets = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1],[1,-1],[-1,1]];
  function safe(pos) {
    if (isInsideVoxel(pos.offset(0.5, 0, 0.5), target.x, target.y, target.z)) return false;
    const floor = bot.blockAt(pos.offset(0, -1, 0));
    return floor?.boundingBox === 'block' && !/magma|campfire|cactus|fence|wall$/.test(floor.name) &&
      (!floor.shapes || floor.shapes.some(([x,,z,X,Y,Z]) => x <= 0.5 && X >= 0.5 && z <= 0.5 && Z >= 0.5 && Y === 1)) &&
      clearStandingSpace(bot, pos);
  }
  if (buried) {
    for (const dy of [1, 2]) {
      const up = feet.offset(0, dy, 0);
      if (safe(up)) yield up;
    }
  }
  for (const ring of [offsets, [[2,0],[-2,0],[0,2],[0,-2]]]) {
    for (const dy of [0, 1, -1]) {
      for (const [dx,dz] of ring) {
        const pos = feet.offset(dx, dy, dz);
        if (safe(pos)) yield pos;
      }
    }
  }
}

function escapeTeleport(bot, pos) {
  bot.chat(`/minecraft:tp ${bot.username} ${pos.x + 0.5} ${pos.y} ${pos.z + 0.5}`);
}

async function stepAsideIfInside(bot, wx, wy, wz, signal) {
  const p = bot.entity?.position;
  if (!p) return;
  const buried = buriedDuringBuild(bot);
  if (!buried && !isInsideVoxel(p, wx, wy, wz)) return;
  const target = new Vec3(wx, wy, wz);
  const deadline = Date.now() + 1400;
  // 已经卡在实心块里时寻路无法起步，直接找最近落脚点。
  if (!buried) {
    for (const cand of escapeSpots(bot, target)) {
      checkAborted(signal);
      if (Date.now() >= deadline) break;
      try {
        await gotoWithAbort(bot, new GoalNear(cand.x, cand.y, cand.z, 0), {
          timeoutMs: deadline - Date.now(), thinkTimeout: 500, searchRadius: 6, stuckTimeoutMs: 800, signal,
        });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
      }
      if (buriedDuringBuild(bot)) break;
      if (!isInsideVoxel(bot.entity.position, wx, wy, wz)) return;
    }
  }
  checkAborted(signal);
  const spot = escapeSpots(bot, target, buriedDuringBuild(bot)).next().value;
  if (spot && bot.username) {
    escapeTeleport(bot, spot);
    // 短暂等位置同步，超时仍继续施工。
    for (let i = 0; i < 5 && !bot.entity.position.floored().equals(spot); i++) await sleep(40);
    checkAborted(signal);
  }
}

function isSafeStandingFloor(floor) {
  return floor?.boundingBox === 'block' &&
    !/magma|campfire|cactus|fence|wall$|door|bed$/.test(floor.name) &&
    (!floor.shapes || floor.shapes.some(([x,,z,X,Y,Z]) => x <= 0.5 && X >= 0.5 && z <= 0.5 && Z >= 0.5 && Y === 1));
}

function findNearbyWorkSpot(bot, worldPos) {
  if (typeof bot.blockAt !== 'function' || !bot.entity?.position) return null;
  const botY = Math.floor(bot.entity.position.y);
  const yCandidates = [...new Set([
    botY, worldPos.y, worldPos.y - 1, worldPos.y + 1,
    botY + 1, botY - 1, worldPos.y - 2, worldPos.y - 3,
  ])];
  let best = null;
  let bestScore = Infinity;
  for (const r of [2, 3, 4]) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        for (const y of yCandidates) {
          const pos = new Vec3(worldPos.x + dx, y, worldPos.z + dz);
          if (isInsideVoxel(pos.offset(0.5, 0, 0.5), worldPos.x, worldPos.y, worldPos.z)) continue;
          if (!isSafeStandingFloor(bot.blockAt(pos.offset(0, -1, 0)))) continue;
          if (!clearStandingSpace(bot, pos)) continue;
          const horiz = Math.hypot(dx, dz);
          const score = horiz + Math.abs(y - botY) * 0.6 + Math.abs(y - worldPos.y) * 0.25;
          if (score < bestScore) {
            bestScore = score;
            best = pos;
          }
        }
      }
    }
    if (best) return best;
  }
  return null;
}

async function walkToReachable(bot, worldPos, signal) {
  checkAborted(signal);
  if (!bot.entity?.position) return false;
  await stepAsideIfInside(bot, worldPos.x, worldPos.y, worldPos.z, signal);
  const center = worldPos.offset(0.5, 0.5, 0.5);
  const horizontal = p => Math.hypot(p.x - center.x, p.z - center.z);
  if (horizontal(bot.entity.position) <= 4.5) return true;

  // 高墙、屋顶和地下层都允许从脚下这一层靠近。无路时 A* 仍会返回最接近目标的可达路径。
  let closest;
  const rememberPath = result => {
    const end = result?.path?.at(-1);
    if (end && (!closest || horizontal(end) < horizontal(closest))) closest = end;
  };
  const approach = (goal, timeoutMs) => gotoWithAbort(bot, goal, {
    allowClearFoliage: true, timeoutMs, thinkTimeout: 1500, searchRadius: 48, stuckTimeoutMs: 1800, signal,
  });
  bot.on?.('path_update', rememberPath);
  try {
    await approach(new GoalNearXZ(worldPos.x, worldPos.z, 3), 4500);
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    if (closest && horizontal(closest) + 0.5 < horizontal(bot.entity.position)) {
      try {
        await approach(new GoalNearXZ(closest.x, closest.z, 1), 1800);
      } catch (fallbackError) {
        if (fallbackError?.name === 'AbortError' || signal?.aborted) throw fallbackError;
      }
    }
  } finally {
    bot.removeListener?.('path_update', rememberPath);
  }
  // 升级阶段可能被既有外墙/门框/床阻隔导致寻路超时；若仍远于 5.5 格则短距移步到目标近旁空位，避免隔空落块。
  if (horizontal(bot.entity.position) > 5.5 && bot.username && typeof bot.chat === 'function') {
    const workSpot = findNearbyWorkSpot(bot, worldPos);
    if (workSpot) {
      escapeTeleport(bot, workSpot);
      for (let i = 0; i < 6 && horizontal(bot.entity.position) > 5.0; i++) await sleep(40);
      checkAborted(signal);
    }
  }
  await stepAsideIfInside(bot, worldPos.x, worldPos.y, worldPos.z, signal);
  return horizontal(bot.entity.position) <= 4.5;
}

async function faceAndSwing(bot, pos, signal) {
  checkAborted(signal);
  try {
    await bot.lookAt(pos.offset(0.5, 0.5, 0.5), true);
    // force 只更新本地朝向，给下一次物理帧留出发送转头包的时间。
    if (bot._client) await sleep(50);
  } catch { /* 转头失败仍挥手 */ }
  checkAborted(signal);
  try { bot.swingArm('right'); } catch { /* 动画不阻塞施工 */ }
}

function writeFileAtomicSync(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`
  );
  try {
    fs.writeFileSync(tmpPath, content, 'utf-8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup error
    }
    throw err;
  }
}

function normalizeDimension(dim, fallback = 'overworld') {
  const raw = String(dim || '').trim().toLowerCase().replace(/^minecraft:/, '');
  if (!raw) return fallback;
  if (raw === 'overworld') return 'overworld';
  if (raw === 'nether' || raw === 'the_nether') return 'the_nether';
  if (raw === 'end' || raw === 'the_end') return 'the_end';
  return raw;
}

function getRecordDimension(rec) {
  return normalizeDimension(rec?.dimension, 'overworld');
}

function isContainerBlockName(blockName) {
  const short = stripNamespace(blockName);
  if (!short) return false;
  return (
    short.includes('chest') ||
    short === 'barrel' ||
    short.endsWith('shulker_box') ||
    short.includes('furnace') ||
    short === 'smoker' ||
    short === 'hopper' ||
    short === 'dispenser' ||
    short === 'dropper' ||
    short === 'brewing_stand' ||
    short === 'chiseled_bookshelf' ||
    short === 'crafter'
  );
}

function isValidBuildingRecord(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return false;
  if (typeof b.id !== 'string' || !b.id.trim()) return false;
  if (!b.anchor || typeof b.anchor !== 'object' || Array.isArray(b.anchor)) return false;
  const ax = Number(b.anchor.x);
  const ay = Number(b.anchor.y);
  const az = Number(b.anchor.z);
  return Number.isFinite(ax) && Number.isFinite(ay) && Number.isFinite(az);
}

function logBuildingMemory(structuredMemory, { id, name, anchor, level, dimension = 'overworld', isUpgrade }) {
  if (!structuredMemory) return;
  const posText = `(${anchor.x},${anchor.y},${anchor.z})`;
  const summary = isUpgrade
    ? `将「${name}」@ ${posText} 升级扩建至 Lv.${level}`
    : `在 ${posText} 建造完成了「${name}」(Lv.${level})`;
  try {
    if (typeof structuredMemory.addLandmark === 'function') {
      structuredMemory.addLandmark({
        name,
        pos: anchor,
        level,
        category: 'village_building',
        dimension: normalizeDimension(dimension, 'overworld'),
        ...(id ? { buildingId: id } : {}),
      });
    }
    if (typeof structuredMemory.addEpisode === 'function') {
      structuredMemory.addEpisode(summary);
    } else if (typeof structuredMemory.addMemory === 'function') {
      structuredMemory.addMemory(summary);
    }
  } catch {
    // ignore memory hook error
  }
}

export function createMillenaireBuilder({
  bot,
  baseState,
  structuredMemory,
  say,
  bodyLanguage,
  getStepDelayMs,
  onBuildComplete,
  onRegionChange,
  catalogPath = DEFAULT_CATALOG_PATH,
  marvelBlueprintPath = DEFAULT_MARVEL_BLUEPRINT_PATH,
  customBlueprintsDir = path.resolve(PROJECT_ROOT, process.env.DATA_DIR || 'data', 'blueprints'),
  buildingsPath = DEFAULT_BUILDINGS_PATH,
} = {}) {
  const catalogMap = new Map();
  const previews = new Map();

  let buildingLock = false;
  let paused = false;
  let activeAbortController = null;
  let activeJobPromise = null;
  let storeLoadedOk = false;
  let storeCorrupt = false;
  let storeFileExisted = false;
  let storeConfirmedEmpty = false;
  let store = loadStore();
  if (
    storeFileExisted &&
    storeLoadedOk &&
    !storeCorrupt &&
    typeof structuredMemory?.reconcileVillageBuildingLandmarks === 'function'
  ) {
    try {
      const rec = structuredMemory.reconcileVillageBuildingLandmarks(store.buildings, {
        confirmedEmpty: storeConfirmedEmpty,
      });
      if (rec?.removedCount > 0) {
        console.log(
          `[MillenaireBuilder] 启动对账清理了 ${rec.removedCount} 个已拆除建筑的残留地标: ${rec.removed.map((lm) => lm.name).join('、')}`
        );
      }
    } catch (err) {
      console.warn('[MillenaireBuilder] 建筑地标启动对账失败:', err.message);
    }
  }

  async function waitForActiveJobIdle() {
    if (activeJobPromise) {
      try {
        await activeJobPromise;
      } catch {
        // ignore previous job termination error
      }
    }
  }

  function loadStore() {
    fs.mkdirSync(path.dirname(buildingsPath), { recursive: true });
    if (!fs.existsSync(buildingsPath)) {
      storeFileExisted = false;
      storeLoadedOk = true;
      storeCorrupt = false;
      storeConfirmedEmpty = false;
      return { version: 1, buildings: [], activeJob: null, updatedAt: null };
    }
    storeFileExisted = true;
    try {
      const parsed = JSON.parse(fs.readFileSync(buildingsPath, 'utf-8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('village_buildings.json root is not a JSON object');
      }
      if (!Array.isArray(parsed.buildings)) {
        throw new Error('village_buildings.json missing valid buildings array');
      }
      for (const row of parsed.buildings) {
        if (!isValidBuildingRecord(row)) {
          throw new Error('village_buildings.json contains invalid building row (missing id or anchor)');
        }
      }
      if (parsed.activeJob !== null && parsed.activeJob !== undefined) {
        if (typeof parsed.activeJob !== 'object' || Array.isArray(parsed.activeJob)) {
          throw new Error('village_buildings.json activeJob is not an object');
        }
      }
      storeLoadedOk = true;
      storeCorrupt = false;
      storeConfirmedEmpty = Boolean(parsed.updatedAt || parsed.version);
      const normalizedBuildings = parsed.buildings.map((b) => ({
        ...b,
        dimension: getRecordDimension(b),
      }));
      const normalizedActiveJob = parsed.activeJob
        ? {
            ...parsed.activeJob,
            dimension: getRecordDimension(parsed.activeJob),
          }
        : null;
      return {
        version: Number(parsed.version) || 1,
        buildings: normalizedBuildings,
        receipts: parsed.receipts || [],
        cancelledMarvelId: parsed.cancelledMarvelId,
        pendingChests: parsed.pendingChests || [],
        activeJob: normalizedActiveJob,
        updatedAt: parsed.updatedAt || null,
      };
    } catch (err) {
      storeLoadedOk = false;
      storeCorrupt = true;
      storeConfirmedEmpty = false;
      console.error(
        '[MillenaireBuilder] village_buildings.json 损坏或格式无效，已进入只读保护模式（保留原文件且跳过地标对账）:',
        err.message
      );
      return { version: 1, buildings: [], activeJob: null, updatedAt: null };
    }
  }

  let buildingsDirEnsured = false;
  let lastCheckpointSaveAt = 0;

  function saveStore() {
    if (storeCorrupt) {
      console.error('[MillenaireBuilder] 拒绝覆盖已损坏的 village_buildings.json（只读保护模式）');
      return false;
    }
    try {
      if (!buildingsDirEnsured) {
        fs.mkdirSync(path.dirname(buildingsPath), { recursive: true });
        buildingsDirEnsured = true;
      }
      store.version = 1;
      store.updatedAt = new Date().toISOString();
      // 当大型奇观/建筑处于施工中且 completedKeys 较长时，使用紧凑 JSON 避免 600KB+ 格式化卡顿主线程
      const useCompact = Array.isArray(store.activeJob?.completedKeys) && store.activeJob.completedKeys.length > 200;
      writeFileAtomicSync(
        buildingsPath,
        useCompact ? JSON.stringify(store) : JSON.stringify(store, null, 2)
      );
      lastCheckpointSaveAt = Date.now();
      return true;
    } catch (err) {
      console.error('[MillenaireBuilder] 保存 village_buildings.json 失败:', err.message);
      return false;
    }
  }

  function getCurrentBotDimension() {
    if (bot?.game && bot.game.dimension !== undefined && bot.game.dimension !== null && String(bot.game.dimension).trim() !== '') {
      return normalizeDimension(bot.game.dimension, 'overworld');
    }
    return 'overworld';
  }

  function intersectsProtectedNotreDame(bounds, dimension = 'overworld', margin = 2) {
    if (!bounds || typeof bounds !== 'object') return false;
    const minX = Number(bounds.minX);
    const maxX = Number(bounds.maxX);
    const minY = Number(bounds.minY);
    const maxY = Number(bounds.maxY);
    const minZ = Number(bounds.minZ);
    const maxZ = Number(bounds.maxZ);
    if (
      !Number.isFinite(minX) ||
      !Number.isFinite(maxX) ||
      !Number.isFinite(minY) ||
      !Number.isFinite(maxY) ||
      !Number.isFinite(minZ) ||
      !Number.isFinite(maxZ)
    ) {
      return false;
    }
    const targetDim = normalizeDimension(dimension, 'overworld');
    const pad = Math.max(0, Number(margin) || 0);
    for (const b of store.buildings) {
      if (!b?.anchor || !isProtectedNotreDame(b)) continue;
      if (getRecordDimension(b) !== targetDim) continue;
      const ndMinX = b.anchor.x - pad;
      const ndMaxX = b.anchor.x + Math.max(1, Number(b.width || 8)) - 1 + pad;
      const ndMinY = b.anchor.y - pad;
      const ndMaxY = b.anchor.y + Math.max(1, Number(b.height || 8)) - 1 + pad;
      const ndMinZ = b.anchor.z - pad;
      const ndMaxZ = b.anchor.z + Math.max(1, Number(b.depth || 8)) - 1 + pad;
      const overlaps =
        minX <= ndMaxX &&
        maxX >= ndMinX &&
        minY <= ndMaxY &&
        maxY >= ndMinY &&
        minZ <= ndMaxZ &&
        maxZ >= ndMinZ;
      if (overlaps) return true;
    }
    return false;
  }

  function computePlannedBounds(bp, anchor, facing) {
    const steps = computeRotationSteps(bp?.building_orientation, facing || 'north');
    const rotW = steps % 2 === 1 ? Math.max(1, Number(bp?.depth || 8)) : Math.max(1, Number(bp?.width || 8));
    const rotD = steps % 2 === 1 ? Math.max(1, Number(bp?.width || 8)) : Math.max(1, Number(bp?.depth || 8));
    const h = Math.max(1, Number(bp?.height || 8));
    return {
      minX: anchor.x,
      maxX: anchor.x + rotW - 1,
      minY: anchor.y,
      maxY: anchor.y + h - 1,
      minZ: anchor.z,
      maxZ: anchor.z + rotD - 1,
    };
  }

  function loadBuiltinBlueprintsSync() {
    if (fs.existsSync(catalogPath)) {
      try {
        const list = JSON.parse(fs.readFileSync(catalogPath, 'utf-8'));
        for (const entry of Array.isArray(list) ? list : []) {
          const norm = normalizeJsonBlueprint(entry);
          if (norm) catalogMap.set(norm.id, norm);
        }
      } catch (err) {
        console.warn('[MillenaireBuilder] 读取主蓝图目录失败:', err.message);
      }
    }
    loadMarvelBlueprintIntoCatalog();
  }

  function loadMarvelBlueprintIntoCatalog() {
    if (!marvelBlueprintPath || !fs.existsSync(marvelBlueprintPath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(marvelBlueprintPath, 'utf-8'));
      const norm = normalizeJsonBlueprint(parsed, 'norman_notre_dame');
      if (norm) {
        norm.hidden = true;
        norm.marvel = true;
        catalogMap.set(norm.id, norm);
      }
    } catch (err) {
      console.warn('[MillenaireBuilder] 读取奇观蓝图失败:', err.message);
    }
  }

  async function loadAllBlueprints({ reloadBuiltin = true } = {}) {
    if (reloadBuiltin || catalogMap.size === 0) {
      catalogMap.clear();
      loadBuiltinBlueprintsSync();
    }

    if (fs.existsSync(customBlueprintsDir)) {
      const files = fs.readdirSync(customBlueprintsDir);
      for (const fileName of files) {
        const ext = path.extname(fileName).toLowerCase();
        if (!['.nbt', '.schem', '.json'].includes(ext)) continue;
        const fullPath = path.join(customBlueprintsDir, fileName);
        try {
          if (ext === '.json') {
            const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
            const items = Array.isArray(parsed) ? parsed : [parsed];
            for (const item of items) {
              const norm = normalizeJsonBlueprint(item, path.basename(fileName, '.json'));
              if (norm) catalogMap.set(norm.id, norm);
            }
          } else {
            const buf = fs.readFileSync(fullPath);
            const bp = await parseSchematicBuffer(buf, { fileName });
            if (bp) catalogMap.set(bp.id, bp);
          }
        } catch (err) {
          console.warn(`[MillenaireBuilder] 解析自定义蓝图 ${fileName} 跳过:`, err.message);
        }
      }
    }
    return [...catalogMap.values()];
  }

  // 启动时仅同步解析内置 JSON 一次，异步增量追加自定义 .nbt/.schem，避免双重解析 25k+ 块大蓝图
  loadBuiltinBlueprintsSync();
  const initialCustomReady = loadAllBlueprints({ reloadBuiltin: false }).catch(() => []);

  function syncWarehouses() {
    if (!baseState?.setWarehouses || !storeLoadedOk) return;
    const warehouses = [];
    const containers = [];
    for (const b of store.buildings) {
      if (b.blueprintId !== 'geminicat_warehouse' || b.status === 'demolishing') continue;
      const bp = catalogMap.get(b.blueprintId);
      const { anchor, facing } = b;
      const bounds = bp ? computePlannedBounds(bp, anchor, facing) : {
        minX: anchor.x, maxX: anchor.x + b.width - 1,
        minY: anchor.y, maxY: anchor.y + b.height - 1,
        minZ: anchor.z, maxZ: anchor.z + b.depth - 1,
      };
      const world = b.world || 'world', dimension = getRecordDimension(b);
      warehouses.push({ id: b.id, world, dimension, anchor, ...bounds });
      if (!bp) continue;
      const plan = buildTransformedPlan(bp, { anchor, facing, targetLevel: b.level ?? 0, isUpgrade: false });
      const activeWarehouseKeys = new Set();
      for (const t of [...plan.pass1, ...plan.pass2]) {
        if (t.isAirCarve || !['chest', 'trapped_chest', 'barrel'].includes(stripNamespace(t.name))) continue;
        const p = new Vec3(t.wx, t.wy, t.wz);
        activeWarehouseKeys.add(`${p.x},${p.y},${p.z}`);
        const live = world === liveWorld() && dimension === getCurrentBotDimension() && bot?.blockAt?.(p);
        // Unloaded chunks retain their blueprint coordinates for navigation.
        if (!live || ['chest', 'trapped_chest', 'barrel'].includes(live.name)) containers.push(p);
      }
      // 升级仓库拆掉旧版二楼/屋顶箱后，顺手移除不再存在的仓库内旧箱记录
      if (world === liveWorld() && dimension === getCurrentBotDimension() && typeof baseState.removeSharedChest === 'function') {
        for (const rec of baseState.getSharedChests?.() || []) {
          if (!baseState.isWarehouseChest(rec, [{ ...bounds }])) continue;
          const live = bot?.blockAt?.(new Vec3(rec.x, rec.y, rec.z));
          if (live && !['chest', 'trapped_chest', 'barrel'].includes(live.name) && !activeWarehouseKeys.has(`${rec.x},${rec.y},${rec.z}`)) {
            baseState.removeSharedChest(rec);
          }
        }
      }
    }
    baseState.setWarehouses(warehouses);
    for (const p of containers) {
      if (!isTempChestPos(p)) baseState.registerSharedChest(p);
    }
  }

  function resolveStepDelay(bp = null) {
    const val =
      typeof getStepDelayMs === 'function'
        ? Number(getStepDelayMs())
        : Number(process.env.BUILD_STEP_DELAY_MS || 140);
    const resolved = Number.isFinite(val) && val >= 0 ? val : 140;
    return bp?.marvel ? Math.min(resolved, 50) : resolved;
  }

  function findBlueprint(idOrName) {
    if (!idOrName) return null;
    if (catalogMap.has(idOrName)) return catalogMap.get(idOrName);
    const lower = String(idOrName).trim().toLowerCase();
    for (const bp of catalogMap.values()) {
      if (bp.id.toLowerCase() === lower || bp.name.toLowerCase() === lower) {
        return bp;
      }
    }
    for (const bp of catalogMap.values()) {
      if (bp.name.toLowerCase().includes(lower) || bp.id.toLowerCase().includes(lower)) {
        return bp;
      }
    }
    return null;
  }

  function getCatalogSummaries({ includeHidden = false } = {}) {
    return [...catalogMap.values()]
      .filter((bp) => includeHidden || !bp.hidden)
      .map((bp) => {
        const maxLevel = bp.levels.reduce((m, l) => Math.max(m, Number(l.level || 0)), 0);
        const totalBlocks = bp.levels.reduce((acc, l) => acc + (l.blocks?.length || 0), 0);
        return {
          id: bp.id,
          name: bp.name,
          culture: bp.culture,
          icon: bp.icon,
          category: bp.category,
          hidden: Boolean(bp.hidden),
          marvel: Boolean(bp.marvel),
          oneTimeExclusive: Boolean(bp.oneTimeExclusive),
          building_orientation: Number(bp.building_orientation || 0),
          ground_level: Number.isFinite(Number(bp.ground_level)) ? Number(bp.ground_level) : -1,
          shop: bp.shop || '',
          shopSummary: bp.shopSummary || '',
          width: bp.width,
          height: bp.height,
          depth: bp.depth,
          maxLevel,
          totalBlocks,
          levels: bp.levels.map((l) => ({
            level: l.level,
            blockCount: l.blocks?.length || 0,
            footprint: l.footprint,
          })),
        };
      });
  }

  function getStatus() {
    const job = store.activeJob;
    return {
      building: buildingLock,
      paused: Boolean(paused || job?.paused),
      activeJob: job
        ? {
            id: job.id,
            jobId: job.jobId,
            world: job.world,
            lastError: job.lastError,
            name: job.name,
            level: job.level,
            placed: job.placed,
            total: job.total,
            phase: job.phase,
            currentLayer: job.currentLayer ?? 0,
            blockIndex: job.blockIndex ?? 0,
            pausedReason: job.pausedReason || null,
            tempChest: job.tempChest || null,
            scaffoldCount: Array.isArray(job.scaffolds) ? job.scaffolds.length : 0,
            stats: job.stats || null,
            anchor: job.anchor,
            facing: job.facing,
          }
        : null,
      buildings: [...store.buildings],
    };
  }

  function isTempChestPos(pos) {
    if (!pos) return false;
    return [store.activeJob?.tempChest, ...(store.pendingChests || [])].some(tc =>
      tc && getRecordDimension(tc) === getCurrentBotDimension() && (tc.world || 'world') === liveWorld() &&
      [tc.primary, tc.secondary].some(p => samePos(p, pos)));
  }

  function isInsideExistingBuilding(wx, wy, wz, pad = 1, { includeActiveJob = false, except = null } = {}) {
    for (const b of store.buildings) {
      const a = b.anchor;
      if (b === except || !a || getRecordDimension(b) !== getCurrentBotDimension() || (b.world || 'world') !== liveWorld()) continue;
      const w = b.width || 8;
      const h = b.height || 8;
      const d = b.depth || 8;
      if (
        wx >= a.x - pad &&
        wx <= a.x + w - 1 + pad &&
        wz >= a.z - pad &&
        wz <= a.z + d - 1 + pad &&
        wy >= a.y - 2 &&
        wy <= a.y + h + 1
      ) {
        return true;
      }
    }
    if (includeActiveJob && store.activeJob?.anchor) {
      const job = store.activeJob;
      const a = job.anchor;
      const bp = findBlueprint(job.id);
      let w = 16;
      let h = 12;
      let d = 16;
      if (bp) {
        const steps = computeRotationSteps(bp.building_orientation, job.facing || 'north');
        w = steps % 2 === 1 ? bp.depth : bp.width;
        d = steps % 2 === 1 ? bp.width : bp.depth;
        h = bp.height || 12;
      }
      if (
        wx >= a.x - pad &&
        wx <= a.x + w - 1 + pad &&
        wz >= a.z - pad &&
        wz <= a.z + d - 1 + pad &&
        wy >= a.y - 2 &&
        wy <= a.y + h + 1
      ) {
        return true;
      }
    }
    return false;
  }

  function getResumableJob() {
    const job = store.activeJob;
    if (!job || !job.id || !job.anchor) return null;
    if (['manual', 'repair'].includes(job.pausedReason)) return null;
    return job;
  }

  function getProtectedRegionSpecs() {
    const specs = [];
    for (const b of store.buildings) {
      if (!b?.anchor) continue;
      const isMarvel = Boolean(b.marvel || findBlueprint(b.blueprintId)?.marvel);
      specs.push({
        id: b.id || `${b.blueprintId}@${b.anchor.x},${b.anchor.y},${b.anchor.z}`,
        name: b.name || b.blueprintId,
        minX: b.anchor.x,
        minY: b.anchor.y,
        minZ: b.anchor.z,
        maxX: b.anchor.x + Math.max(1, Number(b.width || 8)) - 1,
        maxY: b.anchor.y + Math.max(1, Number(b.height || 8)) - 1,
        maxZ: b.anchor.z + Math.max(1, Number(b.depth || 8)) - 1,
        buffer: isMarvel ? 12 : 8,
      });
    }
    const job = store.activeJob;
    if (job?.anchor) {
      const bp = findBlueprint(job.id);
      if (bp) {
        const steps = computeRotationSteps(bp.building_orientation, job.facing || 'north');
        const rotW = steps % 2 === 1 ? bp.depth : bp.width;
        const rotD = steps % 2 === 1 ? bp.width : bp.depth;
        specs.push({
          id: `site-${job.jobId || job.id}`,
          temporary: true,
          name: job.name || job.id,
          minX: job.anchor.x,
          minY: job.anchor.y,
          minZ: job.anchor.z,
          maxX: job.anchor.x + Math.max(1, rotW) - 1,
          maxY: job.anchor.y + Math.max(1, bp.height || 8) - 1,
          maxZ: job.anchor.z + Math.max(1, rotD) - 1,
          buffer: bp.marvel ? 12 : 8,
        });
      }
    }
    return specs;
  }

  const jobTag = jobId => `PublicBukkitValues:{"geminivillagewand:geminicat_build":"${jobId}"}`;

  async function cleanupBuildMaterials() {
    const id = store.activeJob?.jobId;
    if (id && bot?.username) bot.chat(`/minecraft:clear ${bot.username} *[minecraft:custom_data~{ ${jobTag(id)} }]`);
  }

  // Paper verifies the tile PDC and item PDC on its main thread. Never clear a coordinate by itself.
  function crateCommand(action, tc) {
    const p = tc.primary;
    if (tc.dimension !== getCurrentBotDimension() || tc.world !== liveWorld() ||
        !bot?.blockAt?.(new Vec3(p.x,p.y,p.z))) return;
    bot.chat(`/millprotect crate ${action} ${tc.jobId} ${tc.world} ${p.x} ${p.y} ${p.z}`);
  }

  function syncCancelledMarvel() {
    if (store.cancelledMarvelId) bot?.chat?.(`/millprotect refund ${store.cancelledMarvelId}`);
  }

  function retryChestCleanup() {
    for (const tc of store.pendingChests || []) crateCommand('cleanup', tc);
  }

  function confirmChestCleanup({ jobId, world, result }) {
    const pending = store.pendingChests || [];
    const tc = pending.find(c => c.jobId === jobId && c.world === world);
    if (!tc || !['removed','private','replaced'].includes(result)) return fail('unknown_chest','施工箱回执无效。');
    if (result !== 'removed') say?.(`${coord(tc.primary)} 有私人物品或箱体已变更，已保留，请检查取回。`);
    store.pendingChests = pending.filter(c => c !== tc);
    if (!saveStore()) store.pendingChests = pending;
    return { ok: true };
  }

  async function cleanupTempChestAndMaterials() {
    const job = store.activeJob;
    const tc = job?.tempChest;
    if (tc && tc.jobId === job.jobId && tc.jobId && tc.placedByJob) {
      (store.pendingChests ||= []).push(tc);
      job.tempChest = null;
      if (!saveStore()) {
        store.pendingChests.pop();
        job.tempChest = tc;
        throw new Error('无法保存待清理施工箱。');
      }
      retryChestCleanup();
    } else if (tc) {
      say?.('旧施工箱没有归属标记，已保留，请自行检查。');
    }
    await cleanupBuildMaterials();
  }

  async function cleanupScaffolds() {
    const list = Array.isArray(store.activeJob?.scaffolds) ? [...store.activeJob.scaffolds] : [];
    if (!list.length) return;
    if (bot?.entity?.position && store.activeJob?.anchor) {
      const anchorY = Number(store.activeJob.anchor.y || 64);
      if (bot.entity.position.y > anchorY + 2.2) {
        try {
          await gotoWithAbort(
            bot,
            new GoalNear(store.activeJob.anchor.x - 1, anchorY, store.activeJob.anchor.z - 1, 2),
            { allowClearFoliage: true, timeoutMs: 5000, thinkTimeout: 900, stuckTimeoutMs: 1600 }
          );
        } catch {
          // best-effort descent
        }
      }
    }
    // 先拆梯子再拆脚手架方块，且严格自顶向下拆除
    list.sort((a, b) => {
      if (b.y !== a.y) return b.y - a.y;
      const aLadder = a.kind === 'ladder' ? 0 : 1;
      const bLadder = b.kind === 'ladder' ? 0 : 1;
      return aLadder - bLadder;
    });
    ensureCommandFeedbackDisabled(bot);
    for (const sc of list) {
      const pos = new Vec3(sc.x, sc.y, sc.z);
      const blk = bot?.blockAt?.(pos);
      if (!blk || !['ladder', 'oak_planks', 'scaffolding'].includes(blk.name)) {
        continue;
      }
      try {
        replaceChecked(pos, 'minecraft:air');
      } catch {
        // ignore
      }
      await sleep(30);
    }
    if (store.activeJob) {
      store.activeJob.scaffolds = [];
      saveStore();
    }
  }

  function isSafeTempChestGround(blk) {
    if (!blk) return false;
    if (AIR_NAMES.has(blk.name) || CLEAR_REPLACEABLE_UNDERFOOT.has(blk.name)) return false;
    if (isProtectedClearingBlock(blk.name) || isContainerBlockName(blk.name) || isMillenaireCustomNoteBlock(blk)) {
      return false;
    }
    return blk.boundingBox === 'block';
  }

  function isSafeTempChestAir(blk) {
    if (!blk) return false;
    if (isProtectedClearingBlock(blk.name) || isContainerBlockName(blk.name) || isMillenaireCustomNoteBlock(blk)) {
      return false;
    }
    return AIR_NAMES.has(blk.name) || CLEAR_REPLACEABLE_UNDERFOOT.has(blk.name);
  }

  function chooseTempChestPlacement(plan, anchor, dimension = 'overworld') {
    const surfaceY = anchor.y - (plan.groundYOffset || 0);
    const chestAnchor = { x: anchor.x, y: surfaceY, z: anchor.z };
    const ringCandidates = [];
    for (let offset = 2; offset <= 4; offset++) {
      if (offset === 2) {
        ringCandidates.push(...buildTempChestCandidates(plan.rotWidth, plan.rotDepth, chestAnchor));
      } else {
        ringCandidates.push(
          { x: chestAnchor.x - offset, z: chestAnchor.z, x2: chestAnchor.x - offset, z2: chestAnchor.z + 1, facing: 'west', type1: 'right', type2: 'left' },
          { x: chestAnchor.x + plan.rotWidth + offset - 1, z: chestAnchor.z + 1, x2: chestAnchor.x + plan.rotWidth + offset - 1, z2: chestAnchor.z, facing: 'east', type1: 'right', type2: 'left' },
          { x: chestAnchor.x, z: chestAnchor.z - offset, x2: chestAnchor.x + 1, z2: chestAnchor.z - offset, facing: 'north', type1: 'right', type2: 'left' },
          { x: chestAnchor.x + 1, z: chestAnchor.z + plan.rotDepth + offset - 1, x2: chestAnchor.x, z2: chestAnchor.z + plan.rotDepth + offset - 1, facing: 'south', type1: 'right', type2: 'left' }
        );
      }
    }

    for (const c of ringCandidates) {
      const p1 = new Vec3(c.x, surfaceY, c.z);
      const p2 = new Vec3(c.x2, surfaceY, c.z2);
      if (isInsideExistingBuilding(c.x, surfaceY, c.z, 0) || isInsideExistingBuilding(c.x2, surfaceY, c.z2, 0)) {
        continue;
      }
      const chestBounds = {
        minX: Math.min(c.x, c.x2),
        maxX: Math.max(c.x, c.x2),
        minY: surfaceY - 1,
        maxY: surfaceY + 1,
        minZ: Math.min(c.z, c.z2),
        maxZ: Math.max(c.z, c.z2),
      };
      if (intersectsProtectedNotreDame(chestBounds, dimension, 2)) {
        continue;
      }

      const b1 = bot?.blockAt?.(p1);
      const b2 = bot?.blockAt?.(p2);
      const b1Below = bot?.blockAt?.(p1.offset(0, -1, 0));
      const b2Below = bot?.blockAt?.(p2.offset(0, -1, 0));
      const b1Above = bot?.blockAt?.(p1.offset(0, 1, 0));
      const b2Above = bot?.blockAt?.(p2.offset(0, 1, 0));

      // All 6 blocks (ground, chest, above for both columns) MUST be loaded and safe
      if (!b1 || !b2 || !b1Below || !b2Below || !b1Above || !b2Above) {
        continue;
      }
      if (
        isSafeTempChestGround(b1Below) &&
        isSafeTempChestGround(b2Below) &&
        isSafeTempChestAir(b1) &&
        isSafeTempChestAir(b2) &&
        isSafeTempChestAir(b1Above) &&
        isSafeTempChestAir(b2Above)
      ) {
        return {
          ...c,
          surfaceY,
          needFloor1: false,
          needFloor2: false,
        };
      }
    }
    return null;
  }

  async function ensureTempConstructionChest(plan, anchor, signal) {
    checkAborted(signal);
    const job = store.activeJob;
    if (job.tempChest) return job.tempChest.jobId === job.jobId ? job.tempChest : null;
    const spot = chooseTempChestPlacement(plan, anchor, job.dimension);
    if (!spot) return null;
    // Single barrel prevents merging with a player's adjacent chest.
    const tc = { jobId: job.jobId, world: job.world, dimension: job.dimension, placedByJob: true,
      primary: { x: spot.x, y: spot.surfaceY, z: spot.z } };
    job.tempChest = tc;
    if (!saveStore()) {
      job.tempChest = null;
      throw new Error('无法记录施工箱归属。');
    }
    crateCommand('create', tc);
    return tc;
  }

  function isJobItem(item) {
    const raw = item.componentMap?.get('custom_data') || item.components?.find(c => c.type === 'custom_data');
    const data = raw?.data ?? raw ?? item.custom_data;
    const tag = data?.type ? nbt.simplify(data) : data;
    return hasBuildTag(item) && tag?.PublicBukkitValues?.['geminivillagewand:geminicat_build'] === store.activeJob?.jobId;
  }

  function getBotBuildInventoryCounts() {
    const counts = new Map();
    for (const item of bot?.inventory?.items?.() ?? []) {
      if (isJobItem(item)) {
        counts.set(item.name, (counts.get(item.name) || 0) + item.count);
      }
    }
    return counts;
  }

  function getBotFreeInventorySlots() {
    const used = (bot?.inventory?.items?.() ?? []).length;
    return Math.max(0, 36 - used);
  }

  async function flushBatchedClear(consumedMap, itemName = null) {
    if (!bot?.username || !consumedMap) return;
    ensureCommandFeedbackDisabled(bot);
    const targets = itemName ? [[itemName, consumedMap.get(itemName) || 0]] : [...consumedMap.entries()];
    for (const [name, qty] of targets) {
      if (qty <= 0) continue;
      try {
        bot.chat(`/minecraft:clear ${bot.username} minecraft:${name}[minecraft:custom_data~{ ${jobTag(store.activeJob.jobId)} }] ${qty}`);
      } catch {
        // ignore
      }
      consumedMap.set(name, 0);
      await sleep(35);
    }
  }

  async function restockLayerFromTempChest(neededMap, tempChest, signal, { consumedMap = null } = {}) {
    checkAborted(signal);
    if (!bot?.username || !neededMap || !neededMap.size) return;
    ensureCommandFeedbackDisabled(bot);

    if (consumedMap) {
      await flushBatchedClear(consumedMap);
    }

    const invCounts = getBotBuildInventoryCounts();
    let freeSlots = getBotFreeInventorySlots();
    const missingFromBot = [];
    for (const [itemName, needQty] of neededMap.entries()) {
      const have = invCounts.get(itemName) || 0;
      if (have < needQty) {
        missingFromBot.push({ itemName, missing: needQty - have });
      }
    }

    if (!missingFromBot.length && freeSlots >= 4) {
      return;
    }

    if (tempChest && freeSlots < 6) {
      crateCommand('stash', tempChest);
      await sleep(180);
    }

    // 兜底：若施工箱不可达，仍严格按空槽位限流补给（绝不溢出背包）
    for (const { itemName, missing } of missingFromBot) {
      freeSlots = getBotFreeInventorySlots();
      if (freeSlots <= 4) break;
      const maxBatch = getItemMaxStack(itemName);
      const allowedQty = Math.min(missing, (freeSlots - 4) * maxBatch);
      let rem = allowedQty;
      while (rem > 0) {
        const qty = Math.min(rem, maxBatch);
        bot.chat(
          `/minecraft:give ${bot.username} minecraft:${itemName}[minecraft:enchantments={"minecraft:vanishing_curse":1},minecraft:custom_data={${jobTag(store.activeJob.jobId)}}] ${qty}`
        );
        rem -= qty;
        await sleep(55);
      }
    }
    await sleep(180);
  }

  async function equipBuildItem(blockName, { tempChest = null, signal = null, consumedMap = null } = {}) {
    const itemName = mapBlockToItemName(blockName);
    if (!itemName) return null;
    let found = bot.inventory?.items?.().find((i) => i.name === itemName && isJobItem(i));
    if (!found && bot.username) {
      const needMap = new Map([[itemName, Math.min(32, getItemMaxStack(itemName))]]);
      await restockLayerFromTempChest(needMap, tempChest, signal, { consumedMap });
      found = bot.inventory?.items?.().find((i) => i.name === itemName && isJobItem(i));
    }
    if (found) {
      try {
        await bot.equip(found, 'hand');
      } catch {
        return null;
      }
    }
    return found || null;
  }

  /** 高空/屋顶施工脚手架保障：不可达时在外围清晰空位搭设可攀爬脚手架（木板+梯子）并持久化位置 */
  async function ensureReachableForBuild(worldPos, plan, anchor, signal) {
    const reachable = await walkToReachable(bot, worldPos, signal);
    if (reachable) return true;

    const botPos = bot.entity?.position;
    if (!botPos) return false;

    const dyFromAnchor = worldPos.y - anchor.y;
    if (!store.activeJob?.isUpgrade && dyFromAnchor >= 3 && botPos.distanceTo(worldPos.offset(0.5, 0.5, 0.5)) > 5.2) {
      // 在建筑外围找离目标点最近的可落脚点搭设临时脚手架柱+梯子
      const perimeterSpots = [];
      for (let x = anchor.x - 1; x <= anchor.x + plan.rotWidth; x++) {
        perimeterSpots.push({ x, z: anchor.z - 1, ladderDx: 0, ladderDz: -1, facing: 'north' });
        perimeterSpots.push({ x, z: anchor.z + plan.rotDepth, ladderDx: 0, ladderDz: 1, facing: 'south' });
      }
      for (let z = anchor.z; z < anchor.z + plan.rotDepth; z++) {
        perimeterSpots.push({ x: anchor.x - 1, z, ladderDx: -1, ladderDz: 0, facing: 'west' });
        perimeterSpots.push({ x: anchor.x + plan.rotWidth, z, ladderDx: 1, ladderDz: 0, facing: 'east' });
      }
      perimeterSpots.sort((a, b) => {
        const da = Math.hypot(a.x - worldPos.x, a.z - worldPos.z);
        const db = Math.hypot(b.x - worldPos.x, b.z - worldPos.z);
        return da - db;
      });

      const existingScaffolds = Array.isArray(store.activeJob?.scaffolds) ? store.activeJob.scaffolds : [];
      const existingPlankCols = new Set(
        existingScaffolds.filter((s) => s.kind === 'plank').map((s) => `${s.x},${s.z}`)
      );
      const isValidScaffoldSpot = (sp) => {
        if (isTempChestPos({ x: sp.x, y: anchor.y, z: sp.z })) return false;
        if (isTempChestPos({ x: sp.x + sp.ladderDx, y: anchor.y, z: sp.z + sp.ladderDz })) return false;
        if (isInsideExistingBuilding(sp.x, anchor.y, sp.z, 0)) return false;
        return Math.hypot(sp.x - worldPos.x, sp.z - worldPos.z) <= 4.5 &&
          Math.hypot(sp.x + 0.5 - botPos.x, sp.z + 0.5 - botPos.z) <= 4.5;
      };
      // 优先复用/加高外围已有脚手架柱，避免在建筑周围重复立柱
      const chosen =
        perimeterSpots.find((sp) => existingPlankCols.has(`${sp.x},${sp.z}`) && isValidScaffoldSpot(sp)) ||
        perimeterSpots.find(isValidScaffoldSpot);

      if (chosen) {
        const targetTopY = Math.max(anchor.y + 1, worldPos.y - 2);
        const scaffolds = Array.isArray(store.activeJob?.scaffolds) ? store.activeJob.scaffolds : [];
        const existingKeys = new Set(scaffolds.map((s) => `${s.x},${s.y},${s.z}`));
        ensureCommandFeedbackDisabled(bot);

        for (let y = anchor.y; y <= targetTopY; y++) {
          checkAborted(signal);
          const colBlk = bot.blockAt(new Vec3(chosen.x, y, chosen.z));
          if (colBlk && CLEAR_REPLACEABLE_UNDERFOOT.has(colBlk.name)) {
            replaceChecked(colBlk.position, 'minecraft:oak_planks', signal);
            const k = `${chosen.x},${y},${chosen.z}`;
            if (!existingKeys.has(k)) {
              scaffolds.push({ x: chosen.x, y, z: chosen.z, kind: 'plank' });
              existingKeys.add(k);
            }
          }
          const lx = chosen.x + chosen.ladderDx;
          const lz = chosen.z + chosen.ladderDz;
          const ladBlk = bot.blockAt(new Vec3(lx, y, lz));
          if (ladBlk && CLEAR_REPLACEABLE_UNDERFOOT.has(ladBlk.name)) {
            replaceChecked(ladBlk.position, `minecraft:ladder[facing=${chosen.facing}]`, signal);
            const lk = `${lx},${y},${lz}`;
            if (!existingKeys.has(lk)) {
              scaffolds.push({ x: lx, y, z: lz, kind: 'ladder' });
              existingKeys.add(lk);
            }
          }
          await sleep(45);
        }
        if (store.activeJob) {
          store.activeJob.scaffolds = scaffolds;
          saveStore();
        }
        await sleep(160);
        try {
          await gotoWithAbort(bot, new GoalNear(chosen.x, targetTopY + 1, chosen.z, 1), {
            allowClearFoliage: true,
            timeoutMs: 2200,
            thinkTimeout: 1200,
            stuckTimeoutMs: 2200,
            signal,
          });
        } catch (err) {
          if (err?.name === 'AbortError' || signal?.aborted) throw err;
        }
      }
    }
  }

  let activeUpgradeOwnedBlocks = null;
  function isOwnedUpgradeBlock(pos, blockName) {
    return Boolean(activeUpgradeOwnedBlocks && blockName && activeUpgradeOwnedBlocks.get(`${pos.x},${pos.y},${pos.z}`) === blockName);
  }

  // Beds and workbenches are ordinary replaceable parts of the building.
  function protectedContents(name) {
    return isProtectedClearingBlock(name) && !name.endsWith('_bed') && name !== 'crafting_table';
  }

  function checkBuildingConnection() {
    const job = store.activeJob;
    if (!job || bot._client?.ended || getCurrentBotDimension() !== job.dimension || liveWorld() !== job.world) {
      throw new Error('施工连接或世界已变化');
    }
  }

  function checkedBlock(pos) {
    checkBuildingConnection();
    const block = bot.blockAt(pos);
    if (!block) throw new Error(`区块未加载 ${coord(pos)}`);
    if (protectedContents(block.name) && !isOwnedUpgradeBlock(pos, block.name)) {
      throw new Error(`受保护方块 ${block.name} ${coord(pos)}`);
    }
    return block;
  }

  function replaceChecked(pos, target, signal, mode = 'replace') {
    checkAborted(signal);
    const block = checkedBlock(pos);
    // 补块和脚手架也经过这里。若坑沿无法落脚，可随地板一起抬高一格。
    if (target !== 'minecraft:air' && isInsideVoxel(bot.entity?.position, pos.x, pos.y, pos.z)) {
      const above = pos.offset(0, 1, 0);
      const solid = bot.registry?.blocksByName?.[stripNamespace(target.split('[')[0])]?.boundingBox === 'block';
      const spot = escapeSpots(bot, pos).next().value ??
        (solid && clearStandingSpace(bot, above) ? above : null);
      if (!spot || !bot.username) return;
      escapeTeleport(bot, spot);
    }
    // Compare again on the server, after the network round trip.
    const xyz = `${pos.x} ${pos.y} ${pos.z}`;
    const effectiveMode = isOwnedUpgradeBlock(pos, block.name) ? 'destroy' : mode;
    bot.chat(`/minecraft:execute if block ${xyz} minecraft:${block.name} run minecraft:setblock ${xyz} ${target} ${effectiveMode}`);
  }

  function taskMatches(task) {
    const pos = new Vec3(task.wx, task.wy, task.wz);
    if (task.isAirCarve) return AIR_NAMES.has(bot.blockAt(pos)?.name);
    const name = stripNamespace(task.name);
    if (protectedContents(name)) return bot.blockAt(pos)?.name === name;
    return isBlockMatchingTarget(bot, pos, task.name, task.props);
  }

  function placementTarget(task) {
    const props = stripNamespace(task.name) === 'note_block' && task.props
      ? { powered: 'true', ...task.props } : task.props;
    return formatSetblockTarget(task.name, props);
  }

  // Share the two retries between placement and the final sweep for late updates.
  const retries = new WeakMap();
  async function verifyPlacement(task, signal, finalSweep = false) {
    checkAborted(signal);
    const pos = new Vec3(task.wx, task.wy, task.wz);
    if (taskMatches(task)) return;
    for (let n = retries.get(task) || 0; n <= 2; n++) {
      await sleep(50);
      checkAborted(signal);
      if (taskMatches(task)) return;
      const block = bot.blockAt(pos);
      checkBuildingConnection();
      if (n === 2 || !block || (protectedContents(block.name) && !isOwnedUpgradeBlock(pos, block.name))) {
        const stats = store.activeJob.stats;
        stats.placementWarnings = (stats.placementWarnings || 0) + 1;
        retries.set(task, 3);
        return;
      }
      retries.set(task, n + 1);
      const target = task.isAirCarve ? 'minecraft:air' : placementTarget(task);
      if (finalSweep) {
        await walkToReachable(bot, pos, signal);
        if (taskMatches(task)) return;
        await faceAndSwing(bot, pos, signal);
        finalSweep = false;
      }
      replaceChecked(pos, target, signal, 'strict');
    }
  }

  async function placePair(first, second, signal, stats, consumedMap, tempChest) {
    const missing = [first, second].filter(t => !taskMatches(t));
    if (!missing.length) return;
    const pos = new Vec3(missing[0].wx, missing[0].wy, missing[0].wz);
    await walkToReachable(bot, pos, signal);
    await stepAsideIfInside(bot, second.wx, second.wy, second.wz, signal);
    await equipBuildItem(first.name, { tempChest, signal, consumedMap });
    await faceAndSwing(bot, pos, signal);
    for (const t of missing) checkedBlock(new Vec3(t.wx, t.wy, t.wz));
    for (const t of missing) {
      replaceChecked(new Vec3(t.wx, t.wy, t.wz), formatSetblockTarget(t.name, t.props), signal, 'strict');
      stats.setblockFallback++;
    }
    // Both halves must be sent before checking either one.
    await sleep(100);
    for (const t of [first, second]) await verifyPlacement(t, signal);
    const item = mapBlockToItemName(first.name);
    if (item) consumedMap.set(item, (consumedMap.get(item) || 0) + 1);
  }

  async function placeSingleBlockTask(
    task,
    stepDelayMs,
    signal,
    { preferPhysicalCube = true, tempChest = null, consumedMap = null, plan = null, anchor = null, stats = null } = {}
  ) {
    checkAborted(signal);
    const worldPos = new Vec3(task.wx, task.wy, task.wz);

    if (task.isAirCarve) {
      const curBlk = bot.blockAt(worldPos);
      if (curBlk && AIR_NAMES.has(curBlk.name)) return true;
      checkedBlock(worldPos);
      if (plan && anchor) {
        await ensureReachableForBuild(worldPos, plan, anchor, signal);
      } else {
        await walkToReachable(bot, worldPos, signal);
      }
      try {
        await bot.lookAt(worldPos.offset(0.5, 0.5, 0.5), true);
        if (bot.canDigBlock(curBlk) && bot.entity.position.distanceTo(worldPos) <= 4.6) {
          await equipBestToolForBlock(bot, curBlk, { baseState });
          await bot.dig(checkedBlock(worldPos), true);
        } else {
          bot.swingArm('right');
          replaceChecked(worldPos, 'minecraft:air', signal);
        }
      } catch {
        replaceChecked(worldPos, 'minecraft:air', signal);
      }
      if (stats) stats.airCarved = (stats.airCarved || 0) + 1;
      if (stepDelayMs > 0) await sleep(Math.min(stepDelayMs, 90));
      return verifyPlacement(task, signal);
    }

    if (taskMatches(task)) {
      if (stats) stats.skippedExisting = (stats.skippedExisting || 0) + 1;
      return true;
    }

    if (plan && anchor) {
      await ensureReachableForBuild(worldPos, plan, anchor, signal);
    } else {
      await walkToReachable(bot, worldPos, signal);
    }
    checkedBlock(worldPos);
    const equipped = await equipBuildItem(task.name, { tempChest, signal, consumedMap });

    const isCustomNoteBlock =
      stripNamespace(task.name) === 'note_block' &&
      task.props &&
      (task.props.instrument !== undefined || task.props.note !== undefined || task.props.powered !== undefined);

    await faceAndSwing(bot, worldPos, signal);

    const currentJobIsNotreDame = isProtectedNotreDame(null, store.activeJob?.id, store.activeJob?.id);
    if (
      !currentJobIsNotreDame &&
      intersectsProtectedNotreDame(
        { minX: task.wx, maxX: task.wx, minY: task.wy, maxY: task.wy, minZ: task.wz, maxZ: task.wz },
        getRecordDimension(store.activeJob),
        2
      )
    ) {
      throw new Error('工地靠近圣母院保护区。');
    }

    let placedPhysically = false;
    const canTryPlainPhysical = isPlainStateFreeCube(task.name, task.props);
    const canTryVerticalLog = !canTryPlainPhysical && isVerticalAxisLogOrWood(task.name, task.props);
    if (equipped && !isCustomNoteBlock && preferPhysicalCube && (canTryPlainPhysical || canTryVerticalLog)) {
      const existing = checkedBlock(worldPos);
      const spaceReady = CLEAR_REPLACEABLE_UNDERFOOT.has(existing.name);
      const adj = spaceReady
        ? (canTryVerticalLog ? findVerticalSolidNeighbor(bot, worldPos) : findAdjacentSolidNeighbor(bot, worldPos))
        : null;
      const dist = bot.entity?.position?.distanceTo(worldPos.offset(0.5, 0.5, 0.5)) ?? 99;
      if (adj && dist <= 4.5 && !isInsideVoxel(bot.entity?.position, task.wx, task.wy, task.wz)) {
        try {
          await bot.placeBlock(adj.neighbor, adj.face);
          await sleep(40);
          if (isBlockMatchingTarget(bot, worldPos, task.name, task.props)) {
            placedPhysically = true;
          }
        } catch {
          placedPhysically = false;
        }
      }
    }

    if (placedPhysically) {
      if (stats) stats.physicalPlaced = (stats.physicalPlaced || 0) + 1;
    } else {
      if (stats) stats.setblockFallback = (stats.setblockFallback || 0) + 1;
      const targetStr = placementTarget(task);
      // Neighbour updates can reset the powered bit encoding a custom texture.
      const strict = /note_block|torch|ladder|lantern|sign|banner|button|lever|carpet|pressure_plate/.test(task.name);
      replaceChecked(worldPos, targetStr, signal, strict ? 'strict' : 'replace');
      await verifyPlacement(task, signal);

      const usedItem = mapBlockToItemName(task.name);
      if (usedItem && consumedMap) {
        const nextCount = (consumedMap.get(usedItem) || 0) + 1;
        consumedMap.set(usedItem, nextCount);
        if (nextCount >= 16) {
          await flushBatchedClear(consumedMap, usedItem);
        }
      }
    }

    const short = stripNamespace(task.name);
    if ((short === 'chest' || short === 'trapped_chest' || short === 'barrel') && !isTempChestPos(worldPos)) {
      baseState?.upsertSharedChest?.(worldPos);
    }

    if (stepDelayMs > 0) {
      await sleep(stepDelayMs);
    }
    return taskMatches(task);
  }

  async function runStageClearingAndFoundation(bp, plan, anchor, completedSet, signal, { tempChest = null, consumedMap = null, stats = null } = {}) {
    const stepDelayMs = resolveStepDelay(bp);
    const surfaceY = anchor.y - (plan.groundYOffset || 0);

    // 先走到建造区外围边缘（使用地表高度 surfaceY，避免含地下室建筑寻路到地下）
    const perimeterPos = new Vec3(anchor.x, surfaceY, anchor.z - 2);
    if (bot.entity?.position && bot.entity.position.distanceTo(perimeterPos) > 6) {
      try {
        await gotoWithAbort(bot, new GoalNear(perimeterPos.x, perimeterPos.y, perimeterPos.z, 3), {
          allowClearFoliage: true,
          timeoutMs: 12000,
          signal,
        });
      } catch (err) {
        if (err.name === 'AbortError' || signal?.aborted) throw err;
      }
    }

    // Stage A.1: 自顶向下清理建筑范围内（dy >= 0）不匹配的障碍方块（严格跳过保护方块；
    // 对埋入地表/与地表平齐的底座与地下室层 wy < surfaceY，仅清理蓝图明确占用的实心或挖空位置，保留外围自然草地与未开挖土层）
    store.activeJob.phase = 'clearing';
    saveStore();

    for (let dy = plan.height - 1; dy >= 0; dy--) {
      for (let dz = 0; dz < plan.rotDepth; dz++) {
        for (let dx = 0; dx < plan.rotWidth; dx++) {
          checkAborted(signal);
          const wx = anchor.x + dx;
          const wy = anchor.y + dy;
          const wz = anchor.z + dz;
          if (
            !isProtectedNotreDame(null, bp.id, bp.id) &&
            intersectsProtectedNotreDame(
              { minX: wx, maxX: wx, minY: wy, maxY: wy, minZ: wz, maxZ: wz },
              getRecordDimension(store.activeJob),
              2
            )
          ) {
            continue;
          }
          const blk = checkedBlock(new Vec3(wx, wy, wz));
          if (AIR_NAMES.has(blk.name)) continue;

          const target = plan.allGrid.get(`${dx},${dy},${dz}`);
          if (wy < surfaceY && !target) {
            continue;
          }
          if (target && taskMatches(target)) {
            continue;
          }

          await walkToReachable(bot, blk.position, signal);
          try {
            await bot.lookAt(blk.position.offset(0.5, 0.5, 0.5), true);
            if (bot.canDigBlock(blk) && bot.entity.position.distanceTo(blk.position) <= 4.6) {
              await equipBestToolForBlock(bot, blk, { baseState });
              await bot.dig(checkedBlock(blk.position), true);
            } else {
              bot.swingArm('right');
              replaceChecked(blk.position, 'minecraft:air', signal);
            }
          } catch (err) {
            if (err?.name === 'AbortError' || signal?.aborted) throw err;
            replaceChecked(blk.position, 'minecraft:air', signal);
          }
          const cleared = { wx, wy, wz, name: 'minecraft:air', isAirCarve: true };
          await verifyPlacement(cleared, signal);
          if (stepDelayMs > 0) await sleep(Math.min(stepDelayMs, 90));
        }
      }
    }

    // Stage A.2: 建筑正下方悬空深层实体填充（最多向下探测 6 格至稳固地面，避免建筑悬空）
    store.activeJob.phase = 'foundation';
    saveStore();

    for (let dz = 0; dz < plan.rotDepth; dz++) {
      for (let dx = 0; dx < plan.rotWidth; dx++) {
        checkAborted(signal);
        const key = `found:${dx},${dz}`;
        if (completedSet.has(key)) continue;

        const hasFloorAbove = plan.allGrid.has(`${dx},0,${dz}`);
        if (!hasFloorAbove) continue;

        const wx = anchor.x + dx;
        const wz = anchor.z + dz;
        let lowestGapDepth = 0;
        for (let depth = 1; depth <= 6; depth++) {
          const cur = bot.blockAt(new Vec3(wx, anchor.y - depth, wz));
          if (!cur) throw new Error(`地基未加载 (${wx},${wz})`);
          if (!CLEAR_REPLACEABLE_UNDERFOOT.has(cur.name) && cur.boundingBox === 'block') {
            break;
          }
          lowestGapDepth = depth;
        }

        if (lowestGapDepth === 0) {
          completedSet.add(key);
          continue;
        }

        const floorBlk = plan.allGrid.get(`${dx},0,${dz}`);
        const topFillName =
          floorBlk && stripNamespace(floorBlk.name).includes('dirt')
            ? 'minecraft:dirt'
            : 'minecraft:cobblestone';

        for (let depth = lowestGapDepth; depth >= 1; depth--) {
          const wy = anchor.y - depth;
          const fillName = depth === 1 ? topFillName : 'minecraft:cobblestone';
          const fill = { wx, wy, wz, name: fillName, props: {} };
          await placeSingleBlockTask(
            fill,
            Math.min(stepDelayMs, 80),
            signal,
            { preferPhysicalCube: true, tempChest, consumedMap, stats }
          );
        }
        completedSet.add(key);
      }
    }

    // Stage A.3: 外围 1~2 格自然地形渐变削平/填坡，防止高低差时切出突兀垂直断层
    for (let dz = -2; dz <= plan.rotDepth + 1; dz++) {
      for (let dx = -2; dx <= plan.rotWidth + 1; dx++) {
        checkAborted(signal);
        if (dx >= 0 && dx < plan.rotWidth && dz >= 0 && dz < plan.rotDepth) continue;
        const ringDist = Math.max(
          dx < 0 ? -dx : dx >= plan.rotWidth ? dx - plan.rotWidth + 1 : 0,
          dz < 0 ? -dz : dz >= plan.rotDepth ? dz - plan.rotDepth + 1 : 0
        );
        if (ringDist < 1 || ringDist > 2) continue;

        const blendKey = `blend:${dx},${dz}`;
        if (completedSet.has(blendKey)) continue;

        const wx = anchor.x + dx;
        const wz = anchor.z + dz;
        if (isTempChestPos({ x: wx, y: surfaceY, z: wz })) continue;
        const bounds = { minX: wx, maxX: wx, minY: surfaceY - 4, maxY: surfaceY + 5, minZ: wz, maxZ: wz };
        if (intersectsProtectedNotreDame(bounds, getRecordDimension(store.activeJob), 2)) continue;
        if (isInsideExistingBuilding(wx, surfaceY, wz, 0)) continue;

        // 1) 削平过高的陡峭山坡（ring 1 允许到 surfaceY+1，ring 2 允许到 surfaceY+2）
        const maxAllowedY = surfaceY + ringDist;
        for (let wy = surfaceY + 5; wy > maxAllowedY; wy--) {
          const blk = bot.blockAt(new Vec3(wx, wy, wz));
          if (!blk) throw new Error(`区块未加载 (${wx},${wy},${wz})`);
          if (AIR_NAMES.has(blk.name)) continue;
          if (!NATURAL_TERRAIN_BLENDING.has(blk.name)) break;
          if (isProtectedClearingBlock(blk.name) || isMillenaireCustomNoteBlock(blk)) break;
          try {
            await walkToReachable(bot, blk.position, signal);
            if (bot.canDigBlock(blk) && bot.entity.position.distanceTo(blk.position) <= 4.6) {
              await equipBestToolForBlock(bot, blk, { baseState });
              await bot.dig(checkedBlock(blk.position), true);
            } else {
              replaceChecked(blk.position, 'minecraft:air', signal);
            }
          } catch (err) {
            if (err?.name === 'AbortError' || signal?.aborted) throw err;
            replaceChecked(blk.position, 'minecraft:air', signal);
          }
          const cleared = { wx, wy, wz, name: 'minecraft:air', isAirCarve: true };
          await verifyPlacement(cleared, signal);
        }

        // 2) 对紧贴建筑 1 格的深坑做阶梯渐变补土（避免门口/墙边踩空）
        if (ringDist === 1) {
          let gapDepth = 0;
          for (let depth = 1; depth <= 4; depth++) {
            const cur = bot.blockAt(new Vec3(wx, surfaceY - depth, wz));
            if (!cur) throw new Error(`地基未加载 (${wx},${wz})`);
            if (!CLEAR_REPLACEABLE_UNDERFOOT.has(cur.name) && cur.boundingBox === 'block') {
              break;
            }
            gapDepth = depth;
          }
          if (gapDepth >= 2) {
            for (let depth = gapDepth; depth >= 1; depth--) {
              const wy = surfaceY - depth;
              const fillName = depth === 1 ? 'minecraft:grass_block' : 'minecraft:dirt';
              const fill = { wx, wy, wz, name: fillName, props: {} };
              await placeSingleBlockTask(
                fill,
                Math.min(stepDelayMs, 70),
                signal,
                { preferPhysicalCube: depth > 1, tempChest, consumedMap, stats }
              );
            }
          }
        }

        completedSet.add(blendKey);
      }
    }
  }

  async function executeConstructionJob({ bp, anchor, facing, targetLevel, isUpgrade, externalSignal }) {
    if (buildingLock) {
      return { ok: false, reason: 'build_already_in_progress' };
    }

    await initialCustomReady;
    if (buildingLock) {
      return { ok: false, reason: 'build_already_in_progress' };
    }
    buildingLock = true;
    paused = false;
    const localController = new AbortController();
    activeAbortController = localController;

    const onExternalAbort = () => localController.abort();
    if (externalSignal) {
      if (externalSignal.aborted) localController.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const signal = localController.signal;

    const runPromise = (async () => {
      let completedSet = new Set();
      try {
        const currentDim = getCurrentBotDimension();
        const requiredDim = store.activeJob ? getRecordDimension(store.activeJob) : 'overworld';
        if (currentDim !== requiredDim) {
          return {
            ok: false,
            reason: 'wrong_dimension',
            currentDimension: currentDim,
            requiredDimension: requiredDim,
            message: `当前维度（${currentDim}）与建筑维度（${requiredDim}）不一致，已阻止施工喵~`,
          };
        }

        const plan = buildTransformedPlan(bp, { anchor, facing, targetLevel, isUpgrade });
        const manifest = computeMaterialManifest(plan, !isUpgrade);

        const isResumingSame =
          store.activeJob &&
          store.activeJob.id === bp.id &&
          Number(store.activeJob.level) === Number(targetLevel) &&
          store.activeJob.anchor?.x === anchor.x &&
          store.activeJob.anchor?.y === anchor.y &&
          store.activeJob.anchor?.z === anchor.z;

        if (isResumingSame && store.activeJob?.completedKeys !== undefined && store.activeJob?.completedKeys !== null) {
          if (!Array.isArray(store.activeJob.completedKeys)) {
            console.error('[MillenaireBuilder] 检测到损坏的断点 completedKeys（非数组），已隔离拒绝续建');
            store.activeJob.paused = true;
            store.activeJob.pausedReason = 'corrupt_checkpoint';
            saveStore();
            return { ok: false, reason: 'corrupt_checkpoint', message: '建造断点 completedKeys 已损坏，已安全隔离喵~' };
          }
          const safeKeys = store.activeJob.completedKeys.filter((k) => typeof k === 'string' && k.length > 0);
          if (safeKeys.length !== store.activeJob.completedKeys.length) {
            store.activeJob.completedKeys = safeKeys;
          }
          completedSet = new Set(safeKeys);
        } else {
          completedSet = new Set();
        }
        const consumedMap = new Map();

        const defaultStats = { physicalPlaced: 0, setblockFallback: 0, airCarved: 0, skippedExisting: 0 };
        if (!isResumingSame) return fail('job_changed', '任务已变更。');
        const job = store.activeJob;
        job.jobId ||= randomUUID();
        job.world ||= 'world';
        const previous = isUpgrade && store.buildings.find(b => b.id === job.buildingId ||
          (!job.buildingId && b.blueprintId === bp.id && samePos(b.anchor, anchor)));
        if (isUpgrade && (!previous || previous.status === 'demolishing')) throw new Error('升级目标已失效。');
        let scan = scanSite(bp, plan, job, previous);
        if (!scan.ok && scan.reason === 'unloaded' && bot?.entity?.position && bot.pathfinder) {
          const cx = Math.floor(anchor.x + plan.rotWidth / 2);
          const cz = Math.floor(anchor.z + plan.rotDepth / 2);
          const horiz = Math.hypot(bot.entity.position.x - cx, bot.entity.position.z - cz);
          if (horiz > 24) {
            try {
              await gotoWithAbort(bot, new GoalNearXZ(cx, cz, 12), {
                allowClearFoliage: true,
                timeoutMs: 25000,
                signal,
              });
              await sleep(300);
              scan = scanSite(bp, plan, job, previous);
            } catch (err) {
              if (err?.name === 'AbortError' || signal?.aborted) throw err;
            }
          }
        }
        if (!scan.ok) {
          if (scan.reason === 'unloaded') {
            paused = true;
            job.paused = true;
            // 区块未加载时不清空已验证的 completedKeys，也不覆盖原 pausedReason 为 repair，便于靠近后自动/手动续建
            job.lastError = scan.message;
            saveStore();
            say?.(`施工暂停：${scan.message}`);
            return fail('unloaded', scan.message);
          }
          throw new Error(scan.message);
        }
        if (previous && Number.isInteger(previous.level) && previous.anchor && previous.facing) {
          try {
            const prevPlan = buildTransformedPlan(bp, {
              anchor: previous.anchor,
              facing: previous.facing,
              targetLevel: previous.level,
              isUpgrade: false,
            });
            const owned = new Map();
            for (const t of prevPlan.allGrid.values()) {
              const bname = stripNamespace(t.name);
              if (protectedContents(bname)) owned.set(`${t.wx},${t.wy},${t.wz}`, bname);
            }
            activeUpgradeOwnedBlocks = owned.size ? owned : null;
          } catch {
            activeUpgradeOwnedBlocks = null;
          }
        } else {
          activeUpgradeOwnedBlocks = null;
        }
        {
          const verified = new Set();
          for (const [prefix, tasks] of [['p1', plan.pass1], ['p2', plan.pass2]]) {
            for (const t of tasks) {
              const key = `${prefix}:${t.dx},${t.dy},${t.dz}`;
              const note = stripNamespace(t.name) === 'note_block';
              // Older checkpoints wrote these cubes during pass 1.
              if (!completedSet.has(key) && !(note && completedSet.has('p1:' + gridKey(t)))) continue;
              if (!taskMatches(t)) continue;
              const mate = partnerTask(t);
              if (!mate || (completedSet.has('p2:' + gridKey(mate)) && taskMatches(mate))) verified.add(key);
            }
          }
          completedSet = new Set([...completedSet].filter(k => !/^p[12]:/.test(k) || verified.has(k)));
          job.completedKeys = [...completedSet];
          job.placed = verified.size;
        }
        delete job.lastError;
        job.paused = false;
        job.pausedReason = null;
        job.total = plan.total;
        if (!Array.isArray(job.scaffolds)) job.scaffolds = [];
        if (!job.stats || typeof job.stats !== 'object') job.stats = defaultStats;
        if (!saveStore()) throw new Error('无法保存施工断点。');
        const stats = job.stats;

        const milestonesHit = new Set();
        const maybeEmitMilestone = (placedCount, totalCount) => {
          if (totalCount <= 0) return;
          const pct = Math.floor((placedCount / totalCount) * 100);
          for (const m of [25, 50, 75]) {
            if (pct >= m && !milestonesHit.has(m)) {
              milestonesHit.add(m);
              say?.(`正在建造「${bp.name}」Lv.${targetLevel}，进度 ${m}%（${placedCount}/${totalCount}）喵~`);
            }
          }
        };

        ensureCommandFeedbackDisabled(bot);

        // 工地旁放置带任务标记的临时物料桶
        const tempChest = await ensureTempConstructionChest(plan, anchor, signal);

        // Stage A：全新建造时执行清场、地基填补与外围渐变修坡（断点续建若已完成 Stage A 则跳过，避免毁掉已放方块）
        const resumePhase = isResumingSame ? store.activeJob?.phase : null;
        const stageAAlreadyDone =
          isResumingSame &&
          (completedSet.has('stageA:done') || resumePhase === 'pass1' || resumePhase === 'pass2');
        if (!isUpgrade && !stageAAlreadyDone) {
          const foundationNeed = manifest.byLayer.get(-1) || new Map([['cobblestone', 32], ['dirt', 32]]);
          await restockLayerFromTempChest(foundationNeed, tempChest, signal, { consumedMap });
          await runStageClearingAndFoundation(bp, plan, anchor, completedSet, signal, { tempChest, consumedMap, stats });
          completedSet.add('stageA:done');
          store.activeJob.completedKeys = [...completedSet];
          saveStore();
        }

        // Stage B：Pass 1 按楼层 (dy) 逐层渐进施工
        store.activeJob.phase = 'pass1';
        saveStore();
        let placedTotal = 0;

        const layersMap = new Map();
        for (const task of plan.pass1) {
          const dy = Number(task.dy || 0);
          if (!layersMap.has(dy)) layersMap.set(dy, []);
          layersMap.get(dy).push(task);
        }
        const sortedLayerKeys = [...layersMap.keys()].sort((a, b) => a - b);

        let globalPass1Idx = 0;
        for (const dy of sortedLayerKeys) {
          checkAborted(signal);
          const layerTasks = layersMap.get(dy);
          const pendingLayerTasks = layerTasks.filter((t) => !completedSet.has(`p1:${t.dx},${t.dy},${t.dz}`));

          if (pendingLayerTasks.length > 0) {
            store.activeJob.currentLayer = dy;
            saveStore();

            const layerMaterials = new Map();
            for (const t of pendingLayerTasks) {
              if (t.isAirCarve) continue;
              const itemName = mapBlockToItemName(t.name);
              if (itemName) layerMaterials.set(itemName, (layerMaterials.get(itemName) || 0) + 1);
            }
            if (layerMaterials.size > 0) {
              await restockLayerFromTempChest(layerMaterials, tempChest, signal, { consumedMap });
            }
          }

          for (const task of layerTasks) {
            checkAborted(signal);
            const key = `p1:${task.dx},${task.dy},${task.dz}`;
            if (completedSet.has(key)) {
              placedTotal += 1;
              globalPass1Idx += 1;
              continue;
            }
            await placeSingleBlockTask(task, resolveStepDelay(bp), signal, {
              preferPhysicalCube: true,
              tempChest,
              consumedMap,
              plan,
              anchor,
              stats,
            });
            completedSet.add(key);
            placedTotal += 1;
            globalPass1Idx += 1;
            store.activeJob.placed = placedTotal;
            store.activeJob.currentLayer = dy;
            store.activeJob.blockIndex = globalPass1Idx;
            store.activeJob.updatedAt = new Date().toISOString();
            if (placedTotal % 32 === 0 || Date.now() - lastCheckpointSaveAt >= 3000) {
              store.activeJob.completedKeys = [...completedSet];
              saveStore();
            }
            maybeEmitMilestone(placedTotal, plan.total);
          }

          await flushBatchedClear(consumedMap);
          store.activeJob.completedKeys = [...completedSet];
          saveStore();
        }

        // Stage C：Pass 2 附着/多格方块（容器、床、门、火把、灯笼、梯子等）
        store.activeJob.phase = 'pass2';
        store.activeJob.completedKeys = [...completedSet];
        saveStore();

        const pendingPass2Need = new Map();
        for (const t of plan.pass2) {
          if (completedSet.has(`p2:${t.dx},${t.dy},${t.dz}`)) continue;
          if (secondHalf(t) && partnerTask(t)) continue;
          const itemName = mapBlockToItemName(t.name);
          if (itemName) pendingPass2Need.set(itemName, (pendingPass2Need.get(itemName) || 0) + 1);
        }
        if (pendingPass2Need.size > 0) {
          await restockLayerFromTempChest(pendingPass2Need, tempChest, signal, { consumedMap });
        }

        for (let idx = 0; idx < plan.pass2.length; idx++) {
          checkAborted(signal);
          const task = plan.pass2[idx];
          const key = `p2:${task.dx},${task.dy},${task.dz}`;
          if (completedSet.has(key)) {
            placedTotal += 1;
            continue;
          }

          const mate = partnerTask(task);
          if (mate) {
            const other = plan.allGrid.get(gridKey(mate));
            if (!other || other.name !== mate.name || secondHalf(other) !== secondHalf(mate) ||
                gridKey(partnerTask(other)) !== gridKey(task)) {
              throw new Error(`双格蓝图配对冲突 (${task.wx},${task.wy},${task.wz})`);
            }
            const [first, second] = secondHalf(task) ? [other, task] : [task, other];
            await placePair(first, second, signal, stats, consumedMap, tempChest);
            completedSet.add(key);
            completedSet.add('p2:' + gridKey(other));
          } else {
            await placeSingleBlockTask(task, resolveStepDelay(bp), signal, {
              preferPhysicalCube: false, tempChest, consumedMap, plan, anchor, stats,
            });
          }
          completedSet.add(key);
          placedTotal += 1;

          store.activeJob.placed = placedTotal;
          store.activeJob.currentLayer = Number(task.dy || 0);
          store.activeJob.blockIndex = plan.pass1.length + idx + 1;
          store.activeJob.updatedAt = new Date().toISOString();
          if (placedTotal % 32 === 0 || Date.now() - lastCheckpointSaveAt >= 3000) {
            store.activeJob.completedKeys = [...completedSet];
            saveStore();
          }
          maybeEmitMilestone(placedTotal, plan.total);
        }

        await flushBatchedClear(consumedMap);

        // 完工拆除脚手架 + 清理临时施工箱与余料 & 更新 village_buildings.json
        await cleanupScaffolds();
        await cleanupTempChestAndMaterials();
        checkAborted(signal);
        for (const t of plan.allGrid.values()) {
          if (!taskMatches(t)) await verifyPlacement(t, signal, true);
        }
        checkAborted(signal);
        checkBuildingConnection();
        if (stats.placementWarnings) console.warn('[MillenaireBuilder] 未确认落块数', stats.placementWarnings);

        const maxLevel = bp.levels.reduce((m, l) => Math.max(m, Number(l.level || 0)), 0);
        const recordIdx = store.buildings.findIndex(
          (b) =>
            b.blueprintId === bp.id &&
            b.anchor?.x === anchor.x &&
            b.anchor?.y === anchor.y &&
            b.anchor?.z === anchor.z
        );

        const recordDimension = recordIdx >= 0 ? getRecordDimension(store.buildings[recordIdx]) : getRecordDimension(store.activeJob);
        const record = {
          id: recordIdx >= 0 ? store.buildings[recordIdx].id : `${bp.id}@${anchor.x},${anchor.y},${anchor.z}`,
          blueprintId: bp.id,
          name: bp.name,
          culture: bp.culture,
          category: bp.category,
          marvel: Boolean(bp.marvel),
          dimension: recordDimension,
          world: job.world,
          ground_level: Number.isFinite(Number(bp.ground_level)) ? Number(bp.ground_level) : -1,
          shop: bp.shop || '',
          shopSummary: bp.shopSummary || '',
          anchor: { ...anchor },
          facing,
          level: targetLevel,
          maxLevel,
          width: plan.rotWidth,
          height: plan.height,
          depth: plan.rotDepth,
          builtAt: recordIdx >= 0 ? store.buildings[recordIdx].builtAt : new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };

        const before = [...store.buildings];
        if (recordIdx >= 0) store.buildings[recordIdx] = record;
        else store.buildings.push(record);

        const finalStats = { ...stats };
        store.activeJob = null;
        if (!saveStore()) {
          store.activeJob = job;
          store.buildings = before;
          throw new Error('完工记录写入失败，保留施工断点。');
        }
        if (record.blueprintId === 'geminicat_warehouse') syncWarehouses();
        onRegionChange?.(getProtectedRegionSpecs().find(r => r.id === record.id), job.jobId);

        console.log(
          `[MillenaireBuilder] 「${bp.name}」Lv.${targetLevel} 施工统计: physicalPlaced=${finalStats.physicalPlaced}, setblockFallback=${finalStats.setblockFallback}, airCarved=${finalStats.airCarved}, skippedExisting=${finalStats.skippedExisting}`
        );
        logBuildingMemory(structuredMemory, {
          id: record.id,
          name: bp.name,
          anchor,
          level: targetLevel,
          dimension: record.dimension,
          isUpgrade,
        });
        bodyLanguage?.trigger?.('celebrate');
        say?.(`「${bp.name}」Lv.${targetLevel} 建造完成 100% 啦喵！快进去看看吧~`);
        if (typeof onBuildComplete === 'function') {
          try {
            Promise.resolve(onBuildComplete({ blueprint: bp, building: record, initiator: job.player, isUpgrade: Boolean(isUpgrade), stats: finalStats })).catch(() => {});
          } catch {
            // ignore onBuildComplete callback error
          }
        }

        return { ok: true, building: record, placed: placedTotal, total: plan.total, stats: finalStats };
      } catch (err) {
        const job = store.activeJob;
        if (!job) throw err;
        paused = true;
        job.paused = true;
        job.pausedReason ||= signal.aborted ? 'interrupted' : 'repair';
        job.completedKeys = [...completedSet];
        job.placed = job.completedKeys.filter(k => /^p[12]:/.test(k)).length;
        job.lastError = signal.aborted ? null : err.message;
        if (!saveStore()) say?.('断点写入失败，请检查磁盘。');
        if (job.lastError) say?.(`施工暂停：${job.lastError}`);
        return fail(signal.aborted ? 'paused' : 'repair', job.lastError || '施工已暂停。');
      } finally {
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
        if (activeAbortController === localController) {
          activeAbortController = null;
        }
        activeUpgradeOwnedBlocks = null;
        buildingLock = false;
      }
    })();

    activeJobPromise = runPromise;
    try {
      return await runPromise;
    } finally {
      if (activeJobPromise === runPromise) {
        activeJobPromise = null;
      }
    }
  }

  const fail = (reason, message) => ({ ok: false, reason, message });
  const validPos = p => p && [p.x, p.y, p.z].every(Number.isSafeInteger);
  const samePos = (a, b) => validPos(a) && validPos(b) && a.x === b.x && a.y === b.y && a.z === b.z;
  const sameBox = (a, b) => a && Object.keys(b).every(k => a[k] === b[k]);
  const coord = p => `(${p.x},${p.y},${p.z})`;
  const liveWorld = () => bot?.game?.worldName || 'world';
  if (storeFileExisted) syncWarehouses();

  function validateSite(request) {
    const { action, buildingId, blueprintId, world, anchor, clickedPos, facing, lookDir, box } = request;
    if (!bot?.entity || bot._client?.ended) return fail('bot_offline', '猫猫未上线。');
    if (world !== liveWorld() || normalizeDimension(bot.game?.dimension, '') !== 'overworld') {
      return fail('wrong_dimension', '猫猫和工地必须位于同一主世界。');
    }
    if (!validPos(anchor) || !validPos(clickedPos)) return fail('invalid_anchor', '缺少有效的选址坐标。');
    const isUpgrade = action === 'upgrade_building';
    const existing = isUpgrade && store.buildings.find(b => b.id === buildingId);
    if (isUpgrade && (!existing || existing.status === 'demolishing' || !samePos(existing.anchor, anchor)
        || getRecordDimension(existing) !== 'overworld' || (existing.world || 'world') !== world)) {
      return fail('building_not_found', '升级目标已变更或正在拆除，请重新选址。');
    }
    const bp = catalogMap.get(isUpgrade ? existing.blueprintId : blueprintId);
    if (!bp) return fail('unknown_blueprint', '蓝图不存在，请重新选择。');
    const direction = isUpgrade ? existing.facing : facing;
    if (!Object.hasOwn(CARDINAL_TO_INDEX, direction)) return fail('invalid_facing', '朝向无效。');
    const bounds = computePlannedBounds(bp, anchor, direction);
    if (!sameBox(box, bounds)) return fail('invalid_bounds', '边界与蓝图不符，请重新预览。');
    const level = isUpgrade ? Number(existing.level) + 1 : 0;
    if (!bp.levels.some(l => l.level === level)) return fail('invalid_level', '没有可施工的蓝图等级。');
    if (isUpgrade) {
      if (clickedPos.x < bounds.minX || clickedPos.x > bounds.maxX || clickedPos.y < bounds.minY ||
          clickedPos.y > bounds.maxY || clickedPos.z < bounds.minZ || clickedPos.z > bounds.maxZ) {
        return fail('wrong_target', '点击位置不在指定建筑内。');
      }
    } else {
      if (buildingId || lookDir !== oppositeFacing(facing) || action !== (bp.marvel ? 'build_marvel' : 'build_new')
          || (bp.marvel && (!request.marvelWandAuthorized || store.buildings.some(b => b.blueprintId === bp.id)))) {
        return fail('wrong_action', '操作与蓝图类型不匹配，或奇观已存在。');
      }
      const w = bounds.maxX - anchor.x + 1, d = bounds.maxZ - anchor.z + 1;
      const dx = lookDir === 'east' ? 1 : lookDir === 'west' ? -w : -Math.floor(w / 2);
      const dz = lookDir === 'south' ? 1 : lookDir === 'north' ? -d : -Math.floor(d / 2);
      if (!samePos(anchor, { x: clickedPos.x + dx, y: clickedPos.y + computeGroundYOffset(bp.ground_level), z: clickedPos.z + dz })) {
        return fail('wrong_target', '锚点与点击位置不符，请重新选址。');
      }
    }
    return { ok: true, bp, existing, level, direction, bounds };
  }

  // Paper sends the first click separately. Bind the second click to the exact preview and player.
  async function registerPreview(request) {
    await initialCustomReady;
    const now = Date.now();
    for (const [id, p] of previews) {
      if (now > p.expires || p.player === request.player) previews.delete(id);
    }
    if (!request.player || !request.previewId || !Number.isSafeInteger(request.previewAt) ||
        request.previewAt > now || now - request.previewAt > 12000) return fail('expired_preview', '预览已过期，请重新预览。');
    const site = validateSite(request);
    if (!site.ok) return site;
    previews.set(request.previewId, { player: request.player, expires: request.previewAt + 12000,
      data: JSON.stringify(request), level: site.level, bp: site.bp });
    return { ok: true };
  }

  function scanSite(bp, plan, job, existing) {
    const { anchor, facing } = job;
    const bounds = computePlannedBounds(bp, anchor, facing);
    if (!validPos(anchor) || !Object.hasOwn(CARDINAL_TO_INDEX, facing) || job.world !== liveWorld() ||
        job.dimension !== getCurrentBotDimension()) return fail('invalid_site', '断点世界或坐标无效。');
    const minHeight = bot.game.minY ?? -64;
    const maxHeight = minHeight + (bot.game.height ?? 384);
    if (bounds.minY < minHeight || bounds.maxY >= maxHeight || [bounds.minX,bounds.maxX,bounds.minZ,bounds.maxZ].some(n => Math.abs(n) >= 30000000)) {
      return fail('world_bounds', '施工范围超出世界边界。');
    }
    if (!plan.total || [...plan.allGrid.values()].some(t => ![t.dx,t.dy,t.dz].every(Number.isSafeInteger) ||
        t.dx < 0 || t.dy < 0 || t.dz < 0 || t.wx > bounds.maxX || t.wy > bounds.maxY || t.wz > bounds.maxZ)) {
      return fail('invalid_plan', '蓝图为空或存在越界方块。');
    }
    if (!bp.marvel && intersectsProtectedNotreDame(bounds)) return fail('notre_dame_protected', '工地靠近圣母院保护区。');
    const surfaceY = anchor.y - plan.groundYOffset;
    const completed = new Set(job.completedKeys);
    let prevPlan = null;
    if (existing && Number.isInteger(existing.level) && existing.anchor && existing.facing) {
      try {
        prevPlan = buildTransformedPlan(bp, {
          anchor: existing.anchor,
          facing: existing.facing,
          targetLevel: existing.level,
          isUpgrade: false,
        });
      } catch {}
    }
    const pad = existing ? 0 : 2;
    for (let x = bounds.minX - pad; x <= bounds.maxX + pad; x++) {
      for (let z = bounds.minZ - pad; z <= bounds.maxZ + pad; z++) {
        const edge = x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ;
        const dx = x - anchor.x, dz = z - anchor.z;
        const floor = !existing && plan.allGrid.has(`${dx},0,${dz}`);
        const low = edge ? surfaceY - 4 : anchor.y - (floor ? 6 : 0);
        for (let y = edge ? surfaceY + 5 : bounds.maxY; y >= low; y--) {
          const pos = new Vec3(x, y, z);
          if (edge && (isInsideExistingBuilding(x,y,z,0) || isTempChestPos(pos))) continue;
          if (!edge && isInsideExistingBuilding(x,y,z,0,{ except: existing })) return fail('overlap', `与已有建筑重叠 ${coord(pos)}，请重新选址。`);
          const block = bot.blockAt(pos);
          if (!block) return fail('unloaded', `工地未加载 ${coord(pos)}，请靠近后重试。`);
          const key = `${dx},${y-anchor.y},${dz}`;
          const task = plan.allGrid.get(key);
          const prevTask = existing ? prevPlan?.allGrid?.get(key) : null;
          const ownedByPrevBlueprint = Boolean(prevTask && stripNamespace(prevTask.name) === block.name);
          if ((!existing || task) && protectedContents(block.name) &&
              !ownedByPrevBlueprint &&
              !(task && stripNamespace(task.name) === block.name &&
                (existing || completed.has(`p${isPass2Block(task.name) ? 2 : 1}:${key}`)))) {
            return fail('protected_block', `工地有受保护方块 ${block.name} ${coord(pos)}。`);
          }
          if (!edge && y < anchor.y && block.boundingBox === 'block' && !CLEAR_REPLACEABLE_UNDERFOOT.has(block.name)) break;
        }
      }
    }
    return { ok: true };
  }

  async function startBuild(request = {}) {
    await initialCustomReady;
    if (!request.wandAuthorized) return fail('wand_authorization_required', '请用权杖选址预览。');
    if (catalogMap.get(request.blueprintId)?.marvel && !request.marvelWandAuthorized) return fail('marvel_wand_required', '需要专属奇观权杖。');
    const { previewId, anchor, world } = request;
    const preview = previews.get(previewId);
    previews.delete(previewId);
    if (!preview || preview.expires < Date.now() || preview.data !== JSON.stringify(request)) {
      return fail('invalid_preview', '预览失效或选址已变更，请重新预览。');
    }
    if (store.activeJob || buildingLock || store.buildings.some(b => b.status === 'demolishing')) return fail('job_conflict', '有未完成的施工任务，请先续建或明确取消。');
    const site = validateSite(request);
    if (!site.ok) return site;
    const { bp, existing, direction, level } = site;
    if (preview.level !== level || preview.bp !== bp) return fail('stale_blueprint', '蓝图或建筑等级已变更。');
    const job = {
      id: bp.id, name: bp.name, jobId: randomUUID(), world, dimension: 'overworld', player: request.player,
      anchor: { ...anchor }, facing: direction, level, isUpgrade: Boolean(existing), buildingId: existing?.id,
      phase: 'accepted', placed: 0, completedKeys: [], startedAt: new Date().toISOString(),
    };
    const plan = buildTransformedPlan(bp, { anchor, facing: direction, targetLevel: level, isUpgrade: job.isUpgrade });
    job.total = plan.total;
    const scan = scanSite(bp, plan, job, existing);
    if (!scan.ok) return scan;
    store.activeJob = job;
    if (!saveStore()) {
      store.activeJob = null;
      return fail('persistence_failed', '无法保存施工断点，未受理。');
    }
    paused = false;
    onRegionChange?.(getProtectedRegionSpecs().at(-1));
    return { ok: true, accepted: true, jobId: job.jobId, previewId, message: `已受理「${bp.name}」Lv.${level}，断点已保存。` };
  }

  function pauseBuild({ reason = 'manual' } = {}) {
    if (!buildingLock && !store.activeJob) {
      return { ok: false, reason: 'no_active_build' };
    }
    paused = true;
    if (store.activeJob) {
      store.activeJob.paused = true;
      store.activeJob.pausedReason = reason;
      store.activeJob.updatedAt = new Date().toISOString();
      saveStore();
    }
    if (activeAbortController) {
      activeAbortController.abort();
    }
    return { ok: true, status: getStatus() };
  }

  // 抢占其他动作前只读检查，等待施工锁后再次检查，避免使用过期断点。
  function checkResumeSite() {
    const job = store.activeJob;
    if (!job) {
      return { ok: false, reason: 'no_paused_job' };
    }
    const targetDim = getRecordDimension(job);
    const currentDim = getCurrentBotDimension();
    if (currentDim !== targetDim) {
      return {
        ok: false,
        reason: 'wrong_dimension',
        currentDimension: currentDim,
        requiredDimension: targetDim,
        message: `当前维度（${currentDim}）与续建任务维度（${targetDim}）不一致，已阻止续建喵~`,
      };
    }
    if (!validPos(job.anchor) || !Object.hasOwn(CARDINAL_TO_INDEX, job.facing) || (job.world || 'world') !== liveWorld()) {
      return fail('invalid_site', '施工断点世界、朝向或锚点无效。');
    }
    const bp = catalogMap.get(job.id);
    if (!bp) {
      return {
        ok: false,
        reason: 'blueprint_not_found',
        blueprintId: job.id,
        message: `找不到蓝图「${job.id}」，没法续建喵~`,
      };
    }
    return { ok: true };
  }

  async function resumeBuild({ signal } = {}) {
    await initialCustomReady;
    await waitForActiveJobIdle();
    if (signal?.aborted || !bot?.entity || bot?._client?.ended) {
      return { ok: false, reason: 'aborted' };
    }
    const check = checkResumeSite();
    if (!check.ok) return check;
    const job = store.activeJob;
    const bp = catalogMap.get(job.id);
    paused = false;
    return await executeConstructionJob({
      bp,
      anchor: job.anchor,
      facing: job.facing,
      targetLevel: Number(job.level || 0),
      isUpgrade: Boolean(job.isUpgrade),
      externalSignal: signal,
    });
  }

  async function cancelBuild() {
    const job = store.activeJob;
    if (!job) return { ok: true, cancelled: false, message: '当前没有施工任务。' };
    const marvel = job.id === 'norman_notre_dame';
    if (marvel && !job.jobId) return fail('legacy_marvel', '旧版奇观没有任务标识，请保留断点续建。');
    pauseBuild({ reason: 'manual' });
    await waitForActiveJobIdle();
    if (store.activeJob !== job) return fail('job_changed', '任务已变更。');
    await cleanupScaffolds();
    await cleanupTempChestAndMaterials();
    const lastRefund = store.cancelledMarvelId;
    if (marvel) store.cancelledMarvelId = job.jobId;
    store.activeJob = null;
    if (!saveStore()) {
      store.cancelledMarvelId = lastRefund;
      store.activeJob = job;
      return fail('persistence_failed', '取消写入失败，保留断点。');
    }
    paused = false;
    onRegionChange?.(null, job.jobId);
    if (marvel) syncCancelledMarvel();
    return { ok: true, cancelled: true, message: '已取消施工，无法核实的箱体会保留。' };
  }

  function formatBlockStateString(name, props) {
    const clean = ensureNamespace(name);
    if (!props || typeof props !== 'object') return clean;
    const entries = Object.entries(props).filter(([, v]) => v !== undefined && v !== null && v !== '');
    if (!entries.length) return clean;
    return `${clean}[${entries.map(([k, v]) => `${k}=${String(v)}`).join(',')}]`;
  }

  function isPreviewFeatureBlock(name) {
    const short = stripNamespace(name);
    return (
      short.includes('door') ||
      short.includes('stairs') ||
      short.includes('slab') ||
      short.includes('glass') ||
      short.includes('fence') ||
      short.includes('wall') ||
      short.includes('lantern') ||
      short.includes('torch') ||
      short.includes('trapdoor') ||
      short.includes('pane') ||
      short.includes('bed') ||
      short.includes('chest') ||
      short.includes('banner') ||
      short.includes('sign') ||
      short.includes('bell')
    );
  }

  async function getPreviewBlocks({
    blueprintId,
    buildingId,
    facing = 'north',
    level = 0,
    maxBlocks = 650,
  } = {}) {
    await initialCustomReady;
    const limit = Math.max(100, Math.min(1200, Number(maxBlocks) || 650));

    let bp = null;
    let resolvedFacing = normalizeFacing(facing);
    let resolvedLevel = Math.max(0, Number(level) || 0);
    let isUpgrade = false;

    if (buildingId) {
      const existing = store.buildings.find((b) => b.id === buildingId);
      if (!existing) {
        return { ok: false, reason: 'building_not_found', blocks: [] };
      }
      bp = findBlueprint(existing.blueprintId);
      if (!bp) {
        return { ok: false, reason: 'unknown_blueprint', blocks: [] };
      }
      resolvedFacing = normalizeFacing(existing.facing || 'north');
      const nextLevel = Number(existing.level || 0) + 1;
      const hasNext = bp.levels.some((l) => Number(l.level) === nextLevel);
      if (!hasNext) {
        return {
          ok: true,
          blueprintId: bp.id,
          name: bp.name,
          facing: resolvedFacing,
          level: Number(existing.level || 0),
          isUpgrade: true,
          alreadyMaxLevel: true,
          rotWidth: existing.width || bp.width,
          height: existing.height || bp.height,
          rotDepth: existing.depth || bp.depth,
          totalBlocks: 0,
          sampled: false,
          blocks: [],
        };
      }
      resolvedLevel = nextLevel;
      isUpgrade = true;
    } else {
      bp = catalogMap.get(blueprintId);
      if (!bp) {
        return { ok: false, reason: 'unknown_blueprint', blocks: [] };
      }
      const maxLevel = bp.levels.reduce((m, l) => Math.max(m, Number(l.level || 0)), 0);
      resolvedLevel = Math.max(0, Math.min(maxLevel, resolvedLevel));
    }

    const plan = buildTransformedPlan(bp, {
      anchor: { x: 0, y: 0, z: 0 },
      facing: resolvedFacing,
      targetLevel: resolvedLevel,
      isUpgrade,
    });

    const solidMap = new Map();
    const candidates = [];
    for (const item of plan.allGrid.values()) {
      if (item.isAirCarve || AIR_NAMES.has(stripNamespace(item.name))) continue;
      candidates.push(item);
      if (!isPreviewFeatureBlock(item.name)) {
        solidMap.set(`${item.dx},${item.dy},${item.dz}`, true);
      }
    }

    // 6 邻面剔除：移除完全被实心方块包裹在内部、从外部看不见的方块
    const visible = [];
    const dirs = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    for (const item of candidates) {
      if (isPreviewFeatureBlock(item.name)) {
        visible.push(item);
        continue;
      }
      let occluded = true;
      for (const [ox, oy, oz] of dirs) {
        if (!solidMap.has(`${item.dx + ox},${item.dy + oy},${item.dz + oz}`)) {
          occluded = false;
          break;
        }
      }
      if (!occluded) {
        visible.push(item);
      }
    }

    let selected = visible;
    if (visible.length > limit) {
      const priority = [];
      const rest = [];
      const topThreshold = Math.max(1, (plan.height || 6) - 2);
      for (const item of visible) {
        const isEdge =
          item.dx === 0 ||
          item.dx === plan.rotWidth - 1 ||
          item.dz === 0 ||
          item.dz === plan.rotDepth - 1 ||
          item.dy === 0 ||
          item.dy >= topThreshold;
        if (isPreviewFeatureBlock(item.name) || isEdge) {
          priority.push(item);
        } else {
          rest.push(item);
        }
      }
      const sampleEvenly = (arr, target) => {
        if (arr.length <= target) return arr;
        const out = [];
        const step = arr.length / target;
        for (let i = 0; i < target; i++) {
          out.push(arr[Math.min(arr.length - 1, Math.floor(i * step))]);
        }
        return out;
      };
      if (priority.length >= limit) {
        selected = sampleEvenly(priority, limit);
      } else {
        selected = [...priority, ...sampleEvenly(rest, limit - priority.length)];
      }
    }

    return {
      ok: true,
      blueprintId: bp.id,
      name: bp.name,
      facing: resolvedFacing,
      level: resolvedLevel,
      isUpgrade,
      alreadyMaxLevel: false,
      rotWidth: plan.rotWidth,
      height: plan.height,
      rotDepth: plan.rotDepth,
      totalBlocks: visible.length,
      sampled: selected.length < visible.length,
      blocks: selected.map((item) => ({
        dx: item.dx,
        dy: item.dy,
        dz: item.dz,
        state: formatBlockStateString(item.name, item.props),
      })),
    };
  }

  function isProtectedNotreDame(building, buildingId = '', blueprintId = '') {
    const idStr = String(building?.id || buildingId || '').toLowerCase();
    const bpIdStr = String(building?.blueprintId || blueprintId || '').toLowerCase();
    if (
      bpIdStr === 'norman_notre_dame' ||
      idStr.includes('notre_dame') ||
      bpIdStr.includes('notre_dame') ||
      building?.marvel === true ||
      building?.isMarvel === true
    ) {
      return true;
    }
    if (building?.blueprintId && findBlueprint(building.blueprintId)?.marvel === true) {
      return true;
    }
    return false;
  }

  function scanNonEmptyContainersInBounds(bounds) {
    const found = [];
    const seen = new Set();

    // 1. Check baseState shared chests with known non-empty inventory inside bounds
    if (typeof baseState?.getSharedChests === 'function') {
      for (const chest of baseState.getSharedChests() || []) {
        if (!chest) continue;
        const coords = [{ x: chest.x, y: chest.y, z: chest.z }];
        if (chest.secondary) coords.push(chest.secondary);
        const inside = coords.some(
          (c) =>
            Number(c.x) >= bounds.minX &&
            Number(c.x) <= bounds.maxX &&
            Number(c.y) >= bounds.minY &&
            Number(c.y) <= bounds.maxY &&
            Number(c.z) >= bounds.minZ &&
            Number(c.z) <= bounds.maxZ
        );
        if (!inside) continue;
        const hasItems = Object.values(chest.items || {}).some((cnt) => Number(cnt || 0) > 0);
        if (hasItems) {
          const key = `${chest.x},${chest.y},${chest.z}`;
          if (!seen.has(key)) {
            seen.add(key);
            found.push({ x: chest.x, y: chest.y, z: chest.z, kind: chest.kind || 'chest', source: 'baseState' });
          }
        }
      }
    }

    // 2. Scan loaded container blocks in world for non-empty blockEntity items
    if (typeof bot?.blockAt === 'function') {
      const volume =
        (bounds.maxX - bounds.minX + 1) *
        (bounds.maxY - bounds.minY + 1) *
        (bounds.maxZ - bounds.minZ + 1);
      if (volume <= 250000) {
        for (let y = bounds.minY; y <= bounds.maxY; y++) {
          for (let z = bounds.minZ; z <= bounds.maxZ; z++) {
            for (let x = bounds.minX; x <= bounds.maxX; x++) {
              const blk = bot.blockAt(new Vec3(x, y, z));
              if (!blk || !isContainerBlockName(blk.name)) continue;
              const be = blk.blockEntity || blk.entity || null;
              const rawItems = be?.Items ?? be?.items ?? null;
              const hasItems =
                (Array.isArray(rawItems) && rawItems.length > 0) ||
                (Array.isArray(rawItems?.value?.value) && rawItems.value.value.length > 0);
              if (hasItems) {
                const key = `${x},${y},${z}`;
                if (!seen.has(key)) {
                  seen.add(key);
                  found.push({ x, y, z, kind: stripNamespace(blk.name), source: 'blockEntity' });
                }
              }
            }
          }
        }
      }
    }

    return found;
  }

  async function removeBuilding({ buildingId, world, blueprintId } = {}) {
    await initialCustomReady;
    const candidate = store.buildings.find(b => b.id === buildingId);
    if (!candidate) return fail('building_not_found', '名册未找到指定建筑，未修改世界。');
    if (world !== (candidate.world || 'world') || world !== liveWorld()) return fail('wrong_world', '拆除世界不匹配。');
    if (store.activeJob) return fail('job_conflict', '有未完成的施工任务，无法拆除。');
    if (candidate.status === 'demolishing' && !candidate.operation) return fail('invalid_operation', '缺少待拆除任务标识。');
    if (![candidate.width,candidate.height,candidate.depth].every(n => Number.isSafeInteger(n) && n > 0)) {
      return fail('invalid_bounds', '建筑边界记录不完整。');
    }
    if (isProtectedNotreDame(candidate, buildingId, blueprintId)) {
      return { ok: false, reason: 'notre_dame_protected', message: '巴黎圣母院是世界奇观，不可拆除喵~' };
    }

    // Verify bot is online and in the building's dimension BEFORE mutating any state
    const isBotOnline = Boolean(bot?.entity && (!bot._client || !bot._client.ended));
    if (!isBotOnline) {
      return { ok: false, reason: 'bot_offline', message: '猫猫当前离线，无法安全拆除建筑。' };
    }
    const candidateDim = getRecordDimension(candidate);
    const currentDim = getCurrentBotDimension();
    if (currentDim !== candidateDim) {
      return {
        ok: false,
        reason: 'wrong_dimension',
        currentDimension: currentDim,
        requiredDimension: candidateDim,
        message: `当前维度（${currentDim}）与待拆除建筑维度（${candidateDim}）不一致，已阻止拆除喵~`,
      };
    }

    const bp = catalogMap.get(candidate.blueprintId);
    const groundLevel = Number.isFinite(Number(candidate.ground_level))
      ? Number(candidate.ground_level)
      : (Number.isFinite(Number(bp?.ground_level)) ? Number(bp.ground_level) : -1);
    const yOffset = computeGroundYOffset(groundLevel);
    const surfaceAirY = candidate.anchor.y - yOffset;
    const grassY = surfaceAirY - 1;

    const bounds = {
      minX: candidate.anchor.x,
      minY: candidate.anchor.y,
      minZ: candidate.anchor.z,
      maxX: candidate.anchor.x + Math.max(1, Number(candidate.width || 8)) - 1,
      maxY: candidate.anchor.y + Math.max(1, Number(candidate.height || 8)) - 1,
      maxZ: candidate.anchor.z + Math.max(1, Number(candidate.depth || 8)) - 1,
      grassY,
    };

    if (intersectsProtectedNotreDame(bounds, candidateDim, 2)) {
      return {
        ok: false,
        reason: 'notre_dame_protected',
        message: '拆除范围与受保护的巴黎圣母院奇观相邻/重叠，已拒绝拆除喵~',
      };
    }

    if (candidate.status === 'demolishing') return candidate.operation;
    // Scan for non-empty player containers before demolishing
    const nonEmptyContainers = scanNonEmptyContainersInBounds(bounds);
    if (nonEmptyContainers.length > 0) {
      return {
        ok: false,
        reason: 'non_empty_containers',
        containers: nonEmptyContainers,
        message: `检测到非空容器 ${coord(nonEmptyContainers[0])}，请先取回物品。`,
      };
    }

    const operation = { ok: true, operationId: randomUUID(), world, buildingId, bounds };
    candidate.status = 'demolishing';
    candidate.operation = operation;
    if (!saveStore()) {
      delete candidate.status;
      delete candidate.operation;
      return fail('persistence_failed', '拆除请求保存失败。');
    }
    return operation;
  }

  function confirmDemolition({ operationId, buildingId, world, completed, message }) {
    const matches = r => r?.operationId === operationId && r.buildingId === buildingId && r.world === world;
    if (store.receipts?.some(matches)) return { ok: true, operationId, completed: true };
    const idx = store.buildings.findIndex(b => b.status === 'demolishing' && matches(b.operation));
    if (idx < 0) return fail('invalid_receipt', '拆除回执与待处理任务不匹配。');
    const removed = store.buildings[idx];
    const { bounds } = removed.operation;
    if (completed !== true) {
      const operation = removed.operation;
      delete removed.operation;
      delete removed.status;
      if (!saveStore()) Object.assign(removed, { operation, status: 'demolishing' });
      if (removed.blueprintId === 'geminicat_warehouse') syncWarehouses();
      return fail('demolition_failed', message || '拆除中断，已保留名册。');
    }
    store.buildings.splice(idx,1);
    (store.receipts ||= []).push({ operationId, buildingId, world });
    if (!saveStore()) {
      store.buildings.splice(idx,0,removed);
      store.receipts.pop();
      return fail('persistence_failed', '拆除回执写入失败，请重试。');
    }
    const candidateDim = getRecordDimension(removed);
    if (removed.blueprintId === 'geminicat_warehouse') syncWarehouses();
    const bp = catalogMap.get(removed.blueprintId);
    try {
      const lmRes = structuredMemory?.removeLandmark?.({
        buildingId: removed.id || buildingId,
        dimension: candidateDim,
        name: removed.name,
        names: [removed.name, removed.blueprintName, bp?.name].filter(Boolean),
        pos: removed.anchor,
        bounds: {
          minX: bounds.minX,
          minY: bounds.minY,
          minZ: bounds.minZ,
          maxX: bounds.maxX,
          maxY: bounds.maxY,
          maxZ: bounds.maxZ,
        },
        category: 'village_building',
        radius: 0,
      });
      if (lmRes?.removedCount > 0) {
        console.log(
          `[MillenaireBuilder] 已同步清理 ${lmRes.removedCount} 个已拆除建筑地标: ${lmRes.removed.map((lm) => lm.name).join('、')}`
        );
      }
    } catch (err) {
      console.warn('[MillenaireBuilder] 清理拆除建筑地标失败:', err.message);
    }

    try {
      const a = removed.anchor || { x: 0, y: 0, z: 0 };
      structuredMemory?.addEpisode?.(
        `拆除了「${removed.name}」@ (${a.x},${a.y},${a.z})`,
        { title: '拆除建筑', mood: 'cozy' }
      );
    } catch {
      // ignore episode hook error
    }

    try {
      if (
        typeof baseState?.getSharedChests === 'function' &&
        typeof baseState?.removeSharedChest === 'function'
      ) {
        const chests = [...(baseState.getSharedChests() || [])];
        let removedChests = 0;
        for (const chest of chests) {
          if (!chest) continue;
          const cx = Number(chest.x);
          const cy = Number(chest.y);
          const cz = Number(chest.z);
          if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) continue;
          if (
            cx >= bounds.minX &&
            cx <= bounds.maxX &&
            cy >= bounds.minY &&
            cy <= bounds.maxY &&
            cz >= bounds.minZ &&
            cz <= bounds.maxZ
          ) {
            baseState.removeSharedChest({ x: cx, y: cy, z: cz });
            removedChests++;
          }
        }
        if (removedChests > 0) {
          console.log(`[MillenaireBuilder] 已同步移除已拆除建筑内的 ${removedChests} 个共享箱子坐标`);
        }
      }
    } catch (err) {
      console.warn('[MillenaireBuilder] 清理拆除建筑内共享箱子失败:', err.message);
    }

    return { ok: true, operationId, completed: true };
  }

  return {
    loadAllBlueprints,
    getCatalogSummaries,
    isShopBlueprint: (id) => Boolean(catalogMap.get(id)?.shop),
    getPreviewBlocks,
    getStatus,
    getResumableJob,
    getProtectedRegionSpecs,
    isInsideExistingBuilding,
    intersectsProtectedNotreDame,
    chooseTempChestPlacement,
    isTempChestPos,
    startBuild,
    registerPreview,
    removeBuilding,
    pauseBuild,
    checkResumeSite,
    resumeBuild,
    cancelBuild,
    cleanupBuildMaterials,
    retryChestCleanup,
    syncCancelledMarvel,
    confirmChestCleanup,
    confirmDemolition,
  };
}
