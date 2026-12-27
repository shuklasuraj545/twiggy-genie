import { useCallback, useEffect, useRef, useState } from 'react';
import { transcribeAudioApi } from '../api';
import {
  VOICE_MAX_RECORDING_MS,
  VOICE_SILENCE_STOP_MS,
  computeVoiceBandLevel,
  createAdaptiveSilenceState,
  selectPreferredVoice,
  splitTextForSpeech,
  stepAdaptiveSilence,
  type AdaptiveSilenceState,
} from '../voice';

export type SpeechLang = 'en-IN' | 'hi-IN';

const MAX_RECORDING_MS = VOICE_MAX_RECORDING_MS;
const LEVEL_CHECK_INTERVAL_MS = 100;

function pickSupportedAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
    'audio/wav',
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export function useSpeech(onFinalTranscript: (transcript: string) => void) {
  const speechInputSupported =
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia);
  const speechOutputSupported =
    typeof window !== 'undefined' && 'speechSynthesis' in window;

  const [lang, setLang] = useState<SpeechLang>('en-IN');
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [muted, setMuted] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const monitorTimerRef = useRef<number | null>(null);
  const maxTimerRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const silenceStateRef = useRef<AdaptiveSilenceState>(createAdaptiveSilenceState(0));
  const hadSpeechRef = useRef(false);
  const abortUploadRef = useRef(false);
  const speakingRef = useRef(false);
  const mutedRef = useRef(false);
  const speechQueueTimerRef = useRef<number | null>(null);
  const speechGenerationRef = useRef(0);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const onFinalRef = useRef(onFinalTranscript);
  const langRef = useRef<SpeechLang>(lang);
  onFinalRef.current = onFinalTranscript;
  mutedRef.current = muted;
  langRef.current = lang;

  // Load and track browser voices (some browsers populate them asynchronously).
  useEffect(() => {
    if (!speechOutputSupported) return;
    const loadVoices = () => {
      try {
        voicesRef.current = window.speechSynthesis.getVoices();
      } catch {
        // ignore
      }
    };
    loadVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', loadVoices);
    };
  }, [speechOutputSupported]);

  const cleanupMedia = useCallback(() => {
    if (monitorTimerRef.current !== null) {
      window.clearInterval(monitorTimerRef.current);
      monitorTimerRef.current = null;
    }
    if (maxTimerRef.current !== null) {
      window.clearTimeout(maxTimerRef.current);
      maxTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    speechGenerationRef.current += 1;
    if (speechQueueTimerRef.current !== null) {
      window.clearTimeout(speechQueueTimerRef.current);
      speechQueueTimerRef.current = null;
    }
    if (!speechOutputSupported) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore cancel errors
    }
    speakingRef.current = false;
    setSpeaking(false);
  }, [speechOutputSupported]);

  const stopListening = useCallback(() => {
    abortUploadRef.current = true;
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        // ignore stop errors
      }
    }
    cleanupMedia();
    chunksRef.current = [];
    setListening(false);
    setRecordingSeconds(0);
  }, [cleanupMedia]);

  const finishAndSend = useCallback(() => {
    abortUploadRef.current = false;
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        cleanupMedia();
        setListening(false);
      }
    }
  }, [cleanupMedia]);

  const speak = useCallback(
    (text: string, preferredLang?: SpeechLang) => {
      if (!speechOutputSupported || mutedRef.current || !text.trim()) return;
      // Never listen while the app is speaking.
      stopListening();
      stopSpeaking();

      const sentences = splitTextForSpeech(text);
      if (sentences.length === 0) return;

      const targetLang = preferredLang ?? langRef.current;
      const gen = speechGenerationRef.current;
      const playAt = (index: number) => {
        if (gen !== speechGenerationRef.current || mutedRef.current) {
          speakingRef.current = false;
          setSpeaking(false);
          return;
        }
        const sentence = sentences[index];
        if (!sentence) {
          speakingRef.current = false;
          setSpeaking(false);
          return;
        }

        const currentVoices =
          voicesRef.current.length > 0
            ? voicesRef.current
            : window.speechSynthesis.getVoices();
        voicesRef.current = currentVoices;
        const preferred = selectPreferredVoice(currentVoices, targetLang);

        try {
          const utterance = new SpeechSynthesisUtterance(sentence);
          utterance.lang = preferred?.lang ?? targetLang;
          if (preferred) {
            utterance.voice = preferred;
          }
          utterance.rate = 0.9;
          utterance.pitch = 1.0;

          utterance.onstart = () => {
            if (gen === speechGenerationRef.current) {
              speakingRef.current = true;
              setSpeaking(true);
            }
          };
          utterance.onend = () => {
            if (gen !== speechGenerationRef.current) return;
            if (index + 1 < sentences.length) {
              speechQueueTimerRef.current = window.setTimeout(() => {
                speechQueueTimerRef.current = null;
                playAt(index + 1);
              }, 160);
            } else {
              speakingRef.current = false;
              setSpeaking(false);
            }
          };
          utterance.onerror = () => {
            if (gen === speechGenerationRef.current) {
              speakingRef.current = false;
              setSpeaking(false);
            }
          };

          speakingRef.current = true;
          setSpeaking(true);
          window.speechSynthesis.speak(utterance);
        } catch {
          speakingRef.current = false;
          setSpeaking(false);
        }
      };

      playAt(0);
    },
    [speechOutputSupported, stopListening, stopSpeaking],
  );

  const startListening = useCallback(async () => {
    if (!speechInputSupported || transcribing) return;
    // Never listen while the app is speaking.
    if (speakingRef.current) {
      stopSpeaking();
    }
    stopListening();
    setMicError(null);
    abortUploadRef.current = false;
    chunksRef.current = [];
    hadSpeechRef.current = false;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          noiseSuppression: true,
          echoCancellation: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setMicError(
          'Microphone permission was denied. Please allow microphone access in your browser settings and try again.',
        );
      } else {
        setMicError('Could not access microphone. Please type your message instead.');
      }
      return;
    }

    streamRef.current = stream;
    const preferredMime = pickSupportedAudioMimeType();
    let rec: MediaRecorder;
    try {
      rec = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
    } catch {
      cleanupMedia();
      setMicError('Audio recording is not supported in this browser. Please type your message.');
      return;
    }

    recorderRef.current = rec;
    const now = Date.now();
    startedAtRef.current = now;
    silenceStateRef.current = createAdaptiveSilenceState(now);

    rec.ondataavailable = (evt) => {
      if (evt.data && evt.data.size > 0) {
        chunksRef.current.push(evt.data);
      }
    };

    rec.onstop = () => {
      const shouldAbort = abortUploadRef.current;
      const recordedChunks = chunksRef.current;
      const durationSeconds = Math.min(
        MAX_RECORDING_MS / 1000,
        Math.max(0, (Date.now() - startedAtRef.current) / 1000),
      );
      const hadSpeech = hadSpeechRef.current;
      const mimeType = rec.mimeType || preferredMime || 'audio/webm';

      recorderRef.current = null;
      chunksRef.current = [];
      cleanupMedia();
      setListening(false);
      setRecordingSeconds(0);

      if (shouldAbort) return;

      if (!hadSpeech || recordedChunks.length === 0) {
        setMicError('Nothing was heard. Please tap Mic and try again.');
        return;
      }

      const blob = new Blob(recordedChunks, { type: mimeType });
      if (blob.size === 0) {
        setMicError('Nothing was heard. Please tap Mic and try again.');
        return;
      }

      setTranscribing(true);
      void transcribeAudioApi(blob, {
        durationSeconds,
        hadSpeech,
        lang: langRef.current,
      })
        .then((transcript) => {
          if (!transcript) {
            setMicError('Nothing clear was heard. Please try again or type your message.');
            return;
          }
          onFinalRef.current(transcript);
        })
        .catch((err) => {
          setMicError(
            err instanceof Error
              ? err.message
              : 'Could not transcribe audio. Please type your message.',
          );
        })
        .finally(() => {
          setTranscribing(false);
        });
    };

    // Set up Web Audio voice-frequency (300-3400 Hz) adaptive silence monitor.
    try {
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const highPass = ctx.createBiquadFilter();
      highPass.type = 'highpass';
      highPass.frequency.value = 300;
      const lowPass = ctx.createBiquadFilter();
      lowPass.type = 'lowpass';
      lowPass.frequency.value = 3400;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(highPass);
      highPass.connect(lowPass);
      lowPass.connect(analyser);
      const freqBins = new Uint8Array(analyser.frequencyBinCount);

      monitorTimerRef.current = window.setInterval(() => {
        analyser.getByteFrequencyData(freqBins);
        const level = computeVoiceBandLevel(freqBins, ctx.sampleRate, analyser.fftSize);
        const t = Date.now();
        setRecordingSeconds(Math.floor((t - startedAtRef.current) / 1000));

        const { next, shouldStop } = stepAdaptiveSilence(
          silenceStateRef.current,
          level,
          t,
          VOICE_SILENCE_STOP_MS,
        );
        silenceStateRef.current = next;
        hadSpeechRef.current = next.hadSpeech;
        if (shouldStop) {
          finishAndSend();
        }
      }, LEVEL_CHECK_INTERVAL_MS);
    } catch {
      // If AudioContext is unavailable, user can still click Mic again to stop & send,
      // and maxTimerRef caps recording at 10 seconds.
      hadSpeechRef.current = true;
    }

    maxTimerRef.current = window.setTimeout(() => {
      finishAndSend();
    }, MAX_RECORDING_MS);

    try {
      rec.start(250);
      setListening(true);
    } catch {
      recorderRef.current = null;
      cleanupMedia();
      setListening(false);
      setMicError('Could not start recording. Please type your message.');
    }
  }, [cleanupMedia, finishAndSend, speechInputSupported, stopListening, stopSpeaking, transcribing]);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      if (next) {
        stopSpeaking();
      }
      return next;
    });
  }, [stopSpeaking]);

  useEffect(() => {
    return () => {
      stopListening();
      stopSpeaking();
    };
  }, [stopListening, stopSpeaking]);

  return {
    speechInputSupported,
    speechOutputSupported,
    lang,
    setLang,
    listening,
    transcribing,
    speaking,
    muted,
    recordingSeconds,
    micError,
    setMicError,
    startListening,
    stopListening,
    finishAndSend,
    speak,
    stopSpeaking,
    toggleMute,
  };
}
