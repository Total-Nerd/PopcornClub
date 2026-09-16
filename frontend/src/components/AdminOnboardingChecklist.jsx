import React, { useState, useEffect, useContext, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  CheckCircle2, Circle, Key, HardDrive, Wifi, UserPlus, 
  ChevronDown, ChevronUp, X, Sparkles, ArrowRight, Play, RefreshCw
} from 'lucide-react';
import { AuthContext } from '../context/AuthContext';
import api from '../api';

const AdminOnboardingChecklist = () => {
  const { user } = useContext(AuthContext);
  const navigate = useNavigate();

  const [dismissed, setDismissed] = useState(() => {
    return localStorage.getItem('popcornclub_onboarding_dismissed') === 'true';
  });
  const [collapsed, setCollapsed] = useState(() => {
    return localStorage.getItem('popcornclub_onboarding_collapsed') === 'true';
  });

  const [hasTmdbKey, setHasTmdbKey] = useState(false);
  const [folders, setFolders] = useState([]);
  const [hasUsers, setHasUsers] = useState(false);
  const [hasPlex, setHasPlex] = useState(false);
  const [loading, setLoading] = useState(true);
  const [triggeringScan, setTriggeringScan] = useState(false);

  const [scannerStatus, setScannerStatus] = useState({
    isScanning: false,
    lastScanTime: null,
    currentProgress: 'Idle',
    totalFiles: 0,
    processedFiles: 0,
    addedFiles: 0,
    currentFile: '',
    currentFolder: '',
    percent: 0
  });

  // Listen for custom reopen event from Settings page
  useEffect(() => {
    const handleReopen = () => {
      setDismissed(false);
      setCollapsed(false);
      localStorage.removeItem('popcornclub_onboarding_dismissed');
      localStorage.setItem('popcornclub_onboarding_collapsed', 'false');
    };
    window.addEventListener('popcornclub_reopen_onboarding', handleReopen);
    return () => window.removeEventListener('popcornclub_reopen_onboarding', handleReopen);
  }, []);

  // Fetch checklist status
  useEffect(() => {
    if (user?.role !== 'admin') return;

    let isMounted = true;
    const fetchStatus = async () => {
      try {
        // 1. Check TMDB Key
        let tmdbOk = !!user?.tmdbApiKey;
        try {
          const sysRes = await api.get('/settings/system');
          if (sysRes.data?.tmdbApiKey) {
            tmdbOk = true;
          }
        } catch (e) {}

        // 2. Check Folders & Scanner Status
        let folderList = [];
        try {
          const folderRes = await api.get('/folders');
          folderList = folderRes.data?.folders || [];
          if (folderRes.data?.status && isMounted) {
            setScannerStatus(folderRes.data.status);
          }
        } catch (e) {}

        // 3. Check Users count
        let usersOk = false;
        try {
          const usersRes = await api.get('/settings/users');
          if (usersRes.data && usersRes.data.length > 1) {
            usersOk = true;
          }
        } catch (e) {}

        // 4. Check Plex webhook
        const plexOk = !!user?.plexWebhookToken && !!user?.plexLastWebhookAt;

        if (isMounted) {
          setHasTmdbKey(tmdbOk);
          setFolders(folderList);
          setHasUsers(usersOk);
          setHasPlex(plexOk);
          setLoading(false);
        }
      } catch (err) {
        if (isMounted) setLoading(false);
      }
    };

    fetchStatus();

    // Fast polling while scanning is active
    let pollInterval = null;
    if (scannerStatus.isScanning) {
      pollInterval = setInterval(async () => {
        try {
          const res = await api.get('/folders');
          if (isMounted && res.data?.status) {
            setScannerStatus(res.data.status);
            if (res.data.folders) setFolders(res.data.folders);
          }
        } catch (e) {}
      }, 1200);
    }

    return () => {
      isMounted = false;
      if (pollInterval) clearInterval(pollInterval);
    };
  }, [user, scannerStatus.isScanning]);

  if (user?.role !== 'admin' || dismissed) {
    return null;
  }

  const hasFolders = folders.length > 0;

  const handleDismiss = () => {
    localStorage.setItem('popcornclub_onboarding_dismissed', 'true');
    setDismissed(true);
  };

  const handleToggleCollapse = () => {
    const next = !collapsed;
    setCollapsed(next);
    localStorage.setItem('popcornclub_onboarding_collapsed', String(next));
  };

  const goToSetting = (tabId) => {
    navigate(`/settings?tab=${tabId}`);
  };

  const handleTriggerScan = async (e) => {
    e.stopPropagation();
    if (triggeringScan || scannerStatus.isScanning) return;
    setTriggeringScan(true);
    try {
      setScannerStatus(prev => ({
        ...prev,
        isScanning: true,
        currentProgress: 'Initiating scan...',
        processedFiles: 0,
        addedFiles: 0,
        percent: 0
      }));
      await api.post('/folders/scan');
    } catch (err) {
      console.error('Failed to trigger scan:', err);
    } finally {
      setTriggeringScan(false);
    }
  };

  const steps = [
    {
      id: 'tmdb',
      title: 'TMDB API Key',
      description: hasTmdbKey 
        ? 'Active. Metadata & air dates ready.' 
        : 'Required for posters, episode air dates & cast.',
      completed: hasTmdbKey,
      icon: Key,
      tab: 'system',
      actionLabel: hasTmdbKey ? 'Manage' : 'Configure',
      required: true
    },
    {
      id: 'folders',
      title: 'Media Folders & Initial Scan',
      description: hasFolders 
        ? `${folders.length} media folder${folders.length === 1 ? '' : 's'} registered.` 
        : 'Mount movies & TV folders to populate library.',
      completed: hasFolders && (scannerStatus.processedFiles > 0 || !!scannerStatus.lastScanTime),
      icon: HardDrive,
      tab: 'system',
      actionLabel: hasFolders ? 'Folders' : 'Add Folders',
      required: true
    },
    {
      id: 'plex',
      title: 'Plex Webhook',
      description: hasPlex 
        ? 'Active. Receiving real-time scrobbles.' 
        : 'Sync watch history automatically as you stream.',
      completed: hasPlex,
      icon: Wifi,
      tab: 'plex',
      actionLabel: hasPlex ? 'Settings' : 'Connect',
      required: false
    },
    {
      id: 'users',
      title: 'Invite Users',
      description: hasUsers 
        ? 'Multiple member accounts active.' 
        : 'Invite friends/family with separate watchlists.',
      completed: hasUsers,
      icon: UserPlus,
      tab: 'users',
      actionLabel: hasUsers ? 'Manage' : 'Invite',
      required: false
    }
  ];

  const completedCount = steps.filter(s => s.completed).length;
  const totalCount = steps.length;
  const setupPercent = Math.round((completedCount / totalCount) * 100);

  // 1. Collapsed State: Sleek Floating Launcher Pill
  if (collapsed) {
    return (
      <div 
        className="admin-onboarding-pill"
        onClick={handleToggleCollapse}
        title={scannerStatus.isScanning ? 'Click to view real-time scan progress' : 'Click to view setup checklist'}
        style={{
          position: 'fixed',
          bottom: '24px',
          right: '24px',
          zIndex: 998,
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          padding: '10px 18px',
          borderRadius: '9999px',
          background: scannerStatus.isScanning
            ? 'linear-gradient(135deg, rgba(88, 28, 135, 0.95) 0%, rgba(15, 23, 42, 0.95) 100%)'
            : 'linear-gradient(135deg, rgba(30, 27, 75, 0.95) 0%, rgba(15, 15, 25, 0.95) 100%)',
          border: '1px solid ' + (scannerStatus.isScanning ? 'rgba(192, 132, 252, 0.5)' : 'rgba(139, 92, 246, 0.35)'),
          boxShadow: scannerStatus.isScanning
            ? '0 8px 24px rgba(139, 92, 246, 0.35), 0 0 16px rgba(139, 92, 246, 0.2)'
            : '0 8px 24px rgba(0, 0, 0, 0.45)',
          cursor: 'pointer',
          backdropFilter: 'blur(16px)',
          transition: 'all 0.25s cubic-bezier(0.16, 1, 0.3, 1)',
          color: 'var(--text-main)',
          fontSize: '0.85rem',
          fontWeight: '600',
          userSelect: 'none'
        }}
      >
        {scannerStatus.isScanning ? (
          <>
            <RefreshCw size={15} className="spin" style={{ color: '#c084fc' }} />
            <span>
              Scanning: {scannerStatus.processedFiles}/{scannerStatus.totalFiles || '?'} 
              <span style={{ color: '#34d399', marginLeft: '6px' }}>({scannerStatus.percent}%)</span>
            </span>
          </>
        ) : (
          <>
            <Sparkles size={15} style={{ color: '#c084fc' }} />
            <span>Setup Checklist ({completedCount}/{totalCount})</span>
            <span style={{ fontSize: '0.75rem', color: completedCount === totalCount ? '#34d399' : '#c084fc', opacity: 0.9 }}>
              • {setupPercent}%
            </span>
          </>
        )}
      </div>
    );
  }

  // 2. Expanded State: Floating Vertical Checklist Panel
  return (
    <div
      className="admin-onboarding-card"
      style={{
        position: 'fixed',
        bottom: '24px',
        right: '24px',
        zIndex: 998,
        width: 'min(380px, calc(100vw - 32px))',
        maxHeight: 'min(640px, calc(100vh - 100px))',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: '20px',
        border: '1px solid rgba(139, 92, 246, 0.3)',
        background: 'linear-gradient(135deg, rgba(22, 16, 38, 0.96) 0%, rgba(12, 12, 20, 0.98) 100%)',
        backdropFilter: 'blur(20px)',
        boxShadow: '0 16px 48px rgba(0, 0, 0, 0.6), 0 0 24px rgba(139, 92, 246, 0.15)',
        overflow: 'hidden',
        animation: 'admin-onboarding-pop 0.3s cubic-bezier(0.16, 1, 0.3, 1) forwards'
      }}
    >
      {/* Background ambient glow */}
      <div 
        style={{
          position: 'absolute',
          top: '-40px',
          right: '-40px',
          width: '160px',
          height: '160px',
          background: 'radial-gradient(circle, rgba(139, 92, 246, 0.25) 0%, transparent 70%)',
          pointerEvents: 'none'
        }} 
      />

      {/* Header bar */}
      <div 
        style={{ 
          padding: '16px 18px 12px 18px', 
          borderBottom: '1px solid rgba(255, 255, 255, 0.07)',
          display: 'flex', 
          alignItems: 'center', 
          justifyContent: 'space-between',
          position: 'relative'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div 
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '32px',
              height: '32px',
              borderRadius: '10px',
              background: 'rgba(139, 92, 246, 0.25)',
              color: '#c084fc'
            }}
          >
            <Sparkles size={17} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h3 style={{ margin: 0, fontSize: '0.95rem', fontWeight: '700', color: 'var(--text-main)' }}>
                Setup Checklist
              </h3>
              <span 
                style={{
                  fontSize: '0.7rem',
                  fontWeight: '600',
                  padding: '2px 8px',
                  borderRadius: '10px',
                  background: completedCount === totalCount ? 'rgba(16, 185, 129, 0.2)' : 'rgba(139, 92, 246, 0.2)',
                  color: completedCount === totalCount ? '#34d399' : '#c084fc',
                  border: '1px solid ' + (completedCount === totalCount ? 'rgba(16, 185, 129, 0.3)' : 'rgba(139, 92, 246, 0.3)')
                }}
              >
                {completedCount}/{totalCount}
              </span>
            </div>
            <p style={{ margin: '2px 0 0 0', fontSize: '0.725rem', color: 'var(--text-muted)' }}>
              Configure your server instance
            </p>
          </div>
        </div>

        {/* Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <button
            onClick={handleToggleCollapse}
            style={{
              background: 'rgba(255, 255, 255, 0.05)',
              border: 'none',
              borderRadius: '8px',
              color: 'var(--text-muted)',
              cursor: 'pointer',
              padding: '6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'background 0.2s'
            }}
            title="Minimize checklist"
          >
            <ChevronDown size={16} />
          </button>
          <button
            onClick={handleDismiss}
            style={{
              background: 'rgba(255, 255, 255, 0.05)',
              border: 'none',
              borderRadius: '8px',
              color: 'var(--text-muted)',
              cursor: 'pointer',
              padding: '6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'background 0.2s'
            }}
            title="Dismiss checklist"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Setup Progress Bar */}
      <div 
        style={{
          width: '100%',
          height: '3px',
          background: 'rgba(255, 255, 255, 0.06)',
          overflow: 'hidden'
        }}
      >
        <div 
          style={{
            height: '100%',
            width: `${setupPercent}%`,
            background: 'linear-gradient(90deg, #8b5cf6 0%, #10b981 100%)',
            transition: 'width 0.4s ease'
          }} 
        />
      </div>

      {/* Scrollable Step Items List */}
      <div 
        style={{
          overflowY: 'auto',
          padding: '14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px'
        }}
      >
        {steps.map(step => {
          const Icon = step.icon;
          const isFolderStep = step.id === 'folders';

          return (
            <div
              key={step.id}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
                padding: '12px 14px',
                borderRadius: '12px',
                background: step.completed ? 'rgba(16, 185, 129, 0.04)' : 'rgba(255, 255, 255, 0.03)',
                border: '1px solid ' + (step.completed ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255, 255, 255, 0.06)'),
                transition: 'all 0.2s ease'
              }}
            >
              {/* Step Header */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <div 
                    style={{
                      width: '26px',
                      height: '26px',
                      borderRadius: '8px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: step.completed ? 'rgba(16, 185, 129, 0.15)' : 'rgba(255, 255, 255, 0.06)',
                      color: step.completed ? '#34d399' : 'var(--text-muted)'
                    }}
                  >
                    <Icon size={14} />
                  </div>
                  <span style={{ fontSize: '0.85rem', fontWeight: '600', color: 'var(--text-main)' }}>
                    {step.title}
                  </span>
                </div>

                {step.completed ? (
                  <CheckCircle2 size={16} style={{ color: '#10b981', flexShrink: 0 }} />
                ) : (
                  <Circle size={16} style={{ color: 'var(--text-muted)', opacity: 0.4, flexShrink: 0 }} />
                )}
              </div>

              {/* Description */}
              <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--text-muted)', lineHeight: '1.4' }}>
                {step.description}
              </p>

              {/* Special UI: Active Scan Progress Bar for Folders */}
              {isFolderStep && scannerStatus.isScanning && (
                <div 
                  style={{
                    padding: '10px 12px',
                    borderRadius: '8px',
                    background: 'rgba(139, 92, 246, 0.1)',
                    border: '1px solid rgba(139, 92, 246, 0.25)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.75rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#c084fc', fontWeight: '600' }}>
                      <RefreshCw size={12} className="spin" />
                      <span>Scanning Media Files...</span>
                    </div>
                    <span style={{ fontWeight: '700', color: '#34d399' }}>
                      {scannerStatus.percent}%
                    </span>
                  </div>

                  {/* Real-time Progress Bar */}
                  <div 
                    style={{
                      width: '100%',
                      height: '6px',
                      background: 'rgba(255, 255, 255, 0.1)',
                      borderRadius: '3px',
                      overflow: 'hidden'
                    }}
                  >
                    <div 
                      style={{
                        height: '100%',
                        width: `${scannerStatus.percent}%`,
                        background: 'linear-gradient(90deg, #8b5cf6 0%, #10b981 100%)',
                        boxShadow: '0 0 8px rgba(16, 185, 129, 0.5)',
                        transition: 'width 0.3s ease'
                      }}
                    />
                  </div>

                  {/* Granular Counters */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                    <span>
                      Files: <strong style={{ color: 'var(--text-main)' }}>{scannerStatus.processedFiles}</strong> of {scannerStatus.totalFiles || '?'}
                    </span>
                    <span style={{ color: '#34d399', fontWeight: '500' }}>
                      +{scannerStatus.addedFiles} added
                    </span>
                  </div>

                  {/* Currently Processing File Name */}
                  {scannerStatus.currentFile && (
                    <div 
                      style={{ 
                        fontSize: '0.675rem', 
                        color: 'var(--text-muted)', 
                        fontStyle: 'italic',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis'
                      }}
                      title={scannerStatus.currentFile}
                    >
                      {scannerStatus.currentFile}
                    </div>
                  )}
                </div>
              )}

              {/* Special UI: Scan Just Completed */}
              {isFolderStep && !scannerStatus.isScanning && scannerStatus.processedFiles > 0 && (
                <div 
                  style={{
                    padding: '6px 10px',
                    borderRadius: '6px',
                    background: 'rgba(16, 185, 129, 0.1)',
                    border: '1px solid rgba(16, 185, 129, 0.2)',
                    fontSize: '0.725rem',
                    color: '#34d399',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  <CheckCircle2 size={13} style={{ flexShrink: 0 }} />
                  <span>
                    Scan completed: {scannerStatus.processedFiles} processed, {scannerStatus.addedFiles} added
                  </span>
                </div>
              )}

              {/* Action Buttons */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px', marginTop: '2px' }}>
                {/* Direct Scan Trigger for Media Folders */}
                {isFolderStep && hasFolders && !scannerStatus.isScanning && (
                  <button
                    onClick={handleTriggerScan}
                    disabled={triggeringScan}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      background: 'rgba(16, 185, 129, 0.15)',
                      border: '1px solid rgba(16, 185, 129, 0.3)',
                      color: '#34d399',
                      padding: '4px 9px',
                      borderRadius: '6px',
                      fontSize: '0.725rem',
                      fontWeight: '600',
                      cursor: 'pointer',
                      transition: 'all 0.2s ease'
                    }}
                    title="Scan mounted media folders now"
                  >
                    <Play size={11} />
                    <span>Run Scan</span>
                  </button>
                )}

                <button
                  onClick={() => goToSetting(step.tab)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    background: step.completed ? 'rgba(255, 255, 255, 0.05)' : 'rgba(139, 92, 246, 0.2)',
                    border: '1px solid ' + (step.completed ? 'rgba(255, 255, 255, 0.1)' : 'rgba(139, 92, 246, 0.3)'),
                    color: step.completed ? 'var(--text-main)' : '#c084fc',
                    padding: '4px 9px',
                    borderRadius: '6px',
                    fontSize: '0.725rem',
                    fontWeight: '500',
                    cursor: 'pointer',
                    transition: 'all 0.2s ease'
                  }}
                >
                  <span>{step.actionLabel}</span>
                  <ArrowRight size={11} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default AdminOnboardingChecklist;
