import React from 'react';
import type { AgentRunRecord } from '../agent/types.ts';

interface TracePanelProps {
  run: AgentRunRecord;
}

function formatTraceTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function TracePanel({ run }: TracePanelProps) {
  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">
          LangGraph Execution Trace
        </h2>
        <span className="text-xs font-mono-tabular text-slate-500">
          Thread {run.threadId}
        </span>
      </div>

      {run.trace.length === 0 ? (
        <div className="p-6 text-xs text-slate-500">No execution events recorded yet.</div>
      ) : (
        <ol className="divide-y divide-slate-100">
          {run.trace.map((evt) => {
            const statusColor =
              evt.status === 'success'
                ? 'text-emerald-700'
                : evt.status === 'warning'
                  ? 'text-amber-700'
                  : evt.status === 'error'
                    ? 'text-red-700'
                    : 'text-slate-600';

            return (
              <li key={evt.id} className="px-5 py-3.5 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-slate-500">
                  <span className="font-mono-tabular">{formatTraceTime(evt.timestamp)}</span>
                  <span aria-hidden="true">&middot;</span>
                  <span className={`font-semibold uppercase tracking-wide text-[11px] ${statusColor}`}>
                    {evt.stage.replace('_', ' ')}
                  </span>
                  {evt.toolName && (
                    <>
                      <span aria-hidden="true">&middot;</span>
                      <span className="font-mono-tabular text-slate-700">{evt.toolName}</span>
                    </>
                  )}
                </div>
                <div className="mt-1 text-sm text-slate-900 leading-snug">{evt.message}</div>
                {evt.detail && (
                  <div className="mt-1 text-xs font-mono-tabular text-slate-600 break-words">
                    {evt.detail}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
