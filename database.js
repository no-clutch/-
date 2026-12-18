const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'realtycrm.sqlite'));
db.pragma('foreign_keys = ON');
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL,
  phone TEXT
);
CREATE TABLE IF NOT EXISTS properties (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  type TEXT NOT NULL,
  address TEXT NOT NULL,
  district TEXT,
  rooms REAL,
  area REAL,
  floor INTEGER,
  price REAL NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  agent_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  FOREIGN KEY (agent_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY,
  full_name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  type TEXT,
  source TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  agent_id INTEGER,
  created_at TEXT NOT NULL,
  FOREIGN KEY (agent_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS showings (
  id INTEGER PRIMARY KEY,
  property_id INTEGER NOT NULL,
  client_id INTEGER NOT NULL,
  agent_id INTEGER,
  datetime TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT 'pending',
  comment TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
  FOREIGN KEY (agent_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS deals (
  id INTEGER PRIMARY KEY,
  property_id INTEGER NOT NULL,
  client_id INTEGER NOT NULL,
  agent_id INTEGER,
  stage TEXT NOT NULL DEFAULT 'advance',
  commission REAL,
  amount REAL,
  notes TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT,
  FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
  FOREIGN KEY (agent_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_properties_status ON properties(status);
CREATE INDEX IF NOT EXISTS idx_properties_agent ON properties(agent_id);
CREATE INDEX IF NOT EXISTS idx_clients_status ON clients(status);
CREATE INDEX IF NOT EXISTS idx_clients_agent ON clients(agent_id);
CREATE INDEX IF NOT EXISTS idx_showings_datetime ON showings(datetime);
CREATE INDEX IF NOT EXISTS idx_deals_stage ON deals(stage);
`);

const tableFields = {
  users: ['id','email','password','full_name','role','phone'],
  properties: ['id','title','type','address','district','rooms','area','floor','price','description','status','agent_id','created_at','updated_at'],
  clients: ['id','full_name','phone','email','type','source','notes','status','agent_id','created_at'],
  showings: ['id','property_id','client_id','agent_id','datetime','result','comment','created_at'],
  deals: ['id','property_id','client_id','agent_id','stage','commission','amount','notes','created_at','closed_at']
};

function readTable(name) {
  return db.prepare(`SELECT * FROM ${name}`).all();
}

function loadDB() {
  const data = {};
  for (const name of Object.keys(tableFields)) data[name] = readTable(name);

  // При первом запуске добавляем демонстрационные данные.
  if (data.users.length === 0) {
    const now = new Date().toISOString();
    const initial = {
      users: [
        { id: 1, email: 'admin@agency.ru', password: 'admin123', full_name: 'Администратор', role: 'admin', phone: '+7 900 000-00-00' },
        { id: 2, email: 'agent@agency.ru', password: 'agent123', full_name: 'Иван Петров', role: 'agent', phone: '+7 900 111-22-33' }
      ],
      properties: [
        { id: 1, title: '2-комн. квартира у метро', type: 'sale', address: 'ул. Братиславская, 15', district: 'Марьино', rooms: 2, area: 54.5, floor: 7, price: 12500000, description: 'Светлая квартира, хороший ремонт, рядом парк и метро.', status: 'active', agent_id: 2, created_at: now },
        { id: 2, title: 'Студия в новостройке', type: 'rent', address: 'пр. Мира, 88', district: 'Мещанский', rooms: 1, area: 28, floor: 12, price: 55000, description: 'Сдаётся впервые, мебель, техника.', status: 'active', agent_id: 2, created_at: now },
        { id: 3, title: '3-комн. в центре', type: 'sale', address: 'ул. Тверская, 12', district: 'Тверской', rooms: 3, area: 89, floor: 5, price: 28500000, description: 'Исторический центр, высокие потолки.', status: 'active', agent_id: 1, created_at: now }
      ],
      clients: [
        { id: 1, full_name: 'Алексей Смирнов', phone: '+7 916 123-45-67', email: 'alex@mail.ru', type: 'buyer', source: 'Авито', notes: 'Ищет 2к до 13 млн', status: 'in_progress', agent_id: 2, created_at: now },
        { id: 2, full_name: 'Мария Козлова', phone: '+7 925 987-65-43', email: null, type: 'tenant', source: 'ЦИАН', notes: 'Нужна студия, бюджет 60к', status: 'new', agent_id: 2, created_at: now }
      ],
      showings: [],
      deals: []
    };
    saveDB(initial);
    for (const name of Object.keys(tableFields)) data[name] = readTable(name);
  }

  data._seq = {};
  for (const name of Object.keys(tableFields)) {
    data._seq[name] = data[name].reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
  }
  return data;
}

function saveDB(data) {
  const transaction = db.transaction(() => {
    for (const [table, fields] of Object.entries(tableFields)) {
      const columns = fields.join(', ');
      const placeholders = fields.map(() => '?').join(', ');
      const updates = fields.filter(f => f !== 'id').map(f => `${f}=excluded.${f}`).join(', ');
      const stmt = db.prepare(
        `INSERT INTO ${table} (${columns}) VALUES (${placeholders})
         ON CONFLICT(id) DO UPDATE SET ${updates}`
      );
      for (const row of (data[table] || [])) {
        stmt.run(...fields.map(field => row[field] === undefined ? null : row[field]));
      }
    }

    // Удаляем отсутствующие записи в порядке, безопасном для внешних ключей.
    for (const table of ['deals', 'showings', 'clients', 'properties', 'users']) {
      const ids = (data[table] || []).map(row => Number(row.id));
      if (ids.length) {
        const marks = ids.map(() => '?').join(',');
        db.prepare(`DELETE FROM ${table} WHERE id NOT IN (${marks})`).run(...ids);
      } else {
        db.prepare(`DELETE FROM ${table}`).run();
      }
    }
  });
  transaction();
}

module.exports = { loadDB, saveDB };
