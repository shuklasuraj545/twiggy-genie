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
    .replace(/^[.,!?;:\s]+|[.,!?;:\s]+$/g, '')
    .replace(/\s+/g, ' ')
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

  // Replace currency symbol with speakable text.
  cleaned = cleaned.replace(/₹\s*/g, 'Rs ');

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
export const NOISE_CALIBRATION_MS = 400;
export const MIN_SPEECH_RMS = 0.025;
export const NOISE_MARGIN_RMS = 0.02;
export const NOISE_MULTIPLIER = 2.2;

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
  rms: number,
  nowMs: number,
  silenceStopMs: number = VOICE_SILENCE_STOP_MS,
): { next: AdaptiveSilenceState; shouldStop: boolean; threshold: number } {
  if (!state.calibrated) {
    const noiseSamples = [...state.noiseSamples, Math.max(0, rms)];
    const elapsed = nowMs - state.startedAtMs;
    const noiseFloor =
      noiseSamples.reduce((sum, s) => sum + s, 0) / Math.max(1, noiseSamples.length);
    const calibrated = elapsed >= NOISE_CALIBRATION_MS;
    const threshold = getSpeechThreshold(noiseFloor);
    return {
      next: {
        ...state,
        noiseSamples,
        noiseFloor,
        calibrated,
      },
      shouldStop: false,
      threshold,
    };
  }

  const threshold = getSpeechThreshold(state.noiseFloor);
  if (rms > threshold) {
    return {
      next: {
        ...state,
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
    next: state,
    shouldStop,
    threshold,
  };
}
