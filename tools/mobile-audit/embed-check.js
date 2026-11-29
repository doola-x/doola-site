// Checks the full-page embeds driven by js/embed.js: the iframe is sized to its content,
// follows the site theme, routes #anchor clicks to the outer page, and the embedded page
// raises no errors. Screenshots land in shots/embed-*.png.
//
//   node embed-check.js
const puppeteer = require('puppeteer-core');
const path = require('path');
const server = require('./server');

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = process.env.PORT || 8732;
const PAGES = [
	{ page: '/chessai.html', anchor: '#flow', visible: '#log' },
	{ page: '/cppdojo.html' },
];
const VIEWPORTS = [{ width: 1280, height: 900 }, { width: 390, height: 844, isMobile: true }];

(async () => {
	const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new' });
	let failed = 0;
	const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed++; };

	for (const { page: url, anchor, visible } of PAGES) {
		for (const vp of VIEWPORTS) {
			const page = await browser.newPage();
			const errors = [];
			page.on('pageerror', (e) => errors.push(e.message));
			page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
			await page.setViewport(vp);
			await page.goto(`http://localhost:${PORT}${url}`, { waitUntil: 'networkidle0' });
			await page.evaluate(() => document.querySelector('iframe[data-embed]').scrollIntoView());
			await page.waitForFunction(() => document.querySelector('iframe[data-embed]').classList.contains('fitted'), { timeout: 15000 });
			await new Promise((r) => setTimeout(r, 1500)); // fonts, charts, mermaid
			console.log(`${url} @ ${vp.width}px`);

			const m = await page.evaluate(() => {
				const f = document.querySelector('iframe[data-embed]');
				const d = f.contentDocument;
				return {
					frameH: f.getBoundingClientRect().height,
					bodyH: d.body.getBoundingClientRect().height,
					innerScroll: d.documentElement.scrollHeight - d.documentElement.clientHeight,
					theme: d.documentElement.getAttribute('data-theme'),
					siteTheme: document.documentElement.getAttribute('data-theme'),
				};
			});
			check(Math.abs(m.frameH - m.bodyH) <= 2, `frame ${Math.round(m.frameH)}px fits content ${Math.round(m.bodyH)}px`);
			check(m.innerScroll <= 2, `no inner scroll (${m.innerScroll}px)`);
			check(m.theme === m.siteTheme, `theme follows site (${m.theme})`);

			// flip the theme the way the toggle does
			const flipped = await page.evaluate(() => {
				document.documentElement.setAttribute('data-theme', 'dark');
				window.dispatchEvent(new CustomEvent('themechange', { detail: { theme: 'dark' } }));
				return document.querySelector('iframe[data-embed]').contentDocument.documentElement.getAttribute('data-theme');
			});
			check(flipped === 'dark', 'theme follows the toggle');
			await new Promise((r) => setTimeout(r, 400));
			await page.screenshot({ path: path.join(__dirname, 'shots', `embed-${url.slice(1, -5)}-${vp.width}-dark.png`), fullPage: true });
			await page.evaluate(() => {
				document.documentElement.setAttribute('data-theme', 'light');
				window.dispatchEvent(new CustomEvent('themechange', { detail: { theme: 'light' } }));
			});
			await new Promise((r) => setTimeout(r, 400));
			await page.screenshot({ path: path.join(__dirname, 'shots', `embed-${url.slice(1, -5)}-${vp.width}.png`), fullPage: true });

			if (visible) {
				const shown = await page.evaluate((sel) => {
					const el = document.querySelector('iframe[data-embed]').contentDocument.querySelector(sel);
					return !!el && el.getBoundingClientRect().height > 0;
				}, visible);
				check(shown, `section ${visible} shown`);
			}
			if (anchor) {
				const before = await page.evaluate(() => window.scrollY);
				await page.evaluate((a) => document.querySelector('iframe[data-embed]').contentDocument.querySelector(`a[href="${a}"]`).click(), anchor);
				await new Promise((r) => setTimeout(r, 2500));
				const r = await page.evaluate((a) => {
					const f = document.querySelector('iframe[data-embed]');
					return { y: window.scrollY, top: f.getBoundingClientRect().top + f.contentDocument.querySelector(a).getBoundingClientRect().top };
				}, anchor);
				check(r.y > before && Math.abs(r.top) < 40, `${anchor} link scrolled the page (target now ${Math.round(r.top)}px from top)`);
			}
			check(errors.length === 0, `no errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
			await page.close();
		}
	}
	await browser.close();
	server.close();
	console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
	process.exit(failed ? 1 : 0);
})();
