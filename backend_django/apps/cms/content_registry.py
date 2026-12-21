"""Textos da loja que a proprietária pode editar pelo painel.

Cada chave corresponde a um elemento com ``data-cms="<chave>"`` no HTML da loja.
O ``default`` é o texto que já está no HTML: sem nada publicado, a loja mostra
exatamente o que mostra hoje. O banco guarda só o que foi alterado.

Não entram aqui preços, estoque, pedidos, pagamentos, credenciais ou links:
só texto puro, sempre exibido com ``textContent`` (sem HTML).
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class ContentField:
    key: str
    page: str
    section: str
    label: str
    default: str
    max_length: int = 120
    multiline: bool = False
    # "image": o valor é o endereço de uma foto já cadastrada nas peças ("" = sem foto).
    kind: str = "text"


HOME = "Página inicial"
ABOUT = "Sobre a MYLLER"
FOOTER = "Rodapé"

FIELDS: tuple[ContentField, ...] = (
    # Abertura (hero)
    ContentField("hero.eyebrow", HOME, "Abertura", "Linha acima do título", "MYLLER · Moda feminina", 60),
    ContentField("hero.title_start", HOME, "Abertura", "Título (parte normal)", "Enviamos para todo o", 60),
    ContentField("hero.title_highlight", HOME, "Abertura", "Título (parte em destaque)", "Brasil!", 30),
    ContentField("hero.subtitle", HOME, "Abertura", "Subtítulo", "Frete mais barato para todo o Tocantins!", 140),
    ContentField("hero.cta_primary", HOME, "Abertura", "Botão principal", "Ver novidades", 30),
    ContentField("hero.cta_whatsapp", HOME, "Abertura", "Botão do WhatsApp", "Falar no WhatsApp", 30),
    ContentField("hero.badge_1", HOME, "Abertura", "Selo 1", "Pagamento via Pix", 40),
    ContentField("hero.badge_2", HOME, "Abertura", "Selo 2", "Envio nacional", 40),
    ContentField("hero.badge_3", HOME, "Abertura", "Selo 3", "Atendimento no WhatsApp", 40),
    # Vitrines
    ContentField("novidades.eyebrow", HOME, "Novidades", "Linha acima do título", "Novidades", 40),
    ContentField("novidades.title", HOME, "Novidades", "Título", "NEW DROP PATYS", 60),
    ContentField("novidades.subtitle", HOME, "Novidades", "Descrição", "Peças fresquinhas, escolhidas a dedo para o seu próximo look.", 160),
    ContentField("colecoes.eyebrow", HOME, "Coleções", "Linha acima do título", "Lançamentos", 40),
    ContentField("colecoes.title", HOME, "Coleções", "Título", "NEW COLEÇÃO E LANÇAMENTOS", 60),
    ContentField("colecoes.subtitle", HOME, "Coleções", "Descrição", "Conjuntos pensados para você se sentir bonita, confiante e estilosa.", 160),
    ContentField("categorias.eyebrow", HOME, "Categorias", "Linha acima do título", "Categorias", 40),
    ContentField("categorias.title", HOME, "Categorias", "Título", "TODAS AS PEÇAS", 60),
    ContentField("categorias.subtitle", HOME, "Categorias", "Descrição", "Escolha uma categoria e encontre a peça perfeita.", 160),
    # Sobre
    ContentField("sobre.photo", ABOUT, "História", "Foto da seção", "", 1000, kind="image"),
    ContentField("sobre.caption", ABOUT, "História", "Legenda da foto", "Moda feminina", 40),
    ContentField("sobre.eyebrow", ABOUT, "História", "Linha acima do título", "Nossa história", 40),
    ContentField("sobre.title", ABOUT, "História", "Título", "Sobre a MYLLER", 60),
    ContentField(
        "sobre.text", ABOUT, "História", "Texto da história",
        "A MYLLER nasceu do sonho de criar uma loja de moda feminina pensada para mulheres que amam se sentir "
        "bonitas, confiantes e estilosas. Tudo começou com a vontade de oferecer peças escolhidas com carinho, "
        "acompanhando tendências sem abrir mão da qualidade e delicadeza. Mais do que vender roupas, queremos "
        "fazer parte da autoestima, dos momentos especiais e da confiança de cada mulher. A MYLLER nasceu com "
        "propósito, dedicação e veio para ficar.",
        1200, True,
    ),
    ContentField("sobre.quote", ABOUT, "História", "Frase em destaque", "A MYLLER nasceu com propósito, dedicação e veio para ficar.", 160, True),
    ContentField("sobre.perk1_title", ABOUT, "Diferenciais", "Diferencial 1: título", "Peças escolhidas com carinho", 60),
    ContentField("sobre.perk1_text", ABOUT, "Diferenciais", "Diferencial 1: texto", "Cada peça é selecionada com cuidado, qualidade e delicadeza.", 160),
    ContentField("sobre.perk2_title", ABOUT, "Diferenciais", "Diferencial 2: título", "Envio para todo o Brasil", 60),
    ContentField("sobre.perk2_text", ABOUT, "Diferenciais", "Diferencial 2: texto", "Frete mais barato para todo o Tocantins.", 160),
    ContentField("sobre.perk3_title", ABOUT, "Diferenciais", "Diferencial 3: título", "Atendimento pelo WhatsApp", 60),
    ContentField("sobre.perk3_text", ABOUT, "Diferenciais", "Diferencial 3: texto", "Tire dúvidas e finalize seu pedido direto na conversa.", 160),
    # Newsletter
    ContentField("newsletter.title", HOME, "Newsletter", "Título", "Receba novidades em primeira mão", 80),
    ContentField("newsletter.lead", HOME, "Newsletter", "Texto", "Cadastre seu e-mail e saiba antes de todo mundo sobre lançamentos e novas peças da MYLLER.", 200),
    ContentField("newsletter.button", HOME, "Newsletter", "Botão", "Quero receber", 30),
    # Rodapé
    ContentField("footer.tagline", FOOTER, "Marca", "Frase da marca", "Moda feminina escolhida com carinho, para mulheres que amam se sentir bonitas e confiantes.", 200, True),
    ContentField("footer.shipping", FOOTER, "Informações", "Texto de envio", "Envio para todo o Brasil", 60),
    ContentField("footer.returns", FOOTER, "Informações", "Link de trocas e devoluções", "Trocas e devoluções", 40),
    ContentField("footer.copyright", FOOTER, "Créditos", "Linha de direitos", "© 2026 MYLLER. Todos os direitos reservados.", 120),
)

BY_KEY: dict[str, ContentField] = {f.key: f for f in FIELDS}
