"""Rich link previews and a lightweight YouTube caption fetcher (no extra dependencies)."""
from __future__ import annotations

import http.client
import ipaddress
import json
import re
import time
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Dict, List, Optional

from .config import PREVIEWS_DIR
from .helpers import external_language_code, now_iso, write_text_atomic


def _is_public_ip(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    return ip.is_global and not ip.is_multicast and not ip.is_reserved


def _is_public_url(url: str) -> bool:
    import socket
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return False
    host = parsed.hostname.lower()
    if host in ("localhost", "127.0.0.1", "::1") or host.endswith(".local"):
        return False
    try:
        infos = socket.getaddrinfo(host, None)
        for info in infos:
            if not _is_public_ip(info[4][0]):
                return False
    except Exception:
        return False
    return True


def _refuse_private_peer(conn: http.client.HTTPConnection) -> None:
    # A name can point to another address by the time the connection opens. A proxy is on this network by design.
    if not urllib.request.getproxies() and not _is_public_ip(conn.sock.getpeername()[0]):
        conn.close()
        raise ValueError("Connection to a non-public address blocked.")


class _PublicHTTP(http.client.HTTPConnection):
    def connect(self):
        super().connect()
        _refuse_private_peer(self)


class _PublicHTTPS(http.client.HTTPSConnection):
    def connect(self):
        super().connect()
        _refuse_private_peer(self)


class _PublicHTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(_PublicHTTP, req)


class _PublicHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(_PublicHTTPS, req)


def _http_get_text(url: str, timeout: float = 6.0, max_bytes: int = 1_500_000, accept: str = "*/*") -> str:
    class PublicRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            if not _is_public_url(newurl):
                raise ValueError("Redirect to non-public URL blocked.")
            return super().redirect_request(req, fp, code, msg, headers, newurl)

    if not _is_public_url(url):
        raise ValueError("Only public http/https URLs are supported.")
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
            "Accept": accept,
            "Accept-Language": "en-US,en;q=0.9,bg;q=0.8",
        },
    )
    with urllib.request.build_opener(PublicRedirect, _PublicHTTPHandler, _PublicHTTPSHandler).open(req, timeout=timeout) as resp:
        final_url = resp.geturl()
        if not _is_public_url(final_url):
            raise ValueError("Redirect to non-public URL blocked.")
        raw = resp.read(max_bytes)
        charset = resp.headers.get_content_charset() or "utf-8"
        return raw.decode(charset, errors="replace")


def extract_youtube_id(url: str) -> Optional[str]:
    p = urllib.parse.urlparse(url)
    host = (p.hostname or "").lower()
    if "youtu.be" in host:
        vid = p.path.strip("/").split("/")[0]
        return vid if re.match(r"^[A-Za-z0-9_-]{11}$", vid) else None
    if "youtube.com" in host or "youtube-nocookie.com" in host:
        qs = urllib.parse.parse_qs(p.query)
        if "v" in qs and re.match(r"^[A-Za-z0-9_-]{11}$", qs["v"][0]):
            return qs["v"][0]
        m = re.search(r"/(?:shorts|embed|live)/([A-Za-z0-9_-]{11})", p.path)
        if m:
            return m.group(1)
    return None


def _strip_html(raw: str) -> str:
    import html as _html
    txt = re.sub(r"<br\s*/?>", "\n", raw or "", flags=re.I)
    txt = re.sub(r"<[^<>]+>", "", txt)
    return re.sub(r"[ \t]+", " ", _html.unescape(txt)).strip()


class _PageHead(HTMLParser):
    """The <title> and <meta> texts of a page. One pass, so a page made to be slow to search cannot hold it up."""

    class Done(Exception):
        pass

    def __init__(self) -> None:
        super().__init__()
        self.meta: Dict[str, str] = {}
        self.title: Optional[str] = None
        self._in_title = False

    def handle_starttag(self, tag, attrs):
        if tag == "title" and self.title is None:
            self._in_title, self.title = True, ""
        elif tag == "meta":
            values = {k: v or "" for k, v in reversed(attrs)}
            for name in (values.get("property"), values.get("name")):
                if name and values.get("content"):
                    self.meta.setdefault(name.strip().lower(), values["content"].strip())
        elif tag == "body" and self.meta.get("og:title"):
            raise self.Done

    def handle_startendtag(self, tag, attrs):
        if tag != "title":  # <title/> in a drawing has no text to wait for
            self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False

    def handle_data(self, data):
        if self._in_title:
            self.title += data

    @classmethod
    def of(cls, page: str) -> "_PageHead":
        head = cls()
        try:
            head.feed(page)
            head.close()
        except cls.Done:
            pass
        return head


def fetch_link_preview(url: str) -> Dict[str, Any]:
    import hashlib
    import html as _html
    key = hashlib.sha1(url.encode("utf-8")).hexdigest()
    cache_file = PREVIEWS_DIR / f"{key}.json"
    if cache_file.is_file():
        try:
            cached = json.loads(cache_file.read_text(encoding="utf-8"))
            # A preview that could not be read in full is tried again after an hour.
            if isinstance(cached, dict) and cached.get("url") == url and (
                    not cached.get("partial") or time.time() - cache_file.stat().st_mtime < 3600):
                return cached
        except (OSError, ValueError):
            pass
    if not _is_public_url(url):
        raise ValueError("Invalid or non-public URL")
    PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)

    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower().replace("www.", "")
    out: Dict[str, Any] = {
        "url": url,
        "provider": "web",
        "site": host,
        "title": "",
        "description": "",
        "author": "",
        "image": "",
        "videoId": None,
        "fetchedAt": now_iso(),
        "partial": False,
    }

    try:
        yt_id = extract_youtube_id(url)
        if yt_id:
            out["provider"] = "youtube"
            out["site"] = "YouTube"
            out["videoId"] = yt_id
            out["image"] = f"https://i.ytimg.com/vi/{yt_id}/hqdefault.jpg"
            try:
                oembed_url = f"https://www.youtube.com/oembed?url={urllib.parse.quote(url, safe='')}&format=json"
                data = json.loads(_http_get_text(oembed_url, timeout=6.0, accept="application/json"))
                out["title"] = str(data.get("title") or "")
                out["author"] = str(data.get("author_name") or "")
                if data.get("thumbnail_url"):
                    out["image"] = str(data["thumbnail_url"])
            except Exception:
                out["partial"] = True
        elif host in ("x.com", "twitter.com", "mobile.twitter.com", "fxtwitter.com"):
            out["provider"] = "x"
            out["site"] = "X"
            try:
                norm = url.replace("://x.com", "://twitter.com")
                oembed_url = f"https://publish.twitter.com/oembed?omit_script=true&url={urllib.parse.quote(norm, safe='')}"
                data = json.loads(_http_get_text(oembed_url, timeout=6.0, accept="application/json"))
                out["author"] = str(data.get("author_name") or "")
                out["title"] = f"{out['author']} on X" if out["author"] else "Post on X"
                out["description"] = _strip_html(str(data.get("html") or ""))[:420]
            except Exception:
                out["title"] = "Post on X"
                out["partial"] = True
        elif "reddit.com" in host or host == "redd.it":
            out["provider"] = "reddit"
            out["site"] = "Reddit"
            try:
                clean = url.split("?")[0].rstrip("/")
                if not clean.endswith(".json"):
                    clean = clean + ".json"
                raw = _http_get_text(clean, timeout=6.0, accept="application/json")
                data = json.loads(raw)
                post = data[0]["data"]["children"][0]["data"]
                out["title"] = str(post.get("title") or "")
                out["author"] = f"r/{post.get('subreddit', '')} · u/{post.get('author', '')}"
                out["description"] = str(post.get("selftext") or "")[:380].strip()
                thumb = str(post.get("thumbnail") or "")
                preview_imgs = post.get("preview", {}).get("images", [])
                if preview_imgs:
                    src = preview_imgs[0].get("source", {}).get("url") or ""
                    out["image"] = _html.unescape(src)
                elif thumb.startswith("http"):
                    out["image"] = thumb
            except Exception:
                out["title"] = "Reddit post"
                out["partial"] = True
        else:
            page = _http_get_text(url, timeout=6.0, accept="text/html,application/xhtml+xml")
            head = _PageHead.of(page)

            def meta(prop: str) -> str:
                return head.meta.get(prop, "")

            out["title"] = meta("og:title") or meta("twitter:title")
            if not out["title"]:
                out["title"] = " ".join((head.title or "").split())[:160] or host
            out["description"] = (meta("og:description") or meta("description") or meta("twitter:description"))[:360]
            out["site"] = meta("og:site_name") or host
            img = meta("og:image") or meta("twitter:image")
            if img:
                out["image"] = urllib.parse.urljoin(url, img)
    except Exception:
        out["partial"] = True
        if not out["title"]:
            out["title"] = host

    try:
        write_text_atomic(cache_file, json.dumps(out, indent=2, ensure_ascii=False))
    except OSError:
        pass
    return out


def _transcript_cache_file(video_id: str, preferred_lang: Optional[str] = None) -> Path:
    """tx_<id>.json holds a transcript the user pasted; tx_<id>.<lang>.json caches one fetched for a language."""
    PREVIEWS_DIR.mkdir(parents=True, exist_ok=True)
    safe_vid = re.sub(r"[^A-Za-z0-9_-]", "", video_id or "")[:20]
    if preferred_lang is None:
        return PREVIEWS_DIR / f"tx_{safe_vid}.json"
    safe_lang = re.sub(r"[^a-z]", "", str(preferred_lang).lower())[:8] or "auto"
    return PREVIEWS_DIR / f"tx_{safe_vid}.{safe_lang}.json"


def _cached_transcript(path: Path) -> Optional[Dict[str, Any]]:
    try:
        cached = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return cached if isinstance(cached, dict) and cached.get("lines") else None


def score_caption_track(track: Dict[str, Any], preferred_lang: str) -> int:
    """Rank a YouTube caption track: the preferred language first, then English, then Bulgarian.

    Only the primary language subtag counts, so "es" also matches "es-MX" and "es-419".
    """
    primary = str(track.get("languageCode") or "").lower().split("-")[0]
    preferred = external_language_code(preferred_lang)
    score = 0
    if preferred != "auto" and primary == preferred:
        score += 100
    elif primary == "en":
        score += 60
    elif primary == "bg":
        score += 55
    if str(track.get("kind") or "") != "asr":
        score += 10  # Prefer human-edited captions over auto-generated when both exist
    return score


def fetch_youtube_transcript(url: str, preferred_lang: str = "auto") -> Dict[str, Any]:
    """Fetch public YouTube caption tracks using stdlib only (no anti-bot bypass)."""
    import html as _html
    import xml.etree.ElementTree as ET

    vid = extract_youtube_id(url)
    if not vid:
        raise ValueError("Not a valid YouTube URL.")

    # A transcript the user pasted always wins, whatever language is preferred.
    shared = _cached_transcript(_transcript_cache_file(vid))
    if shared and shared.get("source") == "pasted":
        return shared
    # Fetched transcripts are cached per preferred language. Older versions cached them in the shared
    # file; reuse such an entry only when it matches the language asked for now.
    if shared and (preferred_lang in ("", "auto")
                   or score_caption_track({"languageCode": shared.get("language")}, preferred_lang) >= 100):
        return shared
    cache_path = _transcript_cache_file(vid, preferred_lang or "auto")
    cached = _cached_transcript(cache_path)
    if cached:
        return cached

    watch_url = f"https://www.youtube.com/watch?v={vid}"
    page = _http_get_text(watch_url, timeout=8.0, max_bytes=2_500_000, accept="text/html")

    m = re.search(r'"captionTracks"\s*:\s*(\[.*?\])\s*,\s*"audioTracks"', page)
    if not m:
        m = re.search(r'"captionTracks"\s*:\s*(\[.*?\])', page)
    if not m:
        gated = ("consent.youtube.com" in page) or ("LOGIN_REQUIRED" in page) or ("not a bot" in page.lower())
        note = (
            "YouTube requires a browser check / sign-in for automatic captions here. "
            "Open the video, copy its transcript (Show transcript → copy), and paste it below — it saves locally once."
            if gated
            else "No public captions found for this video. You can paste a transcript below anytime."
        )
        return {"videoId": vid, "available": False, "gated": gated, "lines": [], "language": "", "note": note}

    try:
        tracks = json.loads(m.group(1))
    except ValueError:
        return {"videoId": vid, "available": False, "lines": [], "language": "", "note": "Could not parse caption tracks."}
    if not tracks:
        return {"videoId": vid, "available": False, "lines": [], "language": "", "note": "Captions are disabled for this video."}

    chosen = max(tracks, key=lambda tr: score_caption_track(tr, preferred_lang))
    cap_url = str(chosen.get("baseUrl") or "")
    if not cap_url:
        return {"videoId": vid, "available": False, "lines": [], "language": "", "note": "Caption URL missing."}

    # Request clean JSON3 (supports srv1/srv3 XML fallback as well)
    if "fmt=" in cap_url:
        cap_url = re.sub(r"fmt=[^&]+", "fmt=srv1", cap_url)
    raw_text = _http_get_text(cap_url, timeout=8.0, max_bytes=2_000_000, accept="text/xml,application/json,*/*")

    lines: List[Dict[str, Any]] = []
    if raw_text.lstrip().startswith("{"):
        try:
            payload = json.loads(raw_text)
            for ev in payload.get("events", []):
                segs = ev.get("segs") or []
                txt = "".join(str(s.get("utf8") or "") for s in segs).replace("\n", " ").strip()
                if not txt:
                    continue
                start = float(ev.get("tStartMs") or 0.0) / 1000.0
                mins = int(start // 60)
                secs = int(start % 60)
                hrs = mins // 60
                ts = f"{hrs}:{mins % 60:02d}:{secs:02d}" if hrs else f"{mins:02d}:{secs:02d}"
                lines.append({"start": round(start, 1), "timestamp": ts, "text": txt})
        except Exception:
            pass
    else:
        try:
            root = ET.fromstring(raw_text)
            for node in root.findall(".//text"):
                start = float(node.attrib.get("start") or 0.0)
                txt = _html.unescape("".join(node.itertext())).replace("\n", " ").strip()
                if not txt:
                    continue
                mins = int(start // 60)
                secs = int(start % 60)
                hrs = mins // 60
                ts = f"{hrs}:{mins % 60:02d}:{secs:02d}" if hrs else f"{mins:02d}:{secs:02d}"
                lines.append({"start": round(start, 1), "timestamp": ts, "text": txt})
            if not lines:
                for node in root.findall(".//p"):
                    t_ms = node.attrib.get("t")
                    if t_ms is None:
                        continue
                    start = float(t_ms) / 1000.0
                    txt = _html.unescape("".join(node.itertext())).replace("\n", " ").strip()
                    if not txt:
                        continue
                    mins = int(start // 60)
                    secs = int(start % 60)
                    hrs = mins // 60
                    ts = f"{hrs}:{mins % 60:02d}:{secs:02d}" if hrs else f"{mins:02d}:{secs:02d}"
                    lines.append({"start": round(start, 1), "timestamp": ts, "text": txt})
        except Exception:
            pass
    if not lines:
        return {"videoId": vid, "available": False, "lines": [], "language": "", "note": "Captions could not be loaded automatically — paste the transcript below to underline lines."}

    # Merge tiny 1–2s chunks into comfortable readable ~8s phrases for effortless underlining
    merged: List[Dict[str, Any]] = []
    buf: Dict[str, Any] = {}
    for ln in lines:
        if not buf:
            buf = dict(ln)
        elif ln["start"] - buf["start"] < 9.0 and len(buf["text"]) + len(ln["text"]) < 190:
            buf["text"] = f"{buf['text']} {ln['text']}"
        else:
            merged.append(buf)
            buf = dict(ln)
    if buf:
        merged.append(buf)

    langs = [str(t.get("languageCode") or "") for t in tracks if t.get("languageCode")]
    result = {
        "videoId": vid,
        "available": bool(merged),
        "language": str(chosen.get("languageCode") or ""),
        "languages": list(dict.fromkeys(langs)),
        "lines": merged[:450],
        "note": "" if merged else "Captions were empty.",
    }
    if merged:
        try:
            write_text_atomic(cache_path, json.dumps(result, ensure_ascii=False))
        except OSError:
            pass
    return result
