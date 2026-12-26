// 玩家列表与附近实体分开同步。换区块、重生时列表引用可能短暂缺失或仍指向旧实体。
export function resolvePlayerTarget(bot, requestedName) {
  const requested = String(requestedName || '').trim();
  const wanted = requested === 'YourMainMCName' ? '' : requested.toLowerCase();
  const self = bot.username?.toLowerCase();
  const matches = name => name && name.toLowerCase() !== self && (!wanted || name.toLowerCase() === wanted);
  const live = e => e && e !== bot.entity && e.isValid !== false && e.position;
  // 跟随与战斗会高频查询同一玩家。正常同步时直接命中，缺失时再查别名和附近实体。
  const direct = wanted && bot.players?.[requested];
  const entry = direct && matches(direct.username || requested)
    ? [requested, direct]
    : Object.entries(bot.players ?? {}).find(([key, p]) => p && matches(p.username || key));
  const player = entry?.[1];
  const name = player?.username || entry?.[0] || (wanted ? requested : '');
  const linked = player?.entity;
  let entity = live(linked) && (!linked.username || matches(linked.username)) ? linked : null;
  const hasEntityMap = Boolean(bot.entities && Object.keys(bot.entities).length > 0);
  const linkedStale = Boolean(entity && entity.id != null && hasEntityMap && bot.entities[entity.id] !== entity);
  if (!entity || linkedStale) {
    const fresh = Object.values(bot.entities ?? {}).find(e => {
      if (!live(e) || (e.type && e.type !== 'player')) return false;
      if (player?.uuid && e.uuid === player.uuid) return true;
      return name ? e.username?.toLowerCase() === name.toLowerCase() && matches(e.username) : matches(e.username);
    }) || null;
    entity = fresh || (linkedStale ? null : entity);
  }
  return { name: entity?.username || name, online: Boolean(player || entity), entity };
}

// 模型可能在施工结束前取景，回复时玩家已经走近。只纠正针对玩家本人的定位误报。
export function groundPlayerReply(bot, name, message) {
  if (!name || !/(?:看不到|看不见|没看[到见]|找不到|找不着)(?:你|主人)(?!的|[盖建放拿做穿种说写画带])/.test(message)) return message;
  const entity = resolvePlayerTarget(bot, name).entity;
  if (!entity || !bot.entity?.position || bot.entity.position.distanceTo(entity.position) > 8) return message;
  return '我在这儿，已经找到你啦喵~';
}
