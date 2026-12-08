import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  CircleHelp,
  Compass,
  Download,
  MapPinned,
  MoreHorizontal,
  Move,
  Ruler,
  ScanLine,
  Sparkles,
  Upload,
  type LucideIcon,
} from 'lucide-react';
import {
  checkHealth,
  createProject,
  getAnalysisResult,
  triggerAnalysis,
  uploadSurveyImage,
} from './api/client';
import { Button } from './components/ui/button';
import { InspectorPanel } from './components/studio/InspectorPanel';
import { PlotCanvasStage, type Point2D, type WorkflowStep } from './components/studio/PlotCanvasStage';
import {
  BatchCompareView,
  ReviewQueueView,
  SettingsView,
  UsageAnalyticsView,
} from './components/studio/SecondaryViews';
import { PlotDashboardView } from './components/studio/PlotDashboardView';
import { StudioSidebar, type AppView } from './components/studio/StudioSidebar';
import { StudioTopbar } from './components/studio/StudioTopbar';
import { AnalyzeStage, UploadStage } from './components/studio/UploadAnalyzeStages';
import { useAnalysisStore } from './store/analysisStore';
import type { Plot, SurveyFeature } from './types';

const POLLING_INTERVAL_MS = 1800;
const MAX_POLL_ATTEMPTS = 300;

const WORKFLOW_STEPS: { id: WorkflowStep; label: string; icon: LucideIcon }[] = [
  { id: 'upload', label: 'Upload', icon: Upload },
  { id: 'analyze', label: 'Analyze', icon: Sparkles },
  { id: 'review', label: 'Review', icon: ScanLine },
  { id: 'edit', label: 'Edit geometry', icon: Move },
  { id: 'calibrate', label: 'Calibrate', icon: Ruler },
  { id: 'export', label: 'Export', icon: Download },
];

function mapLegacyTabToStep(tab?: string | null): WorkflowStep {
  if (!tab) return 'review';
  if (tab === 'upload') return 'upload';
  if (tab === 'analysis' || tab === 'analyze') return 'analyze';
  if (tab === 'edit' || tab === 'correction') return 'edit';
  if (tab === 'calibration' || tab === 'calibrate') return 'calibrate';
  if (tab === 'export') return 'export';
  return 'review';
}

function initialPointsForTarget(
  plot: Plot | null,
  feature: SurveyFeature | null,
): { pts: Point2D[]; shape: 'Polygon' | 'LineString' } {
  if (plot?.geometry?.pixel_coordinates?.length) {
    return {
      pts: plot.geometry.pixel_coordinates.map(([x, y]) => [x, y]),
      shape: 'Polygon',
    };
  }
  if (feature?.geometry?.coordinates) {
    const geom = feature.geometry;
    if (geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
      return {
        pts: (geom.coordinates as number[][]).map(([x, y]) => [x, y]),
        shape: 'LineString',
      };
    }
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates) && geom.coordinates.length > 0) {
      return {
        pts: (geom.coordinates[0] as number[][]).map(([x, y]) => [x, y]),
        shape: 'Polygon',
      };
    }
  }
  return { pts: [], shape: 'Polygon' };
}

export default function App() {
  const store = useAnalysisStore();
  const pollCount = useRef(0);
  const runToken = useRef(0);
  const initialLoadRef = useRef<string | null>(null);
  const svgExportRef = useRef<SVGSVGElement | null>(null);

  const [view, setView] = useState<AppView>('workspace');
  const [stage, setStage] = useState<WorkflowStep>('upload');
  const [serviceReady, setServiceReady] = useState<boolean | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Edit geometry synchronized state
  const [editHistory, setEditHistory] = useState<Point2D[][]>([[]]);
  const [editHistoryIdx, setEditHistoryIdx] = useState(0);
  const [selectedVertex, setSelectedVertex] = useState<number | null>(null);
  const [editTool, setEditTool] = useState<'select' | 'add'>('select');
  const [featureShape, setFeatureShape] = useState<'Polygon' | 'LineString'>('Polygon');

  // Calibration state
  const [calibPoints, setCalibPoints] = useState<[Point2D | null, Point2D | null]>([null, null]);
  const [calibRotation, setCalibRotation] = useState(0);

  const recheckHealth = useCallback(() => {
    checkHealth()
      .then(() => setServiceReady(true))
      .catch(() => setServiceReady(false));
  }, []);

  useEffect(() => {
    recheckHealth();
  }, [recheckHealth]);

  // Sync edit canvas points whenever selected plot/feature changes
  const syncEditTarget = useCallback((plot: Plot | null, feature: SurveyFeature | null) => {
    const { pts, shape } = initialPointsForTarget(plot, feature);
    setEditHistory([pts]);
    setEditHistoryIdx(0);
    setSelectedVertex(pts.length > 0 ? 0 : null);
    setFeatureShape(shape);
    setEditTool(pts.length === 0 ? 'add' : 'select');
  }, []);

  const handleSelectPlot = useCallback(
    (plot: Plot) => {
      store.setSelectedPlot(plot);
      syncEditTarget(plot, null);
    },
    [store, syncEditTarget],
  );

  const handleSelectFeature = useCallback(
    (feature: SurveyFeature) => {
      store.setSelectedFeature(feature);
      syncEditTarget(null, feature);
    },
    [store, syncEditTarget],
  );

  const commitEditPoints = useCallback(
    (nextPts: Point2D[]) => {
      setEditHistory((prev) => {
        const sliced = prev.slice(0, editHistoryIdx + 1);
        sliced.push(nextPts);
        setEditHistoryIdx(sliced.length - 1);
        return sliced;
      });
    },
    [editHistoryIdx],
  );

  const monitorDocument = useCallback(
    (documentId: string, token: number) => {
      pollCount.current = 0;
      let busy = false;
      const intervalId = setInterval(async () => {
        if (runToken.current !== token || busy) return;
        busy = true;
        pollCount.current += 1;
        try {
          const result = await getAnalysisResult(documentId);
          if (runToken.current !== token) return;
          store.setAnalysis(result);
          if (['completed', 'partial'].includes(result.status)) {
            clearInterval(intervalId);
            store.setPollingInterval(null);
            store.setPhase('complete');
            setStage('review');
            const firstPlot = result.plots.find((p) => p.is_target) || result.plots[0] || null;
            syncEditTarget(firstPlot, null);
          } else if (result.status === 'failed') {
            clearInterval(intervalId);
            store.setPollingInterval(null);
            store.setPhase('error');
            store.setUploadError(result.error_message || 'Analysis failed.');
          } else if (pollCount.current > MAX_POLL_ATTEMPTS) {
            clearInterval(intervalId);
            store.setPollingInterval(null);
            store.setPhase('error');
            store.setUploadError('Analysis timed out. Check the backend service and retry.');
          }
        } catch {
          if (runToken.current !== token) return;
          if (pollCount.current > MAX_POLL_ATTEMPTS) {
            clearInterval(intervalId);
            store.setPollingInterval(null);
            store.setPhase('error');
            store.setUploadError('Could not retrieve analysis status.');
          }
        } finally {
          busy = false;
        }
      }, POLLING_INTERVAL_MS);
      store.setPollingInterval(intervalId);
    },
    [store, syncEditTarget],
  );

  const handleFileSelected = useCallback(
    async (file: File) => {
      const token = ++runToken.current;
      const requestedPlot = store.targetPlotNumber.trim();
      const previousDocId = store.upload.documentId;
      let projectId =
        store.projectId && store.projectId !== 'all-surveys' && !previousDocId
          ? store.projectId
          : null;
      store.resetAll();
      store.setFile(file);
      store.setPhase('uploading');
      setView('workspace');

      try {
        if (!projectId) {
          const projectName = file.name.replace(/\.[^.]+$/, '').slice(0, 255) || 'Survey project';
          const project = await createProject(projectName);
          if (runToken.current !== token) return;
          projectId = project.id;
        }
        store.setProjectId(projectId);
        store.setUploading(true);

        const upload = await uploadSurveyImage(file, projectId, store.setUploadProgress);
        if (runToken.current !== token) return;
        store.setDocumentId(upload.document_id);
        store.setUploading(false);
        window.dispatchEvent(new Event('plotline:refresh-projects'));

        store.setPhase('analyzing');
        setStage('analyze');
        await triggerAnalysis(upload.document_id, requestedPlot || undefined);
        if (runToken.current !== token) return;
        monitorDocument(upload.document_id, token);
      } catch (err: unknown) {
        if (runToken.current !== token) return;
        store.setUploading(false);
        store.setPhase('error');
        const msg = err instanceof Error ? err.message : 'Upload or analysis could not start.';
        store.setUploadError(msg);
      }
    },
    [store, monitorDocument],
  );

  const handleDocumentSelect = useCallback(
    async (documentId: string, projectId: string, targetTab?: string) => {
      const token = ++runToken.current;
      const s = useAnalysisStore.getState();
      s.resetAll();
      s.setProjectId(projectId);
      s.setDocumentId(documentId);
      s.setPhase('analyzing');
      setView('workspace');
      setStage(mapLegacyTabToStep(targetTab));
      try {
        const result = await getAnalysisResult(documentId);
        if (runToken.current !== token) return;
        s.setAnalysis(result);
        const firstPlot = result.plots.find((p) => p.is_target) || result.plots[0] || null;
        syncEditTarget(firstPlot, null);
        if (result.status === 'completed' || result.status === 'partial') {
          s.setPhase('complete');
          if (!targetTab) setStage('review');
        } else if (result.status === 'failed') {
          s.setPhase('error');
          s.setUploadError(result.error_message || 'This survey analysis failed.');
          setStage('analyze');
        } else {
          if (result.status === 'not_started') await triggerAnalysis(documentId);
          if (runToken.current !== token) return;
          setStage('analyze');
          monitorDocument(documentId, token);
        }
      } catch (err) {
        if (runToken.current !== token) return;
        s.setPhase('error');
        s.setUploadError(err instanceof Error ? err.message : 'Saved survey could not be opened.');
      }
    },
    [monitorDocument, syncEditTarget],
  );

  const handleReanalyze = useCallback(async () => {
    if (!store.upload.documentId) return;
    const token = ++runToken.current;
    store.setPhase('analyzing');
    setStage('analyze');
    try {
      await triggerAnalysis(
        store.upload.documentId,
        store.targetPlotNumber.trim() || undefined,
        true,
      );
      if (runToken.current !== token) return;
      monitorDocument(store.upload.documentId, token);
    } catch (err) {
      store.setPhase('error');
      store.setUploadError(err instanceof Error ? err.message : 'Re-analysis failed.');
    }
  }, [store, monitorDocument]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const docId = params.get('document_id') || params.get('docId') || params.get('doc');
    const tabParam = params.get('tab');
    if (docId && initialLoadRef.current !== docId) {
      initialLoadRef.current = docId;
      handleDocumentSelect(docId, '', tabParam ?? undefined);
    }
  }, [handleDocumentSelect]);

  useEffect(
    () => () => {
      if (store.pollingIntervalId) clearInterval(store.pollingIntervalId);
    },
    [store.pollingIntervalId],
  );

  const { analysis, phase, upload, selectedPlot, selectedFeature } = store;
  const isRunning = phase === 'uploading' || phase === 'analyzing';
  const hasAnalysis = !!analysis && (phase === 'complete' || phase === 'error');

  const openQueueCount = useMemo(() => {
    if (!analysis) return 0;
    const plotIssues = analysis.plots.filter(
      (p) =>
        p.validation?.status === 'warning' ||
        p.validation?.status === 'error' ||
        p.status === 'uncertain' ||
        !p.geometry?.pixel_coordinates?.length,
    ).length;
    const featIssues = analysis.features.filter(
      (f) => (f.review_required || !!f.warning) && f.review_status !== 'confirmed' && f.review_status !== 'rejected',
    ).length;
    return plotIssues + featIssues;
  }, [analysis]);

  const currentPageTitle = useMemo(() => {
    if (view === 'dashboard') return 'Plot dashboard';
    if (view === 'compare') return 'Batch compare';
    if (view === 'queue') return 'Review queue';
    if (view === 'usage') return 'Usage analytics';
    if (view === 'settings') return 'Settings';
    if (upload.file?.name) return upload.file.name.replace(/\.[^.]+$/, '');
    if (analysis?.document_id) return `Survey ${analysis.document_id.slice(0, 8)}`;
    return 'New survey';
  }, [view, upload.file, analysis]);

  const startUploadFlow = () => {
    store.resetAll();
    store.setProjectId(null);
    setView('workspace');
    setStage('upload');
  };

  const currentStepIndex = WORKFLOW_STEPS.findIndex((s) => s.id === stage);
  const plotStage = stage === 'review' || stage === 'edit' || stage === 'calibrate' || stage === 'export';
  const isCalibrated =
    !!analysis?.calibration?.scale_factor_px_per_m &&
    analysis.calibration?.status !== 'uncalibrated';

  return (
    <div className="workspace-root">
      <StudioSidebar
        view={view}
        onNavigate={setView}
        activeProjectId={store.projectId}
        activeDocumentId={upload.documentId}
        onProjectSelect={store.setProjectId}
        onDocumentSelect={(docId, projId) => handleDocumentSelect(docId, projId)}
        onUploadClick={startUploadFlow}
        openQueueCount={openQueueCount}
        currentFileName={upload.file?.name ?? null}
      />

      {mobileNavOpen ? (
        <div className="mobile-nav-layer">
          <Button
            className="mobile-nav-scrim"
            variant="ghost"
            aria-label="Close navigation"
            onClick={() => setMobileNavOpen(false)}
          />
          <StudioSidebar
            view={view}
            onNavigate={setView}
            activeProjectId={store.projectId}
            activeDocumentId={upload.documentId}
            onProjectSelect={store.setProjectId}
            onDocumentSelect={(docId, projId) => handleDocumentSelect(docId, projId)}
            onUploadClick={startUploadFlow}
            openQueueCount={openQueueCount}
            currentFileName={upload.file?.name ?? null}
            onClose={() => setMobileNavOpen(false)}
            mobile
          />
        </div>
      ) : null}

      <div className="workspace-main">
        <StudioTopbar
          currentPageTitle={currentPageTitle}
          serviceReady={serviceReady}
          openQueueCount={openQueueCount}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onUploadClick={startUploadFlow}
          onOpenQueue={() => setView('queue')}
        />

        <main className="workspace-content">
          {view === 'workspace' ? (
            <>
              <div className="project-heading">
                <div className="project-heading-copy">
                  <div className="project-overline">
                    <span>SURVEY PROJECT</span>
                    <span>·</span>
                    <span>{analysis ? analysis.status.toUpperCase() : 'READY'}</span>
                  </div>
                  <div className="project-title-line">
                    <h1>
                      {currentPageTitle}{' '}
                      {selectedPlot?.plot_number ? <span>— Plot {selectedPlot.plot_number}</span> : null}
                    </h1>
                    {analysis ? (
                      <span className="sample-tag">
                        <span /> {analysis.plots.length} PLOTS · {analysis.features.length} FEATURES
                      </span>
                    ) : null}
                  </div>
                  <p>
                    {analysis
                      ? `${analysis.plots.filter((p) => p.geometry?.pixel_coordinates?.length).length} reconstructed polygons`
                      : 'Upload a scanned plot layout or blueprint to start'}
                    <span>·</span>
                    {isCalibrated && analysis?.calibration?.scale_factor_px_per_m
                      ? `Calibrated ${analysis.calibration.scale_factor_px_per_m.toFixed(1)} px/m`
                      : 'Image pixel coordinates'}
                  </p>
                </div>

                <div className="project-heading-actions">
                  <Button
                    variant="outline"
                    size="icon"
                    aria-label="Open Batch compare"
                    title="Open Batch compare"
                    onClick={() => setView('compare')}
                  >
                    <MoreHorizontal aria-hidden="true" />
                  </Button>
                  <Button
                    disabled={!hasAnalysis}
                    onClick={() => setStage('export')}
                  >
                    <Download aria-hidden="true" />
                    <span className="export-layout-label">Export layout</span>
                  </Button>
                </div>
              </div>

              {/* 6-step Workflow Stepper */}
              <nav className="workflow-stepper" aria-label="Survey workflow">
                {WORKFLOW_STEPS.map((step, index) => {
                  const Icon = step.icon;
                  const isComplete = index < currentStepIndex;
                  const isCurrent = step.id === stage;
                  const canVisit = step.id === 'upload' || (step.id === 'analyze' && (isRunning || hasAnalysis)) || hasAnalysis;
                  return (
                    <div className="workflow-step-wrap" key={step.id}>
                      <Button
                        variant="ghost"
                        disabled={!canVisit}
                        className={`workflow-step ${isCurrent ? 'workflow-step-current' : ''} ${
                          isComplete ? 'workflow-step-complete' : ''
                        }`}
                        aria-current={isCurrent ? 'step' : undefined}
                        onClick={() => {
                          if (step.id === 'edit') {
                            syncEditTarget(selectedPlot, selectedFeature);
                          }
                          setStage(step.id);
                        }}
                      >
                        <span className="workflow-step-icon">
                          {isComplete ? <Check aria-hidden="true" /> : <Icon aria-hidden="true" />}
                        </span>
                        <span className="workflow-step-label">{step.label}</span>
                      </Button>
                      {index < WORKFLOW_STEPS.length - 1 ? (
                        <span
                          className={`workflow-connector ${isComplete ? 'workflow-connector-complete' : ''}`}
                          aria-hidden="true"
                        />
                      ) : null}
                    </div>
                  );
                })}
              </nav>

              <div className="workspace-editor-grid">
                <div className="workspace-canvas-column">
                  {stage === 'upload' ? (
                    <UploadStage
                      onFileSelected={handleFileSelected}
                      isUploading={upload.isUploading}
                      uploadProgress={upload.uploadProgress}
                      error={upload.uploadError}
                      selectedFile={upload.file}
                      hasAnalysis={hasAnalysis}
                      onContinueToAnalyze={() => setStage('analyze')}
                    />
                  ) : null}

                  {stage === 'analyze' ? (
                    <AnalyzeStage
                      analysis={analysis}
                      fileName={upload.file?.name ?? null}
                      isRunning={isRunning}
                      phase={phase}
                      onUploadClick={startUploadFlow}
                      onReanalyze={handleReanalyze}
                      onOpenReview={() => setStage('review')}
                    />
                  ) : null}

                  {plotStage && analysis ? (
                    <PlotCanvasStage
                      stage={stage}
                      analysis={analysis}
                      selectedPlot={selectedPlot}
                      selectedFeature={selectedFeature}
                      onSelectPlot={handleSelectPlot}
                      onSelectFeature={handleSelectFeature}
                      editPoints={editHistory[editHistoryIdx] ?? []}
                      originalEditPoints={editHistory[0] ?? []}
                      selectedVertex={selectedVertex}
                      onSelectVertex={setSelectedVertex}
                      onCommitEditPoints={commitEditPoints}
                      canUndoEdit={editHistoryIdx > 0}
                      canRedoEdit={editHistoryIdx < editHistory.length - 1}
                      onUndoEdit={() => setEditHistoryIdx((i) => Math.max(0, i - 1))}
                      onRedoEdit={() =>
                        setEditHistoryIdx((i) => Math.min(editHistory.length - 1, i + 1))
                      }
                      editTool={editTool}
                      onEditToolChange={setEditTool}
                      featureShape={featureShape}
                      onFeatureShapeChange={setFeatureShape}
                      calibPoints={calibPoints}
                      onCalibPointsChange={setCalibPoints}
                      calibRotation={calibRotation}
                      svgExportRef={svgExportRef}
                    />
                  ) : null}
                </div>

                <InspectorPanel
                  stage={stage}
                  analysis={analysis}
                  documentId={upload.documentId}
                  selectedPlot={selectedPlot}
                  selectedFeature={selectedFeature}
                  onSelectPlot={handleSelectPlot}
                  onSelectFeature={handleSelectFeature}
                  onAnalysisUpdated={(next) => {
                    store.setAnalysis(next);
                    const updatedPlot = next.plots.find((p) => p.id === selectedPlot?.id) || null;
                    const updatedFeat = next.features.find((f) => f.id === selectedFeature?.id) || null;
                    if (updatedPlot || updatedFeat) {
                      syncEditTarget(updatedPlot, updatedFeat);
                    }
                  }}
                  onStageChange={(nextStep) => {
                    if (nextStep === 'edit') {
                      syncEditTarget(selectedPlot, selectedFeature);
                    }
                    setStage(nextStep);
                  }}
                  targetPlotNumber={store.targetPlotNumber}
                  onTargetPlotNumberChange={store.setTargetPlotNumber}
                  uploadedFileName={upload.file?.name ?? null}
                  editPoints={editHistory[editHistoryIdx] ?? []}
                  selectedVertex={selectedVertex}
                  onSelectVertex={setSelectedVertex}
                  onCommitEditPoints={commitEditPoints}
                  onEditToolChange={setEditTool}
                  featureShape={featureShape}
                  calibPoints={calibPoints}
                  calibRotation={calibRotation}
                  onCalibRotationChange={setCalibRotation}
                  onResetCalibrationView={() => {
                    setCalibPoints([null, null]);
                    setCalibRotation(0);
                  }}
                  svgExportRef={svgExportRef}
                />
              </div>

              {plotStage && analysis ? (
                <div className="workspace-bottom-strip">
                  <div className="bottom-strip-item">
                    <span className="bottom-strip-icon bottom-strip-green">
                      <Compass aria-hidden="true" />
                    </span>
                    <div>
                      <span>Coordinate system</span>
                      <strong>{isCalibrated ? 'Local Survey · Metres' : 'Image Pixel Space'}</strong>
                    </div>
                  </div>
                  <span className="bottom-strip-divider" />
                  <div className="bottom-strip-item">
                    <span className="bottom-strip-icon bottom-strip-amber">
                      <Ruler aria-hidden="true" />
                    </span>
                    <div>
                      <span>Survey scale</span>
                      <strong>
                        {isCalibrated && analysis.calibration?.scale_factor_px_per_m
                          ? `${analysis.calibration.scale_factor_px_per_m.toFixed(2)} px/m`
                          : 'Uncalibrated'}
                      </strong>
                    </div>
                  </div>
                  <span className="bottom-strip-divider" />
                  <div className="bottom-strip-item">
                    <span className="bottom-strip-icon bottom-strip-blue">
                      <MapPinned aria-hidden="true" />
                    </span>
                    <div>
                      <span>Detected plots</span>
                      <strong>
                        {analysis.plots.length} total{' '}
                        <span className="strip-subtle">· {openQueueCount} flagged</span>
                      </strong>
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="bottom-strip-link"
                    onClick={() => setStage('calibrate')}
                  >
                    Calibration details <ArrowRight aria-hidden="true" />
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}

          {view === 'dashboard' ? (
            <PlotDashboardView
              analysis={analysis}
              selectedPlot={selectedPlot}
              onSelectPlot={handleSelectPlot}
              onEditPlot={(plot) => {
                handleSelectPlot(plot);
                setView('workspace');
                setStage('edit');
              }}
              onOpenReviewQueue={() => setView('queue')}
              onOpenWorkspace={() => setView('workspace')}
            />
          ) : null}

          {view === 'compare' ? (
            <BatchCompareView
              onUploadClick={startUploadFlow}
              onOpenDocument={(docId, projId) => handleDocumentSelect(docId, projId)}
            />
          ) : null}

          {view === 'queue' ? (
            <ReviewQueueView
              analysis={analysis}
              onSelectPlotForEdit={(plot) => {
                handleSelectPlot(plot);
                setView('workspace');
                setStage('edit');
              }}
              onSelectFeatureForReview={(feat) => {
                handleSelectFeature(feat);
                setView('workspace');
                setStage('edit');
              }}
              onAnalysisUpdated={(next) => store.setAnalysis(next)}
            />
          ) : null}

          {view === 'usage' ? <UsageAnalyticsView analysis={analysis} /> : null}

          {view === 'settings' ? (
            <SettingsView serviceReady={serviceReady} onRecheckHealth={recheckHealth} />
          ) : null}
        </main>
      </div>

      <div className="workspace-help">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Open Review queue"
          title="Open Review queue"
          onClick={() => setView('queue')}
        >
          <CircleHelp aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
