/**
 * Millénaire 多文化多阶段村庄建筑施工管理器：
 * - 加载 bot/blueprints/millenaire_catalog.json 并扫描 data/blueprints/*.{nbt,schem,json}（prismarine-nbt 解析 .nbt 与 Sponge .schem）
 * - 持久化已建建筑与断点续建任务至 data/village_buildings.json（{ buildings: [...], activeJob: null }）
 * - 支持建筑朝向与方块属性（facing/axis/shape/hinge/east/west/north/south/rotation）精确旋转
 * - Stage A（清场与地基修补）-> Stage B（Pass 1 主体结构蛇形逐格施工）-> Stage C（Pass 2 门/床/火把/容器并注册共享箱子）
 * - 静默 OP 补料（带 vanishing_curse + geminicat_build:1b）并在完工/取消后彻底清理残留建材
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import nbt from 'prismarine-nbt';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { equipBestToolForBlock, gotoWithAbort } from './macros.js';
import { ensureCommandFeedbackDisabled, hasBuildTag } from './opKitManager.js';

const { goals } = pathfinderPkg;
const { GoalNear } = goals;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BOT_ROOT = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(BOT_ROOT, '..');

const DEFAULT_CATALOG_PATH = path.join(BOT_ROOT, 'blueprints', 'millenaire_catalog.json');
const DEFAULT_MARVEL_BLUEPRINT_PATH = path.join(BOT_ROOT, 'blueprints', 'norman_notre_dame.json');
const DEFAULT_CUSTOM_BLUEPRINTS_DIR = path.join(PROJECT_ROOT, 'data', 'blueprints');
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

const PASS2_EXACT = new Set([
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
    short.includes('chest') ||
    short === 'barrel' ||
    short.endsWith('_bed') ||
    short.includes('furnace') ||
    short.includes('spawner') ||
    short === 'crafting_table' ||
    short.endsWith('shulker_box')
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
    const airBlocks = [];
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

/** 根据蓝图与目标位置/朝向生成已旋转的逐层施工计划（导出供离线单元测试复用） */
export function buildTransformedPlan(bp, { anchor, facing, targetLevel, isUpgrade }) {
  const steps = computeRotationSteps(bp.building_orientation, facing);
  const grid = new Map();
  const groundLevel = Number.isFinite(Number(bp.ground_level)) ? Number(bp.ground_level) : -1;
  const groundYOffset = computeGroundYOffset(groundLevel);
  const hasBasement = !isUpgrade && groundLevel < -1;
  const basementHeight = hasBasement ? Math.abs(groundLevel) : 0;

  const selectedLevels = isUpgrade
    ? bp.levels.filter((l) => Number(l.level) === Number(targetLevel))
    : bp.levels
        .filter((l) => Number(l.level) <= Number(targetLevel))
        .sort((a, b) => Number(a.level) - Number(b.level));

  let rotWidth = steps % 2 === 1 ? bp.depth : bp.width;
  let rotDepth = steps % 2 === 1 ? bp.width : bp.depth;

  for (const lv of selectedLevels) {
    const fpW = lv.footprint?.width || bp.width;
    const fpD = lv.footprint?.depth || bp.depth;
    for (const blk of lv.blocks || []) {
      const { dx, dy, dz, rotWidth: rw, rotDepth: rd } = transformLocalCoords(
        blk.x,
        blk.y,
        blk.z,
        fpW,
        fpD,
        steps
      );
      rotWidth = Math.max(rotWidth, rw);
      rotDepth = Math.max(rotDepth, rd);
      const key = `${dx},${dy},${dz}`;
      if (AIR_NAMES.has(stripNamespace(blk.name))) {
        if (isUpgrade || (hasBasement && dy < basementHeight)) {
          grid.set(key, {
            dx,
            dy,
            dz,
            wx: anchor.x + dx,
            wy: anchor.y + dy,
            wz: anchor.z + dz,
            name: 'minecraft:air',
            props: {},
            isAirCarve: true,
          });
        } else {
          grid.delete(key);
        }
        continue;
      }
      const rotProps = rotateBlockStateProps(blk.props, steps);
      grid.set(key, {
        dx,
        dy,
        dz,
        wx: anchor.x + dx,
        wy: anchor.y + dy,
        wz: anchor.z + dz,
        name: ensureNamespace(blk.name),
        props: rotProps,
        isAirCarve: false,
      });
    }

    for (const ab of lv.airBlocks || []) {
      const { dx, dy, dz, rotWidth: rw, rotDepth: rd } = transformLocalCoords(
        ab.x,
        ab.y,
        ab.z,
        fpW,
        fpD,
        steps
      );
      rotWidth = Math.max(rotWidth, rw);
      rotDepth = Math.max(rotDepth, rd);
      const key = `${dx},${dy},${dz}`;
      if (isUpgrade || (hasBasement && dy < basementHeight)) {
        grid.set(key, {
          dx,
          dy,
          dz,
          wx: anchor.x + dx,
          wy: anchor.y + dy,
          wz: anchor.z + dz,
          name: 'minecraft:air',
          props: {},
          isAirCarve: true,
        });
      } else {
        grid.delete(key);
      }
    }
  }

  // 自动补齐仅含床头(part=head)的床脚(part=foot)配对块（兼容 Millénaire/第三方蓝图）
  const BED_FOOT_OFFSETS = {
    north: [0, 1],
    south: [0, -1],
    east: [-1, 0],
    west: [1, 0],
  };
  for (const b of [...grid.values()]) {
    if (b.isAirCarve) continue;
    const short = stripNamespace(b.name);
    if (!short.endsWith('_bed') || b.props?.part !== 'head') continue;
    const bedFacing = normalizeFacing(b.props?.facing || 'north');
    const [offX, offZ] = BED_FOOT_OFFSETS[bedFacing] || [0, 1];
    const fdx = b.dx + offX;
    const fdy = b.dy;
    const fdz = b.dz + offZ;
    const footKey = `${fdx},${fdy},${fdz}`;
    const existingFoot = grid.get(footKey);
    if (!existingFoot || existingFoot.isAirCarve) {
      grid.set(footKey, {
        dx: fdx,
        dy: fdy,
        dz: fdz,
        wx: anchor.x + fdx,
        wy: anchor.y + fdy,
        wz: anchor.z + fdz,
        name: b.name,
        props: { ...b.props, facing: bedFacing, part: 'foot' },
        isAirCarve: false,
      });
    }
  }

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
    const short = stripNamespace(t.name);
    if (short.endsWith('_bed') && t.props?.part === 'head') continue;
    if (short.endsWith('_door') && t.props?.half === 'upper') continue;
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
  const feet = botPos.floored();
  return feet.x === wx && feet.z === wz && (feet.y === wy || feet.y + 1 === wy);
}

async function stepAsideIfInside(bot, wx, wy, wz, signal) {
  if (!isInsideVoxel(bot.entity?.position, wx, wy, wz)) return;
  const offsets = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
    [0, 0, -1],
    [1, 0, 1],
    [-1, 0, -1],
  ];
  const feet = bot.entity.position.floored();
  for (const [dx, dy, dz] of offsets) {
    checkAborted(signal);
    const cand = feet.offset(dx, dy, dz);
    if (cand.x === wx && cand.z === wz) continue;
    const space = bot.blockAt(cand);
    const head = bot.blockAt(cand.offset(0, 1, 0));
    const below = bot.blockAt(cand.offset(0, -1, 0));
    if (
      (!space || space.boundingBox !== 'block') &&
      (!head || head.boundingBox !== 'block') &&
      below &&
      below.boundingBox === 'block'
    ) {
      try {
        await gotoWithAbort(bot, new GoalNear(cand.x, cand.y, cand.z, 0), {
          allowClearFoliage: true,
          timeoutMs: 3000,
          thinkTimeout: 800,
          searchRadius: 12,
          stuckTimeoutMs: 1200,
          signal,
        });
        return;
      } catch {
        // try next offset
      }
    }
  }
}

async function walkToReachable(bot, worldPos, signal) {
  const pos = bot.entity?.position;
  if (!pos) return false;
  const dist = pos.distanceTo(worldPos.offset(0.5, 0.5, 0.5));
  if (dist <= 4.5 && !isInsideVoxel(pos, worldPos.x, worldPos.y, worldPos.z)) {
    return true;
  }

  await stepAsideIfInside(bot, worldPos.x, worldPos.y, worldPos.z, signal);
  const afterStepDist = bot.entity.position.distanceTo(worldPos.offset(0.5, 0.5, 0.5));
  if (afterStepDist <= 4.5) return true;

  try {
    await gotoWithAbort(bot, new GoalNear(worldPos.x, worldPos.y, worldPos.z, 3), {
      allowClearFoliage: true,
      timeoutMs: 9000,
      thinkTimeout: 1400,
      searchRadius: 48,
      stuckTimeoutMs: 2400,
      signal,
    });
  } catch (err) {
    if (err.name === 'AbortError' || signal?.aborted) throw err;
  }

  await stepAsideIfInside(bot, worldPos.x, worldPos.y, worldPos.z, signal);
  return bot.entity.position.distanceTo(worldPos.offset(0.5, 0.5, 0.5)) <= 5.2;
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
  catalogPath = DEFAULT_CATALOG_PATH,
  marvelBlueprintPath = DEFAULT_MARVEL_BLUEPRINT_PATH,
  customBlueprintsDir = DEFAULT_CUSTOM_BLUEPRINTS_DIR,
  buildingsPath = DEFAULT_BUILDINGS_PATH,
} = {}) {
  const catalogMap = new Map();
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
    const tc = store.activeJob?.tempChest;
    if (!tc || !pos) return false;
    const x = Math.floor(Number(pos.x));
    const y = Math.floor(Number(pos.y));
    const z = Math.floor(Number(pos.z));
    const hitPrimary = tc.primary && tc.primary.x === x && tc.primary.y === y && tc.primary.z === z;
    const hitSecondary = tc.secondary && tc.secondary.x === x && tc.secondary.y === y && tc.secondary.z === z;
    return Boolean(hitPrimary || hitSecondary);
  }

  function isInsideExistingBuilding(wx, wy, wz, pad = 1, { includeActiveJob = false } = {}) {
    for (const b of store.buildings) {
      const a = b.anchor;
      if (!a) continue;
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
    if (job.pausedReason === 'manual') return null;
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
          id: `${job.id}@${job.anchor.x},${job.anchor.y},${job.anchor.z}`,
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

  async function cleanupBuildMaterials() {
    if (!bot?.username) return;
    ensureCommandFeedbackDisabled(bot);

    const buildItemNames = new Set();
    const held = [...(bot.inventory?.items?.() ?? [])];
    if (bot.inventory?.slots?.[45]) held.push(bot.inventory.slots[45]);
    for (const item of held) {
      if (hasBuildTag(item)) {
        buildItemNames.add(stripNamespace(item.name));
      }
    }

    try {
      bot.chat(`/minecraft:clear ${bot.username} *[minecraft:custom_data~{geminicat_build:1b}]`);
    } catch {
      // ignore
    }
    for (const itemName of buildItemNames) {
      try {
        bot.chat(`/minecraft:clear ${bot.username} minecraft:${itemName}[minecraft:custom_data={geminicat_build:1b}]`);
      } catch {
        // ignore
      }
    }
    await sleep(150);
  }

  async function cleanupTempChestAndMaterials() {
    const trackedList = Array.isArray(store.activeJob?.placedTempChests)
      ? store.activeJob.placedTempChests.filter(
          (p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)) && Number.isFinite(Number(p.z))
        )
      : [];
    const tc = store.activeJob?.tempChest;
    const targets = trackedList.length
      ? trackedList
      : (tc?.placedByJob ? [tc.primary, tc.secondary].filter(Boolean) : []);

    if (targets.length && bot?.username) {
      ensureCommandFeedbackDisabled(bot);
      for (const pos of targets) {
        const blk = bot.blockAt?.(new Vec3(pos.x, pos.y, pos.z));
        if (blk && (blk.name === 'chest' || blk.name === 'trapped_chest')) {
          try {
            bot.chat(`/minecraft:data merge block ${pos.x} ${pos.y} ${pos.z} {Items:[]}`);
          } catch {
            // ignore
          }
        }
      }
      await sleep(100);
      for (const pos of targets) {
        const blk = bot.blockAt?.(new Vec3(pos.x, pos.y, pos.z));
        if (blk && (blk.name === 'chest' || blk.name === 'trapped_chest')) {
          try {
            bot.chat(`/minecraft:setblock ${pos.x} ${pos.y} ${pos.z} minecraft:air replace`);
          } catch {
            // ignore
          }
        }
      }
      if (store.activeJob) {
        store.activeJob.tempChest = null;
        store.activeJob.placedTempChests = [];
        saveStore();
      }
      await sleep(120);
    } else if (store.activeJob && (store.activeJob.tempChest || store.activeJob.placedTempChests?.length)) {
      store.activeJob.tempChest = null;
      store.activeJob.placedTempChests = [];
      saveStore();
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
      if (blk && !['ladder', 'oak_planks', 'scaffolding', 'air'].includes(blk.name)) {
        continue;
      }
      try {
        bot?.chat?.(`/minecraft:setblock ${sc.x} ${sc.y} ${sc.z} minecraft:air replace`);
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
    const existing = store.activeJob?.tempChest;
    if (existing?.primary && existing?.placedByJob) {
      const blk = bot?.blockAt?.(new Vec3(existing.primary.x, existing.primary.y, existing.primary.z));
      if (blk && (blk.name === 'chest' || blk.name === 'trapped_chest')) {
        return existing;
      }
    }

    const jobDim = getRecordDimension(store.activeJob);
    const spot = chooseTempChestPlacement(plan, anchor, jobDim);
    if (!spot) {
      console.warn('[MillenaireBuilder] 找不到安全且已加载的临时施工箱位置，回退至无箱施工模式');
      return null;
    }
    const py = spot.surfaceY;
    ensureCommandFeedbackDisabled(bot);
    bot.chat(`/minecraft:setblock ${spot.x} ${py + 1} ${spot.z} minecraft:air replace`);
    bot.chat(`/minecraft:setblock ${spot.x2} ${py + 1} ${spot.z2} minecraft:air replace`);
    bot.chat(`/minecraft:setblock ${spot.x} ${py} ${spot.z} minecraft:chest[facing=${spot.facing},type=${spot.type1}] replace`);
    bot.chat(`/minecraft:setblock ${spot.x2} ${py} ${spot.z2} minecraft:chest[facing=${spot.facing},type=${spot.type2}] replace`);
    await sleep(220);

    const primaryPos = { x: spot.x, y: py, z: spot.z };
    const secondaryPos = { x: spot.x2, y: py, z: spot.z2 };
    const tc = {
      primary: primaryPos,
      secondary: secondaryPos,
      facing: spot.facing,
      placedByJob: true,
    };
    if (store.activeJob) {
      store.activeJob.tempChest = tc;
      store.activeJob.placedTempChests = [primaryPos, secondaryPos];
      saveStore();
    }
    return tc;
  }

  function getBotBuildInventoryCounts() {
    const counts = new Map();
    for (const item of bot?.inventory?.items?.() ?? []) {
      if (hasBuildTag(item)) {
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
        bot.chat(`/minecraft:clear ${bot.username} minecraft:${name}[minecraft:custom_data={geminicat_build:1b}] ${qty}`);
      } catch {
        // ignore
      }
      consumedMap.set(name, 0);
      await sleep(35);
    }
  }

  /**
   * 临时施工箱分批/按层补料（严防背包溢出）：
   * 1. 先检查当前层所需建材与背包余量，保留 >= 4 个空槽位
   * 2. 若背包空间紧张，先把暂时用不到的 geminicat_build 建材存回施工箱
   * 3. 通过 /minecraft:item replace block 写入施工箱空槽，再由 Bot 开箱取走当前批所需物料
   */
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

    const tcPos = tempChest?.primary ? new Vec3(tempChest.primary.x, tempChest.primary.y, tempChest.primary.z) : null;
    if (tcPos) {
      try {
        if (bot.entity?.position && bot.entity.position.distanceTo(tcPos.offset(0.5, 0.5, 0.5)) > 4.2) {
          await gotoWithAbort(bot, new GoalNear(tcPos.x, tcPos.y, tcPos.z, 2), {
            allowClearFoliage: true,
            timeoutMs: 8000,
            thinkTimeout: 1200,
            stuckTimeoutMs: 2200,
            signal,
          });
        }
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
      }

      const chestBlk = bot.blockAt(tcPos);
      if (chestBlk && (chestBlk.name === 'chest' || chestBlk.name === 'trapped_chest')) {
        let container = null;
        try {
          container = await bot.openContainer(chestBlk);
          await sleep(180);

          // 若背包空位 < 6，先存回本层不需要的施工建材腾空间（仅安全存入不存在同类型未标记玩家物资的建材）
          if (getBotFreeInventorySlots() < 6) {
            const invItems = bot.inventory?.items?.() ?? [];
            const untaggedTypes = new Set(
              invItems.filter((it) => !hasBuildTag(it)).map((it) => it.type)
            );
            for (const item of invItems) {
              if (!hasBuildTag(item)) continue;
              if (neededMap.has(item.name)) continue;
              if (untaggedTypes.has(item.type)) continue;
              try {
                await container.deposit(item.type, null, item.count);
              } catch {
                break;
              }
            }
          }

          // 统计施工箱当前已存施工物料
          const chestCapacity = Number(container.inventoryStart || 27);
          const chestHave = new Map();
          const freeChestSlots = [];
          for (let s = 0; s < chestCapacity; s++) {
            const slotItem = container.slots?.[s];
            if (!slotItem) {
              freeChestSlots.push(s);
            } else if (hasBuildTag(slotItem)) {
              chestHave.set(slotItem.name, (chestHave.get(slotItem.name) || 0) + slotItem.count);
            }
          }

          // 将施工箱里缺失的本层所需物料按槽位直接写入箱子（primary: 0..26, secondary: 27..53）
          let slotCursor = 0;
          let wroteAny = false;
          for (const { itemName, missing } of missingFromBot) {
            const inChest = chestHave.get(itemName) || 0;
            let toStock = Math.max(0, missing - inChest);
            const maxStack = getItemMaxStack(itemName);
            while (toStock > 0 && slotCursor < freeChestSlots.length) {
              const globalSlot = freeChestSlots[slotCursor++];
              const qty = Math.min(toStock, maxStack);
              const targetBox = globalSlot < 27 ? tempChest.primary : (tempChest.secondary || tempChest.primary);
              const localSlot = globalSlot < 27 ? globalSlot : globalSlot - 27;
              bot.chat(
                `/minecraft:item replace block ${targetBox.x} ${targetBox.y} ${targetBox.z} container.${localSlot} with minecraft:${itemName}[minecraft:enchantments={"minecraft:vanishing_curse":1},minecraft:custom_data={geminicat_build:1b}] ${qty}`
              );
              toStock -= qty;
              wroteAny = true;
              await sleep(45);
            }
          }
          if (wroteAny) {
            await sleep(240);
          }

          // 从施工箱取出当前层需要但背包不够的物料，严格保留 >= 4 空槽防溢出
          for (const { itemName, missing } of missingFromBot) {
            freeSlots = getBotFreeInventorySlots();
            if (freeSlots <= 4) break;
            const maxStack = getItemMaxStack(itemName);
            const maxWithdrawBySlots = Math.max(0, (freeSlots - 4) * maxStack);
            const targetPull = Math.min(missing, maxWithdrawBySlots);
            if (targetPull <= 0) continue;

            const chestItems = typeof container.containerItems === 'function'
              ? container.containerItems()
              : (container.slots || []).slice(0, chestCapacity).filter(Boolean);
            const matching = chestItems.filter((it) => it.name === itemName);
            let remainingPull = targetPull;
            for (const stack of matching) {
              if (remainingPull <= 0 || getBotFreeInventorySlots() <= 4) break;
              const take = Math.min(remainingPull, stack.count);
              try {
                await container.withdraw(stack.type, null, take);
                remainingPull -= take;
              } catch {
                break;
              }
            }
          }
          return;
        } catch (err) {
          if (err?.name === 'AbortError' || signal?.aborted) throw err;
        } finally {
          if (container) {
            try {
              await sleep(180);
              container.close();
              await sleep(180);
            } catch {
              // ignore
            }
          }
        }
      }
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
          `/minecraft:give ${bot.username} minecraft:${itemName}[minecraft:enchantments={"minecraft:vanishing_curse":1},minecraft:custom_data={geminicat_build:1b}] ${qty}`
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
    let found = bot.inventory?.items?.().find((i) => i.name === itemName);
    if (!found && bot.username) {
      const needMap = new Map([[itemName, Math.min(32, getItemMaxStack(itemName))]]);
      await restockLayerFromTempChest(needMap, tempChest, signal, { consumedMap });
      found = bot.inventory?.items?.().find((i) => i.name === itemName);
    }
    if (found) {
      try {
        await bot.equip(found, 'hand');
      } catch {
        // ignore equip race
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
    if (dyFromAnchor >= 3 && botPos.distanceTo(worldPos.offset(0.5, 0.5, 0.5)) > 5.2) {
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
        return Math.hypot(sp.x - worldPos.x, sp.z - worldPos.z) <= 5.5;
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
          if (!colBlk || CLEAR_REPLACEABLE_UNDERFOOT.has(colBlk.name)) {
            bot.chat(`/minecraft:setblock ${chosen.x} ${y} ${chosen.z} minecraft:oak_planks replace`);
            const k = `${chosen.x},${y},${chosen.z}`;
            if (!existingKeys.has(k)) {
              scaffolds.push({ x: chosen.x, y, z: chosen.z, kind: 'plank' });
              existingKeys.add(k);
            }
          }
          const lx = chosen.x + chosen.ladderDx;
          const lz = chosen.z + chosen.ladderDz;
          const ladBlk = bot.blockAt(new Vec3(lx, y, lz));
          if (!ladBlk || CLEAR_REPLACEABLE_UNDERFOOT.has(ladBlk.name)) {
            bot.chat(`/minecraft:setblock ${lx} ${y} ${lz} minecraft:ladder[facing=${chosen.facing}] replace`);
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
            timeoutMs: 7000,
            thinkTimeout: 1200,
            stuckTimeoutMs: 2200,
            signal,
          });
        } catch (err) {
          if (err?.name === 'AbortError' || signal?.aborted) throw err;
        }
      }
    }

    // 兜底：若依然有高度差但水平距离较远，先走到水平可达投影处，避免卡半空死等
    const horizDist = Math.hypot(bot.entity.position.x - (worldPos.x + 0.5), bot.entity.position.z - (worldPos.z + 0.5));
    if (horizDist > 5.2) {
      try {
        await gotoWithAbort(bot, new GoalNear(worldPos.x, anchor.y, worldPos.z, 4), {
          allowClearFoliage: true,
          timeoutMs: 5000,
          thinkTimeout: 1000,
          stuckTimeoutMs: 1800,
          signal,
        });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
      }
    }
    return true;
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
      if (!curBlk || AIR_NAMES.has(curBlk.name)) return true;
      if (isProtectedClearingBlock(curBlk.name) || isMillenaireCustomNoteBlock(curBlk)) return true;
      if (plan && anchor) {
        await ensureReachableForBuild(worldPos, plan, anchor, signal);
      } else {
        await walkToReachable(bot, worldPos, signal);
      }
      try {
        await bot.lookAt(worldPos.offset(0.5, 0.5, 0.5), true);
        if (bot.canDigBlock(curBlk) && bot.entity.position.distanceTo(worldPos) <= 4.6) {
          await equipBestToolForBlock(bot, curBlk, { baseState });
          await bot.dig(curBlk, true);
        } else {
          bot.swingArm('right');
          bot.chat(`/minecraft:setblock ${task.wx} ${task.wy} ${task.wz} minecraft:air replace`);
        }
      } catch {
        bot.chat(`/minecraft:setblock ${task.wx} ${task.wy} ${task.wz} minecraft:air replace`);
      }
      if (stats) stats.airCarved = (stats.airCarved || 0) + 1;
      if (stepDelayMs > 0) await sleep(Math.min(stepDelayMs, 90));
      return true;
    }

    if (isBlockMatchingTarget(bot, worldPos, task.name, task.props)) {
      if (stats) stats.skippedExisting = (stats.skippedExisting || 0) + 1;
      return true;
    }

    if (plan && anchor) {
      await ensureReachableForBuild(worldPos, plan, anchor, signal);
    } else {
      await walkToReachable(bot, worldPos, signal);
    }
    await equipBuildItem(task.name, { tempChest, signal, consumedMap });

    const isCustomNoteBlock =
      stripNamespace(task.name) === 'note_block' &&
      task.props &&
      (task.props.instrument !== undefined || task.props.note !== undefined || task.props.powered !== undefined);

    try {
      await bot.lookAt(worldPos.offset(0.5, 0.5, 0.5), true);
      bot.swingArm('right');
    } catch {
      // ignore look/swing edge
    }

    const currentJobIsNotreDame = isProtectedNotreDame(null, store.activeJob?.id, store.activeJob?.id);
    if (
      !currentJobIsNotreDame &&
      intersectsProtectedNotreDame(
        { minX: task.wx, maxX: task.wx, minY: task.wy, maxY: task.wy, minZ: task.wz, maxZ: task.wz },
        getRecordDimension(store.activeJob),
        2
      )
    ) {
      return false;
    }

    let placedPhysically = false;
    const canTryPlainPhysical = isPlainStateFreeCube(task.name, task.props);
    const canTryVerticalLog = !canTryPlainPhysical && isVerticalAxisLogOrWood(task.name, task.props);
    if (!isCustomNoteBlock && preferPhysicalCube && (canTryPlainPhysical || canTryVerticalLog)) {
      const existing = bot.blockAt(worldPos);
      const spaceReady = !existing || CLEAR_REPLACEABLE_UNDERFOOT.has(existing.name);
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
      const effectiveProps = isCustomNoteBlock
        ? { ...task.props, powered: task.props.powered ?? 'true' }
        : task.props;
      const targetStr = formatSetblockTarget(task.name, effectiveProps);
      bot.chat(`/minecraft:setblock ${task.wx} ${task.wy} ${task.wz} ${targetStr} replace`);

      const usedItem = mapBlockToItemName(task.name);
      const short = stripNamespace(task.name);
      const isSecondHalf =
        (short.endsWith('_bed') && task.props?.part === 'head') ||
        (short.endsWith('_door') && task.props?.half === 'upper');
      if (usedItem && consumedMap && !isSecondHalf) {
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
    return true;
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
          const blk = bot.blockAt(new Vec3(wx, wy, wz));
          if (!blk || AIR_NAMES.has(blk.name)) continue;
          if (isProtectedClearingBlock(blk.name) || isMillenaireCustomNoteBlock(blk)) continue;

          const target = plan.allGrid.get(`${dx},${dy},${dz}`);
          if (wy < surfaceY && !target) {
            continue;
          }
          if (target && isBlockMatchingTarget(bot, blk.position, target.name, target.props)) {
            continue;
          }

          await walkToReachable(bot, blk.position, signal);
          try {
            await bot.lookAt(blk.position.offset(0.5, 0.5, 0.5), true);
            if (bot.canDigBlock(blk) && bot.entity.position.distanceTo(blk.position) <= 4.6) {
              await equipBestToolForBlock(bot, blk, { baseState });
              await bot.dig(blk, true);
            } else {
              bot.swingArm('right');
              bot.chat(`/minecraft:setblock ${wx} ${wy} ${wz} minecraft:air replace`);
            }
          } catch (err) {
            if (err?.name === 'AbortError' || signal?.aborted) throw err;
            bot.chat(`/minecraft:setblock ${wx} ${wy} ${wz} minecraft:air replace`);
          }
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
          if (cur && !CLEAR_REPLACEABLE_UNDERFOOT.has(cur.name) && cur.boundingBox === 'block') {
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
          await placeSingleBlockTask(
            { wx, wy, wz, name: fillName, props: {} },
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
        if (isInsideExistingBuilding(wx, surfaceY, wz, 0)) continue;

        // 1) 削平过高的陡峭山坡（ring 1 允许到 surfaceY+1，ring 2 允许到 surfaceY+2）
        const maxAllowedY = surfaceY + ringDist;
        for (let wy = surfaceY + 5; wy > maxAllowedY; wy--) {
          const blk = bot.blockAt(new Vec3(wx, wy, wz));
          if (!blk || AIR_NAMES.has(blk.name)) continue;
          if (!NATURAL_TERRAIN_BLENDING.has(blk.name)) break;
          if (isProtectedClearingBlock(blk.name) || isMillenaireCustomNoteBlock(blk)) break;
          try {
            await walkToReachable(bot, blk.position, signal);
            if (bot.canDigBlock(blk) && bot.entity.position.distanceTo(blk.position) <= 4.6) {
              await equipBestToolForBlock(bot, blk, { baseState });
              await bot.dig(blk, true);
            } else {
              bot.chat(`/minecraft:setblock ${wx} ${wy} ${wz} minecraft:air replace`);
            }
          } catch (err) {
            if (err?.name === 'AbortError' || signal?.aborted) throw err;
            bot.chat(`/minecraft:setblock ${wx} ${wy} ${wz} minecraft:air replace`);
          }
          await sleep(40);
        }

        // 2) 对紧贴建筑 1 格的深坑做阶梯渐变补土（避免门口/墙边踩空）
        if (ringDist === 1) {
          let gapDepth = 0;
          for (let depth = 1; depth <= 4; depth++) {
            const cur = bot.blockAt(new Vec3(wx, surfaceY - depth, wz));
            if (cur && !CLEAR_REPLACEABLE_UNDERFOOT.has(cur.name) && cur.boundingBox === 'block') {
              break;
            }
            gapDepth = depth;
          }
          if (gapDepth >= 2) {
            for (let depth = gapDepth; depth >= 1; depth--) {
              const wy = surfaceY - depth;
              const fillName = depth === 1 ? 'minecraft:grass_block' : 'minecraft:dirt';
              await placeSingleBlockTask(
                { wx, wy, wz, name: fillName, props: {} },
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
        if (!isResumingSame) {
          store.activeJob = {
            id: bp.id,
            name: bp.name,
            level: targetLevel,
            isUpgrade: Boolean(isUpgrade),
            dimension: 'overworld',
            placed: 0,
            total: plan.total,
            phase: isUpgrade ? 'pass1' : 'clearing',
            currentLayer: 0,
            blockIndex: 0,
            anchor: { ...anchor },
            facing,
            tempChest: null,
            placedTempChests: [],
            scaffolds: [],
            stats: { ...defaultStats },
            paused: false,
            pausedReason: null,
            completedKeys: [],
            startedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          saveStore();
        } else {
          store.activeJob.dimension = getRecordDimension(store.activeJob);
          store.activeJob.paused = false;
          store.activeJob.pausedReason = null;
          store.activeJob.total = plan.total;
          if (!Array.isArray(store.activeJob.scaffolds)) store.activeJob.scaffolds = [];
          if (!Array.isArray(store.activeJob.placedTempChests)) store.activeJob.placedTempChests = [];
          if (!store.activeJob.stats || typeof store.activeJob.stats !== 'object') {
            store.activeJob.stats = { ...defaultStats };
          }
          saveStore();
        }
        const stats = store.activeJob.stats;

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

        // 工地旁放置临时施工大箱子（防背包溢出）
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
          const short = stripNamespace(t.name);
          if (short.endsWith('_bed') && t.props?.part === 'head') continue;
          if (short.endsWith('_door') && t.props?.half === 'upper') continue;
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

          const short = stripNamespace(task.name);
          const isBedFoot = short.endsWith('_bed') && task.props?.part === 'foot';
          const isDoorLower = short.endsWith('_door') && task.props?.half === 'lower';
          const isPairedFirstHalf = isBedFoot || isDoorLower;

          await placeSingleBlockTask(task, isPairedFirstHalf ? 0 : resolveStepDelay(bp), signal, {
            preferPhysicalCube: false,
            tempChest,
            consumedMap,
            plan,
            anchor,
            stats,
          });
          completedSet.add(key);
          placedTotal += 1;

          // 对床与门：零延迟紧接着按精确朝向落位配对的 head / upper，避免相邻床串位或单半块被服务端刷新掉落
          if (isPairedFirstHalf) {
            const BED_HEAD_OFFSETS = {
              north: [0, -1],
              south: [0, 1],
              east: [1, 0],
              west: [-1, 0],
            };
            const pairTask = plan.pass2.find((candidate) => {
              if (stripNamespace(candidate.name) !== short) return false;
              if (isDoorLower) {
                return candidate.wx === task.wx && candidate.wz === task.wz && candidate.wy === task.wy + 1;
              }
              const bf = normalizeFacing(task.props?.facing || 'north');
              const [hdx, hdz] = BED_HEAD_OFFSETS[bf] || [0, -1];
              return (
                candidate.wy === task.wy &&
                candidate.wx === task.wx + hdx &&
                candidate.wz === task.wz + hdz &&
                candidate.props?.part === 'head'
              );
            });
            if (pairTask) {
              const pairKey = `p2:${pairTask.dx},${pairTask.dy},${pairTask.dz}`;
              if (!completedSet.has(pairKey)) {
                const pairTargetStr = formatSetblockTarget(pairTask.name, pairTask.props);
                bot.chat(`/minecraft:setblock ${pairTask.wx} ${pairTask.wy} ${pairTask.wz} ${pairTargetStr} replace`);
                if (stats) stats.setblockFallback = (stats.setblockFallback || 0) + 1;
                completedSet.add(pairKey);
                const delayMs = resolveStepDelay(bp);
                if (delayMs > 0) await sleep(Math.min(delayMs, 90));
              }
            }
          }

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

        if (recordIdx >= 0) store.buildings[recordIdx] = record;
        else store.buildings.push(record);

        const finalStats = { ...stats };
        store.activeJob = null;
        saveStore();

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
            Promise.resolve(onBuildComplete({ blueprint: bp, building: record, isUpgrade: Boolean(isUpgrade), stats: finalStats })).catch(() => {});
          } catch {
            // ignore onBuildComplete callback error
          }
        }

        return { ok: true, building: record, placed: placedTotal, total: plan.total, stats: finalStats };
      } catch (err) {
        if (err?.name === 'AbortError' || signal.aborted) {
          if (paused && store.activeJob) {
            store.activeJob.paused = true;
            store.activeJob.completedKeys = [...completedSet];
            store.activeJob.updatedAt = new Date().toISOString();
            saveStore();
            return { ok: false, reason: 'paused', activeJob: getStatus().activeJob };
          }
          // 非暂停而是取消：清理脚手架、临时箱和余料
          await cleanupScaffolds();
          await cleanupTempChestAndMaterials();
          store.activeJob = null;
          saveStore();
          return { ok: false, reason: 'cancelled' };
        }
        console.error('[MillenaireBuilder] 建造异常:', err.message);
        await cleanupBuildMaterials();
        return { ok: false, reason: err.message };
      } finally {
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
        if (activeAbortController === localController) {
          activeAbortController = null;
        }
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

  function resolveAnchorPos(anchor, player) {
    if (anchor && Number.isFinite(Number(anchor.x)) && Number.isFinite(Number(anchor.z))) {
      return {
        x: Math.floor(Number(anchor.x)),
        y: Math.floor(Number(anchor.y ?? bot?.entity?.position?.y ?? 64)),
        z: Math.floor(Number(anchor.z)),
      };
    }
    const pEnt = player ? bot?.players?.[player]?.entity : null;
    if (pEnt?.position) {
      const yaw = Number(pEnt.yaw || 0);
      return {
        x: Math.floor(pEnt.position.x - Math.sin(yaw) * 4),
        y: Math.floor(pEnt.position.y),
        z: Math.floor(pEnt.position.z - Math.cos(yaw) * 4),
      };
    }
    const bPos = bot?.entity?.position;
    if (bPos) {
      return {
        x: Math.floor(bPos.x + 2),
        y: Math.floor(bPos.y),
        z: Math.floor(bPos.z + 2),
      };
    }
    return { x: 0, y: 64, z: 0 };
  }

  async function startBuild({
    blueprintId,
    anchor,
    facing = 'north',
    level = 0,
    player,
    signal,
    wandAuthorized = false,
    marvelWandAuthorized = false,
  } = {}) {
    await initialCustomReady;
    if (!wandAuthorized) {
      return { ok: false, reason: 'wand_authorization_required', blueprintId };
    }
    const bp = findBlueprint(blueprintId);
    if (!bp) {
      return { ok: false, reason: 'unknown_blueprint', blueprintId };
    }
    if (bp.marvel === true && !marvelWandAuthorized) {
      return { ok: false, reason: 'marvel_wand_required', blueprintId: bp.id };
    }
    const maxLevel = bp.levels.reduce((m, l) => Math.max(m, Number(l.level || 0)), 0);
    const targetLevel = Math.max(0, Math.min(maxLevel, Number(level) || 0));
    const currentDim = getCurrentBotDimension();
    if (currentDim !== 'overworld') {
      return {
        ok: false,
        reason: 'wrong_dimension',
        currentDimension: currentDim,
        requiredDimension: 'overworld',
        message: `只能在主世界（overworld）建造村庄建筑，当前处于 ${currentDim} 喵~`,
      };
    }
    const resolvedAnchor = resolveAnchorPos(anchor, player);
    const resolvedFacing = normalizeFacing(facing);
    if (!isProtectedNotreDame(null, bp.id, bp.id)) {
      const plannedBounds = computePlannedBounds(bp, resolvedAnchor, resolvedFacing);
      if (intersectsProtectedNotreDame(plannedBounds, currentDim, 2)) {
        return {
          ok: false,
          reason: 'notre_dame_protected',
          message: '规划建造区域与受保护的巴黎圣母院奇观相邻/重叠，已拒绝施工喵~',
        };
      }
    }

    if (activeAbortController) {
      activeAbortController.abort();
    }
    await waitForActiveJobIdle();
    if (signal?.aborted || !bot?.entity || bot?._client?.ended) {
      return { ok: false, reason: 'aborted' };
    }

    // 若存在上一座未清理的脚手架或临时箱，先清理再开工
    if (store.activeJob) {
      await cleanupScaffolds();
      await cleanupTempChestAndMaterials();
    }

    store.activeJob = null;
    saveStore();

    return await executeConstructionJob({
      bp,
      anchor: resolvedAnchor,
      facing: resolvedFacing,
      targetLevel,
      isUpgrade: false,
      externalSignal: signal,
    });
  }

  async function upgradeBuilding({ player, buildingId, targetPos, signal } = {}) {
    await initialCustomReady;
    if (!store.buildings.length) {
      return { ok: false, reason: 'no_built_buildings' };
    }

    let matched = buildingId
      ? store.buildings.find((b) => b.id === buildingId) || null
      : null;

    let refPos = null;
    if (!matched) {
      if (targetPos && Number.isFinite(Number(targetPos.x)) && Number.isFinite(Number(targetPos.z))) {
        refPos = new Vec3(Number(targetPos.x), Number(targetPos.y ?? 64), Number(targetPos.z));
      } else if (Array.isArray(targetPos) && targetPos.length >= 3) {
        refPos = new Vec3(Number(targetPos[0]), Number(targetPos[1]), Number(targetPos[2]));
      } else if (player && bot?.players?.[player]?.entity?.position) {
        refPos = bot.players[player].entity.position;
      } else if (bot?.entity?.position) {
        refPos = bot.entity.position;
      }
    }

    if (!matched && refPos) {
      matched = store.buildings.find((b) => {
        const a = b.anchor || { x: 0, y: 0, z: 0 };
        const w = b.width || 10;
        const h = b.height || 8;
        const d = b.depth || 10;
        return (
          refPos.x >= a.x - 3 &&
          refPos.x <= a.x + w + 3 &&
          refPos.z >= a.z - 3 &&
          refPos.z <= a.z + d + 3 &&
          refPos.y >= a.y - 3 &&
          refPos.y <= a.y + h + 4
        );
      });

      if (!matched) {
        let bestDist = Infinity;
        for (const b of store.buildings) {
          const center = new Vec3(
            (b.anchor?.x || 0) + (b.width || 8) / 2,
            b.anchor?.y || 64,
            (b.anchor?.z || 0) + (b.depth || 8) / 2
          );
          const dist = refPos.distanceTo(center);
          if (dist <= 20 && dist < bestDist) {
            bestDist = dist;
            matched = b;
          }
        }
      }
    } else if (!matched) {
      matched = store.buildings[store.buildings.length - 1];
    }

    if (!matched) {
      return { ok: false, reason: 'no_building_nearby' };
    }

    const bp = findBlueprint(matched.blueprintId);
    if (!bp) {
      return { ok: false, reason: 'blueprint_not_found', blueprintId: matched.blueprintId };
    }

    const targetDim = getRecordDimension(matched);
    const currentDim = getCurrentBotDimension();
    if (currentDim !== targetDim) {
      return {
        ok: false,
        reason: 'wrong_dimension',
        currentDimension: currentDim,
        requiredDimension: targetDim,
        message: `当前维度（${currentDim}）与目标建筑维度（${targetDim}）不一致，无法升级喵~`,
      };
    }

    const nextLevel = Number(matched.level || 0) + 1;
    const hasNext = bp.levels.some((l) => Number(l.level) === nextLevel);
    if (!hasNext) {
      return { ok: false, reason: 'already_max_level', building: matched };
    }

    if (!isProtectedNotreDame(matched)) {
      const upgradeBounds = computePlannedBounds(bp, matched.anchor, normalizeFacing(matched.facing));
      if (intersectsProtectedNotreDame(upgradeBounds, targetDim, 2)) {
        return {
          ok: false,
          reason: 'notre_dame_protected',
          message: '升级扩建区域与受保护的巴黎圣母院奇观相邻/重叠，已拒绝施工喵~',
        };
      }
    }

    if (activeAbortController) {
      activeAbortController.abort();
    }
    await waitForActiveJobIdle();
    if (signal?.aborted || !bot?.entity || bot?._client?.ended) {
      return { ok: false, reason: 'aborted' };
    }

    if (store.activeJob) {
      await cleanupScaffolds();
      await cleanupTempChestAndMaterials();
    }
    store.activeJob = null;
    saveStore();

    return await executeConstructionJob({
      bp,
      anchor: matched.anchor,
      facing: normalizeFacing(matched.facing),
      targetLevel: nextLevel,
      isUpgrade: true,
      externalSignal: signal,
    });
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

  async function resumeBuild({ signal } = {}) {
    await initialCustomReady;
    await waitForActiveJobIdle();
    if (signal?.aborted || !bot?.entity || bot?._client?.ended) {
      return { ok: false, reason: 'aborted' };
    }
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
    const bp = findBlueprint(job.id);
    if (!bp) {
      return { ok: false, reason: 'blueprint_not_found', blueprintId: job.id };
    }
    paused = false;
    return await executeConstructionJob({
      bp,
      anchor: job.anchor,
      facing: normalizeFacing(job.facing),
      targetLevel: Number(job.level || 0),
      isUpgrade: Boolean(job.isUpgrade),
      externalSignal: signal,
    });
  }

  async function cancelBuild() {
    paused = false;
    const hadJob = Boolean(buildingLock || store.activeJob);
    if (activeAbortController) {
      activeAbortController.abort();
    }
    await waitForActiveJobIdle();
    await cleanupScaffolds();
    await cleanupTempChestAndMaterials();
    store.activeJob = null;
    saveStore();
    return { ok: true, cancelled: hadJob };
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
      bp = findBlueprint(blueprintId);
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

  async function removeBuilding({ buildingId, blueprintId, targetPos, force = false } = {}) {
    await initialCustomReady;
    if (isProtectedNotreDame(null, buildingId, blueprintId)) {
      return { ok: false, reason: 'notre_dame_protected', message: '巴黎圣母院是世界奇观，不可拆除喵~' };
    }
    if (!store.buildings.length) {
      return { ok: false, reason: 'no_built_buildings' };
    }

    let idx = buildingId
      ? store.buildings.findIndex((b) => b.id === buildingId)
      : -1;

    if (idx < 0 && targetPos && Number.isFinite(Number(targetPos.x)) && Number.isFinite(Number(targetPos.z))) {
      const rx = Number(targetPos.x);
      const ry = Number(targetPos.y ?? 64);
      const rz = Number(targetPos.z);
      idx = store.buildings.findIndex((b) => {
        const a = b.anchor || { x: 0, y: 0, z: 0 };
        const w = Math.max(1, Number(b.width || 10));
        const h = Math.max(1, Number(b.height || 8));
        const d = Math.max(1, Number(b.depth || 10));
        return (
          rx >= a.x - 1 &&
          rx <= a.x + w &&
          rz >= a.z - 1 &&
          rz <= a.z + d &&
          ry >= a.y - 2 &&
          ry <= a.y + h + 2
        );
      });
    }

    if (idx < 0) {
      return { ok: false, reason: 'building_not_found' };
    }

    const candidate = store.buildings[idx];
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

    const bp = findBlueprint(candidate.blueprintId);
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

    // Scan for non-empty player containers before demolishing
    const nonEmptyContainers = scanNonEmptyContainersInBounds(bounds);
    if (nonEmptyContainers.length > 0 && force !== true) {
      return {
        ok: false,
        reason: 'non_empty_containers',
        containers: nonEmptyContainers,
        message: `检测到建筑内有 ${nonEmptyContainers.length} 个非空玩家容器，已中止拆除以保护物品（如需强制拆除请传入 force: true）喵~`,
      };
    }

    // Execute demolish/clear FIRST; only remove building record & landmarks AFTER demolish succeeds
    try {
      if (
        store.activeJob &&
        store.activeJob.anchor &&
        candidate.anchor &&
        store.activeJob.anchor.x === candidate.anchor.x &&
        store.activeJob.anchor.y === candidate.anchor.y &&
        store.activeJob.anchor.z === candidate.anchor.z
      ) {
        await cancelBuild();
      }
      if (typeof bot?.chat === 'function') {
        ensureCommandFeedbackDisabled(bot);
        const stepY = Math.max(
          1,
          Math.floor(32000 / Math.max(1, (bounds.maxX - bounds.minX + 1) * (bounds.maxZ - bounds.minZ + 1)))
        );
        for (let y = bounds.minY; y <= bounds.maxY; y += stepY) {
          const yEnd = Math.min(bounds.maxY, y + stepY - 1);
          bot.chat(`/minecraft:fill ${bounds.minX} ${y} ${bounds.minZ} ${bounds.maxX} ${yEnd} ${bounds.maxZ} minecraft:air replace`);
        }
      }
    } catch (err) {
      console.error('[MillenaireBuilder] 执行拆除指令失败，已保留建筑名册与地标以供恢复:', err.message);
      return { ok: false, reason: 'demolish_failed', error: err.message };
    }

    const removed = store.buildings.splice(idx, 1)[0];
    saveStore();

    try {
      const lmRes = structuredMemory?.removeLandmark?.({
        buildingId: removed.id,
        dimension: candidateDim,
        name: removed.name,
        names: [removed.name, removed.blueprintName, bp?.name].filter(Boolean),
        pos: removed.anchor,
        bounds,
        category: 'village_building',
        radius: 8,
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
            cx >= bounds.minX - 1 &&
            cx <= bounds.maxX + 1 &&
            cy >= bounds.minY - 1 &&
            cy <= bounds.maxY + 1 &&
            cz >= bounds.minZ - 1 &&
            cz <= bounds.maxZ + 1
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

    console.log(`[MillenaireBuilder] 已从村庄名册移除建筑「${removed.name}」(${removed.id})，还原地表高度 grassY=${grassY}`);
    return { ok: true, building: removed, bounds };
  }

  return {
    loadAllBlueprints,
    getCatalogSummaries,
    getPreviewBlocks,
    getStatus,
    getResumableJob,
    getProtectedRegionSpecs,
    intersectsProtectedNotreDame,
    chooseTempChestPlacement,
    isTempChestPos,
    startBuild,
    upgradeBuilding,
    removeBuilding,
    pauseBuild,
    resumeBuild,
    cancelBuild,
    cleanupBuildMaterials,
  };
}
