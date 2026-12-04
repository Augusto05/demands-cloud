import { env, getNowInTimezone } from '../config.js';
import { CookieHttpClient } from './httpClient.js';

export interface SinergytechCredentials {
  url?: string;
  user?: string;
  pass?: string;
  office?: string;
}

export interface SinergytechHourlyEntry {
  hora: number;
  qtdDiscados: number;
  qtdAtendidas: number;
  qtdCpc: number;
  qtdBoletos: number; // Transferências
}

export interface SinergytechScrapeResult {
  officeName: string;
  entries: SinergytechHourlyEntry[];
  byHour: Record<number, number>; // hora -> qtdBoletos (transferências)
}

function extractHiddenInput(html: string, name: string): string {
  const regex = new RegExp(
    `<input[^>]+(?:name|id)=["']${name}["'][^>]+value=["']([^"']*)["']|<input[^>]+value=["']([^"']*)["'][^>]+(?:name|id)=["']${name}["']`,
    'i'
  );
  const m = html.match(regex);
  return m ? (m[1] ?? m[2] ?? '') : '';
}

function extractCampaignIdsFromBiHtml(html: string): string[] {
  // Look for <option value="1772" ...> inside campaign multiselect
  const selectMatch = html.match(/<select[^>]*(?:id|name)=["'][^"']*camp[^"']*["'][^>]*>([\s\S]*?)<\/select>/i);
  const block = selectMatch ? selectMatch[1] : html;
  const ids = new Set<string>();
  const optRegex = /<option[^>]+value=["'](\d+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = optRegex.exec(block)) !== null) {
    if (m[1] && m[1] !== '0') ids.add(m[1]);
  }
  return Array.from(ids);
}

/**
 * Pure HTTP collector for Sinergytech (zero Playwright/Chromium):
 * 1) GET Login.aspx -> ASP.NET hidden fields
 * 2) POST Login.aspx -> session cookie
 * 3) POST Default.aspx/GetCompanies & SetSessionCompany (SISCOM)
 * 4) GET bI/dashboard.aspx -> campaign IDs
 * 5) POST bI/dashBoard.aspx/getDiscagemGeral -> hourly qtdBoletos JSON
 */
export async function fetchSinergytechTransfers(
  creds?: SinergytechCredentials
): Promise<SinergytechScrapeResult> {
  const baseUrl = (creds?.url || env.sinergytechUrl).trim();
  const user = (creds?.user || env.sinergytechUser).trim();
  const pass = creds?.pass || env.sinergytechPass;
  const office = (creds?.office || env.sinergytechOffice || 'siscom').trim().toLowerCase();

  if (!user || !pass) {
    throw new Error('Credenciais do Sinergytech não configuradas (usuário/senha vazios).');
  }

  const http = new CookieHttpClient();
  const origin = new URL(baseUrl).origin;

  // 1. Load Login page
  const loginGet = await http.request(`${origin}/Login.aspx?o=%2f`);
  const viewState = extractHiddenInput(loginGet.text, '__VIEWSTATE');
  const viewStateGen = extractHiddenInput(loginGet.text, '__VIEWSTATEGENERATOR');
  const eventValidation = extractHiddenInput(loginGet.text, '__EVENTVALIDATION');

  if (!viewState) {
    throw new Error('Não foi possível carregar o formulário de login do Sinergytech.');
  }

  // 2. Submit Login
  const form = new URLSearchParams({
    __LASTFOCUS: '',
    __EVENTTARGET: '',
    __EVENTARGUMENT: '',
    __VIEWSTATE: viewState,
    __VIEWSTATEGENERATOR: viewStateGen,
    __EVENTVALIDATION: eventValidation,
    txtUsuario: user,
    txtSenha: pass,
    btnLogar: 'Entrar',
  });

  const loginPost = await http.request(`${origin}/Login.aspx?o=%2f`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Referer: `${origin}/Login.aspx?o=%2f`,
    },
    body: form.toString(),
  });

  if (loginPost.url.toLowerCase().includes('login.aspx') && loginPost.text.includes('Não foi possível logar')) {
    throw new Error('Login recusado no Sinergytech. Verifique usuário e senha.');
  }

  // 3. Get Companies & Select SISCOM
  const compRes = await http.request(`${origin}/Default.aspx/GetCompanies`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: `${origin}/Default.aspx`,
    },
    body: '{}',
  });

  let companiesJson: { d?: Array<{ Id?: number; id?: number; idCompany?: number; Name?: string; name?: string; nome?: string; companyName?: string }> } = {};
  try {
    companiesJson = JSON.parse(compRes.text);
  } catch {
    throw new Error('Sessão inválida ao buscar empresas no Sinergytech.');
  }

  const companyList = Array.isArray(companiesJson.d) ? companiesJson.d : [];
  const matchedCompany = companyList.find((c) => {
    const label = String(c.Name ?? c.name ?? c.nome ?? c.companyName ?? '').trim().toLowerCase();
    return label === office || label.includes(office);
  });

  const companyId = Number(
    matchedCompany?.Id ?? matchedCompany?.id ?? matchedCompany?.idCompany ?? (office === 'siscom' ? 29 : 0)
  );
  const officeName = String(
    matchedCompany?.Name ?? matchedCompany?.name ?? matchedCompany?.nome ?? matchedCompany?.companyName ?? office.toUpperCase()
  );

  if (!companyId) {
    throw new Error(`Escritório "${office}" não encontrado no Sinergytech.`);
  }

  await http.request(`${origin}/Default.aspx/SetSessionCompany`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: `${origin}/Default.aspx`,
    },
    body: JSON.stringify({ companyId }),
  });

  // 4. Open BI iframe page to extract active campaign IDs for this office
  const biPage = await http.request(`${origin}/bI/dashboard.aspx`, {
    headers: { Referer: `${origin}/dashboardBI.aspx` },
  });
  const campaignIds = extractCampaignIdsFromBiHtml(biPage.text);

  // 5. Call getDiscagemGeral
  const { dateStr } = getNowInTimezone();
  const discRes = await http.request(`${origin}/bI/dashBoard.aspx/getDiscagemGeral`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: `${origin}/bI/dashboard.aspx`,
    },
    body: JSON.stringify({
      dataIni: dateStr,
      dataEnd: dateStr,
      lstCampaignId: campaignIds,
      tipo: 'tempoReal',
    }),
  });

  let discJson: { d?: Array<Record<string, unknown>> } = {};
  try {
    discJson = JSON.parse(discRes.text);
  } catch {
    throw new Error(`Resposta inesperada de getDiscagemGeral (HTTP ${discRes.status}).`);
  }

  const rows = Array.isArray(discJson.d) ? discJson.d : [];
  const entries: SinergytechHourlyEntry[] = rows.map((r) => ({
    hora: Number(r.hora ?? 0),
    qtdDiscados: Number(r.qtdDiscados ?? 0),
    qtdAtendidas: Number(r.qtdAtendidas ?? 0),
    qtdCpc: Number(r.qtdCpc ?? 0),
    qtdBoletos: Number(r.qtdBoletos ?? 0),
  }));

  const byHour: Record<number, number> = {};
  for (const e of entries) {
    byHour[e.hora] = (byHour[e.hora] || 0) + e.qtdBoletos;
  }

  return { officeName, entries, byHour };
}
