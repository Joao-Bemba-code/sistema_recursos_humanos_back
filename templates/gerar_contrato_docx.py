import json
import sys

from contrato_minuta import preparar


def main():
    data = json.load(sys.stdin)
    doc, _ = preparar(
        data["template"],
        data.get("contrato") or {},
        data.get("colaborador") or {},
    )
    doc.save(data["output"])
    print(json.dumps({"ok": True, "output": data["output"]}))


if __name__ == "__main__":
    main()
