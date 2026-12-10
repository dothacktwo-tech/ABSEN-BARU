export type KioskToneKind = 'success' | 'warning' | 'error';

export interface KioskAudioFeedback {
  tone: KioskToneKind;
  phrase: string | null;
}

let cachedIndonesianVoice: SpeechSynthesisVoice | null = null;
let voicesInitialized = false;
let pendingSpeechTimer: number | undefined;

function selectIndonesianVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) return null;

  // Prefer Indonesian voices (id-ID / id_ID / legacy in-ID), favoring Google/natural voices
  const idVoices = voices.filter((v) => {
    const lang = v.lang.toLowerCase().replace('_', '-');
    return lang === 'id-id' || lang.startsWith('id-') || lang === 'id' || lang.startsWith('in-');
  });

  if (idVoices.length === 0) return null;

  const preferred =
    idVoices.find((v) => /google|damayanti|gadis|ardi|natural/i.test(v.name)) || idVoices[0];
  cachedIndonesianVoice = preferred;
  return preferred;
}

export function initKioskVoice(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || voicesInitialized) return;
  voicesInitialized = true;
  selectIndonesianVoice();
  window.speechSynthesis.addEventListener?.('voiceschanged', () => {
    selectIndonesianVoice();
  });
}

export function stopKioskVoice(): void {
  if (pendingSpeechTimer) {
    window.clearTimeout(pendingSpeechTimer);
    pendingSpeechTimer = undefined;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore synthesis errors
    }
  }
}

export function playKioskTone(kind: KioskToneKind): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const notes =
      kind === 'success'
        ? [
            { freq: 880, start: 0, dur: 0.08 },
            { freq: 1174.66, start: 0.08, dur: 0.11 },
          ]
        : kind === 'warning'
          ? [
              { freq: 523.25, start: 0, dur: 0.09 },
              { freq: 440, start: 0.1, dur: 0.11 },
            ]
          : [{ freq: 240, start: 0, dur: 0.2 }];

    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'error' ? 'sawtooth' : 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      gain.gain.setValueAtTime(0.07, now + n.start);
      gain.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    }

    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 500);
  } catch {
    // Ignore audio context restrictions
  }
}

export function speakIndonesianPhrase(phrase: string): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !phrase.trim()) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(phrase);
    utterance.lang = 'id-ID';
    utterance.rate = 0.98;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;

    const voice = cachedIndonesianVoice || selectIndonesianVoice();
    if (voice) {
      utterance.voice = voice;
    }

    window.speechSynthesis.speak(utterance);
  } catch {
    // Ignore speech synthesis restrictions
  }
}

export function resolveKioskAudioFeedback(payload: {
  action?: string;
  status?: string;
  attendance_status?: string;
  message?: string;
}): KioskAudioFeedback {
  const action = payload.action || '';
  const status = payload.status || '';
  const messageLower = (payload.message || '').toLowerCase();

  // 1. Absen pulang berhasil
  if (status === 'success' && action === 'check_out') {
    return {
      tone: 'success',
      phrase: 'Terima kasih, hati-hati di jalan',
    };
  }

  // 2. Absen masuk berhasil (tepat waktu maupun terlambat)
  if (status === 'success' && (action === 'check_in' || !action)) {
    return {
      tone: payload.attendance_status === 'terlambat' ? 'warning' : 'success',
      phrase: 'Berhasil absen',
    };
  }

  // 3. Sudah absen (cooldown, sudah absen pulang, atau sudah absen masuk sebelum jam pulang)
  if (
    action === 'cooldown' ||
    action === 'already_out' ||
    action === 'before_checkout' ||
    action === 'duplicate' ||
    action === 'early_checkout' ||
    action === 'non_present_status' ||
    (status === 'rejected' &&
      (messageLower.includes('sudah absen') || messageLower.includes('sudah melakukan absen')))
  ) {
    return {
      tone: 'warning',
      phrase: 'Anda sudah absen',
    };
  }

  if (status === 'holiday' || status === 'rejected') {
    return { tone: 'warning', phrase: null };
  }

  return { tone: 'error', phrase: null };
}

export function triggerKioskAudioFeedback(payload: {
  action?: string;
  status?: string;
  attendance_status?: string;
  message?: string;
}): void {
  const { tone, phrase } = resolveKioskAudioFeedback(payload);
  playKioskTone(tone);

  if (pendingSpeechTimer) {
    window.clearTimeout(pendingSpeechTimer);
    pendingSpeechTimer = undefined;
  }

  if (phrase) {
    // Brief 160ms offset so the short chime finishes cleanly before the spoken Indonesian voice starts
    pendingSpeechTimer = window.setTimeout(() => {
      speakIndonesianPhrase(phrase);
    }, 160);
  }
}
