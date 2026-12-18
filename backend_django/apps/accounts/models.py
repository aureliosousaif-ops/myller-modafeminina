import uuid
from django.db import models


class AdminRole(models.TextChoices):
    ADMIN = "ADMIN", "ADMIN"
    MANAGER = "MANAGER", "MANAGER"
    OPERATOR = "OPERATOR", "OPERATOR"


ADMIN_ROLE_VALUES = [c[0] for c in AdminRole.choices]


class AdminUser(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.TextField()
    email = models.CharField(max_length=254, unique=True)
    password_hash = models.TextField()
    role = models.CharField(max_length=32, choices=AdminRole.choices, default=AdminRole.ADMIN)
    is_active = models.BooleanField(default=True)
    last_login_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = True
        db_table = "admin_users"
        indexes = [
            models.Index(fields=["role"], name="admin_users_role_idx"),
            models.Index(fields=["is_active"], name="admin_users_is_active_idx"),
        ]
        constraints = [
            models.CheckConstraint(condition=models.Q(role__in=ADMIN_ROLE_VALUES), name="chk_admin_users_role"),
        ]

    @property
    def is_authenticated(self):
        return True
