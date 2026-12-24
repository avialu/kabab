import express from "express";
import { createServer } from "http";
import { Server as SocketIOServer } from "socket.io";
import { rateLimit } from "express-rate-limit";
import path from "path";
import { fileURLToPath } from "url";
import { existsSync } from "fs";
import { GameManager } from "./game/GameManager.js";
import { serverConfig, rateLimitConfig } from "./config/index.js";
import { getLanIpAddress } from "./utils/network.js";
import { attachGameHandlers } from "./gameHandlers.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp(port: number = serverConfig.port) {
  // Get server URL (prefer ENV, then LAN IP, then localhost)
  const envServerUrl = serverConfig.url;
  const lanIp = getLanIpAddress();
  const serverUrl =
    envServerUrl ||
    (lanIp ? `http://${lanIp}:${port}` : `http://localhost:${port}`);
  const app = express();
  const httpServer = createServer(app);
  // CORS configuration - restrict to allowed origins
  const allowedOrigins = [...serverConfig.allowedOrigins];

  // Add LAN IP if available
  if (lanIp) {
    allowedOrigins.push(`http://${lanIp}:${port}`);
    allowedOrigins.push(`http://${lanIp}:5174`);
  }

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: allowedOrigins,
      methods: ["GET", "POST"],
      credentials: true,
    },
  });

  // Rate limiting to prevent abuse
  const apiLimiter = rateLimit({
    windowMs: rateLimitConfig.apiWindowMs,
    max: rateLimitConfig.apiMax,
    standardHeaders: true,
    legacyHeaders: false,
    message: "Too many requests from this IP, please try again later.",
  });

  // Apply rate limiting to API routes
  app.use("/api/", apiLimiter);

  // Single game instance (in-memory)
  const gameManager = new GameManager();

  const handlers = attachGameHandlers(io, gameManager, () => serverUrl);

  // Serve static files (built client)
  const publicPath = path.join(__dirname, "..", "public");
  app.use(express.static(publicPath));

  // API endpoint to get server URL
  app.get("/api/server-info", (req, res) => {
    res.json({ serverUrl });
  });

  // Health check endpoint
  app.get("/api/health", (req, res) => {
    res.status(200).json({
      status: "healthy",
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      players: gameManager.getRoomState().players.length,
      phase: gameManager.getRoomState().phase,
    });
  });

  // Simple ping endpoint
  app.get("/ping", (req, res) => {
    res.status(200).send("pong");
  });

  // Fallback to index.html for SPA routing
  app.get("*", (req, res) => {
    const indexPath = path.join(publicPath, "index.html");

    // Check if built client exists
    if (existsSync(indexPath)) {
      res.sendFile(indexPath);
    } else {
      res.status(200).send(`
        <!DOCTYPE html>
        <html>
          <head>
            <title>Kabab - Dev Mode</title>
            <style>
              body {
                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
                padding: 2rem;
                background: #1a1a2e;
                color: #eee;
                max-width: 800px;
                margin: 0 auto;
              }
              a { color: #4a90e2; text-decoration: none; }
              a:hover { text-decoration: underline; }
              pre {
                background: #2a2a3e;
                padding: 1rem;
                border-radius: 8px;
                overflow-x: auto;
              }
              .box {
                background: #2a2a3e;
                padding: 1.5rem;
                border-radius: 12px;
                margin: 1rem 0;
              }
            </style>
          </head>
          <body>
            <h1>🎨 Kabab Server Running</h1>
            
            <div class="box">
              <h2>Development Mode</h2>
              <p>The Vite dev server is running. Please visit:</p>
              <p><strong><a href="http://localhost:5174">http://localhost:5174</a></strong></p>
              <p><em>This provides hot-reload during development.</em></p>
            </div>

            <div class="box">
              <h2>For LAN Play (Production)</h2>
              <p>Build the client and restart the server:</p>
              <pre>npm run build
npm start</pre>
              <p>Then players can join using this server directly.</p>
            </div>

            <hr style="margin: 2rem 0; border: 1px solid #333;">
            <p style="color: #888;"><small>Server: http://localhost:3000 | Socket.IO connected ✓</small></p>
          </body>
        </html>
      `);
    }
  });


  return { app, httpServer, io, gameManager, handlers };
}
