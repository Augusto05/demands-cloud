import { initWasm, Resvg } from '@resvg/resvg-wasm';
import jpeg from 'jpeg-js';
import { INTER_FONT_BASE64, RESVG_WASM_BASE64 } from './generatedAssets.js';
import type { SiscomHourlyItem } from './supabase.js';

let wasmReadyPromise: Promise<void> | null = null;
let fontBytes: Uint8Array | null = null;

async function ensureWasmInitialized(): Promise<Uint8Array> {
  if (!wasmReadyPromise) {
    const wasmBytes = Uint8Array.from(Buffer.from(RESVG_WASM_BASE64, 'base64'));
    wasmReadyPromise = initWasm(wasmBytes);
  }
  await wasmReadyPromise;

  if (!fontBytes) {
    fontBytes = Uint8Array.from(Buffer.from(INTER_FONT_BASE64, 'base64'));
  }
  return fontBytes;
}

function getHourlyTransf(item: SiscomHourlyItem): number {
  return item.transferencias ?? item.leadsIndicados ?? 0;
}

function formatHourDisplay(hourLabel: string, hourIndex: number): string {
  const m = hourLabel.match(/(\d{1,2})/);
  if (m) return `${Number(m[1])}h`;
  return `${hourIndex}h`;
}

function escapeXml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatPauseDuration(seconds?: number | null): string {
  if (!seconds || seconds <= 0) return '—';
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins === 0) return `${secs}s`;
  return `${mins}m${String(secs).padStart(2, '0')}s`;
}

export interface GeneratedHourlyImage {
  buffer: Buffer;
  width: number;
  height: number;
  jpegThumbnail: string; // base64 JPEG for WhatsApp bubble aspect ratio
}

/**
 * Generates a crisp 2x Retina PNG of ONLY the mobile "OPERAÇÃO HORA A HORA" card
 * using 100% portable WebAssembly (@resvg/resvg-wasm) + embedded Inter font.
 * Zero native .node addons — works identically inside standalone Windows .exe and macOS binaries.
 */
export async function generateHourlyCardPng(
  hourlyData: SiscomHourlyItem[]
): Promise<GeneratedHourlyImage> {
  const interFont = await ensureWasmInitialized();

  const rows = hourlyData.filter(
    (it) =>
      getHourlyTransf(it) > 0 ||
      it.contasAbertas > 0 ||
      (it.abandonos || 0) > 0 ||
      (it.tempoMedioPausa || 0) > 0
  );
  const displayRows = rows.length > 0 ? rows : hourlyData;

  const totalTransferencias = displayRows.reduce((acc, it) => acc + getHourlyTransf(it), 0);
  const totalContas = displayRows.reduce((acc, it) => acc + (it.contasAbertas || 0), 0);
  const totalAbandonos = displayRows.reduce((acc, it) => acc + (it.abandonos || 0), 0);
  const avgConversao = totalTransferencias > 0 ? (totalContas / totalTransferencias) * 100 : 0;
  const avgAbandonos = totalTransferencias > 0 ? (totalAbandonos / totalTransferencias) * 100 : 0;
  const pauseValues = displayRows
    .map((it) => it.tempoMedioPausa || 0)
    .filter((v) => v > 0);
  const avgPausaSec =
    pauseValues.length > 0
      ? Math.round(pauseValues.reduce((a, b) => a + b, 0) / pauseValues.length)
      : 0;
  const pauseHighlightThreshold = pauseValues.length > 1 ? avgPausaSec : 1200;

  const outerPad = 12;
  const innerW = 596;
  const width = innerW + outerPad * 2;

  const titleH = 38;
  const headerH = 28;
  const rowH = 30;
  const totaisH = 34;
  const bottomPad = 6;
  const boxH = titleH + headerH + displayRows.length * rowH + totaisH + bottomPad;
  const height = boxH + outerPad * 2;

  const boxX = outerPad;
  const boxY = outerPad;
  const col1X = boxX + 18;
  const col2Center = boxX + 106;
  const col3Center = boxX + 188;
  const col4Center = boxX + 272;
  const col5Center = boxX + 356;
  const col6Center = boxX + 440;
  const col7Center = boxX + 536;
  const rightEdge = boxX + innerW - 18;

  const headerTop = boxY + titleH;
  const headerMid = headerTop + headerH / 2 + 3.5;

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
  );
  // Outer background
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#080808"/>`);
  // Inner card container
  parts.push(
    `<rect x="${boxX}" y="${boxY}" width="${innerW}" height="${boxH}" rx="14" ry="14" fill="#101010" stroke="#222222" stroke-width="1"/>`
  );
  // Card title
  parts.push(
    `<text x="${boxX + 18}" y="${boxY + 25}" fill="#E5E5E5" font-family="Inter" font-size="12" font-weight="800">OPERAÇÃO HORA A HORA</text>`
  );
  // Divider under title
  parts.push(
    `<line x1="${boxX + 18}" y1="${boxY + titleH}" x2="${rightEdge}" y2="${boxY + titleH}" stroke="#1E1E1E" stroke-width="1"/>`
  );

  // Column headers
  parts.push(
    `<g font-family="Inter" font-size="10" font-weight="700" fill="#737373">` +
      `<text x="${col1X}" y="${headerMid}" text-anchor="start">HORÁRIO</text>` +
      `<text x="${col2Center}" y="${headerMid}" text-anchor="middle">TRANSF.</text>` +
      `<text x="${col3Center}" y="${headerMid}" text-anchor="middle">CONTAS</text>` +
      `<text x="${col4Center}" y="${headerMid}" text-anchor="middle">% CONV.</text>` +
      `<text x="${col5Center}" y="${headerMid}" text-anchor="middle">ABAND.</text>` +
      `<text x="${col6Center}" y="${headerMid}" text-anchor="middle">% ABAND.</text>` +
      `<text x="${col7Center}" y="${headerMid}" text-anchor="middle">PAUSA</text>` +
      `</g>`
  );

  let curRowTop = headerTop + headerH;
  parts.push(
    `<line x1="${col1X}" y1="${curRowTop}" x2="${rightEdge}" y2="${curRowTop}" stroke="#282828" stroke-width="1"/>`
  );

  for (const item of displayRows) {
    const rowMidY = curRowTop + rowH / 2;
    const textY = rowMidY + 4.5;
    const transf = getHourlyTransf(item);
    const hourStr = escapeXml(formatHourDisplay(item.hourLabel, item.hourIndex));
    const transfStr = escapeXml(transf.toLocaleString('pt-BR'));
    const contasStr = escapeXml(item.contasAbertas.toLocaleString('pt-BR'));
    const contasColor = item.contasAbertas > 0 ? '#26D09B' : '#737373';

    const conv = transf > 0 ? (item.contasAbertas / transf) * 100 : 0;
    const convText = `${conv.toFixed(1).replace('.', ',')}%`;
    const convHighlight = conv >= (avgConversao || 10) && conv > 0;
    const convColor = convHighlight ? '#26D09B' : conv > 0 ? '#E2E8F0' : '#737373';
    const convPillW = Math.max(46, convText.length * 8 + 14);

    const abCount = item.abandonos || 0;
    const abStr = escapeXml(abCount.toLocaleString('pt-BR'));
    const abColor = abCount > 0 ? '#FB7185' : '#737373';

    const aband = transf > 0 ? (abCount / transf) * 100 : 0;
    const abandText = `${aband.toFixed(1).replace('.', ',')}%`;
    const abandColor = aband > 0 ? '#FB7185' : '#737373';
    const abandPillW = Math.max(46, abandText.length * 8 + 14);

    const pausaSec = item.tempoMedioPausa || 0;
    const pausaStr = escapeXml(formatPauseDuration(pausaSec));
    const pausaHighlight = pausaSec > 0 && pausaSec >= pauseHighlightThreshold;
    const pausaColor = pausaHighlight ? '#FBBF24' : pausaSec > 0 ? '#E2E8F0' : '#737373';
    const pausaPillW = Math.max(58, pausaStr.length * 7.8 + 14);

    parts.push(
      `<text x="${col1X}" y="${textY}" fill="#E5E5E5" font-family="Inter" font-size="13" font-weight="700" text-anchor="start">${hourStr}</text>`
    );
    parts.push(
      `<text x="${col2Center}" y="${textY}" fill="#FFFFFF" font-family="Inter" font-size="13" font-weight="700" text-anchor="middle">${transfStr}</text>`
    );
    parts.push(
      `<text x="${col3Center}" y="${textY}" fill="${contasColor}" font-family="Inter" font-size="13" font-weight="800" text-anchor="middle">${contasStr}</text>`
    );

    if (convHighlight) {
      parts.push(
        `<rect x="${col4Center - convPillW / 2}" y="${rowMidY - 10}" width="${convPillW}" height="20" rx="5" ry="5" fill="#26D09B" fill-opacity="0.15"/>`
      );
    }
    parts.push(
      `<text x="${col4Center}" y="${rowMidY + 4}" fill="${convColor}" font-family="Inter" font-size="12" font-weight="800" text-anchor="middle">${escapeXml(convText)}</text>`
    );

    parts.push(
      `<text x="${col5Center}" y="${textY}" fill="${abColor}" font-family="Inter" font-size="13" font-weight="800" text-anchor="middle">${abStr}</text>`
    );

    if (aband > 0) {
      parts.push(
        `<rect x="${col6Center - abandPillW / 2}" y="${rowMidY - 10}" width="${abandPillW}" height="20" rx="5" ry="5" fill="#F43F5E" fill-opacity="0.15"/>`
      );
    }
    parts.push(
      `<text x="${col6Center}" y="${rowMidY + 4}" fill="${abandColor}" font-family="Inter" font-size="12" font-weight="800" text-anchor="middle">${escapeXml(abandText)}</text>`
    );

    if (pausaHighlight) {
      parts.push(
        `<rect x="${col7Center - pausaPillW / 2}" y="${rowMidY - 10}" width="${pausaPillW}" height="20" rx="5" ry="5" fill="#F59E0B" fill-opacity="0.18"/>`
      );
    }
    parts.push(
      `<text x="${col7Center}" y="${rowMidY + 4}" fill="${pausaColor}" font-family="Inter" font-size="12" font-weight="800" text-anchor="middle">${pausaStr}</text>`
    );

    curRowTop += rowH;
    parts.push(
      `<line x1="${col1X}" y1="${curRowTop}" x2="${rightEdge}" y2="${curRowTop}" stroke="#242424" stroke-width="1"/>`
    );
  }

  // Totals row
  const totaisY = curRowTop + totaisH / 2 + 4.5;
  parts.push(
    `<line x1="${col1X}" y1="${curRowTop}" x2="${rightEdge}" y2="${curRowTop}" stroke="#2A2A2A" stroke-width="1.5"/>`
  );
  parts.push(
    `<text x="${col1X}" y="${totaisY - 0.5}" fill="#A3A3A3" font-family="Inter" font-size="11" font-weight="800" text-anchor="start">TOTAIS</text>`
  );
  parts.push(
    `<text x="${col2Center}" y="${totaisY}" fill="#FFFFFF" font-family="Inter" font-size="13" font-weight="800" text-anchor="middle">${escapeXml(totalTransferencias.toLocaleString('pt-BR'))}</text>`
  );
  parts.push(
    `<text x="${col3Center}" y="${totaisY}" fill="#26D09B" font-family="Inter" font-size="13" font-weight="800" text-anchor="middle">${escapeXml(totalContas.toLocaleString('pt-BR'))}</text>`
  );
  parts.push(
    `<text x="${col4Center}" y="${totaisY}" fill="#FFFFFF" font-family="Inter" font-size="13" font-weight="800" text-anchor="middle">${escapeXml(`${avgConversao.toFixed(1).replace('.', ',')}%`)}</text>`
  );
  parts.push(
    `<text x="${col5Center}" y="${totaisY}" fill="#FB7185" font-family="Inter" font-size="13" font-weight="800" text-anchor="middle">${escapeXml(totalAbandonos.toLocaleString('pt-BR'))}</text>`
  );
  parts.push(
    `<text x="${col6Center}" y="${totaisY}" fill="#FFFFFF" font-family="Inter" font-size="13" font-weight="800" text-anchor="middle">${escapeXml(`${avgAbandonos.toFixed(1).replace('.', ',')}%`)}</text>`
  );
  parts.push(
    `<text x="${col7Center}" y="${totaisY}" fill="${avgPausaSec > 0 ? '#FFFFFF' : '#737373'}" font-family="Inter" font-size="12" font-weight="800" text-anchor="middle">${escapeXml(formatPauseDuration(avgPausaSec))}</text>`
  );
  parts.push(`</svg>`);

  const svg = parts.join('');
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'zoom', value: 2 },
    font: {
      fontBuffers: [interFont],
      defaultFontFamily: 'Inter',
      loadSystemFonts: false,
    },
  });

  const rendered = resvg.render();
  const pngBuffer = Buffer.from(rendered.asPng());
  const pixelWidth = rendered.width;
  const pixelHeight = rendered.height;

  // Generate lightweight proportional JPEG thumbnail (240px wide) in pure JS
  const thumbResvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 240 },
    font: {
      fontBuffers: [interFont],
      defaultFontFamily: 'Inter',
      loadSystemFonts: false,
    },
  });
  const thumbRendered = thumbResvg.render();
  const encodedJpeg = jpeg.encode(
    {
      data: Buffer.from(thumbRendered.pixels),
      width: thumbRendered.width,
      height: thumbRendered.height,
    },
    65
  );

  return {
    buffer: pngBuffer,
    width: pixelWidth,
    height: pixelHeight,
    jpegThumbnail: Buffer.from(encodedJpeg.data).toString('base64'),
  };
}
