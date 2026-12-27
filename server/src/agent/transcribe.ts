import { generateText } from 'ai';
import { getGoogleModel } from './models.js';

export const MAX_AUDIO_DURATION_SECONDS = 30;
export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;

export const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/wav',
  'audio/mp3',
  'audio/mpeg',
  'audio/aac',
  'audio/m4a',
  'audio/mp4',
  'audio/opus',
  'audio/flac',
]);

export function normalizeAudioMimeType(rawMimeType: string | undefined): string {
  if (!rawMimeType) return '';
  return rawMimeType.split(';')[0]!.trim().toLowerCase();
}

export interface TranscribeAudioInput {
  audio: Buffer;
  mimeType: string;
  durationSeconds: number;
  lang?: 'en-IN' | 'hi-IN';
}

export type AudioTranscriber = (input: TranscribeAudioInput) => Promise<string>;

export function buildTranscriptionPrompt(lang?: 'en-IN' | 'hi-IN'): string {
  const langHint =
    lang === 'hi-IN'
      ? 'The speaker may use Hindi, Hinglish, or English (write Hinglish in Roman script).'
      : 'The speaker may use Indian English or Hinglish.';
  return [
    'Transcribe the spoken words in this audio literally.',
    langHint,
    'Rules:',
    '- Return ONLY the exact words heard, with no quotes, labels, or commentary.',
    '- Do NOT guess, invent, or autocomplete unclear words.',
    '- If the audio is silent, noise-only, or unclear, return an empty string.',
  ].join('\n');
}

export function isRateLimitError(err: unknown): boolean {
  const inspect = (v: unknown, depth = 0): string => {
    if (!v || depth > 3) return '';
    if (typeof v === 'string') return v;
    if (typeof v !== 'object') return '';
    const o = v as {
      statusCode?: number;
      status?: string | number;
      message?: string;
      responseBody?: string;
      cause?: unknown;
      lastError?: unknown;
    };
    return [
      o.statusCode === 429 ? '429' : '',
      typeof o.status === 'string' || typeof o.status === 'number' ? String(o.status) : '',
      typeof o.message === 'string' ? o.message : '',
      typeof o.responseBody === 'string' ? o.responseBody : '',
      inspect(o.cause, depth + 1),
      inspect(o.lastError, depth + 1),
    ]
      .filter(Boolean)
      .join(' ');
  };
  return /429|RESOURCE_EXHAUSTED|quota|rate[- ]limit/i.test(inspect(err));
}

export async function transcribeAudioWithGemini(input: TranscribeAudioInput): Promise<string> {
  const model = getGoogleModel('fast');
  const result = await generateText({
    model,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: buildTranscriptionPrompt(input.lang) },
          { type: 'file', data: input.audio, mediaType: input.mimeType },
        ],
      },
    ],
  });
  return result.text.trim();
}
