import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import JSZip from 'jszip';
import { loadState, PREINSTALLED_ADDONS, ensureUserProfileId, loadUserProfile, updateUserProfile, PROFILES_DIR, isAllowedNuvioScraper } from './storage.mjs';
import { invokeSkyPlugin, resolveRepoUrl } from './skyJsEngine.mjs';
import { isAllowedPublicUrl, resolveMagicStreamUrl, srtToVtt, getInlineM3u8 } from './proxy.mjs';
import { ensureMediaIds, rankStreamsList, detectStreamLanguages, scoreTitleMatch } from './godSpeedEngine.mjs';
import { findFfmpegBins, inspectMediaStream } from './vlcEngine.mjs';
import { handlePosterProxy } from './posterProxy.mjs';

async function run() {
  const state = await loadState();
  assert.ok(state.addons.length >= PREINSTALLED_ADDONS.length - 5, 'Pre-installed addons missing');
  assert.ok(state.addons.some((a) => a.id === 'com.linvo.cinemeta'), 'Cinemeta built-in addon missing');
  assert.ok(state.addons.some((a) => a.id === 'org.stremio.opensubtitlesv3'), 'OpenSubtitles v3 addon missing');
  assert.ok(!state.addons.some((a) => a.id === 'org.radios' || a.id === 'nl.leander.motorsport-hub'), 'Non-movie/TV addon still present');
  assert.ok(state.extensions.some((e) => e.packageName === 'dev.cinehole.showcase'), 'Showcase plugin missing');
  assert.ok(state.extensions.some((e) => e.packageName === 'dev.cinehole.archive'), 'Archive plugin missing');
  assert.ok(!state.extensions.some((e) => e.packageName === 'dev.cinehole.nasa'), 'NASA plugin should be removed');
  assert.ok(state.extensions.length >= 65, 'All SkyStream extensions should be pre-installed');
  assert.ok(state.nuvioRepos.length >= 18 && state.nuvioPlugins.length >= 400, 'Expanded Nuvio repos & scrapers should be pre-installed');

  const demo = state.extensions.find((e) => e.packageName === 'dev.cinehole.showcase');

  const home = await invokeSkyPlugin(demo, 'getHome');
  assert.ok(home && Array.isArray(home.Trending) && home.Trending.length > 0, 'getHome should return Trending items');

  const searchRes = await invokeSkyPlugin(demo, 'search', ['Sintel']);
  assert.ok(Array.isArray(searchRes) && searchRes.some((i) => i.title === 'Sintel'), 'search should find Sintel');

  const detail = await invokeSkyPlugin(demo, 'load', ['cinehole://showcase/open-cinema-series']);
  assert.ok(detail && Array.isArray(detail.episodes) && detail.episodes.length === 3, 'load should return 3 episodes');

  const streams = await invokeSkyPlugin(demo, 'loadStreams', ['cinehole://showcase/sintel']);
  assert.ok(Array.isArray(streams) && streams.length === 2, 'loadStreams should return 2 streams for sintel');
  assert.ok(streams[0].url.startsWith('/api/proxy?url='), 'THEO HLS stream should be wrapped via /api/proxy');

  // Verify God-Speed ranking & ID resolution
  const ranked = rankStreamsList([
    { url: '/a', source: 'Slow', quality: '1080p', verified: true, latencyMs: 2400 },
    { url: '/b', source: 'Fast', quality: '1080p', verified: true, latencyMs: 120 },
  ]);
  assert.equal(ranked[0].source, 'Fast', 'rankStreamsList should rank low-latency verified stream first');
  const ids = await ensureMediaIds({ imdbId: 'tt1375666', title: 'Inception', type: 'movie' });
  assert.equal(ids.tmdbId, '27205', 'ensureMediaIds should resolve TMDB ID without API key');

  // Verify JSZip can build & parse .sky plugin archives cleanly
  const zip = new JSZip();
  zip.file('plugin.json', JSON.stringify({ packageName: 'test.zip.plugin', name: 'TestZip', version: 1 }));
  zip.file('plugin.js', 'globalThis.getHome = async (cb) => cb({ success: true, data: {} });');
  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  const loadedZip = await JSZip.loadAsync(buf);
  assert.ok(loadedZip.file('plugin.json') && loadedZip.file('plugin.js'), '.sky zip structure check failed');

  // Verify shortcode 'universe' resolves MegaRepo + nested repos + plugins
  const uni = await resolveRepoUrl('universe');
  assert.ok(uni.repos.length >= 1 && uni.plugins.length >= 1, 'universe shortcode should resolve repos & plugins');

  assert.equal(isAllowedPublicUrl('https://example.com/a.m3u8'), true);
  assert.equal(isAllowedPublicUrl('http://127.0.0.1:8080/a'), false);
  assert.equal(isAllowedPublicUrl('http://192.168.1.1/a'), false);
  assert.equal(isAllowedPublicUrl('file:///etc/passwd'), false);

  const vtt = srtToVtt('1\r\n00:00:01,500 --> 00:00:04,000\r\nHello CineHole\r\n');
  assert.ok(vtt.startsWith('WEBVTT') && vtt.includes('00:00:01.500 --> 00:00:04.000'), 'SRT->VTT conversion failed');

  const m3u8Url = resolveMagicStreamUrl(`magic_m3u8:${Buffer.from('#EXTM3U\n').toString('base64')}`);
  assert.ok(m3u8Url.startsWith('/api/inline-m3u8/'));
  assert.equal(getInlineM3u8(m3u8Url.split('/').pop()), '#EXTM3U\n');

  const proxyUrl = resolveMagicStreamUrl(
    `MAGIC_PROXY_v1${Buffer.from('https://cdn.example.com/v.m3u8').toString('base64')}`,
    { Referer: 'https://example.com' },
  );
  assert.ok(proxyUrl.startsWith('/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fv.m3u8&h='));

  // Verify VLC Engine (ffmpeg + ffprobe binaries & SSRF rejection)
  const bins = await findFfmpegBins();
  assert.ok(bins.ffmpeg && bins.ffprobe, 'ffmpeg & ffprobe binaries should be detected');
  await assert.rejects(() => inspectMediaStream('http://127.0.0.1:9999/test.mkv'), /Disallowed stream URL/);

  // Verify local WebAssembly binary (cinehole_core.wasm) compiles & validates cleanly
  const wasmBytes = await fs.readFile('./public/wasm/cinehole_core.wasm');
  assert.ok(WebAssembly.validate(wasmBytes), 'cinehole_core.wasm must pass WebAssembly.validate');
  const { instance } = await WebAssembly.instantiate(wasmBytes);
  assert.equal(typeof instance.exports.fuzzyScore, 'function', 'fuzzyScore export missing in WASM');
  assert.equal(typeof instance.exports.scanTsPackets, 'function', 'scanTsPackets export missing in WASM');

  // Verify Dual-Audio & Multi-Language Stream Detection
  const dualLang = detectStreamLanguages({
    source: 'HDHub4u · Dual Audio [Hindi + English] 1080p',
    quality: '1080p',
    rawUrl: 'https://cdn.example.com/movie-hin-eng.mkv',
  });
  assert.equal(dualLang.isDualAudio, true, 'Should detect Dual Audio');
  assert.ok(dualLang.languages.includes('Hindi') && dualLang.languages.includes('English'), 'Should extract Hindi & English');

  // Verify subtitle notes, emoji 💬 subs & random URL words do NOT leak fake audio languages
  const subOnly = detectStreamLanguages({
    source: 'Fast Mirror 1080p',
    description: 'WEB-DL · Subtitles: English, French, Spanish, German · Mar 2024',
    rawUrl: 'https://cdn.example.com/ben-hur-french-sub-en.mkv',
  });
  assert.equal(subOnly.languages.length, 0, 'Subtitle notes & URL slugs must not produce fake audio languages');
  assert.equal(subOnly.isDualAudio, false, 'Single unlabelled stream must not claim Dual Audio');

  const movieNerdsHindi = detectStreamLanguages({
    source: 'MovieNerds 1080p • 🧩 CineVault • 🔊 hi • 💬 English/Spanish/Arabic/Portuguese • ✅ 907ms',
  });
  assert.deepEqual(movieNerdsHindi.languages, ['Hindi'], 'Only 🔊 hi must be extracted as audio, never 💬 subtitle languages');
  assert.equal(movieNerdsHindi.isDualAudio, false, 'Single-audio 🔊 hi stream must not claim Dual Audio');

  // Verify strict title + year matching rejects unrelated/older prefix collisions
  assert.ok(scoreTitleMatch('Spider-Man: Brand New Day', 'Spider-Man: Brand New Day', 2026, 2026) >= 100);
  assert.ok(scoreTitleMatch('Spider', 'Spider-Man: Brand New Day', 2017, 2026) < 55, 'Must reject Spider/Spyder 2017 for Spider-Man: Brand New Day 2026');
  assert.ok(scoreTitleMatch('Spider-Man', 'Spider-Man: Brand New Day', 2002, 2026) < 55, 'Must reject Spider-Man 2002 for Spider-Man: Brand New Day 2026');

  // Verify Poster Proxy SSRF block + SVG fallback status 200 (zero 404 console spam)
  let ssrfCode = 0;
  await handlePosterProxy(
    { query: { url: 'http://127.0.0.1:9999/secret.png' } },
    { status: (c) => { ssrfCode = c; return { json: () => {} }; }, setHeader: () => {}, send: () => {} },
  );
  assert.equal(ssrfCode, 400, 'Poster proxy must block private IP SSRF');

  let svgType = '';
  let svgBody = '';
  await handlePosterProxy(
    { query: { url: '', title: 'Inception', year: '2010' } },
    {
      status: () => ({ json: () => {} }),
      setHeader: (k, v) => { if (k.toLowerCase() === 'content-type') svgType = v; },
      send: (b) => { svgBody = String(b); },
    },
  );
  assert.ok(svgType.includes('image/svg+xml') && svgBody.includes('Inception'), 'Poster proxy should return SVG fallback card');

  // Verify cookie-based user isolation (history & bookmarks never leak between users)
  assert.equal(state.history.length, 0, 'Global shared state should not expose personal history');
  assert.equal(state.bookmarks.length, 0, 'Global shared state should not expose personal bookmarks');
  let cookieSet = '';
  const generatedUid = ensureUserProfileId({ headers: {} }, { setHeader: (k, v) => { if (k === 'Set-Cookie') cookieSet = v; } });
  assert.ok(cookieSet.includes(`cinehole_uid=${generatedUid}`), 'Should issue Set-Cookie for new visitors');
  await updateUserProfile('test_user_a', (p) => ({ ...p, history: [{ id: 'movie1', title: 'Inception' }] }));
  const profileB = await loadUserProfile('test_user_b');
  assert.equal(profileB.history.length, 0, 'Friend B must never see User A watch history');
  await fs.rm(`${PROFILES_DIR}/test_user_a.json`, { force: true });
  await fs.rm(`${PROFILES_DIR}/test_user_b.json`, { force: true });
  assert.equal(isAllowedNuvioScraper({ id: 'vidsrc', url: 'https://example.com/vidsrc.js' }), false, 'OOM-leaking vidsrc scraper must be quarantined');

  console.log(
    `All CineHole God-Speed + VLC + WASM tests passed! (ext: ${state.extensions.length}, nuvio: ${state.nuvioPlugins.length} across ${state.nuvioRepos.length} repos, addons: ${state.addons.length})`,
  );
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
