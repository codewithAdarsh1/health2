import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Printer,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useHealth } from '../context/HealthContext';
import { formatMoney, POLICY_PRESETS, simulateExpenseCheck } from '../lib/insurance';
import type { BillCategory, BillingRecord, EncounterType } from '../lib/types';
import { SpeakButton } from '../components/SpeakButton';

export function BillingView() {
  const { state, language, billEvaluations, updatePolicy, updateBill, removeBill, notify } = useHealth();

  const [selectedBillId, setSelectedBillId] = useState<string>(state.bills[0]?.id ?? '');
  const [editingPolicy, setEditingPolicy] = useState(false);
  const [showPacket, setShowPacket] = useState(false);
  const [diagDraft, setDiagDraft] = useState('');

  const [simDesc, setSimDesc] = useState('MRI Brain Scan');
  const [simCategory, setSimCategory] = useState<BillCategory>('imaging');
  const [simEncounter, setSimEncounter] = useState<EncounterType>('imaging');
  const [simAmount, setSimAmount] = useState('12000');
  const [simPreAuth, setSimPreAuth] = useState(false);

  const activeBill: BillingRecord | null =
    state.bills.find((b) => b.id === selectedBillId) ?? state.bills[0] ?? null;
  const activeEval = activeBill ? billEvaluations.get(activeBill.id) ?? null : null;

  const totals = useMemo(() => {
    let billed = 0;
    let policyPays = 0;
    let outOfPocket = 0;
    let opdClaimed = 0;
    for (const bill of state.bills) {
      const ev = billEvaluations.get(bill.id);
      if (!ev) continue;
      billed += ev.totalBilled;
      policyPays += ev.policyPays;
      outOfPocket += ev.outOfPocketTotal;
      if (bill.encounterType === 'opd' || bill.encounterType === 'pharmacy' || bill.encounterType === 'lab' || bill.encounterType === 'imaging') {
        opdClaimed += ev.policyPays;
      }
    }
    const usedAnnual = state.policy.priorUsedAnnual + policyPays;
    const usedOpd = state.policy.priorUsedOpd + opdClaimed;
    return {
      billed,
      policyPays,
      outOfPocket,
      usedAnnual,
      usedOpd,
      remainingAnnual: Math.max(0, state.policy.annualLimit - usedAnnual),
      remainingOpd: Math.max(0, state.policy.opdLimit - usedOpd),
      annualPct: state.policy.annualLimit > 0 ? Math.min(100, Math.round((usedAnnual / state.policy.annualLimit) * 100)) : 0,
      opdPct: state.policy.opdLimit > 0 ? Math.min(100, Math.round((usedOpd / state.policy.opdLimit) * 100)) : 0,
    };
  }, [billEvaluations, state.bills, state.policy]);

  const simResult = useMemo(() => {
    const amount = Math.max(0, Number(simAmount) || 0);
    return simulateExpenseCheck(
      { description: simDesc, category: simCategory, encounterType: simEncounter, amount, hasPreAuth: simPreAuth },
      state.policy,
      totals.usedAnnual,
      totals.usedOpd,
    );
  }, [simAmount, simCategory, simDesc, simEncounter, simPreAuth, state.policy, totals.usedAnnual, totals.usedOpd]);

  function handleSaveDiagnosis(billId: string) {
    const clean = diagDraft.trim();
    if (!clean) return;
    updateBill(billId, { diagnosisMentioned: clean });
    setDiagDraft('');
    notify('Diagnosis added to claim');
  }

  function handleCopyPacket(bill: BillingRecord) {
    const ev = billEvaluations.get(bill.id);
    if (!ev) return;
    const text = [
      `INSURANCE CLAIM PACKET — ${state.policy.providerName}`,
      `Policy #: ${state.policy.policyNumber} (${state.policy.planName})`,
      `Patient: ${state.profile.fullName} | ID: ${state.profile.patientId}`,
      `Provider: ${bill.providerName} | Invoice: ${bill.invoiceNumber} | Date: ${bill.billDate}`,
      `Diagnosis: ${bill.diagnosisMentioned || 'ATTACH DOCTOR NOTE'}`,
      ``,
      `ITEMIZED ELIGIBILITY:`,
      ...ev.lineResults.map(
        (lr) =>
          `- ${lr.item.description} (${lr.item.category}): ${formatMoney(lr.item.amount, bill.currency)} → ${lr.eligibility.toUpperCase()} (Eligible: ${formatMoney(lr.eligibleAmount, bill.currency)})`,
      ),
      ``,
      `Total Billed: ${formatMoney(ev.totalBilled, bill.currency)}`,
      `Estimated Policy Payout: ${formatMoney(ev.policyPays, bill.currency)}`,
      `Estimated Out-of-Pocket: ${formatMoney(ev.outOfPocketTotal, bill.currency)}`,
      `Remaining Annual Limit After Claim: ${formatMoney(ev.remainingAnnualAfter, bill.currency)}`,
    ].join('\n');
    void navigator.clipboard?.writeText(text);
    notify('Claim packet summary copied');
  }

  const eligibilityLabel = (status: string) => {
    switch (status) {
      case 'covered':
        return { text: 'Covered', cls: 'text-[#15803d]' };
      case 'partial':
        return { text: 'Partial cap', cls: 'text-[#1d1d1f]' };
      case 'preauth_required':
        return { text: 'Pre-auth needed', cls: 'text-[#0066cc]' };
      default:
        return { text: 'Excluded', cls: 'text-[#b64400]' };
    }
  };

  return (
    <div className="bg-white">
      {/* Compact Header */}
      <section className="px-4 pb-5 pt-6 sm:px-6 sm:pb-7 sm:pt-9">
        <div className="mx-auto flex max-w-[1024px] flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-[28px] font-semibold leading-[1.1] tracking-[-0.015em] text-[#1d1d1f] sm:text-[40px]">
              {language === 'ne' ? 'बिलिङ र बीमा' : 'Billing & insurance.'}
            </h1>
            <p className="mt-1 text-[14px] text-[#707070] sm:text-[15px]">
              {state.policy.providerName} · <span className="font-medium text-[#1d1d1f]">{state.policy.policyNumber}</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setEditingPolicy((v) => !v)}
              className="rounded-full border border-[#d6d6d6] bg-white px-4 py-1.5 text-[13px] font-medium text-[#1d1d1f] transition-colors hover:border-[#1d1d1f]"
            >
              {editingPolicy ? 'Done editing' : 'Edit policy'}
            </button>
          </div>
        </div>
        <p className="mx-auto mt-2 max-w-[1024px] text-[12px] text-[#707070]">
          {language === 'ne'
            ? 'बिल, रिपोर्ट वा प्रेस्क्रिप्शन माथिको Upload बटनबाट हाल्नुहोस् — प्रणालीले आफैं सही ठाउँमा राख्छ।'
            : 'Use Upload at the top for any bill, report, or prescription — sorted automatically.'}
        </p>
      </section>

      {/* Studio Mist Stage: Compact Policy Limit Cards + Bills Inspector */}
      <section className="bg-[#f5f5f7] px-4 py-6 sm:px-6 sm:py-10">
        <div className="mx-auto max-w-[1024px] space-y-5">
          {/* Compact Policy Cards (2-col on mobile, 3-col on desktop) */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-5">
            <div className="space-y-2 rounded-[22px] bg-white p-4 sm:rounded-[28px] sm:p-6">
              <div className="flex items-baseline justify-between gap-1">
                <span className="text-[11px] font-medium text-[#707070] sm:text-[12px]">Annual left</span>
                <span className="text-[11px] tabular-nums text-[#707070]">{totals.annualPct}%</span>
              </div>
              <p className="truncate text-[22px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-[#1d1d1f] sm:text-[30px]">
                {formatMoney(totals.remainingAnnual, state.policy.currency)}
              </p>
              <div className="h-[4px] overflow-hidden rounded-full bg-[#e6e6e8]">
                <div
                  className="h-full rounded-full bg-[#0071e3] transition-all"
                  style={{ width: `${totals.annualPct}%` }}
                />
              </div>
              <p className="truncate text-[11px] text-[#707070] sm:text-[12px]">
                of {formatMoney(state.policy.annualLimit, state.policy.currency)} cap
              </p>
            </div>

            <div className="space-y-2 rounded-[22px] bg-white p-4 sm:rounded-[28px] sm:p-6">
              <div className="flex items-baseline justify-between gap-1">
                <span className="text-[11px] font-medium text-[#707070] sm:text-[12px]">OPD left</span>
                <span className="text-[11px] tabular-nums text-[#707070]">{totals.opdPct}%</span>
              </div>
              <p className="truncate text-[22px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-[#1d1d1f] sm:text-[30px]">
                {formatMoney(totals.remainingOpd, state.policy.currency)}
              </p>
              <div className="h-[4px] overflow-hidden rounded-full bg-[#e6e6e8]">
                <div
                  className={`h-full rounded-full transition-all ${totals.opdPct >= 85 ? 'bg-[#b64400]' : 'bg-[#1d1d1f]'}`}
                  style={{ width: `${totals.opdPct}%` }}
                />
              </div>
              <p className="truncate text-[11px] text-[#707070] sm:text-[12px]">
                {state.policy.copayPercent}% copay
              </p>
            </div>

            <div className="col-span-2 space-y-2 rounded-[22px] bg-white p-4 sm:rounded-[28px] sm:p-6 md:col-span-1">
              <span className="text-[11px] font-medium text-[#707070] sm:text-[12px]">Tracked bills</span>
              <p className="text-[22px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-[#1d1d1f] sm:text-[30px]">
                {formatMoney(totals.policyPays, state.policy.currency)}
                <span className="ml-2 text-[12px] font-normal tracking-normal text-[#707070]">claimable</span>
              </p>
              <p className="text-[12px] text-[#707070]">
                Billed <span className="font-medium tabular-nums text-[#1d1d1f]">{formatMoney(totals.billed, state.policy.currency)}</span> · Out-of-pocket{' '}
                <span className="font-medium tabular-nums text-[#1d1d1f]">{formatMoney(totals.outOfPocket, state.policy.currency)}</span>
              </p>
            </div>
          </div>

          {/* Editable Policy Panel */}
          {editingPolicy && (
            <section className="space-y-5 rounded-[28px] bg-white p-7">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-[#1d1d1f]">Insurance policy rules</h2>
                <div className="flex flex-wrap gap-2">
                  {POLICY_PRESETS.map((preset) => (
                    <button
                      key={preset.providerName}
                      type="button"
                      onClick={() => updatePolicy(preset)}
                      className="rounded-full border border-[#86868b] px-3.5 py-1 text-[12px] text-[#1d1d1f] transition-colors hover:border-[#1d1d1f]"
                    >
                      {preset.providerName.split(' ')[0]} preset
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
                <div>
                  <label htmlFor="pol-provider" className="block text-[12px] font-medium text-[#707070]">Insurer</label>
                  <input
                    id="pol-provider"
                    value={state.policy.providerName}
                    onChange={(e) => updatePolicy({ providerName: e.target.value })}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[14px] focus:border-[#0071e3] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="pol-num" className="block text-[12px] font-medium text-[#707070]">Policy number</label>
                  <input
                    id="pol-num"
                    value={state.policy.policyNumber}
                    onChange={(e) => updatePolicy({ policyNumber: e.target.value })}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[14px] focus:border-[#0071e3] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="pol-annual" className="block text-[12px] font-medium text-[#707070]">Annual limit</label>
                  <input
                    id="pol-annual"
                    type="number"
                    value={state.policy.annualLimit}
                    onChange={(e) => updatePolicy({ annualLimit: Math.max(0, Number(e.target.value) || 0) })}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[14px] tabular-nums focus:border-[#0071e3] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="pol-opd" className="block text-[12px] font-medium text-[#707070]">OPD limit</label>
                  <input
                    id="pol-opd"
                    type="number"
                    value={state.policy.opdLimit}
                    onChange={(e) => updatePolicy({ opdLimit: Math.max(0, Number(e.target.value) || 0) })}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[14px] tabular-nums focus:border-[#0071e3] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="pol-visit" className="block text-[12px] font-medium text-[#707070]">Per-visit cap</label>
                  <input
                    id="pol-visit"
                    type="number"
                    value={state.policy.perVisitCap}
                    onChange={(e) => updatePolicy({ perVisitCap: Math.max(0, Number(e.target.value) || 0) })}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[14px] tabular-nums focus:border-[#0071e3] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="pol-copay" className="block text-[12px] font-medium text-[#707070]">Copay (%)</label>
                  <input
                    id="pol-copay"
                    type="number"
                    min={0}
                    max={100}
                    value={state.policy.copayPercent}
                    onChange={(e) => updatePolicy({ copayPercent: Math.min(100, Math.max(0, Number(e.target.value) || 0)) })}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[14px] tabular-nums focus:border-[#0071e3] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="pol-preauth" className="block text-[12px] font-medium text-[#707070]">Pre-auth threshold</label>
                  <input
                    id="pol-preauth"
                    type="number"
                    value={state.policy.preAuthThreshold}
                    onChange={(e) => updatePolicy({ preAuthThreshold: Math.max(0, Number(e.target.value) || 0) })}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[14px] tabular-nums focus:border-[#0071e3] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="pol-window" className="block text-[12px] font-medium text-[#707070]">Claim window (days)</label>
                  <input
                    id="pol-window"
                    type="number"
                    value={state.policy.claimWindowDays}
                    onChange={(e) => updatePolicy({ claimWindowDays: Math.max(1, Number(e.target.value) || 30) })}
                    className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[14px] tabular-nums focus:border-[#0071e3] focus:outline-none"
                  />
                </div>
              </div>
            </section>
          )}

          {/* Bills List + Policy Inspector */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="space-y-3 lg:col-span-4">
              <h2 className="text-[19px] font-semibold tracking-[-0.01em] text-[#1d1d1f]">Bills ({state.bills.length})</h2>
              {state.bills.length === 0 ? (
                <p className="rounded-[28px] bg-white p-7 text-center text-[14px] text-[#707070]">
                  No bills uploaded yet.
                </p>
              ) : (
                <div className="divide-y divide-[#e6e6e8] overflow-hidden rounded-[28px] bg-white">
                  {state.bills.map((bill) => {
                    const ev = billEvaluations.get(bill.id);
                    const selected = activeBill?.id === bill.id;
                    return (
                      <button
                        key={bill.id}
                        type="button"
                        onClick={() => {
                          setSelectedBillId(bill.id);
                          setShowPacket(false);
                          setDiagDraft('');
                        }}
                        className={`w-full px-6 py-4 text-left transition-colors ${
                          selected ? 'bg-[#0071e3]/[0.06]' : 'hover:bg-[#f5f5f7]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p className="truncate text-[15px] font-semibold text-[#1d1d1f]">{bill.providerName}</p>
                          <span className="shrink-0 text-[13px] font-medium tabular-nums text-[#1d1d1f]">
                            {formatMoney(bill.totalAmount, bill.currency)}
                          </span>
                        </div>
                        <p className="mt-1 text-[12px] text-[#707070]">
                          {bill.invoiceNumber} · {bill.billDate} · {bill.encounterType.toUpperCase()}
                        </p>
                        <p className={`mt-1.5 text-[12px] font-semibold ${ev?.claimReady ? 'text-[#15803d]' : 'text-[#0066cc]'}`}>
                          {ev?.claimReady ? 'Claim ready' : `${ev?.risks.length ?? 0} issue(s) to fix`}
                          {ev ? ` · Est. cover ${formatMoney(ev.policyPays, bill.currency)}` : ''}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="lg:col-span-8">
              {activeBill && activeEval ? (
                <div className="space-y-7 rounded-[28px] bg-white p-7">
                  <div className="flex flex-col gap-4 border-b border-[#e6e6e8] pb-5 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <h2 className="text-[24px] font-semibold tracking-[-0.015em] text-[#1d1d1f]">{activeBill.providerName}</h2>
                      <p className="mt-1 text-[13px] text-[#707070]">
                        {activeBill.invoiceNumber} · {activeBill.billDate} · {activeBill.diagnosisMentioned || 'Missing diagnosis note'}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap">
                      <SpeakButton
                        id={`bill-${activeBill.id}`}
                        text={`Bill from ${activeBill.providerName}, total ${formatMoney(activeEval.totalBilled, activeBill.currency)}. Insurance pays approximately ${formatMoney(activeEval.policyPays, activeBill.currency)}. Out of pocket is ${formatMoney(activeEval.outOfPocketTotal, activeBill.currency)}. ${activeEval.risks.length} warning notes found.`}
                        language={language}
                        compact
                      />
                      <button
                        type="button"
                        onClick={() => setShowPacket((v) => !v)}
                        className="inline-flex min-h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#1d1d1f] px-3.5 py-1 text-[12px] font-medium text-white transition-colors hover:bg-[#0071e3]"
                      >
                        <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        {showPacket ? 'Hide packet' : 'Claim packet'}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeBill(activeBill.id)}
                        aria-label={`Remove bill ${activeBill.invoiceNumber}`}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#707070] hover:bg-[#f5f5f7] hover:text-[#1d1d1f]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
                    <div>
                      <p className="text-[12px] font-medium text-[#707070]">Total billed</p>
                      <p className="mt-1.5 text-[22px] font-semibold tabular-nums text-[#1d1d1f]">
                        {formatMoney(activeEval.totalBilled, activeBill.currency)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[12px] font-medium text-[#707070]">Eligible</p>
                      <p className="mt-1.5 text-[22px] font-semibold tabular-nums text-[#1d1d1f]">
                        {formatMoney(activeEval.eligibleSubtotal, activeBill.currency)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[12px] font-medium text-[#707070]">Policy pays</p>
                      <p className="mt-1.5 text-[22px] font-semibold tabular-nums text-[#15803d]">
                        {formatMoney(activeEval.policyPays, activeBill.currency)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[12px] font-medium text-[#707070]">Out-of-pocket</p>
                      <p className="mt-1.5 text-[22px] font-semibold tabular-nums text-[#1d1d1f]">
                        {formatMoney(activeEval.outOfPocketTotal, activeBill.currency)}
                      </p>
                    </div>
                  </div>

                  {activeEval.risks.length > 0 && (
                    <div className="space-y-2.5 border-t border-[#e6e6e8] pt-5">
                      <h3 className="text-[14px] font-semibold text-[#1d1d1f]">Policy alerts before submitting</h3>
                      <ul className="space-y-2">
                        {activeEval.risks.map((risk, idx) => (
                          <li key={idx} className="flex items-start gap-2.5 text-[14px]">
                            <AlertTriangle
                              className={`mt-0.5 h-4 w-4 shrink-0 ${risk.severity === 'high' ? 'text-[#b64400]' : 'text-[#707070]'}`}
                              aria-hidden="true"
                            />
                            <div>
                              <span className="font-semibold text-[#1d1d1f]">{risk.title}: </span>
                              <span className="text-[#707070]">{risk.detail}</span>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="overflow-x-auto border-t border-[#e6e6e8] pt-5">
                    <table className="w-full min-w-[520px] text-left text-[14px]">
                      <thead>
                        <tr className="border-b border-[#d6d6d6] text-[12px] text-[#707070]">
                          <th className="py-2.5 pr-3 font-medium">Item</th>
                          <th className="py-2.5 pr-3 font-medium">Amount</th>
                          <th className="py-2.5 pr-3 font-medium">Status</th>
                          <th className="py-2.5 font-medium">Policy note</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#e6e6e8]">
                        {activeEval.lineResults.map((lr) => {
                          const badge = eligibilityLabel(lr.eligibility);
                          return (
                            <tr key={lr.item.id}>
                              <td className="py-3 pr-3 font-medium text-[#1d1d1f]">
                                {lr.item.description}
                                <span className="ml-1.5 font-normal text-[#707070]">· {lr.item.category}</span>
                              </td>
                              <td className="py-3 pr-3 tabular-nums text-[#1d1d1f]">
                                {formatMoney(lr.item.amount, activeBill.currency)}
                              </td>
                              <td className={`py-3 pr-3 text-[12px] font-semibold ${badge.cls}`}>{badge.text}</td>
                              <td className="py-3 text-[#707070]">{lr.reason}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="space-y-3 border-t border-[#e6e6e8] pt-5">
                    <h3 className="text-[14px] font-semibold text-[#1d1d1f]">Claim readiness checklist</h3>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <label className="flex items-center gap-2.5 text-[14px] text-[#1d1d1f]">
                        <input
                          type="checkbox"
                          checked={activeBill.hasItemizedReceipt}
                          onChange={(e) => updateBill(activeBill.id, { hasItemizedReceipt: e.target.checked })}
                          className="h-4 w-4 rounded accent-[#0071e3]"
                        />
                        Itemized receipt attached
                      </label>
                      <label className="flex items-center gap-2.5 text-[14px] text-[#1d1d1f]">
                        <input
                          type="checkbox"
                          checked={activeBill.hasDoctorStamp}
                          onChange={(e) => updateBill(activeBill.id, { hasDoctorStamp: e.target.checked })}
                          className="h-4 w-4 rounded accent-[#0071e3]"
                        />
                        Hospital stamp & signature
                      </label>
                      <label className="flex items-center gap-2.5 text-[14px] text-[#1d1d1f]">
                        <input
                          type="checkbox"
                          checked={activeBill.hasPrescriptionAttached}
                          onChange={(e) => updateBill(activeBill.id, { hasPrescriptionAttached: e.target.checked })}
                          className="h-4 w-4 rounded accent-[#0071e3]"
                        />
                        Matching prescription linked
                      </label>
                      <label className="flex items-center gap-2.5 text-[14px] text-[#1d1d1f]">
                        <input
                          type="checkbox"
                          checked={activeBill.preAuthObtained}
                          onChange={(e) => updateBill(activeBill.id, { preAuthObtained: e.target.checked })}
                          className="h-4 w-4 rounded accent-[#0071e3]"
                        />
                        Pre-authorization approved
                      </label>
                    </div>
                    {!activeBill.diagnosisMentioned.trim() && (
                      <div className="max-w-lg pt-2">
                        <label htmlFor="fix-diag" className="block text-[12px] font-medium text-[#1d1d1f]">
                          Add diagnosis reason to prevent claim rejection:
                        </label>
                        <div className="mt-1.5 flex gap-2">
                          <input
                            id="fix-diag"
                            value={diagDraft}
                            onChange={(e) => setDiagDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleSaveDiagnosis(activeBill.id);
                              }
                            }}
                            onBlur={() => handleSaveDiagnosis(activeBill.id)}
                            placeholder="e.g. Neurological headache evaluation"
                            className="flex-1 rounded-full border border-[#86868b] px-4 py-1.5 text-[13px] focus:border-[#0071e3] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => handleSaveDiagnosis(activeBill.id)}
                            className="rounded-full bg-[#0071e3] px-4 py-1.5 text-[12px] font-medium text-white hover:bg-[#0066cc]"
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {showPacket && (
                    <div className="space-y-3 rounded-[20px] bg-[#f5f5f7] p-5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[#1d1d1f]">
                          <CheckCircle2 className="h-4 w-4 text-[#15803d]" aria-hidden="true" />
                          Ready-to-submit claim packet
                        </span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => handleCopyPacket(activeBill)}
                            className="inline-flex items-center gap-1.5 rounded-full border border-[#86868b] bg-white px-3.5 py-1 text-[12px] text-[#1d1d1f] hover:border-[#1d1d1f]"
                          >
                            <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                            Copy summary
                          </button>
                          <button
                            type="button"
                            onClick={() => window.print()}
                            className="inline-flex items-center gap-1.5 rounded-full border border-[#86868b] bg-white px-3.5 py-1 text-[12px] text-[#1d1d1f] hover:border-[#1d1d1f]"
                          >
                            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                            Print
                          </button>
                        </div>
                      </div>
                      <p className="text-[13px] leading-[1.45] text-[#707070]">
                        Policy {state.policy.policyNumber} · Patient {state.profile.fullName} ({state.profile.patientId}) · Claimable{' '}
                        <span className="font-semibold text-[#1d1d1f]">
                          {formatMoney(activeEval.policyPays, activeBill.currency)}
                        </span>{' '}
                        · Deductible {formatMoney(activeEval.deductibleApplied, activeBill.currency)} · Copay{' '}
                        {formatMoney(activeEval.copayAmount, activeBill.currency)}.
                      </p>
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </section>

      {/* White Band: Pre-Spend Policy Simulator */}
      <section className="bg-white px-4 py-14 sm:px-6 sm:py-20">
        <div className="mx-auto max-w-[1024px] space-y-6">
          <div>
            <h2 className="text-[28px] font-semibold tracking-[-0.015em] text-[#1d1d1f]">
              Check an expense before you pay.
            </h2>
            <p className="mt-1.5 text-[16px] tracking-[-0.22px] text-[#707070]">
              Estimate whether a planned test, medicine, or hospital procedure stays inside your active policy limits.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
            <div className="sm:col-span-4">
              <label htmlFor="sim-desc" className="block text-[12px] font-medium text-[#707070]">Item or procedure</label>
              <input
                id="sim-desc"
                value={simDesc}
                onChange={(e) => setSimDesc(e.target.value)}
                className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3.5 py-2 text-[14px] focus:border-[#0071e3] focus:outline-none"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="sim-cat" className="block text-[12px] font-medium text-[#707070]">Category</label>
              <select
                id="sim-cat"
                value={simCategory}
                onChange={(e) => setSimCategory(e.target.value as BillCategory)}
                className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] bg-white px-2.5 py-2 text-[14px] focus:border-[#0071e3] focus:outline-none"
              >
                <option value="consultation">Consultation</option>
                <option value="pharmacy">Pharmacy</option>
                <option value="lab">Lab test</option>
                <option value="imaging">Imaging / MRI</option>
                <option value="room">Room rent</option>
                <option value="procedure">Procedure</option>
                <option value="wellness">Wellness / vitamin</option>
                <option value="administrative">Admin fee</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="sim-enc" className="block text-[12px] font-medium text-[#707070]">Visit type</label>
              <select
                id="sim-enc"
                value={simEncounter}
                onChange={(e) => setSimEncounter(e.target.value as EncounterType)}
                className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] bg-white px-2.5 py-2 text-[14px] focus:border-[#0071e3] focus:outline-none"
              >
                <option value="opd">OPD</option>
                <option value="imaging">Imaging</option>
                <option value="lab">Lab</option>
                <option value="pharmacy">Pharmacy</option>
                <option value="ipd">IPD / Inpatient</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="sim-amt" className="block text-[12px] font-medium text-[#707070]">Amount ({state.policy.currency})</label>
              <input
                id="sim-amt"
                type="number"
                value={simAmount}
                onChange={(e) => setSimAmount(e.target.value)}
                className="mt-1.5 w-full rounded-[12px] border border-[#d6d6d6] px-3 py-2 text-[14px] tabular-nums focus:border-[#0071e3] focus:outline-none"
              />
            </div>
            <div className="flex items-end pb-2 sm:col-span-2">
              <label className="flex items-center gap-2 text-[13px] text-[#1d1d1f]">
                <input
                  type="checkbox"
                  checked={simPreAuth}
                  onChange={(e) => setSimPreAuth(e.target.checked)}
                  className="h-4 w-4 rounded accent-[#0071e3]"
                />
                Have pre-auth
              </label>
            </div>
          </div>

          <div className="flex flex-col gap-4 rounded-[28px] bg-[#f5f5f7] p-7 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className={`text-[17px] font-semibold ${simResult.staysInsidePolicy ? 'text-[#15803d]' : 'text-[#1d1d1f]'}`}>
                {simResult.staysInsidePolicy
                  ? 'Inside your policy limits'
                  : simResult.risks[0]?.title || 'Partly outside your policy limits'}
              </p>
              <p className="mt-1 text-[14px] text-[#707070]">
                {simResult.risks[0]?.detail || 'Plan covers this expense according to your active copay and remaining cap.'}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-8 tabular-nums">
              <div>
                <span className="block text-[12px] text-[#707070]">Policy pays</span>
                <span className="text-[24px] font-semibold text-[#15803d]">{formatMoney(simResult.policyPays, state.policy.currency)}</span>
              </div>
              <div>
                <span className="block text-[12px] text-[#707070]">Your share</span>
                <span className="text-[24px] font-semibold text-[#1d1d1f]">{formatMoney(simResult.outOfPocketTotal, state.policy.currency)}</span>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
