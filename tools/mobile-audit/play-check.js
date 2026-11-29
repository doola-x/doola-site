// End-to-end check of the chess page's reasoning panel and "check my eval" button.
// The page's engine requests (https://doola.dev/inference) are answered by a LOCAL
// Flask API, so changes can be tested before they are deployed:
//
//   cd ~/dev/site-config && PORT=5055 HOST=127.0.0.1 python flask_api.py &
//   node play-check.js                 # ENGINE=http://127.0.0.1:5055 by default
//
// "check my eval" goes to the real Lichess API (one request per run, on demand like the page).
// Screenshots land in shots/play-*.png.
const puppeteer = require('puppeteer-core');
const http = require('http');
const path = require('path');
const server = require('./server');

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = process.env.PORT || 8732;
const ENGINE = process.env.ENGINE || 'http://127.0.0.1:5055';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' };

function forward(body) {
	return new Promise((resolve, reject) => {
		const req = http.request(ENGINE + '/inference', { method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
			let data = '';
			res.on('data', (c) => (data += c));
			res.on('end', () => resolve({ status: res.statusCode, body: data }));
		});
		req.on('error', reject);
		req.end(body);
	});
}

async function drag(page, from, to) {
	await page.$eval('#board', (b) => b.scrollIntoView({ block: 'center' }));
	const box = async (sq) => {
		const b = await (await page.$(`#board [data-square="${sq}"]`)).boundingBox();
		return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
	};
	const a = await box(from), b = await box(to);
	await page.mouse.move(a.x, a.y);
	await page.mouse.down();
	await page.mouse.move(b.x, b.y, { steps: 8 });
	await page.mouse.up();
}

(async () => {
	const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new' });
	let failed = 0;
	const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed++; };

	for (const [vp, theme] of [[{ width: 1280, height: 1000 }, 'light'], [{ width: 390, height: 844, isMobile: true, hasTouch: false }, 'dark']]) {
		console.log(`chess.html @ ${vp.width}px, ${theme}`);
		const page = await browser.newPage();
		const errors = [];
		page.on('pageerror', (e) => errors.push(e.message));
		page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
		await page.setRequestInterception(true);
		page.on('request', async (req) => {
			if (!req.url().startsWith('https://doola.dev/inference')) return req.continue();
			if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: CORS });
			try {
				const r = await forward(req.postData());
				req.respond({ status: r.status, headers: CORS, contentType: 'application/json', body: r.body });
			} catch (e) {
				req.respond({ status: 502, headers: CORS, body: '' });
			}
		});
		await page.setViewport(vp);
		await page.evaluateOnNewDocument((t) => localStorage.setItem('doola-theme', t), theme);
		await page.goto(`http://localhost:${PORT}/chess.html`, { waitUntil: 'networkidle0' });

		await drag(page, 'e2', 'e4');
		await page.waitForFunction(() => document.querySelectorAll('#think-rows .cand').length > 0, { timeout: 15000 });
		const panel = await page.evaluate(() => ({
			summary: document.getElementById('think-summary').textContent,
			rows: [...document.querySelectorAll('#think-rows .cand')].map((r) => r.innerText.replace(/\s+/g, ' ')),
			picked: document.querySelectorAll('#think-rows .cand.picked').length,
			black: document.querySelectorAll('#board [data-piece^="b"]').length,
		}));
		console.log('    ' + panel.summary);
		panel.rows.forEach((r) => console.log('      ' + r));
		check(panel.rows.length >= 2, `${panel.rows.length} candidate rows`);
		check(panel.picked === 1, 'exactly one row marked played');
		check(/^move 1: /.test(panel.summary), 'summary names the move');

		await page.hover('#think-rows .cand');
		const hi = await page.$$eval('#board .think-hi', (n) => n.map((x) => x.dataset.square));
		check(hi.length === 2, `hover highlights from/to squares (${hi.join(',')})`);
		await page.mouse.move(5, 5);

		const btnOk = await page.$eval('#check-eval', (b) => !b.disabled);
		check(btnOk, 'check my eval enabled on your turn');
		if (vp.width === 1280) {
			await page.click('#check-eval');
			await page.waitForFunction(() => !/asking/.test(document.getElementById('eval-out').textContent), { timeout: 15000 });
			const ev = await page.$eval('#eval-out', (e) => e.innerText.replace(/\s+/g, ' '));
			console.log('    eval: ' + ev);
			check(ev.length > 10 && !/could not reach/.test(ev), 'lichess answered');
		}
		await page.screenshot({ path: path.join(__dirname, 'shots', `play-${vp.width}-${theme}.png`), fullPage: true });
		check(errors.length === 0, `no errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
		await page.close();
	}
	await browser.close();
	server.close();
	console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
	process.exit(failed ? 1 : 0);
})();
