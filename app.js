'use strict';
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const yen = n => (Number(n)||0).toLocaleString('ja-JP') + '円';
const pad = n => String(n).padStart(2,'0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; };
const safeName = s => String(s).replace(/[\\/:*?"<>|\s]/g,'');

/* ================= 端末内データベース（IndexedDB） ================= */
const DB = (() => {
  let p;
  const open = () => p ||= new Promise((res, rej) => {
    const r = indexedDB.open('keihi', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('receipts', {keyPath:'id'});
      d.createObjectStore('images');
      d.createObjectStore('kv');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const tx = async (store, mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode), s = t.objectStore(store);
      const out = fn(s);
      t.oncomplete = () => res(out?.result ?? out);
      t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  };
  return {
    all: store => tx(store, 'readonly', s => s.getAll()),
    get: (store, k) => tx(store, 'readonly', s => s.get(k)),
    put: (store, v, k) => tx(store, 'readwrite', s => { k === undefined ? s.put(v) : s.put(v, k); }),
    keys: store => tx(store, 'readonly', s => s.getAllKeys()),
  };
})();

/* ================= 事業と勘定科目 ================= */
const KIND = {
  fudosan:{label:'不動産（個人）', acc:['修繕費','損害保険料','租税公課','管理費','水道光熱費','借入金利子','地代家賃','広告宣伝費','支払手数料','外注費','消耗品費','旅費交通費','通信費','接待交際費','会議費','新聞図書費','雑費']},
  jigyo:{label:'事業（個人）', acc:['仕入高','外注工賃','消耗品費','車両費','修繕費','工具器具備品','水道光熱費','旅費交通費','通信費','荷造運賃','広告宣伝費','接待交際費','会議費','福利厚生費','損害保険料','租税公課','地代家賃','支払手数料','新聞図書費','雑費']},
  hojin:{label:'法人（会社）', acc:['仕入高','外注費','消耗品費','車両費','修繕費','工具器具備品','水道光熱費','旅費交通費','通信費','荷造運賃','広告宣伝費','交際費','会議費','福利厚生費','保険料','租税公課','地代家賃','支払手数料','新聞図書費','雑費']}
};
const PV = {id:'pv', name:'プライベート', kind:'pv'};
const PV_ACC = ['プライベート（経費にしない）'];
const COLORS = ['#2e6f8e','#b8430c','#5b4a9e','#1d6b3a'];
const PAY = ['現金','普通預金','クレジットカード','個人のお金で立替'];

let cfg = {bizs:[]};
let ai = {url:(window.KEIHI_CONFIG?.aiUrl)||'', code:''};
let saved = false;
let rows = [], queue = [], cur = null, biz = '', editing = null;
const imgUrls = new Map();

const bizOf = id => id==='pv' ? PV : (cfg.bizs.find(b=>b.id===id) || {id, name:'（削除した事業）', kind:'jigyo'});
const accOf = id => id==='pv' ? PV_ACC : KIND[bizOf(id).kind]?.acc || KIND.jigyo.acc;
const allBiz = () => [...cfg.bizs, PV];
const color = id => { const i = cfg.bizs.findIndex(b=>b.id===id); return id==='pv'||i<0 ? '#6b6b6b' : COLORS[i%COLORS.length]; };
const tag = id => `<span class="tag" style="background:${color(id)}">${esc(bizOf(id).name)}</span>`;

/* ================= 画面切り替え ================= */
const views = ['add','list','sum','set'];
function show(v){
  views.forEach(x => $('v-'+x).classList.toggle('hide', x!==v));
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-current', b.dataset.v===v?'page':'false'));
  if (v==='list') renderList();
  if (v==='sum') renderSum();
  if (v==='set') renderCfg();
  scrollTo(0,0);
}
document.querySelectorAll('nav button').forEach(b => b.onclick = () => show(b.dataset.v));

function fillSelect(sel, arr, val){
  sel.innerHTML = arr.map(a => `<option>${esc(a)}</option>`).join('');
  if (val && arr.includes(val)) sel.value = val;
}
function renderBizUI(){
  $('seg-biz').innerHTML = allBiz().map(b => `<button type="button" data-v="${esc(b.id)}">${esc(b.name)}</button>`).join('');
  const qv = $('q-biz').value;
  $('q-biz').innerHTML = '<option value="">すべて</option>' + allBiz().map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('');
  $('q-biz').value = allBiz().some(b=>b.id===qv) ? qv : '';
  if (!allBiz().some(b=>b.id===biz)) biz = cfg.bizs[0]?.id || 'pv';
  setBiz(biz, $('i-acc').value);
}
$('seg-biz').onclick = e => { const x = e.target.closest('button'); if (x) setBiz(x.dataset.v); };
function setBiz(b, acc){
  biz = b;
  document.querySelectorAll('#seg-biz button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v===b));
  fillSelect($('i-acc'), accOf(b), acc);
  $('i-acc').disabled = b==='pv';
}
fillSelect($('i-pay'), PAY);

/* ================= 画像 ================= */
async function shrink(file){
  try{
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2400/Math.max(bmp.width, bmp.height));
    if (k===1 && file.size < 2.5e6 && /jpe?g/.test(file.type)) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width*k); c.height = Math.round(bmp.height*k);
    c.getContext('2d').drawImage(bmp,0,0,c.width,c.height);
    return await new Promise(r => c.toBlob(b => r(b||file), 'image/jpeg', .88));
  }catch{ return file; }
}
async function imgUrl(id){
  if (!id) return '';
  if (imgUrls.has(id)) return imgUrls.get(id);
  const b = await DB.get('images', id);
  const u = b ? URL.createObjectURL(b) : '';
  imgUrls.set(id, u);
  return u;
}

/* ================= 取り込み ================= */
function onPick(e){
  const fs = [...e.target.files].filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|heic|webp)$/i.test(f.name));
  e.target.value = '';
  if (!fs.length) return;
  queue = fs;
  next();
}
$('f-cam').onchange = onPick;
$('f-lib').onchange = onPick;

async function next(){
  if (cur?.url) URL.revokeObjectURL(cur.url);
  const f = queue.shift();
  if (!f){ closeForm(); return; }
  $('pick').classList.add('hide'); $('form').classList.remove('hide');
  $('b-skip').classList.toggle('hide', !queue.length);
  $('queue').textContent = queue.length ? `残り ${queue.length} 枚` : '';
  $('ai-msg').innerHTML = '';
  ['i-date','i-amt','i-vendor','i-memo','i-amt8','i-inv','i-prop'].forEach(i => $(i).value='');
  $('i-date').value = today();
  $('i-pay').value = '現金';
  setBiz(biz);
  const blob = await shrink(f);
  cur = {blob, url: URL.createObjectURL(blob)};
  $('pv').src = cur.url;
  scrollTo(0,0);
  read(blob);
}
function closeForm(){
  aiCtl?.abort();
  queue = []; cur = null;
  $('form').classList.add('hide'); $('pick').classList.remove('hide');
}
$('b-cancel').onclick = closeForm;
$('b-skip').onclick = () => { aiCtl?.abort(); next(); };

/* ================= 読み取り ================= */
let aiCtl = null;
async function read(blob){
  aiCtl?.abort(); const ctl = aiCtl = new AbortController();
  $('ai').classList.remove('hide');
  try{
    const useAI = ai.url && ai.code;
    $('ai-t').textContent = useAI ? 'AIが読み取り中…（10〜30秒ほど）' : '簡易読み取り中…（初回は準備に1分ほど）';
    const r = useAI ? await readAI(blob, ctl.signal) : await readOCR(blob);
    if (ctl.signal.aborted) return;
    apply(r, useAI);
  }catch(e){
    if (ctl.signal.aborted) return;
    $('ai-msg').innerHTML = `<div class="msg err">${esc(e.userMsg || '読み取れませんでした。手で入力してください。')}</div>`;
  }finally{ if (aiCtl===ctl) $('ai').classList.add('hide'); }
}
function apply(r, useAI){
  if (/^\d{4}-\d{2}-\d{2}$/.test(r.date||'')) $('i-date').value = r.date;
  if (Number(r.amount)>0) $('i-amt').value = Math.round(Number(r.amount));
  if (Number(r.amount8)>0) $('i-amt8').value = Math.round(Number(r.amount8));
  if (r.vendor) $('i-vendor').value = String(r.vendor).slice(0,60);
  if (r.memo) $('i-memo').value = String(r.memo).slice(0,60);
  const inv = String(r.invoice||'').replace(/[\s-]/g,'');
  if (/^T\d{13}$/.test(inv)) $('i-inv').value = inv;
  setBiz(allBiz().some(b=>b.id===r.biz) ? r.biz : biz, r.account);
  const low = !useAI || r.confidence==='low';
  const head = useAI ? (low ? '⚠ 自信がありません。特に事業と科目を確認してください' : '読み取りました。内容を確認してください')
                     : '簡易読み取りの結果です。日付・金額・支払先を必ず確認してください';
  $('ai-msg').innerHTML = `<div class="msg ${low?'err':'good'}">${head}${r.reason?`<br><span style="font-weight:400">${esc(String(r.reason).slice(0,60))}</span>`:''}</div>`;
}
const toB64 = blob => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
async function readAI(blob, signal){
  const body = {
    image: await toB64(blob), mediaType: blob.type || 'image/jpeg',
    year: new Date().getFullYear(),
    bizs: cfg.bizs.map(b => ({id:b.id, name:b.name, kind:KIND[b.kind].label, hint:b.hint||'', accounts:KIND[b.kind].acc}))
  };
  let res;
  try{
    res = await fetch(ai.url.replace(/\/$/,'') + '/read', {method:'POST', signal, headers:{'content-type':'application/json','x-access-code':ai.code}, body:JSON.stringify(body)});
  }catch(e){ if (signal.aborted) throw e; throw {userMsg:'読み取りサーバーにつながりません。電波を確認するか、手で入力してください。'}; }
  if (res.status===401) throw {userMsg:'合言葉が違います。設定画面で確認してください。'};
  if (res.status===429) throw {userMsg:'混み合っています。少し待つか手で入力してください。'};
  if (!res.ok) throw {userMsg:'読み取れませんでした。手で入力してください。'};
  return res.json();
}

/* 簡易読み取り（スマホ内で文字認識：Tesseract.js） */
let ocrWorker = null;
async function readOCR(blob){
  if (!window.Tesseract){
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js'; s.onload = res; s.onerror = () => rej({userMsg:'簡易読み取りの準備ができませんでした（通信を確認）。手で入力してください。'}); document.head.append(s); });
  }
  ocrWorker ||= await Tesseract.createWorker('jpn');
  const {data:{text}} = await ocrWorker.recognize(blob);
  return parseText(text);
}
function parseText(raw){
  const t = raw.normalize('NFKC').replace(/[ \t]+/g,' ');
  const lines = t.split('\n').map(s=>s.trim()).filter(Boolean);
  const r = {};
  // 日付
  let m = t.match(/(20\d{2})\s*[年\/.\-]\s*(\d{1,2})\s*[月\/.\-]\s*(\d{1,2})/);
  if (!m){ const w = t.match(/(令和|R)\s*(\d{1,2}|元)\s*[年\/.\-]\s*(\d{1,2})\s*[月\/.\-]\s*(\d{1,2})/); if (w) m = [0, 2018 + (w[2]==='元'?1:+w[2]), w[3], w[4]]; }
  if (m && +m[2]>=1 && +m[2]<=12 && +m[3]>=1 && +m[3]<=31) r.date = `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  // 金額：「合計」「領収金額」等の行を優先
  const num = s => { const x = s.match(/[¥\\]?\s*([\d,]{2,9})\s*円?/g); return x ? x.map(v => +v.replace(/[^\d]/g,'')).filter(n => n>0 && n<1e8) : []; };
  for (const key of [/合\s*計|お買上|ご請求|領収金額|税込/, /計/]){
    const l = lines.find(x => key.test(x) && !/小\s*計|対象|内税|消費税/.test(x) && num(x).length);
    if (l){ r.amount = Math.max(...num(l)); break; }
  }
  // 8%対象
  const l8 = lines.find(x => /8\s*%/.test(x) && /対象/.test(x) && num(x).length);
  if (l8) r.amount8 = Math.max(...num(l8.replace(/8\s*%/,'')));
  // 登録番号
  const inv = t.replace(/\s/g,'').match(/T\d{13}/); if (inv) r.invoice = inv[0];
  // 支払先：最初の数行で、数字の少ない行
  r.vendor = lines.slice(0,5).find(x => x.length>=2 && !/領収|レシート|receipt|\d{3,}|様/.test(x)) || '';
  // 事業：ヒントの言葉が含まれるか
  const hit = cfg.bizs.find(b => (b.hint||'').split(/[、,・\s]+/).filter(w=>w.length>=2).some(w => t.includes(w)));
  if (hit) r.biz = hit.id;
  return r;
}

/* ================= 保存 ================= */
function formData(prefix){
  return {
    date: $(prefix+'date').value,
    amount: Math.round(Number($(prefix+'amt').value)||0),
    amount8: Math.round(Number($(prefix+'amt8').value)||0),
    vendor: $(prefix+'vendor').value.trim(),
    account: $(prefix+'acc').value,
    pay: $(prefix+'pay').value,
    memo: $(prefix+'memo').value.trim(),
    invoice: $(prefix+'inv').value.trim().toUpperCase(),
    prop: $(prefix+'prop').value.trim()
  };
}
const newId = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2,6);
$('form').onsubmit = async e => {
  e.preventDefault();
  const d = formData('i-');
  if (!d.date || !d.amount || !d.vendor){ $('ai-msg').innerHTML = '<div class="msg err">日付・金額・支払先を入れてください</div>'; return; }
  aiCtl?.abort();
  const btn = $('b-save'); btn.disabled = true; btn.textContent = '保存中…';
  try{
    const id = newId('r'), assetId = cur?.blob ? 'i'+id.slice(1) : '';
    if (assetId) await DB.put('images', cur.blob, assetId);
    const now = new Date().toISOString();
    const rec = {id, ...d, biz, assetId, createdAt: now, updatedAt: now, deleted:false, history:[{at:now, what:'新規登録'}]};
    await DB.put('receipts', rec);
    upsert(rec);
    $('ai-msg').innerHTML = '';
    if (queue.length) next();
    else { closeForm(); flash(`保存しました：${d.vendor} ${yen(d.amount)}`); }
  }catch{
    $('ai-msg').innerHTML = '<div class="msg err">保存できませんでした。スマホの空き容量を確認してください。</div>';
  }finally{ btn.disabled = false; btn.textContent = 'この内容で保存'; }
};
function flash(t){
  const p = $('today'); p.innerHTML = `<span class="msg good" style="display:block">${esc(t)}</span>`;
  setTimeout(() => { if (p.textContent===t) p.textContent=''; }, 6000);
}
function upsert(rec){
  const i = rows.findIndex(r => r.id===rec.id);
  if (i<0) rows.push(rec); else rows[i] = rec;
}

/* ================= 一覧 ================= */
const late = r => (new Date(r.createdAt) - new Date(r.date+'T00:00:00')) / 864e5 > 70;
function filtered(){
  const f=$('q-from').value, t=$('q-to').value, q=$('q-text').value.trim(), mn=$('q-min').value, mx=$('q-max').value, b=$('q-biz').value, del=$('q-del').checked;
  return rows.filter(r =>
    (del || !r.deleted) && (!f || r.date>=f) && (!t || r.date<=t) && (!b || r.biz===b) &&
    (mn==='' || r.amount>=Number(mn)) && (mx==='' || r.amount<=Number(mx)) &&
    (!q || (r.vendor+' '+r.memo+' '+(r.prop||'')).includes(q))
  ).sort((a,b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
}
function renderList(){
  const fr = filtered();
  const sum = fr.filter(r=>!r.deleted).reduce((s,r)=>s+r.amount,0);
  $('l-count').textContent = rows.length ? `${fr.length} 件　合計 ${yen(sum)}` : 'まだ保存した経費はありません。「撮る」から始めましょう。';
  $('list').innerHTML = fr.slice(0,300).map(r => `<li class="item${r.deleted?' del':''}" data-id="${esc(r.id)}">
    ${r.assetId ? `<img data-img="${esc(r.assetId)}" alt="">` : '<div class="ph"></div>'}
    <div><b>${esc(r.vendor)}</b><span>${tag(r.biz)}${r.deleted?'<span class="tag t-del">削除済</span>':''}${late(r)?'<span class="tag t-late">取込遅れ</span>':''}${esc(r.date.replace(/-/g,'/'))}　${esc(r.account)}</span></div>
    <div class="amt">${yen(r.amount)}</div></li>`).join('') + (fr.length>300?'<li class="note">先頭300件を表示中。期間でしぼってください。</li>':'');
  document.querySelectorAll('#list img[data-img]').forEach(async im => { im.src = await imgUrl(im.dataset.img); });
}
['q-from','q-to','q-text','q-min','q-max','q-biz','q-del'].forEach(i => $(i).addEventListener('input', renderList));
$('list').onclick = e => { const li = e.target.closest('.item'); if (li) openDetail(li.dataset.id); };

/* ================= 詳細・修正 ================= */
async function openDetail(id){
  const r = rows.find(x => x.id===id); if (!r) return;
  editing = r;
  $('d-img').src = await imgUrl(r.assetId);
  $('d-img').classList.toggle('hide', !r.assetId);
  const opts = allBiz().some(b=>b.id===r.biz) ? allBiz() : [bizOf(r.biz), ...allBiz()];
  $('d-body').innerHTML = `
    <label for="e-biz">事業</label><select id="e-biz">${opts.map(b=>`<option value="${esc(b.id)}"${b.id===r.biz?' selected':''}>${esc(b.name)}</option>`).join('')}</select>
    <div class="row"><div><label for="e-date">日付</label><input id="e-date" type="date"></div><div><label for="e-amt">金額（税込）</label><input id="e-amt" type="number" inputmode="numeric"></div></div>
    <label for="e-vendor">支払先</label><input id="e-vendor">
    <label for="e-acc">勘定科目</label><select id="e-acc"></select>
    <label for="e-pay">支払方法</label><select id="e-pay"></select>
    <label for="e-memo">摘要</label><input id="e-memo">
    <div class="row"><div><label for="e-amt8">うち8%対象</label><input id="e-amt8" type="number" inputmode="numeric"></div><div><label for="e-inv">登録番号</label><input id="e-inv"></div></div>
    <label for="e-prop">物件・現場名</label><input id="e-prop">
    <p class="note">登録日時：${esc(new Date(r.createdAt).toLocaleString('ja-JP'))}</p>`;
  $('e-date').value=r.date; $('e-amt').value=r.amount; $('e-vendor').value=r.vendor; $('e-memo').value=r.memo||'';
  $('e-amt8').value=r.amount8||''; $('e-inv').value=r.invoice||''; $('e-prop').value=r.prop||'';
  const accs = accOf(r.biz);
  fillSelect($('e-acc'), accs.includes(r.account) ? accs : [r.account, ...accs], r.account);
  fillSelect($('e-pay'), PAY, r.pay);
  $('e-biz').onchange = () => fillSelect($('e-acc'), accOf($('e-biz').value));
  $('d-hist').innerHTML = (r.history||[]).slice().reverse().map(h => `<li>${esc(new Date(h.at).toLocaleString('ja-JP'))}：${esc(h.what)}</li>`).join('');
  $('d-del').textContent = r.deleted ? '削除を取り消す' : 'この経費を削除';
  $('d-msg').innerHTML=''; $('d-dl').classList.toggle('hide', !r.assetId);
  $('dlg').showModal();
}
const LBL = {date:'日付',amount:'金額',amount8:'8%対象',vendor:'支払先',account:'科目',pay:'支払方法',memo:'摘要',invoice:'登録番号',prop:'物件・現場',biz:'事業'};
async function saveEdit(patch, what){
  const r = editing, now = new Date().toISOString();
  const rec = {...r, ...patch, updatedAt: now, history:[...(r.history||[]), {at:now, what}]};
  try{ await DB.put('receipts', rec); upsert(rec); editing = rec; return true; }
  catch{ $('d-msg').innerHTML='<div class="msg err">保存できませんでした。もう一度お試しください。</div>'; return false; }
}
$('d-save').onclick = async () => {
  const d = formData('e-'); d.biz = $('e-biz').value;
  const ch = Object.keys(d).filter(k => String(d[k]??'') !== String(editing[k]??''));
  if (!ch.length){ $('dlg').close(); return; }
  const v = (k,x) => k==='biz' ? bizOf(x).name : (x??'');
  const what = '修正：' + ch.map(k => `${LBL[k]}「${v(k,editing[k])}」→「${v(k,d[k])}」`).join('、');
  if (await saveEdit(d, what)){ $('dlg').close(); renderList(); }
};
$('d-del').onclick = async () => {
  const del = !editing.deleted;
  if (await saveEdit({deleted:del}, del ? '削除（画像と記録は保管）' : '削除を取り消し')){ $('dlg').close(); renderList(); }
};
$('d-close').onclick = () => $('dlg').close();
$('d-dl').onclick = async () => {
  const b = await DB.get('images', editing.assetId);
  if (b) deliver(new File([b], `${editing.date}_${safeName(editing.vendor)}_${editing.amount}円.jpg`, {type:'image/jpeg'}), $('d-msg'));
};

/* ファイルを渡す：スマホでは共有メニュー（ドライブ・LINE等）、それ以外はダウンロード */
async function deliver(file, msgEl){
  try{
    if (navigator.canShare?.({files:[file]})){ await navigator.share({files:[file], title:file.name}); msgEl.innerHTML = `<div class="msg good">${esc(file.name)} を送りました</div>`; return; }
  }catch(e){ if (e?.name==='AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.append(a); a.click(); setTimeout(() => { a.remove(); URL.revokeObjectURL(a.href); }, 60000);
  msgEl.innerHTML = `<div class="msg good">${esc(file.name)} を保存しました（「ダウンロード」フォルダ）</div>`;
}

/* ================= 集計 ================= */
function initYears(){
  const ys = new Set(rows.map(r => r.date.slice(0,4))); ys.add(String(new Date().getFullYear()));
  const v = $('s-year').value;
  $('s-year').innerHTML = [...ys].sort().reverse().map(y => `<option>${y}</option>`).join('');
  if (v && ys.has(v)) $('s-year').value = v;
}
for (let m=1;m<=12;m++) $('s-mon').insertAdjacentHTML('beforeend', `<option value="${pad(m)}">${m}月</option>`);
const period = () => { const y=$('s-year').value, m=$('s-mon').value; return rows.filter(r => !r.deleted && r.date.startsWith(m? `${y}-${m}` : y)); };
function renderSum(){
  initYears();
  const ps = period();
  const ids = [...new Set([...cfg.bizs.map(b=>b.id), ...ps.map(r=>r.biz).filter(x=>x!=='pv'), 'pv'])];
  const of = b => ps.filter(r=>r.biz===b);
  const t = b => of(b).reduce((s,r)=>s+r.amount,0);
  $('kpi').innerHTML = ids.map(b => `<div><span>${esc(bizOf(b).name)}</span><b>${yen(t(b))}</b><span>${of(b).length}件</span></div>`).join('');
  $('s-tables').innerHTML = ids.filter(b=>b!=='pv').map(b => {
    const by = {}; of(b).forEach(r => by[r.account]=(by[r.account]||0)+r.amount);
    const ent = Object.entries(by).sort((a,c)=>c[1]-a[1]); const mx = ent[0]?.[1]||1;
    const h = `<h3>${esc(bizOf(b).name)}${bizOf(b).kind==='hojin'?'（法人）':''}</h3>`;
    if (!ent.length) return h+'<p class="note">この期間の経費はありません</p>';
    return h+`<table class="tot"><tbody>${ent.map(([k,v])=>`<tr><td>${esc(k)}<div class="bar"><i style="width:${(v/mx*100).toFixed(1)}%;background:${color(b)}"></i></div></td><td>${yen(v)}</td></tr>`).join('')}<tr class="sum"><td>合計</td><td>${yen(t(b))}</td></tr></tbody></table>`;
  }).join('');
  $('x-btns').innerHTML = ids.filter(b=>b!=='pv').map(b => `<button class="main" data-b="${esc(b)}">${esc(bizOf(b).name)}の仕訳CSVを作る${bizOf(b).kind==='hojin'?'<br><small style="font-weight:400">弥生会計 オンライン用</small>':''}</button>`).join('');
  const lateN = ps.filter(late).length;
  $('x-msg').innerHTML = lateN ? `<div class="msg err">取引日から2か月以上たって取り込んだものが ${lateN} 件あります。紙の原本を必ず保管してください。</div>` : '';
}
['s-year','s-mon'].forEach(i => $(i).onchange = renderSum);
$('x-btns').onclick = e => { const x = e.target.closest('button'); if (x) exportBiz(x.dataset.b); };

/* ================= 弥生インポート形式CSV ================= */
function credit(pay, b){
  if (pay==='現金') return '現金';
  if (pay==='普通預金') return '普通預金';
  if (pay==='クレジットカード') return '未払金';
  return bizOf(b).kind==='hojin' ? '役員借入金' : '事業主借';
}
const taxKbn = (b, part) => bizOf(b).tax!=='ka' ? '対象外' : (part==='8' ? '課対仕入込8%(軽)' : '課対仕入込10%');
const q = s => /[",\r\n]/.test(s) ? `"${String(s).replace(/"/g,'""')}"` : String(s);
function yayoiRows(b){
  const out = [], ka = bizOf(b).tax==='ka';
  period().filter(r => r.biz===b).sort((a,c)=>a.date.localeCompare(c.date)).forEach(r => {
    const parts = (ka && r.amount8>0 && r.amount8<r.amount) ? [['10',r.amount-r.amount8],['8',r.amount8]] : [[r.amount8>0&&r.amount8>=r.amount?'8':'10', r.amount]];
    const cr = credit(r.pay, b);
    const tekiyo = [r.vendor, r.memo, r.prop].filter(Boolean).join(' ').slice(0,32);
    parts.forEach(([p,amt], i) => {
      const flag = parts.length===1 ? '2000' : (i===0 ? '2110' : '2101');
      // 25列：識別フラグ,伝票No,決算,取引日付,借方科目,借方補助,借方部門,借方税区分,借方金額,借方税額,貸方科目,貸方補助,貸方部門,貸方税区分,貸方金額,貸方税額,摘要,番号,期日,タイプ,生成元,仕訳メモ,付箋1,付箋2,調整
      out.push([flag,'','',r.date.replace(/-/g,'/'), r.account,'','',taxKbn(b,p),amt,'', cr,'','','対象外',amt,'', tekiyo,'','',0,'','','0','','no'].map(q).join(','));
    });
  });
  return out;
}
const sjis = text => new Uint8Array(Encoding.convert(Encoding.stringToCode(text), {to:'SJIS', from:'UNICODE'}));
function exportBiz(b){
  const rs = yayoiRows(b);
  if (!rs.length){ $('x-msg').innerHTML = '<div class="msg err">この期間に出力する経費がありません</div>'; return; }
  const y=$('s-year').value, m=$('s-mon').value;
  deliver(new File([sjis(rs.join('\r\n')+'\r\n')], `弥生取込_${safeName(bizOf(b).name)}_${y}${m?'-'+m:''}.csv`, {type:'text/csv'}), $('x-msg'));
}
function listCsv(){
  const head = ['取引日','支払先','金額(税込)','うち8%','登録番号','事業','勘定科目','支払方法','摘要','物件・現場','登録日時','最終更新','状態','画像ファイル'];
  const body = rows.slice().sort((a,b)=>a.date.localeCompare(b.date)).map(r => [r.date,r.vendor,r.amount,r.amount8||0,r.invoice||'',bizOf(r.biz).name,r.account,r.pay,r.memo||'',r.prop||'',r.createdAt,r.updatedAt,r.deleted?'削除済':'有効',r.assetId?`images/${r.assetId}.jpg`:''].map(q).join(','));
  return '\ufeff' + [head.join(','),...body].join('\r\n') + '\r\n';
}
$('x-all').onclick = () => deliver(new File([listCsv()], `経費一覧_全件_${today()}.csv`, {type:'text/csv'}), $('x-msg'));

/* ================= 設定 ================= */
let draft = [];
function renderCfg(){
  draft = cfg.bizs.map(b => ({...b}));
  if (!draft.length) draft.push(newBiz());
  drawDraft();
  $('welcome').classList.toggle('hide', saved);
  $('c-msg').innerHTML = '';
  $('c-aiurl').value = ai.url; $('c-aicode').value = ai.code;
  showLastBackup();
}
const newBiz = () => ({id:newId('b'), name:'', kind:'jigyo', tax:'men', hint:''});
function drawDraft(){
  $('c-bizs').innerHTML = draft.map((b,i) => `<div class="bizcard" data-i="${i}">
    <label for="cb-n${i}">事業の名前</label><input id="cb-n${i}" data-k="name" value="${esc(b.name)}" placeholder="例：アパート経営／〇〇板金">
    <label for="cb-k${i}">種類</label><select id="cb-k${i}" data-k="kind">${Object.entries(KIND).map(([k,v])=>`<option value="${k}"${k===b.kind?' selected':''}>${v.label}</option>`).join('')}</select>
    <label for="cb-t${i}">消費税の申告</label><select id="cb-t${i}" data-k="tax"><option value="men"${b.tax!=='ka'?' selected':''}>していない（免税事業者）</option><option value="ka"${b.tax==='ka'?' selected':''}>している（課税事業者）</option></select>
    <label for="cb-h${i}">よくある支払い（読み取りの判断用・任意）</label><input id="cb-h${i}" data-k="hint" value="${esc(b.hint||'')}" placeholder="例：塗料、パテ、自動車部品">
    <p class="note" style="margin:8px 0 0">個人のお金で払ったときの科目：${b.kind==='hojin'?'役員借入金':'事業主借'}</p>
    ${draft.length>1?`<button type="button" class="rm" data-rm="${i}">この事業を外す</button>`:''}
  </div>`).join('');
  $('c-add').classList.toggle('hide', draft.length>=4);
}
$('c-bizs').addEventListener('input', e => {
  const k = e.target.dataset.k, i = e.target.closest('.bizcard')?.dataset.i;
  if (!k || i==null) return;
  draft[i][k] = e.target.value;
  if (k==='kind') drawDraft();
});
$('c-bizs').addEventListener('click', e => {
  const i = e.target.dataset?.rm; if (i==null) return;
  const b = draft[i];
  if (rows.some(r => r.biz===b.id && !r.deleted)){ $('c-msg').innerHTML = `<div class="msg err">「${esc(b.name)}」には保存済みの経費があるので外せません。名前の変更はできます。</div>`; return; }
  draft.splice(i,1); drawDraft();
});
$('c-add').onclick = () => { draft.push(newBiz()); drawDraft(); };
$('c-save').onclick = async () => {
  const bz = draft.map(b => ({...b, name:b.name.trim()}));
  if (bz.some(b => !b.name)){ $('c-msg').innerHTML='<div class="msg err">事業の名前を入れてください</div>'; return; }
  try{
    await DB.put('kv', {bizs:bz}, 'settings');
    cfg = {bizs:bz}; saved = true; renderBizUI(); renderCfg();
    $('c-msg').innerHTML='<div class="msg good">保存しました。「撮る」から始められます。</div>';
  }catch{ $('c-msg').innerHTML='<div class="msg err">保存できませんでした</div>'; }
};
$('c-aisave').onclick = async () => {
  const url = $('c-aiurl').value.trim(), code = $('c-aicode').value.trim();
  if (url && !/^https:\/\//.test(url)){ $('c-aimsg').innerHTML='<div class="msg err">URLは https:// から始めてください</div>'; return; }
  ai = {url, code};
  await DB.put('kv', ai, 'ai');
  $('c-aimsg').innerHTML = `<div class="msg good">${url&&code?'保存しました。AI読み取りを使います。':'保存しました。簡易読み取りを使います。'}</div>`;
};

/* ================= バックアップ ================= */
async function showLastBackup(){
  const last = await DB.get('kv','lastBackup').catch(()=>null);
  $('c-last').textContent = last ? `前回のバックアップ：${new Date(last).toLocaleDateString('ja-JP')}` : 'まだバックアップを作っていません。';
  const n = rows.filter(r => !last || r.createdAt > last).length;
  const old = !last || (Date.now() - new Date(last)) > 35*864e5;
  $('backup-warn').classList.toggle('hide', !(old && n>=5));
  $('backup-warn').textContent = `バックアップしていない経費が ${n} 件あります。「設定」からバックアップを作ってください。`;
}
$('c-backup').onclick = async () => {
  const btn = $('c-backup'); btn.disabled = true; btn.textContent = '作成中…';
  try{
    const z = new JSZip();
    z.file('data.json', JSON.stringify({app:'keihi', version:1, exportedAt:new Date().toISOString(), settings:cfg, receipts:rows}, null, 1));
    z.file('keihi_list.csv', listCsv());
    for (const k of await DB.keys('images')){ const b = await DB.get('images', k); if (b) z.file(`images/${k}.jpg`, b); }
    const blob = await z.generateAsync({type:'blob', compression:'STORE'});
    await DB.put('kv', new Date().toISOString(), 'lastBackup');
    await deliver(new File([blob], `経費バックアップ_${today()}.zip`, {type:'application/zip'}), $('c-bmsg'));
    showLastBackup();
  }catch{ $('c-bmsg').innerHTML='<div class="msg err">作れませんでした。</div>'; }
  finally{ btn.disabled = false; btn.textContent = 'バックアップを作る（画像つき）'; }
};
$('c-restore').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try{
    const z = await JSZip.loadAsync(f);
    const data = JSON.parse(await z.file('data.json').async('string'));
    if (data.app!=='keihi') throw 0;
    let add = 0, upd = 0;
    for (const r of data.receipts||[]){
      const mine = rows.find(x => x.id===r.id);
      if (mine && mine.updatedAt >= r.updatedAt) continue;
      if (r.assetId){ const im = z.file(`images/${r.assetId}.jpg`); if (im) await DB.put('images', new Blob([await im.async('arraybuffer')], {type:'image/jpeg'}), r.assetId); }
      await DB.put('receipts', r); upsert(r); mine ? upd++ : add++;
    }
    if (data.settings?.bizs?.length){
      const ids = new Set(cfg.bizs.map(b=>b.id));
      cfg = {bizs:[...cfg.bizs, ...data.settings.bizs.filter(b => !ids.has(b.id))].slice(0,6)};
      await DB.put('kv', cfg, 'settings'); saved = true; renderBizUI(); renderCfg();
    }
    $('c-bmsg').innerHTML = `<div class="msg good">戻しました（追加 ${add} 件、更新 ${upd} 件）</div>`;
  }catch{ $('c-bmsg').innerHTML='<div class="msg err">このファイルは読み込めませんでした。「経費バックアップ_〜.zip」を選んでください。</div>'; }
};

/* ================= 起動 ================= */
(async () => {
  try{
    navigator.storage?.persist?.();
    const s = await DB.get('kv','settings');
    if (s?.bizs?.length){ cfg = s; saved = true; }
    const a = await DB.get('kv','ai');
    if (a) ai = {url: a.url || ai.url, code: a.code || ''};
    rows = await DB.all('receipts');
  }catch{
    $('today').innerHTML = '<span class="msg err" style="display:block">このブラウザではデータを保存できません。プライベートブラウズをやめるか、SafariやChromeで開いてください。</span>';
  }
  renderBizUI();
  showLastBackup();
  if (!saved) show('set');
  if ('serviceWorker' in navigator && location.protocol==='https:') navigator.serviceWorker.register('sw.js').catch(()=>{});
})();
}
