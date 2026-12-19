import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Trash2 } from 'lucide-react';
import type { AgentRunRecord } from '../agent/types.ts';

interface SidebarHistoryProps {
  runs: AgentRunRecord[];
  activeRunId: string | null;
  onSelectRun: (runId: string) => void;
  onDeleteRun: (runId: string) => Promise<void>;
}

function formatStatusLabel(status: AgentRunRecord['status']): string {
  switch (status) {
    case 'running':
      return 'Running';
    case 'awaiting_approval':
      return 'Awaiting Approval';
    case 'completed':
      return 'Delivered';
    case 'failed':
      return 'Failed';
  }
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function SidebarHistory({
  runs,
  activeRunId,
  onSelectRun,
  onDeleteRun,
}: SidebarHistoryProps) {
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  return (
    <aside
      aria-label="Recent dispatches"
      className="w-full lg:w-[272px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 bg-white"
    >
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-semibold text-slate-700">Dispatch History</h2>
          <span className="text-xs font-mono-tabular text-slate-500">({runs.length})</span>
        </div>
        <button
          type="button"
          aria-expanded={mobileExpanded}
          onClick={() => setMobileExpanded((v) => !v)}
          className="lg:hidden inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900"
        >
          <span>{mobileExpanded ? 'Hide' : 'Show'}</span>
          {mobileExpanded ? (
            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      <div className={`${mobileExpanded ? 'block' : 'hidden'} lg:block`}>
        {runs.length === 0 ? (
          <div className="p-4 text-xs text-slate-500 leading-relaxed">
            No dispatches executed yet. Enter a goal to launch the LangGraph newsletter workflow.
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 max-h-60 lg:max-h-[calc(100vh-112px)] overflow-y-auto">
            {runs.map((run) => {
              const isSelected = run.runId === activeRunId;
              const isConfirming = confirmDeleteId === run.runId;
              const statusTone =
                run.status === 'completed'
                  ? 'text-emerald-700'
                  : run.status === 'awaiting_approval'
                    ? 'text-amber-700'
                    : run.status === 'failed'
                      ? 'text-red-700'
                      : 'text-slate-700';

              return (
                <li
                  key={run.runId}
                  className={`group relative transition-colors ${
                    isSelected ? 'bg-slate-100' : 'hover:bg-slate-50'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectRun(run.runId);
                      setConfirmDeleteId(null);
                      setMobileExpanded(false);
                    }}
                    className="w-full text-left pl-4 pr-10 py-3 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-slate-900"
                  >
                    <div className="text-sm font-medium text-slate-900 line-clamp-2 leading-snug">
                      {run.goal}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500">
                      <span className={`font-medium ${statusTone}`}>
                        {formatStatusLabel(run.status)}
                      </span>
                      <span aria-hidden="true">&middot;</span>
                      <span>{run.mode === 'hitl' ? 'HITL' : 'Autonomous'}</span>
                      <span aria-hidden="true">&middot;</span>
                      <span className="font-mono-tabular">{formatTime(run.createdAt)}</span>
                    </div>
                  </button>

                  {run.status !== 'running' && !isConfirming && (
                    <button
                      type="button"
                      aria-label={`Delete dispatch ${run.runId}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteId(run.runId);
                      }}
                      className="absolute right-2 top-3 p-1.5 rounded text-slate-400 hover:text-red-700 hover:bg-red-50 opacity-70 lg:opacity-0 lg:group-hover:opacity-100 focus:opacity-100 transition-opacity"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}

                  {isConfirming && (
                    <div className="px-4 pb-3 flex items-center justify-end gap-2 text-xs">
                      <span className="text-slate-600 mr-auto">Remove dispatch?</span>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2 py-1 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={deletingId === run.runId}
                        onClick={async () => {
                          setDeletingId(run.runId);
                          try {
                            await onDeleteRun(run.runId);
                          } finally {
                            setDeletingId(null);
                            setConfirmDeleteId(null);
                          }
                        }}
                        className="px-2 py-1 rounded bg-red-700 text-white hover:bg-red-800 disabled:opacity-60"
                      >
                        {deletingId === run.runId ? 'Removing...' : 'Delete'}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
