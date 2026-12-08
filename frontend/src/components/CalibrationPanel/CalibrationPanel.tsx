import { useEffect, useRef, useState } from 'react';
import { apiErrorMessage, confirmCalibration, getAnalysisResult, saveManualCalibration } from '../../api/client';
import { useAnalysisStore } from '../../store/analysisStore';

type Point = [number, number];

export default function CalibrationPanel() {
  const store = useAnalysisStore();
  const { analysis, upload } = store;
  const calibration = analysis?.calibration;
  const svgRef = useRef<SVGSVGElement>(null);
  const [mode, setMode] = useState<'view' | 'manual'>('view');
  const [knownDistance, setKnownDistance] = useState('');
  const [points, setPoints] = useState<[Point | null, Point | null]>([null, null]);
  const [imageSize, setImageSize] = useState<[number, number]>([1200, 800]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sourceUrl = analysis?.images.original_url;

  useEffect(() => {
    if (!sourceUrl) return;
    const image = new Image();
    image.onload = () => setImageSize([image.naturalWidth, image.naturalHeight]);
    image.src = sourceUrl;
  }, [sourceUrl]);

  const toImagePoint = (event: React.PointerEvent<SVGSVGElement>): Point | null => {
    const svg = svgRef.current;
    const matrix = svg?.getScreenCTM();
    if (!svg || !matrix) return null;
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const translated = point.matrixTransform(matrix.inverse());
    return [translated.x, translated.y];
  };

  const choosePoint = (event: React.PointerEvent<SVGSVGElement>) => {
    const point = toImagePoint(event);
    if (!point) return;
    setPoints(([first, second]) => first === null ? [point, second] : second === null ? [first, point] : [point, null]);
    setError(null);
  };

  const refreshAnalysis = async () => {
    if (!upload.documentId) return;
    store.setAnalysis(await getAnalysisResult(upload.documentId));
  };

  const submitManual = async (event: React.FormEvent) => {
    event.preventDefault();
    const distance = Number(knownDistance);
    if (!analysis?.analysis_id || !points[0] || !points[1] || !Number.isFinite(distance) || distance <= 0) {
      setError('Choose two reference points and enter a known distance greater than zero.');
      return;
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await saveManualCalibration(analysis.analysis_id, distance, points[0], points[1]);
      await refreshAnalysis();
      setMode('view');
      setMessage('Manual calibration saved. Plan, checks, and exports now use the updated local survey coordinates.');
    } catch (requestError: unknown) {
      setError(await apiErrorMessage(requestError, 'Could not save calibration.'));
    } finally {
      setSaving(false);
    }
  };

  const confirmAuto = async () => {
    if (!analysis?.analysis_id) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await confirmCalibration(analysis.analysis_id);
      await refreshAnalysis();
      setMessage('Auto calibration confirmed and applied to the current survey.');
    } catch (requestError: unknown) {
      setError(await apiErrorMessage(requestError, 'Could not confirm calibration.'));
    } finally {
      setSaving(false);
    }
  };

  if (!analysis) return null;

  return (
    <section className="card p-5 animate-fade-in space-y-4">
      <div className="flex flex-wrap justify-between items-start gap-3">
        <div>
          <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>Scale calibration</h2>
          <p className="text-sm" style={{ color: 'var(--text-muted)' }}>Set a real-world scale only from a known survey measurement.</p>
        </div>
        <button className="btn-secondary" onClick={() => setMode(value => value === 'view' ? 'manual' : 'view')}>
          {mode === 'view' ? 'Manual calibration' : 'View calibration'}
        </button>
      </div>

      {message && <p className="notice-success" role="status">{message}</p>}
      {error && <p className="notice-error" role="alert">{error}</p>}

      {mode === 'view' && (
        <>
          <div className="grid grid-cols-2 gap-4">
            <CalibrationValue label="Status" value={calibration?.status ?? 'Uncalibrated'} />
            <CalibrationValue label="Estimated scale" value={calibration?.scale_factor_px_per_m ? `${calibration.scale_factor_px_per_m.toFixed(2)} px/m` : 'Not available'} />
            <CalibrationValue label="Confidence" value={calibration?.confidence != null ? `${Math.round(calibration.confidence * 100)}%` : 'Not available'} />
            <CalibrationValue label="Residual error" value={calibration?.residual_error != null ? calibration.residual_error.toFixed(2) : 'Not available'} />
          </div>
          {!calibration?.is_manual && calibration?.status && calibration.status !== 'uncalibrated' && (
            <button className="btn-primary" onClick={confirmAuto} disabled={saving}>
              {saving ? 'Applying…' : 'Confirm auto calibration'}
            </button>
          )}
        </>
      )}

      {mode === 'manual' && (
        <form onSubmit={submitManual} className="space-y-4">
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>Click the two endpoints of one visible, known dimension on the original survey.</p>
          {sourceUrl && <div className="geometry-editor-canvas">
            <svg ref={svgRef} viewBox={`0 0 ${imageSize[0]} ${imageSize[1]}`} preserveAspectRatio="xMidYMid meet" onPointerDown={choosePoint} className="cursor-crosshair touch-none" aria-label="Choose two calibration points on the original survey">
              <image href={sourceUrl} x="0" y="0" width={imageSize[0]} height={imageSize[1]} preserveAspectRatio="none" />
              {points.map((point, index) => point && <g key={index} pointerEvents="none">
                <circle cx={point[0]} cy={point[1]} r={Math.max(imageSize[0] / 130, 8)} fill={index === 0 ? '#f59e0b' : '#0ea5e9'} stroke="#fff" strokeWidth={2} />
                <text x={point[0]} y={point[1]} textAnchor="middle" dominantBaseline="central" fill="#fff" fontWeight="700">{index + 1}</text>
              </g>)}
              {points[0] && points[1] && <line x1={points[0][0]} y1={points[0][1]} x2={points[1][0]} y2={points[1][1]} stroke="#f59e0b" strokeWidth={Math.max(imageSize[0] / 500, 2)} />}
            </svg>
          </div>}
          <label className="block text-sm font-medium">Known distance in metres
            <input type="number" min="0.000001" step="any" className="input w-full mt-1" value={knownDistance} onChange={event => setKnownDistance(event.target.value)} required />
          </label>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Point 1: {points[0] ? `${points[0][0].toFixed(1)}, ${points[0][1].toFixed(1)}` : 'not selected'} · Point 2: {points[1] ? `${points[1][0].toFixed(1)}, ${points[1][1].toFixed(1)}` : 'not selected'}
          </div>
          <button type="submit" className="btn-primary" disabled={saving || !points[0] || !points[1]}>{saving ? 'Saving…' : 'Save calibration'}</button>
        </form>
      )}
    </section>
  );
}

function CalibrationValue({ label, value }: { label: string; value: string }) {
  return <div className="rounded-md p-4" style={{ background: 'var(--bg-elevated)' }}>
    <p className="text-xs uppercase font-bold" style={{ color: 'var(--text-muted)' }}>{label}</p>
    <p className="text-lg font-medium mt-1" style={{ color: 'var(--text-primary)' }}>{value}</p>
  </div>;
}
