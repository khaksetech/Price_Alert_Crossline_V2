import type { Side } from '../format';

const TABS: { side: Side; label: string }[] = [
  { side: 'spot', label: 'Spot' },
  { side: 'futures', label: 'Futures' },
];

export function SideTabs({ side, onChange }: { side: Side; onChange: (side: Side) => void }) {
  return (
    <div className="segmented side-tabs" role="group" aria-label="Market">
      {TABS.map((tab) => (
        <button key={tab.side} type="button" aria-pressed={side === tab.side} onClick={() => onChange(tab.side)}>
          {tab.label}
        </button>
      ))}
    </div>
  );
}
