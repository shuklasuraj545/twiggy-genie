import { useCallback, useEffect, useRef, useState } from 'react';

export type SpeechLang = 'en-IN' | 'hi-IN';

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
  const speakingRef = useRef(false);
  const mutedRef = useRef(false);
  const onFinalRef = useRef(onFinalTranscript);
  onFinalRef.current = onFinalTranscript;
  mutedRef.current = muted;

  const stopListening = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // ignore abort errors
      }
    }
    setListening(false);
    setInterimTranscript('');
  }, []);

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

  const startListening = useCallback(() => {
    if (!recognitionCtor) return;
    // Never listen while the app is speaking: stop speech first.
    if (speakingRef.current) {
      stopSpeaking();
    }
    stopListening();
    setMicError(null);
    setInterimTranscript('');

    let finalText = '';
    const rec = new recognitionCtor();
    rec.lang = lang;
    rec.continuous = false;
    rec.interimResults = true;

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const alt = res?.[0]?.transcript ?? '';
        if (res?.isFinal) {
          finalText += ` ${alt}`;
        } else {
          interim += ` ${alt}`;
        }
      }
      setInterimTranscript(interim.trim());
    };

    rec.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setMicError(
          'Microphone permission was denied. Please allow microphone access in your browser settings and try again.',
        );
      } else if (event.error === 'no-speech') {
        setMicError('No speech detected. Please tap the mic and try again.');
      } else if (event.error !== 'aborted') {
        setMicError('Voice input stopped unexpectedly. Please try again.');
      }
    };

    rec.onend = () => {
      recognitionRef.current = null;
      setListening(false);
      setInterimTranscript('');
      const trimmed = finalText.trim();
      if (trimmed) {
        onFinalRef.current(trimmed);
      }
    };

    recognitionRef.current = rec;
    try {
      setListening(true);
      rec.start();
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setMicError('Could not start voice input. Please try again.');
    }
  }, [lang, recognitionCtor, stopListening, stopSpeaking]);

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
