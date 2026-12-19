import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import type { AgentRunRecord, ExecutionMode } from './agent/types.ts';
import { CritiquePanel } from './components/CritiquePanel.tsx';
import { GoalComposer } from './components/GoalComposer.tsx';
import { HitlApprovalBar } from './components/HitlApprovalBar.tsx';
import { NewsletterPreview } from './components/NewsletterPreview.tsx';
import { PipelineTracker } from './components/PipelineTracker.tsx';
import { ResearchPanel } from './components/ResearchPanel.tsx';
import { SidebarHistory } from './components/SidebarHistory.tsx';
import { TopBar, type WorkspaceTab } from './components/TopBar.tsx';
import { TracePanel } from './components/TracePanel.tsx';

const DEFAULT_GOAL =
  'Create a weekly newsletter on latest AI agent news and send it to our subscribers.';

export default function App() {
  const [runs, setRuns] = useState<AgentRunRecord[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [goal, setGoal] = useState(DEFAULT_GOAL);
  const [mode, setMode] = useState<ExecutionMode>('autonomous');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('newsletter');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResuming, setIsResuming] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);

  const upsertRun = useCallback((record: AgentRunRecord) => {
    setRuns((prev) => {
      const exists = prev.some((r) => r.runId === record.runId);
      const next = exists
        ? prev.map((r) => (r.runId === record.runId ? record : r))
        : [record, ...prev];
      return next.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    });
  }, []);

  const fetchRuns = useCallback(async () => {
    try {
      const res = await fetch('/api/runs');
      if (!res.ok) return;
      const data = (await res.json()) as { runs: AgentRunRecord[] };
      setRuns(data.runs);
      setActiveRunId((current) => current ?? data.runs[0]?.runId ?? null);
    } catch {
      // Ignore transient initial fetch failure
    }
  }, []);

  useEffect(() => {
    void fetchRuns();
  }, [fetchRuns]);

  const activeRun = runs.find((r) => r.runId === activeRunId) ?? null;

  // Subscribe to SSE stream whenever the active run is currently running
  useEffect(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }

    if (!activeRunId || !activeRun || activeRun.status !== 'running') {
      return;
    }

    const source = new EventSource(`/api/runs/${encodeURIComponent(activeRunId)}/stream`);
    eventSourceRef.current = source;

    source.onmessage = (event) => {
      try {
        const updated = JSON.parse(event.data) as AgentRunRecord;
        upsertRun(updated);
        if (updated.status !== 'running') {
          source.close();
          eventSourceRef.current = null;
        }
      } catch {
        // Ignore malformed SSE frame
      }
    };

    source.onerror = () => {
      source.close();
      eventSourceRef.current = null;
    };

    return () => {
      source.close();
      eventSourceRef.current = null;
    };
  }, [activeRunId, activeRun?.status, upsertRun]);

  // Lightweight fallback poll while activeRun is running in case SSE drops
  useEffect(() => {
    if (!activeRunId || !activeRun || activeRun.status !== 'running') {
      return;
    }
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/runs/${encodeURIComponent(activeRunId)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { run: AgentRunRecord };
        upsertRun(data.run);
      } catch {
        // Ignore polling retry
      }
    }, 2000);

    return () => clearInterval(interval);
  }, [activeRunId, activeRun?.status, upsertRun]);

  const handleStartRun = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = goal.trim();
    if (trimmed.length < 5) {
      setValidationError('Enter a clear newsletter goal of at least 5 characters.');
      return;
    }

    setValidationError(null);
    setApiError(null);
    setIsSubmitting(true);

    try {
      const res = await fetch('/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal: trimmed, mode }),
      });
      const data = (await res.json()) as { run?: AgentRunRecord; error?: string };
      if (!res.ok || !data.run) {
        setApiError(data.error ?? 'Failed to start newsletter workflow.');
        return;
      }
      upsertRun(data.run);
      setActiveRunId(data.run.runId);
      setActiveTab('newsletter');
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Network error starting workflow.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleApprove = async () => {
    if (!activeRun) return;
    setApiError(null);
    setIsResuming(true);
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(activeRun.runId)}/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approve' }),
      });
      const data = (await res.json()) as { run?: AgentRunRecord; error?: string };
      if (!res.ok || !data.run) {
        setApiError(data.error ?? 'Failed to approve newsletter.');
        return;
      }
      upsertRun(data.run);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Network error approving run.');
    } finally {
      setIsResuming(false);
    }
  };

  const handleRequestChanges = async (feedback: string) => {
    if (!activeRun) return;
    setApiError(null);
    setIsResuming(true);
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(activeRun.runId)}/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'revise', feedback }),
      });
      const data = (await res.json()) as { run?: AgentRunRecord; error?: string };
      if (!res.ok || !data.run) {
        setApiError(data.error ?? 'Failed to submit change request.');
        return;
      }
      upsertRun(data.run);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Network error submitting revision.');
    } finally {
      setIsResuming(false);
    }
  };

  const handleDeleteRun = async (runId: string) => {
    setApiError(null);
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(runId)}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setApiError(data.error ?? 'Failed to delete dispatch.');
        return;
      }
      setRuns((prev) => {
        const remaining = prev.filter((r) => r.runId !== runId);
        setActiveRunId((curr) => (curr === runId ? (remaining[0]?.runId ?? null) : curr));
        return remaining;
      });
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Network error deleting dispatch.');
    }
  };

  const handleNewDispatch = () => {
    setActiveRunId(null);
    setValidationError(null);
    setApiError(null);
    setActiveTab('newsletter');
    const el = document.getElementById('goal-input');
    el?.focus();
  };

  const tabs: Array<{ id: WorkspaceTab; label: string; count?: number }> = [
    { id: 'newsletter', label: 'Newsletter Preview' },
    {
      id: 'research',
      label: 'Research Sources',
      count: activeRun?.selectedArticles.length || activeRun?.rawArticles.length || undefined,
    },
    {
      id: 'critique',
      label: 'Self-Review Critique',
      count: activeRun?.critiqueHistory.length || undefined,
    },
    {
      id: 'trace',
      label: 'Execution Trace',
      count: activeRun?.trace.length || undefined,
    },
  ];

  return (
    <div id="top" className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onNewDispatch={handleNewDispatch}
      />

      <div className="flex-1 flex flex-col lg:flex-row">
        <SidebarHistory
          runs={runs}
          activeRunId={activeRunId}
          onSelectRun={(id) => {
            setActiveRunId(id);
            setApiError(null);
          }}
          onDeleteRun={handleDeleteRun}
        />

        <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 max-w-6xl space-y-5">
          <GoalComposer
            goal={goal}
            mode={mode}
            isSubmitting={isSubmitting}
            validationError={validationError}
            onGoalChange={(val) => {
              setGoal(val);
              if (validationError) setValidationError(null);
            }}
            onModeChange={setMode}
            onSubmit={handleStartRun}
          />

          {apiError && (
            <div
              role="alert"
              className="bg-red-50 border border-red-200 rounded-lg p-4 flex items-start justify-between gap-3 text-xs text-red-900"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
                <div>
                  <span className="font-semibold">Error: </span>
                  {apiError}
                </div>
              </div>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setApiError(null)}
                className="p-0.5 rounded text-red-700 hover:bg-red-100 shrink-0"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {activeRun ? (
            <>
              <PipelineTracker run={activeRun} />

              {activeRun.status === 'failed' && activeRun.error && (
                <div
                  role="alert"
                  className="bg-red-50 border border-red-200 rounded-lg p-4 flex items-start gap-2.5 text-xs text-red-900"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
                  <div>
                    <div className="font-semibold">Workflow Failed</div>
                    <div className="mt-0.5">{activeRun.error}</div>
                  </div>
                </div>
              )}

              {activeRun.status === 'awaiting_approval' && (
                <HitlApprovalBar
                  key={activeRun.runId}
                  isSubmitting={isResuming}
                  onApprove={handleApprove}
                  onRequestChanges={handleRequestChanges}
                />
              )}

              <div className="space-y-4">
                <div
                  role="tablist"
                  aria-label="Inspect agent outputs"
                  className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-md overflow-x-auto"
                >
                  {tabs.map((tab) => {
                    const selected = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        onClick={() => setActiveTab(tab.id)}
                        className={`px-3.5 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 ${
                          selected
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {tab.label}
                        {typeof tab.count === 'number' && (
                          <span className="ml-1.5 font-mono-tabular text-slate-500">
                            ({tab.count})
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {activeTab === 'newsletter' && <NewsletterPreview run={activeRun} />}
                {activeTab === 'research' && <ResearchPanel run={activeRun} />}
                {activeTab === 'critique' && <CritiquePanel run={activeRun} />}
                {activeTab === 'trace' && <TracePanel run={activeRun} />}
              </div>
            </>
          ) : (
            <section className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-2">
              <h2 className="text-sm font-semibold text-slate-900">
                Ready for a New Newsletter Dispatch
              </h2>
              <p className="text-xs text-slate-600 max-w-xl mx-auto leading-relaxed">
                Enter an editorial goal above and select Fully Autonomous or Human-in-the-Loop mode. The LangGraph agent will execute planning, multi-provider web research, deduplication, drafting, self-critique, and simulated file delivery.
              </p>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
