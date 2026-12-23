"""Shared error types."""


class AppError(Exception):
    """An error that is safe to show to the user."""

    def __init__(self, message: str, code: str = "error", status: int = 400):
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status

    def to_dict(self) -> dict:
        return {"error": {"message": self.message, "code": self.code}}


class RunCancelled(AppError):
    """Raised when the user stops an in-progress agent run."""

    def __init__(self, message: str = "已停止生成"):
        super().__init__(message, code="cancelled", status=409)
