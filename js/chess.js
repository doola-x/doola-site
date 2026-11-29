import { Chess } from 'https://cdnjs.cloudflare.com/ajax/libs/chess.js/0.13.4/chess.min.js';

const ENGINE_URL = 'https://doola.dev/inference';
// Stockfish evals from Lichess's cloud cache. Only called when you press
// "check my eval" -- never automatically -- and one request at a time, which is
// what Lichess asks of API users. CORS is open, so the browser calls it directly.
const CLOUD_EVAL_URL = 'https://lichess.org/api/cloud-eval';

// The library default is the RELATIVE path "img/chesspieces/wikipedia/...",
// which resolves against the page URL rather than the site root. Every other
// asset in chess.html is absolute, so pin this the same way.
const PIECE_THEME = '/img/chesspieces/wikipedia/{piece}.png';

// chessboard.js redraws by destroying every piece <img> and rebuilding them
// (drawPositionInstant). That happens twice a turn — once when your drop
// settles, once when the engine's move animation finishes. Recreated <img>
// elements have to be decoded before they paint, and a cold cache means a
// frame of empty board each time, which is the flicker. Warm all twelve once
// at startup so the rebuild is instant.
function preloadPieces() {
	['wK', 'wQ', 'wR', 'wB', 'wN', 'wP',
	 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP'].forEach(function (piece) {
		const img = new Image();
		img.src = PIECE_THEME.replace('{piece}', piece);
	});
}
preloadPieces();

// Give up on the engine after this long and show the resign modal. The server
// answers in well under a second when healthy, so anything near this means it
// is wedged, restarting, or unreachable.
const ENGINE_TIMEOUT_MS = 10000;

var game = new Chess();

// You play white, the engine answers as black. Set while a request is in
// flight so you can't move for the engine while it is still thinking.
let waitingForEngine = false;

// Set by onDrop, consumed by onSnapEnd — see needsFullResync.
let resyncOnSnap = false;

function showSpinner(on) {
	const spinner = document.getElementById("loader");
	if (spinner) spinner.style.display = on ? "block" : "none";
}

function setResigns(on) {
	const resigns = document.getElementById("resigns");
	if (resigns) resigns.style.display = on ? "block" : "none";
}

// After your own drag, chessboard.js has already placed the piece on the target
// square, so a normal move needs no redraw at all. Three move types do, because
// the drag only moved one piece: castling also moves a rook, promotion swaps
// the piece for a different one, and en passant removes a pawn that is not on
// the target square. chess.js flags: k/q castle, p promotion, e en passant.
function needsFullResync(move) {
	return /[epkq]/.test(move.flags);
}

function reportGameOver() {
	if (!game.in_checkmate()) {
		console.log('draw');
		return;
	}
	// game.turn() is the side that has been mated. "i resign!" is the engine
	// talking, so only show it when the engine is the one that lost — popping
	// it when you get mated would have it conceding a game it just won.
	const engineMated = game.turn() === 'b';
	console.log(engineMated ? 'engine checkmated' : 'you were checkmated');
	if (engineMated) setResigns(true);
}

function askEngine() {
	waitingForEngine = true;
	setResigns(false);          // clear any modal left over from a prior game
	showSpinner(true);

	// fetch has no native timeout — without this a wedged or unreachable
	// server just hangs the spinner forever instead of resigning.
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), ENGINE_TIMEOUT_MS);

	fetch(ENGINE_URL, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		// explain: the server also sends how it chose the move (older servers ignore it)
		body: JSON.stringify({ fen: game.fen(), explain: true }),
		signal: controller.signal
	})
	.then(response => {
		if (!response.ok) {
			throw new Error('Network response was not ok: ' + response.statusText);
		}
		return response.json();
	})
	.then(reply => {
		// New servers answer {move, trace}; older ones just the move.
		const data = reply && !Array.isArray(reply) && typeof reply === 'object' ? reply.move : reply;
		const trace = reply && reply.trace ? reply.trace : null;
		// The server sends "" when the game is over, it has no legal move,
		// or the FEN was rejected. Without this we build
		// "undefined-undefined", game.move() returns null, and reading
		// .flags off it throws — so checkmate looked like a frozen board.
		if (!data || data.length < 2) {
			if (game.game_over()) reportGameOver();
			else setResigns(true);
			return;
		}

		// data[2] is the promotion piece, present only on promotions.
		const move = game.move({
			from: data[0],
			to: data[1],
			promotion: data[2] || 'q'
		});
		if (move === null) {
			console.error('engine sent an illegal move:', data, 'for', game.fen());
			setResigns(true);
			return;
		}

		// board.move() is just board.position() with the target computed from
		// the move, so there is nothing cheaper about it. Drive from game
		// state instead — that way the board can never drift from the rules
		// engine, and castling/promotion/en passant need no special case.
		board.position(game.fen());
		renderThinking(trace, move.san, Math.ceil(game.history().length / 2));
		if (game.game_over()) reportGameOver();
	})
	.catch(error => {
		if (error.name === 'AbortError') {
			console.warn('engine timed out after ' + ENGINE_TIMEOUT_MS + 'ms');
		} else {
			console.error('Error: ', error);
		}
		setResigns(true);
	})
	.finally(() => {
		clearTimeout(timer);
		waitingForEngine = false;
		showSpinner(false);
		syncCheckButton();
	});
}

// ---- reasoning panel -------------------------------------------------------
// Everything shown here comes from the server or Lichess, so it is set as text,
// never as HTML.

function el(tag, cls, text) {
	const e = document.createElement(tag);
	if (cls) e.className = cls;
	if (text !== undefined) e.textContent = text;
	return e;
}

function pct(x) {
	return Math.round(x * 100) + '%';
}

function highlight(uci) {
	document.querySelectorAll('#board .think-hi').forEach(sq => sq.classList.remove('think-hi'));
	if (!uci) return;
	[uci.slice(0, 2), uci.slice(2, 4)].forEach(function (sq) {
		const node = document.querySelector('#board [data-square="' + sq + '"]');
		if (node) node.classList.add('think-hi');
	});
}

function renderThinking(trace, playedSan, moveNo) {
	const summary = document.getElementById('think-summary');
	const rows = document.getElementById('think-rows');
	rows.textContent = '';
	highlight(null);
	if (!summary) return;
	if (!trace || !trace.candidates || !trace.candidates.length) {
		summary.textContent = 'move ' + moveNo + ': played ' + playedSan + '. the server did not send its reasoning for this one.';
		return;
	}
	const cands = trace.candidates;
	const first = cands.find(c => c.first_choice);
	const picked = cands.find(c => c.picked);
	const tail = (trace.depth ? ' ' + trace.depth + '-ply search' : '') + (trace.ms !== undefined ? ', ' + trace.ms + ' ms.' : '.');
	let text;
	if (trace.reason === 'eval veto' && first && picked) {
		text = 'move ' + moveNo + ': the policy wanted ' + first.san + ', but the eval net gave it ' + pct(first.value) +
			' odds against ' + pct(picked.value) + ' for ' + picked.san + ', so it played ' + picked.san + ' instead.';
	} else if (trace.mode === 'policy + eval') {
		text = 'move ' + moveNo + ': played ' + playedSan + ', the policy\'s first choice. no other candidate was better by more than ' +
			Math.round(trace.veto_margin * 100) + ' points of odds, so the eval net let it stand.';
	} else {
		text = 'move ' + moveNo + ': played ' + playedSan + ', ' + (trace.reason === 'sampled' ? 'sampled from' : 'the top move of') + ' the policy.';
	}
	summary.textContent = text + tail;

	cands.forEach(function (c) {
		const row = el('div', 'cand' + (c.picked ? ' picked' : ''));
		row.setAttribute('role', 'listitem');
		row.tabIndex = 0;
		row.appendChild(el('span', 'san', c.san));
		const tags = [];
		if (c.picked) tags.push('played');
		if (c.first_choice) tags.push('policy\'s first choice');
		if (c.value !== null && c.value !== undefined && c.value < 0.02) tags.push('loses');
		row.appendChild(el('span', 'tags', tags.join(' \u00b7 ')));

		const pol = el('div', 'bar pol');
		const pi = el('i'); pi.style.width = Math.max(1, c.prior * 100) + '%';
		pol.append(pi, el('span', '', 'policy ' + pct(c.prior)));
		row.appendChild(pol);
		if (c.value !== null && c.value !== undefined) {
			const odd = el('div', 'bar odd');
			const oi = el('i'); oi.style.width = Math.max(1, c.value * 100) + '%';
			odd.append(oi, el('span', '', 'odds ' + pct(c.value)));
			row.appendChild(odd);
		}
		if (c.line && c.line.length > 1) row.appendChild(el('span', 'line', 'expects ' + c.line.slice(1).join(' ')));

		row.addEventListener('mouseenter', () => highlight(c.uci));
		row.addEventListener('focus', () => highlight(c.uci));
		row.addEventListener('mouseleave', () => highlight(null));
		row.addEventListener('blur', () => highlight(null));
		rows.appendChild(row);
	});
}

// ---- check my eval (Lichess cloud, on demand only) --------------------------

let evalInFlight = false;
let evalCooldownUntil = 0;

function syncCheckButton() {
	const btn = document.getElementById('check-eval');
	if (!btn) return;
	btn.disabled = evalInFlight || waitingForEngine || Date.now() < evalCooldownUntil;
}

function clearEval(note) {
	const out = document.getElementById('eval-out');
	if (out) out.textContent = note || '';
}

function formatScore(pv) {
	if (pv.mate !== undefined) return (pv.mate > 0 ? '#' : '#-') + Math.abs(pv.mate);
	const p = pv.cp / 100;
	return (p > 0 ? '+' : '') + p.toFixed(2);
}

function verdict(pv) {
	if (pv.mate !== undefined) return (pv.mate > 0 ? 'white' : 'black') + ' has a forced mate';
	const p = Math.abs(pv.cp) / 100, side = pv.cp > 0 ? 'white' : 'black';
	if (p < 0.3) return 'roughly equal';
	if (p < 1) return side + ' is slightly better';
	if (p < 2.5) return side + ' is better';
	return side + ' is winning';
}

function uciLineToSan(fen, uciMoves, max) {
	const g = new Chess(fen), out = [];
	for (const u of uciMoves.split(' ').slice(0, max)) {
		const m = g.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
		if (!m) break;
		out.push(m.san);
	}
	return out.join(' ');
}

function checkEval() {
	if (evalInFlight || waitingForEngine) return;
	const fen = game.fen();
	const out = document.getElementById('eval-out');
	evalInFlight = true;
	syncCheckButton();
	out.textContent = 'asking lichess...';

	fetch(CLOUD_EVAL_URL + '?multiPv=3&fen=' + encodeURIComponent(fen))
	.then(res => {
		if (res.status === 404) throw { kind: 'miss' };
		if (res.status === 429) throw { kind: 'slow' };
		if (!res.ok) throw { kind: 'down' };
		return res.json();
	})
	.then(data => {
		if (game.fen() !== fen) return;          // you moved meanwhile; it no longer applies
		out.textContent = '';
		const best = data.pvs[0];
		out.appendChild(el('span', 'score', formatScore(best)));
		out.appendChild(el('span', '', verdict(best) + ' (stockfish, depth ' + data.depth + ', white\'s view)'));
		const ol = el('ol');
		data.pvs.forEach(pv => ol.appendChild(el('li', '', formatScore(pv) + '  ' + uciLineToSan(fen, pv.moves, 6))));
		out.appendChild(ol);
	})
	.catch(err => {
		if (game.fen() !== fen) return;
		if (err.kind === 'miss') {
			out.textContent = 'lichess has no cloud eval for this position. its cache only covers positions people have already analysed, mostly openings, so it runs out after the first several moves.';
		} else if (err.kind === 'slow') {
			evalCooldownUntil = Date.now() + 60000;
			setTimeout(syncCheckButton, 60500);
			out.textContent = 'lichess asked us to slow down. the button wakes up again in a minute.';
		} else {
			out.textContent = 'could not reach lichess right now.';
		}
	})
	.finally(() => {
		evalInFlight = false;
		syncCheckButton();
	});
}

document.getElementById('check-eval').addEventListener('click', checkEval);

function onDragStart(source, piece) {
	// Replaces the old `if (piece.startsWith('w'))` wrapper around the fetch.
	// That accepted a black drag and then quietly declined to answer it,
	// leaving the game a move out of step; refusing the drag is clearer.
	if (game.game_over()) return false;
	if (waitingForEngine) return false;
	if (piece.startsWith('b')) return false;
}

function onDrop(source, target, piece) {
	const move = game.move({
		from: source,
		to: target,
		promotion: 'q' // always promote to a queen
	});
	// illegal move
	if (move === null) return 'snapback';
	clearEval();

	// onSnapEnd fires after the drag animation settles; tell it whether this
	// move needs a redraw at all.
	resyncOnSnap = needsFullResync(move);

	if (game.game_over()) {
		reportGameOver();
		return;
	}
	askEngine();
	syncCheckButton();
}

function onSnapEnd() {
	// The drag already put your piece on the target square, so a normal move
	// needs no redraw — repainting all 32 pieces here was the flicker. Only
	// castling, promotion and en passant actually need the board resynced,
	// and onSnapEnd is the right place for it (doing it inside onDrop fights
	// the snap animation).
	if (!resyncOnSnap) return;
	resyncOnSnap = false;
	board.position(game.fen());
}

var board = Chessboard('board', {
	draggable: true,
	pieceTheme: PIECE_THEME,
	onDragStart,
	onDrop,
	onSnapEnd,
	position: 'start',
	dropOffBoard: 'snapback'
});

$(window).resize(board.resize);
