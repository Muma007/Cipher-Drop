const express = require('express');
const WebSocket = require('ws');
const { v4: uuidv4 } = require('uuid');
const app = express();
const server = require('http').createServer(app);
const wss = new WebSocket.Server({ server });
const PORT = process.env.PORT || 3000;

// Map rooms (UUID) to WebSocket clients
const rooms = new Map();

wss.on('connection', (ws, req) => {
  const roomId = req.url.slice(1); // e.g., /abc123
  if (!roomId) return ws.close();

  if (!rooms.has(roomId)) rooms.set(roomId, new Set());
  const room = rooms.get(roomId);
  room.add(ws);

  // Inform the newly connected client if another peer is already present
  if (room.size > 1 && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'peer-present' }));
  }

  // Notify others that a new peer joined
  room.forEach(client => {
    if (client !== ws && client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ type: 'peer-joined' }));
    }
  });

  ws.on('message', (message) => {
    const data = JSON.parse(message);
    // Broadcast to other peers in room (sender/receiver)
    room.forEach(client => {
      if (client !== ws && client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify(data));
      }
    });
  });

  ws.on('close', () => {
    room.delete(ws);
    if (room.size === 0) rooms.delete(roomId);
    else {
      // Notify remaining peers someone left
      room.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify({ type: 'peer-left' }));
        }
      });
    }
  });
});

// Serve static frontend
app.use(express.static('public'));

// Generate new room on root
app.get('/', (req, res) => {
  res.sendFile(__dirname + '/public/index.html');
});

// Start server
server.listen(PORT, () => console.log(`Signaling server on port ${PORT}`));