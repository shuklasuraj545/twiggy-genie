import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { createAuthMiddleware } from '../auth/middleware.js';
import type { Database } from '../db/client.js';
import { DomainError } from '../domain/errors.js';
import {
  ALLOWED_AUDIO_MIME_TYPES,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_DURATION_SECONDS,
  isRateLimitError,
  normalizeAudioMimeType,
  transcribeAudioWithGemini,
  type AudioTranscriber,
} from '../agent/transcribe.js';

export function createVoiceRouter(
  db: Database,
  transcriber: AudioTranscriber = transcribeAudioWithGemini,
): Router {
  const router = Router();
  const requireAny = createAuthMiddleware(db, 'any');

  const voiceLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
  });

  router.post(
    '/transcribe',
    voiceLimiter,
    requireAny,
    express.raw({
      type: ['audio/*', 'application/octet-stream'],
      limit: MAX_AUDIO_BYTES,
    }),
    async (req, res) => {
      const audio = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (audio.length === 0) {
        res.json({ transcript: '' });
        return;
      }

      const rawMime = req.header('content-type');
      const mimeType = normalizeAudioMimeType(rawMime);
      if (!ALLOWED_AUDIO_MIME_TYPES.has(mimeType)) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `Unsupported audio format: ${mimeType || 'unknown'}.`,
        );
      }

      const rawDuration = req.header('x-audio-duration');
      const durationSeconds = rawDuration ? Number(rawDuration) : 0;
      if (!Number.isFinite(durationSeconds) || durationSeconds < 0) {
        throw new DomainError('VALIDATION_ERROR', 'Invalid audio duration.');
      }
      if (durationSeconds > MAX_AUDIO_DURATION_SECONDS) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `Audio must be ${MAX_AUDIO_DURATION_SECONDS} seconds or shorter.`,
        );
      }

      // Skip Gemini entirely if client detected no speech.
      if (req.header('x-had-speech') === 'false') {
        res.json({ transcript: '' });
        return;
      }

      const rawLang = req.header('x-audio-lang');
      const lang: 'en-IN' | 'hi-IN' | undefined =
        rawLang === 'hi-IN' ? 'hi-IN' : rawLang === 'en-IN' ? 'en-IN' : undefined;

      try {
        const transcript = (
          await transcriber({
            audio,
            mimeType,
            durationSeconds,
            lang,
          })
        ).trim();
        res.json({ transcript });
      } catch (err) {
        if (isRateLimitError(err)) {
          res.status(429).json({
            error: {
              code: 'RATE_LIMITED',
              message:
                'Voice transcription is busy right now. Please try again in a minute or type your message.',
            },
          });
          return;
        }
        res.status(502).json({
          error: {
            code: 'TRANSCRIPTION_ERROR',
            message: 'Could not transcribe audio right now. Please try again or type your message.',
          },
        });
      }
    },
  );

  return router;
}
