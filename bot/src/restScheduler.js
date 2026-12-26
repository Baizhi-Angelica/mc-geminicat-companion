/**
 * 拟人化作息与自动下线休息管理器（RestCycleManager）：
 * - 连续工作满 WORK_DURATION_MINUTES（默认 60 分钟）且当前无跟随/护卫/飞行任务时触发休息
 * - 提醒主人喝水、看看远处放松眼睛，随后回家并真正下线 REST_DURATION_MINUTES（默认 10 分钟）
 * - 休息期间（含过渡、离线倒计时、重连窗口）无视一切消息、任务、ASR 语音和主脑唤醒；10 分钟后自动重新上线并重置工作计时
 */

export const DEFAULT_WORK_DURATION_MINUTES = 60;
export const DEFAULT_REST_DURATION_MINUTES = 10;

export const DEFAULT_REST_REMINDER_MESSAGE =
  '连续忙活一小时啦喵~ 主人也记得喝点水、看看远处放松一下眼睛哦！猫猫先回家休息 10 分钟，一会儿再回来陪你~';

export function parsePositiveMinutes(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function createRestCycleManager({
  workDurationMs = parsePositiveMinutes(process.env.WORK_DURATION_MINUTES, DEFAULT_WORK_DURATION_MINUTES) * 60000,
  restDurationMs = parsePositiveMinutes(process.env.REST_DURATION_MINUTES, DEFAULT_REST_DURATION_MINUTES) * 60000,
  isEnabled = () => true,
  nowFn = () => Date.now(),
} = {}) {
  let workStartedAt = 0;
  let resting = false;
  let restTransitioning = false;
  let reconnecting = false;
  let restStartedAt = 0;
  let restUntil = 0;
  let completedRestCount = 0;
  let restEpoch = 0;

  const checkEnabled = () => (typeof isEnabled === 'function' ? Boolean(isEnabled()) : Boolean(isEnabled));

  function getPhase() {
    if (restTransitioning) return 'transitioning';
    if (resting) return 'resting';
    if (reconnecting) return 'reconnecting';
    return 'online';
  }

  function getRestEpoch() {
    return restEpoch;
  }

  /** 上线/恢复工作时调用；若此前是休息结束或重连恢复则重置工作计时，普通短断线保留累计工作时长 */
  function markSessionOnline(now = nowFn()) {
    if (resting || reconnecting) {
      resting = false;
      reconnecting = false;
      restStartedAt = 0;
      restUntil = 0;
      workStartedAt = now;
    } else if (!workStartedAt) {
      workStartedAt = now;
    }
    restTransitioning = false;
  }

  /** 判断当前是否仍在离线休息倒计时内（无副作用，不会提前清空 resting 标志） */
  function isResting(now = nowFn()) {
    if (!resting) return false;
    return now < restUntil;
  }

  /**
   * 判断当前是否处于离线休息周期（含过渡期、离线倒计时、以及倒计时已到但尚未成功重连上线的窗口）：
   * 一旦进入 rest_break，在真正完成重连并上线前始终保持 true，防止任何后台逻辑提前唤醒。
   */
  function isRestingOffline() {
    return Boolean(resting || restTransitioning || reconnecting);
  }

  function isTransitioningToRest() {
    return restTransitioning;
  }

  function isReconnectingFromRest() {
    return reconnecting;
  }

  /** 当前是否允许接收玩家/面板/语音指令（仅在非休息过渡、非休息离线、非休息重连窗口返回 true） */
  function canAcceptCommands() {
    return !resting && !restTransitioning && !reconnecting;
  }

  function getBlockReason(now = nowFn()) {
    if (restTransitioning) return 'rest_transitioning';
    if (resting) return now < restUntil ? 'resting' : 'reconnecting';
    if (reconnecting) return 'reconnecting';
    return null;
  }

  function getRemainingRestMs(now = nowFn()) {
    if (resting) return Math.max(0, restUntil - now);
    if (restTransitioning) return Math.max(0, restDurationMs);
    return 0;
  }

  function getWorkedMs(now = nowFn()) {
    if (!workStartedAt || resting || reconnecting) return 0;
    return Math.max(0, now - workStartedAt);
  }

  /**
   * 判断是否应该触发「提醒 -> 回家 -> 自动下线休息 10 分钟」：
   * - 必须开启自动休息开关
   * - 不在休息中、也不在过渡中或重连窗口中
   * - 当前没有跟随任务（isFollowing=false）、非护卫模式（isGuardMode=false，除非显式允许打断护卫）、未在鞘翅飞行中（isFlying=false）
   * - 连续工作时长 >= workDurationMs（默认 60 分钟）
   */
  function shouldTriggerRest({
    isFollowing = false,
    isGuardMode = false,
    isFlying = false,
    isPaused = false,
    allowInterruptGuard = false,
    now = nowFn(),
  } = {}) {
    if (!checkEnabled()) return false;
    if (isRestingOffline()) return false;
    if (isPaused) {
      // 玩家尚未上线或处于手动居家挂机暂停期，不累计工作疲劳时长，避免玩家刚进服就触发下线休息
      workStartedAt = now;
      return false;
    }
    if (isFlying) return false;
    if (isGuardMode && !allowInterruptGuard) return false;
    if (isFollowing && !(isGuardMode && allowInterruptGuard)) return false;
    if (!workStartedAt) {
      workStartedAt = now;
      return false;
    }
    return now - workStartedAt >= workDurationMs;
  }

  function beginRestTransition() {
    if (resting || restTransitioning || reconnecting) return false;
    restTransitioning = true;
    restEpoch += 1;
    return true;
  }

  function abortRestTransition() {
    if (!restTransitioning) return false;
    restTransitioning = false;
    return true;
  }

  /** 正式进入 10 分钟离线休息态，返回 restUntil 时间戳（幂等：若已在休息中则保留原倒计时） */
  function enterRest(now = nowFn()) {
    if (resting && now < restUntil) {
      restTransitioning = false;
      reconnecting = false;
      return {
        restStartedAt,
        restUntil,
        restDurationMs: Math.max(0, restUntil - now),
        restEpoch,
      };
    }
    if (!restTransitioning) {
      restEpoch += 1;
    }
    resting = true;
    restTransitioning = false;
    reconnecting = false;
    restStartedAt = now;
    restUntil = now + restDurationMs;
    completedRestCount += 1;
    return {
      restStartedAt,
      restUntil,
      restDurationMs,
      restEpoch,
    };
  }

  /**
   * 幂等进入休息结束后的重连窗口，防止重复定时器并发拉起多个重连会话。
   * 若仍在倒计时中或已处于 reconnecting/online，返回 { ok: false, reason }。
   */
  function beginReconnect(now = nowFn()) {
    if (reconnecting) {
      return { ok: false, reason: 'already_reconnecting', restEpoch };
    }
    if (restTransitioning) {
      return { ok: false, reason: 'still_transitioning', restEpoch };
    }
    if (!resting) {
      return { ok: false, reason: 'not_resting', restEpoch };
    }
    if (now < restUntil) {
      return { ok: false, reason: 'rest_not_elapsed', remainingMs: Math.max(0, restUntil - now), restEpoch };
    }
    resting = false;
    restTransitioning = false;
    reconnecting = true;
    restStartedAt = 0;
    restUntil = 0;
    workStartedAt = 0;
    return { ok: true, reason: null, restEpoch };
  }

  /** 休息结束，清理休息状态，等待新会话 spawn 时通过 markSessionOnline 重置工作计时 */
  function finishRest() {
    resting = false;
    restTransitioning = false;
    reconnecting = false;
    restStartedAt = 0;
    restUntil = 0;
    workStartedAt = 0;
  }

  function getStatus(now = nowFn()) {
    const activeRest = isResting(now);
    const offlineRest = isRestingOffline();
    return {
      enabled: checkEnabled(),
      phase: getPhase(),
      restEpoch,
      canAcceptCommands: canAcceptCommands(),
      blockReason: getBlockReason(now),
      resting: activeRest,
      restingOffline: offlineRest,
      transitioning: restTransitioning,
      reconnecting,
      workDurationMinutes: Math.round((workDurationMs / 60000) * 100) / 100,
      restDurationMinutes: Math.round((restDurationMs / 60000) * 100) / 100,
      workedMinutes: Math.round((getWorkedMs(now) / 60000) * 10) / 10,
      remainingRestSec: Math.ceil(getRemainingRestMs(now) / 1000),
      restUntil: activeRest ? new Date(restUntil).toISOString() : null,
      completedRestCount,
    };
  }

  return {
    markSessionOnline,
    isResting,
    isRestingOffline,
    isTransitioningToRest,
    isReconnectingFromRest,
    canAcceptCommands,
    getBlockReason,
    getPhase,
    getRestEpoch,
    getRemainingRestMs,
    getWorkedMs,
    shouldTriggerRest,
    beginRestTransition,
    abortRestTransition,
    enterRest,
    beginReconnect,
    finishRest,
    getStatus,
  };
}
