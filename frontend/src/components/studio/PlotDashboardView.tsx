import { useMemo, useState } from 'react';
import {
  ArrowRight,
  BadgeCheck,
  Check,
  Compass,
  FileSearch,
  Layers2,
  MapPinned,
  Move,
  Ruler,
  ScanLine,
  Search,
  TriangleAlert,
} from 'lucide-react';
import type { AnalysisResult, Plot } from '../../types';
import { featureTypeLabel } from '../DigitalRedraw/featureTypes';
import { Button } from '../ui/button';

interface PlotDashboardViewProps {
  analysis: AnalysisResult | null;
  selectedPlot: Plot | null;
  onSelectPlot: (plot: Plot) => void;
  onEditPlot: (plot: Plot) => void;
  onOpenReviewQueue: () => void;
  onOpenWorkspace: () => void;
}

function needsPlotReview(plot: Plot): boolean {
  return (
    plot.status === 'uncertain' ||
    plot.status === 'not_found' ||
    !plot.geometry?.pixel_coordinates?.length ||
    plot.validation?.status === 'warning' ||
    plot.validation?.status === 'error'
  );
}

export function PlotDashboardView({
  analysis,
  selectedPlot,
  onSelectPlot,
  onEditPlot,
  onOpenReviewQueue,
  onOpenWorkspace,
}: PlotDashboardViewProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'ai' | 'review' | 'manual'>('all');

  const plots = useMemo(() => analysis?.plots ?? [], [analysis?.plots]);
  const features = (analysis?.features ?? []).filter((f) => f.review_status !== 'rejected');
  const ocrResults = analysis?.ocr_results ?? [];

  const activePlot = useMemo(() => {
    if (!plots.length) return null;
    if (selectedPlot && plots.some((p) => p.id === selectedPlot.id)) {
      return plots.find((p) => p.id === selectedPlot.id) ?? plots[0];
    }
    return plots.find((p) => p.is_target) ?? plots[0];
  }, [plots, selectedPlot]);

  const aiCaughtPlots = plots.filter((p) => p.status !== 'manual');
  const manualPlots = plots.filter((p) => p.status === 'manual');
  const plotsWithGeometry = plots.filter((p) => (p.geometry?.pixel_coordinates?.length ?? 0) >= 3);
  const plotsToReview = plots.filter(needsPlotReview);
  const featuresToReview = features.filter(
    (f) => (f.review_required || !!f.warning) && f.review_status !== 'confirmed',
  );
  const totalToReview = plotsToReview.length + featuresToReview.length;

  const filteredPlots = useMemo(() => {
    return plots.filter((p) => {
      const label = (p.plot_number || 'unlabeled').toLowerCase();
      const src = (p.geometry?.source || p.plot_number_source || '').toLowerCase();
      const matchesSearch = label.includes(query.toLowerCase()) || src.includes(query.toLowerCase());
      if (!matchesSearch) return false;
      if (filter === 'ai') return p.status !== 'manual';
      if (filter === 'manual') return p.status === 'manual';
      if (filter === 'review') return needsPlotReview(p);
      return true;
    });
  }, [plots, query, filter]);

  if (!analysis) {
    return (
      <section className="secondary-view" aria-labelledby="dashboard-heading">
        <div className="secondary-view-heading">
          <div>
            <p className="page-eyebrow">AI DETECTION SUMMARY</p>
            <h1 id="dashboard-heading">Plot dashboard</h1>
            <p>Complete breakdown of AI-detected plots, roads, confidence scores, and items needing review.</p>
          </div>
        </div>
        <div className="queue-empty">
          <FileSearch aria-hidden="true" />
          <h2>No survey loaded</h2>
          <p>Upload or select a survey in Workspace to view the complete AI plot dashboard.</p>
          <Button className="mt-4" onClick={onOpenWorkspace}>
            Go to Workspace <ArrowRight aria-hidden="true" />
          </Button>
        </div>
      </section>
    );
  }

  const overallConfPct =
    analysis.confidence?.overall != null ? Math.round(analysis.confidence.overall * 100) : null;

  return (
    <section className="secondary-view space-y-5" aria-labelledby="dashboard-heading">
      <div className="secondary-view-heading">
        <div>
          <p className="page-eyebrow">AI DETECTION &amp; REVIEW DASHBOARD</p>
          <h1 id="dashboard-heading">Plot dashboard</h1>
          <p>
            Complete overview of what AI caught in this survey, items pending review, and per-plot telemetry.
          </p>
        </div>
        <div className="heading-actions">
          <Button variant="outline" onClick={onOpenReviewQueue}>
            <TriangleAlert aria-hidden="true" /> Review queue ({totalToReview})
          </Button>
          <Button onClick={onOpenWorkspace}>
            <Layers2 aria-hidden="true" /> Open in Workspace
          </Button>
        </div>
      </div>

      {/* Top KPI Cards */}
      <div className="compare-metrics" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }}>
        <div className="compare-metric">
          <span className="metric-icon metric-icon-green">
            <MapPinned aria-hidden="true" />
          </span>
          <div>
            <p>Plots caught by AI</p>
            <strong>
              {aiCaughtPlots.length} <span>/ {plots.length} total</span>
            </strong>
            <small>
              {plotsWithGeometry.length} with polygons · {manualPlots.length} manual
            </small>
          </div>
        </div>

        <div className="compare-metric">
          <span className="metric-icon metric-icon-amber">
            <TriangleAlert aria-hidden="true" />
          </span>
          <div>
            <p>To be reviewed</p>
            <strong>{totalToReview}</strong>
            <small>
              {plotsToReview.length} plot(s) · {featuresToReview.length} feature(s)
            </small>
          </div>
        </div>

        <div className="compare-metric">
          <span className="metric-icon metric-icon-blue">
            <Move aria-hidden="true" />
          </span>
          <div>
            <p>Features &amp; roads caught</p>
            <strong>{features.length}</strong>
            <small>
              {features.length - featuresToReview.length} confirmed · {featuresToReview.length} pending
            </small>
          </div>
        </div>

        <div className="compare-metric">
          <span className="metric-icon metric-icon-green">
            <ScanLine aria-hidden="true" />
          </span>
          <div>
            <p>Overall AI confidence</p>
            <strong>{overallConfPct != null ? `${overallConfPct}%` : '—'}</strong>
            <small>
              {ocrResults.length} OCR tokens ·{' '}
              {analysis.calibration?.scale_factor_px_per_m
                ? `${analysis.calibration.scale_factor_px_per_m.toFixed(1)} px/m`
                : 'Uncalibrated'}
            </small>
          </div>
        </div>
      </div>

      {/* Particular Plot Complete Dashboard */}
      {activePlot ? (
        <div className="comparison-table-section p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b">
            <div>
              <p className="inspector-eyebrow">PARTICULAR PLOT INSPECTOR</p>
              <h2 className="text-base font-semibold">
                {activePlot.plot_number ? `Plot ${activePlot.plot_number}` : 'Unidentified Plot'}
                {activePlot.is_target ? (
                  <span className="ml-2 table-status table-status-ready-to-export">Target plot</span>
                ) : null}
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs flex items-center gap-2">
                <span className="text-muted-foreground">Select plot:</span>
                <select
                  className="native-select"
                  value={activePlot.id}
                  onChange={(e) => {
                    const next = plots.find((p) => p.id === e.target.value);
                    if (next) onSelectPlot(next);
                  }}
                >
                  {plots.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.plot_number ? `Plot ${p.plot_number}` : `Plot ${p.id.slice(0, 6)}`} ({p.status})
                    </option>
                  ))}
                </select>
              </label>
              <Button size="sm" onClick={() => onEditPlot(activePlot)}>
                <Move className="w-3.5 h-3.5" /> Edit geometry
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            {/* Column 1: AI Detection & Geometry */}
            <div className="p-3 rounded border bg-background space-y-2">
              <p className="inspector-eyebrow">DETECTION &amp; GEOMETRY</p>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Plot status</span>
                <strong className="uppercase">{activePlot.status}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Geometry source</span>
                <strong>{activePlot.geometry?.source ?? 'none'}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Boundary vertices</span>
                <strong>{activePlot.geometry?.pixel_coordinates?.length ?? 0} pts</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Plot confidence</span>
                <strong>
                  {activePlot.confidence_overall != null
                    ? `${Math.round(activePlot.confidence_overall * 100)}%`
                    : '—'}
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Label source</span>
                <strong>
                  {activePlot.plot_number_source ?? '—'}
                  {activePlot.plot_number_confidence != null
                    ? ` (${Math.round(activePlot.plot_number_confidence * 100)}%)`
                    : ''}
                </strong>
              </div>
            </div>

            {/* Column 2: Measurements & Boundaries */}
            <div className="p-3 rounded border bg-background space-y-2">
              <p className="inspector-eyebrow">MEASUREMENTS &amp; BOUNDARIES</p>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Length × Width</span>
                <strong>
                  {activePlot.measurements?.length_m?.value != null ||
                  activePlot.measurements?.width_m?.value != null
                    ? `${activePlot.measurements?.length_m?.value ?? '?'} × ${
                        activePlot.measurements?.width_m?.value ?? '?'
                      } m`
                    : '—'}
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Stated area</span>
                <strong>
                  {activePlot.measurements?.stated_area_m2?.value != null
                    ? `${activePlot.measurements.stated_area_m2.value.toFixed(2)} m²`
                    : '—'}
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Calculated area</span>
                <strong>
                  {activePlot.measurements?.calculated_area_m2 != null
                    ? `${activePlot.measurements.calculated_area_m2.toFixed(2)} m²`
                    : activePlot.geometry?.calculated_area_m2 != null
                      ? `${activePlot.geometry.calculated_area_m2.toFixed(2)} px²/m²`
                      : '—'}
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">North arrow</span>
                <strong className="inline-flex items-center gap-1">
                  <Compass className="w-3 h-3" />
                  {activePlot.boundaries?.north_arrow_detected
                    ? `Detected (${activePlot.boundaries.north_arrow_angle_deg ?? '?'}°)`
                    : 'Not detected'}
                </strong>
              </div>
              <div className="pt-1 border-t grid grid-cols-2 gap-1 text-[11px]">
                <span>N: {activePlot.boundaries?.north?.value || '—'}</span>
                <span>S: {activePlot.boundaries?.south?.value || '—'}</span>
                <span>E: {activePlot.boundaries?.east?.value || '—'}</span>
                <span>W: {activePlot.boundaries?.west?.value || '—'}</span>
              </div>
            </div>

            {/* Column 3: Review & Validation Status */}
            <div className="p-3 rounded border bg-background space-y-2">
              <div className="flex items-center justify-between">
                <p className="inspector-eyebrow">REVIEW &amp; VALIDATION</p>
                <span
                  className={`table-status ${
                    needsPlotReview(activePlot)
                      ? 'table-status-needs-review'
                      : 'table-status-ready-to-export'
                  }`}
                >
                  {needsPlotReview(activePlot) ? 'Needs review' : 'Verified'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Validation state</span>
                <strong className="uppercase">{activePlot.validation?.status ?? 'unknown'}</strong>
              </div>
              {activePlot.validation?.warnings?.length ? (
                <ul className="space-y-1 pt-1 text-[11px] text-amber-700 dark:text-amber-300">
                  {activePlot.validation.warnings.map((w, idx) => (
                    <li key={idx}>• {w}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-[11px] text-muted-foreground flex items-center gap-1.5 pt-2">
                  <BadgeCheck className="w-3.5 h-3.5 text-emerald-600" />
                  No validation warnings for this plot.
                </p>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* All Caught Plots Table */}
      <div className="comparison-table-section">
        <div className="table-toolbar">
          <div>
            <h2>All caught plots ({plots.length})</h2>
            <p>
              {filteredPlots.length} shown · click any row to load its complete plot dashboard above
            </p>
          </div>
          <div className="table-controls">
            <label className="table-search">
              <Search aria-hidden="true" />
              <input
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
                placeholder="Search plot #"
                aria-label="Search plots"
              />
            </label>
            <select
              className="native-select"
              value={filter}
              onChange={(e) => setFilter(e.currentTarget.value as typeof filter)}
              aria-label="Filter plots"
            >
              <option value="all">All plots ({plots.length})</option>
              <option value="ai">AI caught ({aiCaughtPlots.length})</option>
              <option value="review">Needs review ({plotsToReview.length})</option>
              <option value="manual">Manual ({manualPlots.length})</option>
            </select>
          </div>
        </div>

        <div className="table-scroll">
          <table className="comparison-table">
            <thead>
              <tr>
                <th scope="col">Plot</th>
                <th scope="col">Source</th>
                <th scope="col">Vertices</th>
                <th scope="col">Dimensions</th>
                <th scope="col">Confidence</th>
                <th scope="col">Review status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredPlots.map((p) => {
                const review = needsPlotReview(p);
                const isSelected = activePlot?.id === p.id;
                const dims =
                  p.measurements?.length_m?.value != null && p.measurements?.width_m?.value != null
                    ? `${p.measurements.length_m.value} × ${p.measurements.width_m.value} m`
                    : p.measurements?.stated_area_m2?.value != null
                      ? `${p.measurements.stated_area_m2.value.toFixed(1)} m²`
                      : '—';
                return (
                  <tr
                    key={p.id}
                    className={isSelected ? 'bg-accent/35' : ''}
                    onClick={() => onSelectPlot(p)}
                    style={{ cursor: 'pointer' }}
                  >
                    <td>
                      <span className="table-file-icon">
                        <Ruler aria-hidden="true" />
                      </span>
                      <strong>{p.plot_number ? `Plot ${p.plot_number}` : 'Unlabeled'}</strong>
                    </td>
                    <td>{p.geometry?.source ?? p.plot_number_source ?? '—'}</td>
                    <td>{p.geometry?.pixel_coordinates?.length ?? 0}</td>
                    <td>{dims}</td>
                    <td>
                      {p.confidence_overall != null ? (
                        <span className="table-confidence">
                          <span />
                          {Math.round(p.confidence_overall * 100)}%
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <span
                        className={`table-status ${
                          review ? 'table-status-needs-review' : 'table-status-ready-to-export'
                        }`}
                      >
                        {review ? 'Needs review' : p.status === 'manual' ? 'Manual' : 'Verified'}
                      </span>
                    </td>
                    <td>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 text-[10px]"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditPlot(p);
                        }}
                      >
                        Edit <ArrowRight aria-hidden="true" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
              {filteredPlots.length === 0 ? (
                <tr>
                  <td className="empty-table" colSpan={7}>
                    No plots match the selected filter.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      {/* Site Features & Roads Caught */}
      <div className="comparison-table-section">
        <div className="table-toolbar">
          <div>
            <h2>Site features &amp; roads caught ({features.length})</h2>
            <p>Roads, waterways, boundaries, and landmarks identified by OCR and Vision AI</p>
          </div>
        </div>
        <div className="table-scroll">
          <table className="comparison-table">
            <thead>
              <tr>
                <th scope="col">Label</th>
                <th scope="col">Type</th>
                <th scope="col">Source</th>
                <th scope="col">Geometry</th>
                <th scope="col">Confidence</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {features.map((f) => {
                const pending = (f.review_required || !!f.warning) && f.review_status !== 'confirmed';
                return (
                  <tr key={f.id}>
                    <td>
                      <strong>{f.label || featureTypeLabel(f.feature_type)}</strong>
                    </td>
                    <td>{featureTypeLabel(f.feature_type)}</td>
                    <td>{f.source}</td>
                    <td>{f.geometry?.type ?? 'None'}</td>
                    <td>{f.confidence != null ? `${Math.round(f.confidence * 100)}%` : '—'}</td>
                    <td>
                      <span
                        className={`table-status ${
                          pending ? 'table-status-needs-review' : 'table-status-ready-to-export'
                        }`}
                      >
                        {pending ? 'Needs review' : <span className="inline-flex items-center gap-1"><Check className="w-3 h-3" /> Confirmed</span>}
                      </span>
                    </td>
                  </tr>
                );
              })}
              {features.length === 0 ? (
                <tr>
                  <td className="empty-table" colSpan={6}>
                    No site features or roads detected.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
