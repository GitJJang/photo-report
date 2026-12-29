/* 사진대지 앱 — 업체·직원용. 서버 없이 폰 안에서만 돌아간다(사진은 어디에도 올라가지 않음). */
"use strict";
const APP_VERSION = "2.1.48"; // 올릴 때 version.json 도 같은 값으로
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
const DEFAULT_RATIO = 5293179 / 3743624;

const DATA = {
  lines: [{ name: "1호선", vendor: "", stations: [] }, { name: "2호선", vendor: "", stations: [] }],
  parts: [], positions: [""],
};
const S = { jobs: [], tray: [], seq: 0, sel: null };
let tpl = null, tplInfo = null, out = null, deferredInstall = null;

/* ---------- 저장(IndexedDB): 앱을 닫았다 열어도 작업이 남게 ---------- */
const idb = () => new Promise((res, rej) => { const r = indexedDB.open("sdj-app", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function idbGet(k) { const db = await idb(); return new Promise((res, rej) => { const q = db.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
async function idbDel(k) { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction("kv", "readwrite"); t.objectStore("kv").delete(k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); }
async function idbSet(k, v) { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); }
let saveT = null;
function saveSoon() { clearTimeout(saveT); saveT = setTimeout(() => { idbSet("state", { jobs: S.jobs, tray: S.tray, seq: S.seq }).catch(() => {}); }, 400); }
const uid = () => ++S.seq;

function toast(msg, ms = 3200) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms); }

/* ---------- 이름 만들기 ---------- */
const lineOf = (j) => DATA.lines.find((l) => l.name === j.line) || DATA.lines[0];
const stationOf = (j) => (j.station === "__custom" ? (j.stationCustom || "").trim() : j.station || "");
const placeOf = (j) => [stationOf(j), j.unit ? (j.kind || "") + j.unit : ""].filter(Boolean).join(" ");
const partOf = (j) => (j.part || "").trim();
function workOf(j) {
  const bits = [j.pos, partOf(j), partOf(j) && j.count ? j.count + (j.cu || "개") : ""].filter(Boolean);
  return bits.length ? bits.join(" ") + " 교체" : "";
}
const xjob = (j) => ({ date: j.date, place: placeOf(j), work: workOf(j), status: j.status || "" });
const jobOk = (j) => j.before.length + j.after.length > 0;
const ratioOf = (key) => (tplInfo ? tplInfo[key].ratio : DEFAULT_RATIO);

/* ---------- 사진 들여오기: 크기를 줄이고 똑바로 세워 저장 ---------- */
async function exifDate(file) {
  try {
    const buf = await file.slice(0, 262144).arrayBuffer(); const v = new DataView(buf);
    if (v.getUint16(0) !== 0xffd8) return null;
    let o = 2;
    while (o < v.byteLength - 10) {
      const m = v.getUint16(o), len = v.getUint16(o + 2);
      if (m === 0xffe1 && v.getUint32(o + 4) === 0x45786966) {
        const t = o + 10, le = v.getUint16(t) === 0x4949;
        const g16 = (p) => v.getUint16(p, le), g32 = (p) => v.getUint32(p, le);
        const ifd = (off) => {
          const outv = {}, n = g16(t + off);
          for (let i = 0; i < n; i++) {
            const e = t + off + 2 + i * 12, tag = g16(e), type = g16(e + 2), cnt = g32(e + 4);
            if (tag === 0x8769) outv.exif = g32(e + 8);
            if ((tag === 0x9003 || tag === 0x0132) && type === 2) {
              const p = cnt > 4 ? t + g32(e + 8) : e + 8; let s = "";
              for (let k = 0; k < 19 && p + k < v.byteLength; k++) s += String.fromCharCode(v.getUint8(p + k));
              outv[tag] = s;
            }
          }
          return outv;
        };
        const i0 = ifd(g32(t + 4)); let d = i0.exif ? ifd(i0.exif)[0x9003] : null; d = d || i0[0x0132];
        const mm = d && d.match(/(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
        return mm ? new Date(+mm[1], mm[2] - 1, +mm[3], +mm[4], +mm[5], +mm[6]) : null;
      }
      if ((m & 0xff00) !== 0xff00) break;
      o += 2 + len;
    }
  } catch (e) {}
  return null;
}
/* 사진 형식은 이름·type이 아니라 파일 머리 바이트로 판별 (폰마다 type이 비어 있거나 확장자가 없는 경우가 있음) */
async function sniffKind(file) {
  try {
    const b = new Uint8Array(await file.slice(0, 16).arrayBuffer()), t = (i, n) => String.fromCharCode(...b.slice(i, i + n));
    if (b[0] === 0xff && b[1] === 0xd8) return "jpeg";
    if (t(1, 3) === "PNG") return "png";
    if (t(0, 4) === "RIFF" && t(8, 4) === "WEBP") return "webp";
    if (t(0, 3) === "GIF") return "gif";
    if (t(0, 2) === "BM") return "bmp";
    if (t(4, 4) === "ftyp" && /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|avif|avis)/.test(t(8, 4))) return /^avi/.test(t(8, 4)) ? "avif" : "heic";
  } catch (e) {}
  return "";
}
/* 고효율 사진(HEIC) 변환: 별도 스레드에서 하고, 60초 안에 안 끝나면 끊는다(예전 변환기는 일부 사진에서 끝없이 멈췄음) */
let heicW = null, heicSeq = 0, heicIdle = 0;
function dropHeic() { clearTimeout(heicIdle); if (heicW) heicW.terminate(); heicW = null; }
function heicBitmap(buf) {
  clearTimeout(heicIdle);
  if (!heicW) heicW = new Worker("vendor/heic-worker.js");
  const w = heicW, id = ++heicSeq;
  return new Promise((ok, no) => {
    const fail = (k, m) => { dropHeic(); no(Object.assign(new Error(m || k), { k })); };
    const t = setTimeout(() => fail("time", "60초 초과"), 60000);
    w.onmessage = (e) => { if (e.data.id !== id) return; clearTimeout(t); if (e.data.err) return fail(e.data.err, e.data.msg); heicIdle = setTimeout(dropHeic, 20000); ok(e.data.bmp); };
    w.onerror = (e) => { clearTimeout(t); fail("lib", e.message || "worker"); };
    w.postMessage({ id, buf }, [buf]);
  });
}
async function decodeImg(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: "from-image" }); } catch (e) {}
  try { return await createImageBitmap(blob); } catch (e) {}
  const u = URL.createObjectURL(blob);
  try { const im = new Image(); im.decoding = "async"; im.src = u; await im.decode(); return im; } finally { setTimeout(() => URL.revokeObjectURL(u), 3000); }
}
async function importFile(file) {
  // 구글 포토·삼성 클라우드처럼 폰에 원본이 없는 사진은 고를 수는 있어도 읽기가 막힐 수 있다 → 먼저 읽어 본다
  let buf; try { buf = await file.arrayBuffer(); } catch (e) { throw photoErr(file, "", "폰에 원본이 없는 사진 같아요. 갤러리에서 사진을 한 번 열어 내려받은 뒤 다시 골라 주세요.", e); }
  if (!buf.byteLength) throw photoErr(file, "", "빈 파일이에요. 갤러리에서 사진을 한 번 열어 내려받은 뒤 다시 골라 주세요.");
  const src = new Blob([buf], { type: file.type || "" });
  const exif = await exifDate(src);
  const kind = await sniffKind(src);
  let bmp;
  try { bmp = await decodeImg(src); }
  catch (e) {
    if (kind !== "heic" && kind !== "avif") throw photoErr(file, kind, "사진으로 열 수 없는 파일이에요.", e);
    toast("고효율 사진(HEIC)을 변환하는 중…", 60000);
    try { bmp = await heicBitmap(buf); }
    catch (e2) { throw photoErr(file, kind, e2.k === "lib" ? "변환 도구를 받지 못했어요. 인터넷 연결을 확인하고 다시 넣어 주세요." : "고효율 사진 변환에 실패했어요.", e2); }
  }
  const bw = bmp.width || bmp.naturalWidth, bh = bmp.height || bmp.naturalHeight;
  const sc = Math.min(1, 2200 / Math.max(bw, bh));
  const w = Math.round(bw * sc), h = Math.round(bh * sc);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  c.getContext("2d").drawImage(bmp, 0, 0, w, h); if (bmp.close) bmp.close();
  const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
  if (!blob) throw new Error("사진을 처리하지 못했어요(" + (file.name || "이름 없음") + "). 사진이 너무 클 수 있어요.");
  return { id: uid(), blob, name: file.name || "사진.jpg", w, h, time: (exif || (file.lastModified ? new Date(file.lastModified) : new Date())).getTime(), rot: null, pan: { cx: 0.5, cy: 0.5, z: 1 } };
}
/* 실패하면 원인을 바로 알 수 있게 파일 정보까지 한 화면에 보여준다(동료가 캡처해서 보내면 됨) */
function photoErr(file, kind, why, e) {
  const er = new Error(why);
  er.info = `${file.name || "이름 없음"} / ${kind || file.type || "형식 모름"} / ${(file.size / 1048576).toFixed(1)}MB${e ? " / " + String(e.message || e.name || e).slice(0, 80) : ""}`;
  return er;
}
async function importMany(files) {
  const out2 = [], bad = [];
  for (const f of files) {
    try { out2.push(await importFile(f)); } catch (e) { bad.push(e); }
  }
  if (bad.length) {
    $("#toast").hidden = true;
    const br = (/(SamsungBrowser|KAKAOTALK|NAVER|CriOS|Chrome|Version)\/[\d.]+/.exec(navigator.userAgent) || [""])[0], os = (/Android [\d.]+|iPhone OS [\d_]+/.exec(navigator.userAgent) || [""])[0];
    alert(`사진 ${files.length}장 중 ${bad.length}장을 넣지 못했어요.\n\n${[...new Set(bad.map((e) => e.message))].join("\n")}\n\n[원인 확인용 · 이 화면을 캡처해 주세요]\n${bad.slice(0, 3).map((e) => e.info || "").join("\n")}\n앱 ${APP_VERSION} / ${os} / ${br}`);
  }
  return out2;
}

/* ---------- 칸에 맞춰 그리기(회전·위치·확대) ---------- */
const decoded = new Map();
async function rotated(p, rot) {
  const key = p.id + "|" + rot;
  if (decoded.has(key)) { const v = decoded.get(key); decoded.delete(key); decoded.set(key, v); return v; }
  const pr = (async () => {
    const bmp = await createImageBitmap(p.blob);
    const w = bmp.width, h = bmp.height, c = document.createElement("canvas");
    if (rot % 180) { c.width = h; c.height = w; } else { c.width = w; c.height = h; }
    const x = c.getContext("2d"); x.translate(c.width / 2, c.height / 2); x.rotate((rot * Math.PI) / 180); x.drawImage(bmp, -w / 2, -h / 2, w, h); bmp.close();
    return c;
  })();
  decoded.set(key, pr);
  while (decoded.size > 8) decoded.delete(decoded.keys().next().value);
  return pr;
}
function effRot(p, target) {
  if (p.rot != null) return p.rot;
  const a = p.w / p.h, d0 = Math.abs(Math.log(a / target)), d90 = Math.abs(Math.log(1 / a / target));
  return d90 + 0.05 < d0 ? 270 : 0;
}
async function drawFill(ctx, p, dx, dy, dw, dh) {
  const rot = effRot(p, dw / dh); p.lastRot = rot;
  const r = await rotated(p, rot), pn = p.pan || (p.pan = { cx: 0.5, cy: 0.5, z: 1 });
  const t = dw / dh; let sw = r.width, sh = r.height;
  if (sw / sh > t) sw = sh * t; else sh = sw / t;
  sw /= pn.z; sh /= pn.z;
  const sx = pn.cx * r.width - sw / 2, sy = pn.cy * r.height - sh / 2;
  const ix0 = Math.max(0, sx), iy0 = Math.max(0, sy), ix1 = Math.min(r.width, sx + sw), iy1 = Math.min(r.height, sy + sh);
  ctx.save(); ctx.fillStyle = "#fff"; ctx.fillRect(dx, dy, dw, dh);
  if (ix1 > ix0 && iy1 > iy0) { const k = dw / sw; ctx.drawImage(r, ix0, iy0, ix1 - ix0, iy1 - iy0, dx + (ix0 - sx) * k, dy + (iy0 - sy) * k, (ix1 - ix0) * k, (iy1 - iy0) * k); }
  ctx.restore();
  return { p, x: dx, y: dy, w: dw, h: dh, perX: sw / dw / r.width, perY: sh / dh / r.height };
}
async function paintSlot(cv, j, key) {
  const W = cv.width, H = cv.height, arr = j[key], x = cv.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, W, H);
  const rects = [];
  if (arr.length >= 2) {
    const g = Math.max(2, Math.round(W * 0.006));
    if (j.layout === "h") { const w1 = Math.floor((W - g) / 2); rects.push(await drawFill(x, arr[0], 0, 0, w1, H), await drawFill(x, arr[1], w1 + g, 0, W - w1 - g, H)); }
    else { const h1 = Math.floor((H - g) / 2); rects.push(await drawFill(x, arr[0], 0, 0, W, h1), await drawFill(x, arr[1], 0, h1 + g, W, H - h1 - g)); }
  } else if (arr.length === 1) rects.push(await drawFill(x, arr[0], 0, 0, W, H));
  return rects;
}
async function slotBytes(j, key) {
  const W = 1600, c = document.createElement("canvas"); c.width = W; c.height = Math.round(W / ratioOf(key));
  await paintSlot(c, j, key);
  const b = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.88));
  return new Uint8Array(await b.arrayBuffer());
}

/* ---------- 작업 카드 ---------- */
function newJob(from) {
  const last = from || S.jobs[S.jobs.length - 1];
  const lineName = (last && last.line) || localStorage.getItem("sdj-line") || "1호선";
  return {
    id: uid(), date: (last && last.date) || ymd(new Date()), line: lineName, station: (last && last.station) || "", stationCustom: (last && last.stationCustom) || "",
    kind: (last && last.kind) || "ES", unit: "", pos: "", part: "", partSpec: "", count: 1, cu: (last && last.cu) || "개", status: "", layout: "v", before: [], after: [],
  };
}
/* 자재표(재고 데이터) 단위 중 실사용 빈도순 - "식"은 제외 */
const CU_OPTS = ["개", "set", "대", "meter", "장", "통", "조"];
const cuOptions = (sel) => CU_OPTS.map((u) => `<option${u === (sel || "개") ? " selected" : ""}>${u}</option>`).join("");
const unitOptions = (sel) => `<option value="">호기</option>` + Array.from({ length: 40 }, (_, i) => `<option${String(i + 1) === String(sel) ? " selected" : ""}>${i + 1}</option>`).join("");
const stationOptions = (j) => `<option value="">역 선택</option>` + lineOf(j).stations.map((s) => `<option${s === j.station ? " selected" : ""}>${esc(s)}</option>`).join("") + `<option value="__custom"${j.station === "__custom" ? " selected" : ""}>기타(직접 입력)</option>`;
const posOptions = (j) => DATA.positions.map((s) => `<option value="${esc(s)}"${s === j.pos ? " selected" : ""}>${s ? esc(s) : "위치 없음"}</option>`).join("");

function slotHtml(j, key, label) {
  const arr = j[key], has = arr.length > 0, target = S.sel != null;
  const inner = target ? `<span>👆 여기에 넣기</span>` : has ? `<canvas data-cv="${key}"></canvas>` : `<span>＋ 사진 넣기</span><input type="file" accept="image/*" multiple data-pick="${key}" aria-label="${label} 사진 고르기">`;
  return `<div class="slot"><div class="cap">${label}<small>${arr.length ? arr.length + "장" : ""}</small></div>
    <div class="tile${has ? " has" : ""}${target ? " target" : ""}" data-act="tile" data-key="${key}" style="--ratio:${ratioOf(key)}">${inner}</div>
    <div class="slotbtns">
      ${has ? `<button class="btn" data-act="adjust" data-key="${key}">위치</button>` : ""}
      <label class="btn">＋사진<input type="file" accept="image/*" multiple data-pick="${key}" aria-label="${label} 사진 추가"></label>
      <label class="btn" title="바로 촬영">📷<input type="file" accept="image/*" capture="environment" data-pick="${key}" aria-label="${label} 촬영"></label>
      ${has ? `<button class="btn danger" data-act="clearslot" data-key="${key}">비우기</button>` : ""}
    </div></div>`;
}
function jobHtml(j, i) {
  const l = lineOf(j);
  return `<section class="card" data-id="${j.id}">
    <h2>작업 ${i + 1} <span class="sum"></span><button class="link" data-act="dup" title="사진 빼고 그대로 복사">복제</button><button class="link" data-act="del">삭제</button></h2>
    <label class="f">날짜</label>
    <input type="date" data-f="date" value="${j.date.slice(0, 4)}-${j.date.slice(4, 6)}-${j.date.slice(6, 8)}">
    <label class="f">노선</label>
    <div class="seg">${DATA.lines.map((x) => `<button data-act="line" data-v="${esc(x.name)}" class="${x.name === j.line ? "on" : ""}">${esc(x.name)}</button>`).join("")}</div>
    <div class="vendor">${l.vendor ? "담당 업체: " + esc(l.vendor) : ""}</div>
    <label class="f">역</label>
    <select data-f="station">${stationOptions(j)}</select>
    <input type="text" data-f="stationCustom" placeholder="역 이름" value="${esc(j.stationCustom)}" style="margin-top:8px" ${j.station === "__custom" ? "" : "hidden"}>
    <label class="f">호기</label>
    <div class="grid2"><div class="seg">${["EL", "ES"].map((k) => `<button data-act="kind" data-v="${k}" class="${k === j.kind ? "on" : ""}">${k}</button>`).join("")}</div>
    <select data-f="unit" aria-label="호기 번호">${unitOptions(j.unit)}</select></div>
    <label class="f">작업</label>
    <select data-f="pos" aria-label="위치">${posOptions(j)}</select>
    <div class="row" style="margin-top:8px"><input type="text" data-f="part" placeholder="부품명 (예: 가압롤러)" value="${esc(j.part)}" autocomplete="off" style="flex:1;min-width:0"><button class="btn" data-act="findpart" style="flex:none">🔍 부품 찾기</button></div>
    ${j.partSpec ? `<button class="chip" data-act="addspec">규격 붙이기 ＋ (${esc(j.partSpec)})</button>` : ""}
    <div class="grid2" style="margin-top:8px">
      <div class="stepper"><button data-act="cminus" aria-label="개수 줄이기">－</button><span>${j.count}</span><select data-f="cu" aria-label="단위" style="border:none;background:transparent;font:inherit;padding:0 2px">${cuOptions(j.cu)}</select><button data-act="cplus" aria-label="개수 늘리기">＋</button></div>
      <select data-f="status" aria-label="상태"><option value="">교체</option><option${j.status === "수선구매" ? " selected" : ""}>수선구매</option><option${j.status === "중보수" ? " selected" : ""}>중보수</option></select>
    </div>
    <div class="preview"></div>
    <button class="btn" data-act="preview" style="margin-top:8px">🔍 사진대지 미리보기</button>
    <div class="slots">${slotHtml(j, "before", "교체 전")}${slotHtml(j, "after", "교체 후")}</div>
    <div class="warn"></div>
  </section>`;
}
function updateCard(card, j) {
  const place = placeOf(j), work = workOf(j);
  $(".sum", card).textContent = [place, work].filter(Boolean).join(" · ");
  $(".preview", card).innerHTML = `<b>엑셀 장소</b>${esc(place) || "—"}<b style="margin-top:4px">작업명</b>${esc(work) || "—"}<b style="margin-top:4px">파일명</b>${esc(XlsmCore.reportName(xjob(j)))}`;
  const miss = [];
  if (!stationOf(j)) miss.push("역"); if (!j.unit) miss.push("호기"); if (!partOf(j)) miss.push("부품");
  if (!j.before.length) miss.push("교체 전 사진"); if (!j.after.length) miss.push("교체 후 사진");
  $(".warn", card).textContent = miss.length ? "비어 있음: " + miss.join(", ") + " (비워도 만들 수 있어요)" : "";
  $(".stepper span", card).textContent = j.count;
}
let paintTok = 0;
async function paintCards() {
  const tok = ++paintTok;
  for (const cv of document.querySelectorAll("canvas[data-cv]")) {
    const card = cv.closest(".card"), j = S.jobs.find((x) => x.id === +card.dataset.id); if (!j) continue;
    const key = cv.dataset.cv; cv.width = 640; cv.height = Math.round(640 / ratioOf(key));
    try { await paintSlot(cv, j, key); } catch (e) {}
    if (tok !== paintTok) return;
  }
}
let trayUrls = [];
$("#bulkPick").addEventListener("change", async (e) => {
  const files = [...e.target.files]; e.target.value = ""; if (!files.length) return;
  toast(`사진 ${files.length}장 불러오는 중…`, 8000);
  const ph = await importMany(files); S.tray.push(...ph); $("#toast").hidden = true;
  if (ph.length) toast(`사진 ${ph.length}장이 위에 담겼어요. 사진을 누르고 교체 전/후 칸을 누르세요.`, 5000);
  renderJobs();
});
function renderTray() {
  trayUrls.forEach((u) => URL.revokeObjectURL(u)); trayUrls = [];
  const t = $("#tray"); t.hidden = !S.tray.length; if (!S.tray.length) return;
  t.innerHTML = `<div class="t"><b>받은 사진 ${S.tray.length}장</b> — 사진을 누른 뒤 아래 <b>교체 전/후 칸</b>을 누르세요. ${S.sel != null ? '<button class="link" id="trayCancel">선택 취소</button>' : ""}</div><div class="strip">${S.tray.map((p) => { const u = URL.createObjectURL(p.blob); trayUrls.push(u); return `<img src="${u}" data-tray="${p.id}" class="${p.id === S.sel ? "sel" : ""}" alt="받은 사진">`; }).join("")}</div>`;
}
function renderJobs() {
  const box = $("#jobs");
  box.innerHTML = S.jobs.length ? S.jobs.map(jobHtml).join("") : `<div class="panel"><div class="empty">${IC.photo}<b style="color:var(--ink)">아직 작업이 없어요</b><br>아래 <b>＋ 새 작업</b>을 누르고 역·호기·부품을 고른 뒤<br>교체 전·후 사진을 넣으면 사진대지가 만들어져요.</div></div>`;
  S.jobs.forEach((j) => updateCard($(`.card[data-id="${j.id}"]`), j));
  $("#cnt").textContent = S.jobs.length ? `${S.jobs.length}건` : "";
  const ready = S.jobs.filter(jobOk).length; $("#make").textContent = ready ? `사진대지 만들기 (${ready}건)` : "사진대지 만들기";
  renderTray(); paintCards(); saveSoon();
}
const jobOfEl = (e) => { const c = e.target.closest(".card"); return c ? { card: c, j: S.jobs.find((x) => x.id === +c.dataset.id) } : {}; };

/* 사진 넣기: 한 칸에는 최대 2장(위아래로 합쳐 한 장처럼) */
function putPhotos(j, key, photos) {
  const room = 2 - j[key].length;
  if (room <= 0) { toast("한 칸에는 사진 2장까지예요. 먼저 '비우기'를 누르세요."); return 0; }
  const take = photos.slice(0, room); j[key].push(...take);
  if (photos.length > take.length) toast(`한 칸에는 2장까지라 ${take.length}장만 넣었어요.`);
  return take.length;
}

const jobsEl = $("#jobs");
jobsEl.addEventListener("change", async (e) => {
  const { card, j } = jobOfEl(e); if (!j) return;
  const t = e.target;
  if (t.dataset.pick) {
    const files = [...t.files]; t.value = ""; if (!files.length) return;
    toast("사진 불러오는 중…", 8000);
    const ph = await importMany(files); if (!ph.length) return;
    putPhotos(j, t.dataset.pick, ph); $("#toast").hidden = true; renderJobs(); return;
  }
  const f = t.dataset.f; if (!f) return;
  if (f === "date") j.date = t.value.replace(/-/g, "");
  else j[f] = t.value;
  if (f === "station") { $(`[data-f="stationCustom"]`, card).hidden = t.value !== "__custom"; }
  updateCard(card, j); saveSoon();
  $("#cnt").textContent = `${S.jobs.length}건`;
});
jobsEl.addEventListener("input", (e) => {
  const { card, j } = jobOfEl(e); if (!j) return;
  const f = e.target.dataset.f; if (f === "stationCustom" || f === "part") { j[f] = e.target.value; if (f === "part") j.partSpec = ""; updateCard(card, j); saveSoon(); }
});
jobsEl.addEventListener("click", (e) => {
  const { card, j } = jobOfEl(e); if (!j) return;
  const b = e.target.closest("[data-act]"); if (!b || e.target.closest("input[type=file]")) return;
  const act = b.dataset.act, key = b.dataset.key;
  if (act === "line") {
    j.line = b.dataset.v; localStorage.setItem("sdj-line", j.line);
    if (j.station !== "__custom" && !lineOf(j).stations.includes(j.station)) j.station = "";
    const keepScroll = scrollY; renderJobs(); scrollTo(0, keepScroll);
  } else if (act === "kind") { j.kind = b.dataset.v; $$seg(b); updateCard(card, j); saveSoon(); }
  else if (act === "cplus") { j.count = Math.min(99, j.count + 1); updateCard(card, j); saveSoon(); }
  else if (act === "cminus") { j.count = Math.max(1, j.count - 1); updateCard(card, j); saveSoon(); }
  else if (act === "del") { if (j.before.length + j.after.length && !b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "정말 삭제?"; setTimeout(() => { b.dataset.sure = ""; b.textContent = "삭제"; }, 3500); return; } S.jobs = S.jobs.filter((x) => x !== j); renderJobs(); }
  else if (act === "dup") { const c = newJob(j); Object.assign(c, { unit: j.unit, pos: j.pos, part: j.part, count: j.count, cu: j.cu, status: j.status, layout: j.layout }); S.jobs.splice(S.jobs.indexOf(j) + 1, 0, c); renderJobs(); toast("복제했어요. 호기와 사진만 바꾸세요."); }
  else if (act === "findpart") openParts(j);
  else if (act === "addspec") { if (j.partSpec) { j.part = (partOf(j) + " (" + j.partSpec + ")").trim(); j.partSpec = ""; const y = scrollY; renderJobs(); scrollTo(0, y); } }
  else if (act === "clearslot") { j[key] = []; renderJobs(); }
  else if (act === "adjust") openAdjust(j, key);
  else if (act === "preview") openPreview(j);
  else if (act === "tile") {
    if (S.sel == null) return;
    const idx = S.tray.findIndex((p) => p.id === S.sel); if (idx < 0) return;
    if (putPhotos(j, key, [S.tray[idx]])) S.tray.splice(idx, 1);
    S.sel = null; renderJobs();
  }
});
function $$seg(b) { [...b.parentElement.children].forEach((x) => x.classList.toggle("on", x === b)); }
$("#tray").addEventListener("click", (e) => {
  const img = e.target.closest("[data-tray]");
  if (img) { const id = +img.dataset.tray; S.sel = S.sel === id ? null : id; renderJobs(); return; }
  if (e.target.id === "trayCancel") { S.sel = null; renderJobs(); }
});
$("#addJob").onclick = () => { const j = newJob(); S.jobs.push(j); renderJobs(); const c = $(`.card[data-id="${j.id}"]`); c && c.scrollIntoView({ behavior: "smooth", block: "start" }); };

/* ---------- 위치 맞추기 창 ---------- */
let adj = null;
function openAdjust(j, key) {
  adj = { j, key, rects: [], busy: false, again: false };
  $("#adjBox").style.setProperty("--ratio", ratioOf(key));
  $("#adjTitle").textContent = (key === "before" ? "교체 전" : "교체 후") + " 사진 위치 맞추기";
  const cv = $("#adjCv"); cv.width = 1000; cv.height = Math.round(1000 / ratioOf(key));
  $("#adjBack").hidden = false; adjDraw();
}
async function adjDraw() {
  if (!adj) return; if (adj.busy) { adj.again = true; return; }
  adj.busy = true;
  try {
    const cv = $("#adjCv"); adj.rects = await paintSlot(cv, adj.j, adj.key);
    $("#adjBox").querySelectorAll(".pg").forEach((x) => x.remove());
    for (const r of adj.rects) {
      const g = document.createElement("span"); g.className = "pg"; g.dataset.pid = r.p.id;
      g.style.left = (r.x / cv.width) * 100 + "%"; g.style.top = (r.y / cv.height) * 100 + "%";
      g.innerHTML = `<button data-a="rot" aria-label="회전">↻</button><button data-a="in" aria-label="확대">＋</button><button data-a="out" aria-label="축소">－</button>`;
      $("#adjBox").appendChild(g);
    }
  } finally { adj.busy = false; if (adj.again) { adj.again = false; adjDraw(); } }
}
$("#adjBox").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-a]"); if (!b || !adj) return;
  const p = adj.j[adj.key].find((x) => x.id === +b.closest(".pg").dataset.pid); if (!p) return;
  if (b.dataset.a === "rot") { p.rot = (((p.rot == null ? p.lastRot || 0 : p.rot) + 90) % 360); p.pan = { cx: 0.5, cy: 0.5, z: 1 }; }
  else p.pan.z = Math.min(5, Math.max(0.4, p.pan.z * (b.dataset.a === "in" ? 1.15 : 1 / 1.15)));
  adjDraw();
});
(function setupAdjPointer() {
  const cv = $("#adjCv"), ptrs = new Map(); let target = null, lastD = 0;
  const at = (e) => { const b = cv.getBoundingClientRect(), s = cv.width / b.width; return { x: (e.clientX - b.left) * s, y: (e.clientY - b.top) * s }; };
  const hit = (p) => adj && adj.rects.find((r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h);
  const dist = () => { const [a, b] = [...ptrs.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  cv.addEventListener("pointerdown", (e) => { if (!adj) return; cv.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, at(e)); if (ptrs.size === 1) target = hit(at(e)); else if (ptrs.size === 2) lastD = dist(); });
  cv.addEventListener("pointermove", (e) => {
    if (!adj || !ptrs.has(e.pointerId)) return;
    const prev = ptrs.get(e.pointerId), cur = at(e); ptrs.set(e.pointerId, cur);
    if (ptrs.size === 1 && target) {
      const pn = target.p.pan; pn.cx = Math.min(1, Math.max(0, pn.cx - (cur.x - prev.x) * target.perX)); pn.cy = Math.min(1, Math.max(0, pn.cy - (cur.y - prev.y) * target.perY)); adjDraw();
    } else if (ptrs.size === 2 && lastD) {
      const d = dist(), [a, b] = [...ptrs.values()], tg = target || hit({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      if (tg) { tg.p.pan.z = Math.min(5, Math.max(0.4, tg.p.pan.z * (d / lastD))); lastD = d; adjDraw(); }
    }
  });
  const up = (e) => { ptrs.delete(e.pointerId); if (ptrs.size < 2) lastD = 0; if (!ptrs.size) target = null; };
  cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
  cv.addEventListener("wheel", (e) => { if (!adj) return; e.preventDefault(); const t = hit(at(e)); if (t) { t.p.pan.z = Math.min(5, Math.max(0.4, t.p.pan.z * (e.deltaY < 0 ? 1.1 : 1 / 1.1))); adjDraw(); } }, { passive: false });
})();
$("#adjDone").onclick = () => { $("#adjBack").hidden = true; adj = null; renderJobs(); };

/* ---------- 사진대지 미리보기 (실제 양식에 들어갈 모양 그대로) ---------- */
async function openPreview(j) {
  const xj = xjob(j);
  const d = /^\d{8}$/.test(j.date || "") ? `${j.date.slice(0, 4)}-${j.date.slice(4, 6)}-${j.date.slice(6, 8)}` : j.date || "";
  $("#prevInfo").innerHTML = `<span><b>날짜</b>${esc(d)}</span><span><b>장소</b>${esc(xj.place) || "—"}</span><span><b>작업</b>${esc(xj.work) || "—"}</span>`;
  $("#prevMore").innerHTML = "";
  $("#prevAct").innerHTML = `<button class="btn" id="prevToCard" data-id="${j.id}">✏️ 이 작업 카드에서 수정</button>`;
  $("#prevBack").hidden = false;
  for (const [key, cv] of [["before", $("#prevBefore")], ["after", $("#prevAfter")]]) {
    cv.width = 640; cv.height = Math.round(640 / ratioOf(key));
    try { await paintSlot(cv, j, key); } catch (e) {}
  }
}
$("#prevClose").onclick = () => { $("#prevBack").hidden = true; };
/* 만든 사진대지의 미리보기용 작은 사진을 폰에 보관(최근 60건) → 나중에 이력에서 다시 볼 수 있게 */
async function savePrev(id, j, xj) {
  try {
    const o = { date: j.date || "", place: xj.place || "", work: xj.work || "" };
    for (const k of ["before", "after"]) {
      const c = document.createElement("canvas"); c.width = 640; c.height = Math.round(640 / ratioOf(k));
      await paintSlot(c, j, k); o[k] = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.75));
    }
    const m = (await idbGet("hprev").catch(() => null)) || {}; m[id] = o;
    const ks = Object.keys(m); ks.slice(0, Math.max(0, ks.length - 60)).forEach((k) => delete m[k]);
    await idbSet("hprev", m);
  } catch (e) {}
}
const ymdDash = (s) => (/^\d{8}$/.test(String(s || "")) ? `${String(s).slice(0, 4)}-${String(s).slice(4, 6)}-${String(s).slice(6, 8)}` : String(s || ""));
let prevList = [];
async function showPrevRec(i) {
  const r = prevList[i]; if (!r) return;
  const p = ((await idbGet("hprev").catch(() => null)) || {})[r.id];
  const place = (p && p.place) || [r.station, r.unit ? (r.kind || "") + r.unit : ""].filter(Boolean).join(" ");
  const work = (p && p.work) || [r.part, (+r.count || 1) + (r.cu || "개"), r.status].filter(Boolean).join(" ");
  $("#prevInfo").innerHTML = `<span><b>날짜</b>${esc(ymdDash(r.date))}</span><span><b>장소</b>${esc(place) || "—"}</span><span><b>작업</b>${esc(work) || "—"}</span>`;
  for (const [k, cv] of [["before", $("#prevBefore")], ["after", $("#prevAfter")]]) {
    cv.width = 640; cv.height = Math.round(640 / ratioOf(k));
    const x = cv.getContext("2d"); x.fillStyle = "#f1f3f6"; x.fillRect(0, 0, cv.width, cv.height);
    if (p && p[k]) { try { const bm = await createImageBitmap(p[k]); x.drawImage(bm, 0, 0, cv.width, cv.height); } catch (e) {} }
    else { x.fillStyle = "#8a94a6"; x.font = "28px sans-serif"; x.textAlign = "center"; x.fillText(r.fileUrl ? "아래 '파일 열기'로 확인" : "사진은 만든 사람 폰에만 있어요", cv.width / 2, cv.height / 2); }
  }
  const nav = prevList.length > 1 ? `<div style="display:flex;align-items:center;justify-content:center;gap:12px;margin:8px 0"><style>#prevMore [data-pv]{flex:1}</style><button class="btn" data-pv="${i - 1}" ${i ? "" : "disabled"}>◀</button><b>${i + 1} / ${prevList.length}</b><button class="btn" data-pv="${i + 1}" ${i < prevList.length - 1 ? "" : "disabled"}>▶</button></div>` : "";
  $("#prevAct").innerHTML = `<button class="btn" data-act="edit" data-i="${i}">✏️ 수정</button><button class="btn danger" data-act="del" data-i="${i}">🗑 삭제</button>`;
  $("#prevMore").innerHTML = nav + `<p class="note">${r.maker ? "작성자 " + esc(r.maker) : ""}</p>` + (r.fileUrl ? `<button class="btn" data-url="${esc(r.fileUrl)}" style="width:100%;margin-bottom:8px">📄 사무실에 올린 사진대지 파일 열기</button>` : "");
  $("#prevBack").hidden = false;
  const kept = await findKept(r.id);
  if (prevList[i] !== r || !$("#prevMore")) return;
  if (kept) $("#prevMore").insertAdjacentHTML("afterbegin", `<button class="btn primary" data-resend="${esc(kept.key)}" style="width:100%;margin:8px 0">📤 이 사진대지 다시 보내기 (밴드)</button>`);
  else if (p) $("#prevMore").insertAdjacentHTML("beforeend", `<p class="note">원본 파일은 폰에 남아 있지 않아요 (최근 7일·5묶음까지만 보관, 2.1.36 이전에 만든 건 보관 안 됨).</p>`);
}
$("#prevMore").addEventListener("click", (e) => {
  const b = e.target.closest("[data-pv],[data-url],[data-resend]"); if (!b) return;
  if (b.dataset.resend) return reopenKept(b.dataset.resend);
  if (b.dataset.url) window.open(b.dataset.url, "_blank"); else showPrevRec(+b.dataset.pv);
});
function openHistPrev(list, i) { prevList = list.slice(); showPrevRec(i || 0); }
$("#prevAct").addEventListener("click", async (e) => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.id === "prevToCard") { $("#prevBack").hidden = true; const c = document.querySelector(`.card[data-id="${b.dataset.id}"]`); if (c) c.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
  const i = +b.dataset.i, r = prevList[i]; if (!r) return;
  if (b.dataset.act === "edit") return openEdit(i);
  if (b.dataset.act === "del") {
    if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "정말 삭제? 한 번 더 누르세요"; setTimeout(() => { b.dataset.sure = ""; b.textContent = "🗑 삭제"; }, 3500); return; }
    await deleteHistRec(r); prevList.splice(i, 1);
    if (prevList.length) showPrevRec(Math.min(i, prevList.length - 1)); else $("#prevBack").hidden = true;
    renderHist(); renderPhotoRecent(); toast("삭제했어요. 다른 폰에도 반영돼요.", 3500);
  }
});
let editIdx = -1;
function openEdit(i) {
  const r = prevList[i]; if (!r) return; editIdx = i;
  $("#eLine").innerHTML = ((DATA.lines || []).map((l) => l.name)).concat(r.line && !(DATA.lines || []).some((l) => l.name === r.line) ? [r.line] : []).map((n) => `<option${n === r.line ? " selected" : ""}>${esc(n)}</option>`).join("");
  $("#eStnList").innerHTML = [...new Set((DATA.lines || []).flatMap((l) => l.stations || []))].map((n) => `<option value="${esc(n)}">`).join("");
  $("#ePartList").innerHTML = [...new Set((PARTS || []).map((p) => p.n))].slice(0, 800).map((n) => `<option value="${esc(n)}">`).join("");
  $("#eDate").value = /^\d{8}$/.test(String(r.date || "")) ? `${r.date.slice(0, 4)}-${r.date.slice(4, 6)}-${r.date.slice(6, 8)}` : "";
  $("#eStn").value = r.station || ""; $("#eKind").value = r.kind || ""; $("#eUnit").value = r.unit || "";
  $("#ePart").value = r.part || ""; $("#eCnt").value = r.count || 1; $("#eCu").value = r.cu || "개"; $("#eStat").value = r.status || "";
  $("#eNote").textContent = "기록(역·부품·개수 등)만 바뀌어요. 이미 사무실에 올린 사진대지 파일은 그대로예요." + (r.maker ? ` · 작성자 ${r.maker}` : "");
  $("#editBack").hidden = false;
}
$("#eCancel").onclick = () => ($("#editBack").hidden = true);
$("#eSave").onclick = async () => {
  const r = prevList[editIdx]; if (!r) return;
  const stn = $("#eStn").value.trim(), part = $("#ePart").value.trim(), cnt = parseInt($("#eCnt").value, 10), date = $("#eDate").value.replace(/-/g, "");
  if (!/^\d{8}$/.test(date)) return toast("날짜를 골라 주세요.");
  if (!stn) return toast("역을 입력해 주세요.");
  if (!part) return toast("부품을 입력해 주세요.");
  if (!(cnt >= 1)) return toast("개수는 1 이상으로 넣어 주세요.");
  const rec = await saveHistEdit(r, { date, line: $("#eLine").value, station: stn, kind: $("#eKind").value, unit: $("#eUnit").value.trim(), part, count: cnt, cu: $("#eCu").value.trim() || "개", status: $("#eStat").value.trim() });
  prevList[editIdx] = rec; $("#editBack").hidden = true; showPrevRec(editIdx); renderHist(); renderPhotoRecent(); toast("수정했어요. 다른 폰에도 반영돼요.", 3500);
};

/* ---------- 만들기·보내기 ---------- */
const uniqueIn = (set, name) => { let n = name, k = 2; while (set.has(n)) n = name.replace(/(\.\w+)$/, ` (${k++})$1`); set.add(n); return n; };
let making = false;
$("#make").onclick = async () => {
  if (making) return;
  const ready = S.jobs.filter(jobOk);
  if (!ready.length) { toast("교체 전/후 사진을 한 장이라도 넣은 작업이 없어요."); return; }
  if (!tpl) { toast("양식을 아직 불러오지 못했어요. 잠시 뒤 다시 눌러 주세요."); return; }
  making = true; const btn = $("#make"); btn.disabled = true;
  try {
    const zip = new JSZip(), names = new Set(), pn = new Set(), lines = [], parts = [];
    const histIds = ready.map((_, i) => Date.now() + "-" + i + "-" + Math.floor(Math.random() * 1000));
    for (let i = 0; i < ready.length; i++) {
      const j = ready[i], xj = xjob(j); btn.textContent = `만드는 중… (${i + 1}/${ready.length})`;
      const name = uniqueIn(names, XlsmCore.reportName(xj));
      const xb = await XlsmCore.buildXlsm(tpl, tplInfo, xj, "before", "after", (k) => slotBytes(j, k));
      zip.file(name, xb);
      const part = { id: uid(), label: name.replace(/\.xlsx$/, ""), files: [{ name, kind: "xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", blob: new Blob([xb]) }] };
      [...j.before, ...j.after].forEach((p, idx) => { const pnm = uniqueIn(pn, XlsmCore.photoName(xj, idx + 1, "jpg")); zip.file(pnm, p.blob); part.files.push({ name: pnm, kind: "photo", type: "image/jpeg", blob: p.blob }); });
      parts.push(part);
      await savePrev(histIds[i], j, xj);
      lines.push([xj.place, xj.work, xj.status].filter(Boolean).join(" "));
    }
    parts.forEach((p, i) => (p.histId = histIds[i]));
    logHistory(ready, histIds).then(() => renderPhotoRecent()).catch(() => {});
    btn.textContent = "압축하는 중…";
    const blob = await zip.generateAsync({ type: "blob", compression: "STORE" });
    out = { blob, name: `사진대지_${ymd(new Date())}_${String(new Date().getHours()).padStart(2, "0")}${String(new Date().getMinutes()).padStart(2, "0")}.zip`, ids: ready.map((j) => j.id), parts, sent: false, text: bandText(ready) };
    $("#outInfo").textContent = `사진대지 ${ready.length}건 + 이름 바꾼 사진이 압축파일 하나에 들어 있어요. (${(blob.size / 1048576).toFixed(1)}MB)`;
    // 안드로이드 크롬은 zip·엑셀 파일 공유를 막는다(사진·pdf 등만, 한 번에 10개까지) → 엑셀은 폰에 저장 후 첨부
    out.photos = ready.flatMap((j) => { const xj = xjob(j), pn2 = new Set(); return [...j.before, ...j.after].map((p, idx) => new File([p.blob], uniqueIn(pn2, XlsmCore.photoName(xj, idx + 1, "jpg")), { type: "image/jpeg" })); });
    out.xlsxFiles = parts.map((p) => p.files.find((f) => f.kind === "xlsx")).filter(Boolean).map((f) => new File([f.blob], f.name, { type: f.type }));
    $("#outUp").disabled = false; $("#outUp").textContent = "① 사무실로 올리기"; resetOutButtons(); $("#outTitle").textContent = "사진대지를 만들었어요"; out.kept = keepOut(out);
    S.tray = []; S.sel = null; // 받은 사진함은 사진대지를 만들면 비운다
    $("#outBack").hidden = false;
  } catch (e) { toast("만들지 못했어요: " + (e.message || e)); }
  finally { making = false; btn.disabled = false; renderJobs(); }
};
/* ---------- 사무실로 올리기: 구글 드라이브 '사진대지 수신' 폴더 ---------- */
const UPLOAD_URL = "https://script.google.com/macros/s/AKfycbwk9cwL7_61WV_MBk3ya_Q0VrQRHxEAGdJbUTWTdqFi_mfEJKvQvfmAYjiRDDRwaGZH1Q/exec";
const UPLOAD_KEY = "cD9yxhleOZCoFzlI";
const b64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
/* 업로드 응답 모양을 모르므로 흔히 쓰는 필드 이름들을 두루 확인해 링크를 뽑아낸다(없으면 그냥 undefined) */
function extractFileLink(j) {
  if (!j) return "";
  const pick = (o) => o && (o.webViewLink || o.url || o.link || o.fileUrl || (o.id ? `https://drive.google.com/file/d/${o.id}/view` : ""));
  const top = pick(j); if (top) return top;
  if (Array.isArray(j.files) && j.files.length) return pick(j.files[0]) || "";
  return "";
}
async function setHistFileUrl(id, url) {
  if (!id || !url) return;
  try {
    const hist = (await idbGet("history").catch(() => null)) || [];
    const rec = hist.find((h) => String(h.id) === String(id));
    if (rec) { rec.fileUrl = url; await idbSet("history", hist); }
  } catch (e) {}
  syncPost("histlink", { id, fileUrl: url }); // 서버가 아직 지원 안 하면 조용히 무시됨(부작용 없음)
  histRemoteCache.t = 0;
}
async function sendPart(part) {
  const files = [];
  for (const f of part.files) files.push({ name: f.name, kind: f.kind, type: f.type, b64: await b64(f.blob) });
  const r = await fetch(UPLOAD_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ key: UPLOAD_KEY, files }) });
  const j = await r.json().catch(() => null);
  if (!j || !j.ok) throw new Error((j && j.error) || "서버 응답 " + r.status);
  const link = extractFileLink(j);
  if (link && part.histId) setHistFileUrl(part.histId, link).catch(() => {});
}
let flushing = false;
/* 보낼 목록(outbox)을 차례로 올린다. 인터넷이 끊기면 남겨 두고 다음에 다시 */
async function flushOutbox(show) {
  if (flushing) return; flushing = true;
  let ok = 0, left = 0, err = "";
  try {
    let box = (await idbGet("outbox").catch(() => null)) || [];
    while (box.length) {
      try { await sendPart(box[0]); ok++; box = box.slice(1); await idbSet("outbox", box); if (show) show(ok, box.length); }
      catch (e) { err = e.message || String(e); break; }
    }
    left = box.length;
  } finally { flushing = false; }
  return { ok, left, err };
}
$("#outUp").onclick = async () => {
  if (!out || out.sent) return; const b = $("#outUp"); b.disabled = true;
  try {
    const box = (await idbGet("outbox").catch(() => null)) || [];
    await idbSet("outbox", box.concat(out.parts)); out.sent = true;
    // 올릴 파일은 이미 보관함(outbox)에 안전하게 들어갔으니, 올린 작업의 사진·입력값은 바로 비운다
    if (!out.restored) { S.jobs = S.jobs.filter((j) => !out.ids.includes(j.id)); S.tray = []; S.sel = null; renderJobs(); }
    renderPhotoRecent();
    b.textContent = "올리는 중…";
    const r = await flushOutbox((n, l) => (b.textContent = `올리는 중… (${l}건 남음)`));
    if (!r.left) { b.textContent = "✓ 사무실로 올렸어요"; toast(`사진대지 ${r.ok}건을 사무실로 올렸어요.`, 4000); }
    else { b.textContent = `${r.left}건 대기 중 — 인터넷 되면 자동으로 올라가요`; toast(`아직 못 올린 ${r.left}건은 폰에 보관했다가 인터넷이 되면 자동으로 올려요.\n(${r.err})`, 7000); }
  } catch (e) { b.disabled = false; toast("올리지 못했어요: " + (e.message || e), 6000); }
};
async function autoFlush() {
  const box = (await idbGet("outbox").catch(() => null)) || []; if (!box.length || !navigator.onLine) return;
  const r = await flushOutbox(); if (r && r.ok) toast(`대기 중이던 사진대지 ${r.ok}건을 사무실로 올렸어요.${r.left ? ` (${r.left}건 남음)` : ""}`, 5000);
}
window.addEventListener("online", autoFlush);
/* 밴드 글 내용: 날짜 + 역·호기만 짧게 (예: "12/14 대곡 EL1, 반월당 EL2") */
function bandText(ready) {
  const d = String((ready[0] && ready[0].date) || ymd(new Date()));
  const md = /^\d{8}$/.test(d) ? `${+d.slice(4, 6)}/${+d.slice(6, 8)}` : d;
  const places = [...new Set(ready.map((j) => xjob(j).place).filter(Boolean))];
  return `${md} ${places.join(", ")}`.trim();
}
/* 만든 사진대지 원본(엑셀+사진)을 폰에 보관(최근 5묶음·7일) → '최근 만든 사진대지'에서 다시 보내기 */
const KEEP_OUTS = 5, KEEP_DAYS = 7;
async function keepOut(o) {
  try {
    const key = "outfile:" + Date.now();
    await idbSet(key, { parts: o.parts, text: o.text, name: o.name });
    let idx = (await idbGet("outs").catch(() => null)) || [];
    idx.push({ key, ts: Date.now(), hist: o.parts.map((p) => String(p.histId)) });
    const cut = Date.now() - KEEP_DAYS * 864e5;
    const drop = idx.filter((x, i) => x.ts < cut || i < idx.length - KEEP_OUTS);
    for (const d of drop) await idbDel(d.key).catch(() => {});
    await idbSet("outs", idx.filter((x) => !drop.includes(x)));
    return true;
  } catch (e) { return false; }
}
async function findKept(histId) {
  const idx = (await idbGet("outs").catch(() => null)) || [];
  return idx.slice().reverse().find((x) => x.hist.includes(String(histId))) || null;
}
function buildOut(parts, text) {
  const mk = (kind) => parts.flatMap((p) => p.files.filter((f) => f.kind === kind).map((f) => new File([f.blob], f.name, { type: f.type })));
  return { parts, text, ids: [], sent: false, photos: mk("photo"), xlsxFiles: mk("xlsx") };
}
/* 예전에 보관한 묶음은 글 내용이 옛 형식이라, 교체이력에서 날짜·역·호기를 다시 뽑아 짧게 만든다 */
async function keptText(d) {
  try {
    const ids = d.parts.map((p) => String(p.histId)), hist = (await idbGet("history").catch(() => null)) || [];
    const rs = ids.map((id) => hist.find((h) => String(h.id) === id)).filter(Boolean);
    if (rs.length) {
      const dt = String(rs[0].date || ""), md = /^\d{8}$/.test(dt) ? `${+dt.slice(4, 6)}/${+dt.slice(6, 8)}` : dt;
      const places = [...new Set(rs.map((r) => [r.station, r.unit ? (r.kind || "") + r.unit : ""].filter(Boolean).join(" ")).filter(Boolean))];
      return `${md} ${places.join(", ")}`.trim();
    }
  } catch (e) {}
  return d.text || "";
}
async function reopenKept(key) {
  const d = await idbGet(key).catch(() => null);
  if (!d || !d.parts) { toast("보관된 원본을 찾지 못했어요.", 4000); return; }
  out = buildOut(d.parts, await keptText(d)); out.restored = true; out.name = d.name || `사진대지_${ymd(new Date())}.zip`;
  resetOutButtons();
  $("#outTitle").textContent = "최근 만든 사진대지 다시 보내기";
  $("#outInfo").textContent = `사진대지 ${d.parts.length}건 · 엑셀 ${out.xlsxFiles.length}개 + 사진 ${out.photos.length}장`;
  $("#outUp").disabled = false; $("#outUp").textContent = "① 사무실로 올리기";
  $("#prevBack").hidden = true; $("#outBack").hidden = false;
}

/* 안드로이드 크롬 공유 제한: 한 번에 사진 10개·약 50MB까지, 엑셀(xlsx)·zip은 공유 자체가 막힘(canShare는 true로 나와도 share에서 거부됨)
   → 사진은 10장·45MB 단위로 나눠 공유, 엑셀은 폴더 없이 폰에 따로 저장 */
const SHARE_MAX_FILES = 10, SHARE_MAX_BYTES = 45 * 1048576;
function chunkFiles(files) {
  const out2 = []; let cur = [], sz = 0;
  for (const f of files) {
    if (cur.length && (cur.length >= SHARE_MAX_FILES || sz + f.size > SHARE_MAX_BYTES)) { out2.push(cur); cur = []; sz = 0; }
    cur.push(f); sz += f.size;
  }
  if (cur.length) out2.push(cur);
  return out2;
}
const canSharePhotos = () => !!(navigator.share && navigator.canShare && out && out.photos && out.photos.length && navigator.canShare({ files: out.photos.slice(0, 1) }));
const shareErr = (e) => { if (e && e.name === "AbortError") return; toast("보내지 못했어요 (" + (e && e.name) + ": " + (e && e.message) + ")", 7000); };
/* 여러 파일을 zip 없이 그대로(펼쳐서) 폰에 내려받기 — 폴더 구분 없이 밴드 '파일'·'사진' 첨부에서 바로 고르게 */
function saveFlat(files) {
  files.forEach((f, i) => {
    setTimeout(() => {
      const a = document.createElement("a"); a.href = URL.createObjectURL(f); a.download = f.name; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 8000);
    }, i * 400);
  });
}
const copyText = async () => { try { await navigator.clipboard.writeText(out.text); return true; } catch (e) { return false; } };
function resetOutButtons() {
  $("#outClear").hidden = false;
  $("#outSave").textContent = "밴드로 올리기 (압축파일)"; $("#outShare").textContent = "사진 + 문구 보내기";
  const n = $("#outBandNote"); if (n) { n.textContent = ""; n.hidden = true; }
}
const bandNote = (t) => { const n = $("#outBandNote"); if (n) { n.textContent = t; n.hidden = !t; } };

/* 사진 + 문구 보내기(카톡 등): 10장 넘으면 여러 번 나눠서 */
$("#outShare").onclick = async () => {
  if (!out) return;
  const copied = await copyText();
  if (!canSharePhotos()) { toast(copied ? "문구를 복사했어요. 이 화면에서는 사진 공유가 안 돼요 — '밴드로 올리기'로 폰에 저장해 보내세요." : "공유할 수 없어요. '밴드로 올리기'로 폰에 저장해 보내세요.", 6000); return; }
  const chunks = chunkFiles(out.photos); out.shareIdx = out.shareIdx || 0; if (out.shareIdx >= chunks.length) out.shareIdx = 0;
  const k = out.shareIdx;
  try {
    await navigator.share(k === 0 ? { files: chunks[k], text: out.text } : { files: chunks[k] });
    out.shareIdx = k + 1;
    $("#outShare").textContent = out.shareIdx < chunks.length ? `다음 사진 보내기 (${out.shareIdx + 1}/${chunks.length})` : "사진 + 문구 보내기";
    if (out.shareIdx < chunks.length) toast(`사진이 많아서 나눠 보내요. 한 번 더 누르면 다음 ${chunks[out.shareIdx].length}장을 보내요.`, 6000);
    else if (copied) toast("문구도 복사돼 있어요. 글자가 안 보이면 입력창에 붙여넣으세요.", 5000);
  } catch (e) { shareErr(e); }
};

/* 밴드로 올리기: 엑셀+사진을 폴더 없이 압축파일 하나로
   안드로이드 크롬은 zip 공유를 막으므로 다운로드 폴더에 저장 → 밴드 글쓰기 📎파일로 첨부(아이폰은 공유 가능하면 바로 공유) */
async function ensureZip() {
  if (!out.blob) {
    const z = new JSZip();
    out.parts.forEach((p) => p.files.forEach((f) => z.file(f.name, f.blob)));
    out.blob = await z.generateAsync({ type: "blob", compression: "STORE" });
  }
  return new File([out.blob], out.name || `사진대지_${ymd(new Date())}.zip`, { type: "application/zip" });
}
$("#outSave").onclick = async () => {
  if (!out) return;
  const copied = await copyText();
  if (out.zipSaved) { openBandWrite(out.text); return; } // 이미 저장했으면 또 저장하지 않고 밴드만 다시 연다
  let zf; try { zf = await ensureZip(); } catch (e) { toast("압축파일을 만들지 못했어요: " + (e.message || e), 6000); return; }
  if (/iPhone|iPad|iPod/.test(navigator.userAgent) && navigator.canShare && navigator.canShare({ files: [zf] })) {
    try { await navigator.share({ files: [zf], text: out.text }); $("#outSave").textContent = "✓ 밴드로 보냈어요"; return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  saveFlat([zf]); out.zipSaved = true;
  // 저장한 작업은 카드에서 비운다(안 비우면 다음에 만들 때 또 들어가 중복됨). 원본은 '최근 만든 사진대지'에 7일 보관돼 다시 보낼 수 있음
  if (!out.restored && out.ids && out.ids.length && (await out.kept)) {
    S.jobs = S.jobs.filter((j) => !out.ids.includes(j.id)); S.tray = []; S.sel = null; renderJobs(); renderPhotoRecent();
    $("#outClear").hidden = true;
  }
  $("#outSave").textContent = "✓ 저장 완료 · 밴드 다시 열기";
  bandNote(`압축파일 "${zf.name}"을 다운로드 폴더에 저장했어요. 밴드 글쓰기가 열리면 올릴 밴드를 고르고 📎파일 → 왼쪽 위 ≡ → 다운로드에서 이 파일을 첨부하세요. 풀면 엑셀과 사진이 폴더 없이 같이 들어 있어요.${copied ? " 글 내용이 안 채워져 있으면 붙여넣기 하세요(복사돼 있어요)." : ""}`);
  toast("압축파일 저장 완료 — 밴드 글쓰기를 여는 중…", 4000);
  setTimeout(() => openBandWrite(out.text), 900); // 다운로드가 먼저 시작되게 잠깐 뒤에 (버튼 누른 지 5초 안이라 팝업 허용됨)
};
/* 밴드 글쓰기 열기: 앱이 있으면 앱(bandapp://create/post), 없으면 밴드 웹 공유 화면으로 — 글 내용은 미리 채움 */
function openBandWrite(text) {
  const route = location.hostname || "gitjjang.github.io";
  const web = `https://band.us/plugin/share?body=${encodeURIComponent(text)}&route=${encodeURIComponent(route)}`;
  const q = `create/post?text=${encodeURIComponent(text)}&route=${encodeURIComponent(route)}`;
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) location.href = `intent://${q}#Intent;scheme=bandapp;package=com.nhn.android.band;S.browser_fallback_url=${encodeURIComponent(web)};end`;
  else if (/iPhone|iPad|iPod/i.test(ua)) { location.href = `bandapp://${q}`; setTimeout(() => { if (!document.hidden) window.open(web, "_blank"); }, 1500); }
  else window.open(web, "_blank");
  window.__bandUrl = web;
}
$("#outClear").onclick = (e) => {
  const b = e.currentTarget; if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "정말 지울까요? 한 번 더 누르세요"; setTimeout(() => { b.dataset.sure = ""; b.textContent = "보낸 작업 지우기"; }, 4000); return; }
  b.dataset.sure = ""; b.textContent = "보낸 작업 지우기";
  if (out) S.jobs = S.jobs.filter((j) => !out.ids.includes(j.id)); $("#outBack").hidden = true; renderJobs();
};
$("#outClear").textContent = "보낸 작업 지우기";
$("#outClose").onclick = () => ($("#outBack").hidden = true);

/* ---------- 메뉴 ---------- */
$("#menuBtn").onclick = () => { $("#mInfo").textContent = `버전 ${APP_VERSION} · 사진은 이 폰 안에만 있고 어디에도 올라가지 않아요.`; $("#mInstall").hidden = !deferredInstall; $("#menuBack").hidden = false; };
$("#mUpdate").onclick = async () => { try { (await navigator.serviceWorker.getRegistrations()).forEach((r) => r.unregister()); (await caches.keys()).filter((k) => k.startsWith("sdj-v")).forEach((k) => caches.delete(k)); } catch (e) {} location.reload(); };
$("#menuClose").onclick = () => ($("#menuBack").hidden = true);
function twoTap(btn, label, fn) { btn.onclick = () => { if (!btn.dataset.sure) { btn.dataset.sure = "1"; btn.textContent = "정말요? 한 번 더 누르세요"; setTimeout(() => { btn.dataset.sure = ""; btn.textContent = label; }, 3500); return; } btn.dataset.sure = ""; btn.textContent = label; fn(); $("#menuBack").hidden = true; }; }
twoTap($("#mPhotos"), "모든 작업의 사진 비우기", () => { S.jobs.forEach((j) => { j.before = []; j.after = []; }); S.tray = []; S.sel = null; renderJobs(); });
twoTap($("#mAll"), "작업 전부 지우기", () => { S.jobs = []; S.tray = []; S.sel = null; renderJobs(); });
$("#mInstall").onclick = async () => { if (!deferredInstall) return; deferredInstall.prompt(); try { await deferredInstall.userChoice; } catch (e) {} deferredInstall = null; $("#menuBack").hidden = true; };
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstall = e; });
[["adjBack", "adjDone"], ["outBack", "outClose"], ["menuBack", "menuClose"]].forEach(([back, btn]) => $("#" + back).addEventListener("click", (e) => { if (e.target.id === back) $("#" + btn).click(); }));

/* ---------- 공유 메뉴로 받은 사진 ---------- */
async function intakeShared() {
  try {
    const cache = await caches.open("sdj-shared"), reqs = await cache.keys(); if (!reqs.length) return;
    const files = [];
    for (const r of reqs) { const res = await cache.match(r); const blob = await res.blob(); files.push(new File([blob], decodeURIComponent(res.headers.get("X-Name") || "공유 사진.jpg"), { type: blob.type || "image/jpeg", lastModified: +res.headers.get("X-Time") || Date.now() })); await cache.delete(r); }
    toast(`받은 사진 ${files.length}장 불러오는 중…`, 8000);
    const ph = await importMany(files); S.tray.push(...ph); $("#toast").hidden = true;
    if (ph.length) toast(`받은 사진 ${ph.length}장이 위에 있어요. 사진을 누르고 교체 전/후 칸을 누르세요.`, 5000);
    renderJobs();
  } catch (e) {}
}


/* ---------- 부품 찾기: 자재 목록에서 초성·글자로 검색 ---------- */
let PARTS = [];
const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const choOf = (c) => { const k = c.charCodeAt(0) - 0xac00; return k >= 0 && k < 11172 ? CHO[Math.floor(k / 588)] : c; };
const isCho = (c) => c >= "ㄱ" && c <= "ㅎ";
/* 검색어(q)가 text 안에 들어 있나 — 검색어의 자음은 그 자음으로 시작하는 글자와 맞춘다 */
function hasText(text, q) {
  for (let i = 0; i + q.length <= text.length; i++) {
    let ok = true;
    for (let j = 0; j < q.length; j++) { const a = q[j], b = text[i + j]; if (a === b || (isCho(a) && choOf(b) === a)) continue; ok = false; break; }
    if (ok) return true;
  }
  return false;
}
function searchParts(raw) {
  const q = raw.toLowerCase().replace(/\s/g, ""); if (!q) return [];
  const hits = [];
  for (const p of PARTS) {
    let score = 0;
    if (p.nk.toLowerCase().startsWith(q) || (isCho(q[0]) && hasText(p.nk.slice(0, q.length), q))) score = 3;
    else if (hasText(p.nk.toLowerCase(), q)) score = 2;
    else if (hasText(p.k, q)) score = 1;
    if (score) hits.push([score, p]);
  }
  hits.sort((a, b) => b[0] - a[0] || a[1].n.localeCompare(b[1].n, "ko") || a[1].sp.localeCompare(b[1].sp, "ko"));
  return hits.map((h) => h[1]);
}
const recents = () => { try { return JSON.parse(localStorage.getItem("sdj-recent") || "[]"); } catch (e) { return []; } };
let partJob = null;
function openParts(j) {
  partJob = j; $("#partQ").value = ""; renderParts(); $("#partBack").hidden = false;
  setTimeout(() => $("#partQ").focus(), 50);
}
function renderParts() {
  const q = $("#partQ").value.trim(), box = $("#partList");
  let list, head = "";
  if (!PARTS.length) { box.innerHTML = `<div class="note" style="padding:10px">자재 목록을 불러오지 못했어요. 아래에 직접 쓰고 사용 버튼을 누르세요.</div>`; list = []; }
  else if (q) { list = searchParts(q); head = list.length ? `<div class="note" style="padding:4px 2px">${list.length > 60 ? "60개만 보여요. 더 입력해 좁혀 보세요." : list.length + "개"}</div>` : `<div class="note" style="padding:10px">맞는 부품이 없어요. 아래 '이 글자로 쓰기'를 누르세요.</div>`; list = list.slice(0, 60); }
  else { list = recents().map(([n, sp]) => PARTS.find((p) => p.n === n && p.sp === sp)).filter(Boolean); head = `<div class="note" style="padding:4px 2px">${list.length ? "최근 쓴 부품" : "부품 이름이나 초성을 입력하세요. 예) ㄱㅇㄷㄹㄹ → 가이드롤러"}</div>`; }
  box.innerHTML = head + list.map((p) => `<button class="pitem" data-n="${esc(p.n)}" data-sp="${esc(p.sp)}"><b>${esc(p.n)}</b><small>${esc(p.sp)}${p.o !== p.n ? " · 자재명 " + esc(p.o) : ""}</small></button>`).join("");
  $("#partUse").hidden = !q; $("#partUse").textContent = `'${q}' 이 글자로 쓰기`;
}
$("#partQ").addEventListener("input", renderParts);
$("#partList").addEventListener("click", (e) => {
  const b = e.target.closest(".pitem"); if (!b || !partJob) return;
  const n = b.dataset.n, sp = b.dataset.sp;
  const r = recents().filter(([a, c]) => !(a === n && c === sp)); r.unshift([n, sp]);
  try { localStorage.setItem("sdj-recent", JSON.stringify(r.slice(0, 10))); } catch (e2) {}
  partJob.part = n; partJob.partSpec = sp; closeParts();
});
$("#partUse").onclick = () => { if (!partJob) return; partJob.part = $("#partQ").value.trim(); partJob.partSpec = ""; closeParts(); };
function closeParts() { $("#partBack").hidden = true; partJob = null; const y = scrollY; renderJobs(); scrollTo(0, y); }
$("#partClose").onclick = () => { $("#partBack").hidden = true; partJob = null; };
$("#partBack").addEventListener("click", (e) => { if (e.target.id === "partBack") $("#partClose").click(); });

/* ---------- 교체 이력 공유(구글시트) - 역/부품/수량 글자만 오가고 사진은 절대 안 올라감 ---------- */
const SYNC_URL = "https://script.google.com/macros/s/AKfycbxDxyIpPjhkc6CNOeclm-ByjhIiuMsaS_BfRUXk0kqCjJHDz68IDhvZwQDkZtTfK8d9eQ/exec";
const SYNC_KEY = "sdj2026";
function myName() {
  let n = ""; try { n = localStorage.getItem("sdj-maker") || ""; } catch (e) {}
  if (!n) { try { n = (prompt("이름(또는 별명)을 알려주세요. 동료들에게 '누가 만들었는지' 표시돼요.", "") || "").trim(); if (n) localStorage.setItem("sdj-maker", n); } catch (e) {} }
  return n || "이름없음";
}
async function syncPost(coll, item, action) { try { await fetch(SYNC_URL, { method: "POST", body: JSON.stringify({ key: SYNC_KEY, coll, item, action }) }); } catch (e) {} }
async function syncGet(coll) { try { const ac = new AbortController(), t = setTimeout(() => ac.abort(), 10000); const r = await fetch(`${SYNC_URL}?coll=${coll}&key=${SYNC_KEY}`, { signal: ac.signal }).then((x) => x.json()); clearTimeout(t); return r && r.ok ? r.items : null; } catch (e) { return null; } }

/* ---------- 교체 이력 조회 (이 폰 + 동료 기록 함께) ---------- */
const todayYmd = () => ymd(new Date());
async function logHistory(ready, ids) {
  const hist = (await idbGet("history").catch(() => null)) || [];
  const now = Date.now();
  const maker = myName();
  ready.forEach((j, i) => {
    const rec = {
      id: (ids && ids[i]) || now + "-" + i + "-" + Math.floor(Math.random() * 1000),
      ts: now,
      date: /^\d{8}$/.test(j.date || "") ? j.date : todayYmd(),
      line: j.line || "", station: stationOf(j), kind: j.kind || "", unit: j.unit || "",
      part: partOf(j), count: j.count || 1, cu: j.cu || "개", status: j.status || "", maker,
    };
    hist.push(rec);
    syncPost("hist", rec);
  });
  histRemoteCache.t = 0; // 방금 만든 기록을 바로 반영
  // 최근 3000건만 보관
  await idbSet("history", hist.slice(-3000)).catch(() => {});
}
function periodStart(p) {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  if (p === "today") return d.getTime();
  if (p === "week") { const w = (d.getDay() + 6) % 7; d.setDate(d.getDate() - w); return d.getTime(); } // 월요일 시작
  if (p === "month") { d.setDate(1); return d.getTime(); }
  return 0; // all
}
/* 구글시트는 20261117을 숫자로, 날짜칸은 ISO 문자열로 돌려줄 수 있어서 문자열로 통일 */
function normHist(r) {
  const o = { ...r }; let d = o.date;
  if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}T/.test(d)) { const t = new Date(d); d = t.getFullYear() + pad(t.getMonth() + 1) + pad(t.getDate()); }
  o.date = d == null ? "" : String(d).replace(/\.0+$/, "");
  ["id", "unit", "line", "station", "kind", "part", "cu", "status", "maker", "fileUrl"].forEach((k) => { if (o[k] != null && typeof o[k] !== "string") o[k] = String(o[k]); });
  o.ts = +o.ts || 0; o.count = +o.count || 1;
  return o;
}
function histDateMs(r) {
  const s = String(r.date || "");
  if (/^\d{8}$/.test(s)) return new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)).getTime();
  return r.ts || 0;
}
let histState = { period: "month", q: "" };
let histRows = [];
let histRemoteCache = { t: 0, items: [] };
async function histRemote() {
  if (Date.now() - histRemoteCache.t < 15000) return histRemoteCache.items;
  const raw = await syncGet("hist");
  if (!raw) return histRemoteCache.items;
  const items = raw.map(normHist); // 서버 응답이 없으면 이 폰 기록만 보여주고 다음에 다시 시도
  histRemoteCache = { t: Date.now(), items };
  return items;
}
/* ---------- 교체 이력 수정·삭제 (이 폰 + 서버 연동, 인터넷 안 되면 대기열에 두었다가 자동 재전송) ---------- */
const loadJ = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
const saveJ = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
const HFIELDS = ["id", "ts", "date", "line", "station", "kind", "unit", "part", "count", "cu", "status", "maker", "fileUrl"];
const pickH = (r) => { const o = {}; HFIELDS.forEach((f) => { if (r[f] !== undefined && f !== "fileUrl") o[f] = r[f]; }); if (r.fileUrl) o.fileUrl = r.fileUrl; return o; };
let hqBusy = false;
function queueHistOp(op, item) {
  const q = loadJ("sdj-hq", []).filter((o) => String(o.item.id) !== String(item.id) || (op === "update" && o.op === "delete"));
  q.push({ op, item }); saveJ("sdj-hq", q.slice(-200)); flushHistQ();
}
async function flushHistQ() {
  if (hqBusy || !navigator.onLine) return; hqBusy = true;
  try {
    let q = loadJ("sdj-hq", []);
    while (q.length) {
      const o = q[0]; let ok = false;
      try { const j = await fetch(SYNC_URL, { method: "POST", body: JSON.stringify({ key: SYNC_KEY, coll: "hist", action: o.op, item: o.item }) }).then((x) => x.json()); ok = !!(j && (j.ok || j.error === "notfound")); } catch (e) {}
      if (!ok) break;
      q = loadJ("sdj-hq", []).filter((x) => !(x.op === o.op && String(x.item.id) === String(o.item.id) && JSON.stringify(x.item) === JSON.stringify(o.item))); saveJ("sdj-hq", q);
    }
  } finally { hqBusy = false; histRemoteCache.t = 0; }
}
window.addEventListener("online", flushHistQ);
const histPlace = (r) => [r.station, r.unit ? (r.kind || "") + r.unit : ""].filter(Boolean).join(" ");
const histWork = (r) => [r.part, (+r.count || 1) + (r.cu || "개"), r.status].filter(Boolean).join(" ");
async function saveHistEdit(old, patch) {
  const rec = { ...old, ...patch }; delete rec._ed;
  const hist = (await idbGet("history").catch(() => null)) || [], mine = hist.find((x) => String(x.id) === String(rec.id));
  if (mine) { Object.assign(mine, patch); await idbSet("history", hist); }
  const m = (await idbGet("hprev").catch(() => null)) || {};
  if (m[rec.id]) { m[rec.id].date = rec.date; m[rec.id].place = histPlace(rec); m[rec.id].work = histWork(rec); await idbSet("hprev", m); }
  const ed = loadJ("sdj-hedit", {}); ed[rec.id] = pickH(rec); const ks = Object.keys(ed); ks.slice(0, Math.max(0, ks.length - 120)).forEach((k) => delete ed[k]); saveJ("sdj-hedit", ed);
  queueHistOp("update", pickH(rec));
  return rec;
}
async function deleteHistRec(r) {
  const tr = loadJ("sdj-htrash", []).filter((x) => String(x.rec.id) !== String(r.id)); tr.push({ rec: pickH(r), at: Date.now() }); saveJ("sdj-htrash", tr.slice(-100));
  saveJ("sdj-hrest", loadJ("sdj-hrest", []).filter((x) => x !== String(r.id)));
  const hist = (await idbGet("history").catch(() => null)) || [];
  await idbSet("history", hist.filter((x) => String(x.id) !== String(r.id)));
  const m = (await idbGet("hprev").catch(() => null)) || {}; if (m[r.id]) { delete m[r.id]; await idbSet("hprev", m); }
  const del = loadJ("sdj-hdel", []); del.push(String(r.id)); saveJ("sdj-hdel", del.slice(-300));
  const ed = loadJ("sdj-hedit", {}); if (ed[r.id]) { delete ed[r.id]; saveJ("sdj-hedit", ed); }
  queueHistOp("delete", { id: r.id });
}
let histSeq = 0;
async function renderHist() {
  const my = ++histSeq;
  const local = (await idbGet("history").catch(() => null)) || [];
  const fresh = Date.now() - histRemoteCache.t < 15000;
  drawHist(local, histRemoteCache.items); // 서버를 기다리지 않고 이 폰 기록부터 바로 표시
  if (!fresh) { const rem = await histRemote(); if (my === histSeq) drawHist(local, rem); }
}
function drawHist(local, remote) {
  const byId = new Map();
  local.forEach((r, i) => byId.set(r.id || "local-" + i, r));
  // 서버 기록에 파일 링크가 아직 없으면 이 폰에 있는 링크를 살려 둔다
  const rest = new Set(loadJ("sdj-hrest", [])), lastFull = new Map(), delMap = new Map();
  remote.forEach((r) => { const id = String(r.id); if (!r.date && !r.station && !r.part) { if (rest.has(id)) return; if (lastFull.has(id)) delMap.set(id, lastFull.get(id)); byId.delete(id); byId.delete(r.id); return; } lastFull.set(id, r); delMap.delete(id); const l = byId.get(String(r.id)) || byId.get(r.id); byId.delete(r.id); byId.set(String(r.id), l && l.fileUrl && !r.fileUrl ? { ...r, fileUrl: l.fileUrl } : r); });
  // 서버에 되돌린 내용이 이미 반영된 id는 '되돌림 중' 표시를 정리
  const restAll = loadJ("sdj-hrest", []); if (restAll.length) { const keep = restAll.filter((id) => { const rows = remote.filter((x) => String(x.id) === id), last = rows[rows.length - 1]; return !(last && (last.date || last.station || last.part)); }); if (keep.length !== restAll.length) saveJ("sdj-hrest", keep); }
  const ed = loadJ("sdj-hedit", {}), del = new Set(loadJ("sdj-hdel", []).map(String));
  const trash = loadJ("sdj-htrash", []);
  del.forEach((id) => { const o = byId.get(id) || lastFull.get(id) || (trash.find((t) => String(t.rec.id) === id) || {}).rec; if (o) delMap.set(id, o); byId.delete(id); });
  [...delMap.keys()].forEach((id) => { if (byId.has(id) && !del.has(id)) delMap.delete(id); });
  histDeleted = delMap;
  const trashHtml = delMap.size ? (() => { const open = histOpen.has("__trash"); const arr = [...delMap.values()].sort((a, b) => histDateMs(b) - histDateMs(a)).slice(0, 50);
    return `<div class="hday trash${open ? " open" : ""}"><div class="hdh" data-dh="__trash" role="button"><span>🗑 최근 삭제</span><span class="tag hcnt" style="background:var(--line);color:var(--muted)">${delMap.size}건</span></div>${open ? `<div class="hdbody">${arr.map((r) => `<div class="hit trs"><span>${esc(ymdDash(r.date).slice(5).replace("-", "/"))} · ${esc([histPlace(r) || "(역 미입력)", [r.part, (+r.count || 1) + (r.cu || "개")].filter(Boolean).join(" ")].join(" "))}</span><button class="btn" data-rs="${esc(String(r.id))}">되돌리기</button></div>`).join("")}</div>` : ""}</div>`; })() : "";
  Object.keys(ed).forEach((id) => { if (byId.has(id)) byId.set(id, { ...byId.get(id), ...ed[id] }); });
  const all = [...byId.values()];
  const start = periodStart(histState.period);
  const q = histState.q.trim().toLowerCase();
  let rows = all.filter((r) => histDateMs(r) >= start);
  if (q) rows = rows.filter((r) => [r.station, (r.kind || "") + (r.unit || ""), r.part, r.status].join(" ").toLowerCase().includes(q));
  rows.sort((a, b) => histDateMs(b) - histDateMs(a) || b.ts - a.ts);

  const sum = $("#histSum"), list = $("#histList");
  if (!all.length) { sum.innerHTML = '<div class="empty">아직 기록이 없어요<br>사진대지를 만들면 역·호기·부품·개수가 한 건씩 쌓여요.</div>'; list.innerHTML = trashHtml; return; }
  if (!rows.length) { sum.innerHTML = '<div class="empty">해당 조건에 기록이 없어요<br>기간이나 검색어를 바꿔 보세요.</div>'; list.innerHTML = trashHtml; return; }
  const total = rows.reduce((n, r) => n + (+r.count || 1), 0);
  const by = (key) => { const m = new Map(); rows.forEach((r) => { const k = key(r) || "(미입력)"; m.set(k, (m.get(k) || 0) + (+r.count || 1)); }); return [...m.entries()].sort((a, b) => b[1] - a[1]); };
  const bars = (arr) => { const mx = arr[0] ? arr[0][1] : 1; return arr.slice(0, 6).map(([k, n]) => `<div class="brow"><span>${esc(k)}</span><i style="width:${Math.max(6, Math.round((n / mx) * 100))}%"></i><em>${n}</em></div>`).join(""); };
  sum.innerHTML =
    `<div class="big"><div><b>${rows.length}</b><small>작업 건</small></div><div><b>${total}</b><small>부품 개수</small></div></div>` +
    `<div class="bars"><h4>역사별</h4>${bars(by((r) => r.station))}</div>` +
    `<div class="bars"><h4>부품별</h4>${bars(by((r) => r.part))}</div>`;
  histRows = rows;
  const myMaker = (() => { try { return localStorage.getItem("sdj-maker") || ""; } catch (e) { return ""; } })();
  // 날짜별 카드: rows는 이미 최근 날짜순 → 같은 날짜끼리 묶기만 한다(건수·통계 계산은 위에서 그대로)
  const groups = [];
  rows.forEach((r, i) => { const k = /^\d{8}$/.test(String(r.date || "")) ? String(r.date) : "none"; let g = groups[groups.length - 1]; if (!g || g.k !== k) groups.push((g = { k, items: [] })); g.items.push([r, i]); });
  const WD = "일월화수목금토";
  const dayLabel = (k) => k === "none" ? "날짜 없음" : (() => { const dt = new Date(+k.slice(0, 4), +k.slice(4, 6) - 1, +k.slice(6, 8)); return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${WD[dt.getDay()]})`; })();
  list.innerHTML = groups.map((g) => {
    const open = histOpen.has(g.k);
    const items = open ? `<div class="hdbody">${g.items.map(([r, i]) => {
      const place = [r.station, r.unit ? (r.kind || "") + r.unit : ""].filter(Boolean).join(" ");
      const work = [r.part, (+r.count ? r.count + (r.cu || "개") : "")].filter(Boolean).join(" ");
      return `<div class="hit" data-i="${i}">${esc([place || "(역 미입력)", work].filter(Boolean).join(" "))}</div>`;
    }).join("")}</div>` : "";
    return `<div class="hday${open ? " open" : ""}"><div class="hdh" data-dh="${g.k}" role="button" aria-expanded="${open}"><span>${dayLabel(g.k)}</span><span class="tag hcnt">${g.items.length}건</span></div>${items}</div>`;
  }).join("") + trashHtml;
}
let histDeleted = new Map();
async function restoreHist(id) {
  const r = histDeleted.get(String(id)); if (!r) return;
  const rec = pickH(r);
  saveJ("sdj-hdel", loadJ("sdj-hdel", []).filter((x) => String(x) !== String(id)));
  const tr = loadJ("sdj-htrash", []), t = tr.find((x) => String(x.rec.id) === String(id));
  saveJ("sdj-htrash", tr.filter((x) => x !== t));
  const rs = loadJ("sdj-hrest", []); if (!rs.includes(String(id))) rs.push(String(id)); saveJ("sdj-hrest", rs.slice(-200));
  if (t) { const hist = (await idbGet("history").catch(() => null)) || []; if (!hist.some((x) => String(x.id) === String(id))) { hist.push({ ...t.rec }); await idbSet("history", hist); } }
  histRemoteCache.items = histRemoteCache.items.concat([normHist(rec)]); // 서버 반영 전에도 바로 보이게
  queueHistOp("update", rec);
  renderHist(); renderPhotoRecent(); toast("되돌렸어요. 다른 폰에도 다시 보여요.", 3500);
}
let histOpen = new Set(); try { histOpen = new Set(JSON.parse(localStorage.getItem("sdj-hopen") || "[]")); } catch (e) {}
$("#histList").addEventListener("click", (e) => {
  const rb = e.target.closest("[data-rs]"); if (rb) { e.stopPropagation(); rb.disabled = true; restoreHist(rb.dataset.rs); return; }
  const h = e.target.closest("[data-dh]"); if (!h) return;
  const k = h.dataset.dh; histOpen.has(k) ? histOpen.delete(k) : histOpen.add(k);
  try { localStorage.setItem("sdj-hopen", JSON.stringify([...histOpen].slice(-60))); } catch (e2) {}
  renderHist();
});
$("#histList").addEventListener("click", (e) => {
  const it = e.target.closest("[data-i]"); if (!it) return;
  if (!histRows[+it.dataset.i]) return;
  openHistPrev(histRows, +it.dataset.i);
});
$("#histPeriod").addEventListener("click", (e) => { const b = e.target.closest("[data-p]"); if (!b) return; histState.period = b.dataset.p; [...$("#histPeriod").children].forEach((x) => x.classList.toggle("on", x === b)); renderHist(); });
$("#histQ").addEventListener("input", (e) => { histState.q = e.target.value; renderHist(); });


/* ---------- 탭 ---------- */
const TABS = ["home", "plan", "stock", "stat", "photo"];
const TITLES = { home: "승강업무 통합", plan: "일정", stock: "창고 재고", stat: "현황", photo: "사진대지" };
const pgOf = (k) => $("#pg" + k[0].toUpperCase() + k.slice(1));
let curTab = "home", statSeg = "acc";
/* ---------- 폰 뒤로가기: 열린 창을 하나씩 닫고, 창이 없으면 홈으로 ---------- */
const backStack = []; let ignorePop = 0, tabGuard = false;
function backSilently() { ignorePop++; history.back(); }
document.querySelectorAll(".sheet-back").forEach((el) => {
  new MutationObserver(() => {
    const i = backStack.lastIndexOf(el.id);
    if (!el.hidden && i < 0) { backStack.push(el.id); history.pushState({ sheet: el.id }, ""); }
    else if (el.hidden && i >= 0) { backStack.splice(i, 1); backSilently(); }
  }).observe(el, { attributes: true, attributeFilter: ["hidden"] });
});
window.addEventListener("popstate", () => {
  if (ignorePop > 0) { ignorePop--; return; }
  const id = backStack.pop();
  if (id) { const el = document.getElementById(id); if (el) el.hidden = true; return; }
  if (tabGuard) { tabGuard = false; showTab("home", true); }
});
function showTab(t, fromBack) {
  if (!fromBack) { if (t !== "home" && !tabGuard) { history.pushState({ tab: 1 }, ""); tabGuard = true; } else if (t === "home" && tabGuard && !backStack.length) { tabGuard = false; backSilently(); } }
  curTab = t;
  TABS.forEach((k) => { pgOf(k).hidden = k !== t; });
  [...$("#tabs").children].forEach((b) => b.classList.toggle("on", b.dataset.t === t));
  $("#ttl").textContent = TITLES[t]; $("#actBar").hidden = t !== "photo"; $("#cnt").hidden = t !== "photo";
  document.body.classList.toggle("has-bar", t === "photo");
  const nd = new Date();
  $("#subt").textContent = { home: `${nd.getMonth() + 1}월 ${nd.getDate()}일 ${"일월화수목금토"[nd.getDay()]}요일 · 대구교통공사 승강`, plan: "월간 점검·검사·중보수", stock: "창고 실재고 · 대체 부품", stat: "사고·고장 · 교체 이력", photo: "교체 전·후 사진으로 사진대지 만들기" }[t] || "";
  if (t === "photo") { renderJobs(); renderPhotoRecent(); }
  if (t === "home") renderHome();
  if (t === "plan") renderPlan();
  if (t === "stock") renderStock();
  if (t === "stat") renderStat();
  scrollTo(0, 0);
  try { localStorage.setItem("sdj-tab", t); } catch (e) {}
}
$("#tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-t]"); if (b) showTab(b.dataset.t); });

/* ---------- 데이터 읽는 곳 (나중에 사내 서버로 바뀌면 여기만 고치면 됨) ---------- */
const dataCache = {};
async function loadData(name) { if (dataCache[name]) return dataCache[name]; const r = await fetch("data/" + name + ".json", { cache: "no-cache" }); if (!r.ok) throw new Error(name); return (dataCache[name] = await r.json()); }
async function getPlan() {
  let st = null; try { st = await idbGet("plan"); } catch (e) {}
  if (st && st.items && st.items.length) return { items: st.items, demo: false, name: st.name || "" };
  const bi = await loadData("schedule").catch(() => null);
  if (bi && bi.items && bi.items.length) return { items: bi.items, demo: false, name: bi.name || "", builtin: true };
  const d = await loadData("sample").catch(() => ({})); return { items: d.plan || [], demo: true };
}
const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
function itemDate(it) { if (it.date) { const [y, m, d] = it.date.split("-").map(Number); return new Date(y, m - 1, d); } const d = today0(); d.setDate(d.getDate() + (it.off || 0)); return d; }
const WD = "일월화수목금토";
const dLabel = (d) => `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})`;
/* 지역번호 없는 일반전화(965-3204)는 앞에 053을 붙여서 걸린다 */
const genHref = (t) => { const d = String(t || "").replace(/[^\d]/g, ""); return "tel:" + (d.startsWith("0") || d.length > 8 ? d : "053" + d); };
const telHref = (t) => "tel:" + String(t || "").replace(/[^\d+]/g, "");
const chipsHtml = (list, cur) => list.map(([v, l]) => `<button data-f="${v}"${v === cur ? ' class="on"' : ""}>${l}</button>`).join("");
const stnHtml = (t) => esc(t).replace(/([가-힣A-Za-z0-9]+?)(\([^)]*\))/g, "<b>$1</b><i>$2</i>");
const CATS = ["점검", "검사", "중보수", "수선"];
const catCls = { "점검": "c1", "검사": "c2", "중보수": "c3", "수선": "c3" };
const lineCls = { "1호선": "l1", "2호선": "l2" };
const itemHtml = (it) => `<div class="item"><div><span class="cat ${catCls[it.cat] || "c1"}">${esc(it.cat)}</span>${it.line ? `<span class="lt ${lineCls[it.line] || ""}"></span><small class="sub2">${esc(it.line)} ${esc(it.kind || "")}</small>` : ""}</div><div class="stn" style="margin-top:5px;font-size:15px;line-height:1.5">${stnHtml(it.text)}</div></div>`;


/* ---------- 비상연락망(업체) · 오늘 당직 지정 ---------- */
let dutyMode = null;
async function getContacts() {
  let st = null; try { st = await idbGet("contacts"); } catch (e) {}
  const hasVendor = (o) => o && ["1호선", "2호선"].some((k) => o[k] && (o[k].people || []).length);
  if (st && st.data && hasVendor(st.data)) return { data: st.data, demo: false };
  const bi = await loadData("contacts").catch(() => null);
  if (bi && hasVendor(bi)) return { data: { ...bi, ...((st && st.data && st.data.staff) ? { staff: st.data.staff } : {}) }, demo: false, builtin: true };
  const d = await loadData("sample").catch(() => ({}));
  return { data: { ...((d.work && d.work.vendor) || {}), ...((st && st.data && st.data.staff) ? { staff: st.data.staff } : {}) }, demo: true };
}
const todayKey = () => { const d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
async function getRosterAll() { try { const s = await idbGet("roster"); return (s && s.map) || {}; } catch (e) { return {}; } }
async function getDuty() { const m = await getRosterAll(), e = m[todayKey()] || {}; return { duty: e.duty || [], off: e.off || [], has: !!m[todayKey()] }; }
async function toggleDuty(key) {
  const m = await getRosterAll(), k = todayKey(), e = m[k] || { duty: [], off: [] };
  const duty = new Set(e.duty), off = new Set(e.off);
  if (duty.has(key)) duty.delete(key); else { duty.add(key); off.delete(key); }
  m[k] = { duty: [...duty], off: [...off] }; await idbSet("roster", { map: m, ts: Date.now() });
}
const telNorm = (t) => { const d = String(t).replace(/\D/g, ""); return d.length === 11 ? d.replace(/(\d{3})(\d{4})(\d{4})/, "$1-$2-$3") : d.length === 10 ? d.replace(/(\d{3})(\d{3})(\d{4})/, "$1-$2-$3") : String(t); };
function parseContacts(grids) {
  const res = {}, blocks = [];
  grids.forEach(({ grid }) => {
    [...grid.keys()].sort((a, b) => a - b).forEach((r) => {
      const row = grid.get(r);
      [...row.entries()].filter(([c, v]) => v.replace(/\s/g, "") === "성명").forEach(([c]) => {
        const right = [...row.entries()].filter(([cc]) => cc > c).sort((a, b) => a[0] - b[0]);
        const rc = (right.find(([, v]) => v.replace(/\s/g, "") === "직급") || [])[0];
        const tc = (right.find(([cc, v]) => /^(HP|H\.P|핸드폰|휴대폰|연락처|전화)/i.test(v.replace(/\s/g, "")) && (!rc || cc > rc)) || [])[0];
        if (!tc) return; blocks.push({ grid, r, nc: c, rc, tc });
      });
    });
  });
  blocks.sort((a, b) => a.r - b.r || a.nc - b.nc);
  blocks.forEach((b, i) => {
    let line = null, inn = "", gen = "";
    for (let r = b.r - 1; r >= Math.max(1, b.r - 6); r--) {
      const row = b.grid.get(r); if (!row) continue;
      row.forEach((v, c) => {
        if (c < b.nc - 2 || c > b.tc + 1) return;
        const m = /([12])\s*호선/.exec(v); if (m && !line) line = m[1] + "호선";
        const L = v.replace(/\s/g, "");
        const nextVal = () => { const rr = [...row.entries()].filter(([cc]) => cc > c).sort((a, b2) => a[0] - b2[0])[0]; return rr ? rr[1] : ""; };
        if (/^사내전화/.test(L) && !inn) inn = nextVal();
        if (/^일반전화/.test(L) && !gen) gen = nextVal();
      });
    }
    line = line || (i === 0 ? "1호선" : "2호선"); if (res[line]) return;
    const people = []; let miss = 0;
    const last = Math.max(...b.grid.keys());
    for (let r = b.r + 1; r <= last; r++) {
      const row = b.grid.get(r) || new Map(), name = (row.get(b.nc) || "").trim(), tel = (row.get(b.tc) || "").trim();
      if (!name || !/\d{3,4}[-\s]?\d{4}/.test(tel)) { if (++miss >= 3) break; continue; } miss = 0;
      if (/^(성명|NO)$/i.test(name)) break;
      people.push({ name, role: b.rc ? (row.get(b.rc) || "").trim() : "", tel: telNorm(tel) });
    }
    if (people.length) res[line] = { co: "", in: inn, gen: gen, people };
  });
  if (!Object.keys(res).length) throw new Error("비상연락망 모양을 찾지 못했어요 (성명·직급·HP 칸이 필요해요)");
  return res;
}

/* ---------- 홈 ---------- */
const callIc = '<svg class="ic" viewBox="0 0 24 24"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A15 15 0 013 6a2 2 0 012-2z"/></svg>';
const IC = {
  chk: '<svg class="ic" viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 00-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 005.4-5.4l-2.5 2.5-2.1-.4-.4-2.1z"/></svg>',
  ins: '<svg class="ic" viewBox="0 0 24 24"><path d="M9 4h6v3H9zM7 5H5v15h14V5h-2M9 13l2 2 4-4"/></svg>',
  rep: '<svg class="ic" viewBox="0 0 24 24"><path d="M12 9a3 3 0 100 6 3 3 0 000-6zM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/></svg>',
  alert: '<svg class="ic" viewBox="0 0 24 24"><path d="M12 3l10 18H2zM12 10v4M12 17.5v.5"/></svg>',
  cal: '<svg class="ic" viewBox="0 0 24 24"><path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"/></svg>',
  people: '<svg class="ic" viewBox="0 0 24 24"><path d="M9 11a4 4 0 100-8 4 4 0 000 8zM2 21a7 7 0 0114 0M16 3.5a4 4 0 010 7.5M22 21a7 7 0 00-4-6.3"/></svg>',
  db: '<svg class="ic" viewBox="0 0 24 24"><path d="M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/></svg>',
  photo: '<svg class="ic" viewBox="0 0 24 24"><path d="M4 7h4l2-3h4l2 3h4v13H4zM12 17a4 4 0 100-8 4 4 0 000 8z"/></svg>',
  search: '<svg class="ic" viewBox="0 0 24 24"><path d="M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4"/></svg>',
  box: '<svg class="ic" viewBox="0 0 24 24"><path d="M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8"/></svg>',
};
const catIc = { "점검": IC.chk, "검사": IC.ins, "중보수": IC.rep, "수선": IC.rep };
/* "동대구4 상좌" → "동대구4 상(좌)", "해안2좌4우" → "해안2(좌)4(우)" — 표시만 바꾸고 원본은 그대로 */
const fmtLR = (t) => String(t || "").replace(/(\d)\s*(상|하)?([좌우])(?![가-힣)])/g, (m, d, ud, lr) => `${d}${ud ? " " + ud : ""}(${lr})`);
const planRow = (it) => `<div class="prow2 ${lineCls[it.line] || ""}"><span class="bar4"></span><div class="pm"><div class="pt"><span class="cat ${catCls[it.cat] || "c1"}">${catIc[it.cat] || ""}${esc(it.cat)}</span>${it.line ? `<span>${esc(it.line)} ${esc(it.kind || "")}</span>` : ""}</div><div class="px stn">${stnHtml(fmtLR(it.text))}</div></div></div>`;
let homeCt = (() => { try { return localStorage.getItem("sdj-ct") || "1호선"; } catch (e) { return "1호선"; } })();

/* ---------- 공지사항: 사무실이 쓰고(암호), 업체 포함 모두가 홈 맨 위에서 봄 ---------- */
async function drawNotice() {
  const box = $("#hNotice"); if (!box) return;
  let n = null; try { n = JSON.parse(localStorage.getItem("sdj-notice") || "null"); } catch (e) {}
  const paint = (n) => {
    const on = n && n.text && String(n.on) !== "0" && String(n.on).toLowerCase() !== "false";
    const d = on && n.ts ? new Date(Number(n.ts)) : null;
    box.innerHTML = (on ? `<div class="notice"><b>📢 공지사항</b><div class="nt">${esc(n.text)}</div><div class="nm">${n.by ? esc(n.by) + " · " : ""}${d ? `${d.getMonth() + 1}/${d.getDate()}` : ""}</div></div>` : "") + `<div style="text-align:right"><button class="nbtn" id="nWrite">${on ? "공지 수정·내리기" : "공지 쓰기"} (사무실)</button></div>`;
    const nb = $("#nWrite"); if (nb) nb.onclick = () => writeNotice(n);
  };
  paint(n);
  const rows = await syncGet("notice");
  if (rows && rows.length) {
    const last = rows.reduce((a, b) => (Number(b.ts) >= Number(a.ts) ? b : a));
    try { localStorage.setItem("sdj-notice", JSON.stringify(last)); } catch (e) {}
    paint(last);
  }
}
async function writeNotice(cur) {
  const pw = (prompt("사무실 공지 암호", "") || "").trim(); if (!pw) return;
  const on = cur && cur.text && String(cur.on) !== "0";
  const t = prompt(on ? "공지 내용을 고치세요. 비우면 공지가 내려가요." : "공지 내용을 쓰세요.", on ? cur.text : "");
  if (t === null) return;
  const item = { id: String(Date.now()), ts: Date.now(), text: t.trim(), by: myName(), on: t.trim() ? 1 : 0 };
  let j = null;
  try { j = await fetch(SYNC_URL, { method: "POST", body: JSON.stringify({ key: SYNC_KEY, coll: "notice", pw, item }) }).then((x) => x.json()); } catch (e) {}
  if (j && j.ok) { try { localStorage.setItem("sdj-notice", JSON.stringify(item)); } catch (e) {} toast(item.on ? "공지를 올렸어요" : "공지를 내렸어요"); drawNotice(); }
  else toast(j && j.error === "pw" ? "암호가 달라요" : "공지를 올리지 못했어요 (인터넷·서버 확인)");
}
async function renderHome() {
  drawNotice();
  const [d, pl] = await Promise.all([loadData("sample").catch(() => null), getPlan()]);
  if (!d) { $("#hWork").innerHTML = '<div class="empty">데이터를 불러오지 못했어요</div>'; return; }
  const t0 = today0(), t0m = t0.getTime();
  const todays = pl.items.filter((it) => itemDate(it).getTime() === t0m).sort((a, b) => CATS.indexOf(a.cat) - CATS.indexOf(b.cat) || (a.line || "").localeCompare(b.line || ""));
  const accAll = await getAccAll(), openList = accAll.list.filter((a) => !a.done);
  const mStart = new Date(t0.getFullYear(), t0.getMonth(), 1).getTime();
  const doneMonth = accAll.list.filter((a) => a.done && itemDate(a).getTime() >= mStart).length;
  const wk0 = t0m - ((t0.getDay() + 6) % 7) * 864e5, wk1 = wk0 + 7 * 864e5;
  const weekN = pl.items.filter((it) => { const x = itemDate(it).getTime(); return x >= wk0 && x < wk1; }).length;
  $("#hTiles").innerHTML =
    `<button class="kpi" data-go="plan"><b>${todays.length}</b><small>오늘 작업</small></button>` +
    `<button class="kpi${openList.length ? " bad" : ""}" data-go="stat" data-seg="acc" data-af="open"><b>${openList.length}</b><small>처리 중 사고</small></button>` +
    `<button class="kpi ok" data-go="stat" data-seg="acc" data-af="done"><b>${doneMonth}</b><small>이번달 완료</small></button>` +
    `<button class="kpi" data-go="plan"><b>${weekN}</b><small>이번주 작업</small></button>`;
  $("#hAlert").innerHTML = openList.length
    ? `<div class="alertbox"><h3>${IC.alert}처리 중인 사고·고장 ${openList.length}건${accAll.demo ? ' <span class="tag smp">샘플</span>' : ""}</h3>` +
      openList.sort((a, b) => itemDate(b) - itemDate(a)).slice(0, 3).map((a) => `<div class="ar" data-go="stat" data-seg="acc" data-af="open"><b>${esc(accPlace(a) || "(역 미입력)")}</b><span>${esc(a.what || a.type || "")}</span><small class="when">${dLabel(itemDate(a))}</small></div>`).join("") + "</div>"
    : "";
  $("#hPlan").innerHTML = `<div class="ph"><h2>${IC.cal}오늘 일정 · ${dLabel(t0)}${pl.demo ? ' <span class="tag smp">샘플</span>' : ""}</h2><button class="more" data-go="plan">전체 보기</button></div>` +
    (todays.length ? todays.slice(0, 6).map(planRow).join("") + (todays.length > 6 ? `<button class="more" data-go="plan" style="display:block;margin:0 auto 10px">외 ${todays.length - 6}건 더 보기</button>` : "") : '<div class="empty1" style="padding:8px 14px 16px">오늘 잡힌 점검·검사·중보수가 없어요</div>');

  const ct = await getContacts(), duty = await getDuty();
  const cls = { "통상": "l0x", "1호선": "l1x", "2호선": "l2x" };
  const cell = (p, c) => `<a class="pc ${c}" href="${esc(telHref(p.tel))}"><span>${esc(p.name)}${p.role ? `<small class="rk">${esc(p.role)}</small>` : ""}</span>${callIc}</a>`;
  const grid = (arr, c, extra) => (arr && arr.length ? `<div class="pgrid${extra ? " " + extra : ""}">${arr.map((p) => cell(p, c)).join("")}</div>` : '<div class="empty1">없음</div>');
  const dset = new Set(duty.duty), oset = new Set(duty.off);
  const tabsHtml = ["1호선", "2호선", "staff"].map((k) => {
    if (k === "staff") return `<button data-ct="staff" class="staffT${homeCt === "staff" ? " on" : ""}">${IC.people}승강관리소${ct.data.staff ? "" : '<span class="tag smp" style="height:18px">샘플</span>'}</button>`;
    const v = ct.data[k] || {}, nD = (v.people || []).filter((p) => dset.has(k + "|" + p.name)).length;
    return `<button data-ct="${k}" class="${homeCt === k ? "on" : ""}"><span class="lt ${lineCls[k]}"></span>${k} ${esc((v.co || "").replace(/\s*엘리베이터$/, ""))}${nD ? ` · 당직 ${nD}` : ""}</button>`;
  }).join("");
  let body = "";
  if (homeCt === "staff" && ct.data.staff) {
    const S = ct.data.staff, groups = [];
    (S.people || []).forEach((p) => { let g = groups.find((x) => x.n === (p.grp || "관리소")); if (!g) groups.push((g = { n: p.grp || "관리소", a: [] })); g.a.push(p); });
    const nums = (S.gen || S.in) ? `<div class="cnum">${S.gen ? `<a href="${esc(genHref(S.gen))}"><small>일반전화 · 누르면 연결</small>${esc(S.gen)}</a>` : ""}${S.in ? `<span><small>사내전화</small>${esc(S.in)}</span>` : ""}</div>` : "";
    body = nums + '<div class="staffB">' + groups.map((g) => `<div class="sub">${esc(g.n)} ${g.a.length}명</div>${grid(g.a, "l0x")}`).join("") + "</div>";
  } else if (homeCt === "staff") {
    const st = (d.work && d.work.staff) || {};
    body = ["통상", "1호선", "2호선"].map((k) => `<div class="sub"><span class="lt ${lineCls[k] || ""}"></span>${k === "통상" ? "통상 근무" : k + " 담당"} ${(st[k] || []).length}명</div>${grid(st[k], cls[k])}`).join("") + '<div class="note" style="padding:0 14px 10px">관리소 직원 명단은 아직 샘플이에요. 실제 명단을 받으면 바꿔 넣어요.</div>';
  } else {
    const k = homeCt, v = ct.data[k] || {}, ppl = v.people || [], c = cls[k];
    const isD = (p) => dset.has(k + "|" + p.name), isO = (p) => oset.has(k + "|" + p.name) && !isD(p);
    const dayP = ppl.filter((p) => !isD(p) && !isO(p)), dutyP = ppl.filter(isD), offP = ppl.filter(isO);
    const nums = (v.gen || v.in) ? `<div class="cnum">${v.gen ? `<a href="${esc(genHref(v.gen))}"><small>일반전화 · 누르면 연결</small>${esc(v.gen)}</a>` : ""}${v.in ? `<span><small>사내전화</small>${esc(v.in)}</span>` : ""}</div>` : "";
    if (dutyMode === k) {
      body = nums + `<div class="sub duty">오늘 당직으로 지정할 사람을 누르세요</div><div class="pgrid">${ppl.map((p) => `<button class="pc dpick${isD(p) ? " on" : ""}" data-k="${k}|${esc(p.name)}"><span>${esc(p.name)}${p.role ? `<small class="rk">${esc(p.role)}</small>` : ""}</span><em>${isD(p) ? "당직 ✓" : "당직"}</em></button>`).join("")}</div>`;
    } else {
      body = nums + `<div class="sub duty">오늘 당직 ${dutyP.length}명</div>` + (dutyP.length ? grid(dutyP, c, "duty") : (duty.has ? '<div class="empty1">오늘 근무표에 당직이 없어요</div>' : `<div class="rsup"><p>근무표 엑셀을 올리면 오늘 당직·주간·휴무가 자동으로 나뉘어요</p><label class="btn sm">근무표 올리기<input type="file" accept=".xlsx,.xlsm" class="rsIn"></label></div>`)) +
        `<div class="sub">주간 근무 ${dayP.length}명</div>` + grid(dayP, c) +
        (offP.length ? `<div class="sub off">휴무 ${offP.length}명</div>${grid(offP, c, "offlist")}` : "");
    }
    body += `<div class="cfoot"><span class="note" style="margin:0">${ct.demo ? '<span class="tag smp">샘플 연락처</span>' : duty.has ? "오늘 근무표 반영됨" : "근무표 없음"}</span>${duty.has ? '<label class="link">근무표 다시 올리기<input type="file" accept=".xlsx,.xlsm" class="rsIn"></label>' : ""}</div>`;
  }
  $("#hWork").innerHTML = `<div class="ph"><h2>${IC.people}연락처 · 비상연락망</h2></div><div class="ctabs">${tabsHtml}</div>${body}`;

  const recent = accAll.list.slice().sort((a, b) => itemDate(b) - itemDate(a) || (b.id || 0) - (a.id || 0)).slice(0, 3);
  $("#hAcc").innerHTML = `<div class="ph"><h2>${IC.alert}최근 사고·고장${accAll.demo ? ' <span class="tag smp">샘플</span>' : ""}</h2><button class="more" data-go="stat" data-seg="acc">전체 보기</button></div>` + (recent.length ? recent.map((a) => accHtml(a, true)).join("") : '<div class="empty1" style="padding:8px 14px 16px">기록이 없어요</div>');

  const nPeople = Object.values(ct.data).reduce((n, v) => n + ((v && v.people) || []).length, 0);
  $("#hDataBody").innerHTML =
    `<div class="hsec" style="margin-top:0">비상연락망 ${ct.demo ? '<span class="tag smp">샘플 사용 중</span>' : `<span class="tag ok">${nPeople}명 불러옴</span>`}</div>` +
    `<div class="planbar"><label class="btn">엑셀·JSON 파일 불러오기<input type="file" accept=".xlsx,.xlsm,.json,application/json" id="ctFile"></label>${ct.demo ? "" : '<button class="btn sm danger" id="ctClear" style="flex:none">지우기</button>'}</div>` +
    `<details class="dtl"><summary>파일 저장이 안 되면: 붙여넣어서 불러오기</summary><textarea id="ctPaste" rows="4" placeholder="받은 연락망 글(JSON)을 그대로 붙여넣으세요"></textarea><button class="btn wide" id="ctPasteGo">붙여넣은 내용으로 불러오기</button></details>` +
    `<div class="hsec">업체 근무표 ${duty.has ? '<span class="tag ok">오늘 반영됨</span>' : '<span class="tag">오늘 근무표 없음</span>'}</div>` +
    `<label class="btn wide">근무표 엑셀 불러오기<input type="file" accept=".xlsx,.xlsm" id="rsFile"></label>` +
    '<p class="note">근무표를 넣으면 날짜별 주간·당직·휴무가 자동으로 나뉘어요. 비상연락망 이름과 맞춰 읽으니 연락망을 먼저 불러오세요.</p>';
}


/* 업체 근무표(엑셀) → 날짜별 당직·휴무. 이름 칸이면 '당/휴' 같은 표시를, 주간/당직 칸이면 적힌 이름을 읽음 */
function parseRoster(grids, fname, contacts) {
  const people = []; Object.entries(contacts).forEach(([ln, v]) => (v.people || []).forEach((p) => people.push({ key: ln + "|" + p.name, name: p.name })));
  const clean = (t) => String(t).replace(/\([^)]*\)/g, "").replace(/[\d\s]/g, "");
  const exact = (t) => { const c = clean(t); return c ? people.find((p) => p.name === c) : null; };
  const loose = (t) => { const c = clean(t); return c ? people.find((p) => p.name === c) || people.find((p) => c.includes(p.name)) : null; };
  const cls = (v) => { const x = String(v).replace(/\s/g, ""); if (!x) return "day"; if (/당|야간|숙직/.test(x)) return "duty"; if (/^(휴|연|비|대휴|OFF|off|결|병|공가|[-–—])/i.test(x)) return "off"; return "day"; };
  const out = {}; let matched = 0;
  grids.forEach(({ grid, merges }) => {
    let base = null;
    grid.forEach((cols) => cols.forEach((v) => { const m = /(20\d\d)\s*년\s*(\d{1,2})\s*월/.exec(v); if (m && !base) base = { y: +m[1], m: +m[2] }; }));
    if (!base) { const m = /(20\d\d)\D{0,3}(\d{1,2})/.exec(fname || ""); if (m && +m[2] >= 1 && +m[2] <= 12) base = { y: +m[1], m: +m[2] }; }
    const rows = [...grid.keys()].sort((a, b) => a - b), heads = [];
    rows.forEach((r) => {
      const cs = [...grid.get(r).entries()].filter(([c, v]) => /^\d{1,2}$/.test(v) && +v >= 1 && +v <= 31).sort((a, b) => a[0] - b[0]);
      let best = [], cur = [];
      cs.forEach(([c, v]) => { const prev = cur.length ? +cur[cur.length - 1][1] : null; if (prev !== null && (+v === prev + 1 || (+v === 1 && prev >= 28))) cur.push([c, v]); else cur = [[c, v]]; if (cur.length > best.length) best = cur.slice(); });
      if (best.length >= 5) heads.push({ r, days: best.map(([c, v]) => { const mg = merges.find((m) => m.r1 === r && m.c1 === c); return { day: +v, c0: c, c1: mg ? mg.c2 : c }; }) });
    });
    if (!heads.length) return;
    if (!base) { const m = /(\d{4})[-_.]?(\d{1,2})/.exec(fname || ""); const ans = prompt("몇 월 근무표인가요? (예: 2026-11)", m ? m[1] + "-" + m[2] : ""); const mm = /(20\d\d)\D+(\d{1,2})/.exec(ans || ""); if (!mm) throw new Error("몇 월인지 알 수 없어요"); base = { y: +mm[1], m: +mm[2] }; }
    let curM = heads[0].days[0].day > 20 ? base.m - 1 : base.m, prevDay = 0;
    const dcs = heads.map((h) => h.days.map((d) => { if (d.day < prevDay) curM++; prevDay = d.day; const dt = new Date(base.y, curM - 1, d.day); return { ...d, date: dt.getFullYear() + "-" + pad(dt.getMonth() + 1) + "-" + pad(dt.getDate()) }; }));
    const slot = (date) => out[date] || (out[date] = { duty: new Set(), off: new Set(), seen: new Set() });
    heads.forEach((h, hi) => {
      const end = hi + 1 < heads.length ? heads[hi + 1].r : rows[rows.length - 1] + 1, first = h.days[0].c0;
      for (let r = h.r + 1; r < end; r++) {
        const row = grid.get(r); if (!row) continue;
        const lefts = [...row.entries()].filter(([c]) => c < first).sort((a, b) => a[0] - b[0]).map(([, v]) => v);
        const who = lefts.map(exact).find(Boolean) || lefts.map(loose).find(Boolean);
        const kind = lefts.map((v) => v.replace(/\s/g, "")).map((x) => (/^(당직|숙직|야간)/.test(x) ? "duty" : /^(휴무|휴가|비번)/.test(x) ? "off" : /^주간/.test(x) ? "day" : "")).find(Boolean);
        row.forEach((v, c) => {
          if (c < first) return; const dc = dcs[hi].find((d) => c >= d.c0 && c <= d.c1); if (!dc) return;
          if (who) { const e = slot(dc.date), t = cls(v); matched++; e.seen.add(who.key); if (t === "duty") e.duty.add(who.key); else if (t === "off") e.off.add(who.key); }
          else if (kind) { const toks = String(v).split(/[,，/·\n]+|\s+/).filter(Boolean); toks.forEach((tk) => { const pp = exact(tk); if (!pp) return; matched++; const e = slot(dc.date); e.seen.add(pp.key); if (kind === "duty") e.duty.add(pp.key); else if (kind === "off") e.off.add(pp.key); }); }
        });
      }
    });
  });
  if (!matched) throw new Error("연락망에 있는 이름을 근무표에서 찾지 못했어요 (비상연락망을 먼저 불러왔는지, 근무표에 이름이 있는지 확인)");
  const map = {}; Object.entries(out).forEach(([d, e]) => { map[d] = { duty: [...e.duty], off: [...e.off] }; });
  return map;
}
document.addEventListener("change", async (e) => {
  if (e.target.id !== "rsFile" && !e.target.classList.contains("rsIn")) return;
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const ct = await getContacts(); if (ct.demo) throw new Error("비상연락망을 먼저 불러와 주세요");
    const map = parseRoster(await loadGrids(await f.arrayBuffer()), f.name, ct.data);
    const all = await getRosterAll(); const ds = Object.keys(map).sort();
    await idbSet("roster", { map: { ...all, ...map }, ts: Date.now() });
    toast(`${ds.length}일치 근무표 반영 (${ds[0].slice(5)} ~ ${ds[ds.length - 1].slice(5)})`, 4500); renderHome();
  } catch (err) { toast("불러오지 못했어요: " + err.message, 6000); }
});

/* 파일 저장이 안 되는 폰을 위한 '붙여넣어서 불러오기' */
function pasteInto(inputId, text) {
  const t = String(text || "").trim(); if (!t) return toast("붙여넣은 내용이 없어요");
  const dt = new DataTransfer(); dt.items.add(new File([t], "paste.json", { type: "application/json" }));
  const el = $("#" + inputId); el.files = dt.files; el.dispatchEvent(new Event("change", { bubbles: true }));
}
document.addEventListener("click", (e) => {
  if (e.target.id === "planPasteGo") { pasteInto("planFile", $("#planPaste").value); $("#planPaste").value = ""; }
  if (e.target.id === "ctPasteGo") { pasteInto("ctFile", $("#ctPaste").value); }
});

document.addEventListener("click", async (e) => {
  const m = e.target.closest(".dmode"); if (m) { dutyMode = dutyMode === m.dataset.m ? null : m.dataset.m; return renderHome(); }
  const dp = e.target.closest(".dpick"); if (dp) { await toggleDuty(dp.dataset.k); return renderHome(); }
  if (e.target.id === "ctClear") { if (confirm("불러온 비상연락망을 지우고 샘플로 되돌릴까요?")) { await idbSet("contacts", {}); renderHome(); } }
});
document.addEventListener("change", async (e) => {
  if (e.target.id !== "ctFile") return;
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    let data;
    if (/\.json$/i.test(f.name)) { const j = JSON.parse(await f.text()); data = j.contacts; } else data = parseContacts(await loadGrids(await f.arrayBuffer()));
    if (!data || !Object.keys(data).length) throw new Error("읽을 연락처가 없어요");
    const old = (await idbGet("contacts").catch(() => null)) || {}; const cur = old.data || {};
    Object.keys(data).forEach((k) => { if (!data[k].co && cur[k] && cur[k].co) data[k].co = cur[k].co; });
    await idbSet("contacts", { data: { ...cur, ...data }, ts: Date.now() });
    toast(`연락처 ${Object.values(data).reduce((n, v) => n + v.people.length, 0)}명 불러왔어요`, 4000); renderHome();
  } catch (err) { toast("불러오지 못했어요: " + err.message, 6000); }
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-go]"); if (!b || !b.closest("main")) return;
  if (b.dataset.seg) statSeg = b.dataset.seg;
  if (b.dataset.af) accState.f = b.dataset.af;
  showTab(b.dataset.go);
});
$("#hWork").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ct]"); if (!b) return;
  homeCt = b.dataset.ct; dutyMode = null; try { localStorage.setItem("sdj-ct", homeCt); } catch (er) {} renderHome();
});
$("#hAcc").addEventListener("click", async (e) => {
  const it = e.target.closest("[data-id]"); if (!it) return;
  const all = await accAllRaw(); const r = all.find((x) => x.id === +it.dataset.id); if (r) openAcc(r);
});
/* 키보드가 열리면 입력칸이 가려지지 않게 */
document.addEventListener("focusin", (e) => {
  const el = e.target; if (!el.matches || !el.matches("input[type=text],input[type=date],textarea,select") || !el.closest(".sheet")) return;
  setTimeout(() => { try { el.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (er) {} }, 300);
});


/* ---------- 일정 ---------- */
const planState = { p: "today", f: "all", q: "", view: "cal" };
function planTableHtml(rows, a, b) {
  const last = b.getDate();
  const lines = [...new Set(rows.map((x) => x.it.line).filter(Boolean))];
  if (!lines.length) return '<div class="note">표로 볼 노선 데이터가 없어요</div>';
  const KROWS = [["EL", "점검"], ["ES", "점검"], ["", "검사"]];
  let html = "";
  const COLW = 72, W = 36 + last * COLW;
  for (const line of lines) {
    let body = "";
    for (const [kind, cat] of KROWS) {
      const label = cat === "검사" ? "검사" : kind;
      let cells = "";
      for (let d = 1; d <= last; d++) {
        const hit = rows.filter((x) => x.it.line === line && x.it.cat === cat && (x.it.kind || "") === kind && x.d.getDate() === d);
        cells += `<td>${hit.map((x) => esc(fmtLR(x.it.text))).join("<br>")}</td>`;
      }
      body += `<tr><th>${label}</th>${cells}</tr>`;
    }
    let head = `<th></th>`;
    for (let d = 1; d <= last; d++) { const wd = new Date(a.getFullYear(), a.getMonth(), d).getDay(); head += `<th class="${wd === 0 ? "sun" : wd === 6 ? "sat" : ""}">${d}</th>`; }
    html += `<div class="hsec">${esc(line)}</div><div class="xlz"><table class="xltbl xlfit" style="width:${W}px"><colgroup><col style="width:36px">${`<col style="width:${COLW}px">`.repeat(last)}</colgroup><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
  }
  html = `<div class="xlscroll" data-w="${W}">${html}</div><div class="note" style="margin:2px 0 8px">두 손가락으로 벌리면 확대, 오므리면 한 달 전체가 보여요. 칸을 두 번 누르면 확대/전체 전환.</div>`;
  const jb = rows.filter((x) => x.it.cat === "중보수");
  if (jb.length) html += `<div class="hsec">중보수</div><div class="mini">${jb.map((x) => `<div><span>${dLabel(x.d)}</span><b>${esc(fmtLR(x.it.text))}</b></div>`).join("")}</div>`;
  return html;
}
/* 표 확대: 기본은 화면 폭에 한 달이 다 들어오게(맞춤), 두 손가락으로 최대 1.6배까지 */
function planFit() { const sc = $("#planTable .xlscroll"); return sc ? Math.min(1, (sc.clientWidth - 1) / +sc.dataset.w) : 1; }
function applyPlanZoom(anchorX) {
  const sc = $("#planTable .xlscroll"); if (!sc) return;
  const fit = planFit(), old = sc._z || fit;
  let z = planState.zoom == null ? fit : planState.zoom; z = Math.max(fit, Math.min(1.6, z)); planState.zoom = z;
  const cx = anchorX == null ? 0 : (sc.scrollLeft + anchorX) / old;
  sc.querySelectorAll(".xlz").forEach((el) => (el.style.zoom = z)); sc._z = z;
  if (anchorX != null) sc.scrollLeft = cx * z - anchorX; else if (z <= fit + 0.001) sc.scrollLeft = 0;
}
(() => {
  const box = $("#planTable"); let pz = null, lastTap = 0;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  box.addEventListener("touchstart", (e) => {
    const sc = e.target.closest(".xlscroll"); if (!sc) return;
    if (e.touches.length === 2) { pz = { d0: dist(e.touches), z0: sc._z || planFit() }; e.preventDefault(); }
    else if (e.touches.length === 1) { const n = Date.now(); if (n - lastTap < 300) { const fit = planFit(); planState.zoom = (sc._z || fit) > fit + 0.05 ? fit : Math.min(1, fit * 3.2); applyPlanZoom(e.touches[0].clientX - sc.getBoundingClientRect().left); } lastTap = n; }
  }, { passive: false });
  box.addEventListener("touchmove", (e) => {
    if (!pz || e.touches.length !== 2) return; e.preventDefault();
    const sc = e.target.closest(".xlscroll") || $("#planTable .xlscroll"); if (!sc) return;
    planState.zoom = pz.z0 * dist(e.touches) / pz.d0;
    applyPlanZoom((e.touches[0].clientX + e.touches[1].clientX) / 2 - sc.getBoundingClientRect().left);
  }, { passive: false });
  box.addEventListener("touchend", (e) => { if (e.touches.length < 2) pz = null; });
  window.addEventListener("resize", () => { if (!box.hidden) applyPlanZoom(); });
})();
function planRange(p) {
  const t = today0();
  if (p === "today") return [t, t];
  if (p === "week") { const a = new Date(t); a.setDate(t.getDate() - t.getDay()); const b = new Date(a); b.setDate(a.getDate() + 6); return [a, b]; } // 일요일 시작(점검표와 같게)
  return [new Date(t.getFullYear(), t.getMonth(), 1), new Date(t.getFullYear(), t.getMonth() + 1, 0)];
}
const dKey = (d) => d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
let planInit = false;
async function renderPlan() {
  const { items, demo, name } = await getPlan();
  $("#planDemo").hidden = !demo; $("#planClear").hidden = demo;
  const ds = items.map((i) => i.date).filter(Boolean).sort();
  $("#planSrc").innerHTML = demo ? '월간점검표 불러오기 <span class="tag smp">샘플 일정 보는 중</span>' : `${esc(name || "불러온 일정")} <span class="tag ok">${items.length}건${ds.length ? " · " + ds[0].slice(5).replace("-", "/") + "~" + ds[ds.length - 1].slice(5).replace("-", "/") : ""}</span>`;
  if (!planInit) { planInit = true; $("#planData").open = demo; }
  $("#planKind").innerHTML = chipsHtml([["all", "전체"], ["1호선", "1호선"], ["2호선", "2호선"], ["점검", "점검"], ["검사", "검사"], ["중보수", "중보수"]], planState.f);
  [...$("#planPeriod").children].forEach((b) => b.classList.toggle("on", b.dataset.p === planState.p));
  const [a, b] = planRange(planState.p), f = planState.f, q = planState.q.toLowerCase().replace(/\s/g, "");
  const match = (it) => (f === "all" || (f === "1호선" || f === "2호선" ? it.line === f : it.cat === f)) && (!q || hasText([it.text, it.cat, it.line, it.kind].join(" ").toLowerCase().replace(/\s/g, ""), q));
  const all = items.map((it) => ({ it, d: itemDate(it) })).filter((x) => match(x.it));
  const rows = all.filter((x) => x.d >= a && x.d <= b)
    .sort((x, y) => x.d - y.d || CATS.indexOf(x.it.cat) - CATS.indexOf(y.it.cat) || (x.it.line || "").localeCompare(y.it.line || "") || (x.it.kind || "").localeCompare(y.it.kind || ""));
  const t0 = today0().getTime();
  $("#planViewSw").hidden = planState.p !== "month";
  [...$("#planViewSw").children].forEach((btn) => btn.classList.toggle("on", btn.dataset.v === planState.view));
  const tableOn = planState.p === "month" && planState.view === "table";
  $("#planTable").innerHTML = tableOn ? planTableHtml(rows, a, b) : "";
  $("#planTable").hidden = !tableOn;
  if (tableOn) applyPlanZoom();
  // 이번달: 한눈에 보는 달력
  if (planState.p === "month" && !tableOn) {
    const y = a.getFullYear(), m = a.getMonth(), first = new Date(y, m, 1).getDay(), last = new Date(y, m + 1, 0).getDate();
    const byDay = {}; rows.forEach((x) => { const k = x.d.getDate(); (byDay[k] = byDay[k] || []).push(x.it.cat); });
    let cells = "일월화수목금토".split("").map((w) => `<div class="wd">${w}</div>`).join("");
    for (let i = 0; i < first; i++) cells += '<div class="d x"></div>';
    for (let dd = 1; dd <= last; dd++) {
      const dt = new Date(y, m, dd), k = dt.getTime(), cs = byDay[dd] || [];
      const dots = cs.slice(0, 6).map((c) => `<i class="${catCls[c] || "c1"}"></i>`).join("");
      cells += `<button class="d${cs.length ? " has" : ""}${k === t0 ? " t" : ""}${k < t0 ? " past" : ""}" data-day="${dKey(dt)}">${dd}<span class="dots">${dots}</span></button>`;
    }
    $("#planCal").innerHTML = `<div class="cal"><div class="cg">${cells}</div><div class="lg"><span><i></i>점검</span><span><i class="c2"></i>검사</span><span><i class="c3"></i>중보수</span><span>날짜를 누르면 그날로 이동</span></div></div>`;
  } else $("#planCal").innerHTML = "";
  if (tableOn) { $("#planList").innerHTML = ""; return; }
  if (!rows.length) { $("#planList").innerHTML = `<div class="empty">${IC.cal}이 기간·조건에 일정이 없어요${demo ? "" : "<br>다른 달 점검표는 위 ‘불러오기’에서 넣으세요."}</div>`; return; }
  const groups = []; rows.forEach((x) => { const k = x.d.getTime(); if (!groups.length || groups[groups.length - 1].k !== k) groups.push({ k, d: x.d, list: [] }); groups[groups.length - 1].list.push(x.it); });
  $("#planList").innerHTML = groups.map((g) => {
    const wd = g.d.getDay(), wc = wd === 0 ? "sun" : wd === 6 ? "sat" : "";
    return `<div class="dayg${g.k === t0 ? " today" : ""}" id="pd-${dKey(g.d)}"><div class="dayh"><span class="${wc}">${dLabel(g.d)}</span>${g.k === t0 ? '<span class="tag" style="background:var(--accent);color:var(--accent-ink)">오늘</span>' : ""}<small>${g.list.length}건</small></div>${g.list.map(planRow).join("")}</div>`;
  }).join("");
}
$("#planPeriod").addEventListener("click", (e) => { const b = e.target.closest("[data-p]"); if (b) { planState.p = b.dataset.p; renderPlan(); } });
$("#planViewSw").addEventListener("click", (e) => { const b = e.target.closest("[data-v]"); if (b) { planState.view = b.dataset.v; renderPlan(); } });
$("#planKind").addEventListener("click", (e) => { const b = e.target.closest("[data-f]"); if (b) { planState.f = b.dataset.f; renderPlan(); } });
$("#planQ").addEventListener("input", (e) => { planState.q = e.target.value; if (planState.q && planState.p === "today") planState.p = "month"; renderPlan(); });
$("#planCal").addEventListener("click", (e) => { const b = e.target.closest("[data-day]"); if (!b) return; const g = document.getElementById("pd-" + b.dataset.day); if (g) g.scrollIntoView({ behavior: "smooth", block: "start" }); else toast("그날은 일정이 없어요"); });
$("#planClear").onclick = async () => { if (!confirm("이 폰에 불러온 일정을 모두 지울까요?")) return; await idbSet("plan", { items: [] }); renderPlan(); toast("지웠어요"); };

/* 월간점검표 엑셀(.xlsx/.xlsm) 읽기 — AI 없이 표 모양(요일 줄·분류 칸)으로 직접 읽음, 파일은 이 폰 밖으로 나가지 않음 */
const xColNum = (ref) => { const m = /^([A-Z]+)(\d+)$/.exec(ref); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return [c, +m[2]]; };
async function loadGrids(buf) {
  const zip = await JSZip.loadAsync(buf);
  const txt = async (p) => { const f = zip.file(p); return f ? f.async("string") : null; };
  const dom = (s) => new DOMParser().parseFromString(s, "application/xml");
  const ss = [], sx = await txt("xl/sharedStrings.xml");
  if (sx) [...dom(sx).getElementsByTagName("si")].forEach((si) => ss.push([...si.getElementsByTagName("t")].filter((t) => t.parentNode.nodeName !== "rPh").map((t) => t.textContent).join("")));
  const names = Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/(\d+)\.xml/)[1]) - parseInt(b.match(/(\d+)\.xml/)[1]));
  const out = [];
  for (const sn of names) {
    const x = dom(await txt(sn)), grid = new Map(), merges = [];
    [...x.getElementsByTagName("c")].forEach((c) => {
      const [col, row] = xColNum(c.getAttribute("r")), t = c.getAttribute("t"); let v = "";
      if (t === "inlineStr") v = [...c.getElementsByTagName("t")].map((e) => e.textContent).join("");
      else { const ve = c.getElementsByTagName("v")[0]; if (!ve) return; v = t === "s" ? ss[+ve.textContent] || "" : ve.textContent; }
      v = String(v).trim(); if (!v) return;
      if (!grid.has(row)) grid.set(row, new Map()); grid.get(row).set(col, v);
    });
    [...x.getElementsByTagName("mergeCell")].forEach((m) => { const [a, b] = m.getAttribute("ref").split(":"); if (!b) return; const [c1, r1] = xColNum(a), [c2, r2] = xColNum(b); merges.push({ c1, r1, c2, r2 }); });
    out.push({ grid, merges });
  }
  return out;
}
async function readXlsx(buf, fname) {
  const grids = await loadGrids(buf);
  const items = []; let title = "";
  for (const { grid, merges } of grids) {
    let base = null;
    grid.forEach((cols) => cols.forEach((v) => { const m = /(20\d\d)\s*년\s*(\d{1,2})\s*월/.exec(v); if (m && !base) base = { y: +m[1], m: +m[2] }; }));
    if (!base) { const m = /(20\d\d)\D{0,3}(\d{1,2})/.exec(fname || ""); if (m && +m[2] >= 1 && +m[2] <= 12) base = { y: +m[1], m: +m[2] }; }
    const rowsSorted = [...grid.keys()].sort((a, b) => a - b);
    // 요일 줄 아래 "날짜 숫자 줄" 찾기: 1~31이 5개 이상 이어지는 줄
    const heads = [];
    rowsSorted.forEach((r) => {
      const cs = [...grid.get(r).entries()].filter(([c, v]) => /^\d{1,2}$/.test(v) && +v >= 1 && +v <= 31).sort((a, b) => a[0] - b[0]);
      let best = [], cur = [];
      cs.forEach(([c, v], i) => { const prev = cur.length ? +cur[cur.length - 1][1] : null; if (prev !== null && (+v === prev + 1 || (+v === 1 && prev >= 28))) cur.push([c, v]); else cur = [[c, v]]; if (cur.length > best.length) best = cur.slice(); });
      if (best.length >= 5) heads.push({ r, days: best.map(([c, v]) => { const mg = merges.find((m) => m.r1 === r && m.c1 === c); return { day: +v, c0: c, c1: mg ? mg.c2 : c }; }) });
    });
    if (!heads.length) continue;
    if (!base) { const m = /(\d{4})[-_.]?(\d{1,2})/.exec(fname || ""); const ans = prompt("몇 월 일정인가요? (예: 2026-11)", m ? m[1] + "-" + m[2] : ""); const mm = /(20\d\d)\D+(\d{1,2})/.exec(ans || ""); if (!mm) throw new Error("몇 월인지 알 수 없어요"); base = { y: +mm[1], m: +mm[2] }; }
    title = base.y + "년 " + base.m + "월";
    let curM = heads[0].days[0].day > 20 ? base.m - 1 : base.m, prevDay = 0;
    const dateOfHead = heads.map((h) => h.days.map((d) => { if (d.day < prevDay) curM++; prevDay = d.day; return { ...d, date: new Date(base.y, curM - 1, d.day) }; }));
    const cell = (r, c) => { const row = grid.get(r); return row ? row.get(c) : undefined; };
    heads.forEach((h, hi) => {
      const end = hi + 1 < heads.length ? heads[hi + 1].r : (rowsSorted[rowsSorted.length - 1] + 1), first = h.days[0].c0, dcs = dateOfHead[hi];
      for (let r = h.r + 1; r < end; r++) {
        let label = ""; const row = grid.get(r);
        if (row) for (const [c, v] of [...row.entries()].sort((a, b) => a[0] - b[0])) if (c < first) { label = v; break; }
        if (!label) { const m = merges.find((m) => m.r1 < r && m.r2 >= r && m.c1 < first); if (m) label = cell(m.r1, m.c1) || ""; }
        const L = label.replace(/\s/g, ""); let cls = null;
        const ln = (/([12])\s*호선/.exec(L) || /([12])/.exec(L) || [])[1];
        if (/^EL/i.test(L)) cls = { cat: "점검", kind: "EL", line: (ln || "1") + "호선" };
        else if (/^ES/i.test(L)) cls = { cat: "점검", kind: "ES", line: (ln || "1") + "호선" };
        else if (/^검사/.test(L)) cls = { cat: "검사", kind: "", line: "" };
        else if (/^중보수/.test(L)) cls = { cat: "중보수", kind: "", line: "" };
        else if (/^수선/.test(L)) cls = { cat: "수선", kind: "", line: "" };
        if (!cls || !row) continue;
        row.forEach((v, c) => {
          if (c < first) return; const dc = dcs.find((d) => c >= d.c0 && c <= d.c1); if (!dc) return;
          const text = v.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !/^[-–—\s]+$/.test(s)).join(" · "); if (!text) return;
          const dt = dc.date; items.push({ date: dt.getFullYear() + "-" + pad(dt.getMonth() + 1) + "-" + pad(dt.getDate()), ...cls, text });
        });
      }
    });
  }
  if (!items.length) throw new Error("월간점검표 모양을 찾지 못했어요 (날짜 숫자 줄과 EL/ES/검사/중보수 칸이 필요해요)");
  return { name: title + " 월간점검표", items };
}
$("#planFile").addEventListener("change", async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const res = /\.json$/i.test(f.name) ? JSON.parse(await f.text()) : await readXlsx(await f.arrayBuffer(), f.name);
    const items = (res.items || []).filter((it) => it && /^\d{4}-\d{2}-\d{2}$/.test(it.date || "") && it.text && it.cat);
    if (!items.length) throw new Error("읽을 일정이 없어요");
    let st = null; try { st = await idbGet("plan"); } catch (er) {}
    const nd = new Set(items.map((i) => i.date)); // 같은 날짜는 새 파일 내용으로 바꿈
    const keep = ((st && st.items) || []).filter((i) => !nd.has(i.date));
    await idbSet("plan", { items: keep.concat(items), ts: Date.now(), name: (res.name || "").replace(/\s*\(.*\)$/, "") || (st && st.name) || "" });
    const ds = [...nd].sort(); toast(`${items.length}건 불러왔어요 (${ds[0].slice(5)} ~ ${ds[ds.length - 1].slice(5)})`, 4500);
    renderPlan();
  } catch (err) { toast("불러오지 못했어요: " + err.message, 6000); }
});

/* ---------- 재고 ---------- */
/* ---------- 재고: 자재 엑셀(물품코드·품명·규격·상태·재고수량…)을 매번 새로 불러와 바꿔 넣음 ---------- */
const stockState = { q: "", f: "all", st: "all", mv: "", lim: 150 };
const stDisp = (name) => { const p = String(name || "").split(",").map((x) => x.trim()).filter(Boolean); return p.length > 1 ? p.slice(1).reverse().join("") + p[0] : String(name || "").trim(); };
const stKey = (x) => (x.code ? x.code : x.n + "/" + (x.sp || "")) + "|" + (x.st || "");
const num = (v) => { const n = parseFloat(String(v == null ? "" : v).replace(/,/g, "")); return isNaN(n) ? null : n; };
function parseStock(grids) {
  const C = { code: /^(물품코드|자재코드|코드)/, n: /^(품명|부품명|자재명|품목명?)$/, sp: /^(규격|사양|모델)/, unit: /^단위/, st: /^상태/, base: /^기초수량/, inq: /^(수입수량|입고수량|입고)/, outq: /^(불출수량|출고수량|출고)/, qty: /^(재고수량|현재고|재고|수량)$/, rsv: /^예약수량/, prop: /^적정재고/, safe: /^안전재고/, loc: /^(보관장소|보관위치|위치|로케이션)/, compat: /^(대체|호환)/ };
  const items = [];
  grids.forEach(({ grid }) => {
    const rows = [...grid.keys()].sort((a, b) => a - b);
    for (const r of rows) {
      const m = {}; grid.get(r).forEach((v, c) => { const L = String(v).replace(/\s/g, ""); for (const k in C) if (m[k] === undefined && C[k].test(L)) m[k] = c; });
      if (m.n === undefined || m.qty === undefined) continue;
      for (const rr of rows) {
        if (rr <= r) continue; const row = grid.get(rr), g = (k) => (m[k] === undefined ? "" : String(row.get(m[k]) || "").trim());
        const raw = g("n"), q = num(g("qty"));
        if (!raw || q === null || /합\s*계/.test(g("st") + raw)) continue;
        items.push({ code: g("code"), raw, n: stDisp(raw), sp: g("sp"), unit: g("unit"), st: g("st"), base: num(g("base")), inq: num(g("inq")), outq: num(g("outq")), qty: q, rsv: num(g("rsv")), th: Math.max(num(g("prop")) || 0, num(g("safe")) || 0), loc: g("loc"), compat: g("compat") });
      }
      break;
    }
  });
  if (!items.length) throw new Error("재고 표를 찾지 못했어요 (품명·재고수량 칸이 필요해요)");
  return items;
}
async function getStock() {
  let st = null; try { st = await idbGet("stock"); } catch (e) {}
  if (st && st.items && st.items.length) return { ...st, demo: false };
  const bi = await loadData("stock").catch(() => null);
  if (bi && bi.items && bi.items.length) return { ...bi, prev: null, demo: false, builtin: true };
  const d = await loadData("sample").catch(() => ({}));
  return { demo: true, items: (d.stock || []).map((x) => ({ ...x, raw: x.n, st: "", sample: true })), prev: null };
}
const stLow = (x) => x.qty > 0 && (x.th > 0 ? x.qty < x.th : x.sample ? x.qty <= 2 : x.qty === 1);
function stockView(S0) {
  const items = S0.items.map((x, i) => ({ ...x, i, key: stKey(x) }));
  const prev = S0.prev || null, cur = new Set(items.map((x) => x.key));
  if (prev) { items.forEach((x) => { const p = prev[x.key]; x.delta = p ? x.qty - p.qty : null; x.isNew = !p; });
    Object.entries(prev).forEach(([k, p]) => { if (!cur.has(k)) items.push({ ...p, qty: 0, gone: true, delta: -p.qty, key: k, i: items.length }); }); }
  const byCode = {}; items.forEach((x) => { if (x.code) (byCode[x.code] = byCode[x.code] || []).push(x); });
  items.forEach((x) => {
    let alt = x.compatList ? x.compatList.slice() : (x.compat && Array.isArray(x.compat) ? x.compat.slice() : []);
    if (x.code) (byCode[x.code] || []).forEach((y) => { if (y !== x && y.qty > 0) alt.push({ n: y.n, sp: (y.st || "") + (y.sp ? " " + y.sp : ""), qty: y.qty }); });
    if (typeof x.compat === "string" && x.compat) x.compat.split(/[,/·\n]+/).map((s) => s.trim()).filter(Boolean).forEach((nm) => { const y = items.find((z) => z !== x && (z.n === nm || z.raw === nm || z.code === nm) && z.qty > 0); alt.push(y ? { n: y.n, sp: y.sp, qty: y.qty } : { n: nm, sp: "", qty: null }); });
    x.alt = alt;
  });
  return items;
}
let stockItems = [];
async function renderStock() {
  const S0 = await getStock(); stockItems = stockView(S0);
  $("#stockDemo").hidden = !S0.demo; $("#stockClear").hidden = S0.demo || !!S0.builtin; $("#stockF").hidden = true;
  if (!stockInit) { stockInit = true; $("#stockData").open = S0.demo; }
  const when = S0.ts ? new Date(S0.ts) : null;
  $("#stockSrc").innerHTML = S0.demo ? '재고 엑셀 불러오기 <span class="tag smp">샘플 재고 보는 중</span>' : `${esc(S0.name || "재고 파일")} <span class="tag ok">${S0.items.length}품목${when ? ` · ${when.getMonth() + 1}/${when.getDate()} ${pad(when.getHours())}:${pad(when.getMinutes())} 기준` : ""}</span>`;
  const nZ = stockItems.filter((x) => x.qty === 0).length, nL = stockItems.filter(stLow).length;
  $("#stockF").innerHTML = [["all", "전체 품목", stockItems.length, ""], ["zero", S0.demo ? "재고 없음" : "재고 없음·소진", nZ, "zero"], ["low", S0.demo ? "부족 (1~2개)" : "부족·1개 남음", nL, "low"]].map(([v, l, n, c]) => `<button data-f="${v}" class="${c}${stockState.f === v ? " on" : ""}"><b>${n}</b><small>${l}</small></button>`).join("");
  const hasSt = stockItems.some((x) => x.st), hasMv = stockItems.some((x) => x.outq > 0 || x.inq > 0), hasD = stockItems.some((x) => x.delta);
  const chip = (attr, v, l, on) => `<button data-${attr}="${v}"${on ? ' class="on"' : ""}>${l}</button>`;
  $("#stockChips").innerHTML = (hasSt ? chip("st", "all", "전체", stockState.st === "all") + chip("st", "신품", "신품", stockState.st === "신품") + chip("st", "중고품", "중고품", stockState.st === "중고품") : "") +
    (hasMv || hasD ? '<span class="sep"></span>' : "") + (hasMv ? chip("mv", "out", "불출 있음", stockState.mv === "out") + chip("mv", "in", "입고 있음", stockState.mv === "in") : "") + (hasD ? chip("mv", "chg", "지난번보다 바뀐 것", stockState.mv === "chg") : "");
  $("#stockChips").hidden = !$("#stockChips").innerHTML;
  const q = stockState.q.toLowerCase().replace(/\s/g, "");
  let arr = stockItems;
  if (q) arr = arr.filter((x) => hasText([x.n, x.raw, x.sp, x.loc, x.code].join(" ").toLowerCase().replace(/\s/g, ""), q));
  if (stockState.f === "zero") arr = arr.filter((x) => x.qty === 0); else if (stockState.f === "low") arr = arr.filter(stLow);
  if (stockState.st !== "all") arr = arr.filter((x) => x.st === stockState.st);
  if (stockState.mv === "out") arr = arr.filter((x) => x.outq > 0); else if (stockState.mv === "in") arr = arr.filter((x) => x.inq > 0); else if (stockState.mv === "chg") arr = arr.filter((x) => x.delta);
  arr = arr.slice().sort((a, b) => a.n.localeCompare(b.n, "ko") || (a.sp || "").localeCompare(b.sp || "", "ko"));
  const shown = arr.slice(0, stockState.lim);
  $("#stockCnt").textContent = `${arr.length}품목${arr.length > shown.length ? ` 중 ${shown.length}개 표시` : ""}`;
  $("#stockList").innerHTML = shown.map((x) => {
    const cc = x.qty === 0 ? "zero" : "";
    let alt = "";
    if (cc) alt = x.alt.length ? `<div class="alt"><b>대체 가능</b> · ${x.alt.slice(0, 2).map((c) => `${esc(c.n)} ${esc(c.sp || "")}${c.qty !== null && c.qty !== undefined ? ` <b>${c.qty}개</b>` : ""}`).join(", ")}</div>` : (x.qty === 0 ? '<div class="alt none"><b>대체 부품 없음</b> · 구매 필요</div>' : "");
    const dl = x.gone ? '<span class="tag bad">이번 파일에 없음</span>' : x.isNew && S0.prev ? '<span class="tag">새로 생김</span>' : x.delta ? `<span class="tag ${x.delta < 0 ? "warn" : "ok"}">지난번 ${x.delta > 0 ? "+" : ""}${x.delta}</span>` : "";
    const meta = [x.sp, x.st, x.loc ? "위치 " + x.loc : ""].filter(Boolean).map(esc).join(" · ");
    return `<div class="srow ${cc}" data-i="${x.i}"><div class="sm"><b>${esc(x.n)}</b><div class="mt">${meta || "&nbsp;"}</div>${dl ? `<div style="margin-top:5px">${dl}</div>` : ""}${alt}</div><div class="q"><b>${x.qty}</b><small class="${cc ? "" : "okc"}">${cc === "zero" ? "없음" : (x.unit || "개")}</small></div></div>`;
  }).join("") + (arr.length > shown.length ? `<button class="btn ghost wide" id="stockMore" style="border:0;border-top:1px solid var(--line);border-radius:0">${Math.min(150, arr.length - shown.length)}개 더 보기</button>` : "") || `<div class="empty">${IC.box}${q ? `<b>‘${esc(stockState.q.trim())}’</b> 재고 없음<br><small>재고 목록에 없는 부품이에요</small>` : "재고 목록이 비어 있어요"}</div>`;
}
let stockInit = false;
$("#stockQ").addEventListener("input", (e) => { stockState.q = e.target.value; stockState.lim = 150; renderStock(); });
$("#stockF").addEventListener("click", (e) => { const b = e.target.closest("[data-f]"); if (b) { stockState.f = b.dataset.f; stockState.lim = 150; renderStock(); } });
$("#stockChips").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; if (b.dataset.st) stockState.st = b.dataset.st; if (b.dataset.mv) stockState.mv = stockState.mv === b.dataset.mv ? "" : b.dataset.mv; stockState.lim = 150; renderStock(); });
$("#stockFile").addEventListener("change", async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const items = parseStock(await loadGrids(await f.arrayBuffer()));
    const old = await idbGet("stock").catch(() => null), prev = {};
    if (old && old.items) old.items.forEach((x) => { prev[stKey(x)] = { n: x.n, raw: x.raw, sp: x.sp, st: x.st, code: x.code, unit: x.unit, qty: x.qty }; });
    await idbSet("stock", { items, ts: Date.now(), name: f.name.replace(/\.(xlsx|xlsm)$/i, ""), prev: old && old.items ? prev : null });
    stockParts(items);
    let msg = `${items.length}품목 불러왔어요`;
    if (old && old.items) { const ch = items.filter((x) => prev[stKey(x)] && prev[stKey(x)].qty !== x.qty).length, nk = new Set(items.map(stKey)), gone = Object.keys(prev).filter((k) => !nk.has(k)).length; msg += `\n지난번보다 바뀜 ${ch} · 없어짐 ${gone}`; }
    toast(msg, 5000); stockState.lim = 150; renderStock();
  } catch (err) { toast("불러오지 못했어요: " + err.message, 6000); }
});
$("#stockClear").onclick = async () => { if (!confirm("불러온 재고를 지우고 샘플로 되돌릴까요?")) return; await idbSet("stock", {}); renderStock(); };
// 사진대지 '부품 찾기'도 최신 재고 목록을 같이 쓰게
function stockParts(items) {
  const seen = new Set(PARTS.map((p) => p.n + "|" + p.sp));
  items.forEach((x) => { const k = x.n + "|" + (x.sp || ""); if (seen.has(k)) return; seen.add(k); PARTS.push({ n: x.n, sp: x.sp || "", o: x.raw || "", k: (x.n + (x.sp || "") + (x.raw || "")).toLowerCase().replace(/\s/g, ""), nk: x.n.replace(/\s/g, "") }); });
}
$("#stockList").addEventListener("click", async (e) => {
  if (e.target.id === "stockMore") { stockState.lim += 150; return renderStock(); }
  const r = e.target.closest("[data-i]"); if (!r) return; const x = stockItems.find((y) => y.i === +r.dataset.i); if (!x) return;
  const st = x.qty === 0 ? ["bad", x.gone ? "이번 파일에 없음" : "재고 없음"] : stLow(x) ? ["warn", "부족"] : ["ok", "정상"];
  const hist = ((await idbGet("history").catch(() => null)) || []).filter((h) => h.part && (h.part.includes(x.n) || x.n.includes(h.part))).slice(-8).reverse();
  const row = (l, v) => (v === null || v === undefined || v === "" ? "" : `<div><span>${l}</span><b>${esc(String(v))}</b></div>`);
  const io = [row("기초수량", x.base), row("입고(수입)", x.inq), row("불출", x.outq), row("예약", x.rsv), row("현재 재고", x.qty), x.delta !== null && x.delta !== undefined ? row("지난번 파일 대비", (x.delta > 0 ? "+" : "") + x.delta) : ""].join("");
  $("#stockDet").innerHTML = `<h3>${esc(x.n)}</h3><div class="note" style="margin:0">${esc(x.raw && x.raw !== x.n ? x.raw : "")}</div>
    <div class="bigq"><b style="color:var(--${st[0]})">${x.qty}</b><span>${esc(x.unit || "개")}</span><span class="tag ${st[0]}">${st[1]}</span></div>
    <dl class="dl">${x.code ? `<dt>물품코드</dt><dd>${esc(x.code)}</dd>` : ""}<dt>규격</dt><dd>${esc(x.sp || "-")}</dd>${x.st ? `<dt>상태</dt><dd>${esc(x.st)}</dd>` : ""}<dt>보관 위치</dt><dd>${esc(x.loc || "-")}</dd>${x.th ? `<dt>적정재고</dt><dd>${x.th}</dd>` : ""}</dl>
    <div class="hsec">대체 가능 부품</div>${x.alt.length ? `<div class="mini">${x.alt.map((c) => `<div><span>${esc(c.n)} · ${esc(c.sp || "")}</span><b>${c.qty !== null && c.qty !== undefined ? c.qty + "개" : "재고 확인"}</b></div>`).join("")}</div>` : '<div class="note">같은 물품코드의 다른 상태(신품·중고품)나 지정된 호환 부품이 없어요</div>'}
    <div class="hsec">입고·출고 (불러온 파일 기준)</div>${io ? `<div class="mini">${io}</div>` : '<div class="note">파일에 입고·불출 칸이 없어요</div>'}
    <div class="hsec">최근 교체 기록 (이 폰에서 만든 사진대지)</div>${hist.length ? `<div class="mini">${hist.map((h) => `<div><span>${esc((h.date || "").slice(4, 6))}/${esc((h.date || "").slice(6, 8))} · ${esc([h.station, h.unit ? (h.kind || "") + h.unit : ""].filter(Boolean).join(" "))}</span><b>${h.count || 1}${h.cu || "개"}</b></div>`).join("")}</div>` : '<div class="note">아직 기록이 없어요</div>'}`;
  $("#stockBack").hidden = false;
});
$("#stockClose").onclick = () => ($("#stockBack").hidden = true);
$("#stockBack").addEventListener("click", (e) => { if (e.target.id === "stockBack") $("#stockClose").click(); });



/* ---------- 현황(사고 · 장기 미수선 · 교체 이력) ---------- */
const accState = { f: "all", q: "", p: "month", k: "all" };
async function accAllRaw() {
  let saved; try { saved = await idbGet("acc"); } catch (e) { saved = undefined; }
  if (Array.isArray(saved)) return saved;
  const bi = await loadData("acc").catch(() => null);
  return bi && bi.items ? bi.items.slice() : [];
}
async function getAccAll() {
  let saved; try { saved = await idbGet("acc"); } catch (e) { saved = undefined; }
  if (Array.isArray(saved)) return { list: saved, demo: false };
  const bi = await loadData("acc").catch(() => null);
  if (bi && bi.items && bi.items.length) return { list: bi.items, demo: false, builtin: true };
  const d = await loadData("sample").catch(() => ({}));
  return { list: (d.acc || []).map((a, i) => ({ ...a, sid: "s" + i, station: a.place, kind: "", unit: "", type: a.kind, action: a.note, note: "" })), demo: true };
}
const accPlace = (a) => [a.station, a.unit ? (a.kind || "") + a.unit : ""].filter(Boolean).join(" ");
const toMin = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ""); return m ? +m[1] * 60 + +m[2] : null; };
function accTimes(a) {
  const r = toMin(a.tRecv), ar = toMin(a.tArr), d = toMin(a.tDone); if (r === null && ar === null && d === null) return "";
  const df = (x, y) => (x !== null && y !== null && y >= x ? y - x : null);
  const go = df(r, ar), tot = df(r, d), fix = df(ar, d);
  const parts = [a.tRecv && "접수 " + a.tRecv, a.tArr && "도착 " + a.tArr, a.tDone && "완료 " + a.tDone].filter(Boolean).join(" · ");
  const st = [go !== null && "출동 " + go + "분", fix !== null && "조치 " + fix + "분", tot !== null && "총 " + tot + "분"].filter(Boolean).join(" / ");
  return `<div class="sub2">${parts}${st ? ` <b>(${st})</b>` : ""}${a.nonrun && a.nonrun !== "없음" ? ` · 비운행 ${esc(a.nonrun)}` : ""}</div>`;
}
const nl = (t) => esc(t).replace(/\n/g, "<br>");
function accTL(a) {
  const r = toMin(a.tRecv), ar = toMin(a.tArr), d = toMin(a.tDone); if (r === null && ar === null && d === null) return "";
  const df = (x, y) => (x !== null && y !== null && y >= x ? y - x : null);
  const go = df(r, ar), fix = df(ar, d), tot = df(r, d);
  const node = (t, l) => `<div class="n${t ? " d" : " e"}"><i></i><small>${l}</small><b>${t || "--:--"}</b></div>`;
  const seg = (v, l) => `<div class="s${v !== null ? " f" : ""}">${v !== null ? `<em>${l} ${v}분</em>` : ""}</div>`;
  return `<div class="tl">${node(a.tRecv, "접수")}${seg(go, "출동")}${node(a.tArr, "도착")}${seg(fix, "조치")}${node(a.tDone, "완료")}${tot !== null ? `<div class="tot"><small>총</small><b>${tot}분</b></div>` : ""}</div>`;
}
function accTLm(a) {
  const r = toMin(a.tRecv), ar = toMin(a.tArr), d = toMin(a.tDone); if (r === null && ar === null && d === null) return "";
  const df = (x, y) => (x !== null && y !== null && y >= x ? y - x : null), go = df(r, ar), tot = df(r, d);
  return `<div class="tlm">${[a.tRecv && "접수 " + a.tRecv, a.tArr && "도착 " + a.tArr, a.tDone && "완료 " + a.tDone].filter(Boolean).join(" → ")}${go !== null ? ` · <b>출동 ${go}분</b>` : ""}${tot !== null ? ` · <b>총 ${tot}분</b>` : ""}</div>`;
}
const accHtml = (a, mini) => {
  const open = !a.done;
  return `<div class="acard${open ? " open" : ""}${mini ? " mini2" : ""}"${a.id ? ` data-id="${a.id}"` : ""}><div class="top"><b>${esc(accPlace(a) || "(역 미입력)")}</b><span class="when">${dLabel(itemDate(a))}</span></div>` +
    `<div class="tags">${a.type ? `<span class="tag">${esc(a.type)}</span>` : ""}<span class="tag ${open ? "bad" : "ok"}">${open ? "처리 중" : "처리 완료"}</span>${a.nonrun && a.nonrun !== "없음" ? `<span class="tag warn">비운행 ${esc(a.nonrun)}</span>` : ""}</div>` +
    (a.what ? `<div class="what">${esc(a.what)}</div>` : "") + (a.cause && !mini ? `<div class="act">원인 · ${esc(a.cause)}</div>` : "") + (a.action && !mini ? `<div class="act">▸ ${nl(a.action)}${a.part ? ` <span class="tag">교체 ${esc(a.part)}</span>` : ""}</div>` : "") + (mini ? accTLm(a) : accTL(a)) + (a.note && !mini ? `<div class="nt">${nl(a.note)}</div>` : "") + "</div>";
};


/* 사고·고장 조치 입력 (카톡 보고 양식 그대로) */
let accForm = { id: null, kind: "EL", type: "고장", non: "없음", done: 1, ft: "", ftM: false, tyM: false, dnM: false };
const A = (id) => $("#" + id);
function accFillUnits() { A("aUnit").innerHTML = '<option value="">호기</option>' + Array.from({ length: 40 }, (_, i) => `<option>${i + 1}</option>`).join(""); }
function accFillStations(line, sel) {
  const l = DATA.lines.find((x) => x.name === line) || DATA.lines[0];
  A("aStn").innerHTML = '<option value="">역 선택</option>' + l.stations.map((x) => `<option${x === sel ? " selected" : ""}>${esc(x)}</option>`).join("") + '<option value="__c">기타(직접 입력)</option>';
}
const segSet = (id, v) => [...A(id).children].forEach((b) => b.classList.toggle("on", b.dataset.v === String(v)));
function accFill(r) {
  accForm = { id: r.id || null, kind: r.kind || "EL", type: r.type || "고장", non: !r.nonrun || r.nonrun === "없음" ? "없음" : "있음", done: r.done === false || r.done === 0 ? 0 : 1, ft: r.ftype || "", ftM: !!r.ftype, tyM: !!r.id, dnM: !!r.id };
  const ln = r.line || ((DATA.lines.find((l) => l.stations.includes(r.station)) || {}).name) || "1호선";
  A("aDate").value = r.date || todayKey(); A("aLine").value = ln;
  const inList = DATA.lines.find((l) => l.name === ln).stations.includes(r.station);
  accFillStations(ln, inList ? r.station : (r.station ? "__c" : ""));
  A("aStn").value = inList ? r.station : (r.station ? "__c" : "");
  A("aStnC").hidden = inList || !r.station; A("aStnC").value = inList ? "" : (r.station || "");
  A("aUnit").value = r.unit || ""; segSet("aKind", accForm.kind); segSet("aType", accForm.type); segSet("aNon", accForm.non); segSet("aDone", accForm.done);
  A("aNonT").hidden = accForm.non !== "있음"; A("aNonT").value = accForm.non === "있음" ? r.nonrun || "" : "";
  A("aWhat").value = r.what || ""; A("aAct").value = r.action || ""; A("aNote").value = r.note || "";
  A("aCause").value = r.cause || ""; A("aPart").value = r.part || ""; A("aWorker").value = r.worker || "";
  if (!accForm.ft) accForm.ft = guessFt(accForm.kind, [r.what, r.cause, r.action].join(" ")); renderFt(); sgClear();
  A("aRecv").value = r.tRecv || ""; A("aArr").value = r.tArr || ""; A("aDoneT").value = r.tDone || "";
  A("aDel").hidden = !r.id; A("accTitle").textContent = r.id ? "사고·고장 조치 수정" : "사고·고장 조치 입력";
}


/* ---------- 입력 도우미: 장애유형 자동 선택 · 문장 추천(반완성) · 부품/작업자 추천 ---------- */
let PH = null;
const FT = { EL: ["도어장치", "구동장치", "제어장치", "감지장치", "부속장치", "인적", "기타"], ES: ["스텝장치", "핸드레일장치", "구동장치", "제어장치", "감지장치", "부속장치", "인적", "기타"] };
const FT_RULE = [
  ["인적", /전도|넘어|부주의|휠체어|유모차|손수레|캐리어|장난|외부\s*충격|충격/],
  ["핸드레일장치", /핸드레일|손잡이/],
  ["도어장치", /도어|문\s|문$|씰|개폐|닫힘|열림/],
  ["스텝장치", /스텝|롤러|콤|스커트|트레드/],
  ["구동장치", /브레이크|모터|감속기|체인|권상|로프|구동|베어링|역구동/],
  ["감지장치", /센서|포토|감지|세이프티|스위치\s*작동|리미트/],
  ["제어장치", /에러|기판|인버터|제어|마그네트|접점|역결상|전원|정전|차단기|퓨즈|PLC/i],
  ["부속장치", /버튼|통화|인터폰|비상호출|호출|조명|에어컨|냉방|환풍|카\s*내부|CCTV|표시기/i],
];
function guessFt(kind, text) {
  const t = String(text || ""); if (!t.trim()) return "";
  for (const [ft, re] of FT_RULE) if (re.test(t) && FT[kind].includes(ft)) return ft;
  return "";
}
const accTxt = () => [A("aWhat").value, A("aCause").value, A("aAct").value].join(" ");
function renderFt() { if (!A("aFt")) return; A("aFt").innerHTML = FT[accForm.kind].map((f) => `<button type="button" data-ft="${f}" class="${accForm.ft === f ? "on" : ""}">${f}</button>`).join(""); }
if (A("aFt")) A("aFt").addEventListener("click", (e) => { const b = e.target.closest("[data-ft]"); if (!b) return; accForm.ft = accForm.ft === b.dataset.ft ? "" : b.dataset.ft; accForm.ftM = true; renderFt(); });
const nz = (x) => String(x || "").toLowerCase().replace(/\s/g, "");
const toks = (x) => String(x || "").split(/[\s,·()/]+/).filter((w) => w.length >= 2);
let accMine = [];
async function loadMine() { try { accMine = ((await idbGet("acc")) || []).filter((a) => !a.sample); } catch (e) { accMine = []; } }
function phraseList(field) {
  const k = accForm.kind, base = (PH && PH[k] && PH[k][field]) || [], key = { what: "what", cause: "cause", action: "action" }[field];
  const mine = accMine.filter((a) => (a.kind || "EL") === k).map((a) => String(a[key] || "").split("\n")[0].trim()).filter(Boolean);
  const seen = new Set(), out = [];
  [...mine.reverse(), ...base].forEach((p) => { const z = nz(p); if (z && !seen.has(z)) { seen.add(z); out.push(p); } });
  return out;
}
function rankBy(list, ctx) { const ct = toks(ctx); if (!ct.length) return list; return list.map((p, i) => ({ p, s: ct.reduce((n, w) => n + (p.includes(w) ? 2 : nz(p).includes(nz(w).slice(0, 2)) ? 1 : 0), 0), i })).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.p); }
function suggest(field) {
  const el = A({ what: "aWhat", cause: "aCause", action: "aAct" }[field]), q = nz(el.value);
  let list = phraseList(field);
  if (q) list = list.filter((p) => nz(p) !== q && hasText(nz(p), q));
  else if (field === "cause") { const wp = (PH && PH[accForm.kind] && PH[accForm.kind].wpair && PH[accForm.kind].wpair[nz(A("aWhat").value)]) || []; list = [...wp, ...rankBy(list, A("aWhat").value).filter((p) => !wp.includes(p))]; }
  else if (field === "action") { const c = A("aCause").value.trim(), pr = (PH && PH[accForm.kind] && PH[accForm.kind].pair && PH[accForm.kind].pair[nz(c)]) || []; list = [...pr, ...rankBy(list, c || A("aWhat").value).filter((p) => !pr.includes(p))]; }
  return list.slice(0, q ? 6 : 5);
}
const hi = (p, q) => { if (!q) return esc(p); const i = p.toLowerCase().indexOf(q.toLowerCase()); return i < 0 ? esc(p) : esc(p.slice(0, i)) + "<b>" + esc(p.slice(i, i + q.length)) + "</b>" + esc(p.slice(i + q.length)); };
function sgClear() { ["sgWhat", "sgCause", "sgAct", "sgPart", "sgWorker"].forEach((id) => (A(id).innerHTML = "")); }
function sgShow(field) {
  sgClear();
  const map = { what: ["aWhat", "sgWhat"], cause: ["aCause", "sgCause"], action: ["aAct", "sgAct"] };
  if (map[field]) {
    const [inp, box] = map[field], q = A(inp).value.trim(), arr = suggest(field);
    A(box).innerHTML = arr.length ? `<span class="sl">${q ? "추천" : field === "action" && A("aCause").value.trim() ? "이 원인에 자주 한 조치" : field === "cause" && A("aWhat").value.trim() ? "이 현상에 자주 나온 원인" : "자주 쓰는 말"}</span>` + arr.map((p) => `<button type="button" data-sg="${inp}" data-v="${esc(p)}">${hi(p, q)}</button>`).join("") : "";
    return;
  }
  if (field === "part") {
    const q = nz(A("aPart").value); if (!q) return;
    const arr = PARTS.filter((p) => hasText(p.k, q)).slice(0, 6);
    A("sgPart").innerHTML = arr.length ? '<span class="sl">부품</span>' + arr.map((p) => { const v = p.n + (p.sp ? "(" + p.sp + ")" : "") + " 1개"; return `<button type="button" data-sg="aPart" data-v="${esc(v)}">${esc(p.n)} <small>${esc(p.sp || "")}</small></button>`; }).join("") : "";
    return;
  }
  if (field === "worker") {
    getContacts().then((ct) => {
      const ln = A("aLine").value, q = A("aWorker").value.trim();
      const used = accMine.filter((a) => a.worker && a.line === ln).map((a) => a.worker).reverse();
      const ppl = (((ct.data || {})[ln] || {}).people || []).map((p) => p.name);
      const all = [...new Set([...used, ...ppl])].filter((n) => !q || (n !== q && hasText(n, q))).slice(0, 8);
      A("sgWorker").innerHTML = all.length ? '<span class="sl">작업자</span>' + all.map((n) => `<button type="button" data-sg="aWorker" data-v="${esc(n)}">${hi(n, q)}</button>`).join("") : "";
    });
  }
}
const SGF = { aWhat: "what", aCause: "cause", aAct: "action", aPart: "part", aWorker: "worker" };
Object.entries(SGF).forEach(([id, f]) => {
  const el = A(id);
  el.addEventListener("focus", () => { loadMine().then(() => sgShow(f)); });
  el.addEventListener("input", () => { sgShow(f); autoFromText(); });
  el.addEventListener("blur", () => setTimeout(() => { const ae = document.activeElement; if (ae && (SGF[ae.id] || (ae.closest && ae.closest(".sugg")))) return; sgClear(); }, 150));
});
document.querySelectorAll("#accBack .sugg").forEach((b) => {
  b.addEventListener("pointerdown", (e) => { if (e.target.closest("[data-sg]")) e.preventDefault(); });
  b.addEventListener("click", (e) => {
    const c = e.target.closest("[data-sg]"); if (!c) return;
    const el = A(c.dataset.sg); el.value = c.dataset.v; autoFromText();
    const next = { aWhat: "aCause", aCause: "aAct" }[c.dataset.sg];
    if (next && !A(next).value.trim()) { A(next).focus(); } else { sgClear(); el.blur(); }
  });
});
function autoFromText() {
  const t = accTxt();
  if (!accForm.tyM) { const ty = /전도|넘어/.test(t) ? "전도" : /갇힘|갇혔|갇혀/.test(t) ? "갇힘" : "고장"; if (ty !== accForm.type) { accForm.type = ty; segSet("aType", ty); } }
}
function autoNon() {
  if (accForm.non !== "있음" || (A("aNonT").value.trim() && !A("aNonT").dataset.auto)) return;
  const a = toMin(normT(A("aRecv").value)), b = toMin(normT(A("aDoneT").value));
  if (a === null || b === null) return; let m = b - a; if (m < 0) m += 1440;
  A("aNonT").value = m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`; A("aNonT").dataset.auto = "1";
}
A("aNonT").addEventListener("input", () => { delete A("aNonT").dataset.auto; });
function autoDone() { if (accForm.dnM) return; const d = normT(A("aDoneT").value) ? 1 : 0; if (d !== accForm.done) { accForm.done = d; segSet("aDone", d); } }

/* 시간 입력: 숫자만 치면 10:59 모양으로 맞춤 */
function normT(v) {
  const d = String(v || "").replace(/\D/g, ""); if (!d) return "";
  let h, m;
  if (d.length <= 2) { h = +d; m = 0; } else if (d.length === 3) { h = +d[0]; m = +d.slice(1); } else { h = +d.slice(0, 2); m = +d.slice(2, 4); }
  return h > 23 || m > 59 ? "" : pad(h) + ":" + pad(m);
}
const tNow = () => { const d = new Date(); return pad(d.getHours()) + ":" + pad(d.getMinutes()); };
const tAdd = (t, n) => { const x = toMin(t); if (x === null) return ""; const y = (x + n) % 1440; return pad(Math.floor(y / 60)) + ":" + pad(y % 60); };
["aRecv", "aArr", "aDoneT"].forEach((id) => {
  const el = $("#" + id);
  el.addEventListener("input", () => { const d = el.value.replace(/\D/g, ""); if (d.length >= 4) el.value = normT(d.slice(0, 4)) || el.value; });
  el.addEventListener("blur", () => { const n = normT(el.value); el.value = n; autoNon(); autoDone(); });
  el.addEventListener("change", () => { autoNon(); autoDone(); });
});
$("#accBack").addEventListener("click", (e) => {
  const b = e.target.closest("[data-now],[data-add]"); if (!b) return;
  if (b.dataset.now) { $("#" + b.dataset.now).value = tNow(); autoNon(); autoDone(); return; }
  const base = normT($("#" + b.dataset.from).value); if (!base) return toast("앞 시간을 먼저 넣어 주세요");
  $("#" + b.dataset.add).value = tAdd(base, +b.dataset.n); autoNon(); autoDone();
});
function accRead() {
  const stn = A("aStn").value === "__c" ? A("aStnC").value.trim() : A("aStn").value;
  return { id: accForm.id || Date.now(), date: A("aDate").value || todayKey(), line: A("aLine").value, station: stn, kind: accForm.kind, unit: A("aUnit").value, type: accForm.type,
    what: A("aWhat").value.trim(), cause: A("aCause").value.trim(), action: A("aAct").value.trim(), part: A("aPart").value.trim(), worker: A("aWorker").value.trim(), ftype: "", nonrun: accForm.non === "있음" ? (A("aNonT").value.trim() || "있음") : "없음",
    tRecv: normT(A("aRecv").value), tArr: normT(A("aArr").value), tDone: normT(A("aDoneT").value), note: A("aNote").value.trim(), done: !!accForm.done };
}
function accText(r) {
  return [accPlace(r), r.what, r.cause, r.action, r.part ? "교체: " + r.part : "", r.worker, r.nonrun ? (r.nonrun === "없음" ? "(비운행 없음)" : "(비운행 " + r.nonrun + ")") : "", r.tRecv && "접수 " + r.tRecv, r.tArr && "도착 " + r.tArr, r.tDone && "완료 " + r.tDone, r.note ? "\n" + r.note : ""].filter((x) => x !== "" && x !== undefined && x !== false && x !== null).join("\n");
}
function parseKakao(raw) {
  const HDR = /^([가-힣A-Za-z·]{1,10}(?:\s[가-힣]{1,6})?)\s*(EL|ES|엘|에스)\s*0?(\d{1,2})\s*(?:호기)?$/i;
  const blocks = []; let cur = null;
  raw.replace(/\r/g, "").split("\n").map((x) => x.trim()).forEach((l) => { const m = HDR.exec(l); if (m) { cur = { station: m[1].trim(), kind: /^(el|엘)$/i.test(m[2]) ? "EL" : "ES", unit: String(+m[3]), lines: [] }; blocks.push(cur); } else if (cur) cur.lines.push(l); });
  return blocks.map((b) => {
    const r = { station: b.station, kind: b.kind, unit: b.unit, nonrun: "", tRecv: "", tArr: "", tDone: "" }, segs = []; let seg = [];
    const flush = () => { if (seg.length) segs.push(seg); seg = []; };
    b.lines.forEach((l) => {
      const tm = /^(접수|도착|완료)\s*:?\s*(\d{1,2})\s*(?::|시)\s*(\d{1,2})?/.exec(l);
      if (tm) { flush(); const v = pad(+tm[2]) + ":" + pad(+(tm[3] || 0)); if (tm[1] === "접수") r.tRecv = v; else if (tm[1] === "도착") r.tArr = v; else r.tDone = v; return; }
      if (!l) { flush(); return; }
      const nm = /\(?\s*비운행[^()\n]*\)?/.exec(l);
      if (nm) { const inner = nm[0].replace(/[()]|비운행|시간/g, "").trim(); r.nonrun = !inner || /없음/.test(inner) ? "없음" : inner; l = l.replace(nm[0], "").trim(); if (!l) return; }
      seg.push(l);
    });
    flush();
    const main = segs[0] || [];
    if (main.length > 2 && /^[가-힣]{2,4}$/.test(main[main.length - 1])) r.worker = main.pop();
    const pl = main.findIndex((x, i) => i > 0 && /^교체\s*[:：]/.test(x)); if (pl > 0) r.part = main.splice(pl, 1)[0].replace(/^교체\s*[:：]\s*/, "");
    r.what = main[0] || ""; r.action = main.slice(1).join("\n"); r.note = segs.slice(1).map((x) => x.join("\n")).join("\n");
    const all = [r.what, r.action, r.note].join(" ");
    r.type = /전도/.test(all) ? "전도" : /갇힘|갇혔/.test(all) ? "갇힘" : /정지/.test(all) ? "정지" : "고장";
    r.done = !!r.tDone; r.nonrun = r.nonrun || "없음";
    const ln = DATA.lines.find((l) => l.stations.includes(r.station)); r.line = ln ? ln.name : "";
    return r;
  });
}
async function accSaveRec(r) { const all = await accAllRaw(); const i = all.findIndex((x) => x.id === r.id); if (i >= 0) all[i] = r; else all.push(r); await idbSet("acc", all); }
function openAcc(r) { accFillUnits(); loadData("phrases").then((d) => (PH = d)).catch(() => {}); let ll = "1호선"; try { ll = localStorage.getItem("sdj-accline") || ll; } catch (e) {} accFill(r || { date: todayKey(), line: ll, kind: "EL", type: "고장", done: 0 }); A("accPaste").value = ""; A("accBack").hidden = false; }
$("#accNew").onclick = () => openAcc(null);
$("#aClose").onclick = () => (A("accBack").hidden = true);
A("accBack").addEventListener("click", (e) => { if (e.target.id === "accBack") A("aClose").click(); });
A("aLine").onchange = () => { accFillStations(A("aLine").value, ""); A("aStnC").hidden = true; };
A("aStn").onchange = () => { A("aStnC").hidden = A("aStn").value !== "__c"; if (!A("aStnC").hidden) A("aStnC").focus(); };
[["aKind", "kind"], ["aType", "type"], ["aNon", "non"], ["aDone", "done"]].forEach(([id, k]) => A(id).addEventListener("click", (e) => { const b = e.target.closest("[data-v]"); if (!b) return; accForm[k] = k === "done" ? +b.dataset.v : b.dataset.v; segSet(id, b.dataset.v); if (k === "non") { A("aNonT").hidden = accForm.non !== "있음"; autoNon(); } if (k === "type") accForm.tyM = true; if (k === "done") accForm.dnM = true; if (k === "kind") { if (!accForm.ftM) accForm.ft = guessFt(accForm.kind, accTxt()); renderFt(); } }));
A("aParse").onclick = async () => {
  const bl = parseKakao(A("accPaste").value); if (!bl.length) return toast("카톡 글 첫 줄이 '역 EL4' 모양이어야 해요 (예: 중앙 EL4)", 5000);
  if (bl.length === 1) { accFill({ ...bl[0], date: A("aDate").value || todayKey() }); toast("채웠어요. 확인하고 저장하세요"); return; }
  if (!confirm(`${bl.length}건이 붙어 있어요. 모두 저장할까요?\n(${bl.map((b) => b.station + b.kind + b.unit).join(", ")})`)) return;
  const date = A("aDate").value || todayKey(); let i = 0;
  for (const b of bl) await accSaveRec({ ...b, id: Date.now() + i++, date });
  A("accBack").hidden = true; toast(bl.length + "건 저장했어요"); renderStat();
};
A("aSave").onclick = async () => { const r = accRead(); try { localStorage.setItem("sdj-accline", r.line); } catch (e) {} if (!r.station && !r.what) return toast("역 또는 내용을 입력하세요"); await accSaveRec(r); A("accBack").hidden = true; toast("저장했어요"); renderStat(); };
A("aSend").onclick = () => {
  const r = accRead(); if (!r.station && !r.what) return toast("역 또는 내용을 입력하세요");
  const text = accText(r);
  // 공유 창은 누른 직후에 바로 띄워야 해서(안 그러면 막힘) 먼저 호출하고, 저장은 같이 진행
  let sp = null;
  if (navigator.share) sp = navigator.share({ text });
  accForm.id = r.id; const saving = accSaveRec(r).catch(() => {});
  if (!sp) { navigator.clipboard.writeText(text).then(() => toast("이 기기는 바로 보내기를 지원하지 않아 복사했어요. 단톡방에 붙여넣으세요", 5000), () => toast("복사하지 못했어요")); saving.then(renderStat); return; }
  sp.then(() => { A("accBack").hidden = true; toast("보냈어요. 저장도 됐어요"); }).catch((e) => { toast(e && e.name === "AbortError" ? "보내기를 취소했어요 (저장은 됐어요)" : "보내지 못했어요: " + (e && e.message), 5000); }).finally(() => saving.then(renderStat));
};
A("aCopy").onclick = async () => { try { await navigator.clipboard.writeText(accText(accRead())); toast("복사했어요. 단톡방에 붙여넣으세요"); } catch (e) { toast("복사하지 못했어요"); } };
A("aDel").onclick = async () => { if (!confirm("이 기록을 지울까요?")) return; const all = (await accAllRaw()).filter((x) => x.id !== accForm.id); await idbSet("acc", all); A("accBack").hidden = true; toast("지웠어요"); renderStat(); };
$("#accList").addEventListener("click", async (e) => { const it = e.target.closest("[data-id]"); if (!it) return; const all = await accAllRaw(); const r = all.find((x) => x.id === +it.dataset.id); if (r) openAcc(r); });
$("#accQ").addEventListener("input", (e) => { accState.q = e.target.value; renderStat(); });
async function renderStat() {
  [...$("#statSeg").children].forEach((b) => b.classList.toggle("on", b.dataset.s === statSeg));
  $("#sAcc").hidden = statSeg !== "acc"; $("#sLong").hidden = statSeg !== "long"; $("#sHist").hidden = statSeg !== "hist";
  if (statSeg === "hist") return renderHist();
  const d = await loadData("sample").catch(() => ({}));
  if (statSeg === "acc") {
    const { list, demo } = await getAccAll(); $("#accDemo").hidden = !demo;
    const t0 = today0(), mStart = new Date(t0.getFullYear(), t0.getMonth(), 1).getTime();
    const inP = list.filter((a) => accState.p === "all" || itemDate(a).getTime() >= mStart).filter((a) => accState.k === "all" || a.kind === accState.k || (!a.kind && (a.station || "").includes(accState.k)));
    const avg = (fn) => { const v = inP.map(fn).filter((x) => x !== null); return v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length) : null; };
    const diff = (x, y) => { const p = toMin(x), q = toMin(y); return p !== null && q !== null && q >= p ? q - p : null; };
    const aGo = avg((a) => diff(a.tRecv, a.tArr)), aFix = avg((a) => diff(a.tArr, a.tDone)), nOpen = inP.filter((a) => !a.done).length;
    $("#accStats").innerHTML =
      `<div><b>${inP.length}<em>건</em></b><small>${accState.p === "all" ? "전체" : "이번달"} 건수</small></div>` +
      `<div class="${nOpen ? "bad" : ""}"><b>${nOpen}<em>건</em></b><small>처리 중</small></div>` +
      `<div><b>${aGo === null ? "-" : aGo}<em>${aGo === null ? "" : "분"}</em></b><small>평균 출동</small></div>` +
      `<div><b>${aFix === null ? "-" : aFix}<em>${aFix === null ? "" : "분"}</em></b><small>평균 조치</small></div>`;
    const c = (attr, v, l, cur) => `<button data-${attr}="${v}"${cur === v ? ' class="on"' : ""}>${l}</button>`;
    $("#accF").innerHTML = c("f", "all", "전체", accState.f) + c("f", "open", "처리 중", accState.f) + c("f", "done", "처리 완료", accState.f) + '<span class="sep"></span>' +
      c("p", "month", "이번달", accState.p) + c("p", "all", "전체 기간", accState.p) + '<span class="sep"></span>' + c("k", "EL", "EL", accState.k) + c("k", "ES", "ES", accState.k);
    const q = accState.q.toLowerCase().replace(/\s/g, "");
    const arr = inP.filter((a) => accState.f === "all" || (accState.f === "done" ? a.done : !a.done))
      .filter((a) => !q || hasText([accPlace(a), a.type, a.ftype, a.what, a.cause, a.action, a.part, a.worker, a.note, a.nonrun].join(" ").toLowerCase().replace(/\s/g, ""), q))
      .sort((a, b) => (a.done === b.done ? 0 : a.done ? 1 : -1) || itemDate(b) - itemDate(a) || (b.id || 0) - (a.id || 0));
    $("#accCnt").textContent = q ? `검색 결과 ${arr.length}건 · 처리 중인 건이 위에 보여요` : `${arr.length}건 · 처리 중인 건이 위에 보여요`;
    $("#accList").innerHTML = arr.map((a) => accHtml(a)).join("") || `<div class="empty">${IC.alert}기록이 없어요</div>`;
  } else {
    const t = today0().getTime();
    const arr = (d.longrepair || []).map((x) => ({ ...x, days: Math.round((t - itemDate(x).getTime()) / 864e5) })).sort((a, b) => b.days - a.days);
    const over = arr.filter((x) => x.days >= 30).length;
    $("#longSum").innerHTML = `<div><b>${arr.length}<em>건</em></b><small>장기 미수선</small></div><div class="${over ? "bad" : ""}"><b>${over}<em>건</em></b><small>30일 넘음</small></div><div><b>${arr.length ? arr[0].days : 0}<em>일</em></b><small>가장 오래됨</small></div><div><b>${arr.length ? Math.round(arr.reduce((s, x) => s + x.days, 0) / arr.length) : 0}<em>일</em></b><small>평균 대기</small></div>`;
    $("#longList").innerHTML = arr.map((x) => `<div class="lrow${x.days >= 30 ? " over" : ""}"><div class="dd"><b>${x.days}</b><small>일째</small></div><div class="lm"><b>${esc(x.place)} · ${esc(x.item)}</b><div>${esc(x.why || "")} · ${dLabel(itemDate(x))}부터</div><div class="meter"><i style="width:${Math.min(100, Math.round((x.days / 60) * 100))}%"></i></div></div></div>`).join("") || `<div class="empty">장기 미수선이 없어요</div>`;
  }
}
$("#statSeg").addEventListener("click", (e) => { const b = e.target.closest("[data-s]"); if (b) { statSeg = b.dataset.s; renderStat(); } });
$("#accF").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.f) accState.f = b.dataset.f;
  if (b.dataset.p) accState.p = b.dataset.p;
  if (b.dataset.k) accState.k = accState.k === b.dataset.k ? "all" : b.dataset.k;
  renderStat();
});


let recentGroups = [];
$("#photoRecent").addEventListener("click", (e) => { const it = e.target.closest("[data-g]"); if (it && recentGroups[+it.dataset.g]) openHistPrev(recentGroups[+it.dataset.g], 0); });
async function renderPhotoRecent() {
  const h = (await idbGet("history").catch(() => null)) || [], box = $("#photoRecent");
  const g = new Map(); h.forEach((r) => { if (!g.has(r.ts)) g.set(r.ts, []); g.get(r.ts).push(r); });
  const list = [...g.entries()].sort((a, b) => b[0] - a[0]).slice(0, 5);
  if (!list.length) { box.hidden = true; return; }
  box.hidden = false; recentGroups = list.map(([, rs]) => rs);
  box.innerHTML = `<div class="ph"><h2>${IC.photo}최근 만든 사진대지</h2><button class="more" data-go="stat" data-seg="hist">교체 이력 보기</button></div>` + list.map(([ts, rs], gi) => {
    const dt = new Date(ts), place = [...new Set(rs.map((r) => [r.station, r.unit ? (r.kind || "") + r.unit : ""].filter(Boolean).join(" ")))].join(", ");
    return `<div class="rr" data-g="${gi}" style="cursor:pointer"><div class="rd">${dt.getMonth() + 1}/${dt.getDate()}</div><div class="rm"><b>${esc(place || "(역 미입력)")}</b><small>${esc([...new Set(rs.map((r) => r.part).filter(Boolean))].join(", ") || "부품 미입력")} · ${rs.length}건</small></div></div>`;
  }).join("");
}

/* ---------- 시작 ---------- */
async function init() {
  try { const r = await fetch("data/stations.json"); if (r.ok) Object.assign(DATA, await r.json()); } catch (e) {}
  try { const r = await fetch("data/parts.json"); if (r.ok) { const d = await r.json(); PARTS = d.items.map(([n, sp, o]) => ({ n, sp, o, k: (n + sp + o).toLowerCase().replace(/\s/g, ""), nk: n.replace(/\s/g, "") })); } } catch (e) {}
  try { const sk = await idbGet("stock"); if (sk && sk.items) stockParts(sk.items); } catch (e) {}
  try { const st = await idbGet("state"); if (st) { S.jobs = (st.jobs || []).map((j) => { const k = { layout: "v", partSpec: "", ...j }; if (k.part === "__custom") k.part = k.partCustom || ""; return k; }); S.tray = st.tray || []; S.seq = st.seq || 0; } } catch (e) {}
  renderJobs();
  try {
    const r = await fetch("template.xlsm"); tpl = await r.arrayBuffer(); tplInfo = await XlsmCore.inspectTemplate(tpl);
    renderJobs();
  } catch (e) { toast("양식을 불러오지 못했어요. 인터넷에 한 번 연결한 뒤 다시 열어 주세요.", 6000); }
  if (location.search.includes("shared")) { await intakeShared(); history.replaceState(null, "", location.pathname); }
  if ("serviceWorker" in navigator) {
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (had && !window.__rl && !making) { window.__rl = 1; toast("새 버전으로 바꾸는 중…", 1500); setTimeout(() => location.reload(), 800); } });
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((r) => r.update()).catch(() => {});
  }
  $("#foot").textContent = `버전 ${APP_VERSION}`;
  checkNewVersion();
  // 앱을 열 때는 항상 홈부터 (사진 공유로 들어온 경우만 사진대지)
  showTab(location.search.includes("shared") ? "photo" : "home");
  autoFlush(); flushHistQ();
}
/* 깃허브 페이지는 파일을 10분 동안 캐시해서 배포 직후엔 옛 버전이 뜬다 → version.json(캐시 안 함)과 비교해 새 버전이면 파일을 새로 받고 다시 연다 */
async function checkNewVersion() {
  try {
    const r = await fetch("version.json?t=" + Date.now(), { cache: "no-store" }); if (!r.ok) return;
    const v = (await r.json()).v; if (!v || v === APP_VERSION) return;
    const k = "sdj-upd-" + v; if (sessionStorage.getItem(k)) return; sessionStorage.setItem(k, "1"); // 한 번만 시도(무한 새로고침 방지)
    if (making) return;
    await Promise.all(["./", "index.html", "app.js", "xlsm-core.js"].map((u) => fetch(u, { cache: "reload" }).catch(() => {})));
    toast("새 버전으로 바꾸는 중…", 1500); setTimeout(() => location.reload(), 600);
  } catch (e) {}
}
init();
