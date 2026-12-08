import { Bell, Menu, Upload } from 'lucide-react';
import { Button } from '../ui/button';

interface StudioTopbarProps {
  currentPageTitle: string;
  serviceReady: boolean | null;
  openQueueCount: number;
  onOpenMobileNav: () => void;
  onUploadClick: () => void;
  onOpenQueue: () => void;
}

export function StudioTopbar({
  currentPageTitle,
  serviceReady,
  openQueueCount,
  onOpenMobileNav,
  onUploadClick,
  onOpenQueue,
}: StudioTopbarProps) {
  const pillClass =
    serviceReady === true
      ? 'service-pill service-pill-ok'
      : serviceReady === false
        ? 'service-pill service-pill-down'
        : 'service-pill';

  const pillLabel =
    serviceReady === true
      ? 'API connected'
      : serviceReady === false
        ? 'API unavailable'
        : 'Connecting';

  return (
    <header className="workspace-topbar">
      <div className="topbar-leading">
        <Button
          className="mobile-menu-button"
          variant="ghost"
          size="icon"
          aria-label="Open navigation"
          onClick={onOpenMobileNav}
        >
          <Menu aria-hidden="true" />
        </Button>
        <div className="breadcrumbs">
          <span>Plot workspace</span>
          <span className="breadcrumb-slash">/</span>
          <strong>{currentPageTitle}</strong>
        </div>
      </div>
      <div className="topbar-actions">
        <span className={pillClass}>
          <span /> {pillLabel}
        </span>
        <Button
          variant="outline"
          size="sm"
          className="topbar-upload"
          onClick={onUploadClick}
        >
          <Upload aria-hidden="true" />
          <span>Upload survey</span>
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Notifications"
          title={openQueueCount > 0 ? `${openQueueCount} review item(s)` : 'Review queue'}
          onClick={onOpenQueue}
        >
          <Bell aria-hidden="true" />
          {openQueueCount > 0 ? <span className="notification-dot" /> : null}
        </Button>
        <div className="topbar-avatar" aria-label="Survey Studio">
          PL
        </div>
      </div>
    </header>
  );
}
