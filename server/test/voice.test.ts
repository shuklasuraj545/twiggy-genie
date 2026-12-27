import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  VOICE_MAX_RECORDING_MS,
  VOICE_SILENCE_STOP_MS,
  classifySpokenReplyDuringPreview,
  cleanTextForSpeech,
  commitSpeechSegment,
  computeVoiceBandLevel,
  createAdaptiveSilenceState,
  createSpeechSessionState,
  getFullSessionTranscript,
  getSpeechThreshold,
  normalizeVoiceTranscript,
  selectPreferredVoice,
  splitTextForSpeech,
  stepAdaptiveSilence,
  updateSpeechSessionFromResults,
} from '../../web/src/voice.js';
import { buildTranscriptionPrompt, type TranscribeAudioInput } from '../src/agent/transcribe.js';
import { createApp } from '../src/app.js';
import { createApiToken } from '../src/auth/tokens.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { createTestUser, ensureSeeded } from './helpers.js';

describe('hands-free voice confirmation and speech formatting', () => {
  it('accepts only the exact spoken phrase "confirm order" to confirm and "cancel" to cancel', () => {
    expect(normalizeVoiceTranscript('  Confirm Order! ')).toBe('confirm order');
    expect(classifySpokenReplyDuringPreview('confirm order')).toBe('confirm');
    expect(classifySpokenReplyDuringPreview('Confirm order.')).toBe('confirm');
    expect(classifySpokenReplyDuringPreview('CONFIRM ORDER!')).toBe('confirm');
    expect(classifySpokenReplyDuringPreview('confirm the order')).toBe('confirm');
    expect(classifySpokenReplyDuringPreview('yes confirm the order')).toBe('confirm');
    expect(classifySpokenReplyDuringPreview('Yes confirm the order.')).toBe('confirm');
    expect(classifySpokenReplyDuringPreview('YES, confirm the order!')).toBe('confirm');

    // Negations and loose/similar phrases must NEVER confirm
    expect(classifySpokenReplyDuringPreview("don't confirm the order")).toBe('other');
    expect(classifySpokenReplyDuringPreview('do not confirm order')).toBe('other');
    expect(classifySpokenReplyDuringPreview('confirm my order')).toBe('other');

    expect(classifySpokenReplyDuringPreview('cancel')).toBe('cancel');
    expect(classifySpokenReplyDuringPreview('Cancel!')).toBe('cancel');

    // Spoken "yes" and other casual approval phrases MUST NOT confirm a preview
    const blockedApprovals = [
      'yes',
      'Yes please',
      'y',
      'ok',
      'okay',
      'sure',
      'yep',
      'confirm',
      'place order',
      'place the order',
      'go ahead',
      'haan',
      'haan ji',
      'order kar do',
      'kar do',
      'yes confirm',
      'yes order it',
      'yes place the order',
      'theek hai',
    ];
    for (const phrase of blockedApprovals) {
      expect(
        classifySpokenReplyDuringPreview(phrase),
        `spoken "${phrase}" must not confirm`,
      ).toBe('ignore_approval');
    }

    // Normal non-approval requests still go through to chat
    expect(classifySpokenReplyDuringPreview('any other option')).toBe('other');
    expect(classifySpokenReplyDuringPreview('make it two')).toBe('other');
    expect(classifySpokenReplyDuringPreview('confirm order please')).toBe('other');
  });

  it('strips order IDs and symbols and tells voice users to say "confirm order"', () => {
    const orderReply =
      'Order placed! Order ID: 0a6efd43-1f72-485d-93bd-444867c8f40e. Total: **₹409**, ETA: 56 minutes.';
    const spokenOrder = cleanTextForSpeech(orderReply);
    expect(spokenOrder).not.toContain('0a6efd43');
    expect(spokenOrder).not.toContain('Order ID');
    expect(spokenOrder).not.toContain('**');
    expect(spokenOrder).not.toContain('₹');
    expect(spokenOrder).toContain('409 rupees');
    expect(spokenOrder).toContain('delivery time: 56 minutes');

    const withAbbreviationsAndEmoji = 'Total: Rs 272. Delivery ETA: 31 mins! 🎉🔥';
    const spokenAbbr = cleanTextForSpeech(withAbbreviationsAndEmoji);
    expect(spokenAbbr).toBe('Total: 272 rupees. delivery time: 31 minutes!');
    expect(spokenAbbr.toLowerCase()).not.toContain('delivery delivery');
    expect(cleanTextForSpeech('delivery ETA is 25 mins')).toBe('delivery time is 25 minutes');
    expect(cleanTextForSpeech('ETA: 20 mins')).toBe('delivery time: 20 minutes');
    expect(splitTextForSpeech(spokenAbbr)).toEqual([
      'Total: 272 rupees.',
      'delivery time: 31 minutes!',
    ]);

    // Voice selection prefers natural en-IN (or hi-IN for Hindi/Hinglish), then other English
    const voices = [
      { name: 'English US Default', lang: 'en-US', default: true },
      { name: 'Microsoft Neerja Online (Natural) - English (India)', lang: 'en-IN' },
      { name: 'Google हिन्दी', lang: 'hi-IN' },
    ];
    expect(selectPreferredVoice(voices, 'en-IN')?.name).toContain('Neerja');
    expect(selectPreferredVoice(voices, 'hi-IN')?.lang).toBe('hi-IN');
    expect(selectPreferredVoice([voices[0]!], 'en-IN')?.lang).toBe('en-US');

    const previewReply =
      'Here is your preview:\n- **Items:** Chole Bhature x1 (Rs 184)\n- **Total:** Rs 184\n\nPlease reply **"yes"** to place the order.';
    const spokenPreview = cleanTextForSpeech(previewReply, {
      hasPendingPreview: true,
      isHighValue: true,
      stepNumber: 1,
    });
    expect(spokenPreview).not.toContain('**');
    expect(spokenPreview).not.toContain('reply "yes"');
    expect(spokenPreview).toContain('Step 1 of 2');
    expect(spokenPreview).toContain('Say confirm order to confirm, or cancel to cancel.');
  });

  it('joins all speech result pieces in order, including across recognition restarts', () => {
    let state = createSpeechSessionState();

    // First segment returns multiple pieces in one session
    state = updateSpeechSessionFromResults(state, [
      { isFinal: true, transcript: 'order' },
      { isFinal: true, transcript: 'chole bhature' },
      { isFinal: false, transcript: 'from chaat' },
    ]);
    expect(getFullSessionTranscript(state)).toBe('order chole bhature from chaat');

    // Browser restarts recognition mid-sentence -> previous pieces are committed
    state = commitSpeechSegment(state);
    expect(getFullSessionTranscript(state)).toBe('order chole bhature from chaat');

    // Second segment continues with the rest of the sentence
    state = updateSpeechSessionFromResults(state, [
      { isFinal: true, transcript: 'house 49' },
    ]);
    expect(getFullSessionTranscript(state)).toBe('order chole bhature from chaat house 49');

    // During a preview, a full dish sentence must NOT confirm
    expect(classifySpokenReplyDuringPreview(getFullSessionTranscript(state))).toBe('other');

    // Empty session returns empty string so UI shows "Nothing was heard"
    expect(getFullSessionTranscript(createSpeechSessionState())).toBe('');

    // Spoken approvals are classified as ignore_approval unconditionally (even without preview state)
    expect(classifySpokenReplyDuringPreview('yes')).toBe('ignore_approval');
    expect(classifySpokenReplyDuringPreview('okay sure')).toBe('other');
    expect(classifySpokenReplyDuringPreview('confirm order')).toBe('confirm');
  });

  it('transcription prompt never suggests "confirm order"', () => {
    expect(buildTranscriptionPrompt('en-IN').toLowerCase()).not.toContain('confirm order');
    expect(buildTranscriptionPrompt('hi-IN').toLowerCase()).not.toContain('confirm order');
  });

  it('auto-stops after 2s of silence with fan noise calibration and never stops before speech', () => {
    expect(VOICE_SILENCE_STOP_MS).toBe(2000);

    const fanNoise = 0.04;
    let state = createAdaptiveSilenceState(0);

    // Calibrate noise floor over the first 400ms with continuous fan noise
    for (let t = 100; t <= 400; t += 100) {
      const out = stepAdaptiveSilence(state, fanNoise, t);
      state = out.next;
      expect(out.shouldStop).toBe(false);
    }
    expect(state.calibrated).toBe(true);
    expect(getSpeechThreshold(state.noiseFloor)).toBeGreaterThan(fanNoise);

    // Even after 10 seconds of fan noise with NO speech, it must NOT stop
    const stillNoSpeech = stepAdaptiveSilence(state, fanNoise, 10_400);
    expect(stillNoSpeech.shouldStop).toBe(false);
    expect(stillNoSpeech.next.hadSpeech).toBe(false);

    // User speaks clearly above the fan noise threshold
    const speaking = stepAdaptiveSilence(stillNoSpeech.next, 0.15, 11_000);
    expect(speaking.shouldStop).toBe(false);
    expect(speaking.next.hadSpeech).toBe(true);

    // 1.5s of fan-level sound is NOT enough to stop yet
    const shortPause = stepAdaptiveSilence(speaking.next, fanNoise, 12_500);
    expect(shortPause.shouldStop).toBe(false);

    // 2.0s of fan-level sound triggers auto-stop
    const silenceDone = stepAdaptiveSilence(shortPause.next, fanNoise, 13_000);
    expect(silenceDone.shouldStop).toBe(true);
  });

  it('caps recording at 10s, ignores out-of-band noise, and handles immediate speech without raising noise floor', () => {
    expect(VOICE_MAX_RECORDING_MS).toBe(10_000);

    // Out-of-band rumble/hiss (below 300Hz or above 3400Hz) must yield near-zero voice band level
    const bins = new Uint8Array(256); // sampleRate 48000, fftSize 512 -> ~93.75Hz/bin
    bins[0] = 255; // ~0Hz rumble
    bins[1] = 255; // ~94Hz rumble
    bins[2] = 255; // ~188Hz rumble
    bins[120] = 255; // ~11250Hz hiss
    expect(computeVoiceBandLevel(bins, 48_000, 512)).toBe(0);

    // Voice-band energy (around 1kHz, bin ~11) IS measured
    bins[11] = 200;
    expect(computeVoiceBandLevel(bins, 48_000, 512)).toBeGreaterThan(0.05);

    // Immediate speech during calibration must NOT inflate noise floor
    let state = createAdaptiveSilenceState(0);
    state = stepAdaptiveSilence(state, 0.02, 100).next; // quiet sample
    state = stepAdaptiveSilence(state, 0.28, 200).next; // immediate loud speech!
    state = stepAdaptiveSilence(state, 0.25, 300).next; // continued speech
    expect(state.calibrated).toBe(true);
    expect(state.hadSpeech).toBe(true);
    expect(state.noiseFloor).toBeLessThan(0.05);
  });
});

describe('POST /api/voice/transcribe (fake transcriber)', () => {
  let conn: DbConnection;
  let baseUrl: string;
  let token: string;
  let closeServer: () => Promise<void>;
  let calls: TranscribeAudioInput[] = [];
  let nextError: Error | null = null;
  let nextTranscript = 'order chole bhature from chaat house 49';

  beforeAll(async () => {
    conn = createDbConnection('test');
    await ensureSeeded(conn.db);
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'veg' });
    ({ token } = await createApiToken(conn.db, user.id, 'external', 3600));

    const { app } = createApp(conn.db, undefined, () => 0, {
      transcriber: async (input) => {
        calls.push(input);
        if (nextError) throw nextError;
        return nextTranscript;
      },
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () => new Promise<void>((resolve) => server.close(() => resolve()));
  });

  afterAll(async () => {
    await closeServer();
    await conn.close();
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await fetch(`${baseUrl}/api/voice/transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'audio/webm' },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(res.status).toBe(401);
  });

  it('skips transcriber for empty or silent audio and rejects >30s or unsupported MIME types', async () => {
    calls = [];
    nextError = null;

    // Empty body
    const emptyRes = await fetch(`${baseUrl}/api/voice/transcribe`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'audio/webm',
        'x-audio-duration': '2',
        'x-had-speech': 'true',
      },
      body: new Uint8Array([]),
    });
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ transcript: '' });
    expect(calls).toHaveLength(0);

    // Silent audio (x-had-speech: false)
    const silentRes = await fetch(`${baseUrl}/api/voice/transcribe`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'audio/webm',
        'x-audio-duration': '3',
        'x-had-speech': 'false',
      },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(silentRes.status).toBe(200);
    expect(await silentRes.json()).toEqual({ transcript: '' });
    expect(calls).toHaveLength(0);

    // Duration > 30s
    const tooLongRes = await fetch(`${baseUrl}/api/voice/transcribe`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'audio/webm',
        'x-audio-duration': '31',
        'x-had-speech': 'true',
      },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(tooLongRes.status).toBe(400);
    expect(calls).toHaveLength(0);

    // Unsupported MIME type
    const badMimeRes = await fetch(`${baseUrl}/api/voice/transcribe`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/octet-stream',
        'x-audio-duration': '3',
        'x-had-speech': 'true',
      },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(badMimeRes.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('transcribes valid audio/webm;codecs=opus and maps rate limits to HTTP 429', async () => {
    calls = [];
    nextError = null;
    nextTranscript = 'order chole bhature from chaat house 49';

    const okRes = await fetch(`${baseUrl}/api/voice/transcribe`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'audio/webm;codecs=opus',
        'x-audio-duration': '4.2',
        'x-had-speech': 'true',
        'x-audio-lang': 'en-IN',
      },
      body: new Uint8Array([10, 20, 30, 40]),
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      transcript: 'order chole bhature from chaat house 49',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.mimeType).toBe('audio/webm');
    expect(calls[0]?.lang).toBe('en-IN');

    // Rate limit -> 429 with plain-word message
    nextError = Object.assign(new Error('RESOURCE_EXHAUSTED'), { statusCode: 429 });
    const rlRes = await fetch(`${baseUrl}/api/voice/transcribe`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'audio/webm',
        'x-audio-duration': '2',
        'x-had-speech': 'true',
      },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(rlRes.status).toBe(429);
    const rlJson = (await rlRes.json()) as { error: { code: string; message: string } };
    expect(rlJson.error.code).toBe('RATE_LIMITED');
    expect(rlJson.error.message.toLowerCase()).toContain('type your message');
  });
});
