/**
 * 인천 강사공고 — 지원예정 표시 저장소 + 첨부파일 드라이브 저장
 *
 * 하는 일
 *  1) 공고 페이지에서 누른 ⭐지원예정 / 숨기기 표시를 구글시트에 저장 (모든 기기에서 같이 보임)
 *  2) GitHub 봇이 저장소 inbox/ 에 받아 둔 ⭐공고 첨부파일을 10분마다 가져와
 *     구글드라이브 「강사지원DB/공고첨부/<공고>」 폴더에 저장
 *
 * 처음 한 번만: 편집기에서 setup 실행 → 권한 허용 → 배포(웹 앱, 실행: 나, 액세스: 모든 사용자)
 * 자세한 순서는 apps-script/README.md
 */

const REPO = 'Izzy-Lee/incheon-instructor-alerts';
const BRANCH = 'main';
const HEAD = ['key', 'state', 'title', 'url', 'org', 'deadline', 'at', 'saved', 'folder', 'note', 'tries', 'result', 'memo'];
const RESULTS = ['', 'waiting', 'doc_pass', 'interview', 'interviewed', 'final', 'fail', 'noshow', 'silent', 'giveup']; // 지원완료 공고의 결과
const P = PropertiesService.getScriptProperties();

/** 처음 한 번 실행: 시트·드라이브 폴더·10분 트리거를 만든다. 여러 번 실행해도 괜찮음. */
function setup() {
  let ssId = P.getProperty('SHEET_ID');
  if (!ssId) {
    const ss = SpreadsheetApp.create('인천 강사공고 지원예정');
    const sh = ss.getSheets()[0];
    sh.setName('marks');
    sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold');
    sh.setFrozenRows(1);
    ssId = ss.getId();
    P.setProperty('SHEET_ID', ssId);
  }
  if (!P.getProperty('FOLDER_ID')) {
    const db = findOrCreate_(DriveApp.getRootFolder(), '강사지원DB');
    const f = findOrCreate_(db, '공고첨부');
    P.setProperty('FOLDER_ID', f.getId());
    try { DriveApp.getFileById(ssId).moveTo(db); } catch (e) {} // 시트도 강사지원DB 폴더로
  }
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'pull').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('pull').timeBased().everyMinutes(10).create();
  Logger.log('시트: https://docs.google.com/spreadsheets/d/' + ssId);
  Logger.log('첨부 폴더: https://drive.google.com/drive/folders/' + P.getProperty('FOLDER_ID'));
}

function findOrCreate_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function sheet_() {
  return SpreadsheetApp.openById(P.getProperty('SHEET_ID')).getSheetByName('marks');
}

function rows_() {
  const v = sheet_().getDataRange().getValues();
  const head = v.shift();
  return v.map((r, i) => {
    const o = { _row: i + 2 };
    head.forEach((h, j) => (o[h] = r[j] instanceof Date ? Utilities.formatDate(r[j], 'Asia/Seoul', 'yyyy-MM-dd') : r[j]));
    return o;
  });
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** GET → 모든 표시 */
function doGet(e) {
  const marks = {};
  rows_().forEach(r => {
    if (!r.key || !r.state) return;
    marks[r.key] = {
      state: r.state, title: r.title, url: r.url, org: r.org, deadline: r.deadline,
      at: r.at, saved: r.saved || '', folder: r.folder || '', note: r.note || '', tries: Number(r.tries) || 0,
      result: r.result || '', memo: r.memo || '',
    };
  });
  return out_({ ok: true, marks });
}

/** POST (text/plain JSON): {action:'mark', key, state, ...} 또는 {action:'marks', items:[...]} */
function doPost(e) {
  let body;
  // payload: 폼 전송(페이지 보안정책으로 fetch가 막힌 사이트용)
  try { body = JSON.parse((e.parameter && e.parameter.payload) || e.postData.contents); } catch (err) { return out_({ ok: false, error: 'bad json' }); }
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (body.action === 'mark') return out_(mark_(body));
    if (body.action === 'marks') { (body.items || []).slice(0, 500).forEach(mark_); return out_({ ok: true }); }
    if (body.action === 'file') return out_(file_(body));
    return out_({ ok: false, error: 'unknown action' });
  } finally {
    lock.releaseLock();
  }
}

function clip_(s, n) { return String(s || '').slice(0, n); }

/** 표시 저장. state 가 비어 있으면 표시 지움. 이미 받은 첨부 기록(saved/folder)은 그대로 둔다. */
/** 예전 시트에 없는 칸(result, memo)은 머리줄에 붙인다. 그 칸 번호를 돌려줌 */
function col_(sh, name) {
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  let i = head.indexOf(name);
  if (i < 0) { i = Math.max(head.length, HEAD.indexOf(name)); sh.getRange(1, i + 1).setValue(name).setFontWeight('bold'); }
  return i + 1;
}

function mark_(b) {
  if (!b.key) return { ok: false, error: 'key' };
  if (b.state && ['plan', 'applied', 'hold', 'hidden'].indexOf(b.state) < 0) return { ok: false, error: 'state' };
  if (b.result !== undefined && RESULTS.indexOf(b.result) < 0) return { ok: false, error: 'result' };
  const sh = sheet_();
  const rc = b.result !== undefined ? col_(sh, 'result') : 0;
  const mc = b.memo !== undefined ? col_(sh, 'memo') : 0;
  const r = rows_().find(x => x.key === b.key);
  const at = clip_(b.at, 10) || Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  if (!r) {
    if (!b.state) return { ok: true };
    sh.appendRow([clip_(b.key, 200), b.state, clip_(b.title, 300), clip_(b.url, 1000), clip_(b.org, 100), clip_(b.deadline, 10), at, '', '', '', 0]);
    if (rc) sh.getRange(sh.getLastRow(), rc).setValue(b.result);
    if (mc) sh.getRange(sh.getLastRow(), mc).setValue(clip_(b.memo, 3000));
    return { ok: true };
  }
  const vals = [r.key, b.state || '', clip_(b.title, 300) || r.title, clip_(b.url, 1000) || r.url, clip_(b.org, 100) || r.org, clip_(b.deadline, 10) || r.deadline, at];
  sh.getRange(r._row, 1, 1, vals.length).setValues([vals]);
  if (rc) sh.getRange(r._row, rc).setValue(b.result);
  if (mc) sh.getRange(r._row, mc).setValue(clip_(b.memo, 3000));
  return { ok: true };
}

/**
 * 브라우저에서 직접 받은 첨부 저장: {action:'file', key, name, b64}
 * 봇이 못 받는 사이트(로그인·차단·자바스크립트 다운로드)용. ⭐/지원완료/보류 표시된 공고에만 받는다.
 */
const FILE_EXT = /\.(hwp|hwpx|pdf|docx?|xlsx?|pptx?|zip|jpe?g|png)$/i;
function file_(b) {
  const name = String(b.name || '').replace(/[\\/:*?"<>|]/g, ' ').trim().slice(0, 150);
  if (!b.key || !name || !FILE_EXT.test(name)) return { ok: false, error: 'name' };
  const bytes = Utilities.base64Decode(String(b.b64 || ''));
  if (!bytes.length || bytes.length > 30 * 1024 * 1024) return { ok: false, error: 'size' };
  const sh = sheet_();
  const r = rows_().find(x => x.key === b.key);
  if (!r || ['plan', 'applied', 'hold'].indexOf(r.state) < 0) return { ok: false, error: 'not marked' };
  const root = DriveApp.getFolderById(P.getProperty('FOLDER_ID'));
  const folder = findOrCreate_(root, String(r.title || r.key).replace(/[\\/:*?"<>|]/g, ' ').slice(0, 120));
  const old = folder.getFilesByName(name);
  while (old.hasNext()) old.next().setTrashed(true);
  folder.createFile(Utilities.newBlob(bytes, null, name));
  if (r.url) folder.setDescription('원문 공고: ' + r.url);
  const names = [];
  const it = folder.getFiles();
  while (it.hasNext()) names.push(it.next().getName());
  sh.getRange(r._row, 8, 1, 4).setValues([[
    Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm'),
    folder.getUrl(), names.length + '개 저장: ' + names.join(', '), Number(r.tries) || 0,
  ]]);
  return { ok: true, folder: folder.getUrl(), files: names.length };
}

/** 10분마다: 저장소 inbox/index.json 을 보고 새로 받은 첨부를 드라이브에 저장 */
function pull() {
  const raw = 'https://raw.githubusercontent.com/' + REPO + '/' + BRANCH + '/inbox/';
  const res = UrlFetchApp.fetch(raw + 'index.json?t=' + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return;
  const index = JSON.parse(res.getContentText());
  const lock = { releaseLock() {} }; // 파일 옮기는 동안 ⭐ 저장이 막히지 않게 잠금 없이
  try {
    const sh = sheet_();
    const rows = rows_();
    const root = DriveApp.getFolderById(P.getProperty('FOLDER_ID'));
    Object.keys(index).forEach(id => {
      const it = index[id];
      const r = rows.find(x => x.key === it.key);
      if (!r || ['plan', 'applied', 'hold'].indexOf(r.state) < 0 || r.saved) return;
      if (it.status === 'ready') {
        const name = String(it.folderName || r.title || it.key).replace(/[\\/:*?"<>|]/g, ' ').slice(0, 120);
        const folder = findOrCreate_(root, name);
        const saved = [];
        it.files.forEach(f => {
          const fr = UrlFetchApp.fetch(raw + id + '/' + encodeURIComponent(f.stored), { muteHttpExceptions: true });
          if (fr.getResponseCode() !== 200) throw new Error('파일 가져오기 실패 ' + f.stored + ' ' + fr.getResponseCode());
          const fname = String(f.name).replace(/[\\/:*?"<>|]/g, ' ');
          const old = folder.getFilesByName(fname);
          while (old.hasNext()) old.next().setTrashed(true);
          saved.push(folder.createFile(fr.getBlob().setName(fname)).getName());
        });
        if (it.url) folder.setDescription('원문 공고: ' + it.url);
        sh.getRange(r._row, 8, 1, 4).setValues([[
          Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm'),
          folder.getUrl(), saved.length + '개 저장: ' + saved.join(', '), Number(it.tries) || 1,
        ]]);
      } else if (String(r.note) !== String(it.note || '') || Number(r.tries) !== Number(it.tries || 0)) {
        sh.getRange(r._row, 10, 1, 2).setValues([[it.note || '', Number(it.tries) || 0]]);
      }
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * 공고첨부 폴더 정리 (편집기에서 직접 실행)
 *  tidyPreview : 폴더 목록·마감일·파일 수를 '_정리미리보기.json' 으로 저장 (아무것도 옮기지 않음)
 *  tidyApply   : 마감 지난 폴더 → '_마감' 폴더로 이동, TIDY_MERGE 의 중복 폴더 → 파일을 한쪽으로 모으고 빈 폴더는 휴지통
 */
// [[남길 폴더 id, 합칠 폴더 id], ...] — tidyPreview 결과를 보고 채움 (2026-12-19: 관교·명현초·영선초·연수구립도서관)
const TIDY_MERGE = [["1laBWJ9BgZVbUjJ7NfkQEnRV3ral-9t0f", "14a6WbiAQzxrlA2Md2T52pi1qgdsDxpkb"], ["1reVkNH91D1z_MJVtjTYAYzwmRdCZ9i1q", "1JMlLb3R5pZcz2DUwUTkeWn__oawdQ0OJ"], ["1T06YSSyLC1pb0H_gOB5BsITYJ_XT4OrW", "11MmrOI1LKb-C1N3V8CPyrRAW4GhBqgdI"], ["1sdvafp2TkNBQQP4nvjgGoMmcihqp6tt-", "1KdWkaggAd3eZUfwNReEfe5No5dQ8pPKT"]];
// 폴더 이름·시트에 마감일이 없지만 이미 끝난 공고 (유아 매개자 연수, 관광기업지원센터 입주)
const TIDY_EXPIRED = ["1jTekoIsMxY-hH0OzeSlreZEisU4wugTS", "1pjRWkzX1ZPv7mnjyKzR0mCZorZRb_ads"];

function tidyList_() {
  const root = DriveApp.getFolderById(P.getProperty('FOLDER_ID'));
  const rows = rows_();
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  const out = [];
  const it = root.getFolders();
  while (it.hasNext()) {
    const f = it.next();
    const name = f.getName();
    if (name.charAt(0) === '_') continue;
    let dl = (name.match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || '';
    const r = rows.find(x => String(x.folder || '').indexOf(f.getId()) >= 0);
    if (!dl && r) dl = String(r.deadline || '').slice(0, 10);
    const files = [];
    const fi = f.getFiles();
    while (fi.hasNext()) files.push(fi.next().getName());
    out.push({ id: f.getId(), name, deadline: dl, state: r ? r.state : '', key: r ? r.key : '', files, expired: !!dl && dl < today });
  }
  out.sort((a, b) => a.name < b.name ? -1 : 1);
  return { root, out, today };
}

function tidyPreview() {
  const { root, out, today } = tidyList_();
  const old = root.getFilesByName('_정리미리보기.json');
  while (old.hasNext()) old.next().setTrashed(true);
  root.createFile('_정리미리보기.json', JSON.stringify({ today, folders: out }, null, 1), 'application/json');
  Logger.log(out.length + '개 폴더');
}

function tidyApply() {
  const { root, out } = tidyList_();
  const arch = findOrCreate_(root, '_마감');
  const log = [];
  TIDY_MERGE.forEach(([keepId, dupId]) => {
    const keep = DriveApp.getFolderById(keepId), dup = DriveApp.getFolderById(dupId);
    const have = {};
    const ki = keep.getFiles(); while (ki.hasNext()) have[ki.next().getName()] = 1;
    const di = dup.getFiles();
    while (di.hasNext()) { const f = di.next(); if (have[f.getName()]) f.setTrashed(true); else f.moveTo(keep); }
    const desc = [keep.getDescription(), dup.getDescription()].filter(String).join('\n');
    keep.setDescription(desc);
    dup.setTrashed(true);
    log.push('합침: ' + dup.getName() + ' → ' + keep.getName());
  });
  const merged = TIDY_MERGE.map(x => x[1]);
  out.filter(x => (x.expired || TIDY_EXPIRED.indexOf(x.id) >= 0) && merged.indexOf(x.id) < 0).forEach(x => {
    DriveApp.getFolderById(x.id).moveTo(arch);
    log.push('마감: ' + x.name);
  });
  const old = root.getFilesByName('_정리결과.txt');
  while (old.hasNext()) old.next().setTrashed(true);
  root.createFile('_정리결과.txt', log.join('\n'));
  Logger.log(log.join('\n'));
}
