import { useCallback, useEffect, useRef, useState } from 'react';
import {
  commitSpeechSegment,
  createSpeechSessionState,
  getFullSessionTranscript,
  updateSpeechSessionFromResults,
  type SpeechResultPiece,
  type SpeechSessionState,
} from '../voice';

export type SpeechLang = 'en-IN' | 'hi-IN';

const SILENCE_SEND_DELAY_MS = 2500;

interface BrowserSpeechAlternative {
  transcript: string;
}

interface BrowserSpeechResult {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: BrowserSpeechAlternative | undefined;
}

interface BrowserSpeechResultList {
  readonly length: number;
  [index: number]: BrowserSpeechResult | undefined;
}

interface BrowserSpeechEvent extends Event {
  readonly resultIndex: number;
  readonly results: BrowserSpeechResultList;
}

interface BrowserSpeechErrorEvent extends Event {
  readonly error: string;
}

interface BrowserSpeechRecognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: BrowserSpeechEvent) => void) | null;
  onerror: ((event: BrowserSpeechErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function useSpeech(onFinalTranscript: (transcript: string) => void) {
  const recognitionCtor = getSpeechRecognitionCtor();
  const speechInputSupported = recognitionCtor !== null;
  const speechOutputSupported =
    typeof window !== 'undefined' && 'speechSynthesis' in window;

  const [lang, setLang] = useState<SpeechLang>('en-IN');
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [muted, setMuted] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [micError, setMicError] = useState<string | null>(null);

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const silenceTimerRef = useRef<number | null>(null);
  const sessionStateRef = useRef<SpeechSessionState>(createSpeechSessionState());
  const sessionActiveRef = useRef(false);
  const sentRef = useRef(false);
  const fatalErrorRef = useRef(false);
  const speakingRef = useRef(false);
  const mutedRef = useRef(false);
  const onFinalRef = useRef(onFinalTranscript);
  onFinalRef.current = onFinalTranscript;
  mutedRef.current = muted;

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const teardownRecognition = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // ignore abort errors
      }
    }
  }, []);

  const stopListening = useCallback(() => {
    sessionActiveRef.current = false;
    clearSilenceTimer();
    teardownRecognition();
    setListening(false);
    setInterimTranscript('');
    sessionStateRef.current = createSpeechSessionState();
  }, [clearSilenceTimer, teardownRecognition]);

  const finishAndSend = useCallback(() => {
    if (sentRef.current) return;
    sentRef.current = true;
    sessionActiveRef.current = false;
    clearSilenceTimer();
    const fullText = getFullSessionTranscript(sessionStateRef.current);
    sessionStateRef.current = createSpeechSessionState();
    teardownRecognition();
    setListening(false);
    setInterimTranscript('');
    if (fullText) {
      onFinalRef.current(fullText);
    }
  }, [clearSilenceTimer, teardownRecognition]);

  const scheduleSilenceSend = useCallback(() => {
    clearSilenceTimer();
    silenceTimerRef.current = window.setTimeout(() => {
      finishAndSend();
    }, SILENCE_SEND_DELAY_MS);
  }, [clearSilenceTimer, finishAndSend]);

  const stopSpeaking = useCallback(() => {
    if (!speechOutputSupported) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore cancel errors
    }
    speakingRef.current = false;
    setSpeaking(false);
  }, [speechOutputSupported]);

  const speak = useCallback(
    (text: string) => {
      if (!speechOutputSupported || mutedRef.current || !text.trim()) return;
      // Never listen while the app is speaking.
      stopListening();
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = lang;
        utterance.onstart = () => {
          speakingRef.current = true;
          setSpeaking(true);
        };
        utterance.onend = () => {
          speakingRef.current = false;
          setSpeaking(false);
        };
        utterance.onerror = () => {
          speakingRef.current = false;
          setSpeaking(false);
        };
        speakingRef.current = true;
        setSpeaking(true);
        window.speechSynthesis.speak(utterance);
      } catch {
        speakingRef.current = false;
        setSpeaking(false);
      }
    },
    [lang, speechOutputSupported, stopListening],
  );

  const launchRecognitionSegment = useCallback(() => {
    if (!recognitionCtor || !sessionActiveRef.current || speakingRef.current) return;
    teardownRecognition();

    const rec = new recognitionCtor();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;

    rec.onstart = () => {
      // Show "Listening..." only once recognition has really started.
      if (sessionActiveRef.current && !speakingRef.current) {
        setListening(true);
      }
    };

    rec.onresult = (event) => {
      const pieces: SpeechResultPiece[] = [];
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const alt = res?.[0]?.transcript ?? '';
        pieces.push({ isFinal: Boolean(res?.isFinal), transcript: alt });
      }
      sessionStateRef.current = updateSpeechSessionFromResults(
        sessionStateRef.current,
        pieces,
      );
      const fullSoFar = getFullSessionTranscript(sessionStateRef.current);
      setInterimTranscript(fullSoFar);
      if (fullSoFar) {
        scheduleSilenceSend();
      }
    };

    rec.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        fatalErrorRef.current = true;
        sessionActiveRef.current = false;
        clearSilenceTimer();
        setMicError(
          'Microphone permission was denied. Please allow microphone access in your browser settings and try again.',
        );
      } else if (event.error === 'no-speech') {
        // Keep session alive if we already heard words; otherwise wait until restart/timeout.
        if (!getFullSessionTranscript(sessionStateRef.current)) {
          setMicError('No speech detected. Please tap the mic and try again.');
        }
      } else if (event.error !== 'aborted') {
        fatalErrorRef.current = true;
        sessionActiveRef.current = false;
        clearSilenceTimer();
        setMicError('Voice input stopped unexpectedly. Please try again.');
      }
    };

    rec.onend = () => {
      recognitionRef.current = null;
      sessionStateRef.current = commitSpeechSegment(sessionStateRef.current);

      // If the browser restarted recognition mid-sentence before our 2.5s silence timer,
      // keep listening and preserve all words heard so far.
      if (
        sessionActiveRef.current &&
        !sentRef.current &&
        !fatalErrorRef.current &&
        !speakingRef.current
      ) {
        launchRecognitionSegment();
        return;
      }

      setListening(false);
      if (!sentRef.current && !fatalErrorRef.current) {
        const fullText = getFullSessionTranscript(sessionStateRef.current);
        if (fullText) {
          finishAndSend();
          return;
        }
      }
      setInterimTranscript('');
    };

    recognitionRef.current = rec;
    try {
      rec.start();
    } catch {
      recognitionRef.current = null;
      sessionActiveRef.current = false;
      clearSilenceTimer();
      setListening(false);
      setMicError('Could not start voice input. Please try again.');
    }
  }, [clearSilenceTimer, finishAndSend, lang, recognitionCtor, scheduleSilenceSend, teardownRecognition]);

  const startListening = useCallback(() => {
    if (!recognitionCtor) return;
    // Never listen while the app is speaking: stop speech first.
    if (speakingRef.current) {
      stopSpeaking();
    }
    clearSilenceTimer();
    teardownRecognition();
    setMicError(null);
    setInterimTranscript('');
    sessionStateRef.current = createSpeechSessionState();
    sentRef.current = false;
    fatalErrorRef.current = false;
    sessionActiveRef.current = true;
    // Do NOT set listening=true yet; wait for rec.onstart.
    setListening(false);
    launchRecognitionSegment();
  }, [clearSilenceTimer, launchRecognitionSegment, recognitionCtor, stopSpeaking, teardownRecognition]);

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
    speaking,
    muted,
    interimTranscript,
    micError,
    setMicError,
    startListening,
    stopListening,
    speak,
    stopSpeaking,
    toggleMute,
  };
}
