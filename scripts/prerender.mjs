// Static-site generation for the docs SPA.
//
// `vite build --mode docs` emits a client-rendered shell (empty <div id=root>),
// which is invisible to crawlers and social scrapers. This script boots the
// built app in headless Chromium, walks every production route, and freezes the
// fully-rendered DOM (real content + the per-route <head> that App applies) into
// a static `index.html` per route. It then writes sitemap.xml, robots.txt,
// llms.txt and a 404 fallback.
//
// The route list and canonical origin come from the booted app
// (window.__WICK_ROUTES__ / __WICK_SITE_URL__, set in docs/main.tsx), so
// routes.ts / seo.ts stay the single source of truth — no duplicated list here.

import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import puppeteer from 'puppeteer';
import sirv from 'sirv';

import { buildApiReference } from './api-reference.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(here, '..', 'docs-dist');
const PORT = 4317;
const ORIGIN = `http://localhost:${PORT}`;

const routePath = (route) => (route === 'overview' ? '/' : `/${route}`);
// Public URL form: trailing slash, matching what Cloudflare Pages serves for
// `route/index.html` (the slashless form is a 308 redirect).
const routeLoc = (route) => (route === 'overview' ? '/' : `/${route}/`);
const delay = (ms) => new Promise((res) => setTimeout(res, ms));

// Serve the build with SPA fallback so any not-yet-written route still loads the
// shell; the client router re-renders from window.location.pathname.
function startServer() {
  const serve = sirv(DIST, { dev: false, single: true, etag: true });
  const server = createServer((req, res) => {
    serve(req, res, () => {
      res.statusCode = 404;
      res.end('Not found');
    });
  });

  return new Promise((res) => server.listen(PORT, () => res(server)));
}

// Puppeteer counts the requests itself: a page that keeps the main thread busy (a live
// 50K-marker demo on a runner with no GPU) never gets Chrome's own `networkidle0` signal.
async function openPage(page, url) {
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  await page.waitForNetworkIdle({ idleTime: 500, timeout: 60000 });
}

// One Chromium tab → fully-rendered HTML for a route. Aborts the npm-registry
// version probe (slow, irrelevant) so the page reaches network-idle quickly.
// Dark color scheme is emulated so every frozen page matches the dark default
// theme — the pre-paint guard in index.html handles light-preference visitors.
async function snapshot(browser, route) {
  const page = await browser.newPage();
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (req.url().includes('registry.npmjs.org')) return req.abort();

    return req.continue();
  });

  await openPage(page, ORIGIN + routePath(route));
  // Wait for the client to (re-)render this exact route — not just any route —
  // so a reused SPA-fallback shell can't be snapshotted as a stale page.
  // waitForFunction polls per animation frame, so it reliably catches the
  // attribute *value* change (waitForSelector can miss an attribute mutation on
  // <html> that lands after the last childList mutation).
  await page.waitForFunction(
    (expected) => document.documentElement.getAttribute('data-prerender-route') === expected,
    { timeout: 30000 },
    route,
  );
  await delay(200);

  const body = await page.evaluate(() => document.documentElement.outerHTML);
  await page.close();

  return `<!DOCTYPE html>\n${body}\n`;
}

async function readAppGlobals(browser) {
  const page = await browser.newPage();
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (req.url().includes('registry.npmjs.org')) return req.abort();

    return req.continue();
  });

  await openPage(page, `${ORIGIN}/`);
  await page.waitForFunction(() => document.documentElement.getAttribute('data-prerender-route') !== null, {
    timeout: 30000,
  });

  const routes = await page.evaluate(() => window.__WICK_ROUTES__ ?? []);
  const siteUrl = await page.evaluate(() => window.__WICK_SITE_URL__ ?? '');
  const llmsTxt = await page.evaluate(() => window.__WICK_LLMS_TXT__ ?? '');
  await page.close();

  return { routes, siteUrl, llmsTxt };
}

function buildSitemap(routes, siteUrl) {
  const urls = routes.map((r) => `  <url>\n    <loc>${siteUrl}${routeLoc(r)}</loc>\n  </url>`).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

// llms-full.txt — the full-content companion to llms.txt. Not a site scrape:
// it concatenates the curated LLM-oriented docs (the wick-charts skill,
// checked into .agents/skills/ — .claude/skills is a symlink to it) with the
// runnable use-case example sources the docs pages render, so an LLM gets
// API knowledge + working code. The props and options come last, generated
// from the API manifest; the skill does not list them.
const SKILL_DIR = resolve(here, '..', '.agents', 'skills', 'wick-charts');
const EXAMPLES_DIR = resolve(here, '..', 'docs', 'pages', 'use-cases');
const API_MANIFEST = resolve(here, '..', 'docs', 'data', 'api-manifest.json');

const stripFrontmatter = (md) => md.replace(/^---\n[\s\S]*?\n---\n/, '');

const exampleTitle = (slug) =>
  slug
    .split('-')
    .map((w, i) => (i === 0 ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');

async function buildLlmsFull({ siteUrl, description }) {
  const sections = [];
  // SKILL.md is the entry point; every other file of the skill follows, so a new one is never left out.
  const skillFiles = (await readdir(SKILL_DIR)).filter((f) => f.endsWith('.md') && f !== 'SKILL.md').sort();
  for (const name of ['SKILL.md', ...skillFiles]) {
    const md = await readFile(join(SKILL_DIR, name), 'utf8');
    sections.push(stripFrontmatter(md).trim());
  }

  const exampleFiles = (await readdir(EXAMPLES_DIR)).filter((f) => f.endsWith('.example.tsx')).sort();
  for (const file of exampleFiles) {
    const slug = file.replace('.example.tsx', '');
    const src = await readFile(join(EXAMPLES_DIR, file), 'utf8');
    sections.push(
      [
        `# Use case: ${exampleTitle(slug)} (React)`,
        '',
        `Live demo: ${siteUrl}/use-cases/${slug}/`,
        '',
        '```tsx',
        src.trim(),
        '```',
      ].join('\n'),
    );
  }

  const manifest = JSON.parse(await readFile(API_MANIFEST, 'utf8'));
  sections.push(buildApiReference(manifest));

  const intro = [
    '# Wick Charts — full documentation for LLMs',
    '',
    `> ${description} Page index: ${siteUrl}/llms.txt`,
  ].join('\n');

  return `${[intro, ...sections].join('\n\n---\n\n')}\n`;
}

async function main() {
  const server = await startServer();
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
    defaultViewport: { width: 1280, height: 900 },
  });

  try {
    const { routes, siteUrl, llmsTxt } = await readAppGlobals(browser);
    if (routes.length === 0) throw new Error('window.__WICK_ROUTES__ was empty — is docs/main.tsx exposing it?');
    if (llmsTxt.length === 0) throw new Error('window.__WICK_LLMS_TXT__ was empty — is docs/main.tsx exposing it?');

    console.log(`Prerendering ${routes.length} routes from ${siteUrl}`);

    // Overview last: it writes docs-dist/index.html, which doubles as the
    // SPA-fallback shell. Keeping it pristine until the end means every other
    // route is crawled against a clean shell.
    const ordered = [...routes.filter((r) => r !== 'overview'), ...routes.filter((r) => r === 'overview')];

    for (const route of ordered) {
      const html = await snapshot(browser, route);
      const outDir = route === 'overview' ? DIST : join(DIST, route);
      await mkdir(outDir, { recursive: true });
      await writeFile(join(outDir, 'index.html'), html, 'utf8');
      console.log(`  ✓ ${routePath(route)}`);
    }

    await writeFile(join(DIST, 'sitemap.xml'), buildSitemap(routes, siteUrl), 'utf8');
    await writeFile(join(DIST, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}/sitemap.xml\n`, 'utf8');
    await writeFile(join(DIST, 'llms.txt'), llmsTxt, 'utf8');
    // llms.txt opens with `> DEFAULT_DESCRIPTION`; reuse it so the two files cannot drift.
    const description = llmsTxt.match(/^> (.+)$/m)?.[1] ?? '';
    await writeFile(join(DIST, 'llms-full.txt'), await buildLlmsFull({ siteUrl, description }), 'utf8');

    // SPA-style fallback: unknown paths boot the prerendered shell, which the
    // client router resolves (Cloudflare serves it with a 404 status).
    await copyFile(join(DIST, 'index.html'), join(DIST, '404.html'));

    console.log('Wrote sitemap.xml, robots.txt, llms.txt, llms-full.txt, 404.html');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
