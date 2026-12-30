import { createApp } from './app.js';
import { createPool } from './db.js';

const port = Number(process.env.PORT || 3080);
const server = createApp(createPool()).listen(port, '127.0.0.1', (err) => {
  if (err) {
    console.error(`Cannot listen on port ${port}: ${err.message}`);
    process.exit(1);
  }
  console.log(`Ready: http://localhost:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close();
    process.exit(0);
  });
}
