(function () {
	function getGiscusTheme() {
		const theme = document.documentElement.getAttribute("data-theme");
		if (theme === "light") return "noborder_light";
		if (theme === "dark") return "noborder_dark";
		return window.matchMedia("(prefers-color-scheme: dark)").matches
			? "noborder_dark"
			: "noborder_light";
	}

	function sendGiscusTheme() {
		const iframe = document.querySelector("iframe.giscus-frame");
		if (!iframe) return;
		iframe.contentWindow.postMessage(
			{ giscus: { setConfig: { theme: getGiscusTheme() } } },
			"https://giscus.app"
		);
	}

	function init() {
		const giscusContainer = document.getElementById("giscus-comments");
		if (!giscusContainer) return;

		const script = giscusContainer.querySelector("script[data-theme]");
		if (script) {
			script.setAttribute("data-theme", getGiscusTheme());
		}

		const observer = new MutationObserver(sendGiscusTheme);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-theme"],
		});

		window.addEventListener("message", function (event) {
			if (event.origin === "https://giscus.app") {
				sendGiscusTheme();
			}
		});
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", init);
	} else {
		init();
	}
})();
