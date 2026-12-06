import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const PLUGINS_DIR = path.join(DATA_DIR, 'plugins');
export const NUVIO_DIR = path.join(DATA_DIR, 'nuvio');
export const PROFILES_DIR = path.join(DATA_DIR, 'profiles');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

export const PREINSTALLED_ADDONS = [
  {
    id: 'com.linvo.cinemeta',
    name: 'Cinemeta',
    version: '3.0.14',
    description: 'Official movie & series metadata (built-in fallback)',
    manifestUrl: 'https://v3-cinemeta.strem.io/manifest.json',
    enabled: true,
    builtIn: true,
    types: ['movie', 'series'],
    idPrefixes: ['tt'],
    resources: [
      { name: 'catalog', types: ['movie', 'series'] },
      { name: 'meta', types: ['movie', 'series'] },
    ],
    catalogs: [
      { type: 'movie', id: 'top', name: 'Popular Movies' },
      { type: 'series', id: 'top', name: 'Popular Series' },
    ],
  },
  {
    id: 'com.stremio.torrentio.addon',
    name: 'Torrentio',
    version: '0.0.15',
    description: 'Multi-source movie, series & anime index',
    manifestUrl: 'https://torrentio.strem.fun/manifest.json',
    enabled: true,
    types: ['movie', 'series', 'anime'],
    resources: ['stream'],
    catalogs: [],
  },
  {
    id: 'com.mediafusion.elfhosted',
    name: 'MediaFusion | ElfHosted',
    version: '4.3.0',
    description: 'Multi-language movie, TV, and anime catalog & stream provider',
    manifestUrl: 'https://mediafusion.elfhosted.com/manifest.json',
    enabled: true,
    types: ['movie', 'series', 'anime'],
    resources: ['catalog', 'meta', 'stream'],
    catalogs: [],
  },
  {
    id: 'com.comet.elfhosted',
    name: 'Comet | ElfHosted',
    version: '2.0.0',
    description: 'Fast Stremio movie & series metadata/stream resolver',
    manifestUrl: 'https://comet.elfhosted.com/manifest.json',
    enabled: true,
    types: ['movie', 'series'],
    resources: ['stream'],
    catalogs: [],
  },
  {
    id: 'com.stremio.jackettio.elfhosted',
    name: 'Jackettio | ElfHosted',
    version: '1.0.0',
    description: 'Community Jackett Stremio movie & TV resolver',
    manifestUrl: 'https://jackettio.elfhosted.com/manifest.json',
    enabled: true,
    types: ['movie', 'series'],
    resources: ['stream'],
    catalogs: [],
  },
  {
    id: 'org.stremio.opensubtitlesv3',
    name: 'OpenSubtitles v3',
    version: '1.0.0',
    description: 'Official Stremio OpenSubtitles v3 subtitle provider (no API key required)',
    manifestUrl: 'https://opensubtitles-v3.strem.io/manifest.json',
    enabled: true,
    types: ['movie', 'series'],
    resources: ['subtitles'],
    catalogs: [],
  },
  {
    id: 'org.stremio.watchhub',
    name: 'WatchHub',
    version: '1.0.0',
    description: 'Official streaming platform link lookup across movies & series',
    manifestUrl: 'https://watchhub.strem.io/manifest.json',
    enabled: true,
    types: ['movie', 'series'],
    resources: ['stream'],
    catalogs: [],
  },
  {
    id: 'community.PMW',
    name: 'PMW Stream Archive',
    version: '1.0.0',
    description: 'Community stream archive catalog, metadata, and stream provider',
    manifestUrl: 'https://d0d76533837f-pmw-archive-stremio-addon.baby-beamup.club/manifest.json',
    enabled: true,
    types: ['movie', 'series'],
    resources: ['catalog', 'stream', 'meta'],
    catalogs: [{ type: 'movie', id: 'top', name: 'PMW Archive' }],
  },
  {
    id: 'org.stremio.tmdbcollections',
    name: 'TMDB Collections',
    version: '1.0.0',
    description: 'Movie franchise collections catalog & metadata',
    manifestUrl: 'https://61ab9c85a149-tmdb-collections.baby-beamup.club/manifest.json',
    enabled: true,
    types: ['movie', 'collections'],
    resources: ['catalog', 'meta', 'stream'],
    catalogs: [],
  },
  {
    id: 'tmdb-addon',
    name: 'The Movie Database Addon',
    version: '1.0.0',
    description: 'TMDB catalogs and rich movie/series metadata',
    manifestUrl: 'https://94c8cb9f702d-tmdb-addon.baby-beamup.club/manifest.json',
    enabled: true,
    types: ['movie', 'series'],
    resources: ['catalog', 'meta'],
    catalogs: [
      { type: 'movie', id: 'tmdb.top', name: 'TMDB Popular Movies' },
      { type: 'series', id: 'tmdb.top', name: 'TMDB Popular Series' },
    ],
  },
  {
    id: 'pw.ers.netflix-catalog',
    name: 'Streaming Catalogs',
    version: '1.0.0',
    description: 'Top movies & shows across streaming platforms',
    manifestUrl: 'https://7a82163c306e-stremio-netflix-catalog-addon.baby-beamup.club/manifest.json',
    enabled: true,
    types: ['movie', 'series'],
    resources: ['catalog'],
    catalogs: [
      { type: 'movie', id: 'nfx', name: 'Netflix Movies' },
      { type: 'series', id: 'nfx', name: 'Netflix Series' },
    ],
  },
  {
    id: 'community.anime.kitsu',
    name: 'Anime Kitsu',
    version: '1.0.0',
    description: 'Anime catalog, episode metadata, and subtitles',
    manifestUrl: 'https://anime-kitsu.strem.fun/manifest.json',
    enabled: true,
    types: ['anime', 'series', 'movie'],
    resources: ['catalog', 'meta', 'subtitles'],
    catalogs: [{ type: 'anime', id: 'kitsu-anime-trending', name: 'Trending Anime' }],
  },
  {
    id: 'pw.ers.rottentomatoes',
    name: 'Rotten Tomatoes',
    version: '1.0.0',
    description: 'Certified Fresh & top box-office catalogs',
    manifestUrl: 'https://7a82163c306e-rottentomatoes.baby-beamup.club/manifest.json',
    enabled: true,
    types: ['movie', 'series'],
    resources: ['catalog'],
    catalogs: [],
  },
  {
    id: 'org.imdbcatalogs',
    name: 'IMDB Catalogs',
    version: '1.0.0',
    description: 'IMDb top-rated and trending catalogs',
    manifestUrl: 'https://1fe84bc728af-imdb-catalogs.baby-beamup.club/manifest.json',
    enabled: true,
    types: ['movie', 'series'],
    resources: ['catalog'],
    catalogs: [],
  },
  {
    id: 'community.subsync',
    name: 'SubSync',
    version: '1.0.0',
    description: 'Community synced subtitles',
    manifestUrl: 'https://aa70b04b669d-subsync.baby-beamup.club/manifest.json',
    enabled: true,
    types: ['movie', 'series'],
    resources: ['subtitles'],
    catalogs: [],
  },
  {
    id: 'org.stremio.rosettasubs',
    name: 'RosettaSubs',
    version: '1.0.0',
    description: 'Multi-language community subtitle provider',
    manifestUrl: 'https://rosettasubs.onrender.com/manifest.json',
    enabled: true,
    types: ['movie', 'series'],
    resources: ['subtitles'],
    catalogs: [],
  },
  {
    id: 'org.thesubtitledb.stremio',
    name: 'TheSubtitleDB',
    version: '1.0.0',
    description: 'Open subtitle database add-on',
    manifestUrl: 'https://api.thesubtitledb.org/integrations/stremio/manifest.json',
    enabled: true,
    types: ['movie', 'series'],
    resources: ['subtitles'],
    catalogs: [],
  },
];

export const CINEMETA_ADDON = PREINSTALLED_ADDONS[0];

export const DEMO_PLUGIN_MANIFEST = {
  packageName: 'dev.cinehole.showcase',
  name: 'CineHole Showcase',
  version: 2,
  repositoryId: 'LocalShowcase',
  sourceUrl: 'builtin://showcase',
  description: 'Built-in open cinema & adaptive HLS/MP4 showcase (Blender Foundation & Mux)',
  authors: ['CineHole'],
  languages: ['en'],
  categories: ['Movie', 'Series'],
  status: 1,
  enabled: true,
  builtIn: true,
};

export const ARCHIVE_PLUGIN_MANIFEST = {
  packageName: 'dev.cinehole.archive',
  name: 'Public Domain Cinema',
  version: 1,
  repositoryId: 'LocalShowcase',
  sourceUrl: 'builtin://archive',
  description: 'Classic public-domain feature films, sci-fi, and animation streamed live from Internet Archive',
  authors: ['CineHole'],
  languages: ['en'],
  categories: ['Movie'],
  status: 1,
  enabled: true,
  builtIn: true,
};

export const PREINSTALLED_SKY_REPOS = [
  'universe',
  'https://raw.githubusercontent.com/redowan99/Redowan-SkyStream/main/repo.json',
  'https://raw.githubusercontent.com/senkuboy0-cyber/kaleo-extensions/main/repo.json',
  'https://raw.githubusercontent.com/laichm1219-design/skystream-repo/main/repo.json',
  'https://raw.githubusercontent.com/ADMIN9526/skystream-dropdrive/main/repo.json',
];

export const PREINSTALLED_NUVIO_REPOS = [
  { name: "Yoru's Repo", url: 'https://raw.githubusercontent.com/yoruix/nuvio-providers/refs/heads/main/manifest.json' },
  { name: 'CB Provider Repo', url: 'https://raw.githubusercontent.com/SA7ANI/cb-providers/main/manifest.json' },
  { name: 'All-in-One-Nuvio', url: 'https://raw.githubusercontent.com/NuvioPlugin/All-in-One-Nuvio/refs/heads/main/manifest.json' },
  { name: "Spidey's Providers", url: 'https://raw.githubusercontent.com/Abinanthankv/NuvioRepo/refs/heads/master/manifest.json' },
  { name: "Gowaru's Repo", url: 'https://raw.githubusercontent.com/Gowaru/gowaru-nuvio-providers/main/manifest.json' },
  { name: 'NiakVIO', url: 'https://raw.githubusercontent.com/niakw/NiakVIO/main/manifest.json' },
  { name: 'Ivadz Nuvio Repo', url: 'https://raw.githubusercontent.com/Ivadzf/ivadz-nuvio-repo/main/manifest.json' },
  { name: 'Eclipsia (Ashishsri)', url: 'https://raw.githubusercontent.com/Ashishsri2018/nuvio-plugin/pages/manifest.json' },
  { name: 'Hans Mega', url: 'https://raw.githubusercontent.com/pnthancyb/hans-mega/main/manifest.json' },
  { name: 'TJ Nuvio Plugins', url: 'https://raw.githubusercontent.com/Skywave22/Plugins-TJ/main/manifest.json' },
  { name: 'KhooLy Nuvio', url: 'https://raw.githubusercontent.com/KhooLy/nuvio-providers/master/manifest.json' },
  { name: 'Direct Streams Providers', url: 'https://raw.githubusercontent.com/phuanh004/direct-streams-providers/main/manifest.json' },
  { name: 'Saimuel Nuvio Repo', url: 'https://raw.githubusercontent.com/saimuelbr/saimuel-nuvio-repo/main/manifest.json' },
  { name: 'Diegiwg Nuvio', url: 'https://raw.githubusercontent.com/Diegiwg/nuvio-repos/main/manifest.json' },
  { name: 'UK Nuvio Providers', url: 'https://raw.githubusercontent.com/andreygerrard777/nuvio-uk-providers/main/manifest.json' },
  { name: 'Nuvio 4KHDHub Movies', url: 'https://raw.githubusercontent.com/RealMezotic/nuvio-4khdhub-movies/main/manifest.json' },
  { name: 'Einthusan Nuvio', url: 'https://raw.githubusercontent.com/Maady012/nuvio-einthusan-plugin/main/manifest.json' },
  { name: 'Ali Nuvio Providers', url: 'https://raw.githubusercontent.com/ali8626/nuvio-providers/main/manifest.json' },
  { name: 'Dhimno SubIndo', url: 'https://raw.githubusercontent.com/Dhimno/nuvio-provider/main/manifest.json' },
  { name: 'BDIX Providers', url: 'https://raw.githubusercontent.com/azbashar/nuvio-bdix/main/manifest.json' },
  { name: 'Arabic Nuvio', url: 'https://raw.githubusercontent.com/SafaaSalam/Arabic-Nuvio/main/manifest.json' },
  { name: 'PT Nuvio Turkiye', url: 'https://raw.githubusercontent.com/ptmy53/nuvio-plugins/main/manifest.json' },
];

export const EXCLUDED_ADDON_IDS = new Set([
  'org.radios',
  'nl.leander.motorsport-hub',
  'org.vpn.iptest',
  'com.kepners.flashclock',
  'org.efnikolas.debridstatus',
  'org.stremio.doesTheDogDie',
  'org.stremio.wheresthejump',
  'a1337user.statusio.tv.compatible',
  'community.peario',
  'com.autogen.kyuchek',
  'org.stremio.deepdivecompanion',
  'org.pgssubtitle.localsubtitles',
]);

export const EXCLUDED_EXTENSION_PACKAGES = new Set([
  'dev.cinehole.nasa',
  'com.igris.repo.youtube',
  'com.igris.repo.playeztvliveevents',
  'com.igris.repo.playztv',
]);

export function isAllowedExtension(ext) {
  if (!ext || !ext.packageName) return false;
  if (EXCLUDED_EXTENSION_PACKAGES.has(ext.packageName)) return false;
  const cats = Array.isArray(ext.categories) ? ext.categories.map((c) => String(c).toLowerCase()) : [];
  if (cats.length > 0 && cats.every((c) => ['livetv', 'livestream', 'sports', 'youtube', 'radio'].includes(c))) {
    return false;
  }
  return true;
}

export function isAllowedAddon(addon) {
  if (!addon || !addon.id) return false;
  return !EXCLUDED_ADDON_IDS.has(addon.id);
}

export function isAllowedNuvioScraper(scraper) {
  const id = String(scraper?.id || '').trim();
  const url = String(scraper?.url || '');
  if (!id) return false;
  if (/^ms-/i.test(id)) return false;
  if (/^(vidsrc|hans-24)$/i.test(id)) return false;
  if (/--nuvio--/.test(url)) return false;
  return true;
}

export const DEMO_PLUGIN_SCRIPT = `(function() {
  var CATALOG = [
    {
      title: "Tears of Steel",
      url: "cinehole://showcase/tears-of-steel",
      posterUrl: "https://images.metahub.space/poster/medium/tt2285752/img",
      bannerUrl: "https://images.metahub.space/background/medium/tt2285752/img",
      type: "movie",
      year: 2012,
      score: 7.4,
      duration: 12,
      contentRating: "PG-13",
      tags: ["Sci-Fi", "Action", "Open Movie"],
      description: "In an apocalyptic future, a group of soldiers and scientists takes refuge in Amsterdam to stop a destructive robot uprising.",
      streams: [
        {
          url: "https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/.m3u8",
          source: "Unified HLS (Adaptive)",
          quality: "1080p"
        }
      ]
    },
    {
      title: "Big Buck Bunny",
      url: "cinehole://showcase/big-buck-bunny",
      posterUrl: "https://images.metahub.space/poster/medium/tt1254207/img",
      bannerUrl: "https://images.metahub.space/background/medium/tt1254207/img",
      type: "movie",
      year: 2008,
      score: 7.8,
      duration: 10,
      contentRating: "G",
      tags: ["Animation", "Comedy", "Open Movie"],
      description: "A large and lovable rabbit deals with three tiny bullies, led by a flying squirrel, who are determined to squelch his happiness.",
      streams: [
        {
          url: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
          source: "Mux HLS (Adaptive)",
          quality: "1080p"
        },
        {
          url: "https://media.w3.org/2010/05/bunny/trailer.mp4",
          source: "W3C Direct MP4",
          quality: "720p",
          headers: { "Referer": "https://media.w3.org/" }
        }
      ]
    },
    {
      title: "Sintel",
      url: "cinehole://showcase/sintel",
      posterUrl: "https://images.metahub.space/poster/medium/tt1727587/img",
      bannerUrl: "https://images.metahub.space/background/medium/tt1727587/img",
      type: "movie",
      year: 2010,
      score: 8.1,
      duration: 15,
      contentRating: "PG",
      tags: ["Animation", "Fantasy", "Adventure"],
      description: "A lonely young woman named Sintel searches the world for her lost baby dragon, Scales, uncovering a heartbreaking truth.",
      streams: [
        {
          url: "https://cdn.theoplayer.com/video/sintel/nosubs.m3u8",
          source: "THEO HLS (Proxied)",
          quality: "1080p",
          headers: { "Referer": "https://www.theoplayer.com/" }
        },
        {
          url: "https://archive.org/download/Sintel/sintel-2048-stereo_512kb.mp4",
          source: "Internet Archive MP4",
          quality: "720p",
          headers: { "Referer": "https://archive.org/" }
        }
      ]
    },
    {
      title: "Elephants Dream",
      url: "cinehole://showcase/elephants-dream",
      posterUrl: "https://images.metahub.space/poster/medium/tt0807840/img",
      bannerUrl: "https://images.metahub.space/background/medium/tt0807840/img",
      type: "movie",
      year: 2006,
      score: 7.0,
      duration: 11,
      contentRating: "PG",
      tags: ["Animation", "Surreal", "Sci-Fi"],
      description: "Two strange characters explore a capricious and seemingly infinite machine in the world's first open-source 3D animated short.",
      streams: [
        {
          url: "https://cdn.theoplayer.com/video/elephants-dream/playlist.m3u8",
          source: "THEO HLS (Proxied)",
          quality: "1080p",
          headers: { "Referer": "https://www.theoplayer.com/" }
        },
        {
          url: "https://archive.org/download/ElephantsDream/ed_1024_512kb.mp4",
          source: "Internet Archive MP4",
          quality: "720p",
          headers: { "Referer": "https://archive.org/" }
        }
      ]
    },
    {
      title: "Open Cinema Anthology",
      url: "cinehole://showcase/open-cinema-series",
      posterUrl: "https://images.metahub.space/poster/medium/tt2285752/img",
      bannerUrl: "https://images.metahub.space/background/medium/tt1727587/img",
      type: "series",
      year: 2024,
      score: 8.4,
      status: "completed",
      contentRating: "PG",
      tags: ["Anthology", "Open Source", "HLS"],
      description: "A curated multi-episode showcase demonstrating CineHole's episode switcher, resume playback, and adaptive HLS streaming.",
      episodes: [
        {
          name: "Episode 1: Tears of Steel",
          url: "cinehole://showcase/ep/1",
          season: 1,
          episode: 1,
          description: "Futuristic Amsterdam sci-fi short in adaptive HLS.",
          posterUrl: "https://images.metahub.space/background/medium/tt2285752/img",
          streams: [
            { url: "https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/.m3u8", source: "Unified HLS", quality: "1080p" }
          ]
        },
        {
          name: "Episode 2: Sintel",
          url: "cinehole://showcase/ep/2",
          season: 1,
          episode: 2,
          description: "Fantasy dragon quest in adaptive HLS.",
          posterUrl: "https://images.metahub.space/background/medium/tt1727587/img",
          streams: [
            { url: "https://cdn.theoplayer.com/video/sintel/nosubs.m3u8", source: "THEO HLS (Proxied)", quality: "1080p", headers: { "Referer": "https://www.theoplayer.com/" } }
          ]
        },
        {
          name: "Episode 3: Big Buck Bunny",
          url: "cinehole://showcase/ep/3",
          season: 1,
          episode: 3,
          description: "Classic open animation test stream.",
          posterUrl: "https://images.metahub.space/background/medium/tt1254207/img",
          streams: [
            { url: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8", source: "Mux HLS", quality: "1080p" }
          ]
        }
      ]
    }
  ];

  async function getHome(cb) {
    cb({
      success: true,
      data: {
        "Trending": CATALOG.slice(0, 3).map(function(i) { return new MultimediaItem(i); }),
        "Open Movies": CATALOG.filter(function(i) { return i.type === 'movie'; }).map(function(i) { return new MultimediaItem(i); }),
        "Featured Series": CATALOG.filter(function(i) { return i.type === 'series'; }).map(function(i) { return new MultimediaItem(i); })
      }
    });
  }

  async function search(query, page, cb) {
    var q = String(query || '').toLowerCase();
    var matches = CATALOG.filter(function(i) {
      return i.title.toLowerCase().includes(q) || i.description.toLowerCase().includes(q) || i.tags.join(' ').toLowerCase().includes(q);
    }).map(function(i) { return new MultimediaItem(i); });
    cb({ success: true, data: matches });
  }

  async function load(url, cb) {
    var found = CATALOG.find(function(i) { return i.url === url; }) || CATALOG[0];
    cb({ success: true, data: new MultimediaItem(found) });
  }

  async function loadStreams(url, cb) {
    for (var i = 0; i < CATALOG.length; i++) {
      var item = CATALOG[i];
      if (item.url === url && item.streams) {
        cb({ success: true, data: item.streams.map(function(s) { return new StreamResult(s); }) });
        return;
      }
      if (item.episodes) {
        var ep = item.episodes.find(function(e) { return e.url === url; });
        if (ep && ep.streams) {
          cb({ success: true, data: ep.streams.map(function(s) { return new StreamResult(s); }) });
          return;
        }
      }
    }
    cb({ success: true, data: [] });
  }

  globalThis.getHome = getHome;
  globalThis.search = search;
  globalThis.load = load;
  globalThis.loadStreams = loadStreams;
})();`;

export const ARCHIVE_PLUGIN_SCRIPT = `(function() {
  async function queryArchive(q, rows) {
    var url = "https://archive.org/advancedsearch.php?q=" + encodeURIComponent(q) +
      "&fl[]=identifier,title,year,description&sort[]=downloads+desc&rows=" + (rows || 14) + "&page=1&output=json";
    var raw = await http_get(url);
    var parsed = JSON.parse(String(raw));
    var docs = (parsed && parsed.response && parsed.response.docs) || [];
    return docs.map(function(d) {
      return new MultimediaItem({
        title: d.title || d.identifier,
        url: "https://archive.org/details/" + d.identifier,
        posterUrl: "https://archive.org/services/img/" + d.identifier,
        bannerUrl: "https://archive.org/services/img/" + d.identifier,
        type: "movie",
        year: d.year ? parseInt(d.year, 10) : undefined,
        description: Array.isArray(d.description) ? d.description[0] : (d.description || "")
      });
    });
  }

  async function getHome(cb) {
    try {
      var results = await Promise.all([
        queryArchive('collection:(SciFi_Horror) AND mediatype:movies AND format:"MPEG4"', 12),
        queryArchive('collection:(animationandcartoons) AND mediatype:movies AND format:"MPEG4" AND NOT subject:adult', 12),
        queryArchive('collection:(feature_films) AND subject:comedy AND mediatype:movies AND format:"MPEG4" AND NOT subject:adult', 12)
      ]);
      cb({
        success: true,
        data: {
          "Classic Sci-Fi & Horror": results[0],
          "Vintage Animation": results[1],
          "Classic Comedy": results[2]
        }
      });
    } catch (e) {
      cb({ success: false, message: String(e) });
    }
  }

  async function search(query, page, cb) {
    try {
      var q = 'mediatype:movies AND format:"MPEG4" AND NOT subject:adult AND (' + String(query || '').replace(/[()"]/g, ' ') + ')';
      var items = await queryArchive(q, 16);
      cb({ success: true, data: items });
    } catch (e) {
      cb({ success: true, data: [] });
    }
  }

  async function load(url, cb) {
    try {
      var id = String(url).split('/details/').pop().split('/')[0];
      var raw = await http_get("https://archive.org/metadata/" + encodeURIComponent(id));
      var meta = JSON.parse(String(raw));
      var md = (meta && meta.metadata) || {};
      var files = (meta && meta.files) || [];
      var mp4s = files.filter(function(f) { return f.name && /\\.mp4$/i.test(f.name); });
      var streams = mp4s.slice(0, 4).map(function(f) {
        return new StreamResult({
          url: "https://archive.org/download/" + id + "/" + encodeURIComponent(f.name).replace(/%2F/g, '/'),
          source: "Internet Archive (" + (f.format || "MP4") + ")",
          quality: f.height ? (f.height + "p") : "HD",
          headers: { "Referer": "https://archive.org/" }
        });
      });
      cb({
        success: true,
        data: new MultimediaItem({
          title: Array.isArray(md.title) ? md.title[0] : (md.title || id),
          url: url,
          posterUrl: "https://archive.org/services/img/" + id,
          bannerUrl: "https://archive.org/services/img/" + id,
          type: "movie",
          year: md.year ? parseInt(md.year, 10) : undefined,
          description: Array.isArray(md.description) ? md.description[0] : (md.description || ""),
          tags: Array.isArray(md.subject) ? md.subject.slice(0, 5) : (md.subject ? [String(md.subject)] : ["Public Domain"]),
          streams: streams
        })
      });
    } catch (e) {
      cb({ success: false, message: String(e) });
    }
  }

  async function loadStreams(url, cb) {
    await load(url, function(res) {
      if (res && res.success && res.data && res.data.streams) {
        cb({ success: true, data: res.data.streams });
      } else {
        cb({ success: true, data: [] });
      }
    });
  }

  globalThis.getHome = getHome;
  globalThis.search = search;
  globalThis.load = load;
  globalThis.loadStreams = loadStreams;
})();`;

const BUILTIN_PLUGINS = [
  { manifest: DEMO_PLUGIN_MANIFEST, script: DEMO_PLUGIN_SCRIPT },
  { manifest: ARCHIVE_PLUGIN_MANIFEST, script: ARCHIVE_PLUGIN_SCRIPT },
];

const DEFAULT_STATE = {
  settings: {
    theme: 'dark',
    defaultHomeScreen: '/home',
    watchHistoryEnabled: true,
    titlePosition: 'below',
    tmdbApiKey: '',
    openSubtitlesApiKey: '',
    openSubtitlesUsername: '',
    openSubtitlesPassword: '',
    subdlApiKey: '',
    preferredSubtitleLang: 'en',
    preferredAudioLang: 'Original',
    activeExtensionId: 'dev.cinehole.showcase',
    subtitleFontSize: 20,
    subtitleColor: '#FFFFFF',
    subtitleBgOpacity: 0.65,
    autoPlayNext: true,
    defaultPlaybackSpeed: 1,
  },
  bookmarks: [],
  history: [],
  repositories: [],
  extensions: BUILTIN_PLUGINS.map((p) => p.manifest),
  addons: PREINSTALLED_ADDONS,
  nuvioRepos: [],
  nuvioPlugins: [],
  pluginPreferences: {},
};

let writeLock = Promise.resolve();

export async function ensureDataDirs() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(PLUGINS_DIR, { recursive: true });
  await fs.mkdir(NUVIO_DIR, { recursive: true });
  await fs.mkdir(PROFILES_DIR, { recursive: true });
  for (const { manifest, script } of BUILTIN_PLUGINS) {
    const dir = path.join(PLUGINS_DIR, manifest.packageName);
    await fs.mkdir(dir, { recursive: true });
    const scriptPath = path.join(dir, 'plugin.js');
    try {
      const existing = await fs.readFile(scriptPath, 'utf8');
      if (existing !== script) await fs.writeFile(scriptPath, script, 'utf8');
    } catch {
      await fs.writeFile(scriptPath, script, 'utf8');
    }
  }
}

export async function loadState() {
  await ensureDataDirs();
  try {
    const raw = await fs.readFile(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const merged = {
      ...DEFAULT_STATE,
      ...parsed,
      settings: { ...DEFAULT_STATE.settings, ...(parsed.settings || {}) },
    };

    merged.addons = (merged.addons || []).filter(isAllowedAddon);
    const existingAddonIds = new Set(merged.addons.map((a) => a.id));
    for (const pre of PREINSTALLED_ADDONS) {
      if (!existingAddonIds.has(pre.id) && isAllowedAddon(pre)) {
        merged.addons.push(pre);
      }
    }

    merged.extensions = (merged.extensions || []).filter(isAllowedExtension);
    merged.nuvioPlugins = (merged.nuvioPlugins || []).filter(isAllowedNuvioScraper);
    const existingExtIds = new Set(merged.extensions.map((e) => e.packageName));
    for (const { manifest } of BUILTIN_PLUGINS) {
      if (!existingExtIds.has(manifest.packageName) && isAllowedExtension(manifest)) {
        merged.extensions.push(manifest);
      }
    }
    // Keep personal watch history & bookmarks strictly inside per-user cookie profiles
    merged.bookmarks = [];
    merged.history = [];
    return merged;
  } catch {
    await saveState(DEFAULT_STATE);
    return structuredClone(DEFAULT_STATE);
  }
}

export function saveState(state) {
  writeLock = writeLock.then(async () => {
    await ensureDataDirs();
    const tmp = `${STATE_FILE}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
    await fs.rename(tmp, STATE_FILE);
  });
  return writeLock;
}

export async function updateState(updater) {
  const current = await loadState();
  const next = (await updater(current)) || current;
  await saveState(next);
  return next;
}

export async function readPluginScript(packageName) {
  const safe = packageName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const filePath = path.join(PLUGINS_DIR, safe, 'plugin.js');
  return fs.readFile(filePath, 'utf8');
}

export async function writePluginScript(packageName, script) {
  const safe = packageName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const dir = path.join(PLUGINS_DIR, safe);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'plugin.js'), script, 'utf8');
}

export async function deletePluginScript(packageName) {
  const safe = packageName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const dir = path.join(PLUGINS_DIR, safe);
  await fs.rm(dir, { recursive: true, force: true });
}

export async function readNuvioScript(scraperId) {
  const safe = scraperId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return fs.readFile(path.join(NUVIO_DIR, `${safe}.js`), 'utf8');
}

export async function writeNuvioScript(scraperId, script) {
  await ensureDataDirs();
  const safe = scraperId.replace(/[^a-zA-Z0-9._-]/g, '_');
  await fs.writeFile(path.join(NUVIO_DIR, `${safe}.js`), script, 'utf8');
}

export async function deleteNuvioScript(scraperId) {
  const safe = scraperId.replace(/[^a-zA-Z0-9._-]/g, '_');
  await fs.rm(path.join(NUVIO_DIR, `${safe}.js`), { force: true });
}

// ── Cookie-Isolated Per-User Watch Profiles (History, Bookmarks & UI Prefs) ─

const userProfileCache = new Map();
const MAX_PROFILE_CACHE = 200;

export function parseCookieHeader(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function ensureUserProfileId(req, res) {
  const cookies = parseCookieHeader(req?.headers?.cookie);
  const existing = String(cookies.cinehole_uid || '').trim();
  if (/^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
    return existing;
  }
  const uid = crypto.randomUUID().replace(/-/g, '');
  if (res?.setHeader) {
    res.setHeader(
      'Set-Cookie',
      `cinehole_uid=${uid}; Path=/; Max-Age=31536000; SameSite=Lax`,
    );
  }
  return uid;
}

function getProfilePath(uid) {
  const safe = String(uid || 'anon').replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(PROFILES_DIR, `${safe}.json`);
}

function cacheProfile(uid, profile) {
  if (userProfileCache.has(uid)) userProfileCache.delete(uid);
  else if (userProfileCache.size >= MAX_PROFILE_CACHE) {
    const oldest = userProfileCache.keys().next().value;
    if (oldest !== undefined) userProfileCache.delete(oldest);
  }
  userProfileCache.set(uid, profile);
}

export async function loadUserProfile(uid) {
  if (userProfileCache.has(uid)) {
    const hit = userProfileCache.get(uid);
    cacheProfile(uid, hit);
    return structuredClone(hit);
  }
  await fs.mkdir(PROFILES_DIR, { recursive: true });
  try {
    const raw = await fs.readFile(getProfilePath(uid), 'utf8');
    const parsed = JSON.parse(raw);
    const clean = {
      bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
      history: Array.isArray(parsed.history) ? parsed.history : [],
      settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {},
    };
    cacheProfile(uid, clean);
    return structuredClone(clean);
  } catch {
    const fresh = { bookmarks: [], history: [], settings: {} };
    cacheProfile(uid, fresh);
    return structuredClone(fresh);
  }
}

export async function saveUserProfile(uid, profile) {
  await fs.mkdir(PROFILES_DIR, { recursive: true });
  const clean = {
    bookmarks: Array.isArray(profile.bookmarks) ? profile.bookmarks.slice(0, 120) : [],
    history: Array.isArray(profile.history) ? profile.history.slice(0, 60) : [],
    settings: profile.settings && typeof profile.settings === 'object' ? profile.settings : {},
  };
  cacheProfile(uid, clean);
  const p = getProfilePath(uid);
  const tmp = `${p}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(clean, null, 2), 'utf8');
  await fs.rename(tmp, p);
  return clean;
}

export async function updateUserProfile(uid, updater) {
  const current = await loadUserProfile(uid);
  const next = (await updater(current)) || current;
  return saveUserProfile(uid, next);
}
