#!/usr/bin/env python3
"""
Build the Hydra V2 module help site.

    python scripts/build-help-site.py            # build every page + the index
    python scripts/build-help-site.py --check    # verify, write nothing
    python scripts/build-help-site.py Menu State # build named modules only

What it owns, and what it must never touch
------------------------------------------
The source of truth for a module's prose is the three sections inside
    module/<Name>/help.html   (#summary, #concepts, #wiring)
plus the JSON in <script id="contract"> and module/<Name>/join.json.

This builder reads those sections, keeps their inner HTML verbatim, and writes
the surrounding page: <head> + inlined theme, the hero (title, kicker, fact
strip, sigil), the sticky "on this page" rail, a wiring diagram drawn from the
contract, and the footer (back to root, previous/next module).

It then writes the same body to docs/modules/<Name>.html (theme linked, not
inlined) and regenerates docs/index.html — the table of contents.

Because the page wrapper is regenerated, editing a section by hand survives a
rebuild; editing the wrapper does not. Section innards are never rewritten.

The in-app help server (module/Basic_App/electron/ui.cjs, ~:8199) returns
help.html and nothing else, so the theme is INLINED into module pages. That is
the one reason the CSS is duplicated on disk.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import html as htmllib
import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MODULE = ROOT / "module"
DOCS = ROOT / "docs"
OUT = DOCS / "modules"
THEME = DOCS / "theme.css"

BUILD_STAMP = dt.date.today().isoformat()

# ---------------------------------------------------------------------------
# the shelf, as a reading order. key -> (label, accent, blurb, members)
# ---------------------------------------------------------------------------
GROUPS: list[tuple[str, str, str, str, list[str]]] = [
    ("way-in", "The way in", "amber", "what a person opens first",
     ["Menu", "Portal", "Echidna", "FleetConsole", "MinerConsole"]),
    ("state", "State and memory", "cyan", "what the node knows, and where it is written down",
     ["State", "StateResolver", "StateFromFile", "StateToFile", "Mirror", "Store",
      "SessionDiary", "TrainOfThought"]),
    ("plumbing", "Plumbing", "violet", "the joins between modules",
     ["Join", "Scheduler", "ProcessWrapper", "Event_Handler", "Services", "AppPlug",
      "Access", "Contract"]),
    ("devices", "Devices and voice", "green", "microphones, speakers, cameras, and a wake phrase",
     ["AudioIn", "AudioOut", "VideoIn", "WakeWord", "CommsNode", "TTS"]),
    ("compute", "Compute and models", "rose", "weights, GPUs, and the books that track them",
     ["LiteGraph", "HermesService", "MinerState", "ResourceManager", "Monitor"]),
    ("shell", "Shell and upkeep", "blue", "the window, and the cycles that keep a box alive",
     ["Basic_App", "Electron_Wrapper", "Phoenix", "PhoenixCycle", "FirstRun", "TellMom", "Core"]),
]

SECTION_META = {
    "summary":  ("Summary", "what it is for"),
    "concepts": ("Concepts", "how its parts hold together"),
    "wiring":   ("Wiring", "what it needs, what it gives back"),
}

HONESTY = ("If this page and the code disagree, the code is right and this page is a bug.")

# ---------------------------------------------------------------------------
# small helpers
# ---------------------------------------------------------------------------

def esc(s: str) -> str:
    return htmllib.escape(s, quote=True)


def plain(fragment: str) -> str:
    """Tags out, entities in, whitespace collapsed."""
    t = re.sub(r"<(script|style)\b.*?</\1>", " ", fragment, flags=re.S | re.I)
    t = re.sub(r"<br\s*/?>", " ", t, flags=re.I)
    t = re.sub(r"</p>|</li>|</h[1-6]>", " ", t, flags=re.I)
    t = re.sub(r"<[^>]+>", "", t)
    return re.sub(r"\s+", " ", htmllib.unescape(t)).strip()


def clip(text: str, n: int) -> str:
    text = text.strip()
    if len(text) <= n:
        return text
    cut = text[:n].rsplit(" ", 1)[0]
    return cut.rstrip(",;:—-") + "…"


def first_sentence(text: str, limit: int = 200) -> str:
    """One sentence, or the closest thing to it under `limit` — never a table cut in half."""
    text = text.strip()
    if len(text) <= limit:
        return text
    window = text[:limit]
    ends = [i for i in (window.rfind(". "), window.rfind("? "), window.rfind("! ")) if i >= 0]
    edge = max(ends) if ends else -1
    if edge >= int(limit * 0.45):
        return window[: edge + 1].strip()
    return clip(window, limit)


def slug(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", plain(text).lower()).strip("-")
    return s or "section"


def initials(name: str) -> str:
    parts = re.split(r"[^A-Za-z0-9]+", name)
    parts = [p for p in parts if p]
    if not parts:
        return "?"
    if len(parts) == 1:
        return parts[0][:2].upper() if len(parts[0]) > 1 else parts[0].upper()
    return (parts[0][0] + parts[1][0]).upper()


# ---------------------------------------------------------------------------
# page model
# ---------------------------------------------------------------------------

class Page:
    def __init__(self, folder: Path):
        self.dir = folder
        self.name = folder.name
        self.path = folder / "help.html"
        self.raw = self.path.read_text(encoding="utf-8", errors="replace")
        self.title = self._title()
        self.h1 = self._h1()
        self.kicker = self._kicker()
        self.contract = self._contract()
        self.join = self._join()
        self.sections = {}          # sid -> dict(head=..., inner=...)
        self.kind = str(self.contract.get("kind") or self.join.get("kind") or "").strip()
        self.port = self.contract.get("port") or self.join.get("port") or None
        # entries may be strings or objects — keep them raw, entry_label() reads both
        self.needs = list(self.contract.get("needs") or [])
        self.gives = list(self.contract.get("gives") or [])
        self.group = None
        self.accent = "blue"
        self.clash: list[str] = []      # other modules declaring the same port
        self._what: str | None = None

    # -- extraction ---------------------------------------------------------
    def _title(self) -> str:
        m = re.search(r"<title>(.*?)</title>", self.raw, re.S | re.I)
        return plain(m.group(1)) if m else f"{self.name} — Hydra V2"

    def _h1(self) -> str:
        m = re.search(r"<h1[^>]*>(.*?)</h1>", self.raw, re.S | re.I)
        return plain(m.group(1)) if m else self.name

    def _kicker(self) -> str:
        m = re.search(r'<p[^>]*class="(?:kicker|eyebrow)"[^>]*>(.*?)</p>', self.raw, re.S | re.I)
        return plain(m.group(1)) if m else ""

    def _contract(self) -> dict:
        m = re.search(r'<script[^>]*id="contract"[^>]*>(.*?)</script>', self.raw, re.S | re.I)
        if not m:
            return {}
        try:
            data = json.loads(m.group(1))
            return data if isinstance(data, dict) else {}
        except json.JSONDecodeError:
            return {}

    def _join(self) -> dict:
        f = self.dir / "join.json"
        if not f.exists():
            return {}
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (json.JSONDecodeError, OSError):
            return {}

    @property
    def what(self) -> str:
        """The module's own sentence about itself — join.json first, else its summary."""
        if self._what is not None:
            return self._what
        w = (self.join.get("what") or "").strip()
        if not w:
            s = self.sections.get("summary") or self.read_sections(self.normalize(self.raw)).get("summary")
            w = first_sentence(plain(s["inner"])) if s else ""
        self._what = re.sub(r"\s+", " ", w).strip()
        return self._what

    @property
    def boot(self):
        v = self.join.get("wiredAtBoot")
        return None if v is None else bool(v)

    # -- section handling ---------------------------------------------------
    def normalize(self, text: str) -> str:
        """Rewrite `<h2 id="x">` section markers into `<section id="x">` blocks."""
        for sid in ("summary", "concepts", "wiring"):
            if f'<section id="{sid}"' in text or f"<section id='{sid}'" in text:
                continue
            m = re.search(rf'<h2[^>]*id="{sid}"[^>]*>(.*?)</h2>', text, re.S | re.I)
            if not m:
                continue
            opens_at = m.start()
            rest = text[m.end():]
            nxt = re.search(r'<h2[^>]*id="(?:summary|concepts|wiring|contract)"|<script[^>]*id="contract"|</body>',
                            rest, re.S | re.I)
            cut = m.end() + (nxt.start() if nxt else len(rest))
            inner_head = m.group(1).strip()
            text = (text[:opens_at] + f'<section id="{sid}"><h2>{inner_head}</h2>'
                    + text[m.end():cut] + "</section>" + text[cut:])
        return text

    _SECTION_RE = re.compile(r'<section\b[^>]*\bid="(summary|concepts|wiring)"[^>]*>', re.I)

    def read_sections(self, text: str) -> dict:
        """Return {sid: {"head": str|None, "inner": str}} by depth-scanning <section>."""
        out, pos = {}, 0
        while True:
            m = self._SECTION_RE.search(text, pos)
            if not m:
                break
            sid = m.group(1).lower()
            depth, i = 1, m.end()
            while depth and i < len(text):
                nxt_open = text.find("<section", i)
                nxt_close = text.find("</section", i)
                if nxt_close == -1:
                    i = len(text)
                    break
                if nxt_open != -1 and nxt_open < nxt_close:
                    depth += 1
                    i = nxt_open + 8
                else:
                    depth -= 1
                    i = nxt_close + 10
            inner = text[m.end(): max(m.end(), i - 10)]
            pos = i

            # A section may open with an <h2>: either the author's own subtitle, or
            # this builder's generated header from a previous run. Both are removed
            # from the body; the author's words survive as the section's aside.
            head = None
            hm = re.match(r"\s*<h2[^>]*>(.*?)</h2>", inner, re.S | re.I)
            if hm:
                raw_h2 = hm.group(1)
                if 'class="n"' in raw_h2:                       # generated by this builder
                    am = re.search(r'<span class="aside">(.*?)</span>', raw_h2, re.S | re.I)
                    head = plain(am.group(1)) if am else None
                else:
                    label = plain(raw_h2)
                    if label.lower() not in ("summary", "concepts", "wiring", "details",
                                             "how it works", "overview"):
                        head = label
                inner = inner[hm.end():]

            # a fallback label or a counts line is not a subtitle — drop it so the
            # rebuild is byte-stable instead of accumulating stale asides
            if head:
                low = head.strip().lower()
                if low == SECTION_META[sid][1].lower() or re.match(r"^\d+ needs\b", low):
                    head = None
            out.setdefault(sid, {"head": head, "inner": inner.strip()})
        return out

    # -- derived text -------------------------------------------------------
    def sections_for_build(self) -> dict:
        """Sections as the builder will use them, with .lede applied to the summary."""
        text = self.normalize(self.raw)
        secs = self.read_sections(text)
        s = secs.get("summary")
        if s:
            inner = s["inner"]
            if "lede" not in inner and 'class="lead"' not in inner:
                def promote(m: re.Match) -> str:
                    attrs = m.group(1) or ""
                    if not attrs.strip():
                        return '<p class="lede">'
                    if "class=" in attrs:
                        marked = attrs.replace('class="', 'class="lede ', 1)
                        return "<p" + marked + ">"
                    return '<p class="lede"' + attrs + ">"
                inner = re.sub(r"<p(\s[^>]*)?>", promote, inner, count=1)
            s["inner"] = inner
            s["chars"] = len(plain(inner))
        w = secs.get("wiring")
        if w:
            # drop what this builder put there last time, so a rebuild replaces
            # rather than doubles it (the figure and the contract are ours)
            w["inner"] = re.sub(r'<figure class="figure">.*?</figure>\s*', "", w["inner"], flags=re.S)
            w["inner"] = re.sub(r'<script[^>]*id="contract"[^>]*>.*?</script>\s*', "", w["inner"],
                                flags=re.S)
            w["inner"] = w["inner"].strip()
            if "the code is right" not in plain(w["inner"]).lower():
                w["inner"] += f'\n<p class="honesty">{HONESTY}</p>'
        return secs


# ---------------------------------------------------------------------------
# vector art
# ---------------------------------------------------------------------------

def sigil(name: str, gives: int, kind: str) -> str:
    """A deterministic mark per module: arcs sweep, dots count the outputs."""
    h = hashlib.sha1(name.encode("utf-8")).digest()
    a1 = 20 + h[0] % 120
    a2 = 90 + h[1] % 130
    a3 = 200 + h[2] % 100
    cx = cy = 60.0
    parts = ['<svg class="sigil" viewBox="0 0 120 120" aria-hidden="true" focusable="false">']

    def arc(r: float, start: float, sweep: float, cls: str = "arc") -> None:
        sweep = max(20.0, min(sweep, 330.0))
        x1 = cx + r * math.cos(math.radians(start))
        y1 = cy + r * math.sin(math.radians(start))
        x2 = cx + r * math.cos(math.radians(start + sweep))
        y2 = cy + r * math.sin(math.radians(start + sweep))
        large = 1 if sweep > 180 else 0
        length = int(r * math.radians(sweep))
        parts.append(
            f'<path class="{cls}" style="--len:{length}" d="M{x1:.1f} {y1:.1f} '
            f'A{r} {r} 0 {large} 1 {x2:.1f} {y2:.1f}"/>'
        )

    parts.append('<circle class="ring" cx="60" cy="60" r="54" style="opacity:.18;--len:340"/>')
    arc(54, a1, 70 + h[3] % 110)
    arc(40, a2, 60 + h[4] % 120)
    arc(27, a3, 50 + h[5] % 140)

    n = max(0, min(gives, 12))
    for i in range(n):
        ang = math.radians(a1 + (300.0 * i / max(n, 1)))
        parts.append(f'<circle class="dot" cx="{cx + 54 * math.cos(ang):.1f}" '
                     f'cy="{cy + 54 * math.sin(ang):.1f}" r="1.9"/>')

    parts.append('<circle class="inner" cx="60" cy="60" r="14"/>')
    parts.append(f'<text class="glyph" x="60" y="66">{esc(initials(name))}</text>')
    parts.append("</svg>")
    return "".join(parts)


def icon_small(name: str, accent_class: str = "ico") -> str:
    """A 40px mark for index cards — same geometry, coarser, no animation cost."""
    h = hashlib.sha1(("ico:" + name).encode()).digest()
    a = 30 + h[0] % 300
    return (
        f'<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">'
        f'<circle cx="20" cy="20" r="17" fill="none" stroke="currentColor" stroke-width="1.1" opacity=".35"/>'
        f'<path d="M20 20 L{20 + 16 * math.cos(math.radians(a)):.1f} '
        f'{20 + 16 * math.sin(math.radians(a)):.1f}" stroke="currentColor" stroke-width="1.1"/>'
        f'<circle cx="20" cy="20" r="5.5" fill="none" stroke="currentColor" stroke-width="1.1"/>'
        f'<circle cx="20" cy="20" r="1.6" fill="currentColor"/>'
        f"</svg>"
    )


def entry_label(item) -> tuple[str, str]:
    """A contract entry is a string ('GET /api/x') or an object ({name, from|to})."""
    if isinstance(item, dict):
        name = str(item.get("name") or item.get("path") or item.get("route") or item.get("what") or "").strip()
        origin = str(item.get("from") or item.get("to") or "").strip()
        return name, origin
    return str(item), ""


def wiring_svg(page: Page, limit: int = 7) -> str:
    """needs → module → gives, drawn from the contract. Nothing here is invented."""
    needs, gives = page.needs, page.gives
    if not needs and not gives:
        return ""
    rows = max(min(len(needs), limit), min(len(gives), limit), 1)
    row_h, top = 32, 54
    W = 1000
    H = top + rows * row_h + 26
    hub_w, hub_h = 190, 58
    hub_x = (W - hub_w) / 2
    hub_y = top + (rows * row_h) / 2 - hub_h / 2
    box_w, box_h = 300, 24

    p = [f'<svg viewBox="0 0 {W} {H}" class="wgraph" role="img" '
         f'aria-label="Wiring: {esc(page.name)} needs {len(needs)}, gives {len(gives)}">']
    p.append(f'<text class="lbl" x="0" y="20">needs</text>')
    p.append(f'<text class="lbl" x="{W}" y="20" text-anchor="end">gives</text>')

    def column(items, side: str):
        out = []
        for i, item in enumerate(items[:limit]):
            y = top + i * row_h
            x = 0 if side == "left" else W - box_w
            raw, origin = entry_label(item)
            meth = ""
            m = re.match(r"^(GET|POST|PUT|DELETE|PATCH|WS|GET|POST)\s+(\S+)$", raw)
            if m:
                meth, raw = m.group(1), m.group(2)
            label = clip(raw, 30 if origin else 38)
            out.append(f'<rect class="node-box" x="{x}" y="{y}" width="{box_w}" height="{box_h}" rx="6"/>')
            tx = x + 12
            if meth:
                out.append(f'<text x="{tx}" y="{y + 16}" style="fill:var(--faint);font-size:9px">{meth}</text>')
                tx += 30
            out.append(f'<text x="{tx}" y="{y + 16}">{esc(label)}</text>')
            if origin:
                out.append(f'<text x="{x + box_w - 10}" y="{y + 16}" text-anchor="end" '
                           f'style="fill:var(--faint);font-size:9px">{esc(clip(origin, 18))}</text>')
        if len(items) > limit:
            y = top + limit * row_h
            out.append(f'<text class="more" x="{0 if side == "left" else W}" '
                       f'y="{y + 14}" text-anchor="{"start" if side == "left" else "end"}">'
                       f'+{len(items) - limit} more</text>')
        return out

    p += column(needs, "left")
    p += column(gives, "right")

    # edges first so the hub sits on top of them
    for i, _ in enumerate(needs[:limit]):
        y = top + i * row_h + box_h / 2
        p.append(f'<path class="edge needs flow" d="M{box_w + 6} {y:.0f} '
                 f'C{box_w + 130} {y:.0f}, {hub_x - 90:.0f} {hub_y + hub_h / 2:.0f}, '
                 f'{hub_x:.0f} {hub_y + hub_h / 2:.0f}"/>')
    for i, _ in enumerate(gives[:limit]):
        y = top + i * row_h + box_h / 2
        p.append(f'<path class="edge gives" d="M{hub_x + hub_w:.0f} {hub_y + hub_h / 2:.0f} '
                 f'C{hub_x + hub_w + 90:.0f} {hub_y + hub_h / 2:.0f}, '
                 f'{W - box_w - 130} {y:.0f}, {W - box_w - 6} {y:.0f}"/>')

    sub = f"port {page.port}" if page.port else (page.kind or "module")
    p.append(f'<rect class="hub" x="{hub_x}" y="{hub_y}" width="{hub_w}" height="{hub_h}" rx="10"/>')
    p.append(f'<text class="hub-name" x="{W/2}" y="{hub_y + 26}">{esc(clip(page.h1, 22))}</text>')
    p.append(f'<text class="hub-sub" x="{W/2}" y="{hub_y + 43}">{esc(sub)}</text>')
    p.append("</svg>")
    return "".join(p)


HYDRA_MARK = (
    '<svg class="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
    'stroke-width="1.4" stroke-linecap="round" aria-hidden="true">'
    '<path d="M12 3v4M12 17v4M4.2 7.5l3.5 2M16.3 14.5l3.5 2M4.2 16.5l3.5-2M16.3 9.5l3.5-2"/>'
    '<circle cx="12" cy="12" r="4.2"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/>'
    "</svg>"
)

HOME_ICON = (
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" '
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>'
)

ARROW_L = ('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" '
           'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>')
ARROW_R = ('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" '
           'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>')


def section_title(n: int, label: str, aside: str) -> str:
    a = f'<span class="aside">{esc(aside)}</span>' if aside else ""
    return f'<h2><span class="n">{n:02d}</span>{esc(label)}{a}</h2>'


def add_h3_ids(inner: str, sid: str) -> tuple[str, list[tuple[str, str]]]:
    """Give every h3 an id so the rail can link to it."""
    found: list[tuple[str, str]] = []
    seen: dict[str, int] = {}

    def repl(m: re.Match) -> str:
        attrs, text = m.group(1) or "", m.group(2)
        label = plain(text)
        if not label:
            return m.group(0)
        s = slug(label)
        seen[s] = seen.get(s, 0) + 1
        if seen[s] > 1:
            s = f"{s}-{seen[s]}"
        found.append((s, label))
        if 'id="' in attrs:
            return m.group(0)
        return f'<h3 id="{s}"{attrs}>{text}</h3>'

    return re.sub(r"<h3(\s[^>]*)?>(.*?)</h3>", repl, inner, flags=re.S | re.I), found


# ---------------------------------------------------------------------------
# page renderers
# ---------------------------------------------------------------------------

def render_page(page: Page, secs: dict, prev: "Page|None", nxt: "Page|None",
                theme_inline: str | None, root_href: str, served: bool,
                nav: str = "{n}.html") -> str:
    """`nav` is how one module page addresses another in this tree:
       docs/modules/X.html -> "Menu.html";  module/X/help.html -> "../Menu/help.html"."""
    rail_items: list[tuple[str, str, str]] = []
    body_parts: list[str] = []
    n = 0
    for sid in ("summary", "concepts", "wiring"):
        s = secs.get(sid)
        if not s:
            continue
        n += 1
        label, fallback = SECTION_META[sid]
        aside = s.get("head") or fallback
        if sid == "wiring":
            aside = f"{len(page.needs)} needs · {len(page.gives)} gives"
        inner = s["inner"]
        if sid == "wiring":
            fig = wiring_svg(page)
            if fig:
                inner = (f'<figure class="figure">{fig}<figcaption>'
                         f'<span class="legend needs"><i></i><b>needs</b> — what it asks of the box</span>'
                         f'<span class="legend gives"><i></i><b>gives</b> — what it answers with</span>'
                         f'<span class="legend" style="margin-left:auto">drawn from <code>#contract</code></span>'
                         f"</figcaption></figure>" + inner)
            # the machine-readable half of the same table — kept with the prose it
            # mirrors, because a page whose contract vanished still passes a gate.
            if page.contract:
                blob = json.dumps(page.contract, indent=2, ensure_ascii=False)
                inner += (f'\n<script type="application/json" id="contract">\n{blob}\n</script>')
        inner, subs = add_h3_ids(inner, sid)
        rail_items.append((sid, f"{n:02d} {label}", ""))
        for anchor, text in subs:
            rail_items.append((anchor, text, "sub"))
        body_parts.append(
            f'<section id="{sid}" class="section">{section_title(n, label, aside)}{inner}</section>'
        )

    rail = "".join(
        f'<li><a href="#{a}"><span class="num">{t.split(" ")[0]}</span>{esc(" ".join(t.split(" ")[1:]))}</a></li>'
        if not sub else f'<li><a href="#{a}" style="padding-left:26px;font-size:12px">{esc(t)}</a></li>'
        for a, t, sub in rail_items
    )

    facts: list[tuple[str, str, str]] = []          # (key, value, css class)
    if page.kind:
        facts.append(("kind", page.kind, ""))
    if page.port:
        facts.append(("port", str(page.port), "accent warn" if page.clash else "accent"))
    if page.needs:
        facts.append(("needs", str(len(page.needs)), ""))
    if page.gives:
        facts.append(("gives", str(len(page.gives)), ""))
    cells: list[str] = []
    for k, v, cls in facts:
        title = ""
        if k == "port" and page.clash:
            title = ' title="also declared by ' + esc(", ".join(page.clash)) + '"'
        klass = ' class="' + cls + '"' if cls else ""
        cells.append(f"<div{title}><dt>{esc(k)}</dt><dd{klass}>{esc(v)}</dd></div>")
    fact_html = "".join(cells)

    # keep the authored kicker to its first two beats — the rest is the tagline's job
    kicker = page.kicker or (f"{page.kind} · :{page.port}" if page.port else page.kind or "module")
    beats = [b.strip() for b in kicker.split("·") if b.strip()]
    if len(beats) > 2 or len(kicker) > 62:
        beats = beats[:1] if len(beats[0]) > 46 else beats[:2]
    kicker = " · ".join(beats) if beats else "module"
    # No deck line in the hero: the same sentence is the lede one heading below, and
    # saying it twice inside one screen is how a page starts to feel like a brochure.
    tagline = ""

    theme_block = (f"<style>\n{theme_inline}\n</style>" if theme_inline is not None
                   else '<link rel="stylesheet" href="../theme.css">')

    prev_html = (f'<a class="step prev" data-mod="{esc(prev.name)}" href="{esc(nav.format(n=prev.name))}">'
                 f'<span class="k">previous</span>'
                 f'<span class="v">← {esc(prev.h1)}</span></a>' if prev else
                 '<span class="step prev disabled"><span class="k">previous</span><span class="v">—</span></span>')
    next_html = (f'<a class="step next" data-mod="{esc(nxt.name)}" href="{esc(nav.format(n=nxt.name))}">'
                 f'<span class="k">next</span>'
                 f'<span class="v">{esc(nxt.h1)} →</span></a>' if nxt else
                 '<span class="step next disabled"><span class="k">next</span><span class="v">—</span></span>')

    desc = esc(clip(page.what, 240))
    return f"""<!doctype html>
<html lang="en" data-accent="{page.accent}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(page.title)}</title>
<meta name="description" content="{desc}">
<meta name="generator" content="scripts/build-help-site.py">
{theme_block}
</head>
<body>
<div class="progress" aria-hidden="true"></div>
<div class="shell">

  <nav class="topbar" aria-label="breadcrumb">
    <a class="brand" href="{root_href}" data-root>{HYDRA_MARK}Hydra</a>
    <span class="crumbs"><span class="sep">/</span>
      <a href="{root_href}" data-root>modules</a>
      <span class="sep">/</span><span class="here">{esc(page.h1)}</span></span>
    <span class="spacer"></span>
    <a class="step" href="{root_href}" data-root>index</a>
  </nav>

  <aside class="rail" aria-label="on this page">
    <h2>On this page</h2>
    <ol>{rail}</ol>
    <div class="rail-foot">
      <a href="{root_href}" data-root>← all modules</a>
    </div>
  </aside>

  <main>
    <header class="hero">
      {sigil(page.name, len(page.gives), page.kind)}
      <p class="kicker">{esc(kicker)}</p>
      <h1>{esc(page.h1)}</h1>
      {f'<p class="tagline">{esc(tagline)}</p>' if tagline else ''}
      {f'<dl class="facts">{fact_html}</dl>' if facts else ''}
    </header>

{chr(10).join("    " + b for b in body_parts)}
  </main>

  <nav class="footnav" aria-label="end of page">
    <a class="home" href="{root_href}" data-root>
      {HOME_ICON}
      <span><span class="t">Back to the module index</span>
      <span class="s">All {len(GROUPS)} shelves, every module, every port — docs/index.html</span></span>
      <span class="arrow">→</span>
    </a>
    {prev_html}
    {next_html}
    <div class="colophon">
      <span>Hydra V2</span>
      <span>built {BUILD_STAMP}</span>
      <span>source <code>module/{esc(page.name)}/help.html</code></span>
      <span>theme <code>docs/theme.css</code></span>
    </div>
  </nav>

</div>
<script>
/* Opened from disk, the root link walks up to docs/index.html and "next" walks
   to ../<Other>/help.html. Served by the in-app help server
   (module/Basic_App/electron/ui.cjs) the page lives at /<ModuleName>, where the
   index is "/" and a sibling is "/<Other>". One branch keeps both honest. */
(function () {{
  if (/^\\/[A-Za-z0-9_]+$/.test(location.pathname)) {{
    document.querySelectorAll('a[data-root]').forEach(function (a) {{ a.setAttribute('href', '/'); }});
    document.querySelectorAll('a[data-mod]').forEach(function (a) {{
      a.setAttribute('href', '/' + a.getAttribute('data-mod'));
    }});
  }}
}})();
</script>
</body>
</html>
"""


def render_index(pages: list[Page]) -> str:
    doors = [p for p in pages if p.port]
    ports = sorted({int(p.port) for p in pages if p.port and str(p.port).isdigit()})
    contracts = [p for p in pages if p.needs or p.gives]
    booted = [p for p in pages if p.boot]

    groups_html = []
    for key, label, accent, blurb, members in GROUPS:
        chosen = [p for p in pages if p.group == key]
        if not chosen:
            continue
        cards = []
        for p in chosen:
            if not p.port:
                port = ""
            elif p.clash:
                port = (f'<span class="port warn" title="also declared by {esc(", ".join(p.clash))}">'
                        f'{esc(str(p.port))}</span>')
            else:
                port = f'<span class="port">{esc(str(p.port))}</span>'
            meta = []
            if p.kind:
                meta.append(f'<span><span class="k">·</span>{esc(p.kind)}</span>')
            if p.needs or p.gives:
                meta.append(f"<span>{len(p.needs)} in</span><span>{len(p.gives)} out</span>")
            cards.append(f"""      <a class="card" href="modules/{esc(p.name)}.html"
         data-name="{esc(p.h1.lower())} {esc(p.name.lower())} {esc(p.kind.lower())} {esc(str(p.port or ''))} {esc(p.what.lower())}"
         data-group="{key}">
        <span class="ico">{icon_small(p.name)}</span>
        <span class="body">
          <span class="name">{esc(p.h1)}{port}</span>
          <span class="what">{esc(clip(p.what, 168))}</span>
          <span class="meta">{"".join(meta)}</span>
        </span>
      </a>""")
        groups_html.append(f"""  <section class="group" id="{key}" data-accent="{accent}">
    <div class="group-head">
      <h2>{esc(label)}</h2>
      <span class="count">{len(chosen)}</span>
      <span class="blurb">{esc(blurb)}</span>
    </div>
    <div class="cards">
{chr(10).join(cards)}
    </div>
  </section>""")

    chips = "".join(
        f'<button class="chip" data-filter="{key}" aria-pressed="false">'
        f'<span class="dot"></span>{esc(label)}</button>'
        for key, label, *_ in GROUPS
    )

    total = len(pages)
    stats = [
        (str(total), "module pages"),
        (str(len(doors)), "with a port"),
        (str(len(contracts)), "publish a contract"),
        (str(len(ports)), "distinct ports"),
    ]
    stats_html = "".join(
        f'<div class="stat"><span class="n">{v}</span><span class="l">{esc(l)}</span></div>'
        for v, l in stats
    )

    clashed: dict[str, list[str]] = {}
    for p in pages:
        if p.clash:
            clashed.setdefault(str(p.port), []).append(p.name)
    clash_note = ""
    if clashed:
        listing = " · ".join(
            f"<code>{esc(port)}</code> <span class=\"who\">{esc(', '.join(names))}</span>"
            for port, names in sorted(clashed.items())
        )
        clash_note = (
            f'<p class="clashnote"><span aria-hidden="true">⚠</span> '
            f"{len(clashed)} port{'s' if len(clashed) > 1 else ''} declared by more than one page — "
            f"{listing}. The pages say so themselves; the index only repeats it.</p>"
        )

    return f"""<!doctype html>
<html lang="en" data-accent="blue">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hydra V2 — module index</title>
<meta name="description" content="Every module in the Hydra V2 shelf: what it is for, how it holds together, and what it needs from the box.">
<meta name="generator" content="scripts/build-help-site.py">
<link rel="stylesheet" href="theme.css">
</head>
<body>
<div class="shell index">

  <header class="index-hero">
    <p class="eyebrow">Hydra V2 · shelf documentation</p>
    <h1>The modules<span class="dim">, and what each one does.</span></h1>
    <p class="sub">Every page below is written by the module it describes and served from the same
    file the app opens — one page per module, one contract per page. Read the summary for the shape,
    the wiring for the facts.</p>
    <div class="stats">{stats_html}</div>
    {clash_note}
  </header>

  <div class="tools">
    <label class="search">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>
      </svg>
      <input id="q" type="search" placeholder="Search {total} modules…"
             autocomplete="off" aria-label="Search modules">
    </label>
    {chips}
  </div>

  <main id="shelf">
{chr(10).join(groups_html)}
  </main>

  <p class="empty" id="none" hidden>No module matches that. Clear the search to see all {total}.</p>

  <nav class="footnav" aria-label="end of page">
    <a class="home" href="README.md">
      {HOME_ICON}
      <span><span class="t">The rest of the docs tree</span>
      <span class="s">README, notebooklm briefings, and what has been archived</span></span>
      <span class="arrow">→</span>
    </a>
    <div class="colophon">
      <span>Hydra V2 · node 123</span>
      <span>built {BUILD_STAMP}</span>
      <span>generator <code>scripts/build-help-site.py</code></span>
      <span>theme <code>docs/theme.css</code></span>
    </div>
  </nav>

</div>
<script>
(function () {{
  var q = document.getElementById('q');
  var cards = Array.prototype.slice.call(document.querySelectorAll('.card'));
  var groups = Array.prototype.slice.call(document.querySelectorAll('.group'));
  var chips = Array.prototype.slice.call(document.querySelectorAll('.chip'));
  var none = document.getElementById('none');
  var active = null;

  function apply() {{
    var term = (q.value || '').trim().toLowerCase();
    var shown = 0;
    cards.forEach(function (card) {{
      var okTerm = !term || card.dataset.name.indexOf(term) !== -1;
      var okGroup = !active || card.dataset.group === active;
      var vis = okTerm && okGroup;
      card.classList.toggle('hidden', !vis);
      if (vis) shown++;
    }});
    groups.forEach(function (g) {{
      var any = g.querySelector('.card:not(.hidden)');
      g.classList.toggle('hidden', !any);
    }});
    none.hidden = shown !== 0;
  }}

  q.addEventListener('input', apply);
  q.addEventListener('keydown', function (e) {{ if (e.key === 'Escape') {{ q.value = ''; apply(); }} }});
  chips.forEach(function (c) {{
    c.addEventListener('click', function () {{
      active = (active === c.dataset.filter) ? null : c.dataset.filter;
      chips.forEach(function (o) {{ o.setAttribute('aria-pressed', String(o.dataset.filter === active)); }});
      apply();
    }});
  }});
  document.addEventListener('keydown', function (e) {{
    if (e.key === '/' && document.activeElement !== q) {{ e.preventDefault(); q.focus(); }}
  }});
}})();
</script>
</body>
</html>
"""


# ---------------------------------------------------------------------------
# driver
# ---------------------------------------------------------------------------

def collect() -> list[Page]:
    pages = []
    for d in sorted(MODULE.iterdir()):
        if d.is_dir() and (d / "help.html").exists():
            try:
                pages.append(Page(d))
            except Exception as e:                                  # noqa: BLE001
                print(f"  !! {d.name}: {e}", file=sys.stderr)
    by_name = {p.name: p for p in pages}
    for key, label, accent, blurb, members in GROUPS:
        for name in members:
            p = by_name.get(name)
            if p:
                p.group, p.accent = key, accent
    for p in pages:                       # anything unlisted still gets a home
        if not p.group:
            p.group, p.accent = "shell", "blue"
            print(f"  -- {p.name} is in no group; filed under 'shell'. Add it to GROUPS.")
    order = [name for _, _, _, _, members in GROUPS for name in members]
    rank = {n: i for i, n in enumerate(order)}
    pages.sort(key=lambda p: (rank.get(p.name, 999), p.name))

    # a port declared by two pages is a finding, not a detail: mark both sides
    by_port: dict[str, list[Page]] = {}
    for p in pages:
        if p.port and str(p.port).isdigit():
            by_port.setdefault(str(p.port), []).append(p)
    for group in by_port.values():
        if len(group) > 1:
            for p in group:
                p.clash = [o.name for o in group if o is not p]
    return pages


def main() -> int:
    ap = argparse.ArgumentParser(description="Build the Hydra module help site.")
    ap.add_argument("only", nargs="*", help="module folders to build (default: all)")
    ap.add_argument("--check", action="store_true", help="verify only, write nothing")
    args = ap.parse_args()

    if not THEME.exists():
        print(f"!! {THEME} is missing — nothing to build with.", file=sys.stderr)
        return 2
    theme_text = THEME.read_text(encoding="utf-8")

    pages = collect()
    if args.only:
        wanted = {w.lower() for w in args.only}
        pages = [p for p in pages if p.name.lower() in wanted]
        if not pages:
            print("!! no module matched", file=sys.stderr)
            return 2

    # prev / next follows the full shelf order, even when building a subset
    full = collect()
    order = [p.name for p in full]
    pos = {n: i for i, n in enumerate(order)}

    problems, written = [], 0
    OUT.mkdir(parents=True, exist_ok=True)

    for page in pages:
        secs = page.sections_for_build()
        page.sections = secs
        missing = [s for s in ("summary", "concepts", "wiring") if s not in secs]
        if missing:
            problems.append(f"{page.name}: no {', '.join('#' + m for m in missing)} — page left untouched")
            continue
        thin = secs["summary"].get("chars", 0) < 80
        if thin:
            problems.append(f"{page.name}: #summary is only {secs['summary'].get('chars', 0)} chars")

        i = pos.get(page.name, 0)
        prev = full[i - 1] if i > 0 else None
        nxt = full[i + 1] if i + 1 < len(full) else None

        # 1. the page the app serves — theme inlined, root link walks to docs/,
        #    siblings are module folders (module/X/help.html -> ../Y/help.html)
        served_html = render_page(page, secs, prev, nxt, theme_text, "../../docs/index.html",
                                  served=True, nav="../{n}/help.html")
        # 2. the copy on the docs site — same body, theme linked, siblings in the same folder
        site_html = render_page(page, secs, prev, nxt, None, "../index.html",
                                served=False, nav="{n}.html")

        if not args.check:
            page.path.write_text(served_html, encoding="utf-8")
            (OUT / f"{page.name}.html").write_text(site_html, encoding="utf-8")
        written += 1

    if not args.only and not args.check:
        index_html = render_index(full)
        (DOCS / "index.html").write_text(index_html, encoding="utf-8")
        manifest = {
            "generated": BUILD_STAMP,
            "generator": "scripts/build-help-site.py",
            "count": len(full),
            "modules": [
                {
                    "name": p.name,
                    "title": p.h1,
                    "group": p.group,
                    "accent": p.accent,
                    "kind": p.kind or None,
                    "port": p.port,
                    "boot": p.boot,
                    "needs": p.needs,
                    "gives": p.gives,
                    "page": f"modules/{p.name}.html",
                    "source": f"module/{p.name}/help.html",
                }
                for p in full
            ],
        }
        (DOCS / "help-index.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    verb = "checked" if args.check else "wrote"
    print(f"{verb} {written} module page(s)"
          + ("" if args.check or args.only else f" + docs/index.html + docs/help-index.json"))
    for p in problems:
        print(f"  !! {p}", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
