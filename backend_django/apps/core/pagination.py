"""Helpers de paginação tolerantes a entrada inválida (evita HTTP 500 em ?page=abc)."""


def _to_int(value, default):
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return default


def parse_page(request, default_size=20, max_size=100):
    params = getattr(request, "query_params", None) or getattr(request, "GET", {})
    page = max(1, _to_int(params.get("page"), 1))
    page_size = min(max_size, max(1, _to_int(params.get("pageSize"), default_size)))
    return page, page_size


def pagination_payload(page, page_size, total):
    return {
        "page": page,
        "pageSize": page_size,
        "total": total,
        "totalPages": max(1, (total + page_size - 1) // page_size),
    }
