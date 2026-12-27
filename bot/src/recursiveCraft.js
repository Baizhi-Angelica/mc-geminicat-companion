/**
 * 递归依赖合成解析器（深度 <= 4）：
 * 基于 minecraft-data / bot.recipesAll 自动拆解木板、木棍、工作台、熔炉、台阶、工具、收纳袋、盾牌等合成树，
 * 优先复用背包库存并从附近共享箱子借取缺失原料，按自底向上顺序合成并按需自动放置工作台。
 */
import minecraftData from 'minecraft-data';
import { CHEST_CONTENT_STALE_MS } from './baseState.js';
import { withdrawMacro, syncStaleSharedChestsMacro, ensureCraftingTable, isSharedChestsEnabled, canDirectlySeeBlock } from './macros.js';

function checkAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('Macro aborted');
    err.name = 'AbortError';
    throw err;
  }
}

function buildBotInventoryMap(bot) {
  const map = new Map();
  for (const item of bot?.inventory?.items?.() ?? []) {
    if (!item || item.type == null) continue;
    map.set(item.type, (map.get(item.type) || 0) + Number(item.count || 0));
  }
  return map;
}

function buildChestInventoryMap(bot, baseState, mcData) {
  const map = new Map();
  const chests = baseState?.getSharedChests?.();
  const agg = chests && bot.isTempChestPos ? {} : (baseState?.getAggregatedChestItems?.() || {});
  if (chests && bot.isTempChestPos) {
    for (const chest of chests) {
      if (bot.isTempChestPos(chest) || bot.isTempChestPos(chest.secondary)) continue;
      for (const [name, qty] of Object.entries(chest.items || {})) agg[name] = (agg[name] || 0) + Number(qty);
    }
  }
  for (const [name, count] of Object.entries(agg)) {
    const def = mcData.itemsByName[name];
    if (!def) continue;
    const qty = Number(count || 0);
    if (qty > 0) {
      map.set(def.id, (map.get(def.id) || 0) + qty);
    }
  }
  return map;
}

function getAllRecipesForItem(bot, mcData, itemId) {
  if (typeof bot?.recipesAll === 'function') {
    try {
      const list = bot.recipesAll(itemId, null, true);
      if (Array.isArray(list) && list.length > 0) return list;
    } catch {
      // fallback below
    }
  }

  const rawList = mcData.recipes?.[itemId];
  if (!Array.isArray(rawList)) return [];

  return rawList.map((raw) => {
    const deltaMap = new Map();
    let slotsUsed = 0;
    let requiresTable = false;

    if (Array.isArray(raw.inShape)) {
      if (raw.inShape.length > 2) requiresTable = true;
      for (const row of raw.inShape) {
        if (row.length > 2) requiresTable = true;
        for (const cell of row) {
          const id = typeof cell === 'object' && cell !== null ? cell.id : cell;
          if (id != null && id !== -1) {
            slotsUsed += 1;
            deltaMap.set(id, (deltaMap.get(id) || 0) - 1);
          }
        }
      }
    }
    if (Array.isArray(raw.ingredients)) {
      slotsUsed += raw.ingredients.length;
      for (const ing of raw.ingredients) {
        const id = typeof ing === 'object' && ing !== null ? ing.id : ing;
        if (id != null && id !== -1) {
          deltaMap.set(id, (deltaMap.get(id) || 0) - 1);
        }
      }
    }
    if (slotsUsed > 4) requiresTable = true;

    const resultId = raw.result?.id ?? itemId;
    const resultCount = raw.result?.count ?? 1;
    deltaMap.set(resultId, (deltaMap.get(resultId) || 0) + resultCount);

    return {
      result: { id: resultId, count: resultCount, metadata: raw.result?.metadata ?? null },
      inShape: raw.inShape || null,
      ingredients: raw.ingredients || null,
      requiresTable,
      delta: [...deltaMap.entries()].map(([id, count]) => ({ id, metadata: null, count })),
    };
  });
}

function scoreRecipe(recipe, simBot, simChest, hasTable) {
  let score = 0;
  if (recipe.requiresTable && !hasTable) score -= 5;
  for (const d of recipe.delta || []) {
    if (d.count >= 0) continue;
    const need = -d.count;
    const inBot = simBot.get(d.id) || 0;
    const inChest = simChest.get(d.id) || 0;
    score += Math.min(need, inBot) * 4 + Math.min(need, inChest) * 2;
    if (inBot + inChest === 0) score -= 1;
  }
  return score;
}

function resolvePlanRecursive(
  itemId,
  qty,
  depth,
  maxDepth,
  bot,
  mcData,
  simBot,
  simChest,
  withdrawNeeds,
  flags,
  visited
) {
  if (qty <= 0) return { ok: true, steps: [] };

  let need = qty;
  if (depth > 0) {
    const haveBot = simBot.get(itemId) || 0;
    if (haveBot >= need) {
      simBot.set(itemId, haveBot - need);
      return { ok: true, steps: [] };
    }
    if (haveBot > 0) {
      simBot.set(itemId, 0);
      need -= haveBot;
    }

    const haveChest = simChest.get(itemId) || 0;
    if (haveChest > 0) {
      const take = Math.min(haveChest, need);
      simChest.set(itemId, haveChest - take);
      withdrawNeeds.set(itemId, (withdrawNeeds.get(itemId) || 0) + take);
      need -= take;
      if (need <= 0) {
        return { ok: true, steps: [] };
      }
    }
  }

  if (depth >= maxDepth || visited.has(itemId)) {
    return { ok: false, missingId: itemId };
  }

  const recipes = getAllRecipesForItem(bot, mcData, itemId);
  if (!recipes.length) {
    return { ok: false, missingId: itemId };
  }

  const ranked = [...recipes].sort(
    (a, b) => scoreRecipe(b, simBot, simChest, flags.hasTable) - scoreRecipe(a, simBot, simChest, flags.hasTable)
  );

  const nextVisited = new Set(visited);
  nextVisited.add(itemId);
  const tableItemId = mcData.itemsByName.crafting_table?.id;

  for (const recipe of ranked.slice(0, 14)) {
    const outCount = Math.max(1, recipe.result?.count || 1);
    const batches = Math.ceil(need / outCount);

    const branchBot = new Map(simBot);
    const branchChest = new Map(simChest);
    const branchWithdraw = new Map(withdrawNeeds);
    const branchFlags = { ...flags };
    const branchSteps = [];
    let ok = true;

    if (recipe.requiresTable && !branchFlags.hasTable) {
      if (!tableItemId) {
        ok = false;
      } else {
        const tableRes = resolvePlanRecursive(
          tableItemId,
          1,
          depth + 1,
          maxDepth,
          bot,
          mcData,
          branchBot,
          branchChest,
          branchWithdraw,
          branchFlags,
          nextVisited
        );
        if (!tableRes.ok) {
          ok = false;
        } else {
          branchSteps.push(...tableRes.steps);
          branchFlags.hasTable = true;
          branchFlags.needsPlaceTable = true;
        }
      }
    }

    if (ok) {
      for (const d of recipe.delta || []) {
        if (d.count >= 0) continue;
        const ingQty = (-d.count) * batches;
        const sub = resolvePlanRecursive(
          d.id,
          ingQty,
          depth + 1,
          maxDepth,
          bot,
          mcData,
          branchBot,
          branchChest,
          branchWithdraw,
          branchFlags,
          nextVisited
        );
        if (!sub.ok) {
          ok = false;
          break;
        }
        branchSteps.push(...sub.steps);
      }
    }

    if (!ok) continue;

    const produced = batches * outCount;
    const surplus = produced - need;
    if (surplus > 0) {
      branchBot.set(itemId, (branchBot.get(itemId) || 0) + surplus);
    }
    for (const d of recipe.delta || []) {
      if (d.count > 0 && d.id !== itemId) {
        branchBot.set(d.id, (branchBot.get(d.id) || 0) + d.count * batches);
      }
    }

    branchSteps.push({
      itemId,
      itemName: mcData.items[itemId]?.name || String(itemId),
      batches,
      count: produced,
      recipe,
      requiresTable: Boolean(recipe.requiresTable),
    });

    // Commit chosen branch state back
    simBot.clear();
    for (const [k, v] of branchBot) simBot.set(k, v);
    simChest.clear();
    for (const [k, v] of branchChest) simChest.set(k, v);
    withdrawNeeds.clear();
    for (const [k, v] of branchWithdraw) withdrawNeeds.set(k, v);
    Object.assign(flags, branchFlags);

    return { ok: true, steps: branchSteps };
  }

  return { ok: false, missingId: itemId };
}

function collectCandidateLeafIngredients(bot, mcData, itemId, depth, maxDepth, seen = new Set(), out = new Set()) {
  if (depth > maxDepth || seen.has(itemId)) return out;
  seen.add(itemId);
  const name = mcData.items[itemId]?.name;
  if (name) out.add(name);
  if (depth === maxDepth) return out;
  const recipes = getAllRecipesForItem(bot, mcData, itemId);
  for (const r of recipes.slice(0, 6)) {
    for (const d of r.delta || []) {
      if (d.count < 0) {
        collectCandidateLeafIngredients(bot, mcData, d.id, depth + 1, maxDepth, seen, out);
      }
    }
  }
  return out;
}

/**
 * 递归依赖合成主入口：
 * - 先在虚拟背包 + 已知共享箱子库存中解析深度 <= 4 的配方依赖树
 * - 若已知共享箱子摘要为空但附近实际存在箱子/木桶，先尝试从附近箱子补充原料再解析
 * - 自底向上依次取出箱子原料、放置工作台并执行每步合成
 */
export async function recursiveCraft(
  bot,
  { item, count = 1, baseState, signal, maxDepth = 4 } = {}
) {
  checkAborted(signal);
  const mcData = minecraftData(bot.version);
  const itemName = String(item || '').replace(/^minecraft:/, '').trim().toLowerCase();
  const targetDef = mcData.itemsByName[itemName];
  if (!targetDef) {
    return { ok: false, reason: 'unknown_item', item: itemName };
  }

  const qty = Math.max(1, Math.min(64, Number(count) || 1));
  const tableBlockId = bot.registry?.blocksByName?.crafting_table?.id;
  const nearbyTableBlock = tableBlockId
    ? bot.findBlock({ matching: tableBlockId, maxDistance: 24 })
    : null;

  const tryBuildPlan = () => {
    const simBot = buildBotInventoryMap(bot);
    const simChest = buildChestInventoryMap(bot, baseState, mcData);
    const withdrawNeeds = new Map();
    const flags = {
      hasTable: Boolean(nearbyTableBlock),
      needsPlaceTable: false,
    };
    const res = resolvePlanRecursive(
      targetDef.id,
      qty,
      0,
      maxDepth,
      bot,
      mcData,
      simBot,
      simChest,
      withdrawNeeds,
      flags,
      new Set()
    );
    return { res, withdrawNeeds, flags };
  };

  let { res, withdrawNeeds, flags } = tryBuildPlan();

  // 缺料时补查从未同步或库存已过期的箱子，再用更新后的库存重算。
  if (!res.ok && isSharedChestsEnabled(baseState, bot)) {
    const chestIds = ['chest', 'trapped_chest', 'barrel']
      .map((n) => bot.registry?.blocksByName?.[n]?.id)
      .filter((id) => id !== undefined);
    const nearbyChests = chestIds.length > 0
      ? (bot.findBlocks?.({
          matching: block => chestIds.includes(block.type) && !bot.isTempChestPos?.(block.position),
          maxDistance: 24,
          count: 16,
        }) ?? [bot.findBlock?.({
          matching: block => chestIds.includes(block.type) && !bot.isTempChestPos?.(block.position),
          maxDistance: 24,
        })?.position].filter(Boolean))
      : [];
    const hasStaleNearbyChest = () => {
      const knownChests = baseState?.getSharedChests?.() ?? [];
      return nearbyChests.some((cp) => {
        const rec = knownChests.find((c) =>
          (c.x === cp.x && c.y === cp.y && c.z === cp.z) ||
          (c.secondary && c.secondary.x === cp.x && c.secondary.y === cp.y && c.secondary.z === cp.z)
        );
        const synced = rec?.contentSyncedAt;
        const ms = typeof synced === 'number' ? synced : Date.parse(synced);
        return !ms || Date.now() - ms > CHEST_CONTENT_STALE_MS;
      });
    };
    if (hasStaleNearbyChest()) {
      // 优先只看箱子同步精确库存，避免盲取无关原料；若环境不支持直接同步则沿用候选叶原料试探回退
      const syncRes = await syncStaleSharedChestsMacro(bot, {
        baseState,
        maxChests: 4,
        radius: 24,
        staleThresholdMs: CHEST_CONTENT_STALE_MS,
        signal,
      }).catch((err) => {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
        return { ok: false, syncedCount: 0 };
      });
      if (syncRes?.syncedCount > 0) {
        ({ res, withdrawNeeds, flags } = tryBuildPlan());
      }
      if (!res.ok && hasStaleNearbyChest()) {
        const candidateNames = collectCandidateLeafIngredients(bot, mcData, targetDef.id, 0, maxDepth);
        for (const cand of candidateNames) {
          checkAborted(signal);
          const have = bot.inventory.items()
            .filter((i) => i.name === cand)
            .reduce((acc, i) => acc + i.count, 0);
          if (have < 16) {
            try {
              const result = await withdrawMacro(bot, { item: cand, count: 16 - have, radius: 24, baseState, signal });
              // 未取足说明已遍历所有可达箱，后续原料交给更新后的库存计划按需取。
              if (result.withdrawn < 16 - have || !hasStaleNearbyChest()) break;
            } catch (err) {
              if (err.name === 'AbortError') throw err;
            }
          }
        }
        ({ res, withdrawNeeds, flags } = tryBuildPlan());
      }
    }
  }

  if (!res.ok) {
    return { ok: false, reason: 'missing_materials_or_recipe', item: itemName };
  }

  // 1. 从共享箱子批量借取计划所需原料（超过 64 时按 64 分批借取）
  for (const [ingId, needQty] of withdrawNeeds.entries()) {
    checkAborted(signal);
    const ingName = mcData.items[ingId]?.name;
    if (!ingName || needQty <= 0) continue;
    let totalWithdrawn = 0;
    while (totalWithdrawn < needQty) {
      checkAborted(signal);
      const chunk = Math.min(64, needQty - totalWithdrawn);
      const wRes = await withdrawMacro(bot, {
        item: ingName,
        count: chunk,
        radius: 24,
        baseState,
        signal,
      });
      const got = Number(wRes?.withdrawn || 0);
      totalWithdrawn += got;
      if (!wRes?.ok || got <= 0) break;
    }
    if (totalWithdrawn < needQty) {
      return { ok: false, reason: `missing_${ingName}`, item: itemName };
    }
  }

  // 2. 自底向上执行合成步骤，遇到需要工作台的步骤自动查找/走近或放置工作台
  let tableBlock = nearbyTableBlock;
  const executed = [];

  for (const step of res.steps) {
    checkAborted(signal);
    let activeTable = null;
    if (step.requiresTable) {
      const tableTooFar =
        !tableBlock ||
        !tableBlock.position ||
        (bot.entity?.position && bot.entity.position.distanceTo(tableBlock.position) > 4.2) ||
        (bot.world?.raycast && !canDirectlySeeBlock(bot, tableBlock));
      if (tableTooFar) {
        tableBlock = await ensureCraftingTable(bot, mcData, signal);
      }
      if (!tableBlock) {
        return { ok: false, reason: 'no_crafting_table', item: itemName };
      }
      activeTable = tableBlock;
    }

    // 在实际执行前用真实背包再确认一次对应配方是否可用
    const itemId = step.itemId;
    let liveRecipe = step.recipe;
    if (typeof bot.recipesFor === 'function') {
      const valid = bot.recipesFor(itemId, null, step.count, activeTable);
      if (valid.length > 0) {
        const matched = valid.find(
          (r) =>
            JSON.stringify(r.inShape || null) === JSON.stringify(step.recipe?.inShape || null) &&
            JSON.stringify(r.ingredients || null) === JSON.stringify(step.recipe?.ingredients || null)
        );
        liveRecipe = matched || valid[0];
      }
    }

    try {
      await bot.craft(liveRecipe, step.batches, activeTable);
      executed.push(`${step.itemName}x${step.count}`);
      console.log(`[RecursiveCraft] 合成中间/目标产物: ${step.itemName} x${step.count}`);
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      return { ok: false, reason: err.message, item: itemName };
    }
  }

  return {
    ok: true,
    item: itemName,
    count: qty,
    steps: executed,
  };
}
