import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  FileText,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { AnalysisResult } from '../../types';
import { Button } from '../ui/button';

const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
const MAX_SIZE_BYTES = 50 * 1024 * 1024;

interface UploadStageProps {
  onFileSelected: (file: File) => void;
  isUploading: boolean;
  uploadProgress: number;
  error: string | null;
  selectedFile: File | null;
  hasAnalysis: boolean;
  onContinueToAnalyze: () => void;
}

export function UploadStage({
  onFileSelected,
  isUploading,
  uploadProgress,
  error,
  selectedFile,
  hasAnalysis,
  onContinueToAnalyze,
}: UploadStageProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const validateAndSubmit = (file: File | undefined | null) => {
    if (!file) return;
    if (!ACCEPTED_TYPES.includes(file.type)) {
      setLocalError('Unsupported format. Upload PNG, JPG, JPEG, or WEBP.');
      return;
    }
    if (file.size >= MAX_SIZE_BYTES) {
      setLocalError('File must be smaller than 50 MB.');
      return;
    }
    setLocalError(null);
    onFileSelected(file);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    validateAndSubmit(e.dataTransfer.files?.[0]);
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    validateAndSubmit(e.currentTarget.files?.[0]);
    e.currentTarget.value = '';
  };

  const displayError = localError || error;

  return (
    <section className="upload-stage-panel" aria-labelledby="upload-heading">
      <input
        ref={inputRef}
        type="file"
        className="sr-only"
        accept="image/png,image/jpeg,image/webp"
        onChange={handleChange}
      />
      <div className="stage-kicker">
        <span className="stage-kicker-dot" /> NEW SURVEY
      </div>
      <h2 id="upload-heading">Bring a survey into the workspace</h2>
      <p className="upload-stage-copy">
        Start from a scanned plot plan, blueprint, or field layout drawing.
      </p>

      <div
        className={`upload-dropzone ${dragging ? 'upload-dropzone-active' : ''}`}
        onDrop={handleDrop}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        role="region"
        aria-label="Survey file drop area"
      >
        <div className="upload-dropzone-icon">
          {isUploading ? <Loader2 className="animate-spin" /> : <Upload aria-hidden="true" />}
        </div>
        <p className="upload-dropzone-title">
          {isUploading ? `Uploading survey… ${uploadProgress}%` : 'Drop your survey here'}
        </p>
        <p className="upload-dropzone-copy">or choose a file from your device</p>
        <Button onClick={() => inputRef.current?.click()} disabled={isUploading}>
          <Upload aria-hidden="true" /> {isUploading ? 'Uploading…' : 'Browse files'}
        </Button>
        <p className="upload-file-hint">
          PNG, JPG, JPEG, WEBP <span>·</span> under 50 MB each
        </p>
      </div>

      {displayError ? (
        <p className="upload-notice upload-notice-error" role="alert">
          {displayError}
        </p>
      ) : null}

      {selectedFile ? (
        <div className="uploaded-file-list">
          <div className="uploaded-list-heading">
            <span>Selected survey</span>
            <span>1</span>
          </div>
          <div className="uploaded-file-row">
            <span className="uploaded-file-icon">
              <FileText aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1 truncate">{selectedFile.name}</span>
            <span className="upload-ready-label">
              <Check aria-hidden="true" /> {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB
            </span>
          </div>
          {hasAnalysis ? (
            <div className="p-2.5 flex justify-end">
              <Button size="sm" onClick={onContinueToAnalyze}>
                View analysis <ArrowRight aria-hidden="true" />
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="upload-limit-note">
        <ShieldCheck aria-hidden="true" />
        <span>Original survey files are preserved read-only on your local backend.</span>
      </div>
      <p className="upload-limit-meta">Maximum file size: 50.0 MB (exclusive)</p>
    </section>
  );
}

interface AnalyzeStageProps {
  analysis: AnalysisResult | null;
  fileName: string | null;
  isRunning: boolean;
  phase: string;
  onUploadClick: () => void;
  onReanalyze: () => void;
  onOpenReview: () => void;
}

export function AnalyzeStage({
  analysis,
  fileName,
  isRunning,
  phase,
  onUploadClick,
  onReanalyze,
  onOpenReview,
}: AnalyzeStageProps) {
  const status = analysis?.status;
  const diag = analysis?.component_diagnostics ?? {};

  const stageState = (raw: string | null | undefined, fallbackDone: boolean) => {
    if (raw === 'ok') return 'complete';
    if (raw === 'failed') return 'failed';
    if (raw === 'running') return 'running';
    if (isRunning && !analysis) return 'running';
    return fallbackDone ? 'complete' : 'pending';
  };

  const ocrCount = analysis?.ocr_results?.length ?? 0;
  const cvCount = analysis?.cv_candidates?.length ?? 0;
  const plotCount = analysis?.plots?.length ?? 0;
  const featCount = analysis?.features?.length ?? 0;
  const isDone = !isRunning && (status === 'completed' || status === 'partial');
  const isFailed = status === 'failed' || phase === 'error';

  const pipelineRows = [
    {
      title: 'Document received & normalized',
      detail: fileName || analysis?.images?.original_url ? 'Contrast-normalized 1:1 grayscale copy prepared' : 'Waiting for upload',
      state: analysis ? 'complete' : isRunning ? 'running' : 'pending',
    },
    {
      title: 'Text & dimension extraction (OCR)',
      detail: diag.ocr || (ocrCount > 0 ? `${ocrCount} text tokens extracted` : isRunning ? 'Reading labels and dimensions…' : 'Queued'),
      state: stageState(analysis?.components?.ocr, isDone),
    },
    {
      title: 'Vision AI semantic & box grounding',
      detail: diag.llm || (analysis?.llm_raw_response ? 'Vision AI spatial & semantic observations received' : isRunning ? 'Running Vision AI inspection…' : 'Queued'),
      state: stageState(analysis?.components?.llm, isDone),
    },
    {
      title: 'Boundary & geometry reconstruction',
      detail: diag.geometry || (cvCount > 0 || plotCount > 0 ? `${cvCount} CV candidates · ${plotCount} plots · ${featCount} site features` : isRunning ? 'Reconstructing polygons…' : 'Queued'),
      state: stageState(analysis?.components?.opencv, isDone),
    },
  ];

  return (
    <section className="analysis-stage-panel" aria-labelledby="analysis-heading">
      <div className="analysis-stage-heading">
        <div>
          <div className="stage-kicker">
            <span className={`stage-kicker-dot ${isRunning ? 'stage-kicker-dot-amber' : ''}`} />
            {isRunning ? 'PROCESSING PIPELINE' : isFailed ? 'ANALYSIS FAILED' : 'PIPELINE COMPLETE'}
          </div>
          <h2 id="analysis-heading">Analysis pipeline</h2>
          <p>
            {isRunning
              ? 'Extracting text, Vision AI observations, and plot boundaries…'
              : analysis
                ? `Completed with ${plotCount} plot(s) and ${featCount} feature(s).`
                : 'Upload a survey to run the analysis pipeline.'}
          </p>
        </div>
        <span
          className={`analysis-status ${
            isRunning || isFailed ? 'analysis-status-pending' : 'analysis-status-complete'
          }`}
        >
          {isRunning ? (
            <>
              <Loader2 className="animate-spin" aria-hidden="true" /> Running
            </>
          ) : isFailed ? (
            <>
              <AlertTriangle aria-hidden="true" /> Attention
            </>
          ) : (
            <>
              <Check aria-hidden="true" /> Complete
            </>
          )}
        </span>
      </div>

      <div className="pipeline-list">
        {pipelineRows.map((row, idx) => (
          <div className="pipeline-row" key={row.title}>
            <span className={`pipeline-marker pipeline-marker-${row.state}`}>
              {row.state === 'complete' ? (
                <Check aria-hidden="true" />
              ) : row.state === 'running' ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : row.state === 'failed' ? (
                <AlertTriangle aria-hidden="true" />
              ) : (
                <span>{idx + 1}</span>
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p className="pipeline-title">{row.title}</p>
              <p className="pipeline-detail">{row.detail}</p>
            </div>
            <span className={`pipeline-state pipeline-state-${row.state}`}>
              {row.state === 'complete'
                ? 'Complete'
                : row.state === 'running'
                  ? 'Running'
                  : row.state === 'failed'
                    ? 'Failed'
                    : 'Queued'}
            </span>
          </div>
        ))}
      </div>

      {analysis?.error_message ? (
        <p className="upload-notice upload-notice-error" role="alert">
          {analysis.error_message}
        </p>
      ) : null}

      <div className="analysis-action-row">
        <Button variant="outline" onClick={onUploadClick}>
          <Upload aria-hidden="true" /> Upload another survey
        </Button>
        <div className="flex items-center gap-2">
          {analysis ? (
            <Button variant="outline" onClick={onReanalyze} disabled={isRunning}>
              <RotateCcw aria-hidden="true" /> Re-run analysis
            </Button>
          ) : null}
          {isDone ? (
            <Button onClick={onOpenReview}>
              <Sparkles aria-hidden="true" /> Review findings
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
