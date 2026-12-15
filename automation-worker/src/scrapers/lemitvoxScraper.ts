import { env, getNowInTimezone } from '../config.js';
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
  pauseAvgSecByHour: Record<number, number>; // hora -> tempo médio de pausa/op ativo na campanha (segundos, incluindo almoço)
}

function parseHmsToSec(s: string): number {
  const m = (s || '').match(/(\d{2}):(\d{2}):(\d{2})/);
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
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

async function fetchActiveOperatorsForHour(
  http: CookieHttpClient,
  baseSuiteUrl: string,
  campaignId: string,
  brDateStr: string,
  hour: number
): Promise<Set<string>> {
  const hh = String(hour).padStart(2, '0');
  const ops = new Set<string>();

  for (let pag = 1; pag <= 3; pag++) {
    const url = `${baseSuiteUrl}chamadas.php${pag > 1 ? `?pagina=${pag}` : ''}`;
    const res = await http.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: `${baseSuiteUrl}chamadas.php`,
      },
      body: new URLSearchParams({
        data_inicial: brDateStr,
        hora_inicial: `${hh}:00`,
        data_final: brDateStr,
        hora_final: `${hh}:59`,
        campanhas_id: campaignId,
        tipo_exibicao: 'tela',
        action: 'Filtrar',
      }).toString(),
    });

    let rowsInPage = 0;
    for (const m of res.text.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const tds = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) =>
        c[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      );
      if (tds.length >= 8 && /\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}:\d{2}/.test(tds[0] || '')) {
        rowsInPage++;
        const op = (tds[2] || '').trim();
        if (op && op !== '-') {
          ops.add(op.toLowerCase());
        }
      }
    }
    if (rowsInPage < 25) break;
  }

  return ops;
}

/**
 * Pure HTTP collector for Lemitvox (zero Playwright/Chromium):
 * 1) GET dashboard_empresa.php -> PHPSESSID
 * 2) POST login -> authenticated session
 * 3) GET campanhas.php -> locate active campaign ID ("AGV")
 * 4) POST ajax_retorna_dados_graficos.php (tipo=chamadas_abandonadas) -> hourly JSON
 * 5) Optional/default: collects average operator pause time (including lunch) for operators
 *    actively answering in the campaign during `targetHours` (via chamadas.php + relatorio_acao_operadores.php).
 */
export async function fetchLemitvoxAbandoned(
  creds?: LemitvoxCredentials,
  options?: { targetHours?: number[] }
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

  // 5. Collect average operator pause time (including lunch) for active campaign operators
  const pauseAvgSecByHour: Record<number, number> = {};
  const hoursToCollect = options?.targetHours?.length ? options.targetHours : [];
  if (hoursToCollect.length > 0) {
    try {
      const { brDateStr } = getNowInTimezone();
      const pauseRes = await http.request(`${baseSuiteUrl}relatorio_acao_operadores.php`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Referer: `${baseSuiteUrl}relatorio_acao_operadores.php`,
        },
        body: new URLSearchParams({
          data_inicio: brDateStr,
          hora_inicio: '08:00',
          data_fim: brDateStr,
          hora_fim: '19:00',
          action: 'Filtrar',
        }).toString(),
      });

      const pauses: Array<{ op: string; startSec: number; endSec: number }> = [];
      for (const tr of pauseRes.text.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const tds = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) =>
          c[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
        );
        if (tds.length < 7 || !/\d{2}:\d{2}:\d{2}/.test(tds[3] || '')) continue;
        const op = tds[1].toLowerCase();
        const acao = tds[4];
        if (!/^pausa/i.test(acao)) continue;
        const startSec = parseHmsToSec(tds[3]);
        const durSec = parseHmsToSec(tds[6]);
        if (durSec > 0) {
          pauses.push({ op, startSec, endSec: startSec + durSec });
        }
      }

      for (const h of hoursToCollect) {
        const activeOps = await fetchActiveOperatorsForHour(http, baseSuiteUrl, found.id, brDateStr, h);
        if (activeOps.size === 0) {
          pauseAvgSecByHour[h] = 0;
          continue;
        }
        const hStart = h * 3600;
        const hEnd = (h + 1) * 3600;
        let totalOverlapSec = 0;
        for (const p of pauses) {
          if (!activeOps.has(p.op)) continue;
          const overlap = Math.max(0, Math.min(p.endSec, hEnd) - Math.max(p.startSec, hStart));
          totalOverlapSec += overlap;
        }
        pauseAvgSecByHour[h] = Math.round(totalOverlapSec / activeOps.size);
      }
    } catch (err) {
      console.warn('[lemitvoxScraper] Aviso ao calcular tempo médio de pausa:', err);
    }
  }

  return {
    campaignId: found.id,
    campaignName: found.name,
    byHour,
    pauseAvgSecByHour,
  };
}
