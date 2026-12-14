// Source discovery belongs to the acquisition library, never to the GRIB converter.
const base = 'https://meteofrance-pnt.s3.rbx.io.cloud.ovh.net/';
const decode = s => s.replace(/&(?:amp|lt|gt|quot|apos);/g, v => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" }[v]));
function tag(xml, name) { return decode(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml)?.[1] ?? ''); }
function parseListing(xml) {
  if (!xml.includes('<ListBucketResult')) throw new Error('Invalid Météo-France S3 catalogue');
  const files = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(match => {
    const key = tag(match[1], 'Key'), bytes = Number(tag(match[1], 'Size'));
    if (!key || !Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('Invalid catalogue object');
    return { key, bytes, etag: tag(match[1], 'ETag').replaceAll('"', '') };
  });
  const token = tag(xml, 'NextContinuationToken');
  if (tag(xml, 'IsTruncated') === 'true' && !token) throw new Error('Truncated catalogue without continuation token');
  return { files, token };
}
// AROME outre-mer : même famille `arome-om`, grille 0,025°, horaire jusqu'à +48 h, un run toutes
// les 6 h ; seuls le dossier de région et les dimensions [ny, nx] changent (relevées dans les GRIB).
const OVERSEAS = {
  arome_indian_ocean: { region: 'INDIEN', dimensions: [899, 1395] },
  arome_new_caledonia: { region: 'NCALED', dimensions: [491, 521] },
  arome_polynesia: { region: 'POLYN', dimensions: [507, 521] }
};
function sourceLayout(config) {
  if (!['arome_france', 'arome_france_hd', 'arpege_europe'].includes(config.domain) && !OVERSEAS[config.domain]) throw new Error('Unsupported Météo-France domain');
  if (!Array.isArray(config.packages) || !config.packages.length || new Set(config.packages).size !== config.packages.length || config.packages.some(p => !/^(SP[1-3]|HP[1-3]|IP[1-5])$/.test(p))) throw new Error('Invalid GRIB package selection');
  const overseas = OVERSEAS[config.domain];
  const maximum = overseas ? 48 : config.domain === 'arpege_europe' ? 102 : 51;
  if (!Number.isInteger(config.maxForecastHour) || config.maxForecastHour < 0 || config.maxForecastHour > maximum) throw new Error('Invalid forecast horizon');
  const hourly = overseas || config.domain === 'arome_france_hd';
  const family = overseas ? 'arome-om' : config.domain === 'arpege_europe' ? 'arpege' : 'arome';
  const grid = overseas ? `${overseas.region}/0025` : hourly ? '001' : family === 'arome' ? '0025' : '01';
  const spans = hourly ? Array.from({ length: config.maxForecastHour + 1 }, (_, h) => `${String(h).padStart(overseas ? 3 : 2, '0')}H`) : family === 'arome' ? ['00H06H', '07H12H', '13H18H', '19H24H', '25H30H', '31H36H', '37H42H', '43H48H', '49H51H'] : ['000H012H', '013H024H', '025H036H', '037H048H', '049H060H', '061H072H', '073H084H', '085H096H', '097H102H'];
  const dimensions = overseas ? overseas.dimensions : config.domain === 'arome_france_hd' ? [1791, 2801] : config.domain === 'arome_france' ? [717, 1121] : [521, 741];
  return { dimensions, family, grid, fileFamily: overseas ? `arome-om-${overseas.region}` : family, fileGrid: overseas ? '0025' : grid, spans: spans.filter(s => parseInt(s, 10) <= config.maxForecastHour), cadence: family === 'arome' ? 3 : 6 };
}
// Run visé = le plus récent passé de `publicationLagHours` ; s'il n'est pas complet, on se rabat sur
// le plus récent des deux runs précédents qui l'est : Météo-France publie parfois au-delà de +6 h
// (18Z du 13/12/2026 complet à +6,00 h), et sans ce repli le run était sauté quand le suivant devenait
// la cible. Un run déjà publié ou plus ancien que le dernier publié est écarté par l'appelant.
async function discoverRun(config, now = Date.now(), fetcher = fetch) {
  const layout = sourceLayout(config), lag = config.publicationLagHours ?? 3;
  if (!Number.isFinite(lag) || lag < 0 || lag > 24) throw new Error('Invalid publication lag');
  if (config.referenceTime) return planRun(config, layout, config.referenceTime, fetcher);
  const hour = 3600000, cadence = layout.cadence * hour;
  const target = Math.floor((now - lag * hour) / cadence) * cadence;
  const runAt = k => new Date(target - k * cadence).toISOString().replace('.000Z', 'Z');
  const latest = await planRun(config, layout, runAt(0), fetcher);
  if (!latest.missing.length) return latest;
  for (let k = 1; k <= 2; k++) {
    const plan = await planRun(config, layout, runAt(k), fetcher);
    if (!plan.missing.length && plan.files.length) return plan;
  }
  return latest;
}
async function planRun(config, layout, referenceTime, fetcher) {
  const hour = 3600000;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/.test(referenceTime) || !Number.isFinite(Date.parse(referenceTime)) || new Date(referenceTime).toISOString().replace('.000Z', 'Z') !== referenceTime) throw new Error('Invalid run reference time');
  const prefix = `pnt/${referenceTime}/${layout.family}/${layout.grid}/`, root = new URL(config.baseUrl ?? base);
  if (!['http:', 'https:'].includes(root.protocol)) throw new Error('HTTP(S) source required');
  const objects = new Map(), seen = new Set(); let token = '';
  do {
    const url = new URL(root); url.search = new URLSearchParams({ 'list-type': '2', prefix, 'max-keys': '1000', ...(token ? { 'continuation-token': token } : {}) }).toString();
    const response = await fetcher(url, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`Météo-France catalogue HTTP ${response.status}`);
    const listing = parseListing(await response.text());
    for (const file of listing.files) if (file.key.startsWith(prefix)) objects.set(file.key, file);
    token = listing.token;
    if (token && seen.has(token)) throw new Error('Repeated catalogue pagination token');
    seen.add(token);
  } while (token);
  const files = [], missing = [];
  for (const span of layout.spans) for (const pkg of config.packages) {
    // Paquets absents à +0 sur toutes les zones outre-mer (champs cumulés ou de tendance).
    if (layout.fileFamily.startsWith('arome-om-') && span === '000H' && ['HP3', 'IP4'].includes(pkg)) continue;
    const name = `${layout.fileFamily}__${layout.fileGrid}__${pkg}__${span}__${referenceTime}.grib2`, key = `${prefix}${pkg}/${name}`;
    const object = objects.get(key);
    if (!object) missing.push(name); else files.push({ name, url: new URL(key, root).toString(), bytes: object.bytes, etag: object.etag });
  }
  return { referenceTime, files, missing, validTimes: Array.from({ length: config.maxForecastHour + 1 }, (_, h) => new Date(Date.parse(referenceTime) + h * hour).toISOString().replace('.000Z', 'Z')) };
}
module.exports = { discover: discoverRun, discoverRun, sourceLayout, parseListing };
