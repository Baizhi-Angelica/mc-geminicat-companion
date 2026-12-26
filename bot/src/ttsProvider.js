/**
 * 可替换 TTS 语音合成抽象层（bot/src/ttsProvider.js）
 * - 默认启用内置动森语音（TTS_ENABLED=true, TTS_PROVIDER=mori_animalese），零外部依赖、零素材、本地毫秒级合成
 * - 支持多后端热切换：
 *   - mori_animalese: 内置 Mori 动森语（默认，Peppy 元气 · 语速 60% · 音高 95% · 音量 75%）
 *   - disabled: 关闭语音输出（保留 ASR 听写）
 *   - openai_compatible: 兼容 OpenAI /v1/audio/speech（FishSpeech / CosyVoice / GPT-SoVITS / OpenAI）
 *   - http_custom: 自定义 HTTP JSON / 音频流接口
 *   - mimo: 小米 MiMo Mia（复用 mimoSpeech.js）
 * - 统一输出 48kHz 单声道 Int16Array，内置 24 条 LRU 缓存，永不返回或打印 API Key
 */
import { createHash } from 'node:crypto';
import {
  parseWavToMonoFloat,
  resampleTo48kInt16,
  resolveMiMoApiKey,
  sanitizeTtsText,
  synthesizeMiaPcm48k,
} from './mimoSpeech.js';
import {
  MORI_DEFAULT_SETTINGS,
  normalizeMoriPreset,
  synthesizeMoriAnimalesePcm48k,
} from './moriAnimalese.js';

const TTS_CACHE_MAX_ENTRIES = 24;
const ttsLruCache = new Map();
const SUPPORTED_PROVIDERS = new Set([
  'mori_animalese',
  'disabled',
  'openai_compatible',
  'http_custom',
  'mimo',
]);

function getLruEntry(key) {
  if (!ttsLruCache.has(key)) return null;
  const val = ttsLruCache.get(key);
  ttsLruCache.delete(key);
  ttsLruCache.set(key, val);
  return val;
}

function setLruEntry(key, val) {
  if (ttsLruCache.has(key)) {
    ttsLruCache.delete(key);
  } else if (ttsLruCache.size >= TTS_CACHE_MAX_ENTRIES) {
    const oldestKey = ttsLruCache.keys().next().value;
    if (oldestKey !== undefined) ttsLruCache.delete(oldestKey);
  }
  ttsLruCache.set(key, val);
}

function parseExtraHeaders(rawJson) {
  const s = String(rawJson || '').trim();
  if (!s) return {};
  try {
    const parsed = JSON.parse(s);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const headers = {};
    for (const [k, v] of Object.entries(parsed)) {
      const key = String(k || '').trim();
      if (!key || v === undefined || v === null) continue;
      headers[key] = String(v);
    }
    return headers;
  } catch {
    return {};
  }
}

function isWavBuffer(buf) {
  return (
    Buffer.isBuffer(buf) &&
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WAVE'
  );
}

function pcmInt16LeTo48kInt16(buf, sampleRate) {
  const sampleCount = Math.floor(buf.length / 2);
  if (sampleCount <= 0) return new Int16Array(0);
  const floats = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    floats[i] = buf.readInt16LE(i * 2) / 32768;
  }
  return resampleTo48kInt16(floats, sampleRate);
}

function decodeAudioBufferTo48kInt16(buf, { format = 'wav', sampleRate = 24000 } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new Error('Empty audio response');
  }
  if (isWavBuffer(buf)) {
    const { samples, sampleRate: wavRate } = parseWavToMonoFloat(buf);
    return resampleTo48kInt16(samples, wavRate);
  }
  if (format === 'pcm') {
    return pcmInt16LeTo48kInt16(buf, sampleRate);
  }
  throw new Error('Response is neither RIFF/WAVE nor configured raw PCM');
}

function resolveOpenAiSpeechUrl(baseUrl) {
  const trimmed = String(baseUrl || '').trim();
  if (!trimmed) return '';
  if (/\/v1\/?$/i.test(trimmed)) {
    return `${trimmed.replace(/\/+$/, '')}/audio/speech`;
  }
  return trimmed;
}

/** 读取 TTS 配置（环境变量 + 可选运行时覆盖；默认启用内置动森语音） */
export function getTtsConfig(overrides = {}) {
  const cleanOverrides = {};
  if (overrides && typeof overrides === 'object') {
    for (const [k, v] of Object.entries(overrides)) {
      if (v !== undefined && v !== null) {
        cleanOverrides[k] = v;
      }
    }
  }

  const rawEnabled = cleanOverrides.enabled ?? process.env.TTS_ENABLED ?? true;
  const enabled = !['false', '0', 'off', 'no'].includes(String(rawEnabled).trim().toLowerCase());

  const rawProvider = String(
    cleanOverrides.provider ?? (process.env.TTS_PROVIDER || 'mori_animalese')
  )
    .trim()
    .toLowerCase();
  const provider = SUPPORTED_PROVIDERS.has(rawProvider)
    ? rawProvider
    : rawProvider || 'mori_animalese';

  const rawFormat = String(cleanOverrides.format ?? process.env.TTS_FORMAT ?? 'wav')
    .trim()
    .toLowerCase();
  const format = rawFormat === 'pcm' ? 'pcm' : 'wav';

  const sampleRateRaw = Number(cleanOverrides.sampleRate ?? process.env.TTS_SAMPLE_RATE ?? 24000) || 24000;
  const sampleRate = Math.max(8000, Math.min(96000, Math.round(sampleRateRaw)));

  const timeoutRaw = Number(cleanOverrides.timeoutMs ?? process.env.TTS_TIMEOUT_MS ?? 25000) || 25000;
  const timeoutMs = Math.max(3000, Math.min(60000, Math.round(timeoutRaw)));

  const moriPreset = normalizeMoriPreset(
    cleanOverrides.moriPreset ?? process.env.TTS_MORI_PRESET ?? MORI_DEFAULT_SETTINGS.preset
  );
  const moriSpeedRaw = Number(
    cleanOverrides.moriSpeed ?? process.env.TTS_MORI_SPEED ?? MORI_DEFAULT_SETTINGS.speed
  );
  const moriSpeed = Math.max(
    60,
    Math.min(160, Math.round(Number.isFinite(moriSpeedRaw) ? moriSpeedRaw : MORI_DEFAULT_SETTINGS.speed))
  );
  const moriPitchRaw = Number(
    cleanOverrides.moriPitch ?? process.env.TTS_MORI_PITCH ?? MORI_DEFAULT_SETTINGS.pitch
  );
  const moriPitch = Math.max(
    70,
    Math.min(140, Math.round(Number.isFinite(moriPitchRaw) ? moriPitchRaw : MORI_DEFAULT_SETTINGS.pitch))
  );
  const moriVolumeRaw = Number(
    cleanOverrides.moriVolume ?? (process.env.TTS_MORI_VOLUME?.trim() || MORI_DEFAULT_SETTINGS.volume)
  );
  const moriVolume = Math.max(
    0,
    Math.min(100, Math.round(Number.isFinite(moriVolumeRaw) ? moriVolumeRaw : MORI_DEFAULT_SETTINGS.volume))
  );

  return {
    enabled: enabled && provider !== 'disabled',
    provider,
    baseUrl: String(cleanOverrides.baseUrl ?? process.env.TTS_BASE_URL ?? '').trim(),
    apiKey: String(cleanOverrides.apiKey ?? process.env.TTS_API_KEY ?? '').trim(),
    model: String(cleanOverrides.model ?? process.env.TTS_MODEL ?? '').trim(),
    voice: String(cleanOverrides.voice ?? process.env.TTS_VOICE ?? '').trim(),
    format,
    sampleRate,
    timeoutMs,
    extraHeadersJson: String(
      cleanOverrides.extraHeadersJson ?? process.env.TTS_EXTRA_HEADERS_JSON ?? ''
    ).trim(),
    moriPreset,
    moriSpeed,
    moriPitch,
    moriVolume,
  };
}

// 试听只临时启用本次选中的音色，不修改全局开关或保存凭据。
export function getTtsPreviewConfig(payload, live = getTtsConfig()) {
  const draft = payload.ttsConfig ?? payload;
  const provider = draft.provider ?? draft.ttsProvider;
  const cfg = getTtsConfig({
    ...live,
    ...draft,
    provider: provider ?? live.provider,
    enabled: provider ? true : live.enabled,
    apiKey: draft.apiKey?.trim() || live.apiKey,
  });
  if (cfg.baseUrl !== live.baseUrl) {
    cfg.apiKey = draft.apiKey?.trim() || '';
    cfg.extraHeadersJson = '';
  }
  return cfg;
}

/** 返回脱敏后的 TTS 状态（绝不返回 apiKey 原文） */
export function getPublicTtsStatus(overrides = {}) {
  const cfg = getTtsConfig(overrides);
  const mimoKeyReady = cfg.provider === 'mimo' && Boolean(cfg.apiKey || resolveMiMoApiKey());
  const ready = Boolean(
    cfg.enabled &&
      cfg.provider !== 'disabled' &&
      SUPPORTED_PROVIDERS.has(cfg.provider) &&
      (cfg.provider === 'mori_animalese' || mimoKeyReady || (cfg.provider !== 'mimo' && Boolean(cfg.baseUrl)))
  );
  return {
    enabled: cfg.enabled,
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    voice: cfg.voice,
    format: cfg.format,
    sampleRate: cfg.sampleRate,
    moriPreset: cfg.moriPreset,
    moriSpeed: cfg.moriSpeed,
    moriPitch: cfg.moriPitch,
    moriVolume: cfg.moriVolume,
    apiKeyConfigured: Boolean(cfg.apiKey || (cfg.provider === 'mimo' && resolveMiMoApiKey())),
    ready,
  };
}

/** 当前是否已开启且配置了可用的 TTS 提供方 */
export function isTtsEnabled(overrides = {}) {
  return getPublicTtsStatus(overrides).ready;
}

const MAX_TTS_RESPONSE_BYTES = 16 * 1024 * 1024;

async function readResponseBufferWithLimit(res, maxBytes = MAX_TTS_RESPONSE_BYTES) {
  const contentLen = Number(res.headers.get('content-length'));
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    throw new Error(`TTS response too large (${contentLen} bytes > ${maxBytes})`);
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`TTS response too large (${buf.length} bytes > ${maxBytes})`);
    }
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch {}
      throw new Error(`TTS response too large (>${maxBytes} bytes)`);
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return Buffer.concat(chunks, total);
}

async function fetchWithTimeout(url, options, timeoutMs, onResponse) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    return typeof onResponse === 'function' ? await onResponse(res) : res;
  } finally {
    clearTimeout(timer);
  }
}

/** 统一合成 48kHz 单声道 Int16Array PCM，返回 { ok, pcm, reason, provider } */
export async function synthesizeTtsPcm48k(text, { moodStyle, configOverride } = {}) {
  const cfg = getTtsConfig(configOverride);

  if (!cfg.enabled || cfg.provider === 'disabled') {
    return { ok: false, pcm: null, reason: 'tts_disabled', provider: cfg.provider };
  }

  const cleanText = sanitizeTtsText(text);
  if (!cleanText) {
    return { ok: false, pcm: null, reason: 'empty_text', provider: cfg.provider };
  }

  // 换密钥试听同一句话时，不能复用旧凭据的合成结果。
  const apiKey = cfg.apiKey || (cfg.provider === 'mimo' ? resolveMiMoApiKey() : '');
  const keyId = createHash('sha256').update(JSON.stringify([apiKey, cfg.extraHeadersJson])).digest('hex');
  const cacheKey =
    cfg.provider === 'mori_animalese'
      ? `mori_animalese|${cfg.moriPreset}|${cfg.moriSpeed}|${cfg.moriPitch}|${cfg.moriVolume}|${moodStyle || ''}|${cleanText}`
      : `${keyId}|${cfg.provider}|${cfg.baseUrl}|${cfg.model}|${cfg.voice}|${cfg.format}|${cfg.sampleRate}|${moodStyle || ''}|${cleanText}`;
  const cached = getLruEntry(cacheKey);
  if (cached) {
    return {
      ok: true,
      pcm: new Int16Array(cached),
      reason: null,
      provider: cfg.provider,
    };
  }

  try {
    if (cfg.provider === 'mori_animalese') {
      if (!cfg.moriVolume) {
        return { ok: false, pcm: null, reason: 'mori_volume_zero', provider: cfg.provider };
      }
      const pcm = synthesizeMoriAnimalesePcm48k(cleanText, {
        preset: cfg.moriPreset,
        speed: cfg.moriSpeed,
        pitch: cfg.moriPitch,
        volume: cfg.moriVolume,
        moodStyle,
      });
      if (!pcm || !pcm.length) {
        return { ok: false, pcm: null, reason: 'empty_pcm', provider: 'mori_animalese' };
      }
      setLruEntry(cacheKey, pcm);
      return { ok: true, pcm: new Int16Array(pcm), reason: null, provider: 'mori_animalese' };
    }

    if (cfg.provider === 'mimo') {
      const pcm = await synthesizeMiaPcm48k(cleanText, {
        moodStyle,
        ...(cfg.voice ? { voice: cfg.voice } : {}),
        ...(cfg.model ? { model: cfg.model } : {}),
        apiKey,
        ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}),
      });
      if (!pcm || !pcm.length) {
        return { ok: false, pcm: null, reason: 'empty_pcm', provider: 'mimo' };
      }
      setLruEntry(cacheKey, pcm);
      return { ok: true, pcm: new Int16Array(pcm), reason: null, provider: 'mimo' };
    }

    if (cfg.provider === 'openai_compatible') {
      if (!cfg.baseUrl) {
        return {
          ok: false,
          pcm: null,
          reason: 'tts_base_url_not_configured',
          provider: cfg.provider,
        };
      }
      const endpoint = resolveOpenAiSpeechUrl(cfg.baseUrl);
      const headers = {
        ...parseExtraHeaders(cfg.extraHeadersJson),
        'Content-Type': 'application/json',
      };
      if (cfg.apiKey) {
        headers.Authorization = `Bearer ${cfg.apiKey}`;
      }

      const fetched = await fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: cfg.model || 'tts-1',
            input: cleanText,
            voice: cfg.voice || 'alloy',
            response_format: cfg.format === 'pcm' ? 'pcm' : 'wav',
          }),
        },
        cfg.timeoutMs,
        async (res) => {
          if (!res.ok) {
            const errText = await res.text().catch(() => '');
            return { ok: false, status: res.status, errText };
          }
          const rawBuf = await readResponseBufferWithLimit(res);
          return { ok: true, rawBuf };
        }
      );
      if (!fetched.ok) {
        return {
          ok: false,
          pcm: null,
          reason: `http_${fetched.status}${fetched.errText ? `: ${fetched.errText.slice(0, 160)}` : ''}`,
          provider: cfg.provider,
        };
      }

      const rawBuf = fetched.rawBuf;
      const pcm48k = decodeAudioBufferTo48kInt16(rawBuf, {
        format: cfg.format,
        sampleRate: cfg.sampleRate,
      });
      if (!pcm48k.length) {
        return { ok: false, pcm: null, reason: 'empty_pcm', provider: cfg.provider };
      }
      setLruEntry(cacheKey, pcm48k);
      return { ok: true, pcm: new Int16Array(pcm48k), reason: null, provider: cfg.provider };
    }

    if (cfg.provider === 'http_custom') {
      if (!cfg.baseUrl) {
        return {
          ok: false,
          pcm: null,
          reason: 'tts_base_url_not_configured',
          provider: cfg.provider,
        };
      }
      const headers = {
        ...parseExtraHeaders(cfg.extraHeadersJson),
        'Content-Type': 'application/json',
      };
      if (cfg.apiKey) {
        headers.Authorization = `Bearer ${cfg.apiKey}`;
      }

      const fetched = await fetchWithTimeout(
        cfg.baseUrl,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            text: cleanText,
            voice: cfg.voice,
            model: cfg.model,
            style: moodStyle || '',
            format: cfg.format,
          }),
        },
        cfg.timeoutMs,
        async (res) => {
          if (!res.ok) {
            const errText = await res.text().catch(() => '');
            return { ok: false, status: res.status, errText };
          }
          const contentType = String(res.headers.get('content-type') || '').toLowerCase();
          const rawBuf = await readResponseBufferWithLimit(res);
          return { ok: true, contentType, rawBuf };
        }
      );
      if (!fetched.ok) {
        return {
          ok: false,
          pcm: null,
          reason: `http_${fetched.status}${fetched.errText ? `: ${fetched.errText.slice(0, 160)}` : ''}`,
          provider: cfg.provider,
        };
      }

      let audioBuf;
      let effectiveSampleRate = cfg.sampleRate;
      if (fetched.contentType.includes('application/json')) {
        const json = JSON.parse(fetched.rawBuf.toString('utf-8'));
        const b64Raw = json?.audio_base64 || json?.audio || json?.data;
        if (!b64Raw || typeof b64Raw !== 'string') {
          return {
            ok: false,
            pcm: null,
            reason: 'json_missing_audio_base64',
            provider: cfg.provider,
          };
        }
        const b64Clean = b64Raw.replace(/^data:audio\/[^;]+;base64,/i, '').trim();
        audioBuf = Buffer.from(b64Clean, 'base64');
        const jsonRate = Number(json?.sample_rate || json?.sampleRate);
        if (Number.isFinite(jsonRate) && jsonRate >= 8000 && jsonRate <= 96000) {
          effectiveSampleRate = Math.round(jsonRate);
        }
      } else {
        audioBuf = fetched.rawBuf;
      }

      const pcm48k = decodeAudioBufferTo48kInt16(audioBuf, {
        format: cfg.format,
        sampleRate: effectiveSampleRate,
      });
      if (!pcm48k.length) {
        return { ok: false, pcm: null, reason: 'empty_pcm', provider: cfg.provider };
      }
      setLruEntry(cacheKey, pcm48k);
      return { ok: true, pcm: new Int16Array(pcm48k), reason: null, provider: cfg.provider };
    }

    return {
      ok: false,
      pcm: null,
      reason: `unsupported_tts_provider:${cfg.provider}`,
      provider: cfg.provider,
    };
  } catch (err) {
    return {
      ok: false,
      pcm: null,
      reason: err?.message || 'tts_synthesis_failed',
      provider: cfg.provider,
    };
  }
}
