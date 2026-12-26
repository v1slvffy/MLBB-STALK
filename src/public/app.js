(() => {
  const ALLOWED_IMG_HOSTS = new Set([
    "akmpicture.youngjoygame.com",
    "akmweb.youngjoygame.com",
    "mlbbdex.com",
    "static.wikia.nocookie.net",
  ]);
  const MODE_LABELS = {
    1: "Classic",
    2: "Ranked",
    4: "Brawl",
    9: "Custom",
    12: "Arcade",
    17: "VS AI",
    21: "Survival",
    39: "Magic Chess",
    47: "Magic Chess",
    88: "MCL",
    89: "Tournament",
    164: "Rising",
  };
  const MODE_KEY_LABELS = {
    classic: "Classic",
    ranked: "Ranked",
    brawl: "Brawl",
    custom: "Custom",
    arcade: "Arcade",
    vs_ai: "VS AI",
    survival: "Survival",
    chess: "Chess",
    magic_chess: "Magic Chess",
    mcl: "MCL",
    tournament: "Tournament",
    rising: "Rising",
  };
  const RELATION_LABELS = {
    partner: "Partner / Lover",
    bros: "Bros",
    besties: "Besties",
    confidant: "Confidant",
  };
  const QUALITY_LABELS = {
    common: "Common",
    exceptional: "Exceptional",
    deluxe: "Deluxe",
    exquisite: "Exquisite",
    grand: "Grand",
    legend: "Legend",
  };
  const COLLECTION_CAT_LABELS = {
    cat_1: "Skin Hero",
    cat_2: "Efek Battle",
    cat_3: "Sacred Statue",
    cat_5: "Recall / Spawn",
    cat_6: "Elimination / Kill",
    cat_7: "Notifikasi",
    cat_8: "Emote / Graffiti",
    cat_9: "Avatar / Border",
    cat_10: "Action / Efek",
    cat_11: "Stiker / Emote",
    cat_12: "Border Avatar",
    cat_13: "Profil / Background",
    cat_20: "Item Koleksi Lain",
  };

  const RECENT_KEY = "mlbb_stalk_recent_v1";

  const $ = (id) => document.getElementById(id);
  const form = $("search-form");
  const modeIdBtn = $("mode-id");
  const modeNameBtn = $("mode-name");
  const fieldsId = $("fields-id");
  const fieldsName = $("fields-name");
  const inputId = $("input-id");
  const inputZone = $("input-zone");
  const inputName = $("input-name");
  const btnSubmit = $("btn-submit");
  const recentBar = $("recent-bar");
  const recentList = $("recent-list");
  const btnClearRecent = $("btn-clear-recent");
  const stateEmpty = $("state-empty");
  const stateLoading = $("state-loading");
  const loadingDetail = $("loading-detail");
  const stateError = $("state-error");
  const errorMessage = $("error-message");
  const btnRetry = $("btn-retry");
  const stateSearch = $("state-search");
  const resultRoot = $("result-root");
  const profileHeader = $("profile-header");

  const tabHeroesBtn = $("tab-heroes");
  const tabMatchesBtn = $("tab-matches");
  const tabCollectionBtn = $("tab-collection");
  const tabSocialBtn = $("tab-social");

  const panels = {
    overview: $("panel-overview"),
    heroes: $("panel-heroes"),
    matches: $("panel-matches"),
    collection: $("panel-collection"),
    social: $("panel-social"),
  };
  const tabButtons = [...document.querySelectorAll(".tab")];

  let lastQuery = null;
  let activeTab = "overview";
  let searchMode = "id";

  function setSearchMode(mode) {
    searchMode = mode === "name" ? "name" : "id";
    const isId = searchMode === "id";
    fieldsId.hidden = !isId;
    fieldsName.hidden = isId;
    modeIdBtn.classList.toggle("is-active", isId);
    modeIdBtn.setAttribute("aria-pressed", isId ? "true" : "false");
    modeNameBtn.classList.toggle("is-active", !isId);
    modeNameBtn.setAttribute("aria-pressed", !isId ? "true" : "false");
  }

  modeIdBtn.addEventListener("click", () => {
    setSearchMode("id");
    inputId.focus();
  });
  modeNameBtn.addEventListener("click", () => {
    setSearchMode("name");
    inputName.focus();
  });

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = String(v);
        else if (k.startsWith("on") && typeof v === "function") {
          node.addEventListener(k.slice(2), v);
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    for (const child of children.flat()) {
      if (child === undefined || child === null || child === false) continue;
      if (typeof child === "string" || typeof child === "number") {
        node.appendChild(document.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  }

  function safeImageUrl(url) {
    if (!url || typeof url !== "string") return null;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") return null;
      if (!ALLOWED_IMG_HOSTS.has(parsed.hostname)) return null;
      return parsed.href;
    } catch {
      return null;
    }
  }

  function fmtNum(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return "-";
    return v.toLocaleString("id-ID");
  }

  function fmtDate(iso) {
    if (!iso) return "-";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "-";
    return d.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
  }

  function fmtDateTime(iso) {
    if (!iso) return "-";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "-";
    return d.toLocaleString("id-ID", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function fmtDuration(sec) {
    const s = Math.max(0, Number(sec) || 0);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  function skinLabel(sk) {
    if (sk.skinName) return sk.skinName;
    const base = sk.heroName
      ? sk.skinIndex !== null && sk.skinIndex !== undefined
        ? `${sk.heroName} · Skin #${sk.skinIndex}`
        : sk.heroName
      : sk.heroId
        ? `Hero #${sk.heroId} · Skin #${sk.skinIndex ?? "?"}`
        : `Skin ${sk.skinId}`;
    return sk.isPainted ? `${base} (Painted)` : base;
  }

  function avatarNode(url, fallbackText, small = false) {
    const safe = safeImageUrl(url);
    const cls = small ? "avatar avatar-sm" : "avatar";
    const initial = (fallbackText || "?").trim().slice(0, 2).toUpperCase();
    if (!safe) return el("div", { class: cls, "aria-hidden": "true" }, initial);
    const img = el("img", {
      class: cls,
      src: safe,
      alt: fallbackText ? `Avatar ${fallbackText}` : "Avatar",
      loading: "lazy",
      referrerpolicy: "no-referrer",
    });
    img.addEventListener("error", () => {
      img.replaceWith(el("div", { class: cls, "aria-hidden": "true" }, initial));
    });
    return img;
  }

  function heroIconNode(url, name, small = false) {
    const safe = safeImageUrl(url);
    const cls = small ? "hero-icon hero-icon-sm" : "hero-icon";
    if (!safe) {
      return el(
        "div",
        {
          class: cls,
          style: "display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;color:var(--text-muted);",
        },
        (name || "?").slice(0, 2).toUpperCase(),
      );
    }
    return el("img", {
      class: cls,
      src: safe,
      alt: name || "Hero",
      loading: "lazy",
      referrerpolicy: "no-referrer",
    });
  }

  function skinCardNode(sk) {
    const imgUrl = safeImageUrl(sk.skinImage);
    const fallbackPortrait = safeImageUrl(sk.heroPortrait);
    const fallbackHero = safeImageUrl(sk.heroIcon);
    let media;
    if (imgUrl) {
      media = el("img", {
        class: "skin-thumb",
        src: imgUrl,
        alt: skinLabel(sk),
        loading: "lazy",
        referrerpolicy: "no-referrer",
      });
      media.addEventListener("error", () => {
        if (fallbackPortrait && media.getAttribute("src") !== fallbackPortrait) {
          media.setAttribute("src", fallbackPortrait);
          return;
        }
        media.replaceWith(
          el(
            "div",
            { class: "skin-thumb-fallback" },
            fallbackHero ? el("img", { class: "hero-icon", src: fallbackHero, alt: sk.heroName || "Hero", referrerpolicy: "no-referrer" }) : null,
            el("span", null, sk.heroName || `Skin #${sk.skinId}`),
          ),
        );
      });
    } else if (fallbackPortrait) {
      media = el("img", {
        class: "skin-thumb",
        src: fallbackPortrait,
        alt: sk.heroName || skinLabel(sk),
        loading: "lazy",
        referrerpolicy: "no-referrer",
      });
    } else {
      media = el(
        "div",
        { class: "skin-thumb-fallback" },
        fallbackHero ? el("img", { class: "hero-icon", src: fallbackHero, alt: sk.heroName || "Hero", referrerpolicy: "no-referrer" }) : null,
        el("span", null, sk.heroName || `Skin #${sk.skinId}`),
      );
    }

    const badge = sk.isPainted
      ? el("span", { class: "tag tag-warn" }, "Painted")
      : sk.skinSeries
        ? el("span", { class: "tag tag-accent" }, sk.skinSeries)
        : !imgUrl && fallbackPortrait
          ? el("span", { class: "tag" }, "Hero Art")
          : el("span", { class: "kv-sub" }, sk.acquiredAt ? fmtDate(sk.acquiredAt) : "");

    return el(
      "div",
      { class: "skin-card" },
      media,
      el(
        "div",
        { class: "skin-card-body" },
        el("div", { class: "skin-card-title", title: skinLabel(sk) }, skinLabel(sk)),
        el(
          "div",
          { class: "skin-card-sub" },
          el("span", null, sk.heroName || (sk.heroId ? `Hero #${sk.heroId}` : "-")),
          el("span", { class: "mono" }, `#${sk.skinId}`),
        ),
        el(
          "div",
          { class: "skin-card-footer" },
          badge,
          sk.acquiredAt && (sk.skinSeries || sk.isPainted)
            ? el("span", { class: "kv-sub" }, fmtDate(sk.acquiredAt))
            : null,
        ),
      ),
    );
  }

  function skinThumbSmall(sk) {
    const imgUrl = safeImageUrl(sk.skinImage);
    if (imgUrl) {
      const img = el("img", {
        class: "skin-row-thumb",
        src: imgUrl,
        alt: skinLabel(sk),
        loading: "lazy",
        referrerpolicy: "no-referrer",
      });
      img.addEventListener("error", () => {
        img.replaceWith(heroIconNode(sk.heroIcon, sk.heroName, true));
      });
      return img;
    }
    return heroIconNode(sk.heroIcon, sk.heroName, true);
  }

  function copyButton(textToCopy, label = "Salin", sizeClass = "btn-sm") {
    const btn = el(
      "button",
      {
        type: "button",
        class: `btn btn-ghost ${sizeClass}`,
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(textToCopy);
            btn.textContent = "Tersalin";
            setTimeout(() => (btn.textContent = label), 1400);
          } catch {}
        },
      },
      label,
    );
    return btn;
  }

  function loadRecent() {
    try {
      const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveRecent(entry) {
    const list = loadRecent().filter(
      (item) => !(item.roleId === entry.roleId && item.zoneId === entry.zoneId),
    );
    list.unshift(entry);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 8)));
    } catch {}
    renderRecent();
  }

  function renderRecent() {
    const list = loadRecent();
    recentList.replaceChildren();
    if (!list.length) {
      recentBar.hidden = true;
      return;
    }
    recentBar.hidden = false;
    for (const item of list) {
      const label = item.name
        ? `${item.name} (${item.roleId})`
        : `${item.roleId} (${item.zoneId})`;
      recentList.appendChild(
        el(
          "button",
          {
            type: "button",
            class: "recent-item",
            onclick: () => {
              setSearchMode("id");
              lookup(item.roleId, item.zoneId, false);
            },
          },
          label,
        ),
      );
    }
  }

  btnClearRecent.addEventListener("click", () => {
    try {
      localStorage.removeItem(RECENT_KEY);
    } catch {}
    renderRecent();
  });

  inputId.addEventListener("input", () => {
    const m = inputId.value.trim().match(/^(\d{5,15})\D+(\d{3,6})\D*$/);
    if (m) {
      inputId.value = m[1];
      inputZone.value = m[2];
    }
  });

  function setTab(name) {
    activeTab = name;
    for (const btn of tabButtons) {
      const on = btn.dataset.tab === name;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    }
    for (const [k, panel] of Object.entries(panels)) {
      panel.hidden = k !== name;
    }
  }

  for (const btn of tabButtons) {
    btn.addEventListener("click", () => setTab(btn.dataset.tab));
  }

  function showState(mode) {
    stateEmpty.hidden = mode !== "empty";
    stateLoading.hidden = mode !== "loading";
    stateError.hidden = mode !== "error";
    stateSearch.hidden = mode !== "search";
    resultRoot.hidden = mode !== "result";
    btnSubmit.disabled = mode === "loading";
  }

  function renderHeader(payload) {
    const { data, cached, fetchedAt } = payload;
    const p = data.profile;
    const s = data.stats;

    const tags = [];
    if (p.squad?.name) {
      const sq = p.squad.shortName ? `[${p.squad.shortName}] ${p.squad.name}` : p.squad.name;
      tags.push(el("span", { class: "tag tag-accent" }, sq));
    }
    if (p.certified) tags.push(el("span", { class: "tag tag-win" }, "Verified"));
    if (p.title?.meta?.length) {
      const cleanLoc = String(p.title.meta[0]).split("|").filter(Boolean).slice(-1)[0];
      if (cleanLoc) tags.push(el("span", { class: "tag tag-warn" }, cleanLoc));
    }

    const metaParts = [
      el("span", { class: "mono" }, `${p.roleId} (${p.zoneId})`),
      copyButton(`${p.roleId} (${p.zoneId})`, "Salin", "btn-xs"),
      el("span", { class: "meta-sep" }, "·"),
      el("span", null, `Lv. ${fmtNum(p.level)}`),
    ];
    if (p.location?.length) {
      metaParts.push(el("span", { class: "meta-sep" }, "·"), el("span", null, p.location.join(", ")));
    } else if (p.countryCode) {
      metaParts.push(el("span", { class: "meta-sep" }, "·"), el("span", null, p.countryCode.toUpperCase()));
    }
    const lastLoginIso = data.presence?.lastLoginAt || p.lastLoginAt;
    if (lastLoginIso) {
      metaParts.push(el("span", { class: "meta-sep" }, "·"), el("span", null, `Login ${fmtDate(lastLoginIso)}`));
    }

    const kpis = [
      {
        label: "Rank",
        value: p.rank?.fullName || "Unranked",
        sub: s.highestRank?.fullName ? `Tertinggi: ${s.highestRank.fullName}` : `Rank Lv.${p.rankLevel || 0}`,
      },
      {
        label: "Win Rate",
        value: `${s.winRate}%`,
        sub: `${fmtNum(s.totalMatches)} match · ${fmtNum(s.wins)}W / ${fmtNum(s.losses)}L`,
      },
      {
        label: "Kolektor",
        value: p.collection?.tier || "-",
        sub: `${fmtNum(p.skinCount)} skin · ${fmtNum(p.heroCount)} hero`,
      },
      {
        label: "Sosial",
        value: `${fmtNum(p.likes)} Likes`,
        sub: `${fmtNum(p.followers)} Follower · ${fmtNum(p.charisma || 0)} Charisma`,
      },
    ];

    profileHeader.replaceChildren(
      el(
        "div",
        { class: "profile-main" },
        el(
          "div",
          { class: "profile-identity" },
          avatarNode(p.avatarUrl, p.name || String(p.roleId)),
          el(
            "div",
            { style: "min-width:0;" },
            el("div", { class: "profile-title-row" }, el("h1", { class: "profile-name" }, p.name || "(Tanpa Nama)"), ...tags),
            el("div", { class: "profile-meta" }, ...metaParts),
            p.signature ? el("p", { class: "profile-bio" }, p.signature) : null,
          ),
        ),
        el(
          "div",
          { class: "profile-actions" },
          el(
            "button",
            {
              type: "button",
              class: "btn btn-secondary btn-sm",
              title: cached ? `Cache (${fmtDateTime(fetchedAt)})` : `Live (${fmtDateTime(fetchedAt)})`,
              onclick: () => lookup(data.roleId, data.zoneId, true),
            },
            "Refresh",
          ),
        ),
      ),
      el(
        "div",
        { class: "kpi-strip" },
        ...kpis.map((k) =>
          el(
            "div",
            { class: "kpi-cell" },
            el("span", { class: "kpi-label" }, k.label),
            el("span", { class: "kpi-value" }, k.value),
            el("span", { class: "kpi-sub" }, k.sub),
          ),
        ),
      ),
    );
  }

  function renderOverview(data) {
    const s = data.stats;
    const p = data.profile;

    const statCard = el(
      "div",
      { class: "card" },
      el("div", { class: "card-head" }, el("h2", { class: "section-title" }, "Statistik Pertandingan")),
      el(
        "div",
        { class: "stat-matrix" },
        el(
          "div",
          { class: "stat-cell" },
          el("span", { class: "kv-label" }, "Total Match"),
          el("span", { class: "kv-value num" }, fmtNum(s.totalMatches)),
          el("span", { class: "kv-sub" }, `${fmtNum(s.wins)} Menang · ${fmtNum(s.losses)} Kalah`),
        ),
        el(
          "div",
          { class: "stat-cell" },
          el("span", { class: "kv-label" }, "MVP"),
          el("span", { class: "kv-value num" }, fmtNum(s.mvp)),
          el("span", { class: "kv-sub" }, `Lose MVP: ${fmtNum(s.loseMvp)}`),
        ),
        el(
          "div",
          { class: "stat-cell" },
          el("span", { class: "kv-label" }, "Rata-rata KDA"),
          el("span", { class: "kv-value num" }, String(s.avg.kda)),
          el("span", { class: "kv-sub" }, `Teamfight Join ${s.avg.join}%`),
        ),
        el(
          "div",
          { class: "stat-cell" },
          el("span", { class: "kv-label" }, "Gold / Menit"),
          el("span", { class: "kv-value num" }, fmtNum(s.avg.money)),
          el("span", { class: "kv-sub" }, `Turret Dmg ${fmtNum(s.avg.tower)}`),
        ),
        el(
          "div",
          { class: "stat-cell" },
          el("span", { class: "kv-label" }, "Hero Damage"),
          el("span", { class: "kv-value num" }, fmtNum(s.avg.damage)),
          el("span", { class: "kv-sub" }, `Damage Taken ${fmtNum(s.avg.taken)}`),
        ),
        el(
          "div",
          { class: "stat-cell" },
          el("span", { class: "kv-label" }, "Multi-Kills"),
          el("span", { class: "kv-value num" }, `${fmtNum(s.kills.penta)} Savage`),
          el("span", { class: "kv-sub" }, `${fmtNum(s.kills.quadra)} Maniac · ${fmtNum(s.kills.triple)} Triple`),
        ),
      ),
    );

    const modes = Object.entries(s.byMode || {})
      .map(([k, v]) => ({ key: k, ...v }))
      .filter((m) => m.matches > 0)
      .sort((a, b) => b.matches - a.matches);

    const modeCard = el(
      "div",
      { class: "card" },
      el("div", { class: "card-head" }, el("h2", { class: "section-title" }, "Statistik per Mode")),
      modes.length
        ? el(
            "div",
            { class: "table-wrap" },
            el(
              "table",
              null,
              el(
                "thead",
                null,
                el(
                  "tr",
                  null,
                  el("th", null, "Mode"),
                  el("th", { class: "cell-right" }, "Match"),
                  el("th", { class: "cell-right" }, "W / L"),
                  el("th", null, "Win Rate"),
                  el("th", { class: "cell-right" }, "MVP"),
                  el("th", { class: "cell-right" }, "KDA"),
                  el("th", { class: "cell-right" }, "Damage"),
                ),
              ),
              el(
                "tbody",
                null,
                ...modes.map((m) =>
                  el(
                    "tr",
                    null,
                    el("td", null, el("strong", null, MODE_KEY_LABELS[m.key] || m.key)),
                    el("td", { class: "cell-right num" }, fmtNum(m.matches)),
                    el("td", { class: "cell-right num kv-sub" }, `${fmtNum(m.wins)} / ${fmtNum(m.losses)}`),
                    el(
                      "td",
                      null,
                      el(
                        "div",
                        { class: "wr-bar" },
                        el(
                          "div",
                          { class: "wr-track" },
                          el("div", {
                            class: m.winRate >= 50 ? "wr-fill" : "wr-fill wr-fill-low",
                            style: `width:${Math.min(100, Math.max(0, m.winRate))}%`,
                          }),
                        ),
                        el("span", { class: "num" }, `${m.winRate}%`),
                      ),
                    ),
                    el("td", { class: "cell-right num" }, fmtNum(m.mvp)),
                    el("td", { class: "cell-right num" }, String(m.avg?.kda ?? 0)),
                    el("td", { class: "cell-right num" }, fmtNum(m.avg?.damage ?? 0)),
                  ),
                ),
              ),
            ),
          )
        : el("p", { class: "kv-sub" }, "Belum ada data per mode."),
    );

    const careerBlocks = [
      ["All-Time", data.career?.allTime],
      ["Classic", data.career?.classic],
      ["Ranked", data.career?.ranked],
    ].filter(([, b]) => b && b.matches > 0);

    const careerCard = careerBlocks.length
      ? el(
          "div",
          { class: "card" },
          el("div", { class: "card-head" }, el("h2", { class: "section-title" }, "Rekor Karier")),
          el(
            "div",
            { class: "table-wrap" },
            el(
              "table",
              null,
              el(
                "thead",
                null,
                el(
                  "tr",
                  null,
                  el("th", null, "Kategori"),
                  el("th", { class: "cell-right" }, "Max Kill"),
                  el("th", { class: "cell-right" }, "Max Assist"),
                  el("th", { class: "cell-right" }, "Win Streak"),
                  el("th", { class: "cell-right" }, "First Blood"),
                  el("th", { class: "cell-right" }, "Legendary"),
                  el("th", { class: "cell-right" }, "Max Gold/m"),
                  el("th", { class: "cell-right" }, "Max Dmg/m"),
                ),
              ),
              el(
                "tbody",
                null,
                ...careerBlocks.map(([label, b]) =>
                  el(
                    "tr",
                    null,
                    el("td", null, el("strong", null, label)),
                    el("td", { class: "cell-right num" }, fmtNum(b.maxKills)),
                    el("td", { class: "cell-right num" }, fmtNum(b.maxAssists)),
                    el("td", { class: "cell-right num" }, fmtNum(b.maxWinStreak)),
                    el("td", { class: "cell-right num" }, fmtNum(b.firstBlood)),
                    el("td", { class: "cell-right num" }, fmtNum(b.legendary)),
                    el("td", { class: "cell-right num" }, fmtNum(b.maxGoldPerMin)),
                    el("td", { class: "cell-right num" }, fmtNum(b.maxDamagePerMin)),
                  ),
                ),
              ),
            ),
          ),
        )
      : null;

    const lastLoginIso = data.presence?.lastLoginAt || p.lastLoginAt;
    const detailRows = [
      ["Credit Score", fmtNum(p.creditScore), true],
      ["Achievement", fmtNum(p.achievementScore || s.profile?.achievementScore || 0), true],
      ["Poin Kolektor", p.collection ? `${fmtNum(p.collection.points)} / ${fmtNum(p.collection.nextLevelPoints)}` : "-", true],
      ["Following", fmtNum(p.following), true],
      ["Estimasi Mulai", p.firstSkinAt ? fmtDate(p.firstSkinAt) : "-", false],
      ["Login Terakhir", lastLoginIso ? fmtDateTime(lastLoginIso) : "-", false],
      ["Match Terakhir", s.lastActiveAt ? fmtDateTime(s.lastActiveAt) : "-", false],
      ["Album Popularity", data.album ? `${fmtNum(data.album.popularity)} (${data.album.photos.length} foto)` : "-", false],
      ["Versi Client", data.presence?.clientVersion || "-", true],
    ];
    if (p.highestRankPoints) detailRows.splice(2, 0, ["Peak Points", fmtNum(p.highestRankPoints), true]);
    if (p.title?.expiresAt) detailRows.push(["Masa Berlaku Title", fmtDate(p.title.expiresAt), false]);

    const detailCard = el(
      "div",
      { class: "card" },
      el("div", { class: "card-head" }, el("h2", { class: "section-title" }, "Detail Akun")),
      el(
        "div",
        { class: "dl-list" },
        ...detailRows.map(([k, v, mono]) =>
          el("div", { class: "dl-row" }, el("span", { class: "dl-key" }, k), el("span", { class: mono ? "dl-val mono" : "dl-val" }, v)),
        ),
      ),
    );

    const heroItems = [];
    if (p.favoriteHero) {
      heroItems.push(
        el(
          "div",
          { class: "hero-item" },
          p.favoriteHero.skinImage
            ? skinThumbSmall({
                skinImage: p.favoriteHero.skinImage,
                heroIcon: p.favoriteHero.icon,
                heroName: p.favoriteHero.heroName,
                skinName: p.favoriteHero.skinName,
                skinId: p.favoriteHero.skinId,
              })
            : heroIconNode(p.favoriteHero.icon, p.favoriteHero.heroName),
          el(
            "div",
            { style: "min-width:0;" },
            el("div", { class: "kv-label" }, "Hero Favorit Profil"),
            el("div", { class: "kv-value" }, p.favoriteHero.heroName || `Hero #${p.favoriteHero.heroId}`),
            el(
              "div",
              { class: "kv-sub" },
              p.favoriteHero.skinName
                ? `${p.favoriteHero.skinName}${p.favoriteHero.skinSeries ? ` · ${p.favoriteHero.skinSeries}` : ""}`
                : `Skin #${p.favoriteHero.skinId}`,
            ),
          ),
        ),
      );
    }
    if (s.signatureHero) {
      heroItems.push(
        el(
          "div",
          { class: "hero-item" },
          heroIconNode(s.signatureHero.icon, s.signatureHero.name),
          el(
            "div",
            { style: "min-width:0;" },
            el("div", { class: "kv-label" }, "Hero Andalan All-Time"),
            el("div", { class: "kv-value" }, s.signatureHero.name || `Hero #${s.signatureHero.heroId}`),
            el("div", { class: "kv-sub num" }, `${fmtNum(s.signatureHero.matches)} match · ${s.signatureHero.winRate}% WR`),
          ),
        ),
      );
    }
    if (s.showcaseHeroes?.length) {
      heroItems.push(
        el(
          "div",
          { class: "hero-item" },
          el(
            "div",
            { style: "display:flex;gap:4px;flex-shrink:0;" },
            ...s.showcaseHeroes.slice(0, 3).map((h) => heroIconNode(h.smallmap || h.icon, h.name, true)),
          ),
          el(
            "div",
            { style: "min-width:0;" },
            el("div", { class: "kv-label" }, "Showcase Profil"),
            el("div", { class: "kv-value", style: "font-size:13.5px;" }, s.showcaseHeroes.map((h) => h.name || `#${h.heroId}`).join(", ")),
          ),
        ),
      );
    }
    if (p.heroMasteries?.length) {
      heroItems.push(
        el(
          "div",
          { class: "hero-item" },
          el(
            "div",
            { style: "display:flex;gap:4px;flex-shrink:0;" },
            ...p.heroMasteries.slice(0, 3).map((h) => heroIconNode(h.smallmap || h.icon, h.name, true)),
          ),
          el(
            "div",
            { style: "min-width:0;" },
            el("div", { class: "kv-label" }, "Mastery Badge"),
            el(
              "div",
              { class: "kv-value", style: "font-size:13.5px;" },
              p.heroMasteries.map((h) => `${h.name || `#${h.heroId}`} Lv.${h.level}`).join(", "),
            ),
          ),
        ),
      );
    }

    const heroHighlightCard = heroItems.length
      ? el(
          "div",
          { class: "card" },
          el("div", { class: "card-head" }, el("h2", { class: "section-title" }, "Hero Utama")),
          el("div", { class: "hero-stack" }, ...heroItems),
        )
      : null;

    const recentHeroesCard = p.recentHeroItems?.length
      ? el(
          "div",
          { class: "card" },
          el(
            "div",
            { class: "card-head" },
            el("h2", { class: "section-title" }, "Terakhir Dimainkan"),
            el("span", { class: "kv-sub" }, `${Math.min(16, p.recentHeroItems.length)} terbaru`),
          ),
          el(
            "div",
            { class: "recent-heroes-strip" },
            ...p.recentHeroItems.slice(0, 16).map((rh) => {
              const imgUrl = safeImageUrl(rh.smallmap || rh.icon);
              return el(
                "span",
                { class: "recent-hero-chip" },
                imgUrl ? el("img", { src: imgUrl, alt: rh.name || `Hero #${rh.heroId}`, loading: "lazy", referrerpolicy: "no-referrer" }) : null,
                rh.name || `#${rh.heroId}`,
              );
            }),
          ),
        )
      : null;

    panels.overview.replaceChildren(
      el(
        "div",
        { class: "overview-grid" },
        el("div", { class: "col-stack" }, statCard, modeCard, careerCard),
        el("div", { class: "col-stack" }, detailCard, heroHighlightCard, recentHeroesCard),
      ),
    );
  }

  function renderHeroes(data) {
    const heroes = [...(data.stats.heroes || [])];
    const matchCounts = [...(data.stats.heroMatchCounts || [])];

    const card = el("div", { class: "card" });
    const searchInput = el("input", {
      type: "text",
      placeholder: "Filter nama hero...",
      "aria-label": "Filter nama hero",
    });
    const sortSelect = el(
      "select",
      { "aria-label": "Urutkan hero" },
      el("option", { value: "matches" }, "Match Terbanyak"),
      el("option", { value: "winRate" }, "Win Rate Tertinggi"),
      el("option", { value: "wins" }, "Menang Terbanyak"),
    );
    const tbody = el("tbody");
    const countLabel = el("span", { class: "kv-sub" });

    function updateTable() {
      const q = searchInput.value.trim().toLowerCase();
      const sortBy = sortSelect.value;
      const filtered = heroes
        .filter((h) => !q || (h.name || `hero ${h.heroId}`).toLowerCase().includes(q))
        .sort((a, b) => b[sortBy] - a[sortBy] || b.matches - a.matches);

      countLabel.textContent = `${filtered.length} dari ${heroes.length} hero`;
      tbody.replaceChildren(
        ...filtered.map((h) =>
          el(
            "tr",
            null,
            el(
              "td",
              null,
              el(
                "div",
                { class: "cell-hero" },
                heroIconNode(h.icon || h.smallmap, h.name, true),
                el(
                  "div",
                  null,
                  el("div", { style: "font-weight:600;" }, h.name || `Hero #${h.heroId}`),
                  h.roles?.length || h.lanes?.length
                    ? el("div", { class: "kv-sub" }, [...(h.roles || []), ...(h.lanes || [])].join(" · "))
                    : null,
                ),
              ),
            ),
            el("td", { class: "cell-right num" }, fmtNum(h.matches)),
            el("td", { class: "cell-right num kv-sub" }, `${fmtNum(h.wins)} / ${fmtNum(Math.max(0, h.matches - h.wins))}`),
            el(
              "td",
              null,
              el(
                "div",
                { class: "wr-bar" },
                el(
                  "div",
                  { class: "wr-track" },
                  el("div", {
                    class: h.winRate >= 50 ? "wr-fill" : "wr-fill wr-fill-low",
                    style: `width:${Math.min(100, Math.max(0, h.winRate))}%`,
                  }),
                ),
                el("span", { class: "num" }, `${h.winRate}%`),
              ),
            ),
            el("td", { class: "kv-sub" }, h.skinName || (h.skinId ? `#${h.skinId}` : "-")),
          ),
        ),
      );
    }

    searchInput.addEventListener("input", updateTable);
    sortSelect.addEventListener("change", updateTable);
    updateTable();

    card.append(
      el(
        "div",
        { class: "toolbar" },
        el("div", null, el("h2", { class: "section-title" }, "Statistik Hero"), countLabel),
        el("div", { class: "toolbar-controls" }, searchInput, sortSelect),
      ),
      heroes.length
        ? el(
            "div",
            { class: "table-wrap" },
            el(
              "table",
              null,
              el(
                "thead",
                null,
                el(
                  "tr",
                  null,
                  el("th", null, "Hero"),
                  el("th", { class: "cell-right" }, "Match"),
                  el("th", { class: "cell-right" }, "W / L"),
                  el("th", null, "Win Rate"),
                  el("th", null, "Skin Terakhir"),
                ),
              ),
              tbody,
            ),
          )
        : el("p", { class: "kv-sub" }, "Belum ada data hero."),
    );

    const matchCountDisclosure = matchCounts.length
      ? el(
          "details",
          { class: "disclosure" },
          el("summary", null, `Total Match Semua Hero (${matchCounts.length} hero)`),
          el(
            "div",
            { class: "disclosure-body" },
            el(
              "div",
              { class: "recent-heroes-strip" },
              ...matchCounts.map((hc) => {
                const imgUrl = safeImageUrl(hc.smallmap || hc.icon);
                return el(
                  "span",
                  { class: "recent-hero-chip" },
                  imgUrl ? el("img", { src: imgUrl, alt: hc.name || `Hero #${hc.heroId}`, loading: "lazy", referrerpolicy: "no-referrer" }) : null,
                  el("span", null, hc.name || `#${hc.heroId}`),
                  el("strong", { class: "num" }, fmtNum(hc.matches)),
                );
              }),
            ),
          ),
        )
      : null;

    panels.heroes.replaceChildren(el("div", { class: "section-stack" }, card, matchCountDisclosure));
  }

  function renderMatches(data) {
    const matches = [...(data.stats.matches || [])].sort((a, b) => (b.time || 0) - (a.time || 0));
    const list = matches.length
      ? el(
          "div",
          { class: "match-list" },
          ...matches.map((m) => {
            const d = m.detail || {};
            const isWin = d.camp > 0 && d.camp === m.winCamp;
            const kda = `${d.kills ?? 0} / ${d.deaths ?? 0} / ${d.assists ?? 0}`;
            const modeName = MODE_LABELS[m.pvpType] || `Mode ${m.pvpType}`;
            return el(
              "div",
              { class: `match-row ${isWin ? "is-win" : "is-loss"}` },
              el(
                "div",
                { class: "cell-hero" },
                heroIconNode(d.heroIcon || d.heroSmallmap, d.heroName, true),
                el(
                  "div",
                  null,
                  el("div", { style: "font-weight:600;" }, d.heroName || `Hero #${d.heroId}`),
                  el(
                    "div",
                    { style: "display:flex;gap:6px;align-items:center;margin-top:2px;" },
                    el("span", { class: `tag ${isWin ? "tag-win" : "tag-loss"}` }, isWin ? "Menang" : "Kalah"),
                    el("span", { class: "kv-sub" }, modeName),
                  ),
                ),
              ),
              el(
                "div",
                { class: "match-metrics" },
                el("div", { class: "kv" }, el("span", { class: "kv-label" }, "K / D / A"), el("span", { class: "kv-value num" }, kda)),
                el("div", { class: "kv" }, el("span", { class: "kv-label" }, "Gold"), el("span", { class: "kv-value num" }, fmtNum(d.money))),
                el("div", { class: "kv" }, el("span", { class: "kv-label" }, "Hero Dmg"), el("span", { class: "kv-value num" }, fmtNum(d.heroDamage))),
                el("div", { class: "kv" }, el("span", { class: "kv-label" }, "Tower Dmg"), el("span", { class: "kv-value num" }, fmtNum(d.towerDamage))),
              ),
              el(
                "div",
                { class: "kv match-meta" },
                el("span", { class: "kv-value num" }, fmtDuration(m.duration)),
                el("span", { class: "kv-sub" }, fmtDateTime(m.timeAt)),
                copyButton(m.battleId, "Salin ID", "btn-xs"),
              ),
            );
          }),
        )
      : el("p", { class: "kv-sub" }, "Riwayat pertandingan kosong atau disembunyikan oleh pemain.");

    const extraHistory = data.history?.length
      ? el(
          "details",
          { class: "disclosure" },
          el("summary", null, `Battle ID History (${data.history.length})`),
          el("div", { class: "disclosure-body mono kv-sub", style: "word-break:break-all;" }, data.history.join(", ")),
        )
      : null;

    panels.matches.replaceChildren(
      el(
        "div",
        { class: "section-stack" },
        el(
          "div",
          { class: "card" },
          el("div", { class: "card-head" }, el("h2", { class: "section-title" }, `Pertandingan Terakhir (${matches.length})`)),
          list,
        ),
        extraHistory,
      ),
    );
  }

  function renderCollection(data) {
    const col = data.profile.collection;
    const skinDetails = [...(data.profile.skinDetails || [])];

    const summaryCard = el("div", { class: "card" });
    if (col) {
      const pct = col.nextLevelPoints > 0 ? Math.min(100, Math.round((col.points / col.nextLevelPoints) * 100)) : 100;
      const effectEntries = Object.entries(col.battleEffects?.byQuality || {});
      const effectsText = effectEntries.length
        ? effectEntries.map(([k, v]) => `${QUALITY_LABELS[k] || k} ${fmtNum(v)}`).join(" · ")
        : "Belum ada";

      summaryCard.append(
        el(
          "div",
          { class: "collection-top" },
          el(
            "div",
            null,
            el(
              "div",
              { style: "display:flex;align-items:center;gap:8px;margin-bottom:6px;" },
              el("h2", { class: "section-title", style: "font-size:18px;" }, col.tier || `Level ${col.level}`),
              el("span", { class: "tag tag-accent num" }, `Lv. ${col.level}`),
            ),
            el("div", { class: "kv-sub num", style: "margin-bottom:10px;" }, `${fmtNum(col.points)} / ${fmtNum(col.nextLevelPoints)} poin (${pct}%)`),
            el("div", { class: "progress-track", style: "margin-bottom:12px;" }, el("div", { class: "progress-fill", style: `width:${pct}%` })),
            el("div", { class: "kv-sub" }, `Efek Battle (${fmtNum(col.battleEffects?.total ?? 0)}): ${effectsText}`),
          ),
          el(
            "div",
            { class: "quality-grid" },
            ...Object.entries(QUALITY_LABELS).map(([key, label]) =>
              el(
                "div",
                { class: "quality-box" },
                el("div", { class: "kv-label" }, label),
                el("div", { class: "kv-value num" }, fmtNum(col.qualities?.[key] ?? 0)),
              ),
            ),
          ),
        ),
      );
    } else {
      summaryCard.append(el("h2", { class: "section-title" }, "Status Kolektor"), el("p", { class: "kv-sub" }, "Data koleksi tidak tersedia."));
    }

    const featured = col?.featuredSkins?.length
      ? col.featuredSkins
      : data.profile.featuredProfileSkins || [];
    const featuredCard = featured.length
      ? el(
          "div",
          { class: "card" },
          el("div", { class: "card-head" }, el("h2", { class: "section-title" }, `Skin Pajangan (${featured.length})`)),
          el("div", { class: "skin-grid" }, ...featured.map((sk) => skinCardNode(sk))),
        )
      : null;

    const skinsCard = el("div", { class: "card" });
    const skinSearch = el("input", {
      type: "text",
      placeholder: "Cari nama skin, hero, seri, atau ID...",
      "aria-label": "Filter skin",
    });
    const skinSort = el(
      "select",
      { "aria-label": "Urutkan skin" },
      el("option", { value: "newest" }, "Diperoleh Terbaru"),
      el("option", { value: "oldest" }, "Diperoleh Terlama"),
      el("option", { value: "hero" }, "Nama Hero (A–Z)"),
    );
    const skinCount = el("span", { class: "kv-sub" });
    const skinGrid = el("div", { class: "skin-grid" });
    const moreBtn = el("button", { type: "button", class: "btn btn-secondary btn-sm" });
    const limitDefault = 36;
    let showAll = false;

    function drawSkins() {
      const q = skinSearch.value.trim().toLowerCase();
      const sortBy = skinSort.value;
      const filtered = skinDetails
        .filter((sk) => {
          if (!q) return true;
          return (
            String(sk.skinId).includes(q) ||
            (sk.skinName || "").toLowerCase().includes(q) ||
            (sk.skinSeries || "").toLowerCase().includes(q) ||
            (sk.heroName || "").toLowerCase().includes(q) ||
            skinLabel(sk).toLowerCase().includes(q)
          );
        })
        .sort((a, b) => {
          if (sortBy === "oldest") return (a.acquired || 0) - (b.acquired || 0);
          if (sortBy === "hero") {
            return (a.heroName || "zzz").localeCompare(b.heroName || "zzz") || (a.skinIndex || 0) - (b.skinIndex || 0);
          }
          return (b.acquired || 0) - (a.acquired || 0);
        });

      const slice = showAll ? filtered : filtered.slice(0, limitDefault);
      skinCount.textContent = `${slice.length} dari ${filtered.length} skin`;
      skinGrid.replaceChildren(...slice.map((sk) => skinCardNode(sk)));

      if (filtered.length > limitDefault) {
        moreBtn.hidden = false;
        moreBtn.textContent = showAll ? "Tampilkan Lebih Sedikit" : `Tampilkan Semua (${filtered.length} skin)`;
      } else {
        moreBtn.hidden = true;
      }
    }

    skinSearch.addEventListener("input", () => {
      showAll = false;
      drawSkins();
    });
    skinSort.addEventListener("change", drawSkins);
    moreBtn.addEventListener("click", () => {
      showAll = !showAll;
      drawSkins();
    });
    drawSkins();

    skinsCard.append(
      el(
        "div",
        { class: "toolbar" },
        el("div", null, el("h2", { class: "section-title" }, `Galeri Skin (${skinDetails.length})`), skinCount),
        el("div", { class: "toolbar-controls" }, skinSearch, skinSort),
      ),
      skinDetails.length ? skinGrid : el("p", { class: "kv-sub" }, "Belum ada data skin."),
      el("div", { style: "margin-top:14px;" }, moreBtn),
    );

    const catEntries = Object.entries(col?.categories || {});
    const categoriesDisclosure = catEntries.length
      ? el(
          "details",
          { class: "disclosure" },
          el("summary", null, `Rincian Kategori Koleksi (${catEntries.length} kategori)`),
          el(
            "div",
            { class: "disclosure-body" },
            el(
              "div",
              { class: "table-wrap" },
              el(
                "table",
                null,
                el(
                  "thead",
                  null,
                  el(
                    "tr",
                    null,
                    el("th", null, "Kategori"),
                    ...Object.values(QUALITY_LABELS).map((q) => el("th", { class: "cell-right" }, q)),
                    el("th", { class: "cell-right" }, "Total"),
                  ),
                ),
                el(
                  "tbody",
                  null,
                  ...catEntries.map(([catKey, qMap]) => {
                    const total = Object.values(qMap || {}).reduce((acc, v) => acc + Number(v || 0), 0);
                    return el(
                      "tr",
                      null,
                      el("td", null, el("strong", null, COLLECTION_CAT_LABELS[catKey] || catKey)),
                      ...Object.keys(QUALITY_LABELS).map((qk) =>
                        el("td", { class: "cell-right num" }, qMap?.[qk] ? fmtNum(qMap[qk]) : "-"),
                      ),
                      el("td", { class: "cell-right num" }, el("strong", null, fmtNum(total))),
                    );
                  }),
                ),
              ),
            ),
          ),
        )
      : null;

    panels.collection.replaceChildren(
      el("div", { class: "section-stack" }, summaryCard, featuredCard, skinsCard, categoriesDisclosure),
    );
  }

  function renderSocial(data) {
    const album = data.album;
    const affinities = data.profile.affinity || [];
    const visitors = data.profile.visitors || [];

    const albumCard = el(
      "div",
      { class: "card" },
      el(
        "div",
        { class: "card-head" },
        el("h2", { class: "section-title" }, `Album Foto Profil (${album?.photos?.length || 0})`),
        album
          ? el("span", { class: "kv-sub num" }, `${fmtNum(album.popularity)} Pop · ${fmtNum(album.likes)} Likes · ${fmtNum(album.totalGifts)} Gift`)
          : null,
      ),
      album?.photos?.length
        ? el(
            "div",
            { class: "album-grid" },
            ...album.photos.map((ph) => {
              const safe = safeImageUrl(ph.url);
              if (!safe) return null;
              return el(
                "a",
                { class: "album-card", href: safe, target: "_blank", rel: "noopener noreferrer" },
                el("img", { class: "album-photo", src: safe, alt: `Foto album slot ${ph.slot}`, loading: "lazy", referrerpolicy: "no-referrer" }),
                el("div", { class: "album-meta" }, el("span", null, `Slot #${ph.slot}`), el("span", null, ph.uploadedAt ? fmtDate(ph.uploadedAt) : "-")),
              );
            }),
          )
        : el("p", { class: "kv-sub", style: "margin:0;" }, "Akun ini belum mengunggah foto di Album Profil."),
    );

    const affinityCard = el(
      "div",
      { class: "card" },
      el("div", { class: "card-head" }, el("h2", { class: "section-title" }, `Affinity / Lovers (${affinities.length})`)),
      affinities.length
        ? el(
            "div",
            { class: "people-grid" },
            ...affinities.map((a) =>
              el(
                "div",
                { class: "person-card" },
                el(
                  "div",
                  { class: "person-info" },
                  avatarNode(a.avatarUrl, a.name || a.roleId, true),
                  el(
                    "div",
                    { class: "person-text" },
                    el("div", { class: "person-name" }, a.name || `ID ${a.roleId}`),
                    el(
                      "div",
                      { class: "person-sub" },
                      el(
                        "span",
                        { class: `tag ${a.relation === "partner" ? "tag-warn" : "tag-accent"}`, style: "margin-right:6px;" },
                        RELATION_LABELS[a.relation] || a.relation,
                      ),
                      el("span", { class: "mono" }, `${a.roleId} (${a.zoneId})`),
                    ),
                  ),
                ),
                el(
                  "button",
                  {
                    type: "button",
                    class: "btn btn-secondary btn-sm",
                    onclick: () => {
                      setSearchMode("id");
                      lookup(Number(a.roleId), Number(a.zoneId), false);
                    },
                  },
                  "Stalk",
                ),
              ),
            ),
          )
        : el("p", { class: "kv-sub", style: "margin:0;" }, "Akun ini belum menampilkan pasangan/affinity publik."),
    );

    const visitorCard = el(
      "div",
      { class: "card" },
      el("div", { class: "card-head" }, el("h2", { class: "section-title" }, `Pengunjung Terakhir (${visitors.length})`)),
      visitors.length
        ? el(
            "div",
            { class: "people-grid" },
            ...visitors.map((v) =>
              el(
                "div",
                { class: "person-card" },
                el(
                  "div",
                  { class: "person-info" },
                  avatarNode(v.avatarUrl, String(v.roleId), true),
                  el(
                    "div",
                    { class: "person-text" },
                    el("div", { class: "person-name mono" }, `${v.roleId}`),
                    el("div", { class: "person-sub mono" }, `Zone ${v.zoneId}`),
                  ),
                ),
                el(
                  "button",
                  {
                    type: "button",
                    class: "btn btn-secondary btn-sm",
                    onclick: () => {
                      setSearchMode("id");
                      lookup(Number(v.roleId), Number(v.zoneId), false);
                    },
                  },
                  "Stalk",
                ),
              ),
            ),
          )
        : el("p", { class: "kv-sub", style: "margin:0;" }, "Belum ada data pengunjung."),
    );

    panels.social.replaceChildren(el("div", { class: "section-stack" }, albumCard, affinityCard, visitorCard));
  }

  function renderSearchResults(query, results) {
    stateSearch.replaceChildren(
      el(
        "div",
        { class: "card-head" },
        el("h2", { class: "section-title" }, `Hasil Pencarian "${query}"`),
        el("span", { class: "kv-sub" }, `${results.length} akun ditemukan`),
      ),
      results.length
        ? el(
            "div",
            { class: "people-grid" },
            ...results.map((r) =>
              el(
                "div",
                { class: "person-card" },
                el(
                  "div",
                  { class: "person-info" },
                  avatarNode(r.avatarUrl, r.name || String(r.roleId), true),
                  el(
                    "div",
                    { class: "person-text" },
                    el("div", { class: "person-name" }, r.name || `ID ${r.roleId}`),
                    el("div", { class: "person-sub mono" }, `${r.roleId} (${r.zoneId}) · Lv.${r.level}`),
                    el(
                      "div",
                      { class: "person-sub" },
                      `${r.rank?.fullName || "Unranked"}${r.skinCount ? ` · ${fmtNum(r.skinCount)} skin` : ""}`,
                    ),
                  ),
                ),
                el(
                  "button",
                  {
                    type: "button",
                    class: "btn btn-primary btn-sm",
                    onclick: () => {
                      setSearchMode("id");
                      lookup(r.roleId, r.zoneId, false);
                    },
                  },
                  "Stalk",
                ),
              ),
            ),
          )
        : el("p", { class: "kv-sub", style: "margin:0;" }, "Tidak ada akun dengan nickname tersebut."),
    );
    showState("search");
  }

  function updateTabCounts(data) {
    const heroCount = data.stats.heroes?.length || 0;
    const matchCount = data.stats.matches?.length || 0;
    const skinCount = data.profile.skinDetails?.length || 0;
    const socialCount = (data.album?.photos?.length || 0) + (data.profile.affinity?.length || 0) + (data.profile.visitors?.length || 0);
    tabHeroesBtn.textContent = heroCount ? `Hero (${heroCount})` : "Hero";
    tabMatchesBtn.textContent = matchCount ? `Riwayat (${matchCount})` : "Riwayat";
    tabCollectionBtn.textContent = skinCount ? `Koleksi & Skin (${skinCount})` : "Koleksi & Skin";
    tabSocialBtn.textContent = socialCount ? `Album & Relasi (${socialCount})` : "Album & Relasi";
  }

  function renderAll(payload) {
    updateTabCounts(payload.data);
    renderHeader(payload);
    renderOverview(payload.data);
    renderHeroes(payload.data);
    renderMatches(payload.data);
    renderCollection(payload.data);
    renderSocial(payload.data);
    setTab(activeTab);
    showState("result");
  }

  async function searchByNickname(query) {
    const q = String(query || "").trim();
    if (!q) {
      errorMessage.textContent = "Masukkan nickname yang ingin dicari.";
      showState("error");
      return;
    }
    inputName.value = q;
    lastQuery = { mode: "name", q };
    loadingDetail.textContent = `Mencari akun dengan nickname "${q}"...`;
    showState("loading");
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      renderSearchResults(q, json.results || []);
    } catch (err) {
      errorMessage.textContent = err instanceof Error ? err.message : String(err);
      showState("error");
    }
  }

  async function lookup(roleId, zoneId, refresh = false) {
    const idNum = String(roleId).replace(/\D/g, "");
    const zoneNum = String(zoneId).replace(/\D/g, "");
    if (!idNum || !zoneNum) {
      errorMessage.textContent = "Masukkan Role ID dan Server / Zone ID berupa angka.";
      showState("error");
      return;
    }
    inputId.value = idNum;
    inputZone.value = zoneNum;
    lastQuery = { mode: "id", roleId: idNum, zoneId: zoneNum };

    const nextUrl = `${window.location.pathname}?id=${encodeURIComponent(idNum)}&zone=${encodeURIComponent(zoneNum)}`;
    window.history.replaceState(null, "", nextUrl);

    loadingDetail.textContent = `Memuat profil ${idNum} (${zoneNum}) dari server game...`;
    showState("loading");

    try {
      const qs = `id=${encodeURIComponent(idNum)}&zone=${encodeURIComponent(zoneNum)}${refresh ? "&refresh=1" : ""}`;
      const res = await fetch(`/api/stalk?${qs}`);
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      saveRecent({
        roleId: Number(idNum),
        zoneId: Number(zoneNum),
        name: json.data.profile?.name || null,
      });
      renderAll(json);
    } catch (err) {
      errorMessage.textContent = err instanceof Error ? err.message : String(err);
      showState("error");
    }
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (searchMode === "name") searchByNickname(inputName.value);
    else lookup(inputId.value, inputZone.value, false);
  });

  btnRetry.addEventListener("click", () => {
    if (!lastQuery) return;
    if (lastQuery.mode === "name") searchByNickname(lastQuery.q);
    else lookup(lastQuery.roleId, lastQuery.zoneId, true);
  });

  renderRecent();

  const params = new URLSearchParams(window.location.search);
  if (params.get("id") && params.get("zone")) {
    lookup(params.get("id"), params.get("zone"), false);
  } else {
    showState("empty");
  }
})();
