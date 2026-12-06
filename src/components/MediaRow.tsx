import { useRef, useState } from 'react';
import { ChevronRight, Film, X } from 'lucide-react';
import type { MediaItem, WatchHistoryEntry } from '../types';
import { godSpeedApi } from '../api/client';
import { useApp } from '../context/AppContext';

const prewarmedCardIds = new Set<string>();

function triggerCardPrewarm(item: MediaItem) {
  if (!item?.title || !navigator.onLine || prewarmedCardIds.has(item.id)) return;
  prewarmedCardIds.add(item.id);
  godSpeedApi.prewarm({
    title: item.title,
    imdbId: item.imdbId,
    tmdbId: item.tmdbId,
    type: item.type,
  });
}

export function MediaCard({
  item,
  subtitle,
  onClick,
}: {
  item: MediaItem;
  subtitle?: string;
  onClick: (item: MediaItem) => void;
}) {
  const [imgError, setImgError] = useState(false);
  const [fallbackSrc, setFallbackSrc] = useState<string | null>(null);
  const { state } = useApp();
  const showTitle = (state?.settings.titlePosition || 'below') !== 'hidden';
  const hoverTimerRef = useRef<number | null>(null);
  const effectiveSrc = fallbackSrc || item.posterUrl;

  return (
    <article
      className="media-card"
      onClick={() => onClick(item)}
      onPointerEnter={() => {
        hoverTimerRef.current = window.setTimeout(() => triggerCardPrewarm(item), 180);
      }}
      onPointerLeave={() => {
        if (hoverTimerRef.current) {
          window.clearTimeout(hoverTimerRef.current);
          hoverTimerRef.current = null;
        }
      }}
      onTouchStart={() => triggerCardPrewarm(item)}
    >
      <div className="media-poster-wrap">
        {effectiveSrc && !imgError ? (
          <img
            src={effectiveSrc}
            alt={item.title}
            className="media-poster"
            loading="lazy"
            decoding="async"
            onLoad={(e) => {
              if (e.currentTarget.naturalWidth <= 2 && !fallbackSrc && !effectiveSrc.startsWith('/api/poster')) {
                setFallbackSrc(
                  `/api/poster?url=${encodeURIComponent(effectiveSrc)}&imdb=${encodeURIComponent(item.imdbId || '')}&title=${encodeURIComponent(item.title)}&year=${encodeURIComponent(String(item.year || ''))}`,
                );
              }
            }}
            onError={() => {
              if (!fallbackSrc && !effectiveSrc.startsWith('/api/poster')) {
                setFallbackSrc(
                  `/api/poster?url=${encodeURIComponent(effectiveSrc)}&imdb=${encodeURIComponent(item.imdbId || '')}&title=${encodeURIComponent(item.title)}&year=${encodeURIComponent(String(item.year || ''))}`,
                );
              } else {
                setImgError(true);
              }
            }}
          />
        ) : (
          <div
            style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              padding: 12,
              textAlign: 'center',
              color: 'var(--text-muted)',
              background: 'linear-gradient(145deg, var(--surface), var(--surface-2))',
            }}
          >
            <Film size={26} />
            <span style={{ fontSize: 12, fontWeight: 600 }}>{item.title}</span>
          </div>
        )}
      </div>
      {showTitle && <p className="media-title">{subtitle ? `${item.title} · ${subtitle}` : item.title}</p>}
    </article>
  );
}

export function ContinueWatchingCard({
  entry,
  onOpen,
  onRemove,
}: {
  entry: WatchHistoryEntry;
  onOpen: (item: MediaItem) => void;
  onRemove: (id: string) => void;
}) {
  const pct = entry.durationSec > 0 ? Math.min(100, Math.max(4, Math.round((entry.positionSec / entry.durationSec) * 100))) : 10;
  const sourceLabel = entry.item.extensionPackage || entry.item.sourceOrigin.toUpperCase();

  return (
    <div className="cw-card" onClick={() => onOpen(entry.item)}>
      {entry.item.posterUrl ? (
        <img src={entry.item.posterUrl} alt={entry.item.title} className="cw-poster" loading="lazy" decoding="async" />
      ) : (
        <div className="cw-poster" style={{ display: 'grid', placeItems: 'center' }}>
          <Film size={22} />
        </div>
      )}
      <div className="cw-body">
        <div style={{ paddingRight: 20 }}>
          <div
            style={{
              fontWeight: 700,
              fontSize: 14,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {entry.item.title}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
            <span className="badge" style={{ fontSize: 10 }}>
              {sourceLabel}
            </span>
            <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 600 }}>
              {entry.item.type.toUpperCase()}
            </span>
          </div>
        </div>

        <div>
          <div
            style={{
              height: 4,
              width: '100%',
              borderRadius: 999,
              background: 'rgba(255,255,255,0.22)',
              overflow: 'hidden',
              marginBottom: 4,
            }}
          >
            <div style={{ width: `${pct}%`, height: '100%', background: '#ffffff' }} />
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {entry.season && entry.episode ? `S${entry.season} · E${entry.episode} · ` : ''}
            {pct}% watched
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRemove(entry.id);
        }}
        title="Remove"
        style={{
          position: 'absolute',
          top: 8,
          right: 8,
          width: 22,
          height: 22,
          borderRadius: 999,
          border: 'none',
          background: 'rgba(255,255,255,0.1)',
          color: 'var(--text-muted)',
          display: 'grid',
          placeItems: 'center',
          cursor: 'pointer',
        }}
      >
        <X size={12} />
      </button>
    </div>
  );
}

export function MediaRow({
  title,
  items,
  onSelect,
  onViewAll,
  badge,
}: {
  title: string;
  items: MediaItem[];
  onSelect: (item: MediaItem) => void;
  onViewAll?: () => void;
  badge?: string;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);

  if (items.length === 0) return null;

  return (
    <section className="shelf">
      <div className="shelf-header">
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
          <div className="shelf-title-wrap">
            <h2 className="shelf-title">{title}</h2>
            <span className="shelf-underline" />
          </div>
          {badge && (
            <span className="badge" style={{ marginTop: 3 }}>
              {badge}
            </span>
          )}
        </div>
        {onViewAll && (
          <button type="button" className="view-all-pill" onClick={onViewAll}>
            View All <ChevronRight size={14} />
          </button>
        )}
      </div>

      <div ref={scrollerRef} className="shelf-scroll no-scrollbar">
        {items.map((item) => (
          <MediaCard key={item.id} item={item} onClick={onSelect} />
        ))}
      </div>
    </section>
  );
}
