const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createProxyMiddleware } = require('http-proxy-middleware');

const app = express();
const PORT = 3003;

console.log('[SIMPLE] Starting minimal server on port ' + PORT + '...');

// Serve static files
app.use(express.static('.'));
app.use(express.json());

// Load users from users.json
let users = [];
try {
  const usersData = fs.readFileSync(path.join(__dirname, 'users.json'), 'utf8');
  users = JSON.parse(usersData);
  console.log('[SIMPLE] Loaded', users.length, 'users from users.json');
} catch (e) {
  console.error('[SIMPLE] Failed to load users.json:', e.message);
}

// Hash password utility
function hashPassword(password) {
  return crypto.createHash('sha256').update(password).digest('hex');
}

app.get('/api/health', (req, res) => {
  console.log('[HEALTH] Got request, sending response...');
  res.json({ status: 'OK' });
  console.log('[HEALTH] Response sent');
});

// Get all users
app.get('/api/users', (req, res) => {
  console.log('[USERS] Returning', users.length, 'users');
  res.json({ success: true, users: users });
});

// Authentication endpoint
app.post('/api/auth', (req, res) => {
  const { email, password } = req.body;
  
  if (!email || !password) {
    return res.status(400).json({ success: false, message: 'Email and password required' });
  }

  const user = users.find(u => u.email.toLowerCase() === email.toLowerCase());
  
  if (!user) {
    return res.status(401).json({ success: false, message: 'Invalid email or password' });
  }

  const passwordHash = hashPassword(password);
  
  if (user.password !== passwordHash) {
    return res.status(401).json({ success: false, message: 'Invalid email or password' });
  }

  // Return user without password
  const { password: _, ...userWithoutPassword } = user;
  res.json({ success: true, user: userWithoutPassword });
});

console.log('[SIMPLE] Setting up listener...');
const server = app.listen(PORT, '127.0.0.1', () => {
  console.log('[SIMPLE] Server ready on port ' + PORT);
});

// Handle errors
server.on('error', (err) => {
  console.error('[ERROR]', err);
});

process.on('uncaughtException', (err) => {
  console.error('[CRASH]', err);
});
