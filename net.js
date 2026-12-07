// WebRTC P2P 메시지 : 접속자끼리 DataChannel 로 직접 주고받음 (메시 구조, 소규모 인원용)
// 처음 연결할 때만 server.mjs 의 /signal 로 offer/answer/ICE 를 중계받는다.

const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }]; // 다른 네트워크끼리 연결할 때 필요

export function randomId() {
  let s = "";
  for (let i = 0; i < 10; i++) s += "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)];
  return s;
}

export class P2P {
  constructor({ room = "main", onMessage = () => {}, onPeerOpen = () => {}, onPeerClose = () => {} } = {}) {
    this.id = randomId();
    this.room = room;
    this.onMessage = onMessage;
    this.onPeerOpen = onPeerOpen;
    this.onPeerClose = onPeerClose;
    this.peers = new Map(); // id -> { pc, dc, pendingIce }
    this.available = typeof RTCPeerConnection !== "undefined" && typeof EventSource !== "undefined";
  }

  start() {
    if (!this.available) return;
    const es = new EventSource(`./signal/events?id=${this.id}&room=${encodeURIComponent(this.room)}`);
    this.es = es;
    es.onmessage = (e) => this.#onSignal(JSON.parse(e.data));
    addEventListener("pagehide", () => this.close());
  }

  /** 열린 모든 채널로 보냄 */
  broadcast(msg) {
    const s = JSON.stringify(msg);
    for (const p of this.peers.values()) if (p.dc?.readyState === "open") p.dc.send(s);
  }
  sendTo(id, msg) {
    const p = this.peers.get(id);
    if (p?.dc?.readyState === "open") p.dc.send(JSON.stringify(msg));
  }
  get openCount() { let n = 0; for (const p of this.peers.values()) if (p.dc?.readyState === "open") n++; return n; }

  close() {
    this.es?.close();
    for (const id of [...this.peers.keys()]) this.#drop(id);
  }

  async #signal(to, type, data) {
    try {
      await fetch("./signal/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: this.id, to, type, data }) });
    } catch (e) { console.warn("신호 전송 실패", e); }
  }

  #peer(id) {
    let p = this.peers.get(id);
    if (p) return p;
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    p = { pc, dc: null, pendingIce: [] };
    this.peers.set(id, p);
    pc.onicecandidate = (e) => e.candidate && this.#signal(id, "ice", e.candidate.toJSON());
    pc.ondatachannel = (e) => this.#bindChannel(id, e.channel);
    pc.onconnectionstatechange = () => {
      if (["failed", "closed"].includes(pc.connectionState)) this.#drop(id);
    };
    return p;
  }

  #bindChannel(id, dc) {
    const p = this.peers.get(id);
    if (!p) return;
    p.dc = dc;
    dc.onopen = () => this.onPeerOpen(id);
    dc.onclose = () => this.#drop(id);
    dc.onmessage = (e) => { try { this.onMessage(id, JSON.parse(e.data)); } catch {} };
  }

  #drop(id) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    try { p.dc?.close(); } catch {}
    try { p.pc.close(); } catch {}
    this.onPeerClose(id);
  }

  async #onSignal(m) {
    if (m.type === "welcome") {
      // 새로 들어온 쪽이 기존 접속자 모두에게 연결 요청 (동시 요청 충돌 방지)
      for (const id of m.peers) {
        const p = this.#peer(id);
        // 위치처럼 최신 값만 중요한 메시지라 순서·재전송 없이 빠르게
        this.#bindChannel(id, p.pc.createDataChannel("pos", { ordered: false, maxRetransmits: 0 }));
        await p.pc.setLocalDescription(await p.pc.createOffer());
        this.#signal(id, "offer", p.pc.localDescription.toJSON());
      }
    } else if (m.type === "offer") {
      const p = this.#peer(m.from);
      await p.pc.setRemoteDescription(m.data);
      await this.#flushIce(p);
      await p.pc.setLocalDescription(await p.pc.createAnswer());
      this.#signal(m.from, "answer", p.pc.localDescription.toJSON());
    } else if (m.type === "answer") {
      const p = this.peers.get(m.from);
      if (!p) return;
      await p.pc.setRemoteDescription(m.data);
      await this.#flushIce(p);
    } else if (m.type === "ice") {
      const p = this.#peer(m.from);
      if (p.pc.remoteDescription) await p.pc.addIceCandidate(m.data).catch(() => {});
      else p.pendingIce.push(m.data);
    } else if (m.type === "leave") {
      this.#drop(m.id);
    }
  }

  async #flushIce(p) {
    for (const c of p.pendingIce.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
  }
}
