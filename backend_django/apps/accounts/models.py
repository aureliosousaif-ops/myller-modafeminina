import uuid
from django.db import models


class AdminRole(models.TextChoices):
    ADMIN = "ADMIN", "ADMIN"
    MANAGER = "MANAGER", "MANAGER"
    OPERATOR = "OPERATOR", "OPERATOR"


class AdminUser(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.TextField()
    email = models.CharField(max_length=254, unique=True)
    password_hash = models.TextField()
    role = models.TextField(choices=AdminRole.choices, default=AdminRole.ADMIN)
    is_active = models.BooleanField(default=True)
    last_login_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "admin_users"

    @property
    def is_authenticated(self):
        return True
