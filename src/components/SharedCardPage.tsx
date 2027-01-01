import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Phone, ShieldCheck } from 'lucide-react';
import { buildCardSpeechText, type SharedHealthCard } from '../lib/qrSync';
import { formatMoney } from '../lib/insurance';
import { SpeakButton } from './SpeakButton';
import type { Language } from '../lib/schemas';

export function SharedCardPage({ token }: { token: string }) {
  const [card, setCard] = useState<SharedHealthCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [language, setLanguage] = useState<Language>('en');

  useEffect(() => {
    let active = true;
    fetch(`/api/share/card/${encodeURIComponent(token)}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not load health card.');
        if (active) setCard(data.card as SharedHealthCard);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Health card link expired.');
      });
    return () => {
      active = false;
    };
  }, [token]);

  return (
    <div className="min-h-screen bg-[#f5f5f7] px-4 py-10 text-[#1d1d1f]">
      <div className="mx-auto max-w-lg space-y-5">
        <div className="flex items-center justify-between">
          <span className="text-[15px] font-semibold tracking-[-0.01em] text-[#1d1d1f]">SwasthyaSathi Health Card</span>
          <div className="inline-flex rounded-full bg-[#e6e6e8] p-0.5">
            <button
              type="button"
              onClick={() => setLanguage('en')}
              className={`rounded-full px-3 py-1 text-[12px] font-medium ${language === 'en' ? 'bg-white text-[#1d1d1f]' : 'text-[#707070]'}`}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => setLanguage('ne')}
              className={`rounded-full px-3 py-1 text-[12px] font-medium ${language === 'ne' ? 'bg-white text-[#1d1d1f]' : 'text-[#707070]'}`}
            >
              नेपाली
            </button>
          </div>
        </div>

        {error ? (
          <div className="rounded-[28px] bg-white p-8 text-center">
            <AlertTriangle className="mx-auto h-8 w-8 text-[#b64400]" aria-hidden="true" />
            <h1 className="mt-3 text-[22px] font-semibold text-[#1d1d1f]">Link expired</h1>
            <p className="mt-2 text-[15px] text-[#707070]">{error}</p>
            <a
              href="/"
              className="mt-5 inline-flex rounded-full bg-[#0071e3] px-5 py-2 text-[14px] font-medium text-white hover:bg-[#0066cc]"
            >
              Open SwasthyaSathi
            </a>
          </div>
        ) : !card ? (
          <div className="rounded-[28px] bg-white p-10 text-center text-[15px] text-[#707070]">
            Loading health card…
          </div>
        ) : (
          <div className="space-y-5 rounded-[28px] bg-white p-7">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e6e6e8] pb-5">
              <div>
                <p className="text-[12px] font-medium text-[#707070]">Patient ID · {card.patientId || '—'}</p>
                <h1 className="mt-1 text-[28px] font-semibold leading-[1.1] tracking-[-0.015em] text-[#1d1d1f]">
                  {card.fullName}
                </h1>
                <p className="mt-1.5 text-[14px] text-[#707070]">
                  {[card.ageYears ? `${card.ageYears} yrs` : null, card.bloodGroup ? `Blood ${card.bloodGroup}` : null, card.hospitalName]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <SpeakButton id="shared-card-read" text={buildCardSpeechText(card, language)} language={language} label="Listen" />
            </div>

            {card.allergies.length > 0 && (
              <div className="rounded-[20px] bg-[#f5f5f7] p-4">
                <p className="text-[12px] font-semibold text-[#b64400]">ALLERGY ALERT</p>
                <p className="mt-1 text-[17px] font-semibold text-[#1d1d1f]">{card.allergies.join(', ')}</p>
              </div>
            )}

            <div>
              <h2 className="text-[14px] font-semibold text-[#1d1d1f]">
                {language === 'ne' ? 'हालका औषधिहरू' : 'Current medicines'} ({card.medicines.length})
              </h2>
              {card.medicines.length === 0 ? (
                <p className="mt-2 text-[14px] text-[#707070]">No active medicines listed.</p>
              ) : (
                <ul className="mt-2 divide-y divide-[#e6e6e8]">
                  {card.medicines.map((m, idx) => (
                    <li key={idx} className="py-3">
                      <p className="text-[16px] font-semibold text-[#1d1d1f]">{m.name}</p>
                      <p className="text-[13px] text-[#707070]">
                        {m.genericName} · {m.dose} · {m.days} {m.times.length ? `(${m.times.join(', ')})` : ''}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex items-start justify-between gap-3 border-t border-[#e6e6e8] pt-4">
              <div className="text-[14px]">
                <p className="inline-flex items-center gap-1.5 font-semibold text-[#1d1d1f]">
                  <ShieldCheck className="h-4 w-4 text-[#0066cc]" aria-hidden="true" />
                  {card.insurance.providerName || 'Insurance policy'}
                </p>
                <p className="mt-0.5 text-[13px] text-[#707070]">
                  Policy {card.insurance.policyNumber} · Remaining{' '}
                  <span className="font-medium tabular-nums text-[#1d1d1f]">
                    {formatMoney(card.insurance.remainingAnnual, card.insurance.currency)}
                  </span>
                </p>
              </div>
              {card.phone && (
                <a
                  href={`tel:${card.phone}`}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#86868b] px-3.5 py-1.5 text-[12px] text-[#1d1d1f]"
                >
                  <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                  Call
                </a>
              )}
            </div>

            <p className="flex items-center gap-1.5 text-[12px] text-[#707070]">
              <CheckCircle2 className="h-3.5 w-3.5 text-[#15803d]" aria-hidden="true" />
              Read-only emergency & doctor summary · Updated {card.updatedAt}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
