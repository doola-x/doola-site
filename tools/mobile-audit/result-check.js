// The end-of-game overlay: scripted games with the engine's replies faked, so each
// ending can be reached in a few moves. Screenshots: shots/result-*.png
//   node result-check.js
const puppeteer = require('puppeteer-core');
const path = require('path');
const server = require('./server');

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = process.env.PORT || 8732;
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' };

// [white moves you drag, engine replies (from, to) or 'error'], expected overlay
const GAMES = [
	{ name: 'engine-mated', theme: 'light', you: ['e2e4', 'f1c4', 'd1h5', 'h5f7'], engine: ['e7e5', 'b8c6', 'g8f6'], text: 'i lose!', why: 'checkmate' },
	{ name: 'you-mated', theme: 'dark', you: ['f2f3', 'g2g4'], engine: ['e7e5', 'd8h4'], text: 'i win!', why: 'checkmate' },
	{ name: 'stalemate', theme: 'light',
	  you: ['e2e3', 'd1h5', 'h5a5', 'h2h4', 'a5c7', 'c7d7', 'd7b7', 'b7b8', 'b8c8', 'c8e6'],
	  engine: ['a7a5', 'a8a6', 'h7h5', 'a6h6', 'f7f6', 'e8f7', 'd8d3', 'd3h7', 'f7g6'], text: 'draw!', why: 'stalemate' },
	{ name: 'connection', theme: 'dark', you: ['e2e4'], engine: ['error'], text: 'connection lost!', why: 'refresh' },
];

async function drag(page, uci) {
	const sq = async (s) => {
		const b = await (await page.$(`#board [data-square="${s}"]`)).boundingBox();
		return [b.x + b.width / 2, b.y + b.height / 2];
	};
	const [ax, ay] = await sq(uci.slice(0, 2)), [bx, by] = await sq(uci.slice(2, 4));
	await page.mouse.move(ax, ay); await page.mouse.down(); await page.mouse.move(bx, by, { steps: 6 }); await page.mouse.up();
}

(async () => {
	const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new' });
	let failed = 0;
	const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed++; };
	for (const g of GAMES) {
		const page = await browser.newPage();
		const errors = [];
		page.on('pageerror', (e) => errors.push(e.message));
		const replies = [...g.engine];
		await page.setRequestInterception(true);
		page.on('request', (req) => {
			if (!req.url().startsWith('https://doola.dev/inference')) return req.continue();
			if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: CORS });
			const r = replies.shift();
			if (!r || r === 'error') return req.respond({ status: 500, headers: CORS, body: '' });
			req.respond({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify([r.slice(0, 2), r.slice(2, 4)]) });
		});
		await page.setViewport({ width: 1100, height: 900 });
		await page.evaluateOnNewDocument((t) => localStorage.setItem('doola-theme', t), g.theme);
		await page.goto(`http://localhost:${PORT}/chess.html`, { waitUntil: 'networkidle0' });
		await page.$eval('#board', (b) => b.scrollIntoView({ block: 'center' }));
		for (let i = 0; i < g.you.length; i++) {
			await drag(page, g.you[i]);
			// wait for the engine's reply (or, after the last move, for the game to settle)
			await new Promise((r) => setTimeout(r, 700));
		}
		const r = await page.evaluate(() => {
			const box = document.getElementById('result');
			const cs = getComputedStyle(box);
			return { shown: cs.display !== 'none', text: document.getElementById('result-text').textContent,
			         why: document.getElementById('result-why').textContent, color: cs.color, bg: cs.backgroundColor };
		});
		console.log(`${g.name} (${g.theme}): "${r.text}" / "${r.why}"  colour ${r.color} on ${r.bg}`);
		check(r.shown && r.text === g.text, `shows "${g.text}"`);
		check(r.why.includes(g.why), `reason mentions "${g.why}"`);
		check(r.color === 'rgb(17, 17, 17)', 'dark text on the white card');
		check(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
		await page.screenshot({ path: path.join(__dirname, 'shots', `result-${g.name}.png`) });
		await page.close();
	}
	await browser.close();
	server.close();
	console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
	process.exit(failed ? 1 : 0);
})();
