import { useEffect, useState, type FormEvent } from 'react';
import {
  Activity,
  BarChart3,
  CirclePlus,
  ClipboardCheck,
  FileText,
  LayoutDashboard,
  Layers2,
  MoreHorizontal,
  Settings2,
  Upload,
  X,
  type LucideIcon,
} from 'lucide-react';
import { createProject, getProject, listProjects } from '../../api/client';
import type { Project, ProjectDocument } from '../../types';
import { Button } from '../ui/button';

export type AppView = 'workspace' | 'dashboard' | 'compare' | 'queue' | 'usage' | 'settings';

const NAV_ITEMS: { id: AppView; label: string; icon: LucideIcon }[] = [
  { id: 'workspace', label: 'Workspace', icon: LayoutDashboard },
  { id: 'dashboard', label: 'Plot dashboard', icon: BarChart3 },
  { id: 'compare', label: 'Batch compare', icon: Layers2 },
  { id: 'queue', label: 'Review queue', icon: ClipboardCheck },
  { id: 'usage', label: 'Usage analytics', icon: Activity },
];

interface StudioSidebarProps {
  view: AppView;
  onNavigate: (next: AppView) => void;
  activeProjectId: string | null;
  activeDocumentId: string | null;
  onProjectSelect: (id: string | null) => void;
  onDocumentSelect: (documentId: string, projectId: string) => void;
  onUploadClick: () => void;
  openQueueCount: number;
  currentFileName: string | null;
  onClose?: () => void;
  mobile?: boolean;
}

export function StudioSidebar({
  view,
  onNavigate,
  activeProjectId,
  activeDocumentId,
  onProjectSelect,
  onDocumentSelect,
  onUploadClick,
  openQueueCount,
  currentFileName,
  onClose,
  mobile = false,
}: StudioSidebarProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [expandedProjectId, setExpandedProjectId] = useState<string | null>(activeProjectId);
  const [documentsByProject, setDocumentsByProject] = useState<Record<string, ProjectDocument[]>>({});
  const [creating, setCreating] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const refresh = () => {
      listProjects()
        .then((data) => {
          setProjects(data);
          setError(null);
        })
        .catch(() => setError('Projects unavailable'));
      if (expandedProjectId) {
        getProject(expandedProjectId)
          .then((detail) =>
            setDocumentsByProject((prev) => ({ ...prev, [expandedProjectId]: detail.documents })),
          )
          .catch(() => {});
      }
    };
    refresh();
    window.addEventListener('plotline:refresh-projects', refresh);
    return () => window.removeEventListener('plotline:refresh-projects', refresh);
  }, [expandedProjectId]);

  const handleToggleProject = async (projectId: string) => {
    onProjectSelect(projectId);
    if (expandedProjectId === projectId && activeDocumentId) {
      setExpandedProjectId(null);
      return;
    }
    setExpandedProjectId(projectId);
    try {
      const detail = await getProject(projectId);
      setDocumentsByProject((prev) => ({ ...prev, [projectId]: detail.documents }));
      if (detail.documents.length > 0) {
        onDocumentSelect(detail.documents[0].id, projectId);
        onNavigate('workspace');
        onClose?.();
      }
    } catch {
      setError('Could not load project surveys');
    }
  };

  const handleCreateProject = async (e: FormEvent) => {
    e.preventDefault();
    const clean = newProjectName.trim();
    if (!clean) return;
    try {
      const created = await createProject(clean);
      setProjects((prev) => [created, ...prev]);
      onProjectSelect(created.id);
      setExpandedProjectId(created.id);
      setDocumentsByProject((prev) => ({ ...prev, [created.id]: [] }));
      setNewProjectName('');
      setCreating(false);
      setError(null);
    } catch {
      setError('Could not create project');
    }
  };

  return (
    <aside
      className={`workspace-sidebar ${mobile ? 'workspace-sidebar-mobile' : ''}`}
      aria-label="Main navigation"
    >
      <div className="sidebar-brand">
        <div className="brand-mark" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </div>
        <div className="min-w-0">
          <p className="brand-name">AI Plot Layout</p>
          <p className="brand-version">
            SURVEY STUDIO <span>v2.0</span>
          </p>
        </div>
        {mobile ? (
          <Button
            className="ml-auto"
            variant="ghost"
            size="icon"
            aria-label="Close navigation"
            onClick={onClose}
          >
            <X />
          </Button>
        ) : null}
      </div>

      <div className="sidebar-scroll-area">
        <p className="sidebar-section-label">WORKSPACE</p>
        <nav className="sidebar-nav">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <Button
                key={item.id}
                variant="ghost"
                className={`sidebar-link ${active ? 'sidebar-link-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  onNavigate(item.id);
                  onClose?.();
                }}
              >
                <Icon aria-hidden="true" />
                <span>{item.label}</span>
                {item.id === 'queue' && openQueueCount > 0 ? (
                  <span className="sidebar-count">{openQueueCount}</span>
                ) : null}
              </Button>
            );
          })}
        </nav>

        <div className="sidebar-section-heading">
          <p className="sidebar-section-label">RECENT SURVEYS</p>
          <Button
            variant="ghost"
            size="icon"
            aria-label="New project"
            title="New project"
            onClick={() => setCreating((v) => !v)}
          >
            <CirclePlus />
          </Button>
        </div>

        {creating ? (
          <form onSubmit={handleCreateProject} className="mt-2 space-y-2 px-1">
            <input
              className="w-full h-8 rounded px-2 text-xs bg-black/20 border border-white/15 text-white placeholder:text-white/40"
              placeholder="Project name..."
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              autoFocus
            />
            <div className="flex gap-1.5">
              <Button type="submit" size="sm" className="flex-1 h-7 text-[11px]" disabled={!newProjectName.trim()}>
                Create
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 text-[11px] text-white/70 hover:text-white"
                onClick={() => setCreating(false)}
              >
                Cancel
              </Button>
            </div>
          </form>
        ) : null}

        <div className="sidebar-projects">
          {projects.map((proj, index) => {
            const isActive = activeProjectId === proj.id;
            const docs = documentsByProject[proj.id] ?? [];
            const markerIdx = (index % 3) + 1;
            return (
              <div key={proj.id}>
                <Button
                  variant="ghost"
                  className={`sidebar-project w-full ${isActive ? 'sidebar-project-active' : ''}`}
                  aria-current={isActive ? 'true' : undefined}
                  onClick={() => handleToggleProject(proj.id)}
                >
                  <span className={`project-marker project-marker-${markerIdx}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{proj.name}</span>
                  {isActive ? <span className="project-current-dot" aria-label="Current survey" /> : null}
                </Button>
                {expandedProjectId === proj.id && docs.length > 0 ? (
                  <div className="pl-4 space-y-0.5 mt-0.5 mb-1">
                    {docs.map((doc) => (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => {
                          onDocumentSelect(doc.id, proj.id);
                          onNavigate('workspace');
                          onClose?.();
                        }}
                        className={`sidebar-project sidebar-project-uploaded w-full ${
                          activeDocumentId === doc.id ? 'sidebar-project-active' : ''
                        }`}
                      >
                        <FileText aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{doc.original_filename}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
          {projects.length === 0 && currentFileName ? (
            <div className="sidebar-project sidebar-project-uploaded">
              <FileText aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{currentFileName}</span>
            </div>
          ) : null}
          {error ? <p className="text-[10px] text-red-300 px-2 pt-1">{error}</p> : null}
        </div>

        <div className="sidebar-upload-prompt">
          <div className="sidebar-upload-icon">
            <Upload aria-hidden="true" />
          </div>
          <p className="sidebar-upload-title">Add a survey</p>
          <p className="sidebar-upload-copy">Bring in a plan to start a new layout.</p>
          <Button
            variant="outline"
            size="sm"
            className="w-full outline"
            onClick={() => {
              onUploadClick();
              onClose?.();
            }}
          >
            Upload files
          </Button>
        </div>
      </div>

      <div className="sidebar-footer">
        <Button
          variant="ghost"
          className={`sidebar-link ${view === 'settings' ? 'sidebar-link-active' : ''}`}
          aria-current={view === 'settings' ? 'page' : undefined}
          onClick={() => {
            onNavigate('settings');
            onClose?.();
          }}
        >
          <Settings2 aria-hidden="true" />
          <span>Settings</span>
        </Button>
        <div className="sidebar-account">
          <div className="account-avatar" aria-hidden="true">
            PL
          </div>
          <div className="min-w-0 flex-1">
            <p className="account-name">Survey Studio</p>
            <p className="account-role">Local AI backend</p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Workspace settings"
            title="Workspace settings"
            onClick={() => {
              onNavigate('settings');
              onClose?.();
            }}
          >
            <MoreHorizontal />
          </Button>
        </div>
      </div>
    </aside>
  );
}
