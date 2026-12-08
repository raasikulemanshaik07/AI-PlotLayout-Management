import { useEffect, useState } from 'react';
import {
  ArrowRight,
  BadgeCheck,
  Check,
  CircleHelp,
  Download,
  FileText,
  Gauge,
  Layers2,
  Search,
  ShieldCheck,
  TriangleAlert,
  Upload,
} from 'lucide-react';
import {
  getAnalysisResult,
  getProject,
  listProjects,
  updateSurveyFeature,
} from '../../api/client';
import type { AnalysisResult, Plot, Project, ProjectDocument, SurveyFeature } from '../../types';
import { Button } from '../ui/button';

interface SurveyRow {
  id: string;
  projectId: string;
  name: string;
  projectName: string;
  date: string;
  status: string;
  rawStatus: string;
}

export function BatchCompareView({
  onUploadClick,
  onOpenDocument,
}: {
  onUploadClick: () => void;
  onOpenDocument: (documentId: string, projectId: string) => void;
}) {
  const [rows, setRows] = useState<SurveyRow[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('All surveys');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const projects: Project[] = await listProjects();
        const details = await Promise.all(
          projects.slice(0, 12).map((p) => getProject(p.id).catch(() => null)),
        );
        if (!active) return;
        const collected: SurveyRow[] = [];
        for (const detail of details) {
          if (!detail) continue;
          for (const doc of detail.documents as ProjectDocument[]) {
            const mappedStatus =
              doc.status === 'completed'
                ? 'Ready to export'
                : doc.status === 'partial'
                  ? 'Needs review'
                  : doc.status === 'failed'
                    ? 'Needs review'
                    : 'Queued';
            collected.push({
              id: doc.id,
              projectId: detail.id,
              name: doc.original_filename,
              projectName: detail.name,
              date: new Date(doc.uploaded_at).toLocaleDateString(),
              status: mappedStatus,
              rawStatus: doc.status,
            });
          }
        }
        setRows(collected);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const visibleRows = rows.filter((item) => {
    const matchesText =
      item.name.toLowerCase().includes(query.toLowerCase()) ||
      item.projectName.toLowerCase().includes(query.toLowerCase());
    const matchesFilter = filter === 'All surveys' || item.status === filter;
    return matchesText && matchesFilter;
  });

  const needReviewCount = rows.filter((r) => r.status === 'Needs review').length;
  const readyCount = rows.filter((r) => r.status === 'Ready to export').length;

  function exportCsv() {
    const csv = [
      'Survey,Project,Uploaded,Status',
      ...visibleRows.map((row) =>
        [row.name, row.projectName, row.date, row.status]
          .map((cell) => `"${cell.replaceAll('"', '""')}"`)
          .join(','),
      ),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'survey-library.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="secondary-view" aria-labelledby="compare-heading">
      <div className="secondary-view-heading">
        <div>
          <p className="page-eyebrow">SURVEY LIBRARY</p>
          <h1 id="compare-heading">Batch compare</h1>
          <p>Review status and open any saved survey across your local projects.</p>
        </div>
        <div className="heading-actions">
          <Button variant="outline" onClick={exportCsv}>
            <Download aria-hidden="true" /> Export CSV
          </Button>
          <Button onClick={onUploadClick}>
            <Upload aria-hidden="true" /> Add surveys
          </Button>
        </div>
      </div>

      <div className="compare-metrics">
        <div className="compare-metric">
          <span className="metric-icon metric-icon-green">
            <Layers2 aria-hidden="true" />
          </span>
          <div>
            <p>Total surveys</p>
            <strong>{rows.length.toString().padStart(2, '0')}</strong>
            <small>Across all projects</small>
          </div>
        </div>
        <div className="compare-metric">
          <span className="metric-icon metric-icon-amber">
            <TriangleAlert aria-hidden="true" />
          </span>
          <div>
            <p>Need review</p>
            <strong>{needReviewCount.toString().padStart(2, '0')}</strong>
            <small>Partial or flagged</small>
          </div>
        </div>
        <div className="compare-metric">
          <span className="metric-icon metric-icon-blue">
            <Gauge aria-hidden="true" />
          </span>
          <div>
            <p>Completed</p>
            <strong>{readyCount.toString().padStart(2, '0')}</strong>
            <small>Ready for workspace</small>
          </div>
        </div>
      </div>

      <div className="comparison-table-section">
        <div className="table-toolbar">
          <div>
            <h2>All surveys</h2>
            <p>
              {loading
                ? 'Loading surveys…'
                : `${visibleRows.length} of ${rows.length} results`}
            </p>
          </div>
          <div className="table-controls">
            <label className="table-search">
              <Search aria-hidden="true" />
              <input
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
                placeholder="Search surveys"
                aria-label="Search surveys"
              />
            </label>
            <select
              value={filter}
              onChange={(e) => setFilter(e.currentTarget.value)}
              className="native-select"
              aria-label="Filter surveys"
            >
              <option>All surveys</option>
              <option>Needs review</option>
              <option>Ready to export</option>
              <option>Queued</option>
            </select>
          </div>
        </div>

        <div className="table-scroll">
          <table className="comparison-table">
            <thead>
              <tr>
                <th scope="col">Survey</th>
                <th scope="col">Project</th>
                <th scope="col">Uploaded</th>
                <th scope="col">Pipeline</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Open survey</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <span className="table-file-icon">
                      <FileText aria-hidden="true" />
                    </span>
                    <strong>{row.name}</strong>
                  </td>
                  <td>{row.projectName}</td>
                  <td>{row.date}</td>
                  <td>
                    <span className="table-confidence">
                      <span />
                      {row.rawStatus}
                    </span>
                  </td>
                  <td>
                    <span
                      className={`table-status table-status-${row.status
                        .toLowerCase()
                        .replaceAll(' ', '-')}`}
                    >
                      {row.status}
                    </span>
                  </td>
                  <td>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Open ${row.name}`}
                      onClick={() => onOpenDocument(row.id, row.projectId)}
                    >
                      <ArrowRight aria-hidden="true" />
                    </Button>
                  </td>
                </tr>
              ))}
              {!loading && visibleRows.length === 0 ? (
                <tr>
                  <td className="empty-table" colSpan={6}>
                    No surveys found. Upload a survey to get started.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <p className="preview-footnote">
          <CircleHelp aria-hidden="true" /> Click any survey arrow to load its full analysis and geometry into the Workspace.
        </p>
      </div>
    </section>
  );
}

export function ReviewQueueView({
  analysis,
  onSelectPlotForEdit,
  onSelectFeatureForReview,
  onAnalysisUpdated,
}: {
  analysis: AnalysisResult | null;
  onSelectPlotForEdit: (plot: Plot) => void;
  onSelectFeatureForReview: (feature: SurveyFeature) => void;
  onAnalysisUpdated: (next: AnalysisResult) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmedCount, setConfirmedCount] = useState(0);

  const plots = analysis?.plots ?? [];
  const features = analysis?.features ?? [];

  const flaggedPlots = plots.filter(
    (p) =>
      p.validation?.status === 'warning' ||
      p.validation?.status === 'error' ||
      p.status === 'uncertain' ||
      !p.geometry?.pixel_coordinates?.length,
  );
  const flaggedFeatures = features.filter(
    (f) => (f.review_required || !!f.warning) && f.review_status !== 'confirmed' && f.review_status !== 'rejected',
  );
  const totalOpen = flaggedPlots.length + flaggedFeatures.length;

  const confirmFeature = async (feat: SurveyFeature) => {
    if (!analysis) return;
    setBusyId(feat.id);
    try {
      await updateSurveyFeature(feat.id, { review_status: 'confirmed' });
      const refreshed = await getAnalysisResult(analysis.document_id);
      onAnalysisUpdated(refreshed);
      setConfirmedCount((c) => c + 1);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="secondary-view" aria-labelledby="queue-heading">
      <div className="secondary-view-heading">
        <div>
          <p className="page-eyebrow">QUALITY CONTROL</p>
          <h1 id="queue-heading">Review queue</h1>
          <p>Resolve flagged plot boundaries and AI-detected features before final export.</p>
        </div>
        <span className="queue-open-count">
          <span /> {totalOpen} open items
        </span>
      </div>

      <div className="queue-summary-strip">
        <ShieldCheck aria-hidden="true" />
        <span>
          <strong>{confirmedCount} confirmed</strong> in this session
        </span>
        <span className="queue-summary-spacer" />
        <span className="queue-summary-muted">
          {analysis ? `${plots.length} plots · ${features.length} features in active survey` : 'No survey loaded'}
        </span>
      </div>

      <div className="queue-list">
        {flaggedPlots.map((plot) => {
          const reason =
            plot.validation?.warnings?.[0] ||
            (!plot.geometry?.pixel_coordinates?.length
              ? 'No boundary polygon associated yet — trace manually in Edit geometry.'
              : 'Plot status requires manual review.');
          const severity = plot.validation?.status === 'error' ? 'Attention' : 'Review';
          return (
            <article className="queue-item" key={plot.id}>
              <div className={`queue-severity queue-severity-${severity.toLowerCase()}`}>
                <TriangleAlert aria-hidden="true" />
              </div>
              <div className="queue-item-copy">
                <div className="queue-item-overline">
                  <span>PLOT</span>
                  <span>·</span>
                  <span>{severity.toUpperCase()}</span>
                </div>
                <h2>{plot.plot_number ? `Plot ${plot.plot_number}` : 'Unidentified plot'}</h2>
                <p>{reason}</p>
              </div>
              <div className="queue-item-actions">
                <Button variant="outline" onClick={() => onSelectPlotForEdit(plot)}>
                  Edit boundary
                </Button>
              </div>
            </article>
          );
        })}

        {flaggedFeatures.map((feat) => (
          <article className="queue-item" key={feat.id}>
            <div className="queue-severity queue-severity-review">
              <TriangleAlert aria-hidden="true" />
            </div>
            <div className="queue-item-copy">
              <div className="queue-item-overline">
                <span>{feat.feature_type.toUpperCase()}</span>
                <span>·</span>
                <span>{feat.source.toUpperCase()}</span>
              </div>
              <h2>{feat.label || feat.feature_type.replaceAll('_', ' ')}</h2>
              <p>{feat.warning || 'Verify placement and label before export.'}</p>
            </div>
            <div className="queue-item-actions">
              <Button variant="outline" onClick={() => onSelectFeatureForReview(feat)}>
                Open editor
              </Button>
              <Button disabled={busyId === feat.id} onClick={() => confirmFeature(feat)}>
                <Check aria-hidden="true" /> {busyId === feat.id ? 'Saving…' : 'Confirm'}
              </Button>
            </div>
          </article>
        ))}

        {totalOpen === 0 ? (
          <div className="queue-empty">
            <BadgeCheck aria-hidden="true" />
            <h2>Queue cleared</h2>
            <p>
              {analysis
                ? 'All plots and features in the current survey are verified.'
                : 'Load or upload a survey in Workspace to inspect review items.'}
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function UsageAnalyticsView({ analysis }: { analysis: AnalysisResult | null }) {
  const [projectCount, setProjectCount] = useState(0);
  const [docCount, setDocCount] = useState(0);

  useEffect(() => {
    listProjects()
      .then((projects) => {
        setProjectCount(projects.length);
        setDocCount(projects.reduce((s, p) => s + (p.document_count || 0), 0));
      })
      .catch(() => {});
  }, []);

  const plotCount = analysis?.plots?.length ?? 0;
  const featureCount = analysis?.features?.length ?? 0;
  const ocrCount = analysis?.ocr_results?.length ?? 0;
  const bars = [
    Math.max(15, Math.min(100, projectCount * 12)),
    Math.max(20, Math.min(100, docCount * 10)),
    Math.max(15, Math.min(100, plotCount * 6)),
    Math.max(15, Math.min(100, featureCount * 8)),
    Math.max(15, Math.min(100, ocrCount * 2)),
  ];
  const barLabels = ['Projects', 'Surveys', 'Plots', 'Features', 'OCR'];

  return (
    <section className="secondary-view" aria-labelledby="usage-heading">
      <div className="secondary-view-heading">
        <div>
          <p className="page-eyebrow">WORKSPACE METRICS</p>
          <h1 id="usage-heading">Usage analytics</h1>
          <p>Live inventory from your local Survey Studio database and active document.</p>
        </div>
        <span className="sample-data-chip">LOCAL DATABASE</span>
      </div>

      <div className="usage-metrics">
        <div className="usage-metric">
          <span>Saved surveys</span>
          <strong>{docCount}</strong>
          <small>
            <span className="metric-change">Across {projectCount}</span> project(s)
          </small>
        </div>
        <div className="usage-metric">
          <span>Active plots</span>
          <strong>{plotCount}</strong>
          <small>{featureCount} site feature(s) in current plan</small>
        </div>
        <div className="usage-metric">
          <span>OCR tokens</span>
          <strong>{ocrCount}</strong>
          <small>
            Overall confidence:{' '}
            {analysis?.confidence?.overall != null
              ? `${Math.round(analysis.confidence.overall * 100)}%`
              : '—'}
          </small>
        </div>
      </div>

      <div className="usage-chart-section">
        <div className="usage-chart-heading">
          <div>
            <h2>Workspace breakdown</h2>
            <p>Counts across projects, surveys, and active extraction objects</p>
          </div>
          <span className="chart-legend">
            <i /> Live counts
          </span>
        </div>
        <div className="bar-chart" role="img" aria-label="Workspace counts breakdown">
          {bars.map((height, idx) => (
            <div className="bar-column" key={barLabels[idx]}>
              <span className="bar-value" style={{ height: `${height}%` }} />
              <span className="bar-month">{barLabels[idx]}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="usage-note">
        <CircleHelp aria-hidden="true" />
        <span>Metrics reflect your local SQLite backend storage and active survey session.</span>
      </div>
    </section>
  );
}

export function SettingsView({
  serviceReady,
  onRecheckHealth,
}: {
  serviceReady: boolean | null;
  onRecheckHealth: () => void;
}) {
  const [language, setLanguage] = useState('English');
  const [darkMode, setDarkMode] = useState(() =>
    document.documentElement.classList.contains('dark'),
  );
  const [notice, setNotice] = useState<string | null>(null);

  const toggleTheme = (nextDark: boolean) => {
    setDarkMode(nextDark);
    document.documentElement.classList.toggle('dark', nextDark);
  };

  return (
    <section className="secondary-view settings-view" aria-labelledby="settings-heading">
      <div className="secondary-view-heading">
        <div>
          <p className="page-eyebrow">PREFERENCES</p>
          <h1 id="settings-heading">Settings</h1>
          <p>Workspace preferences, appearance, and backend connection diagnostics.</p>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-heading">
          <h2>General</h2>
          <p>Personalize your Survey Studio workspace.</p>
        </div>
        <label className="settings-row">
          <span>
            <strong>Language</strong>
            <small>Display language for workspace labels.</small>
          </span>
          <select
            className="native-select settings-select"
            value={language}
            onChange={(e) => setLanguage(e.currentTarget.value)}
          >
            <option>English</option>
            <option>Hindi</option>
            <option>Spanish</option>
          </select>
        </label>
        <div className="settings-row">
          <span>
            <strong>Appearance</strong>
            <small>Switch between Cartographic Light and Dark studio themes.</small>
          </span>
          <div className="flex gap-1.5">
            <Button
              variant={!darkMode ? 'default' : 'outline'}
              size="sm"
              className="h-7 text-[11px]"
              onClick={() => toggleTheme(false)}
            >
              Light
            </Button>
            <Button
              variant={darkMode ? 'default' : 'outline'}
              size="sm"
              className="h-7 text-[11px]"
              onClick={() => toggleTheme(true)}
            >
              Dark
            </Button>
          </div>
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-section-heading">
          <h2>Service connection</h2>
          <p>FastAPI analysis, OCR, Vision AI, and export backend status.</p>
        </div>
        <div className="connection-status-row">
          <span
            className={`connection-indicator ${
              serviceReady === true
                ? 'connection-indicator-ok'
                : serviceReady === false
                  ? 'connection-indicator-down'
                  : ''
            }`}
          />
          <div>
            <strong>
              {serviceReady === true
                ? 'Connected to local FastAPI backend'
                : serviceReady === false
                  ? 'Backend unreachable'
                  : 'Checking connection…'}
            </strong>
            <small>Proxy endpoint: /api → http://localhost:8000</small>
          </div>
          <Button variant="outline" size="sm" className="h-7 text-[10px]" onClick={onRecheckHealth}>
            Test health
          </Button>
        </div>
      </div>

      <div className="settings-save-row">
        <div>
          {notice ? (
            <p className="upload-notice upload-notice-success" role="status">
              {notice}
            </p>
          ) : null}
        </div>
        <Button onClick={() => setNotice('Workspace preferences saved.')}>Save preferences</Button>
      </div>
    </section>
  );
}
