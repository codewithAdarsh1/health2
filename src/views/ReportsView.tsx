import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useHealth } from '../context/HealthContext';
import { SpeakButton } from '../components/SpeakButton';

export function ReportsView() {
  const { state, language, removeLabReport } = useHealth();
  const [filter, setFilter] = useState<'all' | 'flagged'>('all');

  const filteredLabs =
    filter === 'flagged'
      ? state.labReports.filter((r) => r.status !== 'normal')
      : state.labReports;

  const reportSummary =
    state.labReports.length === 0
      ? 'No lab report results saved yet.'
      : state.labReports
          .map((r) => `${r.testName}: ${r.value} ${r.unit}, status ${r.status}.`)
          .join(' ');

  return (
    <div className="bg-white">
      <section className="px-4 pb-5 pt-6 sm:px-6 sm:pb-7 sm:pt-9">
        <div className="mx-auto flex max-w-[1024px] flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-[28px] font-semibold leading-[1.1] tracking-[-0.015em] text-[#1d1d1f] sm:text-[40px]">
              {language === 'ne' ? 'ल्याब रिपोर्ट' : 'Lab reports.'}
            </h1>
            <p className="mt-1 text-[14px] text-[#707070]">
              {state.labReports.length} lab markers · {state.visits.length} visits
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SpeakButton id="reports-read-all" text={reportSummary} language={language} label="Read summary" />
          </div>
        </div>
      </section>

      <section className="bg-[#f5f5f7] px-4 py-6 sm:px-6 sm:py-10">
        <div className="mx-auto max-w-[1024px] space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[24px] font-semibold tracking-[-0.015em] text-[#1d1d1f]">Report card</h2>
            <div className="inline-flex rounded-full bg-[#e6e6e8]/80 p-1">
              <button
                type="button"
                onClick={() => setFilter('all')}
                className={`rounded-full px-4 py-1.5 text-[12px] font-medium transition-colors ${
                  filter === 'all' ? 'bg-white text-[#1d1d1f]' : 'text-[#707070] hover:text-[#1d1d1f]'
                }`}
              >
                All ({state.labReports.length})
              </button>
              <button
                type="button"
                onClick={() => setFilter('flagged')}
                className={`rounded-full px-4 py-1.5 text-[12px] font-medium transition-colors ${
                  filter === 'flagged' ? 'bg-white text-[#1d1d1f]' : 'text-[#707070] hover:text-[#1d1d1f]'
                }`}
              >
                Outside range ({state.labReports.filter((r) => r.status !== 'normal').length})
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-[28px] bg-white">
            <table className="w-full min-w-[640px] text-left text-[15px]">
              <thead>
                <tr className="border-b border-[#e6e6e8] text-[12px] text-[#707070]">
                  <th className="px-7 py-4 font-medium">Test</th>
                  <th className="px-4 py-4 font-medium">Result</th>
                  <th className="px-4 py-4 font-medium">Reference range</th>
                  <th className="px-4 py-4 font-medium">Status</th>
                  <th className="px-4 py-4 font-medium">Date</th>
                  <th className="px-7 py-4 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e6e6e8]">
                {filteredLabs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-7 py-12 text-center text-[15px] text-[#707070]">
                      No matching lab values. Upload a lab PDF or image to populate your report card automatically.
                    </td>
                  </tr>
                ) : (
                  filteredLabs.map((r) => (
                    <tr key={r.id}>
                      <td className="px-7 py-4">
                        <p className="font-semibold text-[#1d1d1f]">{r.testName}</p>
                        <p className="text-[13px] text-[#707070]">
                          {r.panelName}
                          {r.note ? ` · ${r.note}` : ''}
                        </p>
                      </td>
                      <td className="px-4 py-4 text-[15px] font-medium tabular-nums text-[#1d1d1f]">
                        {r.value} <span className="text-[13px] font-normal text-[#707070]">{r.unit}</span>
                      </td>
                      <td className="px-4 py-4 text-[14px] tabular-nums text-[#707070]">{r.referenceRange}</td>
                      <td className="px-4 py-4">
                        <span
                          className={`text-[12px] font-semibold ${
                            r.status === 'normal'
                              ? 'text-[#15803d]'
                              : r.status === 'critical'
                                ? 'text-[#b64400]'
                                : 'text-[#1d1d1f]'
                          }`}
                        >
                          {r.status.charAt(0).toUpperCase() + r.status.slice(1)}
                        </span>
                      </td>
                      <td className="px-4 py-4 text-[13px] tabular-nums text-[#707070]">{r.reportDate}</td>
                      <td className="px-7 py-4 text-right">
                        <button
                          type="button"
                          onClick={() => removeLabReport(r.id)}
                          aria-label={`Remove ${r.testName}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#707070] hover:bg-[#f5f5f7] hover:text-[#1d1d1f]"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="bg-white px-4 py-14 sm:px-6 sm:py-20">
        <div className="mx-auto max-w-[1024px] space-y-6">
          <h2 className="text-[28px] font-semibold tracking-[-0.015em] text-[#1d1d1f]">Doctor visit notes</h2>
          {state.visits.length === 0 ? (
            <p className="text-[15px] text-[#707070]">No visits logged yet.</p>
          ) : (
            <div className="divide-y divide-[#e6e6e8] border-y border-[#d6d6d6]">
              {state.visits.map((v) => (
                <article key={v.id} className="space-y-3 py-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="text-[19px] font-semibold tracking-[-0.01em] text-[#1d1d1f]">{v.diagnosis}</h3>
                      <p className="mt-1 text-[13px] text-[#707070]">
                        {v.doctorName} · {v.clinicName} · {v.visitDate}
                        {v.followUpDate ? ` · Follow-up ${v.followUpDate}` : ''}
                      </p>
                    </div>
                    <SpeakButton
                      id={`visit-${v.id}`}
                      text={`${v.diagnosis}. Advice from ${v.doctorName}: ${v.advice.join(' ')}`}
                      language={language}
                      compact
                    />
                  </div>
                  {v.advice.length > 0 && (
                    <ul className="list-disc space-y-1.5 pl-5 text-[15px] leading-[1.47] tracking-[-0.22px] text-[#707070]">
                      {v.advice.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
