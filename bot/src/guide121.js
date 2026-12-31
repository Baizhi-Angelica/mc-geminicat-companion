/**
 * Minecraft 1.8 ~ 1.21.11 老玩家（1.7.10 回归）新玩法 & 可合成赠送道具向导库
 * 让猫猫按当前发育阶段自然科普新版机制，并判断背包+共享箱子材料够不够直接帮玩家合成好递过去！
 */

export const GUIDE_1_21_ITEMS = [
  {
    id: 'bundle',
    stage: 'early',
    craftableItem: 'bundle',
    nameZh: '收纳袋 (Bundle)',
    ingredients: { leather: 1, string: 1 },
    tip: '1.21.2+ 新版收纳袋只要 1 皮革 + 1 线就能做，可以把一堆不同种类的零碎物品塞进 1 个格子里，下矿超省空间！',
  },
  {
    id: 'shield',
    stage: 'early',
    craftableItem: 'shield',
    nameZh: '盾牌 (Shield)',
    ingredients: { iron_ingot: 1, planks: 6 },
    tip: '盾牌（6 木板 + 1 铁锭）放副手右键能完美格挡苦力怕爆炸和骷髅冷箭，夜晚探索保命神器！',
  },
  {
    id: 'barrel',
    stage: 'early',
    craftableItem: 'barrel',
    nameZh: '木桶 (Barrel)',
    ingredients: { planks: 9 },
    tip: '1.14 新版木桶容量和单箱子一样，但头顶紧贴方块也能直接打开，堆墙角收纳超顺手！',
  },
  {
    id: 'composter',
    stage: 'early',
    craftableItem: 'composter',
    nameZh: '堆肥桶 (Composter)',
    ingredients: { planks: 6 },
    tip: '用木台阶合个堆肥桶，多余的小麦种子和树叶扔进去就能白嫖骨粉，种田催熟超省事！',
  },
  {
    id: 'fletching_table',
    stage: 'early',
    craftableItem: 'fletching_table',
    nameZh: '制箭台 (Fletching Table)',
    ingredients: { planks: 4, flint: 2 },
    tip: '4 木板 + 2 燧石就能合制箭台，放村民旁边就能转职制箭师，拿木棍换绿宝石堪称刷绿宝石神器！',
  },
  {
    id: 'campfire',
    stage: 'early',
    craftableItem: 'campfire',
    nameZh: '营火 (Campfire)',
    ingredients: { stick: 3, coal: 1, log: 3 },
    tip: '营火不用燃料也能同时烤 4 块肉，还能放蜂巢下面无伤采蜂蜜，摆在基地门口氛围感拉满~',
  },
  {
    id: 'lantern',
    stage: 'early',
    craftableItem: 'lantern',
    nameZh: '灯笼 (Lantern)',
    ingredients: { iron_ingot: 1, coal: 1, stick: 1 },
    tip: '1.14 新版灯笼（8 铁粒 + 火把）能挂在天花板或放桌上，亮度比火把还高一格，装饰小屋超温馨！',
  },
  {
    id: 'stonecutter',
    stage: 'early',
    craftableItem: 'stonecutter',
    nameZh: '切石机 (Stonecutter)',
    ingredients: { iron_ingot: 1, stone: 3 },
    tip: '1 铁锭 + 3 石头做的切石机能 1:1 切各种石楼梯，比工作台省一半石头，盖房子必备！',
  },
  {
    id: 'smoker_blast',
    stage: 'early',
    craftableItem: 'smoker',
    nameZh: '烟熏炉 (Smoker)',
    ingredients: { cobblestone: 8, log: 4 },
    tip: '用 4 原木包着熔炉做烟熏炉烤肉翻倍快，5 铁锭+3 平滑石头做高炉烧矿翻倍快！',
  },
  {
    id: 'smithing_table',
    stage: 'mid',
    craftableItem: 'smithing_table',
    nameZh: '锻造台 (Smithing Table)',
    ingredients: { planks: 4, iron_ingot: 2 },
    tip: '4 木板 + 2 铁锭合的锻造台既能给村民转工具匠，后期还能把钻石套升级成下界合金套和镶盔甲纹饰！',
  },
  {
    id: 'grindstone',
    stage: 'mid',
    craftableItem: 'grindstone',
    nameZh: '砂轮 (Grindstone)',
    ingredients: { planks: 2, stick: 2, stone: 3 },
    tip: '砂轮能把不需要的附魔洗掉返还经验，还能给武器匠村民当工作方块，刷掉诅咒外的垃圾附魔超实用！',
  },
  {
    id: 'blast_furnace',
    stage: 'mid',
    craftableItem: 'blast_furnace',
    nameZh: '高炉 (Blast Furnace)',
    ingredients: { iron_ingot: 5, smooth_stone: 3, cobblestone: 8 },
    tip: '高炉烧粗铁、粗金、粗铜速度是普通熔炉的两倍，还能让村民变成盔甲匠换钻石甲！',
  },
  {
    id: 'lightning_rod',
    stage: 'mid',
    craftableItem: 'lightning_rod',
    nameZh: '避雷针 (Lightning Rod)',
    ingredients: { copper_ingot: 3 },
    tip: '挖到的铜锭别放着吃灰！3 个铜锭做根避雷针插房顶，雷雨天再也不怕木头房子被劈着火啦~',
  },
  {
    id: 'brush_wolf_armor',
    stage: 'mid',
    craftableItem: 'brush',
    nameZh: '考古刷 & 狼铠 (Brush & Wolf Armor)',
    ingredients: { feather: 1, copper_ingot: 1, stick: 1 },
    tip: '羽毛+铜锭+木棍做把刷子，在热带草原刷犰狳掉鳞甲就能给狗狗做超厚实的狼铠，还能刷可疑沙子考古！',
  },
  {
    id: 'spyglass',
    stage: 'mid',
    craftableItem: 'spyglass',
    nameZh: '望远镜 (Spyglass)',
    ingredients: { amethyst_shard: 1, copper_ingot: 2 },
    tip: '地下遇到紫色晶洞敲紫水晶+2 铜锭就能做望远镜，爬高处找村庄和地形超好玩！',
  },
  {
    id: 'crafter',
    stage: 'mid',
    craftableItem: 'crafter',
    nameZh: '自动合成器 (Crafter)',
    ingredients: { iron_ingot: 5, redstone: 3, cobblestone: 7, planks: 4 },
    tip: '1.21 最强红石新方块自动合成器（Crafter）！给红石脉冲就能全自动合面包、合矿块，回基地可以一起搭个小机器~',
  },
  {
    id: 'trial_chambers',
    stage: 'late',
    craftableItem: null,
    nameZh: '试炼密室 & 重锤 (Trial Chambers & Mace)',
    ingredients: null,
    tip: '跟制图师村民换「试炼密室地图」能找到大型铜砖地下城，打旋风人拿风弹，开宝库出沉重核心能做从高空一击秒怪的重锤！',
  },
  {
    id: 'pale_garden',
    stage: 'late',
    craftableItem: null,
    nameZh: '苍白花园 & 嘎枝 (Pale Garden)',
    ingredients: null,
    tip: '新版森林里可能碰到黑白灰的「苍白花园」，夜晚会出现盯着就不动、背过身就追你的「嘎枝」，挖掉苍白树里的嘎枝之心能收树脂块！',
  },
  {
    id: 'happy_ghast',
    stage: 'late',
    craftableItem: null,
    nameZh: '快乐恶魂 (Happy Ghast)',
    ingredients: null,
    tip: '下界灵魂沙峡谷能捡到「干涸恶魂」，带回主世界泡水养大再戴上挽具，就能骑着它带人一起高空飞行建房子啦！',
  },
];

function countResource(pool, key) {
  if (key === 'planks') {
    return Object.entries(pool).reduce(
      (sum, [k, v]) => sum + (k.endsWith('_planks') ? v : k.endsWith('_log') ? v * 4 : 0),
      0
    );
  }
  if (key === 'log') {
    return Object.entries(pool).reduce((sum, [k, v]) => sum + (k.endsWith('_log') ? v : 0), 0);
  }
  if (key === 'coal') {
    return (pool.coal || 0) + (pool.charcoal || 0);
  }
  if (key === 'stick') {
    return (pool.stick || 0) + Math.floor(countResource(pool, 'planks') / 2) * 4;
  }
  return pool[key] || 0;
}

function canCraftFromPool(entry, pool) {
  if (!entry.craftableItem || !entry.ingredients) return false;
  for (const [ing, qty] of Object.entries(entry.ingredients)) {
    if (countResource(pool, ing) < qty) return false;
  }
  return true;
}

/**
 * 结合 Bot 背包 + 共享箱子材料 + 已科普记录，挑选最贴合当下阶段的 3~4 条 1.8~1.21.11 新玩法/可现场合成赠送的道具
 */
export function selectRelevant121Suggestions({ botInv = {}, chestInv = {}, introducedIds = [] } = {}) {
  const pool = { ...botInv };
  for (const [k, v] of Object.entries(chestInv)) {
    pool[k] = (pool[k] || 0) + v;
  }

  const hasIron = (pool.iron_ingot || 0) > 0 || (pool.raw_iron || 0) > 0 || Object.keys(pool).some((k) => k.startsWith('iron_'));
  const hasDiamond = (pool.diamond || 0) > 0 || Object.keys(pool).some((k) => k.startsWith('diamond_'));
  const introducedSet = new Set(introducedIds);

  const allowedStages = new Set(['early']);
  if (hasIron) allowedStages.add('mid');
  if (hasDiamond) allowedStages.add('late');

  const fresh = GUIDE_1_21_ITEMS
    .filter((item) => allowedStages.has(item.stage) && !introducedSet.has(item.id))
    .map((item) => ({
      id: item.id,
      name: item.nameZh,
      craftableItem: item.craftableItem,
      canCraftNow: canCraftFromPool(item, pool),
      tip: item.tip,
    }));

  // 优先推荐现在手头/共享箱子有材料就能立刻合成送给玩家的道具！
  fresh.sort((a, b) => Number(b.canCraftNow) - Number(a.canCraftNow));
  return fresh.slice(0, 4);
}
