import { useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react';
import {
  Eye,
  EyeOff,
  Hand,
  Image as ImageIcon,
  Layers,
  MousePointer2,
  PlusCircle,
  Redo2,
  RotateCcw,
  Ruler,
  ScanLine,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { AnalysisResult, Plot, SurveyFeature } from '../../types';
import FeatureRenderer, { FeaturePatterns } from '../DigitalRedraw/FeatureRenderer';
import { Button } from '../ui/button';

export type WorkflowStep = 'upload' | 'analyze' | 'review' | 'edit' | 'calibrate' | 'export';
export type Point2D = [number, number];

interface PlotCanvasStageProps {
  stage: WorkflowStep;
  analysis: AnalysisResult;
  selectedPlot: Plot | null;
  selectedFeature: SurveyFeature | null;
  onSelectPlot: (plot: Plot) => void;
  onSelectFeature: (feature: SurveyFeature) => void;
  // Edit geometry state lifted so Inspector & Canvas stay synchronized
  editPoints: Point2D[];
  originalEditPoints: Point2D[];
  selectedVertex: number | null;
  onSelectVertex: (index: number | null) => void;
  onCommitEditPoints: (pts: Point2D[]) => void;
  canUndoEdit: boolean;
  canRedoEdit: boolean;
  onUndoEdit: () => void;
  onRedoEdit: () => void;
  editTool: 'select' | 'add';
  onEditToolChange: (tool: 'select' | 'add') => void;
  featureShape: 'Polygon' | 'LineString';
  onFeatureShapeChange: (shape: 'Polygon' | 'LineString') => void;
  // Calibration 2-point picker
  calibPoints: [Point2D | null, Point2D | null];
  onCalibPointsChange: (pts: [Point2D | null, Point2D | null]) => void;
  calibRotation: number;
  // Ref for SVG export
  svgExportRef: RefObject<SVGSVGElement | null>;
}

export function PlotCanvasStage({
  stage,
  analysis,
  selectedPlot,
  selectedFeature,
  onSelectPlot,
  onSelectFeature,
  editPoints,
  originalEditPoints,
  selectedVertex,
  onSelectVertex,
  onCommitEditPoints,
  canUndoEdit,
  canRedoEdit,
  onUndoEdit,
  onRedoEdit,
  editTool,
  onEditToolChange,
  featureShape,
  onFeatureShapeChange,
  calibPoints,
  onCalibPointsChange,
  calibRotation,
  svgExportRef,
}: PlotCanvasStageProps) {
  const [canvasLayer, setCanvasLayer] = useState<'plan' | 'original' | 'annotated'>('plan');
  const [reviewTool, setReviewTool] = useState<'select' | 'pan' | 'measure'>('select');
  const [showLabels, setShowLabels] = useState(true);
  const [showUncertain, setShowUncertain] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point2D>([0, 0]);
  const [coordSpace, setCoordSpace] = useState<'image' | 'survey'>('image');
  const [measurePts, setMeasurePts] = useState<[Point2D | null, Point2D | null]>([null, null]);

  // Image dimensions for edit & calibrate viewBox
  const [imageSize, setImageSize] = useState<[number, number]>([1200, 800]);
  const sourceUrl = analysis.images.original_url;
  const annotatedUrl = analysis.images.annotated_url;

  useEffect(() => {
    if (!sourceUrl) return;
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        setImageSize([img.naturalWidth, img.naturalHeight]);
      }
    };
    img.src = sourceUrl;
  }, [sourceUrl]);

  // Drag state for Edit mode & Pan mode
  const editSvgRef = useRef<SVGSVGElement | null>(null);
  const draggingVertexIdx = useRef<number | null>(null);
  const didDragVertex = useRef(false);
  const [liveEditPoints, setLiveEditPoints] = useState<Point2D[] | null>(null);
  const panStartRef = useRef<Point2D | null>(null);

  const activeEditPoints = liveEditPoints ?? editPoints;
  const isLineFeature = Boolean(selectedFeature && featureShape === 'LineString');

  // Compute SVG bounds for Digital Plan (review & export)
  const plots = useMemo(() => analysis.plots ?? [], [analysis.plots]);
  const features = useMemo(
    () => (analysis.features ?? []).filter((f) => f.review_status !== 'rejected'),
    [analysis.features],
  );
  const pixelPlots = useMemo(
    () => plots.filter((p) => (p.geometry?.pixel_coordinates?.length ?? 0) >= 3),
    [plots],
  );
  const uncertainPlotCount = useMemo(
    () => pixelPlots.filter((p) => p.status === 'uncertain').length,
    [pixelPlots],
  );
  const visiblePlanPlots = useMemo(
    () =>
      showUncertain
        ? pixelPlots
        : pixelPlots.filter((p) => p.status !== 'uncertain' || p.id === selectedPlot?.id),
    [pixelPlots, showUncertain, selectedPlot?.id],
  );
  const isCalibrated =
    !!analysis.calibration?.scale_factor_px_per_m &&
    analysis.calibration?.status !== 'uncalibrated';

  const planBounds = useMemo(() => {
    const pts: Point2D[] = [];
    for (const p of pixelPlots) {
      if (coordSpace === 'survey' && p.geometry?.real_world_coordinates?.length) {
        pts.push(...(p.geometry.real_world_coordinates as Point2D[]));
      } else {
        pts.push(...((p.geometry?.pixel_coordinates as Point2D[]) ?? []));
      }
    }
    if (coordSpace === 'image') {
      for (const f of features) {
        const g = f.geometry;
        if (!g) continue;
        if (g.type === 'Point') pts.push(g.coordinates as Point2D);
        else if (g.type === 'LineString') pts.push(...(g.coordinates as Point2D[]));
        else if (g.type === 'Polygon') pts.push(...((g.coordinates as Point2D[][]).flat()));
      }
    }
    const valid = pts.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
    if (!valid.length) {
      return { x: 0, y: 0, width: imageSize[0], height: imageSize[1] };
    }
    const xs = valid.map(([x]) => x);
    const ys = valid.map(([, y]) => y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const rawW = Math.max(maxX - minX, 1);
    const rawH = Math.max(maxY - minY, 1);
    const pad = Math.max(rawW, rawH) * 0.12;
    return {
      x: minX - pad,
      y: minY - pad,
      width: Math.max(rawW + pad * 2, 10),
      height: Math.max(rawH + pad * 2, 10),
    };
  }, [pixelPlots, features, coordSpace, imageSize]);

  const planViewBox = `${planBounds.x + pan[0] + (planBounds.width * (1 - 1 / zoom)) / 2} ${
    planBounds.y + pan[1] + (planBounds.height * (1 - 1 / zoom)) / 2
  } ${planBounds.width / zoom} ${planBounds.height / zoom}`;

  const markerSize = Math.max(Math.max(planBounds.width, planBounds.height) * 0.018, 4);
  const gridStep = Math.max(Math.round(Math.max(planBounds.width, planBounds.height) / 28), 10);

  const pointFromSvg = (svg: SVGSVGElement | null, e: PointerEvent<SVGSVGElement>): Point2D | null => {
    const ctm = svg?.getScreenCTM();
    if (!svg || !ctm) return null;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const res = pt.matrixTransform(ctm.inverse());
    return [res.x, res.y];
  };

  // Edit canvas pointer handlers
  const handleEditPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (editTool !== 'add') return;
    const pt = pointFromSvg(editSvgRef.current, e);
    if (!pt) return;
    if (isLineFeature || editPoints.length < 3) {
      onCommitEditPoints([...editPoints, pt]);
      onSelectVertex(editPoints.length);
    } else {
      let minD = Infinity;
      let bestIdx = editPoints.length;
      for (let i = 0; i < editPoints.length; i++) {
        const p1 = editPoints[i];
        const p2 = editPoints[(i + 1) % editPoints.length];
        const l2 = Math.pow(p2[0] - p1[0], 2) + Math.pow(p2[1] - p1[1], 2);
        let t = l2 === 0 ? 0 : ((pt[0] - p1[0]) * (p2[0] - p1[0]) + (pt[1] - p1[1]) * (p2[1] - p1[1])) / l2;
        t = Math.max(0, Math.min(1, t));
        const proj: Point2D = [p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1])];
        const d = Math.hypot(pt[0] - proj[0], pt[1] - proj[1]);
        if (d < minD) {
          minD = d;
          bestIdx = i + 1;
        }
      }
      const next = [...editPoints];
      next.splice(bestIdx, 0, pt);
      onCommitEditPoints(next);
      onSelectVertex(bestIdx);
    }
  };

  const handleEditPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (draggingVertexIdx.current === null) return;
    const pt = pointFromSvg(editSvgRef.current, e);
    if (!pt) return;
    didDragVertex.current = true;
    const idx = draggingVertexIdx.current;
    setLiveEditPoints(activeEditPoints.map((v, i) => (i === idx ? pt : v)));
  };

  const handleEditPointerUp = () => {
    if (draggingVertexIdx.current !== null && didDragVertex.current && liveEditPoints) {
      onCommitEditPoints(liveEditPoints);
    }
    draggingVertexIdx.current = null;
    didDragVertex.current = false;
    setLiveEditPoints(null);
  };

  const handlePlanPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (reviewTool === 'measure') {
      const pt = pointFromSvg(svgExportRef.current, e);
      if (!pt) return;
      setMeasurePts(([a, b]) => (a === null ? [pt, b] : b === null ? [a, pt] : [pt, null]));
      return;
    }
    if (e.button === 0) {
      panStartRef.current = [e.clientX, e.clientY];
    }
  };

  const handlePlanPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!panStartRef.current || !svgExportRef.current) return;
    const rect = svgExportRef.current.getBoundingClientRect();
    const dx = e.clientX - panStartRef.current[0];
    const dy = e.clientY - panStartRef.current[1];
    setPan(([px, py]) => [
      px - (dx * (planBounds.width / zoom)) / Math.max(rect.width, 1),
      py - (dy * (planBounds.height / zoom)) / Math.max(rect.height, 1),
    ]);
    panStartRef.current = [e.clientX, e.clientY];
  };

  const measuredPx =
    measurePts[0] && measurePts[1]
      ? Math.hypot(measurePts[1][0] - measurePts[0][0], measurePts[1][1] - measurePts[0][1])
      : null;
  const measuredMetres =
    measuredPx !== null && isCalibrated && analysis.calibration?.scale_factor_px_per_m
      ? measuredPx / analysis.calibration.scale_factor_px_per_m
      : null;

  return (
    <section className="plot-panel" aria-labelledby="plot-title">
      {/* Toolbar */}
      <div className="plot-toolbar">
        {stage === 'edit' ? (
          <div className="plot-tool-group" aria-label="Edit tools">
            <Button
              variant="ghost"
              size="sm"
              className={`plot-tool ${editTool === 'select' ? 'plot-tool-active' : ''}`}
              onClick={() => onEditToolChange('select')}
            >
              <MousePointer2 aria-hidden="true" />
              <span>Select / drag</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className={`plot-tool ${editTool === 'add' ? 'plot-tool-active' : ''}`}
              onClick={() => onEditToolChange('add')}
            >
              <PlusCircle aria-hidden="true" />
              <span>Add points</span>
            </Button>
            <span className="toolbar-divider" aria-hidden="true" />
            <Button
              variant="ghost"
              size="sm"
              className="plot-tool"
              onClick={onUndoEdit}
              disabled={!canUndoEdit}
              title="Undo point edit"
            >
              <Undo2 aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="plot-tool"
              onClick={onRedoEdit}
              disabled={!canRedoEdit}
              title="Redo point edit"
            >
              <Redo2 aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="plot-tool"
              onClick={() => {
                if (selectedVertex === null) return;
                onCommitEditPoints(editPoints.filter((_, i) => i !== selectedVertex));
                onSelectVertex(null);
              }}
              disabled={selectedVertex === null}
              title="Delete selected point"
            >
              <Trash2 aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="plot-tool"
              onClick={() => {
                onCommitEditPoints([]);
                onSelectVertex(null);
                onEditToolChange('add');
              }}
              title="Start over"
            >
              <RotateCcw aria-hidden="true" />
              <span>Clear</span>
            </Button>
            {selectedFeature ? (
              <>
                <span className="toolbar-divider" aria-hidden="true" />
                <button
                  type="button"
                  className={`canvas-toolbar-chip ${featureShape === 'Polygon' ? 'is-active' : ''}`}
                  onClick={() => onFeatureShapeChange('Polygon')}
                >
                  Polygon
                </button>
                <button
                  type="button"
                  className={`canvas-toolbar-chip ${featureShape === 'LineString' ? 'is-active' : ''}`}
                  onClick={() => onFeatureShapeChange('LineString')}
                >
                  Line
                </button>
              </>
            ) : null}
          </div>
        ) : stage === 'calibrate' ? (
          <div className="plot-tool-group" aria-label="Calibration tools">
            <span className="plot-tool plot-tool-active inline-flex items-center rounded px-2">
              <Ruler aria-hidden="true" />
              <span>Click 2 endpoints of a known dimension</span>
            </span>
            {calibPoints[0] || calibPoints[1] ? (
              <Button
                variant="ghost"
                size="sm"
                className="plot-tool"
                onClick={() => onCalibPointsChange([null, null])}
              >
                <RotateCcw aria-hidden="true" />
                <span>Reset points</span>
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="plot-tool-group" aria-label="Plot tools">
            <Button
              variant="ghost"
              size="sm"
              className={`plot-tool ${reviewTool === 'select' ? 'plot-tool-active' : ''}`}
              onClick={() => setReviewTool('select')}
            >
              <MousePointer2 aria-hidden="true" />
              <span>Select</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className={`plot-tool ${reviewTool === 'pan' ? 'plot-tool-active' : ''}`}
              onClick={() => setReviewTool('pan')}
            >
              <Hand aria-hidden="true" />
              <span>Pan</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className={`plot-tool ${reviewTool === 'measure' ? 'plot-tool-active' : ''}`}
              onClick={() => {
                setReviewTool('measure');
                setMeasurePts([null, null]);
              }}
            >
              <Ruler aria-hidden="true" />
              <span>Measure</span>
            </Button>
            <span className="toolbar-divider" aria-hidden="true" />
            <button
              type="button"
              className={`canvas-toolbar-chip ${canvasLayer === 'plan' ? 'is-active' : ''}`}
              onClick={() => setCanvasLayer('plan')}
            >
              <Layers size={12} /> Digital Plan
            </button>
            <button
              type="button"
              className={`canvas-toolbar-chip ${canvasLayer === 'annotated' ? 'is-active' : ''}`}
              onClick={() => setCanvasLayer('annotated')}
            >
              <ScanLine size={12} /> Annotated
            </button>
            <button
              type="button"
              className={`canvas-toolbar-chip ${canvasLayer === 'original' ? 'is-active' : ''}`}
              onClick={() => setCanvasLayer('original')}
            >
              <ImageIcon size={12} /> Original
            </button>
          </div>
        )}

        <div className="plot-toolbar-actions">
          {(stage === 'review' || stage === 'export') && isCalibrated && canvasLayer === 'plan' ? (
            <>
              <button
                type="button"
                className={`canvas-toolbar-chip ${coordSpace === 'image' ? 'is-active' : ''}`}
                onClick={() => setCoordSpace('image')}
                title="Image pixel coordinates"
              >
                px
              </button>
              <button
                type="button"
                className={`canvas-toolbar-chip ${coordSpace === 'survey' ? 'is-active' : ''}`}
                onClick={() => setCoordSpace('survey')}
                title="Calibrated metre coordinates"
              >
                m
              </button>
              <span className="toolbar-divider" aria-hidden="true" />
            </>
          ) : null}
          {stage !== 'edit' && stage !== 'calibrate' ? (
            <>
              <Button
                variant="ghost"
                size="icon"
                aria-label={showLabels ? 'Hide map labels' : 'Show map labels'}
                aria-pressed={showLabels}
                title={showLabels ? 'Hide labels' : 'Show labels'}
                onClick={() => setShowLabels((v) => !v)}
              >
                {showLabels ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
              </Button>
              {uncertainPlotCount > 0 ? (
                <button
                  type="button"
                  className={`coord-pill ${showUncertain ? 'coord-pill-active' : ''}`}
                  aria-pressed={showUncertain}
                  title="Toggle optional uncertain candidate layer"
                  onClick={() => setShowUncertain((v) => !v)}
                >
                  Uncertain ({uncertainPlotCount})
                </button>
              ) : null}
            </>
          ) : null}
          <span className="toolbar-divider" aria-hidden="true" />
          <Button
            variant="ghost"
            size="icon"
            aria-label="Zoom out"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z / 1.2).toFixed(2))))}
          >
            <ZoomOut aria-hidden="true" />
          </Button>
          <span className="zoom-value" aria-live="polite">
            {Math.round(zoom * 100)}%
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Zoom in"
            onClick={() => setZoom((z) => Math.min(6, Number((z * 1.2).toFixed(2))))}
          >
            <ZoomIn aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Viewport */}
      <div className={`plot-viewport ${reviewTool === 'pan' ? 'plot-viewport-pan' : ''}`}>
        {stage === 'edit' ? (
          <svg
            ref={editSvgRef}
            className="survey-map-svg"
            viewBox={`0 0 ${imageSize[0]} ${imageSize[1]}`}
            preserveAspectRatio="xMidYMid meet"
            onPointerDown={handleEditPointerDown}
            onPointerMove={handleEditPointerMove}
            onPointerUp={handleEditPointerUp}
            onPointerLeave={handleEditPointerUp}
            style={{
              cursor: editTool === 'add' ? 'crosshair' : 'default',
              transform: `scale(${zoom})`,
            }}
            aria-label="Manual boundary editor over original survey image"
          >
            {sourceUrl ? (
              <image
                href={sourceUrl}
                x="0"
                y="0"
                width={imageSize[0]}
                height={imageSize[1]}
                preserveAspectRatio="none"
              />
            ) : null}
            {/* Subtle other plots so user sees neighbor boundaries */}
            {pixelPlots
              .filter((p) => p.id !== selectedPlot?.id)
              .map((p) => (
                <polygon
                  key={p.id}
                  points={(p.geometry?.pixel_coordinates ?? []).map(([x, y]) => `${x},${y}`).join(' ')}
                  fill="rgba(22, 163, 74, 0.06)"
                  stroke="rgba(22, 163, 74, 0.45)"
                  strokeWidth={Math.max(imageSize[0] / 700, 1.5)}
                  strokeDasharray="6 4"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectPlot(p);
                  }}
                  style={{ cursor: 'pointer' }}
                />
              ))}
            {originalEditPoints.length >= 3 && !isLineFeature ? (
              <polygon
                points={originalEditPoints.map(([x, y]) => `${x},${y}`).join(' ')}
                fill="none"
                stroke="rgba(220, 38, 38, 0.45)"
                strokeWidth={Math.max(imageSize[0] / 550, 1.5)}
                strokeDasharray="6 4"
              />
            ) : null}
            {!isLineFeature && activeEditPoints.length >= 3 ? (
              <polygon
                points={activeEditPoints.map(([x, y]) => `${x},${y}`).join(' ')}
                className="plot-parcel-focus"
              />
            ) : null}
            {(isLineFeature ? activeEditPoints.length >= 2 : activeEditPoints.length === 2) ? (
              <polyline
                points={activeEditPoints.map(([x, y]) => `${x},${y}`).join(' ')}
                fill="none"
                stroke="var(--plot-boundary)"
                strokeWidth={Math.max(imageSize[0] / 350, 3)}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : null}
            {activeEditPoints.map(([x, y], idx) => {
              const r = Math.max(Math.min(imageSize[0], imageSize[1]) / 140, 5);
              const isSel = selectedVertex === idx;
              return (
                <g
                  key={`edit-v-${idx}`}
                  className={isSel ? 'plot-vertex plot-vertex-selected' : 'plot-vertex'}
                  onPointerDown={(ev) => {
                    ev.stopPropagation();
                    onSelectVertex(idx);
                    if (editTool === 'select') {
                      draggingVertexIdx.current = idx;
                      ev.currentTarget.ownerSVGElement?.setPointerCapture(ev.pointerId);
                    }
                  }}
                >
                  <circle cx={x} cy={y} r={r * 1.8} className="plot-vertex-hit" />
                  <circle cx={x} cy={y} r={r} className="plot-vertex-dot" />
                  <text
                    x={x + r * 1.3}
                    y={y - r * 1.1}
                    fontSize={Math.max(r * 1.8, 10)}
                    fontWeight="700"
                    fill="var(--plot-label)"
                    stroke="var(--plot-paper)"
                    strokeWidth={r * 0.35}
                    paintOrder="stroke"
                    pointerEvents="none"
                  >
                    {idx + 1}
                  </text>
                </g>
              );
            })}
          </svg>
        ) : stage === 'calibrate' ? (
          <svg
            className="survey-map-svg"
            viewBox={`0 0 ${imageSize[0]} ${imageSize[1]}`}
            preserveAspectRatio="xMidYMid meet"
            onPointerDown={(e) => {
              const pt = pointFromSvg(e.currentTarget, e);
              if (!pt) return;
              onCalibPointsChange(
                calibPoints[0] === null
                  ? [pt, calibPoints[1]]
                  : calibPoints[1] === null
                    ? [calibPoints[0], pt]
                    : [pt, null],
              );
            }}
            style={{
              cursor: 'crosshair',
              transform: `scale(${zoom}) rotate(${calibRotation}deg)`,
            }}
            aria-label="Scale calibration point picker"
          >
            {sourceUrl ? (
              <image
                href={sourceUrl}
                x="0"
                y="0"
                width={imageSize[0]}
                height={imageSize[1]}
                preserveAspectRatio="none"
              />
            ) : null}
            {calibPoints[0] && calibPoints[1] ? (
              <line
                x1={calibPoints[0][0]}
                y1={calibPoints[0][1]}
                x2={calibPoints[1][0]}
                y2={calibPoints[1][1]}
                stroke="var(--plot-access)"
                strokeWidth={Math.max(imageSize[0] / 400, 3)}
                strokeDasharray="8 4"
              />
            ) : null}
            {calibPoints.map((pt, i) =>
              pt ? (
                <g key={`calib-${i}`} pointerEvents="none">
                  <circle
                    cx={pt[0]}
                    cy={pt[1]}
                    r={Math.max(imageSize[0] / 120, 7)}
                    fill={i === 0 ? 'var(--plot-access)' : 'var(--plot-boundary)'}
                    stroke="#fff"
                    strokeWidth={2}
                  />
                  <text
                    x={pt[0]}
                    y={pt[1]}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="#fff"
                    fontSize={Math.max(imageSize[0] / 140, 10)}
                    fontWeight="700"
                  >
                    {i + 1}
                  </text>
                </g>
              ) : null,
            )}
          </svg>
        ) : canvasLayer === 'original' && sourceUrl ? (
          <img
            src={sourceUrl}
            alt="Original uploaded survey"
            className="max-h-[580px] w-auto object-contain transition-transform"
            style={{ transform: `scale(${zoom})` }}
          />
        ) : canvasLayer === 'annotated' && annotatedUrl ? (
          <img
            src={annotatedUrl}
            alt="AI annotated survey detections"
            className="max-h-[580px] w-auto object-contain transition-transform"
            style={{ transform: `scale(${zoom})` }}
          />
        ) : (
          <svg
            id="survey-plot"
            ref={svgExportRef}
            className={`survey-map-svg ${showLabels ? '' : 'survey-map-no-labels'}`}
            viewBox={planViewBox}
            role="img"
            aria-labelledby="plot-title plot-description"
            preserveAspectRatio="xMidYMid meet"
            onPointerDown={handlePlanPointerDown}
            onPointerMove={handlePlanPointerMove}
            onPointerUp={() => {
              panStartRef.current = null;
            }}
            onPointerLeave={() => {
              panStartRef.current = null;
            }}
            style={{ cursor: reviewTool === 'measure' ? 'crosshair' : reviewTool === 'pan' ? 'grab' : 'default' }}
          >
            <title id="plot-title">Digital survey layout</title>
            <desc id="plot-description">
              Cartographic plot plan rendered from reconstructed polygons and observed labels.
            </desc>
            <defs>
              <FeaturePatterns />
              <pattern id="plot-grid" width={gridStep} height={gridStep} patternUnits="userSpaceOnUse">
                <path d={`M ${gridStep} 0 L 0 0 0 ${gridStep}`} className="plot-grid-line" fill="none" />
              </pattern>
              <pattern id="plot-minor-grid" width={gridStep * 5} height={gridStep * 5} patternUnits="userSpaceOnUse">
                <rect width={gridStep * 5} height={gridStep * 5} fill="url(#plot-grid)" />
                <path
                  d={`M ${gridStep * 5} 0 L 0 0 0 ${gridStep * 5}`}
                  className="plot-grid-major"
                  fill="none"
                />
              </pattern>
            </defs>
            <rect
              className="plot-paper"
              x={planBounds.x - planBounds.width}
              y={planBounds.y - planBounds.height}
              width={planBounds.width * 3}
              height={planBounds.height * 3}
            />
            <rect
              x={planBounds.x - planBounds.width}
              y={planBounds.y - planBounds.height}
              width={planBounds.width * 3}
              height={planBounds.height * 3}
              fill="url(#plot-minor-grid)"
            />

            {/* Plots */}
            {visiblePlanPlots.map((plot) => {
              const coords =
                coordSpace === 'survey' && plot.geometry?.real_world_coordinates?.length
                  ? plot.geometry.real_world_coordinates
                  : plot.geometry?.pixel_coordinates ?? [];
              if (coords.length < 3) return null;
              const ptsAttr = coords.map(([x, y]) => `${x},${y}`).join(' ');
              const cx = coords.reduce((s, [x]) => s + x, 0) / coords.length;
              const cy = coords.reduce((s, [, y]) => s + y, 0) / coords.length;
              const isFocus = selectedPlot?.id === plot.id;
              const len = plot.measurements?.length_m?.value;
              const wid = plot.measurements?.width_m?.value;
              const areaVal = plot.measurements?.stated_area_m2?.value ?? plot.geometry?.calculated_area_m2;
              const dimText =
                len != null && wid != null
                  ? `${len} × ${wid} m`
                  : len != null
                    ? `${len} m`
                    : null;

              return (
                <g
                  key={plot.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectPlot(plot);
                  }}
                  style={{ cursor: 'pointer' }}
                >
                  <title>{`${plot.plot_number ? `Plot ${plot.plot_number}` : 'Plot'} · ${plot.status}`}</title>
                  <polygon
                    points={ptsAttr}
                    className={isFocus ? 'plot-parcel-focus' : ''}
                    fill={
                      isFocus
                        ? undefined
                        : plot.status === 'manual'
                          ? 'var(--plot-lot-fill)'
                          : 'var(--plot-lot-fill)'
                    }
                    stroke={
                      isFocus
                        ? 'var(--plot-boundary)'
                        : plot.status === 'uncertain'
                          ? 'var(--plot-access)'
                          : 'var(--plot-lot)'
                    }
                    strokeWidth={isFocus ? markerSize * 0.24 : markerSize * 0.14}
                    strokeDasharray={
                      plot.status === 'uncertain' ? `${markerSize * 0.8} ${markerSize * 0.45}` : undefined
                    }
                  />
                  {showLabels ? (
                    <g className="plot-labels">
                      {plot.plot_number ? (
                        <text
                          x={cx}
                          y={cy - markerSize * 0.1}
                          textAnchor="middle"
                          fontSize={markerSize * 1.05}
                          className="plot-label"
                        >
                          {plot.plot_number}
                        </text>
                      ) : null}
                      {dimText ? (
                        <text
                          x={cx}
                          y={cy + markerSize * 0.95}
                          textAnchor="middle"
                          fontSize={markerSize * 0.68}
                          className="plot-label-muted"
                        >
                          {dimText}
                        </text>
                      ) : null}
                      {areaVal != null ? (
                        <text
                          x={cx}
                          y={cy + markerSize * (dimText ? 1.75 : 0.95)}
                          textAnchor="middle"
                          fontSize={markerSize * 0.65}
                          className="plot-label-muted"
                        >
                          {areaVal.toFixed(1)} m²
                        </text>
                      ) : null}
                    </g>
                  ) : null}
                </g>
              );
            })}

            {/* Survey Features (Roads, Water, Parks, etc.) */}
            {coordSpace === 'image'
              ? features.map((feature) => (
                  <FeatureRenderer
                    key={feature.id}
                    feature={feature}
                    markerSize={markerSize}
                    selected={selectedFeature?.id === feature.id}
                    onSelect={() => onSelectFeature(feature)}
                  />
                ))
              : null}

            {/* Interactive Measure Tool Overlay */}
            {reviewTool === 'measure' && measurePts[0] ? (
              <g pointerEvents="none">
                <circle cx={measurePts[0][0]} cy={measurePts[0][1]} r={markerSize * 0.45} fill="var(--plot-access)" />
                {measurePts[1] ? (
                  <>
                    <circle cx={measurePts[1][0]} cy={measurePts[1][1]} r={markerSize * 0.45} fill="var(--plot-access)" />
                    <line
                      x1={measurePts[0][0]}
                      y1={measurePts[0][1]}
                      x2={measurePts[1][0]}
                      y2={measurePts[1][1]}
                      stroke="var(--plot-access)"
                      strokeWidth={markerSize * 0.2}
                      strokeDasharray={`${markerSize * 0.5} ${markerSize * 0.3}`}
                    />
                    <text
                      x={(measurePts[0][0] + measurePts[1][0]) / 2}
                      y={(measurePts[0][1] + measurePts[1][1]) / 2 - markerSize * 0.5}
                      textAnchor="middle"
                      fontSize={markerSize * 0.85}
                      fontWeight="700"
                      fill="var(--plot-label)"
                    >
                      {measuredMetres !== null
                        ? `${measuredMetres.toFixed(2)} m`
                        : `${measuredPx?.toFixed(1)} px`}
                    </text>
                  </>
                ) : null}
              </g>
            ) : null}

            {/* North Arrow */}
            <g
              className="plot-north-arrow"
              transform={`translate(${planBounds.x + planBounds.width - markerSize * 3}, ${
                planBounds.y + markerSize * 4
              }) scale(${markerSize / 16})`}
            >
              <path d="M0 -22 L8 0 L0 -5 L-8 0 Z" />
              <text x="0" y="-30" textAnchor="middle">
                N
              </text>
            </g>

            {/* Scale bar */}
            <g
              className="plot-scale-bar"
              transform={`translate(${planBounds.x + markerSize * 2.2}, ${
                planBounds.y + planBounds.height - markerSize * 2.5
              }) scale(${markerSize / 16})`}
            >
              <path d="M0 0 v10 M0 5 h78 M39 1 v8 M78 0 v10" />
              <text x="39" y="24" textAnchor="middle">
                {isCalibrated && analysis.calibration?.scale_factor_px_per_m
                  ? `${((78 * (markerSize / 16)) / analysis.calibration.scale_factor_px_per_m).toFixed(1)} m`
                  : `${Math.round(78 * (markerSize / 16))} px`}
              </text>
            </g>
          </svg>
        )}
      </div>

      {/* Caption bar */}
      <div className="plot-caption-row">
        <div className="plot-legend" aria-label="Plot legend">
          <span>
            <i className="legend-line" /> Property boundary
          </span>
          <span>
            <i className="legend-line legend-water" /> Water / canal
          </span>
          <span>
            <i className="legend-line legend-road" /> Access / road
          </span>
        </div>
        <span className="plot-coordinate-note">
          {stage === 'edit' || stage === 'calibrate' || coordSpace === 'image'
            ? 'IMAGE PIXELS'
            : 'SURVEY SPACE · METRES'}
        </span>
      </div>
    </section>
  );
}
