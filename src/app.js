/* Rongon's PDF Studio — tabs + split view shell around Mozilla pdf.js */
"use strict";

// ------------------------------------------------------------------
// Tauri bridge (with a small fallback so the UI also runs in a normal browser for testing)
// ------------------------------------------------------------------
const TAURI = window.__TAURI__;
const api = TAURI
  ? {
      invoke: (cmd, args) => TAURI.core.invoke(cmd, args),
      openDialog: (opts) => TAURI.dialog.open(opts),
      listen: (ev, cb) => TAURI.event.listen(ev, cb),
      win: () => TAURI.window.getCurrentWindow(),
      onDragDrop: (cb) => TAURI.webview.getCurrentWebview().onDragDropEvent(cb),
    }
  : {
      invoke: async (cmd, args) => {
        if (cmd === "read_pdf") return (await fetch(args.path)).arrayBuffer();
        if (cmd === "file_exists") return true;
        if (cmd === "startup_files") return [];
        return null;
      },
      openDialog: async () => {
        const p = prompt("PDF URL to open (browser test mode):");
        return p ? [p] : null;
      },
      listen: async () => {},
      win: () => null,
      onDragDrop: async () => {},
    };

// ------------------------------------------------------------------
// Small helpers
// ------------------------------------------------------------------
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const baseName = (p) => p.split(/[\\/]/).pop() || p;
const dirName = (p) => p.slice(0, Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/")));
const isPdf = (p) => /\.pdf$/i.test(p);
const samePath = (a, b) => a.replace(/\//g, "\\").toLowerCase() === b.replace(/\//g, "\\").toLowerCase();

const ICON_PDF =
  '<svg viewBox="0 0 24 24"><path d="M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm7 1.5V9h5.5L13 3.5zM7.5 13v5h1.3v-1.6h.8a1.7 1.7 0 0 0 0-3.4H7.5zm1.3 1.1h.8a.6.6 0 0 1 0 1.2h-.8v-1.2zM12 13v5h1.6a2.5 2.5 0 0 0 0-5H12zm1.3 1.1h.3a1.4 1.4 0 0 1 0 2.8h-.3v-2.8zM16.5 13v5h1.3v-2h1.7v-1.1h-1.7v-.8h1.9V13h-3.2z"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24"><path d="M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z"/></svg>';
const ICON_BIG =
  '<svg class="big-icon" viewBox="0 0 24 24"><path d="M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm7 1.5V9h5.5L13 3.5zM8 13h8v1.5H8V13zm0 3h8v1.5H8V16z"/></svg>';

let toastTimer = 0;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

// ------------------------------------------------------------------
// State
// ------------------------------------------------------------------
const state = {
  panes: [{ tabs: [], activeId: null }, { tabs: [], activeId: null }],
  split: false,
  vertical: false,
  ratio: 0.5,
  activePane: 0,
};
let nextId = 1;
const closedTabs = []; // for Ctrl+Shift+T

// ------------------------------------------------------------------
// DOM: build the two panes
// ------------------------------------------------------------------
const workspace = $("#workspace");
const paneEls = [0, 1].map(buildPane);
const divider = el("div", "divider");
workspace.append(paneEls[0].root, divider, paneEls[1].root);

function buildPane(i) {
  const root = el("section", "pane");
  root.dataset.pane = i;
  const bar = el("div", "tabbar");
  const tabs = el("div", "tabs");
  const add = el("button", "tab-add", "+");
  add.title = "Open PDF (Ctrl+O)";
  add.addEventListener("click", () => openWithDialog(i));
  bar.append(tabs, add);
  const views = el("div", "views");
  const empty = el("div", "empty");
  const dropHint = el("div", "drop-hint");
  root.append(bar, views, empty, dropHint);
  root.addEventListener("pointerdown", () => setActivePane(i), true);
  tabs.addEventListener("wheel", (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      tabs.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });
  return { root, bar, tabs, views, empty, dropHint };
}

// ------------------------------------------------------------------
// Tabs
// ------------------------------------------------------------------
function findTab(id) {
  for (let p = 0; p < 2; p++) {
    const tab = state.panes[p].tabs.find((t) => t.id === id);
    if (tab) return { tab, pane: p };
  }
  return null;
}

function findByPath(path) {
  for (let p = 0; p < 2; p++) {
    const tab = state.panes[p].tabs.find((t) => samePath(t.path, path));
    if (tab) return { tab, pane: p };
  }
  return null;
}

function activeTab(p = state.activePane) {
  const pane = state.panes[p];
  return pane.tabs.find((t) => t.id === pane.activeId) || null;
}

function createTab(path) {
  return { id: nextId++, path, name: baseName(path), iframe: null, status: "idle" };
}

/** Opens paths in a pane. Files that are already open are just brought to the front. */
function openPaths(paths, paneIdx = state.activePane) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return;
  if (paneIdx === 1 && !state.split) setSplit(true);
  let last = null;
  for (const path of list) {
    if (!isPdf(path) && TAURI) {
      toast(baseName(path) + " is not a PDF");
      continue;
    }
    const found = findByPath(path);
    if (found) {
      last = found;
      continue;
    }
    const tab = createTab(path);
    state.panes[paneIdx].tabs.push(tab);
    last = { tab, pane: paneIdx };
    addRecent(path);
  }
  if (last) activate(last.pane, last.tab.id);
  renderAll();
}

async function openWithDialog(paneIdx = state.activePane) {
  try {
    const res = await api.openDialog({
      multiple: true,
      directory: false,
      title: "Open PDF",
      filters: [{ name: "PDF files", extensions: ["pdf"] }],
    });
    if (!res) return;
    openPaths(Array.isArray(res) ? res : [res], paneIdx);
  } catch (e) {
    toast("Could not open the file picker");
  }
}

function activate(paneIdx, id) {
  const pane = state.panes[paneIdx];
  pane.activeId = id;
  state.activePane = paneIdx;
  const tab = pane.tabs.find((t) => t.id === id);
  if (tab) ensureLoaded(tab, paneIdx);
  renderPane(paneIdx);
  renderFocus();
  updateTitle();
  saveSession();
}

function setActivePane(i) {
  if (state.activePane === i) return;
  state.activePane = i;
  renderFocus();
  updateTitle();
}

function closeTab(id) {
  const found = findTab(id);
  if (!found) return;
  const { tab, pane: p } = found;
  const pane = state.panes[p];
  const idx = pane.tabs.indexOf(tab);
  pane.tabs.splice(idx, 1);
  destroyView(tab);
  closedTabs.push({ path: tab.path, pane: p });
  if (closedTabs.length > 25) closedTabs.shift();
  if (pane.activeId === id) {
    const next = pane.tabs[idx] || pane.tabs[idx - 1];
    pane.activeId = next ? next.id : null;
    if (next) ensureLoaded(next, p);
  }
  renderAll();
}

function closeOthers(id) {
  const found = findTab(id);
  if (!found) return;
  state.panes[found.pane].tabs.filter((t) => t.id !== id).forEach((t) => closeTab(t.id));
}

function closeRight(id) {
  const found = findTab(id);
  if (!found) return;
  const tabs = state.panes[found.pane].tabs;
  tabs.slice(tabs.indexOf(found.tab) + 1).forEach((t) => closeTab(t.id));
}

function reopenClosed() {
  const last = closedTabs.pop();
  if (last) openPaths([last.path], state.split ? last.pane : 0);
}

/** Moves a tab to another position or pane. Same pane = instant; other pane = view is re-created. */
function moveTab(id, toPane, toIndex = Infinity) {
  const found = findTab(id);
  if (!found) return;
  const { tab, pane: from } = found;
  const src = state.panes[from];
  const dst = state.panes[toPane];
  const oldIndex = src.tabs.indexOf(tab);
  src.tabs.splice(oldIndex, 1);
  if (from === toPane && toIndex > oldIndex) toIndex--;
  toIndex = Math.max(0, Math.min(toIndex, dst.tabs.length));
  dst.tabs.splice(toIndex, 0, tab);
  if (from !== toPane) {
    // An iframe reloads when it is moved in the page, so re-create it in the new pane.
    destroyView(tab);
    if (src.activeId === id) {
      const next = src.tabs[oldIndex] || src.tabs[oldIndex - 1];
      src.activeId = next ? next.id : null;
      if (next) ensureLoaded(next, from);
    }
    if (toPane === 1 && !state.split) state.split = true;
  }
  activate(toPane, id);
  // Dragging the last tab out of the right side closes the split.
  if (state.split && state.panes[1].tabs.length === 0 && from === 1) setSplit(false);
  renderAll();
}

function moveToOtherSide(id) {
  const found = findTab(id);
  if (!found) return;
  if (!state.split) {
    state.split = true;
    moveTab(id, 1);
  } else {
    moveTab(id, found.pane === 0 ? 1 : 0);
  }
}

function setSplit(on) {
  if (on === state.split) return;
  if (!on) {
    // Merge the right side into the left side.
    const right = state.panes[1];
    const left = state.panes[0];
    const activeRight = right.activeId;
    for (const t of right.tabs) {
      destroyView(t);
      left.tabs.push(t);
    }
    right.tabs = [];
    right.activeId = null;
    if (activeRight) left.activeId = activeRight;
    state.split = false;
    state.activePane = 0;
    const t = activeTab(0);
    if (t) ensureLoaded(t, 0);
  } else {
    state.split = true;
  }
  renderAll();
}

function toggleSplit() {
  if (state.split) {
    setSplit(false);
    return;
  }
  const left = state.panes[0];
  if (left.tabs.length >= 2 && left.activeId != null) {
    moveTab(left.activeId, 1); // put the current PDF on the right
  } else {
    setSplit(true);
    state.activePane = 1;
    renderAll();
  }
}

function cycleTab(dir) {
  const pane = state.panes[state.activePane];
  if (pane.tabs.length < 2) return;
  const idx = pane.tabs.findIndex((t) => t.id === pane.activeId);
  const next = pane.tabs[(idx + dir + pane.tabs.length) % pane.tabs.length];
  activate(state.activePane, next.id);
}

// ------------------------------------------------------------------
// PDF views (one pdf.js viewer iframe per tab, created only when first shown)
// ------------------------------------------------------------------
function ensureLoaded(tab, paneIdx) {
  if (tab.iframe) {
    if (tab.iframe.parentElement !== paneEls[paneIdx].views) {
      destroyView(tab);
    } else {
      return;
    }
  }
  const frame = document.createElement("iframe");
  frame.src = "pdfjs/web/viewer.html?file=";
  frame.title = tab.name;
  tab.iframe = frame;
  tab.status = "loading";
  const token = {};
  tab.token = token;
  frame.addEventListener("load", () => loadDocument(tab, frame, token), { once: true });
  paneEls[paneIdx].views.append(frame);
}

async function loadDocument(tab, frame, token) {
  const win = frame.contentWindow;
  hookFrame(win, tab);
  try {
    const [bytes] = await Promise.all([
      api.invoke("read_pdf", { path: tab.path }),
      win.PDFViewerApplication.initializedPromise,
    ]);
    if (tab.token !== token) return; // tab was moved or closed meanwhile
    // Create the array inside the viewer's own window so pdf.js does not copy it.
    const data = new win.Uint8Array(bytes);
    await win.PDFViewerApplication.open({ data, filename: tab.name });
    tab.status = "ready";
  } catch (e) {
    if (tab.token !== token) return;
    tab.status = "error";
    toast(String(e && e.message ? e.message : e).slice(0, 160));
  }
  renderTabs(findTab(tab.id)?.pane ?? 0);
}

function hookFrame(win, tab) {
  try {
    win.addEventListener("keydown", onKeyDown, true);
    win.addEventListener("pointerdown", () => {
      const f = findTab(tab.id);
      if (f) setActivePane(f.pane);
      closeMenu();
    }, true);
    // The app has its own Open button, so hide pdf.js's one (a linked file is allowed by the viewer's CSP).
    const link = win.document.createElement("link");
    link.rel = "stylesheet";
    link.href = "studio.css";
    win.document.head.append(link);
    // Use the app's own print screen instead of pdf.js's basic one
    // (pdf.js routes Ctrl+P and its print buttons through window.print).
    win.print = () => {
      const f = findTab(tab.id);
      if (f) activate(f.pane, tab.id);
      openPrintDialog();
    };
    win.document.addEventListener("click", (ev) => {
      if (ev.target.closest?.("#printButton, #secondaryPrint")) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        const f = findTab(tab.id);
        if (f) activate(f.pane, tab.id);
        openPrintDialog();
      }
    }, true);
  } catch (_) {}
}

function destroyView(tab) {
  tab.token = null;
  if (tab.iframe) {
    try {
      tab.iframe.contentWindow?.PDFViewerApplication?.close();
    } catch (_) {}
    tab.iframe.remove();
    tab.iframe = null;
  }
  tab.status = "idle";
}

function viewerApp(p = state.activePane) {
  const t = activeTab(p);
  try {
    return t?.iframe?.contentWindow?.PDFViewerApplication || null;
  } catch (_) {
    return null;
  }
}

// ------------------------------------------------------------------
// Rendering
// ------------------------------------------------------------------
function renderAll() {
  renderLayout();
  renderPane(0);
  renderPane(1);
  renderFocus();
  updateTitle();
  saveSession();
}

function renderLayout() {
  workspace.classList.toggle("split", state.split);
  workspace.classList.toggle("vertical", state.vertical);
  paneEls[1].root.hidden = !state.split;
  divider.hidden = !state.split;
  paneEls[0].root.style.flex = state.split ? `${state.ratio} 1 0` : "1 1 0";
  paneEls[1].root.style.flex = `${1 - state.ratio} 1 0`;
  $("#btnSplit").classList.toggle("on", state.split);
  $("#btnLayout").disabled = !state.split;
}

function renderFocus() {
  paneEls.forEach((p, i) => p.root.classList.toggle("focused", i === state.activePane));
}

function renderPane(i) {
  renderTabs(i);
  const pane = state.panes[i];
  for (const t of pane.tabs) {
    if (t.iframe) t.iframe.classList.toggle("active", t.id === pane.activeId);
  }
  const empty = paneEls[i].empty;
  if (pane.tabs.length === 0) {
    empty.hidden = false;
    renderEmpty(i);
  } else {
    empty.hidden = true;
  }
}

function renderTabs(i) {
  const pane = state.panes[i];
  const box = paneEls[i].tabs;
  box.textContent = "";
  for (const t of pane.tabs) {
    const tabEl = el("div", "tab");
    if (t.id === pane.activeId) tabEl.classList.add("active");
    if (t.status === "loading") tabEl.classList.add("loading");
    if (t.status === "error") tabEl.classList.add("error");
    tabEl.title = t.path;
    tabEl.dataset.id = t.id;
    tabEl.innerHTML = ICON_PDF.replace("<svg", '<svg class="tab-icon"');
    tabEl.append(el("span", "tab-name", t.name));
    const close = el("button", "tab-close");
    close.innerHTML = ICON_CLOSE;
    close.title = "Close (Ctrl+W)";
    close.addEventListener("pointerdown", (e) => e.stopPropagation());
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTab(t.id);
    });
    tabEl.append(close);
    tabEl.addEventListener("pointerdown", (e) => onTabPointerDown(e, t, i));
    tabEl.addEventListener("auxclick", (e) => {
      if (e.button === 1) {
        e.preventDefault();
        closeTab(t.id);
      }
    });
    tabEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openTabMenu(e.clientX, e.clientY, t.id);
    });
    box.append(tabEl);
  }
  const activeEl = box.querySelector(".tab.active");
  if (activeEl) activeEl.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function renderEmpty(i) {
  const empty = paneEls[i].empty;
  empty.innerHTML = ICON_BIG;
  empty.append(el("h3", null, i === 0 ? "Open a PDF to start reading" : "Right side"));
  empty.append(el("p", null, "Click Open, drop PDF files here, or drag a tab to this side."));
  const btn = el("button", "btn primary", "Open PDF");
  btn.addEventListener("click", () => openWithDialog(i));
  empty.append(btn);
  const recent = loadRecent();
  if (recent.length) {
    const box = el("div", "recent");
    box.append(el("h4", null, "Recent files"));
    for (const r of recent.slice(0, 10)) {
      const item = el("div", "recent-item");
      item.innerHTML = ICON_PDF;
      const text = el("div", "r-text");
      text.append(el("div", "r-name", baseName(r)), el("div", "r-path", dirName(r)));
      item.append(text);
      item.title = r;
      item.addEventListener("click", async () => {
        if (await api.invoke("file_exists", { path: r })) {
          openPaths([r], i);
        } else {
          toast("This file was moved or deleted");
          removeRecent(r);
          renderPane(i);
        }
      });
      box.append(item);
      api.invoke("file_exists", { path: r }).then((ok) => {
        if (!ok) item.classList.add("missing");
      });
    }
    empty.append(box);
  }
}

function updateTitle() {
  const t = activeTab();
  const title = t ? `${t.name} — Rongon's PDF Studio` : "Rongon's PDF Studio";
  document.title = title;
  try {
    api.win()?.setTitle(title);
  } catch (_) {}
}

// ------------------------------------------------------------------
// Tab dragging (pointer based, works over iframes)
// ------------------------------------------------------------------
let insertMark = null;

function onTabPointerDown(e, tab, paneIdx) {
  if (e.button !== 0) return;
  closeMenu();
  const startX = e.clientX;
  const startY = e.clientY;
  let dragging = false;
  let ghost = null;
  let target = null;
  // PDF views ignore the mouse while a tab is held, so the drag never gets "lost" over a PDF.
  document.body.classList.add("dragging-tab");
  if (state.panes[paneIdx].activeId !== tab.id || state.activePane !== paneIdx) activate(paneIdx, tab.id);

  const move = (ev) => {
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
      dragging = true;
      ghost = el("div", "ghost", tab.name);
      document.body.append(ghost);
    }
    ghost.style.transform = `translate(${ev.clientX + 14}px, ${ev.clientY + 10}px)`;
    target = dropTargetAt(ev.clientX, ev.clientY, tab.id);
    showDropTarget(target);
  };
  const up = () => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", up, true);
    document.body.classList.remove("dragging-tab");
    if (!dragging) return;
    ghost?.remove();
    showDropTarget(null);
    if (!target) return;
    if (target.type === "bar") moveTab(tab.id, target.pane, target.index);
    else if (target.type === "pane") moveTab(tab.id, target.pane);
    else if (target.type === "split") {
      state.split = true;
      moveTab(tab.id, 1);
    }
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", up, true);
}

function dropTargetAt(x, y, dragId) {
  const node = document.elementFromPoint(x, y);
  const paneEl = node?.closest?.(".pane");
  if (!paneEl) return null;
  const p = Number(paneEl.dataset.pane);
  const barRect = paneEls[p].bar.getBoundingClientRect();
  if (y <= barRect.bottom) {
    const tabs = [...paneEls[p].tabs.children];
    let index = tabs.length;
    for (let k = 0; k < tabs.length; k++) {
      const r = tabs[k].getBoundingClientRect();
      if (x < r.left + r.width / 2) {
        index = k;
        break;
      }
    }
    return { type: "bar", pane: p, index };
  }
  const found = findTab(dragId);
  if (!state.split) {
    const r = paneEl.getBoundingClientRect();
    const inRight = state.vertical ? y > r.top + r.height * 0.6 : x > r.left + r.width * 0.6;
    if (inRight && state.panes[0].tabs.length > 1) return { type: "split" };
    return null;
  }
  if (found && found.pane === p) return null;
  return { type: "pane", pane: p };
}

function showDropTarget(t) {
  paneEls.forEach((p) => p.dropHint.classList.remove("show", "right"));
  insertMark?.remove();
  insertMark = null;
  if (!t) return;
  if (t.type === "bar") {
    const tabsBox = paneEls[t.pane].tabs;
    const tabs = [...tabsBox.children];
    const barRect = paneEls[t.pane].bar.getBoundingClientRect();
    let left;
    if (tabs.length === 0) left = 6;
    else if (t.index < tabs.length) left = tabs[t.index].getBoundingClientRect().left - barRect.left - 2;
    else left = tabs[tabs.length - 1].getBoundingClientRect().right - barRect.left;
    insertMark = el("div", "insert-mark");
    insertMark.style.left = left + "px";
    paneEls[t.pane].bar.append(insertMark);
  } else if (t.type === "pane") {
    const h = paneEls[t.pane].dropHint;
    h.textContent = "Move here";
    h.classList.add("show");
  } else if (t.type === "split") {
    const h = paneEls[0].dropHint;
    h.textContent = "Open in split view";
    h.classList.add("show", "right");
  }
}

// ------------------------------------------------------------------
// Split divider
// ------------------------------------------------------------------
divider.addEventListener("pointerdown", (e) => {
  divider.setPointerCapture(e.pointerId);
  document.body.classList.add("resizing");
  const rect = workspace.getBoundingClientRect();
  const move = (ev) => {
    const r = state.vertical
      ? (ev.clientY - rect.top) / rect.height
      : (ev.clientX - rect.left) / rect.width;
    state.ratio = Math.min(0.85, Math.max(0.15, r));
    renderLayout();
  };
  const up = () => {
    divider.removeEventListener("pointermove", move);
    divider.removeEventListener("pointerup", up);
    document.body.classList.remove("resizing");
    saveSession();
  };
  divider.addEventListener("pointermove", move);
  divider.addEventListener("pointerup", up);
});
divider.addEventListener("dblclick", () => {
  state.ratio = 0.5;
  renderLayout();
  saveSession();
});

// ------------------------------------------------------------------
// Context menu
// ------------------------------------------------------------------
const menu = $("#menu");

function openTabMenu(x, y, id) {
  const found = findTab(id);
  if (!found) return;
  const items = [
    ["Close", "Ctrl+W", () => closeTab(id)],
    ["Close other tabs", "", () => closeOthers(id)],
    ["Close tabs to the right", "", () => closeRight(id)],
    null,
    [state.split ? (found.pane === 0 ? "Move to right side" : "Move to left side") : "Open in split view", "Ctrl+Shift+M", () => moveToOtherSide(id)],
    null,
    ["Show in folder", "", () => api.invoke("show_in_folder", { path: found.tab.path })],
    ["Copy file path", "", () => navigator.clipboard?.writeText(found.tab.path).then(() => toast("Path copied"))],
  ];
  menu.textContent = "";
  for (const it of items) {
    if (!it) {
      menu.append(el("hr"));
      continue;
    }
    const b = el("button");
    b.append(el("span", null, it[0]), el("span", "k", it[1]));
    b.addEventListener("click", () => {
      closeMenu();
      it[2]();
    });
    menu.append(b);
  }
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, innerWidth - r.width - 6) + "px";
  menu.style.top = Math.min(y, innerHeight - r.height - 6) + "px";
}

function closeMenu() {
  menu.hidden = true;
}
document.addEventListener("pointerdown", (e) => {
  if (!menu.contains(e.target)) closeMenu();
});
window.addEventListener("blur", closeMenu);
document.addEventListener("contextmenu", (e) => e.preventDefault());

// ------------------------------------------------------------------
// Keyboard shortcuts (also attached inside every PDF viewer)
// ------------------------------------------------------------------
function onKeyDown(e) {
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key;
  let handled = true;
  if (ctrl && !e.shiftKey && (key === "p" || key === "P")) openPrintDialog();
  else if (ctrl && !e.shiftKey && (key === "o" || key === "O")) openWithDialog();
  else if (ctrl && (key === "w" || key === "W" || key === "F4")) {
    const t = activeTab();
    if (t) closeTab(t.id);
  } else if (ctrl && e.shiftKey && (key === "t" || key === "T")) reopenClosed();
  else if (ctrl && key === "Tab") cycleTab(e.shiftKey ? -1 : 1);
  else if (ctrl && key === "PageDown") cycleTab(1);
  else if (ctrl && key === "PageUp") cycleTab(-1);
  else if (ctrl && (key === "\\" || e.code === "Backslash")) toggleSplit();
  else if (ctrl && e.shiftKey && (key === "m" || key === "M")) {
    const t = activeTab();
    if (t) moveToOtherSide(t.id);
  } else if (ctrl && !e.shiftKey && /^[1-9]$/.test(key)) {
    const pane = state.panes[state.activePane];
    const t = key === "9" ? pane.tabs[pane.tabs.length - 1] : pane.tabs[Number(key) - 1];
    if (t) activate(state.activePane, t.id);
  } else if (key === "F6") {
    if (state.split) {
      const other = state.activePane === 0 ? 1 : 0;
      setActivePane(other);
      const t = activeTab(other);
      t?.iframe?.contentWindow?.focus();
    }
  } else if (key === "F11") toggleFullscreen();
  else if (key === "F1") showHelp(true);
  else if (key === "F5" || (ctrl && (key === "r" || key === "R"))) {
    /* block page reload */
  } else if (e.target?.ownerDocument === document && ctrl && !e.shiftKey) {
    // Shortcuts pressed while the app shell (not a PDF) has focus are passed to the active PDF.
    const app = viewerApp();
    if (!app) handled = false;
    else if (key === "f" || key === "F") {
      activeTab()?.iframe?.contentWindow?.focus();
      app.findBar?.open();
    } else if (key === "p" || key === "P") app.triggerPrinting?.();
    else if (key === "=" || key === "+") app.zoomIn?.();
    else if (key === "-") app.zoomOut?.();
    else handled = false;
  } else if (key === "Escape") {
    closeMenu();
    showHelp(false);
    handled = false;
    if (!$("#printModal").hidden && $("#printProgress").hidden) {
      closePrintDialog();
      handled = true;
    }
  } else handled = false;

  if (handled) {
    e.preventDefault();
    e.stopPropagation();
  }
}
document.addEventListener("keydown", onKeyDown, true);

// ------------------------------------------------------------------
// Top bar buttons
// ------------------------------------------------------------------
$("#btnOpen").addEventListener("click", () => openWithDialog());
$("#btnPrint").addEventListener("click", () => openPrintDialog());
$("#btnSplit").addEventListener("click", toggleSplit);
$("#btnLayout").addEventListener("click", () => {
  state.vertical = !state.vertical;
  renderLayout();
  saveSession();
});
$("#btnFull").addEventListener("click", toggleFullscreen);
$("#btnHelp").addEventListener("click", () => showHelp(true));
$("#helpClose").addEventListener("click", () => showHelp(false));
$("#help").addEventListener("pointerdown", (e) => {
  if (e.target.id === "help") showHelp(false);
});

function showHelp(on) {
  $("#help").hidden = !on;
}

async function toggleFullscreen() {
  const w = api.win();
  if (!w) return;
  try {
    await w.setFullscreen(!(await w.isFullscreen()));
  } catch (_) {}
}

// ------------------------------------------------------------------
// Drag & drop of files from Windows Explorer
// ------------------------------------------------------------------
function paneAt(pos) {
  if (!pos) return state.activePane;
  const ratio = window.devicePixelRatio || 1;
  const node = document.elementFromPoint(pos.x / ratio, pos.y / ratio);
  const paneEl = node?.closest?.(".pane");
  return paneEl ? Number(paneEl.dataset.pane) : state.activePane;
}

api.onDragDrop((event) => {
  const p = event.payload || {};
  if (p.type === "enter" || p.type === "over") {
    document.body.classList.add("os-drag");
    const i = paneAt(p.position);
    paneEls.forEach((pe, k) => {
      pe.dropHint.classList.toggle("show", k === i);
      pe.dropHint.classList.remove("right");
      pe.dropHint.textContent = "Drop PDF files to open";
    });
  } else if (p.type === "drop") {
    document.body.classList.remove("os-drag");
    paneEls.forEach((pe) => pe.dropHint.classList.remove("show"));
    const pdfs = (p.paths || []).filter(isPdf);
    if (pdfs.length) openPaths(pdfs, paneAt(p.position));
    else toast("Only PDF files can be opened");
  } else {
    document.body.classList.remove("os-drag");
    paneEls.forEach((pe) => pe.dropHint.classList.remove("show"));
  }
});

// ------------------------------------------------------------------
// Recent files & session (saved in local storage)
// ------------------------------------------------------------------
function loadRecent() {
  try {
    return JSON.parse(localStorage.getItem("studio.recent") || "[]");
  } catch (_) {
    return [];
  }
}
function addRecent(path) {
  const list = loadRecent().filter((p) => !samePath(p, path));
  list.unshift(path);
  localStorage.setItem("studio.recent", JSON.stringify(list.slice(0, 20)));
}
function removeRecent(path) {
  localStorage.setItem("studio.recent", JSON.stringify(loadRecent().filter((p) => !samePath(p, path))));
}

let saveTimer = 0;
function saveSession() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const data = {
      split: state.split,
      vertical: state.vertical,
      ratio: state.ratio,
      activePane: state.activePane,
      panes: state.panes.map((p) => ({
        tabs: p.tabs.map((t) => t.path),
        active: Math.max(0, p.tabs.findIndex((t) => t.id === p.activeId)),
      })),
    };
    localStorage.setItem("studio.session", JSON.stringify(data));
  }, 250);
}

function restoreSession() {
  let data = null;
  try {
    data = JSON.parse(localStorage.getItem("studio.session") || "null");
  } catch (_) {}
  if (!data) return;
  state.split = !!data.split;
  state.vertical = !!data.vertical;
  state.ratio = typeof data.ratio === "number" ? data.ratio : 0.5;
  (data.panes || []).slice(0, 2).forEach((saved, i) => {
    const pane = state.panes[i];
    pane.tabs = (saved.tabs || []).map(createTab); // views load only when a tab is shown
    const a = pane.tabs[saved.active] || pane.tabs[0];
    pane.activeId = a ? a.id : null;
  });
  if (state.split && state.panes[1].tabs.length === 0 && state.panes[0].tabs.length === 0) state.split = false;
  state.activePane = state.split ? Math.min(1, data.activePane || 0) : 0;
  for (let i = 0; i < 2; i++) {
    const t = activeTab(i);
    if (t && (i === 0 || state.split)) ensureLoaded(t, i);
  }
}

// ------------------------------------------------------------------
// Start
// ------------------------------------------------------------------
(async function start() {
  restoreSession();
  renderAll();
  try {
    const files = await api.invoke("startup_files");
    if (files && files.length) openPaths(files, state.activePane);
  } catch (_) {}
  api.listen("open-files", (e) => openPaths(e.payload, state.activePane));
})();
