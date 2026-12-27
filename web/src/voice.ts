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

export function classifySpokenReplyDuringPreview(transcript: string): SpokenPreviewAction {
  const normalized = normalizeVoiceTranscript(transcript);
  if (normalized === 'confirm order') {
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
