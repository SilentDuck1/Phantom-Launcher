// Discord status ("Rich Presence") through Discord's local IPC pipe. Works only while the
// Discord app runs on this PC, and needs an application ID from the Discord Developer Portal
// (Settings → Discord status). Messages are frames of: op (int32 LE), length (int32 LE), JSON.
const net = require('net');

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;

let socket = null;
let ready = false;
let connectedId = null;
let pending = null; // the newest activity, sent once the handshake is done

function frame(op, payload) {
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0);
  head.writeInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
}

function close() {
  if (socket) socket.destroy();
  socket = null;
  ready = false;
  connectedId = null;
}

// Discord listens on discord-ipc-0, or -1, -2... when several copies run.
function connect(appId, n = 0) {
  if (n > 9) return;
  const s = net.connect(`\\\\?\\pipe\\discord-ipc-${n}`);
  socket = s;
  connectedId = appId;
  s.once('error', () => {
    if (socket === s) {
      socket = null;
      connect(appId, n + 1);
    }
  });
  s.on('connect', () => s.write(frame(OP_HANDSHAKE, { v: 1, client_id: appId })));
  s.on('data', (data) => {
    if (data.length < 8) return;
    const op = data.readInt32LE(0);
    let msg = {};
    try {
      msg = JSON.parse(data.subarray(8, 8 + data.readInt32LE(4)).toString('utf8'));
    } catch {
      return;
    }
    if (op === OP_FRAME && msg.evt === 'READY') {
      ready = true;
      if (pending) send(pending);
    }
    if (msg.evt === 'ERROR') console.error('Discord status:', msg.data && msg.data.message);
    if (op === 2) console.error('Discord status: Discord closed the connection:', msg.message); // e.g. "Invalid Client ID"
  });
  s.on('close', () => {
    if (socket === s) close();
  });
}

function send(activity) {
  if (!socket || !ready) return;
  socket.write(frame(OP_FRAME, {
    cmd: 'SET_ACTIVITY',
    args: { pid: process.pid, activity },
    nonce: `${Date.now()}${Math.random()}`,
  }));
}

// activity null clears the status. appId empty turns the feature off.
function setActivity(appId, activity) {
  if (!appId) {
    close();
    return;
  }
  if (connectedId !== appId) {
    close();
    connect(appId);
  }
  pending = activity;
  send(activity);
}

module.exports = { setActivity, close };
