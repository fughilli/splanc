const viewer = document.querySelector(".viewer");
const body = viewer.querySelector(".viewer-body");
const image = viewer.querySelector(".viewer-image");
const title = viewer.querySelector("#viewer-title");
const previous = viewer.querySelector("[data-previous]");
const next = viewer.querySelector("[data-next]");
const close = viewer.querySelector("[data-close]");
let group = [];
let position = 0;
let opener;

function showCapture(index) {
  const preview = group[index];
  if (!preview) return;
  position = index;
  const thumbnail = preview.querySelector("img");
  title.textContent = thumbnail.alt;
  image.alt = thumbnail.alt;
  image.width = Number(thumbnail.getAttribute("width"));
  image.height = Number(thumbnail.getAttribute("height"));
  image.src = preview.href;
  viewer.classList.toggle("viewer--tall", preview.classList.contains("preview--tall"));
  body.scrollTop = 0;
  const focused = document.activeElement;
  previous.disabled = index === 0;
  next.disabled = index === group.length - 1;
  if (focused.matches(":disabled")) close.focus({ preventScroll: true });
}

document.querySelector("main").addEventListener("click", (event) => {
  const preview = event.target.closest("a.preview");
  if (!preview || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  opener = preview;
  group = Array.from(preview.closest(".cards").querySelectorAll("a.preview"));
  showCapture(group.indexOf(preview));
  viewer.showModal();
});
previous.addEventListener("click", () => showCapture(position - 1));
next.addEventListener("click", () => showCapture(position + 1));
close.addEventListener("click", () => viewer.close());
viewer.addEventListener("click", (event) => { if (event.target === viewer) viewer.close(); });
viewer.addEventListener("close", () => opener.focus({ preventScroll: true }));
viewer.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  showCapture(position + (event.key === "ArrowLeft" ? -1 : 1));
});

function sizeScrollbar(row, bar) {
  const range = row.scrollWidth - row.clientWidth;
  bar.hidden = range <= 0;
  if (bar.hidden) return;
  bar.max = range;
  bar.value = Math.round(row.scrollLeft);
  const thumb = bar.clientWidth * row.clientWidth / row.scrollWidth;
  bar.style.setProperty("--thumb-width", Math.max(36, thumb) + "px");
}
function enableScrollbarDrag(row, bar) {
  let drag;
  function move(event) {
    if (drag?.pointerId !== event.pointerId) return;
    const fraction = (event.clientX - drag.left - drag.grip) / drag.travel;
    bar.value = Math.round(fraction * Number(bar.max));
    row.scrollLeft = bar.valueAsNumber;
  }
  bar.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    bar.focus({ preventScroll: true });
    const bounds = bar.getBoundingClientRect();
    const thumb = parseFloat(bar.style.getPropertyValue("--thumb-width"));
    const travel = bounds.width - thumb;
    if (travel <= 0) return;
    const thumbLeft = bounds.left + travel * row.scrollLeft / Number(bar.max);
    const offset = event.clientX - thumbLeft;
    const grip = offset >= 0 && offset <= thumb ? offset : thumb / 2;
    drag = { pointerId: event.pointerId, left: bounds.left, grip, travel };
    bar.setPointerCapture(event.pointerId);
    move(event);
  });
  bar.addEventListener("pointermove", move);
  bar.addEventListener("lostpointercapture", () => { drag = undefined; });
}
const rowResize = new ResizeObserver(entries => {
  for (const { target: row } of entries) sizeScrollbar(row, row.nextElementSibling);
});
for (const bar of document.querySelectorAll(".row-scroll")) {
  const row = bar.previousElementSibling;
  row.addEventListener("scroll", () => { bar.value = Math.round(row.scrollLeft); }, { passive: true });
  bar.addEventListener("input", () => { row.scrollLeft = bar.valueAsNumber; });
  enableScrollbarDrag(row, bar);
  sizeScrollbar(row, bar);
  rowResize.observe(row);
}

document.documentElement.classList.add("js");

const nav = document.querySelector("#flow-navigation");
const navInner = nav.querySelector(".nav-inner");
const navToggle = document.querySelector(".nav-toggle");

function setNavigation(open) {
  nav.toggleAttribute("data-open", open);
  navToggle.setAttribute("aria-expanded", String(open));
}

function revealCurrentLink() {
  const current = nav.querySelector('[aria-current="location"]') ?? nav.querySelector('[aria-current="page"]');
  if (!current || !navInner.clientHeight) return;
  const viewport = navInner.getBoundingClientRect();
  const item = current.getBoundingClientRect();
  if (item.top < viewport.top) navInner.scrollTop += item.top - viewport.top;
  if (item.bottom > viewport.bottom) navInner.scrollTop += item.bottom - viewport.bottom;
}

navToggle.addEventListener("click", () => {
  const open = !nav.hasAttribute("data-open");
  setNavigation(open);
  if (open) requestAnimationFrame(revealCurrentLink);
});
nav.addEventListener("transitionend", (event) => {
  if (event.propertyName === "grid-template-rows" && nav.hasAttribute("data-open")) {
    revealCurrentLink();
  }
});
nav.addEventListener("click", (event) => {
  const link = event.target.closest("a");
  if (link && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    if (nav.hasAttribute("data-open")) navToggle.focus({ preventScroll: true });
    setNavigation(false);
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && nav.hasAttribute("data-open") && !viewer.open) {
    setNavigation(false);
    navToggle.focus({ preventScroll: true });
  }
});

const jumps = Array.from(nav.querySelectorAll('.nav-children a[href^="#"]'), link => ({
  link,
  section: document.getElementById(link.hash.slice(1)),
}));
const mobile = matchMedia("(max-width: 44rem)");

function updateJumps() {
  const threshold = mobile.matches ? document.querySelector(".sidebar").offsetHeight + 30 : 46;
  const passed = jumps.findLast(({ section }) => section.getBoundingClientRect().top <= threshold);
  const target = document.getElementById(location.hash.slice(1));
  const requested = target && jumps.find(({ section }) =>
    section.contains(target) || target.contains(section)
  );
  const targetTop = target?.getBoundingClientRect().top;
  const visible = requested && targetTop >= 0 && targetTop < innerHeight / 2;
  const active = visible ? requested : passed;
  for (const jump of jumps) {
    if (jump === active) jump.link.setAttribute("aria-current", "location");
    else jump.link.removeAttribute("aria-current");
  }
}

window.addEventListener("scroll", updateJumps, { passive: true });
window.addEventListener("resize", updateJumps);
window.addEventListener("hashchange", updateJumps);
updateJumps();
if (!mobile.matches) requestAnimationFrame(revealCurrentLink);
