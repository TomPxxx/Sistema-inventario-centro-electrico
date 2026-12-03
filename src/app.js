import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'path';
import { fileURLToPath } from 'url';
import apiRouter from './routes/index.js';
import { testConnection } from './config/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

import helmet from 'helmet';
import rateLimit from 'express-rate-limit';

// Seguridad HTTP con Helmet (CSP desactivado para evitar conflictos con CDNs)
app.use(helmet({ 
  contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", "https://cdn.jsdelivr.net", "https://cdnjs.cloudflare.com", "https://www.google.com", "https://www.gstatic.com", "https://accounts.google.com"], scriptSrcAttr: ["'unsafe-inline'"], styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://accounts.google.com"], fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"], imgSrc: ["'self'", "data:", "blob:", "https:"], connectSrc: ["'self'", "ws:", "wss:", "https:", "http://localhost:*", "http://127.0.0.1:*", "https://www.google.com", "https://accounts.google.com"], frameSrc: ["'self'", "https://www.google.com", "https://accounts.google.com"], objectSrc: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"], frameAncestors: ["'self'"] } },
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  crossOriginResourcePolicy: { policy: "cross-origin" },
  crossOriginEmbedderPolicy: false
}));

// Confiar en proxies para evitar bloqueos por misma IP (Localtunnel, Nginx, NAT)
app.set('trust proxy', 1);

// Rate Limiting Global (Prevención de DDoS adaptada a multi-dispositivos)
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 6000, // 6000 solicitudes por ventana de 15 minutos (soporta +25 usuarios simultáneos en la misma red Wi-Fi/IP)
  message: { success: false, message: 'Demasiadas solicitudes desde esta IP.' }
});

// Forzar HTTPS en producción
app.use((req, res, next) => {
  if (process.env.NODE_ENV === 'production' && req.headers['x-forwarded-proto'] !== 'https' && !req.secure) {
    return res.redirect(`https://${req.hostname}${req.url}`);
  }
  next();
});

app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate'); res.setHeader('Pragma', 'no-cache'); res.setHeader('Expires', '0'); res.setHeader('Surrogate-Control', 'no-store'); next(); });
app.use('/api', globalLimiter);

// Middlewares globales
app.use(cors({
  origin: true,
  credentials: true, // Importante para enviar/recibir cookies
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Servir archivos estáticos del frontend desde la carpeta 'public'
const publicPath = path.join(__dirname, '../public');
app.use(express.static(publicPath, {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));

// Ruta raíz explícita para servir la interfaz
app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(publicPath, 'index.html'));
});

// Verificación de salud y estado general
app.get('/api/health', async (req, res) => {
  const isDbConnected = await testConnection();
  res.status(isDbConnected ? 200 : 503).json({
    status: isDbConnected ? 'UP' : 'DATABASE_DOWN',
    timestamp: new Date().toISOString(),
    database: isDbConnected ? 'Connected' : 'Disconnected',
    isCloudMode: Boolean(process.env.RENDER || (process.env.DATABASE_URL && process.env.DATABASE_URL.includes('neon.tech')))
  });
});

import fs from 'fs';

app.post('/api/debug-log', (req, res) => {
  const logStr = `[${new Date().toISOString()}] CLIENT-SIDE DEBUG LOG: ${JSON.stringify(req.body)}\n`;
  console.log("🚨", logStr);
  fs.appendFileSync('debug.log', logStr);
  res.sendStatus(200);
});

// Enrutador principal de la API
app.use('/api', apiRouter);

// Manejador de rutas no encontradas (404)
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Ruta no encontrada: [${req.method}] ${req.originalUrl}`
  });
});

// Manejador global de errores (500)
app.use((err, req, res, next) => {
  console.error('[Global Error]:', err.stack);
  res.status(500).json({
    success: false,
    message: 'Ocurrió un error inesperado en el servidor.',
    error: process.env.NODE_ENV === 'development' ? err.message : undefined
  });
});

export default app;
