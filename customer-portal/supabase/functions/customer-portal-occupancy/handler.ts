const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PROJECT_URL = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/;
const TOKEN = /^[0-9a-f]{64}$/;
const MAX_BODY = 512;
const DAY = 86_400_000;

type Dependencies = {
  getEnv(name: string): string | undefined;
  request?: typeof fetch;
  now?: () => Date;
};

function dateMs(value: unknown): number | null {
  if (typeof value !== 'string' || !DATE.test(value)) return null;
  const parsed = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10) === value ? parsed : null;
}

function riyadhDay(now: Date): number | null {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const values = new Map(parts.map(({ type, value }) => [type,value]));
  return dateMs([values.get('year'),values.get('month'),values.get('day')].join('-'));
}

async function readJson(req: Request): Promise<unknown> {
  if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new Error('Invalid content type');
  }
  const reader = req.body?.getReader();
  if (!reader) throw new Error('Missing body');
  const bytes = new Uint8Array(MAX_BODY);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > MAX_BODY) {
        await reader.cancel();
        throw new Error('Body too large');
      }
      bytes.set(value,length);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length)));
}

export function createHandler({ getEnv, request = fetch, now = () => new Date() }: Dependencies) {
  return async (req: Request) => {
    const origin = req.headers.get('origin') || '';
    const allowlist = (getEnv('OCCUPANCY_ALLOWED_ORIGINS') || '').split(',').map(x=>x.trim());
    const allowed = /^https:\/\/[a-z0-9.-]+$/i.test(origin) && allowlist.includes(origin);
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Vary': 'Origin',
    });
    if (allowed) {
      headers.set('Access-Control-Allow-Origin',origin);
      headers.set('Access-Control-Allow-Methods','POST, OPTIONS');
      headers.set('Access-Control-Allow-Headers','content-type');
    }
    const json = (status: number, value: unknown) => new Response(JSON.stringify(value),{status,headers});
    const unavailable = () => json(503,{ error: 'availability_unavailable' });

    if (!allowed) return json(403,{ error: 'origin_denied' });
    if (req.method === 'OPTIONS') return new Response(null,{status:204,headers});
    if (req.method !== 'POST') return json(405,{ error: 'method_not_allowed' });

    // Require explicit pairing with a different Portal project. Neither config
    // nor the read token can be supplied by the caller.
    const portalUrl = getEnv('SUPABASE_URL') || '';
    const expectedPortalUrl = getEnv('OCCUPANCY_PORTAL_URL') || '';
    const core = getEnv('OCCUPANCY_CORE_URL') || '';
    const key = getEnv('OCCUPANCY_CORE_PUBLISHABLE_KEY') || '';
    const token = getEnv('OCCUPANCY_CORE_READER_TOKEN') || '';
    if (getEnv('OCCUPANCY_ENABLED') !== 'true' || !PROJECT_URL.test(portalUrl) ||
        portalUrl !== expectedPortalUrl || !PROJECT_URL.test(core) || core === portalUrl ||
        !/^sb_publishable_[a-zA-Z0-9_-]+$/.test(key) || !TOKEN.test(token)) {
      return unavailable();
    }

    let data: unknown;
    try { data = await readJson(req); } catch (_) {
      return json(400,{ error: 'invalid_request' });
    }
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== 2) {
      return json(400,{ error: 'invalid_request' });
    }
    const { start_date,end_date } = data as Record<string,unknown>;
    const start = dateMs(start_date);
    const end = dateMs(end_date);
    const today = riyadhDay(now());
    if (start === null || end === null || today === null || end < start ||
        end-start > 61*DAY || start < today-62*DAY || end > today+366*DAY) {
      return json(400,{ error: 'invalid_window' });
    }

    try {
      const response = await request(core+'/rest/v1/rpc/customer_portal_core_occupancy',{
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': key },
        body: JSON.stringify({ p_start_date:start_date, p_end_date:end_date, p_reader_token:token }),
        signal: AbortSignal.timeout(5500),
        redirect: 'error',
      });
      if (!response.ok) return unavailable();
      const dates: unknown = await response.json();
      if (!Array.isArray(dates) || dates.length > 62 || new Set(dates).size !== dates.length ||
          dates.some(x=>{ const day = dateMs(x); return day === null || day < start || day > end; })) {
        return unavailable();
      }
      return json(200,{ start_date,end_date,occupied_dates:dates.slice().sort() });
    } catch (_) {
      // Never return or log upstream errors, credentials, or response bodies.
      return unavailable();
    }
  };
}
