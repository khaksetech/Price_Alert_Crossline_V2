/**
 * Vercel calls this every 15 minutes (see vercel.json). It wakes the alert
 * server on Render, which then checks every price it missed while asleep.
 */
export async function GET() {
  const server = process.env.VITE_API_URL?.replace(/\/$/, '');
  if (!server) return Response.json({ error: 'VITE_API_URL is not set' }, { status: 500 });
  try {
    const res = await fetch(`${server}/wake`, { signal: AbortSignal.timeout(55_000) });
    return Response.json({ awake: res.ok });
  } catch {
    // Still starting. It checks missed prices by itself as soon as it is up.
    return Response.json({ awake: false, starting: true });
  }
}
