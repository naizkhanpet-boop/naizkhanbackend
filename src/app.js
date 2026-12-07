import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './config.js';
import { errorHandler } from './lib/http.js';
import authRoutes from './routes/auth.js';
import uploadRoutes from './routes/uploads.js';
import listingRoutes from './routes/listings.js';
import lostFoundRoutes from './routes/lostFound.js';
import metaRoutes from './routes/meta.js';
import adminRoutes from './routes/admin.js';
import subscriptionsRouter from './routes/subscriptions.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1); // Render / Railway proxy-ийн ард

  app.use(helmet());
  app.use(
    cors({
      origin(origin, cb) {
        if (!origin || config.corsOrigins.includes(origin)) return cb(null, true);
        cb(new Error(`CORS: ${origin} зөвшөөрөгдөөгүй`));
      }
    })
  );
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));

  app.use('/api/auth', authRoutes);
  app.use('/api/uploads', uploadRoutes);
  app.use('/api/listings', listingRoutes);
  app.use('/api/lost-found', lostFoundRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api', metaRoutes);
  app.use('/api/subscriptions', subscriptionsRouter);

  app.use((_req, res) => res.status(404).json({ error: 'Endpoint олдсонгүй' }));
  app.use(errorHandler);
  return app;
}
