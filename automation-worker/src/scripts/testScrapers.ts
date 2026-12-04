import { fetchSinergytechTransfers } from '../scrapers/sinergytechScraper.js';
import { fetchLemitvoxAbandoned } from '../scrapers/lemitvoxScraper.js';

console.log('Testando coletores Sinergytech + Lemitvox em paralelo...\n');

const [sinergy, lemitvox] = await Promise.all([
  fetchSinergytechTransfers(),
  fetchLemitvoxAbandoned(),
]);

console.log(`[Sinergytech - ${sinergy.officeName}] Transferências (Boletos) por hora:`);
console.table(sinergy.byHour);

console.log(`\n[Lemitvox - ${lemitvox.campaignName} #${lemitvox.campaignId}] Chamadas Abandonadas por hora:`);
console.table(lemitvox.byHour);
