"""CPF/CNPJ do pagador. Usado só na chamada ao provedor: a MYLLER não guarda o documento."""
import re


def normalize_document(value) -> str:
    return re.sub(r"[^0-9A-Z]", "", str(value or "").upper())


def _cpf_ok(d: str) -> bool:
    if len(d) != 11 or not d.isdigit() or d == d[0] * 11:
        return False
    for size in (9, 10):
        total = sum(int(d[i]) * (size + 1 - i) for i in range(size))
        if (total * 10 % 11) % 10 != int(d[size]):
            return False
    return True


def _cnpj_ok(d: str) -> bool:
    # Aceita também o CNPJ alfanumérico: cada caractere vale código ASCII - 48.
    if not re.fullmatch(r"[0-9A-Z]{12}[0-9]{2}", d) or d == d[0] * 14:
        return False
    weights = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    for size in (12, 13):
        rest = sum((ord(c) - 48) * w for c, w in zip(d[:size], weights[13 - size:])) % 11
        if (0 if rest < 2 else 11 - rest) != int(d[size]):
            return False
    return True


def document_type(value) -> str | None:
    """"CPF", "CNPJ" ou None quando os dígitos verificadores não conferem."""
    d = normalize_document(value)
    if _cpf_ok(d):
        return "CPF"
    if _cnpj_ok(d):
        return "CNPJ"
    return None
