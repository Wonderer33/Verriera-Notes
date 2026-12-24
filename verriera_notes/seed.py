"""First-run tutorial vault (clean, universal, editable and deletable)."""
from __future__ import annotations

from datetime import date, datetime

from .config import (
    ATTACHMENTS_DIR,
    CANVASES_DIR,
    CHANNELS_DIR,
    CHANNELS_FILE,
    DAILY_DIR,
    MEMOS_DIR,
    NOTES_DIR,
    VAULT_DIR,
)
from .helpers import today_str
from .settings import default_settings, save_settings
from .vault import create_memo, save_canvas, save_channels_doc, save_daily_note, save_note



def seed_vault_if_empty() -> None:
    for d in (VAULT_DIR, MEMOS_DIR, NOTES_DIR, DAILY_DIR, CANVASES_DIR, CHANNELS_DIR, ATTACHMENTS_DIR):
        d.mkdir(parents=True, exist_ok=True)
    if CHANNELS_FILE.is_file() or any(p.is_file() for p in VAULT_DIR.rglob("*")):
        return

    channels_doc = {
        "categories": [
            {"id": "start", "name": "Start Here", "color": "#e5a94c"},
            {"id": "ideas-work", "name": "Ideas & Projects", "color": "#38bdf8"},
            {"id": "journal", "name": "Journal & Mind", "color": "#a78bfa"},
        ],
        "channels": [
            {"id": "start-here", "category": "start", "name": "start-here", "icon": "sparkles", "description": "Interactive guide showing how Verriera Notes works. Edit or delete anytime!", "color": "#e5a94c", "pinned": True},
            {"id": "inbox", "category": "start", "name": "inbox", "icon": "inbox", "description": "Fast capture space for raw thoughts, links, and voice clips.", "color": "#f59e0b"},
            {"id": "to-do-list", "category": "start", "name": "to-do-list", "icon": "check-square", "description": "Checklists collected across your day.", "color": "#34c98b"},
            {"id": "ideas", "category": "ideas-work", "name": "ideas", "icon": "lightbulb", "description": "Brainstorm rough concepts before turning them into plans.", "color": "#38bdf8"},
            {"id": "projects", "category": "ideas-work", "name": "projects", "icon": "layers", "description": "Active builds, scripts, videos, research, or goals.", "color": "#60a5fa"},
            {"id": "reading-notes", "category": "ideas-work", "name": "reading-notes", "icon": "book-open", "description": "Quotes, highlights, and lessons from books or articles.", "color": "#818cf8"},
            {"id": "insights", "category": "journal", "name": "insights", "icon": "compass", "description": "Mental models, patterns, and reflections worth keeping.", "color": "#a78bfa"},
            {"id": "daily-notes", "category": "journal", "name": "daily-notes", "icon": "sun", "description": "Quick snapshots and end-of-day wrap-ups.", "color": "#c084fc"},
        ],
    }
    save_channels_doc(channels_doc)
    save_settings({**default_settings(), "newVaultNotice": True})

    today = today_str()
    tz = datetime.now().astimezone().strftime("%z")
    tz = f"{tz[:3]}:{tz[3:]}"

    def ts(day_offset: int, hh: int, mm: int) -> str:
        from datetime import timedelta
        d = (date.today() + timedelta(days=day_offset)).isoformat()
        return f"{d}T{hh:02d}:{mm:02d}:00{tz}"

    starter_memos = [
        {
            "id": "m_tour_welcome",
            "channel": "start-here",
            "created": ts(0, 9, 0),
            "pinned": True,
            "kind": "text",
            "body": "**Welcome to Verriera Notes!** This starter workspace is a short interactive tour so you can explore right away — **feel free to edit or delete any starter item** once you're ready.\n\n**6 Connected Views (top-left):**\n- **Home** — today at a glance: quick entry, open tasks, your schedule, and boxes you can arrange yourself\n- **Docs** — longer writing in folders, on pages you can print or export to Word, PDF, and Markdown\n- **Stream** — fast themed rooms for writing, checklists, images, and voice\n- **Brain** — live knowledge graph + resizable Markdown **note panel**\n- **Canvas** — freeform visual maps with boxes, diamonds, and smart snapped arrows\n- **Calendar** — daily notes, activity dates, and a roll-up of all open tasks\n\nStart with the visual tour: [[Verriera Notes - How Everything Connects]] · Read: [[Verriera Notes Overview]] #guide #verriera-notes",
        },
        {
            "id": "m_tour_controls",
            "channel": "start-here",
            "created": ts(0, 9, 10),
            "pinned": False,
            "kind": "text",
            "body": "**Power Tips You'll Love:**\n- Press **`Ctrl+K`** anywhere to jump to any room, note, canvas, or action\n- Press **`Alt+P`** for the **Screen Pen** overlay (`PERM` stays saved even after closing Verriera Notes; switch to `TEMP` for session-only ink)\n- Hover or right-click any room on the left for **`⋯`** options: **Pin, Unread, Rename, Move, Fork, Export `.md`, Archive, Delete**\n- Drag the **vertical divider lines** between panels to resize them (double-click to reset)\n- Use **`Chat Order Down / Up`** in the composer bar to choose newest at the bottom or top\n- Open **Settings** (bottom-left) to pick your **Interface Language** (EN / BG / ES / RU / DE / FR / IT / PT / PL) and **Voice mode** #guide #tips",
        },
        {
            "id": "m_tour_checklist",
            "channel": "to-do-list",
            "created": ts(0, 9, 20),
            "pinned": True,
            "kind": "task",
            "body": "**First 5 Minutes (try checking items off!):**\n- [x] Launch Verriera Notes\n- [ ] Open [[Verriera Notes - How Everything Connects]] and drag a box — watch its arrows follow!\n- [ ] Switch to **Brain**, drag nodes, and resize **note panel** using the divider line\n- [ ] Toggle **Screen Pen (`Alt+P`)** and try box-selecting strokes with **`V`**\n- [ ] Click **Voice** (or **Record Clip**) below and try **Read Aloud** on any entry #guide #tasks",
        },
        {
            "id": "m_tour_idea",
            "channel": "ideas",
            "created": ts(-1, 14, 30),
            "pinned": False,
            "kind": "sketch",
            "canvasRef": "verriera-notes-overview-map",
            "body": "**How an Idea Evolves in Verriera Notes:**\n1. Capture a raw thought in `#inbox` (text or voice)\n2. Tag it (`#ideas`) and connect it with `[[Visual Thinking & Canvas]]`\n3. Click **Send to Canvas** on hover to place it on a visual diagram\n4. Click **Promote to Note** when it grows into a full document\n\nEverything saves as clean local Markdown + JSON inside `vault/`! #ideas #workflow",
        },
        {
            "id": "m_tour_inbox",
            "channel": "inbox",
            "created": ts(-1, 11, 15),
            "pinned": False,
            "kind": "text",
            "body": "Sample quick thought dropped in `#inbox` — paste screenshots directly with `Ctrl+V`, drop links, or click **Promote to Note** when an idea deserves its own page. Linked to [[Knowledge Graph Guide]] #inbox #sample",
        },
        {
            "id": "m_tour_insight",
            "channel": "insights",
            "created": ts(-2, 18, 40),
            "pinned": False,
            "kind": "text",
            "body": "Good tools disappear into the background. Write first, link only what genuinely connects, and sketch visually when words start feeling crowded.\n\nSee [[Knowledge Graph Guide]] · [[Visual Thinking & Canvas]] #insight #clarity",
        },
        {
            "id": "m_tour_highlight",
            "channel": "reading-notes",
            "created": ts(-1, 16, 20),
            "pinned": True,
            "kind": "text",
            "highlights": [
                {
                    "id": "hl_demo_1",
                    "quote": "Underline the single sentence that stops you — future-you (and any AI helper) only needs the spark, not the whole hour.",
                    "note": "Paste any YouTube, X, Reddit, or article link and click + Highlight to build your own shelf of resonance.",
                    "timestamp": "",
                    "url": "",
                }
            ],
            "body": "**Sample Highlight Card** — Paste any **YouTube, X, Reddit, or article link** into any room to get a rich preview thumbnail. Click **`+ Highlight`** (or **`Transcript`** on YouTube videos!) to underline quotes and timestamps that really hit you. #highlights #reading",
        },
    ]
    for sm in starter_memos:
        create_memo(sm)

    # Starter evergreen notes
    save_note("verriera-notes-overview", {
        "title": "Verriera Notes Overview",
        "channel": "start-here",
        "body": """# Verriera Notes Overview

Welcome! **Verriera Notes** is your local-first workspace for capturing thoughts, speaking ideas, sketching diagrams, and linking concepts — all stored as clean plain-text files inside `vault/`.

## The 6 Views
1. **Home** — today at a glance: quick entry, open tasks, your schedule, and boxes you can arrange yourself.
2. **Docs** — longer writing in folders, on pages you can print or export to Word, PDF, and Markdown.
3. **Stream** — themed rooms on the left for fast writing, checklists, images, voice clips, and quick sorting.
4. **Brain** — an interactive knowledge graph linking every room, note, canvas, tag, and daily entry alongside a resizable Markdown **note panel**.
5. **Canvas** — freeform visual boards with rectangles, diamonds, ellipses, frames, freehand drawing, linked entry cards, and smart arrows that stay connected when you move boxes.
6. **Calendar** — monthly overview with daily notes (`vault/daily/YYYY-MM-DD.md`) and all open tasks rolled up in one place.

## Connected Notes
- [[Knowledge Graph Guide]]
- [[Visual Thinking & Canvas]]
- [[Verriera Notes - How Everything Connects]]

## Deleting This Guide
Everything here is ordinary user data — rename, edit, archive, or delete any starter room, note, or canvas whenever you're ready.

#guide #verriera-notes
""",
    })

    save_note("knowledge-graph-guide", {
        "title": "Knowledge Graph Guide",
        "channel": "insights",
        "body": """# Knowledge Graph Guide

**Brain** puts everything you write on one map. Each colour is a section, each dot is something you wrote, and a bright line joins two ideas you connected.

## Tips
- **Click** a dot to read it beside the map. **Open** takes you to where it is stored.
- Choose **Connect to…** to join two ideas. Links you type yourself, such as [[Verriera Notes Overview]], count too.
- **Drag** to move the map and scroll or pinch to zoom.
- **View** sets what the map shows and how it looks.
- **For your AI** copies your notes for an AI assistant, so it knows what you are working on. You choose what it gets.

Connected: [[Verriera Notes Overview]] · [[Visual Thinking & Canvas]] #guide #graph
""",
    })

    save_note("visual-thinking-and-canvas", {
        "title": "Visual Thinking & Canvas",
        "channel": "ideas",
        "body": """# Visual Thinking & Canvas

Use **Canvas** when a list of sentences isn't enough and you want to *see* how concepts relate.

## Useful Shortcuts
- **`V`** — Select & drag a **box around multiple items** to move, restyle, copy, or delete them together (`Shift+Click` toggles items, `Ctrl+A` selects all)
- **`H`** or hold **`Space`** — Pan around the board
- **`R` / `D` / `O`** — Rectangle / Diamond / Ellipse
- **`A` / `L`** — Smart Arrow (snaps to boxes!) / Line
- **`P` / `M` / `T` / `F` / `E`** — Pen / Highlighter / Text / Pillar Frame / Eraser
- **Double-click** any shape to type directly inside it (supports any language)
- **Voice Box** — speak a concept and drop it right onto the board

Every canvas saves two files inside `vault/canvases/`:
1. `<id>.canvas.json` — full geometry and styling
2. `<id>.md` — readable text outline of nodes and arrows (e.g. `Spark -> Plan -> Execute`)

Try the tour board: [[Verriera Notes - How Everything Connects]] · [[Idea to Action Template]] #guide #canvas
""",
    })

    # Starter Canvas 1: Self-explanatory visual tour of Verriera Notes!
    save_canvas("verriera-notes-overview-map", {
        "title": "Verriera Notes - How Everything Connects",
        "channel": "start-here",
        "description": "Visual walkthrough showing how Stream, Brain, Canvas, Calendar, Voice, and Screen Pen connect inside Verriera Notes.",
        "background": "dots",
        "viewport": {"x": 45, "y": 30, "zoom": 0.9},
        "nodes": [
            # Top Root Hub
            {"id": "root", "type": "rect", "x": 430, "y": 30, "w": 200, "h": 62, "text": "Verriera Notes\nYour Local Workspace", "stroke": "#e5a94c", "fill": "rgba(229,169,76,0.16)", "strokeWidth": 2.2, "fontSize": 15},

            # 4 Main Pillar Boxes
            {"id": "p_stream", "type": "rect", "x": 60, "y": 165, "w": 185, "h": 64, "text": "1. STREAM\nRooms, Text & Voice", "stroke": "#34c98b", "fill": "rgba(52,201,139,0.14)", "strokeWidth": 1.8},
            {"id": "p_brain", "type": "rect", "x": 305, "y": 165, "w": 185, "h": 64, "text": "2. BRAIN\nGraph & Notes", "stroke": "#a78bfa", "fill": "rgba(167,139,250,0.14)", "strokeWidth": 1.8},
            {"id": "p_canvas", "type": "rect", "x": 550, "y": 165, "w": 185, "h": 64, "text": "3. CANVAS\nBoxes & Smart Arrows", "stroke": "#38bdf8", "fill": "rgba(56,189,248,0.14)", "strokeWidth": 1.8},
            {"id": "p_cal", "type": "rect", "x": 795, "y": 165, "w": 185, "h": 64, "text": "4. CALENDAR\nDaily Notes & Tasks", "stroke": "#f59e0b", "fill": "rgba(245,158,11,0.14)", "strokeWidth": 1.8},

            # Connecting Arrows from Root to 4 Pillars
            {"id": "a_r1", "type": "arrow", "fromId": "root", "toId": "p_stream", "x": 450, "y": 92, "x2": 152, "y2": 165, "stroke": "#34c98b", "strokeWidth": 1.6},
            {"id": "a_r2", "type": "arrow", "fromId": "root", "toId": "p_brain", "x": 490, "y": 92, "x2": 398, "y2": 165, "stroke": "#a78bfa", "strokeWidth": 1.6},
            {"id": "a_r3", "type": "arrow", "fromId": "root", "toId": "p_canvas", "x": 560, "y": 92, "x2": 642, "y2": 165, "stroke": "#38bdf8", "strokeWidth": 1.6},
            {"id": "a_r4", "type": "arrow", "fromId": "root", "toId": "p_cal", "x": 600, "y": 92, "x2": 887, "y2": 165, "stroke": "#f59e0b", "strokeWidth": 1.6},

            # Workflow Frame + Connected Steps
            {"id": "wf_frame", "type": "frame", "x": 50, "y": 295, "w": 940, "h": 170, "text": "Try dragging any box below — smart arrows follow automatically! (Delete when done)", "stroke": "#64748b", "fill": "rgba(255,255,255,0.015)", "strokeWidth": 1.2, "dashed": True},
            {"id": "w_1", "type": "ellipse", "x": 85, "y": 350, "w": 155, "h": 74, "text": "Raw Spark\nType or Speak", "stroke": "#e5a94c", "fill": "rgba(229,169,76,0.12)", "strokeWidth": 1.8},
            {"id": "w_2", "type": "rect", "x": 300, "y": 355, "w": 155, "h": 64, "text": "Tag & Link\n#tag  [[Note]]", "stroke": "#34c98b", "fill": "rgba(52,201,139,0.12)", "strokeWidth": 1.8},
            {"id": "w_3", "type": "diamond", "x": 515, "y": 342, "w": 165, "h": 90, "text": "Worth\nExpanding?", "stroke": "#a78bfa", "fill": "rgba(167,139,250,0.12)", "strokeWidth": 1.8},
            {"id": "w_4", "type": "rect", "x": 740, "y": 355, "w": 210, "h": 64, "text": "Note + Visual Map\n+ Action Checklist", "stroke": "#38bdf8", "fill": "rgba(56,189,248,0.12)", "strokeWidth": 1.8},

            {"id": "a_w1", "type": "arrow", "fromId": "w_1", "toId": "w_2", "x": 240, "y": 387, "x2": 300, "y2": 387, "stroke": "#94a3b8", "strokeWidth": 1.8},
            {"id": "a_w2", "type": "arrow", "fromId": "w_2", "toId": "w_3", "x": 455, "y": 387, "x2": 515, "y2": 387, "stroke": "#94a3b8", "strokeWidth": 1.8},
            {"id": "a_w3", "type": "arrow", "fromId": "w_3", "toId": "w_4", "x": 680, "y": 387, "x2": 740, "y2": 387, "stroke": "#38bdf8", "strokeWidth": 1.8, "label": "yes"},

            # Bottom row: Tools + Linked Entry Card + Local Storage
            {"id": "t_pen", "type": "rect", "x": 65, "y": 520, "w": 205, "h": 68, "text": "SCREEN PEN (Alt+P)\nDraw over any view\nPERM stays after restart", "stroke": "#f26878", "fill": "rgba(242,104,120,0.12)", "strokeWidth": 1.7},
            {"id": "t_memo", "type": "memo", "x": 330, "y": 505, "w": 270, "h": 100, "text": "Welcome to Verriera Notes! This is a live linked entry card. Double-click it to jump straight back to #start-here.", "memoId": "m_tour_welcome", "stroke": "#e5a94c", "fill": "rgba(24,28,38,0.95)", "strokeWidth": 1.5},
            {"id": "t_vault", "type": "rect", "x": 660, "y": 520, "w": 320, "h": 68, "text": "LOCAL vault/ FOLDER\nPlain Markdown + JSON files\nReady for any AI assistant (For your AI)", "stroke": "#94a3b8", "fill": "rgba(148,163,184,0.10)", "strokeWidth": 1.6, "dashed": True},

            # Dashed feedback link
            {"id": "a_fb", "type": "arrow", "fromId": "w_4", "toId": "t_vault", "x": 845, "y": 419, "x2": 820, "y2": 520, "stroke": "#94a3b8", "strokeWidth": 1.5, "dashed": True, "label": "auto-saved"},
            {"id": "a_tm", "type": "arrow", "fromId": "t_memo", "toId": "p_stream", "x": 390, "y": 505, "x2": 152, "y2": 229, "stroke": "#e5a94c", "strokeWidth": 1.2, "dashed": True},
        ],
    })

    # Starter Canvas 2: Reusable blank-friendly project template
    save_canvas("idea-to-action-template", {
        "title": "Idea to Action Template",
        "channel": "ideas",
        "description": "Reusable visual template — double-click any shape to replace with your own project steps.",
        "background": "dots",
        "viewport": {"x": 80, "y": 70, "zoom": 0.95},
        "nodes": [
            {"id": "tpl_1", "type": "ellipse", "x": 60, "y": 130, "w": 165, "h": 76, "text": "Idea / Spark", "stroke": "#e5a94c", "fill": "rgba(229,169,76,0.14)", "strokeWidth": 2},
            {"id": "tpl_2", "type": "rect", "x": 290, "y": 136, "w": 170, "h": 64, "text": "Research & Notes", "stroke": "#38bdf8", "fill": "rgba(56,189,248,0.14)", "strokeWidth": 1.8},
            {"id": "tpl_3", "type": "diamond", "x": 520, "y": 122, "w": 165, "h": 92, "text": "Clear Next\nStep?", "stroke": "#a78bfa", "fill": "rgba(167,139,250,0.14)", "strokeWidth": 1.8},
            {"id": "tpl_4", "type": "rect", "x": 755, "y": 136, "w": 170, "h": 64, "text": "Build / Execute", "stroke": "#34c98b", "fill": "rgba(52,201,139,0.14)", "strokeWidth": 1.8},
            {"id": "tpl_5", "type": "rect", "x": 518, "y": 280, "w": 170, "h": 58, "text": "Park in #ideas", "stroke": "#94a3b8", "fill": "rgba(148,163,184,0.10)", "strokeWidth": 1.5, "dashed": True},
            {"id": "ta_1", "type": "arrow", "fromId": "tpl_1", "toId": "tpl_2", "x": 225, "y": 168, "x2": 290, "y2": 168, "stroke": "#94a3b8", "strokeWidth": 1.8},
            {"id": "ta_2", "type": "arrow", "fromId": "tpl_2", "toId": "tpl_3", "x": 460, "y": 168, "x2": 520, "y2": 168, "stroke": "#94a3b8", "strokeWidth": 1.8},
            {"id": "ta_3", "type": "arrow", "fromId": "tpl_3", "toId": "tpl_4", "x": 685, "y": 168, "x2": 755, "y2": 168, "stroke": "#34c98b", "strokeWidth": 1.8, "label": "yes"},
            {"id": "ta_4", "type": "arrow", "fromId": "tpl_3", "toId": "tpl_5", "x": 602, "y": 214, "x2": 602, "y2": 280, "stroke": "#94a3b8", "strokeWidth": 1.5, "dashed": True, "label": "later"},
        ],
    })

    save_daily_note(today, {
        "focus": "Explore the 6 views of Verriera Notes, then customize or delete starter notes.",
        "mood": "curious",
        "body": "Welcome to your first **Daily Note** (`vault/daily/" + today + ".md`).\n\nEverything you write, record, or draw on this date shows up right below.\n\n- Start with [[Verriera Notes Overview]]\n- Visual map: [[Verriera Notes - How Everything Connects]]\n- Edit or replace this page anytime!",
    })
