/**
 * Simple Voice Chat 2.6.27 精确二进制协议客户端（bot/src/voiceChatClient.js）
 * - TCP Plugin Channel 握手（minecraft:register + voicechat:request_secret + voicechat:secret + voicechat:update_state）
 * - AES-128-GCM 加密与 0xFF 帧头 UDP 隧道（Authenticate -> ConnectionCheck -> KeepAlive）
 * - 3D 距离与语音能量门控、播报回声保护、静音及断流自动断句
 * - 48kHz Opus 960 样本/20ms 漂移补偿推流播报 TTS 语音
 */
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { transcribePcm48k } from './mimoSpeech.js';
import { synthesizeTtsPcm48k, getPublicTtsStatus } from './ttsProvider.js';

const require = createRequire(import.meta.url);
let OpusScriptCtor = null;
try {
  const mod = await import('opusscript');
  OpusScriptCtor = mod?.default || mod;
} catch {
  try {
    OpusScriptCtor = require('opusscript');
  } catch {
    OpusScriptCtor = null;
  }
}

const COMPATIBILITY_VERSION = 20;
const SAMPLE_RATE = 48000;
const CHANNELS = 1;
const FRAME_SIZE = 960; // 20ms @ 48kHz
const MAGIC_BYTE = 0xff;

// Simple Voice Chat 2.6.27 UDP Packet IDs
const PKT_MIC = 1;
const PKT_PLAYER_SOUND = 2;
const PKT_AUTHENTICATE = 5;
const PKT_AUTHENTICATE_ACK = 6;
const PKT_KEEP_ALIVE = 8;
const PKT_CONNECTION_CHECK = 9;
const PKT_CONNECTION_CHECK_ACK = 10;

function writeVarInt(value) {
  let v = value >>> 0;
  const bytes = [];
  while (true) {
    if ((v & ~0x7f) === 0) {
      bytes.push(v);
      break;
    }
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  return Buffer.from(bytes);
}

function readVarInt(buf, offset = 0) {
  let numRead = 0;
  let result = 0;
  let byte = 0;
  do {
    if (offset + numRead >= buf.length) {
      throw new Error('VarInt out of bounds');
    }
    byte = buf[offset + numRead];
    result |= (byte & 0x7f) << (7 * numRead);
    numRead += 1;
    if (numRead > 5) {
      throw new Error('VarInt too big');
    }
  } while ((byte & 0x80) !== 0);
  return { value: result, bytesRead: numRead };
}

function writeInt64BE(seqBigInt) {
  const buf = Buffer.allocUnsafe(8);
  buf.writeBigInt64BE(BigInt(seqBigInt), 0);
  return buf;
}

function normalizeUuidHex(uuidStr) {
  return String(uuidStr || '').replace(/-/g, '').toLowerCase().trim();
}

export function normalizeEchoText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

export function isNoiseTranscript(text) {
  const norm = normalizeEchoText(text);
  return norm.length < 2 ||
    /^(?:[啊嗯呃额唔哦喔噢哎呀哈喵]+|雨声|水声|风声|杂音|噪音|噪声|背景音乐|音乐|掌声|静音|无语音|听不清|noise|silence|music|inaudible|backgroundnoise|nospeech)$/.test(norm) ||
    /^(?:谢谢|感谢)(?:大家)?(?:观看|收看|收听)|^字幕(?:由|组)|^(?:请勿模仿|请不吝点赞.*|thanks?forwatching)$/.test(norm);
}

function buildCharBigrams(str) {
  const bigrams = new Set();
  for (let i = 0; i < str.length - 1; i++) {
    bigrams.add(str.slice(i, i + 2));
  }
  return bigrams;
}

export function isLikelyEchoTranscript(transcript, recentSpoken, nowMs = Date.now(), windowMs = 25000) {
  const norm = normalizeEchoText(transcript);
  if (!norm) return true;
  if (!Array.isArray(recentSpoken) || recentSpoken.length === 0) return false;

  const normBigrams = norm.length >= 2 ? buildCharBigrams(norm) : null;
  const normChars = norm.length <= 6 ? new Set(norm) : null;

  for (const entry of recentSpoken) {
    if (!entry) continue;
    const ts = Number(entry.ts);
    if (!Number.isFinite(ts) || nowMs - ts > windowMs) continue;

    const spokenNorm = entry.norm ? String(entry.norm) : normalizeEchoText(entry.text);
    if (!spokenNorm) continue;

    if (norm === spokenNorm) return true;
    if (norm.length >= 2 && spokenNorm.length >= 2) {
      if (spokenNorm.includes(norm) || norm.includes(spokenNorm)) {
        return true;
      }
    }

    if (normBigrams && spokenNorm.length >= 2) {
      const spokenBigrams = buildCharBigrams(spokenNorm);
      if (normBigrams.size > 0 && spokenBigrams.size > 0) {
        let inter = 0;
        for (const bg of normBigrams) {
          if (spokenBigrams.has(bg)) inter += 1;
        }
        const containment = inter / normBigrams.size;
        const jaccard = inter / (normBigrams.size + spokenBigrams.size - inter);
        if (containment >= 0.5 || jaccard >= 0.5) {
          return true;
        }
      }
    }

    if (normChars && normChars.size > 0) {
      const spokenChars = new Set(spokenNorm);
      let charInter = 0;
      for (const ch of normChars) {
        if (spokenChars.has(ch)) charInter += 1;
      }
      if (charInter / normChars.size >= 0.72) {
        return true;
      }
    }
  }

  return false;
}

export function isDuplicateTranscript(transcript, recentAccepted, nowMs = Date.now(), windowMs = 4000) {
  const norm = normalizeEchoText(transcript);
  if (!norm) return true;
  if (!Array.isArray(recentAccepted) || recentAccepted.length === 0) return false;
  const effectiveWindow = Math.max(0, Number(windowMs) || 0);
  if (effectiveWindow <= 0) return false;
  for (const entry of recentAccepted) {
    if (!entry) continue;
    const ts = Number(entry.ts);
    if (!Number.isFinite(ts) || nowMs - ts > effectiveWindow) continue;
    const prevNorm = entry.norm ? String(entry.norm) : normalizeEchoText(entry.text);
    if (prevNorm && prevNorm === norm) return true;
  }
  return false;
}

// 普通转写只保留最新一条待办。停止、回家无需等待当前处理器。
export function createTranscriptDispatcher(handle) {
  let running = false;
  let pending = null;
  async function dispatch(item) {
    if (item.meta.priority) return handle(item);
    pending = item;
    if (running) return;
    running = true;
    try {
      while (pending) {
        const current = pending;
        pending = null;
        await handle(current);
      }
    } finally {
      running = false;
    }
  }
  return { dispatch, clear: () => { pending = null; } };
}

function parseSecretPacket(buf) {
  let offset = 0;
  const need = (n) => {
    if (offset + n > buf.length) {
      throw new Error(`SecretPacket truncated at offset ${offset}, need ${n}, len=${buf.length}`);
    }
  };

  need(16);
  const secret = Buffer.from(buf.subarray(offset, offset + 16));
  offset += 16;

  need(4);
  const serverPort = buf.readInt32BE(offset);
  offset += 4;

  need(16);
  const playerUUID = Buffer.from(buf.subarray(offset, offset + 16));
  offset += 16;

  need(1);
  const codec = buf.readUInt8(offset);
  offset += 1;

  need(4);
  const mtuSize = buf.readInt32BE(offset);
  offset += 4;

  need(8);
  const voiceChatDistance = buf.readDoubleBE(offset);
  offset += 8;

  need(4);
  const keepAlive = buf.readInt32BE(offset);
  offset += 4;

  need(1);
  const groupsEnabled = buf.readUInt8(offset) !== 0;
  offset += 1;

  const hostLen = readVarInt(buf, offset);
  offset += hostLen.bytesRead;
  need(hostLen.value);
  const voiceHost = buf.subarray(offset, offset + hostLen.value).toString('utf8');
  offset += hostLen.value;

  need(1);
  const allowRecording = buf.readUInt8(offset) !== 0;

  return {
    secret,
    serverPort,
    playerUUID,
    codec,
    mtuSize,
    voiceChatDistance,
    keepAlive,
    groupsEnabled,
    voiceHost,
    allowRecording,
  };
}

function parsePlayerSoundPacket(buf) {
  let offset = 0;
  if (buf.length < 16 + 16 + 1 + 8 + 4 + 1) {
    return null;
  }
  const channelId = Buffer.from(buf.subarray(offset, offset + 16));
  offset += 16;

  const senderUUID = Buffer.from(buf.subarray(offset, offset + 16));
  offset += 16;

  const lenInfo = readVarInt(buf, offset);
  offset += lenInfo.bytesRead;
  if (offset + lenInfo.value + 8 + 4 + 1 > buf.length) {
    return null;
  }
  const opusBytes = Buffer.from(buf.subarray(offset, offset + lenInfo.value));
  offset += lenInfo.value;

  const sequenceNumber = buf.readBigInt64BE(offset);
  offset += 8;

  const distance = buf.readFloatBE(offset);
  offset += 4;

  const flags = buf.readUInt8(offset);
  offset += 1;
  const whispering = (flags & 0x01) !== 0;
  const hasCategory = (flags & 0x02) !== 0;

  let category = null;
  if (hasCategory && offset < buf.length) {
    try {
      const catLen = readVarInt(buf, offset);
      offset += catLen.bytesRead;
      if (offset + catLen.value <= buf.length) {
        category = buf.subarray(offset, offset + catLen.value).toString('utf8');
      }
    } catch {
      category = null;
    }
  }

  return { channelId, senderUUID, opusBytes, sequenceNumber, distance, whispering, category };
}

// 去掉直流偏移，过零率过高的宽带噪声（如雨声）不计入有效语音。
function speechFrameRms(samples) {
  let sum = 0;
  let sumSq = 0;
  let crossings = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sum += v;
    sumSq += v * v;
    if (i && (v < 0) !== (samples[i - 1] < 0)) crossings++;
  }
  if (crossings > samples.length * 0.2) return 0;
  return Math.sqrt(Math.max(0, sumSq / samples.length - (sum / samples.length) ** 2));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function resolveVoiceSpeaker(bot, senderUuid) {
  const id = normalizeUuidHex(senderUuid);
  if (!id || [bot.player?.uuid, bot.entity?.uuid].some(uuid => normalizeUuidHex(uuid) === id)) return null;
  let onlyPlayer = null;
  let playerCount = 0;
  for (const p of Object.values(bot.players ?? {})) {
    if (!p?.username) continue;
    const matches = normalizeUuidHex(p.uuid) === id || normalizeUuidHex(p.entity?.uuid) === id;
    if (p.username.toLowerCase() === bot.username?.toLowerCase()) {
      if (matches) return null;
      continue;
    }
    if (matches) return p;
    onlyPlayer = p;
    playerCount++;
  }
  // 离线服的语音 UUID 和玩家列表可能不同。多人在线时绝不猜测。
  return playerCount === 1 ? onlyPlayer : null;
}

export function attachVoiceChatClient(
  bot,
  {
    isEnabled = () => true,
    getHearDistance = () => Number(process.env.VOICE_HEAR_MAX_DISTANCE || 20),
    getSpeakDistance = () => Number(process.env.VOICE_SPEAK_MAX_DISTANCE || 32),
    getMoodStyle = () => '甜美俏皮、自然温柔的二次元猫娘少女',
    getTtsConfig = () => ({}),
    getEpoch = () => 0,
    isAcceptingInput = () => true,
    echoWindowMs = Number(process.env.VOICE_ECHO_WINDOW_MS || 25000),
    duplicateWindowMs = Number(process.env.VOICE_DUPLICATE_WINDOW_MS || 10000),
    transcribeFn = transcribePcm48k,
    onTranscript = async () => {},
    isPriorityTranscript = () => false,
    onStateChange = () => {},
  } = {}
) {
  let stopped = false;
  let voiceSessionEpoch = 0;
  let handshakeTimer = null;
  let authRetryTimer = null;
  let checkRetryTimer = null;
  let keepAliveTimer = null;
  let udpSocket = null;

  let secret = null;
  let playerUUID = null;
  let serverPort = null;
  let keepAliveMs = 1000;
  let connected = false;
  let handshakeStage = 'init';
  let lastError = null;
  let lastSpeechError = null;

  let speaking = false;
  let activeSpeechToken = 0;
  let outSeq = 0n;
  let lastTranscript = null;
  let lastTranscriptAt = null;
  let lastSpokenAt = null;
  let lastSpeechEndedAt = 0;
  let moriPlayback = false;
  const minSpeechRms = Number(process.env.VOICE_MIN_SPEECH_RMS || 480);
  const echoTailMs = Math.max(0, Number(process.env.VOICE_ECHO_TAIL_MS || 1400));
  const recentTranscripts = [];
  const recentSpoken = [];

  // 两人交叠说话时，解码状态、断句计时和重复检测都跟随说话人。
  const speakers = new Map();
  const transcripts = createTranscriptDispatcher(handleTranscript);

  let opusEncoder = null;
  if (OpusScriptCtor) {
    try {
      const appVoip = OpusScriptCtor.Application?.VOIP ?? 2048;
      opusEncoder = new OpusScriptCtor(SAMPLE_RATE, CHANNELS, appVoip);
    } catch (err) {
      lastError = `OpusScript init failed: ${err.message}`;
      console.warn('[VoiceChat] OpusScript 初始化失败:', err.message);
    }
  } else {
    lastError = 'OpusScript module unavailable';
    console.warn('[VoiceChat] 缺少 opusscript，无法编码游戏语音');
  }

  function emitState() {
    try {
      onStateChange(getStatus());
    } catch {
      // ignore
    }
  }

  function encryptPayload(plainBuf) {
    if (!secret) throw new Error('No SVC secret');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-128-gcm', secret, iv);
    const ct = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, ct, tag]);
  }

  function decryptPayload(encBuf) {
    if (!secret || encBuf.length < 28) {
      throw new Error('Invalid encrypted SVC packet');
    }
    const iv = encBuf.subarray(0, 12);
    const tag = encBuf.subarray(encBuf.length - 16);
    const ct = encBuf.subarray(12, encBuf.length - 16);
    const decipher = crypto.createDecipheriv('aes-128-gcm', secret, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  }

  let udpRecoveryTimer = null;
  let consecutiveUdpRecoveries = 0;

  function channelFailure(stage, message) {
    if (udpRecoveryTimer) return;
    connected = false;
    handshakeStage = stage;
    lastError = message;
    clearUdpTimers();
    console.warn(`[VoiceChat] ${stage}：${message}`);
    emitState();
    const transient = stage === 'udp_error' || stage === 'auth_timeout' || stage === 'check_timeout';
    if (!stopped && transient && secret && consecutiveUdpRecoveries < 3) {
      consecutiveUdpRecoveries += 1;
      const delayMs = 10000 * consecutiveUdpRecoveries;
      udpRecoveryTimer = setTimeout(() => {
        udpRecoveryTimer = null;
        if (!stopped && !connected) startPluginHandshake();
      }, delayMs);
    }
  }

  async function sendUdpPacket(packetId, payloadBuf = Buffer.alloc(0)) {
    const sock = udpSocket;
    if (stopped || !sock || !secret || !playerUUID) return false;
    try {
      const plain = Buffer.concat([Buffer.from([packetId & 0xff]), payloadBuf]);
      const enc = encryptPayload(plain);
      const frame = Buffer.concat([
        Buffer.from([MAGIC_BYTE]),
        playerUUID,
        writeVarInt(enc.length),
        enc,
      ]);
      await new Promise((resolve, reject) => {
        sock.send(frame, err => err ? reject(err) : resolve());
      });
      return !stopped && sock === udpSocket;
    } catch (err) {
      if (!stopped && sock === udpSocket) channelFailure('udp_error', 'UDP 发送失败：' + err.message);
      return false;
    }
  }

  function clearUdpTimers() {
    if (authRetryTimer) {
      clearInterval(authRetryTimer);
      authRetryTimer = null;
    }
    if (checkRetryTimer) {
      clearInterval(checkRetryTimer);
      checkRetryTimer = null;
    }
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
    if (udpRecoveryTimer) {
      clearTimeout(udpRecoveryTimer);
      udpRecoveryTimer = null;
    }
  }

  function resetAllSpeakers() {
    for (const stream of speakers.values()) resetUtteranceBuffer(stream);
  }

  function resetUtteranceBuffer(stream) {
    stream.flushPending = false;
    stream.utteranceFrames = [];
    stream.utteranceSampleCount = 0;
    stream.speechSamples = 0;
    stream.activeRun = 0;
    stream.longestRun = 0;
    stream.quietSamples = 0;
    stream.peakRms = 0;
    stream.minActiveRms = Infinity;
    stream.bargeInActiveMs = 0;
    if (stream.silenceFlushTimer) {
      clearTimeout(stream.silenceFlushTimer);
      stream.silenceFlushTimer = null;
    }
  }

  function recordSpokenText(clean, ts = Date.now()) {
    const normalizedText = String(clean || '').replace(/[\r\n]+/g, ' ').trim();
    if (!normalizedText || normalizedText.startsWith('/')) return null;
    const entry = {
      text: normalizedText,
      norm: normalizeEchoText(normalizedText),
      ts: Number.isFinite(Number(ts)) ? Number(ts) : Date.now(),
    };
    if (!entry.norm) return null;
    recentSpoken.push(entry);
    while (recentSpoken.length > 16) {
      recentSpoken.shift();
    }
    return entry;
  }

  function recordBotOutput(text, ts = Date.now()) {
    return recordSpokenText(text, ts);
  }

  function invalidatePendingTranscripts(reason = 'invalidated') {
    voiceSessionEpoch += 1;
    resetAllSpeakers();
    transcripts.clear();
    return voiceSessionEpoch;
  }

  function isTranscriptContextValid(captureSessionEpoch, captureExternalEpoch) {
    if (stopped) return false;
    if (voiceSessionEpoch !== captureSessionEpoch) return false;
    if (typeof isAcceptingInput === 'function' && !isAcceptingInput()) return false;
    if (typeof getEpoch === 'function' && getEpoch() !== captureExternalEpoch) return false;
    return true;
  }

  async function flushUtteranceBuffer(stream) {
    if (stream.silenceFlushTimer) {
      clearTimeout(stream.silenceFlushTimer);
      stream.silenceFlushTimer = null;
    }
    stream.bargeInActiveMs = 0;

    if (stopped || (typeof isAcceptingInput === 'function' && !isAcceptingInput())) {
      resetUtteranceBuffer(stream);
      return;
    }

    // 至少 320 ms，含 200 ms 有效语音和 80 ms 连续发声，排除按键和稳态底噪。
    if (
      stream.utteranceSampleCount < SAMPLE_RATE * 0.32 ||
      stream.speechSamples < SAMPLE_RATE * 0.2 ||
      stream.longestRun < SAMPLE_RATE * 0.08 ||
      stream.speechSamples < stream.utteranceSampleCount * 0.45 ||
      stream.peakRms < 1.35 * stream.minActiveRms
    ) {
      resetUtteranceBuffer(stream);
      return;
    }
    if (stream.transcribing) {
      // 前一句仍在识别时，保留刚说完的下一句（尤其是“停下”）。
      stream.flushPending = true;
      return;
    }

    const captureSessionEpoch = voiceSessionEpoch;
    const captureExternalEpoch = typeof getEpoch === 'function' ? getEpoch() : 0;

    const combined = new Int16Array(stream.utteranceSampleCount);
    let writePos = 0;
    for (const f of stream.utteranceFrames) {
      combined.set(f, writePos);
      writePos += f.length;
    }
    const speakerName = stream.username;
    const speakerDist = stream.lastHeardDist;

    resetUtteranceBuffer(stream);
    stream.transcribing = true;

    let text = '';
    try {
      text = await transcribeFn(combined, { language: 'auto' });
    } catch (err) {
      lastError = `ASR failed: ${err.message}`;
      console.warn('[VoiceChat] 语音转写失败:', err.message);
      return;
    } finally {
      stream.transcribing = false;
      if (stream.flushPending) queueMicrotask(() => flushUtteranceBuffer(stream).catch(() => {}));
    }

    if (!text) return;
    if (!isTranscriptContextValid(captureSessionEpoch, captureExternalEpoch)) {
      console.log(`[VoiceChat] 丢弃过期转写（会话/任务状态已变更）: "${text}"`);
      return;
    }

    const nowMs = Date.now();
    const priority = isPriorityTranscript(text);
    if (!priority && isNoiseTranscript(text)) return;
    if (priority && speaking) interruptSpeech('player_barge_in');
    if (
      !priority && process.env.VOICE_ECHO_GUARD_ENABLED !== 'false' &&
      isLikelyEchoTranscript(text, recentSpoken, nowMs, echoWindowMs)
    ) {
      console.log(`[VoiceChat] 忽略回声/重复播报内容: "${text}"`);
      return;
    }

    if (!priority && isDuplicateTranscript(text, stream.recentAcceptedTranscripts, nowMs, duplicateWindowMs)) {
      console.log(`[VoiceChat] 忽略重复语音转写: "${text}"`);
      return;
    }

    stream.recentAcceptedTranscripts.push({
      text,
      norm: normalizeEchoText(text),
      ts: nowMs,
    });
    while (stream.recentAcceptedTranscripts.length > 12) {
      stream.recentAcceptedTranscripts.shift();
    }

    lastTranscript = text;
    lastTranscriptAt = new Date(nowMs).toISOString();
    recentTranscripts.push({
      ts: lastTranscriptAt,
      sender: speakerName,
      text,
      dist: Number.isFinite(speakerDist) ? Number(speakerDist.toFixed(1)) : null,
    });
    if (recentTranscripts.length > 10) recentTranscripts.shift();
    emitState();

    void transcripts.dispatch({
      speakerName, text, speakerDist,
      meta: { priority, sessionEpoch: captureSessionEpoch, externalEpoch: captureExternalEpoch },
    });
  }

  async function handleTranscript({ speakerName, text, speakerDist, meta }) {
    if (!isTranscriptContextValid(meta.sessionEpoch, meta.externalEpoch)) return;
    try {
      await onTranscript(speakerName, text, speakerDist, meta);
    } catch (err) {
      lastError = 'Transcript handler failed: ' + err.message;
      console.warn('[VoiceChat] 语音消息处理失败:', err.message);
    }
  }

  function handlePlayerSound(payloadBuf) {
    if (!isEnabled?.() || !opusEncoder) return;
    const pkt = parsePlayerSoundPacket(payloadBuf);
    if (!pkt) return;

    const senderHex = pkt.senderUUID.toString('hex').toLowerCase();
    const selfPlayerHex = playerUUID ? playerUUID.toString('hex').toLowerCase() : '';
    if (senderHex === selfPlayerHex) return;

    // Mori 不允许靠音量抢话。持续工作、试听和中途打断都要覆盖实际播放及尾音。
    const echoGuard = moriPlayback || process.env.VOICE_ECHO_GUARD_ENABLED !== 'false';
    const allowBargeIn = !moriPlayback && process.env.VOICE_BARGE_IN_ENABLED === 'true';
    if (echoGuard && speaking && !allowBargeIn) return;
    const tail = moriPlayback ? echoTailMs || 1400 : echoTailMs;
    if (echoGuard && !speaking && lastSpeechEndedAt && Date.now() - lastSpeechEndedAt < tail) return;

    const matched = resolveVoiceSpeaker(bot, senderHex);
    if (!matched) return;

    const botPos = bot.entity?.position;
    const speakerPos = matched.entity?.position;
    const dist = botPos && speakerPos ? botPos.distanceTo(speakerPos) : Infinity;

    const maxDist = pkt.whispering
      ? Number(process.env.VOICE_WHISPER_DISTANCE || 8)
      : Number(getHearDistance?.() || process.env.VOICE_HEAR_MAX_DISTANCE || 20);

    // 靠近说话，走远无效：超出距离或实体不可见则静默丢弃
    if (!matched.entity || dist > maxDist) {
      return;
    }

    const speakerKey = matched.username.toLowerCase();
    let stream = speakers.get(speakerKey);
    if (!stream) {
      stream = {
        username: matched.username, recentAcceptedTranscripts: [],
        decoder: new OpusScriptCtor(SAMPLE_RATE, CHANNELS, OpusScriptCtor.Application?.VOIP ?? 2048),
      };
      resetUtteranceBuffer(stream);
      speakers.set(speakerKey, stream);
    }
    stream.lastHeardDist = dist;

    if (!pkt.opusBytes || pkt.opusBytes.length === 0) {
      flushUtteranceBuffer(stream).catch(() => {});
      return;
    }

    let decodedBuf;
    try {
      decodedBuf = stream.decoder.decode(pkt.opusBytes);
    } catch {
      return;
    }
    if (!decodedBuf || decodedBuf.length < 2) return;

    const sampleCount = Math.floor(decodedBuf.length / 2);
    const samples = new Int16Array(
      decodedBuf.buffer,
      decodedBuf.byteOffset,
      sampleCount
    );
    const frameCopy = new Int16Array(samples);
    const rms = speechFrameRms(frameCopy);

    if (speaking) {
      const threshold = echoGuard ? Number(process.env.VOICE_BARGE_IN_RMS || 2800) : 280;
      const duration = echoGuard ? Number(process.env.VOICE_BARGE_IN_MS || 480) : 240;
      stream.bargeInActiveMs = rms >= threshold ? stream.bargeInActiveMs + 20 : 0;
      if (stream.bargeInActiveMs >= duration) interruptSpeech('player_barge_in');
      if (echoGuard) return;
    }

    if (stream.utteranceSampleCount >= SAMPLE_RATE * 12) return;
    if (rms >= minSpeechRms) {
      stream.speechSamples += sampleCount;
      stream.activeRun += sampleCount;
      stream.longestRun = Math.max(stream.longestRun, stream.activeRun);
      stream.quietSamples = 0;
      stream.peakRms = Math.max(stream.peakRms, rms);
      stream.minActiveRms = Math.min(stream.minActiveRms, rms);
    } else {
      if (!stream.speechSamples) return;
      stream.activeRun = 0;
      stream.quietSamples += sampleCount;
    }

    stream.utteranceFrames.push(frameCopy);
    stream.utteranceSampleCount += frameCopy.length;

    // 最多缓冲 12 秒单句防止内存膨胀
    if (stream.quietSamples >= SAMPLE_RATE * 0.32 || stream.utteranceSampleCount >= SAMPLE_RATE * 12) {
      flushUtteranceBuffer(stream).catch(() => {});
      return;
    }

    if (stream.silenceFlushTimer) clearTimeout(stream.silenceFlushTimer);
    stream.silenceFlushTimer = setTimeout(() => {
      flushUtteranceBuffer(stream).catch(() => {});
    }, 550);
  }

  function startUdpSession(secretInfo) {
    if (handshakeTimer) clearTimeout(handshakeTimer);
    interruptSpeech('udp_session_switch');
    invalidatePendingTranscripts('udp_session_switch');
    clearUdpTimers();
    if (udpSocket) {
      try { udpSocket.close(); } catch {}
      udpSocket = null;
    }

    secret = secretInfo.secret;
    playerUUID = secretInfo.playerUUID;
    serverPort = secretInfo.serverPort > 0 ? secretInfo.serverPort : 24454;
    keepAliveMs = Math.max(1000, Number(secretInfo.keepAlive || 1000));
    connected = false;
    handshakeStage = 'authenticating';
    lastError = null;
    lastSpeechError = null;
    emitState();

    const targetHost =
      secretInfo.voiceHost && secretInfo.voiceHost !== '0.0.0.0'
        ? secretInfo.voiceHost
        : process.env.MC_HOST || '127.0.0.1';

    const sock = dgram.createSocket('udp4');
    udpSocket = sock;
    let lastReceivedAt = 0;

    sock.on('error', (err) => {
      if (!stopped && sock === udpSocket) channelFailure('udp_error', err.message);
    });

    sock.on('message', (msg) => {
      if (stopped || sock !== udpSocket || !msg || msg.length < 3 || msg[0] !== MAGIC_BYTE) return;
      try {
        // Server->Client writeServer 格式: [0xFF, ...varInt(len), ...enc]
        const lenInfo = readVarInt(msg, 1);
        const encStart = 1 + lenInfo.bytesRead;
        if (encStart + lenInfo.value > msg.length) return;
        const enc = msg.subarray(encStart, encStart + lenInfo.value);
        const plain = decryptPayload(enc);
        if (!plain.length) return;
        lastReceivedAt = Date.now();

        const pktId = plain[0];
        const payload = plain.subarray(1);

        if (pktId === PKT_AUTHENTICATE_ACK) {
          if (authRetryTimer) {
            clearInterval(authRetryTimer);
            authRetryTimer = null;
          }
          if (handshakeStage === 'authenticating') {
            handshakeStage = 'checking';
            emitState();
            sendUdpPacket(PKT_CONNECTION_CHECK, Buffer.alloc(0));
            if (checkRetryTimer) {
              clearInterval(checkRetryTimer);
              checkRetryTimer = null;
            }
            let checkRetries = 0;
            checkRetryTimer = setInterval(() => {
              if (stopped || udpSocket !== sock || handshakeStage !== 'checking') {
                clearInterval(checkRetryTimer);
                checkRetryTimer = null;
                return;
              }
              checkRetries += 1;
              if (checkRetries > 15) {
                clearInterval(checkRetryTimer);
                checkRetryTimer = null;
                channelFailure('check_timeout', 'Simple Voice Chat UDP 连接确认超时');
                return;
              }
              sendUdpPacket(PKT_CONNECTION_CHECK, Buffer.alloc(0));
            }, 800);
          }
        } else if (pktId === PKT_CONNECTION_CHECK_ACK) {
          if (checkRetryTimer) {
            clearInterval(checkRetryTimer);
            checkRetryTimer = null;
          }
          if (!connected && handshakeStage === 'checking') {
            connected = true;
            consecutiveUdpRecoveries = 0;
            handshakeStage = 'connected';
            lastSpeechError = null;
            console.log(`[VoiceChat] Simple Voice Chat UDP 握手成功 (${targetHost}:${serverPort})`);
            emitState();
            if (!keepAliveTimer) {
              keepAliveTimer = setInterval(() => {
                if (!stopped && connected) {
                  if (Date.now() - lastReceivedAt > keepAliveMs * 5) {
                    channelFailure('keepalive_timeout', '语音服务器心跳超时，正在重新握手');
                    startPluginHandshake();
                    return;
                  }
                  sendUdpPacket(PKT_KEEP_ALIVE, Buffer.alloc(0));
                }
              }, keepAliveMs);
            }
          }
        } else if (pktId === PKT_KEEP_ALIVE) {
          sendUdpPacket(PKT_KEEP_ALIVE, Buffer.alloc(0));
        } else if (pktId === PKT_PLAYER_SOUND) {
          handlePlayerSound(payload);
        }
      } catch {
        if (lastError !== 'UDP 语音包解密或解析失败') {
          lastError = 'UDP 语音包解密或解析失败';
          console.warn('[VoiceChat]', lastError);
          emitState();
        }
      }
    });

    sock.connect(serverPort, targetHost, () => {
      if (stopped || udpSocket !== sock) return;
      const authPayload = Buffer.concat([playerUUID, secret]);
      sendUdpPacket(PKT_AUTHENTICATE, authPayload);
      if (authRetryTimer) {
        clearInterval(authRetryTimer);
        authRetryTimer = null;
      }
      let authRetries = 0;
      authRetryTimer = setInterval(() => {
        if (stopped || udpSocket !== sock || handshakeStage !== 'authenticating') {
          clearInterval(authRetryTimer);
          authRetryTimer = null;
          return;
        }
        authRetries += 1;
        if (authRetries > 15) {
          clearInterval(authRetryTimer);
          authRetryTimer = null;
          channelFailure('auth_timeout', 'Simple Voice Chat UDP 认证超时');
          return;
        }
        sendUdpPacket(PKT_AUTHENTICATE, authPayload);
      }, 800);
    });
  }

  function onCustomPayload(packet) {
    if (stopped || !packet) return;
    const channel = String(packet.channel || '');
    if (channel !== 'voicechat:secret') return;
    try {
      const dataBuf = Buffer.isBuffer(packet.data) ? packet.data : Buffer.from(packet.data || []);
      const info = parseSecretPacket(dataBuf);

      // 通知服务端启用语音状态 (disabled = false)
      try {
        bot._client?.write?.('custom_payload', {
          channel: 'voicechat:update_state',
          data: Buffer.from([0x00]),
        });
      } catch (err) {
        console.warn('[VoiceChat] 无法通知服务器启用语音：', err.message);
      }

      startUdpSession(info);
    } catch (err) {
      lastError = `SecretPacket parse failed: ${err.message}`;
      console.warn('[VoiceChat] 解析 voicechat:secret 失败:', err.message);
      emitState();
    }
  }

  function startPluginHandshake() {
    if (stopped || !bot._client) return;
    handshakeStage = 'requesting_secret';
    emitState();

    try {
      const channels =
        'voicechat:secret\0voicechat:player_state\0voicechat:player_states\0voicechat:set_group\0voicechat:add_group\0voicechat:remove_group';
      bot._client.write('custom_payload', {
        channel: 'minecraft:register',
        data: Buffer.from(channels, 'utf8'),
      });

      const reqBuf = Buffer.allocUnsafe(4);
      reqBuf.writeInt32BE(COMPATIBILITY_VERSION, 0);
      handshakeTimer = setTimeout(() => {
        if (!stopped && handshakeStage === 'requesting_secret') {
          channelFailure('secret_timeout', '未收到语音握手响应，请检查服务器 Simple Voice Chat 插件');
        }
      }, 10000);
      bot._client.write('custom_payload', {
        channel: 'voicechat:request_secret',
        data: reqBuf,
      });
    } catch (err) {
      lastError = `Plugin handshake failed: ${err.message}`;
      console.warn('[VoiceChat] TCP 插件通道握手失败:', err.message);
      emitState();
    }
  }

  if (bot._client) {
    bot._client.on('custom_payload', onCustomPayload);
    handshakeTimer = setTimeout(() => {
      handshakeTimer = null;
      startPluginHandshake();
    }, 800);
  }

  function interruptSpeech(reason = 'manual') {
    activeSpeechToken += 1;
    if (speaking) {
      speaking = false;
      if (moriPlayback || reason !== 'player_barge_in') {
        lastSpeechEndedAt = Date.now();
        if (recentSpoken.length > 0) {
          recentSpoken[recentSpoken.length - 1].ts = lastSpeechEndedAt;
        }
      }
      if (connected) {
        // 发送空 MicPacket 结束当前话音流
        const endPayload = Buffer.concat([
          Buffer.from([0x00]),
          writeInt64BE(outSeq++),
          Buffer.from([0x00]),
        ]);
        sendUdpPacket(PKT_MIC, endPayload);
      }
      console.log(`[VoiceChat] 已打断当前语音播报 (${reason})`);
      emitState();
    }
  }

  function speechFailure(reason) {
    const messages = {
      disabled: '游戏内 3D 近距离语音已关闭，请开启 VOICE_ENABLED',
      not_connected: `Simple Voice Chat 未连接（${handshakeStage}）`,
      opus_unavailable: '未加载 Opus 编码器',
      listeners_out_of_range: '附近玩家超出播报距离',
      tts_disabled: '请选择 TTS 提供方并开启语音播报',
      tts_base_url_not_configured: '请填写 TTS 接口地址',
      mori_volume_zero: 'Mori 音量为 0',
      empty_pcm: '未生成有效音频',
      udp_send_failed: '语音 UDP 发包失败',
      encode_failed: 'Opus 编码失败',
    };
    // 外部接口的错误正文可能包含请求凭据，不回显到面板或日志。
    const known = Object.hasOwn(messages, reason);
    const error = known ? messages[reason] : 'TTS 合成失败，请检查提供方配置';
    if (error !== lastSpeechError) console.warn('[VoiceChat] 未播报：' + error);
    lastSpeechError = error;
    emitState();
    return { ok: false, reason: known ? reason : 'tts_failed', error };
  }

  async function speakText(text, { urgent = false, moodStyle, configOverride } = {}) {
    if (stopped) return { ok: false, reason: 'stopped' };
    if (urgent) {
      interruptSpeech('urgent');
    }

    if (!isEnabled?.()) {
      return speechFailure('disabled');
    }
    const ttsCfg = configOverride ?? getTtsConfig?.() ?? {};
    if (!connected || !opusEncoder) {
      return speechFailure(!connected ? 'not_connected' : 'opus_unavailable');
    }

    if (!urgent) {
      const maxSpeakDist = Number(getSpeakDistance?.() || process.env.VOICE_SPEAK_MAX_DISTANCE || 32);
      const listeners = Object.values(bot.players ?? {}).filter(p => p?.username !== bot.username && p?.entity?.position);
      if (listeners.length && bot.entity?.position && !listeners.some(p =>
        bot.entity.position.distanceTo(p.entity.position) <= maxSpeakDist)) {
        return speechFailure('listeners_out_of_range');
      }
    }

    const clean = String(text || '').replace(/[\r\n]+/g, ' ').trim();
    if (!clean) return { ok: false, reason: 'empty_text' };

    if (!urgent && speaking) {
      interruptSpeech('superseded');
    }

    const myToken = ++activeSpeechToken;
    let spokenEntry = null;
    try {
      const style = moodStyle || getMoodStyle?.();
      const ttsRes = await synthesizeTtsPcm48k(clean, {
        moodStyle: style,
        configOverride: ttsCfg,
      });
      if (stopped || myToken !== activeSpeechToken) {
        return { ok: false, reason: 'interrupted' };
      }
      if (!ttsRes?.ok || !ttsRes.pcm?.some(sample => sample !== 0)) {
        return speechFailure(ttsRes?.reason || 'empty_pcm');
      }
      const pcm = ttsRes.pcm;

      lastSpeechError = null;
      moriPlayback = ttsRes.provider === 'mori_animalese';
      speaking = true;
      resetAllSpeakers();
      spokenEntry = recordSpokenText(clean);
      lastSpokenAt = new Date().toISOString();
      emitState();

      const frameBytes = Buffer.allocUnsafe(FRAME_SIZE * 2);
      let nextFrameAt = performance.now();
      let frames = 0;

      for (let offset = 0; offset < pcm.length; offset += FRAME_SIZE) {
        if (stopped || myToken !== activeSpeechToken) return { ok: false, reason: 'interrupted' };
        if (!connected || !isEnabled?.()) return speechFailure(connected ? 'disabled' : 'not_connected');

        const remain = pcm.length - offset;
        if (remain >= FRAME_SIZE) {
          for (let i = 0; i < FRAME_SIZE; i++) {
            frameBytes.writeInt16LE(pcm[offset + i], i * 2);
          }
        } else {
          frameBytes.fill(0);
          for (let i = 0; i < remain; i++) {
            frameBytes.writeInt16LE(pcm[offset + i], i * 2);
          }
        }

        const opusFrame = opusEncoder.encode(frameBytes, FRAME_SIZE);
        if (!opusFrame.length) return speechFailure('encode_failed');
        const micPayload = Buffer.concat([
          writeVarInt(opusFrame.length),
          opusFrame,
          writeInt64BE(outSeq++),
          Buffer.from([0x00]),
        ]);
        if (!await sendUdpPacket(PKT_MIC, micPayload)) return speechFailure('udp_send_failed');
        frames++;

        nextFrameAt += 20;
        const waitMs = nextFrameAt - performance.now();
        if (waitMs > 1) {
          await sleep(waitMs);
        }
      }

      if (stopped || myToken !== activeSpeechToken) return { ok: false, reason: 'interrupted' };
      if (!connected) return speechFailure('not_connected');
      const endPayload = Buffer.concat([Buffer.from([0]), writeInt64BE(outSeq++), Buffer.from([0])]);
      if (!await sendUdpPacket(PKT_MIC, endPayload)) return speechFailure('udp_send_failed');
      console.log(`[VoiceChat] ${ttsRes.provider} 已发送 ${frames} 帧 Opus（48 kHz，${pcm.length} 样本）`);
      return { ok: true, samples: pcm.length, frames };
    } catch {
      return speechFailure(spokenEntry ? 'encode_failed' : 'tts_failed');
    } finally {
      if (myToken === activeSpeechToken) {
        speaking = false;
        if (spokenEntry) {
          lastSpeechEndedAt = Date.now();
          spokenEntry.ts = lastSpeechEndedAt;
        }
        emitState();
      }
    }
  }

  function getStatus() {
    return {
      enabled: Boolean(isEnabled?.()),
      connected,
      handshakeStage,
      sessionEpoch: voiceSessionEpoch,
      serverPort,
      hearDistance: Number(getHearDistance?.() || process.env.VOICE_HEAR_MAX_DISTANCE || 20),
      speaking,
      lastTranscript,
      lastTranscriptAt,
      lastSpokenAt,
      recentTranscripts: [...recentTranscripts],
      error: lastError || lastSpeechError,
      tts: getPublicTtsStatus(getTtsConfig?.()),
    };
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    voiceSessionEpoch += 1;
    activeSpeechToken += 1;
    speaking = false;
    resetAllSpeakers();
    transcripts.clear();

    if (handshakeTimer) {
      clearTimeout(handshakeTimer);
      handshakeTimer = null;
    }
    clearUdpTimers();

    try {
      bot._client?.removeListener?.('custom_payload', onCustomPayload);
    } catch {
      // ignore
    }
    if (udpSocket) {
      try { udpSocket.close(); } catch {}
      udpSocket = null;
    }
    try { opusEncoder?.delete?.(); } catch {}
    for (const stream of speakers.values()) {
      try { stream.decoder.delete(); } catch {}
    }
    speakers.clear();
    opusEncoder = null;
    connected = false;
    handshakeStage = 'stopped';
  }

  return {
    getStatus,
    speakText,
    interruptSpeech,
    recordBotOutput,
    invalidatePendingTranscripts,
    getSessionEpoch: () => voiceSessionEpoch,
    stop,
  };
}
