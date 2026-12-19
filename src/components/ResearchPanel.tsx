import React from 'react';
import { ExternalLink, AlertCircle } from 'lucide-react';
import { sanitizePublicHref } from '../agent/render.ts';
import type { AgentRunRecord } from '../agent/types.ts';

interface ResearchPanelProps {
  run: AgentRunRecord;
}

export function ResearchPanel({ run }: ResearchPanelProps) {
  const selectedIds = new Set(run.selectedArticles.map((a) => a.id));

  return (
    <div className="space-y-4">
      {run.plan && (
        <section className="bg-white border border-slate-200 rounded-lg p-5">
          <h2 className="text-sm font-semibold text-slate-900">Research Plan</h2>
          <p className="text-xs text-slate-600 mt-1">
            Focus: <span className="font-medium text-slate-900">{run.plan.topicFocus}</span>
            <span aria-hidden="true"> &middot; </span>
            Audience: <span className="font-medium text-slate-900">{run.plan.targetAudience}</span>
            <span aria-hidden="true"> &middot; </span>
            Target: <span className="font-mono-tabular">{run.plan.targetArticleCount} articles</span>
          </p>
          <div className="mt-3 text-xs text-slate-700">
            <span className="font-semibold text-slate-900">Planned queries: </span>
            {run.plan.searchQueries.join(' · ')}
          </div>
        </section>
      )}

      {run.insufficientResearch && (
        <div
          role="status"
          className="bg-amber-50 border border-amber-200 rounded-lg p-4 flex items-start gap-2.5 text-xs text-amber-900"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
          <div>
            <span className="font-semibold">Insufficient research coverage: </span>
            Only {run.selectedArticles.length} verifiable article(s) met relevance criteria (target 5–7). No articles were fabricated.
          </div>
        </div>
      )}

      {run.providerErrors.length > 0 && (
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs text-slate-700">
          <div className="font-semibold text-slate-900 mb-1">Provider Notices</div>
          <ul className="list-disc pl-4 space-y-0.5">
            {run.providerErrors.map((err, i) => (
              <li key={i}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">
            Selected &amp; Discovered Articles
          </h2>
          <div className="text-xs text-slate-500 font-mono-tabular">
            {run.selectedArticles.length} selected &middot; {run.rawArticles.length} unique &middot; {run.duplicatesRemoved} duplicates removed
          </div>
        </div>

        {run.rawArticles.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">
            No external articles collected yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {(run.selectedArticles.length > 0 ? run.selectedArticles : run.rawArticles).map((article) => {
              const isSelected = selectedIds.has(article.id);
              const selectedObj = run.selectedArticles.find((s) => s.id === article.id);
              const safeUrl = sanitizePublicHref(article.url);

              return (
                <article key={article.id} className="p-4 sm:px-5 hover:bg-slate-50 transition-colors">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                        <span className={isSelected ? 'font-semibold text-emerald-700' : 'text-slate-600'}>
                          {isSelected ? 'Selected' : 'Candidate'}
                        </span>
                        <span aria-hidden="true">&middot;</span>
                        <span>{article.sourceName}</span>
                        <span aria-hidden="true">&middot;</span>
                        <span>{article.sourceProvider}</span>
                        {article.publishedAt && (
                          <>
                            <span aria-hidden="true">&middot;</span>
                            <span className="font-mono-tabular">{article.publishedAt}</span>
                          </>
                        )}
                        {selectedObj && (
                          <>
                            <span aria-hidden="true">&middot;</span>
                            <span className="font-mono-tabular">
                              Relevance {selectedObj.relevanceScore.toFixed(1)}/10
                            </span>
                          </>
                        )}
                      </div>

                      <h3 className="text-sm font-semibold text-slate-900 mt-1">
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:underline inline-flex items-center gap-1.5"
                        >
                          <span>{article.title}</span>
                          <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                        </a>
                      </h3>

                      <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                        {article.snippet}
                      </p>

                      {selectedObj?.selectionReason && (
                        <p className="text-xs text-slate-700 mt-1.5">
                          <span className="font-medium">Selection rationale:</span> {selectedObj.selectionReason}
                        </p>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
