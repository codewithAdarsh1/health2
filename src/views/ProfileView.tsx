import { useState } from 'react';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useHealth } from '../context/HealthContext';

export function ProfileView() {
  const { state, language, setLanguage, updateProfile, addAllergy, removeAllergy, openAsk, resetDemoData } = useHealth();
  const [newAllergy, setNewAllergy] = useState('');
  const [newReaction, setNewReaction] = useState('');

  function handleAddAllergy(e: React.FormEvent) {
    e.preventDefault();
    if (!newAllergy.trim()) return;
    addAllergy(newAllergy, newReaction);
    setNewAllergy('');
    setNewReaction('');
  }

  return (
    <div className="bg-white">
      <section className="px-4 pb-12 pt-12 sm:px-6 sm:pt-16">
        <div className="mx-auto flex max-w-[1024px] flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-[40px] font-semibold leading-[1.08] tracking-[-0.015em] text-[#1d1d1f] sm:text-[48px]">
              {language === 'ne' ? 'बिरामी प्रोफाइल र एलर्जी' : 'Profile & allergies.'}
            </h1>
            <p className="mt-2.5 text-[17px] leading-[1.4] tracking-[-0.374px] text-[#707070]">
              Used automatically when verifying prescriptions, lab reports, and insurance claim packets.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="inline-flex rounded-full bg-[#f5f5f7] p-1" role="group" aria-label="Language">
              <button
                type="button"
                onClick={() => setLanguage('en')}
                className={`rounded-full px-3.5 py-1.5 text-[12px] font-medium transition-colors ${
                  language === 'en' ? 'bg-white text-[#1d1d1f]' : 'text-[#707070] hover:text-[#1d1d1f]'
                }`}
              >
                English
              </button>
              <button
                type="button"
                onClick={() => setLanguage('ne')}
                className={`rounded-full px-3.5 py-1.5 text-[12px] font-medium transition-colors ${
                  language === 'ne' ? 'bg-white text-[#1d1d1f]' : 'text-[#707070] hover:text-[#1d1d1f]'
                }`}
              >
                नेपाली
              </button>
            </div>
            <button
              type="button"
              onClick={resetDemoData}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#86868b] bg-transparent px-3.5 py-1.5 text-[12px] text-[#1d1d1f] transition-colors hover:border-[#1d1d1f]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset sample
            </button>
          </div>
        </div>
      </section>

      <section className="bg-[#f5f5f7] px-4 py-12 sm:px-6 sm:py-16">
        <div className="mx-auto max-w-[1024px] space-y-6">
          <section className="rounded-[28px] bg-white p-7">
            <h2 className="text-[22px] font-semibold tracking-[-0.015em] text-[#1d1d1f]">Patient details</h2>
            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label htmlFor="pt-name" className="block text-[12px] font-medium text-[#707070]">Full name</label>
                <input
                  id="pt-name"
                  value={state.profile.fullName}
                  onChange={(e) => updateProfile({ fullName: e.target.value })}
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[15px] focus:border-[#0071e3] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="pt-id" className="block text-[12px] font-medium text-[#707070]">Patient ID / MRN</label>
                <input
                  id="pt-id"
                  value={state.profile.patientId}
                  onChange={(e) => updateProfile({ patientId: e.target.value })}
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[15px] focus:border-[#0071e3] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="pt-blood" className="block text-[12px] font-medium text-[#707070]">Blood group</label>
                <input
                  id="pt-blood"
                  value={state.profile.bloodGroup}
                  onChange={(e) => updateProfile({ bloodGroup: e.target.value })}
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[15px] focus:border-[#0071e3] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="pt-age" className="block text-[12px] font-medium text-[#707070]">Age (years)</label>
                <input
                  id="pt-age"
                  type="number"
                  value={state.profile.ageYears ?? ''}
                  onChange={(e) => updateProfile({ ageYears: e.target.value ? Number(e.target.value) : null })}
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[15px] tabular-nums focus:border-[#0071e3] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="pt-phone" className="block text-[12px] font-medium text-[#707070]">Phone</label>
                <input
                  id="pt-phone"
                  value={state.profile.phone}
                  onChange={(e) => updateProfile({ phone: e.target.value })}
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[15px] focus:border-[#0071e3] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="pt-hospital" className="block text-[12px] font-medium text-[#707070]">Primary hospital</label>
                <input
                  id="pt-hospital"
                  value={state.profile.hospitalName}
                  onChange={(e) => updateProfile({ hospitalName: e.target.value })}
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[15px] focus:border-[#0071e3] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="pt-doc-name" className="block text-[12px] font-medium text-[#707070]">Primary doctor name</label>
                <input
                  id="pt-doc-name"
                  value={state.profile.doctorName || ''}
                  onChange={(e) => updateProfile({ doctorName: e.target.value })}
                  placeholder="Dr. Anil Koirala"
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[15px] focus:border-[#0071e3] focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="pt-doc-wa" className="block text-[12px] font-medium text-[#707070]">Doctor WhatsApp number (used when AI escalates)</label>
                <input
                  id="pt-doc-wa"
                  value={state.profile.doctorWhatsapp || ''}
                  onChange={(e) => updateProfile({ doctorWhatsapp: e.target.value })}
                  placeholder="+977 9841122334"
                  className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[15px] focus:border-[#0071e3] focus:outline-none"
                />
              </div>
            </div>
          </section>

          <section className="space-y-5 rounded-[28px] bg-white p-7">
            <div>
              <h2 className="text-[22px] font-semibold tracking-[-0.015em] text-[#1d1d1f]">Known allergies</h2>
              <p className="mt-1 text-[14px] text-[#707070]">
                Every uploaded prescription and live camera check cross-references this list automatically.
              </p>
            </div>

            <form onSubmit={handleAddAllergy} className="flex flex-col gap-3 sm:flex-row">
              <input
                aria-label="Allergy substance"
                value={newAllergy}
                onChange={(e) => setNewAllergy(e.target.value)}
                placeholder="Substance (e.g. Penicillin, Sulfa)"
                className="flex-1 rounded-full border border-[#d6d6d6] px-4 py-2 text-[14px] focus:border-[#0071e3] focus:outline-none"
              />
              <input
                aria-label="Allergy reaction"
                value={newReaction}
                onChange={(e) => setNewReaction(e.target.value)}
                placeholder="Reaction (optional)"
                className="flex-1 rounded-full border border-[#d6d6d6] px-4 py-2 text-[14px] focus:border-[#0071e3] focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#0071e3] px-5 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[#0066cc]"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add allergy
              </button>
            </form>

            <ul className="divide-y divide-[#e6e6e8]">
              {state.allergies.map((alg) => (
                <li key={alg.id} className="flex items-center justify-between py-3.5 text-[15px]">
                  <div>
                    <span className="font-semibold text-[#1d1d1f]">{alg.substance}</span>
                    {alg.note && <span className="ml-2 text-[14px] text-[#707070]">· {alg.note}</span>}
                  </div>
                  <button
                    type="button"
                    onClick={() => removeAllergy(alg.id)}
                    aria-label={`Remove allergy ${alg.substance}`}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-[#707070] hover:bg-[#f5f5f7] hover:text-[#1d1d1f]"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="space-y-4 rounded-[28px] bg-white p-7">
            <h2 className="text-[22px] font-semibold tracking-[-0.015em] text-[#1d1d1f]">
              Organized document archive ({state.savedDocuments.length})
            </h2>
            <ul className="divide-y divide-[#e6e6e8]">
              {state.savedDocuments.map((doc) => (
                <li key={doc.id} className="py-4">
                  <p className="text-[16px] font-semibold text-[#1d1d1f]">{doc.title}</p>
                  <p className="mt-1 text-[12px] text-[#707070]">
                    {doc.uploadedAt} · {doc.documentTypes.map((d) => d.replace('_', ' ')).join(' · ')}
                  </p>
                  <p className="mt-1.5 text-[14px] text-[#707070]">{doc.summary}</p>
                </li>
              ))}
            </ul>
          </section>

          <section className="flex flex-wrap items-center justify-between gap-4 rounded-[28px] bg-white p-7">
            <div>
              <h2 className="text-[22px] font-semibold tracking-[-0.015em] text-[#1d1d1f]">
                Conversation &amp; data storage
              </h2>
              <p className="mt-1 text-[14px] text-[#707070]">
                {state.chatMessages.length} AI chat messages · {state.doctorConversations.length} saved doctor WhatsApp logs stored locally on this device.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openAsk('doctor')}
              className="rounded-full bg-[#0071e3] px-5 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[#0066cc]"
            >
              Open Doctor Log
            </button>
          </section>
        </div>
      </section>
    </div>
  );
}
