/**
 * 小米 MiMo 语音与多模态通信模块（bot/src/mimoSpeech.js）
 * - 自动读取环境变量或 ~/.dsh/.credentials.yaml 中的 XIAOMI_API_KEY（绝不打印或暴露密钥）
 * - 支持直连优先 + HTTP_PROXY/HTTPS_PROXY CONNECT 隧道回退
 * - 提供 Mia TTS 语音合成（48kHz 单声道 Int16Array + 24 条 LRU 缓存）与 ASR 语音识别
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_MIMO_BASE_URL = 'https://api.xiaomimimo.com/v1';
const DEFAULT_MOOD_STYLE = '甜美俏皮、自然温柔的二次元猫娘少女';
const TTS_CACHE_MAX_ENTRIES = 24;
const ttsLruCache = new Map();

/** 安全解析小米 MiMo API Key（绝不打印或写入日志） */
export function resolveMiMoApiKey() {
  const fromEnv = (process.env.MIMO_API_KEY || process.env.XIAOMI_API_KEY || '').trim();
  if (fromEnv) return fromEnv;

  const credPath = path.join(os.homedir(), '.dsh', '.credentials.yaml');
  try {
    if (!fs.existsSync(credPath)) return '';
    const raw = fs.readFileSync(credPath, 'utf-8');
    const match = raw.match(/^\s*XIAOMI_API_KEY:\s*(\S+)\s*$/m);
    if (!match) return '';
    return match[1].replace(/^['"]|['"]$/g, '').trim();
  } catch {
    return '';
  }
}

export function getMiMoBaseUrl() {
  return (process.env.MIMO_BASE_URL || DEFAULT_MIMO_BASE_URL).replace(/\/+$/, '');
}

function getProxyUrl() {
  return (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '').trim();
}

function buildMiMoHeaders(apiKey, bodyLength) {
  return {
    'Content-Type': 'application/json',
    'Content-Length': String(bodyLength),
    'api-key': apiKey,
    Authorization: `Bearer ${apiKey}`,
    'User-Agent': 'Mozilla/5.0',
  };
}

function httpsJsonRequest(urlObj, payloadBuf, headers, { socket = null, timeoutMs = 25000 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };

    const isHttp = urlObj.protocol === 'http:';
    const transport = isHttp ? http : https;
    const defaultPort = isHttp ? 80 : 443;
    const reqOpts = {
      protocol: urlObj.protocol,
      hostname: urlObj.hostname,
      port: urlObj.port ? Number(urlObj.port) : defaultPort,
      path: `${urlObj.pathname}${urlObj.search}`,
      method: 'POST',
      headers,
      timeout: timeoutMs,
      ...(socket ? { socket, agent: false, ...(isHttp ? {} : { servername: urlObj.hostname }) } : {}),
    };

    const req = transport.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', (err) => done(err));
      res.on('aborted', () => done(new Error('MiMo response aborted')));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf-8');
        if (res.statusCode < 200 || res.statusCode >= 300) {
          done(new Error(`MiMo HTTP ${res.statusCode}: ${text.slice(0, 200)}`));
          return;
        }
        try {
          done(null, JSON.parse(text));
        } catch (err) {
          done(new Error(`MiMo JSON parse failed: ${err.message}`));
        }
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error(`MiMo request timed out after ${timeoutMs}ms`));
    });
    req.on('error', (err) => done(err));
    req.write(payloadBuf);
    req.end();
  });
}

function openConnectTunnel(proxyUrlStr, targetHost, targetPort, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let proxyUrl;
    try {
      proxyUrl = new URL(proxyUrlStr);
    } catch (err) {
      reject(err);
      return;
    }

    const proxyMod = proxyUrl.protocol === 'https:' ? https : http;
    const proxyHeaders = {
      Host: `${targetHost}:${targetPort}`,
    };
    if (proxyUrl.username || proxyUrl.password) {
      const auth = Buffer.from(
        `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`
      ).toString('base64');
      proxyHeaders['Proxy-Authorization'] = `Basic ${auth}`;
    }

    let settled = false;
    const req = proxyMod.request({
      hostname: proxyUrl.hostname,
      port: proxyUrl.port ? Number(proxyUrl.port) : proxyUrl.protocol === 'https:' ? 443 : 80,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: proxyHeaders,
      timeout: timeoutMs,
    });

    req.on('connect', (res, socket) => {
      if (settled) {
        socket.destroy();
        return;
      }
      settled = true;
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Proxy CONNECT failed with HTTP ${res.statusCode}`));
        return;
      }
      resolve(socket);
    });

    req.on('timeout', () => {
      if (settled) return;
      settled = true;
      const err = new Error('Proxy CONNECT timeout');
      reject(err);
      req.destroy(err);
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });

    req.end();
  });
}

/** 发送 MiMo /chat/completions POST 请求（直连优先，失败自动回退代理隧道或 fetch） */
export async function postMiMoChatCompletion(body, { timeoutMs = 25000, apiKey: apiKeyOverride, baseUrl: baseUrlOverride } = {}) {
  const apiKey = (apiKeyOverride !== undefined && String(apiKeyOverride).trim())
    ? String(apiKeyOverride).trim()
    : resolveMiMoApiKey();
  if (!apiKey) {
    throw new Error('MiMo API key not configured');
  }

  const resolvedBaseUrl = (baseUrlOverride !== undefined && String(baseUrlOverride).trim())
    ? String(baseUrlOverride).trim().replace(/\/+$/, '')
    : getMiMoBaseUrl();
  const endpoint = `${resolvedBaseUrl}/chat/completions`;
  const urlObj = new URL(endpoint);
  const payloadBuf = Buffer.from(JSON.stringify(body), 'utf-8');
  const headers = buildMiMoHeaders(apiKey, payloadBuf.length);

  try {
    return await httpsJsonRequest(urlObj, payloadBuf, headers, { timeoutMs });
  } catch (directErr) {
    const proxyUrl = getProxyUrl();
    if (proxyUrl) {
      let tunnelSock = null;
      try {
        const targetPort = urlObj.port ? Number(urlObj.port) : (urlObj.protocol === 'http:' ? 80 : 443);
        tunnelSock = await openConnectTunnel(proxyUrl, urlObj.hostname, targetPort, Math.min(12000, timeoutMs));
        return await httpsJsonRequest(urlObj, payloadBuf, headers, { socket: tunnelSock, timeoutMs });
      } catch {
        // fall through to fetch fallback
      } finally {
        if (tunnelSock) {
          try { tunnelSock.destroy(); } catch {}
        }
      }
    }

    // 最终 fetch 回退
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-key': apiKey,
          Authorization: `Bearer ${apiKey}`,
          'User-Agent': 'Mozilla/5.0',
        },
        signal: controller.signal,
        body: payloadBuf,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`MiMo fetch HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }
      return await res.json();
    } catch (fetchErr) {
      throw directErr?.message ? directErr : fetchErr;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 纯 JS 解析 RIFF WAV（支持 PCM 16/24/32-bit 与 IEEE Float 32-bit，单/双声道） */
export function parseWavToMonoFloat(wavBuffer) {
  if (!Buffer.isBuffer(wavBuffer) || wavBuffer.length < 44) {
    throw new Error('Invalid WAV buffer');
  }
  if (wavBuffer.toString('ascii', 0, 4) !== 'RIFF' || wavBuffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Not a RIFF/WAVE file');
  }

  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 24000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;

    if (chunkId === 'fmt ' && payloadStart + 16 <= wavBuffer.length) {
      audioFormat = wavBuffer.readUInt16LE(payloadStart);
      numChannels = wavBuffer.readUInt16LE(payloadStart + 2);
      sampleRate = wavBuffer.readUInt32LE(payloadStart + 4);
      bitsPerSample = wavBuffer.readUInt16LE(payloadStart + 14);
    } else if (chunkId === 'data') {
      dataOffset = payloadStart;
      dataSize = Math.min(chunkSize, wavBuffer.length - payloadStart);
      break;
    }

    offset = payloadStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataSize <= 0) {
    throw new Error('WAV missing data chunk');
  }
  if (!Number.isInteger(numChannels) || numChannels < 1 || numChannels > 8) {
    throw new Error(`Invalid WAV numChannels=${numChannels}`);
  }
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
    throw new Error(`Invalid WAV sampleRate=${sampleRate}`);
  }

  const bytesPerSample = Math.max(1, bitsPerSample >> 3);
  const frameBytes = bytesPerSample * Math.max(1, numChannels);
  const totalFrames = Math.floor(dataSize / frameBytes);
  const mono = new Float32Array(totalFrames);

  for (let f = 0; f < totalFrames; f++) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const pos = dataOffset + f * frameBytes + ch * bytesPerSample;
      let sample = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        sample = wavBuffer.readFloatLE(pos);
      } else if (audioFormat === 1 && bitsPerSample === 16) {
        sample = wavBuffer.readInt16LE(pos) / 32768;
      } else if (audioFormat === 1 && bitsPerSample === 24) {
        const b0 = wavBuffer[pos];
        const b1 = wavBuffer[pos + 1];
        const b2 = wavBuffer[pos + 2];
        let v = b0 | (b1 << 8) | (b2 << 16);
        if (v & 0x800000) v |= ~0xffffff;
        sample = v / 8388608;
      } else if (audioFormat === 1 && bitsPerSample === 32) {
        sample = wavBuffer.readInt32LE(pos) / 2147483648;
      } else if (audioFormat === 1 && bitsPerSample === 8) {
        sample = (wavBuffer[pos] - 128) / 128;
      } else {
        throw new Error(`Unsupported WAV format=${audioFormat} bits=${bitsPerSample}`);
      }
      sum += sample;
    }
    mono[f] = sum / numChannels;
  }

  return { samples: mono, sampleRate };
}

/** 线性插值重采样到 48kHz + 软限幅防削波输出 Int16Array */
export function resampleTo48kInt16(floatSamples, srcRate) {
  if (!floatSamples || !floatSamples.length) return new Int16Array(0);
  const targetRate = 48000;
  const outLen = srcRate === targetRate
    ? floatSamples.length
    : Math.max(1, Math.round((floatSamples.length * targetRate) / srcRate));

  const resampled = new Float32Array(outLen);
  let peak = 0;

  if (srcRate === targetRate) {
    for (let i = 0; i < outLen; i++) {
      const v = floatSamples[i];
      resampled[i] = v;
      const abs = Math.abs(v);
      if (abs > peak) peak = abs;
    }
  } else {
    const ratio = srcRate / targetRate;
    const maxIdx = floatSamples.length - 1;
    for (let i = 0; i < outLen; i++) {
      const srcPos = i * ratio;
      const i0 = Math.floor(srcPos);
      const i1 = Math.min(maxIdx, i0 + 1);
      const frac = srcPos - i0;
      const v = floatSamples[i0] * (1 - frac) + floatSamples[i1] * frac;
      resampled[i] = v;
      const abs = Math.abs(v);
      if (abs > peak) peak = abs;
    }
  }

  // 软防削波缩放
  const gain = peak > 0.96 ? 0.94 / peak : 1.0;
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    let s = resampled[i] * gain;
    if (Math.abs(s) > 0.92) {
      s = Math.tanh(s);
    }
    out[i] = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
  }
  return out;
}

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

export function sanitizeTtsText(text) {
  return String(text || '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 合成 Mia 48kHz 单声道 Int16Array 语音（带 24 条 LRU 缓存） */
export async function synthesizeMiaPcm48k(text, { moodStyle, voice } = {}) {
  const cleanText = sanitizeTtsText(text);
  if (!cleanText) return new Int16Array(0);

  const resolvedVoice = String(voice || process.env.MIMO_TTS_VOICE || 'Mia').trim();
  const resolvedStyle = String(moodStyle || DEFAULT_MOOD_STYLE).trim();
  const cacheKey = `${resolvedVoice}|${resolvedStyle}|${cleanText}`;

  const cached = getLruEntry(cacheKey);
  if (cached) {
    return new Int16Array(cached);
  }

  const data = await postMiMoChatCompletion(
    {
      model: process.env.MIMO_TTS_MODEL || 'mimo-v2.5-tts',
      messages: [
        {
          role: 'assistant',
          content: `<style>${resolvedStyle}</style>${cleanText}`,
        },
      ],
      audio: {
        voice: resolvedVoice,
        format: 'wav',
      },
    },
    { timeoutMs: 25000 }
  );

  const audioDataRaw = data?.choices?.[0]?.message?.audio?.data;
  if (!audioDataRaw || typeof audioDataRaw !== 'string') {
    throw new Error('MiMo TTS response missing audio.data');
  }

  const base64Clean = audioDataRaw.replace(/^data:audio\/[^;]+;base64,/, '').trim();
  const wavBuf = Buffer.from(base64Clean, 'base64');
  const { samples, sampleRate } = parseWavToMonoFloat(wavBuf);
  const pcm48k = resampleTo48kInt16(samples, sampleRate);

  setLruEntry(cacheKey, pcm48k);
  return new Int16Array(pcm48k);
}

/** 将 48kHz 单声道 Int16Array 经 3-tap 盒式抗混叠降采样至 16kHz 并封装为 44 字节 RIFF WAV */
function downsample48kTo16kWav(int16Samples48k) {
  const outCount = Math.floor(int16Samples48k.length / 3);
  const pcmBytes = outCount * 2;
  const wavBuf = Buffer.alloc(44 + pcmBytes);

  wavBuf.write('RIFF', 0, 'ascii');
  wavBuf.writeUInt32LE(36 + pcmBytes, 4);
  wavBuf.write('WAVE', 8, 'ascii');
  wavBuf.write('fmt ', 12, 'ascii');
  wavBuf.writeUInt32LE(16, 16); // PCM fmt chunk size
  wavBuf.writeUInt16LE(1, 20);  // PCM format
  wavBuf.writeUInt16LE(1, 22);  // mono
  wavBuf.writeUInt32LE(16000, 24); // sampleRate
  wavBuf.writeUInt32LE(32000, 28); // byteRate = 16000 * 1 * 2
  wavBuf.writeUInt16LE(2, 32);  // blockAlign
  wavBuf.writeUInt16LE(16, 34); // bitsPerSample
  wavBuf.write('data', 36, 'ascii');
  wavBuf.writeUInt32LE(pcmBytes, 40);

  for (let i = 0; i < outCount; i++) {
    const idx = i * 3;
    const avg = Math.round((int16Samples48k[idx] + int16Samples48k[idx + 1] + int16Samples48k[idx + 2]) / 3);
    wavBuf.writeInt16LE(Math.max(-32768, Math.min(32767, avg)), 44 + i * 2);
  }
  return wavBuf;
}

function computeNormalizedRms(samples) {
  if (!samples || !samples.length) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const n = samples[i] / 32768;
    sumSq += n * n;
  }
  return Math.sqrt(sumSq / samples.length);
}

/** 识别 48kHz 单声道 Int16Array 语音，静音或纯标点噪声返回空字符串 */
export async function transcribePcm48k(int16Samples48k, { language = 'auto' } = {}) {
  if (!int16Samples48k || int16Samples48k.length < 4800) {
    return '';
  }

  const rms = computeNormalizedRms(int16Samples48k);
  if (rms < 0.006) {
    return '';
  }

  const wav16k = downsample48kTo16kWav(int16Samples48k);
  const b64 = wav16k.toString('base64');

  const data = await postMiMoChatCompletion(
    {
      model: process.env.MIMO_ASR_MODEL || 'mimo-v2.5-asr',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'input_audio',
              input_audio: {
                data: `data:audio/wav;base64,${b64}`,
                format: 'wav',
              },
            },
          ],
        },
      ],
      asr_options: { language },
    },
    { timeoutMs: 25000 }
  );

  const rawContent = data?.choices?.[0]?.message?.content;
  let text = '';
  if (typeof rawContent === 'string') {
    text = rawContent;
  } else if (Array.isArray(rawContent)) {
    text = rawContent.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('');
  }

  const trimmed = text.replace(/[\r\n]+/g, ' ').trim();
  if (!trimmed || /^[\s\p{P}\p{S}]+$/u.test(trimmed)) {
    return '';
  }
  return trimmed;
}
