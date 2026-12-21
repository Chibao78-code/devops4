// Runs the standalone server.js given as argument in this process. Windows cannot deliver SIGTERM to
// another process (Node.js kills it at once), so the test sends the message "SIGTERM" over IPC and
// this entry raises the signal event in the process, which is what the web shutdown handler listens to.
import { pathToFileURL } from 'node:url';

const server = process.argv[2];
if (server === undefined) throw new Error('usage: node standalone-entry.ts <path of server.js>');

process.on('message', (message) => {
  if (message === 'SIGTERM') process.emit('SIGTERM', 'SIGTERM');
});
// The IPC channel must not keep the process alive once the server has closed.
process.channel?.unref();

await import(pathToFileURL(server).href);
