import fs from 'node:fs/promises';
import path from 'node:path';
import {
  PLUGINS_DIR,
  EXCLUDED_EXTENSION_PACKAGES,
  PREINSTALLED_ADDONS,
  PREINSTALLED_NUVIO_REPOS,
  PREINSTALLED_SKY_REPOS,
  isAllowedAddon,
  isAllowedExtension,
  isAllowedNuvioScraper,
  loadState,
  saveState,
  updateState,
  writeNuvioScript,
} from './storage.mjs';
import { installSkyPackage, resolveRepoUrl } from './skyJsEngine.mjs';
import { invalidateNuvioCodeCache } from './nuvioEngine.mjs';
import { isAllowedPublicUrl } from './proxy.mjs';

const BOOTSTRAP_VERSION = 5;

async function mapPool(items, limit, worker) {
  const results = [];
  let idx = 0;
  const runners = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await worker(items[i], i).catch((err) => ({ error: err.message }));
    }
  });
  await Promise.all(runners);
  return results;
}

function compareSemver(a = '1.0.0', b = '1.0.0') {
  const pa = String(a).split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = String(b).split(/[^0-9]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da - db;
  }
  return 0;
}

export async function installAllNuvioRepos() {
  const existing = await loadState();
  const existingRepos = new Map((existing.nuvioRepos || []).map((r) => [r.url, r]));
  const existingPlugins = new Map((existing.nuvioPlugins || []).map((p) => [p.id, p]));

  const manifestResults = await mapPool(PREINSTALLED_NUVIO_REPOS, 8, async (repo) => {
    const r = await fetch(repo.url, {
      signal: AbortSignal.timeout(7000),
      headers: { 'User-Agent': 'CineHole/1.0' },
    });
    if (!r.ok) return null;
    const manifest = await r.json();
    return { repo, manifest };
  });

  // Pick newest semantic version across all live Nuvio repositories for each scraper ID!
  const bestById = new Map();

  for (const entry of manifestResults) {
    if (!entry?.manifest || entry.error) continue;
    const { repo, manifest } = entry;
    existingRepos.set(repo.url, {
      name: manifest.name || repo.name,
      url: repo.url,
    });
    const baseUrl = repo.url.slice(0, repo.url.lastIndexOf('/') + 1);
    const list = Array.isArray(manifest.scrapers) ? manifest.scrapers : [];

    for (const s of list) {
      const rawId = String(s?.id || '').trim();
      if (!rawId) continue;
      if (s.enabled === false) continue;

      const types = Array.isArray(s.supportedTypes) && s.supportedTypes.length > 0 ? s.supportedTypes : ['movie', 'tv'];
      const hasMediaType = types.some((t) => ['movie', 'tv', 'series', 'anime'].includes(String(t).toLowerCase()));
      if (!hasMediaType) continue;

      const scriptPath = s.filename || s.url || '';
      if (!scriptPath) continue;
      const scriptUrl = /^https?:\/\//i.test(scriptPath) ? scriptPath : new URL(scriptPath, baseUrl).toString();
      if (!isAllowedPublicUrl(scriptUrl)) continue;
      if (!isAllowedNuvioScraper({ id: rawId, url: scriptUrl })) continue;

      const ver = String(s.version || '1.0.0');
      const prev = bestById.get(rawId);
      const isSecondaryMirrorRepo = /NiakVIO|Gowaru|Arabic Nuvio|PT Nuvio|Hans Mega/i.test(manifest.name || repo.name);
      if (prev && (!prev.isSecondaryMirrorRepo && isSecondaryMirrorRepo)) {
        continue;
      }
      if (prev && compareSemver(ver, prev.version) <= 0 && !(!isSecondaryMirrorRepo && prev.isSecondaryMirrorRepo)) {
        continue;
      }

      bestById.set(rawId, {
        id: rawId,
        isSecondaryMirrorRepo,
        name: s.name || rawId,
        version: ver,
        description: s.description || '',
        logo: s.logo || null,
        url: scriptUrl,
        repoUrl: repo.url,
        repoName: manifest.name || repo.name,
        supportedTypes: types,
        formats: Array.isArray(s.formats) ? s.formats : [],
        contentLanguage: Array.isArray(s.contentLanguage) ? s.contentLanguage : ['en'],
        enabled: true,
      });
    }
  }

  const scrapersToFetch = Array.from(bestById.values());
  let installedCount = 0;

  await mapPool(scrapersToFetch, 18, async (item) => {
    const existingItem = existingPlugins.get(item.id);
    if (existingItem && existingItem.url === item.url && existingItem.version === item.version) {
      return;
    }
    const res = await fetch(item.url, {
      signal: AbortSignal.timeout(7000),
      headers: { 'User-Agent': 'CineHole/1.0' },
    });
    if (!res.ok) return;
    const code = await res.text();
    if (!code || code.length < 30) return;
    await writeNuvioScript(item.id, code);
    invalidateNuvioCodeCache(item.id);
    existingPlugins.set(item.id, item);
    installedCount += 1;
  });

  for (const [id, val] of existingPlugins.entries()) {
    if (!isAllowedNuvioScraper(val)) existingPlugins.delete(id);
  }

  await updateState((s) => {
    s.nuvioRepos = Array.from(existingRepos.values());
    s.nuvioPlugins = Array.from(existingPlugins.values()).filter(isAllowedNuvioScraper);
  });

  return {
    reposCount: existingRepos.size,
    scrapersCount: existingPlugins.size,
    newlyFetched: installedCount,
  };
}

export async function purgeExcludedPluginsFromDisk() {
  for (const pkg of EXCLUDED_EXTENSION_PACKAGES) {
    try {
      await fs.rm(path.join(PLUGINS_DIR, pkg), { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  }
}

export async function ensureAllLibrariesBootstrapped(force = false) {
  await purgeExcludedPluginsFromDisk();
  const state = await loadState();

  const needsNuvio = force || !state.nuvioRepos || state.nuvioRepos.length < PREINSTALLED_NUVIO_REPOS.length - 3;
  const needsSky = force || !state.repositories || state.repositories.length < PREINSTALLED_SKY_REPOS.length;
  const versionOutdated = (state.bootstrapVersion || 0) < BOOTSTRAP_VERSION;

  if (!needsNuvio && !needsSky && !versionOutdated) {
    return state;
  }

  if (needsSky || versionOutdated) {
    try {
      const resolvedList = await mapPool(PREINSTALLED_SKY_REPOS, 4, (u) => resolveRepoUrl(u));
      const allRepos = [];
      const allPlugins = [];
      for (const entry of resolvedList) {
        if (!entry || entry.error) continue;
        allRepos.push(...(entry.repos || []));
        allPlugins.push(...(entry.plugins || []));
      }

      const dedupByPkg = new Map();
      for (const pl of allPlugins) {
        if (!pl?.packageName || !isAllowedExtension(pl)) continue;
        const prev = dedupByPkg.get(pl.packageName);
        if (!prev || Number(pl.version || 1) > Number(prev.version || 1)) {
          dedupByPkg.set(pl.packageName, pl);
        }
      }

      const installed = [];
      await mapPool(Array.from(dedupByPkg.values()), 12, async (pl) => {
        const meta = await installSkyPackage(pl);
        if (isAllowedExtension(meta)) installed.push(meta);
      });

      await updateState((s) => {
        const rMap = new Map((s.repositories || []).map((r) => [r.url, r]));
        for (const r of allRepos) rMap.set(r.url, r);
        s.repositories = Array.from(rMap.values());
        const eMap = new Map((s.extensions || []).filter(isAllowedExtension).map((e) => [e.packageName, e]));
        for (const ext of installed) eMap.set(ext.packageName, ext);
        s.extensions = Array.from(eMap.values());
      });
    } catch {
      // Non-fatal if offline; retries next boot
    }
  }

  if (needsNuvio || versionOutdated) {
    await installAllNuvioRepos().catch(() => {});
  }

  const finalState = await updateState((s) => {
    s.addons = (s.addons || []).filter(isAllowedAddon);
    const aMap = new Map(s.addons.map((a) => [a.id, a]));
    for (const pre of PREINSTALLED_ADDONS) {
      if (!aMap.has(pre.id) && isAllowedAddon(pre)) aMap.set(pre.id, pre);
    }
    s.addons = Array.from(aMap.values());
    s.extensions = (s.extensions || []).filter(isAllowedExtension);
    s.bootstrapVersion = BOOTSTRAP_VERSION;
  });

  await saveState(finalState);
  return finalState;
}

const isCliRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'));
if (isCliRun) {
  ensureAllLibrariesBootstrapped(true)
    .then((s) => {
      console.log(
        `Bootstrap complete: ${s.extensions.length} SkyStream extensions (${s.repositories.length} repos), ${s.nuvioPlugins.length} Nuvio scrapers (${s.nuvioRepos.length} repos), ${s.addons.length} Stremio addons`,
      );
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
