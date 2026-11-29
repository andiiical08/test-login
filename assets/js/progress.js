/*
 * Halaman Check Progress (vanilla JS, tanpa dependensi).
 *
 * Alur: login (ID + nama) -> server mengembalikan token sesi acak -> token disimpan di
 * sessionStorage (hilang saat tab ditutup) -> pembaruan berkala memakai token saja.
 * Semua teks dari server dirender dengan textContent, tidak pernah lewat innerHTML.
 */
(function () {
  "use strict";

  var cfg = window.RAESSA_PROGRESS || {};
  var API_URL = typeof cfg.apiUrl === "string" ? cfg.apiUrl.trim() : "";
  var POLL_MS = Math.max(10000, Number(cfg.pollIntervalMs) || 30000);
  var TIMEOUT_MS = Math.max(5000, Number(cfg.requestTimeoutMs) || 20000);
  var STORE_KEY = "raessa.progress.token";
  var SVG_NS = "http://www.w3.org/2000/svg";

  function $(id) { return document.getElementById(id); }

  var el = {
    login: $("view-login"), loading: $("view-loading"), dash: $("view-dash"),
    form: $("login-form"), name: $("f-name"), id: $("f-id"), submit: $("login-submit"),
    status: $("login-status"),
    title: $("dash-title"), eyebrow: $("dash-eyebrow"), meta: $("dash-meta"),
    banner: $("dash-banner"), overall: $("dash-overall"), cats: $("dash-cats"),
    updated: $("dash-updated"), refresh: $("refresh-btn"), logout: $("logout-btn"),
    live: $("live-region")
  };
  if (!el.form || !el.dash) return;

  var state = {
    token: null, data: null, sig: "", inflight: false, loggingIn: false,
    timer: null, failures: 0, lastChecked: 0, rendered: false, open: {}
  };
  var numFmt = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 });

  /* ------------------------------------------------------------ */
  /* Penyimpanan sesi (sessionStorage, dibungkus try/catch)         */
  /* ------------------------------------------------------------ */
  function loadToken() {
    try { return window.sessionStorage.getItem(STORE_KEY); } catch (e) { return null; }
  }
  function saveToken(t) {
    try { window.sessionStorage.setItem(STORE_KEY, t); } catch (e) { /* abaikan */ }
  }
  function clearToken() {
    try { window.sessionStorage.removeItem(STORE_KEY); } catch (e) { /* abaikan */ }
  }

  /* ------------------------------------------------------------ */
  /* Permintaan ke server                                           */
  /* ------------------------------------------------------------ */
  // POST dengan Content-Type text/plain = "simple request": tidak memicu preflight CORS,
  // yang tidak didukung Apps Script. Kredensial tidak pernah masuk URL.
  function api(body) {
    if (!API_URL) return Promise.reject({ kind: "config" });
    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var timer;
    var request = new Promise(function (resolve, reject) {
      timer = window.setTimeout(function () {
        if (ctrl) ctrl.abort();
        reject({ kind: "timeout" });
      }, TIMEOUT_MS);
      fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(body),
        redirect: "follow",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (res) { return res.text(); })
        .then(function (text) {
          var json;
          try { json = JSON.parse(text); } catch (e) { reject({ kind: "invalid" }); return; }
          if (!json || typeof json !== "object" || typeof json.ok !== "boolean") { reject({ kind: "invalid" }); return; }
          resolve(json);
        })
        .catch(function () { reject({ kind: "network" }); });
    });
    return request.then(
      function (v) { window.clearTimeout(timer); return v; },
      function (e) { window.clearTimeout(timer); throw e; }
    );
  }

  function errorText(e) {
    var kind = e && e.kind;
    if (kind === "config") return "Layanan progress belum terhubung. Silakan hubungi Raessa.";
    if (kind === "timeout") return "Server terlalu lama merespons. Periksa koneksi Anda, lalu coba lagi.";
    if (kind === "invalid") return "Server memberi respons yang tidak dapat dibaca. Coba lagi beberapa saat.";
    return "Tidak dapat terhubung ke server. Periksa koneksi Anda, lalu coba lagi.";
  }

  function serverText(res) {
    if (res.code === "LOCKED") {
      var mins = Math.max(1, Math.ceil((Number(res.retry_after_sec) || 900) / 60));
      return "Terlalu banyak percobaan masuk. Coba lagi dalam sekitar " + mins + " menit.";
    }
    return typeof res.message === "string" && res.message && res.message.length < 300
      ? res.message : "Terjadi gangguan pada server. Coba lagi beberapa saat.";
  }

  /* ------------------------------------------------------------ */
  /* Validasi form                                                  */
  /* ------------------------------------------------------------ */
  function normId(v) { return String(v).toUpperCase().replace(/[^A-Z0-9]/g, ""); }
  function validId(v) { return /^RSA[A-Z0-9]{8}$/.test(normId(v)); }
  function formatId(v) {
    var n = normId(v);
    return validId(v) ? "RSA-" + n.slice(3, 7) + "-" + n.slice(7) : v;
  }
  function validName(v) {
    var s = String(v).trim();
    if (s.length > 120) return false;
    if (s.indexOf("@") !== -1) return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
    return s.length >= 3;
  }

  var fields = {
    name: { input: el.name, valid: validName, ok: "Format nama atau e-mail sesuai.", bad: "Isi nama lengkap (minimal 3 huruf) atau alamat e-mail yang valid.", touched: false },
    id: { input: el.id, valid: validId, ok: "Format ID sesuai.", bad: "Format ID belum sesuai. Contoh: RSA-XXXX-XXXX.", touched: false }
  };
  Object.keys(fields).forEach(function (key) {
    var f = fields[key];
    f.wrap = f.input.closest(".pg-field");
    f.hint = f.wrap.querySelector(".pg-hint");
    f.text = f.hint.querySelector(".pg-hint-text");
    f.idle = f.text.textContent;
  });

  function setHint(key, stateName, text) {
    var f = fields[key];
    f.hint.setAttribute("data-state", stateName);
    f.text.textContent = text;
    f.wrap.classList.toggle("is-invalid", stateName === "invalid");
    if (stateName === "invalid") f.input.setAttribute("aria-invalid", "true");
    else f.input.removeAttribute("aria-invalid");
  }

  function checkField(key, showInvalid) {
    var f = fields[key];
    var value = f.input.value;
    if (value.trim() === "") {
      if (showInvalid) setHint(key, "invalid", f.bad); else setHint(key, "idle", f.idle);
      return false;
    }
    if (f.valid(value)) { setHint(key, "valid", f.ok); return true; }
    if (showInvalid) setHint(key, "invalid", f.bad); else setHint(key, "idle", f.idle);
    return false;
  }

  Object.keys(fields).forEach(function (key) {
    var f = fields[key];
    f.input.addEventListener("input", function () { checkField(key, f.touched); });
    f.input.addEventListener("blur", function () {
      f.touched = f.input.value.trim() !== "";
      if (key === "id") f.input.value = formatId(f.input.value.trim());
      checkField(key, f.touched);
    });
  });

  function showStatus(message, info) {
    el.status.textContent = message;
    el.status.classList.toggle("is-info", !!info);
    el.status.hidden = !message;
  }

  function resetForm() {
    el.form.reset();
    Object.keys(fields).forEach(function (key) { fields[key].touched = false; setHint(key, "idle", fields[key].idle); });
  }

  /* ------------------------------------------------------------ */
  /* Tampilan                                                       */
  /* ------------------------------------------------------------ */
  function showView(name) {
    el.login.hidden = name !== "login";
    el.loading.hidden = name !== "loading";
    el.dash.hidden = name !== "dash";
  }

  function announce(message) {
    el.live.textContent = "";
    window.setTimeout(function () { el.live.textContent = message; }, 50);
  }

  function tzLabel(tz) { return { "Asia/Makassar": "WITA", "Asia/Jakarta": "WIB", "Asia/Jayapura": "WIT" }[tz] || ""; }
  function fmtDate(ms, tz, opts) {
    try { return new Intl.DateTimeFormat("id-ID", Object.assign({ timeZone: tz }, opts)).format(new Date(ms)); }
    catch (e) { return new Intl.DateTimeFormat("id-ID", opts).format(new Date(ms)); }
  }
  function fmtStamp(ms, tz) {
    var label = tzLabel(tz);
    return fmtDate(ms, tz, { day: "numeric", month: "long", year: "numeric" }) + " pukul " +
      fmtDate(ms, tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) + (label ? " " + label : "");
  }
  function fmtShort(ms, tz) {
    return fmtDate(ms, tz, { day: "numeric", month: "short", year: "numeric" }) + ", " +
      fmtDate(ms, tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  }
  function pct(n) { return numFmt.format(Number(n) || 0); }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function statusIcon(status) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "pg-task-ico");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    function add(tagName, attrs) {
      var n = document.createElementNS(SVG_NS, tagName);
      Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
      svg.appendChild(n);
    }
    if (status === "Selesai") {
      add("circle", { cx: 12, cy: 12, r: 9, fill: "currentColor" });
      add("path", { d: "M7.8 12.4l2.9 2.9 5.5-6", stroke: "#fff", "stroke-width": 2 });
    } else if (status === "Dalam proses") {
      add("circle", { cx: 12, cy: 12, r: 9 });
      add("path", { d: "M12 3a9 9 0 0 1 0 18z", fill: "currentColor", stroke: "none" });
    } else {
      add("circle", { cx: 12, cy: 12, r: 9 });
    }
    return svg;
  }

  function statusSignature(data) {
    var copy = {};
    Object.keys(data).forEach(function (k) { if (k !== "server_time") copy[k] = data[k]; });
    return JSON.stringify(copy);
  }

  function todayInTz(tz) {
    try {
      var p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      return p;
    } catch (e) { return new Date().toISOString().slice(0, 10); }
  }
  function dayNumber(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : NaN;
  }

  function renderHeader(data) {
    var c = data.client || {};
    el.title.textContent = c.display_name || "Acara Anda";
    var map = { ON_GOING: "Progress acara sedang berjalan", COMPLETED: "Progress acara telah selesai", CANCELLED: "Acara dibatalkan" };
    el.eyebrow.textContent = map[c.project_status] || "Progress acara";

    el.meta.textContent = "";
    if (c.event_date) {
      var n = dayNumber(c.event_date);
      if (!isNaN(n)) {
        var li = make("li");
        li.appendChild(make("strong", "", new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(n * 86400000))));
        el.meta.appendChild(li);
        if (c.project_status !== "COMPLETED") {
          var diff = n - dayNumber(todayInTz(data.tz));
          var text = diff > 0 ? diff + " hari lagi" : diff === 0 ? "Acara berlangsung hari ini" : "Tanggal acara telah lewat";
          el.meta.appendChild(make("li", "", text));
        }
      }
    }
    if (c.event_location) el.meta.appendChild(make("li", "", c.event_location));
    el.meta.hidden = !el.meta.firstChild;
  }

  function renderOverall(data, animate) {
    var cats = data.categories || [];
    el.overall.textContent = "";

    var left = make("div");
    var big = make("p", "pg-big", pct(data.overall && data.overall.percent));
    big.appendChild(make("small", "", "%"));
    left.appendChild(big);
    left.appendChild(make("p", "pg-big-label", cats.length ? "persiapan selesai" : "Belum ada pekerjaan yang dicatat"));
    el.overall.appendChild(left);

    if (!cats.length) return;
    var totalWeight = cats.reduce(function (s, c) { return s + (Number(c.weight) || 0); }, 0);
    var bar = make("div", "pg-bar");
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "Progress per kategori pekerjaan");
    cats.forEach(function (c, i) {
      var seg = make("a", "pg-seg");
      seg.href = "#kat-" + i;
      var w = totalWeight > 0 ? Number(c.weight) || 0 : 1;
      seg.style.flexGrow = String(Math.max(w, 0.0001));
      seg.style.setProperty("--i", String(i));
      seg.setAttribute("aria-label", c.name + ": " + pct(c.percent) + " persen selesai, bobot " + pct(c.weight) + " persen");
      var track = make("span", "pg-seg-track");
      var fill = make("span", "pg-seg-fill");
      fill.style.setProperty("--p", String(Math.max(0, Math.min(100, Number(c.percent) || 0)) / 100));
      track.appendChild(fill);
      seg.appendChild(track);
      seg.appendChild(make("span", "pg-seg-name", c.name));
      seg.appendChild(make("span", "pg-seg-pct", pct(c.percent) + "%"));
      seg.addEventListener("click", function () {
        var d = $("kat-" + i);
        if (d) { d.open = true; state.open[c.name] = true; }
      });
      bar.appendChild(seg);
    });
    el.overall.appendChild(bar);

    if (animate) {
      bar.classList.add("is-start");
      window.requestAnimationFrame(function () {
        window.requestAnimationFrame(function () {
          bar.classList.add("is-animating");
          bar.classList.remove("is-start");
        });
      });
    }
  }

  function renderCategories(data) {
    var focusId = document.activeElement && document.activeElement.id ? document.activeElement.id : "";
    el.cats.textContent = "";
    var cats = data.categories || [];
    if (!cats.length) {
      el.cats.appendChild(make("p", "pg-empty", "Tim Raessa belum mencatat tahapan pekerjaan untuk acara Anda. Daftar akan muncul di sini setelah tahapan ditambahkan."));
      return;
    }
    cats.forEach(function (c, i) {
      var det = make("details", "pg-cat");
      det.id = "kat-" + i;
      det.open = c.name in state.open ? state.open[c.name] : (Number(c.percent) < 100);
      det.addEventListener("toggle", function () { state.open[c.name] = det.open; });

      var sum = make("summary");
      sum.id = "kat-sum-" + i;
      sum.style.setProperty("--pct", Math.max(0, Math.min(100, Number(c.percent) || 0)) + "%");
      sum.appendChild(make("h2", "", c.name));
      var meta = make("span", "pg-cat-sum");
      meta.appendChild(make("strong", "", pct(c.percent) + "%"));
      meta.appendChild(document.createTextNode(" selesai, bobot " + pct(c.weight) + "%"));
      meta.appendChild(make("span", "pg-cat-toggle"));
      sum.appendChild(meta);
      det.appendChild(sum);

      var list = make("ul", "pg-tasks");
      (c.tasks || []).forEach(function (t) {
        var li = make("li", "pg-task");
        li.setAttribute("data-status", t.status);
        li.appendChild(statusIcon(t.status));

        var body = make("div");
        body.appendChild(make("p", "pg-task-name", t.name));
        if (t.description) body.appendChild(make("p", "pg-task-desc", t.description));
        if (t.note) {
          var note = make("p", "pg-task-note");
          note.appendChild(make("b", "", "Catatan tim: "));
          note.appendChild(document.createTextNode(t.note));
          body.appendChild(note);
        }
        if (t.updated_at) {
          var time = make("p", "pg-task-time", "Diubah " + fmtShort(t.updated_at, data.tz));
          body.appendChild(time);
        }
        li.appendChild(body);

        var st = make("div", "pg-task-state");
        var chip = make("span", "pg-chip", t.status);
        chip.setAttribute("data-s", t.status);
        st.appendChild(chip);
        if (t.status === "Dalam proses") {
          st.appendChild(make("span", "pg-task-pct", pct(t.percent) + "%"));
          var meter = make("span", "pg-task-meter");
          var bar = make("i");
          bar.style.width = Math.max(0, Math.min(100, Number(t.percent) || 0)) + "%";
          meter.appendChild(bar);
          st.appendChild(meter);
        }
        li.appendChild(st);
        list.appendChild(li);
      });
      det.appendChild(list);
      el.cats.appendChild(det);
    });
    if (focusId) { var again = $(focusId); if (again) again.focus(); }
  }

  function renderStamp() {
    if (!state.data) return;
    var d = state.data, tz = d.tz;
    var parts = [];
    if (d.last_updated) parts.push("Terakhir diubah tim: " + fmtStamp(d.last_updated, tz) + ".");
    parts.push("Dicek otomatis tiap " + Math.round(POLL_MS / 1000) + " detik" +
      (state.lastChecked ? ", terakhir " + fmtDate(state.lastChecked, tz, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }) : "") + ".");
    el.updated.textContent = parts.join(" ");
  }

  function applyData(data) {
    var sig = statusSignature(data);
    var previous = state.data;
    state.data = data;
    state.lastChecked = Date.now();
    if (sig !== state.sig) {
      state.sig = sig;
      renderHeader(data);
      renderOverall(data, !state.rendered);
      renderCategories(data);
      state.rendered = true;
      if (previous && previous.overall && data.overall && previous.overall.percent !== data.overall.percent) {
        announce("Progress diperbarui: " + pct(data.overall.percent) + " persen selesai.");
      }
    }
    renderStamp();
  }

  function showBanner(message) { el.banner.textContent = message; el.banner.hidden = !message; }

  /* ------------------------------------------------------------ */
  /* Pembaruan berkala                                              */
  /* ------------------------------------------------------------ */
  function nextDelay() {
    return state.failures ? Math.min(POLL_MS * Math.pow(2, state.failures), 300000) : POLL_MS;
  }
  function schedule(ms) {
    window.clearTimeout(state.timer);
    state.timer = window.setTimeout(tick, ms);
  }
  function stopPolling() { window.clearTimeout(state.timer); state.timer = null; }

  function tick() {
    if (!state.token) return;
    if (document.hidden) return;          // dilanjutkan oleh visibilitychange
    refresh(false);
  }

  function refresh(manual) {
    if (state.inflight || !state.token) return Promise.resolve();
    state.inflight = true;
    if (manual) { el.refresh.disabled = true; el.refresh.setAttribute("aria-busy", "true"); }
    var sent = state.token;
    return api({ action: "progress", token: sent }).then(function (res) {
      if (sent !== state.token) return;   // sudah keluar saat menunggu
      if (res.ok && res.data) {
        state.failures = 0;
        showBanner("");
        applyData(res.data);
        if (manual) announce("Data diperbarui.");
      } else if (res.code === "SESSION_EXPIRED") {
        endSession("Sesi Anda telah berakhir. Silakan masuk kembali.");
      } else {
        failed(serverText(res));
      }
    }).catch(function (e) {
      if (sent === state.token) failed(errorText(e));
    }).then(function () {
      state.inflight = false;
      el.refresh.disabled = false;
      el.refresh.removeAttribute("aria-busy");
      if (state.token && !document.hidden) schedule(nextDelay());
    });
  }

  function failed(reason) {
    state.failures += 1;
    var when = state.lastChecked ? " Data di bawah adalah data terakhir yang berhasil dimuat (" + fmtShort(state.lastChecked, state.data && state.data.tz) + ")." : "";
    showBanner("Pembaruan gagal. " + reason + when + " Mencoba lagi otomatis.");
  }

  document.addEventListener("visibilitychange", function () {
    if (!state.token || document.hidden) return;
    if (Date.now() - state.lastChecked >= POLL_MS) refresh(false); else schedule(POLL_MS - (Date.now() - state.lastChecked));
  });
  window.addEventListener("online", function () { if (state.token) refresh(false); });
  el.refresh.addEventListener("click", function () { refresh(true); });

  /* ------------------------------------------------------------ */
  /* Masuk dan keluar                                               */
  /* ------------------------------------------------------------ */
  function enterDashboard() {
    showView("dash");
    state.failures = 0;
    showBanner("");
    el.title.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    schedule(POLL_MS);
  }

  function endSession(message) {
    stopPolling();
    clearToken();
    state.token = null; state.data = null; state.sig = ""; state.rendered = false; state.open = {};
    state.failures = 0; state.inflight = false;
    el.cats.textContent = ""; el.overall.textContent = ""; el.meta.textContent = ""; el.title.textContent = "";
    showBanner("");
    resetForm();
    showStatus(message || "", true);
    showView("login");
    el.name.focus();
  }

  el.form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (state.loggingIn) return;
    showStatus("", false);
    var nameOk = checkField("name", true);
    fields.name.touched = true; fields.id.touched = true;
    el.id.value = formatId(el.id.value.trim());
    var idOk = checkField("id", true);
    if (!nameOk || !idOk) { (nameOk ? el.id : el.name).focus(); return; }

    state.loggingIn = true;
    el.submit.disabled = true;
    el.submit.setAttribute("aria-busy", "true");
    el.submit.textContent = "Memeriksa…";

    api({ action: "login", id: normId(el.id.value), name: el.name.value.trim() }).then(function (res) {
      if (res.ok && res.token && res.data) {
        state.token = String(res.token);
        saveToken(state.token);
        setHint("name", "verified", "Nama client terverifikasi.");
        setHint("id", "verified", "ID client terverifikasi.");
        state.sig = ""; state.rendered = false; state.open = {};
        applyData(res.data);
        resetForm();
        enterDashboard();
      } else {
        showStatus(serverText(res), false);
      }
    }).catch(function (err) {
      showStatus(errorText(err), false);
    }).then(function () {
      state.loggingIn = false;
      el.submit.disabled = false;
      el.submit.removeAttribute("aria-busy");
      el.submit.textContent = "Check Progress";
    });
  });

  el.logout.addEventListener("click", function () {
    var token = state.token;
    if (token) api({ action: "logout", token: token }).catch(function () { /* abaikan */ });
    endSession("");
    announce("Anda telah keluar.");
  });

  /* ------------------------------------------------------------ */
  /* Pemulihan sesi saat halaman dibuka / dimuat ulang              */
  /* ------------------------------------------------------------ */
  var saved = loadToken();
  if (saved && API_URL) {
    state.token = saved;
    showView("loading");
    api({ action: "progress", token: saved }).then(function (res) {
      if (res.ok && res.data) {
        applyData(res.data);
        enterDashboard();
      } else {
        if (res.code === "SESSION_EXPIRED") { clearToken(); state.token = null; showStatus("Sesi Anda telah berakhir. Silakan masuk kembali.", true); }
        else { state.token = null; showStatus(serverText(res), false); }
        showView("login");
      }
    }).catch(function (e) {
      state.token = null;
      showStatus(errorText(e), false);
      showView("login");
    });
  } else {
    if (saved) clearToken();
    showView("login");
  }
})();
