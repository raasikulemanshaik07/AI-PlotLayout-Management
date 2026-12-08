import { useAnalysisStore } from '../../store/analysisStore';
import {
  LayoutGrid, FileSearch, Pencil, Shield, Download, Eye, Ruler,
  CheckCircle2, XCircle,
  Clock
} from 'lucide-react';
import type { Plot } from '../../types';

interface Props {
  onNavigate: (tab: string) => void;
}

function countValidation(plots: Plot[]): { valid: number; warn: number; error: number } {
  let valid = 0, warn = 0, error = 0;
  for (const p of plots) {
    const v = p.validation;
    if (!v || v.status === 'valid') valid++;
    else if (v.status === 'warning') warn++;
    else error++;
  }
  return { valid, warn, error };
}

export default function OverviewScreen({ onNavigate }: Props) {
  const { analysis, upload } = useAnalysisStore();
  if (!analysis) return null;

  const plots = analysis.plots ?? [];
  const features = analysis.features ?? [];
  const val = countValidation(plots);
  const targetPlot = plots.find(p => p.is_target);

  const reviewNeeded = features.filter(f => f.review_required).length;
  const hasCalibration = !!analysis.calibration?.scale_factor_px_per_m;
  const overallConf = analysis.confidence?.overall;

  const workflows = [
    {
      icon: <FileSearch size={20} style={{ color: '#818cf8' }} />,
      label: 'Analysis Details',
      desc: 'OCR tokens, YOLO detections, CV candidates, and AI evidence',
      tab: 'analysis',
    },
    {
      icon: <LayoutGrid size={20} style={{ color: '#22d3ee' }} />,
      label: 'Digital Plan',
      desc: 'Interactive SVG with reconstructed plot boundaries and features',
      tab: 'plan',
    },
    {
      icon: <Pencil size={20} style={{ color: '#a78bfa' }} />,
      label: 'Geometry Editor',
      desc: 'Drag vertices to correct boundaries, shared edges auto-propagate',
      tab: 'edit',
    },
    {
      icon: <Shield size={20} style={{ color: '#fbbf24' }} />,
      label: 'Validation',
      desc: `${val.warn + val.error} issues found — review area & dimension matches`,
      tab: 'validate',
    },
    {
      icon: <Ruler size={20} style={{ color: '#34d399' }} />,
      label: 'Calibration',
      desc: hasCalibration ? 'Scale calibrated — real-world measurements available' : 'Set reference distance for real-world units',
      tab: 'calibration',
    },
    {
      icon: <Download size={20} style={{ color: '#f87171' }} />,
      label: 'Export',
      desc: 'Download as SVG, PDF, GeoJSON, or DXF',
      tab: 'export',
    },
  ];

  return (
    <div className="overview-screen animate-fade-in">
      {/* Hero */}
      <div className="overview-hero">
        <div className="overview-hero-left">
          <div className="overview-doc-name">
            {analysis.document_name || upload.file?.name || 'Survey Document'}
          </div>
          <p className="overview-timestamp">
            {analysis.completed_at
              ? `Completed ${new Date(analysis.completed_at).toLocaleString()}`
              : 'Analysis in progress'}
          </p>
        </div>
        <div className="overview-hero-actions">
          <button className="btn-secondary text-xs" onClick={() => onNavigate('analysis')}>
            <Eye size={14} /> View Evidence
          </button>
        </div>
      </div>

      {/* Stats grid */}
      <div className="overview-stats-grid">
        <div className="overview-stat" onClick={() => onNavigate('plan')}>
          <span className={`stat-value ${plots.length > 0 ? '' : 'stat-value-muted'}`}>{plots.length}</span>
          <span className="stat-label">Plots Detected</span>
          {targetPlot && <span className="stat-sub">Target: {targetPlot.plot_number || '—'}</span>}
        </div>

        <div className="overview-stat" onClick={() => onNavigate('plan')}>
          <span className={`stat-value ${features.length > 0 ? '' : 'stat-value-muted'}`}>{features.length}</span>
          <span className="stat-label">Survey Features</span>
          {reviewNeeded > 0 && <span className="stat-sub" style={{ color: 'var(--warning)' }}>{reviewNeeded} need review</span>}
        </div>

        <div className={`overview-stat ${val.warn + val.error > 0 ? 'stat-warning' : ''}`} onClick={() => onNavigate('validate')}>
          <span className={`stat-value ${val.warn + val.error > 0 ? 'stat-value-warn' : 'stat-value-ok'}`}>
            {val.warn + val.error > 0 ? val.warn + val.error : '✓'}
          </span>
          <span className="stat-label">Validation</span>
          <span className="stat-sub">{val.valid} valid · {val.warn} warnings · {val.error} errors</span>
        </div>

        <div className="overview-stat">
          <span className={`stat-value ${overallConf && overallConf > 0.6 ? 'stat-value-ok' : overallConf ? 'stat-value-warn' : 'stat-value-muted'}`}>
            {overallConf ? `${Math.round(overallConf * 100)}%` : '—'}
          </span>
          <span className="stat-label">AI Confidence</span>
          <span className="stat-sub">Multi-model fusion score</span>
        </div>
      </div>

      {/* Pipeline health */}
      <div className="overview-health-card">
        <div className="overview-health-header">
          <span className="overview-health-title">Pipeline Components</span>
          <button className="btn-ghost text-xs" onClick={() => onNavigate('analysis')}>Details →</button>
        </div>
        <div className="overview-health-items">
          {analysis.components && Object.entries(analysis.components).map(([key, status]) => {
            const isOk = status === 'ok';
            const isFail = status === 'failed';
            const isRunning = status === 'running';
            const cls = isOk ? 'health-ok' : isFail ? 'health-warn' : isRunning ? 'health-running' : 'health-muted';
            return (
              <span key={key} className={`health-item ${cls}`}>
                <span className="health-icon">
                  {isOk ? <CheckCircle2 size={12} /> : isFail ? <XCircle size={12} /> : isRunning ? <Clock size={12} /> : '—'}
                </span>
                {key}
                {!isOk && <span className="health-detail">({status})</span>}
              </span>
            );
          })}
        </div>

        {/* Diagnostics */}
        {analysis.component_diagnostics && Object.keys(analysis.component_diagnostics).length > 0 && (
          <div className="overview-diagnostics">
            <span className="diagnostics-title">Diagnostics</span>
            {Object.entries(analysis.component_diagnostics).map(([key, value]) => (
              <div key={key} className="diagnostic-row">
                <span className="diagnostic-key">{key}</span>
                <span className="diagnostic-value">{String(value)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Workflow links */}
      <div className="overview-workflow-links">
        <span className="overview-workflow-title">Continue With</span>
        {workflows.map(w => (
          <button key={w.tab} className="workflow-link" onClick={() => onNavigate(w.tab)}>
            <span className="workflow-link-icon">{w.icon}</span>
            <div>
              <p className="workflow-link-name">{w.label}</p>
              <p className="workflow-link-sub">{w.desc}</p>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
