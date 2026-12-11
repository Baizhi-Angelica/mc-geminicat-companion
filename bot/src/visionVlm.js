/**
 * 按需零待机开销第一人称体素渲染 + 小米 MiMo-v2.6-Flash 视觉理解模块（bot/src/visionVlm.js）
 * - 平时零 CPU/内存占用，仅在玩家询问「看看」或主动调用时按需触发
 * - 纯 JS 3D DDA 体素光线投射（<=44 格，复用 Vec3 零 GC 抖动，含光照面阴影、半透明水体、实体包围框与距离雾）
 * - node:zlib 编码标准 RGB PNG 输出至 data/last_vision.png，并请求 mimo-v2.6-flash 生成自然猫娘观感
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const deflateAsync = promisify(zlib.deflate);
import { Vec3 } from 'vec3';
import { postMiMoChatCompletion } from './mimoSpeech.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BOT_ROOT = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(BOT_ROOT, '..');
const DEFAULT_OUT_PATH = path.join(PROJECT_ROOT, 'data', 'last_vision.png');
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

const PASSABLE_AIR = new Set(['air', 'cave_air', 'void_air', 'structure_void']);
const WATER_BLOCKS = new Set(['water', 'flowing_water']);
const EMISSIVE_WARM = new Set([
  'torch',
  'wall_torch',
  'soul_torch',
  'soul_wall_torch',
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
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 2;  // color type: Truecolor RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = await deflateAsync(raw, { level: 6 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function getBlockBaseColor(name, faceAxis) {
  if (!name) return [128, 128, 128];
  if (name === 'grass_block') {
    return faceAxis === 1 ? [98, 168, 74] : [126, 94, 62];
  }
  if (name.includes('leaves') || name === 'azalea' || name === 'flowering_azalea') {
    return [66, 132, 54];
  }
  if (name.endsWith('_log') || name.endsWith('_wood') || name.endsWith('_stem')) {
    if (name.includes('birch')) return [214, 210, 198];
    if (name.includes('spruce') || name.includes('dark_oak')) return [74, 52, 34];
    if (name.includes('cherry')) return [92, 60, 68];
    return [112, 82, 52];
  }
  if (name.includes('planks') || name.includes('oak') || name.includes('spruce') || name.includes('birch') || name.includes('door') || name.includes('trapdoor') || name.includes('fence') || name.includes('stairs') || name.includes('slab')) {
    if (name.includes('spruce') || name.includes('dark_oak')) return [114, 80, 48];
    if (name.includes('birch')) return [205, 188, 132];
    if (name.includes('cherry')) return [226, 178, 184];
    if (name.includes('stone') || name.includes('brick') || name.includes('cobble') || name.includes('deepslate')) {
      // fall through to stone rules below
    } else {
      return [176, 138, 86];
    }
  }
  if (name === 'dirt' || name === 'coarse_dirt' || name === 'rooted_dirt' || name === 'farmland') {
    return [134, 96, 66];
  }
  if (name.includes('sandstone')) return [214, 198, 146];
  if (name.includes('sand') || name === 'gravel') {
    return name === 'gravel' ? [136, 132, 130] : [222, 208, 160];
  }
  if (name.includes('chest') || name === 'barrel') return [168, 122, 62];
  if (name === 'crafting_table') return [156, 108, 66];
  if (name.includes('furnace') || name === 'smoker') return [106, 106, 110];
  if (name.endsWith('_bed')) return [192, 66, 62];
  if (name.includes('terracotta') || name.includes('bricks')) {
    if (name.includes('stone_bricks') || name.includes('mud_bricks')) return [122, 122, 126];
    return [172, 92, 74];
  }
  if (name.includes('diamond_ore')) return [92, 214, 216];
  if (name.includes('gold_ore')) return [236, 206, 78];
  if (name.includes('iron_ore')) return [196, 166, 138];
  if (name.includes('coal_ore')) return [64, 66, 70];
  if (name.includes('copper_ore')) return [196, 124, 92];
  if (name.includes('emerald_ore')) return [74, 212, 106];
  if (name.includes('redstone_ore')) return [210, 64, 64];
  if (name.includes('lapis_ore')) return [58, 98, 202];
  if (name.includes('deepslate')) return [78, 80, 88];
  if (name.includes('cobble') || name === 'stone' || name === 'andesite' || name === 'diorite' || name === 'granite' || name.includes('stone_')) {
    return [134, 136, 140];
  }
  if (name.includes('glass')) return [194, 226, 240];
  if (name.includes('lava')) return [246, 112, 28];
  if (EMISSIVE_WARM.has(name)) return [252, 212, 112];
  if (name === 'wheat' || name === 'carrots' || name === 'potatoes' || name === 'beetroots') {
    return name === 'wheat' ? [196, 178, 72] : [86, 164, 62];
  }
  if (name.includes('grass') || name === 'fern' || name === 'tall_grass') return [84, 152, 64];
  if (name.includes('snow') || name === 'white_wool' || name === 'white_concrete') return [236, 240, 244];
  if (name.includes('ice')) return [156, 202, 246];
  if (name.includes('wool') || name.includes('concrete')) return [188, 182, 176];
  return [144, 142, 138];
}

function getSkyColor(dirY, isDay) {
  const t = Math.max(0, Math.min(1, dirY * 0.8 + 0.35));
  if (isDay) {
    // 地平线淡蓝白 -> 天顶湛蓝
    return [
      Math.round(168 - t * 76),
      Math.round(206 - t * 52),
      Math.round(240 - t * 8),
    ];
  }
  // 夜晚深靛蓝星空
  return [
    Math.round(22 - t * 10),
    Math.round(28 - t * 12),
    Math.round(58 - t * 18),
  ];
}

function drawRectOutline(rgb, width, height, x0, y0, x1, y1, color) {
  const minX = Math.max(0, Math.min(width - 1, Math.round(x0)));
  const maxX = Math.max(0, Math.min(width - 1, Math.round(x1)));
  const minY = Math.max(0, Math.min(height - 1, Math.round(y0)));
  const maxY = Math.max(0, Math.min(height - 1, Math.round(y1)));
  if (maxX <= minX || maxY <= minY) return;

  const plot = (x, y) => {
    const idx = (y * width + x) * 3;
    rgb[idx] = color[0];
    rgb[idx + 1] = color[1];
    rgb[idx + 2] = color[2];
  };

  for (let x = minX; x <= maxX; x++) {
    plot(x, minY);
    plot(x, maxY);
  }
  for (let y = minY; y <= maxY; y++) {
    plot(minX, y);
    plot(maxX, y);
  }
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
  { width = 640, height = 360, targetPos = null, outPath = DEFAULT_OUT_PATH } = {}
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
  const maxDist = 44;
  const samplePos = new Vec3(0, 0, 0);
  const seenBlocks = new Map();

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

      let ix = Math.floor(eyeX);
      let iy = Math.floor(eyeY);
      let iz = Math.floor(eyeZ);

      const stepX = dx >= 0 ? 1 : -1;
      const stepY = dy >= 0 ? 1 : -1;
      const stepZ = dz >= 0 ? 1 : -1;

      const tDeltaX = Math.abs(dx) > 1e-8 ? Math.abs(1 / dx) : 1e8;
      const tDeltaY = Math.abs(dy) > 1e-8 ? Math.abs(1 / dy) : 1e8;
      const tDeltaZ = Math.abs(dz) > 1e-8 ? Math.abs(1 / dz) : 1e8;

      let tMaxX = dx >= 0 ? (ix + 1 - eyeX) * tDeltaX : (eyeX - ix) * tDeltaX;
      let tMaxY = dy >= 0 ? (iy + 1 - eyeY) * tDeltaY : (eyeY - iy) * tDeltaY;
      let tMaxZ = dz >= 0 ? (iz + 1 - eyeZ) * tDeltaZ : (eyeZ - iz) * tDeltaZ;

      let dist = 0;
      let hitBlock = null;
      let hitAxis = 1; // 0=X, 1=Y, 2=Z
      let waterSteps = 0;

      for (let step = 0; step < 96; step++) {
        if (tMaxX < tMaxY && tMaxX < tMaxZ) {
          dist = tMaxX;
          tMaxX += tDeltaX;
          ix += stepX;
          hitAxis = 0;
        } else if (tMaxY < tMaxZ) {
          dist = tMaxY;
          tMaxY += tDeltaY;
          iy += stepY;
          hitAxis = 1;
        } else {
          dist = tMaxZ;
          tMaxZ += tDeltaZ;
          iz += stepZ;
          hitAxis = 2;
        }

        if (dist > maxDist || iy < -64 || iy > 320) break;

        samplePos.set(ix, iy, iz);
        const blk = bot.blockAt(samplePos);
        if (!blk) continue;
        const bName = blk.name;
        if (PASSABLE_AIR.has(bName)) continue;

        if (WATER_BLOCKS.has(bName)) {
          waterSteps += 1;
          if (waterSteps >= 10) {
            hitBlock = blk;
            break;
          }
          continue;
        }

        hitBlock = blk;
        break;
      }

      const sky = getSkyColor(dy, isDay);
      let r = sky[0];
      let g = sky[1];
      let b = sky[2];
      let finalDist = maxDist;

      if (hitBlock) {
        finalDist = dist;
        const bName = hitBlock.name;
        const millBlock = bName === 'note_block' ? resolveMillenaireNoteBlock(hitBlock) : null;
        if (dist <= 28 && (px & 7) === 0 && (py & 7) === 0) {
          const blockLabel = millBlock ? millBlock.zhName : bName;
          seenBlocks.set(blockLabel, (seenBlocks.get(blockLabel) || 0) + 1);
        }

        const base = millBlock?.rgb || getBlockBaseColor(bName, hitAxis);
        let shade = 1.0;
        if (hitAxis === 1) {
          shade = stepY < 0 ? 1.04 : 0.62; // 顶面更亮，底面较暗
        } else if (hitAxis === 0) {
          shade = 0.85;
        } else {
          shade = 0.76;
        }

        if (!isDay && !EMISSIVE_WARM.has(bName)) {
          shade *= 0.48;
        } else if (EMISSIVE_WARM.has(bName)) {
          shade = 1.1;
        }

        r = Math.min(255, base[0] * shade);
        g = Math.min(255, base[1] * shade);
        b = Math.min(255, base[2] * shade);

        if (waterSteps > 0) {
          const wBlend = Math.min(0.65, waterSteps * 0.08);
          r = r * (1 - wBlend) + 46 * wBlend;
          g = g * (1 - wBlend) + 106 * wBlend;
          b = b * (1 - wBlend) + 196 * wBlend;
        }

        const fog = Math.max(0, Math.min(0.85, Math.pow(dist / maxDist, 1.45)));
        r = r * (1 - fog) + sky[0] * fog;
        g = g * (1 - fog) + sky[1] * fog;
        b = b * (1 - fog) + sky[2] * fog;
      } else if (waterSteps > 0) {
        const wBlend = Math.min(0.6, waterSteps * 0.08);
        r = r * (1 - wBlend) + 46 * wBlend;
        g = g * (1 - wBlend) + 106 * wBlend;
        b = b * (1 - wBlend) + 196 * wBlend;
      }

      const pixelIdx = py * W + px;
      depthBuf[pixelIdx] = finalDist;
      const rgbIdx = pixelIdx * 3;
      rgb[rgbIdx] = Math.max(0, Math.min(255, Math.round(r)));
      rgb[rgbIdx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgb[rgbIdx + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }

  // 叠加视野内实体包围框（玩家/动物/怪物）
  const visibleEntities = [];
  for (const e of Object.values(bot.entities ?? {})) {
    if (!e || e === bot.entity || !e.position) continue;
    const eName = String(e.username || e.name || e.type || '').toLowerCase();
    if (!eName || eName === 'item' || eName === 'experience_orb' || eName === 'xp_orb') continue;

    const eHeight = Number.isFinite(e.height) && e.height > 0 ? e.height : 1.7;
    const eWidth = Number.isFinite(e.width) && e.width > 0 ? e.width : 0.7;
    const cx = e.position.x - eyeX;
    const cy = e.position.y + eHeight * 0.5 - eyeY;
    const cz = e.position.z - eyeZ;

    const zCam = cx * fwd[0] + cy * fwd[1] + cz * fwd[2];
    if (zCam <= 0.6 || zCam > 36) continue;
    const xCam = cx * right[0] + cy * right[1] + cz * right[2];
    const yCam = cx * up[0] + cy * up[1] + cz * up[2];

    const screenX = W * 0.5 + (xCam / (zCam * tanHalfFovY * aspect)) * (W * 0.5);
    const screenY = H * 0.5 - (yCam / (zCam * tanHalfFovY)) * (H * 0.5);
    if (screenX < 0 || screenX >= W || screenY < 0 || screenY >= H) continue;

    const centerPx = Math.max(0, Math.min(W - 1, Math.round(screenX)));
    const centerPy = Math.max(0, Math.min(H - 1, Math.round(screenY)));
    if (zCam > depthBuf[centerPy * W + centerPx] + 0.8) continue;

    const boxHalfW = ((eWidth * 0.5) / (zCam * tanHalfFovY * aspect)) * (W * 0.5);
    const boxHalfH = ((eHeight * 0.5) / (zCam * tanHalfFovY)) * (H * 0.5);
    const boxColor = e.type === 'player' ? [92, 236, 148] : e.type === 'hostile' ? [242, 82, 82] : [248, 212, 92];
    drawRectOutline(rgb, W, H, screenX - boxHalfW, screenY - boxHalfH, screenX + boxHalfW, screenY + boxHalfH, boxColor);
    visibleEntities.push({ name: e.username || e.name || e.type, dist: Number(zCam.toFixed(1)) });
  }

  const pngBuf = await encodeRgbPng(rgb, W, H);
  const resolvedOutPath = path.resolve(outPath || DEFAULT_OUT_PATH);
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
  { question = '看看周围', targetPos = null, outPath = DEFAULT_OUT_PATH, snapshot = null } = {}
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

  const contextLines = [
    `玩家提问：${question}`,
    `当前坐标：${posText} | 昼夜：${timeText}`,
    `视野主要方块：${blocksText}`,
    `视野可见实体：${entText}`,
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
        description: text.slice(0, 220),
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
