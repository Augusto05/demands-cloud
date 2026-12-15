import { fetchSinergytechTransfers } from '../scrapers/sinergytechScraper.js';
import { fetchLemitvoxAbandoned } from '../scrapers/lemitvoxScraper.js';

console.log('Testando coletores Sinergytech + Lemitvox em paralelo...\n');

const [sinergy, lemitvox] = await Promise.all([
  fetchSinergytechTransfers(),
  fetchLemitvoxAbandoned(undefined, { targetHours: [8, 9, 10, 11, 12] }),
]);

console.log(`[Sinergytech - ${sinergy.officeName}] Transferências (Boletos) por hora:`);
console.table(sinergy.byHour);

console.log(`\n[Lemitvox - ${lemitvox.campaignName} #${lemitvox.campaignId}] Chamadas Abandonadas por hora:`);
console.table(lemitvox.byHour);

console.log(`\n[Lemitvox - ${lemitvox.campaignName} #${lemitvox.campaignId}] Tempo Médio de Pausa por hora (segundos):`);
console.table(lemitvox.pauseAvgSecByHour);
