import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Tool } from '../chart/controller';
import { setState, useStore } from '../store';
import { Icon, type IconName } from './icons';
import { needAccount } from './nav';

type Item = { tool: Tool; icon: IconName; label: string };

const GROUPS: { title: string; items: Item[] }[] = [
  {
    title: 'Draw',
    items: [
      { tool: 'cursor', icon: 'cursor', label: 'Select and move' },
      { tool: 'trend', icon: 'extend', label: 'Trend line' },
      { tool: 'segment', icon: 'trend', label: 'Fixed trend line' },
      { tool: 'horizontal', icon: 'horizontal', label: 'Horizontal line' },
      { tool: 'rect', icon: 'rect', label: 'Rectangle' },
    ],
  },
  {
    title: 'Measure',
    items: [
      { tool: 'range', icon: 'range', label: 'Price range' },
      { tool: 'profile', icon: 'profile', label: 'Volume profile' },
    ],
  },
];
const ALL = GROUPS.flatMap((g) => g.items);

/** All chart tools in one list. The button shows the tool in use. */
export function ToolMenu({ onBigTrades }: { onBigTrades: () => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const tool = useStore((s) => s.tool);
  const magnet = useStore((s) => s.magnet);
  const bigTrades = useStore((s) => s.bigTrades);
  const current = ALL.find((t) => t.tool === tool)!;
  const drawing = tool !== 'cursor';

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role^=menuitem][aria-checked=true]')?.focus();
    const outside = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);

  const onKey = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      setOpen(false);
      root.current?.querySelector('button')?.focus();
    }
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const items = [...root.current!.querySelectorAll<HTMLElement>('[role^=menuitem]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + step + items.length) % items.length].focus();
  };

  const pick = (next: Tool) => {
    setOpen(false);
    if (next === 'cursor' || !needAccount()) setState({ tool: next, selected: null });
  };

  return (
    <div className="tool-menu" ref={root} onKeyDown={onKey}>
      <button className={`tool-button${drawing ? ' on' : ''}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={current.icon} />
        <span>{drawing ? current.label : 'Tools'}</span>
        {magnet && <Icon name="magnet" size={13} />}
        <Icon name="down" size={14} />
      </button>
      {open && (
        <div className="tool-list" role="menu" aria-label="Chart tools">
          {GROUPS.map((group) => (
            <div key={group.title} role="group" aria-label={group.title}>
              <h3>{group.title}</h3>
              {group.items.map((item) => (
                <button key={item.tool} role="menuitemradio" aria-checked={tool === item.tool} onClick={() => pick(item.tool)}>
                  <Icon name={item.icon} />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          ))}
          <div role="group" aria-label="Options">
            <h3>Options</h3>
            <button role="menuitemcheckbox" aria-checked={magnet} onClick={() => setState({ magnet: !magnet })}>
              <Icon name="magnet" />
              <span>Snap to candle prices</span>
              {magnet && <Icon name="check" />}
            </button>
            <button
              role="menuitemcheckbox"
              aria-checked={bigTrades}
              onClick={() => {
                setOpen(false);
                onBigTrades();
              }}
            >
              <Icon name="bubbles" />
              <span>Big trades</span>
              {bigTrades && <Icon name="check" />}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
