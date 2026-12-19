const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const path = require('path');
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./swagger/swagger.config');
const routes = require('./routes');
const { errorHandler } = require('./middlewares/error.middleware');
const { getMediaFile } = require('./utils/mediaStorage');

const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const app = express();

// CORS must come first so every response (including rate-limit and error
// responses) carries the Access-Control-* headers, and preflights succeed.
const corsOptions = {
  origin: true, // reflect the request origin
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
  credentials: true,
  optionsSuccessStatus: 204,
};
app.use(cors(corsOptions)); // also answers OPTIONS preflights

// Secure HTTP headers (allow cross-origin images for admin/store frontends)
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

// Global Rate Limiting for API routes
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 500, // Limit each IP to 500 requests per 15 mins
  skip: (req) => req.method === 'OPTIONS',
  message: { success: false, message: 'Too many requests from this IP, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false
});

// Stricter Rate Limiting for auth endpoints to prevent brute-force
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // Limit each IP to 20 register/login requests per 15 mins
  message: { success: false, message: 'Too many authentication attempts, please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false
});

app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api', apiLimiter);

// Middlewares
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

// Serve uploaded files: check local disk cache first, then fall back to persistent Redis storage.
// This prevents uploaded images from disappearing after server restarts/redeploys (e.g. Render).
app.get('/uploads/:filename', async (req, res, next) => {
  try {
    const file = await getMediaFile(req.params.filename);
    if (!file) {
      return res.status(404).json({ success: false, message: 'Media file not found' });
    }

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

    if (file.localPath) {
      return res.sendFile(file.localPath);
    }

    res.setHeader('Content-Length', String(file.size));
    return res.end(file.buffer);
  } catch (err) {
    return next(err);
  }
});

// Swagger UI Route
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

// Base status check
app.get('/api/status', (req, res) => {
  res.json({
    success: true,
    message: 'Quickturn Admin API is running smoothly',
    timestamp: new Date()
  });
});

// Root endpoint for Render health check and root ping
app.get('/', (req, res) => {
  res.json({
    success: true,
    message: 'Quickturn Admin API Server is active',
    version: '1.0.0',
    status: 'online',
    timestamp: new Date()
  });
});

// Mount Routes
app.use('/api', routes);

// 404 Route handler
app.use((req, res, next) => {
  res.status(404);
  const error = new Error(`API Endpoint Not Found - ${req.originalUrl}`);
  next(error);
});

// Global Error Handler Middleware
app.use(errorHandler);

module.exports = app;
