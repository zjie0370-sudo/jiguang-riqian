// 埋点上报接口（Vercel Serverless Function）
// 存储：优先使用 Vercel KV / Upstash Redis；没有凭据时退化为内存（仅用于本地调试）

let memStore = global.__JG_MEM__ || (global.__JG_MEM__ = { events: [] });

async function appendToKV(events) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return false;

  // 把 events 批量 RPUSH 到 list: jg:events
  const args = ['RPUSH', 'jg:events', ...events.map((e) => JSON.stringify(e))];
  const resp = await fetch(`${url}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify([args]),
  });
  return resp.ok;
}

module.exports = async (req, res) => {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false });

  try {
    // 读取 body（兼容 node/edge）
    let body = req.body;
    if (!body || typeof body === 'string') {
      try { body = JSON.parse(body || '{}'); } catch (e) { body = {}; }
    }
    if (!body && req.on) {
      body = await new Promise((resolve) => {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
      });
    }
    const events = Array.isArray(body?.events) ? body.events : [];
    if (!events.length) return res.status(200).json({ ok: true, stored: 0 });

    // 补充服务端信息
    const ip = (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim()
            || req.socket?.remoteAddress || '';
    const country = req.headers['x-vercel-ip-country'] || '';
    const city = req.headers['x-vercel-ip-city'] || '';

    const enriched = events.map((e) => ({
      ...e,
      ip,
      country,
      city,
      server_ts: Date.now(),
    }));

    const ok = await appendToKV(enriched);
    if (!ok) {
      memStore.events.push(...enriched);
      if (memStore.events.length > 5000) memStore.events.splice(0, memStore.events.length - 5000);
    }
    return res.status(200).json({ ok: true, stored: enriched.length, backend: ok ? 'kv' : 'mem' });
  } catch (e) {
    return res.status(200).json({ ok: false, err: String(e && e.message || e) });
  }
};
