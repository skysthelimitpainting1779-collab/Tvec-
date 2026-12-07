import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileSpreadsheet, FileText, Upload, X } from 'lucide-react';
import {
  BLANK_CSV_TEMPLATE,
  detectCsvColumns,
  parseCsvMatrix,
  threadAndNeedleFromMatrix,
  type CsvColumnMapping,
} from '../pipeline/csvParser';
import { parseRawThreadText } from '../pipeline/parser';
import type { ThreadDataset } from '../pipeline/types';

interface ImportThreadModalProps {
  isOpen: boolean;
  initialMode?: 'csv' | 'transcript';
  onClose: () => void;
  onImportDatasets: (datasets: ThreadDataset[], autoIngestFirst?: boolean) => void;
}

type ImportMode = 'csv' | 'transcript';

export const ImportThreadModal: React.FC<ImportThreadModalProps> = ({
  isOpen,
  initialMode = 'csv',
  onClose,
  onImportDatasets,
}) => {
  const [mode, setMode] = useState<ImportMode>(initialMode);
  const [title, setTitle] = useState('');
  const [domain, setDomain] = useState('');
  const [autoIngestFirst, setAutoIngestFirst] = useState(true);

  // CSV state
  const [csvText, setCsvText] = useState('');
  const [csvFileName, setCsvFileName] = useState<string | null>(null);
  const [threadingMode, setThreadingMode] = useState<'split_threads' | 'weave_single'>(
    'split_threads'
  );
  const [mappingOverrides, setMappingOverrides] = useState<Partial<CsvColumnMapping>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Raw transcript state
  const [rawText, setRawText] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setError(null);
    }
  }, [isOpen, initialMode]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const csvMatrix = useMemo(() => parseCsvMatrix(csvText), [csvText]);
  const detectedMapping = useMemo(
    () => detectCsvColumns(csvMatrix.headers, csvMatrix.rows),
    [csvMatrix]
  );
  const effectiveMapping = useMemo<CsvColumnMapping>(
    () => ({ ...detectedMapping, ...mappingOverrides }),
    [detectedMapping, mappingOverrides]
  );

  const threadedCsvDatasets = useMemo(() => {
    if (csvMatrix.headers.length === 0 || csvMatrix.rows.length === 0) return [];
    return threadAndNeedleFromMatrix(csvMatrix.headers, csvMatrix.rows, mappingOverrides, {
      baseTitle: title.trim() || csvFileName?.replace(/\.csv$/i, '') || 'Uploaded CSV',
      domain: domain.trim() || 'General',
      mode: threadingMode,
    });
  }, [csvMatrix, mappingOverrides, title, csvFileName, domain, threadingMode]);

  const parsedTranscriptPreview = useMemo(() => {
    if (!rawText.trim()) return [];
    return parseRawThreadText(rawText, `thread-${Date.now()}`);
  }, [rawText]);

  if (!isOpen) return null;

  const handleDownloadBlankTemplate = () => {
    const blob = new Blob([BLANK_CSV_TEMPLATE], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'messages-template.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setCsvFileName(file.name);
    if (!title.trim()) {
      setTitle(file.name.replace(/\.csv$/i, '').replace(/[-_]+/g, ' '));
    }
    const content = await file.text();
    setCsvText(content);
    setMappingOverrides({});
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFileSelected(file);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'csv') {
      if (threadedCsvDatasets.length === 0) {
        setError(
          'Upload a .csv file (or paste CSV rows below) with at least one message column.'
        );
        return;
      }
      onImportDatasets(threadedCsvDatasets, autoIngestFirst);
      setCsvText('');
      setCsvFileName(null);
      setTitle('');
      setDomain('');
      setError(null);
      onClose();
      return;
    }

    const cleanTitle = title.trim() || 'Message Thread';
    const messages = parseRawThreadText(rawText, `thread-${Date.now()}`);
    if (messages.length === 0) {
      setError('Paste at least one message line or JSON message array to load.');
      return;
    }

    onImportDatasets(
      [
        {
          id: `thread-${Date.now()}`,
          title: cleanTitle,
          domain: domain.trim() || 'General',
          description: `Loaded ${messages.length} sequential messages.`,
          messages,
        },
      ],
      autoIngestFirst
    );
    setRawText('');
    setTitle('');
    setDomain('');
    setError(null);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-modal-title"
      className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-3xl max-h-[90vh] bg-white border border-slate-200 rounded-lg shadow-xl flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 id="import-modal-title" className="font-display text-base font-bold text-slate-900">
              Add Messages (CSV or Text)
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Upload your own spreadsheet export or paste any chat log. Columns and timestamps are matched automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close import dialog"
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="px-5 pt-3 pb-2 border-b border-slate-200 bg-slate-50 flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setMode('csv');
              setError(null);
            }}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md inline-flex items-center gap-2 transition-colors ${
              mode === 'csv'
                ? 'bg-white text-blue-700 border border-slate-200 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Upload CSV File</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('transcript');
              setError(null);
            }}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md inline-flex items-center gap-2 transition-colors ${
              mode === 'transcript'
                ? 'bg-white text-blue-700 border border-slate-200 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Paste Text or JSON</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {mode === 'csv' ? (
              <>
                {/* CSV Dropzone */}
                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={handleDrop}
                  className="border-2 border-dashed border-slate-300 hover:border-blue-500 rounded-lg p-3.5 bg-slate-50/70 transition-colors flex flex-col sm:flex-row items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-md bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0 text-blue-600">
                      <Upload className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 truncate">
                        {csvFileName ? csvFileName : 'Drop a .csv file here or browse'}
                      </div>
                      <div className="text-xs text-slate-500">
                        Works with any CSV containing a message column (and optional sender, time, or thread columns).
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv,text/csv"
                      aria-label="Upload CSV file"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        void handleFileSelected(file);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md whitespace-nowrap"
                    >
                      Choose CSV File
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadBlankTemplate}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Blank Template</span>
                    </button>
                  </div>
                </div>

                {/* Optional CSV Thread Label */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="csv-title-input" className="block text-xs font-semibold text-slate-700 mb-1">
                      Thread Title (optional)
                    </label>
                    <input
                      id="csv-title-input"
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder={csvFileName?.replace(/\.csv$/i, '') || 'Auto-named from file or Thread ID'}
                      className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="csv-domain-input" className="block text-xs font-semibold text-slate-700 mb-1">
                      Topic / Category (optional)
                    </label>
                    <input
                      id="csv-domain-input"
                      type="text"
                      value={domain}
                      onChange={(e) => setDomain(e.target.value)}
                      placeholder="e.g. Support Tickets, Incidents"
                      className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                    />
                  </div>
                </div>

                {/* Paste/Edit CSV Text */}
                <div>
                  <label htmlFor="csv-raw-input" className="block text-xs font-semibold text-slate-700 mb-1">
                    Or paste CSV rows directly
                  </label>
                  <textarea
                    id="csv-raw-input"
                    rows={4}
                    value={csvText}
                    onChange={(e) => {
                      setCsvText(e.target.value);
                      setMappingOverrides({});
                      if (error) setError(null);
                    }}
                    placeholder="timestamp,sender,thread_id,reply_to,text"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-blue-600 leading-relaxed"
                  />
                </div>

                {/* Column Mapping & Threading Options */}
                {csvMatrix.headers.length > 0 && (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900">
                        Matched Columns (adjust if needed)
                      </span>
                      <div className="flex items-center gap-1 p-0.5 bg-slate-200/80 rounded">
                        <button
                          type="button"
                          onClick={() => setThreadingMode('split_threads')}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                            threadingMode === 'split_threads'
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Split by Thread ID
                        </button>
                        <button
                          type="button"
                          onClick={() => setThreadingMode('weave_single')}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                            threadingMode === 'weave_single'
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Keep as One Thread
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      {(
                        [
                          { key: 'text', label: 'Message Text *' },
                          { key: 'sender', label: 'Sender' },
                          { key: 'timestamp', label: 'Timestamp' },
                          { key: 'threadId', label: 'Thread / Channel' },
                          { key: 'messageId', label: 'Message ID' },
                          { key: 'replyTo', label: 'Reply-To Parent' },
                        ] as const
                      ).map(({ key, label }) => (
                        <div key={key}>
                          <label
                            htmlFor={`map-${key}`}
                            className="block text-[11px] font-medium text-slate-600 mb-1"
                          >
                            {label}
                          </label>
                          <select
                            id={`map-${key}`}
                            value={effectiveMapping[key]}
                            onChange={(e) =>
                              setMappingOverrides((prev) => ({
                                ...prev,
                                [key]: Number(e.target.value),
                              }))
                            }
                            className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-600"
                          >
                            <option value={-1}>(None)</option>
                            {csvMatrix.headers.map((header, idx) => (
                              <option key={`${header}-${idx}`} value={idx}>
                                {header || `Column ${idx + 1}`}
                              </option>
                            ))}
                          </select>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Threaded & Needled Preview */}
                {threadedCsvDatasets.length > 0 && (
                  <div className="border border-slate-200 rounded-md overflow-hidden">
                    <div className="px-3.5 py-2 bg-slate-100/70 border-b border-slate-200 flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-900">
                        Preview (Sorted &amp; Threaded)
                      </span>
                      <span className="font-mono text-slate-600 tabular-nums">
                        {threadedCsvDatasets.length}{' '}
                        {threadedCsvDatasets.length === 1 ? 'thread' : 'threads'} ·{' '}
                        {threadedCsvDatasets.reduce((sum, d) => sum + d.messages.length, 0)} messages
                      </span>
                    </div>
                    <div className="divide-y divide-slate-100 max-h-44 overflow-y-auto">
                      {threadedCsvDatasets.slice(0, 25).map((ds) => (
                        <div key={ds.id} className="px-3.5 py-2.5 text-xs space-y-1">
                          <div className="flex items-center justify-between font-semibold text-slate-900">
                            <span>{ds.title}</span>
                            <span className="font-mono text-slate-500 tabular-nums">
                              {ds.messages.length} msgs
                            </span>
                          </div>
                          <div className="text-slate-600 space-y-0.5">
                            {ds.messages.slice(0, 2).map((m) => (
                              <div key={m.id} className="truncate">
                                <span className="font-mono text-slate-400 mr-1.5">
                                  #{m.index + 1} {m.timestamp}
                                </span>
                                <span className="font-medium text-slate-800">{m.sender}</span>
                                {m.role ? <span className="text-slate-400"> ({m.role})</span> : null}:{' '}
                                {m.text}
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                      {threadedCsvDatasets.length > 25 && (
                        <div className="px-3.5 py-2 text-xs text-slate-500 bg-slate-50 text-center">
                          + {threadedCsvDatasets.length - 25} more threads ready to load
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="import-title" className="block text-xs font-semibold text-slate-700 mb-1">
                      Thread Name
                    </label>
                    <input
                      id="import-title"
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="e.g. Support Tickets or Project Chat"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="import-domain" className="block text-xs font-semibold text-slate-700 mb-1">
                      Topic / Category (optional)
                    </label>
                    <input
                      id="import-domain"
                      type="text"
                      value={domain}
                      onChange={(e) => setDomain(e.target.value)}
                      placeholder="e.g. Customer Support"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="import-raw-text" className="block text-xs font-semibold text-slate-700 mb-1">
                    Paste Messages (one per line, &quot;Sender: message&quot;, or JSON array)
                  </label>
                  <textarea
                    id="import-raw-text"
                    rows={7}
                    value={rawText}
                    onChange={(e) => {
                      setRawText(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Paste your chat log, email thread, or notes here..."
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-blue-600 leading-relaxed"
                  />
                </div>
              </>
            )}

            <label className="flex items-center gap-2 text-xs text-slate-700 select-none cursor-pointer">
              <input
                type="checkbox"
                checked={autoIngestFirst}
                onChange={(e) => setAutoIngestFirst(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
              />
              <span>Automatically analyze the first 2 messages right after loading</span>
            </label>

            {error && (
              <p role="alert" className="text-xs text-red-600 font-medium">
                {error}
              </p>
            )}
          </div>

          <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              {mode === 'csv'
                ? `${csvMatrix.rows.length} CSV rows -> ${threadedCsvDatasets.length} threads`
                : `${parsedTranscriptPreview.length} messages detected`}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md"
              >
                {mode === 'csv' ? 'Load CSV into Workspace' : 'Load Messages'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
