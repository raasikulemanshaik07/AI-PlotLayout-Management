import { useMemo, useRef, useState } from 'react';
import { getAnalysisResult, updateSurveyFeature } from '../../api/client';
import { useAnalysisStore } from '../../store/analysisStore';
import type { FeatureGeometry, SurveyFeature, SurveyFeatureType } from '../../types';
import FeatureRenderer, { FeaturePatterns } from './FeatureRenderer';
import { featureTypeLabel } from './featureTypes';

type Point = [number, number];
type ViewBounds = { x: number; y: number; width: number; height: number };

const FEATURE_TYPES: SurveyFeatureType[] = [
  'plot', 'road', 'canal', 'river_stream', 'railway', 'forest',
  'agricultural_land', 'open_land', 'park_green_area', 'building',
  'boundary_wall', 'drainage', 'water_body', 'utility_corridor',
  'pathway', 'layout_boundary', 'north_arrow', 'dimension_line',
  'survey_reference', 'unknown_feature',
];

function geometryPoints(geometry: FeatureGeometry | null): Point[] {
  if (!geometry) return [];
  if (geometry.type === 'Point') return [geometry.coordinates as Point];
  if (geometry.type === 'LineString') return geometry.coordinates as Point[];
  return (geometry.coordinates as Point[][]).flat();
}

function pointGeometry(point: Point): FeatureGeometry {
  return { type: 'Point', coordinates: point, coordinate_space: 'image_pixels' };
}

export default function DigitalRedraw() {
  const { analysis } = useAnalysisStore();
  return <DigitalRedrawWorkspace key={analysis?.analysis_id ?? analysis?.document_id ?? 'empty'} />;
}

function DigitalRedrawWorkspace() {
  const store = useAnalysisStore();
  const { analysis, selectedPlot, upload } = store;
  const svgRef = useRef<SVGSVGElement>(null);
  const panRef = useRef<Point | null>(null);
  const draggingFeatureId = useRef<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>([0, 0]);
  const [coordinateMode, setCoordinateMode] = useState<'image' | 'survey'>('image');
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);
  const [geometryDrafts, setGeometryDrafts] = useState<Record<string, FeatureGeometry>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const features = analysis?.features ?? [];
  const visibleFeatures = features.filter(feature => feature.review_status !== 'rejected');
  const plotRecords = analysis?.plots ?? [];
  const pixelPlots = plotRecords.filter(plot => (plot.geometry?.pixel_coordinates?.length ?? 0) >= 3);
  const boundaryNotes = (['north', 'east', 'south', 'west'] as const).flatMap(direction => {
    const value = selectedPlot?.boundaries?.[direction]?.value;
    return typeof value === 'string' && value.trim() ? [{ direction, value }] : [];
  });

  const bounds = useMemo<ViewBounds | null>(() => {
    const points: Point[] = [];
    
    // Use correct coordinates based on mode
    for (const plot of pixelPlots) {
      if (coordinateMode === 'survey' && plot.geometry?.real_world_coordinates) {
        points.push(...plot.geometry.real_world_coordinates);
      } else {
        points.push(...(plot.geometry?.pixel_coordinates ?? []));
      }
    }
    
    for (const feature of visibleFeatures) {
      if (coordinateMode === 'image') {
        points.push(...geometryPoints(geometryDrafts[feature.id] ?? feature.geometry));
      }
    }
    
    const valid = points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
    if (!valid.length) return null;
    const xs = valid.map(([x]) => x);
    const ys = valid.map(([, y]) => y);
    const rawWidth = Math.max(...xs) - Math.min(...xs);
    const rawHeight = Math.max(...ys) - Math.min(...ys);
    const padding = Math.max(rawWidth, rawHeight, 1) * 0.11;
    const width = Math.max(rawWidth + padding * 2, 2);
    const height = Math.max(rawHeight + padding * 2, 2);
    return { x: Math.min(...xs) - padding, y: Math.min(...ys) - padding, width, height };
  }, [pixelPlots, visibleFeatures, geometryDrafts, coordinateMode]);

  const viewBox = bounds
    ? `${bounds.x + pan[0] + bounds.width * (1 - 1 / zoom) / 2} ${bounds.y + pan[1] + bounds.height * (1 - 1 / zoom) / 2} ${bounds.width / zoom} ${bounds.height / zoom}`
    : '0 0 100 100';
  const markerSize = bounds ? Math.max(Math.max(bounds.width, bounds.height) * 0.018, 5) : 8;
  const selectedFeature = visibleFeatures.find(feature => feature.id === selectedFeatureId) ?? null;

  const pointFromEvent = (event: React.PointerEvent<SVGSVGElement>): Point | null => {
    const svg = svgRef.current;
    const matrix = svg?.getScreenCTM();
    if (!svg || !matrix) return null;
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const imagePoint = point.matrixTransform(matrix.inverse());
    return [imagePoint.x, imagePoint.y];
  };

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (draggingFeatureId.current) {
      const point = pointFromEvent(event);
      if (!point) return;
      const id = draggingFeatureId.current;
      setGeometryDrafts(current => ({ ...current, [id]: pointGeometry(point) }));
      return;
    }
    if (!panRef.current || !bounds || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const current: Point = [event.clientX, event.clientY];
    const dx = current[0] - panRef.current[0];
    const dy = current[1] - panRef.current[1];
    setPan(([x, y]) => [x - dx * (bounds.width / zoom) / rect.width, y - dy * (bounds.height / zoom) / rect.height]);
    panRef.current = current;
  };

  const saveFeature = async (
    feature: SurveyFeature,
    patch: Partial<Pick<SurveyFeature, 'feature_type' | 'label' | 'geometry' | 'review_status'>>,
  ) => {
    if (!upload.documentId) return;
    setSavingId(feature.id);
    setError(null);
    try {
      const geometry = geometryDrafts[feature.id];
      await updateSurveyFeature(feature.id, geometry ? { ...patch, geometry } : patch);
      const refreshed = await getAnalysisResult(upload.documentId);
      store.setAnalysis(refreshed);
      setGeometryDrafts(current => {
        const next = { ...current };
        delete next[feature.id];
        return next;
      });
      if (patch.review_status === 'rejected') setSelectedFeatureId(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Feature correction could not be saved.');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <section className="card digital-redraw-card animate-fade-in">
      <header className="redraw-header">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold text-base" style={{ color: 'var(--text-primary)' }}>Digital redraw</h2>
            <span className={`badge ${coordinateMode === 'survey' ? 'badge-primary' : 'badge-neutral'}`}>
              Coordinate mode: {coordinateMode === 'survey' ? 'LOCAL SURVEY SPACE - METERS' : 'IMAGE SPACE'}
            </span>
          </div>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            A clean survey-style view built from detected geometry and observed labels.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {analysis?.calibration?.status !== 'uncalibrated' && analysis?.calibration?.status !== undefined && (
            <div className="flex bg-gray-100 rounded-md p-1 mr-2">
              <button 
                className={`px-3 py-1 text-xs rounded-sm ${coordinateMode === 'image' ? 'bg-white shadow' : 'text-gray-500'}`}
                onClick={() => setCoordinateMode('image')}
              >
                Image Space
              </button>
              <button 
                className={`px-3 py-1 text-xs rounded-sm ${coordinateMode === 'survey' ? 'bg-white shadow' : 'text-gray-500'}`}
                onClick={() => setCoordinateMode('survey')}
              >
                Survey Space (Meters)
              </button>
            </div>
          )}
          <button className="btn-secondary px-2 py-1" aria-label="Zoom out" onClick={() => setZoom(value => Math.max(0.5, value / 1.25))}>−</button>
          <span className="value-mono text-xs min-w-12 text-center">{Math.round(zoom * 100)}%</span>
          <button className="btn-secondary px-2 py-1" aria-label="Zoom in" onClick={() => setZoom(value => Math.min(8, value * 1.25))}>+</button>
          <button className="btn-ghost text-xs" onClick={() => { setZoom(1); setPan([0, 0]); }}>Fit</button>
        </div>
      </header>

      <p className="redraw-note" role="note">
        Dots locate recognized text on the source image. A feature’s full shape is drawn only when geometry exists; no road, waterway, land cover, or scale is inferred from its label alone.
      </p>

      <div className="redraw-layout">
        <div className="redraw-main-column">
          <div className="redraw-paper">
            {bounds ? (
              <svg
                ref={svgRef}
                className="redraw-svg"
                viewBox={viewBox}
                preserveAspectRatio="xMidYMid meet"
                onPointerDown={event => { if (event.button === 0 && !draggingFeatureId.current) panRef.current = [event.clientX, event.clientY]; }}
                onPointerMove={onPointerMove}
                onPointerUp={() => { panRef.current = null; draggingFeatureId.current = null; }}
                onPointerLeave={() => { panRef.current = null; draggingFeatureId.current = null; }}
                onWheel={event => { event.preventDefault(); setZoom(value => Math.max(0.5, Math.min(8, value * (event.deltaY < 0 ? 1.12 : 0.89)))); }}
                aria-label="Digital survey redraw. Drag the sheet to pan, use the mouse wheel to zoom, select a feature marker to review, and drag a selected marker to adjust its observed text anchor."
              >
                <FeaturePatterns />
                <rect x={bounds.x} y={bounds.y} width={bounds.width} height={bounds.height} fill="#fffefa" />
                {pixelPlots.map(plot => {
                  const coordinates = coordinateMode === 'survey' && plot.geometry?.real_world_coordinates && plot.geometry.real_world_coordinates.length >= 3
                    ? plot.geometry.real_world_coordinates 
                    : plot.geometry?.pixel_coordinates ?? [];
                  if (!coordinates || coordinates.length < 3) return null;
                  const points = coordinates.map(([x, y]) => `${x},${y}`).join(' ');
                  const centroid: Point = [coordinates.reduce((sum, [x]) => sum + x, 0) / coordinates.length, coordinates.reduce((sum, [, y]) => sum + y, 0) / coordinates.length];
                  const area = plot.measurements?.stated_area_m2;
                  const length = plot.measurements?.length_m;
                  const width = plot.measurements?.width_m;
                  const dimensionParts = [
                    length?.value != null ? String(length.value) : null,
                    width?.value != null ? String(width.value) : null,
                  ].filter((value): value is string => value !== null);
                  const dimensionsLabel = dimensionParts.length
                    ? `${dimensionParts.join(' × ')} ${length?.unit || width?.unit || 'm'}`
                    : null;
                  return <g key={plot.id}>
                    <title>{`${plot.plot_number ? `Plot ${plot.plot_number}` : 'Plot'} · ${plot.status}`}</title>
                    <polygon points={points} fill={plot.status === 'manual' ? '#f0fdf4' : '#eff6ff'} stroke={plot.status === 'manual' ? '#15803d' : '#1d4ed8'} strokeWidth={markerSize * 0.2} strokeDasharray={plot.status === 'uncertain' ? `${markerSize} ${markerSize * 0.55}` : undefined} />
                    {plot.plot_number && <text x={centroid[0]} y={centroid[1] - markerSize * 0.12} textAnchor="middle" fontSize={markerSize * 1.08} fontWeight="700" fill="#0f172a" stroke="#fffefa" strokeWidth={markerSize * 0.18} paintOrder="stroke">PLOT {plot.plot_number}</text>}
                    {dimensionsLabel && <text x={centroid[0]} y={centroid[1] + markerSize * 1.05} textAnchor="middle" fontSize={markerSize * 0.72} fill="#334155" stroke="#fffefa" strokeWidth={markerSize * 0.18} paintOrder="stroke">{dimensionsLabel}</text>}
                    {area?.value != null && <text x={centroid[0]} y={centroid[1] + markerSize * (dimensionsLabel ? 1.9 : 1.05)} textAnchor="middle" fontSize={markerSize * 0.72} fill="#334155" stroke="#fffefa" strokeWidth={markerSize * 0.18} paintOrder="stroke">{area.value} {area.unit || 'm²'}</text>}
                  </g>;
                })}
                {visibleFeatures.map(feature => {
                  const renderedFeature = geometryDrafts[feature.id] ? { ...feature, geometry: geometryDrafts[feature.id] } : feature;
                  return <FeatureRenderer
                    key={feature.id}
                    feature={renderedFeature}
                    markerSize={markerSize}
                    selected={selectedFeatureId === feature.id}
                    onSelect={setSelectedFeatureId}
                    onDragStart={(id, event) => {
                      if (selectedFeatureId !== id || event.button !== 0) return;
                      draggingFeatureId.current = id;
                    }}
                  />;
                })}
                <text x={bounds.x + markerSize * 1.5} y={bounds.y + markerSize * 2.8} fontSize={markerSize * 0.68} letterSpacing={markerSize * 0.1} fill="#64748b">DIGITAL REDRAW · {coordinateMode === 'survey' ? 'CALIBRATED SURVEY SPACE' : 'IMAGE-SPACE EVIDENCE'}</text>
              </svg>
            ) : (
              <div className="redraw-empty">
                <div className="empty-geometry-mark" aria-hidden="true">⌁</div>
                <strong>No page-positioned geometry or feature labels</strong>
                <span>The redraw will fill in as image-space evidence becomes available. Existing Original and Evidence views remain available for review.</span>
              </div>
            )}
          </div>
          <div className="redraw-legend">
            <span><i className="legend-plot" />Detected plot boundary</span>
            <span><i className="legend-manual" />Manually corrected boundary</span>
            <span><i className="legend-anchor" />Observed feature-label anchor</span>
            <span><i className="legend-uncertain" />Needs review</span>
          </div>
          <div className="redraw-footnote">
            {pixelPlots.length} plot polygon{pixelPlots.length === 1 ? '' : 's'} with image coordinates · {visibleFeatures.length} feature observation{visibleFeatures.length === 1 ? '' : 's'} · No legal survey scale implied
          </div>
        </div>

        <aside className="redraw-inspector">
          <div className="redraw-panel-heading">
            <div><strong>Observed features</strong><span>{visibleFeatures.length} from this survey</span></div>
          </div>
          {visibleFeatures.length ? (
            <div className="redraw-feature-list">
              {visibleFeatures.map(feature => (
                <button
                  type="button"
                  key={feature.id}
                  className={`redraw-feature-row ${selectedFeatureId === feature.id ? 'is-selected' : ''}`}
                  onClick={() => setSelectedFeatureId(feature.id)}
                >
                  <span className={`feature-row-symbol ${feature.review_required ? 'needs-review' : ''}`}>{featureTypeLabel(feature.feature_type).slice(0, 1)}</span>
                  <span className="feature-row-copy"><strong>{feature.label || featureTypeLabel(feature.feature_type)}</strong><small>{featureTypeLabel(feature.feature_type)} · {(feature.source || 'ocr').replaceAll('_', ' ')}</small></span>
                  <span className={`feature-review-pill ${feature.review_status || 'detected'}`}>{feature.review_status === 'confirmed' ? 'confirmed' : feature.review_required ? 'review' : 'observed'}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="redraw-empty-list">No explicit surrounding-feature labels were recognized. The system won’t add default roads, vegetation, or waterways.</p>
          )}

          {boundaryNotes.length > 0 && (
            <section className="redraw-boundaries" aria-label="Observed plot boundaries">
              <div className="redraw-boundary-heading">
                <strong>Boundary notes</strong>
                <span>from selected plot</span>
              </div>
              <dl>
                {boundaryNotes.map(note => (
                  <div key={note.direction}>
                    <dt>{note.direction}</dt>
                    <dd>{note.value}</dd>
                  </div>
                ))}
              </dl>
              <small>Directional survey notes; no unobserved extents are drawn.</small>
            </section>
          )}

          {selectedFeature && (
            <FeatureInspector
              key={selectedFeature.id}
              feature={selectedFeature}
              saving={savingId === selectedFeature.id}
              hasGeometryDraft={Boolean(geometryDrafts[selectedFeature.id])}
              onSave={patch => saveFeature(selectedFeature, patch)}
              onReject={() => saveFeature(selectedFeature, { review_status: 'rejected' })}
              onEditInEditor={() => {
                store.setSelectedFeature(selectedFeature);
                store.setActiveTab('edit');
              }}
            />
          )}
          {error && <p className="sidebar-error" role="alert">{error}</p>}
        </aside>
      </div>

      {selectedPlot && <div className="redraw-selected-plot">Selected plot: <strong>{selectedPlot.plot_number ? `Plot ${selectedPlot.plot_number}` : selectedPlot.is_target ? 'Target plot not identified' : 'Plot identity not detected'}</strong> · The sheet can display every polygon returned by analysis.</div>}
    </section>
  );
}

function FeatureInspector({
  feature,
  saving,
  hasGeometryDraft,
  onSave,
  onReject,
  onEditInEditor,
}: {
  feature: SurveyFeature;
  saving: boolean;
  hasGeometryDraft: boolean;
  onSave: (patch: Partial<Pick<SurveyFeature, 'feature_type' | 'label' | 'review_status'>>) => void;
  onReject: () => void;
  onEditInEditor: () => void;
}) {
  const [featureType, setFeatureType] = useState<SurveyFeatureType>(feature.feature_type);
  const [label, setLabel] = useState(feature.label ?? '');
  return (
    <form className="feature-editor" onSubmit={event => {
      event.preventDefault();
      onSave({ feature_type: featureType, label: label.trim() || null, review_status: 'confirmed' });
    }}>
      <div className="feature-editor-title"><strong>Review feature</strong><span>{feature.review_required ? 'Review required' : 'Evidence recorded'}</span></div>
      <label className="feature-field-label" htmlFor="redraw-feature-type">Classification</label>
      <select id="redraw-feature-type" className="input" value={featureType} onChange={event => setFeatureType(event.target.value as SurveyFeatureType)}>
        {FEATURE_TYPES.map(type => <option key={type} value={type}>{featureTypeLabel(type)}</option>)}
      </select>
      <label className="feature-field-label" htmlFor="redraw-feature-label">Survey label</label>
      <input id="redraw-feature-label" className="input" maxLength={1024} value={label} onChange={event => setLabel(event.target.value)} />
      <p className="feature-evidence">Source text: “{feature.evidence_text || 'not available'}”</p>
      <p className="feature-evidence">{feature.geometry?.type === 'Point' ? 'Drag the selected marker on the sheet to correct its image position.' : 'Only explicitly stored geometry is rendered; a label does not create feature extents.'}</p>
      {feature.warning && <p className="feature-warning" role="status">{feature.warning}</p>}
      {feature.original_type && feature.original_type !== feature.feature_type && <p className="feature-evidence">Original classification: {featureTypeLabel(feature.original_type as SurveyFeatureType)}</p>}
      {hasGeometryDraft && <p className="feature-warning">Position changed · save to commit this manual correction.</p>}
      <div className="feature-editor-actions">
        <button className="btn-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save & confirm'}</button>
        <button className="btn-secondary" type="button" onClick={onEditInEditor} disabled={saving}>Edit shape in Editor</button>
        <button className="btn-ghost" type="button" onClick={onReject} disabled={saving}>Reject feature</button>
      </div>
      <small className="feature-source-note">A correction is stored as manual and retains the original evidence text.</small>
    </form>
  );
}
