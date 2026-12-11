// dufs GitHub-style theme front-end.
// Uses only what dufs already exposes to custom assets:
//   - __INDEX_DATA__ (base64 JSON in <template id="index-data">)
//   - GET <dir>?json   directory listing
//   - GET <file>       raw file (HEAD for metadata)
//   - PUT / DELETE / MOVE / MKCOL for upload, delete, rename, new folder
import hljs from "./vendor/hljs.js";
import { marked } from "./vendor/marked.js";

const ASSETS = window.DUFS_ASSETS || "/";
const PATH_PREFIX = window.DUFS_PATH_PREFIX || "/";
const ROOT_NAME = "dufs"; // 面包屑根节点显示名，可改成自己的名字

let DATA = null;          // 当前页面数据（目录或文件）
let ICON_MAP = null;

/* ---------------- 主题（跟随系统 + 手动切换） ---------------- */
const THEME_KEY = "dufs-color-mode";

function storedTheme() {
  try { return localStorage.getItem(THEME_KEY); } catch { return null; }
}
function effectiveTheme() {
  const s = storedTheme();
  if (s === "dark" || s === "light") return s;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
function applyTheme() {
  const s = storedTheme();
  if (s === "dark" || s === "light") document.documentElement.setAttribute("data-theme", s);
  else document.documentElement.removeAttribute("data-theme");
  const group = document.getElementById("themeToggle");
  if (group) {
    const mode = effectiveTheme();
    group.dataset.mode = mode;
    group.querySelectorAll("[data-theme-choice]").forEach((b) => {
      b.setAttribute("aria-pressed", b.dataset.themeChoice === mode ? "true" : "false");
    });
  }
}
function setTheme(next) {
  if (next !== "light" && next !== "dark") return;
  try { localStorage.setItem(THEME_KEY, next); } catch {}
  applyTheme();
}

const dirCache = new Map(); // dirUrl -> listing json
const expanded = new Set(); // 展开的目录 url

const $ = (sel, root = document) => root.querySelector(sel);
const el = {
  tree: $("#tree"),
  breadcrumbs: $("#breadcrumbs"),
  pathActions: $("#pathActions"),
  content: $("#content"),
  fileInput: $("#fileInput"),
  uploads: $("#uploads"),
  toast: $("#toast"),
  treeFilter: $("#treeFilter"),
};

/* ---------------- 基础工具 ---------------- */
function decodeBase64(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function encodePath(p) {
  return p.split("/").map(encodeURIComponent).join("/");
}
// 当前目录（目录页就是自身，文件页是父目录），以 / 结尾
function currentDirUrl() {
  const u = location.href.split(/[?#]/)[0];
  if (DATA && (DATA.kind === "View" || DATA.kind === "Edit")) {
    return u.slice(0, u.lastIndexOf("/") + 1);
  }
  return u.endsWith("/") ? u : u + "/";
}
function joinUrl(dirUrl, name) {
  return dirUrl + encodePath(name);
}
function rootUrl() {
  return location.origin + PATH_PREFIX;
}
// 相对根目录的路径段
function relParts(pathname) {
  let p = decodeURIComponent(pathname);
  const prefix = PATH_PREFIX.endsWith("/") ? PATH_PREFIX.slice(0, -1) : PATH_PREFIX;
  if (prefix && p.startsWith(prefix)) p = p.slice(prefix.length);
  return p.split("/").filter(Boolean);
}
function isDir(item) { return item.path_type === "Dir" || item.path_type === "SymlinkDir"; }
function isSymlink(item) { return item.path_type === "SymlinkDir" || item.path_type === "SymlinkFile"; }

function formatSize(size) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = size > 0 ? Math.floor(Math.log(size) / Math.log(1024)) : 0;
  i = Math.max(0, Math.min(i, units.length - 1));
  const v = size / Math.pow(1024, i);
  if (i === 0) return `${size} B`;
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}
function dirItems(n) {
  const num = n >= 1000 ? ">999" : `${n}`;
  return `${num} ${n === 1 ? "item" : "items"}`;
}
// GitHub 风格相对时间：just now / 5 minutes ago / last month / 2 years ago
function timeAgo(mtime) {
  if (!mtime) return "";
  const s = Math.max(0, (Date.now() - mtime) / 1000);
  const m = s / 60, h = m / 60, d = h / 24;
  if (s < 60) return "just now";
  if (m < 60) { const n = Math.floor(m); return `${n} minute${n === 1 ? "" : "s"} ago`; }
  if (h < 24) { const n = Math.floor(h); return `${n} hour${n === 1 ? "" : "s"} ago`; }
  if (d < 30) { const n = Math.floor(d); return `${n} day${n === 1 ? "" : "s"} ago`; }
  if (d < 60) return "last month";
  if (d < 365) return `${Math.floor(d / 30)} months ago`;
  if (d < 365 * 2) return "last year";
  return `${Math.floor(d / 365)} years ago`;
}
function absTime(mtime) {
  if (!mtime) return "";
  return new Date(mtime).toLocaleString();
}

/* ---------------- Material Icon Theme 图标 ---------------- */
async function loadIconMap() {
  if (ICON_MAP) return ICON_MAP;
  try {
    const res = await fetch(ASSETS + "icon-map.json");
    ICON_MAP = await res.json();
  } catch {
    ICON_MAP = { fileExtensions: {}, fileNames: {}, folderNames: {}, file: "file", folder: "folder" };
  }
  return ICON_MAP;
}
function iconName(name, dir) {
  const m = ICON_MAP || { fileExtensions: {}, fileNames: {}, folderNames: {}, file: "file", folder: "folder" };
  const lower = name.toLowerCase();
  if (dir) return m.folderNames[lower] || m.folder || "folder";
  if (m.fileNames[lower]) return m.fileNames[lower];
  // 复合扩展名优先：如 foo.d.ts -> d.ts
  const parts = lower.split(".");
  for (let i = 1; i < parts.length; i++) {
    const ext = parts.slice(i).join(".");
    if (m.fileExtensions[ext]) return m.fileExtensions[ext];
  }
  return m.file || "file";
}
function iconUrl(name, dir) {
  return `${ASSETS}icons/${iconName(name, dir)}.svg`;
}
function iconImg(name, dir, cls = "ficon") {
  return `<img class="${cls}" src="${esc(iconUrl(name, dir))}" alt="" loading="lazy" onerror="this.onerror=null;this.src='${ASSETS}icons/${dir ? "folder" : "file"}.svg'">`;
}

/* ---------------- 数据获取 ---------------- */
async function fetchListing(dirUrl) {
  if (dirCache.has(dirUrl)) return dirCache.get(dirUrl);
  const res = await fetch(dirUrl + (dirUrl.includes("?") ? "&" : "?") + "json");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  dirCache.set(dirUrl, data);
  return data;
}

/* ---------------- 左侧文件树 ---------------- */
async function ensureAncestorsLoaded() {
  const parts = relParts(new URL(currentDirUrl()).pathname);
  let url = rootUrl();
  expanded.add(url);
  for (const part of parts) {
    try { await fetchListing(url); } catch { return; }
    url = joinUrl(url.endsWith("/") ? url : url + "/", part) + "/";
    expanded.add(url);
  }
  try { await fetchListing(url); } catch { }
}

async function toggleDir(url) {
  if (expanded.has(url)) expanded.delete(url);
  else {
    expanded.add(url);
    try { await fetchListing(url); } catch { }
  }
  renderTree();
}

function sortEntries(paths) {
  return [...paths].filter(Boolean).sort((a, b) => {
    const da = isDir(a), db = isDir(b);
    if (da !== db) return da ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
}

function treeHtml(dirUrl, depth, filter) {
  const data = dirCache.get(dirUrl);
  if (!data || !data.paths) return "";
  const cur = location.href.split(/[?#]/)[0];
  const curDir = currentDirUrl();
  let html = "<ul>";
  for (const item of sortEntries(data.paths)) {
    const dir = isDir(item);
    const url = joinUrl(dirUrl, item.name) + (dir ? "/" : "");
    if (filter && !dir && !item.name.toLowerCase().includes(filter)) continue;
    const isOpen = dir && expanded.has(url);
    const current = dir ? (DATA.kind === "Index" && url === curDir) : (cur === url || decodeURIComponent(cur) === decodeURIComponent(url));
    const pad = 8 + depth * 16;
    const chev = dir
      ? `<span class="chev" data-toggle="${esc(url)}"><svg viewBox="0 0 16 16"><path d="M6.22 3.22a.75.75 0 0 1 1.06 0l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 0 1-1.042-.018.75.75 0 0 1-.018-1.042L9.94 8 6.22 4.28a.75.75 0 0 1 0-1.06Z"/></svg></span>`
      : `<span class="chev"></span>`;
    const href = dir ? url : url + "?view";
    html += `<li><a class="tnode${isOpen ? " open" : ""}${current ? " current" : ""}" style="padding-left:${pad}px" href="${esc(href)}">${chev}${iconImg(item.name, dir)}<span class="tname">${esc(item.name)}</span></a>`;
    if (isOpen) html += treeHtml(url, depth + 1, filter);
    html += "</li>";
  }
  html += "</ul>";
  return html;
}

function renderTree() {
  const filter = (el.treeFilter.value || "").trim().toLowerCase();
  el.tree.innerHTML = treeHtml(rootUrl(), 0, filter) || `<div class="empty-tree">No files</div>`;
}

/* ---------------- 面包屑 ---------------- */
const ICON_COPY = `<svg class="oct" viewBox="0 0 16 16" width="16" height="16"><path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z"/><path d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"/></svg>`;

function renderBreadcrumbs() {
  const path = new URL(location.href.split(/[?#]/)[0]).pathname;
  const parts = relParts(path);
  const isFile = DATA.kind === "View" || DATA.kind === "Edit";
  let url = rootUrl();
  let html = `<a class="root" href="${esc(url)}">${esc(ROOT_NAME)}</a>`;
  parts.forEach((part, i) => {
    url = joinUrl(url.endsWith("/") ? url : url + "/", part);
    const last = i === parts.length - 1;
    html += `<span class="sep">/</span>`;
    if (last && isFile) html += `<span class="fname">${esc(part)}</span>`;
    else html += `<a href="${esc(url + (last ? "" : "/"))}">${esc(part)}</a>`;
  });
  if (parts.length > 0 && !isFile) html += `<span class="sep">/</span>`;
  html += `<button class="icon-btn copy-path" data-act="copy-path" title="Copy path">${ICON_COPY}</button>`;
  el.breadcrumbs.innerHTML = html;

  // 右侧：Go to file 搜索 + 操作
  const acts = [];
  if (DATA.allow_search !== false) {
    acts.push(`<form class="go-search" id="goSearch"><svg class="oct" viewBox="0 0 16 16" width="16" height="16"><path d="M10.68 11.74a6 6 0 0 1-7.922-8.982 6 6 0 0 1 8.982 7.922l3.04 3.04a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215ZM11.5 7a4.499 4.499 0 1 0-8.997 0A4.499 4.499 0 0 0 11.5 7Z"/></svg><input name="q" type="text" placeholder="Go to file" autocomplete="off" value="${esc(new URLSearchParams(location.search).get("q") || "")}"></form>`);
  }
  if (!isFile && DATA.allow_upload) {
    acts.push(`<div class="btn-group"><button class="btn" data-act="upload">Upload files</button><button class="btn icon-only" data-act="new-folder" title="New folder" aria-label="New folder"><svg class="oct" viewBox="0 0 16 16" width="16" height="16"><path d="M7.75 2a.75.75 0 0 1 .75.75V7h4.25a.75.75 0 0 1 0 1.5H8.5v4.25a.75.75 0 0 1-1.5 0V8.5H2.75a.75.75 0 0 1 0-1.5H7V2.75A.75.75 0 0 1 7.75 2Z"/></svg></button></div>`);
  }
  // 主题切换：GitHub Code/Blame 那种分段滑块
  acts.push(`<div class="seg theme-seg" id="themeToggle" role="group" aria-label="Theme">
    <button type="button" data-act="set-theme" data-theme-choice="light" aria-pressed="false">Light</button>
    <button type="button" data-act="set-theme" data-theme-choice="dark" aria-pressed="false">Dark</button>
  </div>`);
  el.pathActions.innerHTML = acts.join("");
  applyTheme();
  const form = $("#goSearch");
  if (form) form.addEventListener("submit", e => {
    e.preventDefault();
    const q = new FormData(form).get("q");
    const base = currentDirUrl();
    location.href = q ? `${base}?q=${encodeURIComponent(q)}` : base;
  });
}

/* ---------------- 目录列表（GitHub 文件表） ---------------- */
function renderDirectory() {
  const q = new URLSearchParams(location.search).get("q");
  const paths = sortEntries(DATA.paths || []);
  const dirUrl = currentDirUrl();
  const parts = relParts(new URL(dirUrl).pathname);
  const dirName = parts.length ? parts[parts.length - 1] : ROOT_NAME;
  const latest = (DATA.paths || []).filter(Boolean).reduce((a, b) => (!a || b.mtime > a.mtime ? b : a), null);
  const newest = latest ? latest.mtime : 0;

  let summary;
  if (q) summary = `${paths.length} result${paths.length === 1 ? "" : "s"} for “${esc(q)}”`;
  else summary = `${dirItems(paths.length)}${newest ? ` · updated ${timeAgo(newest)}` : ""}`;

  const rows = [];
  if (parts.length > 0 && !q) {
    const parent = dirUrl.replace(/\/$/, "").split("/").slice(0, -1).join("/") + "/";
    rows.push(`<tr class="up-row"><td colspan="3"><a href="${esc(parent)}">${iconImg("", true)}<span>..</span></a></td></tr>`);
  }
  for (const item of paths) {
    const dir = isDir(item);
    // 搜索结果的 name 带相对路径
    const name = item.name;
    const base = name.split("/").pop();
    const url = joinUrl(dirUrl, name) + (dir ? "/" : "");
    const href = dir ? url : url + "?view";
    const middle = dir ? dirItems(item.size) : formatSize(item.size);
    rows.push(`<tr class="row" data-url="${esc(url)}" data-dir="${dir ? 1 : 0}" data-name="${esc(base)}">
      <td class="col-name"><div class="name-col">${iconImg(base, dir)}<a href="${esc(href)}">${esc(name)}</a>${isSymlink(item) ? '<span class="symlink-badge">symlink</span>' : ""}</div></td>
      <td class="msg-col" title="${dir ? "Items in folder" : "File size"}">${esc(middle)}</td>
      <td class="date-col" title="${esc(absTime(item.mtime))}">${esc(timeAgo(item.mtime))}</td>
    </tr>`);
  }

  const zip = DATA.allow_archive ? `<a class="hist" href="${esc(dirUrl)}?zip" title="Download folder as .zip"><svg class="oct" viewBox="0 0 16 16" width="16" height="16"><path d="M2.75 14A1.75 1.75 0 0 1 1 12.25v-2.5a.75.75 0 0 1 1.5 0v2.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25v-2.5a.75.75 0 0 1 1.5 0v2.5A1.75 1.75 0 0 1 13.25 14Z"/><path d="M7.25 7.689V2a.75.75 0 0 1 1.5 0v5.689l1.97-1.969a.749.749 0 1 1 1.06 1.06l-3.25 3.25a.749.749 0 0 1-1.06 0L4.22 6.78a.749.749 0 1 1 1.06-1.06l1.97 1.969Z"/></svg>Download ZIP</a>` : "";

  el.content.innerHTML = `
    <div class="repo-box latest-box">
      <div class="latest-bar">
        <div class="latest-left">${iconImg(dirName, true)}<span class="who">${esc(dirName)}</span><span class="msg">${summary}</span></div>
        <div class="latest-right">${zip}</div>
      </div>
    </div>
    <div class="repo-box">
      <table class="files" aria-label="Folders and files">
        <thead><tr>
          <th class="col-name">Name</th>
          <th class="col-msg">Size</th>
          <th class="col-date">Last modified</th>
        </tr></thead>
        <tbody>${rows.join("") || `<tr><td colspan="3" style="color:var(--fg-muted)">${q ? "No results" : "This folder is empty"}</td></tr>`}</tbody>
      </table>
    </div>`;
  document.title = `${parts.join("/") || ROOT_NAME} - dufs`;
}

/* ---------------- 文件预览 ---------------- */
const EXT_LANG = {
  rs: "rust", py: "python", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", tsx: "typescript", json: "json", yaml: "yaml", yml: "yaml", toml: "toml", ini: "ini",
  md: "markdown", markdown: "markdown", css: "css", html: "xml", htm: "xml", xml: "xml", svg: "xml",
  sh: "bash", bash: "bash", zsh: "bash", sql: "sql", go: "go", java: "java", c: "c", h: "c",
  cpp: "cpp", cc: "cpp", hpp: "cpp", mk: "makefile",
};
const IMAGE_EXT = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "avif"];
const VIDEO_EXT = ["mp4", "webm", "mov", "m4v", "ogv"];
const AUDIO_EXT = ["mp3", "ogg", "wav", "m4a", "flac", "aac"];

function extOf(name) {
  const i = name.lastIndexOf(".");
  return i <= 0 ? "" : name.slice(i + 1).toLowerCase();
}
function langOf(name) {
  const lower = name.toLowerCase();
  if (lower === "dockerfile") return "dockerfile";
  if (lower === "makefile") return "makefile";
  if (lower === "cargo.lock") return "toml";
  return EXT_LANG[extOf(name)] || null;
}

const ICON_DL = `<svg class="oct" viewBox="0 0 16 16" width="16" height="16"><path d="M2.75 14A1.75 1.75 0 0 1 1 12.25v-2.5a.75.75 0 0 1 1.5 0v2.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25v-2.5a.75.75 0 0 1 1.5 0v2.5A1.75 1.75 0 0 1 13.25 14Z"/><path d="M7.25 7.689V2a.75.75 0 0 1 1.5 0v5.689l1.97-1.969a.749.749 0 1 1 1.06 1.06l-3.25 3.25a.749.749 0 0 1-1.06 0L4.22 6.78a.749.749 0 1 1 1.06-1.06l1.97 1.969Z"/></svg>`;

function codeHtml(text, name) {
  const lang = langOf(name);
  let lines = text.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  let highlighted;
  if (lang) {
    try { highlighted = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value; }
    catch { highlighted = esc(text); }
  } else highlighted = esc(text);
  let hl = highlighted.split("\n");
  if (hl.length > 1 && hl[hl.length - 1] === "") hl.pop();
  while (hl.length < lines.length) hl.push("");
  const nums = lines.map((_, i) => `<div id="L${i + 1}">${i + 1}</div>`).join("");
  const code = hl.map((l, i) => `<div class="cl" data-line="${i + 1}">${l === "" ? "\n" : l}</div>`).join("");
  return `<div class="code-view"><div class="line-numbers">${nums}</div><div class="code-lines">${code}</div></div>`;
}

async function renderFile() {
  const fileUrl = location.href.split(/[?#]/)[0];
  const name = decodeURIComponent(fileUrl.split("/").filter(Boolean).pop() || "");
  const ext = extOf(name);
  const params = new URLSearchParams(location.search);
  const editing = DATA.kind === "Edit";
  document.title = `${name} - dufs`;

  let size = null, mtime = null, ctype = "";
  try {
    const head = await fetch(fileUrl, { method: "HEAD" });
    size = parseInt(head.headers.get("content-length") || "", 10);
    ctype = head.headers.get("content-type") || "";
    const lm = head.headers.get("last-modified");
    if (lm) mtime = Date.parse(lm);
  } catch { }

  const isImage = IMAGE_EXT.includes(ext);
  const isVideo = VIDEO_EXT.includes(ext);
  const isAudio = AUDIO_EXT.includes(ext);
  const isPdf = ext === "pdf";
  const isMd = ext === "md" || ext === "markdown";
  const textLike = DATA.editable && !isImage;

  let text = null;
  if (textLike) {
    try {
      const res = await fetch(fileUrl);
      text = await res.text();
    } catch { text = null; }
  }

  const lineCount = text != null ? (text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length) : 0;
  const sizeBits = [];
  if (text != null) sizeBits.push(`${lineCount} line${lineCount === 1 ? "" : "s"}`);
  if (!isNaN(size) && size != null) sizeBits.push(formatSize(size));

  // 顶部信息栏（GitHub 的 latest commit 栏）
  const dirUrl = currentDirUrl();
  const meta = [size != null && !isNaN(size) ? formatSize(size) : "", mtime ? `modified ${timeAgo(mtime)}` : ""].filter(Boolean).join(" · ");

  // 预览/代码切换
  const tabs = [];
  if (isMd && !editing) tabs.push(["preview", "Preview"], ["code", "Code"]);
  else if (text != null && !editing) tabs.push(["code", "Code"]);
  const tab = params.get("tab") || (isMd ? "preview" : "code");

  const canEdit = DATA.kind === "Edit" ? DATA.allow_upload : (DATA.allow_upload && DATA.editable && textLike);
  const segHtml = tabs.length ? `<ul class="seg" role="group">${tabs.map(([k, label]) => `<button data-tab="${k}" aria-pressed="${k === tab}">${label}</button>`).join("")}</ul>` : "";

  let body = "";
  if (editing && text != null) {
    body = `<textarea class="editor" id="editor" spellcheck="false">${esc(text)}</textarea>`;
  } else if (isImage) {
    body = `<div class="media-view"><img src="${esc(fileUrl)}" alt="${esc(name)}"></div>`;
  } else if (isVideo) {
    body = `<div class="media-view"><video src="${esc(fileUrl)}" controls></video></div>`;
  } else if (isAudio) {
    body = `<div class="media-view"><audio src="${esc(fileUrl)}" controls></audio></div>`;
  } else if (isPdf) {
    body = `<div class="media-view pdf"><iframe src="${esc(fileUrl)}"></iframe></div>`;
  } else if (text != null && isMd && tab === "preview") {
    const html = marked.parse(text, { gfm: true, breaks: false });
    body = `<article class="md-body">${html}</article>`;
  } else if (text != null) {
    body = codeHtml(text, name);
  } else {
    body = `<div class="binary-view">${iconImg(name, false)}<div>No preview available for this file type.</div><div class="links"><a href="${esc(fileUrl)}" target="_blank">View raw</a><a href="${esc(fileUrl)}" download>Download</a></div></div>`;
  }

  const editBtn = editing
    ? `<button class="btn small" data-act="save">Save</button><a class="btn small" href="${esc(fileUrl)}?view">Cancel</a>`
    : (canEdit ? `<a class="btn small" href="${esc(fileUrl)}?edit">Edit</a>` : "");

  el.content.innerHTML = `
    <div class="repo-box latest-box">
      <div class="latest-bar">
        <div class="latest-left">${iconImg(name, false)}<span class="who">${esc(name)}</span><span class="msg">${esc(meta)}</span></div>
        <div class="latest-right" title="${esc(absTime(mtime))}"></div>
      </div>
    </div>
    <div class="repo-box${isPdf ? " pdf-preview" : ""}">
      <div class="blob-header">
        <div class="blob-header-left">${segHtml}<span class="blob-size">${esc(sizeBits.join(" · "))}</span></div>
        <div class="blob-header-right">
          ${editBtn}
          <div class="btn-group">
            <a class="btn small" href="${esc(fileUrl)}" target="_blank">Raw</a>
            <button class="btn small icon-only" data-act="copy-raw" title="Copy raw file" aria-label="Copy raw file">${ICON_COPY}</button>
            <a class="btn small icon-only" href="${esc(fileUrl)}" download title="Download raw file" aria-label="Download raw file">${ICON_DL}</a>
          </div>
        </div>
      </div>
      ${body}
    </div>`;

  // markdown 里的代码块做语法高亮
  el.content.querySelectorAll(".md-body pre code").forEach(block => {
    try { hljs.highlightElement(block); } catch { }
  });

  el.content.querySelectorAll(".seg button").forEach(b => b.addEventListener("click", () => {
    const u = new URL(location.href);
    u.searchParams.set("tab", b.dataset.tab);
    history.replaceState(null, "", u);
    renderFile();
  }));
}

/* ---------------- 上传 / 新建 / 删除 / 重命名 ---------------- */
function toast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.remove("hidden");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.toast.classList.add("hidden"), 2200);
}

function uploadFiles(files) {
  if (!DATA.allow_upload) return toast("Upload is disabled");
  const dir = currentDirUrl();
  el.uploads.classList.remove("hidden");
  el.uploads.innerHTML = `<div class="uh"><span>Uploading ${files.length} file${files.length === 1 ? "" : "s"}</span></div>`;
  let done = 0;
  const next = () => {
    const f = files.shift();
    if (!f) {
      dirCache.clear();
      setTimeout(() => location.reload(), 400);
      return;
    }
    const row = document.createElement("div");
    row.className = "ui";
    row.innerHTML = `${iconImg(f.file.name, false)}<span class="nm">${esc(f.path)}</span><span class="st">↑</span>`;
    el.uploads.appendChild(row);
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", joinUrl(dir, f.path));
    xhr.onload = () => {
      row.querySelector(".st").textContent = xhr.status < 300 ? "✓" : `✗ ${xhr.status}`;
      next();
    };
    xhr.onerror = () => { row.querySelector(".st").textContent = "✗"; next(); };
    xhr.send(f.file);
  };
  next();
}

async function walkEntries(entries, prefix, out) {
  for (const entry of entries) {
    if (!entry) continue;
    if (entry.isFile) {
      const file = await new Promise(r => entry.file(r));
      out.push({ file, path: prefix + entry.name });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise(r => reader.readEntries(r));
        await walkEntries(batch, prefix + entry.name + "/", out);
      } while (batch.length);
    }
  }
}

function setupDropzone() {
  ["dragenter", "dragover", "dragleave", "drop"].forEach(n => document.addEventListener(n, e => { e.preventDefault(); }));
  document.addEventListener("drop", async e => {
    if (DATA.kind !== "Index" || !DATA.allow_upload) return;
    const out = [];
    if (e.dataTransfer.items && e.dataTransfer.items[0] && e.dataTransfer.items[0].webkitGetAsEntry) {
      const entries = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry());
      await walkEntries(entries, "", out);
    } else {
      for (const f of e.dataTransfer.files) out.push({ file: f, path: f.name });
    }
    if (out.length) uploadFiles(out);
  });
}

async function deleteEntry(url, name) {
  if (!confirm(`Delete \`${name}\`?`)) return;
  const res = await fetch(url, { method: "DELETE" });
  if (!res.ok) return toast(`Cannot delete: ${res.status}`);
  dirCache.clear();
  if (DATA.kind === "Index") location.reload();
  else location.href = currentDirUrl();
}

async function renameEntry(url, name) {
  const newName = prompt("Rename to", name);
  if (!newName || newName === name) return;
  const dest = url.replace(/\/$/, "").split("/").slice(0, -1).join("/") + "/" + encodeURIComponent(newName) + (url.endsWith("/") ? "/" : "");
  const res = await fetch(url, { method: "MOVE", headers: { Destination: dest } });
  if (!res.ok) return toast(`Cannot rename: ${res.status}`);
  dirCache.clear();
  location.reload();
}

async function newFolder() {
  const name = prompt("New folder name");
  if (!name) return;
  const res = await fetch(joinUrl(currentDirUrl(), name), { method: "MKCOL" });
  if (!res.ok) return toast(`Cannot create folder: ${res.status}`);
  dirCache.clear();
  location.reload();
}

async function saveEdit() {
  const ta = $("#editor");
  const res = await fetch(location.href.split(/[?#]/)[0], { method: "PUT", body: ta.value });
  if (!res.ok) return toast(`Save failed: ${res.status}`);
  toast("Saved");
  setTimeout(() => { location.href = location.href.split(/[?#]/)[0] + "?view"; }, 500);
}

/* ---------------- 右键菜单 ---------------- */
function showMenu(x, y, items) {
  document.querySelectorAll(".menu").forEach(m => m.remove());
  const m = document.createElement("div");
  m.className = "menu";
  m.innerHTML = items.map(it => it === "-" ? "<hr>" : `<div data-k="${it.k}" class="${it.danger ? "danger" : ""}">${esc(it.label)}</div>`).join("");
  document.body.appendChild(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 8) + "px";
  m.style.top = Math.min(y, innerHeight - r.height - 8) + "px";
  m.addEventListener("click", e => {
    const k = e.target.dataset.k;
    const it = items.find(i => i !== "-" && i.k === k);
    m.remove();
    if (it) it.fn();
  });
  setTimeout(() => document.addEventListener("click", () => m.remove(), { once: true }), 0);
}

/* ---------------- 事件 ---------------- */
function setupEvents() {
  document.addEventListener("click", async e => {
    const toggle = e.target.closest("[data-toggle]");
    if (toggle) {
      e.preventDefault();
      e.stopPropagation();
      await toggleDir(toggle.dataset.toggle);
      return;
    }
    const actEl = e.target.closest("[data-act]");
    if (!actEl) return;
    const act = actEl.dataset.act;
    if (act === "upload") el.fileInput.click();
    else if (act === "new-folder") newFolder();
    else if (act === "set-theme") setTheme(e.target.closest("[data-theme-choice]")?.dataset.themeChoice);
    else if (act === "save") saveEdit();
    else if (act === "copy-path") {
      const parts = relParts(new URL(location.href.split(/[?#]/)[0]).pathname);
      navigator.clipboard.writeText(parts.join("/")).then(() => toast("Path copied"));
    } else if (act === "copy-raw") {
      const res = await fetch(location.href.split(/[?#]/)[0]);
      navigator.clipboard.writeText(await res.text()).then(() => toast("Copied"));
    }
  });

  el.fileInput.addEventListener("change", () => {
    const files = [...el.fileInput.files].map(f => ({ file: f, path: f.name }));
    if (files.length) uploadFiles(files);
  });

  el.treeFilter.addEventListener("input", () => renderTree());

  // 目录行右键：下载 / 重命名 / 删除
  el.content.addEventListener("contextmenu", e => {
    const row = e.target.closest("tr.row");
    if (!row) return;
    e.preventDefault();
    const url = row.dataset.url;
    const name = row.dataset.name;
    const dir = row.dataset.dir === "1";
    const items = [];
    items.push({ k: "open", label: "Open", fn: () => location.href = dir ? url : url + "?view" });
    items.push({ k: "dl", label: dir ? "Download ZIP" : "Download", fn: () => { const a = document.createElement("a"); a.href = dir ? url + "?zip" : url; a.download = ""; a.click(); } });
    if (DATA.allow_upload && DATA.allow_delete) items.push({ k: "rn", label: "Rename…", fn: () => renameEntry(url, name) });
    if (DATA.allow_delete) { items.push("-"); items.push({ k: "del", label: "Delete…", danger: true, fn: () => deleteEntry(url, name) }); }
    showMenu(e.clientX, e.clientY, items);
  });

  setupDropzone();
  setupDivider();
}

function setupDivider() {
  const d = $("#divider");
  const sb = $("#sidebar");
  d.addEventListener("mousedown", e => {
    e.preventDefault();
    const startX = e.clientX, startW = sb.getBoundingClientRect().width;
    const move = ev => { sb.style.width = Math.max(200, Math.min(600, startW + ev.clientX - startX)) + "px"; };
    const up = () => { document.removeEventListener("mousemove", move); document.removeEventListener("mouseup", up); };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  });
}

/* ---------------- 启动 ---------------- */
async function main() {
  applyTheme();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (!storedTheme()) applyTheme();
  });
  const tpl = $("#index-data");
  try { DATA = JSON.parse(decodeBase64(tpl.innerHTML.trim())); }
  catch { el.content.textContent = "No data"; return; }
  await loadIconMap();
  setupEvents();
  renderBreadcrumbs();
  if (DATA.kind === "Index") renderDirectory();
  else await renderFile();
  await ensureAncestorsLoaded();
  renderTree();
}

main();
