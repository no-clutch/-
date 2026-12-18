/**
 * RealtyCRM — минимальный рабочий прототип
 * Цифровизация процессов риэлтерского агентства
 *
 * Запуск: node server.js
 * Открыть: http://localhost:3000
 *
 * Логины:
 *   admin@agency.ru / admin123
 *   agent@agency.ru / agent123
 */

const http = require('http');
const SECRET = 'realty-practice-2026';

// Данные хранятся в SQLite. Интерфейс и API используют прежнюю структуру объектов.
function userName(db, id) {
  const u = db.users.find(x => x.id === id);
  return u ? u.full_name : null;
}

function makeToken(user) {
  const payload = Buffer.from(JSON.stringify({
    id: user.id, email: user.email, role: user.role,
    full_name: user.full_name, exp: Date.now() + 7 * 86400000
  })).toString('base64');
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('hex').slice(0, 16);
  return payload + '.' + sig;
}

function parseToken(token) {
  if (!token) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', SECRET).update(payload).digest('hex').slice(0, 16);
  if (sig !== expected) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64').toString());
    if (data.exp < Date.now()) return null;
    return data;
  } catch { return null; }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => data += chunk);
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch { resolve({}); }
    });
    req.on('error', reject);
  });
}

function json(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS'
  });
  res.end(JSON.stringify(data));
}

function getAuth(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return parseToken(h.slice(7));
  return null;
}

async function handleAPI(req, res, pathname) {
  const method = req.method;
  const parsed = url.parse(req.url, true);
  const query = parsed.query;

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS'
    });
    return res.end();
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readBody(req);
    const db = loadDB();
    const user = db.users.find(u => u.email === body.email && u.password === body.password);
    if (!user) return json(res, 401, { error: 'Неверный email или пароль' });
    return json(res, 200, {
      token: makeToken(user),
      user: { id: user.id, email: user.email, full_name: user.full_name, role: user.role, phone: user.phone }
    });
  }

  const user = getAuth(req);
  if (!user && pathname.startsWith('/api/')) {
    return json(res, 401, { error: 'Нет токена' });
  }

  const db = loadDB();

  if (pathname === '/api/dashboard' && method === 'GET') {
    const properties = db.properties.filter(p => p.status === 'active').length;
    const clients = db.clients.filter(c => !['deal', 'rejected'].includes(c.status)).length;
    const showings = db.showings.filter(s => s.result === 'pending').length;
    const deals = db.deals.filter(d => !['closed', 'cancelled'].includes(d.stage)).length;
    const recentProps = [...db.properties]
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 5)
      .map(p => ({ ...p, agent_name: userName(db, p.agent_id) }));
    const upcomingShowings = db.showings.filter(s => s.result === 'pending')
      .sort((a, b) => new Date(a.datetime) - new Date(b.datetime)).slice(0, 5)
      .map(s => {
        const prop = db.properties.find(p => p.id === s.property_id);
        const client = db.clients.find(c => c.id === s.client_id);
        return { ...s, property_title: prop?.title, client_name: client?.full_name };
      });
    return json(res, 200, { stats: { properties, clients, showings, deals }, recentProps, upcomingShowings });
  }

  if (pathname === '/api/properties' && method === 'GET') {
    let list = db.properties.map(p => ({ ...p, agent_name: userName(db, p.agent_id) }));
    if (query.status) list = list.filter(p => p.status === query.status);
    if (query.type) list = list.filter(p => p.type === query.type);
    if (query.q) {
      const lq = query.q.toLowerCase();
      list = list.filter(p =>
        (p.title || '').toLowerCase().includes(lq) ||
        (p.address || '').toLowerCase().includes(lq) ||
        (p.district || '').toLowerCase().includes(lq)
      );
    }
    list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return json(res, 200, list);
  }

  if (pathname === '/api/properties' && method === 'POST') {
    const body = await readBody(req);
    if (!body.title || !body.type || !body.address || body.price == null)
      return json(res, 400, { error: 'title, type, address, price обязательны' });
    const prop = {
      id: nextId(db, 'properties'), title: body.title, type: body.type, address: body.address,
      district: body.district || null, rooms: body.rooms || null, area: body.area || null,
      floor: body.floor || null, price: Number(body.price), description: body.description || null,
      status: body.status || 'active', agent_id: user.id,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString()
    };
    db.properties.push(prop);
    saveDB(db);
    return json(res, 201, prop);
  }

  const propMatch = pathname.match(/^\/api\/properties\/(\d+)$/);
  if (propMatch) {
    const id = Number(propMatch[1]);
    const idx = db.properties.findIndex(p => p.id === id);
    if (method === 'GET') {
      if (idx === -1) return json(res, 404, { error: 'Объект не найден' });
      return json(res, 200, { ...db.properties[idx], agent_name: userName(db, db.properties[idx].agent_id) });
    }
    if (method === 'PUT') {
      if (idx === -1) return json(res, 404, { error: 'Объект не найден' });
      const body = await readBody(req);
      ['title','type','address','district','rooms','area','floor','price','description','status'].forEach(f => {
        if (body[f] !== undefined) db.properties[idx][f] = body[f];
      });
      db.properties[idx].updated_at = new Date().toISOString();
      saveDB(db);
      return json(res, 200, db.properties[idx]);
    }
    if (method === 'DELETE') {
      if (idx === -1) return json(res, 404, { error: 'Объект не найден' });
      db.properties.splice(idx, 1);
      saveDB(db);
      return json(res, 200, { ok: true });
    }
  }

  if (pathname === '/api/clients' && method === 'GET') {
    let list = db.clients.map(c => ({ ...c, agent_name: userName(db, c.agent_id) }));
    if (query.status) list = list.filter(c => c.status === query.status);
    if (query.type) list = list.filter(c => c.type === query.type);
    if (query.q) {
      const lq = query.q.toLowerCase();
      list = list.filter(c => (c.full_name || '').toLowerCase().includes(lq) || (c.phone || '').includes(query.q));
    }
    list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return json(res, 200, list);
  }

  if (pathname === '/api/clients' && method === 'POST') {
    const body = await readBody(req);
    if (!body.full_name) return json(res, 400, { error: 'full_name обязателен' });
    const client = {
      id: nextId(db, 'clients'), full_name: body.full_name, phone: body.phone || null,
      email: body.email || null, type: body.type || null, source: body.source || null,
      notes: body.notes || null, status: body.status || 'new', agent_id: user.id,
      created_at: new Date().toISOString()
    };
    db.clients.push(client);
    saveDB(db);
    return json(res, 201, client);
  }

  const clientMatch = pathname.match(/^\/api\/clients\/(\d+)$/);
  if (clientMatch) {
    const id = Number(clientMatch[1]);
    const idx = db.clients.findIndex(c => c.id === id);
    if (method === 'PUT') {
      if (idx === -1) return json(res, 404, { error: 'Клиент не найден' });
      const body = await readBody(req);
      ['full_name','phone','email','type','source','notes','status'].forEach(f => {
        if (body[f] !== undefined) db.clients[idx][f] = body[f];
      });
      saveDB(db);
      return json(res, 200, db.clients[idx]);
    }
    if (method === 'DELETE') {
      if (idx === -1) return json(res, 404, { error: 'Клиент не найден' });
      db.clients.splice(idx, 1);
      saveDB(db);
      return json(res, 200, { ok: true });
    }
  }

  if (pathname === '/api/showings' && method === 'GET') {
    const list = db.showings.map(s => {
      const prop = db.properties.find(p => p.id === s.property_id);
      const client = db.clients.find(c => c.id === s.client_id);
      return {
        ...s, property_title: prop?.title, property_address: prop?.address,
        client_name: client?.full_name, client_phone: client?.phone,
        agent_name: userName(db, s.agent_id)
      };
    }).sort((a, b) => new Date(b.datetime) - new Date(a.datetime));
    return json(res, 200, list);
  }

  if (pathname === '/api/showings' && method === 'POST') {
    const body = await readBody(req);
    if (!body.property_id || !body.client_id || !body.datetime)
      return json(res, 400, { error: 'property_id, client_id, datetime обязательны' });
    const showing = {
      id: nextId(db, 'showings'), property_id: Number(body.property_id),
      client_id: Number(body.client_id), agent_id: user.id, datetime: body.datetime,
      result: 'pending', comment: body.comment || null, created_at: new Date().toISOString()
    };
    db.showings.push(showing);
    saveDB(db);
    return json(res, 201, showing);
  }

  const showMatch = pathname.match(/^\/api\/showings\/(\d+)$/);
  if (showMatch && method === 'PUT') {
    const id = Number(showMatch[1]);
    const idx = db.showings.findIndex(s => s.id === id);
    if (idx === -1) return json(res, 404, { error: 'Показ не найден' });
    const body = await readBody(req);
    ['result','comment','datetime'].forEach(f => { if (body[f] !== undefined) db.showings[idx][f] = body[f]; });
    saveDB(db);
    return json(res, 200, db.showings[idx]);
  }

  if (pathname === '/api/deals' && method === 'GET') {
    const list = db.deals.map(d => {
      const prop = db.properties.find(p => p.id === d.property_id);
      const client = db.clients.find(c => c.id === d.client_id);
      return {
        ...d, property_title: prop?.title, client_name: client?.full_name,
        agent_name: userName(db, d.agent_id)
      };
    }).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return json(res, 200, list);
  }

  if (pathname === '/api/deals' && method === 'POST') {
    const body = await readBody(req);
    if (!body.property_id || !body.client_id)
      return json(res, 400, { error: 'property_id и client_id обязательны' });
    const deal = {
      id: nextId(db, 'deals'), property_id: Number(body.property_id),
      client_id: Number(body.client_id), agent_id: user.id, stage: body.stage || 'advance',
      commission: body.commission != null ? Number(body.commission) : null,
      amount: body.amount != null ? Number(body.amount) : null,
      notes: body.notes || null, created_at: new Date().toISOString(), closed_at: null
    };
    db.deals.push(deal);
    if (deal.stage === 'closed') {
      const prop = db.properties.find(p => p.id === deal.property_id);
      if (prop) prop.status = prop.type === 'sale' ? 'sold' : 'rented';
    }
    saveDB(db);
    return json(res, 201, deal);
  }

  const dealMatch = pathname.match(/^\/api\/deals\/(\d+)$/);
  if (dealMatch && method === 'PUT') {
    const id = Number(dealMatch[1]);
    const idx = db.deals.findIndex(d => d.id === id);
    if (idx === -1) return json(res, 404, { error: 'Сделка не найдена' });
    const body = await readBody(req);
    ['stage','commission','amount','notes'].forEach(f => { if (body[f] !== undefined) db.deals[idx][f] = body[f]; });
    if (body.stage === 'closed') {
      db.deals[idx].closed_at = new Date().toISOString();
      const prop = db.properties.find(p => p.id === db.deals[idx].property_id);
      if (prop) prop.status = prop.type === 'sale' ? 'sold' : 'rented';
    }
    saveDB(db);
    return json(res, 200, db.deals[idx]);
  }

  if (pathname === '/api/health') return json(res, 200, { ok: true });
  return json(res, 404, { error: 'Not found' });
}

const HTML = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>RealtyCRM</title>
<script src="https://cdn.tailwindcss.com"><\/script>
<style>
  body{font-family:system-ui,-apple-system,sans-serif}
  .card{background:#fff;border-radius:12px;border:1px solid #f0f0f0;box-shadow:0 1px 3px rgba(0,0,0,.04)}
  .btn{padding:8px 16px;border-radius:8px;font-weight:500;cursor:pointer;border:none}
  .btn-primary{background:#2563eb;color:#fff}.btn-primary:hover{background:#1d4ed8}
  .btn-secondary{background:#f3f4f6;color:#374151}
  .input{width:100%;border:1px solid #d1d5db;border-radius:8px;padding:8px 12px;font-size:14px}
  .label{display:block;font-size:13px;font-weight:500;color:#374151;margin-bottom:4px}
  .badge{display:inline-flex;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:500}
</style>
</head>
<body class="bg-gray-50 min-h-screen">
<div id="login-page" class="min-h-screen flex items-center justify-center p-4">
  <div class="bg-white rounded-2xl shadow-lg p-8 w-full max-w-md">
    <div class="text-center mb-8">
      <div class="w-14 h-14 bg-blue-600 rounded-xl flex items-center justify-center mx-auto mb-4 text-white text-2xl">🏠</div>
      <h1 class="text-2xl font-bold">RealtyCRM</h1>
      <p class="text-gray-500 mt-1 text-sm">Цифровизация риэлтерского агентства</p>
    </div>
    <form id="login-form" class="space-y-4">
      <div><label class="label">Email</label><input type="email" id="login-email" class="input" value="admin@agency.ru" required/></div>
      <div><label class="label">Пароль</label><input type="password" id="login-password" class="input" value="admin123" required/></div>
      <div id="login-error" class="text-red-600 text-sm hidden"></div>
      <button type="submit" class="btn btn-primary w-full py-3">Войти</button>
    </form>
    <div class="mt-6 text-xs text-gray-400 text-center space-y-1">
      <p>admin@agency.ru / admin123</p>
      <p>agent@agency.ru / agent123</p>
    </div>
  </div>
</div>

<div id="app" class="hidden">
  <aside class="fixed inset-y-0 left-0 w-60 bg-slate-900 text-white flex flex-col z-30">
    <div class="p-5 border-b border-slate-700">
      <div class="font-bold text-lg">🏠 RealtyCRM</div>
      <div class="text-xs text-slate-400 mt-0.5">Агентство недвижимости</div>
    </div>
    <nav class="flex-1 p-3 space-y-1">
      <button onclick="navigate('dashboard')" data-page="dashboard" class="nav-item w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left hover:bg-slate-800 text-sm">📊 Дашборд</button>
      <button onclick="navigate('properties')" data-page="properties" class="nav-item w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left hover:bg-slate-800 text-sm">🏠 Объекты</button>
      <button onclick="navigate('clients')" data-page="clients" class="nav-item w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left hover:bg-slate-800 text-sm">👥 Клиенты</button>
      <button onclick="navigate('showings')" data-page="showings" class="nav-item w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left hover:bg-slate-800 text-sm">📅 Показы</button>
      <button onclick="navigate('deals')" data-page="deals" class="nav-item w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left hover:bg-slate-800 text-sm">📝 Сделки</button>
    </nav>
    <div class="p-4 border-t border-slate-700">
      <div class="text-sm font-medium" id="user-name">—</div>
      <div class="text-xs text-slate-400" id="user-role">—</div>
      <button onclick="logout()" class="mt-2 text-xs text-slate-400 hover:text-white">Выйти</button>
    </div>
  </aside>
  <main class="ml-60 p-6"><div id="page-content"></div></main>
</div>

<div id="modal" class="fixed inset-0 bg-black/40 z-50 hidden items-center justify-center p-4">
  <div class="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
    <div class="flex items-center justify-between p-5 border-b">
      <h3 id="modal-title" class="text-lg font-semibold">—</h3>
      <button onclick="closeModal()" class="text-gray-400 hover:text-gray-600 text-2xl leading-none">&times;</button>
    </div>
    <div id="modal-body" class="p-5"></div>
  </div>
</div>

<script>
const API = '';
let token = localStorage.getItem('token');
let currentUser = null;

async function login(e) {
  e.preventDefault();
  const errEl = document.getElementById('login-error');
  errEl.classList.add('hidden');
  try {
    const res = await fetch(API + '/api/auth/login', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({
        email: document.getElementById('login-email').value,
        password: document.getElementById('login-password').value
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Ошибка');
    token = data.token; currentUser = data.user;
    localStorage.setItem('token', token);
    localStorage.setItem('user', JSON.stringify(currentUser));
    showApp();
  } catch(err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

function logout() {
  token = null; currentUser = null;
  localStorage.removeItem('token');
  localStorage.removeItem('user');
  document.getElementById('app').classList.add('hidden');
  document.getElementById('login-page').classList.remove('hidden');
}

function showApp() {
  document.getElementById('login-page').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  document.getElementById('user-name').textContent = currentUser.full_name;
  document.getElementById('user-role').textContent = currentUser.role === 'admin' ? 'Администратор' : 'Риэлтор';
  navigate('dashboard');
}

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + token,
      ...(opts.headers || {})
    }
  });
  if (res.status === 401) { logout(); throw new Error('Сессия истекла'); }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Ошибка');
  return data;
}

function navigate(page) {
  document.querySelectorAll('.nav-item').forEach(el =>
    el.classList.toggle('bg-slate-700', el.dataset.page === page)
  );
  ({
    dashboard: renderDashboard,
    properties: renderProperties,
    clients: renderClients,
    showings: renderShowings,
    deals: renderDeals
  })[page]?.();
}

function money(n) {
  return n == null ? '—' : new Intl.NumberFormat('ru-RU').format(n) + ' ₽';
}

function badge(s) {
  const c = {
    active:'bg-green-100 text-green-800', reserved:'bg-yellow-100 text-yellow-800',
    sold:'bg-blue-100 text-blue-800', rented:'bg-purple-100 text-purple-800', archived:'bg-gray-100 text-gray-600',
    new:'bg-blue-100 text-blue-800', in_progress:'bg-yellow-100 text-yellow-800',
    showing:'bg-indigo-100 text-indigo-800', negotiation:'bg-orange-100 text-orange-800',
    deal:'bg-green-100 text-green-800', rejected:'bg-red-100 text-red-800',
    pending:'bg-yellow-100 text-yellow-800', interested:'bg-green-100 text-green-800',
    advance:'bg-blue-100 text-blue-800', contract:'bg-indigo-100 text-indigo-800',
    registration:'bg-purple-100 text-purple-800', closed:'bg-green-100 text-green-800', cancelled:'bg-gray-100 text-gray-600',
    sale:'bg-emerald-100 text-emerald-800', rent:'bg-sky-100 text-sky-800',
    buyer:'bg-blue-100 text-blue-800', seller:'bg-orange-100 text-orange-800',
    tenant:'bg-teal-100 text-teal-800', landlord:'bg-amber-100 text-amber-800'
  };
  const l = {
    active:'Активен', reserved:'Бронь', sold:'Продан', rented:'Сдан', archived:'Архив',
    new:'Новый', in_progress:'В работе', showing:'Показ', negotiation:'Переговоры',
    deal:'Сделка', rejected:'Отказ', pending:'Ожидает', interested:'Интерес', reschedule:'Перенос',
    advance:'Аванс', contract:'Договор', registration:'Регистрация', closed:'Закрыта', cancelled:'Отмена',
    sale:'Продажа', rent:'Аренда', buyer:'Покупатель', seller:'Продавец',
    tenant:'Арендатор', landlord:'Арендодатель'
  };
  return '<span class="badge ' + (c[s] || 'bg-gray-100 text-gray-700') + '">' + (l[s] || s) + '</span>';
}

function openModal(title, html) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = html;
  document.getElementById('modal').classList.remove('hidden');
  document.getElementById('modal').classList.add('flex');
}
function closeModal() {
  document.getElementById('modal').classList.add('hidden');
  document.getElementById('modal').classList.remove('flex');
}

async function renderDashboard() {
  const d = await api('/api/dashboard');
  document.getElementById('page-content').innerHTML = \`
    <h1 class="text-2xl font-bold mb-6">Дашборд</h1>
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
      <div class="card p-5"><div class="text-sm text-gray-500">Активные объекты</div><div class="text-3xl font-bold mt-1">\${d.stats.properties}</div></div>
      <div class="card p-5"><div class="text-sm text-gray-500">Клиенты в работе</div><div class="text-3xl font-bold mt-1">\${d.stats.clients}</div></div>
      <div class="card p-5"><div class="text-sm text-gray-500">Ожидают показа</div><div class="text-3xl font-bold mt-1">\${d.stats.showings}</div></div>
      <div class="card p-5"><div class="text-sm text-gray-500">Открытые сделки</div><div class="text-3xl font-bold mt-1">\${d.stats.deals}</div></div>
    </div>
    <div class="grid lg:grid-cols-2 gap-6">
      <div class="card p-5"><h2 class="font-semibold mb-4">Последние объекты</h2>
        \${d.recentProps.map(p => \`<div class="flex justify-between py-3 border-b border-gray-50 last:border-0">
          <div><div class="font-medium">\${p.title}</div><div class="text-sm text-gray-500">\${p.address}</div></div>
          <div class="text-right"><div class="font-medium">\${money(p.price)}</div><div class="mt-1">\${badge(p.status)}</div></div>
        </div>\`).join('') || '<p class="text-gray-400 text-sm">Нет</p>'}
      </div>
      <div class="card p-5"><h2 class="font-semibold mb-4">Ближайшие показы</h2>
        \${d.upcomingShowings.map(s => \`<div class="py-3 border-b border-gray-50 last:border-0">
          <div class="font-medium">\${s.property_title}</div>
          <div class="text-sm text-gray-500">\${s.client_name} · \${new Date(s.datetime).toLocaleString('ru-RU')}</div>
        </div>\`).join('') || '<p class="text-gray-400 text-sm">Нет запланированных</p>'}
      </div>
    </div>\`;
}

async function renderProperties() {
  const list = await api('/api/properties');
  document.getElementById('page-content').innerHTML = \`
    <div class="flex items-center justify-between mb-6">
      <h1 class="text-2xl font-bold">Объекты</h1>
      <button onclick="showPropForm()" class="btn btn-primary">+ Добавить</button>
    </div>
    <div class="card overflow-hidden"><table class="w-full text-sm">
      <thead class="bg-gray-50 text-left text-gray-500"><tr>
        <th class="px-4 py-3">Объект</th><th class="px-4 py-3">Тип</th><th class="px-4 py-3">Цена</th>
        <th class="px-4 py-3">Статус</th><th class="px-4 py-3">Агент</th><th class="px-4 py-3"></th>
      </tr></thead><tbody>
      \${list.map(p => \`<tr class="border-t hover:bg-gray-50">
        <td class="px-4 py-3">
          <div class="font-medium">\${p.title}</div>
          <div class="text-xs text-gray-500">\${p.address}\${p.district ? ' · ' + p.district : ''}</div>
          <div class="text-xs text-gray-400">\${p.rooms || '—'} комн · \${p.area || '—'} м² · \${p.floor || '—'} эт</div>
        </td>
        <td class="px-4 py-3">\${badge(p.type)}</td>
        <td class="px-4 py-3 font-medium">\${money(p.price)}</td>
        <td class="px-4 py-3">\${badge(p.status)}</td>
        <td class="px-4 py-3 text-gray-600">\${p.agent_name || '—'}</td>
        <td class="px-4 py-3 text-right space-x-2 whitespace-nowrap">
          <button onclick='showPropForm(\${JSON.stringify(p)})' class="text-blue-600 hover:underline text-xs">Изменить</button>
          <button onclick="delProp(\${p.id})" class="text-red-500 hover:underline text-xs">Удалить</button>
        </td>
      </tr>\`).join('') || '<tr><td colspan="6" class="px-4 py-8 text-center text-gray-400">Нет объектов</td></tr>'}
      </tbody></table></div>\`;
}

function showPropForm(p) {
  openModal(p ? 'Редактировать объект' : 'Новый объект', \`
    <form class="space-y-3" onsubmit="saveProp(event,\${p ? p.id : 'null'})">
      <div><label class="label">Название *</label><input class="input" name="title" value="\${p?.title || ''}" required/></div>
      <div class="grid grid-cols-2 gap-3">
        <div><label class="label">Тип *</label>
          <select class="input" name="type">
            <option value="sale" \${p?.type === 'sale' ? 'selected' : ''}>Продажа</option>
            <option value="rent" \${p?.type === 'rent' ? 'selected' : ''}>Аренда</option>
          </select>
        </div>
        <div><label class="label">Статус</label>
          <select class="input" name="status">
            <option value="active">Активен</option><option value="reserved">Бронь</option>
            <option value="sold">Продан</option><option value="rented">Сдан</option>
            <option value="archived">Архив</option>
          </select>
        </div>
      </div>
      <div><label class="label">Адрес *</label><input class="input" name="address" value="\${p?.address || ''}" required/></div>
      <div><label class="label">Район</label><input class="input" name="district" value="\${p?.district || ''}"/></div>
      <div class="grid grid-cols-3 gap-3">
        <div><label class="label">Комнат</label><input class="input" type="number" name="rooms" value="\${p?.rooms || ''}"/></div>
        <div><label class="label">Площадь</label><input class="input" type="number" step="0.1" name="area" value="\${p?.area || ''}"/></div>
        <div><label class="label">Этаж</label><input class="input" type="number" name="floor" value="\${p?.floor || ''}"/></div>
      </div>
      <div><label class="label">Цена *</label><input class="input" type="number" name="price" value="\${p?.price || ''}" required/></div>
      <div><label class="label">Описание</label><textarea class="input" name="description" rows="2">\${p?.description || ''}</textarea></div>
      <div class="flex gap-3 pt-2">
        <button type="submit" class="btn btn-primary flex-1">\${p ? 'Сохранить' : 'Создать'}</button>
        <button type="button" onclick="closeModal()" class="btn btn-secondary">Отмена</button>
      </div>
    </form>\`);
  if (p) document.querySelector('[name=status]').value = p.status;
}

async function saveProp(e, id) {
  e.preventDefault();
  const f = e.target;
  const body = {
    title: f.title.value, type: f.type.value, address: f.address.value,
    district: f.district.value || null,
    rooms: f.rooms.value ? +f.rooms.value : null,
    area: f.area.value ? +f.area.value : null,
    floor: f.floor.value ? +f.floor.value : null,
    price: +f.price.value, description: f.description.value || null, status: f.status.value
  };
  if (id) await api('/api/properties/' + id, { method: 'PUT', body: JSON.stringify(body) });
  else await api('/api/properties', { method: 'POST', body: JSON.stringify(body) });
  closeModal();
  renderProperties();
}

async function delProp(id) {
  if (confirm('Удалить?')) {
    await api('/api/properties/' + id, { method: 'DELETE' });
    renderProperties();
  }
}

async function renderClients() {
  const list = await api('/api/clients');
  document.getElementById('page-content').innerHTML = \`
    <div class="flex items-center justify-between mb-6">
      <h1 class="text-2xl font-bold">Клиенты</h1>
      <button onclick="showClientForm()" class="btn btn-primary">+ Добавить</button>
    </div>
    <div class="card overflow-hidden"><table class="w-full text-sm">
      <thead class="bg-gray-50 text-left text-gray-500"><tr>
        <th class="px-4 py-3">Клиент</th><th class="px-4 py-3">Тип</th><th class="px-4 py-3">Статус</th>
        <th class="px-4 py-3">Источник</th><th class="px-4 py-3">Агент</th><th class="px-4 py-3"></th>
      </tr></thead><tbody>
      \${list.map(c => \`<tr class="border-t hover:bg-gray-50">
        <td class="px-4 py-3">
          <div class="font-medium">\${c.full_name}</div>
          <div class="text-xs text-gray-500">\${c.phone || ''}\${c.email ? ' · ' + c.email : ''}</div>
        </td>
        <td class="px-4 py-3">\${c.type ? badge(c.type) : '—'}</td>
        <td class="px-4 py-3">\${badge(c.status)}</td>
        <td class="px-4 py-3 text-gray-600">\${c.source || '—'}</td>
        <td class="px-4 py-3 text-gray-600">\${c.agent_name || '—'}</td>
        <td class="px-4 py-3 text-right space-x-2 whitespace-nowrap">
          <button onclick='showClientForm(\${JSON.stringify(c)})' class="text-blue-600 hover:underline text-xs">Изменить</button>
          <button onclick="delClient(\${c.id})" class="text-red-500 hover:underline text-xs">Удалить</button>
        </td>
      </tr>\`).join('') || '<tr><td colspan="6" class="px-4 py-8 text-center text-gray-400">Нет клиентов</td></tr>'}
      </tbody></table></div>\`;
}

function showClientForm(c) {
  openModal(c ? 'Редактировать клиента' : 'Новый клиент', \`
    <form class="space-y-3" onsubmit="saveClient(event,\${c ? c.id : 'null'})">
      <div><label class="label">ФИО *</label><input class="input" name="full_name" value="\${c?.full_name || ''}" required/></div>
      <div class="grid grid-cols-2 gap-3">
        <div><label class="label">Телефон</label><input class="input" name="phone" value="\${c?.phone || ''}"/></div>
        <div><label class="label">Email</label><input class="input" type="email" name="email" value="\${c?.email || ''}"/></div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div><label class="label">Тип</label>
          <select class="input" name="type">
            <option value="">—</option>
            <option value="buyer">Покупатель</option><option value="seller">Продавец</option>
            <option value="tenant">Арендатор</option><option value="landlord">Арендодатель</option>
          </select>
        </div>
        <div><label class="label">Статус</label>
          <select class="input" name="status">
            <option value="new">Новый</option><option value="in_progress">В работе</option>
            <option value="showing">Показ</option><option value="negotiation">Переговоры</option>
            <option value="deal">Сделка</option><option value="rejected">Отказ</option>
          </select>
        </div>
      </div>
      <div><label class="label">Источник</label><input class="input" name="source" value="\${c?.source || ''}" placeholder="Авито, ЦИАН..."/></div>
      <div><label class="label">Заметки</label><textarea class="input" name="notes" rows="2">\${c?.notes || ''}</textarea></div>
      <div class="flex gap-3 pt-2">
        <button type="submit" class="btn btn-primary flex-1">\${c ? 'Сохранить' : 'Создать'}</button>
        <button type="button" onclick="closeModal()" class="btn btn-secondary">Отмена</button>
      </div>
    </form>\`);
  if (c) {
    if (c.type) document.querySelector('[name=type]').value = c.type;
    document.querySelector('[name=status]').value = c.status;
  }
}

async function saveClient(e, id) {
  e.preventDefault();
  const f = e.target;
  const body = {
    full_name: f.full_name.value, phone: f.phone.value || null, email: f.email.value || null,
    type: f.type.value || null, source: f.source.value || null, notes: f.notes.value || null,
    status: f.status.value
  };
  if (id) await api('/api/clients/' + id, { method: 'PUT', body: JSON.stringify(body) });
  else await api('/api/clients', { method: 'POST', body: JSON.stringify(body) });
  closeModal();
  renderClients();
}

async function delClient(id) {
  if (confirm('Удалить?')) {
    await api('/api/clients/' + id, { method: 'DELETE' });
    renderClients();
  }
}

async function renderShowings() {
  const [list, props, clients] = await Promise.all([
    api('/api/showings'), api('/api/properties'), api('/api/clients')
  ]);
  window._props = props;
  window._clients = clients;
  document.getElementById('page-content').innerHTML = \`
    <div class="flex items-center justify-between mb-6">
      <h1 class="text-2xl font-bold">Показы</h1>
      <button onclick="showShowingForm()" class="btn btn-primary">+ Запланировать</button>
    </div>
    <div class="card overflow-hidden"><table class="w-full text-sm">
      <thead class="bg-gray-50 text-left text-gray-500"><tr>
        <th class="px-4 py-3">Дата</th><th class="px-4 py-3">Объект</th><th class="px-4 py-3">Клиент</th>
        <th class="px-4 py-3">Результат</th><th class="px-4 py-3">Агент</th><th class="px-4 py-3"></th>
      </tr></thead><tbody>
      \${list.map(s => \`<tr class="border-t hover:bg-gray-50">
        <td class="px-4 py-3 whitespace-nowrap">\${new Date(s.datetime).toLocaleString('ru-RU')}</td>
        <td class="px-4 py-3">
          <div class="font-medium">\${s.property_title}</div>
          <div class="text-xs text-gray-500">\${s.property_address || ''}</div>
        </td>
        <td class="px-4 py-3">
          <div>\${s.client_name}</div>
          <div class="text-xs text-gray-500">\${s.client_phone || ''}</div>
        </td>
        <td class="px-4 py-3">\${badge(s.result)}</td>
        <td class="px-4 py-3 text-gray-600">\${s.agent_name || '—'}</td>
        <td class="px-4 py-3 text-right">
          <button onclick="updShowing(\${s.id})" class="text-blue-600 hover:underline text-xs">Результат</button>
        </td>
      </tr>\`).join('') || '<tr><td colspan="6" class="px-4 py-8 text-center text-gray-400">Нет показов</td></tr>'}
      </tbody></table></div>\`;
}

function showShowingForm() {
  const po = (window._props || []).map(p => \`<option value="\${p.id}">\${p.title}</option>\`).join('');
  const co = (window._clients || []).map(c => \`<option value="\${c.id}">\${c.full_name}</option>\`).join('');
  openModal('Запланировать показ', \`
    <form class="space-y-3" onsubmit="saveShowing(event)">
      <div><label class="label">Объект *</label><select class="input" name="property_id" required>\${po}</select></div>
      <div><label class="label">Клиент *</label><select class="input" name="client_id" required>\${co}</select></div>
      <div><label class="label">Дата и время *</label><input class="input" type="datetime-local" name="datetime" required/></div>
      <div><label class="label">Комментарий</label><textarea class="input" name="comment" rows="2"></textarea></div>
      <div class="flex gap-3 pt-2">
        <button type="submit" class="btn btn-primary flex-1">Создать</button>
        <button type="button" onclick="closeModal()" class="btn btn-secondary">Отмена</button>
      </div>
    </form>\`);
}

async function saveShowing(e) {
  e.preventDefault();
  const f = e.target;
  await api('/api/showings', {
    method: 'POST',
    body: JSON.stringify({
      property_id: +f.property_id.value,
      client_id: +f.client_id.value,
      datetime: f.datetime.value,
      comment: f.comment.value || null
    })
  });
  closeModal();
  renderShowings();
}

async function updShowing(id) {
  const r = prompt('Результат: pending / interested / rejected / reschedule', 'interested');
  if (r) {
    await api('/api/showings/' + id, { method: 'PUT', body: JSON.stringify({ result: r }) });
    renderShowings();
  }
}

async function renderDeals() {
  const [list, props, clients] = await Promise.all([
    api('/api/deals'), api('/api/properties'), api('/api/clients')
  ]);
  window._props = props;
  window._clients = clients;
  document.getElementById('page-content').innerHTML = \`
    <div class="flex items-center justify-between mb-6">
      <h1 class="text-2xl font-bold">Сделки</h1>
      <button onclick="showDealForm()" class="btn btn-primary">+ Новая сделка</button>
    </div>
    <div class="card overflow-hidden"><table class="w-full text-sm">
      <thead class="bg-gray-50 text-left text-gray-500"><tr>
        <th class="px-4 py-3">Объект</th><th class="px-4 py-3">Клиент</th><th class="px-4 py-3">Этап</th>
        <th class="px-4 py-3">Сумма</th><th class="px-4 py-3">Комиссия</th><th class="px-4 py-3">Агент</th><th class="px-4 py-3"></th>
      </tr></thead><tbody>
      \${list.map(d => \`<tr class="border-t hover:bg-gray-50">
        <td class="px-4 py-3 font-medium">\${d.property_title}</td>
        <td class="px-4 py-3">\${d.client_name}</td>
        <td class="px-4 py-3">\${badge(d.stage)}</td>
        <td class="px-4 py-3">\${money(d.amount)}</td>
        <td class="px-4 py-3">\${money(d.commission)}</td>
        <td class="px-4 py-3 text-gray-600">\${d.agent_name || '—'}</td>
        <td class="px-4 py-3 text-right">
          <button onclick="updDeal(\${d.id})" class="text-blue-600 hover:underline text-xs">Этап</button>
        </td>
      </tr>\`).join('') || '<tr><td colspan="7" class="px-4 py-8 text-center text-gray-400">Нет сделок</td></tr>'}
      </tbody></table></div>\`;
}

function showDealForm() {
  const po = (window._props || [])
    .filter(p => p.status === 'active' || p.status === 'reserved')
    .map(p => \`<option value="\${p.id}">\${p.title}</option>\`).join('');
  const co = (window._clients || []).map(c => \`<option value="\${c.id}">\${c.full_name}</option>\`).join('');
  openModal('Новая сделка', \`
    <form class="space-y-3" onsubmit="saveDeal(event)">
      <div><label class="label">Объект *</label><select class="input" name="property_id" required>\${po}</select></div>
      <div><label class="label">Клиент *</label><select class="input" name="client_id" required>\${co}</select></div>
      <div class="grid grid-cols-2 gap-3">
        <div><label class="label">Сумма</label><input class="input" type="number" name="amount"/></div>
        <div><label class="label">Комиссия</label><input class="input" type="number" name="commission"/></div>
      </div>
      <div><label class="label">Заметки</label><textarea class="input" name="notes" rows="2"></textarea></div>
      <div class="flex gap-3 pt-2">
        <button type="submit" class="btn btn-primary flex-1">Создать</button>
        <button type="button" onclick="closeModal()" class="btn btn-secondary">Отмена</button>
      </div>
    </form>\`);
}

async function saveDeal(e) {
  e.preventDefault();
  const f = e.target;
  await api('/api/deals', {
    method: 'POST',
    body: JSON.stringify({
      property_id: +f.property_id.value,
      client_id: +f.client_id.value,
      amount: f.amount.value ? +f.amount.value : null,
      commission: f.commission.value ? +f.commission.value : null,
      notes: f.notes.value || null
    })
  });
  closeModal();
  renderDeals();
}

async function updDeal(id) {
  const s = prompt('Этап: advance / contract / registration / closed / cancelled', 'contract');
  if (s) {
    await api('/api/deals/' + id, { method: 'PUT', body: JSON.stringify({ stage: s }) });
    renderDeals();
  }
}

document.getElementById('login-form').addEventListener('submit', login);
if (token) {
  currentUser = JSON.parse(localStorage.getItem('user') || 'null');
  if (currentUser) showApp();
  else logout();
}
<\/script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url);
  const pathname = parsed.pathname;
  if (pathname.startsWith('/api/')) return handleAPI(req, res, pathname);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(HTML);
});

server.listen(PORT, () => {
  console.log('');
  console.log('  RealtyCRM → http://localhost:' + PORT);
  console.log('  admin@agency.ru / admin123');
  console.log('  agent@agency.ru / agent123');
  console.log('');
});