// client/src/components/explorer/AskAiPanel.jsx
import React, { useEffect, useState } from 'react';
import { askRepository, askRepositoryStream } from '../../api/repositories';
import {
  askDemoRepository,
  askDemoRepositoryStream,
  getDemoSuggestedQuestions,
} from '../../api/demo';

const EXAMPLE_QUESTIONS = [
  'What is the main entry point of this repository?',
  'How are routes, controllers, or core modules structured?',
  'Where is error handling or validation implemented?',
];

function formatAskError(err) {
  if (!err?.response) {
    if (err?.code === 'ECONNABORTED') {
      return 'Request timed out while waiting for an answer. Please try again.';
    }
    return 'Network error while contacting the server. Please check your connection and try again.';
  }

  const { status, data } = err.response;
  const serverMsg = data?.error || data?.message;

  if (status === 400) {
    return serverMsg || 'Invalid question. Please enter a non-empty question up to 500 characters.';
  }
  if (status === 401) {
    return 'Authentication required. Please log in again to ask questions.';
  }
  if (status === 404) {
    return serverMsg || 'Repository not found.';
  }
  if (status === 409) {
    return serverMsg || 'RAG indexing is not ready yet for this repository.';
  }
  if (status === 429) {
    return serverMsg || 'Rate limit exceeded. Please wait a moment and try again.';
  }
  if (status >= 500) {
    return serverMsg || 'Server error while generating an answer. Please try again shortly.';
  }
  return serverMsg || `Request failed (HTTP ${status}).`;
}

function formatLineRange(startLine, endLine) {
  if (!startLine) return '';
  if (!endLine || endLine === startLine) return `L${startLine}`;
  return `L${startLine}-L${endLine}`;
}

const RAG_STATUS_BADGES = {
  completed: 'ct-status-badge ct-status-completed',
  running: 'ct-status-badge ct-status-running',
  queued: 'ct-status-badge ct-status-queued',
  failed: 'ct-status-badge ct-status-failed',
  skipped: 'ct-status-badge ct-status-skipped',
  cancelled: 'ct-status-badge ct-status-cancelled',
  none: 'ct-status-badge ct-status-none',
};

const AskAiPanel = ({
  repoId,
  repoName,
  demoMode = false,
  initialQuestion = '',
  suggestedQuestions = null,
  ragStatus = 'none',
  ragStage = null,
  ragErrorCode = null,
  ragRetryAfter = null,
  activeRagVersionId = null,
  pendingRagVersionId = null,
  ragIndexedAt = null,
  hasPublishedAnalysis = false,
  onReindexRag,
  ragReindexing = false,
  onNavigateToCitation,
}) => {
  const [question, setQuestion] = useState(initialQuestion || '');
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [demoChips, setDemoChips] = useState(null);

  useEffect(() => {
    if (initialQuestion) {
      setQuestion(initialQuestion);
    }
  }, [initialQuestion]);

  useEffect(() => {
    if (!demoMode || !repoId) {
      setDemoChips(null);
      return undefined;
    }
    const controller = new AbortController();
    async function loadSuggested() {
      try {
        const res = await getDemoSuggestedQuestions(repoId, controller.signal);
        if (Array.isArray(res?.questions) && res.questions.length > 0) {
          setDemoChips(res.questions);
        }
      } catch (_) {
        // Fall back gracefully to static chips if endpoint fails
      }
    }
    loadSuggested();
    return () => controller.abort();
  }, [demoMode, repoId]);

  const fallbackQuestions =
    Array.isArray(suggestedQuestions) && suggestedQuestions.length > 0
      ? suggestedQuestions
      : EXAMPLE_QUESTIONS;

  const chipItems =
    demoMode && Array.isArray(demoChips) && demoChips.length > 0
      ? demoChips
      : fallbackQuestions.map((q) => ({ question: q, preGenerated: false }));

  const trimmed = question.trim();
  const isTooLong = trimmed.length > 500;
  const ragReady = demoMode ? ragStatus === 'completed' : Boolean(activeRagVersionId);
  const canSubmit = ragReady && !loading && trimmed.length > 0 && !isTooLong;

  const submitQuestion = async (rawText) => {
    const text = (rawText ?? question).trim();
    if (!ragReady || !text || text.length > 500 || loading) return;

    const userMsg = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: text,
    };
    const streamId = `assistant-${Date.now()}`;

    setMessages((prev) => [...prev, userMsg, { id: streamId, role: 'assistant', content: '', citations: [], streaming: true }]);
    setQuestion('');
    setError('');
    setLoading(true);

    try {
      let data;
      const askStreamFn = demoMode ? askDemoRepositoryStream : askRepositoryStream;
      const askFn = demoMode ? askDemoRepository : askRepository;
      try {
        data = await askStreamFn(repoId, text, {
          onDelta: (delta) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === streamId ? { ...m, content: (m.content || '') + delta } : m))
            );
          },
        });
      } catch (streamErr) {
        if (streamErr?.response) throw streamErr;
        data = await askFn(repoId, text);
      }

      setMessages((prev) =>
        prev.map((m) =>
          m.id === streamId
            ? {
                ...m,
                content: data?.answer || m.content || '',
                citations: Array.isArray(data?.citations) ? data.citations : [],
                insufficientContext: Boolean(data?.insufficientContext),
                preGenerated: Boolean(data?.preGenerated),
                ragVersionId: data?.ragVersionId || null,
                streaming: false,
              }
            : m
        )
      );
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== streamId));
      setError(formatAskError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleChipClick = (chip) => {
    if (!ragReady || loading) return;
    if (chip.preGenerated && chip.answer) {
      const now = Date.now();
      setError('');
      setQuestion('');
      setMessages((prev) => [
        ...prev,
        { id: `user-${now}`, role: 'user', content: chip.question },
        {
          id: `assistant-${now + 1}`,
          role: 'assistant',
          content: chip.answer,
          citations: Array.isArray(chip.citations) ? chip.citations : [],
          insufficientContext: Boolean(chip.insufficientContext),
          preGenerated: true,
          streaming: false,
        },
      ]);
      return;
    }
    submitQuestion(chip.question);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    submitQuestion();
  };

  return (
    <div className="d-flex flex-column gap-3 h-100">
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2">
        <div>
          <div className="d-flex align-items-center gap-2">
            <h6 className="mb-0">Ask AI</h6>
            <span
              className={`badge ${RAG_STATUS_BADGES[ragStatus] || 'bg-secondary'}`}
              style={{ fontSize: '0.68rem' }}
            >
              RAG: {ragStatus || 'none'}
              {ragStatus === 'running' && ragStage ? ` (${ragStage === 'quota_wait' ? 'waiting for Gemini quota' : ragStage})` : ''}
            </span>
            {activeRagVersionId && (
              <span className="small ct-muted ct-mono">
                v:{activeRagVersionId.slice(0, 8)}
              </span>
            )}
          </div>
          <div className="small ct-muted">
            Ask natural-language questions about {repoName || 'this repository'}
            {ragIndexedAt ? ` · indexed ${new Date(ragIndexedAt).toLocaleString()}` : ''}
          </div>
        </div>
        <div className="d-flex align-items-center gap-2">
          {!demoMode &&
            hasPublishedAnalysis &&
            ragStatus !== 'queued' &&
            ragStatus !== 'running' &&
            !activeRagVersionId &&
            typeof onReindexRag === 'function' && (
              <button
                type="button"
                className="btn btn-sm btn-outline-info"
                disabled={ragReindexing}
                onClick={onReindexRag}
              >
                {ragReindexing ? 'Scheduling...' : ragStatus === 'failed' ? 'Retry AI Index' : 'Build AI Index'}
              </button>
            )}
          {messages.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary"
              disabled={loading}
              onClick={() => {
                setMessages([]);
                setError('');
              }}
            >
              Clear Chat
            </button>
          )}
        </div>
      </div>

      {!ragReady && (
        <div className="ct-neutral-alert ct-stage-notice small mb-0">
          {ragStatus === 'queued'
            ? `RAG job is queued and waiting for the background worker${
                pendingRagVersionId ? ` (${pendingRagVersionId.slice(0, 8)})` : ''
              }.`
            : ragStatus === 'running'
              ? ragStage === 'quota_wait'
                ? 'RAG indexing is waiting for the Gemini free-tier token quota window to recover...'
                : `RAG indexing is running (stage: ${ragStage || 'processing'})${
                    pendingRagVersionId ? ` (${pendingRagVersionId.slice(0, 8)})` : ''
                  }. Ask AI will be ready once embeddings finish.`
              : ragStatus === 'failed'
                ? ragErrorCode === 'EMBEDDING_DAILY_QUOTA'
                  ? `Daily embedding quota reached (${ragErrorCode}).${
                      ragRetryAfter ? ` Retry after ${new Date(ragRetryAfter).toLocaleString()}.` : ' Please retry after quota resets.'
                    }`
                  : `RAG indexing failed${ragErrorCode ? ` (${ragErrorCode})` : ''}. No published RAG version is available yet.`
                : ragStatus === 'skipped'
                  ? 'RAG indexing was skipped because Gemini or Qdrant is not configured.'
                  : 'RAG indexing has not been published for this repository yet.'}
        </div>
      )}

      <div className="d-flex flex-column gap-2 flex-grow-1">
        {messages.length === 0 && !loading && (
          <div className="ct-surface p-3">
            <div className="small fw-semibold mb-2">
              Example questions
            </div>
            <p className="small ct-muted mb-2">
              Answers are grounded in indexed repository code and include clickable file citations.
            </p>
            <div className="d-flex flex-column gap-2">
              {chipItems.map((chip) => (
                <button
                  key={chip.question}
                  type="button"
                  className="btn btn-sm ct-ask-chip d-flex justify-content-between align-items-center gap-2"
                  disabled={!ragReady || loading}
                  onClick={() => handleChipClick(chip)}
                >
                  <span>{chip.question}</span>
                  {demoMode && (
                    <span
                      className={`badge ${chip.preGenerated ? 'ct-instant-badge' : 'ct-live-badge'}`}
                      style={{ fontSize: '0.65rem', flexShrink: 0 }}
                    >
                      {chip.preGenerated ? 'Instant' : 'Live'}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`ct-ask-message p-3 ${
              msg.role === 'user' ? 'ct-ask-message-user' : 'ct-ask-message-assistant'
            }`}
          >
            <div className="d-flex justify-content-between align-items-center mb-1 gap-2">
              <div className="d-flex align-items-center gap-2">
                <span
                  className={`small fw-semibold ${
                    msg.role === 'user' ? 'ct-ask-user-label' : 'ct-ask-assistant-label'
                  }`}
                >
                  {msg.role === 'user' ? 'You' : 'Codetrek AI'}
                </span>
                {msg.role === 'assistant' && msg.preGenerated && (
                  <span className="badge ct-neutral-badge" style={{ fontSize: '0.66rem' }}>
                    Pre-generated answer (reviewed)
                  </span>
                )}
              </div>
              {msg.role === 'assistant' && msg.insufficientContext && (
                <span className="badge ct-neutral-badge" style={{ fontSize: '0.68rem' }}>
                  Limited context
                </span>
              )}
            </div>

            <div className={`ct-ask-message-body small ${msg.streaming ? 'ct-ask-streaming' : ''}`}>
              {msg.content}
            </div>

            {msg.role === 'assistant' && msg.citations && msg.citations.length > 0 && (
              <div className="mt-2 pt-2 border-top border-secondary border-opacity-25">
                <div className="small ct-muted mb-1">Sources</div>
                <div className="d-flex flex-wrap gap-1">
                  {msg.citations.map((cit, idx) => {
                    const lineRange = formatLineRange(cit.startLine, cit.endLine);
                    const label = `${cit.filePath}${lineRange ? `:${lineRange}` : ''}${
                      cit.symbolName ? ` (${cit.symbolName})` : ''
                    }`;
                    return (
                      <button
                        key={`${cit.filePath}-${cit.startLine}-${cit.endLine}-${idx}`}
                        type="button"
                        className="btn btn-sm ct-citation-link ct-mono py-0 px-2"
                        style={{ fontSize: '0.75rem' }}
                        onClick={() => onNavigateToCitation?.(cit)}
                        title={`Open ${cit.filePath} in File View`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="ct-surface p-3 d-flex align-items-center gap-2 small ct-muted">
            <div className="spinner-border spinner-border-sm text-info" role="status" />
            <span>Searching repository context and generating answer...</span>
          </div>
        )}
      </div>

      {error && (
        <div className="alert alert-danger py-2 px-3 small mb-0" role="alert">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="d-flex flex-column gap-1">
        <div className="input-group">
          <input
            type="text"
          className="form-control form-control-sm ct-workspace-input"
            placeholder={ragReady ? 'Ask a question about this repository...' : 'Ask AI is disabled until RAG indexing completes'}
            aria-label="Ask a question about this repository"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            disabled={!ragReady || loading}
          />
          <button
            type="submit"
            className="btn btn-sm btn-primary"
            disabled={!canSubmit}
          >
            {loading ? 'Sending...' : 'Send'}
          </button>
        </div>
        <div className="d-flex justify-content-between align-items-center small">
          <span className={isTooLong ? 'text-danger' : 'ct-muted'}>
            {isTooLong ? 'Question exceeds 500 characters.' : 'Press Enter or click Send.'}
          </span>
          <span className={isTooLong ? 'text-danger' : 'ct-muted'}>
            {trimmed.length}/500
          </span>
        </div>
      </form>
    </div>
  );
};

export default AskAiPanel;
