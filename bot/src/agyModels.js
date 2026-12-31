import { stripVTControlCharacters } from 'node:util';

export const AGY_DEFAULT = 'gemini-helium-low';
const effortSuffix = /-(low|medium|high|xhigh|max|minimal)$/i;
const family = id => id.replace(effortSuffix, '');

export function normalizeModelEffort(value, fallback = '') {
  const level = String(value ?? '').trim().toLowerCase();
  return /^(minimal|low|medium|high|xhigh|max)$/.test(level) ? level : fallback;
}

export function normalizeFreePlayEffort(value) {
  const level = String(value ?? '').trim().toLowerCase();
  return level === 'inherit' ? level : normalizeModelEffort(level, 'medium');
}

export function applyModelEffort(model, effort) {
  const level = normalizeModelEffort(effort);
  return typeof model === 'string' && level ? model.replace(effortSuffix, '-' + level) : model;
}

// The official CLI accepts either a slug with effort or a base model + --effort.
// Do not let an old PLANNER_EFFORT silently change a fully qualified selection.
export function agyArgs(model, effort) {
  return ['--model', model, ...(!effortSuffix.test(model) && effort ? ['--effort', effort] : [])];
}

export function parseModels(text) {
  const rows = new Map();
  for (const line of stripVTControlCharacters(text).split(/\r?\n/)) {
    const pair = line.trim().match(/^([\w][\w.:/-]*)\s+(.+)$/);
    if (!pair || (!/[-./]/.test(pair[1]) && !line.includes('\t'))) continue;
    const [, id, label] = pair;
    if (/^(slug|id|model|model-id)$/i.test(id) || id.endsWith(':')) continue;
    rows.set(id, { id, label: label.trim() });
  }
  return [...rows.values()];
}

// Only list on demand. A stopped request must not cancel another caller's shared discovery.
export function modelCatalog(read) {
  let cache, pending;
  return (bin, refresh = false) => {
    if (pending?.bin === bin) return pending.promise;
    if (!refresh && cache?.bin === bin && cache.until > Date.now()) return Promise.resolve(cache.value);
    const current = { bin };
    pending = current;
    current.promise = (async () => {
      let value;
      try {
        const models = parseModels(await read(bin));
        if (!models.length) throw new Error('empty');
        value = { models, ok: true };
      } catch (err) {
        const error = /sign in|login|unauthenticated/i.test(err.message)
          ? '请先在本机登录 agy' : '无法读取 agy models，请检查 CLI 版本或手填 ID';
        value = { models: [], ok: false, error };
      }
      if (pending === current) {
        cache = { bin, value, until: Date.now() + (value.ok ? 300000 : 15000) };
        pending = null;
      }
      return value;
    })();
    return current.promise;
  };
}

// CLI-wide failures cannot be fixed by changing models. A catalog entry alone
// does not prove that this account still has quota for it.
export function modelFailure(message) {
  if (/ENOENT|EACCES|sign in|login|unauthenticated|invalid credentials|not logged|network|ECONN|ENOTFOUND|fetch failed/i.test(message)) return '';
  if (/(?:account|global|project|user|shared|overall|all models|5.hour).*?(?:limit|quota|exhaust|credit)|(?:quota|limit).*?(?:account|project|all models|5.hour)|out of credits/i.test(message)) return '';
  if (/invalid model selection|unknown model|no such model|model.*(?:not (?:found|recognized|available|supported|enabled|allowed)|unavailable|disabled|denied|access|permission|deprecated|removed|does not exist|retired)|(?:access|permission|denied|not allowed).*model/i.test(message)) return '模型不可用';
  if (/quota|rate.?limit|429|resource.exhausted|too many requests/i.test(message)) return '模型限额';
  if (/capacity|overloaded|503|temporarily unavailable|invalid or empty JSON/i.test(message)) return '暂时不可用';
  return '';
}

export function alternatives(primary, models, preference) {
  const ids = new Set(models.map(m => m.id));
  // Automatic selection stays in Gemini Low. Other families/efforts require
  // explicit opt-in via a list. Do not retry another effort on the same family.
  const order = preference === 'auto'
    ? [AGY_DEFAULT, 'gemini-4-hydrogen-low', ...[...ids].filter(id => /^gemini-(?:4-)?[a-z0-9]+-low$/.test(id))]
    : preference.split(',').map(s => s.trim());
  const seen = new Set([family(primary)]);
  return order.filter(id => {
    if (!ids.has(id) || seen.has(family(id))) return false;
    seen.add(family(id));
    return true;
  });
}

const cooldowns = new Map();
export async function runAgy({ model, originalModel, preference, timeoutMs, check, signal, list, invoke, cooling = cooldowns }) {
  const deadline = Date.now() + timeoutMs;
  const enabled = preference !== 'off';
  const queue = [model];
  let reason = '', calls = 0, error;
  while (queue.length && calls < 3) {
    check();
    const id = queue.shift();
    const until = cooling.get(id) || 0;
    const canRestore = id === model && originalModel && originalModel !== model;
    if (!enabled || until <= Date.now()) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      calls++;
      try {
        const result = await invoke(id, remaining);
        check();
        if (!result.parsed) throw new Error('Invalid or empty JSON output from agy');
        cooling.delete(id);
        return { ...result, switchReason: reason };
      } catch (err) {
        check();
        if (err.name === 'AbortError') throw err;
        const why = modelFailure(err.message);
        // Free Play may request an effort slug absent from this account's catalog.
        // Restore the configured ID before discovering other families, even with auto fallback off.
        const restore = canRestore && (why === '模型不可用' || /invalid model|unsupported model|unknown slug/i.test(err.message));
        if (!restore && (!enabled || !why)) throw err;
        error = err;
        cooling.set(id, Date.now() + (why === '暂时不可用' ? 15000 : 120000));
        reason ||= id + ' · ' + (why || '模型不可用');
        if (restore) {
          queue.push(originalModel);
          continue;
        }
      }
    } else {
      reason ||= id + ' · 冷却中';
      if (canRestore) {
        queue.push(originalModel);
        continue;
      }
    }
    if ((id === model || id === originalModel) && deadline > Date.now()) {
      // Wait for the shared list only within this plan's remaining budget.
      let timer, abort;
      const limit = new Promise(resolve => {
        abort = () => resolve({ models: [] });
        signal?.addEventListener('abort', abort, { once: true });
        timer = setTimeout(abort, Math.max(0, deadline - Date.now()));
      });
      try {
        const { models } = await Promise.race([list(), limit]);
        check();
        queue.push(...alternatives(model, models, preference));
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
    }
  }
  throw error || new Error(reason || 'agy timeout');
}
