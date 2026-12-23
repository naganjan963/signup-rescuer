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
 * It sends exactly three things: the user ID, the step name and the time.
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

  function init(options) {
    if (!options || !options.url || !options.anonKey || !options.writeKey) throw new Error("Rescuer.init needs url, anonKey and writeKey");
    cfg = { url: String(options.url).replace(/\/+$/, ""), anonKey: options.anonKey, writeKey: options.writeKey };
  }

  // Returns a Promise that resolves to { ok: true } or { ok: false, error: "..." }. It never throws.
  function track(userId, step) {
    if (!cfg) return Promise.resolve({ ok: false, error: "call Rescuer.init first" });
    var problem = badId(userId);
    if (problem) return Promise.resolve({ ok: false, error: problem });
    userId = String(userId);              // a numeric internal ID such as 48213 is fine
    if (typeof step !== "string" || !step) return Promise.resolve({ ok: false, error: "step name is required" });
    var body = JSON.stringify({ write_key: cfg.writeKey, user_id: userId, step: step, sent_at: new Date().toISOString() });
    return fetch(cfg.url + "/rest/v1/rpc/track_event", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: cfg.anonKey },   // public key only; no sign-in token
      body: body,
      keepalive: true            // still delivered if the user moves to the next page straight away
    }).then(function (r) {
      if (r.ok) return { ok: true };
      return r.json().then(function (j) { return { ok: false, error: j.message || ("HTTP " + r.status) }; },
                           function () { return { ok: false, error: "HTTP " + r.status }; });
    }, function () { return { ok: false, error: "network error" }; });
  }

  window.Rescuer = { init: init, track: track, newId: newId };
})();
