import { dismiss, useStore } from '../store';
import { Icon } from './icons';
import { openHit } from './nav';

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" role="status">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`}>
          <div>
            <strong>{t.title}</strong>
            {t.detail && <p>{t.detail}</p>}
            {t.event && (
              <button
                className="link"
                onClick={() => {
                  openHit(t.event!);
                  dismiss(t.id);
                }}
              >
                Show on chart
              </button>
            )}
          </div>
          <button className="toast-close" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
