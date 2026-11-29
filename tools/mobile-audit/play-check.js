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

		// stability: the panel must keep one size and never rebuild its elements
		await page.evaluate(() => {
			window.__structural = 0;
			const mo = new MutationObserver((list) => {
				for (const m of list) for (const n of [...m.addedNodes, ...m.removedNodes]) if (n.nodeType === 1) window.__structural++;
			});
			mo.observe(document.querySelector('.think'), { childList: true, subtree: true });
		});
		const geo = () => page.evaluate(() => ({
			panel: Math.round(document.querySelector('.think').getBoundingClientRect().height),
			doc: document.documentElement.scrollHeight,
			boardTop: Math.round(document.getElementById('board').getBoundingClientRect().top + scrollY),
		}));
		const states = [['load', await geo()]];
		const waitReply = (n) => page.waitForFunction((k) => document.querySelectorAll('#think-rows .cand:not(.empty)').length > 0 &&
			/^move (\d+)/.test(document.getElementById('think-summary').textContent) &&
			+document.getElementById('think-summary').textContent.match(/^move (\d+)/)[1] === k && !document.getElementById('check-eval').disabled, { timeout: 20000 }, n);
		const evalDone = () => page.waitForFunction(() => !/asking/.test(document.getElementById('eval-out').textContent), { timeout: 15000 });

		// move 1, but scrolled to the bottom while the reply lands (where a shrink would jump the page)
		await drag(page, 'e2', 'e4');
		const bottom = await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); return scrollY; });
		await waitReply(1);
		await new Promise((r) => setTimeout(r, 500));
		const afterY = await page.evaluate(() => scrollY);
		check(afterY === bottom, `scroll position held while the reply landed (${bottom} -> ${afterY})`);
		states.push(['move 1', await geo()]);

		const panel = await page.evaluate(() => ({
			summary: document.getElementById('think-summary').textContent,
			rows: [...document.querySelectorAll('#think-rows .cand:not(.empty)')].map((r) => r.innerText.replace(/\s+/g, ' ')),
			picked: document.querySelectorAll('#think-rows .cand.picked').length,
		}));
		console.log('    ' + panel.summary);
		panel.rows.forEach((r) => console.log('      ' + r));
		check(panel.rows.length >= 2, `${panel.rows.length} candidate rows`);
		check(panel.picked === 1, 'exactly one row marked played');

		await page.mouse.move(1, 1);   // start outside, so moving onto the row really enters it
		const restH = await page.$eval('.think', (e) => e.getBoundingClientRect().height);
		await page.hover('#think-rows .cand:not(.empty)');
		const hoverH = await page.$eval('.think', (e) => e.getBoundingClientRect().height);
		check(Math.abs(hoverH - restH) < 0.5, `panel keeps its size while hovered (${restH.toFixed(1)} -> ${hoverH.toFixed(1)})`);
		const hi = await page.$$eval('#board .think-hi', (n) => n.map((x) => x.dataset.square));
		check(hi.length === 2, `hover highlights from/to squares (${hi.join(',')})`);
		await page.mouse.move(5, 5);

		await page.click('#check-eval');
		await evalDone();
		console.log('    eval: ' + (await page.$eval('#eval-out', (e) => e.innerText.replace(/\s+/g, ' '))));
		states.push(['eval hit', await geo()]);

		// a quiet off-book move: the old eval goes stale (dimmed, kept), then a cloud miss
		await drag(page, 'a2', 'a3');
		const stale = await page.$eval('#eval-out', (e) => e.classList.contains('stale'));
		check(stale, 'old eval dimmed as stale, not removed');
		await waitReply(2);
		states.push(['move 2 (stale eval)', await geo()]);
		await page.click('#check-eval');
		await evalDone();
		console.log('    eval: ' + (await page.$eval('#eval-out', (e) => e.innerText.replace(/\s+/g, ' '))));
		states.push(['eval miss', await geo()]);

		for (const [name, g] of states) console.log(`    ${name.padEnd(20)} panel ${g.panel}px  page ${g.doc}px  board@${g.boardTop}`);
		const same = (k) => states.every(([, g]) => g[k] === states[0][1][k]);
		check(same('panel'), 'panel height identical in every state');
		check(same('doc'), 'page height identical in every state');
		check(same('boardTop'), 'board never moved');
		const sizes = await page.evaluate(() => [document.querySelector('.think').getBoundingClientRect().height, document.getElementById('board').getBoundingClientRect().height].map(Math.round));
		console.log(`    panel ${sizes[0]}px vs board ${sizes[1]}px`);
		if (vp.width >= 900) check(sizes[0] <= sizes[1] + 40, 'panel about as tall as the board, not taller');
		const structural = await page.evaluate(() => window.__structural);
		check(structural === 0, `no elements added or removed in the panel (${structural})`);
		await page.screenshot({ path: path.join(__dirname, 'shots', `play-${vp.width}-${theme}.png`), fullPage: true });
		check(errors.length === 0, `no errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
		await page.close();
	}
	await browser.close();
	server.close();
	console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
	process.exit(failed ? 1 : 0);
})();
