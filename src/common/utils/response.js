export function sendSuccess(res, data, { status = 200, message = 'Request completed successfully', meta = null } = {}) {
  res.status(status).json({ success: true, message, data, meta });
}

export function sendError(res, status, code, message, details = []) {
  res.status(status).json({ success: false, message, error: { code, details } });
}

export function paginationMeta(page, limit, total) {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}
