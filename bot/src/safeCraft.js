/**
 * Minecraft 1.21.11 (Paper / Vanilla) 可靠合成执行器与混合变体标签配方解析器：
 * 1. 解决 Mineflayer 4.39.0 在 1.21.11 下点击合成产物槽后，因未等待 Paper 紧随其后的
 *    window_items 全量同步包即继续发送下一批点击，导致的 2x2/3x3 批量合成状态错位、
 *    物品滞留鼠标或报错 Error: missing ingredient 问题。
 * 2. 支持原版标签混合配方（如不同木种的木板/木台阶混拼木桶、箱子、盾牌、工作台、堆肥桶，
 *    圆石与深板岩圆石混拼熔炉等）。
 */
import minecraftData from 'minecraft-data';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const WOOD_PLANKS_RE = /_planks$/;
const WOOD_SLAB_NAMES = new Set([
  'oak_slab', 'spruce_slab', 'birch_slab', 'jungle_slab', 'acacia_slab',
  'dark_oak_slab', 'mangrove_slab', 'cherry_slab', 'pale_oak_slab',
  'bamboo_slab', 'crimson_slab', 'warped_slab',
]);
const LOG_BURNABLE_RE = /(?:_log|_wood|_stem|_hyphae)$/;
const STONE_CRAFT_SET = new Set(['cobblestone', 'cobbled_deepslate', 'blackstone']);
const WOOL_RE = /_wool$/;
const COAL_SET = new Set(['coal', 'charcoal']);
const SAND_SET = new Set(['sand', 'red_sand']);
const EGG_SET = new Set(['egg', 'brown_egg', 'blue_egg']);

function getMixableTagFamily(itemName) {
  if (!itemName) return null;
  if (WOOD_PLANKS_RE.test(itemName)) return 'planks';
  if (WOOD_SLAB_NAMES.has(itemName)) return 'wooden_slabs';
  if (LOG_BURNABLE_RE.test(itemName)) return 'logs';
  if (STONE_CRAFT_SET.has(itemName)) return 'stone_craft';
  if (WOOL_RE.test(itemName)) return 'wool';
  if (COAL_SET.has(itemName)) return 'coals';
  if (SAND_SET.has(itemName)) return 'sand';
  if (EGG_SET.has(itemName)) return 'eggs';
  return null;
}

function getRecipeShapeSignature(recipe) {
  const outId = recipe?.result?.id ?? -1;
  const outCount = recipe?.result?.count ?? 1;
  if (Array.isArray(recipe?.inShape)) {
    const shape = recipe.inShape
      .map((row) => row.map((c) => {
        const id = typeof c === 'object' && c !== null ? c.id : c;
        return id == null || id === -1 ? '.' : 'X';
      }).join(''))
      .join('/');
    return `S:${outId}:${outCount}:${shape}`;
  }
  if (Array.isArray(recipe?.ingredients)) {
    return `U:${outId}:${outCount}:${recipe.ingredients.length}`;
  }
  return null;
}

function extractCellId(cell) {
  if (cell == null) return -1;
  return typeof cell === 'object' ? (cell.id ?? -1) : cell;
}

function isSameMixableFamily(ids, mcData) {
  if (ids.size <= 1) return true;
  let family = null;
  for (const id of ids) {
    const name = mcData.items?.[id]?.name;
    const f = getMixableTagFamily(name);
    if (!f) return false;
    if (family == null) family = f;
    else if (family !== f) return false;
  }
  return family !== null;
}

/**
 * 将同形状的标签变体配方分组，返回带每格允许 ID 集合的泛化模板：
 * 仅当某个变化格的所有候选 ID 都属于同一原版可混拼标签族（木板/木台阶/原木/圆石等）时启用，
 * 保证绝不拼出原版不认可的非法配方。
 */
export function buildMixableRecipeTemplates(recipes, mcData) {
  if (!Array.isArray(recipes) || recipes.length < 2 || !mcData?.items) return [];
  const groups = new Map();
  for (const r of recipes) {
    const sig = getRecipeShapeSignature(r);
    if (!sig) continue;
    if (!groups.has(sig)) groups.set(sig, []);
    groups.get(sig).push(r);
  }

  const templates = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const base = group[0];
    if (Array.isArray(base.inShape)) {
      const h = base.inShape.length;
      const w = base.inShape[0]?.length || 0;
      const cellSets = Array.from({ length: h }, () => Array.from({ length: w }, () => new Set()));
      let valid = true;
      for (const r of group) {
        if (!Array.isArray(r.inShape) || r.inShape.length !== h) {
          valid = false;
          break;
        }
        for (let y = 0; y < h; y++) {
          if (r.inShape[y].length !== w) {
            valid = false;
            break;
          }
          for (let x = 0; x < w; x++) {
            const id = extractCellId(r.inShape[y][x]);
            if (id !== -1) cellSets[y][x].add(id);
          }
        }
        if (!valid) break;
      }
      if (!valid) continue;

      let hasMixedCell = false;
      for (let y = 0; y < h && valid; y++) {
        for (let x = 0; x < w && valid; x++) {
          const s = cellSets[y][x];
          if (s.size > 1) {
            if (!isSameMixableFamily(s, mcData)) valid = false;
            else hasMixedCell = true;
          }
        }
      }
      if (!valid || !hasMixedCell) continue;
      templates.push({
        kind: 'shaped',
        result: base.result,
        requiresTable: Boolean(base.requiresTable),
        outShape: base.outShape || null,
        cellSets: cellSets.map((row) => row.map((s) => [...s])),
      });
    } else if (Array.isArray(base.ingredients)) {
      const n = base.ingredients.length;
      const slotSets = Array.from({ length: n }, () => new Set());
      let valid = true;
      for (const r of group) {
        if (!Array.isArray(r.ingredients) || r.ingredients.length !== n) {
          valid = false;
          break;
        }
        for (let i = 0; i < n; i++) {
          const id = extractCellId(r.ingredients[i]);
          if (id !== -1) slotSets[i].add(id);
        }
      }
      if (!valid) continue;
      let hasMixedSlot = false;
      for (let i = 0; i < n && valid; i++) {
        if (slotSets[i].size > 1) {
          if (!isSameMixableFamily(slotSets[i], mcData)) valid = false;
          else hasMixedSlot = true;
        }
      }
      if (!valid || !hasMixedSlot) continue;
      templates.push({
        kind: 'shapeless',
        result: base.result,
        requiresTable: Boolean(base.requiresTable),
        outShape: base.outShape || null,
        slotSets: slotSets.map((s) => [...s]),
      });
    }
  }
  return templates;
}

/**
 * 给定当前背包计数 Map（itemId -> count），尝试实例化一个可合成 1 批（或 minResultCount）的混合变体配方。
 * 优先消耗数量更多的同族材料，返回兼容 prismarine-recipe 结构的对象（含 delta / inShape / ingredients）。
 */
export function instantiateMixedRecipe(templates, invCountsMap, { hasTable = true, minResultCount = 1 } = {}) {
  for (const tpl of templates) {
    if (tpl.requiresTable && !hasTable) continue;
    const outCount = Math.max(1, tpl.result?.count || 1);
    const batches = Math.ceil(Math.max(1, minResultCount) / outCount);
    // 尝试按 1 批生成具体配方（若需要多批则要求每格选出的材料足够 batches 批，或按单批循环）
    const pickForBatches = (targetBatches) => {
      const avail = new Map(invCountsMap);
      const deltaMap = new Map();
      const pickOne = (allowedIds) => {
        let bestId = null;
        let bestHave = 0;
        for (const id of allowedIds) {
          const have = avail.get(id) || 0;
          if (have >= targetBatches && have > bestHave) {
            bestHave = have;
            bestId = id;
          }
        }
        if (bestId == null) return null;
        avail.set(bestId, bestHave - targetBatches);
        deltaMap.set(bestId, (deltaMap.get(bestId) || 0) - 1);
        return bestId;
      };

      if (tpl.kind === 'shaped') {
        const inShape = [];
        for (const row of tpl.cellSets) {
          const outRow = [];
          for (const allowed of row) {
            if (!allowed.length) {
              outRow.push({ id: -1, metadata: null, count: 1 });
            } else {
              const id = pickOne(allowed);
              if (id == null) return null;
              outRow.push({ id, metadata: null, count: 1 });
            }
          }
          inShape.push(outRow);
        }
        deltaMap.set(tpl.result.id, (deltaMap.get(tpl.result.id) || 0) + outCount);
        return {
          result: { ...tpl.result },
          inShape,
          ingredients: null,
          outShape: tpl.outShape,
          requiresTable: tpl.requiresTable,
          delta: [...deltaMap.entries()].map(([id, count]) => ({ id, metadata: null, count })),
          _isMixedVariant: true,
        };
      } else {
        const ingredients = [];
        for (const allowed of tpl.slotSets) {
          const id = pickOne(allowed);
          if (id == null) return null;
          ingredients.push({ id, metadata: null, count: 1 });
        }
        deltaMap.set(tpl.result.id, (deltaMap.get(tpl.result.id) || 0) + outCount);
        return {
          result: { ...tpl.result },
          inShape: null,
          ingredients,
          outShape: tpl.outShape,
          requiresTable: tpl.requiresTable,
          delta: [...deltaMap.entries()].map(([id, count]) => ({ id, metadata: null, count })),
          _isMixedVariant: true,
        };
      }
    };

    const exact = pickForBatches(batches);
    if (exact) return { recipe: exact, maxBatches: batches };
    if (batches > 1) {
      const single = pickForBatches(1);
      if (single) return { recipe: single, maxBatches: 1 };
    }
  }
  return null;
}

/**
 * 综合查找当前背包可立即合成的配方（优先原生 bot.recipesFor，找不到时自动尝试标签混合配方）。
 */
export function findCraftableRecipe(bot, mcData, itemId, minResultCount = 1, craftingTable = null) {
  if (typeof bot?.recipesFor === 'function') {
    const native = bot.recipesFor(itemId, null, minResultCount, craftingTable);
    if (native.length > 0) {
      return { recipe: native[0], isMixed: false };
    }
  }
  if (typeof bot?.recipesAll !== 'function') return null;
  let all = [];
  try {
    all = bot.recipesAll(itemId, null, Boolean(craftingTable));
  } catch {
    all = [];
  }
  if (all.length < 2) return null;
  const templates = buildMixableRecipeTemplates(all, mcData);
  if (!templates.length) return null;
  const invMap = new Map();
  for (const item of bot?.inventory?.items?.() ?? []) {
    if (!item || item.type == null) continue;
    invMap.set(item.type, (invMap.get(item.type) || 0) + Number(item.count || 0));
  }
  const inst = instantiateMixedRecipe(templates, invMap, {
    hasTable: Boolean(craftingTable),
    minResultCount,
  });
  return inst ? { recipe: inst.recipe, isMixed: true, maxBatches: inst.maxBatches } : null;
}

// ---------- Paper 1.21.11 同步窗口点击执行器 ----------

const patchedStateIdBots = new WeakSet();

/**
 * 修复 Mineflayer 单一全局 stateId 在 Paper 1.21.11 下被 win=0 副手 set_slot(slot=45)
 * 污染导致工作台/箱子 (win>=1) 每次点击都触发服务端全量重同步的协议缺陷。
 */
export function ensurePerWindowStateId(bot) {
  if (!bot?._client || patchedStateIdBots.has(bot)) return;
  if (typeof bot._client.write !== 'function' || typeof bot._client.on !== 'function') return;
  patchedStateIdBots.add(bot);

  const stateByWin = new Map();
  const track = (p) => {
    if (p && typeof p.windowId === 'number' && typeof p.stateId === 'number') {
      stateByWin.set(p.windowId, p.stateId);
    }
  };
  bot._client.on('window_items', track);
  bot._client.on('set_slot', track);
  bot._client.on('close_window', (p) => {
    if (p && typeof p.windowId === 'number' && p.windowId !== 0) {
      stateByWin.delete(p.windowId);
    }
  });
  bot._client.on('respawn', () => stateByWin.clear());
  bot._client.on('login', () => stateByWin.clear());

  const origWrite = bot._client.write.bind(bot._client);
  bot._client.write = (name, params) => {
    if (
      name === 'window_click' &&
      params &&
      typeof params.windowId === 'number' &&
      typeof params.stateId === 'number' &&
      params.stateId !== -1 &&
      stateByWin.has(params.windowId)
    ) {
      return origWrite(name, { ...params, stateId: stateByWin.get(params.windowId) });
    }
    return origWrite(name, params);
  };
}

function isLiveProtocolBot(bot) {
  return Boolean(
    bot &&
    bot._client &&
    typeof bot._client.write === 'function' &&
    typeof bot.clickWindow === 'function' &&
    typeof bot.activateBlock === 'function' &&
    bot.inventory &&
    Array.isArray(bot.inventory.slots)
  );
}

/**
 * 等待窗口所有在途 window_items / set_slot 同步包落定，再发一次 stateId=-1 屏障包并等待回包，
 * 彻底消除 Mineflayer 未等 Paper 尾随全量同步就继续点击导致的鼠标/格子状态错位。
 */
async function syncWindowBarrier(bot, window, { settleMs = 55, timeoutMs = 2000 } = {}) {
  if (!bot?._client || !window) return;
  const winId = window.id;

  // 1. 等当前在途突发包静默 settleMs（覆盖 Paper 1 tick = 50ms 内的尾随 window_items）
  await new Promise((resolve) => {
    let lastEventAt = Date.now();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearInterval(checkTimer);
      clearTimeout(hardTimer);
      bot._client.removeListener('window_items', onPkt);
      bot._client.removeListener('set_slot', onPkt);
      resolve();
    };
    const onPkt = (p) => {
      if (p?.windowId === winId) lastEventAt = Date.now();
    };
    bot._client.on('window_items', onPkt);
    bot._client.on('set_slot', onPkt);
    const checkTimer = setInterval(() => {
      if (Date.now() - lastEventAt >= settleMs) finish();
    }, 15);
    const hardTimer = setTimeout(finish, 400);
  });

  // 2. 若支持 stateIdUsed（1.17.1+），发一次无副作用的 stateId=-1 屏障并等待回包
  if (typeof bot.supportFeature === 'function' && bot.supportFeature('stateIdUsed') && typeof bot._syncWindow === 'function') {
    let timer = null;
    try {
      await Promise.race([
        bot._syncWindow(window),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('sync_timeout')), timeoutMs);
        }),
      ]);
    } catch {
      // 超时不中断，继续检查当前窗口状态
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

async function putCursorBackToInventory(bot, window) {
  if (!window?.selectedItem) return;
  const start = window.inventoryStart;
  const end = window.inventoryEnd;
  let guard = 0;
  while (window.selectedItem && guard < 12) {
    guard += 1;
    const sel = window.selectedItem;
    const partial = window.findItemRange(start, end, sel.type, sel.metadata, true, sel.nbt);
    if (partial && partial.count < partial.stackSize) {
      await bot.clickWindow(partial.slot, 0, 0);
    } else {
      const empty = window.firstEmptySlotRange(start, end);
      if (empty == null) {
        // 背包已满，无法收回鼠标物品，丢出避免死锁
        await bot.clickWindow(-999, 0, 0);
        break;
      }
      await bot.clickWindow(empty, 0, 0);
    }
    if (window.selectedItem) await sleep(20);
  }
}

async function clearCraftingGrid(bot, window, gridSize) {
  let cleared = false;
  for (let s = 1; s <= gridSize; s++) {
    if (window.slots[s]) {
      await bot.clickWindow(s, 0, 1); // shift-click 收回背包
      cleared = true;
    }
  }
  if (cleared) {
    await syncWindowBarrier(bot, window, { settleMs: 60 });
    // 若 shift-click 未清空（背包快满或余留），逐格左键拿起放回
    for (let s = 1; s <= gridSize; s++) {
      if (window.slots[s]) {
        await bot.clickWindow(s, 0, 0);
        await putCursorBackToInventory(bot, window);
      }
    }
    await syncWindowBarrier(bot, window, { settleMs: 55 });
  }
}

function buildGridPlan(recipe, w, h) {
  const plan = []; // [{ destSlot, id, metadata }]
  if (Array.isArray(recipe.inShape)) {
    for (let y = 0; y < recipe.inShape.length; y++) {
      const row = recipe.inShape[y];
      for (let x = 0; x < row.length; x++) {
        const cell = row[x];
        const id = extractCellId(cell);
        if (id === -1) continue;
        plan.push({
          destSlot: 1 + x + w * y,
          id,
          metadata: typeof cell === 'object' && cell !== null ? (cell.metadata ?? null) : null,
        });
      }
    }
  } else if (Array.isArray(recipe.ingredients)) {
    let slotIdx = 1;
    for (const ing of recipe.ingredients) {
      const id = extractCellId(ing);
      if (id === -1) continue;
      if (slotIdx > w * h) break;
      plan.push({
        destSlot: slotIdx++,
        id,
        metadata: typeof ing === 'object' && ing !== null ? (ing.metadata ?? null) : null,
      });
    }
  }
  return plan;
}

function computeMaxBatchesPerCycle(recipe, remainingBatches, window, mcData) {
  if (remainingBatches <= 1) return 1;
  if (recipe.outShape || recipe._isMixedVariant) return 1;
  const outDef = mcData.items?.[recipe.result?.id];
  const outStack = Math.max(1, outDef?.stackSize || 64);
  const outCount = Math.max(1, recipe.result?.count || 1);
  // 单次 shift-click 最多不超过 1 组产物，且不超过各原料的 stackSize / 实际每格可用数
  let cap = Math.min(remainingBatches, Math.max(1, Math.floor(outStack / outCount)));
  if (cap <= 1) return 1;

  const needPerBatch = new Map();
  for (const d of recipe.delta || []) {
    if (d.count < 0) needPerBatch.set(d.id, (needPerBatch.get(d.id) || 0) + (-d.count));
  }
  for (const [id, need] of needPerBatch.entries()) {
    const def = mcData.items?.[id];
    const ingStack = Math.max(1, def?.stackSize || 64);
    const have = window.countRange(window.inventoryStart, window.inventoryEnd, id, null);
    cap = Math.min(cap, ingStack, Math.floor(have / need));
  }
  return Math.max(1, cap);
}

async function waitForCraftResultSlot(bot, window, expectedResultId, timeoutMs = 1500) {
  if (window.slots[0]?.type === expectedResultId) return true;
  return await new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      window.removeListener('updateSlot:0', onSlot);
      resolve(ok);
    };
    const onSlot = (_oldItem, newItem) => {
      if (newItem?.type === expectedResultId) finish(true);
    };
    window.on('updateSlot:0', onSlot);
    const timer = setTimeout(() => finish(window.slots[0]?.type === expectedResultId), timeoutMs);
  });
}

async function openCraftingTableWindow(bot, craftingTable, timeoutMs = 4000) {
  return await new Promise((resolve, reject) => {
    let done = false;
    const finish = (err, win) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      bot.removeListener('windowOpen', onOpen);
      if (err) reject(err);
      else resolve(win);
    };
    const onOpen = (win) => finish(null, win);
    bot.on('windowOpen', onOpen);
    const timer = setTimeout(() => finish(new Error('crafting_table_open_timeout')), timeoutMs);
    Promise.resolve(bot.activateBlock(craftingTable)).catch((err) => finish(err));
  });
}

/**
 * 可靠执行合成（支持 2x2 背包与 3x3 工作台、单批与多批、以及混合木种/石材配方）：
 * - 在真实协议 Bot 上走「逐格稳定放置 -> 等 slot 0 服务端确认 -> shift-click/拿取 -> syncWindowBarrier 屏障同步」，
 *   彻底杜绝 Paper 1.21.11 的 window_items 尾随同步竞争与 stateId 错位。
 * - 在离线/Mock Bot 上自动回退调用 bot.craft，保持单测完全兼容。
 */
export async function safeCraft(bot, recipe, batches = 1, craftingTable = null) {
  if (!recipe) throw new Error('missing_recipe');
  const totalBatches = Math.max(1, Math.floor(Number(batches) || 1));
  if (recipe.requiresTable && !craftingTable) {
    throw new Error('Recipe requires craftingTable');
  }

  // 非真实协议客户端（离线单测 / Mock bot）直接沿用 bot.craft
  if (!isLiveProtocolBot(bot)) {
    return await bot.craft(recipe, totalBatches, craftingTable);
  }

  ensurePerWindowStateId(bot);

  const mcData = minecraftData(bot.version);
  let openedTableWindow = null;
  let window = bot.inventory;
  let w = 2;
  let h = 2;

  try {
    if (craftingTable) {
      openedTableWindow = await openCraftingTableWindow(bot, craftingTable);
      if (!String(openedTableWindow?.type || '').startsWith('minecraft:crafting')) {
        throw new Error(`non craftingTable window: ${openedTableWindow?.type}`);
      }
      window = openedTableWindow;
      w = 3;
      h = 3;
      // 等开窗时 Paper 附带的 set_slot(win=0, slot=45) 落定并建立干净基线
      await syncWindowBarrier(bot, window, { settleMs: 45 });
    } else {
      await syncWindowBarrier(bot, window, { settleMs: 45 });
    }

    // 开工前确保鼠标空、合成格空
    await putCursorBackToInventory(bot, window);
    await clearCraftingGrid(bot, window, w * h);

    const gridPlan = buildGridPlan(recipe, w, h);
    if (!gridPlan.length) {
      throw new Error('empty_recipe_grid');
    }

    let remaining = totalBatches;
    while (remaining > 0) {
      const cycleBatches = computeMaxBatchesPerCycle(recipe, remaining, window, mcData);

      // 按 ingredient id 分组放置，减少来回切换鼠标抓取次数
      const byIng = new Map();
      for (const entry of gridPlan) {
        const key = `${entry.id}:${entry.metadata ?? ''}`;
        if (!byIng.has(key)) byIng.set(key, []);
        byIng.get(key).push(entry);
      }

      for (const entries of byIng.values()) {
        const { id, metadata } = entries[0];
        for (const entry of entries) {
          for (let n = 0; n < cycleBatches; n++) {
            if (
              !window.selectedItem ||
              window.selectedItem.type !== id ||
              (metadata != null && window.selectedItem.metadata !== metadata)
            ) {
              if (window.selectedItem) {
                await putCursorBackToInventory(bot, window);
              }
              const src = window.findInventoryItem(id, metadata);
              if (!src) {
                throw new Error('missing ingredient');
              }
              await bot.clickWindow(src.slot, 0, 0);
            }
            await bot.clickWindow(entry.destSlot, 1, 0);
          }
        }
        // 每放完一类材料立即归还鼠标余量，避免跨原料 swap 引发 Paper 重排
        if (window.selectedItem) {
          await putCursorBackToInventory(bot, window);
        }
      }

      // 等服务端返回产物槽 slot 0（确认配方有效）
      const resultReady = await waitForCraftResultSlot(bot, window, recipe.result.id, 1500);
      if (!resultReady) {
        // 同步一次确认是不是服务端已放好或真缺料
        await syncWindowBarrier(bot, window, { settleMs: 60 });
        if (window.slots[0]?.type !== recipe.result.id) {
          throw new Error('missing ingredient');
        }
      }

      // 优先用 shift-click (mode=1) 一次性把整个 cycleBatches 产物直接合成进背包（零鼠标中转）
      const hasRoom = Boolean(
        window.firstEmptySlotRange(window.inventoryStart, window.inventoryEnd) !== null ||
        window.findItemRange(window.inventoryStart, window.inventoryEnd, recipe.result.id, recipe.result.metadata ?? null, true)
      );

      if (hasRoom) {
        await bot.clickWindow(0, 0, 1);
      } else {
        // 背包全满时退回左键拿取并放入
        await bot.clickWindow(0, 0, 0);
        await syncWindowBarrier(bot, window, { settleMs: 55 });
        await putCursorBackToInventory(bot, window);
      }

      // 关键：等 Paper 把产物 click 附带的 window_items 全部刷完并过一次屏障同步！
      await syncWindowBarrier(bot, window, { settleMs: 60 });

      // 若有 outShape（如蛋糕留空桶）或极少数情况下网格有余料，清空网格
      await putCursorBackToInventory(bot, window);
      await clearCraftingGrid(bot, window, w * h);

      remaining -= cycleBatches;
    }
  } catch (err) {
    // 失败时尽量归还鼠标和网格材料，避免关窗时物品直接掉地上
    try {
      await syncWindowBarrier(bot, window, { settleMs: 50 });
      await putCursorBackToInventory(bot, window);
      await clearCraftingGrid(bot, window, w * h);
    } catch {
      // ignore cleanup error
    }
    throw err;
  } finally {
    if (openedTableWindow) {
      try {
        await syncWindowBarrier(bot, openedTableWindow, { settleMs: 50 });
        await bot.closeWindow(openedTableWindow);
        // 关窗后同步一下主背包，确保后续步骤立刻看到新产物
        await syncWindowBarrier(bot, bot.inventory, { settleMs: 55 });
      } catch {
        // ignore
      }
    }
  }
}
