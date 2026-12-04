/**
 * Lightweight Cookie-enabled HTTP client using native fetch (Node 18+ / Bun).
 * Eliminates the need for Playwright / Chromium (~200MB).
 */
export class CookieHttpClient {
  private cookies = new Map<string, string>();
  private readonly defaultHeaders: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
  };

  private storeCookies(res: Response): void {
    const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
    const rawCookies: string[] =
      typeof getSetCookie === 'function'
        ? getSetCookie.call(res.headers)
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')!]
          : [];

    for (const raw of rawCookies) {
      const pair = raw.split(';')[0]?.trim();
      if (!pair) continue;
      const eqIdx = pair.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = pair.slice(0, eqIdx).trim();
      const val = pair.slice(eqIdx + 1).trim();
      this.cookies.set(name, val);
    }
  }

  private buildCookieHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  public async request(
    url: string,
    init: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      maxRedirects?: number;
    } = {}
  ): Promise<{ status: number; url: string; text: string; headers: Headers }> {
    let currentUrl = url;
    let method = init.method || 'GET';
    let body = init.body;
    const maxRedirects = init.maxRedirects ?? 8;

    for (let i = 0; i <= maxRedirects; i++) {
      const headers: Record<string, string> = {
        ...this.defaultHeaders,
        ...(init.headers || {}),
      };
      const cookieHeader = this.buildCookieHeader();
      if (cookieHeader) {
        headers['Cookie'] = cookieHeader;
      }

      const res = await fetch(currentUrl, {
        method,
        headers,
        body,
        redirect: 'manual',
      });

      this.storeCookies(res);

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (location) {
          currentUrl = new URL(location, currentUrl).toString();
          if (res.status === 301 || res.status === 302 || res.status === 303) {
            method = 'GET';
            body = undefined;
          }
          continue;
        }
      }

      const text = await res.text();
      return { status: res.status, url: currentUrl, text, headers: res.headers };
    }

    throw new Error(`Excesso de redirecionamentos ao acessar ${url}`);
  }
}
