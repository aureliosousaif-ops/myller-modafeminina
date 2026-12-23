"""Nome oficial dos tamanhos: grafias diferentes de "tamanho único" são o mesmo tamanho."""
import re
import unicodedata

ONE_SIZE = "Tamanho único"
_ONE_SIZE_ALIASES = {"u", "unico", "tamanhounico", "vestedo3642", "vestedo36ao42", "veste3642", "veste36ao42"}


def canonical_size(label) -> str:
    """"Único", "U" e "Veste do 36-42" viram "Tamanho único"; os demais ficam como foram digitados."""
    label = re.sub(r"\s+", " ", str(label or "").strip())
    plain = unicodedata.normalize("NFKD", label).encode("ascii", "ignore").decode().lower()
    return ONE_SIZE if re.sub(r"[^a-z0-9]", "", plain) in _ONE_SIZE_ALIASES else label
