import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { DATA_DIR } from './config.js';

/**
 * Detects whether the process is running as a standalone compiled executable (.exe / Mac binary)
 * rather than via `node` / `bun` / `tsx` during development.
 */
export function isStandaloneExecutable(): boolean {
  const exeName = path.basename(process.execPath).toLowerCase();
  return !['node', 'node.exe', 'bun', 'bun.exe', 'tsx'].includes(exeName);
}

/**
 * When launched as a standalone executable, copies itself into `~/.demands-siscom-hxh/`
 * and registers silent OS auto-start (Windows Startup VBS / macOS LaunchAgent).
 */
export function ensureAutoStartRegistered(): void {
  if (!isStandaloneExecutable()) return;

  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const logsDir = path.join(DATA_DIR, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });

    const isWin = process.platform === 'win32';
    const isMac = process.platform === 'darwin';
    const targetBinName = isWin ? 'Demands-Siscom-HxH.exe' : 'Demands-Siscom-HxH';
    const installedBinPath = path.join(DATA_DIR, targetBinName);

    // Copy binary to stable user directory if launched from Downloads/Desktop
    const currentBinPath = path.resolve(process.execPath);
    if (currentBinPath.toLowerCase() !== installedBinPath.toLowerCase()) {
      try {
        fs.copyFileSync(currentBinPath, installedBinPath);
        if (!isWin) fs.chmodSync(installedBinPath, 0o755);
      } catch {
        // Ignore if already running/locked from installedBinPath
      }
    }

    const binToRun = fs.existsSync(installedBinPath) ? installedBinPath : currentBinPath;

    if (isWin) {
      const appData = process.env.APPDATA;
      if (!appData) return;
      const startupDir = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
      if (!fs.existsSync(startupDir)) return;

      const vbsPath = path.join(startupDir, 'Demands-Siscom-HxH.vbs');
      const vbsContent = [
        'Set WshShell = CreateObject("WScript.Shell")',
        `WshShell.Run """${binToRun}""", 0, False`,
        '',
      ].join('\r\n');

      fs.writeFileSync(vbsPath, vbsContent, 'utf8');
      console.log('[auto-start] Inicialização automática configurada no Windows.');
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
      if (!fs.existsSync(plistPath)) {
        fs.writeFileSync(plistPath, plist, 'utf8');
        try {
          execSync(`launchctl load -w "${plistPath}"`, { stdio: 'ignore' });
        } catch {
          // ignore if already loaded
        }
        console.log('[auto-start] Inicialização automática configurada no macOS.');
      }
    }
  } catch (err) {
    console.warn('[auto-start] Aviso ao configurar início automático:', err);
  }
}
