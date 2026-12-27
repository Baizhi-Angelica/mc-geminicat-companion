// 5 级敌对危险等级分类（与 tacticalCombat.js 共用，保证评分与战术优先级一致）：
// Tier 5 (boss): 首领/史诗级
// Tier 4 (extreme): 极危高爆发/重装近战/召唤系
// Tier 3 (high): 高危特效/强远程/毒/凋零/击飞
// Tier 2 (medium): 常规敌对与标准中立激怒
// Tier 1 (low): 低危骚扰/轻中立激怒
export const THREAT_TIER_LABELS = Object.freeze({
  1: 'low',
  2: 'medium',
  3: 'high',
  4: 'extreme',
  5: 'boss',
});

export const THREAT_TIERS = Object.freeze({
  // Tier 5: 首领级
  warden: 5,
  wither: 5,
  ender_dragon: 5,
  elder_guardian: 5,
  // Tier 4: 极危高伤/重装/爆炸/召唤
  piglin_brute: 4,
  ravager: 4,
  iron_golem: 4,
  evoker: 4,
  vindicator: 4,
  ghast: 4,
  vex: 4,
  // Tier 3: 高危特效/远程/强击退
  creeper: 3,
  witch: 3,
  wither_skeleton: 3,
  blaze: 3,
  breeze: 3,
  shulker: 3,
  hoglin: 3,
  zoglin: 3,
  guardian: 3,
  illusioner: 3,
  pillager: 3,
  cave_spider: 3,
  enderman: 3,
  giant: 3,
  // Tier 2: 常规威胁
  skeleton: 2,
  stray: 2,
  bogged: 2,
  parched: 2,
  drowned: 2,
  spider: 2,
  phantom: 2,
  zombie: 2,
  zombie_villager: 2,
  husk: 2,
  piglin: 2,
  zombified_piglin: 2,
  polar_bear: 2,
  magma_cube: 2,
  creaking: 2,
  camel_husk: 2,
  zombie_nautilus: 2,
  zombie_horse: 2,
  // Tier 1: 低危骚扰
  slime: 1,
  silverfish: 1,
  endermite: 1,
  wolf: 1,
  bee: 1,
  llama: 1,
  trader_llama: 1,
  panda: 1,
  goat: 1,
  dolphin: 1,
});

export function getThreatTier(name, { swelling = false, danger = false } = {}) {
  const key = String(name ?? '').toLowerCase();
  let tier = THREAT_TIERS[key] ?? 2;
  if (key === 'creeper' && (swelling || danger)) tier = 4;
  return { tier, label: THREAT_TIER_LABELS[tier] || 'medium' };
}

// 只使用调用方已经筛过视线、可达性和距离的实体，不增加世界查询。
const HOSTILES = new Set(Object.keys(THREAT_TIERS));

function numeric(value, fallback) {
  if (value == null || typeof value === 'object' || String(value).trim() === '') return fallback;
  const result = Number(value);
  return Number.isNaN(result) ? fallback : result;
}

export function scoreThreat(snapshot) {
  const hp = numeric(snapshot?.hp, 20);
  let hostiles = 0, close = 0, creeperBonus = 0, tierBonus = 0;
  for (const entity of Array.isArray(snapshot?.nearby) ? snapshot.nearby : []) {
    const type = String(entity?.type ?? '').toLowerCase();
    const dist = numeric(entity?.dist, 99);
    if (!HOSTILES.has(type) || dist > 12) continue;
    hostiles++;
    if (dist <= 5) close++;
    if (type === 'creeper' && dist <= 6) {
      creeperBonus += 1.5;
    } else {
      const { tier } = getThreatTier(type);
      if (tier >= 5) tierBonus += 2.5;
      else if (tier === 4) tierBonus += 1.2;
    }
  }
  if (hp >= 16 && !hostiles) return { score: 0, hostiles, fast_path: true };
  // 保持原评分顺序。二进制浮点恰好落在半分时沿用 Python 的取偶舍入。
  const score = Math.min(5, Math.max(0, (20 - hp) * 0.25 + hostiles * 1.1 + close * 0.6 + creeperBonus + tierBonus));
  const rounded = score * 8 % 2 === 1 && Math.floor(score * 100) % 2 === 0
    ? Math.floor(score * 100) / 100 : Number(score.toFixed(2));
  return { score: rounded, hostiles };
}
