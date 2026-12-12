import { app } from './app.mjs';
import { env } from './config/env.js';

const port = env.PORT;

app.listen(port, () => {
  console.log(`[myller-backend] listening on http://localhost:${port} (${env.NODE_ENV})`);
});
