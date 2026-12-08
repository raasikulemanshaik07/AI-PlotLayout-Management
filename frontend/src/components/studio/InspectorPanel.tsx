import { useEffect, useState, type RefObject } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownToLine,
  ArrowRight,
  Check,
  CircleHelp,
  FileCode2,
  FileImage,
  FileText,
  Layers2,
  MapPinned,
  Move,
  Plus,
  Redo2,
  Ruler,
  ScanLine,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import {
  apiErrorMessage,
  confirmCalibration,
  createPlot,
  createSurveyFeature,
  deletePlot,
  deleteSurveyFeature,
  downloadExport,
  getAnalysisResult,
  getExportStatus,
  redoAnalysisCorrection,
  saveManualCalibration,
  submitGeometryCorrection,
  undoAnalysisCorrection,
  updatePlot,
  updateSurveyFeature,
} from '../../api/client';
import type { AnalysisResult, Plot, SurveyFeature, SurveyFeatureType } from '../../types';
import { featureTypeLabel } from '../DigitalRedraw/featureTypes';
import { Button } from '../ui/button';
import type { Point2D, WorkflowStep } from './PlotCanvasStage';

interface InspectorPanelProps {
  stage: WorkflowStep;
  analysis: AnalysisResult | null;
  documentId: string | null;
  selectedPlot: Plot | null;
  selectedFeature: SurveyFeature | null;
  onSelectPlot: (plot: Plot) => void;
  onSelectFeature: (feature: SurveyFeature) => void;
  onAnalysisUpdated: (next: AnalysisResult) => void;
  onStageChange: (step: WorkflowStep) => void;
  targetPlotNumber: string;
  onTargetPlotNumberChange: (val: string) => void;
  uploadedFileName: string | null;
  // Edit geometry props
  editPoints: Point2D[];
  selectedVertex: number | null;
  onSelectVertex: (idx: number | null) => void;
  onCommitEditPoints: (pts: Point2D[]) => void;
  onEditToolChange: (tool: 'select' | 'add') => void;
  featureShape: 'Polygon' | 'LineString';
  // Calibration props
  calibPoints: [Point2D | null, Point2D | null];
  calibRotation: number;
  onCalibRotationChange: (deg: number) => void;
  onResetCalibrationView: () => void;
  svgExportRef: RefObject<SVGSVGElement | null>;
}

function polygonAreaAndPerimeter(pts: Point2D[], scalePxPerM?: number | null) {
  if (pts.length < 2) return { areaLabel: '—', perimLabel: '—' };
  let perimPx = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (i < pts.length - 1 || pts.length >= 3) {
      perimPx += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
  }
  let areaPx = 0;
  if (pts.length >= 3) {
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % pts.length];
      areaPx += x1 * y2 - x2 * y1;
    }
    areaPx = Math.abs(areaPx) / 2;
  }
  if (scalePxPerM && scalePxPerM > 0) {
    const areaM2 = areaPx / (scalePxPerM * scalePxPerM);
    const perimM = perimPx / scalePxPerM;
    return {
      areaLabel: areaM2 >= 10000 ? `${(areaM2 / 10000).toFixed(2)} ha` : `${areaM2.toFixed(1)} m²`,
      perimLabel: `${perimM.toFixed(1)} m`,
    };
  }
  return {
    areaLabel: areaPx > 0 ? `${Math.round(areaPx).toLocaleString()} px²` : '—',
    perimLabel: `${Math.round(perimPx).toLocaleString()} px`,
  };
}

export function InspectorPanel({
  stage,
  analysis,
  documentId,
  selectedPlot,
  selectedFeature,
  onSelectPlot,
  onSelectFeature,
  onAnalysisUpdated,
  onStageChange,
  targetPlotNumber,
  onTargetPlotNumberChange,
  uploadedFileName,
  editPoints,
  selectedVertex,
  onSelectVertex,
  onCommitEditPoints,
  onEditToolChange,
  featureShape,
  calibPoints,
  calibRotation,
  onCalibRotationChange,
  onResetCalibrationView,
}: InspectorPanelProps) {
  const [reviewTab, setReviewTab] = useState<'features' | 'ocr' | 'plots'>('features');
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Add Plot / Add Feature inline forms
  const [showAddPlot, setShowAddPlot] = useState(false);
  const [newPlotNumber, setNewPlotNumber] = useState('');
  const [showAddFeature, setShowAddFeature] = useState(false);
  const [newFeatureType, setNewFeatureType] = useState<SurveyFeatureType>('road');
  const [newFeatureLabel, setNewFeatureLabel] = useState('');

  // Label editors (derived from selection unless actively edited)
  const [plotLabelDraft, setPlotLabelDraft] = useState<{ id: string | null; value: string } | null>(null);
  const [featLabelDraft, setFeatLabelDraft] = useState<{ id: string | null; value: string } | null>(null);
  const [featTypeDraft, setFeatTypeDraft] = useState<{ id: string | null; value: SurveyFeatureType } | null>(null);
  const [confirmDeleteForId, setConfirmDeleteForId] = useState<string | null>(null);

  const plotLabelInput =
    plotLabelDraft?.id === (selectedPlot?.id ?? null)
      ? plotLabelDraft.value
      : (selectedPlot?.plot_number ?? '');
  const setPlotLabelInput = (value: string) =>
    setPlotLabelDraft({ id: selectedPlot?.id ?? null, value });

  const featLabelInput =
    featLabelDraft?.id === (selectedFeature?.id ?? null)
      ? featLabelDraft.value
      : (selectedFeature?.label ?? '');
  const setFeatLabelInput = (value: string) =>
    setFeatLabelDraft({ id: selectedFeature?.id ?? null, value });

  const featTypeInput: SurveyFeatureType =
    featTypeDraft?.id === (selectedFeature?.id ?? null)
      ? featTypeDraft.value
      : (selectedFeature?.feature_type ?? 'road');
  const setFeatTypeInput = (value: SurveyFeatureType) =>
    setFeatTypeDraft({ id: selectedFeature?.id ?? null, value });

  const activeTargetId = selectedPlot?.id ?? selectedFeature?.id ?? null;
  const confirmDelete = confirmDeleteForId !== null && confirmDeleteForId === activeTargetId;
  const setConfirmDelete = (open: boolean) =>
    setConfirmDeleteForId(open ? activeTargetId : null);

  // Calibration distance
  const [knownDistance, setKnownDistance] = useState('');

  // Export settings
  const [includeAiPlots, setIncludeAiPlots] = useState(true);
  const [includeManualPlots, setIncludeManualPlots] = useState(true);
  const [includeFeatures, setIncludeFeatures] = useState(true);
  const [includeLabels, setIncludeLabels] = useState(true);
  const [pngWidth, setPngWidth] = useState(2000);

  // Export status
  const [exportStatus, setExportStatus] = useState<{ id: string; data: any } | null>(null);
  useEffect(() => {
    if (stage === 'export' && analysis?.analysis_id) {
      getExportStatus(analysis.analysis_id)
        .then((data) => setExportStatus({ id: analysis.analysis_id!, data }))
        .catch(() => {});
    }
  }, [stage, analysis?.analysis_id, analysis?.plots, analysis?.calibration]);

  if (stage === 'upload' || stage === 'analyze' || !analysis) {
    return (
      <aside className="inspector-panel" aria-label="Pipeline details">
        <div className="inspector-section pipeline-side-note">
          <div className="inspector-title-row">
            <div>
              <p className="inspector-eyebrow">NEXT STEP</p>
              <h3>{stage === 'upload' ? 'Analysis' : 'Review'}</h3>
            </div>
            <span className="pipeline-side-icon">
              <Sparkles aria-hidden="true" />
            </span>
          </div>
          <p className="inspector-description">
            {stage === 'upload'
              ? 'Upload a survey image to run OCR, Vision AI bounding-box grounding, and boundary reconstruction.'
              : 'Review detected plots, road corridors, confidence scores, and OCR tokens before editing geometry.'}
          </p>
          {stage === 'upload' ? (
            <label className="coordinate-field mb-3">
              <span>Target plot number (optional)</span>
              <input
                type="text"
                placeholder="e.g. 104 or A-12"
                value={targetPlotNumber}
                onChange={(e) => onTargetPlotNumberChange(e.target.value)}
              />
            </label>
          ) : null}
          {analysis && stage === 'analyze' && (analysis.status === 'completed' || analysis.status === 'partial') ? (
            <Button className="w-full" onClick={() => onStageChange('review')}>
              Continue to review <ArrowRight aria-hidden="true" />
            </Button>
          ) : null}
          <div className="pipeline-side-status">
            <span className="pipeline-status-dot" />{' '}
            {uploadedFileName ? `Active: ${uploadedFileName}` : analysis ? 'Survey loaded' : 'No new survey selected'}
          </div>
        </div>
      </aside>
    );
  }

  const plots = analysis.plots ?? [];
  const features = (analysis.features ?? []).filter((f) => f.review_status !== 'rejected');
  const ocrResults = analysis.ocr_results ?? [];
  const overallConfPct =
    analysis.confidence?.overall != null ? Math.round(analysis.confidence.overall * 100) : null;
  const issuePlots = plots.filter(
    (p) => p.validation?.status === 'warning' || p.validation?.status === 'error' || !p.geometry?.pixel_coordinates?.length,
  );
  const reviewFeatures = features.filter(
    (f) => (f.review_required || !!f.warning) && f.review_status !== 'confirmed',
  );
  const totalIssues = issuePlots.length + reviewFeatures.length;
  const isCalibrated =
    !!analysis.calibration?.scale_factor_px_per_m && analysis.calibration?.status !== 'uncalibrated';

  const refreshAnalysis = async () => {
    if (!documentId) return;
    const updated = await getAnalysisResult(documentId);
    onAnalysisUpdated(updated);
  };

  const handleSaveBoundary = async () => {
    const isLine = Boolean(selectedFeature && featureShape === 'LineString');
    const minPts = isLine ? 2 : 3;
    if (!selectedPlot && !selectedFeature) {
      setNotice({ tone: 'error', text: 'Select a plot or feature (or click + Add Plot / + Add Road) first.' });
      return;
    }
    if (editPoints.length < minPts) {
      setNotice({ tone: 'error', text: `Add at least ${minPts} points before saving.` });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      if (selectedPlot) {
        await submitGeometryCorrection(selectedPlot.id, {
          pixel_coordinates: editPoints,
          note: 'Manually traced in Survey Studio.',
        });
      } else if (selectedFeature) {
        await updateSurveyFeature(selectedFeature.id, {
          geometry: isLine
            ? { type: 'LineString', coordinates: editPoints, coordinate_space: 'image_pixels' }
            : { type: 'Polygon', coordinates: [editPoints], coordinate_space: 'image_pixels' },
          review_status: 'confirmed',
        });
      }
      await refreshAnalysis();
      setNotice({ tone: 'success', text: 'Boundary saved and recorded in revision history.' });
    } catch (err) {
      setNotice({ tone: 'error', text: await apiErrorMessage(err, 'Could not save boundary.') });
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePlot = async () => {
    if (!analysis.analysis_id || !newPlotNumber.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const hasFreePts = !selectedPlot && !selectedFeature && editPoints.length >= 3;
      const created = await createPlot({
        analysis_id: analysis.analysis_id,
        plot_number: newPlotNumber.trim(),
        pixel_coordinates: hasFreePts ? editPoints : undefined,
        note: 'Manually added plot in Survey Studio.',
      });
      const updated = await getAnalysisResult(analysis.document_id);
      onAnalysisUpdated(updated);
      const found = updated.plots.find((p) => p.id === created.id);
      if (found) onSelectPlot(found);
      setNewPlotNumber('');
      setShowAddPlot(false);
      if (!hasFreePts) onEditToolChange('add');
      setNotice({
        tone: 'success',
        text: hasFreePts
          ? `Plot ${created.plot_number} created.`
          : `Plot ${created.plot_number} added. Click points on the image to trace its boundary.`,
      });
    } catch (err) {
      setNotice({ tone: 'error', text: await apiErrorMessage(err, 'Could not add plot.') });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateFeature = async () => {
    if (!analysis.analysis_id) return;
    setBusy(true);
    setNotice(null);
    try {
      const hasFreePts = !selectedPlot && !selectedFeature && editPoints.length >= 2;
      const useLine = editPoints.length === 2 || featureShape === 'LineString';
      const created = await createSurveyFeature({
        analysis_id: analysis.analysis_id,
        feature_type: newFeatureType,
        label: newFeatureLabel.trim() || undefined,
        geometry: hasFreePts
          ? useLine
            ? { type: 'LineString', coordinates: editPoints, coordinate_space: 'image_pixels' }
            : { type: 'Polygon', coordinates: [editPoints], coordinate_space: 'image_pixels' }
          : undefined,
      });
      const updated = await getAnalysisResult(analysis.document_id);
      onAnalysisUpdated(updated);
      const found = updated.features.find((f) => f.id === created.id);
      if (found) onSelectFeature(found);
      setNewFeatureLabel('');
      setShowAddFeature(false);
      if (!hasFreePts) onEditToolChange('add');
      setNotice({
        tone: 'success',
        text: hasFreePts
          ? `${created.label || created.feature_type} created.`
          : `${created.label || created.feature_type} added. Trace its path or area on the image.`,
      });
    } catch (err) {
      setNotice({ tone: 'error', text: await apiErrorMessage(err, 'Could not add feature.') });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveLabel = async () => {
    if (!documentId) return;
    setBusy(true);
    setNotice(null);
    try {
      if (selectedPlot) {
        if (!plotLabelInput.trim()) return;
        await updatePlot(selectedPlot.id, { plot_number: plotLabelInput.trim() });
        await refreshAnalysis();
        setNotice({ tone: 'success', text: 'Plot label updated.' });
      } else if (selectedFeature) {
        await updateSurveyFeature(selectedFeature.id, {
          feature_type: featTypeInput,
          label: featLabelInput.trim() || null,
          review_status: 'confirmed',
        });
        await refreshAnalysis();
        setNotice({ tone: 'success', text: 'Feature label updated.' });
      }
    } catch (err) {
      setNotice({ tone: 'error', text: await apiErrorMessage(err, 'Could not save label.') });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSelected = async () => {
    if (!documentId || (!selectedPlot && !selectedFeature)) return;
    setBusy(true);
    setNotice(null);
    try {
      if (selectedPlot) {
        const deletedLabel = selectedPlot.plot_number ? `Plot ${selectedPlot.plot_number}` : 'Plot';
        await deletePlot(selectedPlot.id);
        const updated = await getAnalysisResult(documentId);
        onAnalysisUpdated(updated);
        if (updated.plots[0]) {
          onSelectPlot(updated.plots[0]);
        } else if (updated.features[0]) {
          onSelectFeature(updated.features[0]);
        } else {
          onCommitEditPoints([]);
        }
        setNotice({ tone: 'info', text: `${deletedLabel} deleted.` });
      } else if (selectedFeature) {
        const deletedLabel = selectedFeature.label || featureTypeLabel(selectedFeature.feature_type);
        await deleteSurveyFeature(selectedFeature.id);
        const updated = await getAnalysisResult(documentId);
        onAnalysisUpdated(updated);
        if (updated.features[0]) {
          onSelectFeature(updated.features[0]);
        } else if (updated.plots[0]) {
          onSelectPlot(updated.plots[0]);
        } else {
          onCommitEditPoints([]);
        }
        setNotice({ tone: 'info', text: `${deletedLabel} deleted.` });
      }
      setConfirmDelete(false);
    } catch (err) {
      setNotice({ tone: 'error', text: await apiErrorMessage(err, 'Could not delete selected item.') });
    } finally {
      setBusy(false);
    }
  };

  const handleUndoRevision = async () => {
    if (!analysis.analysis_id) return;
    setBusy(true);
    try {
      await undoAnalysisCorrection(analysis.analysis_id);
      await refreshAnalysis();
      setNotice({ tone: 'info', text: 'Reverted last saved revision.' });
    } catch (err) {
      setNotice({ tone: 'error', text: await apiErrorMessage(err, 'Nothing to undo.') });
    } finally {
      setBusy(false);
    }
  };

  const handleRedoRevision = async () => {
    if (!analysis.analysis_id) return;
    setBusy(true);
    try {
      await redoAnalysisCorrection(analysis.analysis_id);
      await refreshAnalysis();
      setNotice({ tone: 'info', text: 'Re-applied revision.' });
    } catch (err) {
      setNotice({ tone: 'error', text: await apiErrorMessage(err, 'Nothing to redo.') });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCalibration = async () => {
    const dist = Number(knownDistance);
    if (!analysis.analysis_id || !calibPoints[0] || !calibPoints[1] || !Number.isFinite(dist) || dist <= 0) {
      setNotice({ tone: 'error', text: 'Pick 2 points on the image and enter a positive distance in metres.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await saveManualCalibration(analysis.analysis_id, dist, calibPoints[0], calibPoints[1]);
      await refreshAnalysis();
      setNotice({ tone: 'success', text: 'Manual scale calibration applied.' });
    } catch (err) {
      setNotice({ tone: 'error', text: await apiErrorMessage(err, 'Calibration failed.') });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmAutoCalibration = async () => {
    if (!analysis.analysis_id) return;
    setBusy(true);
    try {
      await confirmCalibration(analysis.analysis_id);
      await refreshAnalysis();
      setNotice({ tone: 'success', text: 'Auto calibration confirmed.' });
    } catch (err) {
      setNotice({ tone: 'error', text: await apiErrorMessage(err, 'Could not confirm calibration.') });
    } finally {
      setBusy(false);
    }
  };

  const handleExportFormat = async (fmt: 'png' | 'svg' | 'pdf' | 'geojson' | 'dxf') => {
    if (!analysis.analysis_id) return;
    if (!includeAiPlots && !includeManualPlots && !includeFeatures) {
      setNotice({ tone: 'error', text: 'Enable at least one layer (AI plots, manual plots, or features) in Export settings.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const { blob, filename } = await downloadExport(analysis.analysis_id, fmt, {
        include_ai: includeAiPlots,
        include_manual: includeManualPlots,
        include_features: includeFeatures,
        include_labels: includeLabels,
        width: fmt === 'png' ? pngWidth : undefined,
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice({ tone: 'success', text: `${fmt.toUpperCase()} export downloaded.` });
    } catch (err) {
      setNotice({ tone: 'error', text: await apiErrorMessage(err, `Could not export ${fmt.toUpperCase()}.`) });
    } finally {
      setBusy(false);
    }
  };

  const activeVertex = selectedVertex !== null ? editPoints[selectedVertex] : undefined;
  const { areaLabel, perimLabel } = polygonAreaAndPerimeter(
    editPoints,
    analysis.calibration?.scale_factor_px_per_m,
  );
  const currentExportStatus = exportStatus?.id === analysis.analysis_id ? exportStatus.data : null;
  const exportBlocked = currentExportStatus?.status === 'blocked';

  return (
    <aside className="inspector-panel" aria-label="Survey inspector">
      {stage === 'review' ? (
        <>
          <div className="inspector-topline">
            <div>
              <p className="inspector-eyebrow">ANALYSIS RESULT</p>
              <h2>Review findings</h2>
            </div>
            <span className="review-complete-tag">
              <Check aria-hidden="true" /> {analysis.status === 'partial' ? 'Partial' : 'Complete'}
            </span>
          </div>

          <div className="confidence-summary">
            <span className="confidence-ring">
              <strong>{overallConfPct ?? '—'}</strong>
              {overallConfPct !== null ? <small>%</small> : null}
            </span>
            <div>
              <strong>
                {overallConfPct != null && overallConfPct >= 75
                  ? 'High confidence'
                  : overallConfPct != null
                    ? 'Moderate confidence'
                    : 'Confidence pending'}
              </strong>
              <p>Analysis quality score</p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Confidence details"
              onClick={() => setReviewTab('plots')}
            >
              <CircleHelp aria-hidden="true" />
            </Button>
          </div>

          <div className="inspector-section p-0">
            <div className="inspector-tabs" role="tablist" aria-label="Review details">
              <Button
                variant="ghost"
                role="tab"
                aria-selected={reviewTab === 'features'}
                className={`inspector-tab ${reviewTab === 'features' ? 'inspector-tab-active' : ''}`}
                onClick={() => setReviewTab('features')}
              >
                Features <span className="tab-count">{features.length}</span>
              </Button>
              <Button
                variant="ghost"
                role="tab"
                aria-selected={reviewTab === 'plots'}
                className={`inspector-tab ${reviewTab === 'plots' ? 'inspector-tab-active' : ''}`}
                onClick={() => setReviewTab('plots')}
              >
                Plots <span className="tab-count">{plots.length}</span>
              </Button>
              <Button
                variant="ghost"
                role="tab"
                aria-selected={reviewTab === 'ocr'}
                className={`inspector-tab ${reviewTab === 'ocr' ? 'inspector-tab-active' : ''}`}
                onClick={() => setReviewTab('ocr')}
              >
                OCR <span className="tab-count">{ocrResults.length}</span>
              </Button>
            </div>

            {reviewTab === 'features' ? (
              <div className="feature-list" role="tabpanel">
                {features.length === 0 ? (
                  <p className="inspector-description pt-3">No surrounding features detected yet.</p>
                ) : (
                  features.slice(0, 6).map((feat) => (
                    <button
                      type="button"
                      key={feat.id}
                      onClick={() => onSelectFeature(feat)}
                      className={`feature-row w-full text-left px-1 rounded transition-colors ${
                        selectedFeature?.id === feat.id ? 'bg-accent/50' : 'hover:bg-muted/60'
                      }`}
                    >
                      <span className="feature-icon">
                        {feat.feature_type === 'road' ? (
                          <Move aria-hidden="true" />
                        ) : feat.feature_type === 'water_body' || feat.feature_type === 'canal' ? (
                          <Activity aria-hidden="true" />
                        ) : (
                          <MapPinned aria-hidden="true" />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="feature-name">{feat.label || featureTypeLabel(feat.feature_type)}</p>
                        <p className="feature-detail">
                          {featureTypeLabel(feat.feature_type)} · {feat.geometry?.type || 'unplaced'}
                        </p>
                      </div>
                      <span className="confidence-value">
                        {feat.confidence != null ? `${Math.round(feat.confidence * 100)}%` : 'manual'}
                      </span>
                    </button>
                  ))
                )}
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full mt-2"
                  onClick={() => onStageChange('edit')}
                >
                  <ArrowRight aria-hidden="true" /> Edit plots &amp; roads
                </Button>
              </div>
            ) : reviewTab === 'plots' ? (
              <div className="feature-list" role="tabpanel">
                {plots.map((p) => (
                  <button
                    type="button"
                    key={p.id}
                    onClick={() => onSelectPlot(p)}
                    className={`feature-row w-full text-left px-1 rounded transition-colors ${
                      selectedPlot?.id === p.id ? 'bg-accent/50' : 'hover:bg-muted/60'
                    }`}
                  >
                    <span className="feature-icon">
                      <MapPinned aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="feature-name">Plot {p.plot_number || 'Unlabeled'}</p>
                      <p className="feature-detail">
                        {p.geometry?.pixel_coordinates?.length
                          ? `${p.geometry.pixel_coordinates.length} vertices · ${p.geometry.source || p.status}`
                          : 'No boundary yet'}
                      </p>
                    </div>
                    <span className="confidence-value">
                      {p.confidence_overall != null ? `${Math.round(p.confidence_overall * 100)}%` : p.status}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="ocr-preview" role="tabpanel">
                <p className="ocr-label">EXTRACTED TOKENS ({ocrResults.length})</p>
                {ocrResults.slice(0, 7).map((tok) => (
                  <p className="ocr-line flex justify-between" key={tok.id}>
                    <span className="truncate">{tok.text}</span>
                    <span className="opacity-60">{Math.round(tok.confidence * 100)}%</span>
                  </p>
                ))}
                <div className="ocr-confidence">
                  <ScanLine aria-hidden="true" /> Avg confidence{' '}
                  <strong>
                    {ocrResults.length
                      ? `${Math.round(
                          (ocrResults.reduce((s, r) => s + r.confidence, 0) / ocrResults.length) * 100,
                        )}%`
                      : '—'}
                  </strong>
                </div>
              </div>
            )}
          </div>

          <div className="validation-summary">
            <span className="validation-icon">
              <AlertTriangle aria-hidden="true" />
            </span>
            <div>
              <strong>
                {totalIssues > 0 ? `${totalIssues} item${totalIssues === 1 ? '' : 's'} to verify` : 'Checks passed'}
              </strong>
              <p>
                {totalIssues > 0
                  ? 'Review flagged plots or unconfirmed features.'
                  : 'All detected plots and labels are consistent.'}
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Open geometry editor"
              onClick={() => onStageChange('edit')}
            >
              <ArrowRight aria-hidden="true" />
            </Button>
          </div>
          <div className="inspector-footnote">
            <ShieldCheck aria-hidden="true" />
            <span>Original image preserved · non-destructive edits</span>
          </div>
        </>
      ) : null}

      {stage === 'edit' ? (
        <>
          <div className="inspector-section">
            <div className="inspector-title-row">
              <div>
                <p className="inspector-eyebrow">TARGET PARCEL / FEATURE</p>
                <h3>Select or add</h3>
              </div>
              <div className="flex gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-[10px]"
                  onClick={() => {
                    setShowAddPlot((v) => !v);
                    setShowAddFeature(false);
                  }}
                >
                  <Plus className="w-3 h-3" /> Plot
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-[10px]"
                  onClick={() => {
                    setShowAddFeature((v) => !v);
                    setShowAddPlot(false);
                  }}
                >
                  <Plus className="w-3 h-3" /> Road
                </Button>
              </div>
            </div>

            {showAddPlot ? (
              <div className="my-2 p-2 rounded border bg-background space-y-2">
                <input
                  className="blueprint-input"
                  placeholder="Plot number (e.g. 105)"
                  value={newPlotNumber}
                  onChange={(e) => setNewPlotNumber(e.target.value)}
                />
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    className="flex-1 h-7 text-[10px]"
                    disabled={busy || !newPlotNumber.trim()}
                    onClick={handleCreatePlot}
                  >
                    Create plot
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 text-[10px]"
                    onClick={() => setShowAddPlot(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}

            {showAddFeature ? (
              <div className="my-2 p-2 rounded border bg-background space-y-2">
                <select
                  className="blueprint-select w-full"
                  value={newFeatureType}
                  onChange={(e) => setNewFeatureType(e.target.value as SurveyFeatureType)}
                >
                  <option value="road">Road</option>
                  <option value="pathway">Pathway</option>
                  <option value="canal">Canal</option>
                  <option value="river_stream">River / Stream</option>
                  <option value="park_green_area">Park / Green Area</option>
                  <option value="water_body">Water Body</option>
                  <option value="building">Building</option>
                  <option value="boundary_wall">Boundary Wall</option>
                  <option value="layout_boundary">Layout Boundary</option>
                </select>
                <input
                  className="blueprint-input"
                  placeholder="Label (e.g. 12M Wide Road)"
                  value={newFeatureLabel}
                  onChange={(e) => setNewFeatureLabel(e.target.value)}
                />
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    className="flex-1 h-7 text-[10px]"
                    disabled={busy}
                    onClick={handleCreateFeature}
                  >
                    Create feature
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 text-[10px]"
                    onClick={() => setShowAddFeature(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto mt-2">
              {plots.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onSelectPlot(p)}
                  className={`canvas-toolbar-chip ${selectedPlot?.id === p.id ? 'is-active' : ''}`}
                >
                  Plot {p.plot_number || '?'}
                </button>
              ))}
              {features.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => onSelectFeature(f)}
                  className={`canvas-toolbar-chip ${selectedFeature?.id === f.id ? 'is-active' : ''}`}
                >
                  {f.feature_type === 'road' ? 'Road' : featureTypeLabel(f.feature_type)}:{' '}
                  {f.label || 'unnamed'}
                </button>
              ))}
            </div>
          </div>

          <div className="inspector-section">
            <div className="inspector-title-row">
              <div>
                <p className="inspector-eyebrow">GEOMETRY EDITOR</p>
                <h3>Boundary points</h3>
              </div>
              <span className="point-count">{editPoints.length} pts</span>
            </div>
            <p className="inspector-description">
              Drag points on the image or fine-tune coordinates below.
            </p>
            <div className="vertex-selector" role="group" aria-label="Select a boundary point">
              {editPoints.map((_, idx) => (
                <Button
                  key={`pt-${idx}`}
                  variant="ghost"
                  size="sm"
                  className={`vertex-chip ${selectedVertex === idx ? 'vertex-chip-selected' : ''}`}
                  onClick={() => onSelectVertex(idx)}
                >
                  {String(idx + 1).padStart(2, '0')}
                </Button>
              ))}
            </div>

            {activeVertex ? (
              <div className="coordinate-fields">
                <label className="coordinate-field">
                  <span>
                    X <span>(px)</span>
                  </span>
                  <input
                    type="number"
                    value={Math.round(activeVertex[0])}
                    onChange={(e) => {
                      const val = e.currentTarget.valueAsNumber;
                      if (!Number.isFinite(val) || selectedVertex === null) return;
                      onCommitEditPoints(
                        editPoints.map((pt, i) => (i === selectedVertex ? [val, pt[1]] : pt)),
                      );
                    }}
                  />
                </label>
                <label className="coordinate-field">
                  <span>
                    Y <span>(px)</span>
                  </span>
                  <input
                    type="number"
                    value={Math.round(activeVertex[1])}
                    onChange={(e) => {
                      const val = e.currentTarget.valueAsNumber;
                      if (!Number.isFinite(val) || selectedVertex === null) return;
                      onCommitEditPoints(
                        editPoints.map((pt, i) => (i === selectedVertex ? [pt[0], val] : pt)),
                      );
                    }}
                  />
                </label>
              </div>
            ) : null}

            <div className="edit-measurement-row">
              <span>Estimated area</span>
              <strong>{areaLabel}</strong>
            </div>
            <div className="edit-measurement-row">
              <span>Perimeter</span>
              <strong>{perimLabel}</strong>
            </div>

            {notice ? (
              <p className={`upload-notice upload-notice-${notice.tone}`} role="status">
                {notice.text}
              </p>
            ) : null}

            <Button className="w-full mt-4" onClick={handleSaveBoundary} disabled={busy}>
              <Check aria-hidden="true" /> {busy ? 'Saving…' : 'Save manual boundary'}
            </Button>

            <div className="flex gap-2 mt-2">
              <Button
                variant="outline"
                size="sm"
                className="flex-1 h-7 text-[10px]"
                onClick={handleUndoRevision}
                disabled={busy}
              >
                <Undo2 className="w-3 h-3" /> Undo DB
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="flex-1 h-7 text-[10px]"
                onClick={handleRedoRevision}
                disabled={busy}
              >
                <Redo2 className="w-3 h-3" /> Redo DB
              </Button>
            </div>
          </div>

          {selectedPlot || selectedFeature ? (
            <div className="inspector-section">
              <p className="inspector-eyebrow mb-2">
                {selectedPlot ? 'PLOT LABEL' : 'FEATURE METADATA'}
              </p>
              {selectedPlot ? (
                <div className="flex gap-1.5">
                  <input
                    className="blueprint-input blueprint-input-mono flex-1"
                    value={plotLabelInput}
                    onChange={(e) => setPlotLabelInput(e.target.value)}
                    placeholder="Plot number"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-8 text-[10px]"
                    disabled={busy || !plotLabelInput.trim()}
                    onClick={handleSaveLabel}
                  >
                    Save
                  </Button>
                </div>
              ) : (
                <div className="space-y-2">
                  <select
                    className="blueprint-select w-full"
                    value={featTypeInput}
                    onChange={(e) => setFeatTypeInput(e.target.value as SurveyFeatureType)}
                  >
                    <option value="road">Road</option>
                    <option value="pathway">Pathway</option>
                    <option value="canal">Canal</option>
                    <option value="river_stream">River / Stream</option>
                    <option value="park_green_area">Park / Green Area</option>
                    <option value="water_body">Water Body</option>
                    <option value="building">Building</option>
                    <option value="boundary_wall">Boundary Wall</option>
                    <option value="layout_boundary">Layout Boundary</option>
                    <option value="unknown_feature">Unknown Feature</option>
                  </select>
                  <div className="flex gap-1.5">
                    <input
                      className="blueprint-input flex-1"
                      value={featLabelInput}
                      onChange={(e) => setFeatLabelInput(e.target.value)}
                      placeholder="Feature label"
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-8 text-[10px]"
                      disabled={busy}
                      onClick={handleSaveLabel}
                    >
                      Save
                    </Button>
                  </div>
                </div>
              )}
              <div className="mt-3 pt-3 border-t flex flex-wrap items-center justify-between gap-2">
                {!confirmDelete ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full h-8 text-[11px] text-destructive border-destructive/30 hover:bg-destructive/10 hover:text-destructive"
                    disabled={busy}
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>
                      {selectedPlot
                        ? `Delete Plot${selectedPlot.plot_number ? ` ${selectedPlot.plot_number}` : ''}`
                        : `Delete ${selectedFeature?.feature_type === 'road' ? 'Road' : 'Feature'}`}
                    </span>
                  </Button>
                ) : (
                  <div className="w-full flex flex-wrap gap-1.5">
                    <Button
                      variant="destructive"
                      size="sm"
                      className="flex-1 min-w-[110px] h-8 text-[11px]"
                      disabled={busy}
                      onClick={handleDeleteSelected}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{busy ? 'Deleting…' : 'Confirm delete'}</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 text-[11px]"
                      disabled={busy}
                      onClick={() => setConfirmDelete(false)}
                    >
                      Cancel
                    </Button>
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {stage === 'calibrate' ? (
        <div className="inspector-section">
          <div className="inspector-title-row">
            <div>
              <p className="inspector-eyebrow">CALIBRATION</p>
              <h3>Fine-tune the plot</h3>
            </div>
            <span className="calibration-chip">
              <Ruler aria-hidden="true" /> {isCalibrated ? 'Calibrated' : 'Image space'}
            </span>
          </div>
          <p className="inspector-description">
            Click two endpoints of a known survey line on the image, then enter its real distance in metres.
          </p>

          <label className="coordinate-field mb-3">
            <span>Known distance (metres)</span>
            <input
              type="number"
              min="0.01"
              step="any"
              placeholder="e.g. 30.0"
              value={knownDistance}
              onChange={(e) => setKnownDistance(e.target.value)}
            />
          </label>

          <label className="range-setting range-setting-rotation">
            <span className="range-heading">
              <span>Preview rotation</span>
              <strong>{calibRotation.toFixed(1)}°</strong>
            </span>
            <input
              type="range"
              min="-12"
              max="12"
              step="0.1"
              value={calibRotation}
              onChange={(e) => onCalibRotationChange(e.currentTarget.valueAsNumber)}
            />
            <span className="range-ends">
              <span>−12°</span>
              <span>+12°</span>
            </span>
          </label>

          <div className="calibration-summary">
            <div>
              <span>Status</span>
              <strong className={isCalibrated ? 'summary-good' : ''}>
                {analysis.calibration?.status ?? 'uncalibrated'}
              </strong>
            </div>
            <div>
              <span>Scale factor</span>
              <strong>
                {analysis.calibration?.scale_factor_px_per_m
                  ? `${analysis.calibration.scale_factor_px_per_m.toFixed(2)} px/m`
                  : 'Not set'}
              </strong>
            </div>
            <div>
              <span>Residual error</span>
              <strong className="summary-good">
                {analysis.calibration?.residual_error != null
                  ? analysis.calibration.residual_error.toFixed(3)
                  : '—'}
              </strong>
            </div>
          </div>

          {notice ? (
            <p className={`upload-notice upload-notice-${notice.tone}`} role="status">
              {notice.text}
            </p>
          ) : null}

          <div className="calibration-actions space-y-2">
            <Button
              className="w-full"
              disabled={busy || !calibPoints[0] || !calibPoints[1] || !knownDistance}
              onClick={handleSaveCalibration}
            >
              {busy ? 'Saving…' : 'Save manual calibration'}
            </Button>
            {!analysis.calibration?.is_manual &&
            analysis.calibration?.status &&
            analysis.calibration.status !== 'uncalibrated' ? (
              <Button
                variant="outline"
                className="w-full"
                disabled={busy}
                onClick={handleConfirmAutoCalibration}
              >
                Confirm auto calibration
              </Button>
            ) : null}
            <Button variant="ghost" className="w-full" onClick={onResetCalibrationView}>
              Reset view
            </Button>
          </div>
        </div>
      ) : null}

      {stage === 'export' ? (
        <div className="inspector-section">
          <div className="inspector-title-row">
            <div>
              <p className="inspector-eyebrow">FINAL OUTPUT</p>
              <h3>Export layout</h3>
            </div>
            <span className="export-ready-chip">
              {exportBlocked ? (
                <>
                  <AlertTriangle aria-hidden="true" /> Blocked
                </>
              ) : (
                <>
                  <Check aria-hidden="true" />{' '}
                  {currentExportStatus?.status === 'warning' ? 'Warnings' : 'Ready'}
                </>
              )}
            </span>
          </div>
          <p className="inspector-description">
            Configure export layers below and download publication, CAD, or GIS outputs.
          </p>

          {/* Export Settings */}
          <div className="mb-3 p-2.5 rounded border bg-background space-y-2 text-[11px]">
            <p className="inspector-eyebrow">EXPORT SETTINGS</p>
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span>AI-detected plots</span>
              <input
                type="checkbox"
                checked={includeAiPlots}
                onChange={(e) => setIncludeAiPlots(e.target.checked)}
              />
            </label>
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span>Manually edited plots</span>
              <input
                type="checkbox"
                checked={includeManualPlots}
                onChange={(e) => setIncludeManualPlots(e.target.checked)}
              />
            </label>
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span>Roads &amp; site features</span>
              <input
                type="checkbox"
                checked={includeFeatures}
                onChange={(e) => setIncludeFeatures(e.target.checked)}
              />
            </label>
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span>Plot labels &amp; dimensions</span>
              <input
                type="checkbox"
                checked={includeLabels}
                onChange={(e) => setIncludeLabels(e.target.checked)}
              />
            </label>
            <label className="flex items-center justify-between gap-2">
              <span>PNG resolution</span>
              <select
                className="blueprint-select h-7 text-[10px]"
                value={pngWidth}
                onChange={(e) => setPngWidth(Number(e.target.value))}
              >
                <option value={1200}>1200 px</option>
                <option value={2000}>2000 px</option>
                <option value={3200}>3200 px</option>
              </select>
            </label>
          </div>

          {exportBlocked && currentExportStatus?.reasons?.length ? (
            <div className="upload-notice upload-notice-error mb-3 space-y-1">
              <strong>Export blocked:</strong>
              {currentExportStatus.reasons.slice(0, 3).map((r: string, idx: number) => (
                <div key={idx}>• {r}</div>
              ))}
            </div>
          ) : null}
          {!exportBlocked && currentExportStatus?.warnings?.length ? (
            <div className="upload-notice upload-notice-info mb-3 space-y-1">
              <strong>{currentExportStatus.warnings.length} validation warning(s):</strong>
              {currentExportStatus.warnings.slice(0, 2).map((w: string, idx: number) => (
                <div key={idx}>• {w}</div>
              ))}
            </div>
          ) : null}

          <div className="export-options">
            <Button
              variant="ghost"
              size="sm"
              className="export-option"
              disabled={busy || exportBlocked}
              onClick={() => handleExportFormat('png')}
            >
              <span className="export-option-icon">
                <FileImage aria-hidden="true" />
              </span>
              <span className="export-option-copy">
                <strong>PNG image</strong>
                <small>{pngWidth}px raster · AI &amp; manual plots</small>
              </span>
              <ArrowDownToLine aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="export-option"
              disabled={busy || exportBlocked}
              onClick={() => handleExportFormat('svg')}
            >
              <span className="export-option-icon">
                <Layers2 aria-hidden="true" />
              </span>
              <span className="export-option-copy">
                <strong>SVG vector</strong>
                <small>Editable at any size</small>
              </span>
              <ArrowDownToLine aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="export-option"
              disabled={busy || exportBlocked}
              onClick={() => handleExportFormat('pdf')}
            >
              <span className="export-option-icon">
                <FileText aria-hidden="true" />
              </span>
              <span className="export-option-copy">
                <strong>PDF document</strong>
                <small>A4 landscape survey sheet</small>
              </span>
              <ArrowDownToLine aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="export-option"
              disabled={busy || exportBlocked}
              onClick={() => handleExportFormat('geojson')}
            >
              <span className="export-option-icon">
                <FileCode2 aria-hidden="true" />
              </span>
              <span className="export-option-copy">
                <strong>GeoJSON</strong>
                <small>GIS data (QGIS, ArcGIS)</small>
              </span>
              <ArrowDownToLine aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="export-option"
              disabled={busy || exportBlocked}
              onClick={() => handleExportFormat('dxf')}
            >
              <span className="export-option-icon">
                <Layers2 aria-hidden="true" />
              </span>
              <span className="export-option-copy">
                <strong>DXF CAD</strong>
                <small>AutoCAD / LibreCAD layers</small>
              </span>
              <ArrowDownToLine aria-hidden="true" />
            </Button>
          </div>

          {notice ? (
            <p className={`upload-notice upload-notice-${notice.tone}`} role="status">
              {notice.text}
            </p>
          ) : null}

          <div className="export-summary">
            <p className="inspector-eyebrow">INCLUDED IN EXPORT</p>
            <p>
              <Check aria-hidden="true" />{' '}
              {includeAiPlots && includeManualPlots
                ? 'AI-detected & manually edited plots'
                : includeAiPlots
                  ? 'AI-detected plots only'
                  : includeManualPlots
                    ? 'Manual plots only'
                    : 'No plot layers selected'}
            </p>
            <p>
              <Check aria-hidden="true" /> {isCalibrated ? 'Calibrated metres' : 'Image pixel coordinates'}
            </p>
            <p>
              <Check aria-hidden="true" /> {includeFeatures ? 'Roads & surrounding features' : 'Features excluded'}
            </p>
          </div>
        </div>
      ) : null}
    </aside>
  );
}
