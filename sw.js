// ═══════════════════════════════════════════════════
// Remesas Pro — Service Worker  v1.0
// Notifica remesas pendientes > 24h en segundo plano
// ═══════════════════════════════════════════════════

const CACHE_NAME   = 'remesas-pro-v1';
const NOTIF_SENT   = 'remesas_notif_sent'; // clave en storage SW
const CHECK_INTERVAL_MS = 60 * 60 * 1000; // cada hora

// ── Archivos a cachear para modo offline ──────────────
const ASSETS = ['./index.html'];

// ──────────────────────────────────────────────────────
// INSTALL — cachear assets
// ──────────────────────────────────────────────────────
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

// ──────────────────────────────────────────────────────
// ACTIVATE — limpiar caches viejos
// ──────────────────────────────────────────────────────
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// ──────────────────────────────────────────────────────
// FETCH — servir desde cache (offline-first)
// ──────────────────────────────────────────────────────
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request).then(cached => cached || fetch(e.request))
  );
});

// ──────────────────────────────────────────────────────
// MESSAGE — recibir datos desde la app
// ──────────────────────────────────────────────────────
let pendientesCache = [];

self.addEventListener('message', e => {
  if (e.data?.type === 'SYNC_PENDIENTES') {
    pendientesCache = e.data.pendientes || [];
    _scheduleCheck();
  }
});

// ──────────────────────────────────────────────────────
// PERIODIC CHECK — verificar cada hora
// ──────────────────────────────────────────────────────
let checkTimer = null;

function _scheduleCheck() {
  if (checkTimer) clearTimeout(checkTimer);
  _checkAhora();
  checkTimer = setInterval(_checkAhora, CHECK_INTERVAL_MS);
}

async function _checkAhora() {
  if (!pendientesCache.length) return;

  // Cargar IDs ya notificados desde IndexedDB / cache storage
  let notified = await _getNotified();
  const now    = Date.now();
  const MS_24H = 24 * 60 * 60 * 1000;
  let changed  = false;

  for (const tx of pendientesCache) {
    if (notified.includes(tx.id)) continue;
    const ts = _parseFecha(tx.fecha);
    if (!ts) continue;
    if ((now - ts) < MS_24H) continue;

    // Notificar
    try {
      await self.registration.showNotification('⏳ Remesa pendiente — Remesas Pro', {
        body:    `${tx.nombre} lleva más de 24h sin confirmar.\nZelle: $${Number(tx.zelle).toFixed(2)}`,
        icon:    './icon-192.png',
        badge:   './icon-192.png',
        tag:     'remesa-' + tx.id,
        renotify: false,
        data:    { txId: tx.id },
        actions: [
          { action: 'ver',    title: '👀 Ver remesas' },
          { action: 'cerrar', title: 'Cerrar' }
        ]
      });
      notified.push(tx.id);
      changed = true;
    } catch(err) {
      console.warn('[SW] Error al notificar:', err);
    }
  }

  // Limpiar IDs que ya no están pendientes
  const activeIds = pendientesCache.map(tx => tx.id);
  const cleanedNotified = notified.filter(id => activeIds.includes(id));
  if (changed || cleanedNotified.length !== notified.length) {
    await _setNotified(cleanedNotified);
  }
}

// ──────────────────────────────────────────────────────
// NOTIFICATION CLICK
// ──────────────────────────────────────────────────────
self.addEventListener('notificationclick', e => {
  e.notification.close();
  if (e.action === 'cerrar') return;

  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
      // Si ya hay una ventana abierta, la enfocamos
      const existing = clients.find(c => c.url.includes('index.html') || c.url.endsWith('/'));
      if (existing) {
        existing.focus();
        existing.postMessage({ type: 'SHOW_PENDIENTES' });
      } else {
        self.clients.openWindow('./index.html').then(win => {
          if (win) win.postMessage({ type: 'SHOW_PENDIENTES' });
        });
      }
    })
  );
});

// ──────────────────────────────────────────────────────
// STORAGE HELPERS (Cache API como KV store)
// ──────────────────────────────────────────────────────
const NOTIF_CACHE = 'remesas-notif-state';

async function _getNotified() {
  try {
    const cache = await caches.open(NOTIF_CACHE);
    const res   = await cache.match('notified');
    if (!res) return [];
    return await res.json();
  } catch(e) { return []; }
}

async function _setNotified(ids) {
  try {
    const cache = await caches.open(NOTIF_CACHE);
    await cache.put('notified', new Response(JSON.stringify(ids), {
      headers: { 'Content-Type': 'application/json' }
    }));
  } catch(e) {}
}

// ──────────────────────────────────────────────────────
// HELPERS
// ──────────────────────────────────────────────────────
function _parseFecha(fechaStr) {
  if (!fechaStr) return null;
  const parts    = fechaStr.split(' ');
  const datePart = parts[0];
  const timePart = parts[1] || '0:00';
  const ampmPart = parts[2] || '';
  const [d, m, y] = datePart.split('/');
  if (!d || !m || !y) return null;
  const [hStr, mnStr] = timePart.split(':');
  let h  = parseInt(hStr)  || 0;
  const mn = parseInt(mnStr) || 0;
  if (ampmPart === 'PM' && h < 12) h += 12;
  if (ampmPart === 'AM' && h === 12) h = 0;
  return new Date(2000 + parseInt(y), parseInt(m) - 1, parseInt(d), h, mn).getTime();
}
