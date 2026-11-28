import * as pty from 'node-pty';

const term = pty.spawn('C:/Windows/System32/OpenSSH/ssh.exe', [
  '-tt', '-i', 'C:/Users/User/.ssh/id_ed25519_echidna',
  '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'LogLevel=ERROR',
  'user@192.168.1.120', 'cmd /c echo HELLO-FROM-PTY-A & echo HELLO-FROM-PTY-B & timeout /t 2',
], { name: 'xterm-color', cols: 120, rows: 40, cwd: 'C:/Users/User' });

let buf = '';
term.onData((d) => { buf += d; });
term.onExit(({ exitCode }) => {
  console.log('exit', exitCode);
  console.log('RAW:', JSON.stringify(buf).slice(0, 800));
});
setTimeout(() => { try { term.kill(); } catch {} }, 15000);
