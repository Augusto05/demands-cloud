import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync, spawn } from 'node:child_process';
import { DATA_DIR } from './config.js';

const LOCK_FILE = path.join(DATA_DIR, 'worker.pid');

/**
 * Detects whether the process is running as a standalone compiled executable (.exe / Mac binary)
 * rather than via `node` / `bun` / `tsx` during development.
 */
export function isStandaloneExecutable(): boolean {
  const exeName = path.basename(process.execPath).toLowerCase();
  return !['node', 'node.exe', 'bun', 'bun.exe', 'tsx'].includes(exeName);
}

function isPidAlive(pid: number): boolean {
  if (!pid || Number.isNaN(pid) || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Acquires a single-instance PID lock so two workers NEVER run simultaneously
 * and fight over the same WhatsApp session (statusCode 440 connectionReplaced).
 * Returns false if another worker instance is already alive.
 */
export function acquireSingleInstanceLock(): boolean {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  if (fs.existsSync(LOCK_FILE)) {
    try {
      const existingPid = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
      if (isPidAlive(existingPid)) {
        console.log(`[worker] Outra instância já está ativa (PID ${existingPid}). Encerrando duplicata.`);
        return false;
      }
    } catch {
      // ignore stale lock
    }
  }

  fs.writeFileSync(LOCK_FILE, String(process.pid), 'utf8');

  const cleanup = () => {
    try {
      if (fs.existsSync(LOCK_FILE)) {
        const stored = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
        if (stored === process.pid) fs.unlinkSync(LOCK_FILE);
      }
    } catch {}
  };

  process.on('exit', cleanup);
  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });

  return true;
}

/**
 * When launched as a standalone executable from Downloads/Desktop:
 * - Copies itself to `~/.demands-siscom-hxh/`
 * - Registers silent OS auto-start (Windows Startup VBS / macOS LaunchAgent)
 * - Launches the background service and returns `true` so the temporary installer process exits cleanly
 *   (preventing duplicate instances).
 */
export function ensureAutoStartRegistered(): { shouldExitCurrentProcess: boolean } {
  if (!isStandaloneExecutable()) {
    return { shouldExitCurrentProcess: false };
  }

  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const logsDir = path.join(DATA_DIR, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });

    const isWin = process.platform === 'win32';
    const isMac = process.platform === 'darwin';
    const targetBinName = isWin ? 'Demands-Siscom-HxH.exe' : 'Demands-Siscom-HxH';
    const installedBinPath = path.join(DATA_DIR, targetBinName);
    const currentBinPath = path.resolve(process.execPath);
    const runningFromInstalledPath =
      currentBinPath.toLowerCase() === installedBinPath.toLowerCase();

    // If launched from Downloads/Desktop, install into DATA_DIR, start background service, and exit this copy
    if (!runningFromInstalledPath) {
      // Stop any previous installed instance before updating the binary
      if (isMac) {
        const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.demands.siscom-hxh.plist');
        try {
          execSync(`launchctl unload -w "${plistPath}"`, { stdio: 'ignore' });
        } catch {}
      }

      if (fs.existsSync(LOCK_FILE)) {
        try {
          const oldPid = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
          if (isPidAlive(oldPid)) {
            process.kill(oldPid, 'SIGTERM');
          }
        } catch {}
      }

      try {
        fs.copyFileSync(currentBinPath, installedBinPath);
        if (!isWin) fs.chmodSync(installedBinPath, 0o755);
      } catch (err) {
        console.warn('[auto-start] Não foi possível sobrescrever binário instalado:', err);
      }
    }

    const binToRun = fs.existsSync(installedBinPath) ? installedBinPath : currentBinPath;

    if (isWin) {
      const appData = process.env.APPDATA;
      if (appData) {
        const startupDir = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
        if (fs.existsSync(startupDir)) {
          const vbsPath = path.join(startupDir, 'Demands-Siscom-HxH.vbs');
          const vbsContent = [
            'Set WshShell = CreateObject("WScript.Shell")',
            `WshShell.Run """${binToRun}""", 0, False`,
            '',
          ].join('\r\n');
          fs.writeFileSync(vbsPath, vbsContent, 'utf8');

          if (!runningFromInstalledPath) {
            spawn('wscript.exe', [vbsPath], { detached: true, stdio: 'ignore' }).unref();
            console.log('=======================================================');
            console.log(' Aplicativo instalado e rodando em segundo plano!');
            console.log(' Voce ja pode fechar esta janela e abrir o Demands.');
            console.log('=======================================================');
            return { shouldExitCurrentProcess: true };
          }
        }
      }
    } else if (isMac) {
      const launchAgentsDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
      fs.mkdirSync(launchAgentsDir, { recursive: true });
      const plistPath = path.join(launchAgentsDir, 'com.demands.siscom-hxh.plist');

      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.demands.siscom-hxh</string>
  <key>WorkingDirectory</key>
  <string>${DATA_DIR}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${binToRun}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${path.join(logsDir, 'worker.log')}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(logsDir, 'worker-error.log')}</string>
</dict>
</plist>
`;
      fs.writeFileSync(plistPath, plist, 'utf8');

      if (!runningFromInstalledPath) {
        try {
          execSync(`launchctl load -w "${plistPath}"`, { stdio: 'ignore' });
        } catch {}
        console.log('=======================================================');
        console.log(' Aplicativo instalado e rodando em segundo plano!');
        console.log(' Voce ja pode fechar esta janela e abrir o Demands.');
        console.log('=======================================================');
        return { shouldExitCurrentProcess: true };
      }
    }
  } catch (err) {
    console.warn('[auto-start] Aviso ao configurar início automático:', err);
  }

  return { shouldExitCurrentProcess: false };
}
