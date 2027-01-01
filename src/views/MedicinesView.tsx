import { useState } from 'react';
import { AlertTriangle, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useHealth } from '../context/HealthContext';
import { evaluateAllergies, getHighRiskEntry, hasWeeklySafeguardWarning } from '../lib/safety';
import { SpeakButton } from '../components/SpeakButton';
import type { Medicine, PackCheckRecord, ReleaseType } from '../lib/schemas';

export function MedicinesView() {
  const { state, language, addMedicine, removeMedicine, runPackCheck, openUploadModal } = useHealth();

  const [showAdd, setShowAdd] = useState(false);
  const [brand, setBrand] = useState('');
  const [genericName, setGenericName] = useState('');
  const [strength, setStrength] = useState('');
  const [dose, setDose] = useState('1 tablet after food');
  const [time, setTime] = useState('08:00');
  const [days, setDays] = useState<'daily' | 'weekly'>('daily');
  const [releaseType, setReleaseType] = useState<ReleaseType>('immediate');

  const [checkingMed, setCheckingMed] = useState<Medicine | null>(null);
  const [packBrand, setPackBrand] = useState('');
  const [packCompany, setPackCompany] = useState('');
  const [packStrength, setPackStrength] = useState('');
  const [packRelease, setPackRelease] = useState<ReleaseType>('immediate');
  const [packResult, setPackResult] = useState<{ record: PackCheckRecord; reasons: string[] } | null>(null);

  function handleAddSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!genericName.trim()) return;
    addMedicine({
      visitId: null,
      genericName: genericName.trim().toLowerCase(),
      brand: brand.trim() || null,
      strength: strength.trim() || 'unspecified',
      releaseType,
      form: 'tablet',
      company: null,
      purpose: null,
      dose: dose.trim() || '1 tablet',
      schedule: {
        times: [time || '08:00'],
        days: days === 'weekly' ? ['sun'] : 'daily',
      },
      durationDays: null,
      sideEffects: [],
      ingredients: [genericName.trim().toLowerCase()],
      source: 'manual_entry',
      needsDoctorCheck: false,
      status: 'active',
      stockCount: null,
    });
    setBrand('');
    setGenericName('');
    setStrength('');
    setShowAdd(false);
  }

  function startPackCheck(med: Medicine) {
    setCheckingMed(med);
    setPackBrand(med.brand || '');
    setPackCompany(med.company || '');
    setPackStrength(med.strength || '');
    setPackRelease(med.releaseType);
    setPackResult(null);
  }

  function handleRunCheck(e: React.FormEvent) {
    e.preventDefault();
    if (!checkingMed) return;
    const outcome = runPackCheck(checkingMed.id, {
      confirmed: true,
      readable: true,
      brand: packBrand.trim() || null,
      company: packCompany.trim() || null,
      genericName: checkingMed.genericName,
      strength: packStrength.trim() || null,
      releaseType: packRelease,
      form: checkingMed.form,
    });
    setPackResult(outcome);
  }

  return (
    <div className="bg-white">
      <section className="px-4 pb-5 pt-6 sm:px-6 sm:pb-7 sm:pt-9">
        <div className="mx-auto flex max-w-[1024px] flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-[28px] font-semibold leading-[1.1] tracking-[-0.015em] text-[#1d1d1f] sm:text-[40px]">
              {language === 'ne' ? 'औषधिहरू' : 'Medicines.'}
            </h1>
            <p className="mt-1 text-[14px] text-[#707070]">
              {state.medicines.length} active · Allergy & safety checked
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openUploadModal('camera')}
              className="rounded-full border border-[#d6d6d6] bg-white px-4 py-1.5 text-[13px] font-medium text-[#1d1d1f] transition-colors hover:border-[#1d1d1f]"
            >
              Scan pack
            </button>
            <button
              type="button"
              onClick={() => setShowAdd((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#0071e3] px-4 py-1.5 text-[13px] font-medium text-white transition-colors hover:bg-[#0066cc]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add medicine
            </button>
          </div>
        </div>
      </section>

      <section className="bg-[#f5f5f7] px-4 py-6 sm:px-6 sm:py-10">
        <div className="mx-auto max-w-[1024px] space-y-5">
          {showAdd && (
            <form onSubmit={handleAddSubmit} className="grid grid-cols-1 gap-4 rounded-[28px] bg-white p-7 sm:grid-cols-3">
              <div>
                <label htmlFor="med-generic" className="block text-[12px] font-medium text-[#707070]">Generic name *</label>
                <input
                  id="med-generic"
                  required
                  value={genericName}
                  onChange={(e) => setGenericName(e.target.value)}
                  placeholder="e.g. levothyroxine"
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[15px] text-[#1d1d1f] focus:border-[#0071e3] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="med-brand" className="block text-[12px] font-medium text-[#707070]">Brand name</label>
                <input
                  id="med-brand"
                  value={brand}
                  onChange={(e) => setBrand(e.target.value)}
                  placeholder="e.g. Thyronorm"
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[15px] text-[#1d1d1f] focus:border-[#0071e3] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="med-strength" className="block text-[12px] font-medium text-[#707070]">Strength</label>
                <input
                  id="med-strength"
                  value={strength}
                  onChange={(e) => setStrength(e.target.value)}
                  placeholder="e.g. 50 mcg"
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[15px] text-[#1d1d1f] focus:border-[#0071e3] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="med-dose" className="block text-[12px] font-medium text-[#707070]">Dose instruction</label>
                <input
                  id="med-dose"
                  value={dose}
                  onChange={(e) => setDose(e.target.value)}
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[15px] text-[#1d1d1f] focus:border-[#0071e3] focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="med-time" className="block text-[12px] font-medium text-[#707070]">Time</label>
                  <input
                    id="med-time"
                    type="time"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[15px] text-[#1d1d1f] focus:border-[#0071e3] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="med-freq" className="block text-[12px] font-medium text-[#707070]">Frequency</label>
                  <select
                    id="med-freq"
                    value={days}
                    onChange={(e) => setDays(e.target.value as 'daily' | 'weekly')}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] bg-white px-2.5 py-2 text-[15px] text-[#1d1d1f] focus:border-[#0071e3] focus:outline-none"
                  >
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly (Sun)</option>
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="med-rel" className="block text-[12px] font-medium text-[#707070]">Release type</label>
                <select
                  id="med-rel"
                  value={releaseType}
                  onChange={(e) => setReleaseType(e.target.value as ReleaseType)}
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] bg-white px-3 py-2 text-[15px] text-[#1d1d1f] focus:border-[#0071e3] focus:outline-none"
                >
                  <option value="immediate">Immediate</option>
                  <option value="sustained">Sustained (SR/CR)</option>
                  <option value="extended">Extended (ER/XL)</option>
                  <option value="delayed">Delayed (DR)</option>
                </select>
              </div>
              <div className="flex justify-end gap-2.5 pt-2 sm:col-span-3">
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="rounded-full border border-[#86868b] px-4 py-1.5 text-[13px] text-[#1d1d1f] hover:border-[#1d1d1f]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-full bg-[#0071e3] px-5 py-1.5 text-[13px] font-medium text-white hover:bg-[#0066cc]"
                >
                  Save medicine
                </button>
              </div>
            </form>
          )}

          {checkingMed && (
            <section className="rounded-[28px] bg-white p-7">
              <div className="flex items-start justify-between gap-4 border-b border-[#e6e6e8] pb-4">
                <div>
                  <h2 className="text-[22px] font-semibold tracking-[-0.015em] text-[#1d1d1f]">
                    Verify pharmacy pack — {checkingMed.brand || checkingMed.genericName}
                  </h2>
                  <p className="mt-1 text-[14px] text-[#707070]">
                    Compare the new strip against your saved prescription before taking it.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCheckingMed(null)}
                  className="text-[13px] text-[#0066cc] hover:underline"
                >
                  Close
                </button>
              </div>

              <form onSubmit={handleRunCheck} className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-4">
                <div>
                  <label htmlFor="pk-brand" className="block text-[12px] font-medium text-[#707070]">New pack brand</label>
                  <input
                    id="pk-brand"
                    value={packBrand}
                    onChange={(e) => setPackBrand(e.target.value)}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[15px]"
                  />
                </div>
                <div>
                  <label htmlFor="pk-company" className="block text-[12px] font-medium text-[#707070]">Manufacturer</label>
                  <input
                    id="pk-company"
                    value={packCompany}
                    onChange={(e) => setPackCompany(e.target.value)}
                    placeholder="e.g. Novartis"
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[15px]"
                  />
                </div>
                <div>
                  <label htmlFor="pk-strength" className="block text-[12px] font-medium text-[#707070]">Strength</label>
                  <input
                    id="pk-strength"
                    value={packStrength}
                    onChange={(e) => setPackStrength(e.target.value)}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[15px]"
                  />
                </div>
                <div>
                  <label htmlFor="pk-rel" className="block text-[12px] font-medium text-[#707070]">Release form</label>
                  <select
                    id="pk-rel"
                    value={packRelease}
                    onChange={(e) => setPackRelease(e.target.value as ReleaseType)}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] bg-white px-3 py-2 text-[15px]"
                  >
                    <option value="immediate">Immediate</option>
                    <option value="sustained">Sustained (SR/CR)</option>
                    <option value="extended">Extended (ER/XL)</option>
                    <option value="delayed">Delayed (DR)</option>
                    <option value="unknown">Unsure</option>
                  </select>
                </div>
                <div className="sm:col-span-4">
                  <button
                    type="submit"
                    className="rounded-full bg-[#0071e3] px-5 py-2 text-[13px] font-medium text-white hover:bg-[#0066cc]"
                  >
                    Run pack check
                  </button>
                </div>
              </form>

              {packResult && (
                <div className="mt-5 rounded-[20px] bg-[#f5f5f7] p-5 text-[14px]">
                  <p className="font-semibold text-[#1d1d1f]">
                    Result: {packResult.record.result.replace(/_/g, ' ')}
                  </p>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-[#707070]">
                    {packResult.reasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          {/* Oversized White 28px Shadowless Medicine List */}
          <div className="overflow-hidden rounded-[28px] bg-white">
            <ul className="divide-y divide-[#e6e6e8]">
              {state.medicines.map((med) => {
                const highRisk = getHighRiskEntry(med.genericName);
                const weeklyWarn = hasWeeklySafeguardWarning(med);
                const allergyEval = evaluateAllergies(med.genericName, med.ingredients, state.allergies, med.brand);
                const spoken = `${med.brand || med.genericName} ${med.strength || ''}. ${med.dose}. Schedule: ${
                  med.schedule.days === 'daily' ? 'every day' : `only on ${med.schedule.days.join(', ')}`
                } at ${med.schedule.times.join(', ')}.`;

                return (
                  <li key={med.id} className="flex flex-col gap-4 px-7 py-6 lg:flex-row lg:items-center lg:justify-between">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-2.5">
                        <h3 className="text-[19px] font-semibold tracking-[-0.01em] text-[#1d1d1f]">
                          {med.brand || med.genericName}
                          {med.strength ? ` ${med.strength}` : ''}
                        </h3>
                        <span className="text-[14px] text-[#707070]">
                          {med.genericName}
                          {med.company ? ` · ${med.company}` : ''}
                          {med.releaseType !== 'immediate' && med.releaseType !== 'unknown' ? ` · ${med.releaseType} release` : ''}
                        </span>
                      </div>
                      <p className="text-[14px] tracking-[-0.22px] text-[#707070]">
                        {med.dose} · {med.schedule.days === 'daily' ? 'Daily' : `Weekly (${med.schedule.days.join(', ')})`} at{' '}
                        <span className="font-medium tabular-nums text-[#1d1d1f]">{med.schedule.times.join(', ')}</span>
                        {med.purpose ? ` · ${med.purpose}` : ''}
                      </p>
                      {(allergyEval.result === 'conflict' || weeklyWarn || highRisk) && (
                        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-[12px]">
                          {allergyEval.result === 'conflict' && (
                            <span className="inline-flex items-center gap-1 font-semibold text-[#b64400]">
                              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                              Allergy conflict: {allergyEval.matchedAllergies.join(', ')}
                            </span>
                          )}
                          {weeklyWarn && (
                            <span className="inline-flex items-center gap-1 font-semibold text-[#b64400]">
                              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                              Weekly medicine marked daily — confirm immediately
                            </span>
                          )}
                          {highRisk && !weeklyWarn && (
                            <span className="text-[#707070]">High-risk: keep same brand unless doctor changes</span>
                          )}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <SpeakButton id={`med-${med.id}`} text={spoken} language={language} compact />
                      <button
                        type="button"
                        onClick={() => startPackCheck(med)}
                        className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-[#86868b] bg-transparent px-3.5 py-1 text-[12px] text-[#1d1d1f] transition-colors hover:border-[#1d1d1f]"
                      >
                        <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        Check pack
                      </button>
                      <button
                        type="button"
                        onClick={() => removeMedicine(med.id)}
                        aria-label={`Remove ${med.brand || med.genericName}`}
                        className="flex h-8 w-8 items-center justify-center rounded-full text-[#707070] transition-colors hover:bg-[#f5f5f7] hover:text-[#1d1d1f]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
