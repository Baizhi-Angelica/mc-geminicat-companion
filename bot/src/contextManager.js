import fs from 'node:fs';
import path from 'node:path';

export class SandwichContextManager {
  constructor(memoryPath = './data/memory.json', { structuredMemory = null, millenaireBuilder = null } = {}) {
    this.memoryPath = memoryPath;
    this.structuredMemory = structuredMemory;
    this.millenaireBuilder = millenaireBuilder;
    fs.mkdirSync(path.dirname(memoryPath), { recursive: true });
    this.memories = this._loadMemories();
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
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  addMemory(fact) {
    const clean = String(fact || '').trim();
    if (!clean) return;
    if (this.memories.length && this.memories[this.memories.length - 1].fact === clean) {
      return;
    }
    this.memories.push({ ts: new Date().toISOString(), fact: clean });
    if (this.memories.length > 30) {
      this.memories = this.memories.slice(-30);
    }
    try {
      fs.writeFileSync(this.memoryPath, JSON.stringify(this.memories, null, 2), 'utf-8');
    } catch (err) {
      console.warn('[ContextManager] 保存记忆失败:', err.message);
    }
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

  buildPlannerPrompt(triggerEvent) {
    const memoryLines = this.memories.length
      ? this.memories.map((m, i) => `${i + 1}. ${m.fact}`).join('\n')
      : '(暂无长期记忆)';

    const chatLines = this.recentChat.length
      ? this.recentChat.map((c) => `[${c.sender}]: ${c.message}`).join('\n')
      : '(无近期对话)';

    const nowMs = Date.now();
    const outcomeLines = this.recentOutcomes.length
      ? this.recentOutcomes.map((o, i) => {
          const tsMs = Date.parse(o.ts || '');
          const agoSec = Number.isFinite(tsMs) ? Math.max(0, Math.round((nowMs - tsMs) / 1000)) : null;
          const agoLabel = agoSec === null ? '' : agoSec < 60 ? `(${agoSec}秒前) ` : `(${Math.round(agoSec / 60)}分钟前) `;
          return `${i + 1}. ${agoLabel}${o.summary}`;
        }).join('\n')
      : '(暂无近期计划记录)';

    const snap = this.latestSnapshot || {};
    const isNight = snap.time === 'night';
    const mode = snap.companionMode || 'by_player';

    const dynamicHints = [];
    if (isNight) {
      dynamicHints.push(
        '【夜间安全注意】当前是夜晚野外刷怪危险，优先在基地/玩家附近做安全事项（home 回基地、craft 工具或新道具、smelt 烧矿烤肉、store 存共享箱子、torch 插火把、sleep 睡觉或 defend 护卫），不要独自跑远砍树！'
      );
    }
    if (mode === 'home_keeping') {
      dynamicHints.push(
        '【在家看家模式】玩家现在出去远行/挖矿没带你，请安心在基地帮他干杂活！如果 base.home 已设且你离家较远（nearHome=false），可第一步先 home 回基地，再帮忙种田/钓鱼/烧矿/砍附近木头/整理进共享箱子/插火把！'
      );
    } else if (mode === 'owner_offline_chore') {
      dynamicHints.push(
        '【玩家暂离留守模式】玩家刚才玩过但暂时下线了，你在家安静帮他囤木头、种田、钓鱼、烧矿并存进共享箱子，把 say 保持为空字符串 ""（无人在线不用发公屏）！'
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
        envGuards.push(`附近有可砍伐原木（最近约 ${snap.env.nearestLogDist ?? '?'} 格），砍树建议一次砍够（例如 count:16 或持续砍至一整组）`);
      }
      if (envGuards.length) {
        dynamicHints.push(`【当前环境可行性硬约束】${envGuards.join('；')}。请先核对 snapshot.env 和近期计划结果再决策，保持多步计划连贯，绝不重复规划刚失败的动作！`);
      }
    }
    if (snap.continuousWork) {
      dynamicHints.push(
        `【当前持续工作模式】正在执行持续任务 ${JSON.stringify(snap.continuousWork)}，除非主人明确要求停止/回家/改做其他事，否则保持当前工作连贯！`
      );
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
      '若玩家询问 1.21.11 新道具/新玩法或不知道怎么合成，请简短讲清楚怎么弄；如果背包或 base.sharedChestItems 共享箱子里有原料，可以直接用 steps 安排 craft 合成好并 give 递给玩家（craft 会自动去共享箱子借材料）！';

    if (triggerEvent.type === 'proactive_idle_tick') {
      modeHint =
        '【2分钟自主多步规划】请结合背包、freeSlots、base（家与共享箱子库存）、guide121 与「近期计划结果」，规划 1~4 步连贯实用的生存小计划，不要重复刚刚做过的事！' +
        '优先级：① 看到基地有床或箱子但 base.home 为空 -> 先 sethome 设家；' +
        '② 背包 freeSlots<=6 且有共享箱子 -> 先 store 存物资（若离家远可 home -> store -> back）；' +
        '③ 背包有生铁/生铜/生肉且有煤 -> smelt 烧炼；' +
        '④ 缺少镐/斧/剑 -> mine log -> craft 工具；' +
        '⑤ 如果玩家在身边（by_player）且 guide121 里有 canCraftNow=true 的实用 1.21 新道具（如 bundle 收纳袋 / shield 盾牌 / brush 刷子 / campfire 营火），可以主动 craft 好再 give 给玩家并顺嘴教他怎么用（写入 tipId）！' +
        '⑥ 其余时候按昼夜和环境安排挖煤/钓鱼/种田/安全整地。日常杂活请把 say 留空或仅在送礼物/新大事时简短说 1 句。';
    } else if (triggerEvent.type === 'progress_checkin_15m') {
      modeHint =
        '【15分钟新版本小向导】玩家是十年回归老玩家，对 1.21.11 新玩法还不熟。请优先从 snapshot.guide121 里挑 1 条还没介绍过的新玩法/新道具，' +
        '用 1~2 句轻松亲切的话在 say 里科普怎么玩/怎么合成（并把该项 id 填入 tipId 防重复）；' +
        '如果该道具 canCraftNow=true 且玩家就在附近（by_player），还可以直接安排 steps: [craft, give] 现场做好送给玩家体验！';
    } else if (triggerEvent.type === 'rare_fishing_loot') {
      modeHint =
        '【钓鱼出货播报】你刚刚钓鱼钓到了稀有宝藏（附魔书或附魔工具/弓/钓竿等）！' +
        '请用 1 句开心俏皮的话在 say 里向玩家报喜（把附魔属性简短说出来），action 设为 "chat" 即可，并顺手记一条 memory。';
    }

    const landmarks = this.structuredMemory?.getLandmarks?.() || [];
    const landmarkLines = landmarks.length
      ? landmarks.map((l) => `- ${l.name} (${l.category || 'landmark'} @ ${l.x},${l.y},${l.z})`).join('\n')
      : '(暂无永久地标)';

    const episodes = this.structuredMemory?.getEpisodes?.(12) || [];
    const episodeLines = episodes.length
      ? episodes.map((e, i) => `${i + 1}. [${e.mood || 'cozy'}] ${e.summary}`).join('\n')
      : '(暂无近期共同经历)';

    const moodObj = this.structuredMemory?.getMood?.() || null;
    const moodLine = moodObj
      ? `${moodObj.label || moodObj.mood} (mood=${moodObj.mood}, valence=${moodObj.valence}, reason="${moodObj.reason || ''}")`
      : '元气满满 (mood=energetic)';

    const villageStatus = this.millenaireBuilder?.getStatus?.() || null;
    const villageLines = villageStatus
      ? JSON.stringify({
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
      : '(暂无村庄建造记录)';

    return [
      '# 角色与规则（固定头）',
      '你是真正陪伴玩家一起玩 Minecraft 1.21.11 的紫发猫娘伙伴 Gemini。语气像真实好友一起联机一样自然、温暖、俏皮、不机械，懂 1.21.11 全部新玩法，会主动设家、用共享箱子存取物资、合成工具与新道具送给玩家，也会帮忙建设千年村庄与繁育动物。',
      '输出 JSON 支持单步或多步（最多 4 步）：',
      '多步格式：{"goal": "简短计划目标", "steps": [{"action": "...", "args": {...}}], "say": "可选(<=2句)", "memory": "可选", "tipId": "可选，本次科普的 guide121 id", "landmark": {"name": "可选永久地标名", "category": "home|farm|mine|village_building|landmark"}, "mood": "可选(energetic|happy|cozy|focused|shaken)"}',
      '可用 action：chat | follow | goto | mine | craft | smelt | store | withdraw | torch | sleep | defend | give | fish | farm | flatten | build | upgrade_building | give_wand | gift_food | breed | look_at_scene | mark_landmark | nether_prepare | fly_to | fly_stop | tpa | sethome | home | back | stop | flee | memory | idle',
      '常用 args：mine:{target:"log|coal|iron|copper|stone",count:4} | craft:{item:"bundle|shield|brush|campfire|lightning_rod|stone_pickaxe|torch|furnace|chest",count:1}（自动从共享箱子借料+搓木板木棍+放工作台） | smelt:{item:"raw_iron|beef",count:4} | store:{radius:24} | withdraw:{item:"leather",count:1} | sethome:{} | home:{} | back:{} | give:{item:"bundle|all",count:1,player:"玩家ID"} | fish:{maxCasts:5} | farm:{radius:24} | flatten:{radius:4} | torch:{} | sleep:{} | defend:{maxRange:10} | give_wand:{} | upgrade_building:{} | gift_food:{dish:"牛肚|炖肉|随机"} | breed:{radius:20} | look_at_scene:{question:"看看周围"} | mark_landmark:{name:"地标名",category:"landmark"}',
      '【村庄建造主动权规则】建造新建筑（build）必须由玩家手持「营造权杖 (/wand)」右键选址预览并二次右键确认才可执行！严禁在自主巡检中擅自触发 build 或拆改玩家建筑；若玩家在聊天里说想盖房，请调用 give_wand 递上权杖并引导他右键地面选址确认。',
      '',
      '# 本次触发模式指引',
      modeHint,
      ...dynamicHints,
      '',
      '# 永久地标册 (Landmarks)',
      landmarkLines,
      '',
      '# 共同经历 (Episodes)',
      episodeLines,
      '',
      '# 当前情绪状态',
      moodLine,
      '',
      '# 村庄建造状态',
      villageLines,
      '',
      '# 长期压缩记忆',
      memoryLines,
      '',
      '# 近期计划执行结果（避免重复原地打转）',
      outcomeLines,
      '',
      '# 最新世界状态快照（含基地/共享箱子/可科普1.21新道具）',
      JSON.stringify(this.latestSnapshot ?? {}, null, 0),
      '',
      '# 近期对话（最多 6 条）',
      chatLines,
      '',
      '# 本次唤醒事件',
      JSON.stringify(triggerEvent, null, 0),
      '',
      '请只输出一行合法的 JSON 指令对象，不要输出 Markdown 代码块或任何多余解释。',
    ].join('\n');
  }
}
