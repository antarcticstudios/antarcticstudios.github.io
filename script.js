// ============================================================================
//  HIERARCHICAL FILTERING SYSTEM (CREDITS + GENRES)
// ============================================================================

// Unified filter state
const state = {
  credit: {
    broad: null,
    sub: null,
  },
  genre: {
    broad: null,
    sub: null,
  }
};

// DOM references
const trackListEl = document.getElementById("track-list");
const filterButtonsEl = document.getElementById("filter-buttons");
const subCreditButtonsEl = document.getElementById("sub-credit-buttons");

const genreButtonsEl = document.getElementById("genre-buttons");
const subGenreButtonsEl = document.getElementById("sub-genre-buttons");

const clearWrapper = document.getElementById("clear-filters-wrapper");
const player = document.getElementById("player");

let currentPlayingEl = null;
let currentPlayingFile = null;
let filteredTracks = [];


// ============================================================================
//  TRACK MATCHING
// ============================================================================
function trackMatches(track, state) {
  const { credit, genre } = state;

  const broadCreditMatch =
    !credit.broad || track.creditsBroad.includes(credit.broad);

  const subCreditMatch =
    !credit.sub || track.credits.includes(credit.sub);

  const broadGenreMatch =
    !genre.broad || track.genresBroad.includes(genre.broad);

  const subGenreMatch =
    !genre.sub || track.genres.includes(genre.sub);
  
  

  return broadCreditMatch && subCreditMatch && broadGenreMatch && subGenreMatch && isLive(track);
}

function getFilteredTracks() {
  return tracks.filter(track => trackMatches(track, state));
}


// ============================================================================
//  CATEGORY RENDERING (UNIFIED FOR CREDITS + GENRES)
// ============================================================================

function renderCategory(type) {
  const isCredit = type === "credit";
  const hierarchyRoot = isCredit ? heirarchy.creditsBroad : heirarchy.genresBroad;

  const broadContainer = isCredit ? filterButtonsEl : genreButtonsEl;
  const subContainer = isCredit ? subCreditButtonsEl : subGenreButtonsEl;

  const otherType = isCredit ? "genre" : "credit";

  broadContainer.innerHTML = "";
  subContainer.innerHTML = "";

  // --- Render broad buttons ---
  Object.keys(hierarchyRoot).forEach(broad => {

    // Hide if this broad category gives no possible matches
    const hasMatches = tracks.some(track =>
      trackMatches(track, {
        ...state,
        [type]: { broad, sub: null },
      })
    );
    if (!hasMatches) return;

    const btn = document.createElement("button");
    btn.textContent = broad;
    btn.classList.toggle("active", state[type].broad === broad);

    btn.onclick = () => {
      state[type].broad = state[type].broad === broad ? null : broad;
      state[type].sub = null;
      if (type === "credit") {
        gtag("event", "filter_tracks_credit", {
          credit: state.credit.broad,
        });
      } else {
        gtag("event", "filter_tracks_genre", {
          genre: state.genre.broad,
        });
      }

      updateURLParams();

      renderCategory(type);
      renderCategory(otherType);
      renderTracks();
      updateClearButton();
    };

    broadContainer.appendChild(btn);
  });

  // No active broad = stop (no sub-buttons rendered)
  const activeBroad = state[type].broad;
  if (!activeBroad) return;

  // --- Render sub buttons ---
  const subs = hierarchyRoot[activeBroad];

  // Only one subitem? Hide subcategory buttons entirely
  if (subs.length <= 1) {
    state[type].sub = null;
    return;
  }

  subs.forEach(sub => {

    const hasMatches = tracks.some(track =>
      trackMatches(track, {
        ...state,
        [type]: { ...state[type], sub },
      })
    );
    if (!hasMatches) return;

    const btn = document.createElement("button");
    btn.textContent = sub;
    btn.classList.toggle("active", state[type].sub === sub);

    btn.onclick = () => {
      state[type].sub = (state[type].sub === sub ? null : sub);
      // --- GTAG TRACKING ---
      if (type === "credit") {
        gtag("event", "filter_tracks_credit_sub", {
          sub_credit: state.credit.sub,
        });
      } else {
        gtag("event", "filter_tracks_genre_sub", {
          sub_genre: state.genre.sub,
        });
      }
      // UPDATE URL
      updateURLParams();
      renderCategory(type);
      renderCategory(otherType);
      renderTracks();
      updateClearButton();
    };

    subContainer.appendChild(btn);
  });
}

function updateURLParams() {
  const params = new URLSearchParams();

  if (state.credit.broad) params.set("credit_broad", state.credit.broad);
  if (state.credit.sub)   params.set("credit_sub", state.credit.sub);

  if (state.genre.broad) params.set("genre_broad", state.genre.broad);
  if (state.genre.sub)   params.set("genre_sub", state.genre.sub);

  const query = params.toString();
  const hash = window.location.hash || "#portfolio";

  window.history.replaceState({}, "", `${window.location.pathname}?${query}${hash}`);
}

function loadFiltersFromURL() {
  const params = new URLSearchParams(window.location.search);

  state.credit.broad = params.get("credit_broad");
  state.credit.sub   = params.get("credit_sub");

  state.genre.broad = params.get("genre_broad");
  state.genre.sub   = params.get("genre_sub");
}


function isLive(track) {
  if (track.ttl) {
    var q = new Date();
    var m = q.getMonth() + 1;
    var y = q.getFullYear();
    var d = q.getDate();
    var today = `${y}-${m}-${d}`; 
    var todayDate = new Date(today);
    var ttlDate = new Date(track.ttl);
    if (todayDate < ttlDate) {
      return false;
    }
  }
  return true;
}


// ============================================================================
//  TRACK RENDERING
// ============================================================================
function renderTracks() {
  trackListEl.innerHTML = "";

  filteredTracks = getFilteredTracks();

  filteredTracks.forEach(track => {
    const div = document.createElement("div");
    div.className = "track";
    div.dataset.file = track.file;   // <--- desktop version of the fix
    if (!isLive(track)) {
      return; // Skip rendering if not live yet
    }
       
    

    track.ttl

    div.innerHTML = `
      <!-- Desktop carousel card -->
      <div class="track-desktop">
        <img src="${track.artwork}" alt="${track.title}" width="640" height="640" loading="lazy" decoding="async">
        <div class="track-details">
          <div class="track-title">${track.title}</div>
          <div class="track-credits">${track.credits.join(", ")}</div>
          <div class="track-genres"><strong>Genres:</strong> ${track.genres.join(", ")}</div>
          ${track.disclaimer ? `<div class="track-disclaimer">${track.disclaimer}</div>` : ""}
        </div>
      </div>
    `;
    

    div.onclick = () => {
      const same = player.src.includes(track.file);

      if (same) {
        player.paused ? player.play() : player.pause();
      } else {
        playSpecificTrack(track);
      }

      if (currentPlayingEl) currentPlayingEl.classList.remove("playing");
      div.classList.add("playing");
      currentPlayingEl = div;
    };

    if (track.file === currentPlayingFile) {
      div.classList.add("playing");
      currentPlayingEl = div;
    }

    trackListEl.appendChild(div);
  });

  // MOBILE PLAYLIST VERSION
  const mobileList = document.getElementById("mobile-track-list");
  mobileList.innerHTML = "";

  filteredTracks.forEach(track => {
    const row = document.createElement("div");
    row.className = "mobile-track-row";
    row.dataset.file = track.file;   // <--- important

    row.innerHTML = `
      <img class="mobile-track-art" src="${track.artwork}" alt="${track.title}" loading="lazy" decoding="async">
      <div class="mobile-track-text">
        <div class="mobile-track-title">${track.title}</div>
        <div class="mobile-track-artist">${track.credits.join(", ")}</div>
        ${track.disclaimer ? `<div class="mobile-track-disclaimer">${track.disclaimer}</div>` : ""}
      </div>
      <div class="mobile-track-indicator"><i class="fas fa-play"></i></div>
    `;

    row.onclick = () => {
      const same = player.src.includes(track.file);

      if (same) {
        // Pause if playing, play if paused
        player.paused ? player.play() : player.pause();
      } else {
        // New track
        playSpecificTrack(track);
      }

      // Update visual highlighting
      document.querySelectorAll(".mobile-track-row")
        .forEach(r => r.classList.remove("playing"));

      row.classList.add("playing");
    };
    if (track.file === currentPlayingFile) {
      row.classList.add("playing");
    }

    mobileList.appendChild(row);
  });

  updateClearButton();
}


// ============================================================================
//  CLEAR FILTERS
// ============================================================================
function updateClearButton() {
  const anyActive =
    state.credit.broad ||
    state.credit.sub ||
    state.genre.broad ||
    state.genre.sub;

  clearWrapper.style.display = anyActive ? "block" : "none";
}

document.getElementById("clear-filters").onclick = () => {
  state.credit.broad = null;
  state.credit.sub = null;
  state.genre.broad = null;
  state.genre.sub = null;

  updateURLParams();


  renderCategory("credit");
  renderCategory("genre");
  renderTracks();
  updateClearButton();
};


// ============================================================================
//  AUDIO PLAYER + TRACK NAVIGATION
// ============================================================================
player.addEventListener("play", () => {
  const cards = document.querySelectorAll(".track");
  //cards.forEach(card => card.classList.remove("playing"));



  // DESKTOP: apply correct highlight
  const desktopMatch = [...document.querySelectorAll(".track")]
    .find(card => card.dataset.file === currentPlayingFile);

  if (desktopMatch) desktopMatch.classList.add("playing");
});

player.addEventListener("ended", () => {
  if (!filteredTracks || filteredTracks.length === 0) return;

  const index = filteredTracks.findIndex(t => t.file === currentPlayingFile);
  const nextIndex = (index + 1) % filteredTracks.length;

  playSpecificTrack(filteredTracks[nextIndex]);
});

function playSpecificTrack(track) {
  player.src = track.file;
  player.play();
  currentPlayingFile = track.file;


  gtag("event", "play_track", {
        track_title: track.title,
        artist: track.artist,
        credits: track.credits.join(", "),
        genres: track.genres.join(", ")
  });

  const card = [...document.querySelectorAll(".track")]
    .find(c => c.dataset.file === track.file);

  if (card) {
    card.classList.add("playing");
    currentPlayingEl = card;
  }
  // Update mobile playing highlight
  document.querySelectorAll(".mobile-track-row")
    .forEach(r => r.classList.remove("playing"));

  const active = [...document.querySelectorAll(".mobile-track-row")]
    .find(r => r.innerHTML.includes(track.title));

  if (active) active.classList.add("playing");

  // Update mobile highlight
  document.querySelectorAll(".mobile-track-row")
    .forEach(r => r.classList.remove("playing"));

  const activeMobile = [...document.querySelectorAll(".mobile-track-row")]
    .find(r => r.dataset.file === track.file);

  if (activeMobile) activeMobile.classList.add("playing");
}

player.addEventListener("play", () => {
  // DESKTOP highlight
  document.querySelectorAll(".track").forEach(card =>
    card.classList.remove("playing")
  );

  const desktopMatch = [...document.querySelectorAll(".track")]
    .find(card => card.innerHTML.includes(currentPlayingFile));

  renderTracks();

  if (desktopMatch) desktopMatch.classList.add("playing");

  // MOBILE highlight
  document.querySelectorAll(".mobile-track-row")
    .forEach(row => row.classList.remove("playing"));

  const mobileMatch = [...document.querySelectorAll(".mobile-track-row")]
    .find(row => row.dataset.file === currentPlayingFile);

  if (mobileMatch) mobileMatch.classList.add("playing");
});


// ============================================================================
//  DRAG SCROLL
// ============================================================================
function enableDragScroll(containerId) {
  const container = document.getElementById(containerId);
  let isDown = false;
  let startX;
  let scrollLeft;

  container.addEventListener('mousedown', e => {
    isDown = true;
    startX = e.pageX;
    scrollLeft = container.scrollLeft;
  });

  container.addEventListener('mouseleave', () => isDown = false);
  container.addEventListener('mouseup', () => isDown = false);

  container.addEventListener('mousemove', e => {
    if (!isDown) return;
    e.preventDefault();
    const x = e.pageX;
    const walk = (x - startX) * 1.5;
    container.scrollLeft = scrollLeft - walk;
  });
}
enableDragScroll("track-list");

function scrollTracks(direction) {
  const container = document.getElementById("track-list");
  const amount = container.clientWidth * 0.8; // nice smooth scroll
  container.scrollBy({
    left: direction * amount,
    behavior: "smooth"
  });
}

// ============================================================================
//  GALLERY (unchanged)
// ============================================================================
/*function renderGallery() {
  const container = document.getElementById("gallery-container");
  container.innerHTML = "";

  galleryImages.forEach((img, index) => {
    const div = document.createElement("div");
    div.className = "carousel-item";
    div.onclick = () => openLightbox(index);
    div.innerHTML = `<img src="${img.src}" alt="${img.caption}"><p>${img.caption}</p>`;
    container.appendChild(div);
  });
}*/

function openLightbox(index) {
  const item = galleryImages[index];
  document.getElementById("lightbox-img").src = item.src;
  document.getElementById("lightbox-caption").textContent = item.caption;
  document.getElementById("lightbox").style.display = "flex";
}

function closeLightbox() {
  document.getElementById("lightbox").style.display = "none";
}


// ============================================================================
//  UTILITY + INITIALIZATION
// ============================================================================
function roundToNearest5(num) {
  return Math.floor(num / 5) * 5;
}

function updateInstrumentYears() {
  const y = new Date().getFullYear();
  document.getElementById('years-keys').textContent = `${roundToNearest5(y - 1998)} years`;
  document.getElementById('years-sax').textContent = `${roundToNearest5(y - 2007)} years`;
}
updateInstrumentYears();

//renderGallery();

// ============================================================================
//  GOOGLE REVIEWS (self-hosted; replaces the old Elfsight widget)
//  reviews.json is refreshed hourly by .github/workflows/google-reviews.yml.
//  It is fetched only when the visitor scrolls near #reviews, rendered into
//  .review-card elements, then paginated into a carousel. All display options are
//  data-* attributes on .google-reviews, filled from content.json's reviewsDisplay
//  (editor: Content → Reviews). Each page is a grid of data-columns × data-rows
//  cards on desktop, data-columns-mobile × data-rows-mobile at ≤768px; text is
//  clamped to data-max-lines / data-max-lines-mobile (0 = never); data-show-photos/-date/-links toggle
//  those parts of each card; data-min-rating hides reviews below that many stars
//  and data-hidden (space-separated review ids) hides individual reviews; data-links
//  ("id url" pairs from the editor) sets a review's Google link, overriding reviews.json;
//  auto-advancing every data-autoplay-seconds (0 = off).
//  Review text comes from the public, so it is only ever set via textContent.
// ============================================================================
(function initGoogleReviews() {
  const section = document.getElementById("reviews");
  const mount = section && section.querySelector(".google-reviews");
  if (!mount) return;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const safeUrl = u => (typeof u === "string" && /^https:\/\//.test(u) ? u : "");
  const link = (href, cls, text) => {
    const a = el("a", cls, text);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener";
    return a;
  };
  // Display options (template renders booleans as "true"/"false"; empty = default).
  const flag = (v, d) => (v === "true" ? true : v === "false" ? false : d);
  const opts = {
    photos: flag(mount.dataset.showPhotos, true),
    date: flag(mount.dataset.showDate, false),
    links: flag(mount.dataset.showLinks, false),
  };
  // Lines of text before "Read more": desktop / phones (phones fall back to desktop; 0 = never clamp).
  const lineSetting = v => { const n = parseInt(v, 10); return n >= 0 ? n : null; };
  const lines = { desktop: lineSetting(mount.dataset.maxLines), mobile: lineSetting(mount.dataset.maxLinesMobile) };
  function applyClamp(isMobile) {
    const n = isMobile && lines.mobile !== null ? lines.mobile : lines.desktop;
    mount.classList.toggle("no-clamp", n === 0);
    if (n > 0) mount.style.setProperty("--review-lines", n);
    else mount.style.removeProperty("--review-lines"); // CSS default (7)
  }

  const relTime = iso => {
    const t = Date.parse(iso);
    if (!t || !window.Intl || !Intl.RelativeTimeFormat) return "";
    const fmt = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
    const days = Math.round((t - Date.now()) / 86400000);
    if (days > -30) return fmt.format(days, "day");
    if (days > -365) return fmt.format(Math.round(days / 30.4), "month");
    return fmt.format(Math.round(days / 365), "year");
  };

  const stars = rating => {
    const r = Math.round(Number(rating) || 0);
    const s = el("span", "review-stars", "★".repeat(r) + "☆".repeat(Math.max(0, 5 - r)));
    s.setAttribute("aria-label", r + " out of 5 stars");
    return s;
  };
  // Links the owner pasted in the editor (data-links: "id url id url …"); they win over reviews.json.
  const ownerLinks = new Map();
  const linkParts = (mount.dataset.links || "").split(/\s+/).filter(Boolean);
  for (let i = 0; i + 1 < linkParts.length; i += 2) if (safeUrl(linkParts[i + 1])) ownerLinks.set(linkParts[i], linkParts[i + 1]);

  // With links on, the name opens the review on Google Maps when its exact link is known
  // (owner's link, else r.url), otherwise the profile's list of reviews (fallbackUrl).
  function card(r, fallbackUrl) {
    const c = el("article", "review-card");

    const head = el("div", "review-head");
    const photo = opts.photos && safeUrl(r.authorPhoto);
    if (photo) {
      const img = el("img", "review-avatar");
      img.src = photo;
      img.alt = "";
      img.width = img.height = 40;
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer"; // Google's avatar CDN refuses some referrers
      img.onerror = () => img.remove();
      head.appendChild(img);
    }
    const who = el("div", "review-who");
    const href = opts.links && (ownerLinks.get(r.id) || safeUrl(r.url) || fallbackUrl);
    who.appendChild(href ? link(href, "review-name", r.author) : el("span", "review-name", r.author));
    const when = opts.date && relTime(r.publishTime);
    if (when) who.appendChild(el("span", "review-date", when));
    head.appendChild(who);
    c.appendChild(head);

    c.appendChild(stars(r.rating));

    const text = el("p", "review-text", r.text);
    c.appendChild(text);
    const more = el("button", "review-more", "Read more");
    more.type = "button";
    more.hidden = true;
    more.onclick = () => {
      const open = c.classList.toggle("expanded");
      more.textContent = open ? "Show less" : "Read more";
    };
    c.appendChild(more);
    return c;
  }

  // Show "Read more" only on cards whose text is actually clamped.
  function markOverflow(root) {
    root.querySelectorAll(".review-card").forEach(c => {
      const t = c.querySelector(".review-text");
      const b = c.querySelector(".review-more");
      if (t && b && !c.classList.contains("expanded")) b.hidden = t.scrollHeight <= t.clientHeight + 1;
    });
  }

  function summary(place) {
    const s = el("div", "reviews-summary");
    if (place.rating) {
      s.appendChild(el("span", "reviews-score", Number(place.rating).toFixed(1)));
      s.appendChild(stars(place.rating));
      if (place.count) s.appendChild(el("span", "reviews-count", place.count + " Google review" + (place.count === 1 ? "" : "s")));
    }
    if (safeUrl(place.writeReviewUrl)) {
      const actions = el("div", "reviews-links");
      actions.appendChild(link(place.writeReviewUrl, "reviews-cta", "Leave a review"));
      s.appendChild(actions);
    }
    return s;
  }

  function carousel(host, cards) {
    const num = (v, d) => Math.max(1, parseInt(v, 10) || d);
    const ds = mount.dataset;
    const layout = {
      desktop: { cols: num(ds.columns, 3), rows: num(ds.rows, 2) },
      mobile: { cols: num(ds.columnsMobile, 1), rows: num(ds.rowsMobile, 2) },
    };
    const rawSec = parseFloat(mount.dataset.autoplaySeconds);
    const autoplayMs = (Number.isFinite(rawSec) ? rawSec : 12) * 1000;
    const mql = window.matchMedia("(max-width: 768px)");
    let stopTimer = null;

    function render() {
      if (stopTimer) { stopTimer(); stopTimer = null; }
      host.replaceChildren();
      applyClamp(mql.matches); // before markOverflow() below measures the cards
      const { cols, rows } = mql.matches ? layout.mobile : layout.desktop;
      const perPage = cols * rows;
      host.style.setProperty("--review-cols", cols);

      // Balanced pages: as few pages as fit perPage, reviews spread evenly
      // (e.g. 14 at 6/page → 5 + 5 + 4), each review shown exactly once.
      const pages = [];
      const pageCount = Math.ceil(cards.length / perPage);
      const base = Math.floor(cards.length / pageCount);
      const extra = cards.length % pageCount;
      for (let p = 0, start = 0; p < pageCount; p++) {
        const size = base + (p < extra ? 1 : 0);
        pages.push(cards.slice(start, start + size));
        start += size;
      }

      const grid = list => {
        const g = el("div", "reviews-grid");
        list.forEach(c => g.appendChild(c));
        return g;
      };

      if (pages.length === 1) {
        host.appendChild(grid(pages[0]));
        markOverflow(host);
        return;
      }

      const track = el("div", "rc-track");
      pages.forEach(list => {
        const slide = el("div", "rc-slide");
        slide.appendChild(grid(list));
        track.appendChild(slide);
      });
      const viewport = el("div", "rc-viewport");
      viewport.appendChild(track);

      const mkBtn = (cls, label, text) => {
        const b = el("button", "vc-btn " + cls, text);
        b.type = "button";
        b.setAttribute("aria-label", label);
        return b;
      };
      const prev = mkBtn("prev", "Previous reviews", "←");
      const next = mkBtn("next", "Next reviews", "→");
      const wrap = el("div", "reviews-carousel");
      wrap.append(prev, viewport, next);
      const dotsWrap = el("div", "vc-dots");
      host.append(wrap, dotsWrap);

      let index = 0;
      let timer = null;
      const dots = pages.map((_, i) => {
        const d = el("button", "vc-dot");
        d.type = "button";
        d.setAttribute("aria-label", "Go to review set " + (i + 1));
        d.onclick = () => { go(i); restart(); };
        dotsWrap.appendChild(d);
        return d;
      });
      function go(i) {
        index = (i + pages.length) % pages.length;
        track.style.transform = "translateX(" + (-index * 100) + "%)";
        dots.forEach((d, j) => d.classList.toggle("active", j === index));
      }
      function restart() {
        clearInterval(timer);
        if (autoplayMs > 0) timer = setInterval(() => go(index + 1), autoplayMs);
      }
      prev.onclick = () => { go(index - 1); restart(); };
      next.onclick = () => { go(index + 1); restart(); };
      wrap.addEventListener("mouseenter", () => clearInterval(timer));
      wrap.addEventListener("mouseleave", restart);
      // Pause while a visitor is reading an expanded review.
      wrap.addEventListener("click", e => { if (e.target.closest(".review-more")) clearInterval(timer); });

      go(0);
      restart();
      markOverflow(host);
      stopTimer = () => clearInterval(timer);
    }

    render();
    mql.addEventListener ? mql.addEventListener("change", render) : mql.addListener(render);
  }

  function show(data) {
    const place = (data && data.place) || {};
    const minRating = parseFloat(mount.dataset.minRating) || 1;
    const hiddenIds = new Set((mount.dataset.hidden || "").split(/\s+/).filter(Boolean));
    const reviews = ((data && data.reviews) || [])
      .filter(r => r && !r.hidden && !hiddenIds.has(r.id) && r.text && (Number(r.rating) || 0) >= minRating);
    mount.replaceChildren(summary(place));
    if (!reviews.length) return; // summary links still point visitors at Google
    const host = el("div", "reviews-host");
    mount.appendChild(host);
    const fallbackUrl = safeUrl(place.reviewsUrl) || safeUrl(place.url);
    carousel(host, reviews.map(r => card(r, fallbackUrl)));
  }

  const load = () =>
    fetch("reviews.json", { cache: "no-cache" })
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(show)
      .catch(err => console.warn("Reviews unavailable:", err));

  if (!("IntersectionObserver" in window)) return load();
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(e => e.isIntersecting)) return;
    observer.disconnect();
    load();
  }, { rootMargin: "800px" });
  observer.observe(section);
})();

window.addEventListener("load", () => {
  if (window.location.hash) {
    document.querySelector(window.location.hash)?.scrollIntoView({ behavior: "smooth" });
  }
});


// =============================================
// ROBUST FIX FOR INSTAGRAM/FACEBOOK BROKEN HASHES
// =============================================
(function () {
  const originalURL = window.location.href;
  let extractedHash = null;

  // 1. If URL contains an encoded hash anywhere (failsafe)
  const encodedHashMatch = originalURL.match(/%23([A-Za-z0-9\-_]+)/);
  if (encodedHashMatch) {
    extractedHash = "#" + encodedHashMatch[1];
  }

  // 2. If the browser has a real hash, use it instead
  if (window.location.hash && window.location.hash !== "") {
    extractedHash = window.location.hash;
  }

  // Parse URL for cleanup
  const url = new URL(window.location.href);
  const params = url.searchParams;

  // 3. Remove tracking parameters
  ["fbclid", "brid", "gclid", "utm_source", "utm_medium", "utm_campaign"]
    .forEach(p => params.delete(p));

  // 4. Rebuild cleaned URL
  let cleanURL = window.location.pathname;
  const remaining = params.toString();
  if (remaining) cleanURL += "?" + remaining;

  // IMPORTANT: re-apply hash if we extracted one
  if (extractedHash) cleanURL += extractedHash;

  // 5. Replace URL without reloading
  window.history.replaceState({}, "", cleanURL);

  // 6. Scroll after page loads
  if (extractedHash) {
    window.addEventListener("load", () => {
      const target = document.querySelector(extractedHash);
      if (target) {
        target.scrollIntoView({ behavior: "smooth" });
      }
    });
  }
})();

// INITIAL RENDER
loadFiltersFromURL();
renderCategory("credit");
renderCategory("genre");
renderTracks();
updateClearButton();
