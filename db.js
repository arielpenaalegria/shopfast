'use strict';
/**
 * Capa de datos: MongoDB (Atlas gratis sirve). Dinero siempre en enteros (centavos / x10000), nunca floats.
 *  - MONGODB_URI: cadena de conexión de Atlas (obligatoria en producción).
 *  - MEMORY_DB=1: base en memoria SOLO para probar en local (se pierde al reiniciar). Nunca en producción.
 */
const C = {}; // colecciones, se llenan en connect()
let client = null;

async function connect() {
  let MongoClient;
  const uri = process.env.MONGODB_URI;
  if (uri) ({ MongoClient } = require('mongodb'));
  else if (process.env.MEMORY_DB === '1') {
    ({ MongoClient } = require('./fakemongo'));
    console.warn('⚠ MODO MEMORIA: los datos se pierden al reiniciar. Solo para pruebas.');
  } else {
    console.error('ERROR: falta MONGODB_URI (cadena de conexión de MongoDB Atlas).');
    process.exit(1);
  }
  // minPoolSize: conexiones ya abiertas (abrir una nueva con TLS cuesta varios viajes); zlib: menos datos por el cable
  client = new MongoClient(uri || 'memory://', { serverSelectionTimeoutMS: 20000, minPoolSize: 6, maxPoolSize: 20, compressors: ['zlib'] });
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'panel');
  for (const n of ['users', 'ledger', 'catalog', 'products', 'orders', 'kv', 'webhook_events', 'counters', 'topup_requests', 'wallets', 'audit']) C[n] = db.collection(n);
  // Lotes grandes: por defecto MongoDB manda 101 documentos y pide el resto en otro viaje (cada viaje a Atlas cuesta)
  for (const col of Object.values(C)) { const f = col.find.bind(col); col.find = (q, o) => f(q, { batchSize: 2000, ...(o || {}) }); }

  await C.users.createIndex({ username_lc: 1 }, { unique: true });
  await C.products.createIndex({ catalog_item_id: 1 }, { unique: true });
  await C.orders.createIndex({ user_id: 1, _id: -1 });
  await C.orders.createIndex({ status: 1 });
  // índices para que el torneo, las ventas y los contadores no recorran toda la base
  await C.orders.createIndex({ status: 1, created_at: 1 });
  await C.users.createIndex({ role: 1 });
  await C.users.createIndex({ parent_id: 1 }, { sparse: true });
  await C.topup_requests.createIndex({ user_id: 1, status: 1 });
  await C.topup_requests.createIndex({ ip: 1, status: 1, created_at: 1 }, { sparse: true });
  await C.ledger.createIndex({ user_id: 1, _id: -1 });
  await C.ledger.createIndex({ by_id: 1, _id: -1 });
  await C.topup_requests.createIndex({ user_id: 1, _id: -1 });
  await C.topup_requests.createIndex({ tx_hash: 1 }, { unique: true, partialFilterExpression: { tx_hash: { $type: 'string' } } });
  await C.topup_requests.createIndex({ status: 1, verify: 1 });
  await C.wallets.createIndex({ user_id: 1 });
  await C.audit.createIndex({ at: -1 });
  // depósitos de clientes: búsqueda de duplicados (número de transacción y captura)
  await C.topup_requests.createIndex({ tx_ref: 1 }, { sparse: true });
  await C.topup_requests.createIndex({ img_sha: 1 }, { sparse: true });
  await C.audit.createIndex({ action: 1, _id: -1 });
  await C.audit.createIndex({ role: 1, _id: -1 });
  for (const n of ['users', 'ledger', 'products', 'orders', 'topup_requests', 'audit'])
    await C.counters.updateOne({ _id: n }, { $setOnInsert: { seq: 0 } }, { upsert: true });
}

/** Siguiente id entero (1, 2, 3...) para una colección. */
async function nextId(name, session) {
  const d = await C.counters.findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session });
  return d.seq;
}

/** Ejecuta fn dentro de una transacción (todo o nada). fn recibe la sesión y debe pasarla a cada operación. */
async function withTx(fn) {
  const session = client.startSession();
  let result;
  try {
    await session.withTransaction(async () => { result = await fn(session); });
  } finally { await session.endSession(); }
  return result;
}

const fmt = d => (d ? new Date(d).toISOString().slice(0, 19).replace('T', ' ') : null);
const isDup = e => e && e.code === 11000;

module.exports = { C, connect, nextId, withTx, fmt, isDup };
