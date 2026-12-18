// Captain Hindsight front end. All text is inserted with textContent, never
// innerHTML, because team and player names come from other people.

const $ = (id) => document.getElementById(id);

// h("div", { class: "x" }, "text", child, ...)
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
  }
  return el;
}

const state = { user: null, league: null, data: null, history: [] };

function setStatus(text, isError) {
  const el = $("status");
  el.hidden = !text;
  el.className = "status" + (isError ? " error" : "");
  el.textContent = text || "";
}

async function api(path, body) {
  const res = await fetch(path, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : undefined);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

function setUrl() {
  const params = new URLSearchParams();
  if (state.user) params.set("user", state.user);
  if (state.league) params.set("league", state.league);
  history.replaceState(null, "", "?" + params.toString());
}

const fmt = (n) => (n == null ? "–" : Number(n).toFixed(2).replace(/\.00$/, ""));
const signed = (n) => (n > 0 ? "+" : "") + fmt(n);
const gradeClass = (g) => "grade grade-" + (g ? g.toLowerCase() : "none");

// ---------- Search & league picking ----------

async function searchUser(username) {
  state.user = username;
  state.league = null;
  $("results").hidden = true;
  $("league_picker").hidden = true;
  setStatus("Looking you up on Sleeper...");
  try {
    const { leagues, season, user } = await api(`/api/leagues?user=${encodeURIComponent(username)}`);
    if (!leagues.length) return setStatus(`${user.name} has no ${season} leagues on Sleeper.`, true);
    if (leagues.length === 1) return loadLeague(leagues[0].id);
    setStatus("");
    const picker = $("league_picker");
    picker.replaceChildren(
      h("h2", null, `Pick a ${season} league`),
      h("div", { class: "league-list" },
        leagues.map((l) => h("button", { class: "btn league-btn", onclick: () => loadLeague(l.id) }, l.name, h("span", { class: "muted" }, ` ${l.teams} teams`))),
      ),
    );
    picker.hidden = false;
  } catch (err) {
    setStatus(err.message, true);
  }
}

async function loadLeague(leagueId, user) {
  if (user) state.user = user;
  state.league = leagueId;
  state.history = [];
  setUrl();
  $("league_picker").hidden = true;
  setStatus("Crunching the whole season with perfect hindsight...");
  try {
    state.data = await api(`/api/hindsight?user=${encodeURIComponent(state.user)}&league=${encodeURIComponent(leagueId)}`);
    setStatus("");
    render();
  } catch (err) {
    setStatus(err.message, true);
  }
}

// ---------- Rendering ----------

function render() {
  const d = state.data;
  $("intro").hidden = true;
  $("results").hidden = false;
  renderSummary(d);
  $("captain_off").hidden = d.aiEnabled;
  $("captain_on").hidden = !d.aiEnabled;
  $("report").replaceChildren();
  $("chat").replaceChildren();
  $("report_btn").hidden = false;
  renderWeeks(d.weeks);
  renderMoves(d.moves);
  renderDraft(d);
  renderLeague(d);
}

function stat(label, value, extraClass) {
  return h("div", { class: "stat" }, h("div", { class: "stat-value " + (extraClass || "") }, value), h("div", { class: "stat-label" }, label));
}

function renderSummary(d) {
  const t = d.team;
  $("summary").replaceChildren(
    h("div", { class: "summary-head" },
      t.avatar && h("img", { class: "avatar", src: t.avatar, alt: "" }),
      h("div", null,
        h("h2", null, t.teamName),
        h("div", { class: "muted" }, `${t.owner} · ${d.league.name} · ${d.league.scoringType} · through week ${d.league.lastFinalWeek}`),
      ),
    ),
    h("div", { class: "grades" },
      ["lineups", "pickups", "trades", "draft"].map((k) =>
        h("div", { class: "grade-box" }, h("div", { class: gradeClass(t.grades[k]) }, t.grades[k] || "–"), h("div", { class: "stat-label" }, k)),
      ),
    ),
    h("div", { class: "stats" },
      stat("Record", t.record),
      stat("Points left on bench", fmt(t.leftOnBench)),
      stat("Losses your best lineup would have won", t.hindsightLosses, t.hindsightLosses ? "bad" : ""),
      stat("Lineup efficiency", t.lineupEfficiency == null ? "–" : `${fmt(t.lineupEfficiency)}%`),
      stat("Net value from pickups (pts over replacement)", signed(t.pickupNet), t.pickupNet >= 0 ? "good" : "bad"),
      stat("Net value from trades (pts over replacement)", t.grades.trades ? signed(t.tradeNet) : "–", t.tradeNet >= 0 ? "good" : "bad"),
    ),
  );
}

function renderWeeks(weeks) {
  const rows = weeks.slice().reverse().map((w) =>
    h("tr", { class: w.hindsightLoss ? "hindsight-loss" : "" },
      h("td", null, w.week),
      h("td", null, w.result ? `${w.result} ${fmt(w.actual)}–${fmt(w.opponentPoints)}` : fmt(w.actual), w.opponent && h("div", { class: "muted small" }, `vs ${w.opponent}`)),
      h("td", null, fmt(w.best)),
      h("td", { class: w.leftOnBench > 0 ? "bad" : "" }, fmt(w.leftOnBench)),
      h("td", null,
        w.hindsightLoss && h("strong", null, "Should have won. "),
        w.shouldHaveStarted.length
          ? w.shouldHaveStarted.map((p) => `${p.name} (${fmt(p.points)})`).join(", ")
          : h("span", { class: "muted" }, "Perfect lineup"),
      ),
    ),
  );
  $("tab_weeks").replaceChildren(
    h("table", { class: "table table-ch" },
      h("thead", null, h("tr", null, ["Week", "Result", "Best possible", "Left on bench", "Should have started"].map((c) => h("th", null, c)))),
      h("tbody", null, rows),
    ),
  );
}

const TYPE_LABEL = { waiver: "Waiver pickup", free_agent: "Free agent pickup", trade: "Trade" };

function playerChip(p, points, value, label) {
  return h("a", {
      class: "player-chip",
      href: `https://sleeper.com/players/nfl/${p.id}`,
      target: "_blank",
      rel: "noopener",
      title: `Replacement-level ${p.position}: ${fmt(p.replacementLevel)} pts a week`,
    },
    h("img", { src: p.image, alt: "", loading: "lazy", onerror: (e) => (e.target.style.visibility = "hidden") }),
    h("div", null,
      h("div", { class: "player-name" }, p.name),
      h("div", { class: "muted small" }, `${p.position || ""} · ${label}: ${fmt(points)} pts (${signed(value)} over replacement)`),
    ),
  );
}

function renderMoves(moves) {
  if (!moves.length) {
    $("tab_moves").replaceChildren(h("p", { class: "muted" }, "No pickups or trades yet. Bold strategy."));
    return;
  }
  $("tab_moves").replaceChildren(
    ...moves.map((m) =>
      h("div", { class: "move" },
        h("div", { class: "move-head" },
          h("span", { class: "move-type" }, `Week ${m.week} · ${TYPE_LABEL[m.type]}`, m.partners.length ? ` with ${m.partners.join(", ")}` : ""),
          m.pending
            ? h("span", { class: "muted" }, "Too soon to judge")
            : h("span", { class: "move-net " + (m.net >= 0 ? "good" : "bad"), title: `Raw points: ${signed(m.rawNet)}` }, `${signed(m.net)} value`),
        ),
        h("div", { class: "move-body" },
          h("div", { class: "move-col" }, h("div", { class: "col-title" }, "Added"),
            m.adds.length ? m.adds.map((p) => playerChip(p, p.pointsForYou, p.valueForYou, "for you")) : h("span", { class: "muted" }, "—"),
            m.faabSpent ? h("div", { class: "faab" }, h("img", { src: "faab.png", alt: "" }), ` $${m.faabSpent} FAAB`) : null,
            m.faabTraded > 0 ? h("div", { class: "faab" }, `+$${m.faabTraded} FAAB`) : null,
            m.picks.filter((p) => p.direction === "received").map((p) => h("div", { class: "pick" }, `${p.season} round ${p.round} pick`)),
          ),
          h("div", { class: "move-col" }, h("div", { class: "col-title" }, "Gave up"),
            m.drops.length
              ? m.drops.map((p) =>
                  p.weeksElsewhere
                    ? playerChip(p, p.pointsElsewhere, p.valueAfter, "scored for another team")
                    : playerChip(p, p.pointsAfter, 0, "nobody picked them up · scored"),
                )
              : h("span", { class: "muted" }, "—"),
            m.faabTraded < 0 ? h("div", { class: "faab" }, `$${-m.faabTraded} FAAB`) : null,
            m.picks.filter((p) => p.direction === "sent").map((p) => h("div", { class: "pick" }, `${p.season} round ${p.round} pick`)),
          ),
        ),
      ),
    ),
  );
}

function renderDraft(d) {
  const dr = d.draft;
  if (!dr || dr.status !== "complete" || !dr.mine) {
    $("tab_draft").replaceChildren(h("p", { class: "muted" }, (dr && dr.message) || "No draft to review for your team."));
    return;
  }
  const me = dr.mine;
  const auction = dr.type === "auction";
  const valueCell = (n) => h("td", { class: n > 0 ? "good" : n < 0 ? "bad" : "" }, signed(n));
  const award = (title, text) => text && h("div", { class: "award" }, h("div", { class: "award-title" }, title), h("div", null, text));
  const pickText = (r) => `${r.player} (${r.position}, round ${r.round}, pick ${r.pick}): ${signed(r.value)} value, ${signed(r.vsSlot)} vs. the slot`;
  const a = dr.awards;

  $("tab_draft").replaceChildren(
    h("p", { class: "muted small" },
      "Each pick's value is the player's points over replacement this season. \"vs. slot\" compares it with a hindsight redraft, where pick #1 gets the season's most valuable drafted player, pick #2 the second, and so on",
      auction ? " (ranked by price, since this was an auction)." : ".",
    ),
    h("div", { class: "stats" },
      stat("Value vs. your draft slots", signed(me.vsSlot), me.vsSlot >= 0 ? "good" : "bad"),
      stat("Total value drafted", signed(me.totalValue)),
      stat("Picks above replacement", `${me.hits} of ${me.picks.length}`),
      stat("Draft picks still on your roster", `${me.stillOnRoster} of ${me.picks.length}`),
    ),
    h("table", { class: "table table-ch" },
      h("thead", null, h("tr", null, [auction ? "Price" : "Pick", "Player", "Games", "Points", "Value", "vs. slot", "Should have taken"].map((c) => h("th", null, c)))),
      h("tbody", null,
        me.picks.map((p) =>
          h("tr", null,
            h("td", null, auction ? `$${p.amount}` : `Rd ${p.round} · #${p.pick}`),
            h("td", null, p.name, h("div", { class: "muted small" }, [p.position, p.team, p.keeper ? "keeper" : null, p.stillOnRoster ? null : "no longer yours"].filter(Boolean).join(" · "))),
            h("td", null, p.games),
            h("td", null, fmt(p.points)),
            valueCell(p.value),
            valueCell(p.vsSlot),
            h("td", null, p.shouldHaveTaken
              ? `${p.shouldHaveTaken.name} (${p.shouldHaveTaken.position}, ${signed(p.shouldHaveTaken.value)}, went #${p.shouldHaveTaken.pick})`
              : h("span", { class: "muted" }, "Nobody better went in the next round")),
          ),
        ),
      ),
    ),
    h("div", { class: "awards" },
      award("Biggest steal", a.biggestSteal && `${a.biggestSteal.team}: ${pickText(a.biggestSteal)}`),
      award("Biggest bust", a.biggestBust && `${a.biggestBust.team}: ${pickText(a.biggestBust)}`),
      award("Best first-rounder", a.bestFirstRounder && `${a.bestFirstRounder.team}: ${pickText(a.bestFirstRounder)}`),
      award("Best draft", a.bestDraft && `${a.bestDraft.team}: ${signed(a.bestDraft.vsSlot)} vs. their slots`),
      award("Worst draft", a.worstDraft && `${a.worstDraft.team}: ${signed(a.worstDraft.vsSlot)} vs. their slots`),
    ),
    h("table", { class: "table table-ch" },
      h("thead", null, h("tr", null, ["Team", "vs. slots", "Total value", "Hits", "Best pick", "Grade"].map((c) => h("th", null, c)))),
      h("tbody", null,
        dr.league.map((t) =>
          h("tr", { class: t.rosterId === d.team.rosterId ? "me" : "" },
            h("td", null, t.teamName),
            valueCell(t.vsSlot),
            h("td", null, signed(t.totalValue)),
            h("td", null, t.hits),
            h("td", null, t.bestPick ? `${t.bestPick.name} (round ${t.bestPick.round}, ${signed(t.bestPick.vsSlot)})` : "–"),
            h("td", null, h("span", { class: gradeClass(t.grade) }, t.grade || "–")),
          ),
        ),
      ),
    ),
  );
}

function renderLeague(d) {
  const a = d.awards;
  const award = (title, text) => text && h("div", { class: "award" }, h("div", { class: "award-title" }, title), h("div", null, text));
  $("tab_league").replaceChildren(
    h("div", { class: "awards" },
      award("Best pickup", a.bestPickup && `${a.bestPickup.team}: ${a.bestPickup.adds.join(", ")} (week ${a.bestPickup.week}, ${signed(a.bestPickup.net)})`),
      award("Worst pickup", a.worstPickup && `${a.worstPickup.team}: ${a.worstPickup.adds.join(", ") || "dropped " + a.worstPickup.drops.join(", ")} (week ${a.worstPickup.week}, ${signed(a.worstPickup.net)})`),
      award("Worst drop", a.worstDrop && `${a.worstDrop.team} dropped ${a.worstDrop.player} in week ${a.worstDrop.week}. They gave another team ${signed(a.worstDrop.valueAfter)} over replacement.`),
      award("Most lopsided trade", a.mostLopsidedTrade && `${a.mostLopsidedTrade.team} won by ${fmt(a.mostLopsidedTrade.net)} (week ${a.mostLopsidedTrade.week})`),
      award("Worst bench week", a.worstBenchWeek && `${a.worstBenchWeek.team}: ${fmt(a.worstBenchWeek.leftOnBench)} left on the bench in week ${a.worstBenchWeek.week}${a.worstBenchWeek.lost ? " (and lost)" : ""}`),
      award("Most losses that should've been wins", a.mostHindsightLosses && `${a.mostHindsightLosses.team}: ${a.mostHindsightLosses.count}`),
      award("Best lineup setter", a.bestLineupSetter && `${a.bestLineupSetter.team}: ${fmt(a.bestLineupSetter.efficiency)}% efficiency`),
    ),
    h("table", { class: "table table-ch" },
      h("thead", null, h("tr", null, ["Team", "Record", "Points", "Left on bench", "Lineups", "Pickups", "Trades", "Draft"].map((c) => h("th", null, c)))),
      h("tbody", null,
        d.standings.map((t) =>
          h("tr", { class: t.rosterId === d.team.rosterId ? "me" : "" },
            h("td", null, h("a", { href: "#", onclick: (e) => { e.preventDefault(); if (t.ownerId) loadLeague(d.league.id, t.ownerId); } }, t.teamName), h("div", { class: "muted small" }, t.owner)),
            h("td", null, t.record),
            h("td", null, fmt(t.pointsFor)),
            h("td", null, fmt(t.leftOnBench)),
            ["lineups", "pickups", "trades", "draft"].map((k) => h("td", null, h("span", { class: gradeClass(t.grades[k]) }, t.grades[k] || "–"))),
          ),
        ),
      ),
    ),
  );
}

// Minimal, safe renderer for the Captain's "## heading" / "- bullet" / **bold** text.
function renderCaptainText(text) {
  const out = [];
  let list = null;
  const inline = (line) => {
    const parts = line.split(/(\*\*[^*]+\*\*)/g);
    return parts.map((p) => (p.startsWith("**") && p.endsWith("**") ? h("strong", null, p.slice(2, -2)) : p));
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) { list = null; continue; }
    if (line.startsWith("#")) { list = null; out.push(h("h3", null, inline(line.replace(/^#+\s*/, "")))); continue; }
    if (/^[-*]\s+/.test(line)) {
      if (!list) { list = h("ul"); out.push(list); }
      list.appendChild(h("li", null, inline(line.replace(/^[-*]\s+/, ""))));
      continue;
    }
    list = null;
    out.push(h("p", null, inline(line)));
  }
  return out;
}

// ---------- The Captain ----------

async function getReport() {
  const btn = $("report_btn");
  btn.disabled = true;
  btn.textContent = "The Captain is reviewing your season (this can take up to a minute)...";
  try {
    const { report } = await api("/api/captain/report", { user: state.user, league: state.league });
    $("report").replaceChildren(...renderCaptainText(report));
    btn.hidden = true;
  } catch (err) {
    $("report").replaceChildren(h("p", { class: "error" }, err.message));
  } finally {
    btn.disabled = false;
    btn.textContent = "Get my hindsight report";
  }
}

async function ask(question) {
  const chat = $("chat");
  chat.appendChild(h("div", { class: "msg me" }, question));
  const pending = h("div", { class: "msg captain muted" }, "Thinking about what you should have done...");
  chat.appendChild(pending);
  try {
    const { answer } = await api("/api/captain/ask", { user: state.user, league: state.league, question, history: state.history });
    pending.className = "msg captain";
    pending.replaceChildren(...renderCaptainText(answer));
    state.history.push({ role: "user", content: question }, { role: "assistant", content: answer });
  } catch (err) {
    pending.className = "msg captain error";
    pending.textContent = err.message;
  }
}

// ---------- Wiring ----------

$("search_form").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("search").value.trim();
  if (v) searchUser(v);
});
$("report_btn").addEventListener("click", getReport);
$("ask_form").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("question").value.trim();
  if (!q) return;
  $("question").value = "";
  ask(q);
});
$("tabs").addEventListener("click", (e) => {
  const tab = e.target.dataset && e.target.dataset.tab;
  if (!tab) return;
  e.preventDefault();
  for (const li of $("tabs").children) li.classList.toggle("active", li.firstElementChild.dataset.tab === tab);
  for (const name of ["weeks", "moves", "draft", "league"]) $("tab_" + name).hidden = name !== tab;
});

// Shareable links: ?user=alex&league=123
(function init() {
  const params = new URLSearchParams(location.search);
  const user = params.get("user") || params.get("search"); // "search" = old v1 links
  const league = params.get("league");
  if (!user) return;
  $("search").value = user;
  if (league) loadLeague(league, user);
  else searchUser(user);
})();
