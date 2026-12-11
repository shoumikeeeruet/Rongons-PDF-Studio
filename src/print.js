/* Rongon's PDF Studio — custom printing
 * Page selection, odd/even, manual two-sided printing for non-duplex printers,
 * paper size, orientation, pages per sheet, margins, scaling, quality and black & white.
 * Pages are rendered with pdf.js into images, laid out on sheets and sent to the Windows print dialog.
 */
"use strict";

const PAPER = {
  A4: { label: "A4", w: 595.28, h: 841.89 },
  A5: { label: "A5", w: 419.53, h: 595.28 },
  Letter: { label: "Letter", w: 612, h: 792 },
  Legal: { label: "Legal", w: 612, h: 1008 },
};
const MARGINS = { none: 0, small: 14.17, normal: 28.35 }; // points (0, 5 mm, 10 mm)
const QUALITY = { draft: 150, standard: 200, high: 300 };
const BLANK = -1;

const PRINT_DEFAULTS = {
  scope: "all",
  range: "",
  subset: "all",
  mode: "one", // one | manual | rodd | reven | rduplex
  reverseBack: true,
  reverseFront: false,
  blankForOdd: true,
  paper: "A4",
  orientation: "auto",
  perSheet: 1,
  margin: "small",
  scale: "fit",
  quality: "standard",
  gray: false,
  autoRotate: true,
  dialog: "preview",
};

let printJob = null; // { tab, app, pdf, opts, plan, stage, urls }

function loadPrintPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem("studio.print") || "{}");
    if (!saved.mode) saved.mode = saved.duplex ? "manual" : "one";
    delete saved.duplex;
    return { ...PRINT_DEFAULTS, ...saved, scope: "all", range: "" };
  } catch (_) {
    return { ...PRINT_DEFAULTS };
  }
}
function savePrintPrefs(o) {
  const { scope, range, ...keep } = o;
  localStorage.setItem("studio.print", JSON.stringify(keep));
}

// ------------------------------------------------------------------
// Page maths
// ------------------------------------------------------------------
function parseRange(text, total) {
  const out = [];
  const seen = new Set();
  for (const raw of text.split(/[,;]/)) {
    const t = raw.trim();
    if (!t) continue;
    let a, b;
    if (t.includes("-")) {
      const [x, y] = t.split("-", 2).map((s) => s.trim());
      a = x === "" ? 1 : Number(x);
      b = y === "" ? total : Number(y);
    } else {
      a = b = Number(t);
    }
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b > total || a > b) return null;
    for (let i = a; i <= b; i++) if (!seen.has(i)) { seen.add(i); out.push(i - 1); }
  }
  return out.length ? out : null;
}

function selectedPages(o, total, current) {
  let base;
  if (o.scope === "all") base = [...Array(total).keys()];
  else if (o.scope === "current") base = [Math.min(Math.max(current - 1, 0), total - 1)];
  else base = parseRange(o.range, total);
  if (!base) return null;
  if (isRongon(o)) return base; // Rongon's Style picks odd/even pages itself
  if (o.subset === "odd") base = base.filter((i) => i % 2 === 0);
  if (o.subset === "even") base = base.filter((i) => i % 2 === 1);
  return base;
}

/** Groups pages into printed sides (1, 2 or 4 pages on each side of paper). */
function toSides(pages, perSheet) {
  const sides = [];
  for (let i = 0; i < pages.length; i += perSheet) sides.push(pages.slice(i, i + perSheet));
  return sides;
}

/** Front = sides 1, 3, 5…  Back = sides 2, 4, 6… (with options for printers that stack differently). */
function duplexPlan(sides, o) {
  let front = sides.filter((_, i) => i % 2 === 0);
  let back = sides.filter((_, i) => i % 2 === 1);
  if (o.blankForOdd && front.length > back.length) back = back.concat([[BLANK]]);
  if (o.reverseFront) front = front.slice().reverse();
  if (o.reverseBack) back = back.slice().reverse();
  return { front, back };
}

// ------------------------------------------------------------------
// Rongon's Style — for a printer that prints the LAST page it receives FIRST.
// The order sent to the printer is the opposite of the order the paper comes out.
// ------------------------------------------------------------------
const isRongon = (o) => o.mode === "rodd" || o.mode === "reven" || o.mode === "rduplex";

/** Odd (or even) pages only; page 1 (or 2) comes out first, so they are sent last-to-first. */
function rongonSingle(pages, o, wantOdd) {
  const sel = pages.filter((i) => (i % 2 === 0) === wantOdd);
  return toSides(sel, Number(o.perSheet)).reverse();
}

/**
 * Step 1 = even pages, the last even page comes out first (sent 2, 4, 6).
 *          With an odd page count a blank comes out first (sent 2, 4, blank).
 * Step 2 = odd pages, the last odd page comes out first (sent 1, 3, 5).
 */
function rongonDuplex(pages, o) {
  const sides = toSides(pages, Number(o.perSheet));
  const odd = sides.filter((_, i) => i % 2 === 0);
  let even = sides.filter((_, i) => i % 2 === 1);
  if (sides.length % 2 === 1) even = even.concat([[BLANK]]);
  return { even, odd };
}

function sheetGeometry(o, firstPageLandscape) {
  const paper = PAPER[o.paper] || PAPER.A4;
  let landscape;
  if (o.orientation === "portrait") landscape = false;
  else if (o.orientation === "landscape") landscape = true;
  else if (Number(o.perSheet) === 2) landscape = !firstPageLandscape; // 2 portrait pages fit side by side on landscape paper
  else landscape = firstPageLandscape;
  const W = landscape ? paper.h : paper.w;
  const H = landscape ? paper.w : paper.h;
  const per = Number(o.perSheet);
  let cols = 1, rows = 1;
  if (per === 2) { if (W >= H) cols = 2; else rows = 2; }
  if (per === 4) { cols = 2; rows = 2; }
  const m = MARGINS[o.margin] ?? 0;
  const gap = per > 1 ? 8 : 0;
  const cellW = (W - 2 * m - gap * (cols - 1)) / cols;
  const cellH = (H - 2 * m - gap * (rows - 1)) / rows;
  return { W, H, m, gap, cols, rows, cellW, cellH, landscape };
}

// ------------------------------------------------------------------
// Rendering pages to images
// ------------------------------------------------------------------
async function renderPage(job, pageIdx, geo) {
  const { pdf, win, opts, storage } = job;
  const page = await pdf.getPage(pageIdx + 1);
  let rotation = page.rotate;
  let vp = page.getViewport({ scale: 1, rotation });
  const cellLandscape = geo.cellW > geo.cellH;
  if (opts.autoRotate && (vp.width > vp.height) !== cellLandscape && Math.abs(vp.width - vp.height) > 2) {
    rotation = (rotation + 90) % 360;
    vp = page.getViewport({ scale: 1, rotation });
  }
  let s = 1;
  if (opts.scale === "fit") s = Math.min(geo.cellW / vp.width, geo.cellH / vp.height);
  else if (opts.scale === "fill") s = Math.max(geo.cellW / vp.width, geo.cellH / vp.height);
  const dpi = QUALITY[opts.quality] || 200;
  const renderScale = Math.min((s * dpi) / 72, 6000 / Math.max(vp.width, vp.height));
  const rv = page.getViewport({ scale: renderScale, rotation });

  const canvas = win.document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(rv.width));
  canvas.height = Math.max(1, Math.ceil(rv.height));
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({
    canvasContext: ctx,
    viewport: rv,
    intent: "print",
    annotationMode: 3, // include form fields and your own highlights / drawings
    printAnnotationStorage: storage,
  }).promise;
  if (opts.gray) {
    ctx.globalCompositeOperation = "saturation";
    ctx.fillStyle = "hsl(0, 0%, 50%)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = "source-over";
  }
  const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", opts.quality === "high" ? 0.95 : 0.9));
  canvas.width = canvas.height = 0;
  page.cleanup();
  const url = URL.createObjectURL(blob);
  job.urls.push(url);
  return { url, w: vp.width * s, h: vp.height * s };
}

/** Renders the given sides and opens the Windows print dialog. */
async function printSides(job, sides, label, jobName) {
  const geo = job.geo;
  job.cancelled = false;
  const needed = [...new Set(sides.flat().filter((p) => p !== BLANK))];
  showProgress(0, needed.length, label);
  const images = new Map();
  for (let k = 0; k < needed.length; k++) {
    if (job.cancelled) throw new Error("cancelled");
    images.set(needed[k], await renderPage(job, needed[k], geo));
    showProgress(k + 1, needed.length, label);
  }

  const css = `
    @page { size: ${geo.W}pt ${geo.H}pt; margin: 0; }
    @media print {
      html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; height: auto !important; overflow: visible !important; }
      body > *:not(#printRoot) { display: none !important; }
      #printRoot { display: block !important; }
    }
    #printRoot .sheet { width: ${geo.W}pt; height: ${geo.H}pt; box-sizing: border-box; padding: ${geo.m}pt; background: #fff;
      display: grid; grid-template-columns: repeat(${geo.cols}, 1fr); grid-template-rows: repeat(${geo.rows}, 1fr);
      gap: ${geo.gap}pt; overflow: hidden; break-after: page; page-break-after: always; break-inside: avoid; }
    #printRoot .sheet:last-child { break-after: auto; page-break-after: auto; }
    #printRoot .cell { display: flex; align-items: center; justify-content: center; overflow: hidden; min-width: 0; min-height: 0; }
    #printRoot .cell img { display: block; flex: none; }
  `;
  let body = "";
  for (const side of sides) {
    body += '<div class="sheet">';
    for (const p of side) {
      if (p === BLANK) { body += '<div class="cell"></div>'; continue; }
      const im = images.get(p);
      body += `<div class="cell"><img src="${im.url}" style="width:${im.w}pt;height:${im.h}pt"></div>`;
    }
    body += "</div>";
  }

  // Replace the previous job (its images are freed only now, so a running print job is never cut off).
  const root = $("#printRoot");
  const oldUrls = printedUrls;
  printedUrls = job.urls;
  job.urls = [];
  $("#printStyle").textContent = css;
  root.innerHTML = body;
  setTimeout(() => oldUrls.forEach((u) => URL.revokeObjectURL(u)), 1000);
  await Promise.all([...root.querySelectorAll("img")].map((img) => img.decode().catch(() => {})));
  // Let the browser finish laying out the sheets before the print window reads them.
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  hideProgress();
  // The page title becomes the Windows print job name (used to watch the print queue).
  document.title = jobName || `${job.tab.name} — Rongon's PDF Studio`;
  await openPrintWindow(job.opts.dialog === "system");
  printModal.querySelector(".btn.primary")?.focus();
}

let printedUrls = [];

/** Opens the print window once. Uses WebView2's native call; falls back to window.print(). */
async function openPrintWindow(system) {
  if (TAURI) {
    try {
      await api.invoke("show_print_ui", { system });
      return;
    } catch (e) {
      console.warn("Native print window failed, using window.print()", e);
    }
  }
  window.print();
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function freeJobImages(job) {
  if (!job) return;
  job.urls.forEach((u) => URL.revokeObjectURL(u)); // only images not sent to the printer
  job.urls = [];
}

// ------------------------------------------------------------------
// Dialog
// ------------------------------------------------------------------
const printModal = $("#printModal");

function openPrintDialog() {
  const tab = activeTab();
  const app = viewerApp();
  if (!tab || !app || !app.pdfDocument) {
    toast(tab ? "Please wait until the PDF has loaded" : "Open a PDF first");
    return;
  }
  closeMenu?.();
  freeJobImages(printJob);
  const pdf = app.pdfDocument;
  printJob = {
    tab,
    app,
    pdf,
    win: tab.iframe.contentWindow,
    total: pdf.numPages,
    current: app.page || 1,
    opts: loadPrintPrefs(),
    stage: "options",
    plan: null,
    urls: [],
    cancelled: false,
  };
  renderPrintDialog();
  printModal.hidden = false;
}

function closePrintDialog() {
  if (printJob) printJob.cancelled = true;
  stopEvenWatch();
  updateTitle();
  printModal.hidden = true;
  hideProgress();
  try { activeTab()?.iframe?.contentWindow?.focus(); } catch (_) {}
  freeJobImages(printJob);
  printJob = null;
}

function seg(name, value, options) {
  return `<div class="seg" data-name="${name}">${options
    .map(([v, label]) => `<button type="button" data-value="${v}" class="${String(v) === String(value) ? "on" : ""}">${label}</button>`)
    .join("")}</div>`;
}
function sw(name, on, label, sub) {
  return `<label class="sw-row"><span><b>${label}</b>${sub ? `<small>${sub}</small>` : ""}</span>
    <input type="checkbox" data-name="${name}" ${on ? "checked" : ""}><i class="sw"></i></label>`;
}
function radio(name, value, current, label, sub) {
  return `<label class="radio-row"><input type="radio" name="${name}" data-name="${name}" value="${value}" ${value === current ? "checked" : ""}>
    <span><b>${label}</b>${sub ? `<small>${sub}</small>` : ""}</span></label>`;
}

function summaryText(job) {
  const o = job.opts;
  const pages = selectedPages(o, job.total, job.current);
  if (!pages) return { ok: false, text: `Enter valid pages between 1 and ${job.total}, like 1-5, 8, 11-13` };
  if (!pages.length) return { ok: false, text: "No pages match your choice" };
  const sides = toSides(pages, Number(o.perSheet));
  if (o.mode === "rodd" || o.mode === "reven") {
    const odd = o.mode === "rodd";
    const n = pages.filter((i) => (i % 2 === 0) === odd).length;
    if (!n) return { ok: false, text: `There are no ${odd ? "odd" : "even"} pages in your selection` };
    return { ok: true, text: `${n} ${odd ? "odd" : "even"} pages → page ${odd ? 1 : 2} comes out first` };
  }
  if (o.mode === "rduplex") {
    if (pages.length < 2) return { ok: false, text: "Choose at least 2 pages for duplex" };
    const r = rongonDuplex(pages, o);
    const blank = sides.length % 2 === 1 ? " + 1 blank" : "";
    return { ok: true, text: `${r.odd.length} sheets → step 1: ${r.even.length - (blank ? 1 : 0)} even sides${blank}, step 2: ${r.odd.length} odd sides` };
  }
  if (o.mode === "manual") {
    const plan = duplexPlan(sides, o);
    return { ok: true, text: `${pages.length} pages → ${plan.front.length} sheets of paper (front ${plan.front.length} sides, back ${plan.back.length} sides)` };
  }
  return { ok: true, text: `${pages.length} pages → ${sides.length} sheets of paper` };
}

function renderPrintDialog() {
  const job = printJob;
  if (!job) return;
  const o = job.opts;
  const card = $("#printCard");

  if (job.stage === "rwait") {
    const done = job.evenDone;
    card.innerHTML = `
      <div class="p-head"><h2>${done ? "Step 1 finished 🔔" : "Step 1: printing even pages"}</h2><button class="x" data-act="close" title="Close">✕</button></div>
      <div class="p-body">
        <p class="lead">${done ? "<b>Even pages are printed.</b>" : `<span class="spin"></span> ${escapeHtml(job.watchStatus || "")}`}</p>
        ${done
          ? `<p>Wait until the paper stops coming out. Then put the printed pages back into the printer your way, and click <b>Step 2: print odd pages</b>.</p>`
          : `<p>When the printer finishes the even pages, you will hear a bell and get a Windows notification. You can use other apps meanwhile.</p>`}
        <p class="note">Step 2 prints ${job.rplan.odd.length} odd sides. The last odd page comes out first.</p>
      </div>
      <div class="p-foot">
        <button class="btn" data-act="even-again">Print even pages again</button>
        <span class="grow"></span>
        <button class="btn" data-act="close">Close</button>
        <button class="btn primary" data-act="print-odd">Step 2: print odd pages (${job.rplan.odd.length})</button>
      </div>`;
    return;
  }

  if (job.stage === "back") {
    const n = job.plan.back.length;
    card.innerHTML = `
      <div class="p-head"><h2>Now print the back side</h2><button class="x" data-act="close" title="Close">✕</button></div>
      <div class="p-body">
        <p class="lead">The front side (${job.plan.front.length} sheets) was sent to the printer.</p>
        <ol class="steps">
          <li>Wait until all front pages have finished printing.</li>
          <li>Take the printed pages out. <b>Do not change their order.</b></li>
          <li>Turn the whole stack over so the blank side will be printed, and put it back in the paper tray.
              Keep the top edge of the pages going into the printer the same way as before.</li>
          <li>Click <b>Print back side</b>.</li>
        </ol>
        <p class="note">If the back pages come out upside down, turn the stack the other way next time.
          If they come out in the wrong order, change the “Reverse order” options and print again.</p>
      </div>
      <div class="p-foot">
        <button class="btn" data-act="front-again">Print front side again</button>
        <span class="grow"></span>
        <button class="btn" data-act="close">Done</button>
        <button class="btn primary" data-act="print-back">Print back side (${n})</button>
      </div>`;
    return;
  }

  const sum = summaryText(job);
  card.innerHTML = `
    <div class="p-head">
      <div><h2>Print</h2><div class="sub">${escapeHtml(job.tab.name)} • ${job.total} pages</div></div>
      <button class="x" data-act="close" title="Close">✕</button>
    </div>
    <div class="p-body grid">
      <section>
        <h3>Pages</h3>
        ${radio("scope", "all", o.scope, "All pages", `1 to ${job.total}`)}
        ${radio("scope", "current", o.scope, "Current page", `Page ${job.current}`)}
        ${radio("scope", "custom", o.scope, "Choose pages", "Example: 1-5, 8, 11-13")}
        <input class="range ${o.scope === "custom" ? "" : "dim"}" data-name="range" placeholder="1-5, 8, 11-13" value="${escapeHtml(o.range)}" spellcheck="false">
        ${isRongon(o) ? "" : `<h4>Include</h4>
        ${seg("subset", o.subset, [["all", "All"], ["odd", "Odd pages"], ["even", "Even pages"]])}`}
      </section>

      <section>
        <h3>Sides</h3>
        ${radio("mode", "one", o.mode, "One-sided", "Each side of paper printed separately")}
        ${radio("mode", "manual", o.mode, "Two-sided (manual)", "For printers without duplex: prints the fronts, you put the paper back, then it prints the backs")}
        <div class="${o.mode === "manual" ? "" : "dim"}">
          ${sw("reverseBack", o.reverseBack, "Reverse order for back side", "Recommended for most printers")}
          ${sw("reverseFront", o.reverseFront, "Reverse order for front side", "Only if your printer stacks pages face up")}
          ${sw("blankForOdd", o.blankForOdd, "Blank back for the last sheet", "Keeps pages matched when the count is odd")}
        </div>
        <h4>Rongon's Style</h4>
        ${radio("mode", "rodd", o.mode, "Rongon's Style Odd", "Odd pages only. Page 1 comes out first.")}
        ${radio("mode", "reven", o.mode, "Rongon's Style Even", "Even pages only. Page 2 comes out first.")}
        ${radio("mode", "rduplex", o.mode, "Rongon's Style Duplex", "Step 1: even pages, last even page comes out first (blank first if the page count is odd). A bell rings when done. Step 2: odd pages, last odd page comes out first.")}
        <p class="note">Tip: test with 2–4 pages first to learn how your printer takes paper back.</p>
      </section>

      <section>
        <h3>Layout</h3>
        <h4>Paper size</h4>
        ${seg("paper", o.paper, Object.keys(PAPER).map((k) => [k, PAPER[k].label]))}
        <h4>Orientation</h4>
        ${seg("orientation", o.orientation, [["auto", "Auto"], ["portrait", "Portrait"], ["landscape", "Landscape"]])}
        <h4>Pages per sheet</h4>
        ${seg("perSheet", o.perSheet, [[1, "1"], [2, "2"], [4, "4"]])}
        <h4>Margins</h4>
        ${seg("margin", o.margin, [["none", "None"], ["small", "Small"], ["normal", "Normal"]])}
        <h4>Scale</h4>
        ${seg("scale", o.scale, [["fit", "Fit to page"], ["actual", "Actual size"], ["fill", "Fill page"]])}
        ${sw("autoRotate", o.autoRotate, "Auto-rotate", "Turn landscape pages to fit the paper")}
      </section>

      <section>
        <h3>Quality &amp; colour</h3>
        <h4>Print quality</h4>
        ${seg("quality", o.quality, [["draft", "Draft 150 dpi"], ["standard", "Standard 200 dpi"], ["high", "High 300 dpi"]])}
        <h4>Colour</h4>
        ${seg("gray", o.gray ? "1" : "0", [["0", "Colour"], ["1", "Black &amp; white"]])}
        <h4>Print window</h4>
        ${seg("dialog", o.dialog, [["preview", "Edge print preview"], ["system", "Classic Windows dialog"]])}
        <p class="note">You choose the printer and number of copies in the next window.
          If your printer has special settings (tray, paper type), use the classic Windows dialog.</p>
      </section>
    </div>
    <div class="p-foot">
      <span class="summary ${sum.ok ? "" : "bad"}">${sum.text}</span>
      <span class="grow"></span>
      <button class="btn" data-act="close">Cancel</button>
      <button class="btn primary" data-act="print" ${sum.ok ? "" : "disabled"}>${{ manual: "Print front side", rodd: "Print odd pages", reven: "Print even pages", rduplex: "Step 1: print even pages" }[o.mode] || "Print"}</button>
    </div>`;
}

// One set of listeners for everything inside the dialog
printModal.addEventListener("click", async (e) => {
  const job = printJob;
  if (!job) return;
  if (e.target === printModal) return closePrintDialog();
  const segBtn = e.target.closest(".seg button");
  if (segBtn) {
    const name = segBtn.parentElement.dataset.name;
    let v = segBtn.dataset.value;
    if (name === "perSheet") v = Number(v);
    if (name === "gray") v = v === "1";
    job.opts[name] = v;
    renderPrintDialog();
    return;
  }
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act) return;
  try {
    if (act === "close") closePrintDialog();
    else if (act === "print") await startPrint();
    else if (act === "print-back") {
      await printSides(job, job.plan.back, "Preparing back side");
      closePrintDialog();
      toast("Back side sent to the printer");
    } else if (act === "front-again") await printSides(job, job.plan.front, "Preparing front side");
    else if (act === "print-odd") {
      stopEvenWatch();
      await printSides(job, job.rplan.odd, "Preparing odd pages", `${job.tab.name} - step 2 odd pages`);
      closePrintDialog();
      toast("Odd pages sent to the printer");
    } else if (act === "even-again") await printEvenStep(job);
  } catch (err) {
    hideProgress();
    if (String(err?.message) !== "cancelled") toast("Printing failed: " + (err?.message || err));
  }
});

printModal.addEventListener("change", (e) => {
  const job = printJob;
  const t = e.target;
  if (!job || !t.dataset.name || (t.type !== "checkbox" && t.type !== "radio")) return;
  const name = t.dataset.name;
  if (t.type === "checkbox") job.opts[name] = t.checked;
  else if (t.type === "radio") job.opts[name] = t.value;
  renderPrintDialog();
});

printModal.addEventListener("input", (e) => {
  const job = printJob;
  if (!job || e.target.dataset.name !== "range") return;
  job.opts.range = e.target.value.replace(/[^0-9,;\- ]/g, "");
  job.opts.scope = "custom";
  // Update only the summary so typing stays smooth
  const sum = summaryText(job);
  const s = printModal.querySelector(".summary");
  s.textContent = sum.text;
  s.classList.toggle("bad", !sum.ok);
  printModal.querySelector('[data-act="print"]').disabled = !sum.ok;
  printModal.querySelector('input[value="custom"]').checked = true;
  e.target.classList.remove("dim");
});

printModal.addEventListener("focusin", (e) => {
  if (e.target.dataset?.name === "range" && printJob && printJob.opts.scope !== "custom") {
    printJob.opts.scope = "custom";
    printModal.querySelector('input[value="custom"]').checked = true;
    e.target.classList.remove("dim");
  }
});

async function startPrint() {
  const job = printJob;
  const o = job.opts;
  const pages = selectedPages(o, job.total, job.current);
  if (!pages || !pages.length) return;
  savePrintPrefs(o);
  job.storage = job.pdf.annotationStorage.print;
  const first = await job.pdf.getPage(pages[0] + 1);
  const vp = first.getViewport({ scale: 1 });
  job.geo = sheetGeometry(o, vp.width > vp.height);
  const sides = toSides(pages, Number(o.perSheet));
  if (o.mode === "rodd" || o.mode === "reven") {
    const list = rongonSingle(pages, o, o.mode === "rodd");
    if (!list.length) return toast("There are no such pages in your selection");
    await printSides(job, list, "Preparing pages", `${job.tab.name} - ${o.mode === "rodd" ? "odd" : "even"} pages`);
    closePrintDialog();
    return;
  }
  if (o.mode === "rduplex") {
    primeAudio();
    job.rplan = rongonDuplex(pages, o);
    await printEvenStep(job);
    return;
  }
  if (o.mode !== "manual") {
    await printSides(job, sides, "Preparing pages");
    closePrintDialog();
    return;
  }
  job.plan = duplexPlan(sides, o);
  await printSides(job, job.plan.front, "Preparing front side");
  job.stage = "back";
  renderPrintDialog();
}

// ------------------------------------------------------------------
// Progress overlay
// ------------------------------------------------------------------
function showProgress(done, total, label) {
  const box = $("#printProgress");
  box.hidden = false;
  box.querySelector(".pp-label").textContent = `${label}… ${done} / ${total}`;
  box.querySelector(".pp-bar i").style.width = (total ? (done / total) * 100 : 100) + "%";
}
function hideProgress() {
  $("#printProgress").hidden = true;
}
$("#printProgress .btn").addEventListener("click", () => {
  if (printJob) printJob.cancelled = true;
  hideProgress();
});

// ------------------------------------------------------------------
// Rongon's Style Duplex: watch the Windows print queue, then ring a bell
// ------------------------------------------------------------------
async function printEvenStep(job) {
  const marker = "RPS" + Date.now().toString(36).toUpperCase();
  job.marker = marker;
  job.evenDone = false;
  job.watchStatus = "Waiting for you to click Print in the print window…";
  await printSides(job, job.rplan.even, "Preparing even pages", `${marker} ${job.tab.name} - step 1 even pages`);
  job.stage = "rwait";
  renderPrintDialog();
  watchEvenJob(job, marker);
}

async function watchEvenJob(job, marker) {
  if (!TAURI) {
    job.watchStatus = "Printer watching works only in the Windows app.";
    renderPrintDialog();
    return;
  }
  let result;
  try {
    job.watchStatus = "Waiting for the printer to finish the even pages…";
    renderPrintDialog();
    result = await api.invoke("watch_print_job", { marker });
  } catch (e) {
    result = "error";
  }
  if (printJob !== job || job.marker !== marker) return; // closed or restarted meanwhile
  updateTitle();
  if (result === "done") {
    job.evenDone = true;
    ringBell();
    notifyUser("Even pages are printed", "Put the pages back into the printer, then click \"Step 2: print odd pages\".");
  } else if (result === "timeout") {
    job.watchStatus = "The even pages job was not seen in the print queue. When they are printed, click Step 2.";
  } else if (result === "error") {
    job.watchStatus = "Could not watch the printer. When the even pages are printed, click Step 2.";
  } else {
    return; // stopped
  }
  renderPrintDialog();
}

function stopEvenWatch() {
  if (TAURI) api.invoke("stop_print_watch").catch(() => {});
}

let audioCtx = null;
function primeAudio() {
  try {
    audioCtx = audioCtx || new AudioContext();
    audioCtx.resume();
  } catch (_) {}
}

/** A soft two-strike bell made with Web Audio (no sound file needed). */
function ringBell() {
  try {
    primeAudio();
    const ctx = audioCtx;
    const strike = (t0) => {
      [[880, 1], [1320, 0.35], [1760, 0.5], [2640, 0.2]].forEach(([f, a]) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = "sine";
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(0.4 * a, t0 + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.2);
        o.connect(g).connect(ctx.destination);
        o.start(t0);
        o.stop(t0 + 2.3);
      });
    };
    strike(ctx.currentTime + 0.05);
    strike(ctx.currentTime + 0.95);
  } catch (_) {}
}

async function notifyUser(title, body) {
  try {
    const n = TAURI && TAURI.notification;
    if (n) {
      let ok = await n.isPermissionGranted();
      if (!ok) ok = (await n.requestPermission()) === "granted";
      if (ok) n.sendNotification({ title, body });
    }
  } catch (_) {}
  try {
    await api.win()?.requestUserAttention(2); // flash the taskbar button
  } catch (_) {}
}
