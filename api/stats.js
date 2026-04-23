// 后台看板数据接口：拉取埋点 + 聚合
// 访问需要 Basic Auth；密码由环境变量 ADMIN_PASSWORD 控制（默认 jiguang2026）

async function readAllFromKV() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const resp = await fetch(`${url}/lrange/jg:events/0/-1`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  const list = Array.isArray(data?.result) ? data.result : [];
  return list.map((s) => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
}

function authOK(req) {
  const pwd = process.env.ADMIN_PASSWORD || 'jiguang2026';
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Basic ')) return false;
  try {
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    const [, p] = decoded.split(':');
    return p === pwd;
  } catch { return false; }
}

function aggregate(events) {
  const byDay = {};           // 日期 -> {pv, uv(Set), sessions(Set)}
  const byEvent = {};         // 事件名 -> 次数
  const funnel = { page_view: 0, start_divining: 0, result_show: 0, unlock_click: 0, pay_confirm: 0 };
  const viewerSet = new Set();
  const weakCount = { career: 0, love: 0, wealth: 0, health: 0 };
  const refer = {};
  const cities = {};
  const recent = [];

  for (const e of events) {
    const ts = e.ts || e.server_ts || Date.now();
    const day = new Date(ts).toISOString().slice(0, 10);
    if (!byDay[day]) byDay[day] = { pv: 0, uv: new Set(), sid: new Set() };
    if (e.event === 'page_view') byDay[day].pv++;
    byDay[day].uv.add(e.vid);
    byDay[day].sid.add(e.sid);

    byEvent[e.event] = (byEvent[e.event] || 0) + 1;
    if (funnel[e.event] !== undefined) funnel[e.event]++;

    viewerSet.add(e.vid);

    if (e.event === 'result_show' && e.props?.weak) {
      weakCount[e.props.weak] = (weakCount[e.props.weak] || 0) + 1;
    }

    if (e.ref) {
      let host = e.ref;
      try { host = new URL(e.ref).hostname || e.ref; } catch {}
      refer[host] = (refer[host] || 0) + 1;
    }

    if (e.city) cities[e.city] = (cities[e.city] || 0) + 1;

    recent.push({
      ts,
      event: e.event,
      vid: (e.vid || '').slice(0, 10),
      props: e.props || {},
      city: e.city || '',
      ua: (e.ua || '').slice(0, 60),
    });
  }

  const daily = Object.keys(byDay).sort().map((d) => ({
    day: d, pv: byDay[d].pv, uv: byDay[d].uv.size, sessions: byDay[d].sid.size,
  }));

  recent.sort((a, b) => b.ts - a.ts);

  return {
    total: {
      events: events.length,
      uv: viewerSet.size,
      pv: byEvent.page_view || 0,
    },
    daily,
    byEvent,
    funnel,
    weakCount,
    refer: Object.entries(refer).sort((a, b) => b[1] - a[1]).slice(0, 10),
    cities: Object.entries(cities).sort((a, b) => b[1] - a[1]).slice(0, 10),
    recent: recent.slice(0, 100),
  };
}

module.exports = async (req, res) => {
  if (!authOK(req)) {
    res.setHeader('WWW-Authenticate', 'Basic realm="JiGuang Admin"');
    return res.status(401).end('Auth required');
  }
  try {
    let events = await readAllFromKV();
    if (!events) {
      const mem = global.__JG_MEM__ || { events: [] };
      events = mem.events;
    }
    const agg = aggregate(events);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ ok: true, ...agg });
  } catch (e) {
    return res.status(200).json({ ok: false, err: String(e && e.message || e) });
  }
};
