// Modo cine para YouTube: oscurece todo menos el video.
// Corre como regla JS de PageFix (mundo aislado) con pathPrefix "/watch".

(() => {
  if (window.__pfCine) return;
  window.__pfCine = true;

  const STORE_KEY = "pagefix:youtube-cine";
  const ROOT_CLASS = "pf-cine-on";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const SIDES = ["top", "right", "bottom", "left"];
  const CORNERS = [
    "M3 7V5a2 2 0 0 1 2-2h2",
    "M17 3h2a2 2 0 0 1 2 2v2",
    "M21 17v2a2 2 0 0 1-2 2h-2",
    "M7 21H5a2 2 0 0 1-2-2v-2",
  ];

  let active = false;
  let raf = 0;
  let scrims = [];
  let button = null;
  let theaterBefore = null;
  let path = location.pathname;

  const isWatch = () => location.pathname === "/watch";

  function stored() {
    try {
      return localStorage.getItem(STORE_KEY) === "1";
    } catch {
      return false;
    }
  }

  function remember(on) {
    try {
      localStorage.setItem(STORE_KEY, on ? "1" : "0");
    } catch {
      /* sin storage: el modo vive lo que dure la página */
    }
  }

  function makeIcon() {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "19");
    svg.setAttribute("height", "19");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("aria-hidden", "true");
    const circle = document.createElementNS(SVG_NS, "circle");
    circle.setAttribute("cx", "12");
    circle.setAttribute("cy", "12");
    circle.setAttribute("r", "3");
    svg.append(circle);
    for (const d of CORNERS) {
      const node = document.createElementNS(SVG_NS, "path");
      node.setAttribute("d", d);
      svg.append(node);
    }
    return svg;
  }

  function videoRect() {
    const node = document.querySelector("#movie_player") || document.querySelector("video");
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    if (rect.width < 80 || rect.height < 60) return null;
    return rect;
  }

  function makeScrims() {
    if (scrims.length) return;
    scrims = SIDES.map((side) => {
      const node = document.createElement("div");
      node.className = "pf-cine-scrim";
      node.dataset.side = side;
      node.setAttribute("aria-hidden", "true");
      node.addEventListener("click", () => setActive(false));
      document.documentElement.appendChild(node);
      return node;
    });
  }

  function removeScrims() {
    for (const node of scrims) node.remove();
    scrims = [];
  }

  function paint() {
    if (!active) return;
    const rect = videoRect();
    if (rect) {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const x0 = Math.max(0, rect.left);
      const y0 = Math.max(0, rect.top);
      const x1 = Math.min(vw, rect.right);
      const y1 = Math.min(vh, rect.bottom);
      const boxes = {
        top: [0, 0, vw, y0],
        right: [x1, y0, vw - x1, y1 - y0],
        bottom: [0, y1, vw, vh - y1],
        left: [0, y0, x0, y1 - y0],
      };
      for (const node of scrims) {
        const box = boxes[node.dataset.side];
        node.style.width = `${Math.max(0, box[2])}px`;
        node.style.height = `${Math.max(0, box[3])}px`;
        node.style.transform = `translate3d(${box[0]}px, ${box[1]}px, 0)`;
      }
    }
    raf = requestAnimationFrame(paint);
  }

  function ensureButton() {
    if (button) return;
    button = document.createElement("button");
    button.type = "button";
    button.className = "pf-cine-toggle";
    button.append(makeIcon());
    button.addEventListener("click", () => setActive(!active));
    document.documentElement.appendChild(button);
    syncButton();
  }

  function syncButton() {
    if (!button) return;
    const label = active
      ? "Salir del modo cine (Shift+D)"
      : "Modo cine: oscurecer alrededor del video (Shift+D)";
    button.setAttribute("aria-pressed", String(active));
    button.setAttribute("aria-label", label);
    button.title = label;
  }

  function enterTheater() {
    const flexy = document.querySelector("ytd-watch-flexy");
    const size = document.querySelector(".ytp-size-button");
    if (!flexy || !size || size.offsetWidth === 0) {
      theaterBefore = null;
      return;
    }
    theaterBefore = flexy.hasAttribute("theater");
    if (!theaterBefore) size.click();
  }

  function leaveTheater() {
    if (theaterBefore !== false) {
      theaterBefore = null;
      return;
    }
    const flexy = document.querySelector("ytd-watch-flexy");
    const size = document.querySelector(".ytp-size-button");
    if (flexy && flexy.hasAttribute("theater") && size) size.click();
    theaterBefore = null;
  }

  function setActive(next, options = {}) {
    const want = Boolean(next) && isWatch();
    if (want === active) return;
    active = want;
    document.documentElement.classList.toggle(ROOT_CLASS, active);

    if (active) {
      makeScrims();
      ensureButton();
      enterTheater();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(paint);
    } else {
      cancelAnimationFrame(raf);
      raf = 0;
      removeScrims();
      leaveTheater();
    }

    syncButton();
    if (!options.silent) remember(active);
  }

  function onKey(event) {
    if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== "D" && event.key !== "d") return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
    ) {
      return;
    }
    if (!isWatch()) return;
    event.preventDefault();
    setActive(!active);
  }

  function sync() {
    if (location.pathname !== path) {
      path = location.pathname;
      if (isWatch()) {
        ensureButton();
        setActive(stored(), { silent: true });
      } else {
        setActive(false, { silent: true });
        if (button) {
          button.remove();
          button = null;
        }
      }
      return;
    }
    if (isWatch()) ensureButton();
  }

  function boot() {
    document.addEventListener("keydown", onKey, true);
    if (isWatch()) {
      ensureButton();
      if (stored()) setActive(true, { silent: true });
    }
    setInterval(sync, 700);
  }

  boot();
})();
