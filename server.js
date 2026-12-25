const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const crypto = require('crypto');
const axios = require('axios');

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: '*', methods: ['GET', 'POST'] },
    maxHttpBufferSize: 5e7
});

const rooms = new Map();
const activeUsernames = new Map();

function getRandomColor() {
    const colors = ['#FF4B4B', '#4B9EFF', '#4BFF88', '#FFB84B', '#B84BFF', '#FF4BB8', '#00E5FF'];
    return colors[Math.floor(Math.random() * colors.length)];
}

function generateProjectId() {
    return 'WP-' + crypto.randomBytes(3).toString('hex').toUpperCase();
}

async function verifyPenguinModUser(username) {
    try {
        const res = await axios.get(
            `https://projects.penguinmod.com/api/v1/users/getUserInfo?username=${encodeURIComponent(username)}`
        );
        return res.status === 200;
    } catch (err) {
        return false;
    }
}

io.on('connection', (socket) => {
    console.log('Socket connected:', socket.id);

    socket.on('open_project', async ({ username, projectJson }, callback) => {
        if (!username) return callback({ error: 'You must be logged into PenguinMod!' });

        if (activeUsernames.has(username)) {
            const oldSocketId = activeUsernames.get(username);
            io.to(oldSocketId).emit('kicked', { reason: 'Another session logged in with your username.' });
            io.sockets.sockets.get(oldSocketId)?.disconnect(true);
        }

        const roomId = generateProjectId();
        const userColor = getRandomColor();

        const roomData = {
            owner: username,
            projectData: projectJson,
            mode: 'blacklist',
            filterList: new Set(),
            users: new Map([[socket.id, { username, color: userColor, x: 0, y: 0, target: 'Stage' }]])
        };

        rooms.set(roomId, roomData);
        activeUsernames.set(username, socket.id);
        socket.join(roomId);
        socket.data.roomId = roomId;
        socket.data.username = username;

        console.log(`Room ${roomId} created by ${username}`);
        callback({ success: true, roomId, color: userColor });
    });

    socket.on('join_project', async ({ roomId, username }, callback) => {
        if (!username) return callback({ error: 'You must be logged into PenguinMod!' });

        const room = rooms.get(roomId);
        if (!room) return callback({ error: 'Project ID not found or server is closed.' });

        if (room.mode === 'blacklist' && room.filterList.has(username)) {
            return callback({ error: 'You are blacklisted from this project.' });
        }
        if (room.mode === 'whitelist' && username !== room.owner && !room.filterList.has(username)) {
            return callback({ error: 'You are not whitelisted on this project.' });
        }

        if (activeUsernames.has(username)) {
            const oldSocketId = activeUsernames.get(username);
            io.to(oldSocketId).emit('kicked', { reason: 'Multiple sessions detected for your username.' });
            io.sockets.sockets.get(oldSocketId)?.disconnect(true);
        }

        const userColor = getRandomColor();
        room.users.set(socket.id, { username, color: userColor, x: 0, y: 0, target: 'Stage' });
        activeUsernames.set(username, socket.id);
        socket.join(roomId);
        socket.data.roomId = roomId;
        socket.data.username = username;

        socket.to(roomId).emit('user_joined', { id: socket.id, username, color: userColor });

        callback({
            success: true,
            projectData: room.projectData,
            color: userColor,
            users: Array.from(room.users.entries()).map(([id, data]) => ({ id, ...data }))
        });
    });

    socket.on('set_mode', ({ mode }) => {
        const room = rooms.get(socket.data.roomId);
        if (room && room.owner === socket.data.username) {
            room.mode = mode;
        }
    });

    socket.on('filter_user', ({ targetUsername }) => {
        const room = rooms.get(socket.data.roomId);
        if (room && room.owner === socket.data.username) {
            room.filterList.add(targetUsername);
            if (room.mode === 'blacklist') {
                for (const [id, user] of room.users.entries()) {
                    if (user.username === targetUsername) {
                        io.to(id).emit('kicked', { reason: 'You were blacklisted by the owner.' });
                        io.sockets.sockets.get(id)?.disconnect(true);
                    }
                }
            }
        }
    });

    socket.on('cursor_update', ({ x, y, target }) => {
        const room = rooms.get(socket.data.roomId);
        if (!room || !room.users.has(socket.id)) return;

        const user = room.users.get(socket.id);
        user.x = x;
        user.y = y;
        user.target = target;

        socket.to(socket.data.roomId).emit('cursor_moved', {
            id: socket.id,
            username: user.username,
            color: user.color,
            x,
            y,
            target
        });
    });

    socket.on('project_update', ({ projectJson }) => {
        const room = rooms.get(socket.data.roomId);
        if (!room) return;

        room.projectData = projectJson;
        socket.to(socket.data.roomId).emit('project_synced', { projectJson });
    });

    socket.on('disconnect', () => {
        const roomId = socket.data.roomId;
        const username = socket.data.username;

        if (username && activeUsernames.get(username) === socket.id) {
            activeUsernames.delete(username);
        }

        if (roomId && rooms.has(roomId)) {
            const room = rooms.get(roomId);
            room.users.delete(socket.id);
            socket.to(roomId).emit('user_left', { id: socket.id });

            if (room.users.size === 0) {
                rooms.delete(roomId);
                console.log(`Room ${roomId} closed (empty).`);
            }
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`WebPenguin Server running on port ${PORT}`));
