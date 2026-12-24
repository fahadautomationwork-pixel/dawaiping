const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const BUSY_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes
const ADMIN_PIN = process.env.ADMIN_PIN || '9999';

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'pharmacies.json');

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/pharmacy', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'pharmacy.html'));
});

const SEED_STORES = [
  { id: 's1', name: 'Al-Shifa Pharmacy', area: 'Gulshan-e-Iqbal', address: 'Block 13-D, Karachi', phone: '+92-300-0000001', licenseNo: 'KHI-PH-101', lat: 24.9204, lng: 67.0942, pin: '1234', status: 'approved', isOpen: true },
  { id: 's2', name: 'CarePlus Medical', area: 'PECHS', address: 'Tariq Road, Karachi', phone: '+92-300-0000002', licenseNo: 'KHI-PH-102', lat: 24.8719, lng: 67.0592, pin: '1234', status: 'approved', isOpen: true },
  { id: 's3', name: 'CityMed 24/7', area: 'North Nazimabad', address: 'Block H, Karachi', phone: '+92-300-0000003', licenseNo: 'KHI-PH-103', lat: 24.9372, lng: 67.0422, pin: '1234', status: 'approved', isOpen: true },
  { id: 's4', name: 'Ziauddin Pharmacy', area: 'Clifton', address: 'Block 4, Karachi', phone: '+92-300-0000004', licenseNo: 'KHI-PH-104', lat: 24.8138, lng: 67.0300, pin: '1234', status: 'approved', isOpen: false },
  { id: 's5', name: 'Saddar Medical Hall', area: 'Saddar', address: 'Abdullah Haroon Rd, Karachi', phone: '+92-300-0000005', licenseNo: 'KHI-PH-105', lat: 24.8607, lng: 67.0281, pin: '1234', status: 'approved', isOpen: true },
  { id: 's6', name: 'DHA Care Pharmacy', area: 'DHA Phase 5', address: 'Khayaban-e-Ittehad, Karachi', phone: '+92-300-0000006', licenseNo: 'KHI-PH-106', lat: 24.8020, lng: 67.0580, pin: '1234', status: 'approved', isOpen: true }
];

function loadStores() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(SEED_STORES, null, 2));
    return [...SEED_STORES];
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return Array.isArray(parsed) && parsed.length ? parsed : [...SEED_STORES];
  } catch {
    return [...SEED_STORES];
  }
}

function saveStores() {
  fs.writeFileSync(DB_FILE, JSON.stringify(stores, null, 2));
}

let stores = loadStores();
const onlinePharmacies = {}; // { storeId: Set<socketId> }
const activePings = {};

function getDistanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return Number((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
}

function sanitizeStore(s) {
  return {
    id: s.id,
    name: s.name,
    area: s.area,
    address: s.address || '',
    phone: s.phone || '',
    licenseNo: s.licenseNo || '',
    lat: s.lat,
    lng: s.lng,
    status: s.status || 'approved',
    isOpen: Boolean(s.isOpen),
    isLoggedIn: Boolean(onlinePharmacies[s.id] && onlinePharmacies[s.id].size > 0)
  };
}

function getApprovedPublicStores() {
  return stores.filter((s) => (s.status || 'approved') === 'approved').map(sanitizeStore);
}

// REST: List approved stores + pending review queue (for admin console)
app.get('/api/pharmacies', (req, res) => {
  const adminPin = req.headers['x-admin-pin'];
  const isAdmin = adminPin && String(adminPin) === String(ADMIN_PIN);
  res.json({
    approved: getApprovedPublicStores(),
    pending: isAdmin ? stores.filter((s) => s.status === 'pending_verification').map(sanitizeStore) : []
  });
});

// REST: Register a new pharmacy (pending_verification until approved)
app.post('/api/pharmacies/register', (req, res) => {
  const { name, area, address, phone, contact, licenseNo, docName, pin, lat, lng } = req.body || {};
  const finalContact = (phone || contact || '').trim();
  const finalLicense = (licenseNo || docName || '').trim();
  const finalPin = String(pin || '').trim();
  const numLat = Number(lat);
  const numLng = Number(lng);

  if (!name || !area || !finalContact || !finalLicense || finalPin.length < 4) {
    return res.status(400).json({ ok: false, error: 'Name, area, phone/email, license/document, and 4+ digit PIN are required.' });
  }
  if (!Number.isFinite(numLat) || !Number.isFinite(numLng)) {
    return res.status(400).json({ ok: false, error: 'Valid map/GPS coordinates are required.' });
  }

  const newStore = {
    id: 's_' + Date.now(),
    name: String(name).trim(),
    area: String(area).trim(),
    address: String(address || '').trim(),
    phone: finalContact,
    licenseNo: finalLicense,
    lat: numLat,
    lng: numLng,
    pin: finalPin,
    status: 'pending_verification',
    isOpen: false
  };

  stores.push(newStore);
  saveStores();
  io.emit('stores:update', getApprovedPublicStores());

  return res.status(201).json({
    ok: true,
    store: sanitizeStore(newStore),
    message: 'Registered in pending_verification state. An admin must approve before counter login.'
  });
});

// REST: Admin approve or reject pending pharmacy
app.post('/api/pharmacies/:id/verify', (req, res) => {
  const adminPin = req.headers['x-admin-pin'];
  if (String(adminPin || '') !== String(ADMIN_PIN)) {
    return res.status(401).json({ ok: false, error: 'Invalid admin PIN.' });
  }

  const { decision } = req.body || {}; // 'approve' | 'reject'
  const store = stores.find((s) => s.id === req.params.id);
  if (!store) return res.status(404).json({ ok: false, error: 'Pharmacy not found.' });

  if (decision === 'approve') {
    store.status = 'approved';
    store.isOpen = true;
  } else if (decision === 'reject') {
    store.status = 'rejected';
    store.isOpen = false;
  } else {
    return res.status(400).json({ ok: false, error: 'Decision must be approve or reject.' });
  }

  saveStores();
  io.emit('stores:update', getApprovedPublicStores());
  return res.json({ ok: true, store: sanitizeStore(store) });
});

// REST: Read-only OSM Overpass directory fallback (unverified external POIs — never receive pings)
app.get('/api/directory/osm', async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const radiusKm = Math.min(Math.max(Number(req.query.radiusKm) || 5, 1), 15);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return res.status(400).json({ ok: false, error: 'Invalid coordinates.' });
  }

  const radiusMeters = radiusKm * 1000;
  const query = `[out:json][timeout:10];(node["amenity"="pharmacy"](around:${radiusMeters},${lat},${lng});way["amenity"="pharmacy"](around:${radiusMeters},${lat},${lng}););out center 25;`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const resp = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: query,
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!resp.ok) throw new Error('Overpass HTTP ' + resp.status);
    const data = await resp.json();
    const places = (data.elements || [])
      .map((el) => {
        const pLat = el.lat ?? el.center?.lat;
        const pLng = el.lon ?? el.center?.lon;
        if (typeof pLat !== 'number' || typeof pLng !== 'number') return null;
        return {
          id: 'osm_' + el.id,
          name: el.tags?.name || 'Unlisted Pharmacy (OSM)',
          area: el.tags?.['addr:suburb'] || el.tags?.['addr:city'] || 'OSM Directory',
          lat: pLat,
          lng: pLng,
          distanceKm: getDistanceKm(lat, lng, pLat, pLng),
          source: 'osm_directory'
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, 15);

    return res.json({ ok: true, places });
  } catch (err) {
    return res.status(502).json({ ok: false, error: 'OSM directory temporarily unavailable.', places: [] });
  }
});

io.on('connection', (socket) => {
  socket.emit('stores:update', getApprovedPublicStores());

  socket.on('pharmacy:login', ({ storeId, pin }) => {
    const store = stores.find((s) => s.id === storeId);
    if (!store) {
      socket.emit('pharmacy:login-result', { ok: false, error: 'Pharmacy not found.' });
      return;
    }
    if (store.status === 'pending_verification') {
      socket.emit('pharmacy:login-result', {
        ok: false,
        error: 'Account is pending_verification. Complete admin approval before signing in.'
      });
      return;
    }
    if (store.status === 'rejected') {
      socket.emit('pharmacy:login-result', { ok: false, error: 'Registration was rejected.' });
      return;
    }
    if (store.pin !== String(pin)) {
      socket.emit('pharmacy:login-result', { ok: false, error: 'Invalid PIN. Seeded demo PIN is 1234.' });
      return;
    }

    socket.storeId = storeId;
    if (!onlinePharmacies[storeId]) onlinePharmacies[storeId] = new Set();
    onlinePharmacies[storeId].add(socket.id);

    socket.emit('pharmacy:login-result', { ok: true, store: sanitizeStore(store) });
    io.emit('stores:update', getApprovedPublicStores());

    const pendingForStore = Object.values(activePings)
      .filter((p) => !p.resolved && p.responses[storeId])
      .map((p) => ({
        pingId: p.pingId,
        medicine: p.medicine,
        distanceKm: p.responses[storeId].distanceKm,
        status: p.responses[storeId].status,
        replied: p.responses[storeId].status === 'available' || p.responses[storeId].status === 'out_of_stock' ? p.responses[storeId].status : null,
        createdAt: p.createdAt
      }));
    socket.emit('pharmacy:sync-pings', pendingForStore);
  });

  socket.on('pharmacy:toggle-open', ({ storeId, isOpen }) => {
    const store = stores.find((s) => s.id === storeId && s.status === 'approved');
    if (store) {
      store.isOpen = Boolean(isOpen);
      saveStores();
      io.emit('stores:update', getApprovedPublicStores());
    }
  });

  socket.on('ping:create', ({ medicine, lat, lng, radiusKm }) => {
    const pingId = 'ping_' + Date.now();
    const maxRadius = Number(radiusKm) || 10;

    const matchingStores = getApprovedPublicStores()
      .map((s) => ({ ...s, distanceKm: getDistanceKm(lat, lng, s.lat, s.lng) }))
      .filter((s) => s.isOpen && s.isLoggedIn && s.distanceKm <= maxRadius)
      .sort((a, b) => a.distanceKm - b.distanceKm);

    const responses = {};
    matchingStores.forEach((s) => {
      responses[s.id] = {
        storeId: s.id,
        storeName: s.name,
        area: s.area,
        distanceKm: s.distanceKm,
        status: 'pending',
        repliedAt: null
      };
    });

    const ping = {
      pingId,
      medicine,
      lat,
      lng,
      radiusKm: maxRadius,
      citizenSocketId: socket.id,
      responses,
      resolved: false,
      createdAt: Date.now(),
      busyTimer: null
    };

    activePings[pingId] = ping;
    socket.emit('ping:started', { ...ping, busyTimer: undefined });

    if (matchingStores.length === 0) {
      socket.emit('ping:notice', {
        pingId,
        message: 'No approved, open, online pharmacies in this radius. Expand radius, check OSM directory listings, or sign in on the Pharmacy Portal.'
      });
      return;
    }

    matchingStores.forEach((s) => {
      const sockets = onlinePharmacies[s.id];
      if (!sockets) return;
      sockets.forEach((sid) => {
        io.to(sid).emit('ping:incoming', {
          pingId,
          medicine,
          distanceKm: s.distanceKm,
          createdAt: ping.createdAt
        });
      });
    });

    ping.busyTimer = setTimeout(() => {
      const currentPing = activePings[pingId];
      if (!currentPing || currentPing.resolved) return;

      let changed = false;
      Object.values(currentPing.responses).forEach((res) => {
        if (res.status === 'pending') {
          res.status = 'busy';
          changed = true;
        }
      });

      if (changed) {
        io.to(currentPing.citizenSocketId).emit('ping:updated', { ...currentPing, busyTimer: undefined });
      }
    }, BUSY_TIMEOUT_MS);
  });

  socket.on('ping:respond', ({ pingId, storeId, status }) => {
    const ping = activePings[pingId];
    if (!ping || ping.resolved || !ping.responses[storeId]) return;

    ping.responses[storeId].status = status;
    ping.responses[storeId].repliedAt = Date.now();
    io.to(ping.citizenSocketId).emit('ping:updated', { ...ping, busyTimer: undefined });
  });

  socket.on('ping:resolve', ({ pingId }) => {
    const ping = activePings[pingId];
    if (!ping || ping.resolved) return;

    ping.resolved = true;
    if (ping.busyTimer) clearTimeout(ping.busyTimer);

    io.to(ping.citizenSocketId).emit('ping:updated', { ...ping, busyTimer: undefined });

    Object.keys(ping.responses).forEach((storeId) => {
      const sockets = onlinePharmacies[storeId];
      if (!sockets) return;
      sockets.forEach((sid) => {
        io.to(sid).emit('ping:resolved', {
          pingId,
          message: 'Medicine found — request closed by citizen.'
        });
      });
    });
  });

  socket.on('disconnect', () => {
    if (socket.storeId && onlinePharmacies[socket.storeId]) {
      onlinePharmacies[socket.storeId].delete(socket.id);
      io.emit('stores:update', getApprovedPublicStores());
    }
  });
});

server.listen(PORT, () => {
  console.log(`DawaiPing Pro running at http://localhost:${PORT}`);
  console.log(`Admin Review PIN: ${ADMIN_PIN}`);
});