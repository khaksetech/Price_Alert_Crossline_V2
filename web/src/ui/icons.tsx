const paths = {
  home: 'M3 10.8 12 3l9 7.8M5.5 9.5V21h13V9.5M9.5 21v-6h5v6',
  chart: 'M4 19V5M4 19h16M7 15l3-4 3 2 5-7M16 6h2v2',
  coins: 'M9 14.5a5.5 5.5 0 1 0 0-11a5.5 5.5 0 0 0 0 11zM7.2 9h3.6M9 6.8v4.4M13.5 15.5L16 18l4-4M20 14v4h-4',
  lines: 'M4.2 16l2.7-2.8M9.4 12.7l1.3.6M13 13l6-6M4.5 17a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0M9.5 12a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0M13.5 14a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0M21.5 6a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0',
  price: 'M3 12h18M8 8l4-4 4 4M12 4v5M8 16l4 4 4-4M12 20v-5',
  logs: 'M6 3h9l3 3v15H6zM15 3v4h4M9 11h6M9 15h6M9 19h4',
  send: 'M21 4L3 11.5l6 2.2M21 4l-3.5 16L9 13.7M21 4L9 13.7V20l3.2-3.8',
  menu: 'M4 7h16M4 12h16M4 17h16',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4',
  cursor: 'M5 3l6 16 2.5-6.5L20 10z',
  trend: 'M6.5 17.5l11-11M6.5 19a2 2 0 1 1-4 0a2 2 0 1 1 4 0M21.5 5a2 2 0 1 1-4 0a2 2 0 1 1 4 0',
  horizontal: 'M3 12h6M15 12h6M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0',
  rect: 'M4.5 6.5h15v11h-15z',
  range: 'M4 4h16M4 20h16M12 7.5v9M9 10l3-3 3 3M9 14l3 3 3-3',
  profile: 'M4 3.5v17M4 6h6M4 10h15M4 14h10M4 18h5',
  down: 'M7 10l5 5 5-5',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  magnet: 'M5 4v8a7 7 0 0 0 14 0V4h-4v8a3 3 0 0 1-6 0V4zM5 8h4M15 8h4',
  bubbles: 'M9 19a5.5 5.5 0 1 0 0-11a5.5 5.5 0 0 0 0 11zM17.5 9a3 3 0 1 0 0-6a3 3 0 0 0 0 6zM18.5 19a2 2 0 1 0 0-4a2 2 0 0 0 0 4z',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3M12 14.5v2',
  unlock: 'M6 11h12v9H6zM8.5 11V7a3.5 3.5 0 0 1 6.8-1.2M12 14.5v2',
  panel: 'M4 5h16v14H4zM14.5 5v14',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  extend: 'M5 17L19 7M19 7h-5M19 7v5M6.5 18a2 2 0 1 1-4 0a2 2 0 1 1 4 0',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13a6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20',
  close: 'M6 6l12 12M18 6L6 18',
  user: 'M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  sun: 'M12 16a4 4 0 1 0 0-8a4 4 0 0 0 0 8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19',
  moon: 'M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z',
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}

export function BrandMark({ size = 40 }: { size?: number }) {
  return (
    <span className="brand-mark" style={{ width: size, height: size }} aria-hidden="true">
      <svg width={size * 0.62} height={size * 0.62} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
        <path d="M3 19l6.3-5M14.7 10L21 5" />
        <circle cx="12" cy="12" r="3.2" />
      </svg>
    </span>
  );
}
