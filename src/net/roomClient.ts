import type { HumanInput, SimSnapshot } from '../sim/types.ts';

export interface RoomStatus {
  connected: boolean;
  roomCode: string;
  clientId: string;
  team: 0 | 1;
  playerCount: number;
  error?: string;
}

export class RoomClient {
  private ws: WebSocket | null = null;
  status: RoomStatus = {
    connected: false,
    roomCode: '',
    clientId: 'local',
    team: 0,
    playerCount: 1,
  };

  onSnapshot?: (snap: SimSnapshot) => void;
  onStatusChange?: (status: RoomStatus) => void;

  private getServerUrl(): string {
    const envUrl = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_WS_URL;
    if (envUrl) return envUrl;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.hostname || 'localhost';
    return `${proto}//${host}:8787`;
  }

  connect(roomCode: string, preferredTeam?: 0 | 1): void {
    this.disconnect();
    const cleanCode = roomCode.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16) || 'BRUTAL';
    const url = this.getServerUrl();

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'join', room: cleanCode, team: preferredTeam }));
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg.type === 'joined') {
            this.status = {
              connected: true,
              roomCode: msg.room,
              clientId: msg.clientId,
              team: msg.team,
              playerCount: msg.playerCount ?? 1,
            };
            this.onStatusChange?.({ ...this.status });
          } else if (msg.type === 'team_updated') {
            this.status.team = msg.team;
            this.onStatusChange?.({ ...this.status });
          } else if (msg.type === 'snapshot') {
            if (typeof msg.playerCount === 'number' && msg.playerCount !== this.status.playerCount) {
              this.status.playerCount = msg.playerCount;
              this.onStatusChange?.({ ...this.status });
            }
            this.onSnapshot?.(msg.snapshot as SimSnapshot);
          }
        } catch {
          // Ignore invalid packet
        }
      };

      ws.onerror = () => {
        this.status = {
          connected: false,
          roomCode: '',
          clientId: 'local',
          team: 0,
          playerCount: 1,
          error: 'Room server not reachable (run `npm run dev:all` locally for online rooms)',
        };
        this.onStatusChange?.({ ...this.status });
      };

      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
          this.status.connected = false;
          this.status.clientId = 'local';
          this.onStatusChange?.({ ...this.status });
        }
      };
    } catch {
      this.status.error = 'Failed to open WebSocket';
      this.onStatusChange?.({ ...this.status });
    }
  }

  disconnect(): void {
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.close();
    }
    this.status = {
      connected: false,
      roomCode: '',
      clientId: 'local',
      team: 0,
      playerCount: 1,
    };
    this.onStatusChange?.({ ...this.status });
  }

  sendInput(input: HumanInput): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'input', input }));
    }
  }

  sendMode(isMatch: boolean): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'mode', isMatch }));
    }
  }

  sendDropBall(): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'drop_ball' }));
    }
  }

  sendTeam(team: 0 | 1): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'set_team', team }));
    }
  }
}
