import { useState } from 'react';
import { Ticket, MonitorPlay, Tv } from 'lucide-react';

const TMDB_LOGO_BASE = 'https://image.tmdb.org/t/p/w92';

function buildTooltipText(watchInfo) {
  if (!watchInfo) return '';
  const regionSuffix = watchInfo.isFallbackRegion && watchInfo.region ? ` (${watchInfo.region})` : '';

  if (watchInfo.category === 'streamer') {
    const names = Array.isArray(watchInfo.providers) && watchInfo.providers.length > 0
      ? watchInfo.providers.map((p) => p.providerName).filter(Boolean)
      : [watchInfo.providerName || watchInfo.label].filter(Boolean);
    const joined = names.length > 0 ? names.join(', ') : 'Streaming';
    return `Streaming on ${joined}${regionSuffix}`;
  }

  if (watchInfo.category === 'cinema') {
    return `${watchInfo.label || 'In Cinemas'} • Theatrical Release${regionSuffix}`;
  }

  if (watchInfo.category === 'digital') {
    return `${watchInfo.label || 'Digital Release'}${regionSuffix}`;
  }

  return `${watchInfo.label || ''}${regionSuffix}`;
}

const StreamerLogo = ({ logoPath, name, size = 24, decorative = false, className = '' }) => {
  const [failed, setFailed] = useState(false);

  if (!logoPath || failed) {
    return (
      <span
        className={`movie-watch-fallback-logo ${className}`}
        style={{ width: `${size}px`, height: `${size}px` }}
        aria-hidden={decorative ? 'true' : undefined}
      >
        <Tv size={Math.max(11, Math.round(size * 0.62))} aria-hidden="true" />
      </span>
    );
  }

  return (
    <img
      src={`${TMDB_LOGO_BASE}${logoPath}`}
      alt={decorative ? '' : (name || 'Streaming platform')}
      loading="lazy"
      onError={() => setFailed(true)}
      className={`movie-watch-provider-img ${className}`}
      style={{ width: `${size}px`, height: `${size}px` }}
    />
  );
};

/**
 * Displays where a movie can be watched (cinema theatrical release, specific streaming service logo, or digital/VOD).
 *
 * Variants:
 * - "card-overlay": Compact icon badge overlaid on Search/Discover media cards.
 * - "calendar-pill": Ultra-compact inline icon for Desktop Month View event pills.
 * - "calendar-card": Icon + label subtitle for Calendar event cards (Week view, Popover, Mobile agenda).
 * - "inline-pill": Compact pill with icon + text for Search List table & Movie Details header.
 */
const MovieWatchBadge = ({ watchInfo, variant = 'card-overlay', showAllProviders = false }) => {
  if (!watchInfo || !watchInfo.category) return null;

  const tooltip = buildTooltipText(watchInfo);
  const providers = Array.isArray(watchInfo.providers) && watchInfo.providers.length > 0
    ? watchInfo.providers
    : (watchInfo.category === 'streamer'
      ? [{
          providerId: watchInfo.providerId || 'primary',
          providerName: watchInfo.providerName || watchInfo.label || 'Streaming',
          logoPath: watchInfo.logoPath || null
        }]
      : []);

  // 1. Desktop Calendar Month View tiny inline icon
  if (variant === 'calendar-pill') {
    if (watchInfo.category === 'streamer') {
      const primary = providers[0];
      return (
        <span
          className="movie-watch-calendar-pill-icon"
          title={tooltip}
        >
          <StreamerLogo
            logoPath={primary?.logoPath}
            name={tooltip}
            size={15}
            decorative={false}
          />
        </span>
      );
    }

    const isCinema = watchInfo.category === 'cinema';
    return (
      <span
        className={`movie-watch-calendar-pill-icon ${isCinema ? 'is-cinema' : 'is-digital'}`}
        role="img"
        aria-label={tooltip}
        title={tooltip}
      >
        {isCinema ? (
          <Ticket size={13} strokeWidth={2.25} aria-hidden="true" />
        ) : (
          <MonitorPlay size={13} strokeWidth={2.25} aria-hidden="true" />
        )}
      </span>
    );
  }

  // 2. Calendar Event Card subtitle row (replaces generic "Movie Release")
  if (variant === 'calendar-card') {
    if (watchInfo.category === 'streamer') {
      const visibleProviders = providers.slice(0, 2);
      const extraCount = Math.max(0, providers.length - visibleProviders.length);
      const labelText = visibleProviders.map((p) => p.providerName).join(' • ') + (extraCount > 0 ? ` +${extraCount}` : '');

      return (
        <div className="movie-watch-calendar-card" title={tooltip}>
          <span className="movie-watch-logo-stack">
            {visibleProviders.map((p, idx) => (
              <StreamerLogo
                key={p.providerId || idx}
                logoPath={p.logoPath}
                name={p.providerName}
                size={18}
                decorative={true}
              />
            ))}
          </span>
          <span className="movie-watch-calendar-label">{labelText}</span>
        </div>
      );
    }

    const isCinema = watchInfo.category === 'cinema';
    return (
      <div
        className={`movie-watch-calendar-card ${isCinema ? 'is-cinema' : 'is-digital'}`}
        title={tooltip}
      >
        {isCinema ? (
          <Ticket size={15} strokeWidth={2.2} aria-hidden="true" />
        ) : (
          <MonitorPlay size={15} strokeWidth={2.2} aria-hidden="true" />
        )}
        <span className="movie-watch-calendar-label">{watchInfo.label || (isCinema ? 'In Cinemas' : 'Digital Release')}</span>
      </div>
    );
  }

  // 3. Inline pill (Search List Table & Movie Details Header)
  if (variant === 'inline-pill') {
    if (watchInfo.category === 'streamer') {
      const listToShow = showAllProviders ? providers.slice(0, 4) : providers.slice(0, 1);
      const extraCount = !showAllProviders ? Math.max(0, providers.length - 1) : 0;

      return (
        <span className="movie-watch-inline-group" title={tooltip}>
          {listToShow.map((p, idx) => (
            <span key={p.providerId || idx} className="movie-watch-inline-pill is-streamer">
              <StreamerLogo
                logoPath={p.logoPath}
                name={p.providerName}
                size={16}
                decorative={true}
              />
              <span>{p.providerName}</span>
              {extraCount > 0 && idx === 0 && (
                <span className="movie-watch-extra-count">+{extraCount}</span>
              )}
            </span>
          ))}
        </span>
      );
    }

    const isCinema = watchInfo.category === 'cinema';
    return (
      <span
        className={`movie-watch-inline-pill ${isCinema ? 'is-cinema' : 'is-digital'}`}
        title={tooltip}
      >
        {isCinema ? (
          <Ticket size={14} strokeWidth={2.2} aria-hidden="true" />
        ) : (
          <MonitorPlay size={14} strokeWidth={2.2} aria-hidden="true" />
        )}
        <span>{watchInfo.label || (isCinema ? 'In Cinemas' : 'Digital Release')}</span>
      </span>
    );
  }

  // 4. Default: "card-overlay" (Search & Discover Grid Cards)
  if (watchInfo.category === 'streamer') {
    const visibleProviders = providers.slice(0, 2);
    const extraCount = Math.max(0, providers.length - visibleProviders.length);

    return (
      <div
        className="movie-watch-badge is-streamer"
        role="img"
        aria-label={tooltip}
        title={tooltip}
      >
        {visibleProviders.map((p, idx) => (
          <StreamerLogo
            key={p.providerId || idx}
            logoPath={p.logoPath}
            name={p.providerName}
            size={visibleProviders.length > 1 ? 22 : 26}
            decorative={true}
          />
        ))}
        {extraCount > 0 && (
          <span className="movie-watch-badge-plus" aria-hidden="true">+{extraCount}</span>
        )}
      </div>
    );
  }

  const isCinema = watchInfo.category === 'cinema';
  return (
    <div
      className={`movie-watch-badge ${isCinema ? 'is-cinema' : 'is-digital'}`}
      role="img"
      aria-label={tooltip}
      title={tooltip}
    >
      {isCinema ? (
        <Ticket size={15} strokeWidth={2.25} aria-hidden="true" />
      ) : (
        <MonitorPlay size={15} strokeWidth={2.25} aria-hidden="true" />
      )}
    </div>
  );
};

export default MovieWatchBadge;
