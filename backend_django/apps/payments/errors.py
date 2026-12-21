"""Erros comuns aos provedores de pagamento. As mensagens nunca levam credenciais."""


class ProviderConfigError(RuntimeError):
    """Falta configuração, ou ela não combina com o ambiente. Nenhuma requisição foi feita."""


class ProviderApiError(RuntimeError):
    """O provedor respondeu com erro ou não respondeu.

    ``definitive=True``: recusa certa (a cobrança com certeza NÃO foi criada/alterada).
    ``definitive=False``: não dá para saber (rede, 408, 409, 429, 5xx).
    """

    label = "Provedor"

    def __init__(self, http_status, message: str = "", *, definitive: bool = False, code: str = ""):
        self.http_status = http_status
        self.definitive = definitive
        self.code = code
        super().__init__(f"{self.label} HTTP {http_status}: {message}".strip())


def is_definitive(http_status: int) -> bool:
    return 400 <= http_status < 500 and http_status not in (408, 409, 429)
