(function () {
	const KEY = "blog_admin";

	function syncAdminUI() {
		const btn = document.getElementById("admin-write-btn");
		if (!btn) return;
		const isAdmin = localStorage.getItem(KEY) === "1";
		btn.hidden = !isAdmin;
	}

	function init() {
		const params = new URLSearchParams(window.location.search);
		if (params.get("admin") === "1") {
			localStorage.setItem(KEY, "1");
		} else if (params.get("admin") === "0") {
			localStorage.removeItem(KEY);
		}

		syncAdminUI();

		// Secret trigger: click the sidebar clover avatar 3 times within 1.5s to toggle admin mode
		const avatar = document.querySelector(".sidebar-avatar");
		if (avatar) {
			let clicks = 0;
			let timer = null;
			avatar.addEventListener("click", function () {
				clicks += 1;
				clearTimeout(timer);
				if (clicks >= 3) {
					clicks = 0;
					const next = localStorage.getItem(KEY) === "1" ? "0" : "1";
					if (next === "1") {
						localStorage.setItem(KEY, "1");
					} else {
						localStorage.removeItem(KEY);
					}
					syncAdminUI();
				} else {
					timer = setTimeout(function () {
						clicks = 0;
					}, 1500);
				}
			});
		}
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", init);
	} else {
		init();
	}
})();
