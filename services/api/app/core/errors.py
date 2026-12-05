"""Application errors. Every non-2xx response is rendered from an AppError as
``{"error": {"code", "message", "details"}}`` by the handlers in app.main."""

from __future__ import annotations


class AppError(Exception):
    def __init__(self, code: str, message: str, *, status_code: int = 400, details: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.details: dict = dict(details or {})

    def with_details(self, details: dict) -> "AppError":
        """Merges extra details and returns self (for ``raise X(...).with_details({...})``)."""
        self.details.update(details)
        return self

    def to_body(self) -> dict:
        return {"error": {"code": self.code, "message": self.message, "details": self.details}}

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"{type(self).__name__}({self.code!r}, {self.message!r}, status_code={self.status_code})"


class NotFoundError(AppError):
    def __init__(self, resource: str, id: str | None = None, *, code: str = "NOT_FOUND", message: str | None = None):
        details: dict = {"resource": resource}
        if id is not None:
            details["id"] = str(id)
        label = resource.replace("_", " ").capitalize()
        super().__init__(code, message or f"{label} not found.", status_code=404, details=details)


class ForbiddenError(AppError):
    def __init__(self, message: str, *, code: str = "INSUFFICIENT_ROLE", details: dict | None = None):
        super().__init__(code, message, status_code=403, details=details)


class ConflictError(AppError):
    def __init__(self, message: str, *, code: str = "CONFLICT", details: dict | None = None):
        super().__init__(code, message, status_code=409, details=details)


class BadRequestError(AppError):
    def __init__(self, message: str, *, code: str = "BAD_REQUEST", details: dict | None = None):
        super().__init__(code, message, status_code=400, details=details)


class UnauthenticatedError(AppError):
    def __init__(self, message: str = "Authentication is required.", *, code: str = "UNAUTHENTICATED",
                 details: dict | None = None):
        super().__init__(code, message, status_code=401, details=details)


class ServiceUnavailableError(AppError):
    def __init__(self, message: str, *, code: str = "CONNECTION_UNAVAILABLE", details: dict | None = None):
        super().__init__(code, message, status_code=503, details=details)
