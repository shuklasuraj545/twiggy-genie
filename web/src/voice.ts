const OTHER_APPROVAL_PHRASES = new Set([
  'yes',
  'yes please',
  'y',
  'confirm',
  'place order',
  'place the order',
  'go ahead',
  'haan',
  'haan ji',
  'order kar do',
  'kar do',
  'ok',
  'okay',
  'sure',
  'yep',
  'yes confirm',
  'yes order it',
  'yes place the order',
  'theek hai',
]);

export function normalizeVoiceTranscript(text: string): string {
  return text
    .trim()
    .replace(/[.,!?;:"'()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export type SpokenPreviewAction = 'confirm' | 'cancel' | 'ignore_approval' | 'other';

const SPOKEN_CONFIRM_PHRASES = new Set([
  'confirm order',
  'confirm the order',
  'yes confirm the order',
]);

export function classifySpokenReplyDuringPreview(transcript: string): SpokenPreviewAction {
  const normalized = normalizeVoiceTranscript(transcript);
  if (SPOKEN_CONFIRM_PHRASES.has(normalized)) {
    return 'confirm';
  }
  if (normalized === 'cancel') {
    return 'cancel';
  }
  if (OTHER_APPROVAL_PHRASES.has(normalized)) {
    return 'ignore_approval';
  }
  return 'other';
}

export function cleanTextForSpeech(
  text: string,
  options?: {
    hasPendingPreview?: boolean;
    isHighValue?: boolean;
    stepNumber?: number;
  },
): string {
  let cleaned = text;

  // Remove Order ID labels and UUIDs so they are never read aloud.
  cleaned = cleaned.replace(/\bOrder\s+ID\s*:\s*[0-9a-f-]{8,}\.?/gi, '');
  cleaned = cleaned.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    '',
  );

  // Remove emojis and variation selectors.
  cleaned = cleaned.replace(/[\p{Extended_Pictographic}\uFE0F]/gu, '');

  // Make prices, ETA, and units natural to hear.
  cleaned = cleaned.replace(/(?:₹\s*|Rs\.?\s*)(\d[\d,]*)/gi, '$1 rupees');
  cleaned = cleaned.replace(/₹/g, 'rupees ');
  cleaned = cleaned.replace(/\bdelivery\s+ETA\b/gi, 'delivery time');
  cleaned = cleaned.replace(/\bETA\b/gi, 'delivery time');
  cleaned = cleaned.replace(/\b(?:delivery\s+)+delivery\s+time\b/gi, 'delivery time');
  cleaned = cleaned.replace(/\bmins?\.?\b/gi, 'minutes');

  // Remove markdown/formatting symbols and bullet markers.
  cleaned = cleaned.replace(/\*\*|__|`/g, '');
  cleaned = cleaned.replace(/^\s*#{1,6}\s*/gm, '');
  cleaned = cleaned.replace(/^\s*[-*•]\s+/gm, '');
  cleaned = cleaned.replace(/[|*_~>#]/g, ' ');

  // Replace typed "yes" instructions with spoken "confirm order" instructions when a preview is waiting.
  if (options?.hasPendingPreview) {
    cleaned = cleaned.replace(
      /(?:please\s+)?(?:click\s+confirm\s+or\s+)?reply\s+"?yes"?(?:\s+for\s+step\s+\d+\s+of\s+2|\s+to\s+place\s+the\s+order|\s+if\s+you\s+still\s+want\s+to\s+order)?\.?/gi,
      '',
    );
    cleaned = cleaned.replace(
      /step\s+\d+\s+of\s+2\s*:[^.]*\.?/gi,
      '',
    );
  }

  cleaned = cleaned
    .replace(/\s*\n+\s*/g, '. ')
    .replace(/\.{2,}/g, '.')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,!?])/g, '$1')
    .trim();

  if (options?.hasPendingPreview) {
    const prompt =
      options.isHighValue && options.stepNumber
        ? `Step ${options.stepNumber} of 2. Say confirm order to confirm, or cancel to cancel.`
        : 'Say confirm order to confirm, or cancel to cancel.';
    cleaned = cleaned ? `${cleaned} ${prompt}` : prompt;
  }

  return cleaned;
}

export interface MinimalSpeechVoice {
  name: string;
  lang: string;
  default?: boolean;
  localService?: boolean;
}

function voiceQualityScore(v: MinimalSpeechVoice): number {
  const name = v.name.toLowerCase();
  let score = 0;
  if (/natural|neural|online/i.test(name)) score += 4;
  if (/google|microsoft/i.test(name)) score += 2;
  if (/neerja|prabhat|heera|ravi|lekha|swara|madhur/i.test(name)) score += 2;
  if (v.default) score += 1;
  return score;
}

export function selectPreferredVoice<T extends MinimalSpeechVoice>(
  voices: readonly T[],
  lang: 'en-IN' | 'hi-IN',
): T | null {
  if (voices.length === 0) return null;

  const pickBest = (candidates: readonly T[]): T | null => {
    if (candidates.length === 0) return null;
    return [...candidates].sort((a, b) => voiceQualityScore(b) - voiceQualityScore(a))[0] ?? null;
  };

  const lower = (s: string) => s.toLowerCase().replace('_', '-');
  const enIn = voices.filter((v) => lower(v.lang).startsWith('en-in'));
  const otherEn = voices.filter(
    (v) => lower(v.lang).startsWith('en') && !lower(v.lang).startsWith('en-in'),
  );
  const hiIn = voices.filter((v) => lower(v.lang).startsWith('hi-in'));
  const otherHi = voices.filter(
    (v) => lower(v.lang).startsWith('hi') && !lower(v.lang).startsWith('hi-in'),
  );

  if (lang === 'hi-IN') {
    return pickBest(hiIn) ?? pickBest(otherHi) ?? pickBest(enIn) ?? pickBest(otherEn);
  }
  return pickBest(enIn) ?? pickBest(otherEn);
}

export function detectReplySpeechLang(text: string): 'en-IN' | 'hi-IN' {
  if (/[\u0900-\u097F]/.test(text)) return 'hi-IN';
  if (
    /\b(?:ke|liye|kya|hai|hain|nahi|kar|karo|mujhe|aap|aapko|wala|wali|chahiye|pasand|badiya|kuch|khana|batao|dikhao|haan|theek|abhi|ye|yeh|chahenge|karein)\b/i.test(
      text,
    )
  ) {
    return 'hi-IN';
  }
  return 'en-IN';
}

export function splitTextForSpeech(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface SpeechResultPiece {
  isFinal: boolean;
  transcript: string;
}

export interface SpeechSessionState {
  committedFinal: string;
  segmentFinal: string;
  segmentInterim: string;
}

function joinTranscriptParts(parts: readonly string[]): string {
  return parts
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function createSpeechSessionState(): SpeechSessionState {
  return { committedFinal: '', segmentFinal: '', segmentInterim: '' };
}

export function updateSpeechSessionFromResults(
  state: SpeechSessionState,
  results: readonly SpeechResultPiece[],
): SpeechSessionState {
  const finalParts: string[] = [];
  const interimParts: string[] = [];
  for (const r of results) {
    const t = r.transcript.trim();
    if (!t) continue;
    if (r.isFinal) {
      finalParts.push(t);
    } else {
      interimParts.push(t);
    }
  }
  return {
    committedFinal: state.committedFinal,
    segmentFinal: finalParts.join(' '),
    segmentInterim: interimParts.join(' '),
  };
}

export function commitSpeechSegment(state: SpeechSessionState): SpeechSessionState {
  return {
    committedFinal: joinTranscriptParts([
      state.committedFinal,
      state.segmentFinal,
      state.segmentInterim,
    ]),
    segmentFinal: '',
    segmentInterim: '',
  };
}

export function getFullSessionTranscript(state: SpeechSessionState): string {
  return joinTranscriptParts([
    state.committedFinal,
    state.segmentFinal,
    state.segmentInterim,
  ]);
}

export const VOICE_SILENCE_STOP_MS = 2000;
export const VOICE_MAX_RECORDING_MS = 10_000;
export const NOISE_CALIBRATION_MS = 300;
export const MIN_SPEECH_RMS = 0.03;
export const NOISE_MARGIN_RMS = 0.025;
export const NOISE_MULTIPLIER = 2.1;
export const VOICE_BAND_MIN_HZ = 300;
export const VOICE_BAND_MAX_HZ = 3400;

export function computeVoiceBandLevel(
  freqData: Uint8Array,
  sampleRate: number,
  fftSize: number,
): number {
  if (freqData.length === 0 || sampleRate <= 0 || fftSize <= 0) return 0;
  const hzPerBin = sampleRate / fftSize;
  const minBin = Math.max(0, Math.floor(VOICE_BAND_MIN_HZ / hzPerBin));
  const maxBin = Math.min(freqData.length - 1, Math.ceil(VOICE_BAND_MAX_HZ / hzPerBin));
  if (maxBin < minBin) return 0;

  let sumSq = 0;
  let count = 0;
  for (let i = minBin; i <= maxBin; i++) {
    const norm = (freqData[i] ?? 0) / 255;
    sumSq += norm * norm;
    count += 1;
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

export interface AdaptiveSilenceState {
  startedAtMs: number;
  noiseSamples: number[];
  noiseFloor: number;
  calibrated: boolean;
  hadSpeech: boolean;
  lastSpeechAtMs: number;
}

export function createAdaptiveSilenceState(startedAtMs: number): AdaptiveSilenceState {
  return {
    startedAtMs,
    noiseSamples: [],
    noiseFloor: 0,
    calibrated: false,
    hadSpeech: false,
    lastSpeechAtMs: startedAtMs,
  };
}

export function getSpeechThreshold(noiseFloor: number): number {
  return Math.max(
    MIN_SPEECH_RMS,
    noiseFloor * NOISE_MULTIPLIER,
    noiseFloor + NOISE_MARGIN_RMS,
  );
}

export function stepAdaptiveSilence(
  state: AdaptiveSilenceState,
  level: number,
  nowMs: number,
  silenceStopMs: number = VOICE_SILENCE_STOP_MS,
): { next: AdaptiveSilenceState; shouldStop: boolean; threshold: number } {
  const sample = Math.max(0, level);

  if (!state.calibrated) {
    const noiseSamples = [...state.noiseSamples, sample];
    // Use the lower quartile / minimum during initial calibration so speech
    // starting immediately after clicking Mic never inflates the noise floor.
    const sorted = [...noiseSamples].sort((a, b) => a - b);
    const qIdx = Math.floor((sorted.length - 1) * 0.25);
    const noiseFloor = sorted[qIdx] ?? 0;
    const elapsed = nowMs - state.startedAtMs;
    const calibrated = elapsed >= NOISE_CALIBRATION_MS;
    const threshold = getSpeechThreshold(noiseFloor);

    // If the user starts speaking right away, mark hadSpeech immediately.
    const isImmediateSpeech = sample > Math.max(threshold, 0.12);
    return {
      next: {
        ...state,
        noiseSamples,
        noiseFloor,
        calibrated,
        hadSpeech: state.hadSpeech || isImmediateSpeech,
        lastSpeechAtMs: isImmediateSpeech ? nowMs : state.lastSpeechAtMs,
      },
      shouldStop: false,
      threshold,
    };
  }

  // Keep adapting the noise floor continuously:
  // - drop quickly when quieter
  // - rise slowly when steady background noise (tap water / traffic) persists
  let nextNoiseFloor = state.noiseFloor;
  if (sample < state.noiseFloor) {
    nextNoiseFloor = state.noiseFloor * 0.7 + sample * 0.3;
  } else {
    nextNoiseFloor = state.noiseFloor * 0.94 + sample * 0.06;
  }

  const threshold = getSpeechThreshold(nextNoiseFloor);
  if (sample > threshold) {
    return {
      next: {
        ...state,
        noiseFloor: nextNoiseFloor,
        hadSpeech: true,
        lastSpeechAtMs: nowMs,
      },
      shouldStop: false,
      threshold,
    };
  }

  // Never auto-stop before the user has started speaking.
  const shouldStop = state.hadSpeech && nowMs - state.lastSpeechAtMs >= silenceStopMs;
  return {
    next: {
      ...state,
      noiseFloor: nextNoiseFloor,
    },
    shouldStop,
    threshold,
  };
}
