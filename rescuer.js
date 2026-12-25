/* Signup Rescuer tracking snippet.
 *
 * Add to your signup page:
 *   <script src="rescuer.js"></script>
 *   <script>
 *     Rescuer.init({ url: "https://YOUR-PROJECT.supabase.co", anonKey: "PUBLIC_ANON_KEY", writeKey: "pk_..." });
 *     // When a user finishes a step, send YOUR OWN internal user ID for them (the ID in your database):
 *     Rescuer.track(yourInternalUserId, "KYC selfie");
 *   </script>
 *
 * Use your own internal user ID, so:
 *   - the same customer has the same ID on every device (laptop, then phone), and
 *   - a stuck ID on the dashboard is one you can look up in your own system.
 * Never send a name, phone number, email or PAN. IDs are 1-64 letters, digits, - or _;
 * if yours are long numbers (10+ digits), add a prefix such as "cust_" so they can't be mistaken for phones.
 *
 * It sends exactly these things: the user ID, the step name, the time and a random event ID.
 * If sending fails, the event waits in this browser's storage (the same four things) and is sent again
 * later, with its original time, even after a reload; the server stores each event ID only once.
 * The public keys can only add events. They cannot read anything back.
 * Rescuer.newId() makes a random ID only if you have no internal ID yet; store it with the customer
 * and reuse it, or the same person on a second device will count as someone new.
 */
(function () {
  "use strict";
  var cfg = null;

  // Same rules as the database, checked here too so a mistake never leaves the browser.
  function badId(id) {
    if (typeof id === "number" && Number.isSafeInteger(id) && id >= 0) id = String(id);
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return "user ID must be 1-64 letters, digits, - or _ (no names, emails or spaces)";
    if (/^[0-9]{10,}$/.test(id)) return "user ID looks like a phone number; if your IDs are long numbers, add a prefix such as cust_";
    if (/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(id.toUpperCase())) return "user ID looks like a PAN; send your internal user ID instead";
    return "";
  }

  function newId() {
    var b = new Uint8Array(12);
    (window.crypto || window.msCrypto).getRandomValues(b);
    return "u_" + Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
  }

  // ---- Retries ----
  // Each event gets its own event_id. If sending fails (no network, server busy, the page closes), the event is kept
  // in this browser and sent again later, with its original time, even after a reload. The server stores an event_id
  // only once, so retries and several open tabs never count twice. Only the user ID, step, time and event_id are kept.
  var MAX_AGE_MS = 23 * 3600 * 1000;   // the server accepts times up to a day old
  var MAX_WAITING = 500;
  var inFlight = {}, timer = null, flushing = false, noEventIdSupport = false;

  function store() { try { return window.localStorage; } catch (e) { return null; } }
  function qKey() { return "rescuer_queue:" + cfg.writeKey; }
  function loadQ() {
    var ls = store(); if (!ls) return [];
    try { var q = JSON.parse(ls.getItem(qKey()) || "[]"); return Array.isArray(q) ? q : []; } catch (e) { return []; }
  }
  function saveQ(q) {
    var ls = store(); if (!ls) return;
    try { if (q.length) ls.setItem(qKey(), JSON.stringify(q)); else ls.removeItem(qKey()); } catch (e) {}
  }
  function fresh(e) { var t = Date.parse(e.sent_at); return t && Date.now() - t < MAX_AGE_MS; }
  function forget(eventId) { saveQ(loadQ().filter(function (e) { return e.event_id !== eventId; })); }
  function newEventId() {
    var b = new Uint8Array(12);
    (window.crypto || window.msCrypto).getRandomValues(b);
    return "e_" + Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
  }

  // Sends one event. Resolves to { ok } or { ok: false, retry, error }; retry is true only for problems that may pass.
  function post(e) {
    var body = { write_key: cfg.writeKey, user_id: e.user_id, step: e.step, sent_at: e.sent_at };
    if (!noEventIdSupport) body.event_id = e.event_id;
    return fetch(cfg.url + "/rest/v1/rpc/track_event", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: cfg.anonKey },   // public key only; no sign-in token
      body: JSON.stringify(body),
      keepalive: true            // still delivered if the user moves to the next page straight away
    }).then(function (r) {
      if (r.ok) return { ok: true };
      var retry = r.status === 408 || r.status === 429 || r.status >= 500;
      return r.json().then(function (j) { return j; }, function () { return {}; }).then(function (j) {
        // A database that doesn't know event_id yet: send without it (no duplicate protection there).
        if (r.status === 404 && !noEventIdSupport && /event_id/.test(j.message || "")) { noEventIdSupport = true; return post(e); }
        return { ok: false, retry: retry, error: j.message || ("HTTP " + r.status) };
      });
    }, function () { return { ok: false, retry: true, error: "network error" }; });
  }

  function later(tries) {
    if (timer) return;
    var wait = Math.min(60000, 2000 * Math.pow(2, Math.max(0, tries - 1)));   // 2 s, 4 s, 8 s ... up to a minute
    timer = setTimeout(function () { timer = null; flush(); }, wait);
  }

  // Sends every waiting event, oldest first. Stops at the first one that still can't be sent and tries again later.
  function flush() {
    if (!cfg || flushing) return Promise.resolve();
    flushing = true;
    var q = loadQ().filter(fresh);
    saveQ(q);
    var i = 0;
    function next() {
      while (i < q.length && inFlight[q[i].event_id]) i++;
      if (i >= q.length) { flushing = false; return Promise.resolve(); }
      var e = q[i++];
      inFlight[e.event_id] = true;
      return post(e).then(function (res) {
        delete inFlight[e.event_id];
        if (res.ok || !res.retry) { forget(e.event_id); return next(); }
        var cur = loadQ(), tries = 1;
        cur.forEach(function (x) { if (x.event_id === e.event_id) { x.tries = (x.tries || 0) + 1; tries = x.tries; } });
        saveQ(cur); flushing = false; later(tries);
      });
    }
    return next();
  }

  function init(options) {
    if (!options || !options.url || !options.anonKey || !options.writeKey) throw new Error("Rescuer.init needs url, anonKey and writeKey");
    cfg = { url: String(options.url).replace(/\/+$/, ""), anonKey: options.anonKey, writeKey: options.writeKey };
    setTimeout(flush, 300);                                 // anything left from an earlier visit
    if (window.addEventListener) window.addEventListener("online", function () { flush(); });
  }

  // Returns a Promise that resolves to { ok: true } or { ok: false, error: "..." } (with queued: true when the event
  // was kept to send again later). It never throws.
  function track(userId, step) {
    if (!cfg) return Promise.resolve({ ok: false, error: "call Rescuer.init first" });
    var problem = badId(userId);
    if (problem) return Promise.resolve({ ok: false, error: problem });
    userId = String(userId);              // a numeric internal ID such as 48213 is fine
    if (typeof step !== "string" || !step) return Promise.resolve({ ok: false, error: "step name is required" });
    var e = { event_id: newEventId(), user_id: userId, step: step, sent_at: new Date().toISOString(), tries: 0 };
    var q = loadQ().filter(fresh); q.push(e);
    saveQ(q.slice(-MAX_WAITING));         // kept before sending, so a page that closes mid-send still has it
    inFlight[e.event_id] = true;
    return post(e).then(function (res) {
      delete inFlight[e.event_id];
      if (res.ok || !res.retry) { forget(e.event_id); return res.ok ? { ok: true } : { ok: false, error: res.error }; }
      later(1);
      return { ok: false, queued: true, error: res.error + "; saved in this browser and will be sent again automatically" };
    });
  }

  window.Rescuer = { init: init, track: track, newId: newId };
})();
