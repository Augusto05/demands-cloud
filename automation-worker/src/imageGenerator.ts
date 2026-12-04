import { createCanvas } from '@napi-rs/canvas';
import type { SiscomHourlyItem } from './supabase.js';

function getHourlyTransf(item: SiscomHourlyItem): number {
  return item.transferencias ?? item.leadsIndicados ?? 0;
}

function formatHourDisplay(hourLabel: string, hourIndex: number): string {
  const m = hourLabel.match(/(\d{1,2})/);
  if (m) return `${Number(m[1])}h`;
  return `${hourIndex}h`;
}

export interface GeneratedHourlyImage {
  buffer: Buffer;
  width: number;
  height: number;
  jpegThumbnail: string; // base64 JPEG for WhatsApp bubble aspect ratio
}

/**
 * Generates a crisp 2x Retina PNG of ONLY the mobile "OPERAÇÃO HORA A HORA" card,
 * matching SiscomDashboardView.tsx pixel-for-pixel, along with exact dimensions and
 * a base64 JPEG thumbnail so WhatsApp renders the full landscape bubble without cropping.
 */
export function generateHourlyCardPng(hourlyData: SiscomHourlyItem[]): GeneratedHourlyImage {
  // Filter rows that have any activity (or keep all up to the latest populated hour)
  const rows = hourlyData.filter(
    (it) => getHourlyTransf(it) > 0 || it.contasAbertas > 0 || (it.abandonos || 0) > 0
  );
  const displayRows = rows.length > 0 ? rows : hourlyData;

  const totalTransferencias = displayRows.reduce((acc, it) => acc + getHourlyTransf(it), 0);
  const totalContas = displayRows.reduce((acc, it) => acc + (it.contasAbertas || 0), 0);
  const totalAbandonos = displayRows.reduce((acc, it) => acc + (it.abandonos || 0), 0);
  const avgConversao = totalTransferencias > 0 ? (totalContas / totalTransferencias) * 100 : 0;
  const avgAbandonos = totalTransferencias > 0 ? (totalAbandonos / totalTransferencias) * 100 : 0;

  const scale = 2;
  const outerPad = 12;
  const innerW = 516;
  const width = innerW + outerPad * 2;

  const titleH = 38;
  const headerH = 28;
  const rowH = 30;
  const totaisH = 34;
  const bottomPad = 6;
  const boxH = titleH + headerH + displayRows.length * rowH + totaisH + bottomPad;
  const height = boxH + outerPad * 2;

  const canvas = createCanvas(width * scale, height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  const roundRect = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };

  // Outer background
  ctx.fillStyle = '#080808';
  ctx.fillRect(0, 0, width, height);

  // Inner card container
  const boxX = outerPad;
  const boxY = outerPad;
  roundRect(boxX, boxY, innerW, boxH, 14);
  ctx.fillStyle = '#101010';
  ctx.fill();
  ctx.strokeStyle = '#222222';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Title: OPERAÇÃO HORA A HORA
  ctx.fillStyle = '#E5E5E5';
  ctx.font = '800 12px -apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('OPERAÇÃO HORA A HORA', boxX + 18, boxY + 25);

  // Divider under title
  ctx.strokeStyle = '#1E1E1E';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(boxX + 18, boxY + titleH);
  ctx.lineTo(boxX + innerW - 18, boxY + titleH);
  ctx.stroke();

  // 6 Columns coordinates (identical to mobile canvas in SiscomDashboardView.tsx)
  const col1X = boxX + 18;
  const col2Center = boxX + 108;
  const col3Center = boxX + 200;
  const col4Center = boxX + 292;
  const col5Center = boxX + 384;
  const col6Center = boxX + 476;
  const rightEdge = boxX + innerW - 18;

  const headerTop = boxY + titleH;
  const headerMid = headerTop + headerH / 2;

  ctx.textBaseline = 'middle';
  ctx.font = '700 10px -apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif';
  ctx.fillStyle = '#737373';
  ctx.textAlign = 'left';
  ctx.fillText('HORÁRIO', col1X, headerMid);
  ctx.textAlign = 'center';
  ctx.fillText('TRANSF.', col2Center, headerMid);
  ctx.fillText('CONTAS', col3Center, headerMid);
  ctx.fillText('% CONV.', col4Center, headerMid);
  ctx.fillText('ABAND.', col5Center, headerMid);
  ctx.fillText('% ABAND.', col6Center, headerMid);

  let curRowTop = headerTop + headerH;
  ctx.strokeStyle = '#282828';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(col1X, curRowTop);
  ctx.lineTo(rightEdge, curRowTop);
  ctx.stroke();

  for (const item of displayRows) {
    const rowMid = curRowTop + rowH / 2;
    const transf = getHourlyTransf(item);

    // Hour label
    ctx.font = '700 13px -apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif';
    ctx.fillStyle = '#E5E5E5';
    ctx.textAlign = 'left';
    ctx.fillText(formatHourDisplay(item.hourLabel, item.hourIndex), col1X, rowMid);

    // Transf
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.fillText(transf.toLocaleString('pt-BR'), col2Center, rowMid);

    // Contas
    ctx.font = '800 13px -apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif';
    ctx.fillStyle = item.contasAbertas > 0 ? '#26D09B' : '#737373';
    ctx.textAlign = 'center';
    ctx.fillText(item.contasAbertas.toLocaleString('pt-BR'), col3Center, rowMid);

    // % Conv pill
    const conv = transf > 0 ? (item.contasAbertas / transf) * 100 : 0;
    const convText = `${conv.toFixed(1).replace('.', ',')}%`;
    ctx.font = '800 12px -apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif';
    const tw = ctx.measureText(convText).width;
    const pillW = tw + 12;
    const pillH = 20;
    if (conv >= (avgConversao || 10) && conv > 0) {
      roundRect(col4Center - pillW / 2, rowMid - pillH / 2, pillW, pillH, 5);
      ctx.fillStyle = 'rgba(38, 208, 155, 0.15)';
      ctx.fill();
      ctx.fillStyle = '#26D09B';
    } else {
      ctx.fillStyle = conv > 0 ? '#E2E8F0' : '#737373';
    }
    ctx.textAlign = 'center';
    ctx.fillText(convText, col4Center, rowMid);

    // Abandonos
    const abCount = item.abandonos || 0;
    ctx.font = '800 13px -apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif';
    ctx.fillStyle = abCount > 0 ? '#FB7185' : '#737373';
    ctx.textAlign = 'center';
    ctx.fillText(abCount.toLocaleString('pt-BR'), col5Center, rowMid);

    // % Aband pill
    const aband = transf > 0 ? (abCount / transf) * 100 : 0;
    const abandText = `${aband.toFixed(1).replace('.', ',')}%`;
    ctx.font = '800 12px -apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif';
    const atw = ctx.measureText(abandText).width;
    const apillW = atw + 12;
    const apillH = 20;
    if (aband > 0) {
      roundRect(col6Center - apillW / 2, rowMid - apillH / 2, apillW, apillH, 5);
      ctx.fillStyle = 'rgba(244, 63, 94, 0.15)';
      ctx.fill();
      ctx.fillStyle = '#FB7185';
    } else {
      ctx.fillStyle = '#737373';
    }
    ctx.textAlign = 'center';
    ctx.fillText(abandText, col6Center, rowMid);

    curRowTop += rowH;
    ctx.strokeStyle = '#242424';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(col1X, curRowTop);
    ctx.lineTo(rightEdge, curRowTop);
    ctx.stroke();
  }

  // Totals row
  const totaisMid = curRowTop + totaisH / 2;
  ctx.strokeStyle = '#2A2A2A';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(col1X, curRowTop);
  ctx.lineTo(rightEdge, curRowTop);
  ctx.stroke();

  ctx.font = '800 11px -apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif';
  ctx.fillStyle = '#A3A3A3';
  ctx.textAlign = 'left';
  ctx.fillText('TOTAIS', col1X, totaisMid);

  ctx.font = '800 13px -apple-system, BlinkMacSystemFont, Inter, Arial, sans-serif';
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.fillText(totalTransferencias.toLocaleString('pt-BR'), col2Center, totaisMid);

  ctx.fillStyle = '#26D09B';
  ctx.fillText(totalContas.toLocaleString('pt-BR'), col3Center, totaisMid);

  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(`${avgConversao.toFixed(1).replace('.', ',')}%`, col4Center, totaisMid);

  ctx.fillStyle = '#FB7185';
  ctx.fillText(totalAbandonos.toLocaleString('pt-BR'), col5Center, totaisMid);

  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(`${avgAbandonos.toFixed(1).replace('.', ',')}%`, col6Center, totaisMid);

  const pixelWidth = width * scale;
  const pixelHeight = height * scale;
  const buffer = canvas.toBuffer('image/png');

  // Generate lightweight proportional JPEG thumbnail (240px wide) for WhatsApp preview
  const thumbW = 240;
  const thumbH = Math.max(40, Math.round((pixelHeight / pixelWidth) * thumbW));
  const thumbCanvas = createCanvas(thumbW, thumbH);
  const tctx = thumbCanvas.getContext('2d');
  tctx.drawImage(canvas, 0, 0, thumbW, thumbH);
  const jpegThumbnail = thumbCanvas.toBuffer('image/jpeg', 65).toString('base64');

  return {
    buffer,
    width: pixelWidth,
    height: pixelHeight,
    jpegThumbnail,
  };
}
