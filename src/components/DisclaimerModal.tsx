import { ShieldAlert, X } from 'lucide-react';

export function DisclaimerModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 520, lineHeight: 1.65 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <ShieldAlert size={20} style={{ color: 'var(--primary)' }} />
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>Disclaimer</h2>
          </div>
          <button type="button" className="icon-circle" onClick={onClose} aria-label="Close disclaimer">
            <X size={16} />
          </button>
        </div>

        <p style={{ margin: '0 0 12px', fontSize: 13.5, color: 'var(--text)' }}>
          <strong>CineHole</strong> is strictly a client interface and stream-service aggregator. It{' '}
          <strong>does not host, upload, store, distribute, or publish</strong> any movies, TV shows, anime, or
          copyrighted files on its own servers.
        </p>
        <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--text-muted)' }}>
          All titles, artwork, metadata, and playback streams displayed in the app are queried dynamically in real
          time from independent, publicly available third-party APIs, add-ons, and streaming service providers.
        </p>
        <p style={{ margin: '0 0 18px', fontSize: 13, color: 'var(--text-muted)' }}>
          CineHole has no control over, and assumes no responsibility for, the content, legality, or availability of
          external third-party streams. Any copyright or DMCA takedown concerns should be directed directly to the
          respective third-party content hosts.
        </p>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button type="button" className="pill-btn primary" style={{ padding: '8px 18px', fontSize: 13 }} onClick={onClose}>
            Understood
          </button>
        </div>
      </div>
    </div>
  );
}
