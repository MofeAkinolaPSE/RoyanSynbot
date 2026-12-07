/**
 * Royan Hospital patient feedback relay - Google Apps Script web app (user, 6 Dec).
 *
 * Why: a feedback link sent to thousands of patients must never contain the hospital system's address. So patients
 * open the form HERE, on Google's servers, and their answers wait in a Google Sheet. The hospital system calls this
 * script (outbound only) every couple of minutes to send the current forms, collect new answers, and acknowledge
 * them - acknowledged answers are deleted from the Sheet, so they stay at Google for minutes, not months.
 *
 *   Patient phone ──► this web app (Google)  ◄── hospital system (sync, with the shared secret)
 *
 * Links look like  <web app URL>?t=<request>.<form>.<expiry day>.<signature>
 *   The signature is an HMAC made by the hospital system with RELAY_SECRET, so this script can check a link without
 *   asking anyone. A link holds no name, phone or MRN - the Sheet never holds anything that identifies a patient.
 *
 * Script Properties (Project Settings > Script properties) - never type these into the code:
 *   SHEET_ID      ID of the "Royan Patient Feedback (relay)" spreadsheet
 *   RELAY_SECRET  the same value as FEEDBACK_RELAY_SECRET in the hospital server's .env (at least 32 characters)
 *
 * Deploy: Deploy > New deployment > Web app > Execute as: Me > Who has access: Anyone.
 * Run setup() once from the editor. After changing this file: Manage deployments > Edit > Version: New version
 * (the URL stays the same).
 */

var FORMS = 'Forms', RESPONSES = 'Responses', OPENS = 'Opens', USED = 'Used', LOG = 'Log';
var HEADERS = {
  Forms: ['form_id', 'form_json', 'active', 'updated_at'],
  Responses: ['seq', 'received_at', 'request_id', 'form_id', 'token', 'answers_json'],
  Opens: ['seq', 'opened_at', 'request_id'],
  Used: ['request_id', 'used_at'],
  Log: ['logged_at', 'status', 'reason']
};
var TOKEN_RE = /^(\d{1,12})\.(\d{1,9})\.(\d{4,6})\.([A-Za-z0-9_-]{22})$/;
var VIEW_LIMIT = 900;       // form page loads per minute, all patients together
var SUBMIT_LIMIT = 300;     // answers per 10 minutes, all patients together
var MAX_ANSWERS = 20000;    // characters

function props_() { return PropertiesService.getScriptProperties(); }
function tz_() { return 'Africa/Lagos'; }
function now_() { return Utilities.formatDate(new Date(), tz_(), "yyyy-MM-dd'T'HH:mm:ssXXX"); }

function secret_() {
  var s = props_().getProperty('RELAY_SECRET') || '';
  if (s.length < 32) throw new Error('RELAY_SECRET script property is missing or too short');
  return s;
}

function sheet_(name) {
  var id = props_().getProperty('SHEET_ID');
  if (!id) throw new Error('SHEET_ID script property is not set');
  var ss = SpreadsheetApp.openById(id);
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(HEADERS[name]);
    sh.setFrozenRows(1);
  }
  return sh;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ── Links ─────────────────────────────────────────────────────────────────── */

function sign_(payload) {
  var mac = Utilities.computeHmacSha256Signature(payload, secret_(), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(mac).replace(/=+$/, '').slice(0, 22);
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Everything about a link: { ok, rid, fid, form } or { ok: false, code: invalid | expired | done | closed }. */
function check_(token) {
  var m = TOKEN_RE.exec(String(token || ''));
  if (!m) return { ok: false, code: 'invalid' };
  var payload = m[1] + '.' + m[2] + '.' + m[3];
  if (!safeEqual_(sign_(payload), m[4])) return { ok: false, code: 'invalid' };
  if (Math.floor(Date.now() / 86400000) > Number(m[3])) return { ok: false, code: 'expired' };
  var form = form_(m[2]);
  if (!form || !form.active) return { ok: false, code: 'closed' };
  if (used_(m[1])) return { ok: false, code: 'done' };
  return { ok: true, rid: m[1], fid: m[2], form: form };
}

function form_(fid) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('form_' + fid);
  if (hit) return JSON.parse(hit);
  var sh = sheet_(FORMS), last = sh.getLastRow();
  if (last < 2) return null;
  var rows = sh.getRange(2, 1, last - 1, 3).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]) === String(fid)) {
      var f = JSON.parse(rows[i][1]);
      f.active = rows[i][2] === true || rows[i][2] === 'TRUE' || rows[i][2] === 'true';
      cache.put('form_' + fid, JSON.stringify(f), 600);
      return f;
    }
  }
  return null;
}

function used_(rid) {
  var cache = CacheService.getScriptCache();
  if (cache.get('used_' + rid)) return true;
  var sh = sheet_(USED), last = sh.getLastRow();
  if (last < 2) return false;
  var hit = sh.getRange(2, 1, last - 1, 1).createTextFinder(String(rid)).matchEntireCell(true).findNext();
  if (hit) cache.put('used_' + rid, '1', 21600);
  return !!hit;
}

function bump_(key, limit, seconds) {
  var cache = CacheService.getScriptCache();
  var n = Number(cache.get(key) || 0);
  if (n >= limit) return false;
  cache.put(key, String(n + 1), seconds);
  return true;
}

function nextSeq_(name) {
  var p = props_();
  var n = Number(p.getProperty('SEQ_' + name) || 0) + 1;
  p.setProperty('SEQ_' + name, String(n));
  return n;
}

/* ── The patient's page ────────────────────────────────────────────────────── */

function doGet(e) {
  var token = (e && e.parameter && e.parameter.t) || '';
  var minute = Math.floor(Date.now() / 60000);
  var state, form = null;
  if (!bump_('views_' + minute, VIEW_LIMIT, 120)) {
    state = 'busy';
  } else {
    var v = check_(token);
    state = v.ok ? 'form' : v.code;
    if (v.ok) {
      form = { title: v.form.title, intro: v.form.intro || '', questions: v.form.questions };
      recordOpen_(v.rid);
    }
  }
  var t = HtmlService.createTemplateFromFile('Form');
  t.state = state;
  t.token = state === 'form' ? token : '';
  // Staff-written form text, embedded as JSON; "<" is escaped so it can never close the script tag.
  t.formJson = JSON.stringify(form).replace(/</g, '\\u003c');
  return t.evaluate()
    .setTitle('Royan Hospital - your feedback')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function recordOpen_(rid) {
  var cache = CacheService.getScriptCache();
  if (cache.get('open_' + rid)) return;
  cache.put('open_' + rid, '1', 21600);
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    sheet_(OPENS).appendRow([nextSeq_(OPENS), now_(), Number(rid)]);
  } catch (err) {
    // An "opened" count is nice to have; never fail the page for it.
  } finally {
    lock.releaseLock();
  }
}

/** Called from the page with google.script.run. Returns { ok } or { ok: false, message }. */
function submit(token, answers) {
  if (!bump_('submits', SUBMIT_LIMIT, 600)) return { ok: false, message: 'We are busy right now. Please try again in a few minutes.' };
  var v = check_(token);
  if (!v.ok) return { ok: false, code: v.code, message: v.code === 'done' ? 'Thank you - we already have your answers.' : 'This link is no longer valid.' };
  if (!bump_('sub_' + v.rid, 5, 600)) return { ok: false, message: 'Please wait a moment and try again.' };
  var clean = validate_(v.form, answers);
  if (clean.error) return { ok: false, message: clean.error };
  var text = JSON.stringify(clean.answers);
  if (text.length > MAX_ANSWERS) return { ok: false, message: 'Your answers are too long.' };
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    if (used_(v.rid)) return { ok: false, code: 'done', message: 'Thank you - we already have your answers.' };
    sheet_(RESPONSES).appendRow([nextSeq_(RESPONSES), now_(), Number(v.rid), Number(v.fid), "'" + token, "'" + text]);
    sheet_(USED).appendRow([Number(v.rid), now_()]);
    CacheService.getScriptCache().put('used_' + v.rid, '1', 21600);
    SpreadsheetApp.flush();
  } catch (err) {
    log_('error', 'store failed: ' + (err && err.message));
    return { ok: false, message: 'Something went wrong. Please try again.' };
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

/** The same rules the hospital system applies again when it collects the answers. */
function validate_(form, answers) {
  if (!answers || typeof answers !== 'object') return { error: 'Please answer the questions.' };
  var out = {};
  for (var i = 0; i < form.questions.length; i++) {
    var q = form.questions[i], v = answers[q.id];
    if (v === undefined || v === null || v === '') {
      if (q.required) return { error: 'Please answer: ' + q.label };
      continue;
    }
    if (q.type === 'stars') {
      v = Number(v);
      if (!(v >= 1 && v <= 5 && Math.floor(v) === v)) return { error: q.label + ': choose 1 to 5 stars' };
    } else if (q.type === 'choice') {
      if ((q.options || []).indexOf(String(v)) === -1) return { error: q.label + ': choose one of the options' };
      v = String(v);
    } else if (q.type === 'yesno') {
      v = v === true || v === 'yes' || v === 'true';
    } else {
      v = String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, 2000);
    }
    out[q.id] = v;
  }
  return { answers: out };
}

/* ── The hospital system's sync (outbound from the hospital, secret required) ── */

function doPost(e) {
  var raw = (e && e.postData && e.postData.contents) || '';
  var body;
  try { body = JSON.parse(raw || '{}'); } catch (err) { return json_({ ok: false, code: 'bad_request' }); }
  var cache = CacheService.getScriptCache();
  if (Number(cache.get('sync_fails') || 0) >= 10) return json_({ ok: false, code: 'locked' });
  var given = typeof body.secret === 'string' ? body.secret : '';
  if (body.action !== 'sync' || !safeEqual_(digest_(given), digest_(secret_()))) {
    cache.put('sync_fails', String(Number(cache.get('sync_fails') || 0) + 1), 900);
    log_('refused', 'sync with a wrong secret');
    return json_({ ok: false, code: 'unauthorized' });
  }
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
    saveForms_(body.forms || []);
    dropUpTo_(RESPONSES, Number(body.ack) || 0);
    dropUpTo_(OPENS, Number(body.ack_opens) || 0);
    pruneUsed_();
    return json_({ ok: true, responses: rows_(RESPONSES, 500), opens: rows_(OPENS, 2000) });
  } catch (err) {
    log_('error', 'sync failed: ' + (err && err.message));
    return json_({ ok: false, code: 'error' });
  } finally {
    lock.releaseLock();
  }
}

function digest_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function saveForms_(forms) {
  var sh = sheet_(FORMS), cache = CacheService.getScriptCache();
  var rows = forms.map(function (f) {
    cache.remove('form_' + f.id);
    return [Number(f.id), "'" + JSON.stringify({ title: String(f.title || ''), intro: String(f.intro || ''), questions: f.questions || [] }),
            !!f.active, now_()];
  });
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 4).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, 4).setValues(rows);
}

/** Delete the rows the hospital system has confirmed it collected (they are in seq order). */
function dropUpTo_(name, ack) {
  var sh = sheet_(name), last = sh.getLastRow();
  if (!ack || last < 2) return;
  var seqs = sh.getRange(2, 1, last - 1, 1).getValues();
  var n = 0;
  while (n < seqs.length && Number(seqs[n][0]) <= ack) n++;
  if (n) sh.deleteRows(2, n);
}

/** Links last 30 days, so a used-link record older than 35 days is no longer needed. */
function pruneUsed_() {
  var sh = sheet_(USED), last = sh.getLastRow();
  if (last < 2) return;
  var cutoff = new Date(Date.now() - 35 * 86400000);
  var dates = sh.getRange(2, 2, last - 1, 1).getValues();
  var n = 0;
  while (n < dates.length && new Date(dates[n][0]) < cutoff) n++;
  if (n) sh.deleteRows(2, n);
}

function rows_(name, max) {
  var sh = sheet_(name), last = sh.getLastRow();
  if (last < 2) return [];
  var head = HEADERS[name], count = Math.min(last - 1, max);
  return sh.getRange(2, 1, count, head.length).getValues().map(function (r) {
    var o = {};
    for (var i = 0; i < head.length; i++) o[head[i]] = r[i] instanceof Date ? Utilities.formatDate(r[i], tz_(), "yyyy-MM-dd'T'HH:mm:ssXXX") : r[i];
    if (name === RESPONSES) { o.answers = o.answers_json; delete o.answers_json; }
    if (name === OPENS) { o.at = o.opened_at; }
    return o;
  });
}

function log_(status, reason) {
  try {
    sheet_(LOG).appendRow([now_(), status, String(reason).slice(0, 300)]);
  } catch (err) {
    console.error('log failed: ' + err);
  }
}

/** Run once from the editor: creates the tabs and protects them. */
function setup() {
  [FORMS, RESPONSES, OPENS, USED, LOG].forEach(function (n) {
    var sh = sheet_(n);
    sh.getRange(1, 1, 1, HEADERS[n].length).setValues([HEADERS[n]]).setFontWeight('bold').setBackground('#1957A3').setFontColor('#ffffff');
  });
  secret_();   // fails loudly here if RELAY_SECRET is missing
  Logger.log('Ready: ' + SpreadsheetApp.openById(props_().getProperty('SHEET_ID')).getUrl());
}
