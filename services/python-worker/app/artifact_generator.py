"""Geradores determinísticos de artefatos (sem modelo de IA).

Produzem arquivos reais a partir de dados estruturados:
- planilha XLSX/CSV (openpyxl / csv)
- slides PPTX (python-pptx)
- PDF (reportlab)
- imagem PNG e animação GIF (Pillow)

Cada função devolve ``{filename, mime_type, size_bytes, data_base64}``.
"""

from __future__ import annotations

import base64
import csv
import importlib.util
import io
import os
import re
import unicodedata
from typing import Any
from xml.sax.saxutils import escape


def capabilities() -> dict[str, bool]:
    """Bibliotecas disponíveis para geração de artefatos."""

    def has(name: str) -> bool:
        return importlib.util.find_spec(name) is not None

    return {
        "spreadsheet": has("openpyxl"),
        "slides": has("pptx"),
        "pdf": has("reportlab"),
        "image": has("PIL"),
        "animation": has("PIL"),
        "notebook": True,
        "chart": has("PIL"),
        "dashboard": True,
        # Sempre disponível: usa python-docx quando instalado e cai para Markdown
        # determinístico caso contrário.
        "document": True,
        "video": ffmpeg_binary() is not None,
    }


def ffmpeg_binary() -> str | None:
    """Caminho do ffmpeg: `FFMPEG_BIN`, PATH ou instalação do winget."""
    import glob
    import shutil

    explicit = os.getenv("FFMPEG_BIN", "").strip()
    if explicit and os.path.exists(explicit):
        return explicit
    found = shutil.which("ffmpeg")
    if found:
        return found
    local = os.getenv("LOCALAPPDATA", "")
    if local:
        pattern = os.path.join(
            local, "Microsoft", "WinGet", "Packages", "Gyan.FFmpeg*", "**", "bin", "ffmpeg.exe"
        )
        matches = glob.glob(pattern, recursive=True)
        if matches:
            return matches[0]
    return None


def _slug(value: str, fallback: str = "artefato") -> str:
    text = unicodedata.normalize("NFD", str(value or ""))
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Mn")
    text = re.sub(r"[^a-zA-Z0-9]+", "-", text).strip("-").lower()
    return text[:60] or fallback


def _result(filename: str, mime_type: str, data: bytes) -> dict[str, Any]:
    return {
        "filename": filename,
        "mime_type": mime_type,
        "size_bytes": len(data),
        "data_base64": base64.b64encode(data).decode("ascii"),
    }


def generate_notebook(
    *,
    title: str,
    cells: list[dict[str, Any]],
) -> dict[str, Any]:
    """Notebook Jupyter (.ipynb) real, montado com a stdlib.

    Cada célula aceita ``{"type": "markdown" | "code", "source": "..."}``.
    """
    import json

    notebook_cells: list[dict[str, Any]] = []
    for cell in cells or []:
        source = str(cell.get("source") or "")
        if not source.strip():
            continue
        lines = source.splitlines(keepends=True)
        if cell.get("type") == "code":
            notebook_cells.append(
                {
                    "cell_type": "code",
                    "execution_count": None,
                    "metadata": {},
                    "outputs": [],
                    "source": lines,
                }
            )
        else:
            notebook_cells.append(
                {
                    "cell_type": "markdown",
                    "metadata": {},
                    "source": lines,
                }
            )
    if not notebook_cells:
        notebook_cells.append(
            {
                "cell_type": "markdown",
                "metadata": {},
                "source": [f"# {title}\n", "Notebook gerado pelo Calmon Studio."],
            }
        )
    notebook = {
        "cells": notebook_cells,
        "metadata": {
            "kernelspec": {
                "display_name": "Python 3",
                "language": "python",
                "name": "python3",
            },
            "language_info": {"name": "python"},
            "title": title,
        },
        "nbformat": 4,
        "nbformat_minor": 5,
    }
    data = json.dumps(notebook, ensure_ascii=False, indent=1).encode("utf-8")
    return _result(f"{_slug(title, 'notebook')}.ipynb", "application/x-ipynb+json", data)


def render_chart(
    *,
    title: str,
    labels: list[str],
    values: list[float],
    kind: str = "bar",
    width: int = 960,
    height: int = 540,
    accent: str = "#D98A6C",
    background: str = "#F7F5F0",
    text_color: str = "#1E1D1B",
) -> dict[str, Any]:
    """Gráfico PNG determinístico (barras ou linha) com Pillow."""
    from PIL import Image, ImageDraw

    pairs = [(str(label), float(value)) for label, value in zip(labels, values)]
    if not pairs:
        pairs = [("Sem dados", 0.0)]
    bg = _hex_rgb(background, (247, 245, 240))
    fg = _hex_rgb(text_color, (30, 29, 27))
    bar_color = _hex_rgb(accent, (217, 138, 108))
    image = Image.new("RGB", (width, height), bg)
    draw = ImageDraw.Draw(image)

    margin_x = max(24, width // 16)
    top = max(24, height // 10)
    bottom = height - max(40, height // 9)
    plot_height = max(20, bottom - top)
    plot_width = max(20, width - margin_x * 2)
    max_value = max([abs(value) for _, value in pairs] + [1.0])

    title_font = _load_font(max(16, min(40, width // 24)))
    label_font = _load_font(max(10, min(22, width // 52)))
    value_font = _load_font(max(10, min(20, width // 58)))

    draw.text((margin_x, top // 3), title, fill=fg, font=title_font)
    draw.line([(margin_x, bottom), (margin_x + plot_width, bottom)], fill=fg, width=1)

    slot = plot_width / len(pairs)
    if str(kind).lower() == "line":
        points = []
        for index, (_, value) in enumerate(pairs):
            x = margin_x + slot * index + slot / 2
            y = bottom - (abs(value) / max_value) * (plot_height - 20)
            points.append((x, y))
        if len(points) > 1:
            draw.line(points, fill=bar_color, width=max(2, width // 240))
        for index, (label, value) in enumerate(pairs):
            x, y = points[index]
            radius = max(2, width // 160)
            draw.ellipse([x - radius, y - radius, x + radius, y + radius], fill=bar_color)
            draw.text((x - 10, bottom + 6), label[:12], fill=fg, font=label_font)
            draw.text((x - 10, y - 18), f"{value:g}", fill=fg, font=value_font)
    else:
        bar_width = slot * 0.55
        for index, (label, value) in enumerate(pairs):
            x0 = margin_x + slot * index + (slot - bar_width) / 2
            bar_height = (abs(value) / max_value) * (plot_height - 20)
            y0 = bottom - bar_height
            draw.rectangle([x0, y0, x0 + bar_width, bottom], fill=bar_color)
            draw.text((x0, bottom + 6), label[:12], fill=fg, font=label_font)
            draw.text((x0, max(top, y0 - 16)), f"{value:g}", fill=fg, font=value_font)

    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return _result(f"{_slug(title, 'grafico')}.png", "image/png", buffer.getvalue())


def generate_dashboard(
    *,
    title: str,
    kpis: list[dict[str, Any]],
    rows: list[list[Any]] | None = None,
    columns: list[str] | None = None,
) -> dict[str, Any]:
    """Dashboard HTML autocontido (abre no navegador, sem servidor)."""
    from xml.sax.saxutils import escape as esc

    kpi_html = "\n".join(
        f'<div class="kpi"><span>{esc(str(k.get("label") or ""))}</span>'
        f'<strong>{esc(str(k.get("value") or ""))}</strong></div>'
        for k in (kpis or [])
    )
    table_html = ""
    if columns and rows:
        head = "".join(f"<th>{esc(str(column))}</th>" for column in columns)
        body = "\n".join(
            "<tr>" + "".join(f"<td>{esc('' if cell is None else str(cell))}</td>" for cell in row) + "</tr>"
            for row in rows
        )
        table_html = f"<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"
    html = f"""<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>{esc(title)}</title>
<style>
body{{margin:0;padding:32px;background:#F7F5F0;color:#1E1D1B;font-family:Inter,Segoe UI,system-ui,sans-serif}}
header{{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:24px}}
h1{{margin:0;font-size:24px;letter-spacing:-.02em}}
.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;margin-bottom:24px}}
.kpi{{background:#FDFBF7;border:1px solid #EAE6DF;border-radius:16px;padding:16px}}
.kpi span{{display:block;font-size:12px;color:#8C877E}}
.kpi strong{{display:block;margin-top:6px;font-size:24px}}
table{{width:100%;border-collapse:collapse;background:#FDFBF7;border:1px solid #EAE6DF;border-radius:16px;overflow:hidden;font-size:13px}}
th,td{{padding:10px 14px;text-align:left;border-bottom:1px solid #EFECE5}}
th{{background:#F6F3EC;color:#6E6A63;font-weight:500}}
</style></head><body>
<header><h1>{esc(title)}</h1><span style="color:#8C877E;font-size:12px">Calmon Studio</span></header>
<div class="grid">{kpi_html}</div>
{table_html}
</body></html>"""
    return _result(f"{_slug(title, 'dashboard')}.html", "text/html; charset=utf-8", html.encode("utf-8"))


def generate_document(
    *,
    title: str,
    sections: list[dict[str, Any]],
) -> dict[str, Any]:
    """Documento DOCX (python-docx) ou Markdown quando a lib não existe."""
    if importlib.util.find_spec("docx") is not None:
        from docx import Document

        document = Document()
        document.add_heading(title, level=0)
        for section in sections or []:
            heading = str(section.get("title") or "").strip()
            if heading:
                document.add_heading(heading, level=1)
            body = str(section.get("body") or "").strip()
            if body:
                document.add_paragraph(body)
            for bullet in section.get("bullets") or []:
                document.add_paragraph(str(bullet), style="List Bullet")
        buffer = io.BytesIO()
        document.save(buffer)
        return _result(
            f"{_slug(title, 'documento')}.docx",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            buffer.getvalue(),
        )

    lines = [f"# {title}", ""]
    for section in sections or []:
        heading = str(section.get("title") or "").strip()
        if heading:
            lines.extend([f"## {heading}", ""])
        body = str(section.get("body") or "").strip()
        if body:
            lines.extend([body, ""])
        for bullet in section.get("bullets") or []:
            lines.append(f"- {bullet}")
        lines.append("")
    return _result(
        f"{_slug(title, 'documento')}.md",
        "text/markdown; charset=utf-8",
        "\n".join(lines).encode("utf-8"),
    )


def _cell_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def generate_spreadsheet(
    *,
    title: str,
    columns: list[str],
    rows: list[list[Any]],
    fmt: str = "xlsx",
    sheet_name: str = "Planilha",
) -> dict[str, Any]:
    """Planilha CSV ou XLSX real (openpyxl), com cabeçalho em negrito."""
    if str(fmt).lower() == "csv":
        buffer = io.StringIO(newline="")
        writer = csv.writer(buffer, lineterminator="\r\n")
        writer.writerow(columns)
        for row in rows:
            writer.writerow([_cell_text(cell) for cell in row])
        data = buffer.getvalue().encode("utf-8-sig")
        return _result(f"{_slug(title, 'planilha')}.csv", "text/csv", data)

    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter

    workbook = Workbook()
    sheet = workbook.active
    clean_name = re.sub(r"[\[\]:*?/\\]", "", str(sheet_name or "Planilha")).strip()[:31]
    sheet.title = clean_name or "Planilha"

    sheet.append([str(column) for column in columns])
    for cell in sheet[1]:
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="FDE7DB")

    for row in rows:
        sheet.append(["" if cell is None else cell for cell in row])

    for index, column in enumerate(columns, start=1):
        lengths = [len(str(column))]
        for row in rows:
            if index - 1 < len(row):
                lengths.append(len(_cell_text(row[index - 1])))
        sheet.column_dimensions[get_column_letter(index)].width = min(60, max(10, max(lengths) + 2))

    buffer_bytes = io.BytesIO()
    workbook.save(buffer_bytes)
    return _result(
        f"{_slug(title, 'planilha')}.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer_bytes.getvalue(),
    )


def generate_slides(
    *,
    title: str,
    subtitle: str = "",
    slides: list[dict[str, Any]],
) -> dict[str, Any]:
    """Apresentação PPTX real (python-pptx) com capa e slides de tópicos."""
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.util import Inches, Pt

    presentation = Presentation()
    presentation.slide_width = Inches(13.333)
    presentation.slide_height = Inches(7.5)
    blank_layout = presentation.slide_layouts[6]
    accent_color = RGBColor(0xD9, 0x8A, 0x6C)

    cover = presentation.slides.add_slide(blank_layout)
    accent = cover.shapes.add_shape(
        MSO_SHAPE.RECTANGLE, Inches(0.8), Inches(1.85), Inches(1.6), Inches(0.12)
    )
    accent.fill.solid()
    accent.fill.fore_color.rgb = accent_color
    accent.line.fill.background()

    title_box = cover.shapes.add_textbox(Inches(0.8), Inches(2.25), Inches(11.7), Inches(1.6))
    title_frame = title_box.text_frame
    title_frame.word_wrap = True
    title_paragraph = title_frame.paragraphs[0]
    title_paragraph.text = title
    title_paragraph.font.size = Pt(40)
    title_paragraph.font.bold = True

    if subtitle:
        subtitle_box = cover.shapes.add_textbox(
            Inches(0.8), Inches(3.85), Inches(11.7), Inches(0.9)
        )
        subtitle_paragraph = subtitle_box.text_frame.paragraphs[0]
        subtitle_paragraph.text = subtitle
        subtitle_paragraph.font.size = Pt(20)

    for spec in slides:
        slide = presentation.slides.add_slide(blank_layout)
        slide_title_box = slide.shapes.add_textbox(
            Inches(0.8), Inches(0.55), Inches(11.7), Inches(0.9)
        )
        slide_title_frame = slide_title_box.text_frame
        slide_title_frame.word_wrap = True
        slide_title = slide_title_frame.paragraphs[0]
        slide_title.text = str(spec.get("title") or "Slide")
        slide_title.font.size = Pt(30)
        slide_title.font.bold = True

        bullets = [str(item) for item in (spec.get("bullets") or [])]
        if bullets:
            body_box = slide.shapes.add_textbox(
                Inches(0.8), Inches(1.65), Inches(11.7), Inches(5.0)
            )
            body_frame = body_box.text_frame
            body_frame.word_wrap = True
            for index, bullet in enumerate(bullets):
                paragraph = body_frame.paragraphs[0] if index == 0 else body_frame.add_paragraph()
                paragraph.text = f"• {bullet}"
                paragraph.font.size = Pt(20)
                paragraph.space_after = Pt(10)

        notes = str(spec.get("notes") or "").strip()
        if notes:
            slide.notes_slide.notes_text_frame.text = notes

    buffer = io.BytesIO()
    presentation.save(buffer)
    return _result(
        f"{_slug(title, 'apresentacao')}.pptx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        buffer.getvalue(),
    )


def generate_pdf(
    *,
    title: str,
    sections: list[dict[str, Any]],
) -> dict[str, Any]:
    """Relatório PDF real (reportlab) com seções e tópicos."""
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=18 * mm,
        rightMargin=18 * mm,
        topMargin=18 * mm,
        bottomMargin=18 * mm,
        title=title,
    )
    styles = getSampleStyleSheet()
    title_style = ParagraphStyle(
        "CalmonTitle", parent=styles["Title"], fontSize=22, leading=26, spaceAfter=12
    )
    section_style = ParagraphStyle(
        "CalmonSection",
        parent=styles["Heading2"],
        fontSize=15,
        leading=19,
        spaceBefore=10,
        spaceAfter=6,
    )
    body_style = ParagraphStyle("CalmonBody", parent=styles["BodyText"], fontSize=11, leading=15)

    story: list[Any] = [Paragraph(escape(title), title_style)]
    for section in sections:
        section_title = str(section.get("title") or "").strip()
        if section_title:
            story.append(Paragraph(escape(section_title), section_style))
        for bullet in section.get("bullets") or []:
            story.append(Paragraph(f"&bull; {escape(str(bullet))}", body_style))
            story.append(Spacer(1, 2))
    if len(story) == 1:
        story.append(Paragraph("Sem conteúdo informado.", body_style))

    doc.build(story)
    return _result(f"{_slug(title, 'relatorio')}.pdf", "application/pdf", buffer.getvalue())


def _hex_rgb(value: str, fallback: tuple[int, int, int]) -> tuple[int, int, int]:
    try:
        from PIL import ImageColor

        rgb = ImageColor.getrgb(str(value or "").strip())
        return (int(rgb[0]), int(rgb[1]), int(rgb[2]))
    except Exception:  # noqa: BLE001 - cor inválida cai no fallback
        return fallback


def _load_font(size: int):  # noqa: ANN202
    from PIL import ImageFont

    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _wrap_text(text: str, draw, font, max_width: int) -> list[str]:  # noqa: ANN001
    words = str(text or "").split()
    if not words:
        return []
    lines: list[str] = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip()
        if not current or draw.textlength(candidate, font=font) <= max_width:
            current = candidate
        else:
            lines.append(current)
            current = word
    if current:
        lines.append(current)
    return lines


def _render_frame(
    *,
    title: str,
    subtitle: str,
    items: list[str],
    width: int,
    height: int,
    background: str,
    accent: str,
    text_color: str,
):
    from PIL import Image, ImageDraw

    bg = _hex_rgb(background, (247, 245, 240))
    accent_rgb = _hex_rgb(accent, (217, 138, 108))
    fg = _hex_rgb(text_color, (30, 29, 27))
    image = Image.new("RGB", (width, height), bg)
    draw = ImageDraw.Draw(image)

    margin = max(16, width // 24)
    title_size = max(18, min(96, width // 16))
    subtitle_size = max(12, min(48, width // 34))
    item_size = max(11, min(40, width // 42))
    title_font = _load_font(title_size)
    subtitle_font = _load_font(subtitle_size)
    item_font = _load_font(item_size)

    bar_height = max(4, height // 90)
    draw.rectangle(
        [margin, margin, margin + max(48, width // 8), margin + bar_height], fill=accent_rgb
    )
    cursor_y = margin + bar_height + max(10, height // 40)

    for line in _wrap_text(title, draw, title_font, width - margin * 2):
        draw.text((margin, cursor_y), line, fill=fg, font=title_font)
        cursor_y += int(title_size * 1.2)

    if subtitle:
        cursor_y += max(4, height // 80)
        for line in _wrap_text(subtitle, draw, subtitle_font, width - margin * 2):
            draw.text((margin, cursor_y), line, fill=fg, font=subtitle_font)
            cursor_y += int(subtitle_size * 1.25)

    if items:
        cursor_y += max(6, height // 60)
        for item in items:
            for line in _wrap_text(f"• {item}", draw, item_font, width - margin * 2):
                if cursor_y + item_size > height - margin:
                    return image
                draw.text((margin, cursor_y), line, fill=fg, font=item_font)
                cursor_y += int(item_size * 1.35)

    return image


def render_image(
    *,
    title: str,
    subtitle: str = "",
    items: list[str] | None = None,
    width: int = 1024,
    height: int = 576,
    background: str = "#F7F5F0",
    accent: str = "#D98A6C",
    text_color: str = "#1E1D1B",
) -> dict[str, Any]:
    """Imagem PNG determinística com título, subtítulo e tópicos (Pillow)."""
    image = _render_frame(
        title=title,
        subtitle=subtitle,
        items=list(items or []),
        width=width,
        height=height,
        background=background,
        accent=accent,
        text_color=text_color,
    )
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return _result(f"{_slug(title, 'imagem')}.png", "image/png", buffer.getvalue())


def render_animation(
    *,
    frames: list[dict[str, Any]],
    fps: int = 2,
    width: int = 640,
    height: int = 360,
    background: str = "#F7F5F0",
    accent: str = "#D98A6C",
    text_color: str = "#1E1D1B",
) -> dict[str, Any]:
    """Animação GIF determinística (Pillow) — não é MP4."""
    from PIL import Image

    rendered = []
    for frame in frames or [{}]:
        image = _render_frame(
            title=str(frame.get("title") or ""),
            subtitle=str(frame.get("subtitle") or ""),
            items=[str(item) for item in (frame.get("items") or [])],
            width=width,
            height=height,
            background=background,
            accent=accent,
            text_color=text_color,
        )
        rendered.append(image.convert("P", palette=Image.ADAPTIVE))
    if not rendered:
        rendered.append(
            _render_frame(
                title="",
                subtitle="",
                items=[],
                width=width,
                height=height,
                background=background,
                accent=accent,
                text_color=text_color,
            ).convert("P", palette=Image.ADAPTIVE)
        )
    duration_ms = max(20, int(1000 / max(1, min(30, fps))))
    buffer = io.BytesIO()
    rendered[0].save(
        buffer,
        format="GIF",
        save_all=True,
        append_images=rendered[1:],
        duration=duration_ms,
        loop=0,
    )
    first_title = str((frames or [{}])[0].get("title") or "animacao")
    return _result(f"{_slug(first_title, 'animacao')}.gif", "image/gif", buffer.getvalue())


def render_video(
    *,
    frames: list[dict[str, Any]],
    fps: int = 2,
    width: int = 640,
    height: int = 360,
    background: str = "#F7F5F0",
    accent: str = "#D98A6C",
    text_color: str = "#1E1D1B",
) -> dict[str, Any]:
    """Vídeo MP4 determinístico: quadros Pillow codificados pelo ffmpeg."""
    import subprocess
    import tempfile

    ffmpeg = ffmpeg_binary()
    if not ffmpeg:
        raise RuntimeError(
            "ffmpeg não encontrado. Instale (winget install Gyan.FFmpeg) ou defina FFMPEG_BIN."
        )
    # H.264 com yuv420p exige dimensões pares.
    width = max(64, width - width % 2)
    height = max(64, height - height % 2)
    clean_frames = frames or [{}]
    with tempfile.TemporaryDirectory(prefix="calmon-video-") as tmp:
        for index, frame in enumerate(clean_frames):
            image = _render_frame(
                title=str(frame.get("title") or ""),
                subtitle=str(frame.get("subtitle") or ""),
                items=[str(item) for item in (frame.get("items") or [])],
                width=width,
                height=height,
                background=background,
                accent=accent,
                text_color=text_color,
            )
            image.save(os.path.join(tmp, f"frame_{index:04d}.png"))
        output = os.path.join(tmp, "out.mp4")
        command = [
            ffmpeg,
            "-y",
            "-loglevel",
            "error",
            "-framerate",
            str(max(1, min(30, fps))),
            "-i",
            os.path.join(tmp, "frame_%04d.png"),
            # segura o último quadro por 1 s para o vídeo não terminar abrupto
            "-vf",
            "tpad=stop_mode=clone:stop_duration=1",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            output,
        ]
        proc = subprocess.run(command, capture_output=True, timeout=180)
        if proc.returncode != 0:
            raise RuntimeError(proc.stderr.decode("utf-8", "replace")[-500:] or "ffmpeg falhou")
        with open(output, "rb") as handle:
            data = handle.read()
    first_title = str(clean_frames[0].get("title") or "video")
    return _result(f"{_slug(first_title, 'video')}.mp4", "video/mp4", data)
