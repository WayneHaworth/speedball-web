import Peer, { type DataConnection } from 'peerjs';
import type { Message } from './sync.ts';

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function roomCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(7)), (v) => alphabet[v % alphabet.length]).join('');
}
const prefix = 'pit-duo-v1-';
type Hooks = {
  waiting: () => void;
  connected: () => void;
  message: (m: Message) => void;
  ping: (ms: number) => void;
  ended: (reason: string) => void;
};

export function online(host: boolean, code: string, hooks: Hooks) {
  const options = {
    config: {
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }],
    },
  };
  const peer = host ? new Peer(prefix + code, options) : new Peer(options);
  let closed = false,
    connected = false;
  let ctrl: DataConnection | undefined, fast: RTCDataChannel | undefined;
  let pingTimer: number | undefined,
    lastReply = 0;
  let timeout = window.setTimeout(() => end('Unable to reach the lobby. Try again.'), 18000);
  function close() {
    if (closed) return;
    closed = true;
    window.clearTimeout(timeout);
    window.clearInterval(pingTimer);
    fast?.close();
    peer.destroy();
  }
  function end(message: string) {
    if (!closed) {
      close();
      hooks.ended(message);
    }
  }
  function send(m: Message) {
    if (closed || !ctrl?.open) return;
    const realtime = m.type === 'input' || m.type === 'state';
    if (realtime && fast?.readyState === 'open') {
      if (fast.bufferedAmount < 65536) fast.send(JSON.stringify(m));
    } else if (!realtime || ctrl.dataChannel.bufferedAmount < 65536) ctrl.send(m);
  }
  function receive(data: unknown) {
    if (closed || !data || typeof data !== 'object') return;
    const m = data as Message | { type: 'ping' | 'pong'; at: number } | { type: 'full' };
    if (m.type === 'full') return end('That room is full.');
    if (m.type === 'ping') {
      if (Number.isFinite(m.at) && ctrl?.open) ctrl.send({ type: 'pong', at: m.at });
      return;
    }
    if (m.type === 'pong') {
      lastReply = performance.now();
      hooks.ping(Math.round(lastReply - m.at));
      return;
    }
    hooks.message(m as Message);
  }
  function bind(c: DataConnection) {
    ctrl = c;
    window.clearTimeout(timeout);
    timeout = window.setTimeout(
      () => end('Could not connect directly. Try swapping hosts or switching networks.'),
      20000,
    );
    c.on('data', receive);
    c.on('close', () => end('The other player left.'));
    c.on('error', () => end('Connection lost. Start a new room to play again.'));
    c.on('open', () => {
      if (closed) return;
      connected = true;
      window.clearTimeout(timeout);
      // Use the existing peer connection. A dropped snapshot must never block the next one.
      try {
        fast = c.peerConnection.createDataChannel('pit-fast', {
          negotiated: true,
          id: 42,
          ordered: false,
          maxRetransmits: 0,
        });
        fast.onmessage = (e) => {
          if (typeof e.data !== 'string' || e.data.length > 16384) return;
          let data;
          try {
            data = JSON.parse(e.data);
          } catch {
            return;
          }
          receive(data);
        };
      } catch {
        /* Reliable channel also carries snapshots on older browsers. */
      }
      lastReply = performance.now();
      pingTimer = window.setInterval(() => {
        const at = performance.now();
        if (at - lastReply > 15000) return end('Connection timed out.');
        if (c.open) c.send({ type: 'ping', at });
      }, 1000);
      hooks.connected();
    });
  }
  peer.on('open', () => {
    if (closed) return;
    window.clearTimeout(timeout);
    if (host) hooks.waiting();
    else bind(peer.connect(prefix + code, { label: 'pit', reliable: true, serialization: 'json' }));
  });
  peer.on('connection', (c) => {
    if (!host || ctrl || c.label !== 'pit') {
      c.on('open', () => {
        c.send({ type: 'full' });
        window.setTimeout(() => c.close(), 300);
      });
      return;
    }
    bind(c);
  });
  peer.on('error', (e) => {
    if (connected && (e.type === 'network' || e.type === 'socket-error' || e.type === 'socket-closed'))
      return;
    end(
      e.type === 'peer-unavailable'
        ? 'Room not found. Check the code and that the host is online.'
        : 'Could not connect. Please try again.',
    );
  });
  peer.on('disconnected', () => {
    if (!connected) end('Disconnected from lobby. Please try again.');
  });
  return { send, close };
}
