import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { errorHandler } from './middlewares/error-handler.js';
import { notFoundHandler } from './middlewares/not-found.js';
import { adminAuthRouter } from './routes/admin-auth.js';
import { adminDashboardRouter } from './routes/admin-dashboard.js';
import { adminShippingRouter } from './routes/admin-shipping.js';
import { adminProductsRouter } from './routes/admin-products.js';
import { adminCollectionsRouter } from './routes/admin-collections.js';
import { adminFinanceRouter } from './routes/admin-finance.js';
import { adminGalleryRouter } from './routes/admin-gallery.js';
import { adminStockRouter } from './routes/admin-stock.js';
import { adminOrdersRouter } from './routes/admin-orders.js';
import { adminCustomersRouter } from './routes/admin-customers.js';
import { adminSettingsRouter } from './routes/admin-settings.js';
import { customerAuthRouter } from './routes/customer-auth.js';
import { checkoutRouter } from './routes/checkout.js';
import { checkoutPaymentsRouter } from './routes/checkout-payments.js';
import { catalogRouter } from './routes/catalog.js';
import { healthRouter } from './routes/health.js';

export const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(helmet());
app.use(
  cors({
    origin: env.corsOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Order-Access-Token'],
    credentials: true,
  }),
);
app.use(express.json({ limit: '1mb' }));

app.get('/', (_req, res) => {
  res.status(200).json({
    success: true,
    data: {
      service: 'myller-backend',
      message: 'MYLLER API is running. Use /api/v1/health for health checks.',
    },
  });
});

app.use(healthRouter);
app.use('/api/v1', healthRouter);
app.use('/api/v1', catalogRouter);
app.use('/api/v1', checkoutRouter);
app.use('/api/v1', checkoutPaymentsRouter);
app.use('/api/v1/customer', customerAuthRouter);
app.use('/api/v1/admin', adminAuthRouter);
app.use('/api/v1/admin', adminDashboardRouter);
app.use('/api/v1/admin', adminShippingRouter);
app.use('/api/v1/admin', adminProductsRouter);
app.use('/api/v1/admin', adminCollectionsRouter);
app.use('/api/v1/admin', adminFinanceRouter);
app.use('/api/v1/admin', adminGalleryRouter);
app.use('/api/v1/admin', adminStockRouter);
app.use('/api/v1/admin', adminOrdersRouter);
app.use('/api/v1/admin', adminCustomersRouter);
app.use('/api/v1/admin', adminSettingsRouter);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
