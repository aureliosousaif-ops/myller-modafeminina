import uuid
from django.db import models


class SiteSetting(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    key = models.CharField(max_length=64, unique=True, default="default")
    brand_name = models.TextField(null=True, blank=True)
    logo_url = models.TextField(null=True, blank=True)
    favicon_url = models.TextField(null=True, blank=True)
    primary_color = models.TextField(null=True, blank=True)
    secondary_color = models.TextField(null=True, blank=True)
    accent_color = models.TextField(null=True, blank=True)
    instagram_url = models.TextField(null=True, blank=True)
    whatsapp_url = models.TextField(null=True, blank=True)
    contact_email = models.TextField(null=True, blank=True)
    footer_text = models.TextField(null=True, blank=True)
    announcement_text = models.TextField(null=True, blank=True)
    updated_at = models.DateTimeField()
    created_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "site_settings"


class HomeBanner(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    title = models.TextField(null=True, blank=True)
    subtitle = models.TextField(null=True, blank=True)
    image_url = models.TextField()
    link_url = models.TextField(null=True, blank=True)
    button_label = models.TextField(null=True, blank=True)
    position = models.IntegerField(default=0)
    is_active = models.BooleanField(default=True)
    published_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "home_banners"
        indexes = [
            models.Index(fields=["is_active", "position"], name="home_banners_active_pos_idx"),
        ]


class CmsPage(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    slug = models.CharField(max_length=191, unique=True)
    title = models.TextField()
    content = models.TextField()
    is_published = models.BooleanField(default=False)
    published_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "cms_pages"
        indexes = [
            models.Index(fields=["is_published"], name="cms_pages_is_published_idx"),
        ]


class ContentBlock(models.Model):
    """Texto editável da loja (chave em apps/cms/content_registry.py).

    ``published_text`` nulo = a loja usa o texto original do HTML.
    ``draft_text`` nulo = não há rascunho pendente.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    key = models.CharField(max_length=120, unique=True)
    published_text = models.TextField(null=True, blank=True)
    draft_text = models.TextField(null=True, blank=True)
    published_at = models.DateTimeField(null=True, blank=True)
    published_by = models.ForeignKey(
        "accounts.AdminUser", db_column="published_by_id", null=True, blank=True,
        on_delete=models.SET_NULL, related_name="+",
    )
    draft_updated_at = models.DateTimeField(null=True, blank=True)
    draft_updated_by = models.ForeignKey(
        "accounts.AdminUser", db_column="draft_updated_by_id", null=True, blank=True,
        on_delete=models.SET_NULL, related_name="+",
    )
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "cms_content_blocks"


class ContentRevision(models.Model):
    """Histórico de cada texto: quem mudou, quando, de quê para quê."""

    ACTIONS = [
        ("DRAFT", "Rascunho salvo"),
        ("PUBLISH", "Publicado"),
        ("DISCARD", "Rascunho descartado"),
        ("RESTORE", "Versão restaurada como rascunho"),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    block = models.ForeignKey(ContentBlock, db_column="block_id", on_delete=models.CASCADE, related_name="revisions")
    action = models.CharField(max_length=16, choices=ACTIONS)
    previous_text = models.TextField(null=True, blank=True)
    new_text = models.TextField(null=True, blank=True)
    actor = models.ForeignKey(
        "accounts.AdminUser", db_column="actor_id", null=True, blank=True,
        on_delete=models.SET_NULL, related_name="+",
    )
    actor_name = models.CharField(max_length=191, blank=True, default="")
    created_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "cms_content_revisions"
        indexes = [
            models.Index(fields=["block", "-created_at"], name="cms_rev_block_created_idx"),
        ]


class GalleryVideo(models.Model):
    """Vídeo da página /galeria/: só o link da publicação; o vídeo fica no TikTok ou no Instagram."""

    TIKTOK = "TIKTOK"
    INSTAGRAM = "INSTAGRAM"
    PLATFORMS = [(TIKTOK, "TikTok"), (INSTAGRAM, "Instagram")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    platform = models.CharField(max_length=16, choices=PLATFORMS)
    external_id = models.CharField(max_length=64)  # número do vídeo no TikTok, código da publicação no Instagram
    url = models.CharField(max_length=255)  # endereço oficial, já sem parâmetros de rastreio
    title = models.CharField(max_length=120)
    description = models.CharField(max_length=400, blank=True, default="")
    product = models.ForeignKey(
        "catalog.Product", db_column="product_id", null=True, blank=True,
        on_delete=models.SET_NULL, related_name="+",
    )
    position = models.IntegerField(default=0)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "cms_gallery_videos"
        constraints = [
            models.UniqueConstraint(fields=["platform", "external_id"], name="uniq_gallery_video_post"),
        ]
        indexes = [
            models.Index(fields=["is_active", "position"], name="gallery_active_pos_idx"),
        ]
