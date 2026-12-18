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
