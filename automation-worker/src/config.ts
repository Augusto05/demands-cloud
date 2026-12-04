import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import 'dotenv/config';

// Public Supabase connection (same publishable key used by the Demands web app)
const DEFAULT_SUPABASE_URL = 'https://wabdtfnzwrqtakauexln.supabase.co';
const DEFAULT_SUPABASE_KEY = 'sb_publishable_wsC3N1fAJ4tBAUH0y_NOfQ_dku2r0S0';

export const DATA_DIR = path.join(os.homedir(), '.demands-siscom-hxh');
const PROFILE_FILE = path.join(DATA_DIR, 'profile.json');

let activeUserKey: string | null = null;

export function loadBoundUserKey(): string | null {
  if (activeUserKey) return activeUserKey;
  if (process.env.DEMANDS_USER_KEY?.trim()) {
    activeUserKey = process.env.DEMANDS_USER_KEY.trim().toLowerCase();
    return activeUserKey;
  }
  try {
    if (fs.existsSync(PROFILE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PROFILE_FILE, 'utf8'));
      if (parsed?.userKey && typeof parsed.userKey === 'string') {
        activeUserKey = parsed.userKey.trim().toLowerCase();
        return activeUserKey;
      }
    }
  } catch {}

  // Legacy migration: if previous auth_info_baileys/creds.json already exists on this PC, bind to 'admin'
  const legacyCreds = path.join(DATA_DIR, 'auth_info_baileys', 'creds.json');
  if (fs.existsSync(legacyCreds)) {
    saveBoundUserKey('admin');
    return 'admin';
  }

  return null;
}

export function saveBoundUserKey(userKey: string): string {
  const clean = userKey.trim().toLowerCase();
  activeUserKey = clean;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(PROFILE_FILE, JSON.stringify({ userKey: clean, boundAt: new Date().toISOString() }, null, 2));
  return clean;
}

export function clearBoundUserKey(): void {
  activeUserKey = null;
  try {
    if (fs.existsSync(PROFILE_FILE)) fs.unlinkSync(PROFILE_FILE);
  } catch {}
}

export function getAuthDirForUser(userKey: string): string {
  const clean = userKey.trim().toLowerCase();
  // Preserve legacy folder for 'admin' if it already has creds.json
  const legacyDir = path.join(DATA_DIR, 'auth_info_baileys');
  if (clean === 'admin' && fs.existsSync(path.join(legacyDir, 'creds.json'))) {
    return legacyDir;
  }
  return path.join(DATA_DIR, `auth_info_baileys_${clean}`);
}

export const env = {
  supabaseUrl: process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL,
  supabaseKey: process.env.SUPABASE_KEY || DEFAULT_SUPABASE_KEY,
  demandsUserKey: (process.env.DEMANDS_USER_KEY || 'admin').trim().toLowerCase(),

  // Fallbacks when running locally with .env; production credentials come from Supabase config
  sinergytechUrl: process.env.SINERGYTECH_URL || 'https://lemit.sinergytech.com.br/',
  sinergytechUser: process.env.SINERGYTECH_USER || '',
  sinergytechPass: process.env.SINERGYTECH_PASS || '',
  sinergytechOffice: process.env.SINERGYTECH_OFFICE || 'siscom',

  lemitvoxUrl: process.env.LEMITVOX_URL || 'https://dial1.lemitvox.com.br/suite/dashboard_empresa.php',
  lemitvoxUser: process.env.LEMITVOX_USER || '',
  lemitvoxPass: process.env.LEMITVOX_PASS || '',
  lemitvoxCampaign: process.env.LEMITVOX_CAMPAIGN || 'AGV',

  timezone: process.env.TIMEZONE || 'America/Sao_Paulo',
};

export function assertEnv(): void {
  if (!env.supabaseUrl || !env.supabaseKey) {
    throw new Error('SUPABASE_URL e SUPABASE_KEY são obrigatórios.');
  }
}

/**
 * Returns current date/time parts in the configured timezone (America/Sao_Paulo).
 */
export function getNowInTimezone(tz = env.timezone) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }

  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour === '24' ? '0' : map.hour);
  const minute = Number(map.minute);

  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    brDateStr: `${map.day}/${map.month}/${map.year}`,
    year,
    month,
    day,
    hour,
    minute,
  };
}

export function formatHourLabel(hourIndex: number): string {
  const start = String(hourIndex).padStart(2, '0');
  const end = String(hourIndex + 1).padStart(2, '0');
  return `${start}h - ${end}h`;
}

export function formatBrDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}
