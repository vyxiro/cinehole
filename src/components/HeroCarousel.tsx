import React, { useEffect, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import { godSpeedApi } from '../api/client';
import type { MediaItem } from '../types';

interface HeroCarouselProps {
  items: MediaItem[];
  onOpenDetails: (item: MediaItem) => void;
  topLeft?: React.ReactNode;
  topRight?: React.ReactNode;
}

export function HeroCarousel({ items, onOpenDetails, topLeft, topRight }: HeroCarouselProps) {
  const [index, setIndex] = useState(0);
  const [logoFailed, setLogoFailed] = useState<Record<string, boolean>>({});
  const slides = items.slice(0, 8);

  useEffect(() => {
    setIndex(0);
  }, [items]);

  useEffect(() => {
    if (slides.length <= 1) return;
    const id = setInterval(() => {
      setIndex((i) => (i + 1) % slides.length);
    }, 5500);
    return () => clearInterval(id);
  }, [slides.length]);

  const active = slides.length > 0 ? slides[index % slides.length] : null;

  useEffect(() => {
    if (!active?.title) return;
    const t = setTimeout(() => {
      godSpeedApi.prewarm({
        title: active.title,
        imdbId: active.imdbId,
        tmdbId: active.tmdbId,
        type: active.type,
      });
    }, 650);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);

  if (!active) {
    if (!topLeft && !topRight) return null;
    return (
      <header
        className="sky-hero-top"
        style={{
          position: 'relative',
          background: 'linear-gradient(180deg, rgba(10, 12, 18, 0.88) 0%, rgba(10, 12, 18, 0.42) 100%)',
          marginBottom: 8,
        }}
      >
        <div>{topLeft}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>{topRight}</div>
      </header>
    );
  }
  const posterProxy = `/api/poster?url=${encodeURIComponent(active.bannerUrl || active.posterUrl || '')}&imdb=${encodeURIComponent(active.imdbId || '')}&title=${encodeURIComponent(active.title)}&year=${encodeURIComponent(String(active.year || ''))}`;
  const bgImage = active.bannerUrl || active.posterUrl || posterProxy;
  const showLogo = Boolean(active.logoUrl && !logoFailed[active.id]);

  return (
    <section className="sky-hero" aria-label="Featured Spotlight" onClick={() => onOpenDetails(active)}>
      {bgImage && (
        <img
          key={active.id}
          src={bgImage}
          alt={active.title}
          className="sky-hero-img"
          onLoad={(e) => {
            if (e.currentTarget.naturalWidth <= 2 && e.currentTarget.src !== posterProxy) {
              e.currentTarget.src = active.posterUrl || posterProxy;
            }
          }}
          onError={(e) => {
            if (!e.currentTarget.dataset.fb) {
              e.currentTarget.dataset.fb = '1';
              e.currentTarget.src = active.posterUrl && e.currentTarget.src !== active.posterUrl ? active.posterUrl : posterProxy;
            } else if (e.currentTarget.dataset.fb === '1' && !e.currentTarget.src.includes('/api/poster')) {
              e.currentTarget.dataset.fb = '2';
              e.currentTarget.src = posterProxy;
            }
          }}
        />
      )}
      <div className="sky-hero-scrim" />

      {(topLeft || topRight) && (
        <div className="sky-hero-top" onClick={(e) => e.stopPropagation()}>
          <div>{topLeft}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>{topRight}</div>
        </div>
      )}

      {slides.length > 1 && (
        <>
          <button
            type="button"
            className="sky-hero-arrow"
            style={{ left: 18 }}
            onClick={(e) => {
              e.stopPropagation();
              setIndex((i) => (i - 1 + slides.length) % slides.length);
            }}
            aria-label="Previous slide"
          >
            <ChevronLeft size={20} />
          </button>
          <button
            type="button"
            className="sky-hero-arrow"
            style={{ right: 18 }}
            onClick={(e) => {
              e.stopPropagation();
              setIndex((i) => (i + 1) % slides.length);
            }}
            aria-label="Next slide"
          >
            <ChevronRight size={20} />
          </button>
        </>
      )}

      <div className="sky-hero-center">
        {showLogo ? (
          <img
            key={active.logoUrl}
            src={active.logoUrl}
            alt={active.title}
            className="sky-hero-logo"
            onLoad={(e) => {
              if (e.currentTarget.naturalWidth <= 2) {
                setLogoFailed((prev) => ({ ...prev, [active.id]: true }));
              }
            }}
            onError={() => setLogoFailed((prev) => ({ ...prev, [active.id]: true }))}
          />
        ) : (
          <h1 className="sky-hero-title">{active.title}</h1>
        )}

        <div className="sky-hero-meta">
          <span
            style={{
              padding: '2px 8px',
              borderRadius: 6,
              border: '1px solid rgba(255,255,255,0.35)',
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.04em',
            }}
          >
            {active.type.toUpperCase()}
          </span>
          {active.tags && active.tags.length > 0 && <span>{active.tags.slice(0, 3).join(' · ')}</span>}
          {active.year && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Calendar size={12} /> {active.year}
            </span>
          )}
        </div>

        {slides.length > 1 && (
          <div
            style={{ display: 'flex', alignItems: 'center', gap: 6, pointerEvents: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            {slides.map((s, i) => (
              <button
                key={s.id}
                type="button"
                aria-label={`Slide ${i + 1}`}
                onClick={() => setIndex(i)}
                style={{
                  width: i === index ? 24 : 6,
                  height: 5,
                  borderRadius: 999,
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  background: i === index ? '#ffffff' : 'rgba(255,255,255,0.35)',
                  transition: 'all 0.25s ease',
                }}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
