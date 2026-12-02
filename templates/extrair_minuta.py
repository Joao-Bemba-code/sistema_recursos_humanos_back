import json
import sys

from contrato_minuta import extrair, preparar


def main():
    data = json.load(sys.stdin)
    doc, selecionou = preparar(
        data["template"],
        data.get("contrato") or {},
        data.get("colaborador") or {},
    )
    resultado = extrair(doc) if selecionou else {"cabecalho": [], "corpo": [], "assinatura": []}
    resultado["ok"] = True
    # ensure_ascii mantém a saída em ASCII puro, independente do encoding do terminal
    print(json.dumps(resultado))


if __name__ == "__main__":
    main()
