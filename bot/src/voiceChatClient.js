/**
 * Simple Voice Chat 2.6.27 精确二进制协议客户端（bot/src/voiceChatClient.js）
 * - TCP Plugin Channel 握手（minecraft:register + voicechat:request_secret + voicechat:secret + voicechat:update_state）
 * - AES-128-GCM 加密与 0xFF 帧头 UDP 隧道（Authenticate -> ConnectionCheck -> KeepAlive）
 * - 3D 空间距离听觉门限（靠近说话、走远无效）+ 240ms 玩家打断（Barge-in）+ 550ms 静音自动断句转写
 * - 48kHz Opus 960 样本/20ms 漂移补偿推流播报 Mia 语音
 */
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { transcribePcm48k } from './mimoSpeech.js';
import { synthesizeTtsPcm48k, getPublicTtsStatus, isTtsEnabled } from './ttsProvider.js';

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

function computeInt16Rms(int16Buf) {
  if (!int16Buf || !int16Buf.length) return 0;
  let sumSq = 0;
  for (let i = 0; i < int16Buf.length; i++) {
    const v = int16Buf[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / int16Buf.length);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function attachVoiceChatClient(
  bot,
  {
    ownerUsername = '',
    isEnabled = () => true,
    getHearDistance = () => Number(process.env.VOICE_HEAR_MAX_DISTANCE || 20),
    getSpeakDistance = () => Number(process.env.VOICE_SPEAK_MAX_DISTANCE || 32),
    getOwnerName = () => ownerUsername,
    getMoodStyle = () => '甜美俏皮、自然温柔的二次元猫娘少女',
    getTtsConfig = () => ({}),
    getEpoch = () => 0,
    isAcceptingInput = () => true,
    echoWindowMs = Number(process.env.VOICE_ECHO_WINDOW_MS || 25000),
    duplicateWindowMs = Number(process.env.VOICE_DUPLICATE_WINDOW_MS || 4000),
    transcribeFn = transcribePcm48k,
    onTranscript = async () => {},
    isPriorityTranscript = () => false,
    isWorking = () => false,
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

  let speaking = false;
  let activeSpeechToken = 0;
  let outSeq = 0n;
  let lastTranscript = null;
  let lastTranscriptAt = null;
  let lastSpokenAt = null;
  let lastSpeechEndedAt = 0;
  const recentTranscripts = [];
  const recentAcceptedTranscripts = [];
  const recentSpoken = [];

  // 入站语音缓冲与打断检测状态
  let utteranceFrames = [];
  let utteranceSampleCount = 0;
  let utteranceSpeechFrames = 0;
  let silenceFlushTimer = null;
  let bargeInActiveMs = 0;
  let lastHeardOwnerName = null;
  let lastHeardDist = 0;
  let transcribing = false;
  let flushPending = false;
  let priorityOnly = false;
  const transcripts = createTranscriptDispatcher(handleTranscript);

  let opusEncoder = null;
  let opusDecoder = null;
  if (OpusScriptCtor) {
    try {
      const appVoip = OpusScriptCtor.Application?.VOIP ?? 2048;
      opusEncoder = new OpusScriptCtor(SAMPLE_RATE, CHANNELS, appVoip);
      opusDecoder = new OpusScriptCtor(SAMPLE_RATE, CHANNELS, appVoip);
    } catch (err) {
      lastError = `OpusScript init failed: ${err.message}`;
      console.warn('[VoiceChat] OpusScript 初始化失败:', err.message);
    }
  } else {
    lastError = 'OpusScript module unavailable';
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

  function sendUdpPacket(packetId, payloadBuf = Buffer.alloc(0)) {
    if (stopped || !udpSocket || !secret || !playerUUID) return;
    try {
      const plain = Buffer.concat([Buffer.from([packetId & 0xff]), payloadBuf]);
      const enc = encryptPayload(plain);
      const frame = Buffer.concat([
        Buffer.from([MAGIC_BYTE]),
        playerUUID,
        writeVarInt(enc.length),
        enc,
      ]);
      udpSocket.send(frame);
    } catch (err) {
      lastError = err.message;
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
  }

  function resolveOwnerMatch(senderUuidHex) {
    const preferred = String(getOwnerName?.() || ownerUsername || '').trim();
    const players = Object.values(bot.players ?? {}).filter((p) => p && p.username !== bot.username);

    for (const p of players) {
      const pUuidHex = normalizeUuidHex(p.uuid || p.entity?.uuid);
      if (pUuidHex && pUuidHex === senderUuidHex) {
        if (
          !preferred ||
          preferred === 'YourMainMCName' ||
          p.username.toLowerCase() === preferred.toLowerCase()
        ) {
          return { username: p.username, entity: p.entity || null };
        }
      }
    }

    // 兜底检查已加载实体
    if (preferred && preferred !== 'YourMainMCName') {
      const p = players.find((pl) => pl.username.toLowerCase() === preferred.toLowerCase());
      if (p?.entity) {
        const eHex = normalizeUuidHex(p.entity.uuid || p.uuid);
        if (eHex === senderUuidHex) {
          return { username: p.username, entity: p.entity };
        }
      }
    }
    return null;
  }

  function getOwnerEntityAndDist() {
    const name = String(getOwnerName?.() || ownerUsername || '').trim();
    let ownerPlayer = null;
    if (name && name !== 'YourMainMCName') {
      ownerPlayer =
        bot.players?.[name] ||
        Object.values(bot.players ?? {}).find((p) => p?.username?.toLowerCase() === name.toLowerCase()) ||
        null;
    } else {
      ownerPlayer = Object.values(bot.players ?? {}).find((p) => p?.username !== bot.username) || null;
    }
    const ent = ownerPlayer?.entity || null;
    if (!ent?.position || !bot.entity?.position) {
      return { entity: ent, dist: Infinity, username: ownerPlayer?.username || name };
    }
    return {
      entity: ent,
      dist: bot.entity.position.distanceTo(ent.position),
      username: ownerPlayer?.username || name,
    };
  }

  function resetUtteranceBuffer() {
    priorityOnly = false;
    flushPending = false;
    utteranceFrames = [];
    utteranceSampleCount = 0;
    utteranceSpeechFrames = 0;
    bargeInActiveMs = 0;
    if (silenceFlushTimer) {
      clearTimeout(silenceFlushTimer);
      silenceFlushTimer = null;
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
    resetUtteranceBuffer();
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

  async function flushUtteranceBuffer() {
    if (silenceFlushTimer) {
      clearTimeout(silenceFlushTimer);
      silenceFlushTimer = null;
    }
    bargeInActiveMs = 0;

    if (stopped || (typeof isAcceptingInput === 'function' && !isAcceptingInput())) {
      resetUtteranceBuffer();
      return;
    }

    const activeSpeechFrames = utteranceSpeechFrames;
    if (
      !utteranceFrames.length ||
      utteranceSampleCount < Math.floor(SAMPLE_RATE * (isWorking() ? 0.14 : 0.32)) ||
      activeSpeechFrames < 5
    ) {
      resetUtteranceBuffer();
      return;
    }
    if (transcribing) {
      // 前一句仍在识别时，保留刚说完的下一句（尤其是“停下”）。
      flushPending = true;
      return;
    }

    const captureSessionEpoch = voiceSessionEpoch;
    const captureExternalEpoch = typeof getEpoch === 'function' ? getEpoch() : 0;

    const combined = new Int16Array(utteranceSampleCount);
    let writePos = 0;
    for (const f of utteranceFrames) {
      combined.set(f, writePos);
      writePos += f.length;
    }
    const speakerName = lastHeardOwnerName || getOwnerName?.() || ownerUsername || 'Player';
    const speakerDist = lastHeardDist;

    const onlyInterrupts = priorityOnly;
    resetUtteranceBuffer();
    transcribing = true;

    let text = '';
    try {
      text = await transcribeFn(combined, { language: 'auto' });
    } catch (err) {
      lastError = `ASR failed: ${err.message}`;
      console.warn('[VoiceChat] 语音转写失败:', err.message);
      return;
    } finally {
      transcribing = false;
      if (flushPending) queueMicrotask(() => flushUtteranceBuffer().catch(() => {}));
    }

    if (!text) return;
    if (!isTranscriptContextValid(captureSessionEpoch, captureExternalEpoch)) {
      console.log(`[VoiceChat] 丢弃过期转写（会话/任务状态已变更）: "${text}"`);
      return;
    }

    const nowMs = Date.now();
    const priority = isPriorityTranscript(text);
    if (onlyInterrupts && !priority) return;
    if (priority && speaking) interruptSpeech('player_barge_in');
    if (
      !priority && process.env.VOICE_ECHO_GUARD_ENABLED !== 'false' &&
      isLikelyEchoTranscript(text, recentSpoken, nowMs, echoWindowMs)
    ) {
      console.log(`[VoiceChat] 忽略回声/重复播报内容: "${text}"`);
      return;
    }

    if (!priority && isDuplicateTranscript(text, recentAcceptedTranscripts, nowMs, duplicateWindowMs)) {
      console.log(`[VoiceChat] 忽略重复语音转写: "${text}"`);
      return;
    }

    recentAcceptedTranscripts.push({
      text,
      norm: normalizeEchoText(text),
      ts: nowMs,
    });
    while (recentAcceptedTranscripts.length > 12) {
      recentAcceptedTranscripts.shift();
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
    if (!isEnabled?.() || !opusDecoder) return;
    const pkt = parsePlayerSoundPacket(payloadBuf);
    if (!pkt) return;

    const senderHex = pkt.senderUUID.toString('hex').toLowerCase();
    const selfPlayerHex = playerUUID ? playerUUID.toString('hex').toLowerCase() : '';
    const selfBotHex = normalizeUuidHex(bot.player?.uuid || bot.entity?.uuid);
    if (!senderHex || (selfPlayerHex && senderHex === selfPlayerHex) || (selfBotHex && senderHex === selfBotHex)) {
      return;
    }

    const matched = resolveOwnerMatch(senderHex);
    if (!matched) return;

    const botPos = bot.entity?.position;
    const ownerPos = matched.entity?.position;
    const dist = botPos && ownerPos ? botPos.distanceTo(ownerPos) : Infinity;

    const maxDist = pkt.whispering
      ? Number(process.env.VOICE_WHISPER_DISTANCE || 8)
      : Number(getHearDistance?.() || process.env.VOICE_HEAR_MAX_DISTANCE || 20);

    // 靠近说话，走远无效：超出距离或实体不可见则静默丢弃
    if (!matched.entity || dist > maxDist) {
      return;
    }

    lastHeardOwnerName = matched.username;
    lastHeardDist = dist;

    const echoGuardEnabled = process.env.VOICE_ECHO_GUARD_ENABLED !== 'false';
    const echoTailMs = Math.max(0, Number(process.env.VOICE_ECHO_TAIL_MS || 1400));
    const bargeInEnabled = process.env.VOICE_BARGE_IN_ENABLED === 'true';
    const echoWindow = echoGuardEnabled && (speaking || (lastSpeechEndedAt > 0 && Date.now() - lastSpeechEndedAt < echoTailMs));
    // 工作播报期间也听取简短的停止、回家指令，其他转写仍受回声过滤。
    const listenForInterrupt = echoWindow && isWorking();

    if (!pkt.opusBytes || pkt.opusBytes.length === 0) {
      if (echoWindow && !listenForInterrupt) {
        return;
      }
      flushUtteranceBuffer().catch(() => {});
      return;
    }

    let decodedBuf;
    try {
      decodedBuf = opusDecoder.decode(pkt.opusBytes);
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
    const rms = computeInt16Rms(frameCopy);

    if (listenForInterrupt) {
      priorityOnly = true;
    } else if (echoGuardEnabled) {
      if (speaking) {
        if (bargeInEnabled) {
          const bargeInRms = Number(process.env.VOICE_BARGE_IN_RMS || 2800);
          const bargeInMs = Number(process.env.VOICE_BARGE_IN_MS || 480);
          if (rms >= bargeInRms) {
            bargeInActiveMs += 20;
            if (bargeInActiveMs >= bargeInMs) {
              interruptSpeech('player_barge_in');
            } else {
              return;
            }
          } else {
            bargeInActiveMs = Math.max(0, bargeInActiveMs - 10);
            return;
          }
        } else {
          bargeInActiveMs = 0;
          return;
        }
      } else if (lastSpeechEndedAt > 0 && Date.now() - lastSpeechEndedAt < echoTailMs) {
        bargeInActiveMs = 0;
        return;
      }
    } else {
      // 回声保护关闭时保留传统打断逻辑
      if (rms >= 280) {
        bargeInActiveMs += 20;
        if (speaking && bargeInActiveMs >= 240) {
          interruptSpeech('player_barge_in');
        }
      } else {
        bargeInActiveMs = Math.max(0, bargeInActiveMs - 10);
      }
    }

    if (utteranceSampleCount >= SAMPLE_RATE * 12) return;
    const minSpeechRms = Number(process.env.VOICE_MIN_SPEECH_RMS || 320);
    if (rms >= minSpeechRms) {
      utteranceSpeechFrames += 1;
    }

    utteranceFrames.push(frameCopy);
    utteranceSampleCount += frameCopy.length;

    // 最多缓冲 12 秒单句防止内存膨胀
    if (utteranceSampleCount >= SAMPLE_RATE * 12) {
      flushUtteranceBuffer().catch(() => {});
      return;
    }

    if (silenceFlushTimer) clearTimeout(silenceFlushTimer);
    silenceFlushTimer = setTimeout(() => {
      flushUtteranceBuffer().catch(() => {});
    }, 550);
  }

  function startUdpSession(secretInfo) {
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
    emitState();

    const targetHost =
      secretInfo.voiceHost && secretInfo.voiceHost !== '0.0.0.0'
        ? secretInfo.voiceHost
        : process.env.MC_HOST || '127.0.0.1';

    const sock = dgram.createSocket('udp4');
    udpSocket = sock;

    sock.on('error', (err) => {
      lastError = `UDP error: ${err.message}`;
      console.warn('[VoiceChat] UDP 异常:', err.message);
      emitState();
    });

    sock.on('message', (msg) => {
      if (stopped || !msg || msg.length < 3 || msg[0] !== MAGIC_BYTE) return;
      try {
        // Server->Client writeServer 格式: [0xFF, ...varInt(len), ...enc]
        const lenInfo = readVarInt(msg, 1);
        const encStart = 1 + lenInfo.bytesRead;
        if (encStart + lenInfo.value > msg.length) return;
        const enc = msg.subarray(encStart, encStart + lenInfo.value);
        const plain = decryptPayload(enc);
        if (!plain.length) return;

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
                handshakeStage = 'check_timeout';
                lastError = 'UDP connection check retry limit reached';
                emitState();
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
          if (!connected) {
            connected = true;
            handshakeStage = 'connected';
            console.log(`[VoiceChat] Simple Voice Chat UDP 握手成功 (${targetHost}:${serverPort})`);
            emitState();
            if (!keepAliveTimer) {
              keepAliveTimer = setInterval(() => {
                if (!stopped && connected) {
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
        // 忽略无效或解密失败的干扰包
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
          handshakeStage = 'auth_timeout';
          lastError = 'UDP auth retry limit reached';
          emitState();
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
      } catch {
        // ignore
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
      if (reason !== 'player_barge_in') {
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

  async function speakText(text, { urgent = false, moodStyle } = {}) {
    if (stopped) return { ok: false, reason: 'stopped' };
    if (urgent) {
      interruptSpeech('urgent');
    }

    if (!isEnabled?.()) {
      return { ok: false, reason: 'disabled' };
    }
    const ttsCfg = getTtsConfig?.() || {};
    if (!isTtsEnabled(ttsCfg)) {
      return { ok: false, reason: 'tts_disabled' };
    }
    if (!connected || !opusEncoder) {
      return { ok: false, reason: !connected ? 'not_connected' : 'opus_unavailable' };
    }

    if (!urgent) {
      const maxSpeakDist = Number(getSpeakDistance?.() || process.env.VOICE_SPEAK_MAX_DISTANCE || 32);
      const { entity, dist } = getOwnerEntityAndDist();
      if (entity && dist > maxSpeakDist) {
        return { ok: false, reason: 'owner_out_of_range' };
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
      if (!ttsRes?.ok || !ttsRes.pcm || !ttsRes.pcm.length) {
        if (ttsRes?.reason && ttsRes.reason !== 'tts_disabled') {
          lastError = `TTS failed: ${ttsRes.reason}`;
        }
        return { ok: false, reason: ttsRes?.reason || 'empty_pcm' };
      }
      const pcm = ttsRes.pcm;

      speaking = true;
      resetUtteranceBuffer();
      spokenEntry = recordSpokenText(clean);
      lastSpokenAt = new Date().toISOString();
      emitState();

      const frameBytes = Buffer.allocUnsafe(FRAME_SIZE * 2);
      let nextFrameAt = performance.now();

      for (let offset = 0; offset < pcm.length; offset += FRAME_SIZE) {
        if (stopped || myToken !== activeSpeechToken || !connected || !isEnabled?.()) {
          break;
        }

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
        const micPayload = Buffer.concat([
          writeVarInt(opusFrame.length),
          opusFrame,
          writeInt64BE(outSeq++),
          Buffer.from([0x00]),
        ]);
        sendUdpPacket(PKT_MIC, micPayload);

        nextFrameAt += 20;
        const waitMs = nextFrameAt - performance.now();
        if (waitMs > 1) {
          await sleep(waitMs);
        }
      }

      if (myToken === activeSpeechToken && connected) {
        const endPayload = Buffer.concat([
          Buffer.from([0x00]),
          writeInt64BE(outSeq++),
          Buffer.from([0x00]),
        ]);
        sendUdpPacket(PKT_MIC, endPayload);
      }

      return { ok: myToken === activeSpeechToken, samples: pcm.length };
    } catch (err) {
      lastError = `TTS failed: ${err.message}`;
      return { ok: false, reason: err.message };
    } finally {
      if (myToken === activeSpeechToken) {
        speaking = false;
        lastSpeechEndedAt = Date.now();
        if (spokenEntry) {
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
      error: lastError,
      tts: getPublicTtsStatus(getTtsConfig?.()),
    };
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    voiceSessionEpoch += 1;
    activeSpeechToken += 1;
    speaking = false;
    resetUtteranceBuffer();
    transcripts.clear();

    if (handshakeTimer) {
      clearTimeout(handshakeTimer);
      handshakeTimer = null;
    }
    if (silenceFlushTimer) {
      clearTimeout(silenceFlushTimer);
      silenceFlushTimer = null;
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
    try { opusDecoder?.delete?.(); } catch {}
    opusEncoder = null;
    opusDecoder = null;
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
