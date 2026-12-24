from __future__ import annotations

import base64
import io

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
    assert response.json() == {
        "spreadsheet": True,
        "slides": True,
        "pdf": True,
        "image": True,
        "animation": True,
    }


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
