/**
 * 事件驱动的轻度搭话模块（纯本地猫娘口吻模板，不调 LLM）：
 * 监听主人大幅掉血/低血、主人阵亡、下雨/打雷开始、日落与天亮；
 * 具备每类事件独立冷却、概率门控（受 EVENT_CHATTER_SCALE 倍率调节）、
 * 全局 45s 限流，以及与「好危险先撤」/「夜间归巢」的去重防刷屏。
 */

const TEMPLATES = {
  owner_heavy_damage: [
    '哇啊！主人刚才掉好多血，小心身后呀喵！需要我过来帮你挡一下吗？',
    '呜哇好疼的样子！快吃口东西回回血，别硬撑呀主人~',
    '主人注意血量喵！要是扛不住就先拉扯退一步，我随时准备护卫~',
  ],
  owner_death: [
    '摸摸头别难过喵！快输入 /back 传回去捡装备，需要我陪你一起去的话喊我一声就行~',
    '呜呜主人倒下了…别慌，趁物品还没刷没赶紧 /back 回去，我在呢！',
  ],
  thunder_start: [
    '轰隆隆——打雷啦！咱们离高处和树下远一点，或者准备找床睡一觉躲雷暴喵~',
    '哇打雷了，外面好吓人…如果附近有避雷针或小屋就安心多了喵！',
  ],
  rain_start: [
    '淅淅沥沥下雨啦~ 雨天水面好钓鱼，不过视线会变暗一点，小心脚下和苦力怕哦！',
    '下雨了喵~ 听着雨声一起冒险也很有感觉呢，记得别着凉（虽然方块人不会感冒）~',
  ],
  sunset: [
    '太阳快落山啦，天色暗下来外面马上要刷怪咯，记得点亮火把或找床休息喵~',
    '夕阳西下咯~ 趁还没彻底天黑，咱们准备收工或者点亮周围吧！',
  ],
  dawn: [
    '天亮啦喵！新的一天元气满满，今天咱们去探索还是继续扩建基地呀？',
    '太阳升起来咯~ 昨晚平安度过，晒太阳去喽！',
  ],
};

function pickTemplate(key) {
  const list = TEMPLATES[key];
  if (!list || !list.length) return '';
  return list[Math.floor(Math.random() * list.length)];
}

export function attachEventChatter(bot, opts = {}) {
  const {
    ownerUsername = '',
    isEnabled = () => true,
    getScale = () => {
      const raw = Number(process.env.EVENT_CHATTER_SCALE ?? 1.0);
      return Number.isFinite(raw) ? Math.max(0, Math.min(3, raw)) : 1.0;
    },
    isOwnerOnline = () => false,
    isNightStandby = () => false,
    isPausedAtHome = () => false,
    getLastFleeAt = () => 0,
    getOwnerName = () => ownerUsername,
    say = (msg) => bot.chat?.(msg),
  } = opts;

  let stopped = false;
  let lastGlobalChatterAt = 0;
  const lastEventAt = new Map();

  let lastOwnerHp = null;
  let lastOwnerEntityId = null;
  let ownerHealthKey = null;
  let sawFiniteOwnerHealthMeta = false;
  let recentHurtTimes = [];

  let weatherInitialized = Boolean(bot.entity);
  let prevRaining = Boolean(bot.isRaining);
  let prevThunder = (bot.thunderState ?? 0) > 0;

  let timeInitialized = false;
  let prevTod = null;
  let lastSunsetDay = -1;
  let lastDawnDay = -1;

  function resolveOwnerName() {
    const dynamicName = typeof getOwnerName === 'function' ? getOwnerName() : '';
    return (dynamicName || ownerUsername || '').trim();
  }

  function isOwnerEntity(entity) {
    if (!entity || entity === bot.entity) return false;
    if (entity.type !== 'player' && !entity.username) return false;
    const uname = String(entity.username || '');
    if (!uname || uname === bot.username) return false;
    const targetName = resolveOwnerName();
    if (!targetName || targetName === 'YourMainMCName') return true;
    return uname.toLowerCase() === targetName.toLowerCase();
  }

  function resolveHealthMetaKey() {
    if (ownerHealthKey !== null) return ownerHealthKey;
    const keys = bot.registry?.entitiesByName?.player?.metadataKeys;
    if (Array.isArray(keys)) {
      const idx = keys.indexOf('health');
      if (idx >= 0) {
        ownerHealthKey = idx;
        return ownerHealthKey;
      }
    }
    ownerHealthKey = 9;
    return ownerHealthKey;
  }

  function tryEmitChatter(eventKey, { probability = 0.3, cooldownMs = 60000, globalCooldownMs = 45000, ignoreFleeDedup = false } = {}) {
    if (stopped || !isEnabled()) return false;
    if (!bot?.entity || !isOwnerOnline()) return false;
    if (isNightStandby() || isPausedAtHome()) return false;

    const now = Date.now();
    if (!ignoreFleeDedup && now - Number(getLastFleeAt() || 0) < 15000) {
      return false;
    }
    if (now - lastGlobalChatterAt < globalCooldownMs) {
      return false;
    }
    const prev = lastEventAt.get(eventKey) || 0;
    if (now - prev < cooldownMs) {
      return false;
    }

    const scale = Number(getScale());
    const effectiveProb = Math.max(0, Math.min(1, probability * (Number.isFinite(scale) ? scale : 1)));
    if (effectiveProb <= 0 || Math.random() > effectiveProb) {
      // 未通过概率门控也更新事件冷却，避免同一个窗口每 tick 连续掷骰子
      lastEventAt.set(eventKey, now);
      return false;
    }

    const line = pickTemplate(eventKey);
    if (!line) return false;

    lastEventAt.set(eventKey, now);
    lastGlobalChatterAt = now;
    try {
      say(line);
      return true;
    } catch {
      return false;
    }
  }

  function onEntityUpdate(entity) {
    if (stopped || !isOwnerEntity(entity)) return;
    const key = resolveHealthMetaKey();
    const rawHp = entity.metadata?.[key];
    if (typeof rawHp !== 'number' || !Number.isFinite(rawHp)) return;

    if (lastOwnerEntityId !== entity.id) {
      lastOwnerEntityId = entity.id;
      lastOwnerHp = rawHp;
      return;
    }

    if (lastOwnerHp === null) {
      lastOwnerHp = rawHp;
      return;
    }

    if (rawHp !== lastOwnerHp) {
      sawFiniteOwnerHealthMeta = true;
    }

    const drop = lastOwnerHp - rawHp;
    const crossedLow = rawHp > 0 && rawHp <= 8 && lastOwnerHp > 8;
    const heavyDrop = rawHp > 0 && drop >= 4;
    const lowHurt = rawHp > 0 && rawHp <= 8 && drop >= 1.5;
    lastOwnerHp = rawHp;

    if (heavyDrop || crossedLow || lowHurt) {
      tryEmitChatter('owner_heavy_damage', {
        probability: 0.8,
        cooldownMs: 45000,
      });
    }
  }

  function onEntityHurt(entity) {
    if (stopped || !isOwnerEntity(entity)) return;
    if (sawFiniteOwnerHealthMeta) return;
    const now = Date.now();
    recentHurtTimes = recentHurtTimes.filter((t) => now - t <= 5000);
    recentHurtTimes.push(now);
    if (recentHurtTimes.length >= 2) {
      recentHurtTimes = [];
      tryEmitChatter('owner_heavy_damage', {
        probability: 0.8,
        cooldownMs: 45000,
      });
    }
  }

  function onWeatherUpdate() {
    if (stopped) return;
    const raining = Boolean(bot.isRaining);
    const thunder = Boolean(raining && (bot.thunderState ?? 0) > 0);

    if (!weatherInitialized) {
      weatherInitialized = true;
      prevRaining = raining;
      prevThunder = thunder;
      return;
    }

    if (thunder && !prevThunder) {
      prevThunder = true;
      prevRaining = raining;
      tryEmitChatter('thunder_start', {
        probability: 0.35,
        cooldownMs: 180000,
      });
      return;
    }

    if (raining && !prevRaining && !thunder) {
      prevRaining = true;
      tryEmitChatter('rain_start', {
        probability: 0.3,
        cooldownMs: 180000,
      });
      return;
    }

    prevRaining = raining;
    prevThunder = thunder;
  }

  function onTime() {
    if (stopped) return;
    const tod = bot.time?.timeOfDay;
    const day = Number.isFinite(bot.time?.day) ? bot.time.day : 0;
    if (typeof tod !== 'number' || !Number.isFinite(tod)) return;

    if (!timeInitialized) {
      timeInitialized = true;
      prevTod = tod;
      return;
    }

    // 日落 (~12000)
    if (tod >= 11800 && tod <= 12550 && (prevTod === null || prevTod < 11800) && lastSunsetDay !== day) {
      lastSunsetDay = day;
      tryEmitChatter('sunset', {
        probability: 0.3,
        cooldownMs: 300000,
      });
    }

    // 天亮 (~0..600)
    if (tod >= 0 && tod <= 600 && (prevTod === null || prevTod > 18000) && lastDawnDay !== day) {
      lastDawnDay = day;
      tryEmitChatter('dawn', {
        probability: 0.3,
        cooldownMs: 300000,
      });
    }

    prevTod = tod;
  }

  function notifyOwnerDeath() {
    lastOwnerHp = 20;
    recentHurtTimes = [];
    return tryEmitChatter('owner_death', {
      probability: 1.0,
      cooldownMs: 60000,
      globalCooldownMs: 0,
      ignoreFleeDedup: true,
    });
  }

  bot.on('entityUpdate', onEntityUpdate);
  bot.on('entityHurt', onEntityHurt);
  bot.on('weatherUpdate', onWeatherUpdate);
  bot.on('rain', onWeatherUpdate);
  bot.on('time', onTime);

  function stop() {
    if (stopped) return;
    stopped = true;
    bot.removeListener('entityUpdate', onEntityUpdate);
    bot.removeListener('entityHurt', onEntityHurt);
    bot.removeListener('weatherUpdate', onWeatherUpdate);
    bot.removeListener('rain', onWeatherUpdate);
    bot.removeListener('time', onTime);
  }

  return {
    stop,
    notifyOwnerDeath,
  };
}
