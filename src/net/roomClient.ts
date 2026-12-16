import Peer, { type DataConnection } from 'peerjs';
import type { HumanInput, SimSnapshot } from '../sim/types.ts';

export type RoomRole = 'solo' | 'host' | 'guest';

export interface RoomStatus {
  connected: boolean;
  connecting?: boolean;
  role: RoomRole;
  roomCode: string;
  clientId: string;
  team: 0 | 1;
  playerCount: number;
  error?: string;
}

interface RemoteInputBuffer {
  latest: HumanInput;
  pendingPrimaryPress: boolean;
  pendingSwitchPress: boolean;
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
    moveX: 0,
    moveZ: 0,
    steerX: 0,
    steerZ: 0,
    primaryHeld: false,
    primaryJustPressed: false,
    switchJustPressed: false,
    useMouseAim: false,
    aimWorldX: 0,
    aimWorldZ: 0,
  };
}

function hostPeerIdForRoom(roomCode: string): string {
  return `sb2-room-${roomCode.toLowerCase()}-v1`;
}

/**
 * Zero-server Peer-to-Peer WebRTC Room Client powered by PeerJS.
 * - First player to join a room code claims the host Peer ID and runs GameSim authoritatively.
 * - Subsequent players with the same room code (or ?room=CODE link) connect directly to the host.
 * - Works out of the box on static hosting (GitHub Pages, Cloudflare Pages, localhost) with no backend!
 */
export class RoomClient {
  private peer: Peer | null = null;
  private hostConn: DataConnection | null = null;
  private guestConns = new Map<string, DataConnection>();
  private remoteInputs = new Map<string, RemoteInputBuffer>();
  private connectToken = 0;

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
  onStatusChange?: (status: RoomStatus) => void;

  // Host callbacks (invoked when remote guests join, leave, or trigger room actions)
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
      };
      this.emitStatus();
    });

    peer.on('connection', (conn) => {
      if (token !== this.connectToken) {
        conn.close();
        return;
      }
      this.setupHostGuestConnection(token, roomCode, conn);
    });

    peer.on('error', (err: { type?: string; message?: string }) => {
      if (token !== this.connectToken) return;
      if (err?.type === 'unavailable-id') {
        // Room already has a host — connect as a Guest!
        peer.destroy();
        this.peer = null;
        this.connectAsGuest(token, roomCode, hostId, preferredTeam);
        return;
      }
      this.failConnect(token, `P2P connection error (${err?.type ?? 'network'})`);
    });
  }

  private setupHostGuestConnection(token: number, roomCode: string, conn: DataConnection): void {
    const guestId = conn.peer;
    let joined = false;

    const finalizeLeave = () => {
      if (token !== this.connectToken) return;
      if (this.guestConns.delete(guestId)) {
        this.remoteInputs.delete(guestId);
        this.onGuestLeave?.(guestId);
        this.status.playerCount = this.guestConns.size + 1;
        this.emitStatus();
      }
    };

    conn.on('data', (raw) => {
      if (token !== this.connectToken || !raw || typeof raw !== 'object') return;
      const msg = raw as Record<string, unknown>;

      if (msg.type === 'join') {
        if (!joined) {
          joined = true;
          this.guestConns.set(guestId, conn);
          this.remoteInputs.set(guestId, {
            latest: makeEmptyInput(),
            pendingPrimaryPress: false,
            pendingSwitchPress: false,
          });
          const pref = msg.team === 0 || msg.team === 1 ? (msg.team as 0 | 1) : undefined;
          const assignedTeam = this.onGuestJoin ? this.onGuestJoin(guestId, pref) : 1;
          this.status.playerCount = this.guestConns.size + 1;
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

      if (!joined) return;

      if (msg.type === 'input' && msg.input && typeof msg.input === 'object') {
        const inp = msg.input as HumanInput;
        const buf = this.remoteInputs.get(guestId);
        if (buf) {
          buf.latest = {
            moveX: Number(inp.moveX) || 0,
            moveZ: Number(inp.moveZ) || 0,
            steerX: Number(inp.steerX) || 0,
            steerZ: Number(inp.steerZ) || 0,
            primaryHeld: Boolean(inp.primaryHeld),
            primaryJustPressed: false,
            switchJustPressed: false,
            useMouseAim: Boolean(inp.useMouseAim),
            aimWorldX: Number(inp.aimWorldX) || 0,
            aimWorldZ: Number(inp.aimWorldZ) || 0,
          };
          if (inp.primaryJustPressed) buf.pendingPrimaryPress = true;
          if (inp.switchJustPressed) buf.pendingSwitchPress = true;
        }
      } else if (msg.type === 'set_team' && (msg.team === 0 || msg.team === 1)) {
        const assigned = this.onGuestTeam ? this.onGuestTeam(guestId, msg.team) : msg.team;
        conn.send({ type: 'team_updated', team: assigned });
      } else if (msg.type === 'set_mode') {
        this.onGuestMode?.(Boolean(msg.match));
      } else if (msg.type === 'drop_ball') {
        this.onGuestDropBall?.(guestId);
      }
    });

    conn.on('close', finalizeLeave);
    conn.on('error', finalizeLeave);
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

    const timeout = window.setTimeout(() => {
      if (token === this.connectToken && !this.status.connected) {
        this.failConnect(token, `Could not reach host for ${roomCode} (try a new code)`);
      }
    }, 10000);

    peer.on('open', () => {
      if (token !== this.connectToken) {
        window.clearTimeout(timeout);
        peer.destroy();
        return;
      }

      const conn = peer.connect(hostId, { reliable: true, serialization: 'json' });
      this.hostConn = conn;

      conn.on('open', () => {
        if (token !== this.connectToken) {
          conn.close();
          return;
        }
        conn.send({ type: 'join', room: roomCode, team: preferredTeam });
      });

      conn.on('data', (raw) => {
        if (token !== this.connectToken || !raw || typeof raw !== 'object') return;
        const msg = raw as Record<string, unknown>;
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
          };
          this.emitStatus();
        } else if (msg.type === 'team_updated') {
          this.status.team = msg.team === 0 ? 0 : 1;
          this.emitStatus();
        } else if (msg.type === 'snapshot' && msg.snapshot) {
          const pc = Number(msg.playerCount);
          if (Number.isFinite(pc) && pc > 0 && pc !== this.status.playerCount) {
            this.status.playerCount = pc;
            this.emitStatus();
          }
          this.onSnapshot?.(msg.snapshot as SimSnapshot);
        }
      });

      conn.on('close', () => {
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

      conn.on('error', () => {
        window.clearTimeout(timeout);
        this.failConnect(token, 'Lost WebRTC link to host');
      });
    });

    peer.on('error', (err: { type?: string }) => {
      window.clearTimeout(timeout);
      if (token !== this.connectToken) return;
      if (err?.type === 'peer-unavailable') {
        // Host disappeared between check and dial — claim host ourselves!
        peer.destroy();
        this.peer = null;
        this.tryHostRoom(token, roomCode, hostId, preferredTeam);
        return;
      }
      this.failConnect(token, `Guest P2P error (${err?.type ?? 'network'})`);
    });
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
    if (this.hostConn) {
      try {
        this.hostConn.close();
      } catch {
        // ignore
      }
      this.hostConn = null;
    }
    for (const [id, conn] of this.guestConns.entries()) {
      try {
        conn.close();
      } catch {
        // ignore
      }
      this.onGuestLeave?.(id);
    }
    this.guestConns.clear();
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
        switchJustPressed: buf.pendingSwitchPress,
      });
      buf.pendingPrimaryPress = false;
      buf.pendingSwitchPress = false;
    }
    return out;
  }

  /** Host helper: broadcast authoritative snapshot to all connected guests */
  broadcastSnapshot(snapshot: SimSnapshot): void {
    if (this.status.role !== 'host' || this.guestConns.size === 0) return;
    const payload = {
      type: 'snapshot',
      snapshot,
      playerCount: this.guestConns.size + 1,
    };
    for (const conn of this.guestConns.values()) {
      if (conn.open) {
        try {
          conn.send(payload);
        } catch {
          // ignore transient send error
        }
      }
    }
  }

  /** Update host's own displayed team badge */
  setLocalHostTeam(team: 0 | 1): void {
    if (this.status.role === 'host') {
      this.status.team = team;
      this.emitStatus();
    }
  }

  sendInput(input: HumanInput): void {
    if (this.status.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'input', input });
    }
  }

  sendMode(match: boolean): void {
    if (this.status.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'set_mode', match });
    }
  }

  sendDropBall(): void {
    if (this.status.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'drop_ball' });
    }
  }

  sendTeam(team: 0 | 1): void {
    if (this.status.role === 'guest' && this.hostConn?.open) {
      this.hostConn.send({ type: 'set_team', team });
    }
  }

  private emitStatus(): void {
    this.onStatusChange?.({ ...this.status });
  }
}
