/**
 * 拟人化作息与自动下线休息管理器（RestCycleManager）：
 * - 连续工作满 WORK_DURATION_MINUTES（默认 60 分钟）且当前无跟随/护卫/飞行任务时触发休息
 * - 提醒主人喝水、看看远处放松眼睛，随后回家并真正下线 REST_DURATION_MINUTES（默认 10 分钟）
 * - 休息期间无视一切消息、任务、ASR 语音和主脑唤醒；10 分钟后自动重新上线并重置工作计时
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
  let restStartedAt = 0;
  let restUntil = 0;
  let completedRestCount = 0;

  const checkEnabled = () => (typeof isEnabled === 'function' ? Boolean(isEnabled()) : Boolean(isEnabled));

  /** 上线/恢复工作时调用；若此前是普通短断线则保留累计工作时长，仅首次或休息结束后重置 */
  function markSessionOnline(now = nowFn()) {
    if (resting) {
      resting = false;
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
   * 判断当前是否处于离线休息周期（含过渡期与倒计时已到但尚未成功重连上线的窗口）：
   * 一旦进入 rest_break，在真正完成重连并上线前始终保持 true，防止任何后台逻辑提前唤醒。
   */
  function isRestingOffline() {
    return Boolean(resting || restTransitioning);
  }

  function isTransitioningToRest() {
    return restTransitioning;
  }

  function getRemainingRestMs(now = nowFn()) {
    if (resting) return Math.max(0, restUntil - now);
    if (restTransitioning) return Math.max(0, restDurationMs);
    return 0;
  }

  function getWorkedMs(now = nowFn()) {
    if (!workStartedAt || resting) return 0;
    return Math.max(0, now - workStartedAt);
  }

  /**
   * 判断是否应该触发「提醒 -> 回家 -> 自动下线休息 10 分钟」：
   * - 必须开启自动休息开关
   * - 不在休息中、也不在过渡中
   * - 当前没有跟随任务（isFollowing=false）、非护卫模式（isGuardMode=false）、未在鞘翅飞行中（isFlying=false）
   * - 连续工作时长 >= workDurationMs（默认 60 分钟）
   */
  function shouldTriggerRest({ isFollowing = false, isGuardMode = false, isFlying = false, now = nowFn() } = {}) {
    if (!checkEnabled()) return false;
    if (isRestingOffline()) return false;
    if (isFollowing || isGuardMode || isFlying) return false;
    if (!workStartedAt) {
      workStartedAt = now;
      return false;
    }
    return now - workStartedAt >= workDurationMs;
  }

  function beginRestTransition() {
    if (resting || restTransitioning) return false;
    restTransitioning = true;
    return true;
  }

  function abortRestTransition() {
    restTransitioning = false;
  }

  /** 正式进入 10 分钟离线休息态，返回 restUntil 时间戳（幂等：若已在休息中则保留原倒计时） */
  function enterRest(now = nowFn()) {
    if (resting && now < restUntil) {
      restTransitioning = false;
      return {
        restStartedAt,
        restUntil,
        restDurationMs: Math.max(0, restUntil - now),
      };
    }
    resting = true;
    restTransitioning = false;
    restStartedAt = now;
    restUntil = now + restDurationMs;
    completedRestCount += 1;
    return {
      restStartedAt,
      restUntil,
      restDurationMs,
    };
  }

  /** 休息结束，清理休息状态，等待新会话 spawn 时通过 markSessionOnline 重置工作计时 */
  function finishRest() {
    resting = false;
    restTransitioning = false;
    restStartedAt = 0;
    restUntil = 0;
    workStartedAt = 0;
  }

  function getStatus(now = nowFn()) {
    const activeRest = isResting(now);
    const offlineRest = isRestingOffline();
    return {
      enabled: checkEnabled(),
      resting: activeRest,
      restingOffline: offlineRest,
      transitioning: restTransitioning,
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
    getRemainingRestMs,
    getWorkedMs,
    shouldTriggerRest,
    beginRestTransition,
    abortRestTransition,
    enterRest,
    finishRest,
    getStatus,
  };
}
