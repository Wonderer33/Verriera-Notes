"""Word (.docx) import and export for Docs, using only the standard library.

Import reads paragraphs, headings, lists, quotes, bold/italic/underline/strikethrough, links,
tables, pictures and footnotes, and turns them into the Markdown that Docs store. Export writes a
doc's Markdown as a Word file with real headings, lists, quotes, code, links, pictures, footnotes
and page numbers.
Anything else Word can hold (comments, tracked changes, text boxes, fields) is left out.
"""
from __future__ import annotations

import io
import posixpath
import re
import secrets
import struct
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape

from .helpers import safe_child, slugify

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
REL = "http://schemas.openxmlformats.org/package/2006/relationships"
NS = {"w": W, "r": R, "a": A}

MAX_DOCX_BYTES = 25_000_000
MAX_PART_BYTES = 60_000_000      # uncompressed size of one XML part or picture
MAX_MEDIA_TOTAL = 120_000_000    # uncompressed size of all pictures together
IMAGE_EXTS = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif"}


def _w(tag: str) -> str:
    return f"{{{W}}}{tag}"


# --------------------------------------------------------------------------- import

# Characters XML has no way to write. Word refuses to open a file that holds one.
_NOT_IN_XML = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


def _xml_escape(text: str, entities: Optional[Dict[str, str]] = None) -> str:
    return escape(_NOT_IN_XML.sub("", text), entities or {})


def _escape_md(text: str) -> str:
    text = text.replace("\\", "\\\\")
    text = re.sub(r"([*`_])", r"\\\1", text)
    text = re.sub(r"<(/?u>)", r"\\<\1", text, flags=re.I)
    return text.replace("~~", "\\~\\~").replace("[[", "\\[\\[")


def _protect_line(line: str) -> str:
    if re.match(r"^\s*\d{1,9}[.)]\s", line):
        return re.sub(r"[.)]", r"\\\g<0>", line, count=1)
    if re.match(r"^(\s*)(#{1,6}\s|>|[-+]\s|```|~~~|\|)", line) or re.fullmatch(r"\s{0,3}([-*_])(\s*\1){2,}\s*", line):
        return re.sub(r"^(\s*)", r"\1\\", line, count=1)
    return line


def _wrap(text: str, mark: str, close: Optional[str] = None) -> str:
    inner = text.strip()
    if not inner:
        return text
    before, after = text[:len(text) - len(text.lstrip())], text[len(text.rstrip()):]
    return f"{before}{mark}{inner}{close or mark}{after}"


def _on(rpr: Optional[ET.Element], tag: str) -> bool:
    if rpr is None:
        return False
    el = rpr.find(f"w:{tag}", NS)
    if el is None:
        return False
    val = el.get(_w("val"), "true").lower()
    return val not in ("0", "false", "none")


_MONO_FONTS = re.compile(r"consolas|courier|mono|menlo|monaco|lucida console|cascadia", re.I)


def _is_mono(rpr: Optional[ET.Element]) -> bool:
    if rpr is None:
        return False
    fonts = rpr.find("w:rFonts", NS)
    return fonts is not None and bool(_MONO_FONTS.search(fonts.get(_w("ascii"), "") or fonts.get(_w("hAnsi"), "")))


def _read_part(z: zipfile.ZipFile, name: str) -> Optional[bytes]:
    try:
        info = z.getinfo(name)
    except KeyError:
        return None
    if info.file_size > MAX_PART_BYTES:
        raise ValueError("This Word file is too large to import")
    return z.read(info)


def _rels(z: zipfile.ZipFile, part: str) -> Dict[str, Tuple[str, str]]:
    data = _read_part(z, part)
    if not data:
        return {}
    out = {}
    for rel in ET.fromstring(data):
        out[rel.get("Id", "")] = (rel.get("Target", ""), rel.get("TargetMode", ""))
    return out


class _DocxReader:
    def __init__(self, data: bytes, save_image: Callable[[str, bytes], Optional[str]]):
        if len(data) > MAX_DOCX_BYTES:
            raise ValueError("This Word file is larger than 25 MB")
        try:
            self.z = zipfile.ZipFile(io.BytesIO(data))
        except zipfile.BadZipFile as exc:
            raise ValueError("This is not a Word (.docx) file") from exc
        doc = _read_part(self.z, "word/document.xml")
        if not doc:
            raise ValueError("This is not a Word (.docx) file")
        self.root = ET.fromstring(doc)
        self.rels = _rels(self.z, "word/_rels/document.xml.rels")
        self.save_image = save_image
        self.media_total = 0
        self.styles = self._styles()
        self.numbering = self._numbering()
        self.list_counters: Dict[Tuple[str, int], int] = {}
        self.notes: List[str] = []  # "[^1]: text", in the order the marks appear
        self.note_parts: Dict[str, Dict[str, ET.Element]] = {}
        self.in_note = False

    def _note(self, kind: str, note_id: str) -> str:
        """Reads a footnote or endnote and returns its mark, such as [^1]."""
        if kind not in self.note_parts:
            data = _read_part(self.z, f"word/{kind}s.xml")
            found = ET.fromstring(data).findall(f"w:{kind}", NS) if data else []
            self.note_parts[kind] = {n.get(_w("id"), ""): n for n in found}
        note = self.note_parts[kind].get(note_id)
        # A footnote cannot hold another one. Without this check a broken file could go round forever.
        if note is None or self.in_note:
            return ""
        label = len(self.notes) + 1
        self.notes.append("")
        doc_rels, self.rels = self.rels, _rels(self.z, f"word/_rels/{kind}s.xml.rels")
        self.in_note = True
        try:
            paras = [self._runs(p).strip() for p in note.findall("w:p", NS)]
        finally:
            self.rels, self.in_note = doc_rels, False
        text = "\n".join(t for t in paras if t)
        self.notes[label - 1] = f"[^{label}]: " + re.sub(r"\n+", "\n    ", text)
        return f"[^{label}]"

    def _styles(self) -> Dict[str, str]:
        data = _read_part(self.z, "word/styles.xml")
        out: Dict[str, str] = {}
        if not data:
            return out
        for st in ET.fromstring(data).findall("w:style", NS):
            name = st.find("w:name", NS)
            out[st.get(_w("styleId"), "")] = (name.get(_w("val"), "") if name is not None else "").lower()
        return out

    def _numbering(self) -> Dict[Tuple[str, int], str]:
        """(numId, level) -> 'bullet' or 'decimal' and friends."""
        data = _read_part(self.z, "word/numbering.xml")
        out: Dict[Tuple[str, int], str] = {}
        if not data:
            return out
        root = ET.fromstring(data)
        abstract: Dict[str, Dict[int, str]] = {}
        for an in root.findall("w:abstractNum", NS):
            levels = {}
            for lvl in an.findall("w:lvl", NS):
                fmt = lvl.find("w:numFmt", NS)
                levels[int(lvl.get(_w("ilvl"), "0"))] = fmt.get(_w("val"), "bullet") if fmt is not None else "bullet"
            abstract[an.get(_w("abstractNumId"), "")] = levels
        for num in root.findall("w:num", NS):
            ref = num.find("w:abstractNumId", NS)
            levels = abstract.get(ref.get(_w("val"), "") if ref is not None else "", {})
            for lvl, fmt in levels.items():
                out[(num.get(_w("numId"), ""), lvl)] = fmt
        return out

    # -- runs

    def _image(self, el: ET.Element) -> str:
        blip = el.find(".//a:blip", NS)
        if blip is None:
            return ""
        target, _ = self.rels.get(blip.get(f"{{{R}}}embed", ""), ("", ""))
        if not target:
            return ""
        name = posixpath.normpath(target.lstrip("/") if target.startswith("/") else "word/" + target)
        ext = Path(name).suffix.lower()
        if ext not in IMAGE_EXTS and ext != ".webp":
            return ""
        try:
            info = self.z.getinfo(name)
        except KeyError:
            return ""
        self.media_total += info.file_size
        if info.file_size > MAX_PART_BYTES or self.media_total > MAX_MEDIA_TOTAL:
            return ""
        url = self.save_image(Path(name).name, self.z.read(info))
        return f"![]({url})" if url else ""

    def _runs(self, parent: ET.Element) -> str:
        """Text of a paragraph (or hyperlink), with formatting merged across neighbouring runs."""
        pieces: List[Tuple[Tuple[bool, bool, bool, bool, bool], str]] = []
        out: List[str] = []

        def flush():
            for fmt, text in pieces:
                b, i, u, s, mono = fmt
                if mono and text.strip():
                    plain = re.sub(r"\\(.)", r"\1", text)
                    fence = "``" if "`" in plain else "`"
                    out.append(f"{fence}{plain}{fence}")
                    continue
                if s:
                    text = _wrap(text, "~~")
                if i:
                    text = _wrap(text, "*")
                if b:
                    text = _wrap(text, "**")
                if u:
                    text = _wrap(text, "<u>", "</u>")
                out.append(text)
            pieces.clear()

        for child in parent:
            tag = child.tag
            if tag == _w("r"):
                rpr = child.find("w:rPr", NS)
                fmt = (_on(rpr, "b"), _on(rpr, "i"), _on(rpr, "u"), _on(rpr, "strike") or _on(rpr, "dstrike"), _is_mono(rpr))
                text = ""
                for part in child:
                    if part.tag == _w("t"):
                        text += _escape_md(part.text or "")
                    elif part.tag == _w("tab"):
                        text += "\t"
                    elif part.tag in (_w("br"), _w("cr")):
                        text += "\n"
                    elif part.tag == _w("drawing") or part.tag.endswith("}pict"):
                        img = self._image(part)
                        if img:
                            flush()
                            out.append(img)
                    elif part.tag in (_w("footnoteReference"), _w("endnoteReference")):
                        mark = self._note(part.tag.rsplit("}", 1)[1][:-len("Reference")], part.get(_w("id"), ""))
                        if mark:
                            if text:
                                pieces.append((fmt, text))
                                text = ""
                            flush()
                            out.append(mark)
                if text:
                    if pieces and pieces[-1][0] == fmt:
                        pieces[-1] = (fmt, pieces[-1][1] + text)
                    else:
                        pieces.append((fmt, text))
            elif tag == _w("hyperlink"):
                flush()
                inner = self._runs(child)
                target, _ = self.rels.get(child.get(f"{{{R}}}id", ""), ("", ""))
                if inner.strip() and re.match(r"^(https?:|mailto:)", target, re.I):
                    out.append(f"[{inner}]({target.replace(' ', '%20').replace('(', '%28').replace(')', '%29')})")
                else:
                    out.append(inner)
            elif tag in (_w("ins"), _w("smartTag"), _w("sdt"), _w("sdtContent"), _w("fldSimple")):
                flush()
                out.append(self._runs(child))
        flush()
        return "".join(out)

    # -- blocks

    def _paragraph(self, p: ET.Element) -> Tuple[str, str]:
        """Returns (kind, markdown); kind is 'title', 'heading', 'list', 'quote' or 'para'."""
        ppr = p.find("w:pPr", NS)
        style_id = ""
        if ppr is not None:
            ps = ppr.find("w:pStyle", NS)
            style_id = ps.get(_w("val"), "") if ps is not None else ""
        style = self.styles.get(style_id, style_id.lower())
        text = self._runs(p)
        lines = [ln.rstrip() for ln in text.split("\n")]
        plain = "\n".join(lines).strip()
        if style == "title":
            return "title", re.sub(r"\s+", " ", plain)
        m = re.match(r"heading\s*([1-6])", style) or re.match(r"heading([1-6])", style_id.lower())
        if m and plain:
            return "heading", "#" * int(m.group(1)) + " " + re.sub(r"\s+", " ", plain)
        num = ppr.find("w:numPr", NS) if ppr is not None else None
        if num is not None and num.find("w:numId", NS) is not None and num.find("w:numId", NS).get(_w("val"), "0") != "0":
            num_id = num.find("w:numId", NS).get(_w("val"), "")
            ilvl_el = num.find("w:ilvl", NS)
            level = int(ilvl_el.get(_w("val"), "0")) if ilvl_el is not None else 0
            fmt = self.numbering.get((num_id, level), "bullet")
            indent = "  " * min(level, 6)
            if fmt in ("bullet", "none"):
                marker = "-"
            else:
                key = (num_id, level)
                self.list_counters[key] = self.list_counters.get(key, 0) + 1
                for (nid, lvl) in list(self.list_counters):
                    if nid == num_id and lvl > level:
                        del self.list_counters[(nid, lvl)]
                marker = f"{self.list_counters[key]}."
            body = " ".join(ln.strip() for ln in lines if ln.strip())
            return ("list-ul" if marker == "-" else "list-ol"), f"{indent}{marker} {body}".rstrip()
        if not plain and ppr is not None and ppr.find("w:pBdr/w:bottom", NS) is not None and not p.findall(".//w:drawing", NS):
            return "hr", "---"
        if ("code" in style or "preformatted" in style) and ppr is not None:
            raw = "".join(t.text or "" for t in p.iter(_w("t"))) if not p.findall(".//w:br", NS) else self._plain_with_breaks(p)
            return "code", raw
        box = re.match(r"^([☐☒☑✓✔])\s*", plain)
        if box:
            return "list-task", f"- [{' ' if box.group(1) == '☐' else 'x'}] {plain[box.end():].strip()}"
        if "quote" in style and plain:
            return "quote", "\n".join(f"> {_protect_line(ln)}" if ln else ">" for ln in lines)
        return "para", "\n".join(_protect_line(ln) for ln in lines).strip("\n")

    @staticmethod
    def _plain_with_breaks(p: ET.Element) -> str:
        out = []
        for el in p.iter():
            if el.tag == _w("t"):
                out.append(el.text or "")
            elif el.tag in (_w("br"), _w("cr")):
                out.append("\n")
            elif el.tag == _w("tab"):
                out.append("\t")
        return "".join(out)

    def _table(self, tbl: ET.Element) -> str:
        rows = []
        for tr in tbl.findall("w:tr", NS):
            cells = []
            for tc in tr.findall("w:tc", NS):
                text = " ".join(self._runs(p).replace("\n", " ").strip() for p in tc.findall(".//w:p", NS))
                cells.append(text.replace("|", "\\|").strip())
            if cells:
                rows.append("| " + " | ".join(cells) + " |")
        if not rows:
            return ""
        cols = rows[0].count(" | ") + 1
        rows.insert(1, "|" + " --- |" * cols)
        return "\n".join(rows)

    def convert(self) -> Tuple[str, str]:
        body_el = self.root.find("w:body", NS)
        if body_el is None:
            return "", ""
        blocks: List[Tuple[str, str]] = []
        title = ""
        for el in body_el:
            if el.tag == _w("p"):
                kind, md = self._paragraph(el)
                if kind == "title":
                    if not title and not blocks:
                        title = md
                    elif md:
                        blocks.append(("heading", f"# {md}"))
                    continue
                if not kind.startswith("list"):
                    self.list_counters.clear()
                blocks.append((kind, md))
            elif el.tag == _w("tbl"):
                self.list_counters.clear()
                blocks.append(("table", self._table(el)))
            elif el.tag == _w("sdt"):
                content = el.find("w:sdtContent", NS)
                if content is not None:
                    for p in content.findall("w:p", NS):
                        blocks.append(self._paragraph(p))
        # The first heading becomes the title when there is no Title paragraph.
        first = next((i for i, (k, md) in enumerate(blocks) if md.strip()), None)
        if not title and first is not None and blocks[first][0] == "heading" and blocks[first][1].startswith("# "):
            title = blocks[first][1][2:].strip()
            blocks.pop(first)
        merged: List[List[str]] = []
        prev_kind = ""
        for kind, md in blocks:
            if not (md.strip() if kind != "code" else md):
                prev_kind = ""
                continue
            # Consecutive list items, quote lines and code lines stay together.
            if merged and kind == prev_kind and kind in ("list-ul", "list-ol", "list-task", "quote", "code"):
                merged[-1][1] += "\n" + md
            else:
                merged.append([kind, md])
            prev_kind = kind
        def fenced(code: str) -> str:
            # Code that has a ``` line in it needs a longer mark around it.
            fence = "`" * max([2, *(len(m.strip()) for m in re.findall(r"^\s*`{3,}", code, flags=re.M))])
            return f"{fence}`\n{code}\n{fence}`"

        out = [fenced(md) if kind == "code" else md for kind, md in merged]
        if self.notes:
            out.append("\n".join(self.notes))
        title = re.sub(r"\[\^\d+\]", "", title)
        title = re.sub(r"(?<!\\)(\*\*|\*|~~|</?u>)", "", title)
        title = re.sub(r"\\(.)", r"\1", title)
        return title[:200], ("\n\n".join(out).strip() + "\n") if out else ""


def docx_to_markdown(data: bytes, attachments_dir: Path) -> Tuple[str, str]:
    """Returns (title, markdown body). Pictures are saved as attachments."""
    def save_image(name: str, blob: bytes) -> Optional[str]:
        ext = Path(name).suffix.lower()
        stem = slugify(Path(name).stem, "image")[:30]
        fname = f"{datetime.now().strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(3)}_{stem}{ext}"
        attachments_dir.mkdir(parents=True, exist_ok=True)
        safe_child(attachments_dir, fname).write_bytes(blob)
        return f"/api/attachments/{fname}"

    return _DocxReader(data, save_image).convert()


# --------------------------------------------------------------------------- export

def _image_size(blob: bytes, ext: str) -> Optional[Tuple[int, int]]:
    try:
        if ext == ".png" and blob[:8] == b"\x89PNG\r\n\x1a\n":
            return struct.unpack(">II", blob[16:24])
        if ext == ".gif" and blob[:3] == b"GIF":
            return struct.unpack("<HH", blob[6:10])
        if ext in (".jpg", ".jpeg") and blob[:2] == b"\xff\xd8":
            i = 2
            while i + 9 < len(blob):
                if blob[i] != 0xFF:
                    i += 1
                    continue
                marker = blob[i + 1]
                if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                    i += 2
                    continue
                seg = struct.unpack(">H", blob[i + 2:i + 4])[0]
                if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    h, w = struct.unpack(">HH", blob[i + 5:i + 9])
                    return w, h
                i += 2 + seg
    except struct.error:
        return None
    return None


_NOTE_DEF = re.compile(r"^\[\^([^\]\s]+)\]:[ \t]*(.*)$")
_NOTE_REF = re.compile(r"\[\^([^\]\s]{1,200})\]")
_BLOCK_START = re.compile(r"^(\s{0,3}(#{1,6}\s|>|```|~~~)|\s*([-*+]|\d{1,9}[.)])\s|\s*\|)")


def split_footnotes(body: str) -> Tuple[str, Dict[str, str]]:
    """Takes the footnote texts out of a doc, as splitFootnotes does in the app (docMarkdown.ts)."""
    lines = body.split("\n")
    found: List[Tuple[str, str, int, int]] = []
    fence = ""
    i = 0
    while i < len(lines):
        if fence:
            if lines[i].strip().startswith(fence):
                fence = ""
            i += 1
            continue
        mark = re.match(r"^\s{0,3}(```+|~~~+)\s*([\w+-]*)\s*$", lines[i])
        note = _NOTE_DEF.match(lines[i])
        if mark:
            fence = mark.group(1)
        if not note:
            i += 1
            continue
        text = [note.group(2)]
        end = i + 1
        while end < len(lines):
            if not lines[end].strip():
                following = end
                while following < len(lines) and not lines[following].strip():
                    following += 1
                if following >= len(lines) or not re.match(r"^( {4}|\t)", lines[following]):
                    break
                end = following
            elif _NOTE_DEF.match(lines[end]) or (not re.match(r"^( {4}|\t)", lines[end]) and _BLOCK_START.match(lines[end])):
                break
            text.append(lines[end].strip())
            end += 1
        found.append((note.group(1), "\n".join(text).strip(), i, end))
        i = end
    inside = {n for _, _, start, end in found for n in range(start, end)}
    used = set(_NOTE_REF.findall("\n".join(ln for n, ln in enumerate(lines) if n not in inside)))
    notes: Dict[str, str] = {}
    drop = set()
    for label, text, start, end in found:
        if label in used and label not in notes:
            notes[label] = text
            drop.update(range(start, end))
    return "\n".join(ln for n, ln in enumerate(lines) if n not in drop), notes


# For each [ or ` the rest of the line may be searched. Past this much, the text is exported without its marks read:
# only a text made to hold up the app gets there.
MAX_INLINE_WORK = 30_000_000


def _heading(line: str) -> Optional[Tuple[int, str]]:
    """The level and text of a # heading. The # marks that may close it are cut off by hand, as in docMarkdown.ts."""
    m = re.match(r"^\s{0,3}(#{1,6})(\s.*)$", line)
    return (len(m.group(1)), m.group(2).rstrip().rstrip("#").strip()) if m else None


_INLINE_TOKEN = re.compile(
    r"(?P<esc>\\[\\`*_{}\[\]()#+\-.!~<>|])"
    # A row of ` counts only as a whole. Trying its parts too takes minutes for a long row.
    r"|(?P<code>(?<!(?<!\\)`)(`+)(?!`)(?P<codetext>.+?)\3(?!`))"
    r"|(?P<img>!\[(?P<alt>[^\]]*)\]\((?P<src>(?:\([^()\s]*\)|[^)\s])+)(?:\s+\"[^\"]*\")?\))"
    r"|(?P<wiki>\[\[(?P<wtarget>[^\]|]+?)(?:\|(?P<walias>[^\]]+))?\]\])"
    r"|(?P<note>\[\^(?P<label>[^\]\s]+)\])"
    r"|(?P<link>\[(?P<ltext>[^\]]+)\]\((?P<href>(?:\([^()\s]*\)|[^)\s])+)(?:\s+\"[^\"]*\")?\))"
    r"|(?P<uon><u>)|(?P<uoff></u>)"
    r"|(?P<bold>\*\*|__)|(?P<strike>~~)|(?P<ital>\*|_)"
)


PAGE_NUMBER_PLACES = tuple(f"{edge}-{side}" for edge in ("bottom", "top") for side in ("center", "left", "right"))
_OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def _rels_xml(rels: List[Tuple[str, str, str, str]]) -> str:
    return "".join(
        '<Relationship Id="%s" Type="%s" Target="%s"%s/>'
        % (rid, kind, _xml_escape(target, {'"': "&quot;"}), ' TargetMode="External"' if mode else "")
        for rid, kind, target, mode in rels
    )


class _DocxWriter:
    def __init__(self, title: str, body: str, read_attachment: Callable[[str], Optional[bytes]],
                 numbers: str = "none", total: bool = False, first: bool = True, heading: bool = True,
                 font: str = "sans", size: int = 12):
        self.title = title
        self.styles = _styles(font, size)
        self.heading = heading
        self.body, self.notes = split_footnotes(body.replace("\r\n", "\n"))
        self.numbers = numbers if numbers in PAGE_NUMBER_PLACES else "none"
        self.total = total
        self.first = first
        self.footnotes: List[str] = []
        self.note_rels: List[Tuple[str, str, str, str]] = []
        self.read_attachment = read_attachment
        self.rels: List[Tuple[str, str, str, str]] = []  # id, type, target, mode
        self.media: List[Tuple[str, bytes]] = []
        self.paras: List[str] = []
        self.ordered_lists = 0
        self.drawing_id = 0
        self.inline_work = 0

    def _rel(self, kind: str, target: str, external: bool = False) -> str:
        rid = f"rId{len(self.rels) + 10}"
        self.rels.append((rid, kind, target, "External" if external else ""))
        return rid

    @staticmethod
    def _t(text: str) -> str:
        return f'<w:t xml:space="preserve">{_xml_escape(text)}</w:t>'

    def _run(self, text: str, fmt: Dict[str, bool], style: str = "") -> str:
        props = []
        if style:
            props.append(f'<w:rStyle w:val="{style}"/>')
        if fmt.get("b"):
            props.append("<w:b/>")
        if fmt.get("i"):
            props.append("<w:i/>")
        if fmt.get("u"):
            props.append('<w:u w:val="single"/>')
        if fmt.get("s"):
            props.append("<w:strike/>")
        if fmt.get("code"):
            props.append('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="EEEEEE"/>')
        rpr = f"<w:rPr>{''.join(props)}</w:rPr>" if props else ""
        parts = []
        for i, line in enumerate(text.split("\n")):
            if i:
                parts.append("<w:br/>")
            chunks = line.split("\t")
            for j, chunk in enumerate(chunks):
                if j:
                    parts.append("<w:tab/>")
                if chunk:
                    parts.append(self._t(chunk))
        return f"<w:r>{rpr}{''.join(parts)}</w:r>" if parts else ""

    def _picture(self, src: str, alt: str) -> str:
        m = re.fullmatch(r"/api/attachments/([\w.-]+)", src)
        ext = Path(m.group(1)).suffix.lower() if m else ""
        blob = self.read_attachment(m.group(1)) if m and ext in IMAGE_EXTS else None
        size = _image_size(blob, ext) if blob else None
        if not blob or not size or not size[0] or not size[1]:
            return self._run(f"[{alt or 'image'}]", {"i": True})
        name = f"image{len(self.media) + 1}{'.jpeg' if ext == '.jpg' else ext}"
        self.media.append((name, blob))
        rid = self._rel("http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", f"media/{name}")
        w, h = size
        cx = w * 9525
        cy = h * 9525
        max_cx = 5_943_600  # 6.5 inches: the page width inside the margins
        if cx > max_cx:
            cy = int(cy * max_cx / cx)
            cx = max_cx
        self.drawing_id += 1
        did = self.drawing_id
        alt_x = _xml_escape(alt or "", {'"': "&quot;"})
        return (
            '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">'
            f'<wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="{did}" name="Picture {did}" descr="{alt_x}"/>'
            '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>'
            '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            f'<pic:pic><pic:nvPicPr><pic:cNvPr id="{did}" name="{name}"/><pic:cNvPicPr/></pic:nvPicPr>'
            f'<pic:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
            f'<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>'
            '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
        )

    def _footnote(self, label: str) -> str:
        number = len(self.footnotes) + 1
        self.footnotes.append("")  # keeps the number while the text is written
        notes, self.notes = self.notes, {}  # a footnote has no footnotes of its own
        rels, self.rels = self.rels, self.note_rels
        try:
            inner = self._inline(notes[label])
        finally:
            self.notes, self.rels = notes, rels
        self.footnotes[number - 1] = (
            f'<w:footnote w:id="{number}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr>'
            '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>'
            f'<w:r>{self._t(" ")}</w:r>{inner}</w:p></w:footnote>'
        )
        return f'<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="{number}"/></w:r>'

    def _page_numbers(self) -> str:
        def field(name: str) -> str:
            return f'<w:fldSimple w:instr=" {name} "><w:r><w:t>1</w:t></w:r></w:fldSimple>'

        edge, side = self.numbers.split("-")
        tag = "ftr" if edge == "bottom" else "hdr"
        inner = field("PAGE") + (f'<w:r>{self._t(" / ")}</w:r>{field("NUMPAGES")}' if self.total else "")
        return (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:{tag} xmlns:w="{W}">'
                f'<w:p><w:pPr><w:spacing w:after="0"/><w:jc w:val="{side}"/></w:pPr>{inner}</w:p></w:{tag}>')

    def _inline(self, text: str, base: Optional[Dict[str, bool]] = None) -> str:
        fmt = dict(base or {})
        out: List[str] = []
        pos = 0
        self.inline_work += (text.count("[") + text.count("`")) * len(text)
        if self.inline_work > MAX_INLINE_WORK:
            return self._run(text, fmt)
        # Older docs keep a number from starting a list with "\1." instead of "1\.".
        text = re.sub(r"^(\s*)\\(?=\d{1,9}[.)]\s)", r"\1", text, flags=re.M)
        for m in _INLINE_TOKEN.finditer(text):
            if m.start() > pos:
                out.append(self._run(text[pos:m.start()], fmt))
            pos = m.end()
            if m.group("esc"):
                out.append(self._run(m.group("esc")[1], fmt))
            elif m.group("code"):
                out.append(self._run(m.group("codetext"), {**fmt, "code": True}))
            elif m.group("img"):
                out.append(self._picture(m.group("src"), m.group("alt")))
            elif m.group("wiki"):
                label = (m.group("walias") or m.group("wtarget")).strip()
                out.append(self._run(label, fmt))
            elif m.group("note"):
                known = m.group("label") in self.notes
                out.append(self._footnote(m.group("label")) if known else self._run(m.group("note"), fmt))
            elif m.group("link"):
                href = m.group("href")
                if re.match(r"^(https?:|mailto:)", href, re.I):
                    rid = self._rel("http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink", href, external=True)
                    inner = self._inline(m.group("ltext"), fmt).replace("<w:rPr>", '<w:rPr><w:rStyle w:val="Hyperlink"/>')
                    inner = re.sub(r"<w:r>(?!<w:rPr>)", '<w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr>', inner)
                    out.append(f'<w:hyperlink r:id="{rid}" w:history="1">{inner}</w:hyperlink>')
                else:
                    out.append(self._inline(m.group("ltext"), fmt))
            elif m.group("uon"):
                fmt["u"] = True
            elif m.group("uoff"):
                fmt["u"] = False
            elif m.group("bold"):
                fmt["b"] = not fmt.get("b")
            elif m.group("strike"):
                fmt["s"] = not fmt.get("s")
            elif m.group("ital"):
                mark = m.group("ital")
                before = text[m.start() - 1] if m.start() else " "
                after = text[m.end()] if m.end() < len(text) else " "
                if mark == "_" and before.isalnum() and after.isalnum():
                    out.append(self._run("_", fmt))
                else:
                    fmt["i"] = not fmt.get("i")
        if pos < len(text):
            out.append(self._run(text[pos:], fmt))
        return "".join(out)

    def _para(self, inner: str, style: str = "", num: Optional[Tuple[int, int]] = None, extra: str = "") -> None:
        ppr = []
        if style:
            ppr.append(f'<w:pStyle w:val="{style}"/>')
        if num:
            ppr.append(f'<w:numPr><w:ilvl w:val="{num[1]}"/><w:numId w:val="{num[0]}"/></w:numPr>')
        if extra:
            ppr.append(extra)
        self.paras.append(f"<w:p>{'<w:pPr>' + ''.join(ppr) + '</w:pPr>' if ppr else ''}{inner}</w:p>")

    def _table(self, rows: List[List[str]]) -> None:
        if not rows:
            return
        cols = max(len(r) for r in rows)
        width = 9360 // cols  # the text width inside the margins, in twentieths of a point
        border = "".join(f'<w:{side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>' for side in ("top", "left", "bottom", "right", "insideH", "insideV"))
        xml = [f'<w:tbl><w:tblPr><w:tblW w:w="{width * cols}" w:type="dxa"/><w:tblBorders>{border}</w:tblBorders>'
               '<w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>'
               '<w:tblGrid>' + f'<w:gridCol w:w="{width}"/>' * cols + '</w:tblGrid>']
        for r, row in enumerate(rows):
            xml.append("<w:tr>")
            for c in range(cols):
                text = row[c] if c < len(row) else ""
                inner = self._inline(text, {"b": True} if r == 0 else None)
                xml.append(f'<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/></w:tcPr>'
                           f'<w:p><w:pPr><w:spacing w:after="0"/></w:pPr>{inner}</w:p></w:tc>')
            xml.append("</w:tr>")
        xml.append("</w:tbl>")
        self.paras.append("".join(xml))
        self.paras.append("<w:p/>")

    def _blocks(self, lines: List[str], quote: int = 0) -> None:
        # Quotes in quotes, `quote` levels deep. After 20, all further marks count as one.
        mark = r"^\s{0,3}>\s?" if quote < 20 else r"^(\s{0,3}>)+\s?"
        i = 0
        while i < len(lines):
            line = lines[i]
            if not line.strip():
                i += 1
                continue
            fence = re.match(r"^\s{0,3}(```+|~~~+)\s*([\w+-]*)\s*$", line)
            if fence:
                close = fence.group(1)
                i += 1
                code: List[str] = []
                while i < len(lines) and not lines[i].strip().startswith(close):
                    code.append(lines[i])
                    i += 1
                i += 1
                self._para(self._run("\n".join(code), {"code": True}), "Code")
                continue
            heading = _heading(line)
            if heading:
                self._para(self._inline(heading[1]), f"Heading{heading[0]}")
                i += 1
                continue
            if re.fullmatch(r"\s{0,3}([-*_])(\s*\1){2,}\s*", line):
                self._para("", extra='<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="AAAAAA"/></w:pBdr>')
                i += 1
                continue
            if re.match(r"^\s*\|", line):
                rows: List[List[str]] = []
                while i < len(lines) and re.match(r"^\s*\|", lines[i]):
                    row = lines[i].strip()
                    if not re.fullmatch(r"\|(\s*:?-{3,}:?\s*\|)+", row):
                        cells = re.split(r"(?<!\\)\|", row.strip("|"))
                        rows.append([c.strip().replace("\\|", "|") for c in cells])
                    i += 1
                self._table(rows)
                continue
            if re.match(r"^\s{0,3}>", line):
                inner: List[str] = []
                while i < len(lines) and re.match(r"^\s{0,3}>", lines[i]):
                    inner.append(re.sub(mark, "", lines[i]))
                    i += 1
                self._blocks(inner, quote + 1)
                continue
            item = re.match(r"^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$", line)
            if item:
                ordered_num: Dict[int, int] = {}
                while i < len(lines):
                    m = re.match(r"^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$", lines[i])
                    if not m:
                        if lines[i].strip() and lines[i].startswith(" "):
                            self._para(self._inline(lines[i].strip()), "ListParagraph")
                            i += 1
                            continue
                        break
                    level = min(len(m.group(1).replace("\t", "    ")) // 2, 8)
                    text = m.group(3)
                    task = re.match(r"^\[([ xX])\]\s+", text)
                    if task:
                        box = "☒ " if task.group(1) != " " else "☐ "
                        self._para(self._run(box, {}) + self._inline(text[task.end():]), "ListParagraph",
                                   extra=f'<w:ind w:left="{360 + level * 360}"/>')
                    elif m.group(2)[0].isdigit():
                        if level not in ordered_num:
                            self.ordered_lists += 1
                            ordered_num[level] = self.ordered_lists + 1  # numId 1 is bullets
                        for deeper in [lv for lv in ordered_num if lv > level]:
                            del ordered_num[deeper]
                        self._para(self._inline(text), "ListParagraph", (ordered_num[level], level))
                    else:
                        self._para(self._inline(text), "ListParagraph", (1, level))
                    i += 1
                    # A blank line followed by another item keeps the list going.
                    if i < len(lines) and not lines[i].strip() and i + 1 < len(lines) and re.match(r"^(\s*)([-*+]|\d{1,9}[.)])\s+", lines[i + 1]):
                        i += 1
                continue
            para: List[str] = []
            while i < len(lines) and lines[i].strip():
                if para and re.match(r"^(\s{0,3}(#{1,6}\s|>|```|~~~)|\s*([-*+]|\d{1,9}[.)])\s|\s*\|)", lines[i]):
                    break
                para.append(lines[i].rstrip())
                i += 1
            self._para(self._inline("\n".join(para)), "Quote" if quote else "")

    def build(self) -> bytes:
        if self.heading:
            self._para(self._inline(_escape_md(self.title)), "Title")
        self._blocks(self.body.split("\n"))
        nums = "".join(
            f'<w:num w:numId="{n + 2}"><w:abstractNumId w:val="1"/>'
            + "".join(f'<w:lvlOverride w:ilvl="{lv}"><w:startOverride w:val="1"/></w:lvlOverride>' for lv in range(9))
            + "</w:num>"
            for n in range(self.ordered_lists)
        )
        bullets = "•◦▪•◦▪•◦▪"
        abstract_bullet = "".join(
            f'<w:lvl w:ilvl="{lv}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="{bullets[lv]}"/>'
            f'<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{720 + lv * 360}" w:hanging="360"/></w:pPr></w:lvl>'
            for lv in range(9)
        )
        abstract_decimal = "".join(
            f'<w:lvl w:ilvl="{lv}"><w:start w:val="1"/><w:numFmt w:val="{("decimal", "lowerLetter", "lowerRoman")[lv % 3]}"/>'
            f'<w:lvlText w:val="%{lv + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{720 + lv * 360}" w:hanging="360"/></w:pPr></w:lvl>'
            for lv in range(9)
        )
        numbering = (
            f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="{W}">'
            f'<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>{abstract_bullet}</w:abstractNum>'
            f'<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>{abstract_decimal}</w:abstractNum>'
            f'<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>{nums}</w:numbering>'
        )
        numbers_ref = ""
        overrides = ""
        parts: List[Tuple[str, str]] = []
        if self.footnotes:
            self._rel(f"{_OFFICE_REL}/footnotes", "footnotes.xml")
            self._rel(f"{_OFFICE_REL}/settings", "settings.xml")
            parts.append(("word/footnotes.xml", (
                f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes xmlns:w="{W}" xmlns:r="{R}" xmlns:a="{A}" '
                'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
                'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
                '<w:footnote w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:separator/></w:r></w:p></w:footnote>'
                '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>'
                f'{"".join(self.footnotes)}</w:footnotes>')))
            parts.append(("word/settings.xml", (
                f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="{W}">'
                '<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr></w:settings>')))
            if self.note_rels:
                parts.append(("word/_rels/footnotes.xml.rels",
                              f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}">{_rels_xml(self.note_rels)}</Relationships>'))
            overrides += (
                '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>'
                '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>')
        if self.numbers != "none":
            kind = "footer" if self.numbers.startswith("bottom") else "header"
            rid = self._rel(f"{_OFFICE_REL}/{kind}", f"{kind}1.xml")
            numbers_ref = f'<w:{kind}Reference w:type="default" r:id="{rid}"/>'
            parts.append((f"word/{kind}1.xml", self._page_numbers()))
            overrides += f'<Override PartName="/word/{kind}1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.{kind}+xml"/>'
        # A first page of its own kind without a header or footer has no number.
        title_page = "" if self.first or not numbers_ref else "<w:titlePg/>"
        document = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<w:document xmlns:w="{W}" xmlns:r="{R}" xmlns:a="{A}" '
            'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
            'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            f'<w:body>{"".join(self.paras)}'
            f'<w:sectPr>{numbers_ref}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>{title_page}</w:sectPr>'
            '</w:body></w:document>'
        )
        rels = (
            f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>'
            + _rels_xml(self.rels)
            + "</Relationships>"
        )
        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        core = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
            'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
            'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
            f'<dc:title>{_xml_escape(self.title)}</dc:title><dc:creator>Verriera Notes</dc:creator>'
            f'<dcterms:created xsi:type="dcterms:W3CDTF">{now}</dcterms:created></cp:coreProperties>'
        )
        content_types = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>'
            '<Default Extension="gif" ContentType="image/gif"/>'
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
            '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
            '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
            f'{overrides}</Types>'
        )
        package_rels = (
            f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="{REL}">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
            '</Relationships>'
        )
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("[Content_Types].xml", content_types)
            z.writestr("_rels/.rels", package_rels)
            z.writestr("docProps/core.xml", core)
            z.writestr("word/document.xml", document)
            z.writestr("word/styles.xml", self.styles)
            z.writestr("word/numbering.xml", numbering)
            z.writestr("word/_rels/document.xml.rels", rels)
            for name, xml in parts:
                z.writestr(name, xml)
            for name, blob in self.media:
                z.writestr(f"word/media/{name}", blob)
        return buf.getvalue()


def _style(sid: str, name: str, ppr: str = "", rpr: str = "", based: str = "Normal", kind: str = "paragraph") -> str:
    return (
        f'<w:style w:type="{kind}" w:styleId="{sid}"><w:name w:val="{name}"/>'
        + (f'<w:basedOn w:val="{based}"/>' if based else "")
        + ('<w:next w:val="Normal"/>' if kind == "paragraph" and sid != "Normal" else "")
        + '<w:qFormat/>'
        + (f"<w:pPr>{ppr}</w:pPr>" if ppr else "")
        + (f"<w:rPr>{rpr}</w:rPr>" if rpr else "")
        + "</w:style>"
    )


_STYLES = (
    f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="{W}">'
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/>'
    '<w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>'
    '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + _style("Normal", "Normal", based="")
    + _style("Title", "Title", '<w:spacing w:after="240"/>', '<w:b/><w:sz w:val="52"/><w:szCs w:val="52"/>')
    + _style("Heading1", "heading 1", '<w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="36"/><w:szCs w:val="36"/>')
    + _style("Heading2", "heading 2", '<w:keepNext/><w:spacing w:before="300" w:after="100"/><w:outlineLvl w:val="1"/>', '<w:b/><w:sz w:val="30"/><w:szCs w:val="30"/>')
    + _style("Heading3", "heading 3", '<w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="2"/>', '<w:b/><w:sz w:val="26"/><w:szCs w:val="26"/>')
    + _style("Heading4", "heading 4", '<w:keepNext/><w:outlineLvl w:val="3"/>', '<w:b/><w:i/>')
    + _style("Heading5", "heading 5", '<w:keepNext/><w:outlineLvl w:val="4"/>', '<w:b/>')
    + _style("Heading6", "heading 6", '<w:keepNext/><w:outlineLvl w:val="5"/>', '<w:i/>')
    + _style("Quote", "Quote", '<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="C9A15A"/></w:pBdr><w:ind w:left="360"/>', '<w:i/><w:color w:val="555555"/>')
    + _style("Code", "Code", '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:after="160" w:line="240" w:lineRule="auto"/>', '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/>')
    + _style("ListParagraph", "List Paragraph", '<w:spacing w:after="60"/><w:contextualSpacing/>')
    + _style("Hyperlink", "Hyperlink", rpr='<w:color w:val="0563C1"/><w:u w:val="single"/>', based="", kind="character")
    + _style("FootnoteText", "footnote text", '<w:spacing w:after="0" w:line="240" w:lineRule="auto"/>', '<w:sz w:val="20"/><w:szCs w:val="20"/>')
    + _style("FootnoteReference", "footnote reference", rpr='<w:vertAlign w:val="superscript"/>', based="", kind="character")
    + "</w:styles>"
)


# The fonts in the page settings (DOC_FONTS in docPages.ts). Word has no "app font", so that one is Calibri.
_FONTS = {"sans": "Calibri", "serif": "Georgia", **{f: f for f in ("Arial", "Calibri", "Verdana", "Times New Roman", "Courier New")}}


def _styles(font: str, size: int) -> str:
    """_STYLES is written for 12 point text; headings and footnotes grow and shrink with it."""
    size = size if 6 <= size <= 40 else 12
    xml = _STYLES.replace('"Calibri"', f'"{_FONTS.get(font, "Calibri")}"')
    return re.sub(r'(<w:sz(?:Cs)? w:val=")(\d+)"', lambda m: f'{m[1]}{round(int(m[2]) * size / 12)}"', xml)


def markdown_to_docx(title: str, body: str, read_attachment: Callable[[str], Optional[bytes]],
                     numbers: str = "none", total: bool = False, first: bool = True, heading: bool = True,
                     font: str = "sans", size: int = 12) -> bytes:
    """`numbers` is where page numbers go (PAGE_NUMBER_PLACES or "none"), `total` adds the page count.
    `heading` puts the title above the text. `font` is a name from _FONTS, `size` is in points."""
    return _DocxWriter(title, body, read_attachment, numbers, total, first, heading, font, size).build()
