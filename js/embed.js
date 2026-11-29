// full-page embeds for same-origin app pages (the claude artifacts copied into html/*-app.html).
// include with <script defer src="/js/embed.js"></script> and mark the iframe:
//
//   <iframe src="/x-app.html" title="x" data-embed></iframe>
//
// what it does, so the embed reads like the page itself rather than a box inside a page:
//   - sizes the iframe to its content: no inner scrollbar, the site's scrollbar is the only one
//   - stamps the site's theme onto the embedded page's html[data-theme] and follows the toggle
//     (artifact pages already key their colours off data-theme, same as on claude.ai)
//   - in-page #anchor links scroll the site instead of a frame that can't scroll
//   - when the embedded app changes route (hashchange), brings its top back into view
// the app files are never edited for this, so they stay identical to the published artifacts.
(function () {
	const root = document.documentElement;

	function wire(frame) {
		let doc;
		try {
			doc = frame.contentDocument;
		} catch (e) {
			return; // cross-origin: nothing we can do, it stays a fixed-height frame
		}
		if (!doc || !doc.body || doc.location.href === 'about:blank') return; // lazy frame not loaded yet
		if (doc.embedWired) return; // load and the readyState check can both fire for one document
		doc.embedWired = true;
		const win = frame.contentWindow;

		// theme
		const sync = () => doc.documentElement.setAttribute('data-theme', root.getAttribute('data-theme') || 'light');
		sync();
		window.addEventListener('themechange', sync);

		// size: measure the body, not the html element -- html is never shorter than the frame,
		// so measuring it would let the frame grow but never shrink
		doc.documentElement.style.overflow = 'hidden';
		const fit = () => {
			const cs = win.getComputedStyle(doc.body);
			const h = doc.body.getBoundingClientRect().height + parseFloat(cs.marginTop) + parseFloat(cs.marginBottom);
			frame.style.height = Math.ceil(h) + 'px';
		};
		fit();
		const ro = new win.ResizeObserver(fit); // built in the frame's realm so it can watch the frame's body
		ro.observe(doc.body);
		frame.classList.add('fitted');

		const frameTop = () => frame.getBoundingClientRect().top + window.scrollY;

		// anchors
		doc.addEventListener('click', (event) => {
			const a = event.target.closest && event.target.closest('a[href^="#"]');
			if (!a) return;
			const target = doc.getElementById(decodeURIComponent(a.hash.slice(1)));
			if (!target) return; // a route like #/lesson/3, not an anchor: let the app have it
			event.preventDefault();
			window.scrollTo({ top: frameTop() + target.getBoundingClientRect().top - 12, behavior: 'smooth' });
		});

		// routes
		win.addEventListener('hashchange', () => {
			if (frame.getBoundingClientRect().top < 0) window.scrollTo({ top: frameTop() - 12 });
		});
	}

	function init() {
		for (const frame of document.querySelectorAll('iframe[data-embed]')) {
			frame.addEventListener('load', () => wire(frame));
			if (frame.contentDocument && frame.contentDocument.readyState === 'complete') wire(frame);
		}
	}

	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
	else init();
})();
