// 크리스마스 마을 서버 : 정적 파일 + WebRTC 신호 중계 (외부 패키지 없음)
// 실행: node server.mjs [포트]   (기본 8000)
// 같은 Wi-Fi의 다른 기기에서는 아래에 출력되는 http://<내부 IP>:포트 로 접속
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.argv[2] || process.env.PORT || 8000);
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json",
  ".gltf": "model/gltf+json", ".bin": "application/octet-stream", ".jpg": "image/jpeg", ".png": "image/png",
  ".md": "text/markdown; charset=utf-8", ".css": "text/css",
};
const PRIVATE = new Set(["server.mjs"]);

/* ---------- 신호 중계 : SSE(서버→브라우저) + POST(브라우저→서버) ---------- */
const clients = new Map(); // id -> { res, room }
const validId = (s) => typeof s === "string" && /^[a-z0-9]{4,24}$/.test(s);
const validRoom = (s) => typeof s === "string" && /^[\w-]{1,32}$/.test(s);
function push(id, msg) {
  const c = clients.get(id);
  if (c) c.res.write(`data: ${JSON.stringify(msg)}\n\n`);
}
function roomPeers(room, except) {
  return [...clients].filter(([id, c]) => c.room === room && id !== except).map(([id]) => id);
}

function handleEvents(req, res, url) {
  const id = url.searchParams.get("id"), room = url.searchParams.get("room") || "main";
  if (!validId(id) || !validRoom(room)) { res.writeHead(400).end(); return; }
  clients.get(id)?.res.end();
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.write(": hello\n\n");
  const others = roomPeers(room, id);
  clients.set(id, { res, room });
  push(id, { type: "welcome", id, peers: others });
  others.forEach((p) => push(p, { type: "join", id }));
  const ping = setInterval(() => res.write(": ping\n\n"), 20000);
  req.on("close", () => {
    clearInterval(ping);
    if (clients.get(id)?.res !== res) return;
    clients.delete(id);
    roomPeers(room).forEach((p) => push(p, { type: "leave", id }));
  });
}

function handleSend(req, res) {
  let body = "";
  req.on("data", (d) => { body += d; if (body.length > 64 * 1024) req.destroy(); });
  req.on("end", () => {
    try {
      const m = JSON.parse(body);
      const from = clients.get(m.from), to = clients.get(m.to);
      if (!validId(m.from) || !from || !to || from.room !== to.room) { res.writeHead(404).end(); return; }
      if (!["offer", "answer", "ice"].includes(m.type)) { res.writeHead(400).end(); return; }
      push(m.to, { type: m.type, from: m.from, data: m.data });
      res.writeHead(204).end();
    } catch { res.writeHead(400).end(); }
  });
}

/* ---------- 정적 파일 ---------- */
function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT + path.sep) || PRIVATE.has(path.basename(file)) || rel.split("/").some((s) => s.startsWith("."))) {
    res.writeHead(404).end(); return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404).end("Not found"); return; }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Content-Length": st.size });
    fs.createReadStream(file).pipe(res);
  });
}

http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/signal/events" && req.method === "GET") return handleEvents(req, res, url);
  if (url.pathname === "/signal/send" && req.method === "POST") return handleSend(req, res);
  if (req.method === "GET" || req.method === "HEAD") return serveStatic(req, res, url);
  res.writeHead(405).end();
}).listen(PORT, "0.0.0.0", () => {
  console.log(`🎄 크리스마스 마을: http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list || []) if (a.family === "IPv4" && !a.internal) console.log(`   같은 Wi-Fi 기기: http://${a.address}:${PORT}`);
});
