import { useEffect, useState } from 'react';
import { Loader2, Square, Volume2 } from 'lucide-react';
import type { Language } from '../lib/schemas';
import { readAloud, type TtsStateSnapshot } from '../lib/tts';
import { t } from '../lib/copy';

interface SpeakButtonProps {
  id: string;
  text: string;
  language: Language;
  label?: string;
  compact?: boolean;
  className?: string;
}

export function SpeakButton({
  id,
  text,
  language,
  label,
  compact = false,
  className = '',
}: SpeakButtonProps) {
  const [snapshot, setSnapshot] = useState<TtsStateSnapshot>(() => readAloud.getSnapshot());

  useEffect(() => {
    return readAloud.subscribe(setSnapshot);
  }, []);

  const isThis = snapshot.activeId === id;
  const isLoading = isThis && snapshot.status === 'loading';
  const isSpeaking = isThis && snapshot.status === 'speaking';
  const hasError = isThis && snapshot.status === 'error';

  const buttonLabel = isLoading
    ? t('loadingAudio', language)
    : isSpeaking
      ? t('stopAudio', language)
      : label || t('readAloud', language);

  return (
    <button
      type="button"
      onClick={() => {
        readAloud.unlock();
        void readAloud.speak(text, language, id);
      }}
      aria-label={buttonLabel}
      aria-pressed={isSpeaking}
      title={hasError ? snapshot.error || 'Playback error' : buttonLabel}
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border transition-colors ${
        compact ? 'min-h-[30px] px-3 py-1 text-[12px] tracking-[-0.12px]' : 'min-h-[36px] px-4 py-1.5 text-[13px] tracking-[-0.12px]'
      } ${
        isSpeaking
          ? 'border-[#0071e3] bg-[#0071e3] text-white hover:bg-[#0066cc]'
          : hasError
            ? 'border-[#b64400] bg-[#fff4ed] text-[#b64400] hover:bg-[#ffeadc]'
            : 'border-[#86868b] bg-transparent text-[#1d1d1f] hover:border-[#1d1d1f]'
      } ${className}`}
    >
      {isLoading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
      ) : isSpeaking ? (
        <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
      ) : (
        <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      <span>{hasError ? (language === 'ne' ? 'फेरि सुन्नुहोस्' : 'Tap to play') : buttonLabel}</span>
    </button>
  );
}
