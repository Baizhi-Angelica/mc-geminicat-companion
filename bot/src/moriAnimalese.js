/**
 * Mori Animalese 净室动森语语音合成引擎（ES Module 封装）
 * 来源：https://github.com/Gemini500/mori-animalese (MIT License)
 * - 零外部音频素材、零第三方依赖、全本地毫秒级合成
 * - 默认配置：Peppy 元气 · 语速 60% · 音高 95% · 音量 75%（含去爆音软限幅优化）
 */
import animaleseDict from './moriAnimaleseDict.js';
import { resampleTo48kInt16 } from './mimoSpeech.js';

const HAGEMI = { animaleseDict };
/*
 * Clean-room MIT-licensed ACNH-style Animalese vocal-tract speech engine.
 * Zero external audio assets, zero dependencies, deterministic PCM in Node.js & Chromium.
 */
(() => {
  'use strict';

  const root = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : {});
  const NS = (typeof HAGEMI !== 'undefined' ? HAGEMI : (root.HAGEMI || (root.HAGEMI = {})));

  // ── Exported Constants ──────────────────────────────────────────────────────

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    preset: 'peppy',
    volume: 75,
    speed: 60,
    pitch: 95,
  });

  const DEFAULT_MAX_SYLLABLES = 28;

  const PRESETS = Object.freeze({
    hagemi: Object.freeze({ baseHz: 430, formantScale: 1.28, stepMs: 54, startMs: 88, endMs: 108, overlapMs: 20, breath: 0.06, gain: 0.48 }),
    peppy:  Object.freeze({ baseHz: 485, formantScale: 1.36, stepMs: 48, startMs: 82, endMs: 102, overlapMs: 22, breath: 0.07, gain: 0.46 }),
    normal: Object.freeze({ baseHz: 395, formantScale: 1.20, stepMs: 56, startMs: 90, endMs: 112, overlapMs: 19, breath: 0.05, gain: 0.48 }),
    lazy:   Object.freeze({ baseHz: 325, formantScale: 1.06, stepMs: 66, startMs: 100, endMs: 124, overlapMs: 16, breath: 0.06, gain: 0.50 }),
    cranky: Object.freeze({ baseHz: 255, formantScale: 0.92, stepMs: 68, startMs: 102, endMs: 126, overlapMs: 15, breath: 0.05, gain: 0.52 }),
  });

  const MOOD_MOD = Object.freeze({
    happy:    Object.freeze({ pitch: 1.06, speed: 1.07, gain: 1.05 }),
    curious:  Object.freeze({ pitch: 1.04, speed: 1.02, gain: 1.00 }),
    sleepy:   Object.freeze({ pitch: 0.93, speed: 0.88, gain: 0.90 }),
    oops:     Object.freeze({ pitch: 1.07, speed: 1.08, gain: 1.02 }),
    sulking:  Object.freeze({ pitch: 0.94, speed: 0.93, gain: 0.95 }),
    proud:    Object.freeze({ pitch: 1.03, speed: 0.98, gain: 1.06 }),
    thinking: Object.freeze({ pitch: 0.98, speed: 0.92, gain: 0.96 }),
    bye:      Object.freeze({ pitch: 1.02, speed: 0.95, gain: 0.96 }),
  });

  // ── Acoustic Tables ─────────────────────────────────────────────────────────

  const VOWELS = {
    a:  { f: [740, 1220, 2600], bw: [85, 110, 170] },
    o:  { f: [500,  880, 2450], bw: [75,  95, 160] },
    e:  { f: [490, 1520, 2550], bw: [75, 105, 165] },
    eh: { f: [560, 1850, 2550], bw: [80, 110, 170] },
    i:  { f: [310, 2280, 3050], bw: [60, 115, 190] },
    u:  { f: [330,  820, 2300], bw: [65,  90, 160] },
    v:  { f: [300, 1850, 2400], bw: [60, 105, 170] },
    ii: { f: [390, 1450, 2550], bw: [75, 110, 170] },
    er: { f: [480, 1340, 1680], bw: [75, 105, 140] },
  };

  // Compound finals & diphthongs -> ordered vowel nuclei + optional nasal coda
  const FINALS = {
    a:    { v: ['a'],           nasal: 0 },
    o:    { v: ['o'],           nasal: 0 },
    e:    { v: ['e'],           nasal: 0 },
    eh:   { v: ['eh'],          nasal: 0 },
    i:    { v: ['i'],           nasal: 0 },
    u:    { v: ['u'],           nasal: 0 },
    v:    { v: ['v'],           nasal: 0 },
    ii:   { v: ['ii'],          nasal: 0 },
    er:   { v: ['er'],          nasal: 0 },
    ai:   { v: ['a', 'i'],      nasal: 0 },
    ei:   { v: ['eh', 'i'],     nasal: 0 },
    ao:   { v: ['a', 'o'],      nasal: 0 },
    ou:   { v: ['o', 'u'],      nasal: 0 },
    ia:   { v: ['i', 'a'],      nasal: 0 },
    ie:   { v: ['i', 'eh'],     nasal: 0 },
    iao:  { v: ['i', 'a', 'o'], nasal: 0 },
    iu:   { v: ['i', 'o', 'u'], nasal: 0 },
    iou:  { v: ['i', 'o', 'u'], nasal: 0 },
    ua:   { v: ['u', 'a'],      nasal: 0 },
    uo:   { v: ['u', 'o'],      nasal: 0 },
    uai:  { v: ['u', 'a', 'i'], nasal: 0 },
    ui:   { v: ['u', 'e', 'i'], nasal: 0 },
    uei:  { v: ['u', 'e', 'i'], nasal: 0 },
    ve:   { v: ['v', 'eh'],     nasal: 0 },
    ue:   { v: ['v', 'eh'],     nasal: 0 },
    an:   { v: ['a'],           nasal: 1 },
    en:   { v: ['e'],           nasal: 1 },
    in:   { v: ['i'],           nasal: 1 },
    un:   { v: ['u', 'e'],      nasal: 1 },
    uen:  { v: ['u', 'e'],      nasal: 1 },
    vn:   { v: ['v'],           nasal: 1 },
    ian:  { v: ['i', 'eh'],     nasal: 1 },
    uan:  { v: ['u', 'a'],      nasal: 1 },
    van:  { v: ['v', 'eh'],     nasal: 1 },
    ang:  { v: ['a'],           nasal: 2 },
    eng:  { v: ['e'],           nasal: 2 },
    ing:  { v: ['i'],           nasal: 2 },
    ong:  { v: ['o'],           nasal: 2 },
    iang: { v: ['i', 'a'],      nasal: 2 },
    uang: { v: ['u', 'a'],      nasal: 2 },
    iong: { v: ['i', 'o'],      nasal: 2 },
    // English-friendly extras
    ee:   { v: ['i'],           nasal: 0 },
    oo:   { v: ['u'],           nasal: 0 },
    aw:   { v: ['o'],           nasal: 0 },
    oi:   { v: ['o', 'i'],      nasal: 0 },
    oy:   { v: ['o', 'i'],      nasal: 0 },
    ar:   { v: ['a', 'er'],     nasal: 0 },
    or:   { v: ['o', 'er'],     nasal: 0 },
    ir:   { v: ['er'],          nasal: 0 },
    ur:   { v: ['er'],          nasal: 0 },
    am:   { v: ['a'],           nasal: 1 },
    em:   { v: ['eh'],          nasal: 1 },
    im:   { v: ['i'],           nasal: 1 },
    om:   { v: ['o'],           nasal: 1 },
    um:   { v: ['e'],           nasal: 1 },
  };

  // Consonant acoustic profiles: burst/frication band, voicing, aspiration, and formant-locus coarticulation
  const CONSONANTS = {
    // Plosives
    b:  { kind: 'plosive',   voiced: true,  asp: 0.0, hz:  800, bw:  450, ng: 0.42, durMs: 14, locus: [260,  750, 2100] },
    p:  { kind: 'plosive',   voiced: false, asp: 0.5, hz:  820, bw:  500, ng: 0.56, durMs: 18, locus: [260,  780, 2150] },
    d:  { kind: 'plosive',   voiced: true,  asp: 0.0, hz: 3400, bw:  900, ng: 0.42, durMs: 13, locus: [280, 1800, 2700] },
    t:  { kind: 'plosive',   voiced: false, asp: 0.6, hz: 3450, bw:  950, ng: 0.58, durMs: 18, locus: [280, 1820, 2750] },
    g:  { kind: 'plosive',   voiced: true,  asp: 0.0, hz: 2100, bw:  700, ng: 0.44, durMs: 14, locus: [280, 1500, 2300] },
    k:  { kind: 'plosive',   voiced: false, asp: 0.6, hz: 2150, bw:  750, ng: 0.58, durMs: 18, locus: [280, 1520, 2350] },
    // Fricatives (-5 dB attenuation ≈ 0.56x)
    f:  { kind: 'fricative', voiced: false, asp: 0.0, hz: 2400, bw: 1300, ng: 0.34, durMs: 19, locus: [300, 1050, 2350] },
    v:  { kind: 'fricative', voiced: true,  asp: 0.0, hz: 2350, bw: 1200, ng: 0.26, durMs: 17, locus: [300, 1050, 2350] },
    th: { kind: 'fricative', voiced: false, asp: 0.0, hz: 2450, bw: 1400, ng: 0.32, durMs: 19, locus: [300, 1450, 2500] },
    s:  { kind: 'fricative', voiced: false, asp: 0.0, hz: 5200, bw: 1200, ng: 0.44, durMs: 21, locus: [300, 1750, 2750] },
    sh: { kind: 'fricative', voiced: false, asp: 0.0, hz: 2900, bw:  900, ng: 0.46, durMs: 21, locus: [320, 1650, 2250] },
    x:  { kind: 'fricative', voiced: false, asp: 0.0, hz: 3600, bw: 1000, ng: 0.45, durMs: 21, locus: [280, 2150, 2950] },
    h:  { kind: 'breath',    voiced: false, asp: 0.7, hz: 1800, bw: 1400, ng: 0.38, durMs: 18, locus: null },
    // Affricates (-5 dB frication after brief stop)
    z:  { kind: 'affricate', voiced: true,  asp: 0.0, hz: 5100, bw: 1200, ng: 0.38, durMs: 18, locus: [300, 1750, 2750] },
    c:  { kind: 'affricate', voiced: false, asp: 0.3, hz: 5200, bw: 1250, ng: 0.48, durMs: 22, locus: [300, 1750, 2750] },
    zh: { kind: 'affricate', voiced: true,  asp: 0.0, hz: 2850, bw:  880, ng: 0.40, durMs: 19, locus: [320, 1650, 2250] },
    ch: { kind: 'affricate', voiced: false, asp: 0.3, hz: 2950, bw:  920, ng: 0.50, durMs: 22, locus: [320, 1650, 2250] },
    j:  { kind: 'affricate', voiced: true,  asp: 0.0, hz: 3550, bw:  980, ng: 0.40, durMs: 19, locus: [280, 2150, 2950] },
    q:  { kind: 'affricate', voiced: false, asp: 0.3, hz: 3650, bw: 1050, ng: 0.48, durMs: 22, locus: [280, 2150, 2950] },
    // Nasals, Liquids & Glides
    m:  { kind: 'nasal',     voiced: true,  asp: 0.0, hz:  280, bw:   95, ng: 0.0,  durMs: 18, locus: [280,  850, 2200] },
    n:  { kind: 'nasal',     voiced: true,  asp: 0.0, hz:  280, bw:   95, ng: 0.0,  durMs: 17, locus: [280, 1700, 2650] },
    l:  { kind: 'liquid',    voiced: true,  asp: 0.0, hz:    0, bw:    0, ng: 0.0,  durMs: 18, locus: [340, 1550, 2600] },
    r:  { kind: 'liquid',    voiced: true,  asp: 0.0, hz:    0, bw:    0, ng: 0.0,  durMs: 18, locus: [360, 1300, 1600] },
    w:  { kind: 'glide',     voiced: true,  asp: 0.0, hz:    0, bw:    0, ng: 0.0,  durMs: 18, locus: [330,  820, 2300] },
    y:  { kind: 'glide',     voiced: true,  asp: 0.0, hz:    0, bw:    0, ng: 0.0,  durMs: 18, locus: [310, 2280, 3050] },
  };

  // Mandarin lexical tone contours (in semitones, applied at 35% blend)
  const TONE_CURVES = {
    1: [0.8, 0.8],
    2: [-0.6, 1.5],
    3: [-0.9, -1.7, -0.6],
    4: [1.5, -1.2],
    5: [-0.7, -0.7],
  };

  const PAUSE_MS = {
    ',': 130,
    ';': 180,
    '.': 280,
    '?': 300,
    '!': 300,
    '…': 240,
    '~': 90,
    '':  0,
  };

  // ── Utilities & Deterministic PRNG ──────────────────────────────────────────

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function hashString(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) || 1;
  }

  function stToRatio(st) {
    return Math.pow(2, st / 12);
  }

  function sampleCurve(pts, t) {
    if (!pts || pts.length === 0) return 0;
    if (pts.length === 1) return pts[0];
    const x = clamp(t, 0, 1) * (pts.length - 1);
    const i = Math.min(pts.length - 2, x | 0);
    const f = x - i;
    return pts[i] + (pts[i + 1] - pts[i]) * f;
  }

  // ── Built-in Fallback Tokenizer (when HAGEMI.animaleseDict is absent) ──────

  const FALLBACK_INITIALS = ['', 'b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x', 'zh', 'ch', 'sh', 'r', 'z', 'c', 's', 'w', 'y'];
  const FALLBACK_FINALS = ['a', 'o', 'e', 'i', 'u', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong', 'ia', 'ie', 'ua', 'uo'];
  const WEAK_CJK = new Set(['的', '了', '呢', '吗', '吧', '啊', '呀', '哦', '嘛', '么', '着', '过', '地', '得']);
  const WEAK_EN = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'is', 'it', 'at', 'on', 'for', 'and', 'or', 'but', 'be', 'as', 'by']);

  function normalizeEndPunct(ch) {
    if (!ch) return '';
    if (ch === ',' || ch === '，' || ch === '、') return ',';
    if (ch === ';' || ch === '；' || ch === ':' || ch === '：') return ';';
    if (ch === '.' || ch === '。') return '.';
    if (ch === '?' || ch === '？') return '?';
    if (ch === '!' || ch === '！') return '!';
    if (ch === '…') return '…';
    if (ch === '~' || ch === '～') return '~';
    return '';
  }

  function fallbackTokenizeWord(word) {
    const clean = word.toLowerCase().replace(/[^a-z]/g, '');
    if (!clean) return [];
    const weakWord = WEAK_EN.has(clean);
    const parts = clean.match(/[^aeiouy]*[aeiouy]+(?:[^aeiouy](?![aeiouy]))?/g) || [clean];
    const units = [];
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      let initial = '';
      let rest = p;
      const two = rest.slice(0, 2);
      if (two === 'sh' || two === 'ch' || two === 'th' || two === 'zh') {
        initial = two;
        rest = rest.slice(2);
      } else if (two === 'ph') {
        initial = 'f';
        rest = rest.slice(2);
      } else if (two === 'wh') {
        initial = 'w';
        rest = rest.slice(2);
      } else if (two === 'qu') {
        initial = 'k';
        rest = 'u' + rest.slice(2);
      } else if (rest.length && CONSONANTS[rest[0]]) {
        initial = rest[0];
        rest = rest.slice(1);
      } else if (rest.length && rest[0] === 'c') {
        initial = (rest[1] === 'e' || rest[1] === 'i' || rest[1] === 'y') ? 's' : 'k';
        rest = rest.slice(1);
      }
      while (rest.length > 1 && !/[aeiouy]/.test(rest[0])) rest = rest.slice(1);
      let final = 'a';
      if (FINALS[rest]) {
        final = rest;
      } else {
        const m = rest.match(/^(ai|ei|ao|ou|ee|oo|oi|oy|ia|ie|ua|uo|ar|or|ir|ur|an|en|in|un|am|em|im|om|um|[aeiouy])/);
        if (m) {
          final = m[1] === 'y' ? 'i' : (FINALS[m[1]] ? m[1] : 'a');
        }
      }
      units.push({
        initial,
        final,
        tone: 0,
        stress: (!weakWord && i === 0) ? 1 : 0,
        weak: weakWord || (parts.length > 2 && i > 0),
        pos: 0,
        of: 1,
        raw: p,
      });
    }
    return units;
  }

  function fallbackParseText(text) {
    const src = String(text || '').replace(/\.{3,}/g, '…').trim();
    if (!src) return [];
    const phrases = [];
    let cur = [];

    const flush = (end) => {
      if (!cur.length) {
        if (phrases.length && end && !phrases[phrases.length - 1].end) {
          phrases[phrases.length - 1].end = end;
        }
        return;
      }
      const n = cur.length;
      for (let i = 0; i < n; i++) {
        cur[i].pos = i;
        cur[i].of = n;
      }
      phrases.push({ units: cur, end: end || '' });
      cur = [];
    };

    const tokenRe = /[\u4e00-\u9fff]|[A-Za-z]+|[0-9]+|[,，、;；:：.。?？!！…~～\n]/g;
    let m;
    while ((m = tokenRe.exec(src)) !== null) {
      const tok = m[0];
      if (tok === '\n') {
        flush(',');
        continue;
      }
      const end = normalizeEndPunct(tok);
      if (end) {
        flush(end);
        continue;
      }
      if (/^[\u4e00-\u9fff]$/.test(tok)) {
        const cp = tok.charCodeAt(0);
        const h = Math.imul(cp ^ 0x9e3779b9, 2654435761) >>> 0;
        const weak = WEAK_CJK.has(tok);
        cur.push({
          initial: FALLBACK_INITIALS[h % FALLBACK_INITIALS.length],
          final: FALLBACK_FINALS[(h >>> 6) % FALLBACK_FINALS.length],
          tone: weak ? 5 : ((h >>> 12) % 4) + 1,
          stress: weak ? 0 : 1,
          weak,
          pos: 0,
          of: 1,
          raw: tok,
        });
      } else if (/^[A-Za-z]+$/.test(tok)) {
        const wUnits = fallbackTokenizeWord(tok);
        for (let i = 0; i < wUnits.length; i++) cur.push(wUnits[i]);
      } else if (/^[0-9]+$/.test(tok)) {
        const digits = ['ling', 'yi', 'er', 'san', 'si', 'wu', 'liu', 'qi', 'ba', 'jiu'];
        for (let i = 0; i < Math.min(tok.length, 4); i++) {
          const wUnits = fallbackTokenizeWord(digits[tok.charCodeAt(i) - 48] || 'yi');
          for (let j = 0; j < wUnits.length; j++) cur.push(wUnits[j]);
        }
      }
    }
    flush('');
    return phrases;
  }

  function parseInput(text) {
    if (NS.animaleseDict && typeof NS.animaleseDict.parseText === 'function') {
      const parsed = NS.animaleseDict.parseText(text);
      if (Array.isArray(parsed)) return parsed;
    }
    return fallbackParseText(text);
  }

  // ── Utterance Length Capping (preserve opening + closing phrases cleanly) ──

  function reindexPhrase(units, end) {
    const n = units.length;
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const u = units[i];
      out[i] = {
        initial: u.initial || '',
        final: u.final || 'a',
        tone: u.tone || 0,
        stress: u.stress ? 1 : 0,
        weak: !!u.weak,
        pos: i,
        of: n,
        raw: u.raw || '',
      };
    }
    return { units: out, end: end || '' };
  }

  function trimPhraseMiddle(phrase, limit) {
    const u = phrase.units;
    if (u.length <= limit) return reindexPhrase(u, phrase.end);
    const head = Math.max(1, Math.ceil(limit * 0.52));
    const tail = Math.max(1, limit - head);
    return reindexPhrase(u.slice(0, head).concat(u.slice(u.length - tail)), phrase.end);
  }

  function capPhrases(phrases, maxSyllables) {
    const clean = [];
    let total = 0;
    for (let i = 0; i < phrases.length; i++) {
      const p = phrases[i];
      if (p && Array.isArray(p.units) && p.units.length > 0) {
        clean.push(p);
        total += p.units.length;
      }
    }
    if (!clean.length || total <= maxSyllables) {
      return clean.map(p => reindexPhrase(p.units, p.end));
    }
    if (clean.length === 1) {
      return [trimPhraseMiddle(clean[0], maxSyllables)];
    }

    const last = clean[clean.length - 1];
    const maxTailBudget = Math.max(4, Math.floor(maxSyllables * 0.45));
    const tailPhrase = last.units.length <= maxTailBudget
      ? reindexPhrase(last.units, last.end)
      : trimPhraseMiddle(last, maxTailBudget);
    const headBudget = Math.max(2, maxSyllables - tailPhrase.units.length);

    const keptHead = [];
    let used = 0;
    for (let i = 0; i < clean.length - 1; i++) {
      const p = clean[i];
      if (used + p.units.length <= headBudget) {
        keptHead.push(reindexPhrase(p.units, p.end));
        used += p.units.length;
      } else {
        if (keptHead.length === 0) {
          keptHead.push(trimPhraseMiddle({ units: p.units, end: p.end || ',' }, headBudget));
        }
        break;
      }
    }
    keptHead.push(tailPhrase);
    return keptHead;
  }

  // ── Digital Resonators & Biquads ────────────────────────────────────────────

  function calcResonator(freqHz, bwHz, sr, out) {
    const f = clamp(freqHz, 60, sr * 0.43);
    const bw = clamp(bwHz, 35, sr * 0.25);
    const r = Math.exp(-Math.PI * bw / sr);
    const w = (2 * Math.PI * f) / sr;
    out[2] = -(r * r);
    out[1] = 2 * r * Math.cos(w);
    out[0] = (1 - r) * Math.sqrt(Math.max(0.05, 1 - 2 * r * Math.cos(2 * w) + r * r));
  }

  function makeBiquadLowpass(fc, q, sr) {
    const f = clamp(fc, 80, sr * 0.44);
    const w0 = (2 * Math.PI * f) / sr;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const b0 = (1 - cosW) * 0.5;
    const b1 = 1 - cosW;
    const b2 = b0;
    const a0 = 1 + alpha;
    const a1 = -2 * cosW;
    const a2 = 1 - alpha;
    return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
  }

  function makeBiquadHighpass(fc, q, sr) {
    const f = clamp(fc, 20, sr * 0.4);
    const w0 = (2 * Math.PI * f) / sr;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const b0 = (1 + cosW) * 0.5;
    const b1 = -(1 + cosW);
    const b2 = b0;
    const a0 = 1 + alpha;
    const a1 = -2 * cosW;
    const a2 = 1 - alpha;
    return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
  }

  function makeBiquadPeaking(fc, q, gainDb, sr) {
    const f = clamp(fc, 80, sr * 0.44);
    const A = Math.pow(10, gainDb / 40);
    const w0 = (2 * Math.PI * f) / sr;
    const cosW = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    const b0 = 1 + alpha * A;
    const b1 = -2 * cosW;
    const b2 = 1 - alpha * A;
    const a0 = 1 + alpha / A;
    const a1 = -2 * cosW;
    const a2 = 1 - alpha / A;
    return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
  }

  // ── Syllable Synthesis ──────────────────────────────────────────────────────

  function resolveFinal(finalStr) {
    const key = String(finalStr || 'a').toLowerCase();
    if (FINALS[key]) return FINALS[key];
    const m = key.match(/(ai|ei|ao|ou|ia|ie|ua|uo|an|en|in|un|ang|eng|ing|ong|[aoeiuv])/);
    if (m && FINALS[m[1]]) return FINALS[m[1]];
    return FINALS.a;
  }

  function interpFormants(vowelSeq, t, formantScale, outF, outBw) {
    const n = vowelSeq.length;
    const bwScale = 0.75 + 0.25 * formantScale;
    if (n === 1) {
      const v = VOWELS[vowelSeq[0]] || VOWELS.a;
      outF[0] = v.f[0] * formantScale;
      outF[1] = v.f[1] * formantScale;
      outF[2] = v.f[2] * formantScale;
      outBw[0] = v.bw[0] * bwScale;
      outBw[1] = v.bw[1] * bwScale;
      outBw[2] = v.bw[2] * bwScale;
      return;
    }
    const u = t * t * (3 - 2 * t) * (n - 1);
    const idx = Math.min(n - 2, u | 0);
    const frac = u - idx;
    const v0 = VOWELS[vowelSeq[idx]] || VOWELS.a;
    const v1 = VOWELS[vowelSeq[idx + 1]] || VOWELS.a;
    outF[0] = (v0.f[0] + (v1.f[0] - v0.f[0]) * frac) * formantScale;
    outF[1] = (v0.f[1] + (v1.f[1] - v0.f[1]) * frac) * formantScale;
    outF[2] = (v0.f[2] + (v1.f[2] - v0.f[2]) * frac) * formantScale;
    outBw[0] = (v0.bw[0] + (v1.bw[0] - v0.bw[0]) * frac) * bwScale;
    outBw[1] = (v0.bw[1] + (v1.bw[1] - v0.bw[1]) * frac) * bwScale;
    outBw[2] = (v0.bw[2] + (v1.bw[2] - v0.bw[2]) * frac) * bwScale;
  }

  // Reusable scratch coefficient arrays (zero per-block allocations)
  const _c1 = new Float64Array(3);
  const _c2 = new Float64Array(3);
  const _c3 = new Float64Array(3);
  const _cn = new Float64Array(3);
  const _cc = new Float64Array(3);
  const _curF = new Float64Array(3);
  const _curBw = new Float64Array(3);

  function renderSyllable(unit, ctx) {
    const {
      sr, preset, speedFactor, baseHz, end, seed,
      isFirst, isLast, isPenult, durMs, gainMul,
    } = ctx;

    const totalSamples = Math.max(120, Math.round((durMs * sr) / 1000));
    const out = new Float32Array(totalSamples);

    const cons = unit.initial ? CONSONANTS[String(unit.initial).toLowerCase()] || null : null;
    const fin = resolveFinal(unit.final);
    const fScale = preset.formantScale;

    let consMs = 0;
    if (cons) {
      const rawMs = cons.durMs / Math.pow(speedFactor, 0.55);
      consMs = isFirst ? clamp(rawMs * 1.18, 18, 26) : clamp(rawMs * 0.85, 11, 16);
    }
    const consSamples = Math.min(Math.floor(totalSamples * 0.36), Math.round((consMs * sr) / 1000));
    const glideSamples = Math.round((22 * sr) / 1000);
    const halfGlide = glideSamples >> 1;
    const vowelSamples = Math.max(1, totalSamples - consSamples);
    const invVowel = 1 / vowelSamples;
    const invCons = consSamples > 0 ? (1 / consSamples) : 1;

    // Inline deterministic xorshift32 PRNG (identical in Node.js & Chromium, zero closure overhead)
    let rs = (seed | 0) || 0x12345678;
    rs ^= rs << 13; rs ^= rs >>> 17; rs ^= rs << 5;
    const jitter = (rs * 4.656612873077393e-10) * 0.25; // in [-0.25, +0.25] st

    // Base pitch in semitones: declination + onset lift + stress + jitter + punctuation
    let baseSt = -0.06 * unit.pos + jitter;
    if (isFirst) baseSt += 0.8;
    if (unit.stress) baseSt += 0.4;

    let endGlideSt = 0;
    let punctGain = 1.0;
    let attackMs = isFirst ? 9 : 11;
    let releaseMs = isLast ? 28 : Math.min(20, durMs * 0.32);

    if (end === '?') {
      if (isPenult) baseSt += 1.2;
      if (isLast) {
        baseSt += 2.0;
        endGlideSt = 3.2;
      }
    } else if (end === '!') {
      baseSt += 1.2;
      punctGain = 1.20;
      attackMs = 7;
    } else if (end === '…') {
      if (isLast) {
        baseSt -= 1.0;
        endGlideSt = -1.8;
        punctGain = 0.82;
        releaseMs = 34;
      }
    } else if (isLast) {
      endGlideSt = -0.7;
    }

    const weakGain = (unit.weak && !isFirst && !isLast) ? 0.794 : 1.0; // -2 dB on interior weak particles
    const sylGain = gainMul * punctGain * weakGain;
    const tonePts = TONE_CURVES[unit.tone] || null;

    // Precompute static nasal & consonant resonators
    calcResonator(270 * (0.85 + 0.15 * fScale), 90, sr, _cn);
    const na = _cn[0], nb = _cn[1], nc = _cn[2];

    let ca = 0, cb = 0, cc = 0;
    if (cons && cons.hz > 0) {
      const cHz = cons.kind === 'nasal' ? cons.hz : cons.hz * (0.86 + 0.14 * fScale);
      calcResonator(cHz, cons.bw, sr, _cc);
      ca = _cc[0]; cb = _cc[1]; cc = _cc[2];
    }

    const locusF = cons && cons.locus
      ? [cons.locus[0] * fScale, cons.locus[1] * fScale, cons.locus[2] * fScale]
      : null;

    const attackSamples = Math.max(16, Math.round((attackMs * sr) / 1000));
    const releaseSamples = Math.max(24, Math.min(totalSamples >> 1, Math.round((releaseMs * sr) / 1000)));
    const invAttack = 1 / attackSamples;
    const invRelease = 1 / releaseSamples;

    const consKind = cons ? cons.kind : '';
    const consVoiced = cons ? cons.voiced : false;
    const consAsp = cons ? cons.asp : 0;
    const consNg = cons ? cons.ng : 0;
    const closureSamples = (consKind === 'plosive' || consKind === 'affricate')
      ? Math.min(consSamples >> 1, Math.round(((isFirst ? 7 : 4) * sr) / 1000))
      : 0;
    const postClosureLen = Math.max(1, consSamples - closureSamples);
    const invPostClosure = 1 / postClosureLen;

    let f1a = 0, f1b = 0, f1c = 0, f1y1 = 0, f1y2 = 0;
    let f2a = 0, f2b = 0, f2c = 0, f2y1 = 0, f2y2 = 0;
    let f3a = 0, f3b = 0, f3c = 0, f3y1 = 0, f3y2 = 0;
    let ny1 = 0, ny2 = 0;
    let cy1 = 0, cy2 = 0;

    // Start at glottal zero-crossing (phase = 0) so sample 0 never injects a click impulse
    let phase = 0;
    let phaseInc = baseHz / sr;
    let prevG = 0;
    const breathAmt = preset.breath;
    const finNasal = fin.nasal;
    const nasalPeak = finNasal === 2 ? 0.55 : 0.42;
    const invSr = 1 / sr;
    const invRise = 1 / 0.42;
    const invFall = 1 / 0.20;
    const invHalfGlide = halfGlide > 0 ? (1 / halfGlide) : 0;
    const invGlide = glideSamples > 0 ? (1 / glideSamples) : 0;

    for (let i = 0; i < totalSamples; i++) {
      const inCons = i < consSamples;
      const vIdx = i - consSamples;
      const vt = inCons ? 0 : (vIdx * invVowel);

      // Fine control-rate update every 8 samples (~0.33 ms at 24 kHz) to avoid filter-step clicks
      if ((i & 7) === 0) {
        interpFormants(fin.v, vt, fScale, _curF, _curBw);

        if (locusF) {
          let coart = 0;
          if (inCons) {
            coart = 1.0;
          } else if (vIdx < glideSamples) {
            const g = 1 - (vIdx * invGlide);
            coart = g * g;
          }
          if (coart > 0.001) {
            _curF[0] += (locusF[0] - _curF[0]) * coart;
            _curF[1] += (locusF[1] - _curF[1]) * coart;
            _curF[2] += (locusF[2] - _curF[2]) * coart;
          }
        }

        const nasalCoda = (finNasal > 0 && vt > 0.65) ? ((vt - 0.65) * 2.857142857) : 0;
        calcResonator(_curF[0], _curBw[0] * (1 + 0.35 * nasalCoda), sr, _c1);
        calcResonator(_curF[1], _curBw[1], sr, _c2);
        calcResonator(_curF[2], _curBw[2], sr, _c3);
        f1a = _c1[0]; f1b = _c1[1]; f1c = _c1[2];
        f2a = _c2[0]; f2b = _c2[1]; f2c = _c2[2];
        f3a = _c3[0]; f3b = _c3[1]; f3c = _c3[2];

        const toneSt = tonePts ? sampleCurve(tonePts, vt) * 0.35 : 0;
        const instHz = clamp(baseHz * stToRatio(baseSt + toneSt + endGlideSt * vt * vt), 75, 1100);
        phaseInc = instHz * invSr;
      }

      phase += phaseInc;
      if (phase >= 1) phase -= 1;

      // Soft Rosenberg/LF-style polynomial glottal pulse (smooth C1 rise/fall, closed silent phase)
      let g = 0;
      if (phase < 0.42) {
        const u = phase * invRise;
        g = u * u * (3 - 2 * u);
      } else if (phase < 0.62) {
        const v = (phase - 0.42) * invFall;
        g = 1 - v * v * (3 - 2 * v);
      }
      const glottalDeriv = g - 0.96 * prevG;
      prevG = g;

      // Inline xorshift32 white noise in [-1, 1]
      rs ^= rs << 13; rs ^= rs >>> 17; rs ^= rs << 5;
      const white = rs * 4.656612873077393e-10;

      let voiceEnv = 1.0;
      let consNoise = 0.0;
      let consNasal = 0.0;
      let breathBoost = 0.0;

      if (inCons && cons) {
        const ct = i * invCons;
        if (consKind === 'plosive') {
          if (i < closureSamples) {
            voiceEnv = consVoiced ? 0.14 : 0.0;
          } else {
            const bt = (i - closureSamples) * invPostClosure;
            // Smooth raised-sine onset avoids 1-sample step click / keyboard-pop transient
            const burstEnv = Math.sin(Math.PI * bt) * (1 - 0.45 * bt);
            consNoise = white * consNg * burstEnv;
            breathBoost = consAsp * burstEnv * 0.09;
            voiceEnv = consVoiced ? (0.30 + 0.70 * bt) : (bt > 0.55 ? (bt - 0.55) * 2.222222222 : 0.0);
          }
        } else if (consKind === 'fricative') {
          const fEnv = Math.sin(Math.PI * ct);
          consNoise = white * consNg * fEnv;
          voiceEnv = consVoiced ? 0.42 : (ct > 0.72 ? (ct - 0.72) * 3.571428571 : 0.0);
        } else if (consKind === 'affricate') {
          if (i < closureSamples) {
            voiceEnv = consVoiced ? 0.14 : 0.0;
          } else {
            const bt = (i - closureSamples) * invPostClosure;
            const fEnv = Math.sin(Math.PI * bt);
            consNoise = white * consNg * fEnv;
            voiceEnv = consVoiced ? 0.35 : (bt > 0.72 ? (bt - 0.72) * 3.571428571 : 0.0);
          }
        } else if (consKind === 'breath') {
          breathBoost = 0.14 * Math.sin(Math.PI * ct);
          voiceEnv = ct * ct;
        } else if (consKind === 'nasal') {
          consNasal = 0.72 * (1 - ct * 0.4);
          voiceEnv = 0.35 + 0.65 * ct;
        } else {
          voiceEnv = 0.72 + 0.28 * ct;
        }
      } else if (consAsp > 0 && vIdx < halfGlide) {
        const at = vIdx * invHalfGlide;
        breathBoost = consAsp * 0.06 * (1 - at) * (1 - at);
      }

      const tractIn = glottalDeriv * voiceEnv + white * (breathAmt * (0.55 + 0.45 * g) + breathBoost);

      const y1 = f1a * tractIn + f1b * f1y1 + f1c * f1y2;
      f1y2 = f1y1; f1y1 = y1;
      const y2 = f2a * tractIn + f2b * f2y1 + f2c * f2y2;
      f2y2 = f2y1; f2y1 = y2;
      const y3 = f3a * tractIn + f3b * f3y1 + f3c * f3y2;
      f3y2 = f3y1; f3y1 = y3;

      const nasalCodaAmt = (finNasal > 0 && vt > 0.65) ? ((vt - 0.65) * 2.857142857 * nasalPeak) : 0;
      const nasalTotal = consNasal > nasalCodaAmt ? consNasal : nasalCodaAmt;
      let yNas = 0;
      if (nasalTotal > 0.001) {
        const yn = na * glottalDeriv + nb * ny1 + nc * ny2;
        ny2 = ny1; ny1 = yn;
        yNas = yn * nasalTotal;
      }

      // Parallel Klatt-style alternating polarity sum with mild F1 nasal damping
      let sample = (y1 * (1 - 0.25 * nasalCodaAmt)) - (y2 * 0.62) + (y3 * 0.26) + yNas;

      if (consNoise !== 0) {
        const yc = ca * consNoise + cb * cy1 + cc * cy2;
        cy2 = cy1; cy1 = yc;
        sample += Math.tanh(yc * 1.4) * 0.18;
      }

      // Smoothstep attack & release envelope
      let env = 1.0;
      if (i < attackSamples) {
        const u = i * invAttack;
        env = u * u * (3 - 2 * u);
      }
      const rem = totalSamples - 1 - i;
      if (rem < releaseSamples) {
        const u = rem * invRelease;
        env *= u * u * (3 - 2 * u);
      }

      // Gentle per-syllable transient tame prevents any single spike from standing out
      out[i] = Math.tanh(sample * 2.2) * 0.48 * env * sylGain;
    }

    return out;
  }

  // ── Main Synthesis Entrypoint ───────────────────────────────────────────────

  function synth(text, options) {
    const opts = options || {};
    const sampleRate = clamp(Math.round(Number(opts.sampleRate) || 24000), 8000, 48000);
    const presetName = (opts.preset && PRESETS[opts.preset]) ? opts.preset : DEFAULT_SETTINGS.preset;
    const preset = PRESETS[presetName];
    const moodMod = (opts.mood && MOOD_MOD[opts.mood]) ? MOOD_MOD[opts.mood] : { pitch: 1, speed: 1, gain: 1 };

    const speedFactor = clamp((Number(opts.speed ?? DEFAULT_SETTINGS.speed) || 100) / 100, 0.5, 2.0) * moodMod.speed;
    const pitchFactor = clamp((Number(opts.pitch ?? DEFAULT_SETTINGS.pitch) || 100) / 100, 0.5, 2.0) * moodMod.pitch;
    const maxSyllables = Math.max(2, Math.round(Number(opts.maxSyllables ?? DEFAULT_MAX_SYLLABLES) || DEFAULT_MAX_SYLLABLES));

    const rawPhrases = parseInput(text);
    const phrases = capPhrases(rawPhrases, maxSyllables);
    if (!phrases.length) {
      return { samples: new Float32Array(0), sampleRate, duration: 0, unitsCount: 0 };
    }

    let seedState = hashString(`${presetName}|${String(text || '')}`);
    const baseHz = preset.baseHz * pitchFactor;
    const baseOverlapMs = preset.overlapMs / speedFactor;

    const placements = [];
    let cursor = 0;
    let totalLen = 0;
    let unitsCount = 0;

    for (let pi = 0; pi < phrases.length; pi++) {
      const phrase = phrases[pi];
      const units = phrase.units;
      const n = units.length;

      for (let ui = 0; ui < n; ui++) {
        const u = units[ui];
        const isFirst = ui === 0;
        const isLast = ui === n - 1;
        const isPenult = n >= 2 && ui === n - 2;

        let durMs;
        if (isFirst && isLast) {
          durMs = preset.endMs / speedFactor;
        } else if (isFirst) {
          durMs = preset.startMs / speedFactor;
        } else if (isLast) {
          durMs = preset.endMs / speedFactor;
        } else {
          durMs = (preset.stepMs + preset.overlapMs) / speedFactor;
          if (u.weak) durMs *= 0.80;
        }

        seedState = (Math.imul(seedState, 1664525) + 1013904223) >>> 0;

        const buf = renderSyllable(u, {
          sr: sampleRate,
          preset,
          speedFactor,
          baseHz,
          end: phrase.end,
          seed: seedState,
          isFirst,
          isLast,
          isPenult,
          durMs,
          gainMul: 1.0,
        });

        placements.push({ offset: cursor, buf });
        const endPos = cursor + buf.length;
        if (endPos > totalLen) totalLen = endPos;
        unitsCount++;

        if (!isLast) {
          const ovSamples = Math.min(Math.floor(buf.length * 0.42), Math.round((baseOverlapMs * sampleRate) / 1000));
          cursor += Math.max(1, buf.length - ovSamples);
        } else {
          cursor = endPos;
        }
      }

      const pauseMs = PAUSE_MS[phrase.end] || 0;
      if (pi < phrases.length - 1) {
        const gapMs = (pauseMs || 110) / Math.sqrt(speedFactor);
        cursor += Math.round((gapMs * sampleRate) / 1000);
      } else {
        totalLen = Math.max(totalLen, cursor + Math.round((25 * sampleRate) / 1000));
      }
    }

    const mix = new Float32Array(totalLen);
    for (let i = 0; i < placements.length; i++) {
      const { offset, buf } = placements[i];
      for (let j = 0; j < buf.length; j++) {
        mix[offset + j] += buf[j];
      }
    }

    // Single-pass ACNH Master Spectral Shaping:
    // DC HPF (65 Hz) -> Warmth EQ (-2 dB @ 1050 Hz, +2.2 dB @ 1900 Hz) -> 4th-order LPF (4400 Hz) -> tanh soft limiter (<= 0.92)
    const hp = makeBiquadHighpass(65, 0.7071, sampleRate);
    const eq1 = makeBiquadPeaking(1050, 1.1, -2.0, sampleRate);
    const eq2 = makeBiquadPeaking(1900, 1.2, 2.2, sampleRate);
    const lp1 = makeBiquadLowpass(4400, 0.5412, sampleRate);
    const lp2 = makeBiquadLowpass(4400, 1.3066, sampleRate);

    const h0 = hp[0], h1 = hp[1], h2 = hp[2], h3 = hp[3], h4 = hp[4];
    const d0 = eq1[0], d1 = eq1[1], d2 = eq1[2], d3 = eq1[3], d4 = eq1[4];
    const e0 = eq2[0], e1 = eq2[1], e2 = eq2[2], e3 = eq2[3], e4 = eq2[4];
    const p0 = lp1[0], p1 = lp1[1], p2 = lp1[2], p3 = lp1[3], p4 = lp1[4];
    const q0 = lp2[0], q1 = lp2[1], q2 = lp2[2], q3 = lp2[3], q4 = lp2[4];

    let hx1 = 0, hx2 = 0, hy1 = 0, hy2 = 0;
    let dx1 = 0, dx2 = 0, dy1 = 0, dy2 = 0;
    let ex1 = 0, ex2 = 0, ey1 = 0, ey2 = 0;
    let px1 = 0, px2 = 0, py1 = 0, py2 = 0;
    let qx1 = 0, qx2 = 0, qy1 = 0, qy2 = 0;

    const gainScaled = (preset.gain * moodMod.gain * 6.8) / 0.92;

    for (let i = 0; i < totalLen; i++) {
      const x = mix[i];
      const yh = h0 * x + h1 * hx1 + h2 * hx2 - h3 * hy1 - h4 * hy2;
      hx2 = hx1; hx1 = x; hy2 = hy1; hy1 = yh;

      const yd = d0 * yh + d1 * dx1 + d2 * dx2 - d3 * dy1 - d4 * dy2;
      dx2 = dx1; dx1 = yh; dy2 = dy1; dy1 = yd;

      const ye = e0 * yd + e1 * ex1 + e2 * ex2 - e3 * ey1 - e4 * ey2;
      ex2 = ex1; ex1 = yd; ey2 = ey1; ey1 = ye;

      const yp = p0 * ye + p1 * px1 + p2 * px2 - p3 * py1 - p4 * py2;
      px2 = px1; px1 = ye; py2 = py1; py1 = yp;

      const yq = q0 * yp + q1 * qx1 + q2 * qx2 - q3 * qy1 - q4 * qy2;
      qx2 = qx1; qx1 = yp; qy2 = qy1; qy1 = yq;

      // Soft tanh limiter guaranteeing peak <= 0.92
      mix[i] = 0.92 * Math.tanh(yq * gainScaled);
    }

    return {
      samples: mix,
      sampleRate,
      duration: totalLen / sampleRate,
      unitsCount,
    };
  }

  // ── WAV Packer (44-byte RIFF/WAVE + 16-bit LE mono PCM) ────────────────────

  function toWav(samples, sampleRate) {
    const sr = Math.round(Number(sampleRate) || 24000);
    const len = samples ? samples.length : 0;
    const dataBytes = len * 2;
    const buf = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buf);

    const writeStr = (off, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataBytes, true);

    let off = 44;
    for (let i = 0; i < len; i++) {
      if (samples instanceof Int16Array) {
        view.setInt16(off, samples[i], true);
      } else {
        const s = clamp(samples[i], -1, 1);
        view.setInt16(off, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
      }
      off += 2;
    }

    return new Uint8Array(buf);
  }

  // ── Web Audio Player (headless-safe, clean barge-in) ────────────────────────

  function createAnimalesePlayer(win) {
    const w = win || (typeof window !== 'undefined' ? window : null);
    const AudioCtx = w ? (w.AudioContext || w.webkitAudioContext || null) : null;
    let audioCtx = null;
    let activeSource = null;
    let activeGain = null;

    function ensureContext() {
      if (!AudioCtx) return null;
      if (!audioCtx) {
        try {
          audioCtx = new AudioCtx();
        } catch (_) {
          audioCtx = null;
        }
      }
      return audioCtx;
    }

    function unlock() {
      const ctx = ensureContext();
      if (!ctx) return false;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        try {
          const p = ctx.resume();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {}
      }
      return true;
    }

    function stop() {
      if (activeSource) {
        const src = activeSource;
        activeSource = null;
        try { src.onended = null; } catch (_) {}
        try { src.stop(0); } catch (_) {}
        try { src.disconnect(); } catch (_) {}
      }
      if (activeGain) {
        try { activeGain.disconnect(); } catch (_) {}
        activeGain = null;
      }
    }

    function speak(text, opts) {
      stop();
      const o = opts || {};
      if (o.enabled === false) return null;
      if (!text || !String(text).trim()) return null;

      const ctx = ensureContext();
      if (!ctx) return null;
      unlock();

      const res = synth(text, o);
      if (!res.samples || !res.samples.length) return res;

      try {
        const audioBuf = ctx.createBuffer(1, res.samples.length, res.sampleRate);
        audioBuf.getChannelData(0).set(res.samples);

        const src = ctx.createBufferSource();
        src.buffer = audioBuf;

        const gainNode = ctx.createGain();
        const vol = clamp((Number(o.volume ?? DEFAULT_SETTINGS.volume) || 0) / 100, 0, 1.5);
        gainNode.gain.value = vol;

        src.connect(gainNode);
        gainNode.connect(ctx.destination);

        activeSource = src;
        activeGain = gainNode;

        src.onended = () => {
          if (activeSource === src) {
            activeSource = null;
            try { src.disconnect(); } catch (_) {}
            if (activeGain === gainNode) {
              try { gainNode.disconnect(); } catch (_) {}
              activeGain = null;
            }
          }
        };

        src.start(0);
      } catch (_) {
        stop();
      }

      return { duration: res.duration, unitsCount: res.unitsCount };
    }

    function dispose() {
      stop();
      if (audioCtx) {
        const ctx = audioCtx;
        audioCtx = null;
        if (typeof ctx.close === 'function') {
          try {
            const p = ctx.close();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch (_) {}
        }
      }
    }

    return { unlock, speak, stop, dispose };
  }

  // ── Settings UI Renderer (Pet tab) ──────────────────────────────────────────

  function renderSettings(into, ctx) {
    if (!into || !ctx) return;
    const {
      settings, ui = {}, section, field, check, select,
      createSliderBlock, setRangeFill, make, clamp: ctxClamp, patch, preview, stop,
    } = ctx;

    const bound = typeof ctxClamp === 'function' ? ctxClamp : clamp;
    const cfg = Object.assign({}, DEFAULT_SETTINGS, settings && settings.animalese ? settings.animalese : {});

    const syncLocal = (delta) => {
      Object.assign(cfg, delta);
      if (settings) {
        settings.animalese = Object.assign({}, settings.animalese || DEFAULT_SETTINGS, delta);
      }
    };

    const commit = (delta) => {
      syncLocal(delta);
      if (typeof patch === 'function') patch(delta);
    };

    section(ui.animalese_section || 'Animalese (ACNH)');

    field(
      ui.animalese_enabled || 'Voice chatter',
      check(cfg.enabled, (value) => {
        if (!value && typeof stop === 'function') stop();
        commit({ enabled: !!value });
      })
    );

    const presetOptions = [
      ['hagemi', ui.animalese_preset_hagemi || 'Hagemi'],
      ['peppy',  ui.animalese_preset_peppy  || 'Peppy'],
      ['normal', ui.animalese_preset_normal || 'Normal'],
      ['lazy',   ui.animalese_preset_lazy   || 'Lazy'],
      ['cranky', ui.animalese_preset_cranky || 'Cranky'],
    ];

    field(
      ui.animalese_preset || 'Voice preset',
      select(PRESETS[cfg.preset] ? cfg.preset : DEFAULT_SETTINGS.preset, presetOptions, (value) => {
        commit({ preset: value });
      })
    );

    const volCtrl = createSliderBlock(into, {
      label: ui.animalese_volume || 'Voice volume',
      min: 0,
      max: 100,
      step: 5,
      value: bound(Math.round(Number(cfg.volume ?? DEFAULT_SETTINGS.volume)), 0, 100),
      onInput: (val) => syncLocal({ volume: val }),
      onCommit: (val) => commit({ volume: val }),
      onReset: () => {
        const def = DEFAULT_SETTINGS.volume;
        volCtrl.range.value = String(def);
        volCtrl.valEl.textContent = `${def}%`;
        if (typeof setRangeFill === 'function') setRangeFill(volCtrl.range);
        commit({ volume: def });
      },
    });

    const speedCtrl = createSliderBlock(into, {
      label: ui.animalese_speed || 'Voice speed',
      min: 60,
      max: 160,
      step: 5,
      value: bound(Math.round(Number(cfg.speed ?? DEFAULT_SETTINGS.speed)), 60, 160),
      onInput: (val) => syncLocal({ speed: val }),
      onCommit: (val) => commit({ speed: val }),
      onReset: () => {
        const def = DEFAULT_SETTINGS.speed;
        speedCtrl.range.value = String(def);
        speedCtrl.valEl.textContent = `${def}%`;
        if (typeof setRangeFill === 'function') setRangeFill(speedCtrl.range);
        commit({ speed: def });
      },
    });

    const pitchCtrl = createSliderBlock(into, {
      label: ui.animalese_pitch || 'Voice pitch',
      min: 70,
      max: 140,
      step: 5,
      value: bound(Math.round(Number(cfg.pitch ?? DEFAULT_SETTINGS.pitch)), 70, 140),
      onInput: (val) => syncLocal({ pitch: val }),
      onCommit: (val) => commit({ pitch: val }),
      onReset: () => {
        const def = DEFAULT_SETTINGS.pitch;
        pitchCtrl.range.value = String(def);
        pitchCtrl.valEl.textContent = `${def}%`;
        if (typeof setRangeFill === 'function') setRangeFill(pitchCtrl.range);
        commit({ pitch: def });
      },
    });

    const testBtn = make('button', 'update-button soft', into);
    testBtn.type = 'button';
    testBtn.textContent = ui.animalese_test || 'Preview voice';
    testBtn.addEventListener('click', () => {
      if (typeof preview === 'function') preview(Object.assign({}, cfg));
    });
  }

  // ── Export ──────────────────────────────────────────────────────────────────

  NS.animalese = {
    PRESETS,
    MOOD_MOD,
    DEFAULT_SETTINGS,
    DEFAULT_MAX_SYLLABLES,
    synth,
    toWav,
    createAnimalesePlayer,
    renderSettings,
  };
})();


export const MORI_PRESETS = HAGEMI.animalese.PRESETS;
export const MORI_MOOD_MOD = HAGEMI.animalese.MOOD_MOD;
export const MORI_DEFAULT_SETTINGS = HAGEMI.animalese.DEFAULT_SETTINGS;
export const synthMoriAnimalese = HAGEMI.animalese.synth;
export const moriAnimaleseToWav = HAGEMI.animalese.toWav;

const VALID_PRESETS = new Set(Object.keys(MORI_PRESETS));

export function normalizeMoriPreset(raw) {
  const key = String(raw || '').trim().toLowerCase();
  return VALID_PRESETS.has(key) ? key : MORI_DEFAULT_SETTINGS.preset;
}

export function mapMoodStyleToMoriMood(moodStyle) {
  const s = String(moodStyle || '').trim().toLowerCase();
  if (!s) return 'idle';
  if (s.includes('happy') || s.includes('开心') || s.includes('兴奋') || s.includes('cheer') || s.includes('excited')) return 'happy';
  if (s.includes('proud') || s.includes('得意') || s.includes('自豪')) return 'proud';
  if (s.includes('curious') || s.includes('好奇')) return 'curious';
  if (s.includes('think') || s.includes('思考') || s.includes('专注')) return 'thinking';
  if (s.includes('sleep') || s.includes('困') || s.includes('累') || s.includes('疲惫') || s.includes('温柔') || s.includes('gentle')) return 'sleepy';
  if (s.includes('sulk') || s.includes('委屈') || s.includes('生气') || s.includes('难过') || s.includes('sad')) return 'sulking';
  if (s.includes('oops') || s.includes('慌') || s.includes('惊') || s.includes('紧张') || s.includes('alert') || s.includes('danger')) return 'oops';
  if (s.includes('bye') || s.includes('再见') || s.includes('晚安')) return 'bye';
  return 'idle';
}

/**
 * 直接合成 48kHz 单声道 Int16Array PCM，供 Simple Voice Chat 3D 语音实时推流
 */
export function synthesizeMoriAnimalesePcm48k(
  text,
  {
    preset = MORI_DEFAULT_SETTINGS.preset,
    speed = MORI_DEFAULT_SETTINGS.speed,
    pitch = MORI_DEFAULT_SETTINGS.pitch,
    volume = MORI_DEFAULT_SETTINGS.volume,
    moodStyle = '',
    maxSyllables = 36,
  } = {}
) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return new Int16Array(0);

  const resolvedPreset = normalizeMoriPreset(preset);
  const clampedSpeed = Math.max(60, Math.min(160, Number(speed) || MORI_DEFAULT_SETTINGS.speed));
  const clampedPitch = Math.max(70, Math.min(140, Number(pitch) || MORI_DEFAULT_SETTINGS.pitch));
  const clampedVolume = Math.max(0, Math.min(100, Number.isFinite(Number(volume)) ? Number(volume) : MORI_DEFAULT_SETTINGS.volume));

  if (clampedVolume <= 0) return new Int16Array(0);

  const mood = mapMoodStyleToMoriMood(moodStyle);
  const res = synthMoriAnimalese(cleanText, {
    preset: resolvedPreset,
    speed: clampedSpeed,
    pitch: clampedPitch,
    mood,
    maxSyllables,
    sampleRate: 24000,
  });

  if (!res || !res.samples || !res.samples.length) {
    return new Int16Array(0);
  }

  const gain = clampedVolume / 100;
  let samples = res.samples;
  if (gain !== 1) {
    const scaled = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      scaled[i] = Math.max(-1, Math.min(1, samples[i] * gain));
    }
    samples = scaled;
  }

  return resampleTo48kInt16(samples, res.sampleRate || 24000);
}
