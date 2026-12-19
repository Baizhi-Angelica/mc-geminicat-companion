/**
 * 按需零待机开销第一人称体素渲染 + 小米 MiMo-v2.6-Flash 视觉理解模块（bot/src/visionVlm.js）
 * - 平时零 CPU/内存占用，仅在玩家询问「看看」或主动调用时按需触发
 * - 纯 JS 3D DDA 体素光线投射（<=68 格，帧内方块缓存零重复查询，支持交叉面植物/花草、子体素 AABB、
 *   半透明玻璃与水体、镂空树叶、16×16 程序化 MC 像素纹理、4 角双线性体素 AO、方向光照、太阳/月亮/云层天空、
 *   以及带深度遮挡的 3D 风格化实体剪影）
 * - node:zlib 编码标准 RGB PNG 输出至 data/last_vision.png，并请求 mimo-v2.6-flash 生成自然猫娘观感
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { Vec3 } from 'vec3';
import { groundPlayerReply, resolvePlayerTarget } from './playerTarget.js';
import { postMiMoChatCompletion } from './mimoSpeech.js';

const deflateAsync = promisify(zlib.deflate);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BOT_ROOT = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(BOT_ROOT, '..');
const defaultOutPath = () => path.resolve(PROJECT_ROOT, process.env.DATA_DIR || 'data', 'last_vision.png');
const MILLENAIRE_BLOCKS_PATH = path.join(BOT_ROOT, 'blueprints', 'millenaire_blocks_registry.json');

const MILLENAIRE_BLOCK_COLORS = (() => {
  const map = new Map();
  try {
    if (fs.existsSync(MILLENAIRE_BLOCKS_PATH)) {
      const list = JSON.parse(fs.readFileSync(MILLENAIRE_BLOCKS_PATH, 'utf-8'));
      for (const entry of Array.isArray(list) ? list : []) {
        if (!entry?.instrument || entry?.note === undefined || !Array.isArray(entry?.rgb)) continue;
        const key = `${String(entry.instrument).toLowerCase()}:${String(entry.note)}`;
        map.set(key, {
          id: entry.id || key,
          zhName: entry.zhName || entry.id || '千年方块',
          rgb: entry.rgb.map((n) => Math.max(0, Math.min(255, Number(n) || 0))),
        });
      }
    }
  } catch (err) {
    console.warn('[VisionVLM] 加载 millenaire_blocks_registry.json 失败:', err.message);
  }
  return map;
})();

function resolveMillenaireNoteBlock(blk) {
  if (!blk || blk.name !== 'note_block' || typeof blk.getProperties !== 'function') return null;
  const props = blk.getProperties();
  if (!props || String(props.powered) !== 'true') return null;
  const key = `${String(props.instrument || '').toLowerCase()}:${String(props.note ?? '')}`;
  return MILLENAIRE_BLOCK_COLORS.get(key) || null;
}

// 几何类型常量
const GEOM_SOLID = 0;
const GEOM_WATER = 1;
const GEOM_CROSS = 2;
const GEOM_GLASS = 3;
const GEOM_GLASS_PANE = 4;
const GEOM_LEAVES = 5;
const GEOM_TORCH = 6;
const GEOM_LANTERN = 7;
const GEOM_SLAB = 8;
const GEOM_STAIRS = 9;
const GEOM_BED = 10;
const GEOM_SNOW = 11;
const GEOM_FLAT = 12; // carpet, pressure_plate, rail, redstone_wire
const GEOM_FARMLAND = 13;
const GEOM_CHEST = 14;
const GEOM_FENCE = 15;
const GEOM_WALL = 16;
const GEOM_DOOR = 17;
const GEOM_TRAPDOOR = 18;

const PASSABLE_AIR = new Set([
  'air',
  'cave_air',
  'void_air',
  'structure_void',
  'barrier',
  'light',
  'tripwire',
]);

const WATER_BLOCKS = new Set(['water', 'flowing_water']);

const CROSS_PLANTS = new Set([
  'short_grass',
  'grass',
  'tall_grass',
  'fern',
  'large_fern',
  'dead_bush',
  'seagrass',
  'tall_seagrass',
  'kelp',
  'kelp_plant',
  'wheat',
  'carrots',
  'potatoes',
  'beetroots',
  'sweet_berry_bush',
  'sugar_cane',
  'dandelion',
  'poppy',
  'blue_orchid',
  'allium',
  'azure_bluet',
  'oxeye_daisy',
  'cornflower',
  'lily_of_the_valley',
  'sunflower',
  'lilac',
  'rose_bush',
  'peony',
  'pink_petals',
  'torchflower',
  'pitcher_plant',
  'vine',
  'cobweb',
]);

const FLAT_DECOR = new Set(['rail', 'redstone_wire']);

const TORCH_BLOCKS = new Set([
  'torch',
  'wall_torch',
  'soul_torch',
  'soul_wall_torch',
  'redstone_torch',
  'redstone_wall_torch',
]);

const LANTERN_BLOCKS = new Set(['lantern', 'soul_lantern']);

const CHEST_BLOCKS = new Set(['chest', 'trapped_chest', 'ender_chest']);

const EMISSIVE_WARM = new Set([
  'torch',
  'wall_torch',
  'soul_torch',
  'soul_wall_torch',
  'redstone_torch',
  'redstone_wall_torch',
  'lantern',
  'soul_lantern',
  'glowstone',
  'shroomlight',
  'sea_lantern',
  'jack_o_lantern',
  'campfire',
  'soul_campfire',
  'lava',
  'flowing_lava',
]);

function classifyBlockGeom(name, props) {
  if (WATER_BLOCKS.has(name)) return GEOM_WATER;
  if (CROSS_PLANTS.has(name) || name.endsWith('_sapling') || name.endsWith('_tulip')) return GEOM_CROSS;
  if (FLAT_DECOR.has(name) || name.endsWith('_rail') || name.endsWith('_carpet') || name.endsWith('_pressure_plate')) {
    return GEOM_FLAT;
  }
  if (TORCH_BLOCKS.has(name)) return GEOM_TORCH;
  if (LANTERN_BLOCKS.has(name)) return GEOM_LANTERN;
  if (name === 'glass_pane' || name.endsWith('_stained_glass_pane')) return GEOM_GLASS_PANE;
  if (name === 'glass' || name.endsWith('_stained_glass') || name === 'tinted_glass' || name === 'ice' || name === 'frosted_ice') {
    return GEOM_GLASS;
  }
  if (name.endsWith('_leaves') || name === 'azalea_leaves' || name === 'flowering_azalea_leaves') return GEOM_LEAVES;
  if (name.endsWith('_slab')) {
    return props?.type === 'double' ? GEOM_SOLID : GEOM_SLAB;
  }
  if (name.endsWith('_stairs')) return GEOM_STAIRS;
  if (name.endsWith('_bed')) return GEOM_BED;
  if (name === 'snow') return GEOM_SNOW;
  if (name === 'farmland' || name === 'dirt_path') return GEOM_FARMLAND;
  if (CHEST_BLOCKS.has(name)) return GEOM_CHEST;
  if (name.endsWith('_fence') || name.endsWith('_fence_gate') || name === 'iron_bars') return GEOM_FENCE;
  if (name.endsWith('_wall') && !name.includes('sign') && !name.includes('banner') && !name.includes('skull') && !name.includes('head')) {
    return GEOM_WALL;
  }
  if (name.endsWith('_door')) return GEOM_DOOR;
  if (name.endsWith('_trapdoor')) return GEOM_TRAPDOOR;
  return GEOM_SOLID;
}

// 预计算 PNG CRC32 表
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeStr, dataBuf) {
  const typeBuf = Buffer.from(typeStr, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

async function encodeRgbPng(rgbBytes, width, height) {
  const stride = width * 3;
  const raw = Buffer.allocUnsafe(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0 (None)
    raw.set(rgbBytes.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: Truecolor RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = await deflateAsync(raw, { level: 3 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// 确定性整数哈希（像素纹理噪声/星点/云层用）
function hash2(x, y, seed = 0) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) & 255;
}

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function getWoodTint(name) {
  if (name.includes('dark_oak')) return [86, 58, 34];
  if (name.includes('spruce')) return [116, 84, 50];
  if (name.includes('birch')) return [206, 190, 136];
  if (name.includes('jungle')) return [168, 120, 86];
  if (name.includes('acacia')) return [176, 98, 56];
  if (name.includes('cherry')) return [226, 176, 182];
  if (name.includes('mangrove')) return [124, 56, 52];
  if (name.includes('bamboo')) return [198, 178, 86];
  if (name.includes('crimson')) return [112, 54, 76];
  if (name.includes('warped')) return [54, 114, 110];
  return [174, 138, 86]; // oak default
}

function getDyeColor(name) {
  if (name.startsWith('white_')) return [236, 240, 244];
  if (name.startsWith('light_gray_')) return [164, 166, 168];
  if (name.startsWith('gray_')) return [78, 84, 88];
  if (name.startsWith('black_')) return [34, 34, 40];
  if (name.startsWith('brown_')) return [118, 76, 46];
  if (name.startsWith('red_')) return [184, 48, 44];
  if (name.startsWith('orange_')) return [228, 122, 34];
  if (name.startsWith('yellow_')) return [236, 206, 58];
  if (name.startsWith('lime_')) return [122, 196, 44];
  if (name.startsWith('green_')) return [78, 114, 44];
  if (name.startsWith('cyan_')) return [42, 146, 156];
  if (name.startsWith('light_blue_')) return [104, 178, 224];
  if (name.startsWith('blue_')) return [56, 76, 168];
  if (name.startsWith('purple_')) return [134, 56, 176];
  if (name.startsWith('magenta_')) return [194, 78, 178];
  if (name.startsWith('pink_')) return [236, 144, 174];
  return null;
}

function getBlockBaseColor(name, faceAxis, normalSign) {
  if (!name) return [128, 128, 128];
  if (name === 'grass_block') {
    return faceAxis === 1 && normalSign > 0 ? [98, 168, 72] : [132, 94, 62];
  }
  if (name.includes('leaves') || name === 'azalea' || name === 'flowering_azalea') {
    if (name.includes('spruce')) return [54, 96, 58];
    if (name.includes('birch')) return [96, 148, 66];
    if (name.includes('cherry')) return [234, 166, 192];
    if (name.includes('dark_oak')) return [56, 114, 44];
    return [66, 134, 52];
  }
  if (name.endsWith('_log') || name.endsWith('_wood') || name.endsWith('_stem')) {
    if (name.includes('birch')) return [218, 214, 204];
    if (name.includes('spruce') || name.includes('dark_oak')) return [72, 50, 32];
    if (name.includes('cherry')) return [86, 52, 62];
    return [112, 84, 54];
  }
  if (name === 'dirt' || name === 'coarse_dirt' || name === 'rooted_dirt' || name === 'farmland') {
    return name === 'farmland' ? [104, 70, 44] : [134, 96, 66];
  }
  if (name === 'dirt_path') {
    return faceAxis === 1 && normalSign > 0 ? [164, 138, 86] : [134, 96, 66];
  }
  if (name.includes('sandstone')) return [216, 200, 148];
  if (name === 'red_sand') return [196, 108, 56];
  if (name.includes('sand') || name === 'gravel') {
    return name === 'gravel' ? [136, 132, 130] : [222, 208, 160];
  }
  if (name.includes('chest') || name === 'barrel') {
    return name === 'ender_chest' ? [42, 54, 62] : [168, 122, 62];
  }
  if (name === 'crafting_table') return [158, 110, 68];
  if (name.includes('furnace') || name === 'smoker') return [114, 114, 118];
  if (name === 'bookshelf') return [166, 130, 82];
  if (name.endsWith('_bed')) return getDyeColor(name) || [192, 66, 62];
  if (name.includes('bricks')) {
    if (name.includes('deepslate')) return [74, 76, 84];
    if (name.includes('stone_bricks')) return [124, 126, 130];
    if (name.includes('mud_bricks')) return [142, 114, 92];
    if (name.includes('nether')) return [62, 34, 38];
    return [168, 86, 68];
  }
  if (name.includes('terracotta')) return getDyeColor(name) || [164, 98, 72];
  if (name.includes('deepslate')) return [78, 80, 88];
  if (name === 'granite' || name === 'polished_granite') return [154, 108, 92];
  if (name === 'diorite' || name === 'polished_diorite') return [192, 192, 194];
  if (name === 'andesite' || name === 'polished_andesite') return [138, 140, 142];
  if (name.includes('cobble') || name === 'stone' || name.includes('stone_')) {
    return [132, 134, 138];
  }
  if (
    name.includes('planks') ||
    name.includes('door') ||
    name.includes('trapdoor') ||
    name.includes('fence') ||
    name.includes('stairs') ||
    name.includes('slab')
  ) {
    if (name.includes('iron')) return [184, 188, 194];
    return getWoodTint(name);
  }
  if (name.includes('glass')) return getDyeColor(name) || [194, 228, 244];
  if (name.includes('lava')) return [246, 112, 28];
  if (EMISSIVE_WARM.has(name)) return [252, 212, 112];
  if (name.includes('snow') || name === 'white_wool' || name === 'white_concrete') return [236, 240, 246];
  if (name.includes('ice')) return [156, 204, 248];
  const dye = getDyeColor(name);
  if (dye) return dye;
  if (name.includes('wool') || name.includes('concrete')) return [188, 182, 176];
  return [144, 142, 138];
}

// 输出缓冲 [r, g, b]，零分配
const _texRgb = [0, 0, 0];

/**
 * 16×16 程序化 MC 风格像素纹理采样
 * tx, ty ∈ [0..15]，ty=0 为面顶部，ty=15 为面底部
 */
function sampleBlockTexture(name, millBlock, faceAxis, normalSign, tx, ty, props) {
  // 1. Millénaire note_block 自定义方块纹理
  if (millBlock) {
    const base = millBlock.rgb;
    const keyText = `${millBlock.id || ''} ${millBlock.zhName || ''}`.toLowerCase();
    const n = (hash2(tx, ty, 31) - 128) * 0.12;

    if (
      keyText.includes('timber') ||
      keyText.includes('wood') ||
      keyText.includes('frame') ||
      keyText.includes('木筋')
    ) {
      const isCross = keyText.includes('cross') || keyText.includes('十字');
      const onBorder = tx <= 1 || tx >= 14 || ty <= 1 || ty >= 14;
      const onDiag = isCross && (Math.abs(tx - ty) <= 1 || Math.abs(tx + ty - 15) <= 1);
      const onMid = !isCross && (tx === 7 || tx === 8 || ty === 7 || ty === 8);
      if (onBorder || onDiag || onMid) {
        // 深色橡木梁框
        const grain = (hash2(tx, ty >> 1, 7) - 128) * 0.14;
        _texRgb[0] = clamp255(78 + grain);
        _texRgb[1] = clamp255(54 + grain * 0.8);
        _texRgb[2] = clamp255(36 + grain * 0.6);
      } else {
        // 奶油灰泥内填
        const plaster = (hash2(tx, ty, 19) - 128) * 0.14;
        _texRgb[0] = clamp255(Math.max(198, base[0] + 64) + plaster);
        _texRgb[1] = clamp255(Math.max(188, base[1] + 58) + plaster);
        _texRgb[2] = clamp255(Math.max(166, base[2] + 48) + plaster);
      }
      return _texRgb;
    }

    if (keyText.includes('thatch') || keyText.includes('straw') || keyText.includes('茅草')) {
      const weave = ((tx + ty) & 3) === 0 ? -18 : ((tx - ty + 16) & 3) === 0 ? 12 : 0;
      const stalk = (hash2(tx, ty, 43) - 128) * 0.2;
      _texRgb[0] = clamp255(base[0] + weave + stalk);
      _texRgb[1] = clamp255(base[1] + weave * 0.85 + stalk * 0.85);
      _texRgb[2] = clamp255(base[2] + weave * 0.5 + stalk * 0.5);
      return _texRgb;
    }

    if (keyText.includes('tile') || keyText.includes('slate') || keyText.includes('roof') || keyText.includes('瓦')) {
      const row = ty >> 2;
      const offsetX = (row & 1) ? 2 : 0;
      const seamH = (ty & 3) === 0;
      const seamV = ((tx + offsetX) & 3) === 0;
      const shade = seamH ? -28 : seamV ? -16 : (ty & 3) === 1 ? 10 : 0;
      _texRgb[0] = clamp255(base[0] + shade + n);
      _texRgb[1] = clamp255(base[1] + shade + n);
      _texRgb[2] = clamp255(base[2] + shade + n);
      return _texRgb;
    }

    if (
      keyText.includes('stone') ||
      keyText.includes('brick') ||
      keyText.includes('carved') ||
      keyText.includes('石') ||
      keyText.includes('砖')
    ) {
      const row = ty >> 2;
      const mortarH = (ty & 3) === 0;
      const mortarV = ((tx + (row & 1 ? 4 : 0)) & 7) === 0;
      const d = mortarH || mortarV ? -26 : n;
      _texRgb[0] = clamp255(base[0] + d);
      _texRgb[1] = clamp255(base[1] + d);
      _texRgb[2] = clamp255(base[2] + d);
      return _texRgb;
    }

    // plaster / whitewash / mud / 默认千年方块
    const stucco = (hash2(tx, ty, 59) - 128) * 0.16;
    _texRgb[0] = clamp255(base[0] + stucco);
    _texRgb[1] = clamp255(base[1] + stucco);
    _texRgb[2] = clamp255(base[2] + stucco);
    return _texRgb;
  }

  // 2. 草方块：顶部丰沛噪点草绿；侧面泥土主体 + 顶部 3~4px 锯齿绿草垂边
  if (name === 'grass_block') {
    const h = hash2(tx, ty, 11);
    if (faceAxis === 1 && normalSign > 0) {
      const v = (h - 128) * 0.22;
      _texRgb[0] = clamp255(94 + v * 0.8);
      _texRgb[1] = clamp255(166 + v);
      _texRgb[2] = clamp255(68 + v * 0.7);
      return _texRgb;
    }
    if (faceAxis !== 1) {
      const overhang = 2 + (hash2(tx, 0, 29) % 3); // 2..4 px
      if (ty <= overhang) {
        const edgeDark = ty === overhang ? -14 : 0;
        const v = (h - 128) * 0.2;
        _texRgb[0] = clamp255(92 + v * 0.8 + edgeDark);
        _texRgb[1] = clamp255(162 + v + edgeDark);
        _texRgb[2] = clamp255(66 + v * 0.7 + edgeDark);
        return _texRgb;
      }
    }
    // 泥土底面/侧面下半部
    const pebble = h > 234 ? 22 : h < 22 ? -24 : (h - 128) * 0.18;
    _texRgb[0] = clamp255(132 + pebble);
    _texRgb[1] = clamp255(94 + pebble * 0.8);
    _texRgb[2] = clamp255(64 + pebble * 0.7);
    return _texRgb;
  }

  // 3. 泥土 / 耕地 / 草径
  if (name === 'dirt' || name === 'coarse_dirt' || name === 'rooted_dirt' || name === 'farmland' || name === 'dirt_path') {
    const h = hash2(tx, ty, 13);
    if (name === 'farmland' && faceAxis === 1 && normalSign > 0) {
      const furrow = (ty & 3) === 1 ? -26 : (ty & 3) === 2 ? -12 : 6;
      const v = (h - 128) * 0.14;
      _texRgb[0] = clamp255(104 + furrow + v);
      _texRgb[1] = clamp255(70 + furrow * 0.8 + v * 0.8);
      _texRgb[2] = clamp255(44 + furrow * 0.6 + v * 0.6);
      return _texRgb;
    }
    if (name === 'dirt_path' && faceAxis === 1 && normalSign > 0) {
      const v = (h - 128) * 0.2;
      _texRgb[0] = clamp255(166 + v);
      _texRgb[1] = clamp255(140 + v * 0.9);
      _texRgb[2] = clamp255(88 + v * 0.7);
      return _texRgb;
    }
    const pebble = h > 232 ? 24 : h < 24 ? -24 : (h - 128) * 0.18;
    _texRgb[0] = clamp255(134 + pebble);
    _texRgb[1] = clamp255(96 + pebble * 0.8);
    _texRgb[2] = clamp255(66 + pebble * 0.7);
    return _texRgb;
  }

  // 4. 原木：侧面竖向树皮纹（白桦有黑横斑）；顶/底同心年轮方环
  if (name.endsWith('_log') || name.endsWith('_wood') || name.endsWith('_stem')) {
    const isBirch = name.includes('birch');
    const isDark = name.includes('spruce') || name.includes('dark_oak');
    const isCherry = name.includes('cherry');
    if (faceAxis === 1 && !name.endsWith('_wood')) {
      const ring = Math.max(Math.abs(tx - 7.5), Math.abs(ty - 7.5));
      if (ring >= 6.5) {
        const bark = isBirch ? 214 : isDark ? 68 : isCherry ? 82 : 108;
        _texRgb[0] = bark;
        _texRgb[1] = isBirch ? 210 : isDark ? 48 : isCherry ? 50 : 80;
        _texRgb[2] = isBirch ? 200 : isDark ? 32 : isCherry ? 60 : 50;
        return _texRgb;
      }
      const ringDark = (Math.floor(ring) & 1) === 0 ? -16 : 10;
      const wood = getWoodTint(name);
      _texRgb[0] = clamp255(wood[0] + ringDark);
      _texRgb[1] = clamp255(wood[1] + ringDark);
      _texRgb[2] = clamp255(wood[2] + ringDark);
      return _texRgb;
    }
    if (isBirch) {
      const spot = hash2(tx >> 1, ty, 47) < 28 && (ty & 3) === 1;
      if (spot) {
        _texRgb[0] = 56;
        _texRgb[1] = 54;
        _texRgb[2] = 52;
        return _texRgb;
      }
      const v = (hash2(tx, ty, 5) - 128) * 0.1;
      _texRgb[0] = clamp255(220 + v);
      _texRgb[1] = clamp255(216 + v);
      _texRgb[2] = clamp255(206 + v);
      return _texRgb;
    }
    const groove = (tx & 3) === 0 ? -18 : (tx & 3) === 2 ? 8 : 0;
    const v = (hash2(tx, ty >> 1, 23) - 128) * 0.16;
    const base = getBlockBaseColor(name, faceAxis, normalSign);
    _texRgb[0] = clamp255(base[0] + groove + v);
    _texRgb[1] = clamp255(base[1] + groove * 0.85 + v * 0.85);
    _texRgb[2] = clamp255(base[2] + groove * 0.7 + v * 0.7);
    return _texRgb;
  }

  // 5. 木板：4 条横向木板 + 深色水平缝 + 交错竖缝 + 木纹
  if (name.endsWith('_planks') || (name.endsWith('_slab') && !name.includes('stone') && !name.includes('brick') && !name.includes('cobble') && !name.includes('deepslate')) || (name.endsWith('_stairs') && !name.includes('stone') && !name.includes('brick') && !name.includes('cobble') && !name.includes('deepslate'))) {
    const base = getWoodTint(name);
    const board = ty >> 2;
    const hSeam = (ty & 3) === 0;
    const vSeam = tx === ((board * 5 + 3) & 15);
    if (hSeam) {
      _texRgb[0] = clamp255(base[0] - 34);
      _texRgb[1] = clamp255(base[1] - 28);
      _texRgb[2] = clamp255(base[2] - 20);
      return _texRgb;
    }
    const vOff = vSeam ? -22 : ((hash2(tx >> 1, ty, 37) - 128) * 0.14 + (board & 1 ? 6 : -4));
    _texRgb[0] = clamp255(base[0] + vOff);
    _texRgb[1] = clamp255(base[1] + vOff * 0.9);
    _texRgb[2] = clamp255(base[2] + vOff * 0.75);
    return _texRgb;
  }

  // 6. 门：木框 + 上半部窗格 / 下半部凹板
  if (name.endsWith('_door')) {
    const base = name.includes('iron') ? [196, 200, 206] : getWoodTint(name);
    const isUpper = props?.half === 'upper';
    if (tx <= 1 || tx >= 14 || ty <= 1 || ty >= 14) {
      _texRgb[0] = clamp255(base[0] - 22);
      _texRgb[1] = clamp255(base[1] - 18);
      _texRgb[2] = clamp255(base[2] - 14);
      return _texRgb;
    }
    if (isUpper && ty >= 3 && ty <= 11 && tx >= 3 && tx <= 12 && tx !== 7 && tx !== 8 && ty !== 7) {
      // 门窗格玻璃感
      _texRgb[0] = 172;
      _texRgb[1] = 206;
      _texRgb[2] = 222;
      return _texRgb;
    }
    const panel = tx >= 4 && tx <= 11 && ty >= 4 && ty <= 11 ? -14 : 6;
    _texRgb[0] = clamp255(base[0] + panel);
    _texRgb[1] = clamp255(base[1] + panel);
    _texRgb[2] = clamp255(base[2] + panel);
    return _texRgb;
  }

  // 7. 书架：顶底木板，侧面书架隔板 + 彩色书脊
  if (name === 'bookshelf') {
    const base = [174, 138, 86];
    if (faceAxis === 1 || ty <= 1 || ty === 7 || ty === 8 || ty >= 14) {
      const v = (hash2(tx, ty, 3) - 128) * 0.12;
      _texRgb[0] = clamp255(base[0] + v);
      _texRgb[1] = clamp255(base[1] + v);
      _texRgb[2] = clamp255(base[2] + v);
      return _texRgb;
    }
    const bookIdx = (tx + (ty > 8 ? 5 : 0)) % 6;
    if ((tx % 3) === 0 && ty === 2) {
      _texRgb[0] = 48;
      _texRgb[1] = 36;
      _texRgb[2] = 26;
      return _texRgb;
    }
    const spineColors = [
      [168, 46, 42],
      [48, 88, 156],
      [62, 134, 68],
      [196, 158, 56],
      [134, 62, 132],
      [212, 198, 168],
    ];
    const c = spineColors[bookIdx];
    const stripe = (ty === 4 || ty === 11) ? 24 : 0;
    _texRgb[0] = clamp255(c[0] + stripe);
    _texRgb[1] = clamp255(c[1] + stripe);
    _texRgb[2] = clamp255(c[2] + stripe);
    return _texRgb;
  }

  // 8. 工作台：顶面 3×3 网格，侧面工具剪影
  if (name === 'crafting_table') {
    const base = [164, 118, 72];
    if (faceAxis === 1 && normalSign > 0) {
      if (tx === 0 || tx === 15 || ty === 0 || ty === 15 || tx === 5 || tx === 10 || ty === 5 || ty === 10) {
        _texRgb[0] = 86;
        _texRgb[1] = 56;
        _texRgb[2] = 32;
        return _texRgb;
      }
      const v = (hash2(tx, ty, 61) - 128) * 0.14;
      _texRgb[0] = clamp255(184 + v);
      _texRgb[1] = clamp255(140 + v);
      _texRgb[2] = clamp255(86 + v);
      return _texRgb;
    }
    if (ty <= 2) {
      _texRgb[0] = 112;
      _texRgb[1] = 74;
      _texRgb[2] = 44;
      return _texRgb;
    }
    // 侧面锯子/锤子工具剪影
    const isTool = (tx >= 3 && tx <= 5 && ty >= 5 && ty <= 11) || (tx >= 10 && tx <= 12 && ty >= 6 && ty <= 12);
    if (isTool) {
      _texRgb[0] = 92;
      _texRgb[1] = 96;
      _texRgb[2] = 104;
      return _texRgb;
    }
    const seam = (ty & 3) === 0 ? -18 : 0;
    _texRgb[0] = clamp255(base[0] + seam);
    _texRgb[1] = clamp255(base[1] + seam);
    _texRgb[2] = clamp255(base[2] + seam);
    return _texRgb;
  }

  // 9. 箱子：深色边框 + 盒盖缝 + 金色锁扣
  if (CHEST_BLOCKS.has(name)) {
    const isEnder = name === 'ender_chest';
    const base = isEnder ? [38, 52, 60] : [168, 122, 62];
    if (faceAxis !== 1 && tx >= 7 && tx <= 8 && ty >= 4 && ty <= 7) {
      _texRgb[0] = isEnder ? 148 : 226;
      _texRgb[1] = isEnder ? 214 : 196;
      _texRgb[2] = isEnder ? 202 : 76;
      return _texRgb;
    }
    if (tx <= 1 || tx >= 14 || ty <= 1 || ty >= 14 || (faceAxis !== 1 && ty === 5)) {
      _texRgb[0] = clamp255(base[0] - 42);
      _texRgb[1] = clamp255(base[1] - 34);
      _texRgb[2] = clamp255(base[2] - 24);
      return _texRgb;
    }
    const v = (hash2(tx, ty, 71) - 128) * 0.14;
    _texRgb[0] = clamp255(base[0] + v);
    _texRgb[1] = clamp255(base[1] + v);
    _texRgb[2] = clamp255(base[2] + v);
    return _texRgb;
  }

  // 10. 熔炉 / 烟熏炉 / 高炉
  if (name === 'furnace' || name === 'smoker' || name === 'blast_furnace') {
    const base = [118, 120, 124];
    if (faceAxis !== 1) {
      if (tx >= 3 && tx <= 12 && ((ty >= 9 && ty <= 14) || (ty >= 3 && ty <= 5))) {
        const lit = String(props?.lit) === 'true' && ty >= 10;
        _texRgb[0] = lit ? 242 : 34;
        _texRgb[1] = lit ? 132 : 34;
        _texRgb[2] = lit ? 38 : 38;
        return _texRgb;
      }
    }
    const rim = tx === 0 || tx === 15 || ty === 0 || ty === 15 ? -22 : 0;
    const v = (hash2(tx, ty, 79) - 128) * 0.16;
    _texRgb[0] = clamp255(base[0] + rim + v);
    _texRgb[1] = clamp255(base[1] + rim + v);
    _texRgb[2] = clamp255(base[2] + rim + v);
    return _texRgb;
  }

  // 11. 床：头部白色枕头 + 被褥折边
  if (name.endsWith('_bed')) {
    const blanket = getDyeColor(name) || [192, 58, 54];
    const isHead = props?.part === 'head';
    if (faceAxis === 1 && normalSign > 0) {
      if (isHead && ty <= 7 && tx >= 2 && tx <= 13) {
        _texRgb[0] = 240;
        _texRgb[1] = 240;
        _texRgb[2] = 244;
        return _texRgb;
      }
      if (isHead && ty >= 8 && ty <= 10) {
        _texRgb[0] = 228;
        _texRgb[1] = 228;
        _texRgb[2] = 232;
        return _texRgb;
      }
    }
    if (faceAxis !== 1 && ty >= 12) {
      _texRgb[0] = 148;
      _texRgb[1] = 112;
      _texRgb[2] = 68;
      return _texRgb;
    }
    const v = (hash2(tx, ty, 83) - 128) * 0.12;
    _texRgb[0] = clamp255(blanket[0] + v);
    _texRgb[1] = clamp255(blanket[1] + v);
    _texRgb[2] = clamp255(blanket[2] + v);
    return _texRgb;
  }

  // 12. 矿石：石底 + 聚集矿脉亮斑
  if (name.endsWith('_ore')) {
    const isDeep = name.includes('deepslate');
    const stone = isDeep ? 76 : 132;
    const oreCluster =
      (tx >= 3 && tx <= 5 && ty >= 3 && ty <= 5 && ((tx + ty) & 1) === 0) ||
      (tx >= 10 && tx <= 13 && ty >= 4 && ty <= 6 && hash2(tx, ty, 91) > 90) ||
      (tx >= 5 && tx <= 8 && ty >= 10 && ty <= 12 && hash2(tx, ty, 91) > 80) ||
      (tx >= 11 && tx <= 13 && ty >= 11 && ty <= 13);
    if (oreCluster) {
      if (name.includes('diamond')) { _texRgb[0] = 86; _texRgb[1] = 226; _texRgb[2] = 224; }
      else if (name.includes('gold')) { _texRgb[0] = 244; _texRgb[1] = 208; _texRgb[2] = 68; }
      else if (name.includes('iron')) { _texRgb[0] = 212; _texRgb[1] = 176; _texRgb[2] = 146; }
      else if (name.includes('coal')) { _texRgb[0] = 44; _texRgb[1] = 46; _texRgb[2] = 50; }
      else if (name.includes('copper')) { _texRgb[0] = 216; _texRgb[1] = 124; _texRgb[2] = 86; }
      else if (name.includes('emerald')) { _texRgb[0] = 56; _texRgb[1] = 218; _texRgb[2] = 98; }
      else if (name.includes('redstone')) { _texRgb[0] = 226; _texRgb[1] = 48; _texRgb[2] = 48; }
      else if (name.includes('lapis')) { _texRgb[0] = 46; _texRgb[1] = 88; _texRgb[2] = 216; }
      else { _texRgb[0] = 220; _texRgb[1] = 220; _texRgb[2] = 220; }
      return _texRgb;
    }
    const v = (hash2(tx, ty, 17) - 128) * 0.16;
    _texRgb[0] = clamp255(stone + v);
    _texRgb[1] = clamp255(stone + 2 + v);
    _texRgb[2] = clamp255(stone + (isDeep ? 8 : 5) + v);
    return _texRgb;
  }

  // 13. 砖块系（石砖 / 红砖 / 泥砖 / 深板岩砖）：交错砌缝
  if (name.includes('bricks')) {
    const isStoneBrick = name.includes('stone_bricks') || name.includes('deepslate_bricks');
    const rowH = isStoneBrick ? 8 : 4;
    const row = Math.floor(ty / rowH);
    const mortarH = (ty % rowH) === 0;
    const mortarV = ((tx + (row & 1 ? 4 : 0)) & 7) === 0;
    const base = getBlockBaseColor(name, faceAxis, normalSign);
    if (mortarH || mortarV) {
      const m = isStoneBrick ? -28 : 26; // 红砖白灰缝，石砖深灰缝
      _texRgb[0] = clamp255(base[0] + m);
      _texRgb[1] = clamp255(base[1] + m);
      _texRgb[2] = clamp255(base[2] + m);
      return _texRgb;
    }
    const v = (hash2(tx, ty, 101) - 128) * 0.14;
    _texRgb[0] = clamp255(base[0] + v);
    _texRgb[1] = clamp255(base[1] + v);
    _texRgb[2] = clamp255(base[2] + v);
    return _texRgb;
  }

  // 14. 圆石 / 苔石：不规则石块单元 + 深色接缝
  if (name.includes('cobblestone')) {
    const cellX = tx >> 2;
    const cellY = ty >> 2;
    const lx = tx & 3;
    const ly = ty & 3;
    const seam = lx === 0 || ly === 0 || (lx === 3 && ly === 3);
    const cellTone = (hash2(cellX, cellY, 67) - 128) * 0.22;
    if (name.includes('mossy') && (seam || hash2(tx, ty, 73) > 205)) {
      _texRgb[0] = clamp255(78 + cellTone * 0.5);
      _texRgb[1] = clamp255(124 + cellTone * 0.6);
      _texRgb[2] = clamp255(62 + cellTone * 0.4);
      return _texRgb;
    }
    const d = seam ? -30 : cellTone + (hash2(tx, ty, 73) - 128) * 0.1;
    _texRgb[0] = clamp255(130 + d);
    _texRgb[1] = clamp255(132 + d);
    _texRgb[2] = clamp255(136 + d);
    return _texRgb;
  }

  // 15. 砂岩：顶边雕纹 + 平滑下部
  if (name.includes('sandstone')) {
    const base = [216, 200, 148];
    const trim = faceAxis !== 1 && ty <= 2 ? (ty === 2 ? -20 : 12) : 0;
    const v = (hash2(tx, ty, 107) - 128) * 0.14;
    _texRgb[0] = clamp255(base[0] + trim + v);
    _texRgb[1] = clamp255(base[1] + trim + v);
    _texRgb[2] = clamp255(base[2] + trim * 0.8 + v * 0.8);
    return _texRgb;
  }

  // 16. 沙子 / 沙砾
  if (name === 'sand' || name === 'red_sand' || name === 'gravel') {
    const base = getBlockBaseColor(name, faceAxis, normalSign);
    const speck = (hash2(tx, ty, 113) - 128) * (name === 'gravel' ? 0.32 : 0.16);
    _texRgb[0] = clamp255(base[0] + speck);
    _texRgb[1] = clamp255(base[1] + speck);
    _texRgb[2] = clamp255(base[2] + speck);
    return _texRgb;
  }

  // 17. 石头 / 安山岩 / 闪长岩 / 花岗岩 / 深板岩
  if (
    name === 'stone' ||
    name === 'andesite' ||
    name === 'diorite' ||
    name === 'granite' ||
    name === 'deepslate' ||
    name.startsWith('polished_')
  ) {
    const base = getBlockBaseColor(name, faceAxis, normalSign);
    const strata = (hash2(tx >> 1, ty, 127) - 128) * 0.16 + (hash2(tx, ty, 131) - 128) * 0.1;
    _texRgb[0] = clamp255(base[0] + strata);
    _texRgb[1] = clamp255(base[1] + strata);
    _texRgb[2] = clamp255(base[2] + strata);
    return _texRgb;
  }

  // 18. 树叶：细腻叶簇噪点（镂空已在外层处理）
  if (name.endsWith('_leaves')) {
    const base = getBlockBaseColor(name, faceAxis, normalSign);
    const v = (hash2(tx, ty, 139) - 128) * 0.28;
    _texRgb[0] = clamp255(base[0] + v * 0.8);
    _texRgb[1] = clamp255(base[1] + v);
    _texRgb[2] = clamp255(base[2] + v * 0.7);
    return _texRgb;
  }

  // 19. 通用方块微像素噪声
  const base = getBlockBaseColor(name, faceAxis, normalSign);
  const v = (hash2(tx, ty, 149) - 128) * 0.12;
  _texRgb[0] = clamp255(base[0] + v);
  _texRgb[1] = clamp255(base[1] + v);
  _texRgb[2] = clamp255(base[2] + v);
  return _texRgb;
}

/**
 * 16×16 交叉面植物 / 花朵 / 作物 alpha-cutout 采样
 * 返回 true 表示命中不透明像素（颜色写入 _texRgb），false 表示透明穿透
 */
function sampleCrossPlant(name, tx, ty) {
  // 蜘蛛网：白色对角丝线
  if (name === 'cobweb') {
    const onWeb =
      Math.abs(tx - ty) <= 0 ||
      Math.abs(tx + ty - 15) <= 0 ||
      tx === 7 ||
      ty === 7 ||
      ((tx === 3 || tx === 12) && ty >= 3 && ty <= 12);
    if (!onWeb) return false;
    _texRgb[0] = 224;
    _texRgb[1] = 228;
    _texRgb[2] = 232;
    return true;
  }

  // 甘蔗：竖直竹节绿茎
  if (name === 'sugar_cane') {
    const onStalk = tx === 4 || tx === 5 || tx === 10 || tx === 11;
    if (!onStalk) return false;
    const node = (ty & 3) === 0 ? -18 : 0;
    _texRgb[0] = clamp255(118 + node);
    _texRgb[1] = clamp255(178 + node);
    _texRgb[2] = clamp255(84 + node);
    return true;
  }

  // 枯萎灌木：褐色分叉细枝
  if (name === 'dead_bush') {
    if (ty < 4) return false;
    const branch =
      (tx === 7 && ty >= 8) ||
      (Math.abs(tx - 7) === Math.floor((15 - ty) * 0.55) && ty >= 5) ||
      (tx === 4 && ty >= 6 && ty <= 10) ||
      (tx === 11 && ty >= 5 && ty <= 9);
    if (!branch) return false;
    _texRgb[0] = 128;
    _texRgb[1] = 92;
    _texRgb[2] = 56;
    return true;
  }

  // 树苗：细褐色树干 + 顶部小绿冠
  if (name.endsWith('_sapling')) {
    if (ty >= 10 && (tx === 7 || tx === 8)) {
      _texRgb[0] = 112;
      _texRgb[1] = 82;
      _texRgb[2] = 52;
      return true;
    }
    if (ty >= 3 && ty <= 10 && tx >= 4 && tx <= 11 && hash2(tx, ty, 211) > 75) {
      _texRgb[0] = 68;
      _texRgb[1] = 142;
      _texRgb[2] = 52;
      return true;
    }
    return false;
  }

  // 农作物：小麦金穗 / 胡萝卜土豆甜菜绿叶
  if (name === 'wheat' || name === 'carrots' || name === 'potatoes' || name === 'beetroots') {
    if (ty < 4) return false;
    const isStalk = (tx === 3 || tx === 6 || tx === 9 || tx === 12) && ty >= 5;
    const isLeaf = ((tx + ty) & 3) === 0 && ty >= 7 && tx >= 2 && tx <= 13;
    if (!isStalk && !isLeaf) return false;
    if (name === 'wheat') {
      const golden = ty <= 9;
      _texRgb[0] = golden ? 214 : 148;
      _texRgb[1] = golden ? 186 : 158;
      _texRgb[2] = golden ? 72 : 58;
    } else {
      _texRgb[0] = 74;
      _texRgb[1] = 154;
      _texRgb[2] = 54;
    }
    return true;
  }

  // 甜浆果丛
  if (name === 'sweet_berry_bush') {
    if (ty < 4 || tx < 2 || tx > 13) return false;
    const h = hash2(tx, ty, 223);
    if (h < 85) return false;
    if (h > 224) {
      _texRgb[0] = 196;
      _texRgb[1] = 36;
      _texRgb[2] = 44;
    } else {
      _texRgb[0] = 48;
      _texRgb[1] = 114;
      _texRgb[2] = 56;
    }
    return true;
  }

  // 花朵检测
  let flowerColor = null;
  if (name === 'dandelion' || name === 'sunflower') flowerColor = [246, 216, 52];
  else if (name === 'poppy' || name === 'red_tulip' || name === 'rose_bush') flowerColor = [226, 48, 44];
  else if (name === 'blue_orchid' || name === 'cornflower') flowerColor = [72, 134, 232];
  else if (name === 'allium' || name === 'lilac') flowerColor = [194, 118, 224];
  else if (name === 'azure_bluet' || name === 'oxeye_daisy' || name === 'lily_of_the_valley' || name === 'white_tulip') {
    flowerColor = [242, 242, 236];
  } else if (name === 'orange_tulip' || name === 'torchflower') flowerColor = [238, 136, 42];
  else if (name === 'pink_tulip' || name === 'peony' || name === 'pink_petals') flowerColor = [238, 146, 184];
  else if (name === 'pitcher_plant') flowerColor = [108, 152, 214];

  if (flowerColor) {
    // 细绿茎
    if (ty >= 9 && (tx === 7 || tx === 8)) {
      _texRgb[0] = 68;
      _texRgb[1] = 136;
      _texRgb[2] = 48;
      return true;
    }
    // 底部小叶
    if (ty >= 12 && (tx === 6 || tx === 9)) {
      _texRgb[0] = 74;
      _texRgb[1] = 148;
      _texRgb[2] = 54;
      return true;
    }
    // 顶部花瓣
    if (ty >= 4 && ty <= 9 && tx >= 5 && tx <= 10) {
      const dist2 = (tx - 7.5) * (tx - 7.5) + (ty - 6.5) * (ty - 6.5);
      if (dist2 <= 6.5) {
        const center = dist2 < 1.5 && name === 'oxeye_daisy';
        _texRgb[0] = center ? 242 : flowerColor[0];
        _texRgb[1] = center ? 208 : flowerColor[1];
        _texRgb[2] = center ? 52 : flowerColor[2];
        return true;
      }
    }
    return false;
  }

  // 默认草叶 / 蕨类 / 海草 / 海带 / 藤蔓
  const isTall = name === 'tall_grass' || name === 'large_fern' || name === 'tall_seagrass' || name.includes('kelp') || name === 'vine';
  const minY = isTall ? 1 : 6;
  if (ty < minY) return false;

  // 4~5 根自然弯曲草叶
  const blade1 = Math.abs(tx - (3 + Math.floor((15 - ty) * 0.18))) <= 0 && ty >= minY + 1;
  const blade2 = Math.abs(tx - (6 - Math.floor((15 - ty) * 0.12))) <= 0 && ty >= minY;
  const blade3 = Math.abs(tx - (9 + Math.floor((15 - ty) * 0.15))) <= 0 && ty >= minY;
  const blade4 = Math.abs(tx - (12 - Math.floor((15 - ty) * 0.2))) <= 0 && ty >= minY + 2;
  const baseTuft = ty >= 13 && tx >= 3 && tx <= 12 && ((tx + ty) & 1) === 0;
  if (!blade1 && !blade2 && !blade3 && !blade4 && !baseTuft) return false;

  const isSea = name.includes('seagrass') || name.includes('kelp');
  const tipLift = (15 - ty) * 2;
  _texRgb[0] = clamp255((isSea ? 46 : 74) + tipLift * 0.5);
  _texRgb[1] = clamp255((isSea ? 136 : 148) + tipLift);
  _texRgb[2] = clamp255((isSea ? 76 : 54) + tipLift * 0.4);
  return true;
}

// 太阳方向（白天固定高位斜射光）
const SUN_X = 0.44;
const SUN_Y = 0.74;
const SUN_Z = -0.51;

function getSkyColor(dx, dy, dz, eyeX, eyeY, eyeZ, isDay, outRgb) {
  const t = Math.max(0, Math.min(1, dy * 0.95 + 0.22));
  let r, g, b;
  if (isDay) {
    // 地平线柔白浅蓝 -> 天顶明澈湛蓝
    r = 186 - t * 102;
    g = 216 - t * 62;
    b = 246 - t * 12;

    // 方形 MC 太阳 + 光晕
    const sunDot = dx * SUN_X + dy * SUN_Y + dz * SUN_Z;
    if (sunDot > 0.965) {
      // 构造太阳平面切向检查方形轮廓
      const rx = dx - SUN_X * sunDot;
      const ry = dy - SUN_Y * sunDot;
      const rz = dz - SUN_Z * sunDot;
      const maxC = Math.max(Math.abs(rx), Math.abs(ry), Math.abs(rz));
      if (maxC < 0.068) {
        r = 255;
        g = 250;
        b = 218;
      } else {
        const glow = Math.max(0, (sunDot - 0.965) / 0.035);
        r = r + (255 - r) * glow * 0.55;
        g = g + (244 - g) * glow * 0.55;
        b = b + (200 - b) * glow * 0.45;
      }
    }
  } else {
    // 夜晚深邃靛蓝星空
    r = 18 - t * 10;
    g = 24 - t * 13;
    b = 54 - t * 22;

    // 方形 MC 月亮
    const moonDot = dx * -SUN_X + dy * SUN_Y + dz * -SUN_Z;
    if (moonDot > 0.985) {
      r = 228;
      g = 234;
      b = 246;
    } else if (dy > 0.08) {
      // 确定性闪烁星点
      const sx = Math.floor((dx / (dy + 0.35)) * 75);
      const sz = Math.floor((dz / (dy + 0.35)) * 75);
      const starHash = hash2(sx, sz, 991);
      if (starHash > 251) {
        const br = 155 + (starHash - 251) * 24;
        r = br;
        g = br + 6;
        b = Math.min(255, br + 22);
      }
    }
  }

  // y ≈ 192 柔和方块白云层
  if (dy > 0.025) {
    const tCloud = (192 - eyeY) / dy;
    if (tCloud > 0 && tCloud < 520) {
      const cx = eyeX + dx * tCloud;
      const cz = eyeZ + dz * tCloud;
      const gx = Math.floor(cx / 14);
      const gz = Math.floor(cz / 14);
      const cHash = hash2(gx, gz, 409);
      const cHash2 = hash2(gx >> 1, gz >> 1, 521);
      if (cHash > 168 && cHash2 > 110) {
        const fade = Math.max(0, 1 - tCloud / 520);
        const alpha = (isDay ? 0.68 : 0.22) * fade;
        const cr = isDay ? 250 : 62;
        const cg = isDay ? 252 : 70;
        const cb = isDay ? 255 : 94;
        r = r * (1 - alpha) + cr * alpha;
        g = g * (1 - alpha) + cg * alpha;
        b = b * (1 - alpha) + cb * alpha;
      }
    }
  }

  outRgb[0] = clamp255(r);
  outRgb[1] = clamp255(g);
  outRgb[2] = clamp255(b);
  return outRgb;
}

// 零分配 AABB 命中结果暂存
let _aabbAxis = 1;
let _aabbNormSign = 1;

function intersectAABB(ox, oy, oz, invDx, invDy, invDz, x0, y0, z0, x1, y1, z1, tMinLimit, tMaxLimit) {
  const tx1 = (x0 - ox) * invDx;
  const tx2 = (x1 - ox) * invDx;
  let tmin = tx1 < tx2 ? tx1 : tx2;
  let tmax = tx1 < tx2 ? tx2 : tx1;
  let axis = 0;
  let normSign = tx1 < tx2 ? -1 : 1;

  const ty1 = (y0 - oy) * invDy;
  const ty2 = (y1 - oy) * invDy;
  const tymin = ty1 < ty2 ? ty1 : ty2;
  const tymax = ty1 < ty2 ? ty2 : ty1;
  if (tymin > tmin) {
    tmin = tymin;
    axis = 1;
    normSign = ty1 < ty2 ? -1 : 1;
  }
  if (tymax < tmax) tmax = tymax;

  const tz1 = (z0 - oz) * invDz;
  const tz2 = (z1 - oz) * invDz;
  const tzmin = tz1 < tz2 ? tz1 : tz2;
  const tzmax = tz1 < tz2 ? tz2 : tz1;
  if (tzmin > tmin) {
    tmin = tzmin;
    axis = 2;
    normSign = tz1 < tz2 ? -1 : 1;
  }
  if (tzmax < tmax) tmax = tzmax;

  if (tmax < tmin || tmax < tMinLimit - 1e-4 || tmin > tMaxLimit + 1e-4) return -1;
  const tHit = tmin >= tMinLimit - 1e-4 ? tmin : tMinLimit;
  if (tHit < 0 || tHit > tMaxLimit + 1e-4) return -1;
  _aabbAxis = axis;
  _aabbNormSign = normSign;
  return tHit;
}

function getDirectionalShade(axis, normSign) {
  if (axis === 1) return normSign > 0 ? 1.05 : 0.56;
  if (axis === 0) return normSign > 0 ? 0.88 : 0.78;
  return normSign > 0 ? 0.92 : 0.72;
}

/** 绘制带深度测试与明暗着色的 3D 风格化 MC 实体剪影 */
function drawEntitySilhouette(rgb, depthBuf, width, height, cx, cy, halfW, halfH, zCam, entity) {
  const x0 = Math.max(0, Math.floor(cx - halfW));
  const x1 = Math.min(width - 1, Math.ceil(cx + halfW));
  const y0 = Math.max(0, Math.floor(cy - halfH));
  const y1 = Math.min(height - 1, Math.ceil(cy + halfH));
  if (x1 <= x0 || y1 <= y0) return false;

  const boxW = Math.max(1, halfW * 2);
  const boxH = Math.max(1, halfH * 2);
  const eType = String(entity.type || '').toLowerCase();
  const eName = String(entity.name || entity.username || '').toLowerCase();

  const isPlayer = eType === 'player';
  const isHostile = eType === 'hostile' || eName.includes('zombie') || eName.includes('skeleton') || eName.includes('creeper');
  const isQuadruped =
    !isPlayer &&
    !isHostile &&
    (eName.includes('cow') ||
      eName.includes('sheep') ||
      eName.includes('pig') ||
      eName.includes('horse') ||
      eName.includes('wolf') ||
      eName.includes('cat') ||
      eName.includes('fox') ||
      (Number(entity.height) > 0 && Number(entity.height) < 1.35));

  // 配色方案
  let headCol, bodyCol, legCol, outlineCol;
  if (isPlayer) {
    headCol = [226, 184, 152];
    bodyCol = [68, 168, 178];
    legCol = [58, 72, 134];
    outlineCol = [34, 88, 62];
  } else if (isHostile) {
    if (eName.includes('creeper')) {
      headCol = [78, 182, 74];
      bodyCol = [64, 158, 62];
      legCol = [52, 132, 50];
    } else if (eName.includes('skeleton')) {
      headCol = [214, 214, 206];
      bodyCol = [184, 184, 178];
      legCol = [156, 156, 150];
    } else {
      headCol = [96, 148, 86];
      bodyCol = [56, 128, 134];
      legCol = [68, 64, 108];
    }
    outlineCol = [138, 28, 28];
  } else if (isQuadruped) {
    if (eName.includes('pig')) {
      headCol = [238, 168, 172];
      bodyCol = [232, 156, 162];
      legCol = [208, 132, 138];
    } else if (eName.includes('sheep')) {
      headCol = [212, 184, 164];
      bodyCol = [238, 238, 240];
      legCol = [168, 154, 142];
    } else {
      headCol = [132, 92, 62];
      bodyCol = [118, 82, 56];
      legCol = [86, 60, 42];
    }
    outlineCol = [72, 54, 34];
  } else {
    // 村民 / NPC
    headCol = [212, 164, 132];
    bodyCol = [148, 104, 68];
    legCol = [92, 66, 46];
    outlineCol = [78, 56, 36];
  }

  let drawnPixels = 0;
  for (let py = y0; py <= y1; py++) {
    const ny = (py - (cy - halfH)) / boxH; // 0=top, 1=bottom
    for (let px = x0; px <= x1; px++) {
      const pIdx = py * width + px;
      if (zCam > depthBuf[pIdx] + 0.35) continue;

      const nx = (px - (cx - halfW)) / boxW; // 0=left, 1=right
      let part = 0; // 0=empty, 1=head, 2=body, 3=arm, 4=leg
      let isBorder = false;

      if (isQuadruped) {
        const inBody = ny >= 0.28 && ny <= 0.72 && nx >= 0.14 && nx <= 0.88;
        const inHead = ny >= 0.12 && ny <= 0.52 && nx >= 0.04 && nx <= 0.38;
        const inLegs = ny > 0.72 && ny <= 0.98 && ((nx >= 0.18 && nx <= 0.34) || (nx >= 0.66 && nx <= 0.82));
        if (inHead) {
          part = 1;
          isBorder = nx < 0.09 || nx > 0.33 || ny < 0.17 || ny > 0.47;
        } else if (inBody) {
          part = 2;
          isBorder = nx < 0.19 || nx > 0.83 || ny < 0.33 || ny > 0.67;
        } else if (inLegs) {
          part = 4;
          isBorder = ny > 0.93;
        }
      } else {
        // 标准 MC 人形比例：头 0..0.25，躯干+手臂 0.25..0.63，双腿 0.63..1.0
        if (ny <= 0.26 && nx >= 0.24 && nx <= 0.76) {
          part = 1;
          isBorder = nx < 0.29 || nx > 0.71 || ny < 0.04 || ny > 0.23;
        } else if (ny > 0.26 && ny <= 0.64) {
          if (nx >= 0.22 && nx <= 0.78) {
            part = 2;
            isBorder = ny > 0.61;
          } else if (nx >= 0.06 && nx <= 0.94 && ny <= 0.6) {
            part = 3;
            isBorder = nx < 0.1 || nx > 0.9 || ny < 0.29 || ny > 0.57;
          }
        } else if (ny > 0.64 && ny <= 0.99) {
          if ((nx >= 0.24 && nx <= 0.47) || (nx >= 0.53 && nx <= 0.76)) {
            part = 4;
            isBorder = nx < 0.28 || nx > 0.72 || ny > 0.95;
          }
        }
      }

      if (part === 0) continue;
      drawnPixels++;

      let col = part === 1 ? headCol : part === 4 ? legCol : bodyCol;
      let shade = 0.84 + (1 - Math.abs(nx - 0.42)) * 0.24; // 左侧微亮立体感
      if (part === 3) shade *= 0.88;

      // 头部眼睛细节
      if (!isQuadruped && part === 1 && ny >= 0.11 && ny <= 0.16 && ((nx >= 0.34 && nx <= 0.42) || (nx >= 0.58 && nx <= 0.66))) {
        col = [36, 36, 44];
        shade = 1.0;
      } else if (isBorder) {
        col = outlineCol;
        shade = 1.0;
      }

      const rgbIdx = pIdx * 3;
      rgb[rgbIdx] = clamp255(Math.round(col[0] * shade));
      rgb[rgbIdx + 1] = clamp255(Math.round(col[1] * shade));
      rgb[rgbIdx + 2] = clamp255(Math.round(col[2] * shade));
    }
  }
  return drawnPixels > 0;
}

function buildCameraBasis(yaw, pitch) {
  const cp = Math.cos(pitch);
  const fx = -Math.sin(yaw) * cp;
  const fy = Math.sin(pitch);
  const fz = -Math.cos(yaw) * cp;
  const fLen = Math.hypot(fx, fy, fz) || 1;
  const fwd = [fx / fLen, fy / fLen, fz / fLen];

  let rx = -fwd[2];
  let rz = fwd[0];
  let rLen = Math.hypot(rx, rz);
  if (rLen < 1e-5) {
    rx = 1;
    rz = 0;
    rLen = 1;
  }
  const right = [rx / rLen, 0, rz / rLen];

  // right x fwd
  const ux = right[1] * fwd[2] - right[2] * fwd[1];
  const uy = right[2] * fwd[0] - right[0] * fwd[2];
  const uz = right[0] * fwd[1] - right[1] * fwd[0];
  const uLen = Math.hypot(ux, uy, uz) || 1;
  const up = [ux / uLen, uy / uLen, uz / uLen];

  return { fwd, right, up };
}

/** 纯 JS 3D DDA 第一人称渲染 PNG */
export async function renderFirstPersonPng(
  bot,
  { width = 640, height = 360, targetPos = null, outPath = defaultOutPath() } = {}
) {
  const t0 = Date.now();
  if (!bot?.entity?.position) {
    return { ok: false, reason: 'bot_not_spawned' };
  }

  let lookVec = null;
  if (targetPos) {
    if (Array.isArray(targetPos) && targetPos.length >= 3) {
      lookVec = new Vec3(Number(targetPos[0]), Number(targetPos[1]), Number(targetPos[2]));
    } else if (Number.isFinite(Number(targetPos.x)) && Number.isFinite(Number(targetPos.z))) {
      lookVec = new Vec3(Number(targetPos.x), Number(targetPos.y ?? bot.entity.position.y), Number(targetPos.z));
    }
  }

  const eyeHeight = Number.isFinite(bot.entity.eyeHeight) ? bot.entity.eyeHeight : 1.62;
  const eyeX = bot.entity.position.x;
  const eyeY = bot.entity.position.y + eyeHeight;
  const eyeZ = bot.entity.position.z;

  let yaw = Number(bot.entity.yaw || 0);
  let pitch = Number(bot.entity.pitch || 0);

  if (lookVec) {
    const dx = lookVec.x - eyeX;
    const dy = lookVec.y - eyeY;
    const dz = lookVec.z - eyeZ;
    const horiz = Math.hypot(dx, dz) || 1e-6;
    yaw = Math.atan2(-dx, -dz);
    pitch = Math.atan2(dy, horiz);
    try {
      await bot.lookAt(lookVec, true);
    } catch {
      // ignore lookAt race
    }
  }

  const W = Math.max(160, Math.min(1280, Math.round(width)));
  const H = Math.max(90, Math.min(720, Math.round(height)));
  const rgb = new Uint8Array(W * H * 3);
  const depthBuf = new Float32Array(W * H);

  const isDay = bot.time?.isDay !== false;
  const { fwd, right, up } = buildCameraBasis(yaw, pitch);
  const tanHalfFovY = Math.tan((70 * Math.PI) / 360);
  const aspect = W / H;
  const maxDist = 68;
  const maxSteps = 160;
  const samplePos = new Vec3(0, 0, 0);
  const seenBlocks = new Map();

  // 帧内直映哈希缓存（65536 槽，零 Map 扩容开销）：加速 DDA 查询、体素 AO 与栅栏连接判断
  const originX = Math.floor(eyeX);
  const originY = Math.floor(eyeY);
  const originZ = Math.floor(eyeZ);
  const CACHE_MASK = 65535;
  const cacheKeys = new Int32Array(65536);
  const cacheVals = new Array(65536);

  function getBlockInfo(x, y, z) {
    const rx = x - originX + 128;
    const ry = y - originY + 128;
    const rz = z - originZ + 128;
    const inRange = (rx | ry | rz) >= 0 && rx < 256 && ry < 256 && rz < 256;
    let key = 0;
    let slot = 0;
    if (inRange) {
      key = ((rx << 16) | (ry << 8) | rz) + 1;
      slot = ((Math.imul(rx, 73856093) ^ Math.imul(ry, 19349663) ^ Math.imul(rz, 83492791)) >>> 0) & CACHE_MASK;
      if (cacheKeys[slot] === key) return cacheVals[slot];
    }

    samplePos.set(x, y, z);
    const blk = bot.blockAt(samplePos);
    if (!blk || !blk.name || PASSABLE_AIR.has(blk.name)) {
      if (inRange) {
        cacheKeys[slot] = key;
        cacheVals[slot] = null;
      }
      return null;
    }
    const name = blk.name;
    const millBlock = name === 'note_block' ? resolveMillenaireNoteBlock(blk) : null;
    const props = typeof blk.getProperties === 'function' ? blk.getProperties() : null;
    const geom = classifyBlockGeom(name, props);
    const isOpaque = geom === GEOM_SOLID || geom === GEOM_FARMLAND;
    const info = { blk, name, geom, props, millBlock, isOpaque };
    if (inRange) {
      cacheKeys[slot] = key;
      cacheVals[slot] = info;
    }
    return info;
  }

  function isSolidOpaque(x, y, z) {
    const info = getBlockInfo(x, y, z);
    return info !== null && info.isOpaque;
  }

  function connectsFence(x, y, z) {
    const info = getBlockInfo(x, y, z);
    if (!info) return false;
    return info.isOpaque || info.geom === GEOM_FENCE || info.geom === GEOM_WALL;
  }

  function computeVoxelAO(ix, iy, iz, axis, normSign, u, v) {
    // 在命中面外侧一格的切平面内检查 8 邻域体素
    let fx = ix;
    let fy = iy;
    let fz = iz;
    let ux = 0, uy = 0, uz = 0;
    let vx = 0, vy = 0, vz = 0;
    if (axis === 1) {
      fy += normSign;
      ux = 1;
      vz = 1;
    } else if (axis === 0) {
      fx += normSign;
      uz = 1;
      vy = -1;
    } else {
      fz += normSign;
      ux = 1;
      vy = -1;
    }

    const sU0 = isSolidOpaque(fx - ux, fy - uy, fz - uz) ? 1 : 0;
    const sU1 = isSolidOpaque(fx + ux, fy + uy, fz + uz) ? 1 : 0;
    const sV0 = isSolidOpaque(fx - vx, fy - vy, fz - vz) ? 1 : 0;
    const sV1 = isSolidOpaque(fx + vx, fy + vy, fz + vz) ? 1 : 0;

    const c00 = sU0 && sV0 ? 3 : sU0 + sV0 + (isSolidOpaque(fx - ux - vx, fy - uy - vy, fz - uz - vz) ? 1 : 0);
    const c10 = sU1 && sV0 ? 3 : sU1 + sV0 + (isSolidOpaque(fx + ux - vx, fy + uy - vy, fz + uz - vz) ? 1 : 0);
    const c01 = sU0 && sV1 ? 3 : sU0 + sV1 + (isSolidOpaque(fx - ux + vx, fy - uy + vy, fz - uz + vz) ? 1 : 0);
    const c11 = sU1 && sV1 ? 3 : sU1 + sV1 + (isSolidOpaque(fx + ux + vx, fy + uy + vy, fz + uz + vz) ? 1 : 0);

    const ao00 = 1.0 - c00 * 0.16;
    const ao10 = 1.0 - c10 * 0.16;
    const ao01 = 1.0 - c01 * 0.16;
    const ao11 = 1.0 - c11 * 0.16;

    return (ao00 * (1 - u) + ao10 * u) * (1 - v) + (ao01 * (1 - u) + ao11 * u) * v;
  }

  const skyBuf = [0, 0, 0];

  for (let py = 0; py < H; py++) {
    if (py > 0 && (py & 15) === 0) {
      await new Promise((r) => setImmediate(r));
    }
    const ny = (1 - (2 * (py + 0.5)) / H) * tanHalfFovY;
    for (let px = 0; px < W; px++) {
      const nx = ((2 * (px + 0.5)) / W - 1) * tanHalfFovY * aspect;

      let dx = fwd[0] + right[0] * nx + up[0] * ny;
      let dy = fwd[1] + right[1] * nx + up[1] * ny;
      let dz = fwd[2] + right[2] * nx + up[2] * ny;
      const dLen = Math.hypot(dx, dy, dz) || 1;
      dx /= dLen;
      dy /= dLen;
      dz /= dLen;

      const invDx = Math.abs(dx) > 1e-8 ? 1 / dx : 1e8;
      const invDy = Math.abs(dy) > 1e-8 ? 1 / dy : 1e8;
      const invDz = Math.abs(dz) > 1e-8 ? 1 / dz : 1e8;

      let ix = Math.floor(eyeX);
      let iy = Math.floor(eyeY);
      let iz = Math.floor(eyeZ);

      const stepX = dx >= 0 ? 1 : -1;
      const stepY = dy >= 0 ? 1 : -1;
      const stepZ = dz >= 0 ? 1 : -1;

      const tDeltaX = Math.abs(invDx);
      const tDeltaY = Math.abs(invDy);
      const tDeltaZ = Math.abs(invDz);

      let tMaxX = dx >= 0 ? (ix + 1 - eyeX) * tDeltaX : (eyeX - ix) * tDeltaX;
      let tMaxY = dy >= 0 ? (iy + 1 - eyeY) * tDeltaY : (eyeY - iy) * tDeltaY;
      let tMaxZ = dz >= 0 ? (iz + 1 - eyeZ) * tDeltaZ : (eyeZ - iz) * tDeltaZ;

      let dist = 0;
      let hitAxis = 1;
      let hitNormSign = 1;
      let hitInfo = null;
      let hitU = 0;
      let hitV = 0;
      let hitR = 0;
      let hitG = 0;
      let hitB = 0;
      let hitShadedDirect = false;
      let hitApplyAO = false;

      // 前向半透明累积（玻璃、水体）
      let accumR = 0;
      let accumG = 0;
      let accumB = 0;
      let accumA = 0;
      let waterSteps = 0;
      let firstTranslucentDist = maxDist;

      for (let step = 0; step < maxSteps; step++) {
        if (tMaxX < tMaxY && tMaxX < tMaxZ) {
          dist = tMaxX;
          tMaxX += tDeltaX;
          ix += stepX;
          hitAxis = 0;
          hitNormSign = -stepX;
        } else if (tMaxY < tMaxZ) {
          dist = tMaxY;
          tMaxY += tDeltaY;
          iy += stepY;
          hitAxis = 1;
          hitNormSign = -stepY;
        } else {
          dist = tMaxZ;
          tMaxZ += tDeltaZ;
          iz += stepZ;
          hitAxis = 2;
          hitNormSign = -stepZ;
        }

        if (dist > maxDist || iy < -64 || iy > 320) break;

        const info = getBlockInfo(ix, iy, iz);
        if (!info) continue;

        const tExit = tMaxX < tMaxY ? (tMaxX < tMaxZ ? tMaxX : tMaxZ) : (tMaxY < tMaxZ ? tMaxY : tMaxZ);
        const geom = info.geom;
        const bName = info.name;

        // 1. 水体：首次命中混合水面波纹，后续按水深累积蓝调并继续穿透看清河床
        if (geom === GEOM_WATER) {
          if (waterSteps === 0) {
            firstTranslucentDist = Math.min(firstTranslucentDist, dist);
            const lx = Math.max(0, Math.min(0.999, eyeX + dx * dist - ix));
            const lz = Math.max(0, Math.min(0.999, eyeZ + dz * dist - iz));
            const ripple = ((Math.floor(lx * 8) + Math.floor(lz * 8) + ix + iz) & 3) === 0 ? 18 : 0;
            const srcA = 0.28;
            const w = (1 - accumA) * srcA;
            const dayMul = isDay ? 1.0 : 0.45;
            accumR += (44 + ripple) * dayMul * w;
            accumG += (118 + ripple) * dayMul * w;
            accumB += (208 + ripple * 0.5) * dayMul * w;
            accumA += w;
          } else if (waterSteps < 10) {
            const srcA = 0.085;
            const w = (1 - accumA) * srcA;
            const dayMul = isDay ? 1.0 : 0.45;
            accumR += 32 * dayMul * w;
            accumG += 88 * dayMul * w;
            accumB += 176 * dayMul * w;
            accumA += w;
          }
          waterSteps++;
          if (accumA >= 0.96) break;
          continue;
        }

        // 2. 玻璃 / 冰：细边框 + 斜向高光，半透明穿透
        if (geom === GEOM_GLASS || geom === GEOM_GLASS_PANE) {
          let gDist = dist;
          let gAxis = hitAxis;
          let gSign = hitNormSign;

          if (geom === GEOM_GLASS_PANE) {
            const ox = eyeX - ix;
            const oy = eyeY - iy;
            const oz = eyeZ - iz;
            const connX = connectsFence(ix - 1, iy, iz) || connectsFence(ix + 1, iy, iz);
            const connZ = connectsFence(ix, iy, iz - 1) || connectsFence(ix, iy, iz + 1);
            let tPane = -1;
            if (connX && !connZ) {
              tPane = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0, 0, 0.4375, 1, 1, 0.5625, dist, tExit);
            } else if (connZ && !connX) {
              tPane = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0.4375, 0, 0, 0.5625, 1, 1, dist, tExit);
            } else {
              tPane = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0, 0, 0.4375, 1, 1, 0.5625, dist, tExit);
              const tPane2 = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0.4375, 0, 0, 0.5625, 1, 1, dist, tExit);
              if (tPane2 >= 0 && (tPane < 0 || tPane2 < tPane)) {
                tPane = tPane2;
              }
            }
            if (tPane < 0) continue;
            gDist = tPane;
            gAxis = _aabbAxis;
            gSign = _aabbNormSign;
          }

          firstTranslucentDist = Math.min(firstTranslucentDist, gDist);
          const lx = Math.max(0, Math.min(0.999, eyeX + dx * gDist - ix));
          const ly = Math.max(0, Math.min(0.999, eyeY + dy * gDist - iy));
          const lz = Math.max(0, Math.min(0.999, eyeZ + dz * gDist - iz));
          const gu = gAxis === 0 ? lz : lx;
          const gv = gAxis === 1 ? lz : 1 - ly;
          const tx = (gu * 16) & 15;
          const ty = (gv * 16) & 15;

          const base = getBlockBaseColor(bName, gAxis, gSign);
          const onFrame = tx === 0 || tx === 15 || ty === 0 || ty === 15;
          const onSpec = (tx === 3 && ty === 3) || (tx === 4 && ty === 2) || (tx === 11 && ty === 12) || (tx === 12 && ty === 11);
          const srcA = onFrame ? 0.62 : onSpec ? 0.55 : bName.includes('ice') ? 0.46 : 0.28;
          const dayMul = isDay ? 1.0 : 0.5;
          const sr = (onSpec ? 250 : onFrame ? base[0] * 0.86 : base[0]) * dayMul;
          const sg = (onSpec ? 252 : onFrame ? base[1] * 0.9 : base[1]) * dayMul;
          const sb = (onSpec ? 255 : onFrame ? base[2] * 0.95 : base[2]) * dayMul;

          const w = (1 - accumA) * srcA;
          accumR += sr * w;
          accumG += sg * w;
          accumB += sb * w;
          accumA += w;
          if (accumA >= 0.96) break;
          continue;
        }

        // 3. 交叉面花草 / 农作物 / 藤蔓 / 蜘蛛网（两对角面精确求交，未命中镂空则穿透！）
        if (geom === GEOM_CROSS) {
          const ox = eyeX - ix;
          const oy = eyeY - iy;
          const oz = eyeZ - iz;
          let t1 = -1;
          let t2 = -1;
          const denom1 = dx - dz;
          if (Math.abs(denom1) > 1e-6) {
            const t = (oz - ox) / denom1;
            if (t >= dist - 1e-4 && t <= tExit + 1e-4) t1 = t;
          }
          const denom2 = dx + dz;
          if (Math.abs(denom2) > 1e-6) {
            const t = (1 - ox - oz) / denom2;
            if (t >= dist - 1e-4 && t <= tExit + 1e-4) t2 = t;
          }
          // 按近到远测试两个交叉面
          if (t1 >= 0 && t2 >= 0 && t2 < t1) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
          }
          let plantHit = false;
          for (let k = 0; k < 2; k++) {
            const tc = k === 0 ? t1 : t2;
            if (tc < 0) continue;
            const pxL = ox + dx * tc;
            const pyL = oy + dy * tc;
            const pzL = oz + dz * tc;
            if (pxL < 0 || pxL > 1 || pyL < 0 || pyL > 1 || pzL < 0 || pzL > 1) continue;
            const tx = Math.max(0, Math.min(15, Math.floor(pxL * 16)));
            const ty = Math.max(0, Math.min(15, Math.floor((1 - pyL) * 16)));
            if (sampleCrossPlant(bName, tx, ty)) {
              dist = tc;
              hitInfo = info;
              const shade = (isDay ? 0.94 : 0.46) * (0.85 + pyL * 0.2);
              hitR = _texRgb[0] * shade;
              hitG = _texRgb[1] * shade;
              hitB = _texRgb[2] * shade;
              hitShadedDirect = true;
              plantHit = true;
              break;
            }
          }
          if (plantHit) break;
          continue;
        }

        // 4. 树叶：16×16 抖动镂空，约 20% 透明间隙
        if (geom === GEOM_LEAVES) {
          const lx = Math.max(0, Math.min(0.999, eyeX + dx * dist - ix));
          const ly = Math.max(0, Math.min(0.999, eyeY + dy * dist - iy));
          const lz = Math.max(0, Math.min(0.999, eyeZ + dz * dist - iz));
          const u = hitAxis === 0 ? lz : lx;
          const v = hitAxis === 1 ? lz : 1 - ly;
          const tx = (u * 16) & 15;
          const ty = (v * 16) & 15;
          if (hash2(tx, ty, 257) < 52) {
            continue; // ~20% 镂空透光
          }
          hitInfo = info;
          hitU = u;
          hitV = v;
          hitApplyAO = true;
          break;
        }

        // 5. 子体素 AABB 方块（火把、灯笼、半砖、楼梯、床、雪层、地毯/铁轨、耕地、箱子、栅栏、石墙、门、活板门）
        if (geom !== GEOM_SOLID) {
          const ox = eyeX - ix;
          const oy = eyeY - iy;
          const oz = eyeZ - iz;
          let tSub = -1;
          let sAxis = 1;
          let sSign = 1;

          if (geom === GEOM_TORCH) {
            tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0.43, 0, 0.43, 0.57, 0.62, 0.57, dist, tExit);
            if (tSub >= 0) {
              const pyL = oy + dy * tSub;
              const isFlame = pyL >= 0.47;
              const isSoul = bName.includes('soul');
              const isRed = bName.includes('redstone');
              if (isFlame) {
                hitR = isSoul ? 92 : isRed ? 255 : 255;
                hitG = isSoul ? 236 : isRed ? 56 : 216;
                hitB = isSoul ? 242 : isRed ? 48 : 84;
              } else {
                hitR = 132 * (isDay ? 0.95 : 0.65);
                hitG = 96 * (isDay ? 0.95 : 0.65);
                hitB = 56 * (isDay ? 0.95 : 0.65);
              }
              dist = tSub;
              hitInfo = info;
              hitShadedDirect = true;
              break;
            }
            continue;
          }

          if (geom === GEOM_LANTERN) {
            const hanging = String(info.props?.hanging) === 'true';
            const y0 = hanging ? 0.06 : 0;
            const y1 = hanging ? 0.62 : 0.56;
            tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0.31, y0, 0.31, 0.69, y1, 0.69, dist, tExit);
            if (tSub >= 0) {
              const lx = ox + dx * tSub;
              const ly = oy + dy * tSub;
              const lz = oz + dz * tSub;
              const isCore = ly > y0 + 0.1 && ly < y1 - 0.12 && (Math.abs(lx - 0.5) < 0.14 || Math.abs(lz - 0.5) < 0.14);
              const isSoul = bName.includes('soul');
              if (isCore) {
                hitR = isSoul ? 96 : 255;
                hitG = isSoul ? 228 : 206;
                hitB = isSoul ? 238 : 102;
              } else {
                const sh = getDirectionalShade(_aabbAxis, _aabbNormSign) * (isDay ? 1 : 0.65);
                hitR = 64 * sh;
                hitG = 68 * sh;
                hitB = 76 * sh;
              }
              dist = tSub;
              hitInfo = info;
              hitShadedDirect = true;
              break;
            }
            continue;
          }

          if (geom === GEOM_SLAB) {
            const isTop = info.props?.type === 'top';
            tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0, isTop ? 0.5 : 0, 0, 1, isTop ? 1 : 0.5, 1, dist, tExit);
            sAxis = _aabbAxis;
            sSign = _aabbNormSign;
          } else if (geom === GEOM_STAIRS) {
            const isTop = info.props?.half === 'top';
            const facing = String(info.props?.facing || 'north');
            // 底座半格
            tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0, isTop ? 0.5 : 0, 0, 1, isTop ? 1 : 0.5, 1, dist, tExit);
            sAxis = _aabbAxis;
            sSign = _aabbNormSign;
            // 台阶背半格
            let sx0 = 0, sx1 = 1, sz0 = 0, sz1 = 1;
            if (facing === 'north') sz1 = 0.5;
            else if (facing === 'south') sz0 = 0.5;
            else if (facing === 'west') sx1 = 0.5;
            else sx0 = 0.5;
            const sy0 = isTop ? 0 : 0.5;
            const sy1 = isTop ? 0.5 : 1;
            const tStep = intersectAABB(ox, oy, oz, invDx, invDy, invDz, sx0, sy0, sz0, sx1, sy1, sz1, dist, tExit);
            if (tStep >= 0 && (tSub < 0 || tStep < tSub)) {
              tSub = tStep;
              sAxis = _aabbAxis;
              sSign = _aabbNormSign;
            }
          } else if (geom === GEOM_BED) {
            tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0, 0, 0, 1, 0.5625, 1, dist, tExit);
            sAxis = _aabbAxis;
            sSign = _aabbNormSign;
          } else if (geom === GEOM_SNOW) {
            const layers = Math.max(1, Math.min(8, Number(info.props?.layers) || 1));
            tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0, 0, 0, 1, 0.125 * layers, 1, dist, tExit);
            sAxis = _aabbAxis;
            sSign = _aabbNormSign;
          } else if (geom === GEOM_FLAT) {
            tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0, 0, 0, 1, 0.0625, 1, dist, tExit);
            if (tSub >= 0 && (bName === 'rail' || bName.endsWith('_rail') || bName === 'redstone_wire')) {
              const lx = Math.max(0, Math.min(0.999, ox + dx * tSub));
              const lz = Math.max(0, Math.min(0.999, oz + dz * tSub));
              const tx = (lx * 16) & 15;
              const tz = (lz * 16) & 15;
              if (bName === 'redstone_wire') {
                const onWire = (tx >= 6 && tx <= 9) || (tz >= 6 && tz <= 9);
                if (!onWire) continue;
                hitR = 202;
                hitG = 28;
                hitB = 28;
              } else {
                const onRail = tx === 2 || tx === 3 || tx === 12 || tx === 13;
                const onTie = !onRail && (tz === 2 || tz === 6 || tz === 10 || tz === 14) && tx >= 1 && tx <= 14;
                if (!onRail && !onTie) continue;
                hitR = onRail ? 164 : 122;
                hitG = onRail ? 168 : 92;
                hitB = onRail ? 174 : 58;
              }
              dist = tSub;
              hitInfo = info;
              hitShadedDirect = true;
              break;
            }
            sAxis = _aabbAxis;
            sSign = _aabbNormSign;
          } else if (geom === GEOM_FARMLAND) {
            tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0, 0, 0, 1, 0.9375, 1, dist, tExit);
            sAxis = _aabbAxis;
            sSign = _aabbNormSign;
          } else if (geom === GEOM_CHEST) {
            tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375, dist, tExit);
            sAxis = _aabbAxis;
            sSign = _aabbNormSign;
          } else if (geom === GEOM_FENCE) {
            // 中心立柱
            tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0.375, 0, 0.375, 0.625, 1, 0.625, dist, tExit);
            sAxis = _aabbAxis;
            sSign = _aabbNormSign;
            // 连接横杆（检查四个水平邻居）
            const tryRail = (rx0, ry0, rz0, rx1, ry1, rz1) => {
              const tr = intersectAABB(ox, oy, oz, invDx, invDy, invDz, rx0, ry0, rz0, rx1, ry1, rz1, dist, tExit);
              if (tr >= 0 && (tSub < 0 || tr < tSub)) {
                tSub = tr;
                sAxis = _aabbAxis;
                sSign = _aabbNormSign;
              }
            };
            if (connectsFence(ix - 1, iy, iz)) {
              tryRail(0, 0.375, 0.4375, 0.375, 0.5625, 0.5625);
              tryRail(0, 0.75, 0.4375, 0.375, 0.9375, 0.5625);
            }
            if (connectsFence(ix + 1, iy, iz)) {
              tryRail(0.625, 0.375, 0.4375, 1, 0.5625, 0.5625);
              tryRail(0.625, 0.75, 0.4375, 1, 0.9375, 0.5625);
            }
            if (connectsFence(ix, iy, iz - 1)) {
              tryRail(0.4375, 0.375, 0, 0.5625, 0.5625, 0.375);
              tryRail(0.4375, 0.75, 0, 0.5625, 0.9375, 0.375);
            }
            if (connectsFence(ix, iy, iz + 1)) {
              tryRail(0.4375, 0.375, 0.625, 0.5625, 0.5625, 1);
              tryRail(0.4375, 0.75, 0.625, 0.5625, 0.9375, 1);
            }
          } else if (geom === GEOM_WALL) {
            tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0.25, 0, 0.25, 0.75, 1, 0.75, dist, tExit);
            sAxis = _aabbAxis;
            sSign = _aabbNormSign;
          } else if (geom === GEOM_DOOR) {
            let facing = String(info.props?.facing || 'north');
            const isOpen = String(info.props?.open) === 'true';
            if (isOpen) {
              const hingeRight = info.props?.hinge === 'right';
              if (facing === 'north') facing = hingeRight ? 'west' : 'east';
              else if (facing === 'south') facing = hingeRight ? 'east' : 'west';
              else if (facing === 'east') facing = hingeRight ? 'north' : 'south';
              else facing = hingeRight ? 'south' : 'north';
            }
            let dx0 = 0, dx1 = 1, dz0 = 0, dz1 = 1;
            if (facing === 'north') dz0 = 0.8125;
            else if (facing === 'south') dz1 = 0.1875;
            else if (facing === 'west') dx0 = 0.8125;
            else dx1 = 0.1875;
            tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, dx0, 0, dz0, dx1, 1, dz1, dist, tExit);
            sAxis = _aabbAxis;
            sSign = _aabbNormSign;
          } else if (geom === GEOM_TRAPDOOR) {
            const isOpen = String(info.props?.open) === 'true';
            if (!isOpen) {
              const isTop = info.props?.half === 'top';
              tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, 0, isTop ? 0.8125 : 0, 0, 1, isTop ? 1 : 0.1875, 1, dist, tExit);
            } else {
              const facing = String(info.props?.facing || 'north');
              let dx0 = 0, dx1 = 1, dz0 = 0, dz1 = 1;
              if (facing === 'north') dz0 = 0.8125;
              else if (facing === 'south') dz1 = 0.1875;
              else if (facing === 'west') dx0 = 0.8125;
              else dx1 = 0.1875;
              tSub = intersectAABB(ox, oy, oz, invDx, invDy, invDz, dx0, 0, dz0, dx1, 1, dz1, dist, tExit);
            }
            sAxis = _aabbAxis;
            sSign = _aabbNormSign;
          }

          if (tSub < 0) continue;
          dist = tSub;
          hitAxis = sAxis;
          hitNormSign = sSign;
          const lx = Math.max(0, Math.min(0.999, ox + dx * dist));
          const ly = Math.max(0, Math.min(0.999, oy + dy * dist));
          const lz = Math.max(0, Math.min(0.999, oz + dz * dist));
          hitU = hitAxis === 0 ? lz : lx;
          hitV = hitAxis === 1 ? lz : 1 - ly;
          hitInfo = info;
          hitApplyAO = geom === GEOM_FARMLAND || geom === GEOM_SLAB;
          break;
        }

        // 6. 实心完整体素方块
        const lx = Math.max(0, Math.min(0.999, eyeX + dx * dist - ix));
        const ly = Math.max(0, Math.min(0.999, eyeY + dy * dist - iy));
        const lz = Math.max(0, Math.min(0.999, eyeZ + dz * dist - iz));
        hitU = hitAxis === 0 ? lz : lx;
        hitV = hitAxis === 1 ? lz : 1 - ly;
        hitInfo = info;
        hitApplyAO = true;
        break;
      }

      const sky = getSkyColor(dx, dy, dz, eyeX, eyeY, eyeZ, isDay, skyBuf);
      let r = sky[0];
      let g = sky[1];
      let b = sky[2];
      let finalDist = firstTranslucentDist;

      if (hitInfo) {
        finalDist = Math.min(firstTranslucentDist, dist);
        const bName = hitInfo.name;
        if (dist <= 32 && (px & 7) === 0 && (py & 7) === 0) {
          const blockLabel = hitInfo.millBlock ? hitInfo.millBlock.zhName : bName;
          seenBlocks.set(blockLabel, (seenBlocks.get(blockLabel) || 0) + 1);
        }

        if (hitShadedDirect) {
          r = hitR;
          g = hitG;
          b = hitB;
        } else {
          const tx = Math.max(0, Math.min(15, Math.floor(hitU * 16)));
          const ty = Math.max(0, Math.min(15, Math.floor(hitV * 16)));
          const tex = sampleBlockTexture(bName, hitInfo.millBlock, hitAxis, hitNormSign, tx, ty, hitInfo.props);

          let shade = getDirectionalShade(hitAxis, hitNormSign);

          // 4 角双线性插值体素环境光遮蔽 (AO)
          if (hitApplyAO && !EMISSIVE_WARM.has(bName)) {
            shade *= computeVoxelAO(ix, iy, iz, hitAxis, hitNormSign, hitU, hitV);
          }

          // 轻微 1px 边缘倒角暗化，增强相邻方块辨识度
          if ((tx === 0 || tx === 15 || ty === 0 || ty === 15) && dist < 34) {
            shade *= 0.93;
          }

          if (!isDay && !EMISSIVE_WARM.has(bName)) {
            shade *= 0.46;
          } else if (EMISSIVE_WARM.has(bName)) {
            shade = 1.12;
          }

          r = Math.min(255, tex[0] * shade);
          g = Math.min(255, tex[1] * shade);
          b = Math.min(255, tex[2] * shade);
        }

        // 更柔和的距离雾（68 格视距，建筑与地形保持清晰）
        const fog = Math.max(0, Math.min(0.62, Math.pow(dist / maxDist, 2.2) * 0.62));
        r = r * (1 - fog) + sky[0] * fog;
        g = g * (1 - fog) + sky[1] * fog;
        b = b * (1 - fog) + sky[2] * fog;
      }

      // 合成前向半透明层（水体 / 玻璃）
      if (accumA > 0) {
        const trans = 1 - accumA;
        r = accumR + r * trans;
        g = accumG + g * trans;
        b = accumB + b * trans;
      }

      const pixelIdx = py * W + px;
      depthBuf[pixelIdx] = finalDist;
      const rgbIdx = pixelIdx * 3;
      rgb[rgbIdx] = clamp255(Math.round(r));
      rgb[rgbIdx + 1] = clamp255(Math.round(g));
      rgb[rgbIdx + 2] = clamp255(Math.round(b));
    }
  }

  // 叠加视野内带深度测试的 3D 风格化实体剪影（玩家/动物/怪物）
  const visibleEntities = [];
  const entityCandidates = [];
  for (const e of Object.values(bot.entities ?? {})) {
    if (!e || e === bot.entity || !e.position) continue;
    const eName = String(e.username || e.name || e.type || '').toLowerCase();
    if (!eName || eName === 'item' || eName === 'experience_orb' || eName === 'xp_orb') continue;

    const eHeight = Number.isFinite(e.height) && e.height > 0 ? e.height : 1.75;
    const eWidth = Number.isFinite(e.width) && e.width > 0 ? e.width : 0.72;
    const cx = e.position.x - eyeX;
    const cy = e.position.y + eHeight * 0.5 - eyeY;
    const cz = e.position.z - eyeZ;

    const zCam = cx * fwd[0] + cy * fwd[1] + cz * fwd[2];
    if (zCam <= 0.6 || zCam > 44) continue;
    const xCam = cx * right[0] + cy * right[1] + cz * right[2];
    const yCam = cx * up[0] + cy * up[1] + cz * up[2];

    const screenX = W * 0.5 + (xCam / (zCam * tanHalfFovY * aspect)) * (W * 0.5);
    const screenY = H * 0.5 - (yCam / (zCam * tanHalfFovY)) * (H * 0.5);
    if (screenX < -40 || screenX >= W + 40 || screenY < -40 || screenY >= H + 40) continue;

    const boxHalfW = ((eWidth * 0.55) / (zCam * tanHalfFovY * aspect)) * (W * 0.5);
    const boxHalfH = ((eHeight * 0.5) / (zCam * tanHalfFovY)) * (H * 0.5);
    entityCandidates.push({ e, screenX, screenY, boxHalfW, boxHalfH, zCam });
  }

  // 从远到近绘制实体剪影
  entityCandidates.sort((a, b) => b.zCam - a.zCam);
  for (const item of entityCandidates) {
    const drawn = drawEntitySilhouette(
      rgb,
      depthBuf,
      W,
      H,
      item.screenX,
      item.screenY,
      item.boxHalfW,
      item.boxHalfH,
      item.zCam,
      item.e
    );
    if (drawn) {
      visibleEntities.push({
        name: item.e.username || item.e.name || item.e.type,
        dist: Number(item.zCam.toFixed(1)),
      });
    }
  }
  visibleEntities.sort((a, b) => a.dist - b.dist);

  const pngBuf = await encodeRgbPng(rgb, W, H);
  const resolvedOutPath = path.resolve(outPath || defaultOutPath());
  fs.mkdirSync(path.dirname(resolvedOutPath), { recursive: true });
  const tmpOutPath = `${resolvedOutPath}.tmp`;
  fs.writeFileSync(tmpOutPath, pngBuf);
  fs.renameSync(tmpOutPath, resolvedOutPath);

  const topBlocks = [...seenBlocks.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name]) => name);

  return {
    ok: true,
    path: resolvedOutPath,
    width: W,
    height: H,
    renderMs: Date.now() - t0,
    base64: pngBuf.toString('base64'),
    topBlocks,
    visibleEntities,
  };
}

/** 渲染第一人称视野并调用 Xiaomi mimo-v2.6-flash 生成猫娘场景描述（失败时回退结构化描述） */
export async function describeSceneWithVlm(
  bot,
  { question = '看看周围', targetPos = null, outPath = defaultOutPath(), snapshot = null, viewerName = snapshot?.ownerName } = {}
) {
  const render = await renderFirstPersonPng(bot, { width: 640, height: 360, targetPos, outPath });
  if (!render.ok) {
    return {
      ok: false,
      description: '我现在还没完全站稳，等会儿再睁大眼睛看喵~',
      imagePath: null,
      renderMs: 0,
      model: 'none',
    };
  }

  const model = (process.env.MIMO_VLM_MODEL || 'mimo-v2.6-flash').trim();
  const posText = bot.entity?.position
    ? `(${Math.round(bot.entity.position.x)},${Math.round(bot.entity.position.y)},${Math.round(bot.entity.position.z)})`
    : '未知';
  const timeText = bot.time?.isDay === false ? '夜晚' : '白天';
  const blocksText = render.topBlocks.length ? render.topBlocks.join('、') : '开阔天空与地面';
  const entText = render.visibleEntities.length
    ? render.visibleEntities.slice(0, 5).map((e) => `${e.name}(${e.dist}格)`).join('、')
    : '暂时没有明显生物';

  const player = viewerName && resolvePlayerTarget(bot, viewerName).entity;
  const distance = player && bot.entity?.position?.distanceTo(player.position);
  const contextLines = [
    `玩家提问：${question}`,
    `当前坐标：${posText} | 昼夜：${timeText}`,
    `视野主要方块：${blocksText}`,
    `视野可见实体：${entText}`,
    Number.isFinite(distance) && distance <= 8
      ? `提问者 ${viewerName} 距离你 ${distance.toFixed(1)} 格。即使画面没拍到对方，也知道对方就在附近。` : '',
    snapshot?.playerLookingAt ? `主人准星正看着：${JSON.stringify(snapshot.playerLookingAt)}` : '',
    '请根据这张第一人称像素体素视角截图和场景线索，用活泼亲切的二次元紫发猫娘伙伴口吻，用 1~2 句简短中文描述你看到了什么、感觉怎么样！',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const resp = await postMiMoChatCompletion(
      {
        model,
        temperature: 0.6,
        max_tokens: 180,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: contextLines },
              {
                type: 'image_url',
                image_url: { url: `data:image/png;base64,${render.base64}` },
              },
            ],
          },
        ],
      },
      { timeoutMs: 25000 }
    );

    const raw = resp?.choices?.[0]?.message?.content;
    const text = (typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map((p) => p?.text || '').join('') : '')
      .replace(/[\r\n]+/g, ' ')
      .trim();

    if (text) {
      return {
        ok: true,
        description: groundPlayerReply(bot, viewerName, text.slice(0, 220)),
        imagePath: render.path,
        renderMs: render.renderMs,
        width: render.width,
        height: render.height,
        model,
      };
    }
  } catch (err) {
    console.warn('[VisionVLM] mimo-v2.6-flash 识别回退本地描述:', err.message);
  }

  const fallbackDesc = `喵~ 现在是${timeText}，我眼前景象主要是 ${blocksText}${render.visibleEntities.length ? `，还看到了 ${entText}` : ''}，感觉挺不错的呀！`;
  return {
    ok: true,
    description: fallbackDesc,
    imagePath: render.path,
    renderMs: render.renderMs,
    width: render.width,
    height: render.height,
    model: 'local-fallback',
  };
}
