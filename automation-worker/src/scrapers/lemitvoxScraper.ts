import { env } from '../config.js';
import { CookieHttpClient } from './httpClient.js';

export interface LemitvoxCredentials {
  url?: string;
  user?: string;
  pass?: string;
  campaign?: string;
}

export interface LemitvoxScrapeResult {
  campaignId: string;
  campaignName: string;
  byHour: Record<number, number>; // hora (0..23) -> chamadas abandonadas
}

function findCampaignIdFromHtml(html: string, targetCampaign: string): { id: string; name: string } | null {
  const target = targetCampaign.trim().toLowerCase();
  const rowRegex = /<tr[\s\S]*?<\/tr>/gi;
  const candidates: Array<{ id: string; name: string; active: boolean; exact: boolean }> = [];

  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const rowHtml = rowMatch[0];
    const idMatch = rowHtml.match(/wallboard_campanha\.php\?campanha_id=(\d+)/i);
    if (!idMatch) continue;

    const firstTdMatch = rowHtml.match(/<td[^>]*>([\s\S]*?)<\/td>/i);
    const firstTdText = (firstTdMatch ? firstTdMatch[1] : '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const rowText = rowHtml
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const nameLower = firstTdText.toLowerCase();
    const rowLower = rowText.toLowerCase();

    if (nameLower === target || nameLower.includes(target) || rowLower.includes(target)) {
      candidates.push({
        id: idMatch[1],
        name: firstTdText || targetCampaign.toUpperCase(),
        active: rowLower.includes('ativo') && !rowLower.includes('inativo'),
        exact: nameLower === target || rowLower.startsWith(`${target} `),
      });
    }
  }

  candidates.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    if (a.active !== b.active) return a.active ? -1 : 1;
    return 0;
  });

  return candidates[0] ? { id: candidates[0].id, name: candidates[0].name } : null;
}

/**
 * Pure HTTP collector for Lemitvox (zero Playwright/Chromium):
 * 1) GET dashboard_empresa.php -> PHPSESSID
 * 2) POST login -> authenticated session
 * 3) GET campanhas.php -> locate active campaign ID ("AGV")
 * 4) POST ajax_retorna_dados_graficos.php (tipo=chamadas_abandonadas) -> hourly JSON
 */
export async function fetchLemitvoxAbandoned(
  creds?: LemitvoxCredentials
): Promise<LemitvoxScrapeResult> {
  const loginUrl = (creds?.url || env.lemitvoxUrl).trim();
  const user = (creds?.user || env.lemitvoxUser).trim();
  const pass = creds?.pass || env.lemitvoxPass;
  const campaign = (creds?.campaign || env.lemitvoxCampaign || 'AGV').trim();

  if (!user || !pass) {
    throw new Error('Credenciais do Lemitvox não configuradas (usuário/senha vazios).');
  }

  const http = new CookieHttpClient();
  const baseSuiteUrl = new URL('./', loginUrl).toString();

  // 1. Initial GET to obtain PHPSESSID
  await http.request(loginUrl);

  // 2. POST login form
  const form = new URLSearchParams({
    login: user,
    senha: pass,
    action: 'Entrar',
  });

  await http.request(loginUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: loginUrl,
    },
    body: form.toString(),
  });

  // 3. Fetch campanhas.php and find active AGV campaign ID
  const campPage = await http.request(`${baseSuiteUrl}campanhas.php`, {
    headers: { Referer: loginUrl },
  });

  if (campPage.text.includes('name="senha"') && campPage.text.includes('name="login"')) {
    throw new Error('Login recusado no Lemitvox. Verifique usuário e senha.');
  }

  const found = findCampaignIdFromHtml(campPage.text, campaign);
  if (!found) {
    throw new Error(`Campanha "${campaign}" não encontrada em Lista de Campanhas no Lemitvox.`);
  }

  // 4. POST ajax_retorna_dados_graficos.php
  const ajaxBody = new URLSearchParams({
    tipo: 'chamadas_abandonadas',
    id: found.id,
  });

  const ajaxRes = await http.request(`${baseSuiteUrl}ajax_retorna_dados_graficos.php`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: `${baseSuiteUrl}wallboard_campanha.php?campanha_id=${found.id}`,
    },
    body: ajaxBody.toString(),
  });

  let json: { data?: Array<{ date?: string; value?: string | number }> } = {};
  try {
    json = JSON.parse(ajaxRes.text);
  } catch {
    throw new Error(`Resposta inválida de ajax_retorna_dados_graficos.php (HTTP ${ajaxRes.status}).`);
  }

  const rows = Array.isArray(json.data) ? json.data : [];
  const byHour: Record<number, number> = {};
  for (const item of rows) {
    const m = String(item.date || '').match(/^(\d{1,2})/);
    if (!m) continue;
    const h = Number(m[1]);
    byHour[h] = Number(item.value ?? 0) || 0;
  }

  return {
    campaignId: found.id,
    campaignName: found.name,
    byHour,
  };
}
