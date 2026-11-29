// The resizable board: grip drag, real redraw, moves still work, persistence, reset,
// keyboard, clamps, and no sideways scroll on a phone. Screenshots: shots/resize-*.png
//   node resize-check.js
const puppeteer = require('puppeteer-core');
const path = require('path');
const server = require('./server');

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = process.env.PORT || 8732;
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' };

(async () => {
	const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new' });
	let failed = 0;
	const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed++; };
	const settle = () => new Promise((r) => setTimeout(r, 300));

	for (const vp of [{ width: 1280, height: 1000 }, { width: 390, height: 844, isMobile: true }]) {
		console.log(`chess.html @ ${vp.width}px`);
		const page = await browser.newPage();
		const errors = [];
		page.on('pageerror', (e) => errors.push(e.message));
		await page.setRequestInterception(true);
		page.on('request', (req) => {
			if (!req.url().startsWith('https://doola.dev/inference')) return req.continue();
			if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers: CORS });
			req.respond({ status: 200, headers: CORS, contentType: 'application/json', body: '["e7","e5"]' });
		});
		await page.setViewport(vp);
		await page.goto(`http://localhost:${PORT}/chess.html`, { waitUntil: 'networkidle0' });
		await page.evaluate(() => localStorage.removeItem('doola-board-size'));
		await page.reload({ waitUntil: 'networkidle0' });

		const geo = () => page.evaluate(() => {
			const b = document.getElementById('board').getBoundingClientRect();
			const sq = document.querySelector('#board [data-square="a1"]').getBoundingClientRect();
			const g = document.getElementById('board-grip').getBoundingClientRect();
			return { w: Math.round(b.width), sq: Math.round(sq.width * 10) / 10, gripRight: Math.round(g.right),
			         overflow: document.documentElement.scrollWidth - innerWidth, stored: localStorage.getItem('doola-board-size') };
		});
		const dragGrip = async (dx, dy) => {
			await page.$eval('#board-grip', (g) => g.scrollIntoView({ block: 'center' }));
			const b = await (await page.$('#board-grip')).boundingBox();
			const x = b.x + b.width / 2, y = b.y + b.height / 2;
			await page.mouse.move(x, y); await page.mouse.down();
			await page.mouse.move(x + dx, y + dy, { steps: 10 }); await page.mouse.up();
			await settle();
		};

		const start = await geo();
		console.log(`    default: board ${start.w}px, square ${start.sq}px`);
		check(Math.abs(start.sq * 8 - start.w) <= 10, 'squares fill the board at the default size');
		check(start.gripRight <= vp.width, 'grip is on screen');

		const delta = vp.width >= 900 ? 160 : -90;
		await dragGrip(delta, delta);
		const big = await geo();
		console.log(`    after drag ${delta > 0 ? '+' : ''}${delta}: board ${big.w}px, square ${big.sq}px, stored ${big.stored}`);
		check(Math.abs(big.w - (start.w + delta)) <= 4, 'board followed the grip');
		check(Math.abs(big.sq * 8 - big.w) <= 10, 'squares were redrawn at the new size');
		check(big.stored === String(big.w), 'new size remembered');
		check(big.overflow <= 0, 'no sideways scroll');

		// a move still works on the resized board
		await page.$eval('#board', (b) => b.scrollIntoView({ block: 'center' }));
		const sq = async (s) => { const bb = await (await page.$(`#board [data-square="${s}"]`)).boundingBox(); return [bb.x + bb.width / 2, bb.y + bb.height / 2]; };
		const [ax, ay] = await sq('e2'), [bx, by] = await sq('e4');
		await page.mouse.move(ax, ay); await page.mouse.down(); await page.mouse.move(bx, by, { steps: 8 }); await page.mouse.up();
		await new Promise((r) => setTimeout(r, 900));
		const moved = await page.evaluate(() => ({ e4: !!document.querySelector('#board [data-square="e4"] img[data-piece="wP"]'), e5: !!document.querySelector('#board [data-square="e5"] img[data-piece="bP"]') }));
		check(moved.e4 && moved.e5, 'a move plays on the resized board (e4, engine e5)');
		await page.screenshot({ path: path.join(__dirname, 'shots', `resize-${vp.width}.png`), fullPage: false });

		await page.reload({ waitUntil: 'networkidle0' });
		const again = await geo();
		check(Math.abs(again.w - big.w) <= 1, `size kept after reload (${again.w}px)`);

		await dragGrip(4000, 4000);
		const max = await geo();
		check(max.w <= Math.min(900, vp.width - 16) && max.overflow <= 0, `clamped at the top (${max.w}px)`);
		await dragGrip(-4000, -4000);
		const min = await geo();
		check(min.w === 240, `clamped at the bottom (${min.w}px)`);

		await page.focus('#board-grip');
		await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await settle();
		const keyed = await geo();
		check(keyed.w === 272, `arrow keys resize (${keyed.w}px)`);

		await page.click('#board-grip'); await page.click('#board-grip'); await settle();
		const reset = await geo();
		check(reset.w === start.w && reset.stored === null, `double-tap resets to ${start.w}px and forgets the size`);
		check(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
		await page.close();
	}
	await browser.close();
	server.close();
	console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
	process.exit(failed ? 1 : 0);
})();
