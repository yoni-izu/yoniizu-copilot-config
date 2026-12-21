"""GET-only Confluence Cloud reader using the Atlassian credentials of jira_client.

There is no write path here on purpose: the only HTTP method this module sends
is GET, and only to ``/wiki/api/v2/pages``.
"""
from __future__ import annotations

import base64
from datetime import date
from html.parser import HTMLParser
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request

import jira_client
from private_paths import load_private_json


class ConfluenceError(RuntimeError):
    pass


PAGE_ID_RE = re.compile(r"\d{1,20}")
TEXT_BUDGET = 12_000
_ISO_RE = re.compile(r"\b(20\d{2})-(\d{2})-(\d{2})\b")
_DMY_RE = re.compile(r"\b(\d{1,2})[./](\d{1,2})[./](20\d{2})\b")
_HEADING_RE = re.compile(r"^(#{1,6}) (.*)$")


def page_id(url: str | None) -> str | None:
    """Page id of a Confluence page URL (``?pageId=`` or ``/pages/<id>``), else ``None``."""
    parsed = urllib.parse.urlparse(url or "")
    ident = urllib.parse.parse_qs(parsed.query).get("pageId", [""])[0]
    if not ident:
        hit = re.search(r"/pages/(\d+)(?:/|$)", parsed.path)
        ident = hit.group(1) if hit else ""
    return ident if PAGE_ID_RE.fullmatch(ident) else None


def dated(text: str | None) -> str | None:
    """Latest calendar date written in ``text`` (ISO or day-first), as ISO."""
    found = []
    for year, month, day in _ISO_RE.findall(text or ""):
        found.append((int(year), int(month), int(day)))
    for day, month, year in _DMY_RE.findall(text or ""):
        found.append((int(year), int(month), int(day)))
    days = []
    for parts in found:
        try:
            days.append(date(*parts).isoformat())
        except ValueError:
            continue
    return max(days) if days else None


class _Text(HTMLParser):
    """Confluence storage format to plain text: headings, list items, table rows."""

    BLOCKS = {"p", "div", "tr", "table", "ul", "ol", "blockquote", "pre", "ac:task", "ac:task-list"}
    KEPT_PARAMS = {("jira", "key"), ("status", "title"), ("expand", "title")}
    HIDDEN = {"ac:task-id", "ac:task-uuid", "ac:task-status"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.macros: list[str] = []
        self.param: str | None = None
        self.skip = 0
        self.depth = 0

    def _line(self) -> None:
        if self.out and not self.out[-1].endswith("\n"):
            self.out.append("\n")

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        if tag == "ac:structured-macro":
            self.macros.append(attr.get("ac:name") or "")
        elif tag == "ac:parameter":
            self.param = attr.get("ac:name") or ""
            if ((self.macros[-1] if self.macros else ""), self.param) not in self.KEPT_PARAMS:
                self.skip += 1
        elif tag in self.HIDDEN:
            self.skip += 1
        elif tag == "ac:task-body":
            self._line()
            self.out.append("- ")
        elif tag == "time" and attr.get("datetime"):
            self.out.append(attr["datetime"] + " ")
        elif tag == "ri:page" and attr.get("ri:content-title"):
            self.out.append(attr["ri:content-title"] + " ")
        elif tag == "br":
            self._line()
        elif re.fullmatch(r"h[1-6]", tag):
            self._line()
            self.out.append("#" * int(tag[1]) + " ")
        elif tag == "li":
            self._line()
            self.out.append("  " * max(self.depth - 1, 0) + "- ")
        elif tag in ("td", "th"):
            self.out.append(" | ")
        elif tag in self.BLOCKS:
            if tag in ("ul", "ol"):
                self.depth += 1
            self._line()

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag in ("ac:structured-macro", "ac:parameter", "ul", "ol") or tag in self.HIDDEN:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if tag == "ac:structured-macro":
            if self.macros:
                self.macros.pop()
        elif tag == "ac:parameter":
            if ((self.macros[-1] if self.macros else ""), self.param) not in self.KEPT_PARAMS:
                self.skip = max(self.skip - 1, 0)
            else:
                self.out.append(" ")
            self.param = None
        elif tag in self.HIDDEN:
            self.skip = max(self.skip - 1, 0)
        elif tag in ("ul", "ol"):
            self.depth = max(self.depth - 1, 0)
            self._line()
        elif tag in self.BLOCKS or tag == "li" or re.fullmatch(r"h[1-6]", tag):
            self._line()

    def handle_data(self, data):
        if self.skip:
            return
        text = re.sub(r"\s+", " ", data)
        if text.strip() or (self.out and not self.out[-1].endswith(("\n", " "))):
            self.out.append(text)

    def unknown_decl(self, data):
        if data.startswith("CDATA["):
            self.handle_data(data[6:])


def storage_to_text(storage: str | None) -> str:
    parser = _Text()
    parser.feed(storage or "")
    parser.close()
    lines = []
    for line in "".join(parser.out).splitlines():
        indent = re.match(r"((?:  )*)(?=- )|", line).group(1) or ""
        lines.append(indent + re.sub(r"[ \t]+", " ", line.strip()))
    lines = [line if line.strip(" |") else "" for line in lines]
    text = re.sub(r"\n{3,}", "\n\n", "\n".join(lines))
    return text.strip()


def newest_section(text: str) -> tuple[str, str] | None:
    """The section under the heading with the latest date, as ``(heading, text)``.

    A rolling page has one dated heading per meeting; the section runs to the
    next heading of the same or a higher level. ``None`` without dated headings.
    """
    lines = text.splitlines()
    best = None
    for index, line in enumerate(lines):
        hit = _HEADING_RE.match(line)
        day = dated(hit.group(2)) if hit else None
        if day and (best is None or day > best[0]):
            best = (day, index, len(hit.group(1)), hit.group(2).strip())
    if best is None:
        return None
    _, start, level, heading = best
    end = len(lines)
    for index in range(start + 1, len(lines)):
        hit = _HEADING_RE.match(lines[index])
        if hit and len(hit.group(1)) <= level:
            end = index
            break
    return heading, "\n".join(lines[start:end]).strip()


class ConfluenceReader:
    def __init__(self, site: str | None = None, opener=None) -> None:
        site = site or os.environ.get("JIRA_SITE") or load_private_json("config/jira.json").get("site", "")
        self.site = site.rstrip("/")
        parsed = urllib.parse.urlparse(self.site)
        if (parsed.scheme != "https" or not parsed.hostname or parsed.username
                or parsed.password or parsed.query or parsed.fragment):
            raise ConfluenceError("Confluence requires the HTTPS Atlassian site of private config/jira.json")
        try:
            email, token = jira_client.credentials(self.site)
        except jira_client.JiraError as exc:
            raise ConfluenceError(str(exc)) from None
        self.auth = "Basic " + base64.b64encode(f"{email}:{token}".encode()).decode()
        self.opener = opener or urllib.request.build_opener(jira_client.NoRedirect())

    def _get(self, path: str) -> dict:
        if not path.startswith("/wiki/api/v2/pages/"):
            raise ConfluenceError("only Confluence page reads are allowed")
        request = urllib.request.Request(
            self.site + path, method="GET",
            headers={"Authorization": self.auth, "Accept": "application/json"})
        try:
            with self.opener.open(request, timeout=30) as response:
                data = json.loads(response.read() or b"{}")
        except urllib.error.HTTPError as exc:
            raise ConfluenceError(f"Confluence read failed: HTTP {exc.code}") from None
        except jira_client.JiraError:
            raise ConfluenceError("Confluence redirected the request") from None
        except (OSError, TimeoutError) as exc:
            raise ConfluenceError(f"Confluence read failed: {exc}") from None
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise ConfluenceError("Confluence read failed: invalid JSON") from None
        if not isinstance(data, dict):
            raise ConfluenceError("Confluence read failed: expected an object")
        return data

    def page(self, ident: str) -> dict:
        if not PAGE_ID_RE.fullmatch(str(ident)):
            raise ConfluenceError("invalid Confluence page id")
        data = self._get(f"/wiki/api/v2/pages/{ident}?body-format=storage")
        version = data.get("version") or {}
        return {
            "id": str(data.get("id") or ident), "title": data.get("title") or "",
            "version": version.get("number"), "modified": version.get("createdAt"),
            "storage": ((data.get("body") or {}).get("storage") or {}).get("value") or "",
        }

    def children(self, ident: str) -> list[dict]:
        if not PAGE_ID_RE.fullmatch(str(ident)):
            raise ConfluenceError("invalid Confluence page id")
        out: list[dict] = []
        path = f"/wiki/api/v2/pages/{ident}/children?limit=250"
        for _ in range(4):
            data = self._get(path)
            out += [{"id": str(row.get("id")), "title": row.get("title") or ""}
                    for row in data.get("results") or [] if row.get("id")]
            more = (data.get("_links") or {}).get("next") or ""
            if not more.startswith("/wiki/api/v2/pages/"):
                break
            path = more
        return out

    def url(self, ident: str) -> str:
        return f"{self.site}/wiki/pages/viewpage.action?pageId={ident}"


def prep(reader: ConfluenceReader, url: str, budget: int = TEXT_BUDGET) -> dict:
    """A member's 1:1 prep text: the newest dated child page, else the newest
    dated section of the page, else the whole page."""
    ident = page_id(url)
    if not ident or urllib.parse.urlparse(url).hostname != urllib.parse.urlparse(reader.site).hostname:
        raise ConfluenceError("the member's Confluence URL is not a page of the configured site")
    kids = [(dated(kid["title"]), kid) for kid in reader.children(ident)]
    kids = [(day, kid) for day, kid in kids if day]
    if kids:
        page = reader.page(max(kids, key=lambda pair: pair[0])[1]["id"])
        mode, text, section = "child", storage_to_text(page["storage"]), None
    else:
        page = reader.page(ident)
        text = storage_to_text(page["storage"])
        found = newest_section(text)
        mode, section = ("section", found[0]) if found else ("page", None)
        text = found[1] if found else text
    return {
        "page_id": page["id"], "title": page["title"], "version": page["version"],
        "modified": page["modified"], "url": reader.url(page["id"]), "mode": mode,
        "section": section, "text": text[:budget], "truncated": len(text) > budget,
    }
