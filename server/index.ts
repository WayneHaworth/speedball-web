import { WebSocketServer, WebSocket } from 'ws';
import { GameSim } from '../src/sim/gameSim.ts';
import type { HumanInput, SimEvent } from '../src/sim/types.ts';

const PORT = Number(process.env.PORT ?? 8787);
const SIM_DT = 1 / 60;

interface RoomClient {
  id: string;
  ws: WebSocket;
  input: HumanInput;
}

interface Room {
  code: string;
  sim: GameSim;
  clients: Map<string, RoomClient>;
  bufferedEvents: SimEvent[];
  tickCount: number;
}

const rooms = new Map<string, Room>();
let nextClientNum = 1;

function defaultInput(): HumanInput {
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

function getOrCreateRoom(code: string): Room {
  const clean = code.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16) || 'BRUTAL';
  let room = rooms.get(clean);
  if (!room) {
    room = {
      code: clean,
      sim: new GameSim(),
      clients: new Map(),
      bufferedEvents: [],
      tickCount: 0,
    };
    rooms.set(clean, room);
    console.log(`[Room ${clean}] created`);
  }
  return room;
}

const wss = new WebSocketServer({ port: PORT });
console.log(`Speedball 2 WebSocket Room Server listening on ws://0.0.0.0:${PORT}`);

wss.on('connection', (ws) => {
  const clientId = `p${nextClientNum++}`;
  let currentRoom: Room | null = null;

  const sendJson = (obj: unknown) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  };

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'join') {
        if (currentRoom) {
          currentRoom.clients.delete(clientId);
          currentRoom.sim.removeHuman(clientId);
        }
        const room = getOrCreateRoom(String(msg.room ?? 'BRUTAL'));
        currentRoom = room;
        const rc: RoomClient = { id: clientId, ws, input: defaultInput() };
        room.clients.set(clientId, rc);
        const session = room.sim.addHuman(clientId, msg.team === 0 || msg.team === 1 ? msg.team : undefined);
        sendJson({
          type: 'joined',
          clientId,
          room: room.code,
          team: session.team,
          playerCount: room.clients.size,
        });
        console.log(`[Room ${room.code}] ${clientId} joined (team ${session.team}, players=${room.clients.size})`);
      } else if (msg.type === 'input' && currentRoom) {
        const rc = currentRoom.clients.get(clientId);
        if (rc && msg.input) {
          const inp = msg.input as Partial<HumanInput>;
          rc.input.moveX = Number(inp.moveX ?? 0);
          rc.input.moveZ = Number(inp.moveZ ?? 0);
          rc.input.steerX = Number(inp.steerX ?? 0);
          rc.input.steerZ = Number(inp.steerZ ?? 0);
          rc.input.primaryHeld = Boolean(inp.primaryHeld);
          rc.input.shootHeld = Boolean(inp.shootHeld);
          rc.input.shootJustPressed = rc.input.shootJustPressed || Boolean(inp.shootJustPressed);
          rc.input.sprintHeld = Boolean(inp.sprintHeld);
          rc.input.volleyModHeld = Boolean(inp.volleyModHeld);
          rc.input.primaryJustPressed = rc.input.primaryJustPressed || Boolean(inp.primaryJustPressed);
          rc.input.switchJustPressed = rc.input.switchJustPressed || Boolean(inp.switchJustPressed);
          rc.input.useMouseAim = Boolean(inp.useMouseAim);
          rc.input.aimWorldX = Number(inp.aimWorldX ?? 0);
          rc.input.aimWorldZ = Number(inp.aimWorldZ ?? 0);
        }
      } else if (msg.type === 'mode' && currentRoom) {
        if (msg.isMatch) currentRoom.sim.startNewMatch();
        else currentRoom.sim.enterFreeRoam();
      } else if (msg.type === 'drop_ball' && currentRoom) {
        currentRoom.sim.dropBallNearClient(clientId);
      } else if (msg.type === 'set_team' && currentRoom) {
        const t = msg.team === 1 ? 1 : 0;
        currentRoom.sim.setHumanTeam(clientId, t);
        sendJson({ type: 'team_updated', team: t });
      }
    } catch {
      // Ignore malformed messages
    }
  });

  ws.on('close', () => {
    if (currentRoom) {
      currentRoom.clients.delete(clientId);
      currentRoom.sim.removeHuman(clientId);
      console.log(`[Room ${currentRoom.code}] ${clientId} left (players=${currentRoom.clients.size})`);
      if (currentRoom.clients.size === 0) {
        rooms.delete(currentRoom.code);
        console.log(`[Room ${currentRoom.code}] closed (empty)`);
      }
    }
  });
});

// Authoritative 60Hz sim loop, 30Hz snapshot broadcast
setInterval(() => {
  for (const room of rooms.values()) {
    const inputMap = new Map<string, HumanInput>();
    for (const [cid, rc] of room.clients) {
      inputMap.set(cid, { ...rc.input });
      rc.input.primaryJustPressed = false;
      rc.input.shootJustPressed = false;
      rc.input.switchJustPressed = false;
    }

    const snap = room.sim.step(SIM_DT, inputMap);
    if (snap.events.length > 0) {
      room.bufferedEvents.push(...snap.events);
    }

    room.tickCount++;
    if (room.tickCount % 2 === 0) {
      const payload = JSON.stringify({
        type: 'snapshot',
        playerCount: room.clients.size,
        snapshot: { ...snap, events: room.bufferedEvents },
      });
      room.bufferedEvents = [];
      for (const rc of room.clients.values()) {
        if (rc.ws.readyState === WebSocket.OPEN) {
          rc.ws.send(payload);
        }
      }
    }
  }
}, 1000 / 60);
