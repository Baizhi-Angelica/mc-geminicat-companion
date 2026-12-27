// 只使用调用方已经筛过视线、可达性和距离的实体，不增加世界查询。
const HOSTILES = new Set([
  'creeper', 'zombie', 'skeleton', 'spider', 'cave_spider', 'enderman', 'witch',
  'drowned', 'husk', 'stray', 'bogged', 'breeze', 'pillager', 'vindicator',
  'ravager', 'phantom', 'warden', 'blaze', 'ghast', 'hoglin', 'piglin_brute',
]);

function numeric(value, fallback) {
  if (value == null || typeof value === 'object' || String(value).trim() === '') return fallback;
  const result = Number(value);
  return Number.isNaN(result) ? fallback : result;
}

export function scoreThreat(snapshot) {
  const hp = numeric(snapshot?.hp, 20);
  let hostiles = 0, close = 0, creeperBonus = 0;
  for (const entity of Array.isArray(snapshot?.nearby) ? snapshot.nearby : []) {
    const type = String(entity?.type ?? '').toLowerCase();
    const dist = numeric(entity?.dist, 99);
    if (!HOSTILES.has(type) || dist > 12) continue;
    hostiles++;
    if (dist <= 5) close++;
    if (type === 'creeper' && dist <= 6) creeperBonus += 1.5;
  }
  if (hp >= 16 && !hostiles) return { score: 0, hostiles, fast_path: true };
  // 保持原评分顺序。二进制浮点恰好落在半分时沿用 Python 的取偶舍入。
  const score = Math.min(5, Math.max(0, (20 - hp) * 0.25 + hostiles * 1.1 + close * 0.6 + creeperBonus));
  const rounded = score * 8 % 2 === 1 && Math.floor(score * 100) % 2 === 0
    ? Math.floor(score * 100) / 100 : Number(score.toFixed(2));
  return { score: rounded, hostiles };
}
