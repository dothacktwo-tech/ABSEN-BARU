import type { WebSocket, WebSocketServer } from 'ws';

let wssInstance: WebSocketServer | null = null;

export function registerWebSocketServer(wss: WebSocketServer): void {
  wssInstance = wss;
}

export interface LiveBroadcastEvent {
  type: 'rfid:tap' | 'attendance:updated';
  payload: unknown;
}

export function broadcastEvent(event: LiveBroadcastEvent): void {
  if (!wssInstance) return;
  const serialized = JSON.stringify(event);
  wssInstance.clients.forEach((client: WebSocket) => {
    if (client.readyState === 1) {
      client.send(serialized);
    }
  });
}
