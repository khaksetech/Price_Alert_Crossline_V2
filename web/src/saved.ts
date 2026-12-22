/** Small values kept in this browser. Storage can be blocked, so every call is guarded. */
export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`crossline.${key}`);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(`crossline.${key}`);
    else localStorage.setItem(`crossline.${key}`, JSON.stringify(value));
  } catch {
    // Private mode or full storage: the app still works, it just won't remember this.
  }
}
