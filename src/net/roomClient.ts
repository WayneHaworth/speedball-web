import Peer, { type DataConnection } from 'peerjs';
import type { HumanInput, SimEvent, SimSnapshot } from '../sim/types.ts';

export type RoomRole = 'solo' | 'host' | 'guest';

export interface RoomStatus {
  connected: boolean;
  connecting?: boolean;
  role: RoomRole;
  roomCode: string;
  clientId: string;
  team: 0 | 1;
  playerCount: number;
  /** Smoothed round-trip ping in ms (guest only) */
  pingMs?: number;
  /** True once unreliable/unordered UDP-style realtime channel is open */
  udpReady?: boolean;
  error?: string;
}

interface RemoteInputBuffer {
  latest: HumanInput;
  lastSeq: number;
  lastPrimaryPressSeq: number;
  lastShootPressSeq: number;
  lastSwitchPressSeq: number;
  pendingPrimaryPress: boolean;
  pendingShootPress: boolean;
  pendingSwitchPress: boolean;
}

interface GuestChannels {
  ctrl?: DataConnection;
  rt?: DataConnection;
  joined: boolean;
}

const PEER_CONFIG = {
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ],
  },
};

function makeEmptyInput(): HumanInput {
  return {
    seq: 0,
    primaryPressSeq: 0,
    switchPressSeq: 0,
    moveX: 0,
    moveZ: 0,
    steerX: 0,
    steerZ: 0,
    primaryHeld: false,
    primaryJustPressed: false,
    switchJustPressed: false,
    volleyModHeld: false,
    useMouseAim: false,
    aimWorldX: 0,
    aimWorldZ: 0,
  };
}

function hostPeerIdForRoom(roomCode: string): string {
  return `sb2-room-${roomCode.toLowerCase()}-v1`;
}

/**
 * Dual-Channel Zero-Server WebRTC P2P Room Client (PeerJS):
 * - Reliable channel ('ctrl'): join/leave, mode/team switches, guaranteed SimEvents (goals/tackles/banners).
 * - Unreliable/unordered channel ('rt', UDP-style): 60Hz inputs, 60Hz snapshots, and RTT pings with zero
 *   head-of-line blocking! Monotonic sequence filtering drops stale packets while edge-press counters ensure
 *   taps (pass/dive, shoot, switch) are never lost even across packet drops.
 */
export class RoomClient {
  private peer: Peer | null = null;
  private hostCtrlConn: DataConnection | null = null;
  private hostRtConn: DataConnection | null = null;
  private guests = new Map<string, GuestChannels>();
  private remoteInputs = new Map<string, RemoteInputBuffer>();
  private connectToken = 0;
  private lastSnapTick = -1;
  private pingTimer: number | null = null;

  status: RoomStatus = {
    connected: false,
    connecting: false,
    role: 'solo',
    roomCode: '',
    clientId: 'local',
    team: 0,
    playerCount: 1,
  };

  // Guest callbacks
  onSnapshot?: (snap: SimSnapshot) => void;
  onEvents?: (events: SimEvent[]) => void;
  onStatusChange?: (status: RoomStatus) => void;

  // Host callbacks
  onGuestJoin?: (clientId: string, preferredTeam?: 0 | 1) => 0 | 1;
  onGuestLeave?: (clientId: string) => void;
  onGuestTeam?: (clientId: string, team: 0 | 1) => 0 | 1;
  onGuestMode?: (match: boolean) => void;
  onGuestDropBall?: (clientId: string) => void;

  connect(roomCode: string, preferredTeam?: 0 | 1): void {
    this.disconnect();
    const token = ++this.connectToken;
    const cleanCode = roomCode.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16) || 'BRUTAL';
    const hostId = hostPeerIdForRoom(cleanCode);

    this.status = {
      connected: false,
      connecting: true,
      role: 'solo',
      roomCode: cleanCode,
      clientId: 'local',
      team: preferredTeam ?? 0,
      playerCount: 1,
    };
    this.emitStatus();

    this.tryHostRoom(token, cleanCode, hostId, preferredTeam);
  }

  private joinedGuestCount(): number {
    let n = 0;
    for (const g of this.guests.values()) {
      if (g.joined) n++;
    }
    return n;
  }

  private tryHostRoom(
    token: number,
    roomCode: string,
    hostId: string,
    preferredTeam?: 0 | 1,
  ): void {
    let peer: Peer;
    try {
      peer = new Peer(hostId, PEER_CONFIG);
    } catch {
      this.failConnect(token, 'Failed to initialize WebRTC peer');
      return;
    }
    this.peer = peer;

    peer.on('open', () => {
      if (token !== this.connectToken) {
        peer.destroy();
        return;
      }
      this.status = {
        connected: true,
        connecting: false,
        role: 'host',
        roomCode,
        clientId: 'local',
        team: preferredTeam ?? 0,
        playerCount: 1,
        udpReady: true,
      };
      this.emitStatus();
    });

    peer.on('connection', (conn) => {
      if (token !== this.connectToken) {
        conn.close();
        return;
      }
      this.attachHostGuestChannel(token, roomCode, conn);
    });

    peer.on('error', (err: { type?: string }) => {
      if (token !== this.connectToken) return;
      if (err?.type === 'unavailable-id') {
        peer.destroy();
        this.peer = null;
        this.connectAsGuest(token, roomCode, hostId, preferredTeam);
        return;
      }
      this.failConnect(token, `P2P connection error (${err?.type ?? 'network'})`);
    });
  }

  private attachHostGuestChannel(token: number, roomCode: string, conn: DataConnection): void {
    const guestId = conn.peer;
    let entry = this.guests.get(guestId);
    if (!entry) {
      entry = { joined: false };
      this.guests.set(guestId, entry);
    }

    const isRt = conn.label === 'rt';
    if (isRt) entry.rt = conn;
    else entry.ctrl = conn;

    const handleLeave = () => {
      if (token !== this.connectToken) return;
      const cur = this.guests.get(guestId);
      if (!cur) return;
      if (isRt) {
        if (cur.rt === conn) cur.rt = undefined;
        // Losing only rt channel doesn't kick guest if ctrl is still alive
        if (cur.ctrl?.open) return;
      } else {
        if (cur.ctrl === conn) cur.ctrl = undefined;
        if (cur.rt) {
          try {
            cur.rt.close();
          } catch {
            // ignore
          }
          cur.rt = undefined;
        }
      }
      const wasJoined = cur.joined;
      this.guests.delete(guestId);
      this.remoteInputs.delete(guestId);
      if (wasJoined) {
        this.onGuestLeave?.(guestId);
        this.status.playerCount = this.joinedGuestCount() + 1;
        this.emitStatus();
      }
    };

    conn.on('data', (raw) => {
      if (token !== this.connectToken || !raw || typeof raw !== 'object') return;
      const msg = raw as Record<string, unknown>;
      const cur = this.guests.get(guestId);
      if (!cur) return;

      if (msg.type === 'ping') {
        const replyConn = cur.rt?.open ? cur.rt : conn;
        try {
          replyConn.send({ type: 'pong', t: msg.t });
        } catch {
          // ignore
        }
        return;
      }

      if (msg.type === 'join') {
        if (!cur.joined) {
          cur.joined = true;
          this.remoteInputs.set(guestId, {
            latest: makeEmptyInput(),
            lastSeq: 0,
            lastPrimaryPressSeq: 0,
            lastShootPressSeq: 0,
            lastSwitchPressSeq: 0,
            pendingPrimaryPress: false,
            pendingShootPress: false,
            pendingSwitchPress: false,
          });
          const pref = msg.team === 0 || msg.team === 1 ? (msg.team as 0 | 1) : undefined;
          const assignedTeam = this.onGuestJoin ? this.onGuestJoin(guestId, pref) : 1;
          this.status.playerCount = this.joinedGuestCount() + 1;
          this.emitStatus();
          conn.send({
            type: 'joined',
            room: roomCode,
            clientId: guestId,
            team: assignedTeam,
            playerCount: this.status.playerCount,
          });
        }
        return;
      }

      if (!cur.joined) return;

      if (msg.type === 'input' && msg.input && typeof msg.input === 'object') {
        const inp = msg.input as HumanInput;
        const buf = this.remoteInputs.get(guestId);
        if (buf) {
          const seq = Number(inp.seq) || 0;
          // Drop stale out-of-order UDP packets
          if (seq > 0 && seq <= buf.lastSeq) return;
          if (seq > buf.lastSeq) buf.lastSeq = seq;

          const pSeq = Number(inp.primaryPressSeq) || 0;
          const sSeq = Number(inp.switchPressSeq) || 0;
          if (pSeq > buf.lastPrimaryPressSeq) {
            buf.lastPrimaryPressSeq = pSeq;
            buf.pendingPrimaryPress = true;
          } else if (inp.primaryJustPressed) {
            buf.pendingPrimaryPress = true;
          }
          const shotSeq = Number(inp.shootPressSeq) || 0;
          if (shotSeq > buf.lastShootPressSeq || inp.shootJustPressed) {
            buf.lastShootPressSeq = Math.max(shotSeq, buf.lastShootPressSeq);
            buf.pendingShootPress = true;
          }
          if (sSeq > buf.lastSwitchPressSeq) {
            buf.lastSwitchPressSeq = sSeq;
            buf.pendingSwitchPress = true;
          } else if (inp.switchJustPressed) {
            buf.pendingSwitchPress = true;
          }

          buf.latest = {
            seq: buf.lastSeq,
            primaryPressSeq: buf.lastPrimaryPressSeq,
            shootPressSeq: buf.lastShootPressSeq,
            switchPressSeq: buf.lastSwitchPressSeq,
            moveX: Number(inp.moveX) || 0,
            moveZ: Number(inp.moveZ) || 0,
            steerX: Number(inp.steerX) || 0,
            steerZ: Number(inp.steerZ) || 0,
            primaryHeld: Boolean(inp.primaryHeld),
            shootHeld: Boolean(inp.shootHeld),
            sprintHeld: Boolean(inp.sprintHeld),
            primaryJustPressed: false,
            switchJustPressed: false,
            volleyModHeld: Boolean(inp.volleyModHeld),
            useMouseAim: Boolean(inp.useMouseAim),
            aimWorldX: Number(inp.aimWorldX) || 0,
            aimWorldZ: Number(inp.aimWorldZ) || 0,
          };
        }
      } else if (msg.type === 'set_team' && (msg.team === 0 || msg.team === 1)) {
        const assigned = this.onGuestTeam ? this.onGuestTeam(guestId, msg.team) : msg.team;
        (cur.ctrl ?? conn).send({ type: 'team_updated', team: assigned });
      } else if (msg.type === 'set_mode') {
        this.onGuestMode?.(Boolean(msg.match));
      } else if (msg.type === 'drop_ball') {
        this.onGuestDropBall?.(guestId);
      }
    });

    conn.on('close', handleLeave);
    conn.on('error', handleLeave);
  }

  private connectAsGuest(
    token: number,
    roomCode: string,
    hostId: string,
    preferredTeam?: 0 | 1,
  ): void {
    let peer: Peer;
    try {
      peer = new Peer(PEER_CONFIG);
    } catch {
      this.failConnect(token, 'Failed to create guest WebRTC peer');
      return;
    }
    this.peer = peer;
    this.lastSnapTick = -1;

    const timeout = window.setTimeout(() => {
      if (token === this.connectToken && !this.status.connected) {
        this.failConnect(token, `Could not reach host for ${roomCode} (try a new code)`);
      }
    }, 10000);

    const handleGuestData = (raw: unknown) => {
      if (token !== this.connectToken || !raw || typeof raw !== 'object') return;
      const msg = raw as Record<string, unknown>;

      if (msg.type === 'pong' && typeof msg.t === 'number') {
        const rtt = Math.max(1, Math.min(999, performance.now() - msg.t));
        const prev = this.status.pingMs;
        this.status.pingMs = prev === undefined ? Math.round(rtt) : Math.round(prev * 0.65 + rtt * 0.35);
        this.emitStatus();
        return;
      }

      if (msg.type === 'joined') {
        window.clearTimeout(timeout);
        this.status = {
          connected: true,
          connecting: false,
          role: 'guest',
          roomCode: String(msg.room ?? roomCode),
          clientId: String(msg.clientId ?? peer.id),
          team: msg.team === 0 ? 0 : 1,
          playerCount: Number(msg.playerCount) || 2,
          pingMs: this.status.pingMs,
          udpReady: Boolean(this.hostRtConn?.open),
        };
        this.emitStatus();
        this.startPingLoop(token);
      } else if (msg.type === 'team_updated') {
        this.status.team = msg.team === 0 ? 0 : 1;
        this.emitStatus();
      } else if (msg.type === 'events' && Array.isArray(msg.events)) {
        this.onEvents?.(msg.events as SimEvent[]);
      } else if (msg.type === 'snapshot' && msg.snapshot) {
        const snap = msg.snapshot as SimSnapshot;
        // Drop stale out-of-order UDP snapshots
        if (snap.tick <= this.lastSnapTick && this.lastSnapTick - snap.tick < 600) return;
        this.lastSnapTick = snap.tick;

        const pc = Number(msg.playerCount);
        if (Number.isFinite(pc) && pc > 0 && pc !== this.status.playerCount) {
          this.status.playerCount = pc;
          this.emitStatus();
        }
        this.onSnapshot?.(snap);
      }
    };

    peer.on('open', () => {
      if (token !== this.connectToken) {
        window.clearTimeout(timeout);
        peer.destroy();
        return;
      }

      // 1. Reliable control channel (join, team, mode, guaranteed gameplay events)
      const ctrl = peer.connect(hostId, { label: 'ctrl', reliable: true, serialization: 'json' });
      this.hostCtrlConn = ctrl;

      // 2. Unreliable / unordered realtime UDP-style channel (60Hz inputs, snapshots, pings)
      const rt = peer.connect(hostId, { label: 'rt', reliable: false, serialization: 'json' });
      this.hostRtConn = rt;

      ctrl.on('open', () => {
        if (token !== this.connectToken) {
          ctrl.close();
          return;
        }
        ctrl.send({ type: 'join', room: roomCode, team: preferredTeam });
      });

      rt.on('open', () => {
        if (token !== this.connectToken) {
          rt.close();
          return;
        }
        this.status.udpReady = true;
        this.emitStatus();
        // Send immediate first ping over UDP channel!
        try {
          rt.send({ type: 'ping', t: performance.now() });
        } catch {
          // ignore
        }
      });

      ctrl.on('data', handleGuestData);
      rt.on('data', handleGuestData);

      ctrl.on('close', () => {
        window.clearTimeout(timeout);
        if (token === this.connectToken) {
          this.cleanupConnections();
          this.status = {
            connected: false,
            connecting: false,
            role: 'solo',
            roomCode: '',
            clientId: 'local',
            team: 0,
            playerCount: 1,
            error: 'Host disconnected from room',
          };
          this.emitStatus();
        }
      });

      ctrl.on('error', () => {
        window.clearTimeout(timeout);
        this.failConnect(token, 'Lost WebRTC link to host');
      });

      rt.on('close', () => {
        if (token === this.connectToken) {
          this.status.udpReady = false;
          this.emitStatus();
        }
      });
    });

    peer.on('error', (err: { type?: string }) => {
      window.clearTimeout(timeout);
      if (token !== this.connectToken) return;
      if (err?.type === 'peer-unavailable') {
        peer.destroy();
        this.peer = null;
        this.tryHostRoom(token, roomCode, hostId, preferredTeam);
        return;
      }
      this.failConnect(token, `Guest P2P error (${err?.type ?? 'network'})`);
    });
  }

  private startPingLoop(token: number): void {
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
    const sendPing = () => {
      if (token !== this.connectToken || this.status.role !== 'guest') return;
      const conn = this.hostRtConn?.open ? this.hostRtConn : this.hostCtrlConn;
      if (conn?.open) {
        try {
          conn.send({ type: 'ping', t: performance.now() });
        } catch {
          // ignore
        }
      }
    };
    sendPing();
    this.pingTimer = window.setInterval(sendPing, 1000);
  }

  private failConnect(token: number, message: string): void {
    if (token !== this.connectToken) return;
    this.cleanupConnections();
    this.status = {
      connected: false,
      connecting: false,
      role: 'solo',
      roomCode: '',
      clientId: 'local',
      team: 0,
      playerCount: 1,
      error: message,
    };
    this.emitStatus();
  }

  private cleanupConnections(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.lastSnapTick = -1;

    for (const c of [this.hostCtrlConn, this.hostRtConn]) {
      if (c) {
        try {
          c.close();
        } catch {
          // ignore
        }
      }
    }
    this.hostCtrlConn = null;
    this.hostRtConn = null;

    for (const [id, entry] of this.guests.entries()) {
      for (const c of [entry.ctrl, entry.rt]) {
        if (c) {
          try {
            c.close();
          } catch {
            // ignore
          }
        }
      }
      if (entry.joined) this.onGuestLeave?.(id);
    }
    this.guests.clear();
    this.remoteInputs.clear();

    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // ignore
      }
      this.peer = null;
    }
  }

  disconnect(): void {
    this.connectToken++;
    this.cleanupConnections();
    this.status = {
      connected: false,
      connecting: false,
      role: 'solo',
      roomCode: '',
      clientId: 'local',
      team: 0,
      playerCount: 1,
    };
    this.emitStatus();
  }

  /** Host helper: consume latest guest inputs (including edge-triggered presses) for this sim tick */
  consumeRemoteInputs(): Map<string, HumanInput> {
    const out = new Map<string, HumanInput>();
    for (const [id, buf] of this.remoteInputs.entries()) {
      out.set(id, {
        ...buf.latest,
        primaryJustPressed: buf.pendingPrimaryPress,
        shootJustPressed: buf.pendingShootPress,
        switchJustPressed: buf.pendingSwitchPress,
      });
      buf.pendingPrimaryPress = false;
      buf.pendingShootPress = false;
      buf.pendingSwitchPress = false;
    }
    return out;
  }

  /**
   * Host helper: broadcast 60Hz snapshot over unreliable UDP channel, while delivering
   * gameplay SimEvents (goals, tackles, banners, domes) over the reliable channel!
   */
  broadcastSnapshot(snapshot: SimSnapshot): void {
    if (this.status.role !== 'host' || this.guests.size === 0) return;
    const playerCount = this.joinedGuestCount() + 1;
    const events = snapshot.events;
    const snapNoEvents = events.length > 0 ? { ...snapshot, events: [] } : snapshot;
    const snapPayload = { type: 'snapshot', snapshot: snapNoEvents, playerCount };
    const eventPayload = events.length > 0 ? { type: 'events', events } : null;

    for (const g of this.guests.values()) {
      if (!g.joined) continue;
      if (eventPayload && g.ctrl?.open) {
        try {
          g.ctrl.send(eventPayload);
        } catch {
          // ignore
        }
      }
      const rtConn = g.rt?.open ? g.rt : g.ctrl;
      if (rtConn?.open) {
        try {
          rtConn.send(snapPayload);
        } catch {
          // ignore
        }
      }
    }
  }

  setLocalHostTeam(team: 0 | 1): void {
    if (this.status.role === 'host') {
      this.status.team = team;
      this.emitStatus();
    }
  }

  sendInput(input: HumanInput): void {
    if (this.status.role !== 'guest') return;
    const conn = this.hostRtConn?.open ? this.hostRtConn : this.hostCtrlConn;
    if (conn?.open) {
      try {
        conn.send({ type: 'input', input });
      } catch {
        // ignore
      }
    }
  }

  sendMode(match: boolean): void {
    if (this.status.role === 'guest' && this.hostCtrlConn?.open) {
      this.hostCtrlConn.send({ type: 'set_mode', match });
    }
  }

  sendDropBall(): void {
    if (this.status.role === 'guest' && this.hostCtrlConn?.open) {
      this.hostCtrlConn.send({ type: 'drop_ball' });
    }
  }

  sendTeam(team: 0 | 1): void {
    if (this.status.role === 'guest' && this.hostCtrlConn?.open) {
      this.hostCtrlConn.send({ type: 'set_team', team });
    }
  }

  private emitStatus(): void {
    this.onStatusChange?.({ ...this.status });
  }
}
