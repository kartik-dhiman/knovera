from __future__ import annotations


class AppError(Exception):
    """Base domain error mapped to HTTP responses at the API boundary."""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


class NotFoundError(AppError):
    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=404)


class BadRequestError(AppError):
    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=400)


class InternalError(AppError):
    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=500)
