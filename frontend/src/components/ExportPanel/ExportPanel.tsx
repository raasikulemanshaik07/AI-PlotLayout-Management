import { useEffect, useState } from 'react';
import { useAnalysisStore } from '../../store/analysisStore';
import { apiErrorMessage, downloadExport, getExportStatus } from '../../api/client';

const FORMATS = [
  { id: 'svg',     label: 'SVG Vector',    desc: 'Scalable vector — best for editors (Inkscape, Illustrator)' },
  { id: 'pdf',     label: 'PDF',           desc: 'Printable document — for field use and archiving' },
  { id: 'geojson', label: 'GeoJSON',       desc: 'Geographic data — for GIS applications (QGIS, ArcGIS)' },
  { id: 'dxf',     label: 'DXF CAD',      desc: 'CAD exchange format — for AutoCAD, LibreCAD, etc.' },
] as const;

type ExportFormat = typeof FORMATS[number]['id'];

export default function ExportPanel() {
  const store = useAnalysisStore();
  const analysis = store.analysis;
  const [status, setStatus] = useState<{ analysisId: string; value: any } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<ExportFormat | null>(null);

  useEffect(() => {
    if (analysis?.analysis_id) {
      getExportStatus(analysis.analysis_id)
        .then(res => setStatus({ analysisId: analysis.analysis_id!, value: res }))
        .catch(err => setError(err.response?.data?.detail || err.message || 'Export status unavailable'))
    }
  }, [analysis?.analysis_id]);

  if (!analysis) {
    return (
      <div className="card p-8 text-center">
        <div className="text-4xl mb-4">📋</div>
        <p style={{ color: 'var(--text-muted)' }}>No survey loaded. Upload and analyse a survey first.</p>
      </div>
    );
  }

  const calib = analysis.calibration;
  const exportStatus = status?.analysisId === analysis.analysis_id ? status.value : null;
  const loading = !exportStatus && !error;
  const isCalibrated = calib && calib.status !== 'uncalibrated' && calib.scale_factor_px_per_m;
  const isBlocked = exportStatus?.status === 'blocked';
  const hasWarnings = exportStatus?.status === 'warning';

  const handleDownload = async (format: ExportFormat) => {
    if (isBlocked) return;
    setDownloading(format);
    setError(null);
    try {
      const { blob, filename } = await downloadExport(analysis.analysis_id!, format);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (downloadError: unknown) {
      setError(await apiErrorMessage(downloadError, `Could not generate the ${format.toUpperCase()} export.`));
    } finally {
      setDownloading(null);
    }
  };

  return (
    <div className="export-screen animate-fade-in">
      <div className="export-header">
        <div>
          <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>Export Survey</h2>
          <p className="text-sm mt-1" style={{ color: 'var(--text-muted)' }}>
            Generate professional outputs from the validated survey model.{' '}
            {isCalibrated
              ? `Coordinates are in local survey space (${calib!.scale_factor_px_per_m!.toFixed(1)} px/m).`
              : 'Coordinates are in image space — calibrate to enable real-world coordinates.'}
          </p>
        </div>
        {!isCalibrated && (
          <button className="btn-secondary" onClick={() => store.setActiveTab('calibration' as any)}>
            Calibrate scale
          </button>
        )}
      </div>

      {/* Validation status banner */}
      {loading && (
        <div className="card p-4 text-sm" style={{ color: 'var(--text-muted)' }}>
          Checking export readiness…
        </div>
      )}
      {error && (
        <div className="notice-error">{error}</div>
      )}
      {!loading && exportStatus && (
        <div className={`export-status-banner ${isBlocked ? 'export-blocked' : hasWarnings ? 'export-warning' : 'export-ready'}`}>
          <div className="export-status-icon">
            {isBlocked ? '✗' : hasWarnings ? '⚠' : '✓'}
          </div>
          <div>
            <div className="font-semibold">
              {isBlocked ? 'Export blocked' : hasWarnings ? 'Export with warnings' : 'Ready to export'}
            </div>
            {exportStatus.reasons?.length > 0 && (
              <ul className="mt-2 text-sm space-y-1">
                {exportStatus.reasons.map((r: string, i: number) => <li key={i}>• {r}</li>)}
              </ul>
            )}
            {!isBlocked && exportStatus.warnings?.length > 0 && (
              <ul className="mt-2 text-sm space-y-1 opacity-80">
                {exportStatus.warnings.map((w: string, i: number) => <li key={i}>• {w}</li>)}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Format cards */}
      <div className="export-formats-grid">
        {FORMATS.map(fmt => (
          <div key={fmt.id} className={`export-format-card ${isBlocked ? 'export-format-disabled' : ''}`}>
            <div className="export-format-header">
              <span className="export-format-ext">.{fmt.id.toUpperCase()}</span>
              <span className="export-format-label">{fmt.label}</span>
            </div>
            <p className="export-format-desc">{fmt.desc}</p>
            <button
              className={`btn-primary w-full ${downloading === fmt.id ? 'downloading' : ''}`}
              onClick={() => handleDownload(fmt.id)}
              disabled={isBlocked || downloading !== null}
            >
              {downloading === fmt.id ? '⬇ Downloading…' : `Download ${fmt.label}`}
            </button>
          </div>
        ))}
      </div>

      {isBlocked && (
        <div className="card p-4 text-sm text-center" style={{ color: 'var(--text-muted)' }}>
          Resolve the errors above to enable export.{' '}
          <button className="btn-ghost" onClick={() => store.setActiveTab('edit' as any)}>
            Go to Edit
          </button>
        </div>
      )}
    </div>
  );
}
