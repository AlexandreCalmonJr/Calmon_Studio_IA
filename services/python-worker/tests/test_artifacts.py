from __future__ import annotations

import base64
import io

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app

client = TestClient(app)
AUTH = {"X-Worker-Token": settings.internal_worker_token}


def _decode(response) -> bytes:
    payload = response.json()
    assert payload["size_bytes"] == len(base64.b64decode(payload["data_base64"]))
    return base64.b64decode(payload["data_base64"])


def test_artifacts_exigem_token() -> None:
    for path in (
        "/artifacts/capabilities",
        "/artifacts/spreadsheet",
        "/artifacts/slides",
        "/artifacts/pdf",
        "/render/image",
        "/render/animation",
    ):
        response = (
            client.get(path) if path.endswith("capabilities") else client.post(path, json={})
        )
        assert response.status_code == 401, path


def test_capabilities_dos_geradores() -> None:
    response = client.get("/artifacts/capabilities", headers=AUTH)
    assert response.status_code == 200
    payload = response.json()
    for key in (
        "spreadsheet",
        "slides",
        "pdf",
        "image",
        "animation",
        "notebook",
        "chart",
        "dashboard",
        "document",
    ):
        assert payload[key] is True, key
    # Vídeo depende do ffmpeg estar instalado no ambiente.
    assert isinstance(payload["video"], bool)


def test_planilha_xlsx_real_com_cabecalho_e_linhas() -> None:
    from openpyxl import load_workbook

    response = client.post(
        "/artifacts/spreadsheet",
        headers=AUTH,
        json={
            "title": "Vendas do Mês",
            "columns": ["Produto", "Qtde", "Total"],
            "rows": [["Café", 2, 19.9], ["Pão", 3, 7.5]],
            "format": "xlsx",
            "sheet_name": "Vendas",
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["filename"] == "vendas-do-mes.xlsx"
    assert payload["mime_type"] == (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    data = _decode(response)
    assert data[:2] == b"PK"
    workbook = load_workbook(io.BytesIO(data))
    assert workbook.sheetnames == ["Vendas"]
    sheet = workbook["Vendas"]
    rows = list(sheet.iter_rows(values_only=True))
    assert rows[0] == ("Produto", "Qtde", "Total")
    assert rows[1] == ("Café", 2, 19.9)
    assert rows[2] == ("Pão", 3, 7.5)
    assert sheet["A1"].font.bold is True


def test_planilha_csv_escapa_caracteres() -> None:
    response = client.post(
        "/artifacts/spreadsheet",
        headers=AUTH,
        json={
            "title": "Lista",
            "columns": ["nome", "obs"],
            "rows": [["Ana", "texto, com vírgula"], ['Bia', 'com "aspas"']],
            "format": "csv",
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["filename"] == "lista.csv"
    assert payload["mime_type"] == "text/csv"
    text = _decode(response).decode("utf-8-sig")
    assert text.splitlines() == [
        "nome,obs",
        "Ana,\"texto, com vírgula\"",
        "Bia,\"com \"\"aspas\"\"\"",
    ]


def test_slides_pptx_real_com_capa_e_slides() -> None:
    from pptx import Presentation

    response = client.post(
        "/artifacts/slides",
        headers=AUTH,
        json={
            "title": "Relatório Q4",
            "subtitle": "Calmon Studio",
            "slides": [
                {"title": "Resultados", "bullets": ["Vendas subiram 20%", "Custos estáveis"]},
                {"title": "Próximos passos", "bullets": ["Expandir"], "notes": "Falar devagar"},
            ],
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["filename"] == "relatorio-q4.pptx"
    data = _decode(response)
    assert data[:2] == b"PK"
    presentation = Presentation(io.BytesIO(data))
    assert len(presentation.slides) == 3
    texts = []
    for slide in presentation.slides:
        for shape in slide.shapes:
            if shape.has_text_frame:
                texts.append(shape.text_frame.text)
    joined = "\n".join(texts)
    assert "Relatório Q4" in joined
    assert "Calmon Studio" in joined
    assert "• Vendas subiram 20%" in joined
    assert "Próximos passos" in joined


def test_pdf_real_com_secoes() -> None:
    response = client.post(
        "/artifacts/pdf",
        headers=AUTH,
        json={
            "title": "Resumo Executivo",
            "sections": [
                {"title": "Contexto", "bullets": ["Ponto <um>", "Ponto dois"]},
            ],
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["filename"] == "resumo-executivo.pdf"
    assert payload["mime_type"] == "application/pdf"
    data = _decode(response)
    assert data.startswith(b"%PDF")


def test_imagem_png_real_com_dimensoes() -> None:
    from PIL import Image

    response = client.post(
        "/render/image",
        headers=AUTH,
        json={
            "title": "Pavilhão",
            "subtitle": "Estúdio de Mídias",
            "items": ["Concreto", "Madeira"],
            "width": 320,
            "height": 180,
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["filename"] == "pavilhao.png"
    assert payload["mime_type"] == "image/png"
    data = _decode(response)
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    image = Image.open(io.BytesIO(data))
    assert image.size == (320, 180)


def test_animacao_gif_real_com_frames() -> None:
    from PIL import Image

    response = client.post(
        "/render/animation",
        headers=AUTH,
        json={
            "frames": [
                {"title": "Quadro 1", "subtitle": "início"},
                {"title": "Quadro 2", "subtitle": "meio"},
                {"title": "Quadro 3", "subtitle": "fim"},
            ],
            "fps": 4,
            "width": 160,
            "height": 90,
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["filename"] == "quadro-1.gif"
    assert payload["mime_type"] == "image/gif"
    data = _decode(response)
    assert data[:6] in (b"GIF87a", b"GIF89a")
    image = Image.open(io.BytesIO(data))
    assert getattr(image, "n_frames", 1) == 3


def test_notebook_ipynb_real_com_celulas() -> None:
    import json

    response = client.post(
        "/artifacts/notebook",
        headers=AUTH,
        json={
            "title": "Análise Financeira",
            "cells": [
                {"type": "markdown", "source": "# Análise\nReceitas e despesas."},
                {"type": "code", "source": "import pandas as pd\ndf = pd.read_csv('gastos.csv')"},
            ],
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["filename"] == "analise-financeira.ipynb"
    assert payload["mime_type"] == "application/x-ipynb+json"
    notebook = json.loads(_decode(response))
    assert notebook["nbformat"] == 4
    assert len(notebook["cells"]) == 2
    assert notebook["cells"][0]["cell_type"] == "markdown"
    assert notebook["cells"][1]["cell_type"] == "code"
    assert notebook["cells"][1]["source"][0].startswith("import pandas")


def test_grafico_png_real() -> None:
    from PIL import Image

    response = client.post(
        "/render/chart",
        headers=AUTH,
        json={
            "title": "Gastos por mês",
            "labels": ["Jan", "Fev", "Mar"],
            "values": [120, 80, 200],
            "kind": "bar",
            "width": 480,
            "height": 320,
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["filename"] == "gastos-por-mes.png"
    data = _decode(response)
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    assert Image.open(io.BytesIO(data)).size == (480, 320)

    line = client.post(
        "/render/chart",
        headers=AUTH,
        json={"title": "Linha", "labels": ["A", "B"], "values": [1, 2], "kind": "line"},
    )
    assert line.status_code == 200
    assert line.json()["mime_type"] == "image/png"


def test_dashboard_html_real_com_kpis_e_tabela() -> None:
    response = client.post(
        "/artifacts/dashboard",
        headers=AUTH,
        json={
            "title": "Dashboard Financeiro",
            "kpis": [
                {"label": "Receitas", "value": "R$ 10.000"},
                {"label": "Despesas", "value": "R$ 4.500"},
            ],
            "columns": ["Mês", "Saldo"],
            "rows": [["Jan", 1000], ["Fev", 2500]],
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["filename"] == "dashboard-financeiro.html"
    assert payload["mime_type"].startswith("text/html")
    html = _decode(response).decode("utf-8")
    assert "<title>Dashboard Financeiro</title>" in html
    assert "Receitas" in html and "R$ 10.000" in html
    assert "<th>Mês</th>" in html and "<td>2500</td>" in html


def test_documento_gera_docx_ou_markdown() -> None:
    response = client.post(
        "/artifacts/document",
        headers=AUTH,
        json={
            "title": "Relatório de Reunião",
            "sections": [
                {"title": "Resumo", "body": "Decisões da reunião.", "bullets": ["Prazo: 30 dias"]}
            ],
        },
    )
    assert response.status_code == 200
    payload = response.json()
    data = _decode(response)
    if payload["filename"].endswith(".docx"):
        assert data[:2] == b"PK"
    else:
        assert payload["filename"].endswith(".md")
        assert "Relatório de Reunião" in data.decode("utf-8")
        assert "- Prazo: 30 dias" in data.decode("utf-8")


def test_video_mp4_real_quando_ffmpeg_disponivel() -> None:
    from app import artifact_generator

    if artifact_generator.ffmpeg_binary() is None:
        pytest.skip('ffmpeg ausente no ambiente de teste')
    response = client.post(
        "/render/video",
        headers=AUTH,
        json={
            "frames": [
                {"title": "Quadro 1", "subtitle": "início"},
                {"title": "Quadro 2", "subtitle": "fim"},
            ],
            "fps": 2,
            "width": 320,
            "height": 180,
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["filename"] == "quadro-1.mp4"
    assert payload["mime_type"] == "video/mp4"
    data = _decode(response)
    assert data[4:8] == b"ftyp", "MP4 deve ter o box ftyp"
    assert len(data) > 1_000


def test_validacoes_dos_geradores() -> None:
    assert (
        client.post(
            "/artifacts/spreadsheet",
            headers=AUTH,
            json={"title": "X", "columns": []},
        ).status_code
        == 422
    )
    assert (
        client.post("/render/image", headers=AUTH, json={"title": "X", "width": 1}).status_code
        == 422
    )
    assert (
        client.post("/render/animation", headers=AUTH, json={"frames": []}).status_code == 422
    )
