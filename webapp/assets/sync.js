/* ConsuTasas — sincronización con la nube (consutasas-sync Worker, D1).
 *
 * IIFE/UMD sin dependencias: expone `globalThis.CTSync` en el navegador y
 * `module.exports` en Node (tests). Se carga después de `engine.js` y antes de
 * `app.js`; `app.js` lo engancha en `init()` con `CTSync.init({...})`.
 *
 * Contrato con el Worker (ver workers/sync-worker/README.md):
 *   GET  /ledger?since&metaSince   -> movimientos posteriores a `since` + meta si cambió
 *   POST /ledger/movement          -> alta idempotente por `clientId` (seq/hash los pone el Worker)
 *   PUT  /ledger/meta              -> CAS sobre `baseRev` (409 rev_conflict con `current`)
 *   POST /ledger/bootstrap         -> sube el libro local si la nube aún no tiene meta
 *   GET  /ledger/export            -> libro completo con `consutasas/v2` + integridad
 * Auth: `Authorization: Bearer <token>`. Sin token no se hace NINGUNA petición.
 *
 * La app no toca los ~30 puntos de mutación: este módulo envuelve
 * `engine.appendMovement`, `engine.executeCase` y `engine.save`:
 *   - alta de movimiento -> se encola {clientId, input, refHash?, refClientId?}
 *     en `ct_sync_queue` (FIFO); el `input` es el movimiento normalizado sin
 *     seq/prevHash/hash/id, tal como lo espera el Worker;
 *   - `save` -> si cambian settings/accounts/periods se marca `ct_sync_meta_dirty`.
 * Mientras se aplica un pull/rebuild (bandera interna) no se encola nada.
 *
 * Estado persistido (`ct_sync_state`): {lastSeq,lastHash,lastRev,lastSyncAt,
 * lastError,lastErrorCode,status,conflict,remoteEmpty}. La cola vive en
 * `ct_sync_queue` y la bandera de meta en `ct_sync_meta_dirty`.
 * El token vive en `ct_sync_token` (nunca se imprime ni se devuelve).
 *
 * Estados: unconfigured | idle | syncing | pending | offline | unauthorized |
 * conflict | error.
 *
 * API pública:
 *   CTSync.init({engine,getLedger,setLedger,onStatus,storage,fetch,debounceMs})
 *   CTSync.status() / CTSync.syncNow(opts) / CTSync.pull() / CTSync.pushQueue() /
 *   CTSync.pushMeta() / CTSync.bootstrap() / CTSync.downloadAll() /
 *   CTSync.resolveConflictAdoptRemote() / CTSync.resolveConflictOverwriteLocal() /
 *   CTSync.setToken(t) / CTSync.clearToken() / CTSync.getToken() / CTSync.hasToken() /
 *   CTSync.resetLocal() / CTSync.peekQueue() / CTSync.peekState()
 */
(function (root, factory) {
  if (typeof module === 'object' && typeof module.exports === 'object') {
    module.exports = factory(root);
  } else {
    root.CTSync = factory(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function (root) {
  'use strict';

  var SYNC_URL = 'https://consutasas-sync.secrfinanzas.workers.dev';
  var KEYS = {
    token: 'ct_sync_token',
    state: 'ct_sync_state',
    queue: 'ct_sync_queue',
    dirty: 'ct_sync_meta_dirty',
    url: 'ct_sync_url'
  };
  var STATUSES = ['unconfigured', 'idle', 'syncing', 'pending', 'offline', 'unauthorized', 'conflict', 'local_divergent', 'error'];
  var GENESIS = 'GENESIS';
  var CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
  var REVERSA_RE = /^REVERSA #\d+/;

  var opts = {};
  var engine = null;
  var origAppend = null;
  var hooked = false;
  var internalDepth = 0;
  var storageFallback = {};

  var state = {
    lastSeq: 0,
    lastHash: GENESIS,
    lastRev: 0,
    lastSyncAt: null,
    lastError: null,
    lastErrorCode: null,
    conflict: null,
    localDivergent: null,
    remoteEmpty: null
  };
  var queue = [];
  var metaDirty = false;
  var lastMetaJson = null;
  var syncingNow = false;
  var syncPromise = null;
  var syncPromiseKind = null;
  var netOffline = false;
  var debounceTimer = null;
  var retryTimer = null;
  var lastEmittedSig = null;
  var eventsAttached = false;
  var successThisCycle = false;
  var retryBaseMs = 1000;
  var retryMaxMs = 30000;

  // ==================== Almacenamiento ====================

  function store() {
    if (opts.storage) return opts.storage;
    try {
      if (typeof localStorage !== 'undefined') return localStorage;
    } catch (e) { /* almacenamiento bloqueado */ }
    return storageFallback;
  }

  function readJson(key, fallback) {
    try {
      var raw = store().getItem(key);
      if (raw == null) return fallback;
      var val = JSON.parse(raw);
      return val == null ? fallback : val;
    } catch (e) { return fallback; }
  }

  function writeJson(key, value) {
    try { store().setItem(key, JSON.stringify(value)); } catch (e) { /* cuota/privacidad */ }
  }

  function removeKey(key) {
    try { store().removeItem(key); } catch (e) { /* sin almacenamiento */ }
  }

  function getToken() {
    try {
      var t = store().getItem(KEYS.token);
      return (typeof t === 'string' && t.trim()) ? t.trim() : null;
    } catch (e) { return null; }
  }

  function hasToken() { return !!getToken(); }

  function baseUrl() {
    var u = null;
    try { u = store().getItem(KEYS.url); } catch (e) { /* sin storage */ }
    if (!u && typeof root.CT_SYNC_URL === 'string' && root.CT_SYNC_URL) u = root.CT_SYNC_URL;
    u = u || SYNC_URL;
    return String(u).replace(/\/+$/, '');
  }

  function clone(v) {
    if (v === undefined) return undefined;
    return JSON.parse(JSON.stringify(v));
  }

  function nowIso() { return new Date().toISOString(); }

  // ==================== Persistencia de estado ====================

  function persistState() {
    writeJson(KEYS.state, {
      lastSeq: state.lastSeq,
      lastHash: state.lastHash,
      lastRev: state.lastRev,
      lastSyncAt: state.lastSyncAt,
      lastError: state.lastError,
      lastErrorCode: state.lastErrorCode,
      status: computeStatus(),
      conflict: state.conflict,
      localDivergent: state.localDivergent,
      remoteEmpty: state.remoteEmpty
    });
  }

  function persistQueue() { writeJson(KEYS.queue, queue); }
  function persistDirty() { writeJson(KEYS.dirty, metaDirty === true); }

  function loadPersisted() {
    var st = readJson(KEYS.state, null);
    if (st && typeof st === 'object') {
      state.lastSeq = Number.isFinite(st.lastSeq) && st.lastSeq >= 0 ? Math.floor(st.lastSeq) : 0;
      state.lastHash = typeof st.lastHash === 'string' && st.lastHash ? st.lastHash : GENESIS;
      state.lastRev = Number.isFinite(st.lastRev) && st.lastRev >= 0 ? Math.floor(st.lastRev) : 0;
      state.lastSyncAt = typeof st.lastSyncAt === 'string' ? st.lastSyncAt : null;
      state.lastError = typeof st.lastError === 'string' ? st.lastError : null;
      state.lastErrorCode = typeof st.lastErrorCode === 'string' ? st.lastErrorCode : null;
      state.conflict = st.conflict && typeof st.conflict === 'object' ? st.conflict : null;
      state.localDivergent = st.localDivergent && typeof st.localDivergent === 'object' ? st.localDivergent : null;
      state.remoteEmpty = st.remoteEmpty === true ? true : (st.remoteEmpty === false ? false : null);
    }
    var q = readJson(KEYS.queue, []);
    queue = Array.isArray(q) ? q.filter(function (it) {
      return it && typeof it === 'object' && typeof it.clientId === 'string' && it.input && typeof it.input === 'object';
    }) : [];
    queue.forEach(function (it) {
      if (!Number.isFinite(it.attempts)) it.attempts = 0;
      if (it.lastError == null) it.lastError = null;
    });
    metaDirty = readJson(KEYS.dirty, false) === true;
  }

  // ==================== Meta (settings/accounts/periods) ====================

  function metaOf(stateArg) {
    return {
      settings: stateArg && stateArg.settings ? stateArg.settings : {},
      accounts: stateArg && Array.isArray(stateArg.accounts) ? stateArg.accounts : [],
      periods: stateArg && stateArg.periods && typeof stateArg.periods === 'object' ? stateArg.periods : {}
    };
  }

  function metaJson(stateArg) {
    var m = metaOf(stateArg);
    if (engine && typeof engine.canonicalJson === 'function') return engine.canonicalJson(m);
    return JSON.stringify(m);
  }

  function currentLedger() {
    if (typeof opts.getLedger === 'function') return opts.getLedger();
    return null;
  }

  function applyLedger(newLedger) {
    // Guardar en storage y publicar en la app sin disparar la captura de meta.
    internalDepth++;
    try {
      if (engine && typeof engine.save === 'function') engine.save(newLedger, store());
      if (typeof opts.setLedger === 'function') opts.setLedger(newLedger);
      else {
        var actual = currentLedger();
        if (actual && typeof actual === 'object') {
          actual.settings = newLedger.settings;
          actual.accounts = newLedger.accounts;
          actual.periods = newLedger.periods;
          actual.movements = newLedger.movements;
        }
      }
    } finally {
      internalDepth--;
    }
  }

  // ==================== Estado / notificación ====================

  function hasRejectedQueue() {
    for (var i = 0; i < queue.length; i++) {
      if (queue[i].lastError) return true;
    }
    return false;
  }

  function countRejected() {
    var n = 0;
    for (var i = 0; i < queue.length; i++) if (queue[i].lastError) n++;
    return n;
  }

  function computeStatus() {
    if (!hasToken()) return 'unconfigured';
    if (syncingNow) return 'syncing';
    if (state.localDivergent) return 'local_divergent';
    if (state.conflict) return 'conflict';
    if (state.lastErrorCode === 'unauthorized') return 'unauthorized';
    if (netOffline) return 'offline';
    if (state.lastError) return 'error';
    if (queue.length) return 'pending';
    return 'idle';
  }

  function statusInfo() {
    var conflict = state.conflict ? { rev: state.conflict.rev, payload: state.conflict.payload } : null;
    var localDivergent = state.localDivergent ? {
      reason: state.localDivergent.reason || 'Este dispositivo tiene un libro local que no coincide con el de la nube.',
      localMovements: state.localDivergent.localMovements || 0,
      remoteSeq: state.localDivergent.remoteSeq || 0,
      remoteRev: state.localDivergent.remoteRev || 0,
      pending: state.localDivergent.pending || 0
    } : null;
    var queueErrors = [];
    for (var i = 0; i < queue.length; i++) {
      if (queue[i].lastError) {
        queueErrors.push({
          clientId: queue[i].clientId,
          code: queue[i].lastErrorCode || null,
          message: queue[i].lastError
        });
      }
    }
    return {
      status: computeStatus(),
      pending: queue.length,
      rejected: countRejected(),
      tokenSet: hasToken(),
      lastSeq: state.lastSeq,
      lastHash: state.lastHash,
      lastRev: state.lastRev,
      lastSyncAt: state.lastSyncAt,
      lastError: state.lastError || null,
      lastErrorCode: state.lastErrorCode || null,
      conflict: conflict,
      localDivergent: localDivergent,
      metaDirty: metaDirty === true,
      remoteEmpty: state.remoteEmpty === true,
      syncing: syncingNow === true,
      queueErrors: queueErrors
    };
  }

  function emit(force) {
    var info = statusInfo();
    var sig = JSON.stringify({
      status: info.status,
      pending: info.pending,
      rejected: info.rejected,
      tokenSet: info.tokenSet,
      lastSeq: info.lastSeq,
      lastHash: info.lastHash,
      lastRev: info.lastRev,
      lastSyncAt: info.lastSyncAt,
      lastError: info.lastError,
      lastErrorCode: info.lastErrorCode,
      conflictRev: info.conflict ? info.conflict.rev : null,
      localDivergent: info.localDivergent ? info.localDivergent.reason + ':' + info.localDivergent.localMovements + ':' + info.localDivergent.remoteSeq : null,
      metaDirty: info.metaDirty,
      remoteEmpty: info.remoteEmpty,
      syncing: info.syncing,
      queueErrors: info.queueErrors
    });
    if (!force && sig === lastEmittedSig) return info;
    lastEmittedSig = sig;
    if (typeof opts.onStatus === 'function') {
      try { opts.onStatus(info); } catch (e) { /* la UI no rompe la sincronización */ }
    }
    return info;
  }

  function setError(code, message) {
    state.lastError = message || 'Error de sincronización.';
    state.lastErrorCode = code || 'error';
  }

  function clearError() {
    state.lastError = null;
    state.lastErrorCode = null;
  }

  // ==================== Captura de mutaciones (wrappers del motor) ====================

  function reversalTargetOf(meta) {
    if (!meta || typeof meta !== 'object') return undefined;
    if (meta.reversalOf !== undefined) return meta.reversalOf;
    if (meta.case && typeof meta.case === 'object' && meta.case.reversalOf !== undefined) return meta.case.reversalOf;
    return undefined;
  }

  function newClientId() {
    var rnd = '';
    try {
      if (root.crypto && typeof root.crypto.getRandomValues === 'function') {
        var buf = new Uint8Array(8);
        root.crypto.getRandomValues(buf);
        for (var i = 0; i < buf.length; i++) rnd += ('0' + buf[i].toString(16)).slice(-2);
      }
    } catch (e) { /* respaldo Math.random */ }
    if (!rnd) {
      rnd = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      rnd = rnd.replace(/[^A-Za-z0-9]/g, '');
    }
    var id = 'mv-' + Date.now().toString(36) + '-' + rnd;
    if (!CLIENT_ID_RE.test(id) || id.length > 80) id = id.slice(0, 80);
    return id;
  }

  function inputFromMovement(saved) {
    return {
      date: saved.date === undefined ? null : saved.date,
      type: saved.type,
      in: saved.in == null ? null : clone(saved.in),
      out: saved.out == null ? null : clone(saved.out),
      note: saved.note == null ? '' : String(saved.note),
      meta: saved.meta && typeof saved.meta === 'object' ? clone(saved.meta) : {}
    };
  }

  function captureMovement(stateArg, saved) {
    if (!saved || typeof saved !== 'object') return;
    if (!hasToken()) return;
    var item = {
      clientId: newClientId(),
      input: inputFromMovement(saved),
      createdAt: nowIso(),
      attempts: 0,
      lastError: null,
      lastErrorCode: null,
      localHash: saved.hash || null
    };
    var revOf = reversalTargetOf(saved.meta);
    if (Number.isInteger(revOf) && revOf >= 1) {
      var movements = stateArg && Array.isArray(stateArg.movements) ? stateArg.movements : [];
      var original = null;
      for (var i = 0; i < movements.length; i++) {
        if (movements[i] && movements[i].seq === revOf && movements[i] !== saved) { original = movements[i]; break; }
      }
      if (original && original.hash) {
        item.refHash = original.hash;
        for (var j = 0; j < queue.length; j++) {
          if (queue[j].clientId !== item.clientId && (queue[j].localHash === original.hash || queue[j].hash === original.hash)) {
            item.refClientId = queue[j].clientId;
            break;
          }
        }
      }
    }
    queue.push(item);
    persistQueue();
    // Un movimiento nuevo deja la cola pendiente; si había un error transitorio
    // de una cola vacía, se limpia para mostrar «pendientes» (no «error» viejo).
    if (!hasRejectedQueue() && !metaDirty) clearError();
    emit();
    scheduleSync(null);
  }

  function installWrappers() {
    if (!engine || hooked) return;
    hooked = true;
    origAppend = engine.appendMovement;
    var origExecuteCase = engine.executeCase;
    var origSave = engine.save;

    engine.appendMovement = function (stateArg, mv) {
      var saved = origAppend.apply(this, arguments);
      try {
        if (!internalDepth && engine && typeof engine === 'object') captureMovement(stateArg, saved);
      } catch (e) { /* la sincronización nunca rompe el registro local */ }
      return saved;
    };

    if (typeof origExecuteCase === 'function') {
      engine.executeCase = function (stateArg, fx, req) {
        var res = origExecuteCase.apply(this, arguments);
        try {
          if (!internalDepth && res && res.ok === true && res.movement) captureMovement(stateArg, res.movement);
        } catch (e) { /* idem */ }
        return res;
      };
    }

    if (typeof origSave === 'function') {
      engine.save = function (stateArg, storageArg) {
        var res = origSave.apply(this, arguments);
        try {
          if (!internalDepth && hasToken() && stateArg && typeof stateArg === 'object') {
            var json = metaJson(stateArg);
            if (lastMetaJson != null && json !== lastMetaJson) {
              lastMetaJson = json;
              metaDirty = true;
              persistDirty();
              emit();
              scheduleSync(null);
            } else if (lastMetaJson == null) {
              lastMetaJson = json;
            }
          }
        } catch (e) { /* idem */ }
        return res;
      };
    }
  }

  // ==================== HTTP ====================

  function apiErr(code, message) {
    var err = new Error(message || code || 'Error');
    err.code = code || 'error';
    return err;
  }

  function doFetch(url, init) {
    var f = opts.fetch || (typeof root.fetch === 'function' ? root.fetch : null);
    if (!f) return Promise.reject(apiErr('no_fetch', 'fetch no está disponible.'));
    return f(url, init);
  }

  function readResponseBody(res) {
    if (!res) return Promise.resolve(null);
    if (typeof res.json === 'function') {
      return Promise.resolve().then(function () { return res.json(); }).catch(function () { return null; });
    }
    if (typeof res.text === 'function') {
      return Promise.resolve().then(function () { return res.text(); }).then(function (txt) {
        try { return JSON.parse(txt); } catch (e) { return null; }
      }, function () { return null; });
    }
    return Promise.resolve(null);
  }

  function api(method, path, body) {
    var token = getToken();
    if (!token) return Promise.reject(apiErr('unconfigured', 'Sin token de sincronización.'));
    var url = baseUrl() + path;
    var headers = { 'Authorization': 'Bearer ' + token };
    var init = { method: method, headers: headers, cache: 'no-store' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return Promise.resolve().then(function () { return doFetch(url, init); }).then(function (res) {
      netOffline = false;
      return readResponseBody(res).then(function (json) {
        if (res && res.ok && state.lastErrorCode === 'unauthorized') clearError();
        if (res && res.ok) successThisCycle = true;
        return {
          status: res && typeof res.status === 'number' ? res.status : 0,
          ok: !!(res && res.ok),
          body: json
        };
      });
    }, function (err) {
      netOffline = true;
      throw apiErr('network', err && err.message ? err.message : 'Sin conexión con la nube.');
    });
  }

  function unauthorizedFrom(res, fallbackMsg) {
    var msg = (res && res.body && res.body.message) || fallbackMsg || 'Token de sincronización inválido.';
    state.lastError = msg;
    state.lastErrorCode = 'unauthorized';
    persistState();
    emit();
    return { stop: true, unauthorized: true, error: 'unauthorized', message: msg };
  }

  function networkFailure(err) {
    var msg = err && err.message ? err.message : 'Sin conexión con la nube.';
    state.lastError = msg;
    state.lastErrorCode = 'network';
    netOffline = true;
    persistState();
    emit();
    return err;
  }

  // ==================== Reconstrucción de pendientes ====================

  function patchReversalInput(input, revOf, targetSeq, refFlags) {
    if (!input.meta || typeof input.meta !== 'object') return;
    var hasRev = revOf !== undefined || (refFlags && (refFlags.refHash || refFlags.refClientId));
    if (!hasRev) return;
    if (targetSeq == null) return;
    if (input.meta.reversalOf !== undefined || (refFlags && (refFlags.refHash || refFlags.refClientId))) {
      input.meta.reversalOf = targetSeq;
    }
    if (input.meta.case && typeof input.meta.case === 'object' && input.meta.case.reversalOf !== undefined) {
      input.meta.case.reversalOf = targetSeq;
    }
    if (typeof input.note === 'string' && REVERSA_RE.test(input.note)) {
      input.note = input.note.replace(REVERSA_RE, 'REVERSA #' + targetSeq);
    }
  }

  function findMovementByHash(movements, hash) {
    if (!hash) return null;
    for (var i = 0; i < movements.length; i++) {
      if (movements[i] && movements[i].hash === hash) return movements[i];
    }
    return null;
  }

  /* Resuelve el seq definitivo de la reversa a partir de refClientId (otro
     pendiente ya reconstruido) o refHash (hash → movimiento en el libro). */
  function resolveReversalTarget(item, entries, tmpState) {
    var input = item.input || {};
    var revOf = reversalTargetOf(input.meta);
    if (revOf === undefined && !item.refHash && !item.refClientId) return { needed: false, seq: null };
    if (item.refClientId && entries[item.refClientId]) {
      return { needed: true, seq: entries[item.refClientId].seq };
    }
    if (item.refHash) {
      var found = findMovementByHash(tmpState.movements, item.refHash);
      if (found) return { needed: true, seq: found.seq };
      return { needed: true, seq: null };
    }
    return { needed: true, seq: Number.isInteger(revOf) ? revOf : null };
  }

  /* Re-aplica la cola (en orden FIFO) sobre un estado clonado confirmado.
     Devuelve {state, items (cola actualizada), entries (clientId -> movimiento),
     blocked (item que no pudo aplicarse), error}. */
  function rebuildPending(baseState, items) {
    var tmp = {
      settings: clone(baseState.settings || {}),
      accounts: clone(baseState.accounts || []),
      periods: clone(baseState.periods || {}),
      movements: clone(baseState.movements || [])
    };
    var entries = {};
    var updated = [];
    var blocked = null;
    var blockedError = null;
    var append = origAppend || (engine && engine.appendMovement);
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var input = clone(item.input) || {};
      var target = resolveReversalTarget(item, entries, tmp);
      if (target.needed) {
        if (target.seq == null) {
          blocked = item;
          blockedError = { code: 'reversal_unresolved', message: 'No se encontró el movimiento original de la reversa (#' + String(reversalTargetOf(input.meta)) + ').' };
          break;
        }
        patchReversalInput(input, reversalTargetOf(input.meta), target.seq, { refHash: item.refHash, refClientId: item.refClientId });
      }
      var built;
      try {
        internalDepth++;
        built = append(tmp, input);
      } catch (e) {
        blocked = item;
        blockedError = { code: 'local_apply', message: e && e.message ? e.message : 'No se pudo aplicar el movimiento pendiente.' };
        break;
      } finally {
        internalDepth--;
      }
      var nextItem = clone(item);
      nextItem.input = input;
      nextItem.localHash = built.hash;
      updated.push(nextItem);
      entries[item.clientId] = built;
    }
    return { state: tmp, items: updated, entries: entries, blocked: blocked, blockedCode: blockedError && blockedError.code, blockedMessage: blockedError && blockedError.message };
  }

  // ==================== Pull ====================

  function parseLedgerResponse(res) {
    if (!res) return { error: 'http_0', message: 'Respuesta vacía de la nube.' };
    if (res.status === 401 || (res.body && res.body.error === 'unauthorized')) {
      return { unauthorized: true, status: res.status, body: res.body };
    }
    if (!res.ok || !res.body || res.body.ok !== true) {
      return {
        error: (res.body && res.body.error) || ('http_' + res.status),
        message: (res.body && res.body.message) || ('Error de la nube (' + res.status + ').'),
        status: res.status
      };
    }
    return { body: res.body };
  }

  async function fetchAllPages(since, metaSince) {
    var collected = [];
    var meta = null;
    var head = null;
    var rev = null;
    var nextSince = since;
    var guard = 0;
    while (true) {
      if (++guard > 200) throw apiErr('sync', 'Demasiadas páginas en GET /ledger.');
      var res = await api('GET', '/ledger?since=' + encodeURIComponent(nextSince) + '&metaSince=' + encodeURIComponent(metaSince));
      var parsed = parseLedgerResponse(res);
      if (parsed.unauthorized) return { unauthorized: true, status: res.status, body: res.body };
      if (parsed.error) return { error: parsed.error, message: parsed.message, status: parsed.status };
      var b = parsed.body;
      if (!head && b.head && typeof b.head.seq === 'number') head = b.head;
      if (rev === null && typeof b.rev === 'number') rev = b.rev;
      if (!meta && b.meta && typeof b.meta.rev === 'number') meta = b.meta;
      if (Array.isArray(b.movements)) collected = collected.concat(b.movements);
      if (!b.hasMore) break;
      if (typeof b.nextSince !== 'number' || b.nextSince <= nextSince) break;
      nextSince = b.nextSince;
    }
    if (!head) {
      head = collected.length
        ? { seq: collected[collected.length - 1].seq, hash: collected[collected.length - 1].hash }
        : { seq: since, hash: since === 0 ? GENESIS : state.lastHash };
    }
    return { movements: collected, meta: meta, head: head, rev: rev == null ? 0 : rev };
  }

  function validateChain(movements) {
    if (!Array.isArray(movements) || !movements.length) return true;
    if (engine && typeof engine.verifyChain === 'function') return engine.verifyChain(movements);
    return true;
  }

  /* Guard de divergencia (P0): el rebuild descarta los movimientos locales que
     no están confirmados por la nube ni en la cola FIFO. Si el libro local
     tiene movimientos propios (p. ej. creados antes de vincular el token) o su
     parte no pendiente no es prefijo exacto de la cadena de la nube, NO se
     aplica el rebuild: se devuelve el motivo para pasar a local_divergent. */
  function detectLocalDivergence(ledgerNow, newConfirmed, rev) {
    var local = ledgerNow && Array.isArray(ledgerNow.movements) ? ledgerNow.movements : [];
    var pend = queue.length;
    var baseCount = Math.max(0, local.length - pend);
    var diverge = baseCount > newConfirmed.length;
    for (var i = 0; i < baseCount && !diverge; i++) {
      var lm = local[i];
      var cm = newConfirmed[i];
      if (!lm || !cm || lm.seq !== cm.seq || lm.hash !== cm.hash) diverge = true;
    }
    if (!diverge) return null;
    return {
      reason: 'Este dispositivo tiene un libro local que no coincide con el de la nube.',
      localMovements: local.length,
      remoteSeq: newConfirmed.length,
      remoteRev: rev || 0,
      pending: pend
    };
  }

  async function pullInternal(options) {
    options = options || {};
    var full = options.full === true;
    var st = state;
    var ledgerNow = currentLedger();
    if (!full) {
      if (!ledgerNow || !Array.isArray(ledgerNow.movements) || ledgerNow.movements.length < (st.lastSeq || 0)) full = true;
    }

    var since = full ? 0 : (st.lastSeq || 0);
    var metaSince = full ? 0 : (st.lastRev || 0);
    var fetched;
    try {
      fetched = await fetchAllPages(since, metaSince);
    } catch (err) {
      networkFailure(err);
      scheduleRetry(1);
      return { stop: true, network: true, error: 'network', message: err && err.message };
    }
    if (fetched.unauthorized) return unauthorizedFrom({ status: fetched.status, body: fetched.body });
    if (fetched.error) {
      setError(fetched.error, fetched.message);
      persistState();
      emit();
      if (fetched.status >= 500 && fetched.error !== 'missing_secret') scheduleRetry(1);
      return { stop: true, error: fetched.error, message: fetched.message };
    }

    var head = fetched.head;
    var rev = fetched.rev;
    var collected = fetched.movements || [];

    // Continuidad incremental: si la nube se reinició o la cadena no enlaza con
    // el lastHash local, se hace un full pull desde el bootstrap del libro.
    if (!full) {
      var reset = !!(head.seq < (st.lastSeq || 0));
      var mismatch = false;
      if (!reset) {
        if (head.seq === (st.lastSeq || 0) && head.hash !== (st.lastHash || GENESIS)) reset = true;
        var expSeq = (st.lastSeq || 0) + 1;
        var expPrev = st.lastHash || GENESIS;
        for (var i = 0; i < collected.length && !mismatch; i++) {
          var m = collected[i];
          if (!m || m.seq !== expSeq || m.prevHash !== expPrev) mismatch = true;
          else expPrev = m.hash;
          expSeq++;
        }
        if (!mismatch && !collected.length && head.seq !== (st.lastSeq || 0)) mismatch = true;
      }
      if (reset || mismatch) {
        return pullInternal({ full: true });
      }
    }

    var newConfirmed;
    if (full) {
      newConfirmed = clone(collected) || [];
      if (newConfirmed.length) {
        if (newConfirmed[0].seq !== 1 || newConfirmed.some(function (m, i) { return !m || m.seq !== i + 1; })) {
          setError('invalid_chain', 'La cadena de la nube no está numerada desde seq 1.');
          persistState(); emit();
          return { stop: true, error: 'invalid_chain', message: state.lastError };
        }
        if (!validateChain(newConfirmed)) {
          setError('invalid_chain', 'La cadena de la nube no verifica.');
          persistState(); emit();
          return { stop: true, error: 'invalid_chain', message: state.lastError };
        }
      }
    } else {
      var prefix = clone((ledgerNow.movements || []).slice(0, st.lastSeq || 0)) || [];
      newConfirmed = prefix.concat(clone(collected) || []);
      if (!validateChain(newConfirmed)) {
        setError('invalid_chain', 'La cadena resultante no verifica.');
        persistState(); emit();
        return { stop: true, error: 'invalid_chain', message: state.lastError };
      }
    }

    // ¿La nube está vacía? (sin meta_doc => bootstrap permitido)
    var cloudEmpty = rev === 0 && newConfirmed.length === 0;
    state.remoteEmpty = cloudEmpty;

    // Si la nube está vacía y el libro local tiene movimientos, NO se pisa el
    // libro local: el usuario debe pulsar «Subir libro de este dispositivo».
    if (cloudEmpty && !options.replaceLocal && ledgerNow && Array.isArray(ledgerNow.movements) && ledgerNow.movements.length > 0) {
      state.lastSeq = 0;
      state.lastHash = GENESIS;
      if (!metaDirty) st.lastRev = 0;
      state.localDivergent = null;
      state.lastSyncAt = nowIso();
      persistState();
      emit();
      return { stop: true, cloudEmpty: true, remoteEmpty: true };
    }

    // P0: si la nube NO está vacía y el libro local no es un prefijo exacto de
    // la cadena confirmada (+ su cola pendiente), no se reemplaza nada: el
    // libro local queda intacto y la UI pide una decisión explícita.
    if (!cloudEmpty && !options.replaceLocal) {
      var divergence = detectLocalDivergence(ledgerNow, newConfirmed, rev);
      if (divergence) {
        state.localDivergent = divergence;
        state.remoteEmpty = false;
        state.lastSyncAt = nowIso();
        persistState();
        emit();
        return { stop: true, localDivergent: true, message: divergence.reason };
      }
    }
    state.localDivergent = null;

    // Meta: adopción / conflicto / reset.
    var metaAdopted = false;
    var meta = fetched.meta;
    var conflictHit = false;
    if (meta && typeof meta === 'object') {
      var remoteMetaRev = typeof meta.rev === 'number' ? meta.rev : 0;
      if (metaDirty && remoteMetaRev !== (st.lastRev || 0)) {
        state.conflict = { rev: remoteMetaRev, payload: meta.payload || null };
        setError('rev_conflict', 'La configuración cambió en otro dispositivo (rev nube ' + remoteMetaRev + ', base local ' + (st.lastRev || 0) + ').');
        conflictHit = true;
      } else if (!metaDirty && (remoteMetaRev > (st.lastRev || 0) || (full && remoteMetaRev !== (st.lastRev || 0))) && meta.payload && typeof meta.payload === 'object') {
        st.lastRev = remoteMetaRev;
        metaAdopted = true;
      }
    } else if (rev === 0) {
      st.lastRev = 0;
    }

    // Estado base: meta (adoptada si corresponde) + movimientos confirmados.
    var baseMeta = { settings: {}, accounts: [], periods: {} };
    if (metaAdopted && meta && meta.payload && typeof meta.payload === 'object') {
      baseMeta = meta.payload;
    } else if (ledgerNow) {
      baseMeta = metaOf(ledgerNow);
    }
    var baseState = {
      settings: baseMeta.settings || {},
      accounts: Array.isArray(baseMeta.accounts) ? baseMeta.accounts : [],
      periods: baseMeta.periods || {},
      movements: newConfirmed
    };

    var built = rebuildPending(baseState, queue);
    queue = built.items.concat(queue.slice(built.items.length));
    var rebuiltLedger = {
      settings: built.state.settings,
      accounts: built.state.accounts,
      periods: built.state.periods,
      movements: built.state.movements
    };

    // Estado confirmado = largo de la cadena confirmada (sin los pendientes).
    state.lastSeq = newConfirmed.length;
    state.lastHash = newConfirmed.length ? newConfirmed[newConfirmed.length - 1].hash : GENESIS;
    if (metaAdopted && meta) state.lastRev = meta.rev;

    // Persistir libro nuevo sólo si cambió (evita repintados en cada sync).
    var beforeMov = ledgerNow && Array.isArray(ledgerNow.movements) ? JSON.stringify(ledgerNow.movements) : null;
    var beforeMeta = ledgerNow ? metaJson(ledgerNow) : null;
    var afterMov = JSON.stringify(rebuiltLedger.movements);
    var afterMeta = metaJson(rebuiltLedger);
    var changed = beforeMov !== afterMov || beforeMeta !== afterMeta;
    if (changed || metaAdopted) {
      applyLedger(rebuiltLedger);
    }
    lastMetaJson = afterMeta;

    if (built.blocked) {
      var blockedItem = built.blocked;
      for (var qi = 0; qi < queue.length; qi++) {
        if (queue[qi].clientId === blockedItem.clientId) {
          queue[qi].lastError = built.blockedMessage || 'No se pudo aplicar el movimiento pendiente.';
          queue[qi].lastErrorCode = built.blockedCode || 'local_apply';
          break;
        }
      }
      setError(built.blockedCode || 'local_apply', built.blockedMessage || 'No se pudo aplicar un movimiento pendiente.');
    } else if (!conflictHit && !hasRejectedQueue() && !metaDirty) {
      clearError();
    }

    state.lastSyncAt = nowIso();
    persistQueue();
    persistDirty();
    persistState();
    emit();

    if (conflictHit) return { stop: true, conflict: true };
    if (built.blocked) return { stop: true, blocked: true, error: built.blockedCode, message: built.blockedMessage };
    return {
      stop: false,
      full: full,
      metaAdopted: metaAdopted,
      remoteEmpty: cloudEmpty,
      cloudEmpty: cloudEmpty,
      movements: newConfirmed.length
    };
  }

  // ==================== Push de movimientos ====================

  function prepareItemInput(item, ledger) {
    var input = clone(item.input) || {};
    var revOf = reversalTargetOf(input.meta);
    var needed = revOf !== undefined || item.refHash || item.refClientId;
    if (!needed) return input;
    var targetSeq = null;
    var movements = ledger && Array.isArray(ledger.movements) ? ledger.movements : [];
    if (item.refClientId) {
      var refIdx = -1;
      for (var i = 0; i < queue.length; i++) {
        if (queue[i].clientId === item.refClientId) { refIdx = i; break; }
      }
      if (refIdx >= 0) {
        // El original sigue pendiente. FIFO: si está antes, su movimiento
        // tentativo está en el libro; pero si todavía no se empujó, el Worker
        // aún no tiene ese seq. Se avisa para no crear una reversa huérfana.
        return { error: 'reversal_pending', message: 'La reversa espera a que el movimiento original se confirme en la nube.' };
      }
    }
    if (item.refHash) {
      var found = findMovementByHash(movements, item.refHash);
      if (found) targetSeq = found.seq;
    }
    if (targetSeq == null && Number.isInteger(revOf)) targetSeq = revOf;
    if (targetSeq == null) {
      return { error: 'reversal_unresolved', message: 'No se encontró el movimiento original de la reversa.' };
    }
    patchReversalInput(input, revOf, targetSeq, { refHash: item.refHash, refClientId: item.refClientId });
    return input;
  }

  function patchDependentReversals(confirmedItem, canonical) {
    for (var i = 0; i < queue.length; i++) {
      var q = queue[i];
      if (q.refClientId === confirmedItem.clientId) {
        q.refHash = canonical.hash;
        delete q.refClientId;
        var inp = clone(q.input) || {};
        patchReversalInput(inp, reversalTargetOf(inp.meta), canonical.seq, { refHash: canonical.hash });
        q.input = inp;
      }
    }
  }

  function sameCanonicalMovement(canonical, tentative) {
    if (!canonical || !tentative) return false;
    return canonical.seq === tentative.seq &&
      canonical.hash === tentative.hash &&
      canonical.prevHash === tentative.prevHash;
  }

  function scheduleRetry(attempts) {
    if (!hasToken()) return;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    var n = Math.max(1, Number(attempts) || 1);
    var delay = Math.min(retryMaxMs, retryBaseMs * Math.pow(2, Math.min(n - 1, 5)));
    retryTimer = setTimeout(function () {
      retryTimer = null;
      syncNow().catch(function () { /* el estado ya quedó persistido */ });
    }, delay);
    if (retryTimer && typeof retryTimer.unref === 'function') retryTimer.unref();
  }

  async function pushQueueInternal() {
    if (state.localDivergent) {
      return { stop: true, localDivergent: true, error: 'local_divergent', message: 'No se empujan movimientos mientras el libro local no coincide con el de la nube.' };
    }
    while (queue.length) {
      var item = queue[0];
      var ledger = currentLedger();
      var input = prepareItemInput(item, ledger);
      if (input && input.error) {
        item.attempts = (item.attempts || 0) + 1;
        item.lastError = input.message;
        item.lastErrorCode = input.error;
        setError(input.error, input.message);
        persistQueue(); persistState(); emit();
        return { stop: true, rejected: true, error: input.error, message: input.message, clientId: item.clientId };
      }
      var res;
      try {
        res = await api('POST', '/ledger/movement', { clientId: item.clientId, movement: input });
      } catch (err) {
        item.attempts = (item.attempts || 0) + 1;
        item.lastError = err && err.message ? err.message : 'Sin conexión con la nube.';
        item.lastErrorCode = 'network';
        setError('network', item.lastError);
        persistQueue(); persistState(); emit();
        scheduleRetry(item.attempts);
        return { stop: true, network: true, error: 'network', message: item.lastError };
      }
      var body = res.body || {};
      if (res.status === 401 || body.error === 'unauthorized') {
        return unauthorizedFrom(res, 'Token de sincronización inválido.');
      }
      if (res.ok && body.ok === true && body.movement) {
        var canonical = body.movement;
        var tentative = ledger && Array.isArray(ledger.movements) ? ledger.movements[(state.lastSeq || 0)] : null;
        if (!sameCanonicalMovement(canonical, tentative)) {
          // Otro dispositivo movió la cadena (o el servidor asignó otro seq):
          // el movimiento ya está confirmado en la nube, se quita el pendiente
          // y se pide un full pull. El libro local se deja coherente (confirmados
          // + cola restante) para que el guard de divergencia no confunda el
          // tentativo quitado con un movimiento local extra.
          queue.shift();
          patchDependentReversals(item, canonical);
          var baseMeta = metaOf(ledger || {});
          var confirmedCount = state.lastSeq || 0;
          var baseConfirmed = ledger && Array.isArray(ledger.movements)
            ? clone(ledger.movements.slice(0, confirmedCount))
            : [];
          var baseState = {
            settings: baseMeta.settings,
            accounts: baseMeta.accounts,
            periods: baseMeta.periods,
            movements: baseConfirmed
          };
          var rebuilt = rebuildPending(baseState, queue);
          queue = rebuilt.items.concat(queue.slice(rebuilt.items.length));
          var cleanLedger = {
            settings: rebuilt.state.settings,
            accounts: rebuilt.state.accounts,
            periods: rebuilt.state.periods,
            movements: rebuilt.state.movements
          };
          applyLedger(cleanLedger);
          lastMetaJson = metaJson(cleanLedger);
          persistQueue();
          persistState(); emit();
          return { needFullPull: true, item: item };
        }
        // Reemplazar el tentativo por el canónico (deben coincidir) y avanzar.
        ledger.movements[(state.lastSeq || 0)] = canonical;
        state.lastSeq = canonical.seq;
        state.lastHash = canonical.hash;
        queue.shift();
        patchDependentReversals(item, canonical);
        internalDepth++;
        try { if (engine && typeof engine.save === 'function') engine.save(ledger, store()); } finally { internalDepth--; }
        persistQueue(); persistState(); emit();
        continue;
      }
      // Error del Worker: distinguir transitorio (5xx/busy) de rechazo definitivo.
      var code = body.error || ('http_' + res.status);
      var msg = body.message || ('Error de la nube (' + res.status + ').');
      if (res.status >= 500 || code === 'busy') {
        item.attempts = (item.attempts || 0) + 1;
        item.lastError = msg;
        item.lastErrorCode = code;
        if (code === 'missing_secret') {
          setError(code, msg);
          persistQueue(); persistState(); emit();
          return { stop: true, error: code, message: msg };
        }
        setError(code, msg);
        persistQueue(); persistState(); emit();
        scheduleRetry(item.attempts);
        return { stop: true, transient: true, error: code, message: msg };
      }
      // 409 period_closed / reversal_exists / meta_required, 400 invalid_*,
      // 413 payload_too_large: se deja el pendiente marcado y se notifica.
      item.attempts = (item.attempts || 0) + 1;
      item.lastError = msg;
      item.lastErrorCode = code;
      setError(code, msg);
      persistQueue(); persistState(); emit();
      return { stop: true, rejected: true, error: code, message: msg, clientId: item.clientId };
    }
    return { stop: false, pushed: true };
  }

  /* Descarta un pendiente rechazado (P2.4) para no congelar la cola FIFO.
     Quita el item (y las reversas que dependan de él) de la cola y reconstruye
     el libro local sobre los confirmados + los pendientes que quedan.
     P2-1: si hay un ciclo de sync en vuelo, se difiere hasta que asiente para
     no mutar `queue` mientras el ciclo la está reasignando. */
  function discardPending(clientId) {
    if (syncPromise) {
      return waitForSync(function () { return discardPending(clientId); });
    }
    return discardPendingInternal(clientId);
  }

  function discardPendingInternal(clientId) {
    if (!clientId) return { ok: false, error: 'invalid', message: 'Falta el identificador del pendiente.' };
    if (state.localDivergent) {
      return { ok: false, error: 'local_divergent', message: 'Primero resolvé la divergencia del libro local con la nube.' };
    }
    var idx = -1;
    for (var i = 0; i < queue.length; i++) {
      if (queue[i].clientId === clientId) { idx = i; break; }
    }
    if (idx < 0) return { ok: false, error: 'not_found', message: 'No hay un movimiento pendiente con ese identificador.' };

    var removedIds = {};
    var removedHashes = {};
    var stack = [clientId];
    while (stack.length) {
      var id = stack.shift();
      if (removedIds[id]) continue;
      removedIds[id] = true;
      for (var j = 0; j < queue.length; j++) {
        var q = queue[j];
        if (removedIds[q.clientId]) continue;
        if (q.refClientId === id) stack.push(q.clientId);
      }
    }
    for (var rh = 0; rh < queue.length; rh++) {
      if (removedIds[queue[rh].clientId] && queue[rh].localHash) removedHashes[queue[rh].localHash] = true;
    }
    // Cascada por refHash: si una reversa apuntaba al hash local de un item
    // descartado, también se descarta (ya no tendría original en la cola).
    var changed = true;
    while (changed) {
      changed = false;
      for (var k = 0; k < queue.length; k++) {
        var qq = queue[k];
        if (removedIds[qq.clientId]) continue;
        if (qq.refHash && removedHashes[qq.refHash]) {
          removedIds[qq.clientId] = true;
          if (qq.localHash) removedHashes[qq.localHash] = true;
          changed = true;
        }
      }
    }
    var removed = [];
    var remaining = [];
    for (var m = 0; m < queue.length; m++) {
      if (removedIds[queue[m].clientId]) removed.push(queue[m].clientId);
      else remaining.push(queue[m]);
    }

    var ledger = currentLedger();
    var baseMeta = ledger ? metaOf(ledger) : { settings: {}, accounts: [], periods: {} };
    var confirmadosCount = ledger && Array.isArray(ledger.movements)
      ? Math.max(0, ledger.movements.length - queue.length)
      : 0;
    var baseState = {
      settings: baseMeta.settings,
      accounts: baseMeta.accounts,
      periods: baseMeta.periods,
      movements: ledger && Array.isArray(ledger.movements) ? clone(ledger.movements.slice(0, confirmadosCount)) : []
    };
    var built = rebuildPending(baseState, remaining);
    var rebuiltLedger = {
      settings: built.state.settings,
      accounts: built.state.accounts,
      periods: built.state.periods,
      movements: built.state.movements
    };
    queue = built.items.concat(remaining.slice(built.items.length));
    state.lastSeq = baseState.movements.length;
    state.lastHash = baseState.movements.length ? baseState.movements[baseState.movements.length - 1].hash : GENESIS;

    if (built.blocked) {
      for (var bi = 0; bi < queue.length; bi++) {
        if (queue[bi].clientId === built.blocked.clientId) {
          queue[bi].lastError = built.blockedMessage || 'No se pudo aplicar el movimiento pendiente.';
          queue[bi].lastErrorCode = built.blockedCode || 'local_apply';
          break;
        }
      }
      setError(built.blockedCode || 'local_apply', built.blockedMessage || 'No se pudo aplicar el movimiento pendiente.');
    } else if (!hasRejectedQueue() && !metaDirty && !state.conflict) {
      clearError();
    }
    applyLedger(rebuiltLedger);
    lastMetaJson = metaJson(rebuiltLedger);
    persistQueue(); persistDirty(); persistState();
    emit(true);
    return { ok: true, discarded: removed, queue: queue.length };
  }

  // ==================== Push de meta (CAS) ====================

  async function pushMetaInternal() {
    if (state.localDivergent) {
      return { stop: true, localDivergent: true, error: 'local_divergent', message: 'No se publica la configuración mientras el libro local no coincide con el de la nube.' };
    }
    if (!metaDirty) return { stop: false, skipped: true };
    var ledger = currentLedger();
    if (!ledger) return { stop: false, skipped: true };
    var payload = metaOf(ledger);
    var res;
    try {
      res = await api('PUT', '/ledger/meta', { baseRev: state.lastRev || 0, payload: payload });
    } catch (err) {
      setError('network', err && err.message ? err.message : 'Sin conexión con la nube.');
      persistState(); emit();
      scheduleRetry(1);
      return { stop: true, network: true, error: 'network', message: state.lastError };
    }
    var body = res.body || {};
    if (res.status === 401 || body.error === 'unauthorized') {
      return unauthorizedFrom(res, 'Token de sincronización inválido.');
    }
    if (res.ok && body.ok === true) {
      state.lastRev = typeof body.rev === 'number' ? body.rev : (state.lastRev || 0) + 1;
      metaDirty = false;
      state.conflict = null;
      if (!hasRejectedQueue()) clearError();
      lastMetaJson = metaJson(ledger);
      persistDirty(); persistState(); emit();
      return { stop: false, rev: state.lastRev };
    }
    if (res.status === 409 || body.error === 'rev_conflict') {
      var current = body.current && typeof body.current === 'object' ? body.current : null;
      state.conflict = {
        rev: current && typeof current.rev === 'number' ? current.rev : null,
        payload: current ? current.payload || null : null
      };
      setError('rev_conflict', body.message || 'La configuración cambió en otro dispositivo.');
      persistState(); emit();
      return { stop: true, conflict: true, error: 'rev_conflict', message: state.lastError, current: state.conflict };
    }
    var code = body.error || ('http_' + res.status);
    var msg = body.message || ('No se pudo guardar la configuración en la nube (' + res.status + ').');
    if (res.status >= 500 && code !== 'missing_secret') {
      setError(code, msg);
      persistState(); emit();
      scheduleRetry(1);
      return { stop: true, transient: true, error: code, message: msg };
    }
    setError(code, msg);
    persistState(); emit();
    return { stop: true, error: code, message: msg };
  }

  // ==================== Ciclo de sincronización ====================

  async function runSyncCycle(forceFull) {
    var full = forceFull === true;
    for (var round = 0; round < 4; round++) {
      var pullRes = await pullInternal({ full: full });
      full = false;
      if (pullRes.stop) return { stopped: true, reason: pullRes };
      var pushRes = await pushQueueInternal();
      if (pushRes.needFullPull) { full = true; continue; }
      if (pushRes.stop) return { stopped: true, reason: pushRes };
      if (metaDirty && !state.conflict) {
        var metaRes = await pushMetaInternal();
        if (metaRes.stop) return { stopped: true, reason: metaRes };
      }
      break;
    }
    return { stopped: false };
  }

  /* Guard de exclusión único para todas las operaciones de red de sync (P2.2):
     `syncPromise` es la promesa en vuelo y `syncPromiseKind` su tipo. Cualquier
     operación que llegue mientras haya otra espera y se re-ejecuta después, así
     nunca se solapan pull/push/meta/bootstrap/download. */
  function trackPromise(kind, promise) {
    syncPromise = promise;
    syncPromiseKind = kind;
    return promise.then(function (res) {
      if (syncPromise === promise) { syncPromise = null; syncPromiseKind = null; }
      return res;
    }, function (err) {
      if (syncPromise === promise) { syncPromise = null; syncPromiseKind = null; }
      throw err;
    });
  }

  function waitForSync(again) {
    if (!syncPromise) return null;
    return syncPromise.then(function () { return again(); }, function () { return again(); });
  }

  function syncNow(optsSync) {
    if (!hasToken()) {
      emit(true);
      return Promise.resolve(statusInfo());
    }
    if (syncPromise) {
      // Dos syncNow concurrentes comparten el mismo ciclo; si lo que está en
      // vuelo es otra operación (pull/push/meta/bootstrap/download), se espera
      // y recién entonces corre el ciclo completo.
      if (syncPromiseKind === 'sync') return syncPromise;
      return waitForSync(function () { return syncNow(optsSync); });
    }
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    syncingNow = true;
    netOffline = false;
    successThisCycle = false;
    emit();
    var run = (async function () {
      try {
        await runSyncCycle(optsSync && optsSync.full === true);
        if (successThisCycle && !hasRejectedQueue() && !metaDirty && !state.conflict && state.lastErrorCode !== 'unauthorized') {
          clearError();
          state.lastSyncAt = nowIso();
        }
      } catch (err) {
        // Cualquier fallo inesperado se refleja como estado, nunca rompe el libro.
        setError((err && err.code) || 'sync', err && err.message ? err.message : 'Error de sincronización.');
      } finally {
        syncingNow = false;
        persistQueue();
        persistDirty();
        persistState();
      }
      return emit(true);
    })();
    return trackPromise('sync', run);
  }

  function scheduleSync(delayMs) {
    if (!hasToken()) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    var wait = Number.isFinite(delayMs) ? delayMs : (Number.isFinite(opts.debounceMs) ? opts.debounceMs : 1000);
    debounceTimer = setTimeout(function () {
      debounceTimer = null;
      syncNow().catch(function () { /* estado ya persistido */ });
    }, wait);
  }

  // ==================== API pública: sync puntual ====================

  function exclusiveOp(kind, work) {
    if (syncPromise) {
      return waitForSync(function () { return exclusiveOp(kind, work); });
    }
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    syncingNow = true;
    netOffline = false;
    emit();
    var run = (async function () {
      try {
        return await work();
      } catch (err) {
        setError((err && err.code) || 'sync', err && err.message ? err.message : 'Error de sincronización.');
        return { stop: true, error: state.lastErrorCode, message: state.lastError };
      } finally {
        syncingNow = false;
        persistQueue(); persistDirty(); persistState();
      }
    })();
    return trackPromise(kind, run).then(function (res) {
      emit(true);
      return res;
    }, function (err) {
      emit(true);
      throw err;
    });
  }

  function pull() {
    return exclusiveOp('pull', function () { return pullInternal({}); });
  }

  function pushQueue() {
    return exclusiveOp('pushQueue', function () { return pushQueueInternal(); });
  }

  function pushMeta() {
    return exclusiveOp('pushMeta', function () { return pushMetaInternal(); });
  }

  // ==================== Bootstrap / descarga completa ====================

  function bootstrap() {
    if (!hasToken()) {
      return Promise.resolve({ ok: false, error: 'unconfigured', message: 'Pegá el token de sincronización antes de subir el libro.' });
    }
    if (syncPromise) {
      return syncPromise.then(function () { return bootstrap(); });
    }
    syncingNow = true;
    netOffline = false;
    successThisCycle = false;
    emit();
    var ledger = currentLedger();
    var payload = metaOf(ledger || {});
    var movements = ledger && Array.isArray(ledger.movements) ? clone(ledger.movements) : [];
    var body = { payload: payload, movements: movements };
    var chain = api('POST', '/ledger/bootstrap', body).then(function (res) {
      var b = res.body || {};
      if (res.status === 401 || b.error === 'unauthorized') {
        unauthorizedFrom(res, 'Token de sincronización inválido.');
        return { ok: false, error: 'unauthorized', message: state.lastError };
      }
      if (res.ok && b.ok === true) {
        queue = [];
        metaDirty = false;
        state.conflict = null;
        state.localDivergent = null;
        clearError();
        state.lastSeq = movements.length;
        state.lastHash = movements.length ? movements[movements.length - 1].hash : GENESIS;
        state.lastRev = typeof b.rev === 'number' ? b.rev : 1;
        state.remoteEmpty = false;
        state.lastSyncAt = nowIso();
        lastMetaJson = metaJson(ledger || {});
        persistQueue(); persistDirty(); persistState();
        return { ok: true, seq: typeof b.seq === 'number' ? b.seq : movements.length, rev: state.lastRev };
      }
      var code = b.error || ('http_' + res.status);
      var msg = b.message || ('No se pudo subir el libro (' + res.status + ').');
      if (code === 'already_initialized') {
        state.remoteEmpty = false;
        persistState();
        return { ok: false, error: code, message: msg, status: res.status };
      }
      setError(code, msg);
      persistState();
      return { ok: false, error: code, message: msg, status: res.status };
    }, function (err) {
      networkFailure(err);
      return { ok: false, error: 'network', message: state.lastError };
    }).then(function (result) {
      syncingNow = false;
      persistState();
      emit(true);
      return result;
    });
    return trackPromise('bootstrap', chain);
  }

  function downloadAll() {
    if (!hasToken()) {
      return Promise.resolve({ ok: false, error: 'unconfigured', message: 'Pegá el token de sincronización antes de traer el libro.' });
    }
    if (syncPromise) {
      return syncPromise.then(function () { return downloadAll(); });
    }
    syncingNow = true;
    netOffline = false;
    successThisCycle = false;
    emit();

    async function run() {
      try {
        var fetched = await fetchAllPages(0, 0);
        if (fetched.unauthorized) {
          unauthorizedFrom({ status: fetched.status, body: fetched.body });
          return { ok: false, error: 'unauthorized', message: state.lastError };
        }
        if (fetched.error) {
          setError(fetched.error, fetched.message);
          return { ok: false, error: fetched.error, message: fetched.message };
        }
        var movements = fetched.movements || [];
        var rev = fetched.rev || 0;
        var meta = fetched.meta;
        if (!rev && !movements.length) {
          setError('empty', 'La nube todavía no tiene libro para traer.');
          return { ok: false, error: 'empty', message: state.lastError };
        }
        if (!meta || !meta.payload || typeof meta.payload !== 'object') {
          setError('invalid_meta', 'La nube no devolvió la configuración del libro.');
          return { ok: false, error: 'invalid_meta', message: state.lastError };
        }
        if (movements.length) {
          if (movements[0].seq !== 1) {
            setError('invalid_chain', 'La cadena de la nube no empieza en seq 1.');
            return { ok: false, error: 'invalid_chain', message: state.lastError };
          }
          if (!validateChain(movements)) {
            setError('invalid_chain', 'La cadena de la nube no verifica.');
            return { ok: false, error: 'invalid_chain', message: state.lastError };
          }
        }
        var payload = meta.payload;
        var newLedger = {
          settings: clone(payload.settings || {}),
          accounts: clone(Array.isArray(payload.accounts) ? payload.accounts : []),
          periods: clone(payload.periods || {}),
          movements: clone(movements) || []
        };
        applyLedger(newLedger);
        queue = [];
        metaDirty = false;
        state.conflict = null;
        state.localDivergent = null;
        clearError();
        state.lastSeq = newLedger.movements.length;
        state.lastHash = newLedger.movements.length ? newLedger.movements[newLedger.movements.length - 1].hash : GENESIS;
        state.lastRev = typeof meta.rev === 'number' ? meta.rev : rev;
        state.remoteEmpty = false;
        state.lastSyncAt = nowIso();
        lastMetaJson = metaJson(newLedger);
        persistQueue(); persistDirty(); persistState();
        return { ok: true, movements: newLedger.movements.length, rev: state.lastRev };
      } catch (err) {
        setError((err && err.code) || 'sync', err && err.message ? err.message : 'Error al traer el libro.');
        return { ok: false, error: state.lastErrorCode, message: state.lastError };
      }
    }

    var chain = run().then(function (result) {
      syncingNow = false;
      persistQueue(); persistDirty(); persistState();
      emit(true);
      return result;
    });
    return trackPromise('download', chain);
  }

  // ==================== Resolución de conflicto de meta ====================

  /* P2 residual: igual que discardPending, si hay un ciclo en vuelo espera a
     que asiente antes de leer `state.conflict`/reconstruir el libro local. */
  function resolveConflictAdoptRemote() {
    if (syncPromise) {
      return waitForSync(function () { return resolveConflictAdoptRemote(); });
    }
    return resolveConflictAdoptRemoteInternal();
  }

  function resolveConflictAdoptRemoteInternal() {
    var conflict = state.conflict;
    if (!conflict || !conflict.payload || typeof conflict.payload !== 'object') {
      return Promise.resolve({ ok: false, error: 'no_conflict', message: 'No hay conflicto de configuración para resolver.' });
    }
    var ledger = currentLedger();
    var meta = conflict.payload;
    var baseState = {
      settings: clone(meta.settings || {}),
      accounts: clone(Array.isArray(meta.accounts) ? meta.accounts : []),
      periods: clone(meta.periods || {}),
      movements: ledger && Array.isArray(ledger.movements) ? clone(ledger.movements.slice(0, state.lastSeq || 0)) : []
    };
    var built = rebuildPending(baseState, queue);
    var rebuiltLedger = {
      settings: built.state.settings,
      accounts: built.state.accounts,
      periods: built.state.periods,
      movements: built.state.movements
    };
    applyLedger(rebuiltLedger);
    queue = built.items.concat(queue.slice(built.items.length));
    if (built.blocked) {
      setError(built.blockedCode || 'local_apply', built.blockedMessage || 'No se pudo aplicar un movimiento pendiente.');
      persistQueue(); persistState(); emit(true);
      return Promise.resolve({ ok: false, error: state.lastErrorCode, message: state.lastError });
    }
    state.conflict = null;
    if (typeof conflict.rev === 'number') state.lastRev = conflict.rev;
    metaDirty = false;
    clearError();
    lastMetaJson = metaJson(rebuiltLedger);
    state.lastSyncAt = nowIso();
    persistQueue(); persistDirty(); persistState();
    emit(true);
    return Promise.resolve({ ok: true, rev: state.lastRev });
  }

  function resolveConflictOverwriteLocal() {
    var conflict = state.conflict;
    if (!conflict || typeof conflict.rev !== 'number') {
      return Promise.resolve({ ok: false, error: 'no_conflict', message: 'No hay conflicto de configuración para resolver.' });
    }
    var ledger = currentLedger();
    if (!ledger) return Promise.resolve({ ok: false, error: 'no_ledger', message: 'No hay libro cargado.' });
    metaDirty = true;
    persistDirty();
    return pushMetaWithBase(conflict.rev);
  }

  /* P2-1: la sobrescritura de meta pasa por el mismo mutex que syncNow/pull/
     pushMeta (exclusiveOp) para no pisar un ciclo en vuelo. */
  function pushMetaWithBase(baseRev) {
    return exclusiveOp('pushMeta', function () { return pushMetaWithBaseInternal(baseRev); });
  }

  async function pushMetaWithBaseInternal(baseRev) {
    if (!hasToken()) return { ok: false, error: 'unconfigured', message: 'Sin token de sincronización.' };
    if (state.localDivergent) {
      return { ok: false, error: 'local_divergent', message: 'No se publica la configuración mientras el libro local no coincide con el de la nube.' };
    }
    var ledger = currentLedger();
    var payload = metaOf(ledger || {});
    try {
      var res = await api('PUT', '/ledger/meta', { baseRev: baseRev, payload: payload });
      var body = res.body || {};
      if (res.status === 401 || body.error === 'unauthorized') {
        unauthorizedFrom(res, 'Token de sincronización inválido.');
        return { ok: false, error: 'unauthorized', message: state.lastError };
      }
      if (res.ok && body.ok === true) {
        state.lastRev = typeof body.rev === 'number' ? body.rev : baseRev + 1;
        metaDirty = false;
        state.conflict = null;
        if (!hasRejectedQueue()) clearError();
        lastMetaJson = metaJson(ledger || {});
        persistDirty(); persistState();
        return { ok: true, rev: state.lastRev };
      }
      if (res.status === 409 || body.error === 'rev_conflict') {
        var current = body.current && typeof body.current === 'object' ? body.current : null;
        state.conflict = {
          rev: current && typeof current.rev === 'number' ? current.rev : null,
          payload: current ? current.payload || null : null
        };
        setError('rev_conflict', body.message || 'La configuración cambió en otro dispositivo.');
        persistState();
        return { ok: false, error: 'rev_conflict', message: state.lastError, conflict: state.conflict };
      }
      var code = body.error || ('http_' + res.status);
      var msg = body.message || ('No se pudo guardar la configuración en la nube (' + res.status + ').');
      setError(code, msg);
      persistState();
      return { ok: false, error: code, message: msg };
    } catch (err) {
      networkFailure(err);
      return { ok: false, error: 'network', message: state.lastError };
    }
  }

  // ==================== Token / URL hash ====================

  function setToken(token) {
    var t = typeof token === 'string' ? token.trim() : '';
    if (!t) { clearToken(); return; }
    try { store().setItem(KEYS.token, t); } catch (e) { /* sin storage */ }
    if (state.lastErrorCode === 'unauthorized') clearError();
    lastMetaJson = currentLedger() ? metaJson(currentLedger()) : null;
    persistState();
    emit(true);
    if (hasToken()) scheduleSync(null);
  }

  function clearToken() {
    removeKey(KEYS.token);
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    clearError();
    state.conflict = null;
    state.localDivergent = null;
    persistState();
    emit(true);
  }

  function consumeHashToken() {
    var loc = root.location;
    if (!loc || typeof loc.hash !== 'string' || loc.hash.indexOf('sync=') < 0) return null;
    var hash = loc.hash.replace(/^#/, '');
    var parts = hash.split('&');
    var token = null;
    var rest = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p.indexOf('sync=') === 0) {
        try { token = decodeURIComponent(p.slice(5)); } catch (e) { token = p.slice(5); }
      } else if (p) rest.push(p);
    }
    if (!token) return null;
    setToken(token);
    var newHash = rest.length ? '#' + rest.join('&') : '';
    try {
      if (root.history && typeof root.history.replaceState === 'function') {
        var base = (loc.pathname || '') + (loc.search || '');
        root.history.replaceState(null, '', base + newHash);
      }
    } catch (e) { /* history bloqueado: el token igual quedó guardado */ }
    return token;
  }

  // ==================== Reset local (reiniciar libro) ====================

  /* Limpia cola/estado/meta_dirty de este dispositivo SIN borrar el token. La
     nube conserva su copia: esto solo deja de sincronizar el libro local viejo. */
  function resetLocal() {
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    queue = [];
    metaDirty = false;
    state.lastSeq = 0;
    state.lastHash = GENESIS;
    state.lastRev = 0;
    state.lastSyncAt = null;
    state.lastError = null;
    state.lastErrorCode = null;
    state.conflict = null;
    state.localDivergent = null;
    state.remoteEmpty = null;
    netOffline = false;
    lastMetaJson = null;
    removeKey(KEYS.state);
    removeKey(KEYS.queue);
    removeKey(KEYS.dirty);
    emit(true);
  }

  // ==================== Eventos del navegador ====================

  function attachEvents() {
    if (eventsAttached) return;
    eventsAttached = true;
    try {
      if (root.document && typeof root.document.addEventListener === 'function') {
        root.document.addEventListener('visibilitychange', function () {
          if (root.document.visibilityState === 'visible' && hasToken()) scheduleSync(null);
        });
      }
      if (typeof root.addEventListener === 'function') {
        root.addEventListener('online', function () { if (hasToken()) scheduleSync(0); });
      }
    } catch (e) { /* sin eventos */ }
  }

  // ==================== Init ====================

  function init(config) {
    opts = config || {};
    engine = opts.engine || (root && root.CTEngine) || null;
    if (opts.retryBaseMs) retryBaseMs = opts.retryBaseMs;
    if (opts.retryMaxMs) retryMaxMs = opts.retryMaxMs;
    loadPersisted();
    installWrappers();
    lastMetaJson = currentLedger() ? metaJson(currentLedger()) : null;
    consumeHashToken();
    if (!hasToken()) {
      clearError();
      state.conflict = null;
    }
    attachEvents();
    emit(true);
    if (hasToken()) scheduleSync(null);
    return statusInfo();
  }

  // ==================== Captura suspendida (migraciones atómicas) ====================

  /* `suspendCapture`/`resumeCapture` permiten a app.js envolver una operación
     atómica (p. ej. migrarLegacy sobre un clon) sin que los `appendMovement`
     intermedios queden encolados si la operación falla a mitad. Si publica OK,
     `captureMovements(clon, nuevos)` encola al final los movimientos nuevos. */
  function suspendCapture() { internalDepth++; }
  function resumeCapture() { if (internalDepth > 0) internalDepth--; }
  function captureMovements(stateArg, movements) {
    if (!hasToken() || !Array.isArray(movements)) return 0;
    var n = 0;
    for (var i = 0; i < movements.length; i++) {
      try { captureMovement(stateArg, movements[i]); n++; } catch (e) { /* nunca rompe */ }
    }
    return n;
  }

  // ==================== Espera de ciclo en vuelo (reinicio local) ====================

  /* Promesa que resuelve cuando no queda ninguna operación de sync en vuelo.
     app.js la usa en reiniciarLibro para no barrer claves mientras un
     applyLedger/save en vuelo pueda re-persistir el libro viejo. */
  function settle() {
    if (!syncPromise) return Promise.resolve();
    return syncPromise.then(function () { return settle(); }, function () { return settle(); });
  }

  function isBusy() { return !!syncPromise; }

  // ==================== Superficie de inspección (tests) ====================

  function peekQueue() { return clone(queue) || []; }
  function peekState() { return clone(state) || {}; }

  return {
    SYNC_URL: SYNC_URL,
    KEYS: KEYS,
    STATUSES: STATUSES,
    init: init,
    status: statusInfo,
    syncNow: syncNow,
    pull: pull,
    pushQueue: pushQueue,
    pushMeta: pushMeta,
    bootstrap: bootstrap,
    downloadAll: downloadAll,
    resolveConflictAdoptRemote: resolveConflictAdoptRemote,
    resolveConflictOverwriteLocal: resolveConflictOverwriteLocal,
    setToken: setToken,
    clearToken: clearToken,
    getToken: getToken,
    hasToken: hasToken,
    resetLocal: resetLocal,
    discardPending: discardPending,
    suspendCapture: suspendCapture,
    resumeCapture: resumeCapture,
    captureMovements: captureMovements,
    consumeHashToken: consumeHashToken,
    settle: settle,
    isBusy: isBusy,
    peekQueue: peekQueue,
    peekState: peekState,
    metaDirty: function () { return metaDirty === true; }
  };
});
