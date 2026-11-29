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

// Give up on the engine after this long and show "connection lost!". The server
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

// The overlay speaks as the engine. Pass null to hide it.
function showResult(text, why) {
	const box = document.getElementById("result");
	if (!box) return;
	box.style.display = text ? "block" : "none";
	document.getElementById("result-text").textContent = text || "";
	document.getElementById("result-why").textContent = why || "";
}

// the engine never answered, or answered nonsense: the game can't go on
function connectionLost() {
	showResult("connection lost!", "the engine stopped answering. refresh to play again.");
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
	if (game.in_checkmate()) {
		// game.turn() is the side that has been mated; the engine plays black
		showResult(game.turn() === 'b' ? "i lose!" : "i win!", "checkmate");
		return;
	}
	let why = "50-move rule";
	if (game.in_stalemate()) why = "stalemate";
	else if (game.in_threefold_repetition()) why = "threefold repetition";
	else if (game.insufficient_material()) why = "not enough material to mate";
	showResult("draw!", why);
}

function askEngine() {
	waitingForEngine = true;
	showResult(null);           // clear any overlay left over from a prior game
	showSpinner(true);

	// fetch has no native timeout — without this a wedged or unreachable
	// server just hangs the spinner forever instead of saying so.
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
			else connectionLost();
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
			connectionLost();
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
		connectionLost();
	})
	.finally(() => {
		clearTimeout(timer);
		waitingForEngine = false;
		showSpinner(false);
		syncCheckButton();
	});
}

// ---- reasoning panel -------------------------------------------------------
// The panel is laid out once in chess.html (five row slots, a reserved summary
// and eval area) and only ever updated in place, so it never changes size and the
// page never jumps. Everything shown comes from the server or Lichess, so it is
// set as text, never as HTML.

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

// one object per fixed row slot, with handles to the parts that change
const slots = [...document.querySelectorAll('#think-rows [data-slot]')].map(function (row) {
	const slot = {
		row,
		uci: null,
		san: row.querySelector('.san'),
		polFill: row.querySelector('.bar.pol i'),
		polText: row.querySelector('.bar.pol span'),
		oddFill: row.querySelector('.bar.odd i'),
		oddText: row.querySelector('.bar.odd span'),
		line: row.querySelector('.line'),
	};
	row.addEventListener('mouseenter', () => highlight(slot.uci));
	row.addEventListener('focus', () => highlight(slot.uci));
	row.addEventListener('mouseleave', () => highlight(null));
	row.addEventListener('blur', () => highlight(null));
	return slot;
});

function fillSlot(slot, c) {
	const row = slot.row;
	if (!c) {
		slot.uci = null;
		row.classList.add('empty');
		row.classList.remove('picked', 'first', 'loses', 'policy-only');
		row.removeAttribute('tabindex');
		row.removeAttribute('title');
		slot.san.textContent = '';
		return;
	}
	const hasValue = c.value !== null && c.value !== undefined;
	slot.uci = c.uci;
	row.classList.remove('empty');
	row.classList.toggle('picked', !!c.picked);
	const loses = hasValue && c.value < 0.02;
	row.classList.toggle('policy-only', !hasValue);
	row.classList.toggle('first', !!c.first_choice);
	row.classList.toggle('loses', loses);
	row.tabIndex = 0;
	slot.san.textContent = c.san;
	const replies = c.line && c.line.length > 1 ? c.line.slice(1).join(' ') : '';
	const tags = [];
	if (c.picked) tags.push('played');
	if (c.first_choice) tags.push('policy\'s first choice');
	if (loses) tags.push('loses');
	row.title = c.san + ': policy ' + pct(c.prior) + (hasValue ? ', odds ' + pct(c.value) : '') +
		(replies ? ', expects ' + replies : '') + (tags.length ? ' (' + tags.join(', ') + ')' : '');
	slot.polFill.style.width = Math.max(1, c.prior * 100) + '%';
	slot.polText.textContent = pct(c.prior);
	slot.oddFill.style.width = hasValue ? Math.max(1, c.value * 100) + '%' : '0';
	slot.oddText.textContent = hasValue ? pct(c.value) : '';
	slot.line.textContent = replies;
}

function renderThinking(trace, playedSan, moveNo) {
	const summary = document.getElementById('think-summary');
	highlight(null);
	const cands = trace && trace.candidates ? trace.candidates : [];
	slots.forEach((slot, i) => fillSlot(slot, cands[i]));
	if (!cands.length) {
		summary.textContent = 'move ' + moveNo + ': played ' + playedSan + '. the server did not send its reasoning for this one.';
		return;
	}
	const first = cands.find(c => c.first_choice);
	const picked = cands.find(c => c.picked);
	const tail = ' (' + [trace.depth ? trace.depth + '-ply' : '', trace.ms !== undefined ? trace.ms + ' ms' : ''].filter(Boolean).join(', ') + ')';
	let text;
	if (trace.reason === 'eval veto' && first && picked) {
		text = 'move ' + moveNo + ': the policy wanted ' + first.san + ' (odds ' + pct(first.value) + '), the eval net vetoed it for ' +
			picked.san + ' (' + pct(picked.value) + ').';
	} else if (trace.mode === 'policy + eval') {
		text = 'move ' + moveNo + ': ' + playedSan + ', the policy\'s pick. nothing else beat it by ' +
			Math.round(trace.veto_margin * 100) + '+ points of odds, so it stands.';
	} else {
		text = 'move ' + moveNo + ': ' + playedSan + ', ' + (trace.reason === 'sampled' ? 'sampled from' : 'the top move of') + ' the policy.';
	}
	summary.textContent = text + tail;
}

// ---- check my eval (Lichess cloud, on demand only) --------------------------

let evalInFlight = false;
let evalCooldownUntil = 0;

const evalOut = document.getElementById('eval-out');
const evalParts = {
	score: evalOut.querySelector('.score'),
	when: evalOut.querySelector('.when'),
	verdict: evalOut.querySelector('.verdict'),
	link: evalOut.querySelector('.eval-link'),
	pvs: [...evalOut.querySelectorAll('.pvs li')],
};

function syncCheckButton() {
	const btn = document.getElementById('check-eval');
	if (!btn) return;
	btn.disabled = evalInFlight || waitingForEngine || Date.now() < evalCooldownUntil;
}

// a message in place of a result: same box, same size. `fen` adds a link that
// opens the position on lichess's analysis board, where stockfish runs in your
// own browser: any position, and no work for this site's server.
function evalMessage(text, fen) {
	evalOut.classList.remove('idle', 'stale');
	evalOut.classList.add('msg');
	evalParts.score.textContent = '';
	evalParts.when.textContent = '';
	evalParts.verdict.textContent = text;
	evalParts.link.hidden = !fen;
	if (fen) evalParts.link.href = 'https://lichess.org/analysis/standard/' + fen.replace(/ /g, '_');
	evalParts.pvs.forEach(li => (li.textContent = ''));
}

// after you move, an eval on screen no longer applies: dim it rather than remove it
function markEvalStale() {
	if (evalOut.classList.contains('idle') || evalOut.classList.contains('stale')) return;
	evalOut.classList.add('stale');
	if (!evalOut.classList.contains('msg')) evalParts.when.textContent = '(previous position)';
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
	evalInFlight = true;
	syncCheckButton();
	evalMessage('asking lichess...');

	fetch(CLOUD_EVAL_URL + '?multiPv=3&fen=' + encodeURIComponent(fen))
	.then(res => {
		if (res.status === 404) throw { kind: 'miss' };
		if (res.status === 429) throw { kind: 'slow' };
		if (!res.ok) throw { kind: 'down' };
		return res.json();
	})
	.then(data => {
		if (game.fen() !== fen) return;          // you moved meanwhile; it no longer applies
		const best = data.pvs[0];
		evalOut.classList.remove('idle', 'msg', 'stale');
		evalParts.link.hidden = true;
		evalParts.score.textContent = formatScore(best);
		evalParts.when.textContent = '';
		evalParts.verdict.textContent = verdict(best) + ', depth ' + data.depth;
		evalParts.pvs.forEach((li, i) => {
			const pv = data.pvs[i];
			li.textContent = pv ? formatScore(pv) + '  ' + uciLineToSan(fen, pv.moves, 6) : '';
		});
	})
	.catch(err => {
		if (game.fen() !== fen) return;
		if (err.kind === 'miss') {
			evalMessage('not in lichess\'s cloud cache, which mostly covers openings. stockfish can still look at it:', fen);
		} else if (err.kind === 'slow') {
			evalCooldownUntil = Date.now() + 60000;
			setTimeout(syncCheckButton, 60500);
			evalMessage('lichess asked us to slow down. the button wakes up again in a minute.');
		} else {
			evalMessage('could not reach lichess right now.');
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
	markEvalStale();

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

// ---- resizable board --------------------------------------------------------
// chessboard.js sizes itself from the width of #board whenever board.resize()
// runs, so resizing is: change that width, then call resize(). The size you pick
// is remembered in this browser; double-tap the grip (or press Home) to reset.
const BOARD_KEY = 'doola-board-size';
const BOARD_MIN = 240;
const boardEl = document.getElementById('board');

function boardMax() {
	return Math.min(900, window.innerWidth - 16);
}

function clampBoard(px) {
	return Math.max(BOARD_MIN, Math.min(boardMax(), Math.round(px)));
}

// px === null goes back to the stylesheet default
function setBoardWidth(px, save) {
	boardEl.style.width = px === null ? '' : clampBoard(px) + 'px';
	if (!save) return;
	try {
		if (px === null) localStorage.removeItem(BOARD_KEY);
		else localStorage.setItem(BOARD_KEY, String(clampBoard(px)));
	} catch (e) {
		// no storage: the size just isn't remembered
	}
}

function storedBoardWidth() {
	try {
		const v = parseInt(localStorage.getItem(BOARD_KEY), 10);
		return Number.isFinite(v) ? v : null;
	} catch (e) {
		return null;
	}
}

// apply a remembered size before the board is first drawn
if (storedBoardWidth() !== null) setBoardWidth(storedBoardWidth(), false);

var board = Chessboard('board', {
	draggable: true,
	pieceTheme: PIECE_THEME,
	onDragStart,
	onDrop,
	onSnapEnd,
	position: 'start',
	dropOffBoard: 'snapback'
});

// redraw whenever #board changes width: window resizes and the grip alike
let resizeQueued = false;
new ResizeObserver(function () {
	if (resizeQueued) return;
	resizeQueued = true;
	requestAnimationFrame(function () {
		resizeQueued = false;
		board.resize();
	});
}).observe(boardEl);

// a remembered size might not fit a smaller window: re-clamp it
window.addEventListener('resize', function () {
	const w = storedBoardWidth();
	if (w !== null) setBoardWidth(w, false);
});

const grip = document.getElementById('board-grip');
let gripStart = null;
grip.addEventListener('pointerdown', function (e) {
	e.preventDefault();
	grip.setPointerCapture(e.pointerId);
	grip.classList.add('dragging');
	gripStart = { x: e.clientX, y: e.clientY, w: boardEl.getBoundingClientRect().width, moved: false };
});
grip.addEventListener('pointermove', function (e) {
	if (!gripStart) return;
	// diagonal drag: follow whichever way the pointer moved further
	const dx = e.clientX - gripStart.x, dy = e.clientY - gripStart.y;
	if (Math.abs(dx) + Math.abs(dy) > 3) gripStart.moved = true;
	setBoardWidth(gripStart.w + (Math.abs(dx) > Math.abs(dy) ? dx : dy), false);
});
// two quick taps without moving reset the size. Handled here rather than with
// dblclick: capturing the pointer swallows dblclick, and phones rarely send it.
let lastTap = 0;
function endGrip() {
	if (!gripStart) return;
	const tapped = !gripStart.moved;
	gripStart = null;
	grip.classList.remove('dragging');
	if (tapped) {
		const now = Date.now();
		if (now - lastTap < 400) {
			lastTap = 0;
			setBoardWidth(null, true);
			return;
		}
		lastTap = now;
		return;
	}
	setBoardWidth(boardEl.getBoundingClientRect().width, true);
}
grip.addEventListener('pointerup', endGrip);
grip.addEventListener('pointercancel', endGrip);
grip.addEventListener('keydown', function (e) {
	const w = boardEl.getBoundingClientRect().width;
	if (e.key === 'ArrowRight' || e.key === 'ArrowDown') setBoardWidth(w + 16, true);
	else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') setBoardWidth(w - 16, true);
	else if (e.key === 'Home') setBoardWidth(null, true);
	else return;
	e.preventDefault();
});
