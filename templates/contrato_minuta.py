import os
import re

from docx import Document
from docx.table import Table
from docx.text.paragraph import Paragraph

# Ordem das minutas no ficheiro de modelo: Determinado, Indeterminado, Estagio
SECAO_POR_TIPO = {
    "determinado": "determinado",
    "indeterminado": "indeterminado",
    "estagio": "estagio",
}


def _texto_tabela(tabela):
    return " ".join(c.text for r in tabela.rows for c in r.cells).upper()


def _tipo_de_secao(texto):
    if "TEMPO INDETERMINADO" in texto or "TEMPO INDETERMINADO" in texto:
        return "indeterminado"
    if "ESTAGIO" in texto or "ESTÁGIO" in texto:
        return "estagio"
    if "TEMPO DETERMINADO" in texto:
        return "determinado"
    return None


def _corpo(doc):
    return list(doc.element.body.iterchildren())


def _tag(el):
    return el.tag.split("}")[-1]


def _remover(el):
    parent = el.getparent()
    if parent is not None:
        parent.remove(el)


def _indexar_secoes(doc):
    """Devolve [(chave, inicio, fim)] em índices do corpo, onde fim inclui a
    tabela de assinaturas que vem depois do parágrafo 'Feito em Luanda...'."""
    filhos = _corpo(doc)
    inicios = []  # (chave, indice)
    for i, el in enumerate(filhos):
        if _tag(el) != "tbl":
            continue
        tabela = Table(el, doc)
        texto = _texto_tabela(tabela)
        if not any(m in texto for m in ("MINUTA", "CONTRATO DE TRABALHO", "ACORDO DE EST")):
            continue
        chave = _tipo_de_secao(texto)
        if chave:
            inicios.append((chave, i))

    secoes = []
    for n, (chave, inicio) in enumerate(inicios):
        limite = inicios[n + 1][1] if n + 1 < len(inicios) else len(filhos)
        fim = None
        # fim lógico: parágrafo "Feito em Luanda..." + tabela de assinaturas
        for i in range(inicio, limite):
            el = filhos[i]
            if _tag(el) == "p":
                texto = Paragraph(el, doc).text.strip()
                if texto.lower().startswith("feito em luanda"):
                    fim = i
                    if i + 1 < limite and _tag(filhos[i + 1]) == "tbl":
                        fim = i + 1
                    break
        if fim is None:
            fim = limite - 1
        secoes.append((chave, inicio, fim))
    return secoes


def selecionar_secao(doc, tipo):
    """Remove do documento as minutas que não correspondem ao tipo do contrato.
    Devolve True quando conseguiu identificar e isolar a minuta certa."""
    chave = SECAO_POR_TIPO.get((tipo or "").strip().lower())
    if not chave:
        return False
    secoes = _indexar_secoes(doc)
    alvo = next((s for s in secoes if s[0] == chave), None)
    if not alvo:
        return False
    _, inicio, fim = alvo
    filhos = _corpo(doc)
    for i in range(len(filhos) - 1, -1, -1):
        el = filhos[i]
        if _tag(el) not in ("p", "tbl"):
            continue
        if i < inicio or i > fim:
            _remover(el)
    return True


def _replace_in_paragraph(paragraph, replacements):
    full = paragraph.text
    changed = False
    for old, new in replacements:
        if old in full:
            full = full.replace(old, new)
            changed = True
    if not changed:
        return
    runs = paragraph.runs
    if not runs:
        return
    runs[0].text = full
    for r in runs[1:]:
        r.text = ""


def _replace_in_doc(doc, replacements):
    for p in doc.paragraphs:
        _replace_in_paragraph(p, replacements)
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for p in cell.paragraphs:
                    _replace_in_paragraph(p, replacements)


def _fmt_date(d):
    if not d:
        return "____/____/____"
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})", str(d))
    if m:
        return f"{m.group(3)}/{m.group(2)}/{m.group(1)}"
    return str(d)


MESES = [
    "janeiro", "fevereiro", "março", "abril", "maio", "junho",
    "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
]


def _fmt_date_extenso(d):
    if not d:
        return ("____", "______________", "202__")
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})", str(d))
    if not m:
        return ("____", "______________", "202__")
    return (m.group(3), MESES[int(m.group(2)) - 1], m.group(1))


def _money(v):
    if v is None or v == "":
        return "_____________________"
    try:
        n = float(v)
        s = f"{n:,.2f}"
        s = s.replace(",", "X").replace(".", ",").replace("X", ".")
        return s
    except Exception:
        return str(v)


def _extenso_kwanzas(v):
    if v is None or v == "":
        return "________________________________________"
    try:
        float(v)
        return _money(v)
    except Exception:
        return str(v)


def _substituicoes(c, col):
    nome = col.get("nome_completo") or "_____________________________________________________________"
    nacionalidade = col.get("nacionalidade") or "____________________"
    estado_civil = col.get("estado_civil") or "_______________"
    bi = col.get("bi") or col.get("numero_bi") or "________________________"
    bi_emissao = _fmt_date(col.get("bi_data_emissao") or col.get("bi_emissao"))
    nif = col.get("nif") or "____________________"
    residencia = col.get("endereco") or col.get("morada") or "______________________________________________________"
    if col.get("cidade"):
        residencia = residencia + ", " + col.get("cidade")
    funcao = c.get("funcao") or col.get("funcao") or "____________________________________________"
    unidade_obj = col.get("unidade") if isinstance(col.get("unidade"), dict) else {}
    dept_obj = col.get("departamento") if isinstance(col.get("departamento"), dict) else {}
    unidade = (
        c.get("unidade_organica")
        or c.get("local_trabalho")
        or unidade_obj.get("nome")
        or col.get("unidade_negocio")
        or (dept_obj.get("nome") if dept_obj else col.get("departamento"))
        or "________________________"
    )
    cod = col.get("numero_colaborador") or col.get("codigo") or "______"
    cod_short = cod.replace("COL-", "") if isinstance(cod, str) else str(cod)
    cod_full = cod if str(cod).startswith("COL-") else "COL-" + cod_short

    di, mi, ai = _fmt_date_extenso(c.get("data_inicio"))
    df, mf, af = _fmt_date_extenso(c.get("data_fim"))
    da, ma, aa = _fmt_date_extenso(c.get("data_assinatura") or c.get("data_inicio"))

    salario = _money(c.get("salario_base"))
    salario_ext = _extenso_kwanzas(c.get("salario_base"))
    duracao_meses = str(c.get("duracao_meses") or "______")
    duracao_ext = str(c.get("duracao_meses_extenso") or "__________")
    antiguidade = _fmt_date(col.get("data_admissao") or c.get("data_inicio"))

    reps = []
    reps.append((
        "_____________________________________________________________, de nacionalidade ____________________, estado civil _______________, portador(a) do Bilhete de Identidade n.º ________________________, emitido em ____/____/______, NIF n.º ____________________, residente em ______________________________________________________",
        f"{nome}, de nacionalidade {nacionalidade}, estado civil {estado_civil}, portador(a) do Bilhete de Identidade n.º {bi}, emitido em {bi_emissao}, NIF n.º {nif}, residente em {residencia}",
    ))
    reps.append((
        "_____________________________________________________________, nacionalidade ____________________, estado civil _______________, Bilhete de Identidade n.º ________________________, NIF n.º ____________________, residente em ______________________________________________________",
        f"{nome}, nacionalidade {nacionalidade}, estado civil {estado_civil}, Bilhete de Identidade n.º {bi}, NIF n.º {nif}, residente em {residencia}",
    ))
    reps.append((
        "_____________________________________________________________, nacionalidade ____________________, portador(a) do Bilhete de Identidade n.º ________________________, habilitações literárias ________________________, residente em _________________________________________________",
        f"{nome}, nacionalidade {nacionalidade}, portador(a) do Bilhete de Identidade n.º {bi}, habilitações literárias {col.get('habilitacoes') or '________________________'}, residente em {residencia}",
    ))

    reps.append(("categoria profissional de ____________________________________________", f"categoria profissional de {funcao}"))
    reps.append(("categoria de ____________________________________________", f"categoria de {funcao}"))
    reps.append(("área de ____________________________________________", f"área de {funcao}"))

    reps.append((
        "Unidade Orgânica ________________________ (Cód. Colaborador: COL-______)",
        f"Unidade Orgânica {unidade} (Cód. Colaborador: {cod_full})",
    ))
    reps.append((
        "Unidade Orgânica ________________________ (Cód. Registo: COL-______)",
        f"Unidade Orgânica {unidade} (Cód. Registo: {cod_full})",
    ))

    reps.append((
        "prazo determinado de ______ (__________) meses, com início em ____ de ______________ de 2026 e termo previsto em ____ de ______________ de 202__",
        f"prazo determinado de {duracao_meses} ({duracao_ext}) meses, com início em {di} de {mi} de {ai} e termo previsto em {df} de {mf} de {af}",
    ))
    reps.append((
        "duração de ______ (__________) meses, com início em ____ de ______________ de 2026 e termo em ____ de ______________ de 202__",
        f"duração de {duracao_meses} ({duracao_ext}) meses, com início em {di} de {mi} de {ai} e termo em {df} de {mf} de {af}",
    ))
    reps.append(("com antiguidade reconhecida desde ____/____/202__.", f"com antiguidade reconhecida desde {antiguidade}."))
    reps.append(("produzindo efeitos a partir de ____ de ______________ de 2026.", f"produzindo efeitos a partir de {di} de {mi} de {ai}."))

    reps.append((
        "Vencimento Base Mensal: _____________________,00 Kz (________________________________________ Kwanzas);",
        f"Vencimento Base Mensal: {salario} Kz ({salario_ext} Kwanzas);",
    ))
    reps.append((
        "Bolsa Base de Estágio: _____________________,00 Kz (________________________________________ Kwanzas);",
        f"Bolsa Base de Estágio: {salario} Kz ({salario_ext} Kwanzas);",
    ))

    sal_alim_fmt = _money(c.get("subsidio_alimentacao")) if c.get("subsidio_alimentacao") else None
    sal_transp_fmt = _money(c.get("subsidio_transporte")) if c.get("subsidio_transporte") else None
    if sal_alim_fmt:
        reps.append((
            "Subsídio de Alimentação Mensal: 10.000,00 Kz (Dez Mil Kwanzas) (ou valor específico aprovado: _______________ Kz);",
            f"Subsídio de Alimentação Mensal: {sal_alim_fmt} Kz;",
        ))
        reps.append((
            "Subsídio de Alimentação Mensal: 10.000,00 Kz (Dez Mil Kwanzas) (ou valor aprovado: _______________ Kz);",
            f"Subsídio de Alimentação Mensal: {sal_alim_fmt} Kz;",
        ))
    else:
        reps.append(("(ou valor específico aprovado: _______________ Kz);", "(valor conforme política interna);"))
        reps.append(("(ou valor aprovado: _______________ Kz);", "(valor conforme política interna);"))
    if sal_transp_fmt:
        reps.append((
            "Subsídio de Transporte Mensal: 10.000,00 Kz (Dez Mil Kwanzas) (ou valor específico aprovado: _______________ Kz).",
            f"Subsídio de Transporte Mensal: {sal_transp_fmt} Kz.",
        ))
        reps.append((
            "Subsídio de Transporte Mensal: 10.000,00 Kz (Dez Mil Kwanzas) (ou valor aprovado: _______________ Kz).",
            f"Subsídio de Transporte Mensal: {sal_transp_fmt} Kz.",
        ))
    else:
        reps.append(("(ou valor específico aprovado: _______________ Kz).", "(valor conforme política interna)."))
        reps.append(("(ou valor aprovado: _______________ Kz).", "(valor conforme política interna)."))
    reps.append((
        "Subsídio de Alimentação e Transporte: 20.000,00 Kz (10.000,00 Kz Alimentação + 10.000,00 Kz Transporte) (ou valor aprovado: _______________ Kz).",
        "Subsídio de Alimentação e Transporte: "
        + _money((float(c.get("subsidio_alimentacao") or 10000)) + (float(c.get("subsidio_transporte") or 10000)))
        + " Kz.",
    ))

    reps.append((
        "Feito em Luanda, aos ____ de ________________________ de 2026, em dois exemplares de igual teor e valor legal, ficando um na posse de cada outorgante.",
        f"Feito em Luanda, aos {da} de {ma} de {aa}, em dois exemplares de igual teor e valor legal, ficando um na posse de cada outorgante.",
    ))
    return reps


def aplicar_dados(doc, contrato, colaborador):
    reps = _substituicoes(contrato or {}, colaborador or {})
    _replace_in_doc(doc, reps)
    cod = (colaborador or {}).get("numero_colaborador") or (colaborador or {}).get("codigo") or "______"
    cod_short = cod.replace("COL-", "") if isinstance(cod, str) else str(cod)
    cod_full = cod if str(cod).startswith("COL-") else "COL-" + cod_short
    _replace_in_doc(doc, [("COL-______", cod_full)])


def preparar(template_path, contrato, colaborador):
    """Devolve (documento, selecionou). selecionou=False quando o tipo de contrato
    não tem minuta própria no ficheiro (ex.: Temporário, Prestação de Serviços)."""
    doc = Document(template_path)
    selecionou = selecionar_secao(doc, (contrato or {}).get("tipo"))
    aplicar_dados(doc, contrato, colaborador)
    return doc, selecionou


def extrair(doc):
    """Texto do cabeçalho, corpo e bloco de assinaturas da minuta selecionada."""
    filhos = _corpo(doc)
    cabecalho = []
    assinatura = []
    corpo = []

    # cabeçalho: primeira tabela do documento
    inicio_corpo = 0
    for i, el in enumerate(filhos):
        if _tag(el) == "tbl":
            cabecalho = [
                [c.text.strip() for c in row.cells if c.text.strip()]
                for row in Table(el, doc).rows
            ]
            inicio_corpo = i + 1
            break

    # assinaturas: última tabela do documento
    fim_corpo = len(filhos)
    for i in range(len(filhos) - 1, -1, -1):
        el = filhos[i]
        if _tag(el) == "tbl":
            assinatura = [
                [c.text.strip() for c in row.cells if c.text.strip()]
                for row in Table(el, doc).rows
            ]
            fim_corpo = i
            break

    for i in range(inicio_corpo, fim_corpo):
        el = filhos[i]
        if _tag(el) != "p":
            continue
        texto = Paragraph(el, doc).text.strip()
        if not texto:
            continue
        if texto.lower().startswith("feito em luanda"):
            continue
        corpo.append(texto)

    return {"cabecalho": cabecalho, "corpo": corpo, "assinatura": assinatura}
