/** Human boundary trace/edit surface over the preserved source image. */

import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { apiErrorMessage, createPlot, createSurveyFeature, getAnalysisResult, submitGeometryCorrection, updatePlot, updateSurveyFeature } from '../../api/client';
import { useAnalysisStore } from '../../store/analysisStore';
import type { GeometryCorrectionRequest, SurveyFeatureType } from '../../types';
import RevisionHistory from './RevisionHistory';

type Point = [number, number];
type Tool = 'select' | 'add';

export default function GeometryEditor() {
  const { upload, selectedPlot, selectedFeature } = useAnalysisStore();
  const identity = JSON.stringify([
    upload.documentId,
    selectedPlot?.id,
    selectedPlot?.geometry?.pixel_coordinates,
    selectedFeature?.id,
    selectedFeature?.geometry?.coordinates
  ]);
  return <GeometryEditorCanvas key={identity} />;
}

function GeometryEditorCanvas() {
  const store = useAnalysisStore();
  const { upload, analysis, selectedPlot, selectedFeature } = store;
  const svgRef = useRef<SVGSVGElement>(null);
  const draggingIndex = useRef<number | null>(null);
  const isDragging = useRef(false);
  const [size, setSize] = useState<[number, number]>([1200, 800]);

  const [history, setHistory] = useState<Point[][]>(() => {
    let pts: Point[] = [];
    if (selectedPlot?.geometry?.pixel_coordinates) {
      pts = selectedPlot.geometry.pixel_coordinates.map(p => [p[0], p[1]]);
    } else if (selectedFeature?.geometry?.coordinates) {
      const coords = selectedFeature.geometry.coordinates;
      if (selectedFeature.geometry.type === 'Polygon' && coords.length > 0) {
        pts = (coords[0] as number[][]).map(p => [p[0], p[1]]);
      } else if (selectedFeature.geometry.type === 'LineString') {
        pts = (coords as number[][]).map(p => [p[0], p[1]]);
      }
    }
    return [pts];
  });
  const [historyIndex, setHistoryIndex] = useState(0);
  const points = history[historyIndex];

  const updatePoints = (newPoints: Point[]) => {
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newPoints);
    setHistory(newHistory);
    setHistoryIndex(newHistory.length - 1);
  };
  
  // Need local state for live dragging without committing to history yet
  const [livePoints, setLivePoints] = useState<Point[] | null>(null);
  const currentPoints = livePoints || points;

  const [selected, setSelected] = useState<number | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [saving, setSaving] = useState(false);
  const [savingPlotNumber, setSavingPlotNumber] = useState(false);
  const [plotNumber, setPlotNumber] = useState(selectedPlot?.plot_number ?? '');
  const [featureShape, setFeatureShape] = useState<'Polygon' | 'LineString'>(
    selectedFeature?.geometry?.type === 'LineString' ? 'LineString' : 'Polygon'
  );
  const [featureLabel, setFeatureLabel] = useState(selectedFeature?.label ?? '');
  const [featureType, setFeatureType] = useState<SurveyFeatureType>(selectedFeature?.feature_type ?? 'road');
  const [savingFeatureMeta, setSavingFeatureMeta] = useState(false);
  const [showAddPlot, setShowAddPlot] = useState(false);
  const [newPlotNumber, setNewPlotNumber] = useState('');
  const [creatingPlot, setCreatingPlot] = useState(false);
  const [showAddFeature, setShowAddFeature] = useState(false);
  const [newFeatureType, setNewFeatureType] = useState<SurveyFeatureType>('road');
  const [newFeatureLabel, setNewFeatureLabel] = useState('');
  const [creatingFeature, setCreatingFeature] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const sourceUrl = analysis?.images.original_url
    ?? (upload.documentId ? `/api/image/${upload.documentId}/original` : null);

  useEffect(() => {
    if (!sourceUrl) return;
    const image = new Image();
    image.onload = () => setSize([image.naturalWidth, image.naturalHeight]);
    image.src = sourceUrl;
  }, [sourceUrl]);

  const pointFromEvent = (event: React.PointerEvent<SVGSVGElement>): Point | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const matrix = svg.getScreenCTM();
    if (!matrix) return null;
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const transformed = point.matrixTransform(matrix.inverse());
    return [transformed.x, transformed.y];
  };

  const onCanvasPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (tool !== 'add') return;
    const pt = pointFromEvent(event);
    if (!pt) return;

    const isLine = Boolean(selectedFeature && featureShape === 'LineString');
    if (isLine || points.length < 3) {
      updatePoints([...points, pt]);
      setSelected(points.length);
    } else {
      let minD = Infinity;
      let bestIdx = points.length;
      for (let i = 0; i < points.length; i++) {
        const p1 = points[i];
        const p2 = points[(i + 1) % points.length];
        const l2 = Math.pow(p2[0] - p1[0], 2) + Math.pow(p2[1] - p1[1], 2);
        let t = l2 === 0 ? 0 : ((pt[0] - p1[0]) * (p2[0] - p1[0]) + (pt[1] - p1[1]) * (p2[1] - p1[1])) / l2;
        t = Math.max(0, Math.min(1, t));
        const proj = [p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1])];
        const dist = Math.hypot(pt[0] - proj[0], pt[1] - proj[1]);
        if (dist < minD) {
          minD = dist;
          bestIdx = i + 1;
        }
      }
      const newPoints = [...points];
      newPoints.splice(bestIdx, 0, pt);
      updatePoints(newPoints);
      setSelected(bestIdx);
    }
    setNotice(null);
  };

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (draggingIndex.current === null) return;
    const pt = pointFromEvent(event);
    if (!pt) return;
    isDragging.current = true;
    const index = draggingIndex.current;
    setLivePoints(currentPoints.map((value, i) => i === index ? pt : value));
  };

  const onPointerUp = () => {
    if (draggingIndex.current !== null && isDragging.current && livePoints) {
      updatePoints(livePoints);
    }
    draggingIndex.current = null;
    isDragging.current = false;
    setLivePoints(null);
  };

  const deleteSelected = () => {
    if (selected === null) return;
    updatePoints(points.filter((_, index) => index !== selected));
    setSelected(null);
  };

  const undo = () => {
    if (historyIndex > 0) {
      setHistoryIndex(historyIndex - 1);
      setSelected(null);
    }
  };
  
  const redo = () => {
    if (historyIndex < history.length - 1) {
      setHistoryIndex(historyIndex + 1);
      setSelected(null);
    }
  };

  const isLineFeature = Boolean(selectedFeature && featureShape === 'LineString');
  const minPointsRequired = isLineFeature ? 2 : 3;

  const saveCorrection = async () => {
    if (!selectedPlot && !selectedFeature) {
      setError('Select a plot or feature (or click "+ Add Plot" / "+ Add Road") before saving.');
      return;
    }
    if (points.length < minPointsRequired) {
      setError(isLineFeature
        ? 'Add at least two points for a road/line before saving.'
        : 'Add at least three boundary points before saving.');
      return;
    }
    if (new Set(points.map(([x, y]) => `${x.toFixed(2)}:${y.toFixed(2)}`)).size < minPointsRequired) {
      setError(`The shape needs at least ${minPointsRequired} distinct points.`);
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (selectedPlot) {
        const correction: GeometryCorrectionRequest = {
          pixel_coordinates: points,
          note: 'Manually traced in the source image.',
        };
        await submitGeometryCorrection(selectedPlot.id, correction);
      } else if (selectedFeature) {
        await updateSurveyFeature(selectedFeature.id, {
          geometry: isLineFeature
            ? {
                type: 'LineString',
                coordinates: points,
                coordinate_space: 'image_pixels',
              }
            : {
                type: 'Polygon',
                coordinates: [points],
                coordinate_space: 'image_pixels',
              },
          review_status: 'confirmed',
        });
      }
      
      if (upload.documentId) {
        const updated = await getAnalysisResult(upload.documentId);
        store.setAnalysis(updated);
      }
      store.setEditingGeometry(false);
      setNotice(selectedFeature ? 'Feature shape saved and confirmed.' : 'Boundary saved. Real-world scale remains unknown until a measurement is calibrated.');
    } catch (err: unknown) {
      const msg = await apiErrorMessage(err, 'Could not save the boundary.');
      setError(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleCreatePlot = async () => {
    if (!analysis?.analysis_id || !upload.documentId) return;
    const trimmed = newPlotNumber.trim();
    if (!trimmed) {
      setError('Enter a plot number for the new plot.');
      return;
    }
    setCreatingPlot(true);
    setError(null);
    setNotice(null);
    try {
      const hasTracedPolygon = !selectedPlot && !selectedFeature && points.length >= 3;
      const created = await createPlot({
        analysis_id: analysis.analysis_id,
        plot_number: trimmed,
        pixel_coordinates: hasTracedPolygon ? points : undefined,
        note: 'Manually added plot in boundary editor.',
      });
      const updated = await getAnalysisResult(upload.documentId);
      store.setAnalysis(updated);
      const createdPlotObj = updated.plots.find(p => p.id === created.id);
      if (createdPlotObj) {
        store.setSelectedPlot(createdPlotObj);
      }
      setNewPlotNumber('');
      setShowAddPlot(false);
      if (!hasTracedPolygon) {
        setTool('add');
        setNotice(`Plot ${trimmed} added. Click on the image to trace its boundary, then click "Save manual boundary".`);
      } else {
        setNotice(`Plot ${trimmed} created with traced boundary.`);
      }
    } catch (err: unknown) {
      const msg = await apiErrorMessage(err, 'Could not add the new plot.');
      setError(msg);
    } finally {
      setCreatingPlot(false);
    }
  };

  const savePlotNumber = async () => {
    if (!selectedPlot || !upload.documentId) return;
    const nextNumber = plotNumber.trim();
    if (!nextNumber) {
      setError('A plot number cannot be empty. Use the review state if the label is unknown.');
      return;
    }
    setSavingPlotNumber(true);
    setError(null);
    try {
      await updatePlot(selectedPlot.id, { plot_number: nextNumber });
      store.setAnalysis(await getAnalysisResult(upload.documentId));
      setNotice('Plot label saved and recorded in revision history.');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Could not update the plot number.';
      setError(message);
    } finally {
      setSavingPlotNumber(false);
    }
  };

  const handleCreateFeature = async () => {
    if (!analysis?.analysis_id || !upload.documentId) return;
    setCreatingFeature(true);
    setError(null);
    setNotice(null);
    try {
      const canUseTraced = !selectedPlot && !selectedFeature && points.length >= 2;
      const useLine = points.length === 2 || featureShape === 'LineString';
      const created = await createSurveyFeature({
        analysis_id: analysis.analysis_id,
        feature_type: newFeatureType,
        label: newFeatureLabel.trim() || undefined,
        geometry: canUseTraced
          ? (useLine
              ? { type: 'LineString', coordinates: points, coordinate_space: 'image_pixels' }
              : { type: 'Polygon', coordinates: [points], coordinate_space: 'image_pixels' })
          : undefined,
      });
      const updated = await getAnalysisResult(upload.documentId);
      store.setAnalysis(updated);
      const createdObj = updated.features.find(f => f.id === created.id);
      if (createdObj) {
        store.setSelectedFeature(createdObj);
      }
      setNewFeatureLabel('');
      setShowAddFeature(false);
      if (!canUseTraced) {
        setTool('add');
        setNotice(`${created.label || created.feature_type} added. Click on the image to trace its path/area, then click "Save manual boundary".`);
      } else {
        setNotice(`${created.label || created.feature_type} created with traced shape.`);
      }
    } catch (err: unknown) {
      const msg = await apiErrorMessage(err, 'Could not add the feature.');
      setError(msg);
    } finally {
      setCreatingFeature(false);
    }
  };

  const saveFeatureMeta = async () => {
    if (!selectedFeature || !upload.documentId) return;
    setSavingFeatureMeta(true);
    setError(null);
    try {
      await updateSurveyFeature(selectedFeature.id, {
        feature_type: featureType,
        label: featureLabel.trim() || null,
        review_status: 'confirmed',
      });
      const updated = await getAnalysisResult(upload.documentId);
      store.setAnalysis(updated);
      setNotice('Feature details saved and confirmed.');
    } catch (err: unknown) {
      const msg = await apiErrorMessage(err, 'Could not update the feature.');
      setError(msg);
    } finally {
      setSavingFeatureMeta(false);
    }
  };

  if (!sourceUrl || !analysis) {
    return <div className="card p-6 text-sm" style={{ color: 'var(--text-muted)' }}>Upload and analyze a survey before editing a boundary.</div>;
  }

  return (
    <section className="card p-4 md:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>Boundary editor</h2>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            Trace the visible boundary on the source image. These points stay in image pixels; no scale is assumed.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={tool === 'select' ? 'btn-primary' : 'btn-secondary'} onClick={() => setTool('select')}>Select / drag</button>
          <button className={tool === 'add' ? 'btn-primary' : 'btn-secondary'} onClick={() => setTool('add')}>Add points</button>
          <button className="btn-secondary" onClick={undo} disabled={historyIndex === 0}>Undo</button>
          <button className="btn-secondary" onClick={redo} disabled={historyIndex === history.length - 1}>Redo</button>
          <button className="btn-secondary" onClick={deleteSelected} disabled={selected === null}>Delete selected</button>
          <button className="btn-ghost" onClick={() => { updatePoints([]); setSelected(null); setTool('add'); }}>Start over</button>
        </div>
      </div>

      {analysis && (
        <div className="space-y-2 p-2.5 rounded-lg border text-xs" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-xs" style={{ color: 'var(--text-secondary)' }}>Target Parcel / Feature:</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {selectedFeature && (
                <div className="flex rounded border overflow-hidden mr-1" style={{ borderColor: 'var(--border-subtle)' }}>
                  <button
                    type="button"
                    className={`px-2 py-1 text-xs ${featureShape === 'Polygon' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setFeatureShape('Polygon')}
                  >
                    Area (Polygon)
                  </button>
                  <button
                    type="button"
                    className={`px-2 py-1 text-xs ${featureShape === 'LineString' ? 'btn-primary' : 'btn-ghost'}`}
                    onClick={() => setFeatureShape('LineString')}
                  >
                    Path (Line)
                  </button>
                </div>
              )}
              <button
                type="button"
                className="btn-secondary px-2.5 py-1 text-xs inline-flex items-center gap-1"
                onClick={() => { setShowAddPlot(v => !v); setShowAddFeature(false); }}
              >
                <Plus size={13} /> Add Plot
              </button>
              <button
                type="button"
                className="btn-secondary px-2.5 py-1 text-xs inline-flex items-center gap-1"
                onClick={() => { setShowAddFeature(v => !v); setShowAddPlot(false); }}
              >
                <Plus size={13} /> Add Road / Feature
              </button>
            </div>
          </div>
          {showAddFeature && (
            <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <select
                className="input text-xs py-1 px-2"
                value={newFeatureType}
                onChange={e => setNewFeatureType(e.target.value as SurveyFeatureType)}
                aria-label="New feature type"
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
                className="input text-xs py-1 px-2.5 w-44"
                placeholder="Label (e.g. 12M Wide Road)"
                value={newFeatureLabel}
                maxLength={120}
                onChange={e => setNewFeatureLabel(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') handleCreateFeature(); }}
                aria-label="New feature label"
              />
              <button
                type="button"
                className="btn-primary text-xs py-1 px-3"
                onClick={handleCreateFeature}
                disabled={creatingFeature}
              >
                {creatingFeature ? 'Adding…' : (!selectedPlot && !selectedFeature && points.length >= 2 ? 'Save as New Feature' : 'Create & Trace')}
              </button>
              <button
                type="button"
                className="btn-ghost text-xs py-1 px-2"
                onClick={() => { setShowAddFeature(false); setNewFeatureLabel(''); }}
              >
                Cancel
              </button>
            </div>
          )}
          {showAddPlot && (
            <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <input
                className="input text-xs py-1 px-2.5 w-44"
                placeholder="Plot number (e.g. 105)"
                value={newPlotNumber}
                maxLength={64}
                onChange={e => setNewPlotNumber(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') handleCreatePlot(); }}
                aria-label="New plot number"
              />
              <button
                type="button"
                className="btn-primary text-xs py-1 px-3"
                onClick={handleCreatePlot}
                disabled={creatingPlot || !newPlotNumber.trim()}
              >
                {creatingPlot ? 'Adding…' : (!selectedPlot && !selectedFeature && points.length >= 3 ? 'Save as New Plot' : 'Create & Trace')}
              </button>
              <button
                type="button"
                className="btn-ghost text-xs py-1 px-2"
                onClick={() => { setShowAddPlot(false); setNewPlotNumber(''); }}
              >
                Cancel
              </button>
            </div>
          )}
          <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
            {analysis.plots.map(p => (
              <button
                key={p.id}
                type="button"
                className={`px-2.5 py-1 rounded text-xs transition-colors ${selectedPlot?.id === p.id ? 'btn-primary font-semibold shadow-sm' : 'btn-secondary'}`}
                onClick={() => store.setSelectedPlot(p)}
              >
                Plot {p.plot_number || 'unlabeled'}
              </button>
            ))}
            {analysis.features.map(f => (
              <button
                key={f.id}
                type="button"
                className={`px-2.5 py-1 rounded text-xs transition-colors ${selectedFeature?.id === f.id ? 'btn-primary font-semibold shadow-sm' : 'btn-ghost'}`}
                onClick={() => store.setSelectedFeature(f)}
              >
                {f.feature_type}: {f.label || 'feature'}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="geometry-editor-canvas">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${size[0]} ${size[1]}`}
          preserveAspectRatio="xMidYMid meet"
          onPointerDown={onCanvasPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerUp}
          className={tool === 'add' ? 'cursor-crosshair touch-none' : 'cursor-default touch-none'}
          aria-label="Boundary editor over the original survey image"
        >
          <image
            href={sourceUrl}
            x="0" y="0" width={size[0]} height={size[1]}
            preserveAspectRatio="none"
          />
          {history.length > 1 && history[0].length >= 3 && (
            <polygon points={history[0].map(([x, y]) => `${x},${y}`).join(' ')}
                     fill="none" stroke="rgba(248,113,113,0.5)" strokeWidth={Math.max(size[0] / 500, 1)} strokeDasharray="5,5" />
          )}
          {!isLineFeature && currentPoints.length >= 3 && (
            <polygon points={currentPoints.map(([x, y]) => `${x},${y}`).join(' ')}
                     fill="rgba(56,189,248,.13)" stroke="#38bdf8" strokeWidth={Math.max(size[0] / 500, 2)} />
          )}
          {(isLineFeature ? currentPoints.length >= 2 : currentPoints.length === 2) && (
            <polyline points={currentPoints.map(([x, y]) => `${x},${y}`).join(' ')}
                      fill="none" stroke="#38bdf8" strokeWidth={Math.max(size[0] / 400, 3)} strokeLinecap="round" strokeLinejoin="round" />
          )}
          {currentPoints.map(([x, y], index) => {
            const radius = Math.max(Math.min(size[0], size[1]) / 150, 5);
            const labelOffset = radius + Math.max(size[0] / 450, 4);
            return <g key={`${index}-${x.toFixed(1)}-${y.toFixed(1)}`}>
              <circle
                cx={x} cy={y} r={radius}
                fill={selected === index ? '#fbbf24' : '#e0f2fe'}
                stroke="#0369a1" strokeWidth={Math.max(size[0] / 700, 2)}
                onPointerDown={event => {
                  event.stopPropagation();
                  setSelected(index);
                  if (tool === 'select') {
                    draggingIndex.current = index;
                    event.currentTarget.ownerSVGElement?.setPointerCapture(event.pointerId);
                  }
                }}
                style={{ cursor: tool === 'select' ? 'move' : 'pointer' }}
              />
              <text x={x + labelOffset} y={y - labelOffset} textAnchor="start" dominantBaseline="central"
                    fontSize={Math.max(Math.min(size[0], size[1]) / 220, 8)} fontWeight="700" fill="#082f49" pointerEvents="none">
                P{index + 1}
              </text>
            </g>;
          })}
        </svg>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {points.length} vertices · image-space area only · {selectedPlot ? `Plot ${selectedPlot.plot_number || 'unknown'}` : selectedFeature ? `${selectedFeature.feature_type}: ${selectedFeature.label || 'unlabeled'}` : 'unknown item'}
        </span>
        <button className="btn-primary" onClick={saveCorrection} disabled={saving || points.length < minPointsRequired}>
          {saving ? 'Saving…' : (isLineFeature ? 'Save road / path' : 'Save manual boundary')}
        </button>
      </div>
      {selectedPlot && (
        <div className="flex flex-wrap items-end gap-2 rounded-lg p-3" style={{ background: 'var(--bg-elevated)' }}>
          <label className="text-xs flex-1 min-w-48" style={{ color: 'var(--text-secondary)' }}>
            Plot number
            <input
              className="input mt-1 w-full"
              value={plotNumber}
              maxLength={64}
              onChange={event => setPlotNumber(event.target.value)}
              aria-label="Plot number"
            />
          </label>
          <button className="btn-secondary" onClick={savePlotNumber} disabled={savingPlotNumber || !plotNumber.trim()}>
            {savingPlotNumber ? 'Saving…' : 'Save plot label'}
          </button>
        </div>
      )}
      {selectedFeature && (
        <div className="flex flex-wrap items-end gap-2 rounded-lg p-3" style={{ background: 'var(--bg-elevated)' }}>
          <label className="text-xs min-w-36" style={{ color: 'var(--text-secondary)' }}>
            Feature type
            <select
              className="input mt-1 w-full"
              value={featureType}
              onChange={event => setFeatureType(event.target.value as SurveyFeatureType)}
              aria-label="Feature type"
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
              <option value="open_land">Open Land</option>
              <option value="agricultural_land">Agricultural Land</option>
              <option value="forest">Forest</option>
              <option value="drainage">Drainage</option>
              <option value="utility_corridor">Utility Corridor</option>
              <option value="railway">Railway</option>
              <option value="unknown_feature">Unknown Feature</option>
            </select>
          </label>
          <label className="text-xs flex-1 min-w-48" style={{ color: 'var(--text-secondary)' }}>
            Feature label
            <input
              className="input mt-1 w-full"
              value={featureLabel}
              maxLength={240}
              placeholder="e.g. 12M Wide Road"
              onChange={event => setFeatureLabel(event.target.value)}
              aria-label="Feature label"
            />
          </label>
          <button className="btn-secondary" onClick={saveFeatureMeta} disabled={savingFeatureMeta}>
            {savingFeatureMeta ? 'Saving…' : 'Save feature label'}
          </button>
        </div>
      )}
      {error && <p role="alert" className="notice-error">{error}</p>}
      {notice && <p role="status" className="notice-success">{notice}</p>}
      <RevisionHistory />
    </section>
  );
}
