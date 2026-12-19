import React from 'react';
import { Check, AlertTriangle } from 'lucide-react';
import type { AgentRunRecord } from '../agent/types.ts';

interface CritiquePanelProps {
  run: AgentRunRecord;
}

export function CritiquePanel({ run }: CritiquePanelProps) {
  if (run.critiqueHistory.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-600">
        Self-review critique will appear once the newsletter draft is evaluated.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {run.humanFeedbackHistory.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-lg p-5">
          <h2 className="text-sm font-semibold text-slate-900 mb-2">
            Human Editor Feedback Applied
          </h2>
          <ul className="list-disc pl-5 space-y-1 text-xs text-slate-700">
            {run.humanFeedbackHistory.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </section>
      )}

      {run.critiqueHistory.map((critique, idx) => (
        <section
          key={idx}
          className="bg-white border border-slate-200 rounded-lg overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              {critique.passed ? (
                <Check className="w-4 h-4 text-emerald-700" aria-hidden="true" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-700" aria-hidden="true" />
              )}
              <span>
                Review Pass #{critique.revisionNumber + 1}
              </span>
            </div>
            <div className="text-xs text-slate-600 flex items-center gap-2">
              <span className={critique.passed ? 'font-semibold text-emerald-700' : 'font-semibold text-amber-700'}>
                {critique.passed ? 'Passed' : 'Revision Requested'}
              </span>
              <span aria-hidden="true">&middot;</span>
              <span className="font-mono-tabular">
                Score {critique.overallScore.toFixed(1)} / 10
              </span>
            </div>
          </div>

          <div className="p-5 space-y-4">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-4 font-semibold">Evaluation Dimension</th>
                    <th className="py-2 px-4 font-semibold text-right">Score</th>
                    <th className="py-2 pl-4 font-semibold">Editorial Assessment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {critique.dimensions.map((dim) => (
                    <tr key={dim.name}>
                      <td className="py-2.5 pr-4 font-medium text-slate-900 whitespace-nowrap">
                        {dim.name}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono-tabular text-slate-700">
                        {dim.score.toFixed(1)}
                      </td>
                      <td className="py-2.5 pl-4 text-slate-600 leading-relaxed">
                        {dim.feedback}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {critique.issues.length > 0 && (
              <div className="pt-3 border-t border-slate-100">
                <div className="text-xs font-semibold text-slate-900 mb-1.5">
                  Identified Weaknesses
                </div>
                <ul className="list-disc pl-5 space-y-1 text-xs text-slate-700">
                  {critique.issues.map((issue, i) => (
                    <li key={i}>{issue}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="pt-3 border-t border-slate-100 text-xs text-slate-700">
              <span className="font-semibold text-slate-900">Revision Action: </span>
              {critique.revisionInstructions}
            </div>
          </div>
        </section>
      ))}
    </div>
  );
}
