// 分数是继续执行的权重，不是随机取消概率。跟随与护卫同为 0.8，自由游玩为 0.85（严格 >0.8 可平滑切入，更贴近陪伴）；玩家新指令可直接打断跟随或自由游玩。
export const MAX_PLAN_STEPS = 5;
export const FREE_PLAY_WEIGHT = 0.85;

export function reviewWeight(action, source) {
  if (action === 'free_play') return FREE_PLAY_WEIGHT;
  if (action === 'follow' || action === 'guard' || action === 'defend') return 0.8;
  return source === 'player' ? 0.6 : 0;
}

export function canReplace(decision, weight) {
  if (weight === null || decision.fallback) return false;
  const primary = decision.steps?.[0]?.action || decision.action;
  const score = Number.isFinite(decision.priority)
    ? decision.priority
    : (primary === 'free_play' ? FREE_PLAY_WEIGHT : null);
  return decision.planMode === 'replace' && Number.isFinite(score) && score > weight && score <= 1;
}

const activities = {
  fish: '钓几条鱼', farm: '收一收熟透的庄稼', mine: '采点材料', craft: '做点东西',
  store: '收拾一下箱子', smelt: '看看炉子', breed: '喂喂小动物', torch: '补几盏火把',
  withdraw: '去箱子里拿点材料', flatten: '去整整地', sleep: '先去睡一觉', flee: '先去安全的地方',
  nether_prepare: '准备下界装备', fly_to: '飞过去看看', fly_stop: '先降落', look_at_scene: '仔细看看周围',
  sethome: '记住咱们的家', mark_landmark: '记个路标', give_wand: '给你拿根权杖',
  home: '回家看看', back: '回刚才的地方', follow: '跟着你一起走', defend: '帮忙打怪',
  give: '送点东西给你', tpa: '去找你', goto: '去那边看看', gift_food: '去送点好吃的',
  free_play: '自由探索玩一会儿',
};

// 主脑可以按现场情况写一句话。只在交接确认后使用，避免和普通巡检的 say 重复播报。
export function switchNotice(previous, decision, first) {
  const line = decision.switchSay?.trim();
  if (line && !line.startsWith('/')) return line;
  const before = { follow: '先不跟着你跑啦', guard: '护卫先歇一小会儿', defend: '护卫先歇一小会儿',
    fish: '鱼竿先收一收', mine: '镐子先放一放', tree: '斧头先放一放', farm: '田里先忙到这儿',
    free_play: '自由游玩先告一段落' };
  const next = activities[first.action] || decision.goal || '去忙点别的';
  return (before[previous] || '手头的事先放一放') + '，我想' + next + '喵～';
}
