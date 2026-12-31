/**
 * 递归依赖合成解析器（深度 <= 4）：
 * 基于 minecraft-data / bot.recipesAll 自动拆解木板、木棍、工作台、熔炉、台阶、工具、收纳袋、盾牌等合成树，
 * 优先复用背包库存并从附近共享箱子借取缺失原料，按自底向上顺序合成并按需自动放置工作台。
 * - 支持全变体评估（不截断营火/烟熏炉 44 种配方、画 16 种配方）并优先零取箱的背包现有木种
 * - 支持单木种不可行时自动混合木种/石材/煤炭标签合成（如深色橡木+金合欢混拼木桶/箱子/堆肥桶）
 * - 支持取箱失败时排除不可达材料自动重规划，并合并相邻重复步骤后经 safeCraft 同步执行
 */
import minecraftData from 'minecraft-data';
import { CHEST_CONTENT_STALE_MS, chestSyncTime, sharedContainerIds } from './baseState.js';
import { withdrawMacro, syncStaleSharedChestsMacro, ensureCraftingTable, isSharedChestsEnabled, canDirectlySeeBlock } from './macros.js';
import { safeCraft, buildMixableRecipeTemplates, instantiateMixedRecipe, findCraftableRecipe } from './safeCraft.js';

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

function buildChestInventoryMap(bot, baseState, mcData, excludedChestIds = null) {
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
    if (excludedChestIds?.has(def.id)) continue;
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

function estimateOneHopSupply(bot, mcData, itemId, simBot, simChest) {
  const directBot = simBot.get(itemId) || 0;
  const directChest = simChest.get(itemId) || 0;
  if (directBot > 0 || directChest > 0) {
    return { botScore: directBot * 6, chestScore: directChest * 2 };
  }
  // 向下看 1~2 层原材料（如 acacia_log -> acacia_planks -> acacia_slab），让背包已有木种优先排在前面
  const subRecipes = getAllRecipesForItem(bot, mcData, itemId);
  let bestBot = 0;
  let bestChest = 0;
  for (const sr of subRecipes) {
    let minBot = Infinity;
    let minChest = Infinity;
    let hasNeg = false;
    for (const d of sr.delta || []) {
      if (d.count >= 0) continue;
      hasNeg = true;
      const b = simBot.get(d.id) || 0;
      const c = simChest.get(d.id) || 0;
      minBot = Math.min(minBot, b);
      minChest = Math.min(minChest, b + c);
    }
    if (hasNeg) {
      if (minBot > 0) bestBot = Math.max(bestBot, minBot * 3);
      else if (minChest > 0) bestChest = Math.max(bestChest, minChest);
    }
  }
  return { botScore: bestBot, chestScore: bestChest };
}

function scoreRecipe(recipe, bot, mcData, simBot, simChest, hasTable) {
  let score = 0;
  if (recipe.requiresTable && !hasTable) score -= 5;
  for (const d of recipe.delta || []) {
    if (d.count >= 0) continue;
    const need = -d.count;
    const inBot = simBot.get(d.id) || 0;
    const inChest = simChest.get(d.id) || 0;
    if (inBot > 0 || inChest > 0) {
      score += Math.min(need, inBot) * 8 + Math.min(need, inChest) * 2;
    } else {
      const hop = estimateOneHopSupply(bot, mcData, d.id, simBot, simChest);
      if (hop.botScore > 0 || hop.chestScore > 0) {
        score += Math.min(need * 4, hop.botScore) + Math.min(need, hop.chestScore);
      } else {
        score -= 2;
      }
    }
  }
  return score;
}

function sumWithdrawMap(withdrawMap) {
  let total = 0;
  for (const qty of withdrawMap.values()) total += qty;
  return total;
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
    (a, b) =>
      scoreRecipe(b, bot, mcData, simBot, simChest, flags.hasTable) -
      scoreRecipe(a, bot, mcData, simBot, simChest, flags.hasTable)
  );

  const nextVisited = new Set(visited);
  nextVisited.add(itemId);
  const tableItemId = mcData.itemsByName.crafting_table?.id;
  const baseWithdrawTotal = sumWithdrawMap(withdrawNeeds);

  // 顶层与多变体节点评估所有可行分支（MC 1.21.11 单物品最多 44 个配方，耗时 <1ms），
  // 优先零取箱（直接用背包现有木种/材料）与最少步骤方案，不再截断到前 14 个导致漏掉橡木/金合欢/白羊毛！
  let bestCandidate = null;
  const maxTry = depth === 0 ? ranked.length : Math.min(ranked.length, 24);

  for (const recipe of ranked.slice(0, maxTry)) {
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

    const addedWithdraw = sumWithdrawMap(branchWithdraw) - baseWithdrawTotal;
    const cost = addedWithdraw * 100 + branchSteps.length * 5 + (branchFlags.needsPlaceTable && !flags.needsPlaceTable ? 20 : 0);

    if (!bestCandidate || cost < bestCandidate.cost) {
      bestCandidate = {
        cost,
        addedWithdraw,
        branchBot,
        branchChest,
        branchWithdraw,
        branchFlags,
        branchSteps,
      };
    }

    // 背包零取箱且只需 1~2 步的最优解直接早停，避免多余分支比较
    if (addedWithdraw === 0 && !branchFlags.needsPlaceTable && branchSteps.length <= 2) {
      break;
    }
    // 非顶层若已找到零取箱方案，直接早停保持递归轻快
    if (depth > 0 && addedWithdraw === 0) {
      break;
    }
  }

  if (!bestCandidate) {
    return { ok: false, missingId: itemId };
  }

  simBot.clear();
  for (const [k, v] of bestCandidate.branchBot) simBot.set(k, v);
  simChest.clear();
  for (const [k, v] of bestCandidate.branchChest) simChest.set(k, v);
  withdrawNeeds.clear();
  for (const [k, v] of bestCandidate.branchWithdraw) withdrawNeeds.set(k, v);
  Object.assign(flags, bestCandidate.branchFlags);

  return { ok: true, steps: bestCandidate.branchSteps };
}

/**
 * 混合变体回退规划：
 * 当单木种/单石材方案不可行（例如背包+箱子有 1 深色橡木 + 2 金合欢，或 4 橡木板 + 4 金合欢板，或圆石+深板岩圆石混搭）时，
 * 自动按原版允许混拼的标签模板把可用原木转木板、木板转木台阶，再生成具体的多批混合合成步骤。
 */
function resolveMixedVariantPlan(itemId, qty, bot, mcData, simBot, simChest, withdrawNeeds, flags) {
  const allRecipes = getAllRecipesForItem(bot, mcData, itemId);
  const templates = buildMixableRecipeTemplates(allRecipes, mcData);
  if (!templates.length) return { ok: false };

  const takeFromPool = (poolBot, poolChest, wNeeds, id, amount) => {
    let rem = amount;
    const hb = poolBot.get(id) || 0;
    if (hb > 0) {
      const use = Math.min(hb, rem);
      poolBot.set(id, hb - use);
      rem -= use;
    }
    if (rem > 0) {
      const hc = poolChest.get(id) || 0;
      const use = Math.min(hc, rem);
      if (use > 0) {
        poolChest.set(id, hc - use);
        wNeeds.set(id, (wNeeds.get(id) || 0) + use);
        rem -= use;
      }
    }
    return amount - rem;
  };

  const countIds = (poolBot, poolChest, ids) => {
    let total = 0;
    for (const id of ids) total += (poolBot.get(id) || 0) + (poolChest.get(id) || 0);
    return total;
  };

  // 将可用的任意原木/菌柄先转成木板（优先消耗背包，其次箱子），直到满足 planksNeed
  const ensureMixedPlanksInPool = (poolBot, poolChest, wNeeds, steps, plankIds, planksNeed) => {
    let have = countIds(poolBot, poolChest, plankIds);
    if (have >= planksNeed) return true;

    const plankSet = new Set(plankIds);
    // 收集所有能合成这些木板的单原料配方（原木 -> 4 木板等），优先背包里已有的原木
    const candidates = [];
    for (const pid of plankIds) {
      for (const r of getAllRecipesForItem(bot, mcData, pid)) {
        if (r.requiresTable) continue;
        const neg = (r.delta || []).filter((d) => d.count < 0);
        if (neg.length !== 1 || neg[0].count !== -1) continue;
        const logId = neg[0].id;
        if (plankSet.has(logId)) continue;
        const bQty = poolBot.get(logId) || 0;
        const cQty = poolChest.get(logId) || 0;
        if (bQty + cQty <= 0) continue;
        candidates.push({ pid, recipe: r, logId, outCount: Math.max(1, r.result?.count || 4), bQty, cQty });
      }
    }
    candidates.sort((a, b) => (b.bQty > 0) - (a.bQty > 0) || (b.bQty + b.cQty) - (a.bQty + a.cQty));

    for (const cand of candidates) {
      if (have >= planksNeed) break;
      const availLogs = (poolBot.get(cand.logId) || 0) + (poolChest.get(cand.logId) || 0);
      if (availLogs <= 0) continue;
      const batches = Math.min(availLogs, Math.ceil((planksNeed - have) / cand.outCount));
      if (batches <= 0) continue;
      takeFromPool(poolBot, poolChest, wNeeds, cand.logId, batches);
      const produced = batches * cand.outCount;
      poolBot.set(cand.pid, (poolBot.get(cand.pid) || 0) + produced);
      steps.push({
        itemId: cand.pid,
        itemName: mcData.items[cand.pid]?.name || String(cand.pid),
        batches,
        count: produced,
        recipe: cand.recipe,
        requiresTable: false,
      });
      have += produced;
    }
    return have >= planksNeed;
  };

  // 将可用的木板（按同木种 >= 3）合成木台阶，直到满足 slabsNeed
  const ensureMixedSlabsInPool = (poolBot, poolChest, wNeeds, steps, slabIds, slabsNeed, allPlankIds) => {
    let have = countIds(poolBot, poolChest, slabIds);
    if (have >= slabsNeed) return true;

    // 找出每一种木台阶对应的木板配方（3 同种木板 -> 6 木台阶）
    const slabRecipes = [];
    for (const sid of slabIds) {
      for (const r of getAllRecipesForItem(bot, mcData, sid)) {
        const neg = (r.delta || []).filter((d) => d.count < 0);
        if (neg.length !== 1 || neg[0].count !== -3) continue;
        const pid = neg[0].id;
        slabRecipes.push({ sid, pid, recipe: r, outCount: Math.max(1, r.result?.count || 6) });
      }
    }

    // 若现有单木种木板都不足 3，先把有原木的木种转出木板
    const needBatchesTotal = Math.ceil((slabsNeed - have) / 6);
    if (allPlankIds.length > 0) {
      const currentTotalPlanks = countIds(poolBot, poolChest, allPlankIds);
      ensureMixedPlanksInPool(poolBot, poolChest, wNeeds, steps, allPlankIds, currentTotalPlanks + needBatchesTotal * 3);
    }

    // 按当前单种木板余量降序合成台阶
    slabRecipes.sort((a, b) => {
      const avA = (poolBot.get(a.pid) || 0) + (poolChest.get(a.pid) || 0);
      const avB = (poolBot.get(b.pid) || 0) + (poolChest.get(b.pid) || 0);
      return avB - avA;
    });

    for (const sr of slabRecipes) {
      if (have >= slabsNeed) break;
      const availPlanks = (poolBot.get(sr.pid) || 0) + (poolChest.get(sr.pid) || 0);
      const maxBatches = Math.floor(availPlanks / 3);
      if (maxBatches <= 0) continue;
      const batches = Math.min(maxBatches, Math.ceil((slabsNeed - have) / sr.outCount));
      takeFromPool(poolBot, poolChest, wNeeds, sr.pid, batches * 3);
      const produced = batches * sr.outCount;
      poolBot.set(sr.sid, (poolBot.get(sr.sid) || 0) + produced);
      steps.push({
        itemId: sr.sid,
        itemName: mcData.items[sr.sid]?.name || String(sr.sid),
        batches,
        count: produced,
        recipe: sr.recipe,
        requiresTable: Boolean(sr.recipe.requiresTable),
      });
      have += produced;
    }
    return have >= slabsNeed;
  };

  for (const tpl of templates) {
    const outCount = Math.max(1, tpl.result?.count || 1);
    const totalBatches = Math.ceil(qty / outCount);
    const poolBot = new Map(simBot);
    const poolChest = new Map(simChest);
    const wNeeds = new Map(withdrawNeeds);
    const branchFlags = { ...flags };
    const steps = [];

    const allSlots = tpl.kind === 'shaped'
      ? tpl.cellSets.flat().filter((s) => s.length > 0)
      : tpl.slotSets.filter((s) => s.length > 0);

    // 统计每组允许集合在 totalBatches 下所需的总槽位数
    const plankSlots = allSlots.filter((s) => s.length > 1 && mcData.items[s[0]]?.name?.endsWith('_planks'));
    const slabSlots = allSlots.filter((s) => s.length > 1 && mcData.items[s[0]]?.name?.endsWith('_slab'));
    const plankIds = plankSlots.length
      ? plankSlots[0]
      : mcData.itemsArray.filter((it) => it.name.endsWith('_planks')).map((it) => it.id);

    // 如需工作台且当前无工作台，先尝试手搓 1 个工作台
    if (tpl.requiresTable && !branchFlags.hasTable) {
      const tableId = mcData.itemsByName.crafting_table?.id;
      if (!tableId) continue;
      const haveTable = (poolBot.get(tableId) || 0) + (poolChest.get(tableId) || 0);
      if (haveTable > 0) {
        takeFromPool(poolBot, poolChest, wNeeds, tableId, 1);
        branchFlags.hasTable = true;
        branchFlags.needsPlaceTable = true;
      } else {
        if (!ensureMixedPlanksInPool(poolBot, poolChest, wNeeds, steps, plankIds, 4)) continue;
        const combinedForTable = new Map(poolBot);
        for (const [k, v] of poolChest) combinedForTable.set(k, (combinedForTable.get(k) || 0) + v);
        const tableTpls = buildMixableRecipeTemplates(getAllRecipesForItem(bot, mcData, tableId), mcData);
        const tableInst = instantiateMixedRecipe(tableTpls, combinedForTable, { hasTable: false, minResultCount: 1 });
        if (!tableInst) continue;
        for (const d of tableInst.recipe.delta) {
          if (d.count < 0) takeFromPool(poolBot, poolChest, wNeeds, d.id, -d.count);
        }
        steps.push({
          itemId: tableId,
          itemName: 'crafting_table',
          batches: 1,
          count: 1,
          recipe: tableInst.recipe,
          requiresTable: false,
        });
        branchFlags.hasTable = true;
        branchFlags.needsPlaceTable = true;
      }
    }

    // 1. 先准备木台阶（台阶需要同种 3 木板，先合台阶再补剩余散木板最省料）
    if (slabSlots.length > 0) {
      const slabsNeed = slabSlots.length * totalBatches;
      if (!ensureMixedSlabsInPool(poolBot, poolChest, wNeeds, steps, slabSlots[0], slabsNeed, plankIds)) {
        continue;
      }
    }
    // 2. 再确保木板总数足够
    if (plankSlots.length > 0) {
      const planksNeed = plankSlots.length * totalBatches;
      if (!ensureMixedPlanksInPool(poolBot, poolChest, wNeeds, steps, plankSlots[0], planksNeed)) {
        continue;
      }
    }

    // 2.5 若模板同时包含固定中间原料（如烟熏炉的 furnace、砂轮的 stone_slab/stick、讲台的 bookshelf），递归补齐
    const fixedNeedCounts = new Map();
    for (const allowed of allSlots) {
      if (allowed.length === 1) {
        const fid = allowed[0];
        fixedNeedCounts.set(fid, (fixedNeedCounts.get(fid) || 0) + totalBatches);
      }
    }
    let fixedOk = true;
    for (const [fid, fNeed] of fixedNeedCounts.entries()) {
      const haveFixed = (poolBot.get(fid) || 0) + (poolChest.get(fid) || 0);
      if (haveFixed >= fNeed) continue;
      const missingFixed = fNeed - haveFixed;
      const sub = resolvePlanRecursive(
        fid,
        missingFixed,
        1,
        4,
        bot,
        mcData,
        poolBot,
        poolChest,
        wNeeds,
        branchFlags,
        new Set([itemId])
      );
      if (!sub.ok) {
        fixedOk = false;
        break;
      }
      steps.push(...sub.steps);
      // resolvePlanRecursive(depth>0) 会消耗掉刚产出的 missingFixed，这里把产出数量补回 poolBot 供后续实例化模板消费
      poolBot.set(fid, (poolBot.get(fid) || 0) + missingFixed);
    }
    if (!fixedOk) continue;

    // 3. 逐批实例化混合配方，确保跨木种/多批全部落袋
    let ok = true;
    for (let b = 0; b < totalBatches; b++) {
      const combined = new Map(poolBot);
      for (const [k, v] of poolChest) combined.set(k, (combined.get(k) || 0) + v);
      const inst = instantiateMixedRecipe([tpl], combined, { hasTable: true, minResultCount: 1 });
      if (!inst) {
        ok = false;
        break;
      }
      for (const d of inst.recipe.delta || []) {
        if (d.count < 0) {
          const took = takeFromPool(poolBot, poolChest, wNeeds, d.id, -d.count);
          if (took < -d.count) {
            ok = false;
            break;
          }
        }
      }
      if (!ok) break;
      steps.push({
        itemId,
        itemName: mcData.items[itemId]?.name || String(itemId),
        batches: 1,
        count: outCount,
        recipe: inst.recipe,
        requiresTable: Boolean(inst.recipe.requiresTable),
      });
    }

    if (!ok) continue;

    simBot.clear();
    for (const [k, v] of poolBot) simBot.set(k, v);
    simChest.clear();
    for (const [k, v] of poolChest) simChest.set(k, v);
    withdrawNeeds.clear();
    for (const [k, v] of wNeeds) withdrawNeeds.set(k, v);
    Object.assign(flags, branchFlags);

    return { ok: true, steps };
  }

  return { ok: false };
}

/** 合并相邻同配方步骤（例如 dark_oak_planks x8 + dark_oak_planks x4 -> dark_oak_planks x12），减少窗口点击与来回同步 */
function coalesceSteps(steps) {
  const out = [];
  for (const step of steps || []) {
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.itemId === step.itemId &&
      prev.requiresTable === step.requiresTable &&
      !prev.recipe?._isMixedVariant &&
      !step.recipe?._isMixedVariant &&
      JSON.stringify(prev.recipe?.inShape || null) === JSON.stringify(step.recipe?.inShape || null) &&
      JSON.stringify(prev.recipe?.ingredients || null) === JSON.stringify(step.recipe?.ingredients || null)
    ) {
      prev.batches += step.batches;
      prev.count += step.count;
    } else {
      out.push({ ...step });
    }
  }
  return out;
}

function collectCandidateLeafIngredients(bot, mcData, itemId, depth, maxDepth, seen = new Set(), out = new Set()) {
  if (depth > maxDepth || seen.has(itemId)) return out;
  seen.add(itemId);
  const name = mcData.items[itemId]?.name;
  if (name) out.add(name);
  if (depth === maxDepth) return out;
  const recipes = getAllRecipesForItem(bot, mcData, itemId);
  for (const r of recipes) {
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
 * - 先在虚拟背包 + 已知共享箱子库存中解析深度 <= 4 的配方依赖树（优先背包零取箱方案）
 * - 单木种无解时自动尝试原版允许混拼的标签混合配方（不同木种/石材/煤炭）
 * - 若从箱子借取某木种原料失败（如对应箱子不可达），自动排除该原料并重规划回退到其他可达变体
 * - 自底向上经 safeCraft 可靠同步执行每步合成
 */
export async function recursiveCraft(
  bot,
  { item, count = 1, baseState, signal, maxDepth = 4, skipChests = null } = {}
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
  const sharedSkipChests = skipChests || new Set();
  const excludedChestIds = new Set();

  const tryBuildPlan = () => {
    const simBot = buildBotInventoryMap(bot);
    const simChest = buildChestInventoryMap(bot, baseState, mcData, excludedChestIds);
    const withdrawNeeds = new Map();
    const flags = {
      hasTable: Boolean(nearbyTableBlock),
      needsPlaceTable: false,
    };
    let res = resolvePlanRecursive(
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
    if (!res.ok) {
      const mixedBot = buildBotInventoryMap(bot);
      const mixedChest = buildChestInventoryMap(bot, baseState, mcData, excludedChestIds);
      const mixedWithdraw = new Map();
      const mixedFlags = {
        hasTable: Boolean(nearbyTableBlock),
        needsPlaceTable: false,
      };
      const mixedRes = resolveMixedVariantPlan(
        targetDef.id,
        qty,
        bot,
        mcData,
        mixedBot,
        mixedChest,
        mixedWithdraw,
        mixedFlags
      );
      if (mixedRes.ok) {
        return { res: mixedRes, withdrawNeeds: mixedWithdraw };
      }
    }
    return { res, withdrawNeeds };
  };

  let { res, withdrawNeeds } = tryBuildPlan();

  // 缺料时补查从未同步或库存已过期的箱子，再用更新后的库存重算。
  if (!res.ok && isSharedChestsEnabled(baseState, bot)) {
    const chestIds = sharedContainerIds(bot);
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
        const ms = chestSyncTime(rec);
        return !ms || Date.now() - ms > CHEST_CONTENT_STALE_MS;
      });
    };
    if (hasStaleNearbyChest()) {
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
        ({ res, withdrawNeeds } = tryBuildPlan());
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
              const result = await withdrawMacro(bot, {
                item: cand,
                count: 16 - have,
                radius: 24,
                baseState,
                signal,
                skipChests: sharedSkipChests,
              });
              if (result.withdrawn < 16 - have || !hasStaleNearbyChest()) break;
            } catch (err) {
              if (err.name === 'AbortError') throw err;
            }
          }
        }
        ({ res, withdrawNeeds } = tryBuildPlan());
      }
    }
  }

  if (!res.ok) {
    return { ok: false, reason: 'missing_materials_or_recipe', item: itemName };
  }

  // 1. 从共享箱子批量借取计划所需原料；若某木种/原料所在箱不可达导致未取足，排除后重规划尝试替代变体（最多 3 轮）
  for (let planAttempt = 0; planAttempt < 3; planAttempt++) {
    let missingIng = null;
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
          skipChests: sharedSkipChests,
        });
        const got = Number(wRes?.withdrawn || 0);
        totalWithdrawn += got;
        if (!wRes?.ok || got <= 0) break;
      }
      if (totalWithdrawn < needQty) {
        missingIng = { ingId, ingName };
        break;
      }
    }
    if (!missingIng) break;
    excludedChestIds.add(missingIng.ingId);
    const replan = tryBuildPlan();
    if (!replan.res.ok) {
      return { ok: false, reason: `missing_${missingIng.ingName}`, item: itemName };
    }
    res = replan.res;
    withdrawNeeds = replan.withdrawNeeds;
  }

  // 2. 合并相邻同配方步骤，自底向上经 safeCraft 可靠同步执行
  const steps = coalesceSteps(res.steps);
  let tableBlock = nearbyTableBlock;
  const executed = [];

  for (const step of steps) {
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

    // 在实际执行前用真实背包再确认一次对应配方是否可用（兼容原生与混合变体配方）
    const itemId = step.itemId;
    let liveRecipe = step.recipe;
    if (!step.recipe?._isMixedVariant && typeof bot.recipesFor === 'function') {
      const valid = bot.recipesFor(itemId, null, step.count, activeTable);
      if (valid.length > 0) {
        const matched = valid.find(
          (r) =>
            JSON.stringify(r.inShape || null) === JSON.stringify(step.recipe?.inShape || null) &&
            JSON.stringify(r.ingredients || null) === JSON.stringify(step.recipe?.ingredients || null)
        );
        liveRecipe = matched || valid[0];
      } else {
        const alt = findCraftableRecipe(bot, mcData, itemId, step.count, activeTable);
        if (alt?.recipe) {
          liveRecipe = alt.recipe;
        }
      }
    }

    try {
      await safeCraft(bot, liveRecipe, step.batches, activeTable);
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
