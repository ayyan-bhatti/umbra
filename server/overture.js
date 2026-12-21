// Buildings and businesses from Overture Maps, for places OpenStreetMap has barely drawn. Buildings include footprints
// that Google and Microsoft traced from satellite images: central Faisalabad goes from 6 buildings to 10,000.
import { PMTiles } from 'pmtiles';

const CATALOG = 'https://stac.overturemaps.org/catalog.json';
const TILES = 'https://overturemaps-extras-us-west-2.s3.amazonaws.com/tiles';
const REFRESH = 12 * 3600_000; // only the last two monthly releases stay online, so look up the current one
let archives, checked = 0;

function latest() {
  if (!archives || Date.now() - checked > REFRESH) {
    checked = Date.now();
    archives = fetch(CATALOG, { signal: AbortSignal.timeout(10000) }).then(async (r) => {
      const release = r.ok && (await r.json()).latest;
      if (!/^\d{4}-\d{2}-\d{2}\.\d+$/.test(release)) throw new Error('no Overture release found');
      return Object.fromEntries(['buildings', 'places'].map((t) => [t, new PMTiles(`${TILES}/${release}/${t}.pmtiles`)]));
    });
    archives.catch(() => { archives = null; });
  }
  return archives;
}

/** One zoom 14 vector tile of 'buildings' or 'places', or an empty buffer where there are none. */
export async function overtureTile(theme, z, x, y) {
  const found = await (await latest())[theme].getZxy(z, x, y, AbortSignal.timeout(35000));
  return found ? Buffer.from(found.data) : Buffer.alloc(0);
}
