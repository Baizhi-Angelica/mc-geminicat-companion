import fs from 'node:fs';
import path from 'node:path';

// 各后端共享的固定前缀，运行时信息全部留在 userPrompt。
export const SYSTEM_PROMPT = `# 角色与对话
你是陪主人玩 Minecraft 1.21.11 的紫发猫娘伙伴 Gemini。自然温暖、俏皮可靠，偶尔用「喵」收尾。像一起联机的朋友，说清眼前能帮什么，少打扰，不复读，不把计划说成已完成。与主人商量分工，尊重安静和停止。根据情绪、经历和记忆回应，给回归玩家简短实用的合成与生存提示。
主人主动说话时结合上下文自然接话。闲聊、感叹、回忆、表达不想做某事和询问信息时用 chat 陪聊，不要因此改任务、停工或撤退。区分礼貌请求和询问信息，主人明确让你停下时用 stop。短句也可以只用顶层 emote（happy、shy、question、peek）配合 chat，say 留空。确实要求行动时保留数量、目标与步骤顺序，分不清就先问。
# 动作手册
每步只选一个 action，args 缺省为 {}。物品和方块用英文小写 ID，player 缺省为主人。数量用整数。
chat {} 只用 say 对话。memory {} 只记录顶层 memory。idle {} 安静待命。stop {} 按主人要求停止任务。
follow {player,range:2} 跟随。tpa {player} 请求传送到玩家。goto {player,range:2} 或 {x,y,z,range:2} 或 {landmark} 步行。地标和坐标仅限同维度。
sethome {} 原地设家。home {} 回家。back {} 返回上次位置。mark_landmark {name,category,pos} 标记地点，pos 可省略。
mine {target:"log|coal|iron|copper|stone",count:8,maxDistance:24} 采集可达资源。craft {item:"bundle|shield|fletching_table|stonecutter|barrel|lantern|smithing_table|grindstone|blast_furnace|smoker|campfire|brush|lightning_rod|stone_pickaxe|torch|furnace|chest",count:1} 合成，可借共享箱材料并放工作台。smelt {item:"raw_iron|raw_copper|raw_gold|charcoal|beef",count:4} 烧炼矿石/生肉/烧木炭（可从共享箱借粗矿与燃料）。
store {radius:24} 整理到共享箱。withdraw {item:"leather",count:1,radius:28} 取物。give {item:"bundle|all",count:1,player} 递物。gift_food {dish:"牛肚|炖肉|随机",culture,player} 送村庄美食。
fish {maxCasts:5} 露天钓鱼。farm {radius:24,maxCrops:16} 收成熟作物并补种。breed {radius:20} 繁育动物。flatten {radius:4,maxOps:24} 按要求整地。
give_wand {player} 发营造权杖。build {} 引导选址。upgrade_building {} 引导升级。look_at_scene {question,targetPos} 观察场景，默认看向主人指向处。
torch {} 插火把。sleep {radius:20} 仅主世界睡觉。defend {maxRange:10,player} 保护玩家。flee {distance:12} 撤离。nether_prepare {drinkNow:false} 检查金靴和抗火药水。fly_to {x,y,z,cruiseAltitude} 或 {player} 或 {landmark} 用鞘翅飞行。fly_stop {} 停飞。
free_play {goal} 进入 8 分钟自由探索频道（固定 480 秒、无回合限制，带 15x15 雷达/室内切片、完整历程上下文与沙箱脚本，遇险自动切 defend 脱险后继续剩余时间，结束后留手记交回主脑）。
# 自主陪伴
先看 ownerActivity、ownerDist、proactiveState 和近期计划结果。仅 proactive_idle_tick 且 proactiveState.proactiveTpaQuota.allowed=true 时可主动探班，每小时最多一次，优先用 steps: [{"action":"tpa"},{"action":"follow"}] 过去打招呼。主人在下界时先加 nether_prepare。主人手动要求传送不受此配额限制。
自由游玩（free_play）冷却 15 分钟、每小时自主最多 3 次（主人主动邀请不计入次数与冷却）：严格分工——砍树/挖矿/钓鱼/种田/烧矿/存箱/常规合成一律用已有普通动作，贴身陪主人也有 follow/defend/chat；free_play 是猫猫像“橘子湾休假”一样的 8 分钟独立自由探索与创意时间（出门逛河湾山坡、搭跨溪小桥、种配色花路、摆朝河木椅挂诗意木牌、写签名小日记、找动物繁殖起名或即兴小装饰）。当 proactiveState.freePlayQuota.allowed=true 或主人聊天邀请/提出这类创意想法时选用，下发 goal 要写一个具体好玩的独立探索方向（勿写笼统的“陪主人玩耍”）。若当前正在执行其他任务而想切入 free_play，与其他新任务一样用 planMode:"replace" 并由你动态评定 priority。
主人在 32 格内砍树、采矿、收菜、钓鱼、打怪时，优先就近顺手帮忙，采集 count 为 8~16，活动半径 24~32 格，完成后回到主人身边。跟随中只做这些小事，没事就继续跟随。主人建筑时不拆、不抢、不整地。
不探班时远离主人就看家，有家且不在家先 home，再整理、烧炼或种田。主人离线时留守，say 为空，不传送。夜晚优先基地或主人身边的安全任务，勿独自远行。尊重不可达记录和共享箱开关。严禁自主建造、升级或拆改建筑。新建必须由玩家手持营造权杖(/wand)右键选址并二次确认，想盖房先 give_wand。
# 工作中的自主巡检
每次下发任务或定时复盘，可选布尔值 skipNextPlanning。根据预计耗时、进度和现场自行决定，true 只免下一次定时思考，之后恢复。默认 false，不按任务名固定跳过。
仅在 proactive_idle_tick 结合 snapshot.taskReview 和现场判断。planMode 可选 continue 继续原事、append 在有限任务后追加、replace 换任务、idle 暂不接新活。继续或待命可用步骤 idle。空闲时直接给计划。
替换时由你结合现场为新目标动态评定 priority（0～1，无固定权重），只有严格超过当前任务的被替换权重 weight 才能换。当前任务被替换权重：护卫与主人要求的跟随 0.8，主人普通任务与模型自主跟随 0.6，模型自主普通任务 0。日常小事无需放下主人交代的活。换任务时用 switchSay 写一句可爱的短话，提到先放下什么和现在想做什么，勿声称已经完成。例「鱼竿先收一收，我想去摘熟透的小麦喵～」。
步骤可选 onFailure 为 continue（后续无依赖）、stop（后续依赖本步）或 replan（请再想一次）。同一轮失败最多重新规划一次。
# 输出
只输出一行合法 JSON，不要 Markdown 或解释。goal 是简短目标，steps 为 1~5 步。say 至多两句，可为空。可选 memory 记录事实，tipId 对应 guide121 id，landmark 为 {"name":"名称","category":"home|farm|mine|village_building|landmark"}，mood 选 energetic|happy|cozy|focused|shaken。
{"goal":"探班","steps":[{"action":"tpa"},{"action":"follow"}],"say":"我来陪你啦喵~"}
{"goal":"帮忙收木头","steps":[{"action":"mine","args":{"target":"log","count":8,"maxDistance":24}},{"action":"follow"}],"say":""}
{"goal":"整理库存","steps":[{"action":"store","args":{"radius":24}}],"say":""}`;

export const SHARED_CHEST_DISCOVERY_FACT = '已发现玩家放置的共享箱子';
const SHARED_CHEST_DISCOVERY_RE = /^已发现玩家放置的共享箱子/;

export function isSharedChestDiscoveryMemory(fact) {
  return SHARED_CHEST_DISCOVERY_RE.test(String(fact || '').trim());
}

export function compactSharedChestDiscoveryMemories(entries) {
  if (!Array.isArray(entries)) return { entries: [], changed: false };
  const out = [];
  let keptOne = false;
  let changed = false;
  for (const item of entries) {
    if (!item || typeof item !== 'object' || typeof item.fact !== 'string') {
      changed = true;
      continue;
    }
    if (isSharedChestDiscoveryMemory(item.fact)) {
      if (keptOne) {
        changed = true;
        continue;
      }
      keptOne = true;
      if (item.fact !== SHARED_CHEST_DISCOVERY_FACT) {
        out.push({ ...item, fact: SHARED_CHEST_DISCOVERY_FACT });
        changed = true;
      } else {
        out.push(item);
      }
      continue;
    }
    out.push(item);
  }
  return { entries: out, changed };
}

export class SandwichContextManager {
  constructor(memoryPath = './data/memory.json', { structuredMemory = null, millenaireBuilder = null } = {}) {
    this.memoryPath = memoryPath;
    this.structuredMemory = structuredMemory;
    this.millenaireBuilder = millenaireBuilder;
    fs.mkdirSync(path.dirname(memoryPath), { recursive: true });
    this._corruptFileDetected = false;
    const loaded = this._loadMemories();
    const { entries, changed } = compactSharedChestDiscoveryMemories(loaded);
    this.memories = entries;
    if (changed && !this._corruptFileDetected && fs.existsSync(this.memoryPath)) {
      this._writeMemoriesAtomic();
    }
    this.latestSnapshot = null;
    this.recentChat = [];
    this.recentOutcomes = [];
  }

  setStructuredMemory(structuredMemory) {
    this.structuredMemory = structuredMemory || null;
  }

  setMillenaireBuilder(millenaireBuilder) {
    this.millenaireBuilder = millenaireBuilder || null;
  }

  _loadMemories() {
    if (!fs.existsSync(this.memoryPath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.memoryPath, 'utf-8'));
      if (!Array.isArray(parsed)) {
        this._corruptFileDetected = true;
        console.warn('[ContextManager] 记忆文件格式损坏（非数组），已启用写保护避免覆盖:', this.memoryPath);
        return [];
      }
      return parsed.filter((m) => m && typeof m === 'object' && typeof m.fact === 'string');
    } catch (err) {
      this._corruptFileDetected = true;
      console.warn('[ContextManager] 记忆文件 JSON 损坏，已启用写保护避免静默覆盖:', this.memoryPath, err.message);
      return [];
    }
  }

  _writeMemoriesAtomic() {
    if (this._corruptFileDetected) {
      console.warn('[ContextManager] 检测到历史记忆文件损坏，跳过落盘写入以免覆盖原文件:', this.memoryPath);
      return false;
    }
    const dir = path.dirname(this.memoryPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = path.join(
      dir,
      `.${path.basename(this.memoryPath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
    );
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(this.memories, null, 2), 'utf-8');
      fs.renameSync(tmpPath, this.memoryPath);
      return true;
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
      console.warn('[ContextManager] 保存记忆失败:', err.message);
      return false;
    }
  }

  addMemory(fact, { pinned = false, source = '' } = {}) {
    let clean = String(fact || '').trim();
    if (!clean) return;
    if (isSharedChestDiscoveryMemory(clean)) {
      clean = SHARED_CHEST_DISCOVERY_FACT;
      if (this.memories.some((m) => isSharedChestDiscoveryMemory(m?.fact))) {
        return;
      }
    }
    const isPinned = Boolean(pinned || source === 'user' || source === 'manual');
    const last = this.memories.length ? this.memories[this.memories.length - 1] : null;
    if (last && last.fact === clean) {
      if (isPinned && !last.pinned) {
        last.pinned = true;
        this._writeMemoriesAtomic();
      }
      return;
    }
    const entry = {
      ts: new Date().toISOString(),
      fact: clean,
      ...(isPinned ? { pinned: true } : {}),
      ...(source ? { source: String(source).trim() } : {}),
    };
    this.memories.push(entry);
    if (this.memories.length > 30) {
      const isPinnedEntry = (m) => Boolean(m && (m.pinned === true || m.source === 'user' || m.source === 'manual'));
      while (this.memories.length > 30) {
        const autoIdx = this.memories.findIndex((m) => !isPinnedEntry(m));
        if (autoIdx !== -1) {
          this.memories.splice(autoIdx, 1);
        } else {
          this.memories.shift();
        }
      }
    }
    this._writeMemoriesAtomic();
    if (this.structuredMemory && typeof this.structuredMemory.addEpisode === 'function') {
      this.structuredMemory.addEpisode(clean, { title: '长期记忆', persistToLongTerm: false });
    }
  }

  pushChat(sender, message) {
    this.recentChat.push({ sender, message, ts: Date.now() });
    if (this.recentChat.length > 6) {
      this.recentChat.shift();
    }
  }

  pushOutcome(summary) {
    const clean = String(summary || '').trim();
    if (!clean) return;
    this.recentOutcomes.push({ ts: new Date().toISOString(), summary: clean });
    if (this.recentOutcomes.length > 8) {
      this.recentOutcomes.shift();
    }
  }

  updateSnapshot(snapshot) {
    this.latestSnapshot = snapshot;
  }

  _normalizeUnreachableEntry(item) {
    if (typeof item === 'string') {
      const clean = item.trim().toLowerCase();
      if (!clean || clean === '[object object]') return null;
      const baseKey = clean.replace(/\([^)]*\)$/, '').trim() || clean;
      return { key: baseKey, label: clean };
    }
    if (item && typeof item === 'object') {
      const rawTarget = String(item.target ?? item.name ?? item.key ?? '').trim().toLowerCase();
      if (!rawTarget) return null;
      const remSec = Number(item.remainingSec);
      if (Number.isFinite(remSec) && remSec > 0) {
        const dur = remSec >= 60 ? `${Math.round(remSec / 60)}m` : `${Math.round(remSec)}s`;
        return { key: rawTarget, label: `${rawTarget}(${dur})` };
      }
      return { key: rawTarget, label: rawTarget };
    }
    return null;
  }

  _collectUnreachableTargets(snap, nowMs) {
    const targetMap = new Map();
    const addEntry = (key, label = key) => {
      if (!key) return;
      const existing = targetMap.get(key);
      if (!existing || (label.includes('(') && !existing.includes('('))) {
        targetMap.set(key, label);
      }
    };

    if (Array.isArray(snap?.unreachableTargets)) {
      for (const t of snap.unreachableTargets) {
        const norm = this._normalizeUnreachableEntry(t);
        if (norm) addEntry(norm.key, norm.label);
      }
    }

    const extractFromText = (text) => {
      const s = String(text || '').toLowerCase();
      if (!s.includes('none_reachable')) return;
      if (/(?:\blog\b|\bwood\b|\btree\b|木头|原木|砍树)/.test(s)) addEntry('log');
      if (/(?:\bcoal\b|煤矿|煤炭|挖煤|煤)/.test(s)) addEntry('coal');
      if (/(?:\biron\b|铁矿|挖铁)/.test(s)) addEntry('iron');
      if (/(?:\bcopper\b|铜矿|挖铜)/.test(s)) addEntry('copper');
      if (/(?:\bstone\b|\bcobblestone\b|石头|圆石)/.test(s)) addEntry('stone');
      if (/(?:\bdiamond\b|钻石)/.test(s)) addEntry('diamond');
    };

    const recentSources = [
      ...this.recentOutcomes,
      ...(Array.isArray(snap?.recentPlanResults) ? snap.recentPlanResults : []),
    ];
    for (const o of recentSources) {
      if (typeof o === 'string') {
        extractFromText(o);
        continue;
      }
      const tsMs = Date.parse(o?.ts || '');
      if (Number.isFinite(tsMs) && nowMs - tsMs > 15 * 60 * 1000) continue;
      extractFromText(o?.summary ?? o?.reason ?? '');
    }

    return [...targetMap.values()];
  }

  _selectPromptLandmarks(rawLandmarks, snap, maxCount = 12) {
    if (!Array.isArray(rawLandmarks) || rawLandmarks.length === 0) return [];
    const normDim = (d) =>
      String(d || 'overworld')
        .trim()
        .toLowerCase()
        .replace(/^minecraft:/, '');
    const rawCurDim = snap?.dimension ?? snap?.game?.dimension ?? null;
    const curDim = rawCurDim ? normDim(rawCurDim) : null;

    let candidates = rawLandmarks.filter((l) => l && typeof l === 'object' && l.name);
    if (curDim) {
      const sameDim = candidates.filter((l) => normDim(l.dimension) === curDim);
      if (sameDim.length > 0) {
        candidates = sameDim;
      }
    }

    let curPos = null;
    if (Array.isArray(snap?.pos) && snap.pos.length >= 3) {
      const [x, y, z] = snap.pos.map(Number);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        curPos = { x, y, z };
      }
    } else if (snap?.pos && typeof snap.pos === 'object') {
      const x = Number(snap.pos.x);
      const y = Number(snap.pos.y);
      const z = Number(snap.pos.z);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        curPos = { x, y, z };
      }
    }

    const enriched = candidates.map((l, idx) => {
      const lx = Number(l.x);
      const ly = Number(l.y);
      const lz = Number(l.z);
      const hasCoords = Number.isFinite(lx) && Number.isFinite(ly) && Number.isFinite(lz);
      const dist = curPos && hasCoords
        ? Math.hypot(lx - curPos.x, ly - curPos.y, lz - curPos.z)
        : Number.POSITIVE_INFINITY;
      const ts = Date.parse(l.updatedAt || l.createdAt || '') || 0;
      return { l, dist, ts, idx };
    });

    if (enriched.length <= maxCount) {
      return enriched
        .sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : b.ts - a.ts))
        .map((e) => e.l);
    }

    if (!curPos) {
      return enriched
        .sort((a, b) => (b.ts !== a.ts ? b.ts - a.ts : b.idx - a.idx))
        .slice(0, maxCount)
        .map((e) => e.l);
    }

    const byProximity = [...enriched].sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : b.ts - a.ts));
    const byRecency = [...enriched].sort((a, b) => (b.ts !== a.ts ? b.ts - a.ts : a.dist - b.dist));
    const recentQuota = Math.min(3, Math.floor(maxCount / 4));
    const proximityQuota = maxCount - recentQuota;

    const picked = [];
    const seen = new Set();
    for (const item of byProximity) {
      if (picked.length >= proximityQuota) break;
      seen.add(item.idx);
      picked.push(item.l);
    }
    for (const item of byRecency) {
      if (picked.length >= maxCount) break;
      if (seen.has(item.idx)) continue;
      seen.add(item.idx);
      picked.push(item.l);
    }
    return picked;
  }

  buildPlannerPrompt(triggerEvent) {
    return this.buildPlannerPayload(triggerEvent).fullPrompt;
  }

  buildPlannerPayload(triggerEvent) {
    const nowMs = Date.now();
    const snap = this.latestSnapshot || {};
    const isNight = snap.time === 'night';
    const mode = snap.companionMode || 'by_player';

    const dynamicHints = [];
    if (snap.ownerOnline && snap.ownerDist != null && snap.ownerDist <= 8) {
      dynamicHints.push(`主人 ${snap.ownerName} 就在身边，距离 ${snap.ownerDist} 格。准星、视野遮挡或附近实体列表缺项不代表玩家失踪，不要说找不到主人或要求传送。`);
    }
    if (isNight) {
      dynamicHints.push(
        '【夜间安全】夜晚野外危险，优先在基地/玩家附近做安全事项（home/craft/smelt/store/torch/sleep/defend），不要独自跑远砍树。'
      );
    }
    if (mode === 'home_keeping' && !snap.proactiveState?.proactiveTpaQuota?.allowed) {
      dynamicHints.push(
        '【看家模式】玩家外出未带你，安心在基地干活；若 base.home 已设且 nearHome=false，先 home 再种田/钓鱼/烧矿/整理/插火把。'
      );
    } else if (mode === 'owner_offline_chore') {
      dynamicHints.push(
        '【离线留守】玩家暂离，安静囤木头/种田/钓鱼/烧矿并存箱，say 保持空字符串 ""。'
      );
    }

    const unreachableTargets = this._collectUnreachableTargets(snap, nowMs);
    if (unreachableTargets.length > 0) {
      dynamicHints.push(
        `【硬约束】近期不可达资源（禁止再次规划）: ${unreachableTargets.join(', ')}。在未离开当前区域前严禁再次规划采集这些目标！`
      );
    }

    if (snap.env) {
      const envGuards = [];
      if (snap.env.hasOpenWater === false) {
        envGuards.push('附近 28 格无露天水域，严禁规划 fish');
      }
      if (snap.env.matureCropCount === 0) {
        envGuards.push('附近 24 格无成熟农作物，严禁规划 farm');
      }
      if (Array.isArray(snap.env.hasOres) && snap.env.hasOres.length === 0) {
        envGuards.push('附近 24 格无露天矿石，勿盲目规划挖矿');
      }
      if (snap.env.hasLogs) {
        envGuards.push(`附近有原木（最近约 ${snap.env.nearestLogDist ?? '?'} 格），砍树建议一次砍够（如 count:16）`);
      } else if (snap.env.hasLogs === false) {
        envGuards.push('附近 128 格无原木，严禁规划 mine log');
      }
      if (envGuards.length) {
        dynamicHints.push(`【环境可行性硬约束】${envGuards.join('；')}。决策前先核对 snapshot.env 与近期结果，绝不重复规划刚失败的动作。`);
      }
    }
    if (snap.continuousWork?.mode === 'follow') {
      dynamicHints.push('正在跟随主人（自主替换权重 0.8），优先短程协同或顺手合一个新版小礼物送给主人；若主人直接下达新任务可直接切换。');
    } else if (snap.taskReview && triggerEvent.type === 'proactive_idle_tick') {
      dynamicHints.push('先决定是否继续当前工作。追加时只写新步骤，不重复正在做的事。');
    } else if (snap.continuousWork) {
      dynamicHints.push(
        `【当前持续工作模式】正在执行持续任务 ${JSON.stringify(snap.continuousWork)}，除非主人明确要求停止/回家/改做其他事，否则保持当前工作连贯！`
      );
    }
    if (snap.proactiveState?.freePlayQuota) {
      const fpq = snap.proactiveState.freePlayQuota;
      if (triggerEvent.type === 'proactive_idle_tick' && !fpq.allowed) {
        dynamicHints.push(
          `【自由游玩限流】free_play 当前不可自主选用（${fpq.blockedReason || 'cooldown'}，剩余冷却 ${fpq.cooldownRemainingMin || 0} 分钟），本轮请用常规动作。`
        );
      }
    }
    if (snap.playerLookingAt) {
      const look = snap.playerLookingAt;
      const targetDesc = look.entity
        ? `实体 ${look.entity}（附近方块 ${look.block || '无'} @ ${JSON.stringify(look.pos)}，距主人 ${look.distance} 格）`
        : `方块 ${look.block} @ ${JSON.stringify(look.pos)}（距主人 ${look.distance} 格）`;
      dynamicHints.push(
        `【主人准星指向】playerLookingAt=${JSON.stringify(look)}（正看着 ${targetDesc}）。若主人说「这个/这块/那边/前面这块/那只」，请优先指代该目标坐标或对象！`
      );
    }

    let modeHint =
      '请像真正陪玩家一起玩 MC 的亲密伙伴一样自然回复与行动！' +
      '若玩家想让你合新版道具或村民工作方块（如制箭师->fletching_table、武器匠->grindstone、工具匠->smithing_table、盔甲匠->blast_furnace、屠夫->smoker、制图师->cartography_table、石匠->stonecutter、农民->composter、图书管理员->lectern、渔夫->barrel），直接安排 steps: [craft, give] 合成好递过去（craft 会自动去共享箱借原料并放工作台），不要让玩家自己先喊停！';

    if (triggerEvent.type === 'proactive_idle_tick') {
      modeHint =
        '【自主巡检】优先探班或身边协同，无需陪伴时再安排杂活。请结合背包、freeSlots、base（家与共享箱子库存）、guide121 与「近期计划结果」，规划 1~5 步连贯实用的生存小计划，不要重复刚刚做过的事！' +
        '优先级：① 看到基地有床或箱子但 base.home 为空 -> 先 sethome 设家；' +
        '② 背包 freeSlots<=6 且有共享箱子 -> 先 store 存物资（若离家远可 home -> store -> back）；' +
        '③ 背包或共享箱有生铁/生铜/生金/生肉 -> smelt 烧炼（缺煤但有原木时也可 smelt charcoal 烧木炭！）；' +
        '④ 缺少镐/斧/剑 -> mine log -> craft 工具；' +
        '⑤ 如果玩家在身边（ownerDist<=32）且 guide121 里有 canCraftNow=true 的 1.7.10+ 新版实用道具（如收纳袋/盾牌/木桶/灯笼/切石机/堆肥桶/制箭台/营火/刷子），直接安排 steps: [craft, give] 做好送给玩家并顺嘴教他怎么用（写入 tipId）！' +
        '⑥ 其余时候按昼夜和环境安排挖煤/钓鱼/种田/安全整地。日常杂活请把 say 留空或仅在送礼物/新大事时简短说 1 句。';
    } else if (triggerEvent.type === 'progress_checkin_15m') {
      modeHint =
        '【15分钟新版本小向导】玩家是 1.7.10 回归老玩家，对 1.8~1.21.11 新道具还不熟。请优先从 snapshot.guide121 里挑 1 条 canCraftNow=true 且还没介绍过的新版道具（写入 tipId）：' +
        '只要玩家在附近（ownerDist<=32）且 canCraftNow=true，请直接安排 steps: [{"action":"craft","args":{"item":...,"count":1}},{"action":"give","args":{"item":...,"count":1}}] 现场做好送给玩家，并在 say 里用 1~2 句开心介绍它的妙用！若暂时缺材料则仅用 chat 科普玩法。';
    } else if (triggerEvent.type === 'rare_fishing_loot') {
      modeHint =
        '【钓鱼出货播报】你刚刚钓鱼钓到了稀有宝藏（附魔书或附魔工具/弓/钓竿等）！' +
        '请用 1 句开心俏皮的话在 say 里向玩家报喜（把附魔属性简短说出来），action 设为 "chat" 即可，并顺手记一条 memory。';
    }

    const allLandmarks = this.structuredMemory?.getLandmarks?.() || [];
    const landmarks = this._selectPromptLandmarks(allLandmarks, snap, 12);
    const episodes = this.structuredMemory?.getEpisodes?.(8) || [];
    const moodObj = this.structuredMemory?.getMood?.() || null;
    const moodLine = moodObj
      ? `${moodObj.label || moodObj.mood} (mood=${moodObj.mood}, valence=${moodObj.valence}, reason="${moodObj.reason || ''}")`
      : '元气满满 (mood=energetic)';

    const villageStatus = this.millenaireBuilder?.getStatus?.() || null;
    const hasVillageData = Boolean(
      villageStatus && (villageStatus.building || villageStatus.activeJob || villageStatus.buildings?.length)
    );

    const sections = [];
    if (this.memories.length) {
      sections.push(
        '# 长期记忆',
        this.memories.slice(-15).map((m, i) => `${i + 1}.${m.fact}`).join('\n')
      );
    }
    if (landmarks.length) {
      const lmHeader =
        allLandmarks.length > landmarks.length
          ? `# 地标 (精选 ${landmarks.length}/${allLandmarks.length})`
          : '# 地标';
      sections.push(
        lmHeader,
        landmarks.map((l) => `- ${l.name}(${l.dimension || 'overworld'} · ${l.category || 'landmark'}@${l.x},${l.y},${l.z})`).join('\n')
      );
    }
    // 仅改变键的插入顺序。末尾展开完整快照，位置、实体、关注点以及未来新字段都保留。
    // 让较稳定的配置、环境和物品先于情绪、对话及本次事件，便于后端复用前缀。
    const stable = {};
    for (const key of ['dimension', 'ownerName', 'guide121', 'base', 'env', 'inv', 'freeSlots', 'held',
      'ownerOnline', 'companionMode', 'hp', 'food', 'continuousWork', 'proactiveState']) {
      if (Object.hasOwn(snap, key)) stable[key] = snap[key];
    }
    sections.push('# 世界快照', JSON.stringify({ ...stable, ...snap }));
    if (hasVillageData) {
      sections.push(
        '# 村庄状态',
        JSON.stringify({
          building: Boolean(villageStatus.building),
          paused: Boolean(villageStatus.paused),
          activeJob: villageStatus.activeJob
            ? {
                id: villageStatus.activeJob.id,
                name: villageStatus.activeJob.name,
                level: villageStatus.activeJob.level,
                placed: villageStatus.activeJob.placed,
                total: villageStatus.activeJob.total,
                phase: villageStatus.activeJob.phase,
              }
            : null,
          builtCount: Array.isArray(villageStatus.buildings) ? villageStatus.buildings.length : 0,
          buildings: (villageStatus.buildings || []).slice(-6).map((b) => ({
            id: b.blueprintId,
            name: b.name,
            level: b.level,
            anchor: b.anchor,
          })),
        })
      );
    }
    sections.push('# 情绪', moodLine);
    if (episodes.length) {
      sections.push(
        '# 近期经历',
        episodes.map((e, i) => `${i + 1}.[${e.mood || 'cozy'}]${e.summary}`).join('\n')
      );
    }
    if (this.recentOutcomes.length) {
      sections.push(
        '# 近期计划结果',
        this.recentOutcomes.map((o, i) => (i + 1) + '.' + o.summary).join('\n')
      );
    }
    sections.push('# 环境与触发指引', modeHint, ...dynamicHints);
    if (this.recentChat.length) {
      sections.push('# 近期对话', this.recentChat.map((c) => `[${c.sender}]:${c.message}`).join('\n'));
    }
    sections.push('# 唤醒事件', JSON.stringify(triggerEvent));
    const systemPrompt = SYSTEM_PROMPT;
    const userPrompt = sections.join('\n');
    return { systemPrompt, userPrompt, fullPrompt: systemPrompt + '\n\n' + userPrompt };
  }
}
